/**
 * Type d'une adresse IP (résidentiel / datacenter / mobile) à partir de bases locales gratuites.
 * Aucun import Nest (seulement des modules Node) : testé seul, comme `cidr-trie.ts`.
 * Aucune IP n'est envoyée à un tiers : seules les bases sont téléchargées.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as net from 'node:net';
import * as zlib from 'node:zlib';
import * as readline from 'node:readline';
import { Readable } from 'node:stream';

export type IpType = 'residential' | 'datacenter' | 'mobile';
export type Confidence = 'high' | 'medium' | 'low';
export type IpListFlag = 'proxy' | 'drop';
export type Reason = 'override' | 'provider_range' | 'mobile_asn' | 'hosting_asn' | 'vpn_list' | 'dc_list' | 'asn_category' | 'keyword' | 'default';

export interface Verdict {
  type: IpType;
  confidence: Confidence;
  reason: Reason;
  /** Nom du fournisseur quand une plage officielle ou un ASN connu a répondu. */
  provider?: string;
}
export interface IpIntel extends Partial<Verdict> {
  asn?: number;
  country?: string;
  org?: string;
  /** Signalements indépendants du type : proxy public connu, réseau listé par Spamhaus. */
  lists: IpListFlag[];
}

/* ---------------- Arithmétique IP (IPv6 : précision /64) ---------------- */

type Key = number | bigint;
interface Addr { fam: 4 | 6; key: Key }

const v4ToInt = (ip: string) => {
  const p = ip.split('.');
  return (((+p[0] << 24) >>> 0) + (+p[1] << 16) + (+p[2] << 8) + +p[3]) >>> 0;
};

function v6Top64(input: string): bigint {
  let ip = input.toLowerCase().replace(/%.*$/, '');
  const m = ip.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const n = v4ToInt(m[2]);
    ip = m[1] + ((n >>> 16) & 0xffff).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const [a, b] = ip.split('::');
  const head = a ? a.split(':') : [];
  const tail = b ? b.split(':') : [];
  const full = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail].map((x) => BigInt(parseInt(x || '0', 16)));
  return (full[0] << 48n) | (full[1] << 32n) | (full[2] << 16n) | full[3];
}

export function toAddr(ip: string): Addr | null {
  const f = net.isIP(ip);
  if (f === 4) return { fam: 4, key: v4ToInt(ip) };
  if (f !== 6) return null;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  return mapped ? { fam: 4, key: v4ToInt(mapped[1]) } : { fam: 6, key: v6Top64(ip) };
}

function toRange(cidr: string): { fam: 4 | 6; start: Key; end: Key } | null {
  const [ip, lenText] = cidr.trim().split('/');
  const a = toAddr(ip);
  if (!a) return null;
  let len = lenText === undefined ? (a.fam === 4 ? 32 : 64) : Number(lenText);
  if (!Number.isInteger(len) || len < 0) return null;
  if (a.fam === 4) {
    if (len > 32) return null;
    const size = 2 ** (32 - len);
    const start = Math.floor((a.key as number) / size) * size;
    return { fam: 4, start, end: start + size - 1 };
  }
  if (len > 128) return null;
  len = Math.min(len, 64);
  const mask = (1n << BigInt(64 - len)) - 1n;
  const start = (a.key as bigint) & ~mask;
  return { fam: 6, start, end: start | mask };
}

/** Indice de la dernière plage commençant avant `x` et le contenant, sinon -1. */
function findRange(starts: ArrayLike<Key>, ends: ArrayLike<Key>, x: Key): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= x) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 && ends[found] >= x ? found : -1;
}

/** Plages disjointes avec une valeur ; en cas de chevauchement la première (début le plus bas) gagne. */
export class RangeMap<T> {
  private pending: Record<4 | 6, [Key, Key, T][]> = { 4: [], 6: [] };
  private built: Record<4 | 6, [Key[], Key[], T[]]> = { 4: [[], [], []], 6: [[], [], []] };

  add(cidr: string, value: T): void {
    const r = toRange(cidr);
    if (r) this.pending[r.fam].push([r.start, r.end, value]);
  }

  build(): this {
    for (const fam of [4, 6] as const) {
      const sorted = this.pending[fam].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const s: Key[] = [];
      const e: Key[] = [];
      const v: T[] = [];
      for (const [start, end, value] of sorted) {
        const last = e.length - 1;
        if (last >= 0 && start <= e[last]) {
          if (end > e[last]) e[last] = end;
        } else {
          s.push(start);
          e.push(end);
          v.push(value);
        }
      }
      this.built[fam] = [s, e, v];
      this.pending[fam] = [];
    }
    return this;
  }

  lookup(ip: string): T | undefined {
    const a = toAddr(ip);
    if (!a) return undefined;
    const [s, e, v] = this.built[a.fam];
    const i = findRange(s, e, a.key);
    return i >= 0 ? v[i] : undefined;
  }
}

/** Listes IPv4 de plusieurs millions d'entrées : tableaux typés, aucun objet par plage. */
export function parseBulkV4(text: string): { has: (ip: string) => boolean; addresses: number } {
  const re = /^(?:\{"cidr":")?(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?/;
  const lines = text.split('\n');
  const keys = new Float64Array(lines.length); // début × 64 + longueur : tri natif
  let n = 0;
  for (const line of lines) {
    const m = re.exec(line);
    if (!m) continue;
    const len = m[2] === undefined ? 32 : Number(m[2]);
    if (len > 32 || len < 8) continue;
    const size = 2 ** (32 - len);
    keys[n++] = Math.floor(v4ToInt(m[1]) / size) * size * 64 + len;
  }
  const starts = new Uint32Array(n);
  const ends = new Uint32Array(n);
  let k = 0;
  for (const key of keys.subarray(0, n).sort()) {
    const start = Math.floor(key / 64);
    const end = start + 2 ** (32 - (key % 64)) - 1;
    if (k && start <= ends[k - 1] + 1) {
      if (end > ends[k - 1]) ends[k - 1] = end;
    } else {
      starts[k] = start;
      ends[k] = end;
      k++;
    }
  }
  let addresses = 0;
  for (let i = 0; i < k; i++) addresses += ends[i] - starts[i] + 1;
  const s = starts.slice(0, k);
  const e = ends.slice(0, k);
  return {
    addresses,
    has: (ip) => {
      const a = toAddr(ip);
      return !!a && a.fam === 4 && findRange(s, e, a.key) >= 0;
    },
  };
}

/* ---------------- Base ASN + pays (iptoasn.com) ---------------- */

interface AsnTable { s: Key[]; e: Key[]; asn: number[]; cc: string[]; org: string[] }
const emptyTable = (): AsnTable => ({ s: [], e: [], asn: [], cc: [], org: [] });

export class AsnDb {
  private readonly tables: Record<4 | 6, AsnTable> = { 4: emptyTable(), 6: emptyTable() };
  private readonly names = new Map<string, string>(); // chaînes partagées : le fichier répète les mêmes noms

  private intern(s: string) {
    const known = this.names.get(s);
    if (known !== undefined) return known;
    this.names.set(s, s);
    return s;
  }

  /** Ligne « début \t fin \t asn \t pays \t organisation » ; le fichier source est déjà trié. */
  addLine(line: string) {
    const c = line.split('\t');
    const asn = Number(c[2]);
    if (c.length < 5 || !asn) return;
    const v6 = c[0].includes(':');
    const t = this.tables[v6 ? 6 : 4];
    t.s.push(v6 ? v6Top64(c[0]) : v4ToInt(c[0]));
    t.e.push(v6 ? v6Top64(c[1]) : v4ToInt(c[1]));
    t.asn.push(asn);
    t.cc.push(this.intern(c[3] && c[3] !== 'None' ? c[3] : '??'));
    t.org.push(this.intern(c[4]));
  }

  lookup(ip: string): { asn: number; country: string; org: string } | undefined {
    const a = toAddr(ip);
    if (!a) return undefined;
    const t = this.tables[a.fam];
    const i = findRange(t.s, t.e, a.key);
    return i >= 0 ? { asn: t.asn[i], country: t.cc[i], org: t.org[i] } : undefined;
  }
}

/* ---------------- Classement ---------------- */

const HOSTING_ASNS = new Map<number, string>([
  [16509, 'Amazon AWS'], [14618, 'Amazon AWS'], [15169, 'Google'], [396982, 'Google Cloud'], [8075, 'Microsoft'], [14061, 'DigitalOcean'],
  [24940, 'Hetzner'], [16276, 'OVHcloud'], [63949, 'Linode / Akamai'], [20473, 'Vultr'], [51167, 'Contabo'], [60781, 'Leaseweb'],
  [9009, 'M247'], [13335, 'Cloudflare'], [132203, 'Tencent Cloud'], [45090, 'Tencent Cloud'], [37963, 'Alibaba Cloud'],
  [45102, 'Alibaba Cloud'], [31898, 'Oracle Cloud'], [36351, 'IBM Cloud'], [12876, 'Scaleway'], [16625, 'Akamai'], [20940, 'Akamai'],
  [54113, 'Fastly'], [26496, 'GoDaddy'], [8560, 'IONOS'], [47583, 'Hostinger'], [60068, 'Datacamp / CDN77'],
]);
/** Opérateurs 100 % mobiles (la plupart des opérateurs mélangent fixe et mobile dans un même ASN). */
const MOBILE_ASNS = new Map<number, string>([
  [21928, 'T-Mobile USA'], [22394, 'Verizon Wireless'], [6167, 'Verizon Wireless'], [20057, 'AT&T Mobility'], [10507, 'Sprint PCS'],
]);
const HOSTING_RE = /\b(hosting|hosted|host|cloud|servers?|data ?cent(er|re)s?|dedicated|vps|vds|colo(cation)?|cdn|hetzner|ovh|digitalocean|amazon|aws|azure|linode|akamai|vultr|contabo|leaseweb|m247|scaleway|cloudflare|oracle|alibaba|tencent|ionos|equinix)\b/i;
const MOBILE_RE = /\b(mobile|mobil|wireless|cellular|lte|gsm|3g|4g|5g)\b/i;

export interface Signals {
  override?: IpType;
  providerName?: string;
  providerType?: IpType;
  asn?: number;
  org?: string;
  /** Catégorie ipverse de l'ASN : h = hébergeur, i = opérateur. */
  category?: string;
  inVpnList?: boolean;
  inDcList?: boolean;
}

export function classify(s: Signals): Verdict | undefined {
  const v = (type: IpType, confidence: Confidence, reason: Reason, provider?: string): Verdict => ({ type, confidence, reason, provider });
  if (s.override) return v(s.override, 'high', 'override');
  if (s.providerName) return v(s.providerType ?? 'datacenter', 'high', 'provider_range', s.providerName);
  if (s.asn !== undefined) {
    const mobile = MOBILE_ASNS.get(s.asn);
    if (mobile) return v('mobile', 'high', 'mobile_asn', mobile);
    const hosting = HOSTING_ASNS.get(s.asn);
    if (hosting) return v('datacenter', 'high', 'hosting_asn', hosting);
  }
  if (s.inVpnList) return v('datacenter', 'medium', 'vpn_list');
  if (s.inDcList) return v('datacenter', 'medium', 'dc_list');
  if (s.org) {
    if (s.category === 'h') return v('datacenter', 'medium', 'asn_category');
    // « opérateur » neutralise le mot-clé hébergeur : les noms d'opérateurs sont souvent trompeurs.
    if (s.category !== 'i' && HOSTING_RE.test(s.org)) return v('datacenter', 'medium', 'keyword');
    if (MOBILE_RE.test(s.org)) return v('mobile', 'medium', 'keyword');
  }
  return s.asn !== undefined ? v('residential', 'low', 'default') : undefined;
}

/* ---------------- Sources ---------------- */

export interface Source {
  id: string;
  url: string;
  kind: 'asn' | 'category' | 'ranges' | 'dc' | 'vpn' | 'proxy' | 'drop';
  /** kind = ranges : nom affiché, et extraction depuis le JSON (absent = fichier texte, une plage par ligne). */
  provider?: string;
  type?: IpType;
  json?: (j: any) => unknown[];
  /** Le nom du fichier change : le lien est lu dans la page officielle. */
  linkPattern?: RegExp;
  refreshDays?: number;
}

const prefixes = (j: any) => (j.prefixes ?? []).map((x: any) => x.ipv4Prefix ?? x.ipv6Prefix ?? x.ip_prefix);
const ranges = (id: string, provider: string, url: string, json?: (j: any) => unknown[], extra: Partial<Source> = {}): Source => ({
  id, provider, url, json, kind: 'ranges', ...extra,
});
const G = 'https://developers.google.com/static/search/apis/ipranges/';
const X4B = 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/';

export const SOURCES: Source[] = [
  { id: 'ip2asn', kind: 'asn', url: 'https://iptoasn.com/data/ip2asn-combined.tsv.gz' },
  { id: 'asn-category', kind: 'category', url: 'https://raw.githubusercontent.com/ipverse/as-metadata/master/as.json', refreshDays: 30 },
  ranges('aws', 'AWS', 'https://ip-ranges.amazonaws.com/ip-ranges.json', (j) => [
    ...(j.prefixes ?? []).map((x: any) => x.ip_prefix),
    ...(j.ipv6_prefixes ?? []).map((x: any) => x.ipv6_prefix),
  ]),
  ranges('gcp', 'Google Cloud', 'https://www.gstatic.com/ipranges/cloud.json', prefixes),
  ranges('azure', 'Microsoft Azure', 'https://www.microsoft.com/en-us/download/details.aspx?id=56519',
    (j) => (j.values ?? []).flatMap((x: any) => x.properties?.addressPrefixes ?? []),
    { linkPattern: /https:\/\/download\.microsoft\.com\/[^"\\ ]*ServiceTags_Public_\d+\.json/ }),
  ranges('m365', 'Microsoft 365', 'https://endpoints.office.com/endpoints/worldwide?clientrequestid=b10c5ed1-bad1-445f-b386-b919946339a7',
    (j) => j.flatMap((x: any) => x.ips ?? [])),
  ranges('oracle', 'Oracle Cloud', 'https://docs.oracle.com/iaas/tools/public_ip_ranges.json',
    (j) => (j.regions ?? []).flatMap((r: any) => (r.cidrs ?? []).map((c: any) => c.cidr))),
  ranges('google', 'Google', 'https://www.gstatic.com/ipranges/goog.json', prefixes),
  ranges('cloudflare4', 'Cloudflare', 'https://www.cloudflare.com/ips-v4'),
  ranges('cloudflare6', 'Cloudflare', 'https://www.cloudflare.com/ips-v6'),
  ranges('cloudfront', 'Amazon CloudFront', 'https://d7uri8nf7uskq.cloudfront.net/tools/list-cloudfront-ips',
    (j) => [...(j.CLOUDFRONT_GLOBAL_IP_LIST ?? []), ...(j.CLOUDFRONT_REGIONAL_EDGE_IP_LIST ?? [])]),
  ranges('digitalocean', 'DigitalOcean', 'https://digitalocean.com/geo/google.csv'),
  ranges('linode', 'Linode (Akamai)', 'https://geoip.linode.com/'),
  ranges('vultr', 'Vultr', 'https://geofeed.constant.com/?json', (j) => (j.subnets ?? []).map((x: any) => x.ip_prefix)),
  ranges('fastly', 'Fastly', 'https://api.fastly.com/public-ip-list', (j) => [...(j.addresses ?? []), ...(j.ipv6_addresses ?? [])]),
  ranges('github', 'GitHub Actions', 'https://api.github.com/meta', (j) => j.actions ?? []),
  ranges('atlassian', 'Atlassian', 'https://ip-ranges.atlassian.com/', (j) => (j.items ?? []).map((x: any) => x.cidr)),
  ranges('salesforce', 'Salesforce', 'https://ip-ranges.salesforce.com/ip-ranges.json', (j) => (j.prefixes ?? []).flatMap((x: any) => x.ip_prefix ?? [])),
  ranges('datadog', 'Datadog', 'https://ip-ranges.datadoghq.com/',
    (j) => Object.values<any>(j).flatMap((x) => [...(x?.prefixes_ipv4 ?? []), ...(x?.prefixes_ipv6 ?? [])])),
  ranges('zscaler', 'Zscaler', 'https://config.zscaler.com/api/zscaler.net/cenr/json',
    (j) => Object.values<any>(j['zscaler.net'] ?? {}).flatMap((c) => Object.values<any>(c).flatMap((city) => city.map((x: any) => x.range)))),
  ranges('icloud', 'iCloud Private Relay', 'https://mask-api.icloud.com/egress-ip-ranges.csv'),
  ranges('mullvad', 'Mullvad VPN', 'https://api.mullvad.net/www/relays/all/', (j) => j.flatMap((r: any) => [r.ipv4_addr_in, r.ipv6_addr_in])),
  ranges('airvpn', 'AirVPN', 'https://airvpn.org/api/status/',
    (j) => (j.servers ?? []).flatMap((x: any) => [1, 2, 3, 4].flatMap((n) => [x['ip_v4_in' + n], x['ip_v6_in' + n]]))),
  ranges('nordvpn', 'NordVPN', 'https://api.nordvpn.com/v1/servers?limit=0', (j) => j.flatMap((s: any) => [s.station, s.ipv6_station]), { refreshDays: 30 }),
  ranges('tor', 'Tor (sortie)', 'https://check.torproject.org/torbulkexitlist'),
  // Accès internet par satellite : des abonnés, pas un hébergeur.
  ranges('starlink', 'Starlink', 'https://geoip.starlinkisp.net/feed.csv', undefined, { type: 'residential' }),
  ranges('googlebot', 'Googlebot', G + 'googlebot.json', prefixes),
  ranges('bingbot', 'Bingbot', 'https://www.bing.com/toolbox/bingbot.json', prefixes),
  ranges('gptbot', 'Robot OpenAI', 'https://openai.com/gptbot.json', prefixes),
  ranges('applebot', 'Applebot', 'https://search.developer.apple.com/applebot.json', prefixes),
  { id: 'x4b-dc', kind: 'dc', url: X4B + 'datacenter/ipv4.txt' },
  { id: 'x4b-vpn', kind: 'vpn', url: X4B + 'vpn/ipv4.txt' },
  { id: 'firehol-proxies', kind: 'proxy', url: 'https://raw.githubusercontent.com/firehol/blocklist-ipsets/master/firehol_proxies.netset' },
  { id: 'spamhaus-drop', kind: 'drop', url: 'https://www.spamhaus.org/drop/drop_v4.json' },
];

export const sourceFile = (dir: string, s: Source) => path.join(dir, s.id + (s.kind === 'asn' ? '.tsv.gz' : '.dat'));

/** Plages d'un fichier « ranges » : JSON via l'extracteur, sinon premier champ de chaque ligne. */
export function extractRanges(s: Source, body: string): string[] {
  if (s.json) return s.json(JSON.parse(body)).filter((x): x is string => typeof x === 'string' && x !== '');
  return body
    .split(/\r?\n/)
    .map((l) => l.replace(/[#;].*$/, '').split(/[,\s]/)[0].trim())
    .filter((x) => toRange(x) !== null);
}

/** Réduit ipverse (~70 Mo) à « asn,h|i ». */
export function compactCategories(body: string): string {
  return (JSON.parse(body) as any[])
    .map((x) => {
      const c = x?.metadata?.category;
      return x?.asn && (c === 'hosting' || c === 'isp') ? `${x.asn},${c === 'hosting' ? 'h' : 'i'}` : '';
    })
    .filter(Boolean)
    .join('\n');
}

/* ---------------- Base chargée ---------------- */

const TYPES: IpType[] = ['residential', 'datacenter', 'mobile'];

export class IpIntelDb {
  private asn = new AsnDb();
  private providers = new RangeMap<Source>();
  private overrides = new RangeMap<IpType>();
  private asnOverrides = new Map<number, IpType>();
  private categories = new Map<number, string>();
  private bulk: Partial<Record<'dc' | 'vpn' | IpListFlag, ReturnType<typeof parseBulkV4>>> = {};
  readonly errors: string[] = [];

  /** Charge tout ce qui est présent dans `dir` ; un fichier illisible est signalé et ignoré. */
  static async load(dir: string): Promise<IpIntelDb> {
    const db = new IpIntelDb();
    for (const s of SOURCES) {
      const file = sourceFile(dir, s);
      if (!fs.existsSync(file)) continue;
      try {
        if (s.kind === 'asn') {
          const text = zlib.gunzipSync(await fs.promises.readFile(file));
          const rl = readline.createInterface({ input: Readable.from([text]), crlfDelay: Infinity });
          for await (const line of rl) db.asn.addLine(line);
          continue;
        }
        const body = await fs.promises.readFile(file, 'utf8');
        if (s.kind === 'ranges') {
          for (const r of extractRanges(s, body)) db.providers.add(r, s);
        } else if (s.kind === 'category') {
          for (const l of body.split('\n')) {
            const [n, c] = l.split(',');
            if (c) db.categories.set(Number(n), c);
          }
        } else {
          db.bulk[s.kind] = parseBulkV4(body);
        }
      } catch (e) {
        db.errors.push(`${s.id} : ${(e as Error).message}`);
      }
    }
    // Règles personnelles, prioritaires : « AS12345,mobile » ou « 1.2.3.0/24,datacenter ».
    try {
      for (const raw of fs.readFileSync(path.join(dir, 'overrides.csv'), 'utf8').split(/\r?\n/)) {
        const [key, type] = raw.replace(/#.*$/, '').split(/[,;\t]/).map((x) => x.trim().toLowerCase());
        if (!key || !TYPES.includes(type as IpType)) continue;
        const m = key.match(/^as(\d+)$/);
        if (m) db.asnOverrides.set(Number(m[1]), type as IpType);
        else db.overrides.add(key, type as IpType);
      }
    } catch {
      /* fichier facultatif */
    }
    db.providers.build();
    db.overrides.build();
    return db;
  }

  lookup(ip: string): IpIntel {
    const a = this.asn.lookup(ip);
    const provider = this.providers.lookup(ip);
    const verdict = classify({
      override: this.overrides.lookup(ip) ?? (a ? this.asnOverrides.get(a.asn) : undefined),
      providerName: provider?.provider,
      providerType: provider?.type,
      asn: a?.asn,
      org: a?.org,
      category: a ? this.categories.get(a.asn) : undefined,
      inVpnList: this.bulk.vpn?.has(ip),
      inDcList: this.bulk.dc?.has(ip),
    });
    return { ...verdict, asn: a?.asn, country: a?.country, org: a?.org, lists: (['proxy', 'drop'] as const).filter((k) => this.bulk[k]?.has(ip)) };
  }
}

/* ---------------- Téléchargement ---------------- */

const MAX_BYTES = 200_000_000;

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000), headers: { 'User-Agent': 'UHQ-Panel-ip-intel' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('fichier trop volumineux');
  return buf;
}

/** Contrôle avant d'écrire : une page d'erreur ne remplace jamais une base valide. Retourne ce qui sera écrit. */
function prepare(s: Source, data: Buffer): Buffer {
  if (s.kind === 'asn') {
    if (data[0] !== 0x1f || data[1] !== 0x8b) throw new Error('pas un fichier gzip');
    return data;
  }
  const text = data.toString('utf8');
  if (s.kind === 'category') {
    const compact = compactCategories(text);
    if (!compact) throw new Error('aucune catégorie');
    return Buffer.from(compact);
  }
  const found = s.kind === 'ranges' ? extractRanges(s, text).length : parseBulkV4(text).addresses;
  if (!found) throw new Error('aucune plage reconnue');
  return data;
}

/** Télécharge les sources absentes ou périmées, écriture atomique. */
export async function updateSources(dir: string, { force = false }: { force?: boolean } = {}) {
  await fs.promises.mkdir(dir, { recursive: true });
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const s of SOURCES) {
    const file = sourceFile(dir, s);
    const age = fs.existsSync(file) ? Date.now() - fs.statSync(file).mtimeMs : Infinity;
    if (!force && age < (s.refreshDays ?? 7) * 86_400_000) continue;
    try {
      let url = s.url;
      if (s.linkPattern) {
        url = (await download(url)).toString('utf8').match(s.linkPattern)?.[0] ?? '';
        if (!url) throw new Error('lien de téléchargement introuvable');
      }
      await fs.promises.writeFile(file + '.tmp', prepare(s, await download(url)));
      await fs.promises.rename(file + '.tmp', file);
      results.push({ id: s.id, ok: true });
    } catch (e) {
      results.push({ id: s.id, ok: false, error: (e as Error).message.slice(0, 160) });
    }
  }
  return results;
}
