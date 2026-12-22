import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ChildProcess, execFile, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { PrismaService } from '../../database/prisma.service';
import { SettingsService } from '../../config/settings.service';
import { shardFaultyIndexes } from './shard-log';
import { ParsedVpn, VpnKind, parseSubscription, validEndpoint, parseVpnText, protocolLabel, singBoxConfig, singBoxShardConfig } from './configs';
import { isPrivateIp } from '../../common/utils/ip-range';
import * as dns from 'dns/promises';
import { startSocksServer } from './socks-server';
import { fetchVpnGate, pickVpnGate } from './vpngate';
import { splitSourceUrls } from './source-url';

type State = 'starting' | 'up' | 'down' | 'error';

interface Tunnel {
  id: string;
  kind: VpnKind;
  config: string;
  slot: number;
  state: State;
  error?: string;
  port?: number;
  exitIp?: string;
  latencyMs?: number;
  startedAt?: number;
  lastCheck?: number;
  fails: number;
  nextTryAt: number;
  proc?: ChildProcess;
  socks?: net.Server;
  tunIp?: string;
  dev?: string;
  log: string[];
  /** Écarté car un autre tunnel actif sort déjà par cette IP (repris dès que celui-ci tombe). */
  dupIp?: string;
  /** sing-box : processus partagé avec d'autres tunnels (cf. VpnService.startShard). */
  shard?: Shard;
}

/** Un processus sing-box qui porte plusieurs tunnels (un port SOCKS5 local chacun). */
interface Shard {
  id: string;
  proc: ChildProcess;
  file: string;
  members: Set<string>;
  alive: boolean;
  bootedAt: number;
}

export interface VpnSource {
  id: string;
  provider: 'vpngate' | 'url';
  countries: string[];
  perCountry: number;
  pool: string;
  enabled: boolean;
  /** provider « url » : page / liste / abonnement publiant des configurations en clair (https). */
  url?: string;
  /** provider « url » : nombre maximum de VPN gardés pour cette source. */
  max?: number;
  /** Durée de vie en jours (0 / absent = jamais) : un VPN est retiré N jours après la dernière fois où la source l'a publié. */
  expiresDays?: number;
}

/** URL unique d'un VPN (dédoublonnage) — identique pour une même configuration. */
export function vpnUrlOf(it: { kind: string; host: string; port: number; config: string }): string {
  const hash = crypto.createHash('sha1').update(it.config).digest('hex').slice(0, 8);
  return `vpn://${it.kind}/${it.host}:${it.port}/${hash}`;
}

/** Limite d'un import : 0 = tout (plafond de sécurité 50 000), sinon 1..50 000. */
export function importLimit(v: unknown, def: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  if (n <= 0) return 0;
  return Math.min(50_000, Math.floor(n));
}

/** Mélange (Fisher-Yates) : une liste publique de milliers de configurations dont beaucoup sont mortes — on en tire au hasard, jamais toujours les mêmes premières. */
function shuffled<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Une ou plusieurs adresses (liens GitHub « blob » convertis en fichier brut) → textes concaténés. Une adresse en échec fait échouer l'ensemble seulement si aucune ne répond. */
export async function fetchSourceText(input: string): Promise<string> {
  const urls = splitSourceUrls(input);
  if (urls.length === 0) throw new Error('URL https requise');
  const texts: string[] = [];
  let lastErr: Error | null = null;
  for (const u of urls) {
    try {
      texts.push(await fetchPublicText(u));
    } catch (e) {
      lastErr = e as Error;
    }
  }
  if (texts.length === 0) throw lastErr ?? new Error('aucune réponse');
  return texts.join('\n');
}

/** Récupère un texte (https uniquement, ≤ 15 Mo, adresses publiques seulement, redirections revérifiées) : jamais d'accès au réseau interne. */
export async function fetchPublicText(startUrl: string): Promise<string> {
  let url = startUrl;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error('URL https requise');
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address) || a.address === '127.0.0.1' || a.address === '::1' || /^(fe80|fc|fd)/i.test(a.address) || a.address.startsWith('169.254.'))) {
      throw new Error('adresse non publique refusée');
    }
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'Mozilla/5.0 UHQ-Panel', Accept: 'text/plain,text/html,*/*' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 15_000_000) throw new Error("réponse trop volumineuse");
    return buf.toString('utf8');
  }
  throw new Error('trop de redirections');
}

const HELPER = '/usr/local/bin/uhq-vpn-helper';
/** Démarrages (essais) simultanés autorisés au-delà du plafond de tunnels actifs. */
const PROBE_EXTRA = 4;
/** Processus sing-box partagés démarrés en même temps au plus. */
const MAX_SHARD_STARTS = 3;
/** Essais de connexion (sondes) simultanés, tous processus confondus : un serveur mort ne coûte qu'une place pendant PROBE_START_MS. */
const PROBE_CONCURRENCY = 150;
const PROBE_START_MS = 8000;
/** Essais de démarrage d'un processus partagé quand un port local est pris. */
const PORT_ATTEMPTS = 10;
/** Tunnels en cours d'essai au plus (au moins MAX_SHARD_STARTS processus pleins, sinon les gros processus démarrent un par un). */
const MAX_STARTING = 600;
/** Santé : chaque tunnel actif est revérifié toutes les HEALTH_EVERY_MS, HEALTH_CONCURRENCY à la fois, sans bloquer les démarrages. */
const HEALTH_EVERY_MS = 120_000;
const HEALTH_CONCURRENCY = 50;
/** À grande échelle, plus de vérifications à la fois, pour qu'un passage complet reste de l'ordre de quelques minutes. */
const HEALTH_CONCURRENCY_MAX = 300;
/** Un doublon d'IP de sortie est réessayé après ce délai (l'IP d'un serveur peut changer), ou dès que le tunnel gardé tombe. */
const DUP_RETRY_MS = 2 * 3600_000;
/** Ancien processus gardé après regroupement, le temps que les connexions en cours se terminent. */
const DRAIN_MS = 60_000;
/** Échecs consécutifs inexpliqués d'un processus partagé avant de revenir (temporairement) à un processus par tunnel. */
const SHARD_FAIL_LIMIT = 3;
/** En mode de repli, tunnels sing-box individuels actifs au plus (un processus chacun ≈ 50 Mo). */
const LEGACY_FALLBACK_MAX = 25;
/** Emplacements OpenVPN (tunnel noyau) : périphérique uvpnN, table de routage OVPN_TABLE+N, règle de priorité OVPN_PRIO+N. */
const OVPN_SLOTS = 2000;
const OVPN_TABLE = 10000;
const OVPN_PRIO = 20000;
/** Plafond de tunnels simultanés (réglage vpnMaxTunnels). OpenVPN : OVPN_SLOTS emplacements de routage au plus. */
export const MAX_TUNNELS = 50_000;
/** Tunnels V2Ray / WireGuard par processus sing-box, au plus (moins de processus = moins de RAM). */
export const MAX_SHARD_SIZE = 500;
/** Commande privilégiée : uniquement l'aide validée (sudo), jamais un binaire arbitraire. */
const helper = (args: string[], timeout = 8000) => run('sudo', ['-n', HELPER, ...args], timeout);

const run = (cmd: string, args: string[], timeout = 8000): Promise<{ ok: boolean; out: string }> =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}`.trim() }));
  });

/** Sonde l'IP de sortie à travers un SOCKS5 local : renvoie code pays + IP + latence. */
function probeThroughSocks(port: number, timeoutMs = 15000): Promise<{ country: string; ip: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const s = net.connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error('timeout'));
    }, timeoutMs);
    const fail = (e: Error) => {
      clearTimeout(timer);
      s.destroy();
      reject(e);
    };
    let stage = 0;
    let buf = Buffer.alloc(0);
    // Réponse validée : une vraie IP + un code pays. Un serveur qui renvoie une page HTML (« 400 Bad Request », portail…) intercepte le
    // trafic au lieu de le relayer : ce n'est PAS un VPN utilisable (avant : marqué actif avec « <html> » comme IP de sortie).
    const finish = (cc: string | undefined, ip: string) => {
      clearTimeout(timer);
      s.destroy();
      const addr = ip.trim();
      const country = (cc || '').trim().toUpperCase();
      if (!net.isIP(addr) || !/^[A-Z]{2}$/.test(country)) return reject(new Error('réponse invalide (trafic intercepté)'));
      resolve({ country, ip: addr, ms: Date.now() - t0 });
    };
    s.on('error', fail);
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        if (buf[1] !== 0) return fail(new Error('socks refused'));
        buf = buf.subarray(2);
        stage = 1;
        const host = Buffer.from('ip-api.com');
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([0, 80])]));
      }
      if (stage === 1 && buf.length >= 10) {
        if (buf[1] !== 0) return fail(new Error(`socks connect failed (${buf[1]})`));
        buf = Buffer.alloc(0);
        stage = 2;
        s.write('GET /line?fields=countryCode,query HTTP/1.1\r\nHost: ip-api.com\r\nConnection: close\r\n\r\n');
      } else if (stage === 2) {
        const txt = buf.toString('utf8');
        const body = txt.split('\r\n\r\n')[1];
        if (body !== undefined && /\n/.test(body.trim() ? body : '') ) {
          const [cc, ip] = body.trim().split(/\r?\n/);
          if (ip) {
            clearTimeout(timer);
            s.destroy();
            return finish(cc, ip);
          }
        }
      }
    });
    s.on('close', () => {
      if (stage === 2) {
        const body = buf.toString('utf8').split('\r\n\r\n')[1]?.trim() ?? '';
        const [cc, ip] = body.split(/\r?\n/);
        if (ip) {
          clearTimeout(timer);
          return finish(cc, ip);
        }
      }
      fail(new Error('no answer'));
    });
  });
}

/**
 * Gestionnaire de tunnels VPN. Chaque ligne BackendProxy avec `vpnKind` est un VPN qui devient un proxy SOCKS5 LOCAL (127.0.0.1:port) :
 *  - OpenVPN : tunnel noyau (nécessite NET_ADMIN + /dev/net/tun) ; routage par adresse SOURCE → le serveur SOCKS lie ses connexions
 *    à l'IP du tunnel, ce qui permet plusieurs tunnels simultanés avec chacun SON IP de sortie ;
 *  - WireGuard / V2Ray (vless, vmess, trojan, ss, hysteria2) : sing-box, en espace utilisateur, sans privilèges.
 * Le moteur ne connaît que des proxies : il demande `endpointFor(id)` pour savoir où se connecter.
 */
@Injectable()
export class VpnService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VpnService.name);
  private readonly tunnels = new Map<string, Tunnel>();
  private readonly shards = new Map<string, Shard>();
  /** Après un échec inexpliqué d'un processus partagé : retour temporaire au démarrage d'un processus par tunnel. */
  private shardsDisabledUntil = 0;
  /** Ports locaux déjà donnés à un processus partagé (vivant ou en démarrage) : deux démarrages simultanés ne reçoivent jamais le même. */
  private readonly reservedPorts = new Set<number>();
  private shardStarts = 0;
  private shardFailStreak = 0;
  private probes = 0;
  private readonly probeQueue: (() => void)[] = [];
  private healthBusy = false;
  private compacting = false;
  private readonly draining = new Set<Shard>();
  private exitShares: { at: number; map: Map<string, number> } = { at: 0, map: new Map() };
  private timer?: NodeJS.Timeout;
  private syncTimer?: NodeJS.Timeout;
  private busy = false;
  private caps: { at: number; value: Record<string, any> } | null = null;
  private readonly dir = path.join(process.env.DATA_DIR || os.tmpdir(), 'vpn');

  constructor(private readonly prisma: PrismaService, private readonly settings: SettingsService) {}

  onModuleInit() {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    } catch (e) {
      this.logger.warn(`Dossier VPN inaccessible (${this.dir}) : ${(e as Error).message}`);
    }
    // Premier passage après le démarrage (base prête), puis toutes les 15 s ; resynchronisation des sources toutes les 30 min.
    setTimeout(() => void this.tick(), 20_000).unref();
    this.timer = setInterval(() => void this.tick(), 15_000);
    this.timer.unref();
    this.syncTimer = setInterval(() => void this.syncSources().catch((e) => this.logger.warn(`Sources VPN : ${e.message}`)), 30 * 60_000);
    this.syncTimer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    await Promise.all([...this.tunnels.keys()].map((id) => this.stop(id)));
    for (const sh of [...this.shards.values(), ...this.draining]) this.killShard(sh);
  }

  // ───────────────────────────── Capacités ─────────────────────────────

  async capabilities(force = false): Promise<Record<string, any>> {
    if (!force && this.caps) {
      // Valeur connue rendue tout de suite ; si elle est ancienne, rafraîchie en arrière-plan (la fenêtre VPN n'attend pas).
      if (Date.now() - this.caps.at >= 60_000) {
        this.caps.at = Date.now();
        void this.capabilities(true);
      }
      return { ...this.caps.value, maxTunnels: this.settings.getNumber('vpnMaxTunnels') };
    }
    const which = async (bin: string) => (await run('sh', ['-c', `command -v ${bin}`])).ok;
    const tun = fs.existsSync('/dev/net/tun');
    const [openvpn, singbox] = await Promise.all([which('openvpn'), which('sing-box')]);
    const netAdmin = fs.existsSync(HELPER) && (await helper(['probe'])).ok;
    const value = {
      openvpn: openvpn && tun && netAdmin,
      singbox,
      details: { openvpnBinary: openvpn, tunDevice: tun, netAdmin, singboxBinary: singbox },
      maxTunnels: this.settings.getNumber('vpnMaxTunnels'),
    };
    this.caps = { at: Date.now(), value };
    return value;
  }

  // ───────────────────────────── API pour le moteur ─────────────────────────────

  /** Où se connecter pour utiliser ce VPN (SOCKS5 local), ou null s'il n'est pas prêt. */
  endpointFor(id: string): { host: string; port: number } | null {
    const t = this.tunnels.get(id);
    return t && t.state === 'up' && t.port ? { host: '127.0.0.1', port: t.port } : null;
  }

  /** IP de sortie d'un tunnel actif (le moteur fait tourner les IP, pas seulement les configurations). */
  exitIpOf(id: string): string | undefined {
    const t = this.tunnels.get(id);
    return t?.state === 'up' ? t.exitIp : undefined;
  }

  /** Nombre de tunnels actifs qui sortent par cette IP (recalculé toutes les 5 s au plus). */
  exitShare(ip: string): number {
    if (Date.now() - this.exitShares.at > 5000) {
      const map = new Map<string, number>();
      for (const t of this.tunnels.values()) if (t.state === 'up' && t.exitIp) map.set(t.exitIp, (map.get(t.exitIp) ?? 0) + 1);
      this.exitShares = { at: Date.now(), map };
    }
    return this.exitShares.map.get(ip) || 1;
  }

  /** Résumé pour le panel : compteurs + un échantillon (des dizaines de milliers de lignes figeaient la fenêtre). */
  summary(limit = 100) {
    let up = 0, starting = 0, total = 0, duplicates = 0;
    const exits = new Set<string>();
    const shown: Record<'up' | 'starting' | 'other', Tunnel[]> = { up: [], starting: [], other: [] };
    for (const t of this.tunnels.values()) {
      total += 1;
      if (t.dupIp) duplicates += 1;
      if (t.state === 'up') {
        up += 1;
        if (t.exitIp) exits.add(t.exitIp);
      } else if (t.state === 'starting') starting += 1;
      const k = t.state === 'up' || t.state === 'starting' ? t.state : 'other';
      if (shown[k].length < limit) shown[k].push(t);
    }
    const tunnels = [...shown.up, ...shown.starting, ...shown.other].slice(0, limit).map((t) => ({
      id: t.id, kind: t.kind, state: t.state, error: t.error, exitIp: t.exitIp, latencyMs: t.latencyMs, startedAt: t.startedAt, fails: t.fails,
    }));
    return { counts: { up, starting, total, exitIps: exits.size, duplicates }, tunnels };
  }

  states() {
    return [...this.tunnels.values()].map((t) => ({
      id: t.id, kind: t.kind, state: t.state, error: t.error, exitIp: t.exitIp, latencyMs: t.latencyMs, startedAt: t.startedAt, fails: t.fails,
    }));
  }

  // ───────────────────────────── Import ─────────────────────────────

  /** Crée (ou ignore si déjà présent) les lignes de proxies correspondantes. Renvoie le nombre de nouveaux VPN. */
  async importConfigs(
    items: (ParsedVpn & { country?: string })[],
    opts: { pool?: string | null; provider: string; sourceId?: string; expiresDays?: number },
  ): Promise<number> {
    let created = 0;
    const days = Math.min(3650, Math.max(0, Number(opts.expiresDays) || 0));
    const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000) : null;
    // Par lots (milliers de configurations d'une liste publique) : une requête de lecture et une d'insertion par lot, pas une par ligne.
    const CH = 500;
    for (let i = 0; i < items.length; i += CH) {
      // Garde-fou : une seule ligne sans port valide ferait échouer tout le lot (Prisma « Argument `port` is missing »).
      const chunk = items.slice(i, i + CH).filter((it) => validEndpoint(it.host, it.port));
      const urls = chunk.map((it) => vpnUrlOf(it));
      const existing = await this.prisma.backendProxy.findMany({ where: { url: { in: urls } }, select: { id: true, url: true } });
      const known = new Map(existing.map((e) => [e.url, e.id]));
      // Toujours publié par la source : la durée de vie repart de zéro — UNIQUEMENT pour les lignes de CETTE source (jamais un VPN permanent importé à la main ou par une autre source).
      if (expiresAt && opts.sourceId && known.size) {
        await this.prisma.backendProxy.updateMany({ where: { id: { in: [...known.values()] }, tags: `vpnsrc:${opts.sourceId}` }, data: { vpnExpiresAt: expiresAt } }).catch(() => undefined);
      }
      const fresh = chunk
        .map((it, k) => ({ it, url: urls[k] }))
        .filter((x) => !known.has(x.url))
        .map(({ it, url }) => ({
          id: crypto.randomUUID(),
          url,
          protocol: protocolLabel(it.kind, it.config),
          ip: it.host,
          port: it.port,
          country: it.country?.toUpperCase() || null,
          provider: opts.provider,
          pool: opts.pool || null,
          isWorking: false,
          vpnKind: it.kind,
          vpnConfig: it.config,
          vpnExpiresAt: expiresAt,
          tags: opts.sourceId ? `vpnsrc:${opts.sourceId}` : null,
        }));
      if (fresh.length) {
        const r = await this.prisma.backendProxy.createMany({ data: fresh, skipDuplicates: true });
        created += r.count;
      }
    }
    return created;
  }

  /** Aperçu d'une source URL : combien de configurations par type (sans rien importer). */
  async previewUrl(url: string) {
    const parsed = parseSubscription(await fetchSourceText(url));
    const byKind: Record<string, number> = {};
    for (const p of parsed) {
      const k = protocolLabel(p.kind, p.config);
      byKind[k] = (byKind[k] ?? 0) + 1;
    }
    return { total: parsed.length, byKind, sample: parsed.slice(0, 5).map((p) => `${protocolLabel(p.kind, p.config)} ${p.host}:${p.port}`) };
  }

  async syncOneUrl(url: string, max: number, pool: string | null, sourceId?: string, expiresDays?: number): Promise<number> {
    const items = shuffled(parseSubscription(await fetchSourceText(url))).slice(0, max > 0 ? max : undefined);
    return this.importConfigs(items, { pool, provider: 'VPN', sourceId, expiresDays });
  }

  async importText(text: string, opts: { pool?: string | null; country?: string; expiresDays?: number }) {
    const parsed = parseVpnText(text);
    const n = await this.importConfigs(parsed.map((p) => ({ ...p, country: opts.country })), { pool: opts.pool, provider: 'VPN', expiresDays: opts.expiresDays });
    return { parsed: parsed.length, imported: n };
  }

  // ───────────────────────────── Sources automatiques ─────────────────────────────

  async setMaxTunnels(n: number): Promise<number> {
    const v = Math.min(MAX_TUNNELS, Math.max(1, Math.round(Number(n) || 100)));
    await this.settings.setMany({ vpnMaxTunnels: String(v) } as any);
    this.caps = null;
    return v;
  }

  getSources(): VpnSource[] {
    try {
      const v = JSON.parse(this.settings.get('vpnSources') || '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  async setSources(list: VpnSource[]) {
    // Une même liste ajoutée plusieurs fois (même adresse, même catégorie) ne doit être synchronisée qu'une fois.
    const seen = new Set<string>();
    const unique = list.filter((s) => {
      const key = s.provider === 'url' ? `url|${String(s.url ?? '').trim()}|${s.pool ?? ''}` : `gate|${[...(s.countries ?? [])].sort().join(',')}|${s.pool ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const clean = unique.slice(0, 20).map((s) => ({
      id: String(s.id || crypto.randomUUID()).slice(0, 40),
      provider: (s.provider === 'url' ? 'url' : 'vpngate') as 'vpngate' | 'url',
      url: s.provider === 'url' ? String(s.url ?? '').slice(0, 2000) : undefined,
      max: importLimit(s.max, 20),
      expiresDays: Math.min(3650, Math.max(0, Number(s.expiresDays) || 0)),
      countries: (s.countries ?? []).map((c) => String(c).toUpperCase().slice(0, 2)).filter(Boolean).slice(0, 60),
      perCountry: importLimit(s.perCountry, 3),
      pool: String(s.pool ?? '').slice(0, 80),
      enabled: s.enabled !== false,
    }));
    await this.settings.setMany({ vpnSources: JSON.stringify(clean) } as any);
    return clean;
  }

  /** Ajoute les nouveaux meilleurs serveurs de chaque source et retire ceux de la source qui ne répondent plus. */
  async syncSources(): Promise<{ added: number; removed: number }> {
    let added = 0;
    let removed = 0;
    const sources = this.getSources().filter((s) => s.enabled);
    if (sources.length === 0) return { added, removed };
    let gate: Awaited<ReturnType<typeof fetchVpnGate>> | null = null;
    for (const src of sources) {
      try {
        let items: (ParsedVpn & { country?: string })[];
        let provider: string;
        if (src.provider === 'url') {
          provider = 'VPN';
          const all = parseSubscription(await fetchSourceText(String(src.url)));
          const target = (src.max ?? 20) > 0 ? (src.max ?? 20) : Number.MAX_SAFE_INTEGER;
          const mine = await this.prisma.backendProxy.findMany({ where: { tags: `vpnsrc:${src.id}` }, select: { id: true, url: true, isWorking: true, failCount: true } });
          // 1) retire les VPN essayés et morts ; 2) comble jusqu'au plafond avec un tirage au hasard dans la liste (jamais les mêmes premiers) ;
          // 3) les VPN encore publiés et vivants voient leur durée de vie repartir (cf. importConfigs).
          const dead = mine.filter((r) => !r.isWorking && r.failCount >= 3);
          for (const r of dead) {
            await this.prisma.backendProxy.delete({ where: { id: r.id } }).catch(() => undefined);
            removed += 1;
          }
          const alive = new Set(mine.filter((r) => !dead.includes(r)).map((r) => r.url));
          const listed = new Map(all.map((i) => [vpnUrlOf(i), i]));
          const stillListed = [...alive].filter((u) => listed.has(u)).map((u) => listed.get(u)!);
          const fresh = shuffled(all.filter((i) => !alive.has(vpnUrlOf(i)))).slice(0, Math.max(0, target - alive.size));
          items = [...stillListed, ...fresh];
          added += await this.importConfigs(items, { pool: src.pool || null, provider, sourceId: src.id, expiresDays: src.expiresDays });
          continue;
        } else {
          provider = 'VPNGate';
          gate = gate ?? (await fetchVpnGate(true));
          items = pickVpnGate(gate, src.countries, src.perCountry).map((s) => ({ kind: 'openvpn' as const, config: s.config, host: s.ip, port: s.port, country: s.countryCode }));
        }
        added += await this.importConfigs(items, { pool: src.pool || null, provider, sourceId: src.id, expiresDays: src.expiresDays });
        const keep = new Set(items.map((i) => vpnUrlOf(i)));
        const mine = await this.prisma.backendProxy.findMany({ where: { tags: `vpnsrc:${src.id}` }, select: { id: true, url: true, isWorking: true } });
        for (const row of mine) {
          if (!keep.has(row.url) && !row.isWorking) {
            await this.prisma.backendProxy.delete({ where: { id: row.id } }).catch(() => undefined);
            removed += 1;
          }
        }
      } catch (e) {
        this.logger.warn(`Source VPN ${src.id} : ${(e as Error).message}`);
      }
    }
    if (added || removed) this.logger.log(`Sources VPN synchronisées : +${added} / -${removed}`);
    return { added, removed };
  }

  // ───────────────────────────── Supervision ─────────────────────────────

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.reconcile();
    } catch (e) {
      this.logger.warn(`Supervision VPN : ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private lastRotateAt = Date.now();
  private protoFixAt = 0;

  /** Un tunnel est-il actif (prêt à servir) ? Utilisé par le moteur : seuls les VPN réellement démarrés sont candidats. */
  isUp(id: string): boolean {
    return this.tunnels.get(id)?.state === 'up';
  }

  /**
   * Supervision par ROTATION : le pool peut contenir des milliers de VPN, mais seuls `vpnMaxTunnels` tournent en même temps (un tunnel =
   * un processus). Pour que TOUS servent à tour de rôle, une fraction des tunnels actifs (`vpnRotatePercent` %) est remplacée toutes les
   * `vpnRotateMinutes` minutes par ceux qui n'ont pas servi depuis le plus longtemps (les derniers connus vivants d'abord, puis les jamais
   * essayés). Un tunnel qui échoue est retenté avec un délai croissant ; les VPN morts sont essayés en dernier.
   */
  private async reconcile() {
    const caps = await this.capabilities();
    // Plafond : MAX_TUNNELS ; parmi eux, OVPN_SLOTS OpenVPN au plus (une table de routage + un périphérique chacun).
    const max = Math.min(MAX_TUNNELS, Math.max(0, this.settings.getNumber('vpnMaxTunnels')));
    const rotateMs = Math.max(0, this.settings.getNumber('vpnRotateMinutes')) * 60_000;
    const rotatePct = Math.min(100, Math.max(1, this.settings.getNumber('vpnRotatePercent') || 34));
    // Expiration automatique (abonnements / listes gratuites) : retiré du pool, le tunnel s'arrête au passage suivant.
    const expired = await this.prisma.backendProxy.deleteMany({ where: { vpnKind: { not: null }, vpnExpiresAt: { lt: new Date() } } }).catch(() => ({ count: 0 }));
    if (expired.count) this.logger.log(`${expired.count} VPN expiré(s) retiré(s) du pool.`);

    // Métadonnées de TOUS les VPN (sans la configuration, parfois volumineuse) : la configuration n'est lue que pour ceux qu'on démarre.
    const rows = await this.prisma.backendProxy.findMany({
      where: { vpnKind: { not: null }, archived: false, isBlacklisted: false },
      select: { id: true, ip: true, vpnKind: true, country: true, isWorking: true, failCount: true, lastChecked: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of [...this.tunnels.keys()]) if (!byId.has(id)) await this.stop(id);

    // Lignes créées avant la 2.10 : le Pool affichait « socks5 » (une fois par minute au plus, par lots).
    if (Date.now() - this.protoFixAt > 60_000) {
      this.protoFixAt = Date.now();
      const old = await this.prisma.backendProxy.findMany({ where: { vpnKind: { not: null }, protocol: 'socks5' }, select: { id: true, vpnKind: true, vpnConfig: true }, take: 100 });
      for (const r of old) {
        if (r.vpnConfig) await this.prisma.backendProxy.update({ where: { id: r.id }, data: { protocol: protocolLabel(r.vpnKind as VpnKind, r.vpnConfig) } }).catch(() => undefined);
      }
    }

    // Santé des tunnels actifs : en tâche de fond (vérifiés un par un, 2 000 tunnels bloquaient tout démarrage pendant des heures).
    void this.checkHealth(byId);
    void this.compact().catch((e) => this.logger.warn(`Regroupement VPN : ${(e as Error).message}`));

    const active = () => [...this.tunnels.values()].filter((t) => t.state === 'up' || t.state === 'starting');
    const eligible = () => {
      const upIps = new Set<string>();
      for (const t of this.tunnels.values()) if (t.state === 'up' && t.exitIp) upIps.add(t.exitIp);
      return rows.filter((r) => {
        const t = this.tunnels.get(r.id);
        if (t && (t.state === 'up' || t.state === 'starting')) return false;
        // Doublon : attend tant que son IP de sortie est déjà servie. Échec ordinaire : délai croissant.
        if (t && Date.now() < t.nextTryAt && (!t.dupIp || upIps.has(t.dupIp))) return false;
        return r.vpnKind === 'openvpn' ? caps.openvpn : caps.singbox;
      });
    };

    // Rotation : on libère de la place pour les VPN qui n'ont pas servi depuis longtemps.
    if (rotateMs > 0 && max > 0 && Date.now() - this.lastRotateAt >= rotateMs) {
      this.lastRotateAt = Date.now();
      const waiting = eligible().length;
      const n = Math.min(waiting, Math.ceil((max * rotatePct) / 100));
      if (n > 0) {
        const oldest = active()
          .filter((t) => t.state === 'up')
          .sort((x, y) => (x.startedAt ?? 0) - (y.startedAt ?? 0))
          .slice(0, n);
        for (const t of oldest) {
          await this.stop(t.id, true);
          t.fails = 0; // remplacé par la rotation (pas en échec) : repart propre
        }
        if (oldest.length) this.logger.log(`Rotation VPN : ${oldest.length} tunnel(s) remplacé(s) (${waiting} en attente).`);
      }
    }

    // Remplissage : priorité aux derniers connus vivants, puis jamais essayés, puis ceux en échec ; à égalité, le moins récemment utilisé.
    const tier = (r: (typeof rows)[number]) => (r.failCount >= 3 ? 3 : r.isWorking ? 0 : r.failCount === 0 ? 1 : 2);
    // Découverte : les essais (démarrages en cours) ont leur propre marge au-dessus du plafond de tunnels ACTIFS — sans elle, chaque
    // serveur mort bloquerait un emplacement jusqu'à 45 s et trouver les vivants parmi des milliers prendrait des heures. Un essai réussi
    // au-delà du plafond est marqué vivant puis arrêté aussitôt (il servira à son tour, par la rotation).
    const up = active().filter((t) => t.state === 'up').length;
    const starting = active().length - up;
    const full = up >= max;
    const size = Math.min(MAX_SHARD_SIZE, Math.max(1, Math.round(this.settings.getNumber('vpnShardSize') || 1)));
    // Plein : on continue seulement à DÉCOUVRIR des vivants (jamais essayés) avec la marge d'essais ; sinon on remplit les emplacements libres.
    const probeBudget = Math.min(Math.max(MAX_STARTING, size * MAX_SHARD_STARTS) - starting, (full ? PROBE_EXTRA : PROBE_EXTRA + (max - up)) - starting);
    // Démarrages par passage (15 s) : proportionnels au plafond (500 tunnels → 40 par passage), sinon des centaines de VPN mettent des heures à démarrer.
    const shardMode = Math.min(MAX_SHARD_SIZE, Math.max(1, Math.round(this.settings.getNumber('vpnShardSize') || 1))) > 1 && Date.now() >= this.shardsDisabledUntil;
    const perTick = Math.max(12, Math.min(80, Math.ceil(max / 12)));
    // Processus partagés : on démarre des processus PLEINS (un processus Go coûte ~50 Mo de base, que le lot soit petit ou grand),
    // et au plus MAX_SHARD_STARTS à la fois (sinon des dizaines de démarrages simultanés dépassent le délai et saturent le CPU).
    // Pas de petit processus tant que des essais sont en cours : on attend d'avoir de la place pour un lot plein.
    const free = shardMode
      ? this.shardStarts >= MAX_SHARD_STARTS || (probeBudget < size && starting > 0) ? 0 : Math.min(probeBudget, size * (MAX_SHARD_STARTS - this.shardStarts))
      : Math.min(probeBudget, perTick);
    if (free > 0 && max > 0) {
      // Diversité : à priorité égale, d'abord les serveurs qu'on n'utilise pas encore (une liste publique répète la même adresse des centaines de fois).
      const used = new Map<string, number>();
      for (const t of active()) {
        const ip = byId.get(t.id)?.ip;
        if (ip) used.set(ip, (used.get(ip) ?? 0) + 1);
      }
      const picks = eligible()
        .filter((r) => !full || (tier(r) >= 1 && tier(r) <= 2))
        .sort((x, y) => tier(x) - tier(y) || (x.lastChecked?.getTime() ?? 0) - (y.lastChecked?.getTime() ?? 0))
        .map((r, order) => {
          const rank = used.get(r.ip) ?? 0;
          used.set(r.ip, rank + 1);
          return { r, rank, order };
        })
        .sort((x, y) => tier(x.r) - tier(y.r) || x.rank - y.rank || x.order - y.order)
        .slice(0, free)
        .map((x) => x.r);
      if (picks.length) {
        const cfgs = await this.prisma.backendProxy.findMany({ where: { id: { in: picks.map((p) => p.id) } }, select: { id: true, vpnConfig: true } });
        const cfgBy = new Map(cfgs.map((c) => [c.id, c.vpnConfig]));
        const shardSize = Math.min(MAX_SHARD_SIZE, Math.max(1, Math.round(this.settings.getNumber('vpnShardSize') || 1)));
        const batch: { t: Tunnel; country: string | null }[] = [];
        const shardSizeWanted = shardSize;
        const legacyActive = () => [...this.tunnels.values()].filter((x) => x.kind !== 'openvpn' && !x.shard && (x.state === 'up' || x.state === 'starting')).length;
        for (const r of picks) {
          const config = cfgBy.get(r.id);
          if (!config) continue;
          let t = this.tunnels.get(r.id);
          if (!t) {
            t = { id: r.id, kind: r.vpnKind as VpnKind, config, slot: -1, state: 'down', fails: 0, nextTryAt: 0, log: [] };
            this.tunnels.set(r.id, t);
          } else {
            t.config = config;
          }
          // OpenVPN seul a besoin d'un emplacement de routage (OVPN_SLOTS max) ; attribué à CHAQUE démarrage
          // (un ancien numéro pouvait être repris entre-temps). WireGuard / V2Ray / SSH (sing-box) n'en utilisent pas : pas de limite de 100.
          if (t.kind === 'openvpn') {
            t.slot = this.freeSlot();
            if (t.slot >= OVPN_SLOTS) continue;
          } else t.slot = -1;
          // sing-box : regroupés dans des processus partagés (RAM) ; OpenVPN et le mode de repli : un processus par tunnel.
          if (t.kind !== 'openvpn' && shardSize > 1 && Date.now() >= this.shardsDisabledUntil) {
            t.state = 'starting';
            t.error = undefined;
            batch.push({ t, country: r.country });
          } else {
            // Repli (ou OpenVPN) : un processus par tunnel. Pendant un repli du mode partagé, on borne leur nombre.
            if (t.kind !== 'openvpn' && shardSizeWanted > 1 && legacyActive() >= LEGACY_FALLBACK_MAX) {
              t.state = 'down';
              continue;
            }
            void this.start(t, r.country, max);
          }
        }
        for (let i = 0; i < batch.length; i += shardSize) void this.startShard(batch.slice(i, i + shardSize), max);
      }
    }
  }

  private freeSlot(): number {
    const used = new Set([...this.tunnels.values()].filter((t) => t.kind === 'openvpn' && t.slot >= 0 && (t.state === 'up' || t.state === 'starting')).map((t) => t.slot));
    let i = 0;
    while (used.has(i)) i += 1;
    return i;
  }

  private async mark(id: string, working: boolean, ms?: number, country?: string | null, rowCountry?: string | null) {
    await this.prisma.backendProxy
      .update({
        where: { id },
        data: {
          isWorking: working,
          lastChecked: new Date(),
          ...(working ? { failCount: 0, successCount: { increment: 1 }, ...(ms != null ? { averageLatency: ms } : {}) } : { failCount: { increment: 1 } }),
          ...(working && country && !rowCountry ? { country } : {}),
        },
      })
      .catch(() => undefined);
  }

  private async checkHealth(byId: Map<string, { country: string | null }>) {
    if (this.healthBusy) return;
    this.healthBusy = true;
    try {
      const due = [...this.tunnels.values()].filter((t) => t.state === 'up' && Date.now() - (t.lastCheck ?? 0) > HEALTH_EVERY_MS);
      let next = 0;
      const worker = async () => {
        while (next < due.length) {
          const t = due[next++];
          if (t.state === 'up') await this.health(t, byId.get(t.id)?.country ?? null);
        }
      };
      await Promise.all(Array.from({ length: Math.min(HEALTH_CONCURRENCY_MAX, Math.max(HEALTH_CONCURRENCY, Math.ceil(due.length / 100)), due.length) }, worker));
    } finally {
      this.healthBusy = false;
    }
  }

  /** Sonde de démarrage, avec un plafond global d'essais simultanés. */
  private async startProbe(port: number) {
    if (this.probes >= PROBE_CONCURRENCY) await new Promise<void>((r) => this.probeQueue.push(r));
    else this.probes += 1;
    try {
      return await probeThroughSocks(port, PROBE_START_MS);
    } finally {
      const next = this.probeQueue.shift();
      if (next) next();
      else this.probes -= 1;
    }
  }

  /** Un autre tunnel actif sort-il déjà par cette IP ? */
  private isDuplicate(t: Tunnel, ip: string): boolean {
    for (const x of this.tunnels.values()) if (x !== t && x.state === 'up' && x.exitIp === ip) return true;
    return false;
  }

  /** Un seul tunnel par IP de sortie : le doublon est vivant mais arrêté, et laisse la place à un autre serveur. */
  private async retireDuplicate(t: Tunnel, ip: string, ms: number, country: string, rowCountry: string | null) {
    t.dupIp = ip;
    t.exitIp = ip;
    t.fails = 0;
    t.error = `doublon : IP de sortie ${ip} déjà servie`;
    t.nextTryAt = Date.now() + DUP_RETRY_MS;
    await this.stop(t.id, true);
    await this.mark(t.id, true, ms, country, rowCountry);
  }

  private async health(t: Tunnel, rowCountry: string | null) {
    t.lastCheck = Date.now();
    if (!t.port) return;
    try {
      const r = await probeThroughSocks(t.port);
      // L'IP de sortie a changé pour une IP déjà servie par un autre tunnel.
      if (r.ip !== t.exitIp && this.isDuplicate(t, r.ip)) return await this.retireDuplicate(t, r.ip, r.ms, r.country, rowCountry);
      t.exitIp = r.ip;
      t.latencyMs = r.ms;
      await this.mark(t.id, true, r.ms, r.country, rowCountry);
    } catch (e) {
      t.fails += 1;
      this.logger.warn(`VPN ${t.id.slice(0, 8)} injoignable (${(e as Error).message}) — essai ${t.fails}`);
      if (t.fails >= 3) {
        await this.stop(t.id, true);
        t.error = 'ne répond plus';
        t.state = 'error';
        t.nextTryAt = Date.now() + Math.min(10 * 60_000, 30_000 * 2 ** Math.min(t.fails, 5));
        await this.mark(t.id, false);
      }
    }
  }

  private async start(t: Tunnel, rowCountry: string | null, max = 100) {
    t.state = 'starting';
    t.error = undefined;
    t.log = [];
    try {
      if (t.kind === 'openvpn') await this.startOpenVpn(t);
      else await this.startSingBox(t);
      t.startedAt = Date.now();
      const r = await probeThroughSocks(t.port!);
      if (this.isDuplicate(t, r.ip)) return await this.retireDuplicate(t, r.ip, r.ms, r.country, rowCountry);
      t.dupIp = undefined;
      t.exitIp = r.ip;
      t.latencyMs = r.ms;
      t.state = 'up';
      t.fails = 0;
      t.lastCheck = Date.now();
      await this.mark(t.id, true, r.ms, r.country, rowCountry);
      this.logger.log(`VPN ${t.kind} ${t.id.slice(0, 8)} actif — IP de sortie ${r.ip} (${r.country}) en ${r.ms} ms`);
      // Essai réussi au-delà du plafond de tunnels actifs : connu vivant, on le libère (il reviendra par la rotation).
      if ([...this.tunnels.values()].filter((x) => x.state === 'up').length > max) {
        await this.stop(t.id, true);
        t.state = 'down';
      }
    } catch (e) {
      const msg = (e as Error).message;
      t.fails += 1;
      t.error = (t.log.filter((l) => /error|fail|refused|timeout|denied|AUTH/i.test(l)).pop() || msg).slice(0, 200);
      this.logger.warn(`VPN ${t.kind} ${t.id.slice(0, 8)} : démarrage échoué (${t.error})`);
      await this.stop(t.id, true);
      t.state = 'error';
      t.nextTryAt = Date.now() + Math.min(15 * 60_000, 60_000 * 2 ** Math.min(t.fails, 4));
      await this.mark(t.id, false);
      // Configuration illisible (clé mal encodée…) ou serveur qui intercepte le trafic : inutile de retenter, écarté pour de bon
      // (la source le retire à sa prochaine synchronisation).
      if (/configuration invalide|réponse invalide/.test(t.error ?? '')) {
        t.nextTryAt = Date.now() + 24 * 3600_000;
        await this.prisma.backendProxy.update({ where: { id: t.id }, data: { failCount: 99 } }).catch(() => undefined);
      }
      // Échec : on essaie TOUT DE SUITE un autre VPN au lieu d'attendre le prochain passage (15 s).
      const again = setTimeout(() => void this.tick(), 1000);
      again.unref();
    }
  }

  // ───────────────────────────── sing-box partagé (plusieurs tunnels, un processus) ─────────────────────────────

  /** `n` ports locaux libres (tous réservés en même temps, puis relâchés : jamais deux fois le même). */
  private async freePorts(n: number): Promise<number[]> {
    const servers: net.Server[] = [];
    const ports: number[] = [];
    try {
      while (ports.length < n) {
        const s = net.createServer();
        await new Promise<void>((resolve, reject) => {
          s.once('error', reject);
          s.listen(0, '127.0.0.1', () => resolve());
        });
        servers.push(s);
        // Un port déjà réservé reste ouvert jusqu'à la fin (le noyau ne le repropose pas) et n'est pas retenu.
        const port = (s.address() as net.AddressInfo).port;
        if (this.reservedPorts.has(port)) continue;
        this.reservedPorts.add(port);
        ports.push(port);
      }
    } finally {
      await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
    }
    return ports;
  }

  private portOpen(port: number): Promise<boolean> {
    return new Promise((res) => {
      const c = net.connect({ host: '127.0.0.1', port }, () => {
        c.destroy();
        res(true);
      });
      c.on('error', () => res(false));
    });
  }

  private killShard(sh: Shard) {
    if (!sh.alive) return;
    sh.alive = false;
    this.shards.delete(sh.id);
    if (sh.proc.exitCode === null) {
      sh.proc.kill('SIGTERM');
      const k = setTimeout(() => {
        if (sh.proc.exitCode === null) sh.proc.kill('SIGKILL');
      }, 1500);
      k.unref();
    }
    fs.rm(sh.file, { force: true }, () => undefined);
  }

  private failMember(t: Tunnel, msg: string, hard = false) {
    t.fails += 1;
    t.error = msg.slice(0, 200);
    t.log = [];
    t.state = 'error';
    t.port = undefined;
    t.nextTryAt = Date.now() + (hard ? 24 * 3600_000 : Math.min(15 * 60_000, 60_000 * 2 ** Math.min(t.fails, 4)));
    void this.mark(t.id, false);
    if (hard) void this.prisma.backendProxy.update({ where: { id: t.id }, data: { failCount: 99 } }).catch(() => undefined);
  }

  /**
   * Démarre un lot de tunnels sing-box dans UN processus. Une configuration refusée par sing-box (indice lu dans son journal) est écartée et le
   * processus relancé avec les autres ; un échec sans indice désactive le mode partagé pendant 10 min (retour à un processus par tunnel).
   */
  private async startShard(batch: { t: Tunnel; country: string | null }[], max: number) {
    this.shardStarts += 1;
    let booted = false;
    // La place de démarrage est rendue dès que le processus écoute : les sondes (lentes sur les serveurs morts) ne bloquent pas le lot suivant.
    const ready = () => {
      if (booted) return;
      booted = true;
      this.shardStarts -= 1;
      setTimeout(() => void this.tick(), 200).unref();
    };
    try {
      await this.startShardInner(batch, max, ready);
    } finally {
      if (!booted) this.shardStarts -= 1;
    }
  }

  private async startShardInner(batch: { t: Tunnel; country: string | null }[], max: number, ready: () => void) {
    let members = batch.filter((m) => {
      m.t.log = [];
      try {
        singBoxConfig(m.t.kind, m.t.config, 0); // validation individuelle (liens / WireGuard illisibles)
        return true;
      } catch (e) {
        this.failMember(m.t, `configuration invalide : ${(e as Error).message}`, true);
        return false;
      }
    });
    for (let attempt = 0; attempt < PORT_ATTEMPTS && members.length > 0; attempt++) {
      const log: string[] = [];
      try {
        const { sh, ports } = await this.bootShard(members.map((m) => m.t), log);
        members.forEach((m, i) => {
          m.t.shard = sh;
          m.t.port = ports[i];
          m.t.startedAt = Date.now();
        });
        ready();
        // Sonde de chaque tunnel (plafond global PROBE_CONCURRENCY) : seuls ceux qui répondent deviennent actifs.
        await Promise.all(members.map((m) => this.finishMember(m.t, m.country, max)));
        if (![...sh.members].some((mid) => this.tunnels.get(mid)?.state === 'up' || this.tunnels.get(mid)?.state === 'starting')) this.killShard(sh);
        this.shardFailStreak = 0;
        const again = setTimeout(() => void this.tick(), 1000);
        again.unref();
        return;
      } catch (e) {
        // Port local pris entre sa réservation et le démarrage (autre connexion sortante) : on retente aussitôt avec d'autres ports.
        // Plus le processus est gros, plus la collision est probable : davantage d'essais que pour les autres erreurs.
        if (/address already in use/i.test(log.join('\n')) && attempt < PORT_ATTEMPTS - 1) continue;
        const faulty = shardFaultyIndexes(log.join('\n'), members.length);
        if (faulty.length > 0 && attempt < 2) {
          const bad = new Set(faulty);
          members.forEach((m, i) => {
            if (bad.has(i)) this.failMember(m.t, (log.find((l) => l.includes(`out${i}`) || l.includes(`[${i}]`)) ?? (e as Error).message), true);
          });
          members = members.filter((_, i) => !bad.has(i));
          continue;
        }
        // Échec sans indice exploitable : réessai plus tard (charge passagère). Après plusieurs échecs de suite, retour temporaire à un
        // processus par tunnel (au plus LEGACY_FALLBACK_MAX actifs : ~50 Mo chacun).
        this.shardFailStreak += 1;
        this.logger.warn(`sing-box partagé (${members.length} tunnels) : ${(e as Error).message} — échec ${this.shardFailStreak}/${SHARD_FAIL_LIMIT}.`);
        if (this.shardFailStreak >= SHARD_FAIL_LIMIT) {
          this.shardsDisabledUntil = Date.now() + 10 * 60_000;
          this.shardFailStreak = 0;
        }
        for (const m of members) {
          m.t.state = 'down';
          m.t.shard = undefined;
          m.t.port = undefined;
          m.t.nextTryAt = Date.now() + 20_000;
        }
        return;
      }
    }
  }

  /** Lance un processus sing-box portant ces tunnels et attend l'ouverture de tous les ports. `log` reçoit sa sortie. */
  private async bootShard(tunnels: Tunnel[], log: string[]): Promise<{ sh: Shard; ports: number[] }> {
    const id = crypto.randomUUID();
    const file = path.join(this.dir, `shard-${id}.json`);
    let proc: ChildProcess | undefined;
    let ports: number[] = [];
    const release = () => ports.forEach((p) => this.reservedPorts.delete(p));
    try {
      ports = await this.freePorts(tunnels.length);
      const items = tunnels.map((t, i) => ({ id: t.id, kind: t.kind, config: t.config, port: ports[i] }));
      fs.writeFileSync(file, JSON.stringify(singBoxShardConfig(items)), { mode: 0o600 });
      // Go : ramasse-miettes plus agressif et plafond souple de mémoire proportionnel au nombre de tunnels.
      const memMiB = 48 + tunnels.length * 6;
      proc = spawn('sing-box', ['run', '-c', file], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GOGC: '40', GOMEMLIMIT: `${memMiB}MiB` } });
      const push = (d: Buffer) => {
        for (const l of d.toString('utf8').split('\n')) if (l.trim()) log.push(l.trim().slice(0, 300));
        if (log.length > 60) log.splice(0, log.length - 60);
      };
      proc.stdout?.on('data', push);
      proc.stderr?.on('data', push);
      const deadline = Date.now() + 30_000;
      const opened = new Set<number>();
      while (opened.size < tunnels.length) {
        if (proc.exitCode !== null) throw new Error(log.slice(-1)[0] || 'sing-box arrêté');
        if (Date.now() > deadline) throw new Error('sing-box : ports non ouverts');
        await Promise.all(
          ports.map(async (p) => {
            if (!opened.has(p) && (await this.portOpen(p))) opened.add(p);
          }),
        );
        if (opened.size < tunnels.length) await new Promise((r) => setTimeout(r, 300));
      }
      const sh: Shard = { id, proc, file, members: new Set(tunnels.map((t) => t.id)), alive: true, bootedAt: Date.now() };
      this.shards.set(id, sh);
      proc.on('exit', () => {
        release();
        this.draining.delete(sh);
        if (!sh.alive) return;
        sh.alive = false;
        this.shards.delete(id);
        for (const mid of sh.members) {
          const t = this.tunnels.get(mid);
          if (t && t.shard === sh) {
            t.shard = undefined;
            t.port = undefined;
            if (t.state === 'up') {
              t.state = 'down';
              t.error = 'sing-box arrêté';
              void this.mark(t.id, false);
            }
          }
        }
        fs.rm(file, { force: true }, () => undefined);
      });
      return { sh, ports };
    } catch (e) {
      if (proc && proc.exitCode === null) proc.kill('SIGKILL');
      release();
      fs.rm(file, { force: true }, () => undefined);
      throw e;
    }
  }

  /**
   * Regroupement : quand beaucoup de configurations sont mortes (ou après des rotations), les processus restent presque vides et chacun coûte
   * ~55 Mo. Les survivants de plusieurs processus clairsemés sont repris dans un seul ; l'ancien n'est arrêté qu'après DRAIN_MS.
   */
  private async compact() {
    const size = Math.min(MAX_SHARD_SIZE, Math.round(this.settings.getNumber('vpnShardSize') || 1));
    if (this.compacting || size < 2) return;
    const live = (sh: Shard) => [...sh.members].map((id) => this.tunnels.get(id)).filter((t): t is Tunnel => !!t && t.shard === sh && t.state === 'up');
    const sparse = [...this.shards.values()]
      .filter((sh) => Date.now() - sh.bootedAt > 10_000 && ![...sh.members].some((id) => this.tunnels.get(id)?.state === 'starting'))
      .map((sh) => ({ sh, up: live(sh) }))
      .filter((x) => x.up.length < size * 0.7)
      .sort((a, b) => b.up.length - a.up.length);
    // Rangement « au plus juste » : autant de processus pleins que possible en un passage.
    const groups: { shards: Shard[]; tunnels: Tunnel[] }[] = [];
    for (const x of sparse) {
      const g = groups.find((y) => y.tunnels.length + x.up.length <= size);
      if (g) {
        g.shards.push(x.sh);
        g.tunnels.push(...x.up);
      } else groups.push({ shards: [x.sh], tunnels: [...x.up] });
    }
    const todo = groups.filter((g) => g.shards.length > 1 && g.tunnels.length > 0);
    if (todo.length === 0) return;
    this.compacting = true;
    try {
      for (const g of todo) {
        // Tunnels actifs : leur configuration est encore en mémoire (seul stop() la vide).
        const moving = g.tunnels.filter((t) => t.state === 'up' && !!t.shard && g.shards.includes(t.shard));
        if (moving.length === 0) continue;
        const { sh, ports } = await this.bootShard(moving, []);
        moving.forEach((t, i) => {
          if (t.state === 'up' && t.shard && g.shards.includes(t.shard)) {
            t.shard = sh;
            t.port = ports[i];
          } else sh.members.delete(t.id);
        });
        for (const old of g.shards) {
          this.shards.delete(old.id);
          this.draining.add(old);
          setTimeout(() => this.killShard(old), DRAIN_MS).unref();
        }
        this.logger.log(`Regroupement VPN : ${g.shards.length} processus clairsemés → 1 (${moving.length} tunnels).`);
      }
    } finally {
      this.compacting = false;
    }
  }

  /** Sonde un membre d'un processus partagé et l'active (ou le marque en échec). */
  private async finishMember(t: Tunnel, rowCountry: string | null, max: number) {
    try {
      const r = await this.startProbe(t.port!);
      if (this.isDuplicate(t, r.ip)) return await this.retireDuplicate(t, r.ip, r.ms, r.country, rowCountry);
      t.dupIp = undefined;
      t.exitIp = r.ip;
      t.latencyMs = r.ms;
      t.state = 'up';
      t.fails = 0;
      t.error = undefined;
      t.lastCheck = Date.now();
      await this.mark(t.id, true, r.ms, r.country, rowCountry);
      this.logger.log(`VPN ${t.kind} ${t.id.slice(0, 8)} actif — IP de sortie ${r.ip} (${r.country}) en ${r.ms} ms`);
      if ([...this.tunnels.values()].filter((x) => x.state === 'up').length > max) {
        await this.stop(t.id, true);
        t.state = 'down';
      }
    } catch (e) {
      const msg = (e as Error).message;
      const hard = /réponse invalide/.test(msg);
      await this.stop(t.id, true);
      this.failMember(t, msg, hard);
    }
  }

  private pushLog(t: Tunnel, chunk: Buffer) {
    for (const l of chunk.toString('utf8').split('\n')) {
      const s = l.trim();
      if (s) t.log.push(s.slice(0, 300));
    }
    if (t.log.length > 40) t.log.splice(0, t.log.length - 40);
  }

  // ───────────────────────────── OpenVPN ─────────────────────────────

  private async startOpenVpn(t: Tunnel) {
    const dev = `uvpn${t.slot}`;
    const table = OVPN_TABLE + t.slot;
    const file = path.join(this.dir, `${t.id}.ovpn`);
    fs.writeFileSync(file, t.config, { mode: 0o600 });
    const proc = spawn('sudo', ['-n', HELPER, 'openvpn', t.id, dev], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.proc = proc;
    t.dev = dev;
    proc.stdout.on('data', (d) => this.pushLog(t, d));
    proc.stderr.on('data', (d) => this.pushLog(t, d));
    proc.on('exit', () => {
      if (t.proc === proc && t.state === 'up') {
        t.state = 'down';
        t.error = 'tunnel fermé';
        void this.mark(t.id, false);
      }
    });
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('tunnel : délai dépassé')), 45_000);
      const check = setInterval(() => {
        const joined = t.log.join('\n');
        if (/Initialization Sequence Completed/.test(joined)) {
          clearInterval(check);
          clearTimeout(deadline);
          resolve();
        } else if (proc.exitCode !== null) {
          clearInterval(check);
          clearTimeout(deadline);
          reject(new Error(t.log.slice(-1)[0] || 'openvpn arrêté'));
        }
      }, 500);
    });
    const addr = (os.networkInterfaces()[dev] ?? []).find((i) => i.family === 'IPv4')?.address;
    if (!addr) throw new Error('adresse du tunnel introuvable');
    t.tunIp = addr;
    const r1 = await helper(['rule-add', addr, String(table), String(OVPN_PRIO + t.slot)]);
    const r2 = await helper(['route-add', dev, String(table)]);
    if (!r1.ok || !r2.ok) throw new Error(`routage : ${(r1.out || r2.out).slice(0, 120)}`);
    const { server, port } = await startSocksServer(addr);
    t.socks = server;
    t.port = port;
  }

  // ───────────────────────────── sing-box ─────────────────────────────

  private async startSingBox(t: Tunnel) {
    // Port libre éphémère.
    const port = await new Promise<number>((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    const file = path.join(this.dir, `${t.id}.json`);
    fs.writeFileSync(file, JSON.stringify(singBoxConfig(t.kind, t.config, port)), { mode: 0o600 });
    const check = await run('sing-box', ['check', '-c', file], 15000);
    if (!check.ok) throw new Error(`configuration invalide : ${check.out.slice(0, 160)}`);
    const proc = spawn('sing-box', ['run', '-c', file], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GOGC: '40', GOMEMLIMIT: '64MiB' } });
    t.proc = proc;
    proc.stdout.on('data', (d) => this.pushLog(t, d));
    proc.stderr.on('data', (d) => this.pushLog(t, d));
    proc.on('exit', () => {
      if (t.proc === proc && t.state === 'up') {
        t.state = 'down';
        t.error = 'sing-box arrêté';
        void this.mark(t.id, false);
      }
    });
    // Attend l'ouverture du port d'entrée.
    const deadline = Date.now() + 15_000;
    for (;;) {
      if (proc.exitCode !== null) throw new Error(t.log.slice(-1)[0] || 'sing-box arrêté');
      const ok = await new Promise<boolean>((res) => {
        const c = net.connect({ host: '127.0.0.1', port }, () => {
          c.destroy();
          res(true);
        });
        c.on('error', () => res(false));
      });
      if (ok) break;
      if (Date.now() > deadline) throw new Error('sing-box : port non ouvert');
      await new Promise((r) => setTimeout(r, 300));
    }
    t.port = port;
  }

  // ───────────────────────────── Arrêt ─────────────────────────────

  private async stop(id: string, keep = false) {
    const t = this.tunnels.get(id);
    if (!t) return;
    const proc = t.proc;
    t.proc = undefined;
    t.state = 'down';
    if (t.shard) {
      const sh = t.shard;
      t.shard = undefined;
      sh.members.delete(id);
      // Plus aucun membre actif ou en démarrage : le processus partagé s'arrête (sinon il reste utile aux autres).
      if (![...sh.members].some((mid) => ['up', 'starting'].includes(this.tunnels.get(mid)?.state ?? ''))) this.killShard(sh);
    }
    if (t.socks) {
      try {
        t.socks.close();
      } catch {
        /* déjà fermé */
      }
      t.socks = undefined;
    }
    t.port = undefined;
    if (proc && proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 400));
      if (proc.exitCode === null) proc.kill('SIGKILL');
    }
    if (t.kind === 'openvpn' && t.tunIp) {
      await helper(['rule-del', t.tunIp, String(OVPN_TABLE + t.slot), String(OVPN_PRIO + t.slot)]);
      await helper(['flush', String(OVPN_TABLE + t.slot)]);
      t.tunIp = undefined;
    }
    for (const ext of ['ovpn', 'json']) fs.rm(path.join(this.dir, `${id}.${ext}`), { force: true }, () => undefined);
    if (!keep) this.tunnels.delete(id);
    else {
      t.config = '';
    }
  }
}
