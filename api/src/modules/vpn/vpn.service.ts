import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ChildProcess, execFile, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { PrismaService } from '../../database/prisma.service';
import { SettingsService } from '../../config/settings.service';
import { shardFaultyIndexes } from './shard-log';
import { ParsedVpn, VpnKind, parseSubscription, validEndpoint, parseVpnInputs, protocolLabel, singBoxConfig, singBoxShardConfig } from './configs';
import { isPrivateIp } from '../../common/utils/ip-range';
import * as dns from 'dns/promises';
import { startSocksServer } from './socks-server';
import { fetchVpnGate, pickVpnGate } from './vpngate';
import { MAX_SOURCES, sourceKey, splitSourceUrls, upsertSource } from './source-url';
import { vpnUrlOf } from './identity';
import { capVpn, compactProxyTable, countVpn, deleteDuplicateVpn, normalizeVpnUrls, purgeDeadVpn } from './stock';
import { EXIT_SERVICES, ExitInfo, ExitService, parseExit, responseComplete, rotationCount } from './exit-probe';
import { SeenConfigs } from './seen';

export { vpnUrlOf };

type State = 'starting' | 'up' | 'down' | 'error';

/** Ligne candidate au démarrage (sans la configuration, parfois volumineuse). */
interface Row {
  id: string;
  ip: string;
  vpnKind: string;
  country: string | null;
}

/** Priorité de démarrage : derniers connus vivants, jamais essayés, en échec 1-2 fois, puis morts. */
const TIERS = [
  Prisma.sql`"isWorking" = true AND "failCount" < 3`,
  Prisma.sql`"isWorking" = false AND "failCount" = 0`,
  Prisma.sql`"isWorking" = false AND "failCount" IN (1, 2)`,
  Prisma.sql`"isWorking" = false AND "failCount" >= 3`,
];
/** Entretien du stock (morts, surplus). */
const STOCK_EVERY_MS = 10 * 60_000;
/** À partir de ce nombre de lignes supprimées, la table est réécrite pour rendre la place. */
const COMPACT_TABLE_AFTER = 20_000;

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
  /** Adresse du serveur (pour varier les serveurs démarrés). */
  ip?: string;
  /** Pays enregistré en base au moment du démarrage. */
  country?: string | null;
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

/** Dernier passage d'une source (en mémoire), affiché dans la fenêtre VPN. */
export interface SourceRun {
  at: number;
  /** Configurations lisibles publiées par la source. */
  found?: number;
  added?: number;
  /** Stock plein : rien n'a été repris. */
  full?: boolean;
  error?: string;
}

/** Ce qu'un import a donné : ajoutés, déjà présents (copies exactes), illisibles. */
export interface ImportResult {
  imported: number;
  duplicates: number;
  rejected: number;
}

interface ImportOptions {
  pool?: string | null;
  provider: string;
  sourceId?: string;
  expiresDays?: number;
  fillOnly?: boolean;
  /** Import demandé depuis le panel : essayé tout de suite, devant le reste du stock, avec suivi. */
  urgent?: boolean;
}

/** Limite d'un import : 0 = tout (plafond de sécurité 50 000), sinon 1..50 000. */
export function importLimit(v: unknown, def: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  if (n <= 0) return 0;
  return Math.min(50_000, Math.floor(n));
}

/** Échec dû à la machine (plus de port local libre), pas au serveur VPN. */
function localShortage(text: string): boolean {
  return /ports locaux libres|address already in use|EADDRNOTAVAIL/i.test(text);
}

function usable(it: ParsedVpn): boolean {
  if (it.kind === 'openvpn') return true;
  try {
    singBoxConfig(it.kind, it.config, 0);
    return true;
  } catch {
    return false;
  }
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
const PROBE_CONCURRENCY = 300;
const PROBE_START_MS = 8000;
/** Essais de démarrage d'un processus partagé quand un port local est pris. */
const PORT_ATTEMPTS = 10;
/** Tunnels en cours d'essai au plus (au moins MAX_SHARD_STARTS processus pleins, sinon les gros processus démarrent un par un). */
const MAX_STARTING = 900;
/** Santé : chaque tunnel actif est revérifié toutes les HEALTH_EVERY_MS, HEALTH_CONCURRENCY à la fois, sans bloquer les démarrages. */
const HEALTH_EVERY_MS = 120_000;
const HEALTH_CONCURRENCY = 50;
/** À grande échelle, plus de vérifications à la fois, pour qu'un passage complet reste de l'ordre de quelques minutes. */
const HEALTH_CONCURRENCY_MAX = 300;
/** Un doublon d'IP de sortie est réessayé après ce délai (l'IP d'un serveur peut changer), ou dès que le tunnel gardé tombe. */
const DUP_RETRY_MS = 2 * 3600_000;
/** Doublons gardés en secours par IP de sortie (remplacent le tunnel actif s'il tombe) ; les autres sont supprimés du stock. */
const SPARES_PER_EXIT = 1;
/** Configurations écartées : pas reprises d'une source avant ce délai (heures). */
const DUP_FORGET_HOURS = 72;
const DEAD_FORGET_HOURS = 48;
/** Stock épuisé (tout a été essayé) : synchronisation anticipée des sources, espacée davantage quand elles n'ont rien de neuf. */
const REFILL_EVERY_MS = 5 * 60_000;
const REFILL_IDLE_MS = 30 * 60_000;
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

/**
 * Ferme une connexion locale d'essai par RST : une fermeture normale garde le port sortant bloqué 60 s (TIME_WAIT), et des milliers
 * d'essais à la suite vidaient la plage de ports (plus aucun port libre pour les tunnels, panel bloqué à les chercher).
 */
function dropSocket(s: net.Socket) {
  if (s.connecting || s.destroyed) s.destroy();
  else s.resetAndDestroy();
}

/** Demande à UN service l'IP de sortie vue à travers un SOCKS5 local. */
function askExit(port: number, service: ExitService, timeoutMs: number): Promise<ExitInfo> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const end = (e: Error | null, info?: ExitInfo) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      dropSocket(s);
      if (info) resolve(info);
      else reject(e);
    };
    const timer = setTimeout(() => end(new Error('timeout')), timeoutMs);
    let stage = 0;
    let buf = Buffer.alloc(0);
    // Un serveur qui renvoie une page HTML (« 400 Bad Request », portail…) intercepte le trafic au lieu de le relayer : pas un VPN utilisable.
    const finish = () => {
      const info = parseExit(service, buf.toString('utf8'));
      end(info ? null : new Error('réponse invalide (trafic intercepté)'), info ?? undefined);
    };
    s.on('error', (e) => end(e));
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      if (settled) return;
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        if (buf[1] !== 0) return end(new Error('socks refused'));
        buf = buf.subarray(2);
        stage = 1;
        const host = Buffer.from(service.host);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([0, 80])]));
      }
      if (stage === 1 && buf.length >= 10) {
        if (buf[1] !== 0) return end(new Error(`socks connect failed (${buf[1]})`));
        buf = Buffer.alloc(0);
        stage = 2;
        s.write(`GET ${service.path} HTTP/1.1\r\nHost: ${service.host}\r\nConnection: close\r\n\r\n`);
      } else if (stage === 2) {
        if (buf.length > 65_536 || responseComplete(buf.toString('utf8'))) finish(); // sinon : à la fermeture
      }
    });
    s.on('close', () => (stage === 2 && buf.length > 0 ? finish() : end(new Error('no answer'))));
  });
}

/**
 * IP de sortie, pays et latence à travers un SOCKS5 local. Un service qui refuse (quota partagé avec les autres utilisateurs du VPN)
 * ne condamne pas le tunnel : le second est interrogé. `patient` : même après un silence complet (tunnel déjà connu vivant).
 */
async function probeThroughSocks(port: number, timeoutMs = 15000, patient = false): Promise<ExitInfo & { ms: number }> {
  let failure: Error | undefined;
  for (const service of EXIT_SERVICES) {
    const t0 = Date.now();
    try {
      const info = await askExit(port, service, timeoutMs);
      return { ...info, ms: Date.now() - t0 };
    } catch (e) {
      failure = e as Error;
      if (failure.message === 'timeout' && !patient) break;
    }
  }
  throw failure;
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
  private stockTimer?: NodeJS.Timeout;
  private soonTimer?: NodeJS.Timeout;
  private markTimer?: NodeJS.Timeout;
  private readonly marks = new Map<string, { ok: boolean; ms: number | null; country: string | null }>();
  /** Imports et entretien du stock se suivent (un import pendant un nettoyage serait supprimé aussitôt). */
  private stockQueue: Promise<unknown> = Promise.resolve();
  private expireAt = 0;
  private stockReady = false;
  private busy = false;
  /** Supervision demandée pendant qu'une autre tournait. */
  private again = false;
  /** Imports faits depuis le panel et pas encore essayés (dans l'ordre d'import) : servis avant tout le reste. */
  private readonly urgent = new Set<string>();
  /** Suivi de ces imports, affiché dans la fenêtre VPN. */
  private batch = { total: 0, ok: 0, duplicates: 0, failed: 0, endedAt: 0 };
  private caps: { at: number; value: Record<string, any> } | null = null;
  private readonly dir = path.join(process.env.DATA_DIR || os.tmpdir(), 'vpn');
  /** Configurations mortes ou en double déjà supprimées : jamais reprises tout de suite d'une source. */
  private readonly seen = new SeenConfigs();
  private readonly seenFile = path.join(this.dir, 'seen.bin');
  /** Doublons à supprimer du stock au prochain passage de la file. */
  private readonly surplus = new Set<string>();
  /** Stock presque plein : pas de secours, la place va aux serveurs jamais essayés. */
  private stockTight = false;
  private syncing: Promise<{ added: number; removed: number }> | null = null;
  private lastSyncAt = 0;
  private lastSyncAdded = 0;
  private readonly sourceRuns = new Map<string, SourceRun>();

  constructor(private readonly prisma: PrismaService, private readonly settings: SettingsService) {}

  onModuleInit() {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    } catch (e) {
      this.logger.warn(`Dossier VPN inaccessible (${this.dir}) : ${(e as Error).message}`);
    }
    // Premier passage après le démarrage (base prête) : nettoyage du stock, puis supervision toutes les 15 s ; sources toutes les 30 min.
    setTimeout(
      () =>
        void this.seen
          .load(this.seenFile)
          .then(() => this.maintainStock())
          .then(() => this.fixProtocols())
          .finally(() => {
            this.stockReady = true;
            void this.tick();
          }),
      20_000,
    ).unref();
    this.timer = setInterval(() => void this.tick(), 15_000);
    this.timer.unref();
    this.stockTimer = setInterval(() => void this.maintainStock(), STOCK_EVERY_MS);
    this.stockTimer.unref();
    this.syncTimer = setInterval(() => void this.syncSources().catch((e) => this.logger.warn(`Sources VPN : ${e.message}`)), 30 * 60_000);
    this.syncTimer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    if (this.stockTimer) clearInterval(this.stockTimer);
    if (this.soonTimer) clearTimeout(this.soonTimer);
    await Promise.all([...this.tunnels.keys()].map((id) => this.stop(id)));
    for (const sh of [...this.shards.values(), ...this.draining]) this.killShard(sh);
    await this.flushMarks();
    await this.saveSeen();
  }

  private saveSeen(): Promise<void> {
    return this.seen.save(this.seenFile).catch((e) => this.logger.warn(`Mémoire des VPN écartés non enregistrée : ${(e as Error).message}`));
  }

  // ───────────────────────────── Stock ─────────────────────────────

  private inStockQueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.stockQueue.then(job, job);
    this.stockQueue = next.catch(() => undefined);
    return next;
  }

  private storedCap(): number {
    return Math.max(0, Math.round(this.settings.getNumber('vpnMaxStored') || 0));
  }

  /** Supprime les VPN morts, les copies et le surplus au-delà de « VPN conservés au maximum ». */
  maintainStock(): Promise<void> {
    return this.inStockQueue(async () => {
      await this.writeMarks();
      let removed = 0;
      // Morts : seulement si au moins un tunnel répond (réseau du serveur en panne = tout échoue, rien ne doit disparaître).
      const live = [...this.tunnels.values()].filter((t) => t.state === 'up' || t.state === 'starting');
      if (live.some((t) => t.state === 'up')) {
        const dead = await purgeDeadVpn(this.prisma, live.map((t) => t.id), this.stockTight ? 2 : 3); // stock presque plein : un 3e essai ne sauve presque personne
        for (const url of dead) this.seen.add(url, DEAD_FORGET_HOURS);
        removed += dead.length;
      }
      // Stock presque plein : les secours laissent leur place (seuil de retour plus bas, pour ne pas osciller).
      const cap = this.storedCap();
      const stored = cap > 0 ? await countVpn(this.prisma) : 0;
      this.stockTight = cap > 0 && stored >= cap * (this.stockTight ? 0.6 : 0.9);
      if (this.stockTight) {
        for (const t of this.tunnels.values()) if (t.dupIp && t.state === 'down') this.surplus.add(t.id);
        await this.dropSurplus();
      }
      removed += await capVpn(this.prisma, this.storedCap(), [...this.urgent]);
      removed += await normalizeVpnUrls(this.prisma);
      await this.saveSeen();
      if (removed === 0) return;
      if (removed >= COMPACT_TABLE_AFTER) await compactProxyTable(this.prisma).catch((e) => this.logger.warn(`Compactage de la table : ${(e as Error).message}`));
      this.logger.log(`Stock VPN nettoyé : ${removed} configuration(s) morte(s), en double ou en surplus supprimée(s), ${await countVpn(this.prisma)} conservée(s).`);
    }).catch((e) => this.logger.warn(`Entretien du stock VPN : ${(e as Error).message}`));
  }

  /** Lignes créées avant la 2.10 : le Pool affichait « socks5 » (une seule fois au démarrage, par lots). */
  private async fixProtocols(): Promise<void> {
    for (;;) {
      const old = await this.prisma.backendProxy
        .findMany({ where: { vpnKind: { not: null }, protocol: 'socks5', vpnConfig: { not: null } }, select: { id: true, vpnKind: true, vpnConfig: true }, take: 500 })
        .catch(() => []);
      for (const r of old) {
        await this.prisma.backendProxy.update({ where: { id: r.id }, data: { protocol: protocolLabel(r.vpnKind as VpnKind, r.vpnConfig!) } }).catch(() => undefined);
      }
      if (old.length < 500) return;
    }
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
    // Dernier import du panel : affiché pendant l'essai, puis 10 minutes.
    const b = this.batch;
    const lastImport = b.total > 0 && (this.urgent.size > 0 || Date.now() - b.endedAt < 10 * 60_000)
      ? { total: b.total, pending: this.urgent.size, ok: b.ok, duplicates: b.duplicates, failed: b.failed }
      : null;
    return { counts: { up, starting, total, exitIps: exits.size, duplicates }, tunnels, lastImport };
  }

  states() {
    return [...this.tunnels.values()].map((t) => ({
      id: t.id, kind: t.kind, state: t.state, error: t.error, exitIp: t.exitIp, latencyMs: t.latencyMs, startedAt: t.startedAt, fails: t.fails,
    }));
  }

  // ───────────────────────────── Import ─────────────────────────────

  /**
   * Crée (ou ignore si déjà présent) les lignes de proxies correspondantes.
   * Import à la main : les nouveaux passent devant (le surplus le plus ancien est retiré juste après). Synchronisation d'une source
   * (`fillOnly`) : seulement la place restante sous « VPN conservés au maximum », sinon chaque passage gonflait puis purgeait la table.
   * `urgent` : essayés tout de suite (cf. `queueUrgent`).
   */
  async importConfigs(items: (ParsedVpn & { country?: string })[], opts: ImportOptions): Promise<ImportResult> {
    const r = await this.inStockQueue(() => this.insertConfigs(items, opts));
    // Avant l'entretien du stock : un import pas encore essayé n'est pas retiré par la limite.
    if (opts.urgent) this.queueUrgent(r.ids);
    if (!opts.fillOnly && r.ids.length > 0) void this.maintainStock();
    return { imported: r.ids.length, duplicates: r.duplicates, rejected: r.rejected };
  }

  private queueUrgent(ids: string[]) {
    if (ids.length === 0) return;
    if (this.urgent.size === 0) this.batch = { total: 0, ok: 0, duplicates: 0, failed: 0, endedAt: 0 };
    for (const id of ids) this.urgent.add(id);
    this.batch.total += ids.length;
    this.batch.endedAt = 0;
    this.soon(100);
  }

  /** Premier résultat d'un import suivi. */
  private settle(id: string, outcome: 'ok' | 'duplicates' | 'failed') {
    if (!this.urgent.delete(id)) return;
    this.batch[outcome] += 1;
    if (this.urgent.size === 0) this.batch.endedAt = Date.now();
  }

  private async insertConfigs(items: (ParsedVpn & { country?: string })[], opts: ImportOptions): Promise<{ ids: string[]; duplicates: number; rejected: number }> {
    const ids: string[] = [];
    let duplicates = 0;
    let rejected = 0;
    const cap = this.storedCap();
    let room = cap === 0 ? Number.MAX_SAFE_INTEGER : opts.fillOnly ? Math.max(0, cap - (await countVpn(this.prisma))) : cap;
    const days = Math.min(3650, Math.max(0, Number(opts.expiresDays) || 0));
    const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000) : null;
    // Par lots (milliers de configurations d'une liste publique) : une requête de lecture et une d'insertion par lot, pas une par ligne.
    const CH = 500;
    const refresh = !!(expiresAt && opts.sourceId);
    for (let i = 0; i < items.length && (room > 0 || refresh); i += CH) {
      // Garde-fou : une seule ligne sans port valide ferait échouer tout le lot (Prisma « Argument `port` is missing »).
      const slice = items.slice(i, i + CH);
      const chunk = slice.filter((it) => validEndpoint(it.host, it.port));
      rejected += slice.length - chunk.length;
      const urls = chunk.map((it) => vpnUrlOf(it));
      const existing = await this.prisma.backendProxy.findMany({ where: { url: { in: urls } }, select: { id: true, url: true } });
      const known = new Map(existing.map((e) => [e.url, e.id]));
      // Toujours publié par la source : la durée de vie repart de zéro — UNIQUEMENT pour les lignes de CETTE source (jamais un VPN permanent importé à la main ou par une autre source).
      if (expiresAt && opts.sourceId && known.size) {
        await this.prisma.backendProxy.updateMany({ where: { id: { in: [...known.values()] }, tags: `vpnsrc:${opts.sourceId}` }, data: { vpnExpiresAt: expiresAt } }).catch(() => undefined);
      }
      const fresh: Prisma.BackendProxyCreateManyInput[] = [];
      for (let k = 0; k < chunk.length; k++) {
        const it = chunk[k];
        const url = urls[k];
        // Déjà en base, ou deux fois dans la même liste (seul le nom affiché change).
        if (known.has(url)) {
          duplicates += 1;
          continue;
        }
        // Configurations que sing-box refuserait (clé ou méthode illisible…) : jamais enregistrées.
        if (!usable(it)) {
          rejected += 1;
          continue;
        }
        if (fresh.length >= room) continue;
        known.set(url, '');
        fresh.push({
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
        });
      }
      if (fresh.length) {
        const r = await this.prisma.backendProxy.createMany({ data: fresh, skipDuplicates: true });
        ids.push(...fresh.map((f) => f.id!));
        room -= r.count;
      }
      await new Promise((r) => setImmediate(r)); // laisse passer les requêtes du panel entre deux lots
    }
    return { ids, duplicates, rejected };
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

  /** Import d'une adresse depuis le panel. La source automatique n'est enregistrée qu'une fois la liste lue (une adresse illisible n'est pas gardée). */
  async importUrl(url: string, o: { max: number; pool: string | null; keepUpdated?: boolean; expiresDays?: number }): Promise<ImportResult & { found: number }> {
    const all = parseSubscription(await fetchSourceText(url));
    if (all.length === 0) throw new Error('aucune configuration reconnue à cette adresse');
    const sourceId = o.keepUpdated
      ? await this.saveSource({ id: `url-${Date.now().toString(36)}`, provider: 'url', url, max: o.max, countries: [], perCountry: 0, pool: o.pool ?? '', enabled: true, expiresDays: o.expiresDays })
      : undefined;
    const items = shuffled(all).slice(0, o.max > 0 ? o.max : undefined);
    const r = await this.importConfigs(items, { pool: o.pool, provider: 'VPN', sourceId, expiresDays: o.expiresDays, urgent: true });
    if (sourceId) this.sourceRuns.set(sourceId, { at: Date.now(), found: all.length, added: r.imported });
    return { found: all.length, ...r };
  }

  /** Enregistre une source (ou met à jour la même déjà enregistrée) et rend son identifiant. */
  async saveSource(source: VpnSource): Promise<string> {
    const r = upsertSource(this.getSources(), source);
    if (!r) throw new Error(`${MAX_SOURCES} sources automatiques au maximum : retirez-en une d'abord`);
    await this.setSources(r.list);
    return r.id;
  }

  /** Sources avec le résultat de leur dernier passage. */
  sourcesWithRuns() {
    return this.getSources().map((s) => ({ ...s, last: this.sourceRuns.get(s.id) ?? null }));
  }

  async importText(text: string, opts: { pool?: string | null; country?: string; expiresDays?: number; files?: string[] }) {
    const { parsed, unreadable } = parseVpnInputs(text, opts.files ?? []);
    const r = await this.importConfigs(parsed.map((p) => ({ ...p, country: opts.country })), { pool: opts.pool, provider: 'VPN', expiresDays: opts.expiresDays, urgent: true });
    return { parsed: parsed.length, unreadable, ...r };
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
      const key = sourceKey(s);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const clean = unique.slice(0, MAX_SOURCES).map((s) => ({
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
  syncSources(): Promise<{ added: number; removed: number }> {
    // Une seule à la fois (minuterie, bouton du panel, stock épuisé).
    this.syncing ??= this.runSync().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  /** Tout le stock a été essayé et il reste des tunnels libres : on va chercher de nouveaux serveurs sans attendre la minuterie. */
  private refill() {
    if (this.syncing || Date.now() - this.lastSyncAt < (this.lastSyncAdded > 0 ? REFILL_EVERY_MS : REFILL_IDLE_MS)) return;
    this.lastSyncAt = Date.now();
    void this.maintainStock()
      .then(() => this.syncSources())
      .then((r) => r.added > 0 && this.soon(200))
      .catch((e) => this.logger.warn(`Sources VPN : ${(e as Error).message}`));
  }

  private async runSync(): Promise<{ added: number; removed: number }> {
    this.lastSyncAt = Date.now();
    this.lastSyncAdded = 0;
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
          const mine = await this.prisma.backendProxy.findMany({ where: { tags: `vpnsrc:${src.id}` }, select: { id: true, url: true, isWorking: true, failCount: true } });
          // 1) retire les VPN essayés et morts ; 2) comble jusqu'au plafond avec un tirage au hasard dans la liste (jamais les mêmes premiers) ;
          // 3) les VPN encore publiés et vivants voient leur durée de vie repartir (cf. importConfigs).
          const dead = new Set(mine.filter((r) => !r.isWorking && r.failCount >= 3).map((r) => r.id));
          for (const row of mine) if (dead.has(row.id)) this.seen.add(row.url, DEAD_FORGET_HOURS);
          removed += await this.deleteRows([...dead]);
          const cap = this.storedCap();
          const room = cap === 0 ? Number.MAX_SAFE_INTEGER : Math.max(0, cap - (await countVpn(this.prisma)));
          const expiring = Number(src.expiresDays) > 0;
          // Stock plein et rien à prolonger : la liste (parfois des centaines de milliers d'entrées) n'est même pas téléchargée.
          if (room === 0 && !expiring) {
            this.sourceRuns.set(src.id, { ...this.sourceRuns.get(src.id), at: Date.now(), added: 0, full: true, error: undefined });
            continue;
          }
          const all = parseSubscription(await fetchSourceText(String(src.url)));
          const target = (src.max ?? 20) > 0 ? (src.max ?? 20) : Number.MAX_SAFE_INTEGER;
          const alive = new Set(mine.filter((r) => !dead.has(r.id)).map((r) => r.url));
          const stillListed: ParsedVpn[] = [];
          const unknown: ParsedVpn[] = [];
          for (let i = 0; i < all.length; i++) {
            if (i % 2000 === 1999) await new Promise((r) => setImmediate(r)); // grosses listes : laisse passer les requêtes du panel
            const key = vpnUrlOf(all[i]);
            if (alive.has(key)) stillListed.push(all[i]);
            else if (!this.seen.has(key)) unknown.push(all[i]); // déjà essayé récemment, mort ou en double : pas repris
          }
          // Marge sur la place restante : une partie du tirage existe déjà via une autre source.
          const fresh = shuffled(unknown).slice(0, Math.max(0, Math.min(target - alive.size, room * 2)));
          items = expiring ? [...stillListed, ...fresh] : fresh;
          const got = (await this.importConfigs(items, { pool: src.pool || null, provider, sourceId: src.id, expiresDays: src.expiresDays, fillOnly: true })).imported;
          added += got;
          this.sourceRuns.set(src.id, all.length ? { at: Date.now(), found: all.length, added: got, full: room === 0 } : { at: Date.now(), error: 'aucune configuration reconnue' });
          continue;
        } else {
          provider = 'VPNGate';
          gate = gate ?? (await fetchVpnGate(true));
          items = pickVpnGate(gate, src.countries, src.perCountry).map((s) => ({ kind: 'openvpn' as const, config: s.config, host: s.ip, port: s.port, country: s.countryCode }));
        }
        // VPNGate : liste courte et renouvelée souvent — toujours acceptée (le surplus le plus ancien est retiré juste après).
        const got = (await this.importConfigs(items, { pool: src.pool || null, provider, sourceId: src.id, expiresDays: src.expiresDays })).imported;
        added += got;
        this.sourceRuns.set(src.id, { at: Date.now(), found: items.length, added: got });
        const keep = new Set(items.map((i) => vpnUrlOf(i)));
        const mine = await this.prisma.backendProxy.findMany({ where: { tags: `vpnsrc:${src.id}` }, select: { id: true, url: true, isWorking: true } });
        removed += await this.deleteRows(mine.filter((row) => !keep.has(row.url) && !row.isWorking).map((row) => row.id));
      } catch (e) {
        this.sourceRuns.set(src.id, { at: Date.now(), error: (e as Error).message.slice(0, 200) });
        this.logger.warn(`Source VPN ${src.id} : ${(e as Error).message}`);
      }
    }
    this.lastSyncAdded = added;
    if (added || removed) this.logger.log(`Sources VPN synchronisées : +${added} / -${removed}`);
    return { added, removed };
  }

  private async deleteRows(ids: string[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < ids.length; i += 5000) n += (await this.prisma.backendProxy.deleteMany({ where: { id: { in: ids.slice(i, i + 5000) } } })).count;
    return n;
  }

  // ───────────────────────────── Supervision ─────────────────────────────

  private soon(ms = 1000) {
    if (this.soonTimer) return;
    this.soonTimer = setTimeout(() => {
      this.soonTimer = undefined;
      void this.tick();
    }, ms);
    this.soonTimer.unref();
  }

  private async tick() {
    if (!this.stockReady) return;
    // Demandée pendant une supervision (import, processus prêt) : reprise juste après, sinon elle attendait 15 s.
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      await this.reconcile();
    } catch (e) {
      this.logger.warn(`Supervision VPN : ${(e as Error).message}`);
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        this.soon(200);
      }
    }
  }

  /** Imports en attente d'un essai, dans l'ordre d'import (hors essais en cours et délais d'attente), au plus un gros processus. */
  private async urgentRows(kinds: string[]): Promise<Row[]> {
    if (this.urgent.size === 0 || kinds.length === 0) return [];
    const now = Date.now();
    const ids: string[] = [];
    for (const id of this.urgent) {
      const t = this.tunnels.get(id);
      if (t && (t.state === 'up' || t.state === 'starting' || now < t.nextTryAt)) continue;
      ids.push(id);
      if (ids.length >= MAX_SHARD_SIZE) break;
    }
    if (ids.length === 0) return [];
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id, ip, "vpnKind", country FROM "BackendProxy"
      WHERE id = ANY(${ids}::text[]) AND "vpnKind" IN (${Prisma.join(kinds)}) AND NOT archived AND NOT "isBlacklisted"`;
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Disparu (supprimé, expiré) ou impossible à essayer ici (OpenVPN indisponible) : retiré du suivi.
    for (const id of ids) if (!byId.has(id) && this.urgent.delete(id)) this.batch.total -= 1;
    if (this.urgent.size === 0) this.batch.endedAt = Date.now();
    return ids.map((id) => byId.get(id)).filter((r): r is Row => !!r);
  }

  private lastRotateAt = Date.now();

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
    if (Date.now() - this.expireAt > 60_000) {
      this.expireAt = Date.now();
      const expired = await this.prisma.backendProxy.deleteMany({ where: { vpnKind: { not: null }, vpnExpiresAt: { lt: new Date() } } }).catch(() => ({ count: 0 }));
      if (expired.count) this.logger.log(`${expired.count} VPN expiré(s) retiré(s) du pool.`);
    }
    await this.stopRemoved();

    // Santé des tunnels actifs : en tâche de fond (vérifiés un par un, 2 000 tunnels bloquaient tout démarrage pendant des heures).
    void this.checkHealth();
    void this.compact().catch((e) => this.logger.warn(`Regroupement VPN : ${(e as Error).message}`));

    const active = () => [...this.tunnels.values()].filter((t) => t.state === 'up' || t.state === 'starting');
    const kinds = [...(caps.openvpn ? ['openvpn'] : []), ...(caps.singbox ? ['link', 'wireguard'] : [])];

    // Rotation : on libère de la place pour les VPN qui n'ont pas servi depuis longtemps.
    // Part calculée sur les tunnels ACTIFS, et seulement au plafond : calculée sur le maximum (34 % de 50 000), elle arrêtait TOUS les
    // tunnels toutes les 10 minutes alors que des milliers de places étaient libres — le nombre d'actifs ne dépassait jamais ~2 500.
    const wanted = rotationCount(active().filter((t) => t.state === 'up').length, max, rotatePct);
    if (rotateMs > 0 && wanted > 0 && Date.now() - this.lastRotateAt >= rotateMs) {
      this.lastRotateAt = Date.now();
      const waiting = (await this.candidates(wanted, kinds, this.forgetRetryable())).length;
      if (waiting > 0) {
        const oldest = active()
          .filter((t) => t.state === 'up')
          .sort((x, y) => (x.startedAt ?? 0) - (y.startedAt ?? 0))
          .slice(0, waiting);
        for (const t of oldest) {
          await this.stop(t.id, true);
          t.fails = 0; // remplacé par la rotation (pas en échec) : repart propre
        }
        if (oldest.length) this.logger.log(`Rotation VPN : ${oldest.length} tunnel(s) remplacé(s).`);
      }
    }

    // Remplissage : priorité aux derniers connus vivants, puis jamais essayés, puis ceux en échec ; à égalité, le moins récemment utilisé.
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
    const shardMode = size > 1 && Date.now() >= this.shardsDisabledUntil;
    const perTick = Math.max(12, Math.min(80, Math.ceil(max / 12)));
    // Processus partagés : on démarre des processus PLEINS (un processus Go coûte ~50 Mo de base, que le lot soit petit ou grand),
    // et au plus MAX_SHARD_STARTS à la fois (sinon des dizaines de démarrages simultanés dépassent le délai et saturent le CPU).
    // Pas de petit processus tant que des essais sont en cours : on attend d'avoir de la place pour un lot plein.
    const free = shardMode
      ? this.shardStarts >= MAX_SHARD_STARTS || (probeBudget < size && starting > 0) ? 0 : Math.min(probeBudget, size * (MAX_SHARD_STARTS - this.shardStarts))
      : Math.min(probeBudget, perTick);
    if (max <= 0) return;

    // Imports du panel : un lot tout de suite, sans attendre la place « normale » (même au plafond de tunnels actifs : un essai réussi
    // au-delà est noté vivant puis libéré). Un processus partagé de plus que d'habitude leur est réservé.
    const first: Row[] = [];
    if (this.shardStarts <= MAX_SHARD_STARTS && starting < 2 * MAX_STARTING) {
      let own = 0; // tunnels à processus propre (OpenVPN, repli) : bornés par passage
      for (const r of await this.urgentRows(kinds)) {
        if (first.length >= (shardMode ? size : perTick)) break;
        if (r.vpnKind === 'openvpn' && ++own > perTick) continue;
        first.push(r);
      }
    }
    const rest = Math.max(0, free - first.length);
    if (rest === 0 && first.length === 0) return;

    const used = new Map<string, number>();
    for (const t of active()) if (t.ip) used.set(t.ip, (used.get(t.ip) ?? 0) + 1);
    // Plus de candidats que nécessaire : de quoi varier les serveurs.
    const rows = rest === 0 ? [] : await this.candidates(Math.min(rest * 3, rest + 2000), kinds, [...this.forgetRetryable(), ...first.map((r) => r.id)], full ? [1, 2] : undefined);
    // Plus assez de serveurs connus vivants ou jamais essayés pour les places libres : sources relues en avance.
    if (!full && rest > 0 && rows.filter((x) => x.tier <= 1).length < rest) this.refill();
    // Diversité : à priorité égale, d'abord les serveurs qu'on n'utilise pas encore (une liste publique répète la même adresse des centaines de fois).
    const others = rows
      .map((r, order) => {
        const rank = used.get(r.ip) ?? 0;
        used.set(r.ip, rank + 1);
        return { r, rank, order };
      })
      .sort((x, y) => x.r.tier - y.r.tier || x.rank - y.rank || x.order - y.order)
      .slice(0, rest)
      .map((x) => x.r);
    const picks: Row[] = [...first, ...others];
    if (picks.length === 0) return;

    const cfgs = await this.prisma.backendProxy.findMany({ where: { id: { in: picks.map((p) => p.id) } }, select: { id: true, vpnConfig: true } });
    const cfgBy = new Map(cfgs.map((c) => [c.id, c.vpnConfig]));
    const batch: { t: Tunnel; country: string | null }[] = [];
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
      t.ip = r.ip;
      t.country = r.country;
      // OpenVPN seul a besoin d'un emplacement de routage (OVPN_SLOTS max) ; attribué à CHAQUE démarrage
      // (un ancien numéro pouvait être repris entre-temps). WireGuard / V2Ray / SSH (sing-box) n'en utilisent pas : pas de limite de 100.
      if (t.kind === 'openvpn') {
        t.slot = this.freeSlot();
        if (t.slot >= OVPN_SLOTS) continue;
      } else t.slot = -1;
      // sing-box : regroupés dans des processus partagés (RAM) ; OpenVPN et le mode de repli : un processus par tunnel.
      if (t.kind !== 'openvpn' && shardMode) {
        t.state = 'starting';
        t.error = undefined;
        batch.push({ t, country: r.country });
      } else {
        // Repli (ou OpenVPN) : un processus par tunnel. Pendant un repli du mode partagé, on borne leur nombre.
        if (t.kind !== 'openvpn' && size > 1 && legacyActive() >= LEGACY_FALLBACK_MAX) {
          t.state = 'down';
          continue;
        }
        void this.start(t, r.country, max);
      }
    }
    for (let i = 0; i < batch.length; i += size) void this.startShard(batch.slice(i, i + size), max);
  }

  /** Arrête les tunnels dont la ligne a disparu (supprimée, expirée, blacklistée). */
  private async stopRemoved(): Promise<void> {
    const running = [...this.tunnels.values()].filter((t) => t.state === 'up' || t.state === 'starting').map((t) => t.id);
    if (running.length === 0) return;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "BackendProxy" WHERE id = ANY(${running}::text[]) AND "vpnKind" IS NOT NULL AND NOT archived AND NOT "isBlacklisted"`;
    const alive = new Set(rows.map((r) => r.id));
    for (const id of running) if (!alive.has(id)) await this.stop(id);
  }

  /**
   * Oublie les tunnels arrêtés qu'on peut de nouveau essayer (sinon la mémoire gardait chaque VPN essayé depuis le démarrage) et renvoie
   * ceux à ne PAS reprendre : actifs, en démarrage, en attente après un échec, ou doublon dont l'IP de sortie est encore servie.
   */
  private forgetRetryable(): string[] {
    const upIps = new Set<string>();
    for (const t of this.tunnels.values()) if (t.state === 'up' && t.exitIp) upIps.add(t.exitIp);
    const skip: string[] = [];
    const now = Date.now();
    for (const [id, t] of this.tunnels) {
      const busy = t.state === 'up' || t.state === 'starting' || !!t.proc || !!t.shard;
      // Doublon : attend tant que son IP de sortie est déjà servie. Échec ordinaire : délai croissant.
      if (busy || (now < t.nextTryAt && (!t.dupIp || upIps.has(t.dupIp)))) skip.push(id);
      else this.tunnels.delete(id);
    }
    return skip;
  }

  /**
   * Les meilleurs candidats, lus en base par ordre de priorité (jamais tout le stock : le charger toutes les 15 s bloquait le panel).
   * Jamais essayés : les plus récents d'abord (un lien tout juste publié a plus de chances de répondre). Les autres : le moins récemment utilisé.
   */
  private async candidates(limit: number, kinds: string[], exclude: string[], tiers: number[] = [0, 1, 2, 3]): Promise<(Row & { tier: number })[]> {
    const out: (Row & { tier: number })[] = [];
    if (kinds.length === 0) return out;
    for (const tier of tiers) {
      if (out.length >= limit) break;
      const rows = await this.prisma.$queryRaw<Row[]>`
        SELECT id, ip, "vpnKind", country FROM "BackendProxy" AS b
        WHERE ${TIERS[tier]} AND "vpnKind" IN (${Prisma.join(kinds)}) AND NOT archived AND NOT "isBlacklisted"
          AND NOT EXISTS (SELECT 1 FROM unnest(${exclude}::text[]) AS x(id) WHERE x.id = b.id)
        ORDER BY "lastChecked" ${tier === 1 ? Prisma.sql`DESC` : Prisma.sql`ASC`}
        LIMIT ${limit - out.length}`;
      for (const r of rows) out.push({ ...r, tier });
    }
    return out;
  }

  private freeSlot(): number {
    const used = new Set([...this.tunnels.values()].filter((t) => t.kind === 'openvpn' && t.slot >= 0 && (t.state === 'up' || t.state === 'starting')).map((t) => t.slot));
    let i = 0;
    while (used.has(i)) i += 1;
    return i;
  }

  /** Résultat d'un essai : écrit en base par lots (des milliers de tunnels = des milliers d'écritures isolées par minute). */
  private mark(id: string, working: boolean, ms?: number, country?: string | null) {
    this.settle(id, working ? 'ok' : 'failed');
    this.marks.set(id, { ok: working, ms: ms ?? null, country: working ? country || null : null });
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.markTimer) return;
    this.markTimer = setTimeout(() => void this.flushMarks(), 1000);
    this.markTimer.unref();
  }

  /** Passe par la file du stock : écrire des états pendant un nettoyage bloquait les deux (deadlock PostgreSQL). */
  private flushMarks(): Promise<void> {
    return this.inStockQueue(() => this.writeMarks());
  }

  private async writeMarks(): Promise<void> {
    if (this.markTimer) clearTimeout(this.markTimer);
    this.markTimer = undefined;
    await this.dropSurplus().catch((e) => this.logger.warn(`Doublons VPN non supprimés : ${(e as Error).message}`));
    const all = [...this.marks];
    this.marks.clear();
    for (let i = 0; i < all.length; i += 1000) {
      const values = Prisma.join(all.slice(i, i + 1000).map(([id, m]) => Prisma.sql`(${id}::text, ${m.ok}::boolean, ${m.ms}::float8, ${m.country}::text)`));
      await this.prisma.$executeRaw`
        UPDATE "BackendProxy" AS b SET
          "isWorking" = v.ok,
          "lastChecked" = (now() AT TIME ZONE 'UTC'),
          "failCount" = CASE WHEN v.ok THEN 0 ELSE b."failCount" + 1 END,
          "successCount" = b."successCount" + CASE WHEN v.ok THEN 1 ELSE 0 END,
          "averageLatency" = COALESCE(v.ms, b."averageLatency"),
          country = COALESCE(NULLIF(b.country, ''), v.country)
        FROM (VALUES ${values}) AS v(id, ok, ms, country)
        WHERE b.id = v.id`.catch((e) => this.logger.warn(`État des VPN non enregistré : ${(e as Error).message}`));
    }
  }

  private async checkHealth() {
    if (this.healthBusy) return;
    this.healthBusy = true;
    try {
      const due = [...this.tunnels.values()].filter((t) => t.state === 'up' && Date.now() - (t.lastCheck ?? 0) > HEALTH_EVERY_MS);
      let next = 0;
      const worker = async () => {
        while (next < due.length) {
          const t = due[next++];
          if (t.state === 'up') await this.health(t);
        }
      };
      await Promise.all(Array.from({ length: Math.min(HEALTH_CONCURRENCY_MAX, Math.max(HEALTH_CONCURRENCY, Math.ceil(due.length / 100)), due.length) }, worker));
    } finally {
      this.healthBusy = false;
    }
  }

  /** Sonde de démarrage, avec un plafond global d'essais simultanés (`first` : un import du panel passe devant la file). */
  private async startProbe(port: number, first = false) {
    if (this.probes >= PROBE_CONCURRENCY) await new Promise<void>((r) => (first ? this.probeQueue.unshift(r) : this.probeQueue.push(r)));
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
  private async retireDuplicate(t: Tunnel, ip: string, ms: number, country: string) {
    t.dupIp = ip;
    t.exitIp = ip;
    t.fails = 0;
    t.error = `doublon : IP de sortie ${ip} déjà servie`;
    t.nextTryAt = Date.now() + DUP_RETRY_MS;
    this.settle(t.id, 'duplicates');
    await this.stop(t.id, true);
    let spares = 0;
    for (const x of this.tunnels.values()) if (x !== t && x.dupIp === ip && x.state === 'down' && !this.surplus.has(x.id)) spares += 1;
    // Vivant dans tous les cas (un fichier personnel en double n'est pas supprimé).
    this.mark(t.id, true, ms, country);
    if (this.stockTight || spares >= SPARES_PER_EXIT) this.surplus.add(t.id);
  }

  /** Doublons au-delà des secours : supprimés du stock (ils y prenaient la place de serveurs jamais essayés) et retenus. */
  private async dropSurplus(): Promise<void> {
    const ids = [...this.surplus];
    this.surplus.clear();
    if (ids.length === 0) return;
    for (const { id, url } of await deleteDuplicateVpn(this.prisma, ids)) {
      this.seen.add(url, DUP_FORGET_HOURS);
      this.tunnels.delete(id);
    }
  }

  private async health(t: Tunnel) {
    t.lastCheck = Date.now();
    if (!t.port) return;
    try {
      const r = await probeThroughSocks(t.port, 15_000, true);
      t.fails = 0; // seuls des échecs CONSÉCUTIFS condamnent un tunnel (cumulés, trois incidents en plusieurs jours suffisaient)
      // L'IP de sortie a changé pour une IP déjà servie par un autre tunnel.
      const known = t.exitIp && net.isIP(r.ip) !== net.isIP(t.exitIp) ? t.exitIp : r.ip; // second avis en IPv6 : même sortie, autre famille
      if (known !== t.exitIp && this.isDuplicate(t, known)) return await this.retireDuplicate(t, known, r.ms, r.country);
      t.exitIp = known;
      t.latencyMs = r.ms;
      this.mark(t.id, true, r.ms, r.country);
    } catch (e) {
      t.fails += 1;
      this.logger.warn(`VPN ${t.id.slice(0, 8)} injoignable (${(e as Error).message}) — essai ${t.fails}`);
      if (t.fails >= 3) {
        await this.stop(t.id, true);
        t.error = 'ne répond plus';
        t.state = 'error';
        t.nextTryAt = Date.now() + Math.min(10 * 60_000, 30_000 * 2 ** Math.min(t.fails, 5));
        this.mark(t.id, false);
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
      if (this.isDuplicate(t, r.ip)) return await this.retireDuplicate(t, r.ip, r.ms, r.country);
      t.dupIp = undefined;
      t.exitIp = r.ip;
      t.latencyMs = r.ms;
      t.state = 'up';
      t.fails = 0;
      t.lastCheck = Date.now();
      this.mark(t.id, true, r.ms, r.country);
      this.logger.log(`VPN ${t.kind} ${t.id.slice(0, 8)} actif — IP de sortie ${r.ip} (${r.country}) en ${r.ms} ms`);
      // Essai réussi au-delà du plafond de tunnels actifs : connu vivant, on le libère (il reviendra par la rotation).
      if ([...this.tunnels.values()].filter((x) => x.state === 'up').length > max) {
        await this.stop(t.id, true);
        t.state = 'down';
      }
    } catch (e) {
      const msg = (e as Error).message;
      if (localShortage(`${msg} ${t.log.join(' ')}`)) {
        await this.stop(t.id, true);
        t.state = 'down';
        t.nextTryAt = Date.now() + 30_000;
        return;
      }
      t.fails += 1;
      t.error = (t.log.filter((l) => /error|fail|refused|timeout|denied|AUTH/i.test(l)).pop() || msg).slice(0, 200);
      this.logger.warn(`VPN ${t.kind} ${t.id.slice(0, 8)} : démarrage échoué (${t.error})`);
      await this.stop(t.id, true);
      t.state = 'error';
      t.nextTryAt = Date.now() + Math.min(15 * 60_000, 60_000 * 2 ** Math.min(t.fails, 4));
      this.mark(t.id, false);
      // Configuration illisible (clé mal encodée…) ou serveur qui intercepte le trafic : inutile de retenter, écarté pour de bon
      // (la source le retire à sa prochaine synchronisation).
      if (/configuration invalide|réponse invalide/.test(t.error ?? '')) {
        t.nextTryAt = Date.now() + 24 * 3600_000;
        await this.prisma.backendProxy.update({ where: { id: t.id }, data: { failCount: 99 } }).catch(() => undefined);
      }
      // Échec : on essaie vite un autre VPN au lieu d'attendre le prochain passage (15 s).
      this.soon();
    }
  }

  // ───────────────────────────── sing-box partagé (plusieurs tunnels, un processus) ─────────────────────────────

  /**
   * `n` ports locaux libres, réservés pour l'appelant. Choisis d'après la table du noyau : les demander un par un (`listen(0)`) bloquait
   * TOUT le panel quand des milliers de connexions occupent la plage (plusieurs secondes pour 500 ports).
   */
  private async freePorts(n: number): Promise<number[]> {
    const used = await this.kernelPorts(false);
    if (!used) return this.freePortsByBind(n); // hors Linux (développement)
    const read = (file: string) => fs.promises.readFile(file, 'utf8').catch(() => '');
    const [range, reserved] = await Promise.all([read('/proc/sys/net/ipv4/ip_local_port_range'), read('/proc/sys/net/ipv4/ip_local_reserved_ports')]);
    const [first, last] = range.trim().split(/\s+/).map(Number);
    const hi = last || 60999;
    // Au-dessus de 20000 quand la plage le permet : loin des ports de service et des ports dédiés habituels.
    const lo = hi - 20000 >= n * 4 ? Math.max(first || 32768, 20000) : first || 32768;
    for (const part of reserved.trim().split(',')) {
      const [a, b] = part.split('-').map(Number);
      for (let port = a; port > 0 && port <= (b || a); port++) used.add(port);
    }
    const ports: number[] = [];
    for (let tries = 0; ports.length < n && tries < n * 50; tries++) {
      const port = crypto.randomInt(lo, hi + 1);
      if (used.has(port) || this.reservedPorts.has(port)) continue;
      this.reservedPorts.add(port);
      ports.push(port);
    }
    if (ports.length < n) {
      ports.forEach((port) => this.reservedPorts.delete(port));
      throw new Error('plus assez de ports locaux libres');
    }
    return ports;
  }

  private async freePortsByBind(n: number): Promise<number[]> {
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

  /** Ports locaux d'après le noyau : tous ceux pris, ou seulement ceux en écoute (`null` hors Linux). */
  private async kernelPorts(listeningOnly: boolean): Promise<Set<number> | null> {
    const tables = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map((f) => fs.promises.readFile(f, 'utf8').catch(() => null)));
    if (tables[0] === null) return null;
    const line = /^\s*\d+: [0-9A-F]+:([0-9A-F]{4}) [0-9A-F]+:[0-9A-F]{4} ([0-9A-F]{2}) /gm;
    const out = new Set<number>();
    for (const table of tables) for (const m of (table ?? '').matchAll(line)) if (!listeningOnly || m[2] === '0A') out.add(parseInt(m[1], 16));
    return out;
  }

  private portOpen(port: number): Promise<boolean> {
    return new Promise((res) => {
      const c = net.connect({ host: '127.0.0.1', port }, () => {
        dropSocket(c);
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
    this.mark(t.id, false);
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
      this.soon(200);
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
    let portTries = 0;
    // Chaque tour retire au moins une configuration refusée ou change de ports : la boucle se termine.
    while (members.length > 0) {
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
        this.soon();
        return;
      } catch (e) {
        // Port local pris entre sa réservation et le démarrage (autre connexion sortante) : on retente aussitôt avec d'autres ports.
        // Plus le processus est gros, plus la collision est probable : davantage d'essais que pour les autres erreurs.
        if (/address already in use/i.test(log.join('\n')) && ++portTries < PORT_ATTEMPTS) continue;
        const faulty = shardFaultyIndexes(log.join('\n'), members.length);
        if (faulty.length > 0) {
          const bad = new Set(faulty);
          members.forEach((m, i) => {
            if (bad.has(i)) this.failMember(m.t, (log.find((l) => l.includes(`out${i}`) || l.includes(`[${i}]`)) ?? (e as Error).message), true);
          });
          members = members.filter((_, i) => !bad.has(i));
          continue;
        }
        // Échec sans indice exploitable : réessai plus tard (charge passagère). Après plusieurs échecs de suite, retour temporaire à un
        // processus par tunnel (au plus LEGACY_FALLBACK_MAX actifs : ~50 Mo chacun).
        if (!localShortage(`${(e as Error).message} ${log.join(' ')}`)) this.shardFailStreak += 1;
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

  private async bootShardRetry(tunnels: Tunnel[]): Promise<{ sh: Shard; ports: number[] }> {
    for (let attempt = 1; ; attempt++) {
      const log: string[] = [];
      try {
        return await this.bootShard(tunnels, log);
      } catch (e) {
        if (attempt >= PORT_ATTEMPTS || !/address already in use/i.test(log.join('\n'))) throw e;
      }
    }
  }

  /** Lance un processus sing-box portant ces tunnels et attend l'ouverture de tous les ports. `log` reçoit sa sortie. */
  private async bootShard(tunnels: Tunnel[], log: string[]): Promise<{ sh: Shard; ports: number[] }> {
    // Copie prise tout de suite : un tunnel arrêté pendant l'attente des ports perd sa configuration, et tout le lot échouait.
    const specs = tunnels.map((t) => ({ id: t.id, kind: t.kind, config: t.config }));
    const id = crypto.randomUUID();
    const file = path.join(this.dir, `shard-${id}.json`);
    let proc: ChildProcess | undefined;
    let ports: number[] = [];
    const release = () => ports.forEach((p) => this.reservedPorts.delete(p));
    try {
      ports = await this.freePorts(tunnels.length);
      const items = specs.map((t, i) => ({ ...t, port: ports[i] }));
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
        const listening = await this.kernelPorts(true);
        await Promise.all(
          ports.map(async (p) => {
            if (!opened.has(p) && (listening ? listening.has(p) : await this.portOpen(p))) opened.add(p);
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
              this.mark(t.id, false);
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
        const { sh, ports } = await this.bootShardRetry(moving);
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
      const r = await this.startProbe(t.port!, this.urgent.has(t.id));
      if (this.isDuplicate(t, r.ip)) return await this.retireDuplicate(t, r.ip, r.ms, r.country);
      t.dupIp = undefined;
      t.exitIp = r.ip;
      t.latencyMs = r.ms;
      t.state = 'up';
      t.fails = 0;
      t.error = undefined;
      t.lastCheck = Date.now();
      this.mark(t.id, true, r.ms, r.country);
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
        this.mark(t.id, false);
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
    const [port] = await this.freePorts(1);
    this.reservedPorts.delete(port);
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
        this.mark(t.id, false);
      }
    });
    // Attend l'ouverture du port d'entrée.
    const deadline = Date.now() + 15_000;
    for (;;) {
      if (proc.exitCode !== null) throw new Error(t.log.slice(-1)[0] || 'sing-box arrêté');
      const ok = await new Promise<boolean>((res) => {
        const c = net.connect({ host: '127.0.0.1', port }, () => {
          dropSocket(c);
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
