import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { request } from 'undici';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import * as readline from 'readline';
import { SettingsService } from '../../config/settings.service';
import { PrismaService } from '../../database/prisma.service';
import {
  classifyVpnCheck, normalizeVpnCheckProvider, parseBlockTypes, parseVpnCheck, shouldBlock, vpnCheckKeySetting, vpnCheckRequest, withDefaultTypes,
  PROVIDER_CAPS, VPN_CHECK_PROVIDERS, type VpnCheckProvider, type VpnType,
} from './vpn-check-providers';
import { bump, effectiveQuota, quotaStatus, type UsageMap } from './vpn-check-usage';
import { LocalIntelService, classifyOrg } from './local-intel.service';

interface AsnRange {
  /** IP de départ de la plage, encodée en entier (v4 : 32 bits, v6 : 128 bits). */
  start: bigint;
  end: bigint;
  org: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data', 'geoip');
const DB_GZ_PATH = path.join(DATA_DIR, 'dbip-asn-lite.csv.gz');

/**
 * DB-IP ne publie pas de flag "VPN" — seulement l'organisation ASN qui
 * détient la plage d'IP (même base que https://github.com/tiagozip/cap
 * utilise pour ses vérifications d'IP). On approxime "IP de VPN" par "IP
 * appartenant à un hébergeur/VPN connu" : un particulier chez un FAI
 * résidentiel (Orange, Free, Comcast, Deutsche Telekom...) n'apparaît
 * jamais dans cette liste, alors qu'un VPN loue systématiquement ses IP
 * chez un hébergeur. Forcément imparfait dans les deux sens (un petit FAI
 * mal classé "hosting" = faux positif ; un VPN passant par de l'IP
 * résidentielle louée = faux négatif) — heuristique, pas une vérité absolue.
 */
const VPN_ASN_KEYWORDS = [
  'vpn', 'proxy', 'hosting', 'hebergement', 'hébergement', 'datacenter', 'data center',
  'dedicated server', 'colocation', 'colo', 'cloud', 'server', 'servers',
  'digitalocean', 'digital ocean', 'ovh', 'hetzner', 'amazon', 'aws',
  'google cloud', 'microsoft azure', 'azure', 'linode', 'akamai', 'vultr',
  'm247', 'choopa', 'leaseweb', 'scaleway', 'contabo', 'oracle cloud',
  'alibaba', 'tencent', 'hostinger', 'hostwinds', 'ionos', 'psychz',
  'nordvpn', 'nord security', 'expressvpn', 'surfshark', 'protonvpn', 'proton ag',
  'mullvad', 'private internet access', 'ipvanish', 'windscribe', 'tunnelbear',
  'cyberghost', 'psiphon', 'hide.me', 'torguard', 'vpn unlimited', 'zenmate',
  'hola', 'perfect privacy', 'privado', 'astrill', 'purevpn', 'ivpn',
];

function isVpnOrg(org: string): boolean {
  const lower = org.toLowerCase();
  return VPN_ASN_KEYWORDS.some((kw) => lower.includes(kw));
}

/** IPv4 dotted → bigint. IPv6 → bigint. Retourne null si invalide. */
function ipToBigInt(ip: string): bigint | null {
  if (ip.includes(':')) {
    // IPv6 — expansion simplifiée (suffisant pour comparer des plages).
    let full = ip;
    if (full.includes('::')) {
      const [head, tail] = full.split('::');
      const headParts = head ? head.split(':') : [];
      const tailParts = tail ? tail.split(':') : [];
      const missing = 8 - headParts.length - tailParts.length;
      if (missing < 0) return null;
      full = [...headParts, ...Array(missing).fill('0'), ...tailParts].join(':');
    }
    const parts = full.split(':');
    if (parts.length !== 8) return null;
    let out = 0n;
    for (const p of parts) {
      const v = parseInt(p || '0', 16);
      if (Number.isNaN(v)) return null;
      out = (out << 16n) | BigInt(v);
    }
    return out;
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return BigInt((parts[0] << 24) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) & 0xffffffffn;
}

/** Résultat mis en cache par IP — évite de re-taper l'API à chaque connexion d'un même client. */
const API_CACHE_TTL_MS = 6 * 3600_000;
// Filet de sécurité anti-fuite mémoire : sans plafond, une IP unique par
// entrée jamais purgée fait grossir le tas indéfiniment sur toute la
// journée dès qu'une pool anti-VPN encaisse du trafic depuis beaucoup
// d'IP différentes (typiquement : un abus automatisé qui tourne
// justement via des IP de VPN/proxy en rotation — le pire cas est donc
// aussi le plus probable). Purge périodique (`sweep`) + plafond dur en
// dernier recours si la purge n'a pas suffi entre deux passages.
const API_CACHE_SWEEP_MS = 10 * 60_000;
const API_CACHE_MAX_ENTRIES = 20_000;

@Injectable()
export class VpnDetectionService implements OnModuleDestroy {
  private readonly logger = new Logger(VpnDetectionService.name);
  private ranges: AsnRange[] = [];
  private loaded = false;
  private loadingPromise: Promise<void> | null = null;
  private readonly apiCache = new Map<string, { vpn: boolean | null; types: VpnType[]; expires: number }>();
  /** Service dont `apiCache` garde les réponses : le cache est vidé quand le réglage change. */
  private apiCacheProvider: VpnCheckProvider | null = null;

  private usage: UsageMap = {};
  private usageLoaded = false;
  private usageDirty = false;
  /** Service en pause après un refus de quota (HTTP 429) : aucune requête avant cette date, les couches locales décident seules. */
  private readonly pausedUntil = new Map<string, number>();
  private static readonly USAGE_KEY = '__antivpn.usage';

  constructor(
    private readonly settings: SettingsService,
    private readonly local: LocalIntelService,
    private readonly prisma: PrismaService,
  ) {
    setInterval(() => this.sweepApiCache(), API_CACHE_SWEEP_MS).unref();
    setInterval(() => void this.flushUsage(), 60_000).unref();
  }

  async onModuleDestroy() {
    await this.flushUsage();
  }

  private async ensureUsage() {
    if (this.usageLoaded) return;
    this.usageLoaded = true;
    try {
      const row = await this.prisma.setting.findUnique({ where: { key: VpnDetectionService.USAGE_KEY } });
      if (row?.value) this.usage = { ...JSON.parse(row.value), ...this.usage };
    } catch {
      /* compteurs repartent de zéro */
    }
  }

  private async flushUsage() {
    if (!this.usageDirty) return;
    this.usageDirty = false;
    try {
      const value = JSON.stringify(this.usage);
      await this.prisma.setting.upsert({
        where: { key: VpnDetectionService.USAGE_KEY },
        create: { key: VpnDetectionService.USAGE_KEY, value },
        update: { value },
      });
    } catch {
      this.usageDirty = true;
    }
  }

  private record(provider: string, error?: string) {
    this.usage = bump(this.usage, provider, Date.now(), error);
    this.usageDirty = true;
  }

  /** Quota effectif d'un service (réglage ou limite publique de l'offre gratuite) et consommation actuelle. */
  quotaOf(provider: VpnCheckProvider) {
    if (provider === 'local') return quotaStatus(undefined, null, Date.now());
    const hasKey = !!this.settings.get(vpnCheckKeySetting(provider)).trim();
    return quotaStatus(this.usage[provider], effectiveQuota(this.settings.get('vpnCheckQuota'), provider, hasKey), Date.now());
  }

  /** État complet pour le panel : service choisi, catégories bloquées, quotas de chaque service, couche locale. */
  async status() {
    await this.ensureUsage();
    const provider = normalizeVpnCheckProvider(this.settings.get('vpnCheckProvider'));
    return {
      provider,
      blockTypes: [...parseBlockTypes(this.settings.get('vpnBlockTypes'))],
      providers: VPN_CHECK_PROVIDERS.map((id) => ({
        id,
        types: PROVIDER_CAPS[id].types,
        planNote: PROVIDER_CAPS[id].planNote,
        keySet: id === 'local' ? null : !!this.settings.get(vpnCheckKeySetting(id)).trim(),
        quota: this.quotaOf(id),
      })),
      local: this.local.status(),
      asn: { ranges: this.ranges.length, loaded: this.loaded },
    };
  }

  private sweepApiCache(): void {
    const now = Date.now();
    for (const [ip, entry] of this.apiCache) {
      if (entry.expires <= now) this.apiCache.delete(ip);
    }
    // Filet de sécurité : même après la purge des entrées expirées, un pic
    // de trafic depuis énormément d'IP distinctes en peu de temps peut
    // dépasser le plafond avant la prochaine purge — on tronque alors les
    // entrées les plus anciennes (Map conserve l'ordre d'insertion).
    if (this.apiCache.size > API_CACHE_MAX_ENTRIES) {
      const excess = this.apiCache.size - API_CACHE_MAX_ENTRIES;
      const it = this.apiCache.keys();
      for (let i = 0; i < excess; i++) {
        const next = it.next();
        if (next.done) break;
        this.apiCache.delete(next.value);
      }
      this.logger.warn(`Cache anti-VPN : plafond de ${API_CACHE_MAX_ENTRIES} entrées atteint, ${excess} plus anciennes retirées.`);
    }
  }

  /**
   * true si `ip` doit être bloquée. Trois signaux combinés, du plus économique au plus coûteux, chacun annonçant des CATÉGORIES
   * (vpn, proxy, tor, datacenter) ; l'IP est bloquée si l'une d'elles figure dans `vpnBlockTypes` (défaut : toutes) :
   *  1. base ASN locale DB-IP Lite (hébergeur / marque de VPN) ;
   *  2. couche gratuite locale (listes CIDR en arbre radix + MaxMind GeoLite2) si activée — aucune requête réseau ;
   *  3. le service choisi (`vpnCheckProvider` : proxycheck.io, VPNDetection, IP2Location.io), une requête par IP (mise en cache
   *     `API_CACHE_TTL_MS`), sauf si le service est « local » ou si son quota est épuisé.
   * Fail-open : si aucun signal ne peut trancher, l'IP n'est PAS bloquée.
   */
  async isVpn(ip: string): Promise<boolean> {
    return (await this.detect(ip, false)).blocked;
  }

  /** Détail par couche (bouton « Tester une IP » du panel) : `full` interroge TOUTES les couches même si une a déjà tranché. */
  async detect(ip: string, full = false) {
    await this.ensureUsage();
    const block = parseBlockTypes(this.settings.get('vpnBlockTypes'));
    const found = new Set<VpnType>();
    const layers: {
      asn: { org: string | null; types: VpnType[] };
      local: { enabled: boolean; types: VpnType[]; org?: string; asn?: number };
      api: { provider: VpnCheckProvider; used: boolean; skipped?: string; vpn: boolean | null; types: VpnType[] } | null;
    } = { asn: { org: null, types: [] }, local: { enabled: false, types: [] }, api: null };
    const done = () => !full && shouldBlock(found, block);

    const org = await this.asnOrgOf(ip);
    if (org) {
      const t = classifyOrg(org);
      layers.asn = { org, types: (t.length ? t : ['datacenter']) as VpnType[] };
      layers.asn.types.forEach((x) => found.add(x));
    }
    if (done()) return { blocked: true, types: [...found], layers };

    const loc = this.local.lookup(ip);
    layers.local = { enabled: this.local.enabled(), types: loc.types as VpnType[], org: loc.org, asn: loc.asn };
    loc.types.forEach((x) => found.add(x as VpnType));
    if (done()) return { blocked: true, types: [...found], layers };

    const provider = normalizeVpnCheckProvider(this.settings.get('vpnCheckProvider'));
    if (provider !== 'local') {
      const api = await this.checkApi(ip, provider);
      layers.api = { provider, ...api };
      api.types.forEach((x) => found.add(x));
    }
    return { blocked: shouldBlock(found, block), types: [...found], layers };
  }

  /**
   * Interroge le service choisi (`vpnCheckProvider`), gratuit sans clé ou avec sa clé optionnelle (`vpnCheckKeySetting`). Une réponse sans verdict
   * (VPNDetection sans `is_vpn`) est aussi mise en cache ; une réponse en erreur ne l'est pas. Changer de service vide le cache. Chaque requête
   * est comptée (quota) ; quota épuisé ou refus 429 = le service est laissé de côté un moment (les couches locales décident seules).
   */
  private async checkApi(ip: string, provider: VpnCheckProvider): Promise<{ used: boolean; skipped?: string; vpn: boolean | null; types: VpnType[] }> {
    if (provider !== this.apiCacheProvider) {
      this.apiCache.clear();
      this.apiCacheProvider = provider;
    }
    const cached = this.apiCache.get(ip);
    if (cached && cached.expires > Date.now()) return { used: false, skipped: 'cache', vpn: cached.vpn, types: cached.types };

    if ((this.pausedUntil.get(provider) ?? 0) > Date.now()) return { used: false, skipped: 'paused', vpn: null, types: [] };
    if (this.quotaOf(provider).exhausted) return { used: false, skipped: 'quota', vpn: null, types: [] };

    try {
      const { url, headers } = vpnCheckRequest(provider, ip, this.settings.get(vpnCheckKeySetting(provider)));
      const { statusCode, body } = await request(url, {
        method: 'GET',
        headers,
        headersTimeout: 5000,
        bodyTimeout: 5000,
      });
      if (statusCode < 200 || statusCode >= 300) {
        // Toujours consommer le corps même sur erreur — undici garde sinon
        // la réponse (et la socket keep-alive sous-jacente) en mémoire tant
        // qu'elle n'est pas drainée.
        await body.dump().catch(() => {});
        this.record(provider, `HTTP ${statusCode}`);
        if (statusCode === 429) this.pausedUntil.set(provider, Date.now() + 5 * 60_000);
        return { used: true, vpn: null, types: [] };
      }
      const json: unknown = await body.json();
      const { vpn, cache } = parseVpnCheck(provider, ip, json);
      const types = withDefaultTypes(classifyVpnCheck(provider, ip, json), vpn === true);
      this.record(provider, cache ? undefined : 'réponse en erreur');
      if (cache) this.apiCache.set(ip, { vpn, types, expires: Date.now() + API_CACHE_TTL_MS });
      return { used: true, vpn, types };
    } catch (e) {
      this.record(provider, String((e as Error)?.message ?? e));
      this.logger.debug(`Vérification ${provider} indisponible pour ${ip} : ${e}`);
      return { used: true, vpn: null, types: [] };
    }
  }

  /**
   * Organisation (ASN) propriétaire de `ip` si elle est identifiée hébergeur/VPN dans la
   * base ASN locale (null sinon). Charge la base au premier appel (fichier déjà présent
   * sur disque → quasi instantané ; sinon télécharge — voir `ensureLoaded`).
   * Fail-open : une base absente/corrompue => "non VPN", jamais bloquant.
   */
  private async asnOrgOf(ip: string): Promise<string | null> {
    try {
      await this.ensureLoaded();
    } catch (e) {
      this.logger.warn(`Base ASN indisponible, vérification locale ignorée pour cette requête : ${e}`);
      return null;
    }
    if (!this.ranges.length) return null;
    const target = ipToBigInt(ip);
    if (target == null) return null;

    // Recherche binaire — `ranges` est trié par `start` au chargement.
    let lo = 0;
    let hi = this.ranges.length - 1;
    let candidate: AsnRange | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.ranges[mid].start <= target) {
        candidate = this.ranges[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (!candidate || target > candidate.end) return null;
    return isVpnOrg(candidate.org) ? candidate.org : null;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadingPromise) this.loadingPromise = this.loadOrDownload();
    await this.loadingPromise;
  }

  /** Rafraîchit la base une fois par mois — DB-IP republie un nouveau fichier chaque mois. */
  @Cron(CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT)
  async monthlyRefresh(): Promise<void> {
    try {
      await this.download();
      await this.parseFile();
      this.logger.log(`Base ASN (anti-VPN) rafraîchie : ${this.ranges.length} plages chargées.`);
    } catch (e) {
      this.logger.error(`Échec du rafraîchissement mensuel de la base ASN anti-VPN : ${e}`);
    }
  }

  private async loadOrDownload(): Promise<void> {
    try {
      if (!fs.existsSync(DB_GZ_PATH)) {
        await this.download();
      }
      await this.parseFile();
      this.loaded = true;
      this.logger.log(`Base ASN (anti-VPN) chargée : ${this.ranges.length} plages.`);
    } catch (e) {
      this.loadingPromise = null; // permet de retenter au prochain appel
      throw e;
    }
  }

  /** Essaie le mois courant, puis le mois précédent (DB-IP publie en début de mois). */
  private async download(): Promise<void> {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const now = new Date();
    const candidates = [0, 1, 2].map((back) => {
      const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });
    let lastErr: unknown;
    for (const ym of candidates) {
      const url = `https://download.db-ip.com/free/dbip-asn-lite-${ym}.csv.gz`;
      try {
        const { statusCode, body } = await request(url, { method: 'GET' });
        if (statusCode < 200 || statusCode >= 300) throw new Error(`HTTP ${statusCode}`);
        const tmpPath = `${DB_GZ_PATH}.tmp`;
        const fileStream = fs.createWriteStream(tmpPath);
        await new Promise<void>((resolve, reject) => {
          body.pipe(fileStream);
          fileStream.on('finish', () => resolve());
          fileStream.on('error', reject);
          body.on('error', reject);
        });
        fs.renameSync(tmpPath, DB_GZ_PATH);
        this.logger.log(`Base ASN anti-VPN téléchargée (${ym}).`);
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error('Téléchargement DB-IP échoué (aucun mois candidat disponible)');
  }

  private async parseFile(): Promise<void> {
    const ranges: AsnRange[] = [];
    const gunzip = zlib.createGunzip();
    const fileStream = fs.createReadStream(DB_GZ_PATH);
    const rl = readline.createInterface({ input: fileStream.pipe(gunzip), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      // Format DB-IP ASN Lite : "ip_start","ip_end","asn","as_name"
      // `as_name` peut contenir des virgules (ex. "ACME HOSTING, INC") — on
      // ne split que les 3 premiers champs et on rejoint le reste tel quel
      // plutôt que d'utiliser un vrai parseur CSV (overkill ici : seuls les
      // mots-clés de `as_name` comptent, un découpage imparfait sur une
      // virgule interne ne fait perdre qu'un peu de texte, jamais l'IP).
      const fields = line.split(',').map((f) => f.trim().replace(/^"|"$/g, ''));
      if (fields.length < 4) continue;
      const startIp = fields[0];
      const endIp = fields[1];
      const org = fields.slice(3).join(', ');
      const start = ipToBigInt(startIp);
      const end = ipToBigInt(endIp);
      if (start == null || end == null || !org) continue;
      ranges.push({ start, end, org });
    }
    ranges.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    this.ranges = ranges;
  }
}
