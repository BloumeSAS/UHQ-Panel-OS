import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { RequestLog } from './request-log';
import { FailureLog, type FailureReason } from './failure-log';
import { createServer, Server as NetServer, Socket } from 'net';
import { URL } from 'url';
import { timingSafeEqual } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { TrafficService } from '../traffic/traffic.service';
import { SettingsService } from '../../config/settings.service';
import { parseProxyList, buildProxyUrl } from '../../common/utils/proxy-parse';
import { randomString, isDomainBlocked, requestHosts } from '../../common/utils/proxy-format';
import { maskProxyUrl } from '../../common/utils/redact';
import { planBody } from './request-framing';
import { allowedPortRange } from '../../common/utils/port-validation';
import { NotificationService } from '../notifications/notification.service';
import { RateLimiterService } from '../../common/rate-limiter.service';
import { VpnService } from '../vpn/vpn.service';
import { VpnDetectionService } from './vpn-detection.service';
import { errorResponse } from './error-catalog';
import { effectiveTtl, isCountryAllowed, parseUsernameOptions, type UsernameOptions } from './username-options';
import { pickRule, rulesFor, type RetryRuleCfg } from './retry-rules';
import {
  performHandshake,
  tcpConnect,
  readUntil,
  bidirectionalPipe,
  PipeThrottle,
  TokenBucket,
} from './handshake';
import {
  NUM_RACERS,
  RACE_TIMEOUT_DEFAULT_MS,
  SessionRecord,
  TIMEOUT_DEFAULT_MS,
  UpstreamProxy,
} from './types';
import type { BackendProxy } from '@prisma/client';
import { BYTES_PER_GB } from '../../common/utils/units';
import { secureRandom } from '../../common/utils/safe-text';

/**
 * Port of `app/proxy_engine/server.py::ProxyServer`.
 *
 * Listens on PROXY_HOST:PROXY_PORT (default 0.0.0.0:8080) and accepts
 * HTTP / HTTPS-CONNECT client traffic, authenticates against the in-memory
 * user cache, then "races" N upstream proxies in parallel — first successful
 * tunnel wins, others are cancelled (except the residential fallback
 * fallback which is left running in the background per Phase 9 of the Python
 * engine).
 *
 * Preserved behaviours from the Python original:
 *  - sticky sessions parsed from `user[:session][:country]` in Basic-Auth
 *  - thread limiting per user with 429 enforcement
 *  - HTTP / SOCKS4 / SOCKS4a / SOCKS5 handshakes
 *  - permanent blacklist on upstream codes 400 / 407
 *  - in-memory proxy pool + user list, refreshed every 30s / 60s
 *  - country-suffix injection in the residential fallback URL
 *  - traffic accounting + 403 / Captcha / geo-block target detection
 *  - dead-proxy DB cleanup every 12h, session sweeper every 60s
 */
@Injectable()
export class ProxyServerService implements OnModuleDestroy {
  private readonly logger = new Logger(ProxyServerService.name);

  // Config ---------------------------------------------------------------
  private readonly host = process.env.PROXY_HOST ?? '0.0.0.0';
  private readonly port = Number(process.env.PROXY_PORT ?? 990);
  // Timeouts lus dynamiquement depuis la config DB (fallback env).
  private get timeoutMs(): number {
    return this.settings.getNumber('proxyTimeout') * 1000 || TIMEOUT_DEFAULT_MS;
  }
  private get racingTimeoutMs(): number {
    return this.settings.getNumber('proxyRacingTimeout') * 1000 || RACE_TIMEOUT_DEFAULT_MS;
  }
  // Ferme un tunnel sans aucune donnée échangée depuis ce délai — récupère les
  // connexions "mortes" (client disparu sans FIN/RST, ex. PC éteint) qui,
  // sans ça, restaient comptées comme actives indéfiniment.
  private get idleTimeoutMs(): number {
    return this.settings.getNumber('connectionIdleTimeout') * 1000 || 600_000;
  }
  // Proxy résidentiel de secours (fallback) : config DB (fallback env).
  /** Fallback d'une catégorie : UNIQUEMENT celui configuré pour elle (Paramètres → Fallback par catégorie). Pas de fallback global. */
  private fallbackUrlFor(pool: string | null | undefined): string | null {
    const cfg = pool ? this.poolFallbackCfg.get(pool) : undefined;
    return cfg && cfg.enabled ? cfg.url || null : null;
  }

  // State / caches -------------------------------------------------------
  /** Un net.Server par port d'écoute actif (port par défaut + ports dédiés pool/user). */
  private readonly servers = new Map<number, NetServer>();
  private syncing = false;
  /** port → nom de pool : ce port force CETTE pool, prioritaire sur `user.pool`. */
  private readonly portPoolMap = new Map<number, string>();
  /** nom de pool → port : pool assignée à un compte, dédiée à CE port (407 sur tout autre port). */
  private readonly poolPortMap = new Map<string, number>();
  /** Pools "Toujours en ligne" : un échec réel de connexion ne doit jamais les marquer KO (le checker les force déjà à isWorking=true, cf. checker.service.ts). */
  private readonly alwaysOnlinePoolSet = new Set<string>();
  /** Pools "Anti-VPN" : toute IP cliente identifiée VPN/hébergeur (cf. VpnDetectionService) est rejetée + bannie sur ces pools. */
  private readonly antiVpnPoolSet = new Set<string>();
  /** Pools avec un multiplicateur de consommation ≠ 1 (nom → multiplicateur). */
  private readonly poolMultiplierMap = new Map<string, number>();
  /**
   * nom de pool → gabarit de username pour le fallback résidentiel
   * (ex. "{user}-country-{country}"). Absent = format par défaut du moteur
   * ("{user}__country__{country}"), cf. `getFallbackUpstream`.
   */
  private readonly poolFallbackFormatMap = new Map<string, string>();
  /** Catégories dont le format « pays » sert AUSSI de gabarit par défaut à leurs proxies avec identifiants (option `countryFormatForProxies`). */
  private readonly poolProxyFormatMap = new Map<string, string>();
  /** nom de pool → fallback propre (URL) et interrupteur (false = aucun fallback pour cette catégorie). */
  private readonly poolFallbackCfg = new Map<string, { url: string | null; enabled: boolean }>();
  /** Règles de retry actives (rechargées avec la configuration des ports, cf. `syncListeners`). Aucune règle = comportement inchangé. */
  private retryRules: RetryRuleCfg[] = [];
  /** Amonts écartés temporairement par une règle de retry (id → fin du bannissement, ms). En mémoire : perdu au redémarrage. */
  private readonly tempBans = new Map<string, number>();
  /** port → username : ce port est exclusif à CE compte (407 pour tout autre). */
  private readonly portUserMap = new Map<number, string>();
  /** Plage publiée par Docker (PROXY_PORT_RANGE="min-max", défaut 9000-9250) — avertissement non-bloquant ici (le blocage dur est fait à l'écriture, cf. `assertPortAvailable`). */
  private readonly portRange = allowedPortRange();
  /** Active threads per username — atomic-ish under JS single-thread model */
  private readonly activeThreads = new Map<string, number>();
  /** Sticky sessions: key = "user:sessionId" */
  private readonly sessions = new Map<string, SessionRecord>();
  /**
   * Identifiants temporaires "session statique" — générés via
   * `GET /me/proxies/:id/static-session`. Chaque entrée pointe vers le VRAI
   * compte (`parentUsername`) mais épingle son propre upstream (comme une
   * session sticky) sans exposer ni le username réel ni un champ "session"
   * séparé au client : la ligne fournie est un simple `host:port:user:pass`.
   */
  private readonly tempCredentials = new Map<
    string,
    { parentUsername: string; password: string; expiresAt: number }
  >();
  /** Memory-only auth: every UserProxy keyed by username */
  private userListCache = new Map<string, any>();
  /** Connexions refusées récentes (en mémoire) — « pourquoi ça ne marche pas ? ». */
  private readonly failures = new FailureLog();
  private readonly requests = new RequestLog();
  /** Connexions NON encore authentifiées, par IP (plafonné : protège les descripteurs de fichiers). */
  private readonly preAuthByIp = new Map<string, number>();
  // Large : un client légitime ouvre souvent des centaines de connexions d'un coup (logiciel à N threads) ; la vraie limite est
  // celle de threads du compte. 40 coupait les rafales (≈ « limité à 100 sessions » vu du client). Garde-fou anti-descripteurs seulement.
  private static readonly MAX_PREAUTH_PER_IP = 2000;
  /** Recherches de compte en cours (partagées entre connexions simultanées sur le même identifiant). */
  private readonly userLookups = new Map<string, Promise<any>>();
  /** Dernier log « refus » par IP : une inondation ne doit pas remplir le journal (mémoire, SSE, fichiers). */
  private readonly refusalLogAt = new Map<string, number>();

  /**
   * Refus : envoie l'erreur JSON puis FERME la socket (1 s max pour la livrer). Avant : `end()` seul = demi-fermeture ; un client qui
   * ne fermait pas son côté gardait la socket (et ses tampons) ouverte indéfiniment — une inondation de connexions refusées
   * (IP bannie, quota, compte bloqué…) faisait grimper la mémoire.
   */
  private rejectClient(client: Socket, body: string | Buffer): void {
    try {
      if (client.destroyed) return;
      client.removeAllListeners('data');
      client.end(body);
      const t = setTimeout(() => client.destroy(), 1000);
      t.unref();
      client.once('close', () => clearTimeout(t));
    } catch {
      client.destroy();
    }
  }

  /** true si on peut journaliser un refus pour cette IP (au plus 1 toutes les 10 s par IP). */
  /** Un compte bloqué / au quota qui insiste écrivait des dizaines de milliers de lignes : une par minute et par compte suffit. */
  private shouldLogAccount(key: string): boolean {
    const now = Date.now();
    if (now - (this.refusalLogAt.get(key) ?? 0) < 60_000) return false;
    if (this.refusalLogAt.size > 10_000) this.refusalLogAt.clear();
    this.refusalLogAt.set(key, now);
    return true;
  }

  private shouldLogRefusal(ip: string): boolean {
    const now = Date.now();
    const last = this.refusalLogAt.get(ip) ?? 0;
    if (now - last < 10_000) return false;
    if (this.refusalLogAt.size > 10_000) this.refusalLogAt.clear();
    this.refusalLogAt.set(ip, now);
    return true;
  }
  private static readonly MAX_HEADER_LINES = 100;
  private static readonly MAX_HEADER_BYTES = 32 * 1024;
  private static readonly PREAUTH_BUDGET_MS = 15_000;
  /**
   * IP bannies (indépendant des comptes) — vérifié avant même l'authentification
   * pour couper court à toute tentative depuis cette IP. Rechargé au boot, toutes
   * les 60s, et immédiatement après chaque écriture via `invalidateBanCache()`.
   */
  private bannedIpSet = new Set<string>();
  /** IP autorisées : jamais bannies, quelle que soit l'origine du ban. */
  private whitelistedIpSet = new Set<string>();
  /** Cache des listes privées d'upstreams parsées, clé = texte brut `customProxies`. */
  private readonly customUpstreamCache = new Map<string, UpstreamProxy[]>();
  /** Top-N best-performing working proxies (refreshed every 30s) */
  private proxyPoolCache: UpstreamProxy[] = [];
  /** Cache indexé par catégorie (évite de refiltrer tout le cache à chaque connexion) et amonts retirés depuis le dernier rechargement. */
  private poolIndex = new Map<string, UpstreamProxy[]>();
  private removedIds = new Set<string>();
  private proxyMapCache = new Map<string, UpstreamProxy>();
  /**
   * Dernière sélection d'un upstream (par id) — sert à pénaliser temporairement
   * un proxy qui vient d'être choisi pour éviter qu'un même "meilleur" proxy
   * ne soit réutilisé en boucle H24 même s'il reste en tête du classement.
   */
  private readonly lastPickedAt = new Map<string, number>();
  /** Fenêtre de refroidissement après sélection (ms) avant qu'un proxy ne redevienne pleinement éligible. */
  private static readonly PICK_COOLDOWN_MS = 60_000;
  /**
   * Latence (ms) supposée pour un proxy jamais mesuré (fraîchement scrapé) —
   * volontairement pessimiste : il reste tentable (exploration) sans passer
   * devant les proxies déjà éprouvés.
   */
  private static readonly UNKNOWN_LATENCY_MS = 20_000;
  /** Délai max de connexion TCP d'un concurrent de course (un proxy sain accepte en bien moins d'1 s). */
  private static readonly RACER_CONNECT_TIMEOUT_MS = 2_000;
  /** id upstream → nombre de rejets TLS (certificat refusé par le client) observés. */
  private readonly tlsRejects = new Map<string, number>();
  /** Endpoint (`ip:port`) d'une liste privée → protocole qui y a fonctionné en dernier. */
  private readonly customProtocolWins = new Map<string, string>();
  /** Octets par "Go" (décimal, cf. common/utils/units). */
  private static readonly GiB = BYTES_PER_GB;
  /** Toutes les connexions clientes ouvertes (coupées proprement à l'arrêt). */
  private readonly clientSockets = new Set<Socket>();
  /**
   * Tunnels établis par compte (clé = vrai username du compte, y compris pour
   * les identifiants temporaires/sessions) — permet de couper en direct un
   * compte qui dépasse son quota, est bloqué, expire ou est supprimé.
   */
  private readonly accountSockets = new Map<string, Set<Socket>>();
  /**
   * Seaux de débit PAR COMPTE (`bandwidthLimit`, Ko/s) partagés par tous ses
   * tunnels — avant, la limite s'appliquait à chaque connexion : un compte à
   * 100 threads avait 100× son débit. Libéré quand le compte n'a plus de tunnel.
   */
  private readonly throttles = new Map<string, { limit: number; throttle: PipeThrottle }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly traffic: TrafficService,
    private readonly settings: SettingsService,
    private readonly notificationService: NotificationService,
    private readonly rateLimiter: RateLimiterService,
    private readonly vpnDetection: VpnDetectionService,
    private readonly vpnTunnels: VpnService,
  ) {
    // Après chaque écriture du trafic en base, le cache mémoire reçoit le
    // `usedGb` réel — sinon il restait figé jusqu'au refresh 60s et le quota
    // était évalué sur une valeur périmée.
    this.traffic.setUsageListener((username, usedGb) => {
      const u = this.userListCache.get(username);
      if (u) u.usedGb = usedGb;
    });
  }

  // ===== Lifecycle =====================================================

  /**
   * Boot the TCP server. Pre-warms caches *before* accepting connections
   * so the very first client doesn't suffer a cold DB round trip.
   * Mirrors `ProxyServer.start()` in the Python version.
   */
  async start(): Promise<void> {
    await this.prewarmCaches();
    await this.syncListeners();
    this.startBackgroundTasks();
  }

  private async prewarmCaches(): Promise<void> {
    try {
      await this.prisma.ensureConnection();
      const users = await this.prisma.userProxy.findMany();
      this.userListCache = new Map(users.map((u) => [u.username, u]));
      const proxies = await this.loadProxyPoolCache();
      if (proxies.length > 0) {
        this.setProxyPoolCache(proxies);
      }
      await this.reloadBannedIps();
      this.logger.log('Caches pre-warmed (users & proxies).');
    } catch (e) {
      this.logger.error(`Failed to pre-warm caches: ${e}`);
    }
  }

  /**
   * Charge le cache mémoire du pool **par pool** (une requête par pool
   * distincte + le "bucket" partagé `pool: null`), plutôt qu'un seul top-N
   * global toutes pools confondues trié par `successCount`.
   *
   * Bug corrigé (v2.4.4) : avec un seul top-N global, une pool dédiée qui
   * contient déjà des proxies scrapés à bon historique remplissait sa
   * tranche du cache — `getUpstreamProxy` prenait alors TOUJOURS la branche
   * cache (jamais vide) et ne retombait donc jamais sur le fallback DB
   * scopé par pool. Un proxy fraîchement ajouté manuellement dans cette même
   * pool (successCount=0, jamais entré dans le top global) restait alors
   * invisible indéfiniment, même après des milliers de requêtes. Chaque pool
   * a maintenant sa propre tranche garantie dans le cache, indépendamment de
   * la taille des autres pools.
   */
  private async loadProxyPoolCache(): Promise<UpstreamProxy[]> {
    // UNE requête pour tout le stock actif, toutes catégories (avant : une pour lister les catégories — calculée en mémoire par Prisma sur
    // TOUTES les lignes — puis une par catégorie, toutes les 30 s).
    const rows = await this.prisma.backendProxy.findMany({
      where: { isWorking: true },
      // PAS de `take`/tri par successCount ici : une pool déjà bien fournie en proxies performants (successCount élevé) tronquerait sinon
      // systématiquement les entrées neuves (successCount=0, ex. ajout manuel) hors du cache — elles n'auraient alors JAMAIS l'occasion
      // d'accumuler du succès. Le cache doit contenir TOUT le stock actif ; c'est le trust score + tirage pondéré (`weightedPick`) qui
      // arbitre la qualité au moment du choix, pas un ORDER BY + LIMIT qui exclurait déjà les nouveaux venus en amont.
      select: {
        id: true,
        url: true,
        protocol: true,
        ip: true,
        port: true,
        country: true,
        pool: true,
        provider: true,
        countryFormat: true,
        successCount: true,
        failureCount: true,
        averageLatency: true,
      },
    });
    return rows.map((p) => this.mapDbProxy(p)).filter(Boolean) as UpstreamProxy[];
  }

  /**
   * Recalcule les ports désirés (port par défaut + ports dédiés pool/user en
   * DB), ouvre les listeners manquants et ferme proprement (sans tuer les
   * connexions en cours, même comportement que `onModuleDestroy`) ceux qui ne
   * sont plus désirés. Appelé au boot, juste après chaque écriture pool/user
   * affectant `port` (via `invalidatePortCache`), et en filet de sécurité
   * toutes les 30s (cf. `startBackgroundTasks`).
   */
  async syncListeners(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const [pools, users, alwaysOnlinePools, fallbackFormatPools, antiVpnPools, multiplierPools, retryRows] = await Promise.all([
        this.prisma.proxyPool.findMany({ where: { port: { not: null } } }),
        this.prisma.userProxy.findMany({ where: { port: { not: null } } }),
        this.prisma.proxyPool.findMany({ where: { alwaysOnline: true }, select: { name: true } }),
        // Toutes les pools (pas seulement celles avec un port dédié) qui ont
        // un format de username fallback custom — la grande majorité des
        // pools partagent le port par défaut et seraient exclues du fetch ci-dessus.
        this.prisma.proxyPool.findMany({
          where: { OR: [{ fallbackCountryFormat: { not: null } }, { fallbackProxyUrl: { not: null } }, { fallbackEnabled: false }] },
          select: { name: true, fallbackCountryFormat: true, fallbackProxyUrl: true, fallbackEnabled: true, countryFormatForProxies: true },
        }),
        this.prisma.proxyPool.findMany({ where: { antiVpnEnabled: true }, select: { name: true } }),
        this.prisma.proxyPool.findMany({
          where: { trafficMultiplier: { not: 1 } },
          select: { name: true, trafficMultiplier: true },
        }),
        this.prisma.retryRule.findMany({ where: { enabled: true }, orderBy: { createdAt: 'asc' } }),
      ]);
      this.retryRules = retryRows.map((r) => ({
        id: r.id, pool: r.pool, username: r.username, statuses: r.statuses, retries: r.retries,
        banMinutes: r.banMinutes, switchCountry: r.switchCountry, enabled: r.enabled,
      }));
      this.portPoolMap.clear();
      this.poolPortMap.clear();
      for (const p of pools) if (p.port) {
        this.portPoolMap.set(p.port, p.name);
        this.poolPortMap.set(p.name, p.port);
      }
      this.portUserMap.clear();
      for (const u of users) if (u.port) this.portUserMap.set(u.port, u.username);
      this.alwaysOnlinePoolSet.clear();
      for (const p of alwaysOnlinePools) this.alwaysOnlinePoolSet.add(p.name);
      this.poolFallbackFormatMap.clear();
      this.poolProxyFormatMap.clear();
      this.poolFallbackCfg.clear();
      for (const p of fallbackFormatPools) {
        if (p.fallbackCountryFormat) this.poolFallbackFormatMap.set(p.name, p.fallbackCountryFormat);
        if (p.fallbackCountryFormat && p.countryFormatForProxies) this.poolProxyFormatMap.set(p.name, p.fallbackCountryFormat);
        this.poolFallbackCfg.set(p.name, { url: p.fallbackProxyUrl, enabled: p.fallbackEnabled });
      }
      this.antiVpnPoolSet.clear();
      for (const p of antiVpnPools) this.antiVpnPoolSet.add(p.name);
      this.poolMultiplierMap.clear();
      for (const p of multiplierPools) {
        if (p.trafficMultiplier > 0) this.poolMultiplierMap.set(p.name, p.trafficMultiplier);
      }

      const desired = new Set<number>([
        this.port,
        ...this.portPoolMap.keys(),
        ...this.portUserMap.keys(),
      ]);

      for (const port of desired) {
        if (this.servers.has(port)) continue;
        if (port !== this.port && (port < this.portRange.min || port > this.portRange.max)) {
          this.logger.warn(
            `Port ${port} hors de PROXY_PORT_RANGE (${this.portRange.min}-${this.portRange.max}) — ` +
              `ne sera pas joignable depuis l'extérieur sans le republier dans docker-compose.yml.`,
          );
        }
        try {
          await this.listenOn(port);
        } catch (e) {
          this.logger.error(`Échec de bind sur le port ${port}: ${e}`);
        }
      }

      for (const [port, server] of this.servers) {
        if (desired.has(port)) continue;
        server.close();
        this.servers.delete(port);
        this.logger.log(`Listener fermé sur le port ${port} (plus assigné à une pool/un compte).`);
      }
    } finally {
      this.syncing = false;
    }
  }

  /** Déclenchement immédiat depuis les services panel après écriture pool/user. */
  public invalidatePortCache(): void {
    void this.syncListeners();
  }

  private listenOn(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer({ allowHalfOpen: false });
      // High backlog mirrors backlog=2048 from the Python `start_server` call.
      server.maxConnections = 1_000_000;
      server.on('connection', (s) => this.handleClient(s, port));
      server.once('error', (e) => {
        this.logger.error(`Listener error on port ${port}: ${e}`);
        reject(e);
      });
      server.listen({ host: this.host, port, backlog: 2048 }, () => {
        this.logger.log(`Proxy Server listening on ${this.host}:${port}`);
        this.servers.set(port, server);
        resolve();
      });
    });
  }

  private startBackgroundTasks(): void {
    // _session_cleaner — expired sticky sessions every 60s
    setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.sessions) {
        if (now > v.expiresAt) this.sessions.delete(k);
      }
      for (const [k, v] of this.tempCredentials) {
        if (now > v.expiresAt) this.tempCredentials.delete(k);
      }
    }, 60_000);

    // _background_pool_refresher — cache par pool, toutes les 30s
    setInterval(async () => {
      try {
        await this.prisma.ensureConnection();
        const proxies = await this.loadProxyPoolCache();
        if (proxies.length > 0) {
          this.setProxyPoolCache(proxies);
        }
      } catch (e) {
        this.logger.error(`Failed to refresh proxy pool cache: ${e}`);
      }
      // Filet de sécurité : capte les ports assignés/retirés en DB sans passer
      // par invalidatePortCache (écriture directe, autre instance, etc.)
      try {
        await this.syncListeners();
      } catch (e) {
        this.logger.error(`Failed to sync port listeners: ${e}`);
      }
    }, 30_000);

    // _background_user_refresher — full user list every 60s
    setInterval(async () => {
      try {
        await this.prisma.ensureConnection();
        const users = await this.prisma.userProxy.findMany();
        this.userListCache = new Map(users.map((u) => [u.username, u]));
        // Filet de sécurité : coupe les tunnels ouverts d'un compte devenu
        // inéligible sans passer par invalidateUserCache (expiration atteinte,
        // suppression/blocage par écriture directe en base, etc.).
        for (const username of this.accountSockets.keys()) {
          const u = this.userListCache.get(username);
          const reason = u ? this.ineligibleReason(u) : 'account deleted';
          if (reason) this.disconnectAccount(username, reason);
        }
      } catch (e) {
        this.logger.error(`Failed to refresh user cache: ${e}`);
      }
      try {
        await this.reloadBannedIps();
      } catch (e) {
        this.logger.error(`Failed to refresh banned IP cache: ${e}`);
      }
    }, 60_000);
  }

  /**
   * Appelé après toute écriture sur un compte (panel, API). Recharge l'entrée
   * immédiatement et coupe ses tunnels ouverts s'il n'a plus le droit de
   * consommer (bloqué, expiré, supprimé, quota atteint) — avant, un tunnel
   * déjà établi continuait à consommer indéfiniment après un blocage.
   */
  public invalidateUserCache(username: string): void {
    this.userListCache.delete(username);
    void this.prisma.userProxy
      .findUnique({ where: { username } })
      .then((row) => {
        if (row) this.userListCache.set(username, row);
        const reason = row ? this.ineligibleReason(row) : 'account deleted';
        if (reason) this.disconnectAccount(username, reason);
      })
      .catch((e) => this.logger.debug(`Reload of ${username} failed: ${e}`));
  }

  /** Octets consommés par le compte : écrits en base (`usedGb`) + pas encore flushés. */
  private consumedBytes(user: any): number {
    return (user.usedGb ?? 0) * ProxyServerService.GiB + this.traffic.getPendingBytes(user.username);
  }

  private isOverQuota(user: any): boolean {
    return user.totalGb > 0 && this.consumedBytes(user) >= user.totalGb * ProxyServerService.GiB;
  }

  /** Raison pour laquelle un compte ne doit plus faire passer de trafic (null = OK). Hors whitelist IP. */
  private ineligibleReason(user: any): string | null {
    if (user.isBlocked) return 'blocked';
    if (user.expiresAt && new Date(user.expiresAt).getTime() < Date.now()) return 'expired';
    if (this.isOverQuota(user)) return 'data quota reached';
    return null;
  }

  /** Coupe tous les tunnels établis d'un compte. */
  private disconnectAccount(username: string, reason: string): void {
    const sockets = this.accountSockets.get(username);
    if (!sockets) return;
    let cut = 0;
    for (const s of sockets) {
      if (s.destroyed) continue;
      s.destroy();
      cut += 1;
    }
    if (cut > 0) this.logger.warn(`Cut ${cut} open tunnel(s) of ${username}: ${reason}`);
  }

  /** Recharge la liste des IP bannies en mémoire (bans non expirés uniquement). */
  private async reloadBannedIps(): Promise<void> {
    const rows = await this.prisma.bannedIp.findMany({
      where: { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { ip: true },
    });
    this.bannedIpSet = new Set(rows.map((r) => r.ip));
    const white = await this.prisma.whitelistedIp.findMany({ select: { ip: true } });
    this.whitelistedIpSet = new Set(white.map((r) => r.ip));
  }

  /** Déclenchement immédiat depuis le panel après un ban/débannissement. */
  public invalidateBanCache(): void {
    void this.reloadBannedIps().catch((e) => this.logger.error(`Failed to reload banned IPs: ${e}`));
  }

  /** Connexion venant du serveur lui-même (ex. « Tester la connexion » du panel) : jamais bannie. */
  private isLoopback(ip: string): boolean {
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }

  /** Adresse interdite pour un amont du pool partagé. Loopback / lien-local / non spécifiée : toujours ; privée : sauf réglage. */
  private isForbiddenUpstreamAddress(addr?: string): boolean {
    if (!addr) return false;
    const ip = addr.replace(/^::ffff:/, '');
    if (/^127\./.test(ip) || ip === '::1' || /^169\.254\./.test(ip) || /^fe[89ab]/i.test(ip) || ip === '0.0.0.0' || ip === '::') return true;
    const priv = /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || /^f[cd]/i.test(ip) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
    return priv && !this.settings.getBool('allowPrivateUpstreams');
  }

  getAccountFailures(username: string, limit = 50) {
    return this.failures.forUser(username, limit);
  }

  /** Vue CLIENT (aucun champ interne). */
  getAccountRequests(username: string, limit = 50) {
    return this.requests.forUser(username, limit);
  }

  /** Vue ADMIN (inclut l'amont et la catégorie). */
  getRecentRequests(limit = 100) {
    return this.requests.recent(limit);
  }

  getRecentFailures(limit = 100) {
    return this.failures.recent(limit);
  }

  private isIpBanned(ip: string): boolean {
    return !!ip && !this.whitelistedIpSet.has(ip) && this.bannedIpSet.has(ip);
  }

  /**
   * Compte les échecs d'authentification proxy par IP (fenêtre glissante,
   * même mécanisme que le frein sur /auth/login) et bannit automatiquement
   * au-delà du seuil configuré — port 990 n'avait sinon aucune protection
   * anti-brute-force, contrairement au login panel. Ban temporaire (durée
   * configurable), via la même table que le bannissement manuel : visible
   * et révocable depuis IP bannies.
   */
  private async registerAuthFailure(ip: string): Promise<void> {
    if (!ip || this.isLoopback(ip) || this.whitelistedIpSet.has(ip) || !this.settings.getBool('proxyAuthAutoBanEnabled')) return;
    const threshold = this.settings.getPositiveNumber('proxyAuthFailBanThreshold') || 15;
    const windowSec = this.settings.getPositiveNumber('proxyAuthFailBanWindowSec') || 60;
    const allowed = this.rateLimiter.check(`proxyauth-fail:${ip}`, threshold, windowSec * 1000);
    if (allowed) return; // sous le seuil — rien à faire

    // Déjà bannie (ex. un burst a déjà déclenché le ban il y a quelques
    // secondes) : ne pas re-notifier/re-écrire à chaque nouvel échec.
    if (this.bannedIpSet.has(ip)) return;

    try {
      const durationHours = this.settings.getPositiveNumber('proxyAuthAutoBanDurationHours') || 24;
      const expiresAt = new Date(Date.now() + durationHours * 3600_000);
      await this.prisma.bannedIp.upsert({
        where: { ip },
        create: { ip, reason: `Auto-ban : ${threshold}+ échecs d'auth proxy en ${windowSec}s`, expiresAt, createdBy: 'auto' },
        update: { reason: `Auto-ban : ${threshold}+ échecs d'auth proxy en ${windowSec}s`, expiresAt, createdBy: 'auto' },
      });
      this.invalidateBanCache();
      this.logger.warn(`Auto-ban : ${ip} (${threshold}+ échecs d'auth en ${windowSec}s), ${durationHours}h`);
      void this.notificationService.notifyProxyAuthAutoBan(ip, threshold, windowSec, durationHours);
    } catch (e) {
      this.logger.error(`Échec de l'auto-ban pour ${ip}: ${e}`);
    }
  }

  /**
   * Ban immédiat (pas de compteur/fenêtre — une seule détection VPN positive
   * suffit) déclenché par l'option "Anti-VPN" d'une pool. Même table que les
   * autres auto-bans (BannedIp, visible/révocable depuis IP bannies) — durée
   * configurable (`vpnBanDurationHours`, Paramètres → Sécurité, défaut 24h) :
   * la détection (proxycheck.io + heuristique ASN, cf. VpnDetectionService)
   * n'est pas infaillible, un ban permanent exposerait trop aux faux positifs.
   */
  private async banVpnIp(ip: string, poolName: string): Promise<void> {
    if (!ip || this.isLoopback(ip) || this.whitelistedIpSet.has(ip) || this.bannedIpSet.has(ip)) return;
    try {
      const durationHours = this.settings.getPositiveNumber('vpnBanDurationHours') || 24;
      const expiresAt = new Date(Date.now() + durationHours * 3600_000);
      const reason = `Auto-ban : VPN détecté (anti-VPN activé sur la pool "${poolName}")`;
      await this.prisma.bannedIp.upsert({
        where: { ip },
        create: { ip, reason, expiresAt, createdBy: 'auto' },
        update: { reason, expiresAt, createdBy: 'auto' },
      });
      this.invalidateBanCache();
      void this.notificationService.notifyVpnAutoBan(ip, poolName, durationHours);
    } catch (e) {
      this.logger.error(`Échec de l'auto-ban VPN pour ${ip}: ${e}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    const closing = Promise.all(
      Array.from(this.servers.values()).map((s) => new Promise<void>((r) => s.close(() => r()))),
    );
    // `server.close()` n'aboutit qu'une fois TOUTES les connexions terminées :
    // avec des tunnels longue durée, l'arrêt restait bloqué jusqu'au SIGKILL
    // de Docker — et le flush final du trafic (TrafficService,
    // beforeApplicationShutdown) n'avait jamais lieu. On coupe donc les
    // connexions clientes : leurs octets déjà livrés sont dans le buffer.
    for (const s of this.clientSockets) s.destroy();
    await Promise.race([closing, new Promise((r) => setTimeout(r, 3000))]);
    this.servers.clear();
  }

  // ===== Inspection helpers (used by /api/v1/common) ===================

  getActiveThreads(): Map<string, number> {
    return this.activeThreads;
  }

  getSessions(): Map<string, SessionRecord> {
    return this.sessions;
  }

  /** Returns { proxyId: sessionCount } — used by /api/v1/common/proxies */
  getSessionUsageMap(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const v of this.sessions.values()) {
      out[v.proxyId] = (out[v.proxyId] ?? 0) + 1;
    }
    return out;
  }

  /** Tunnels actuellement ouverts, clé = id du BackendProxy upstream. */
  private readonly activeUpstreamConnections = new Map<
    string,
    { url: string; ip: string; port: number; protocol: string; pool: string | null; count: number; users: Set<string> }
  >();

  /** Snapshot pour le dashboard : proxies backend actuellement utilisés en direct. */
  getActiveUpstreamProxies(): Array<{ id: string; url: string; ip: string; port: number; protocol: string; pool: string | null; connections: number; users: string[] }> {
    return Array.from(this.activeUpstreamConnections.entries()).map(([id, v]) => ({
      id,
      url: v.url,
      ip: v.ip,
      port: v.port,
      protocol: v.protocol,
      pool: v.pool,
      connections: v.count,
      users: Array.from(v.users),
    }));
  }

  private trackUpstreamOpen(upstream: UpstreamProxy, username: string): void {
    let entry = this.activeUpstreamConnections.get(upstream.id);
    if (!entry) {
      entry = { url: upstream.url, ip: upstream.ip, port: upstream.port, protocol: upstream.protocol, pool: upstream.pool ?? null, count: 0, users: new Set() };
      this.activeUpstreamConnections.set(upstream.id, entry);
    }
    entry.count += 1;
    entry.users.add(username);
  }

  private trackUpstreamClose(upstreamId: string | null, username: string): void {
    if (!upstreamId) return;
    const entry = this.activeUpstreamConnections.get(upstreamId);
    if (!entry) return;
    entry.count = Math.max(0, entry.count - 1);
    if (entry.count === 0) {
      this.activeUpstreamConnections.delete(upstreamId);
    } else {
      entry.users.delete(username);
    }
  }

  // ===== Per-connection main loop =====================================

  private async handleClient(client: Socket, boundPort: number): Promise<void> {
    client.setNoDelay(true);
    // Filet de sécurité PERMANENT contre les erreurs socket (ECONNRESET,
    // etc.) — sans listener 'error' toujours présent, Node relance l'erreur
    // comme exception non interceptée dès qu'aucun listener ponctuel
    // (readUntil, handshake, bidirectionalPipe) n'est attaché à ce moment
    // précis. Voir le même correctif sur les sockets upstream (tcpConnect).
    client.on('error', () => {});

    // Ban IP : coupé avant même de lire la moindre donnée — `remoteAddress`
    // est déjà connu à l'établissement de la connexion TCP, pas besoin
    // d'attendre la requête pour rejeter. "Erreur HTTP" écrite en dur car le
    // protocole du client (HTTP proxy le plus souvent) n'est pas encore connu.
    const clientIp = client.remoteAddress?.replace(/^::ffff:/, '') ?? '';
    if (this.isIpBanned(clientIp)) {
      this.failures.record('(IP)', false, { ip: clientIp, reason: 'banned_ip', port: boundPort });
      this.rejectClient(client, errorResponse('UHQ_IP_BANNED'));
      return;
    }

    // Plafond de connexions pas encore authentifiées par IP (le loopback — test du panel — est exempté) :
    // sans lui, quelques machines pouvaient épuiser les descripteurs de fichiers du process avec des sockets muets.
    let preAuthHeld = false;
    const releasePreAuth = () => {
      if (!preAuthHeld) return;
      preAuthHeld = false;
      const n = (this.preAuthByIp.get(clientIp) ?? 1) - 1;
      if (n <= 0) this.preAuthByIp.delete(clientIp);
      else this.preAuthByIp.set(clientIp, n);
    };
    if (!this.isLoopback(clientIp)) {
      const held = this.preAuthByIp.get(clientIp) ?? 0;
      if (held >= ProxyServerService.MAX_PREAUTH_PER_IP) {
        client.destroy();
        return;
      }
      this.preAuthByIp.set(clientIp, held + 1);
      preAuthHeld = true;
    }

    let user: any | null = null;
    // Username under which we actually incremented activeThreads. Stays null
    // when we never counted this connection (auth failure, 429 rejection),
    // so the finally block won't wrongly decrement a slot we never took.
    let threadKey: string | null = null;
    // Upstream id sur lequel un tunnel a réellement été ouvert (pour le
    // dashboard "proxies utilisés en direct") — libéré dans le `finally`.
    let openUpstreamId: string | null = null;
    // Compte (vrai username) sous lequel ce tunnel est enregistré dans
    // `accountSockets` — retiré dans le `finally`.
    let accountKey: string | null = null;
    // Requête servie (journal des requêtes) : renseigné quand l'amont est prêt, écrit dans le `finally`.
    let served: { host: string; method: string; started: number; pool: string | null } | null = null;

    // Ajouté juste avant le try : le `finally` garantit le retrait (un ajout
    // plus tôt fuirait sur les retours anticipés, ex. IP bannie).
    this.clientSockets.add(client);
    try {
      // Quick 3s timeout on the initial line read to flush hanging connections
      const tAccept = Date.now();
      const firstLineRaw = await readUntil(client, Buffer.from('\r\n'), 3000).catch(
        () => null,
      );
      if (!firstLineRaw) return;

      const firstLine = firstLineRaw.toString('latin1').trim();
      if (!firstLine) return;
      const parts = firstLine.split(' ');
      if (parts.length !== 3) return;
      const [method, path, protocol] = parts;

      // Read headers until empty CRLF
      const headers: string[] = [];
      let authHeader: string | null = null;
      let headerBytes = 0;
      while (true) {
        // Bornes AVANT authentification : nombre d'en-têtes, taille totale et durée globale (anti-slowloris / anti-mémoire).
        if (
          headers.length >= ProxyServerService.MAX_HEADER_LINES ||
          headerBytes > ProxyServerService.MAX_HEADER_BYTES ||
          Date.now() - tAccept > ProxyServerService.PREAUTH_BUDGET_MS
        ) {
          client.destroy();
          return;
        }
        const lineRaw = await readUntil(client, Buffer.from('\r\n'), this.timeoutMs);
        if (lineRaw.equals(Buffer.from('\r\n'))) break;
        headerBytes += lineRaw.length;
        const line = lineRaw.toString('latin1').replace(/\r\n$/, '');
        headers.push(line);
        if (line.toLowerCase().startsWith('proxy-authorization:')) {
          authHeader = line.substring(line.indexOf(':') + 1).trim();
        }
      }

      const authFail: { reason?: FailureReason; username?: string; known?: boolean } = {};
      user = await this.authenticate(clientIp, authHeader, authFail);
      releasePreAuth(); // authentifié ou refusé : cette connexion n'est plus « en attente »
      if (!user) {
        if (this.shouldLogRefusal(clientIp)) this.logger.log(`Auth failed for ${clientIp}`);
        this.failures.record(authFail.username ?? '(?)', !!authFail.known, { ip: clientIp, reason: authFail.reason ?? 'no_credentials', port: boundPort });
        void this.registerAuthFailure(clientIp);
        this.rejectClient(client, errorResponse('UHQ_AUTH_FAILED'));
        return;
      }
      this.logger.log(`Auth success for ${clientIp} (user=${user.username})`);

      // --- Domaines bloqués (par compte) ---
      // Vérifié tôt, avant de consommer un slot thread ou de tenter un
      // upstream. Pour CONNECT, `path` EST déjà le host:port cible (voir le
      // même correctif appliqué à `targetHost` plus bas) — pas besoin
      // d'attendre le contenu chiffré, le nom de domaine est connu dès la
      // ligne de requête.
      if (user.blockedDomains) {
        const checkHost = requestHosts(method, path, headers).find((h) => isDomainBlocked(h, user.blockedDomains));
        if (checkHost !== undefined) {
          if (this.shouldLogRefusal(clientIp)) this.logger.warn(`Domain blocked for ${user.username}: ${checkHost}`);
          this.failures.record(user.username, true, { ip: clientIp, reason: 'domain_blocked', port: boundPort, hint: String(checkHost).slice(0, 80) });
          this.rejectClient(client, errorResponse('UHQ_DOMAIN_BLOCKED'));
          return;
        }
      }

      // --- Sticky session + country override parsing ---
      let username = user.username;
      let sessionId: string | null = null;
      let requestedCountry: string | null = null;
      if (authHeader && authHeader.startsWith('Basic ')) {
        try {
          const decoded = Buffer.from(authHeader.substring(6), 'base64').toString('utf8');
          if (decoded.includes(':')) {
            const lastColon = decoded.lastIndexOf(':');
            const rawUserPart = decoded.substring(0, lastColon);
            const uParts = rawUserPart.split(':');
            username = uParts[0];
            if (uParts.length >= 2) sessionId = uParts[1];
            if (uParts.length >= 3 && uParts[2]) {
              requestedCountry = uParts[2].trim().toUpperCase();
            }
          }
        } catch {
          /* ignore */
        }
      }
      // Identifiant "session statique" temporaire : le username envoyé par le
      // client n'a pas de sous-champ session (juste user:pass classique) — on
      // épingle donc son upstream via un anchor dédié plutôt qu'un sessionId
      // parsé, tout en gardant `username` = tempUsername (isolation propre).
      if (!sessionId && user.__tempSessionAnchor) sessionId = user.__tempSessionAnchor;
      // Convention "user-session-XXXX" (4 champs) : le re-parsing colon
      // ci-dessus a pris le username BRUT (avec suffixe) faute de ':', on
      // retombe donc sur le vrai compte + la session extraite par `authenticate`.
      if (!sessionId && user.__usernameSessionId) {
        sessionId = user.__usernameSessionId;
        username = user.username;
      }
      // Options de l'identifiant (`-country-fr`, `-ttl-600`) : elles ne peuvent que RESTREINDRE ce qui est enregistré sur le compte.
      let optionTtl: number | null = null;
      if (user.__opts) {
        username = user.username;
        if (user.__opts.country) {
          if (!isCountryAllowed(user.countryFilter, user.__opts.country)) {
            this.failures.record(user.username, true, { ip: clientIp, reason: 'country_not_allowed', port: boundPort, hint: user.__opts.country });
            this.rejectClient(client, errorResponse('UHQ_COUNTRY_NOT_ALLOWED', { country: user.__opts.country }));
            return;
          }
          if (!requestedCountry) requestedCountry = user.__opts.country;
        }
        optionTtl = user.__opts.ttl ?? null;
      }

      // --- Port dédié exclusif : si CE port est réservé à un AUTRE compte, rejeter ---
      const dedicatedOwner = this.portUserMap.get(boundPort);
      if (dedicatedOwner && dedicatedOwner !== user.username) {
        if (this.shouldLogRefusal(clientIp)) this.logger.warn(`Port ${boundPort} is dedicated to another account, rejecting ${username}`);
        this.failures.record(user.username, true, { ip: clientIp, reason: 'wrong_port', port: boundPort, hint: String(user.port ?? this.poolPortMap.get(user.pool) ?? this.port) });
        this.rejectClient(client, errorResponse('UHQ_WRONG_PORT', { expected_port: user.port ?? this.poolPortMap.get(user.pool) ?? this.port }));
        return;
      }

      // --- Pool dédiée : si la pool du compte a son propre domaine/port, ce
      // compte ne doit être utilisable que via CE port (sinon la pool dédiée
      // devient accessible via le port par défaut / une autre pool). ---
      if (user.pool) {
        const requiredPoolPort = this.poolPortMap.get(user.pool);
        if (requiredPoolPort && requiredPoolPort !== boundPort) {
          if (this.shouldLogRefusal(clientIp)) this.logger.warn(
            `User ${username} belongs to pool "${user.pool}" dedicated to port ${requiredPoolPort}, rejecting on port ${boundPort}`,
          );
          this.failures.record(user.username, true, { ip: clientIp, reason: 'wrong_port', port: boundPort, hint: String(requiredPoolPort) });
          this.rejectClient(client, errorResponse('UHQ_WRONG_PORT', { expected_port: requiredPoolPort }));
          return;
        }
      }

      // Port dédié à une pool : prioritaire sur le pool par défaut du compte.
      const effectivePool = this.portPoolMap.get(boundPort) ?? user.pool ?? null;

      // --- Anti-VPN : si la pool effective a l'option activée, toute IP
      // cliente identifiée VPN/hébergeur est rejetée ET bannie immédiatement
      // (même table que l'auto-ban proxyAuth — voir `banVpnIp`). Vérifié
      // après l'auth (on connaît déjà le compte/la pool ciblée) mais avant
      // le comptage de threads, pour ne jamais compter un slot sur une
      // connexion qui sera de toute façon rejetée.
      if (effectivePool && this.antiVpnPoolSet.has(effectivePool)) {
        const vpn = await this.vpnDetection.isVpn(clientIp);
        if (vpn) {
          if (this.shouldLogRefusal(clientIp)) this.logger.warn(`VPN detected for ${clientIp} on pool "${effectivePool}" — rejecting + banning`);
          void this.banVpnIp(clientIp, effectivePool);
          this.failures.record(user.username, true, { ip: clientIp, reason: 'vpn', port: boundPort, hint: effectivePool });
          this.rejectClient(client, errorResponse('UHQ_VPN_BLOCKED'));
          return;
        }
      }

      const userTtlSec = effectiveTtl(user.stickySessionTtl ?? 1800, optionTtl);
      const sessionKey = sessionId ? `${username}:${sessionId}` : null;

      let stickyProxyId: string | null = null;
      if (sessionKey) {
        const sess = this.sessions.get(sessionKey);
        if (sess) {
          stickyProxyId = sess.proxyId;
          sess.expiresAt = Date.now() + userTtlSec * 1000;
        }
      }

      // --- Thread limiting ---
      // Compté sur le VRAI compte (`user.username`) : un identifiant
      // temporaire "session statique" (`parent_xxxxxx`) avait sinon son propre
      // compteur — limite de threads multipliée, et le dashboard "comptes
      // actifs" affichait ces noms temporaires sans leur bande passante.
      const acct: string = user.username;
      // Seule limite de connexions simultanées : celle du compte (0 / vide = illimité).
      const limit = user.threadsLimit && user.threadsLimit > 0 ? user.threadsLimit : Number.POSITIVE_INFINITY;
      const currentThreads = this.activeThreads.get(acct) ?? 0;
      if (currentThreads >= limit) {
        if (this.shouldLogRefusal(clientIp)) this.logger.warn(`User ${acct} reached thread limit (${currentThreads}/${limit})`);
        this.failures.record(user.username, true, { ip: clientIp, reason: 'thread_limit', port: boundPort, hint: `${currentThreads}/${limit}` });
        this.rejectClient(client, errorResponse('UHQ_THREAD_LIMIT'));
        return;
      }
      this.activeThreads.set(acct, currentThreads + 1);
      threadKey = acct; // counted — finally must release exactly this slot

      if (!requestedCountry) requestedCountry = user.countryFilter ?? null;

      // Liste privée d'upstreams du sous-utilisateur (si renseignée), sinon pool partagé.
      const customRaw =
        typeof user.customProxies === 'string' && user.customProxies.trim()
          ? (user.customProxies as string)
          : null;
      const customUpstreams = customRaw ? this.getCustomUpstreams(customRaw) : null;

      // --- Racing mechanism ---
      let stickyProxyObj: UpstreamProxy | null = null;
      if (stickyProxyId) {
        if (customUpstreams) {
          stickyProxyObj = customUpstreams.find((p) => p.id === stickyProxyId) ?? null;
        } else {
          stickyProxyObj = (this.proxyMapCache.get(stickyProxyId) as UpstreamProxy) ?? null;
          // Le cache mémoire ne garde que le top 2000 (successCount desc) toutes
          // pools confondues : un proxy d'une petite pool dédiée peut s'en faire
          // évincer sans que le cache soit "vide" pour autant. Ne pas se fier à
          // `proxyMapCache.size === 0` pour décider de retomber en base, sinon la
          // session sticky perd silencieusement son proxy dès qu'il sort du top 2000.
          if (!stickyProxyObj) {
            stickyProxyObj = this.mapDbProxy(
              await this.prisma.backendProxy
                .findUnique({ where: { id: stickyProxyId } })
                .catch(() => null),
            );
          }
        }
      }

      // --- Comptage côté UPSTREAM (ce que le fournisseur/reseller facture) ---
      // Chaque socket ouvert vers un upstream pour cette connexion (gagnant,
      // tentatives échouées, variantes de protocole d'une liste privée,
      // perdants d'une course, fallback) est suivi. Le pipe compte le trafic
      // du gagnant en direct ; à la fermeture de CHAQUE socket, on complète
      // avec les compteurs exacts du noyau (`bytesRead`/`bytesWritten`) : la
      // négociation CONNECT/SOCKS (avec les identifiants du reseller) et les
      // tentatives ratées, jusqu'ici jamais comptées, sont ainsi incluses.
      const hostKey = ProxyServerService.hostKey(method === 'CONNECT' ? path : this.extractHost(path, headers));
      const upstreamCounted = new Map<Socket, { read: number; written: number }>();
      const watchUpstream = (sock: Socket) => {
        if (upstreamCounted.has(sock)) return;
        const counted = { read: 0, written: 0 };
        upstreamCounted.set(sock, counted);
        sock.once('close', () => {
          const extraWritten = Math.max(0, (sock.bytesWritten ?? 0) - counted.written);
          const extraRead = Math.max(0, (sock.bytesRead ?? 0) - counted.read);
          if (extraWritten > 0 || extraRead > 0) this.meter(acct, hostKey, extraWritten, extraRead, false, effectivePool);
        });
      };

      const tUpstreamStart = Date.now();
      let attemptsMade = 0;
      let winner: { upstream: UpstreamProxy; socket: Socket } | null = null;

      // 1) Session sticky : son proxy épinglé, seul, d'abord (même IP de sortie).
      const stickyTried = !!(stickyProxyObj && stickyProxyObj.isWorking !== false && ((stickyProxyObj.provider !== 'VPN' && stickyProxyObj.provider !== 'VPNGate') || this.vpnTunnels.isUp(stickyProxyObj.id)));
      if (stickyTried) {
        attemptsMade += 1;
        const sticky = this.applyCountrySelector(stickyProxyObj as UpstreamProxy, requestedCountry);
        winner = customUpstreams
          ? await this.trySequential([sticky], method, path, headers, watchUpstream)
          : await this.race([sticky], method, path, headers, this.racingTimeoutMs, watchUpstream);
      }

      if (!winner && customUpstreams) {
        // Liste privée : variantes essayées DANS L'ORDRE, de façon SÉQUENTIELLE
        // (1 connexion à la fois, comme curl) — beaucoup de fournisseurs
        // résidentiels limitent les connexions simultanées par compte. Le
        // protocole qui a déjà fonctionné pour chaque endpoint passe en tête
        // (cf. orderCustomVariants) : sans ça, un endpoint SOCKS5 donné sans
        // schéma payait à CHAQUE connexion l'essai HTTP raté d'abord.
        for (let pass = 0; pass < (stickyTried ? 1 : 2) && !winner; pass++) {
          attemptsMade += 1;
          const ordered = this.orderCustomVariants(customUpstreams).slice(0, 12);
          winner = await this.trySequential(ordered, method, path, headers, watchUpstream);
        }
      } else if (!winner) {
        // Pool : course CONTINUE (cf. raceAdaptive) au lieu de 2 tours fixes
        // de 5 proxies séparés par l'attente du timeout de course : un proxy
        // mort est remplacé immédiatement et des concurrents s'ajoutent
        // toutes les 300 ms. Avant, 5 proxies morts d'affilée coûtaient
        // systématiquement ~1,5 s d'attente avant le second tour.
        //
        // NOTE: the residential fallback is deliberately NOT added to the
        // race. As a stable commercial gateway it out-connects the flaky free
        // backend proxies almost every time, so including it here meant ~100%
        // of traffic burned paid residential bandwidth. It is used only as a
        // last resort by the "final fallback" block below.
        attemptsMade += 1;
        const excluded = new Set<string>();
        if (stickyProxyObj) excluded.add(stickyProxyObj.id);
        const nextCandidate = async (): Promise<UpstreamProxy | null> => {
          for (let i = 0; i < 3; i++) {
            const p = await this.getUpstreamProxy(requestedCountry, [...excluded], effectivePool);
            if (!p) return null;
            if (excluded.has(p.id)) continue; // choisi en parallèle par un autre lancement
            excluded.add(p.id);
            return this.applyCountrySelector(p as UpstreamProxy, requestedCountry);
          }
          return null;
        };
        winner = await this.raceAdaptive(nextCandidate, method, path, headers, this.racingTimeoutMs * 2, watchUpstream);
      }

      if (winner && sessionKey) {
        this.sessions.set(sessionKey, {
          proxyId: winner.upstream.id,
          expiresAt: Date.now() + userTtlSec * 1000,
        });
      }

      // --- Final fallback (Phase 10 in Python) ---
      if (!winner && this.fallbackUrlFor(effectivePool)) {
        try {
          const fb = this.getFallbackUpstream(requestedCountry, effectivePool);
          if (fb) {
            const sock = await tcpConnect(fb.ip, fb.port, this.timeoutMs);
            watchUpstream(sock);
            const skipHs = method !== 'CONNECT' && (fb.protocol ?? 'http').toLowerCase() === 'http';
            if (!skipHs) {
              // CONNECT: `path` EST déjà "host:port" (ligne de requête) — le
              // repasser dans extractHost() (qui attend une URL absolue ou un
              // header Host) le faisait échouer silencieusement et retomber
              // sur le fallback 'google.com:80', envoyant le tunnel vers le
              // mauvais hôte pour tout CONNECT sans header Host (courant).
              try {
                await performHandshake(
                  sock,
                  fb,
                  method === 'CONNECT' ? path : this.extractHost(path, headers),
                  this.timeoutMs,
                );
              } catch (e) {
                sock.destroy(); // ne pas laisser fuir le socket d'un fallback refusé
                throw e;
              }
            }
            winner = { upstream: fb, socket: sock };
          }
        } catch (e) {
          this.logger.error(`Final fallback failed: ${e}`);
        }
      }

      if (!winner) {
        this.logger.error(`All upstream attempts failed for ${path}`);
        this.failures.record(user.username, true, { ip: clientIp, reason: 'no_upstream', port: boundPort, hint: String(method === 'CONNECT' ? path : this.extractHost(path, headers)).slice(0, 80) });
        if (!client.destroyed) {
          this.rejectClient(client, errorResponse('UHQ_NO_UPSTREAM'));
        }
        return;
      }

      // --- Pipe data ---
      // Délais de mise en place (diagnostic de latence) : avant upstream =
      // lecture requête + auth + contrôles ; upstream = choix + connexion +
      // négociation jusqu'au proxy gagnant.
      const tReady = Date.now();
      this.logger.log(
        `Race won by ${winner.upstream.url} — setup ${tReady - tAccept}ms ` +
          `(pre-upstream ${tUpstreamStart - tAccept}ms, upstream ${tReady - tUpstreamStart}ms, rounds ${attemptsMade})`,
      );
      // Même piège que le fallback ci-dessus : pour CONNECT, `path` est déjà
      // le host:port cible — extractHost() (qui suppose une URL absolue ou un
      // header Host) échouait silencieusement dessus et renvoyait le domaine
      // de secours 'google.com' en dur, polluant le tracking par domaine
      // (top domaines visités) pour tout CONNECT sans header Host.
      this.trackUpstreamOpen(winner.upstream, user.username);
      openUpstreamId = winner.upstream.id;
      served = { host: hostKey, method, started: tReady, pool: effectivePool ?? null };

      // Enregistré AVANT tout comptage : si ce premier comptage fait franchir
      // le quota, ce tunnel doit déjà faire partie de ceux à couper.
      accountKey = acct;
      let set = this.accountSockets.get(accountKey);
      if (!set) {
        set = new Set();
        this.accountSockets.set(accountKey, set);
      }
      set.add(client);

      let winnerCounted = upstreamCounted.get(winner.socket) ?? { read: 0, written: 0 };
      const throttle = this.getThrottle(acct, this.userListCache.get(acct)?.bandwidthLimit ?? user.bandwidthLimit);

      if (method === 'CONNECT') {
        this.meter(acct, hostKey, 0, 0, true, effectivePool); // 1 tunnel = 1 requête
        client.write('HTTP/1.1 200 Connection established\r\n\r\n');
        const tls = new TlsClientWatch();
        const tunnelUpstream = winner.upstream;
        await bidirectionalPipe(
          client,
          winner.socket,
          (chunk) => {
            winnerCounted.written += chunk.length;
            this.meter(acct, hostKey, chunk.length, 0, false, effectivePool);
            if (!tls.done) {
              tls.feed(chunk);
              if (tls.rejected) this.onTlsRejected(tunnelUpstream);
            }
          },
          (chunk) => {
            winnerCounted.read += chunk.length;
            this.meter(acct, hostKey, 0, chunk.length, false, effectivePool);
          },
          throttle,
          this.idleTimeoutMs,
        );
        if (!tls.rejected && tls.abandoned() && winnerCounted.read > 0) this.onTlsRejected(tunnelUpstream);
      } else {
        // Reconstruct & forward the buffered HTTP request, then pipe.
        // Règles de retry (facultatives) : si l'amont répond avec un statut listé, on réessaie avec un AUTRE proxy
        // (jusqu'à N fois). Boucle bornée (rule.retries ≤ 5) ; sans règle, un seul passage = comportement d'avant.
        const myRules = rulesFor(this.retryRules, user.username, effectivePool);
        const usedIds = new Set<string>([winner.upstream.id]);
        // Liste privée : les variantes d'un même amont (http / socks5 / socks4) comptent pour UN seul — on compare ip:port.
        const endpoint = (p: { ip: string; port: number }) => `${p.ip}:${p.port}`;
        const usedEndpoints = new Set<string>([endpoint(winner.upstream)]);
        let attempt = 0;
        for (;;) {
          const canSwitch = customUpstreams ? customUpstreams.some((p) => !usedEndpoints.has(endpoint(p))) : true;
          const outcome = await this.relayHttpRequest(
            client,
            winner.socket,
            winner.upstream,
            method,
            path,
            protocol,
            headers,
            acct,
            hostKey,
            winnerCounted,
            throttle,
            effectivePool,
            { ip: clientIp, port: boundPort },
            myRules.length > 0 ? { rules: myRules, username: user.username, pool: effectivePool, attempt, canSwitch } : null,
          );
          if (!outcome) break;
          attempt++;
          const { rule, status } = outcome;
          this.logger.log(`Retry ${attempt}/${rule.retries} pour ${user.username} : ${winner.upstream.ip}:${winner.upstream.port} → HTTP ${status}`);
          usedIds.add(winner.upstream.id);
          usedEndpoints.add(endpoint(winner.upstream));
          if (rule.banMinutes > 0) this.tempBans.set(winner.upstream.id, Date.now() + rule.banMinutes * 60_000);
          try { winner.socket.destroy(); } catch { /* */ }
          if (openUpstreamId) this.trackUpstreamClose(openUpstreamId, user.username);
          openUpstreamId = null;
          // Le pays de la règle ne sort jamais du plafond du compte.
          const retryCountry = rule.switchCountry && isCountryAllowed(user.countryFilter, rule.switchCountry) ? rule.switchCountry : requestedCountry;
          let next: { upstream: UpstreamProxy; socket: Socket } | null = null;
          if (customUpstreams) {
            const rest = this.orderCustomVariants(customUpstreams).filter((p) => !usedEndpoints.has(endpoint(p))).slice(0, 12);
            next = rest.length ? await this.trySequential(rest, method, path, headers, watchUpstream) : null;
          } else {
            const nextCandidate = async (): Promise<UpstreamProxy | null> => {
              for (let i = 0; i < 3; i++) {
                const p = await this.getUpstreamProxy(retryCountry, [...usedIds], effectivePool);
                if (!p) return null;
                if (usedIds.has(p.id)) continue;
                usedIds.add(p.id);
                return this.applyCountrySelector(p as UpstreamProxy, retryCountry);
              }
              return null;
            };
            next = await this.raceAdaptive(nextCandidate, method, path, headers, this.racingTimeoutMs * 2, watchUpstream);
          }
          if (!next) {
            this.failures.record(user.username, true, { ip: clientIp, reason: 'no_upstream', port: boundPort, hint: `retry HTTP ${status}` });
            if (!client.destroyed) this.rejectClient(client, errorResponse('UHQ_NO_UPSTREAM'));
            break;
          }
          winner = next;
          usedIds.add(next.upstream.id);
          usedEndpoints.add(endpoint(next.upstream));
          winnerCounted = upstreamCounted.get(next.socket) ?? { read: 0, written: 0 };
          this.trackUpstreamOpen(next.upstream, user.username);
          openUpstreamId = next.upstream.id;
        }
      }
      // Tunnel "muet" : le client a envoyé des données mais l'upstream n'a
      // RIEN renvoyé (proxy gratuit cassé qui accepte le CONNECT puis se tait,
      // ou coupe la négociation TLS). Pénalisé en mémoire pour qu'il ne soit
      // plus choisi en priorité — sans le marquer mort en base (faux positifs
      // possibles si c'est la cible qui ne répond pas).
      if (winnerCounted.written > 0 && winnerCounted.read === 0) {
        const cached = this.proxyMapCache.get(winner.upstream.id) as any;
        if (cached) cached.failureCount = (cached.failureCount ?? 0) + 5;
      }
    } catch (e) {
      this.logger.debug(`Connection error: ${(e as Error)?.message ?? e}`);
      try {
        if (!client.destroyed) {
          client.write(errorResponse('UHQ_GATEWAY_ERROR'));
        }
      } catch {
        /* swallow */
      }
    } finally {
      // Release the thread slot ONLY if this connection actually took one.
      // (Auth failures and 429 rejections never increment, so threadKey stays
      // null and we must not decrement — doing so previously let users exceed
      // their thread limit, one leaked slot per rejected connection.)
      if (threadKey) {
        const cur = this.activeThreads.get(threadKey) ?? 0;
        const next = Math.max(0, cur - 1);
        if (next === 0) this.activeThreads.delete(threadKey);
        else this.activeThreads.set(threadKey, next);
      }
      if (served && user) {
        try {
          this.requests.record({
            username: user.username, host: served.host, method: served.method, port: boundPort,
            durationMs: Date.now() - served.started, bytesIn: client.bytesWritten, bytesOut: client.bytesRead,
            upstreamId: openUpstreamId, pool: served.pool, clientIp,
          });
        } catch { /* le journal ne doit jamais casser une connexion */ }
      }
      if (openUpstreamId) this.trackUpstreamClose(openUpstreamId, user?.username ?? '');
      if (accountKey) {
        const set = this.accountSockets.get(accountKey);
        set?.delete(client);
        if (set && set.size === 0) {
          this.accountSockets.delete(accountKey);
          this.throttles.delete(accountKey);
        }
      }
      releasePreAuth(); // sorties anticipées (lecture échouée, requête invalide, timeout) : jamais de fuite du compteur
      this.clientSockets.delete(client);
      try {
        // Refus en cours de livraison (rejectClient) : il se ferme seul en 1 s max ; sinon fermeture immédiate.
        if (!client.destroyed && !client.writableEnded) client.destroy();
      } catch {
        /* */
      }
    }
  }

  /**
   * Race N upstream attempts in parallel. First successful handshake wins,
   * the others are cancelled — except a task tagged `fallback` (residential),
   * which is allowed to keep its socket alive in the background, mirroring
   * Phase 9 in `server.py`.
   *
   * Optimization (line 192 of server.py): for an HTTP request through an
   * HTTP upstream proxy we skip the CONNECT handshake and just do a TCP
   * open, since the absolute-URL request is sent directly to the proxy
   * after the race resolves.
   */
  /**
   * Essaie les upstreams UN PAR UN (pas de concurrence) et renvoie le premier
   * qui réussit son handshake. Utilisé pour les listes privées : imite un client
   * unique (curl) et évite de déclencher les limites de connexions simultanées
   * des fournisseurs résidentiels. L'ordre porte la priorité (HTTP en premier).
   */
  private async trySequential(
    upstreams: UpstreamProxy[],
    method: string,
    path: string,
    headers: string[],
    onSocket?: (s: Socket) => void,
  ): Promise<{ upstream: UpstreamProxy; socket: Socket } | null> {
    const target = method === 'CONNECT' ? path : this.extractHost(path, headers);
    const isHttpMethod = method !== 'CONNECT';
    for (const u of upstreams) {
      const skipHandshake = isHttpMethod && (u.protocol ?? 'http').toLowerCase() === 'http';
      const sock = await this.tryUpstream(u, target, skipHandshake, onSocket);
      if (sock) {
        if (u.id.startsWith('custom:')) {
          if (this.customProtocolWins.size > 10_000) this.customProtocolWins.clear();
          this.customProtocolWins.set(`${u.ip}:${u.port}`, u.protocol);
        }
        return { upstream: u, socket: sock };
      }
    }
    return null;
  }

  /**
   * Le client a refusé la négociation TLS à travers ce proxy (certificat non
   * reconnu) : signature typique d'un proxy gratuit qui INTERCEPTE le HTTPS
   * (MITM, faux certificat). Ces proxies répondent au CONNECT instantanément
   * (ils ne contactent même pas la cible) et gagnaient donc les courses.
   * 1er rejet : retiré du tirage et marqué KO (comme un échec de connexion,
   * le checker peut le réhabiliter) ; 2e : blacklist permanente, comme un 400/407. Jamais sur les listes privées, le
   * fallback ni les pools "Toujours en ligne".
   */
  private onTlsRejected(upstream: UpstreamProxy): void {
    if (upstream.id === 'fallback' || upstream.id.startsWith('custom:')) return;
    if (upstream.pool && this.alwaysOnlinePoolSet.has(upstream.pool)) return;
    const n = (this.tlsRejects.get(upstream.id) ?? 0) + 1;
    if (this.tlsRejects.size > 20_000) this.tlsRejects.clear();
    this.tlsRejects.set(upstream.id, n);
    this.proxyMapCache.delete(upstream.id);
    this.dropFromCache(upstream.id);
    if (n < 2) {
      // Marqué KO en base (même règle qu'un échec de connexion) : sinon le
      // refresh 30 s du cache le remettait aussitôt dans le tirage.
      this.logger.warn(`TLS refusé par le client via ${maskProxyUrl(upstream.url)} — marqué KO`);
      this.prisma.backendProxy
        .update({ where: { id: upstream.id }, data: { isWorking: false } })
        .catch(() => undefined);
      return;
    }
    this.logger.warn(`🚫 Permanent blacklist (interception TLS suspectée): ${maskProxyUrl(upstream.url)}`);
    this.prisma.backendProxy
      .update({ where: { id: upstream.id }, data: { isWorking: false, isBlacklisted: true } })
      .then(() => this.notificationService.notifyProxyDead(upstream.url, 'Permanent Blacklist: TLS interception suspected'))
      .catch(() => undefined);
  }

  /**
   * Variantes d'une liste privée réordonnées : pour chaque endpoint (dans
   * l'ordre de la liste, qui porte la priorité), le protocole qui y a déjà
   * fonctionné passe devant les autres variantes.
   */
  private orderCustomVariants(list: UpstreamProxy[]): UpstreamProxy[] {
    if (this.customProtocolWins.size === 0) return list;
    const endpointRank = new Map<string, number>();
    for (const u of list) {
      const key = `${u.ip}:${u.port}`;
      if (!endpointRank.has(key)) endpointRank.set(key, endpointRank.size);
    }
    const rank = (u: UpstreamProxy) => {
      const key = `${u.ip}:${u.port}`;
      return (endpointRank.get(key) ?? 0) * 2 + (this.customProtocolWins.get(key) === u.protocol ? 0 : 1);
    };
    return [...list].sort((x, y) => rank(x) - rank(y));
  }

  /**
   * Course continue entre upstreams du pool : `NUM_RACERS` tentatives en
   * parallèle au départ ; chaque échec est remplacé IMMÉDIATEMENT par un
   * nouveau candidat, et 2 concurrents supplémentaires sont lancés toutes les
   * 300 ms tant que personne n'a gagné (plafonds : 3×NUM_RACERS en vol,
   * 8×NUM_RACERS au total). Connexion TCP de chaque concurrent bornée à
   * RACER_CONNECT_TIMEOUT_MS : un proxy injoignable ne bloque plus un slot 3 s. Le premier handshake réussi gagne, les suivants
   * sont fermés. `budgetMs` borne la durée totale (puis fallback résidentiel).
   */
  private raceAdaptive(
    next: () => Promise<UpstreamProxy | null>,
    method: string,
    path: string,
    headers: string[],
    budgetMs: number,
    onSocket?: (s: Socket) => void,
  ): Promise<{ upstream: UpstreamProxy; socket: Socket } | null> {
    const target = method === 'CONNECT' ? path : this.extractHost(path, headers);
    const isHttpMethod = method !== 'CONNECT';
    const MAX_INFLIGHT = NUM_RACERS * 3;
    const MAX_TOTAL = NUM_RACERS * 8;
    const HEDGE_MS = 300;

    return new Promise((resolve) => {
      let settled = false;
      let inflight = 0;
      let launching = 0;
      let launched = 0;
      let exhausted = false;
      let deadline: NodeJS.Timeout | null = null;
      let hedge: NodeJS.Timeout | null = null;
      let firstFailed: (() => void) | null = null;
      let headStartMs = 1200;

      const done = (res: { upstream: UpstreamProxy; socket: Socket } | null) => {
        if (settled) return;
        settled = true;
        if (deadline) clearTimeout(deadline);
        if (hedge) clearInterval(hedge);
        resolve(res);
      };
      const maybeGiveUp = () => {
        if (!settled && inflight === 0 && launching === 0 && (exhausted || launched >= MAX_TOTAL)) done(null);
      };
      const launch = async (): Promise<void> => {
        if (settled || exhausted || launched >= MAX_TOTAL || inflight + launching >= MAX_INFLIGHT) return;
        launched += 1;
        launching += 1;
        const u = await next().catch(() => null);
        launching -= 1;
        if (!u) {
          exhausted = true;
          maybeGiveUp();
          return;
        }
        if (settled) return;
        // Avance du 1er candidat : ~2× sa latence connue (+300 ms), entre 0,8 s et 3 s.
        if (launched === 1) headStartMs = Math.min(3000, Math.max(800, 2 * ((u as { averageLatency?: number | null }).averageLatency ?? ProxyServerService.UNKNOWN_LATENCY_MS) + 300));
        inflight += 1;
        const skipHandshake = isHttpMethod && (u.protocol ?? 'http').toLowerCase() === 'http';
        void this.tryUpstream(u, target, skipHandshake, onSocket, ProxyServerService.RACER_CONNECT_TIMEOUT_MS).then((sock) => {
          inflight -= 1;
          if (sock) {
            if (settled) {
              try {
                sock.destroy(); // gagnant tardif : la course est déjà jouée
              } catch {
                /* */
              }
              return;
            }
            done({ upstream: u, socket: sock });
            return;
          }
          if (firstFailed) firstFailed(); // le candidat seul a échoué : course complète tout de suite
          void launch(); // remplacement immédiat du concurrent tombé
          maybeGiveUp();
        });
      };

      // ROTATION : le 1er candidat (tiré au sort, pondéré par le trust score) part SEUL avec une avance proportionnelle à sa latence
      // connue. Avant, NUM_RACERS candidats partaient ensemble et le plus rapide gagnait presque toujours : sur une pool à plusieurs
      // fournisseurs, tout le trafic finissait sur les 2 proxies aux meilleurs ms. La course complète ne démarre que si ce candidat
      // tarde ou échoue (remplacement immédiat), ce qui divise aussi par ~5 les connexions ouvertes chez les fournisseurs.
      let raceStarted = false;
      const startRace = () => {
        if (raceStarted || settled) return;
        raceStarted = true;
        for (let i = 1; i < NUM_RACERS; i++) void launch();
        hedge = setInterval(() => {
          void launch();
          void launch();
        }, HEDGE_MS);
      };
      firstFailed = startRace;
      deadline = setTimeout(() => done(null), budgetMs);
      void launch().then(() => {
        if (!raceStarted && !settled) setTimeout(startRace, headStartMs).unref?.();
      });
    });
  }

  private async race(
    upstreams: UpstreamProxy[],
    method: string,
    path: string,
    headers: string[],
    raceTimeoutMs: number = this.racingTimeoutMs,
    onSocket?: (s: Socket) => void,
  ): Promise<{ upstream: UpstreamProxy; socket: Socket } | null> {
    const target =
      method === 'CONNECT' ? path : this.extractHost(path, headers);
    const isHttpMethod = method !== 'CONNECT';

    const tasks = upstreams.map((u) => {
      const skipHandshake = isHttpMethod && (u.protocol ?? 'http').toLowerCase() === 'http';
      return this.tryUpstream(u, target, skipHandshake, onSocket);
    });
    let remaining = tasks.length;
    return await new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Cancel all non-fallback tasks; let "fallback" finish in background
        for (let i = 0; i < tasks.length; i++) {
          const u = upstreams[i];
          tasks[i].then(
            (res) => {
              if (res && u.id !== 'fallback') {
                try {
                  res.destroy();
                } catch {
                  /* */
                }
              }
            },
            () => {
              /* swallow */
            },
          );
        }
        resolve(null);
      }, raceTimeoutMs);

      tasks.forEach((p, idx) =>
        p.then(
          (sock) => {
            if (settled) {
              // Late winner: discard unless it's the fallback (kept alive)
              if (sock && upstreams[idx].id !== 'fallback') {
                try {
                  sock.destroy();
                } catch {
                  /* */
                }
              }
              return;
            }
            if (sock) {
              settled = true;
              clearTimeout(timer);
              // Cancel remaining (except fallback)
              tasks.forEach((other, j) => {
                if (j === idx) return;
                other.then(
                  (s) => {
                    if (s && upstreams[j].id !== 'fallback') {
                      try {
                        s.destroy();
                      } catch {
                        /* */
                      }
                    }
                  },
                  () => {
                    /* */
                  },
                );
              });
              resolve({ upstream: upstreams[idx], socket: sock });
            } else {
              remaining -= 1;
              if (remaining === 0 && !settled) {
                settled = true;
                clearTimeout(timer);
                resolve(null);
              }
            }
          },
          () => {
            remaining -= 1;
            if (remaining === 0 && !settled) {
              settled = true;
              clearTimeout(timer);
              resolve(null);
            }
          },
        ),
      );
    });
  }

  /**
   * Attempt a single upstream: TCP-connect + protocol handshake. On HTTP
   * code 400/407, permanently blacklist the proxy (in cache + DB). Returns
   * the ready socket on success, `null` on failure.
   *
   * When `skipHandshake` is true (HTTP method through HTTP upstream) we
   * return the socket immediately after the TCP connection succeeds, so
   * the caller can write the absolute-URL request directly.
   */
  private async tryUpstream(
    upstream: UpstreamProxy,
    targetHostPort: string,
    skipHandshake = false,
    onSocket?: (s: Socket) => void,
    connectTimeoutMs?: number,
  ): Promise<Socket | null> {
    const isCustom = upstream.id.startsWith('custom:');
    let socket: Socket | null = null;
    const t0 = Date.now();
    try {
      if (isCustom) {
        this.logger.debug(
          `[custom] try ${upstream.protocol}://${upstream.ip}:${upstream.port} ` +
            `auth=${upstream.auth ? 'yes' : 'no'} skipHandshake=${skipHandshake} → ${targetHostPort}`,
        );
      }
      socket = await tcpConnect(upstream.ip, upstream.port, Math.min(connectTimeoutMs ?? this.timeoutMs, this.timeoutMs));
      // Un proxy amont du pool PARTAGÉ (scrapé / importé) ne doit jamais mener vers le serveur lui-même, le réseau
      // Docker ou l'endpoint de métadonnées cloud (la requête du client y serait relayée). Vérifié sur l'adresse
      // RÉELLEMENT connectée (couvre les noms de domaine). Listes privées de compte et proxy de secours : exemptés.
      if (!isCustom && upstream.id !== 'fallback' && upstream.provider !== 'VPN' && upstream.provider !== 'VPNGate' && this.isForbiddenUpstreamAddress(socket.remoteAddress)) {
        socket.destroy();
        socket = null;
        throw new Error('upstream address forbidden');
      }
      // Suivi du comptage avant la négociation : ses octets (même en cas
      // d'échec) sont consommés chez le fournisseur de cet upstream.
      onSocket?.(socket);
      if (!skipHandshake) {
        await performHandshake(socket, upstream, targetHostPort, this.timeoutMs);
      }
      if (isCustom) {
        this.logger.debug(`[custom] OK ${upstream.protocol}://${upstream.ip}:${upstream.port}`);
      }
      // Latence réelle apprise en direct (même unité que le checker : ms,
      // moyenne glissante 70/30) sur l'entrée du cache mémoire : les proxies
      // rapides sont préférés dès les connexions suivantes, sans attendre le
      // prochain cycle du checker.
      const cached = this.proxyMapCache.get(upstream.id) as any;
      if (cached) {
        const ms = Date.now() - t0;
        cached.averageLatency = cached.averageLatency != null ? cached.averageLatency * 0.7 + ms * 0.3 : ms;
        cached.successCount = (cached.successCount ?? 0) + 1;
      }
      return socket;
    } catch (e) {
      if (socket) {
        try {
          socket.destroy();
        } catch {
          /* */
        }
      }
      // Échec d'un upstream privé : on logge la raison exacte (sinon silencieux,
      // car on ne touche ni la DB ni les notifications pour les listes custom).
      if (isCustom) {
        this.logger.debug(
          `[custom] FAIL ${upstream.protocol}://${upstream.ip}:${upstream.port}: ${String((e as Error)?.message ?? e)}`,
        );
      }
      // Les upstreams `fallback` et les listes privées (`custom:ip:port`) ne sont
      // pas des BackendProxy en base → ne jamais tenter d'update DB sur eux.
      // Pools "Toujours en ligne" : un échec de connexion réel (souvent transitoire)
      // ne doit jamais marquer isWorking=false ni blacklister — sinon on casse la
      // promesse "jamais KO" et on rétrécit le pool jusqu'au prochain cycle checker.
      // Le fallback résidentiel gère déjà cette requête individuelle plus bas.
      const isAlwaysOnline = !!upstream.pool && this.alwaysOnlinePoolSet.has(upstream.pool);
      // Tunnel VPN dont le relais local a été joint : l'échec vient de la destination demandée (refusée, fermée, injoignable). La santé
      // du tunnel est suivie par le service VPN ; le noter mort ici laissait une seule requête priver tous les comptes de ce VPN.
      const destinationOnly = !!socket && (upstream.provider === 'VPN' || upstream.provider === 'VPNGate');
      if (upstream.id !== 'fallback' && !isCustom && !isAlwaysOnline && !destinationOnly) {
        const msg = String((e as Error)?.message ?? e).toUpperCase();
        const permanent = msg.includes('CODE 400') || msg.includes('CODE 407');
        try {
          if (permanent) {
            this.logger.warn(`🚫 Permanent blacklist: ${maskProxyUrl(upstream.url)}`);
            this.proxyMapCache.delete(upstream.id);
            this.dropFromCache(upstream.id);
            await this.prisma.backendProxy.update({
              where: { id: upstream.id },
              data: { isWorking: false, isBlacklisted: true },
            });
            if (!upstream.url.startsWith('vpn://')) void this.notificationService.notifyProxyDead(upstream.url, `Permanent Blacklist: ${msg}`);
          } else {
            // Retiré du cache mémoire tout de suite (comme le cas permanent) :
            // avant, il y restait jusqu'au refresh 30 s et continuait d'être
            // tiré au sort — chaque connexion retombait sur des proxies morts.
            this.proxyMapCache.delete(upstream.id);
            this.dropFromCache(upstream.id);
            await this.prisma.backendProxy.update({
              where: { id: upstream.id },
              data: { isWorking: false },
            });
            if (!upstream.url.startsWith('vpn://')) void this.notificationService.notifyProxyDead(upstream.url, `Tunnel request failed: ${msg}`);
          }
        } catch (dbErr) {
          this.logger.error(`DB update failed for ${maskProxyUrl(upstream.url)}: ${dbErr}`);
        }
      }
      return null;
    }
  }

  // ===== Auth ==========================================================

  /** Cause pour laquelle un compte authentifié est refusé (null = éligible). */
  private eligibilityFailure(user: any, clientIp: string): FailureReason | null {
    if (user.isBlocked) return 'blocked';
    if (user.expiresAt && new Date(user.expiresAt) < new Date()) return 'expired';
    if (this.isOverQuota(user)) return 'quota';
    if (user.ipWhitelist && user.ipWhitelist !== '*') {
      const whitelist = user.ipWhitelist.split(',').map((s: string) => s.trim());
      if (!whitelist.includes(clientIp)) return 'ip_not_allowed';
    }
    return null;
  }

  private checkUserEligible(user: any, clientIp: string, username: string): boolean {
    if (user.isBlocked) {
      if (this.shouldLogAccount(`acc:blocked:${username}`)) this.logger.warn(`Blocked user ${username} attempted connection.`);
      return false;
    }
    if (user.expiresAt && new Date(user.expiresAt) < new Date()) {
      if (this.shouldLogAccount(`acc:expired:${username}`)) this.logger.warn(`Expired sub-user ${username} attempted connection.`);
      return false;
    }
    // usedGb (patché après chaque flush) + octets pas encore écrits en base.
    if (this.isOverQuota(user)) {
      if (this.shouldLogAccount(`acc:quota:${username}`)) this.logger.warn(
        `User ${username} blocked: data limit (${(this.consumedBytes(user) / ProxyServerService.GiB).toFixed(3)}/${user.totalGb} GB)`,
      );
      return false;
    }
    if (user.ipWhitelist && user.ipWhitelist !== '*') {
      const whitelist = user.ipWhitelist.split(',').map((s: string) => s.trim());
      if (!whitelist.includes(clientIp)) return false;
    }
    return true;
  }

  private async authenticate(
    clientIp: string,
    authHeader: string | null,
    fail: { reason?: FailureReason; username?: string; known?: boolean } = {},
  ): Promise<any | null> {
    if (!authHeader || !authHeader.startsWith('Basic ')) {
      fail.reason = 'no_credentials';
      return null;
    }
    try {
      const decoded = Buffer.from(authHeader.substring(6), 'base64').toString('utf8');
      const sepIdx = decoded.lastIndexOf(':');
      if (sepIdx === -1) return null;
      const rawUser = decoded.substring(0, sepIdx);
      const password = decoded.substring(sepIdx + 1);
      let username = rawUser.includes(':') ? rawUser.split(':')[0] : rawUser;
      fail.username = username;

      // Formes supportées pour le "username" côté client :
      //   - "user"                    → compte simple
      //   - "user:session[:country]"  → format historique (colon), toujours accepté
      //   - "user-session-XXXX"       → convention standard 4-champs (host:port:user-session-id:pass),
      //     compatible avec n'importe quel logiciel qui n'accepte que 4 champs.
      //     Uniquement si pas de ':' — le format colon reste prioritaire (rétrocompat).
      let usernameSessionId: string | null = null;
      let usernameOpts: UsernameOptions | null = null;
      if (!rawUser.includes(':')) {
        // Options facultatives (`-country-fr`, `-session-x`, `-ttl-600`) : jamais appliquées si un compte porte exactement ce nom
        // (déjà en cache), et un identifiant invalide ou ambigu retombe sur l'analyse historique ci-dessous.
        if (this.settings.getBool('usernameOptionsEnabled') && !this.userListCache.has(username)) {
          usernameOpts = parseUsernameOptions(username);
        }
        if (usernameOpts) {
          username = usernameOpts.base;
          usernameSessionId = usernameOpts.session;
        } else {
          const suffixIdx = username.lastIndexOf('-session-');
          if (suffixIdx !== -1) {
            usernameSessionId = username.slice(suffixIdx + '-session-'.length);
            username = username.slice(0, suffixIdx);
          }
        }
      }

      // Identifiant "session statique" temporaire (host:port:user:pass sans
      // rien d'autre) : pointe vers le vrai compte mais épingle son propre
      // upstream, cf. `generateStaticSessionProxies`.
      const temp = this.tempCredentials.get(username);
      if (temp) {
        if (temp.expiresAt < Date.now() || !safeEqual(temp.password, password)) {
          fail.reason = 'wrong_password';
          fail.username = temp.parentUsername;
          fail.known = true;
          return null;
        }
        let parent = this.userListCache.get(temp.parentUsername);
        if (!parent) {
          parent = await this.prisma.userProxy.findUnique({ where: { username: temp.parentUsername } });
          if (parent) this.userListCache.set(temp.parentUsername, parent);
        }
        if (!parent) {
          fail.reason = 'unknown_user';
          return null;
        }
        fail.username = parent.username;
        fail.known = true;
        if (!this.checkUserEligible(parent, clientIp, username)) {
          fail.reason = this.eligibilityFailure(parent, clientIp) ?? 'blocked';
          return null;
        }
        return { ...parent, __tempSessionAnchor: username };
      }

      let user = this.userListCache.get(username);
      if (!user) {
        // Requêtes identiques en vol partagées : une rafale sur un même identifiant (inconnu, ou compte pas encore en cache) = UNE requête,
        // pas une par connexion. Pas de cache négatif (il refusait les comptes fraîchement créés).
        let pending = this.userLookups.get(username);
        if (!pending) {
          if (this.userLookups.size >= 2000) return null; // inondation d'identifiants distincts : refus sans toucher la base
          pending = this.prisma.userProxy.findUnique({ where: { username } }).finally(() => this.userLookups.delete(username));
          this.userLookups.set(username, pending);
        }
        user = await pending;
        if (user) this.userListCache.set(username, user);
      }
      if (!user) {
        fail.reason = 'unknown_user';
        return null;
      }
      fail.known = true;
      if (!safeEqual(user.password, password)) {
        fail.reason = 'wrong_password';
        return null;
      }
      if (!this.checkUserEligible(user, clientIp, username)) {
        fail.reason = this.eligibilityFailure(user, clientIp) ?? 'blocked';
        return null;
      }
      if (!usernameSessionId && !usernameOpts) return user;
      return {
        ...user,
        ...(usernameSessionId ? { __usernameSessionId: usernameSessionId } : {}),
        ...(usernameOpts && (usernameOpts.country || usernameOpts.ttl) ? { __opts: { country: usernameOpts.country, ttl: usernameOpts.ttl } } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * Génère `count` identifiants proxy temporaires ("session statique") liés
   * au compte `parentUsername`. Chaque credential épingle son propre upstream
   * (comme une session sticky) pendant `ttlSec`, et est exposé au client sous
   * forme d'un simple couple user/pass — jamais de champ "session" visible.
   */
  generateStaticSessionProxies(
    parentUsername: string,
    count: number,
    ttlSec: number,
  ): Array<{ username: string; password: string; expiresAt: number }> {
    const expiresAt = Date.now() + ttlSec * 1000;
    const out: Array<{ username: string; password: string; expiresAt: number }> = [];
    for (let i = 0; i < count; i++) {
      const tempUsername = `${parentUsername}_${randomString(6)}`;
      const tempPassword = randomString(12);
      this.tempCredentials.set(tempUsername, { parentUsername, password: tempPassword, expiresAt });
      out.push({ username: tempUsername, password: tempPassword, expiresAt });
    }
    return out;
  }

  // ===== Upstream selection ===========================================

  /** Memory-first proxy selection. Falls back to DB if cache is empty. */
  /**
   * Liste privée d'upstreams d'un utilisateur (parsée + cache). Chaque entrée a
   * un id déterministe `custom:ip:port` pour la stabilité des sessions sticky.
   */
  private getCustomUpstreams(raw: string): UpstreamProxy[] {
    const cached = this.customUpstreamCache.get(raw);
    if (cached) return cached;
    const list: UpstreamProxy[] = [];
    for (const p of parseProxyList(raw)) {
      // Sans schéma explicite, on ne sait pas si le proxy parle HTTP ou SOCKS.
      // On génère donc une variante par protocole : elles seront mises en
      // concurrence (race) et celle qui répond gagne → auto-détection, quel que
      // soit le fournisseur. Avec un schéma explicite, on respecte le choix.
      const protocols = p.schemeGiven ? [p.protocol] : ['http', 'socks5', 'socks4'];
      for (const protocol of protocols) {
        list.push({
          // id incluant le protocole pour éviter les collisions entre variantes
          // et garder les sessions sticky stables sur le protocole gagnant.
          id: `custom:${protocol}:${p.ip}:${p.port}`,
          url: `${protocol}://${p.ip}:${p.port}`,
          protocol,
          ip: p.ip,
          port: p.port,
          auth: p.auth,
          isWorking: true,
        });
      }
    }
    this.customUpstreamCache.set(raw, list);
    return list;
  }

  /**
   * Trust score d'un proxy : combine le taux de succès et la latence (plus
   * bas = mieux), puis applique une pénalité de "cooldown" si ce proxy vient
   * d'être choisi récemment — pour éviter qu'un même top-proxy monopolise le
   * trafic H24 juste parce qu'il reste en tête du classement.
   */
  private trustScore(p: { id: string; successCount?: number; failureCount?: number; averageLatency?: number | null }): number {
    const success = p.successCount ?? 0;
    const failure = p.failureCount ?? 0;
    const total = success + failure;
    const rate = (success + 10) / (total + 10);
    // `averageLatency` est en MILLISECONDES (checker + apprentissage direct).
    // Avant : lu comme des secondes avec 2.0 par défaut — un proxy jamais
    // mesuré (fraîchement scrapé, le plus souvent mort) pesait des millions de
    // fois plus qu'un proxy éprouvé à 3 500 ms, et la plupart des courses se
    // jouaient entre proxies non testés (≈1,5 s perdues avant le 2e tour).
    const latSec = (p.averageLatency ?? ProxyServerService.UNKNOWN_LATENCY_MS) / 1000;
    // Latence en 1/x (et non plus 1/x²) avec un plancher à 300 ms : avant, un proxy à 50 ms pesait 100× un proxy à 500 ms et, même
    // pénalisé, gagnait la majorité des tirages (constaté : 6 connexions sur 10 sur la même IP). Un proxy lent reste désavantagé,
    // mais les bons proxies se partagent réellement le trafic.
    // Rotation sur TOUTE la pool : poids en 1/√latence (plancher 0,5 s). 200 ms et 2 s ne pèsent plus que du simple au double ;
    // le taux de succès et le délai de repos d'un proxy tout juste choisi font le reste.
    const lat = Math.max(latSec, 0.5);
    let score = rate * (1 / Math.sqrt(lat));
    // VPN : la rotation porte sur l'IP de SORTIE (les listes publiques donnent des centaines de configurations pour un même serveur).
    const exitIp = this.vpnTunnels.exitIpOf(p.id);
    if (exitIp) score /= this.vpnTunnels.exitShare(exitIp);
    const lastPick = Math.max(this.lastPickedAt.get(p.id) ?? 0, exitIp ? this.lastPickedAt.get(`ip:${exitIp}`) ?? 0 : 0);
    if (lastPick) {
      const age = Date.now() - lastPick;
      if (age < ProxyServerService.PICK_COOLDOWN_MS) {
        // Rotation : un proxy tout juste choisi ne pèse plus que ~2 % de son poids, puis remonte (courbe quadratique) jusqu'au poids plein
        // à la fin du délai — sur N connexions rapprochées, le moteur tourne sur les autres proxies avant de revenir au même.
        const x = age / ProxyServerService.PICK_COOLDOWN_MS;
        score *= 0.02 + 0.98 * x * x;
      }
    }
    return score;
  }

  /**
   * Applique un gabarit d'injection de pays dans un username : {user} → le
   * username d'origine, {country}/{COUNTRY} → le pays cible (en/minuscule
   * ou MAJUSCULE) — tiré AU HASARD parmi les codes séparés par virgule s'il
   * y en a plusieurs (ex. "IT,FR,US"). Avant, seul le premier code de la
   * liste était jamais utilisé, quel que soit le nombre de requêtes.
   * Utilisé par le fallback résidentiel (pool.fallbackCountryFormat) ET par
   * les proxies "pays sélectionnable" du pool (BackendProxy.countryFormat) —
   * même syntaxe de gabarit partout.
   */
  private static renderCountryFormat(format: string, originalUser: string, country: string): string {
    const codes = country.split(',').map((c) => c.trim()).filter(Boolean);
    const target = codes[Math.floor(secureRandom() * codes.length)] ?? country.trim();
    return format
      .replace(/\{user\}/g, originalUser)
      .replace(/\{COUNTRY\}/g, target.toUpperCase())
      .replace(/\{country\}/g, target.toLowerCase());
  }

  /**
   * Réécrit à la volée le username d'un proxy "pays sélectionnable"
   * (`countryFormat` renseigné) pour matcher le pays demandé — no-op si le
   * proxy n'a pas de gabarit, si aucun pays n'est demandé, ou si le proxy
   * n'a pas d'identifiants embarqués. Le proxy retourné par `getUpstreamProxy`
   * / résolu depuis une session sticky garde son username "générique" tel
   * quel tant qu'on ne passe pas par ici.
   */
  private applyCountrySelector(upstream: UpstreamProxy, requestedCountry: string | null): UpstreamProxy {
    // VPN : le « proxy » est un tunnel local — on se connecte à son SOCKS5 (127.0.0.1:port) ; s'il n'est pas prêt, port 1 (échec immédiat).
    if (upstream.provider === 'VPN' || upstream.provider === 'VPNGate') {
      const ep = this.vpnTunnels.endpointFor(upstream.id);
      return { ...upstream, protocol: 'socks5', ip: ep?.host ?? '127.0.0.1', port: ep?.port ?? 1, auth: null, countryFormat: null };
    }
    // Gabarit du proxy, sinon (option de la catégorie) celui de sa catégorie : les proxies AVEC identifiants d'une catégorie « passerelle »
    // reçoivent le pays dans leur username sans avoir à configurer chaque lot importé.
    const format = upstream.countryFormat || (upstream.auth && upstream.pool ? this.poolProxyFormatMap.get(upstream.pool) : undefined);
    if (!format || !requestedCountry || !upstream.auth) return upstream;
    const sepIdx = upstream.auth.indexOf(':');
    if (sepIdx === -1) return upstream;
    const origUser = upstream.auth.slice(0, sepIdx);
    const pass = upstream.auth.slice(sepIdx + 1);
    const newUser = ProxyServerService.renderCountryFormat(format, origUser, requestedCountry);
    return { ...upstream, auth: `${newUser}:${pass}` };
  }

  /** Proxy « pays sélectionnable » : gabarit propre, ou (option de la catégorie) identifiants + format de catégorie. */
  private isCountrySelectable(p: { countryFormat?: string | null; auth?: string | null; pool?: string | null }): boolean {
    return !!p.countryFormat || (!!p.auth && !!p.pool && this.poolProxyFormatMap.has(p.pool));
  }

  /** Tirage pondéré (roulette wheel) parmi une liste selon leur trust score. */
  private setProxyPoolCache(proxies: UpstreamProxy[]): void {
    const index = new Map<string, UpstreamProxy[]>();
    for (const p of proxies) {
      if (!p.pool) continue;
      let l = index.get(p.pool);
      if (!l) index.set(p.pool, (l = []));
      l.push(p);
    }
    this.proxyPoolCache = proxies;
    this.poolIndex = index;
    this.removedIds = new Set();
    this.proxyMapCache = new Map(proxies.map((p) => [p.id, p]));
  }

  /** Retire un amont du cache en O(1) (avant : copie du tableau entier à chaque échec) ; effectif jusqu'au prochain rechargement. */
  private dropFromCache(id: string): void {
    this.removedIds.add(id);
    this.proxyMapCache.delete(id);
  }

  private weightedPick<T extends { id: string }>(items: T[]): T | null {
    if (items.length === 0) return null;
    if (items.length === 1) return items[0];
    // Un seul passage, sans tableau de poids : tirage pondéré en flux (chaque élément remplace le choix courant avec la probabilité w / somme cumulée).
    let total = 0;
    let chosen = items[0];
    for (const it of items) {
      const w = Math.max(this.trustScore(it as any), 0.0001);
      total += w;
      if (secureRandom() * total < w) chosen = it;
    }
    return chosen;
  }

  private markPicked(id: string) {
    const exitIp = this.vpnTunnels.exitIpOf(id);
    this.lastPickedAt.set(id, Date.now());
    if (exitIp) this.lastPickedAt.set(`ip:${exitIp}`, Date.now());
    // Évite une fuite mémoire lente : purge occasionnelle des entrées expirées.
    if (this.lastPickedAt.size > 5000) {
      const cutoff = Date.now() - ProxyServerService.PICK_COOLDOWN_MS * 5;
      for (const [k, v] of this.lastPickedAt) if (v < cutoff) this.lastPickedAt.delete(k);
    }
  }

  private async getUpstreamProxy(
    country: string | null,
    excludeIds: string[],
    poolName?: string | null,
  ): Promise<UpstreamProxy | null> {
    // Amonts écartés par une règle de retry (bannissement temporaire).
    if (this.tempBans.size > 0) {
      const now = Date.now();
      for (const [id, until] of this.tempBans) if (until <= now) this.tempBans.delete(id);
      if (this.tempBans.size > 0) excludeIds = [...excludeIds, ...this.tempBans.keys()];
    }
    if (this.proxyPoolCache.length > 0) {
      const base = poolName ? this.poolIndex.get(poolName) ?? [] : this.proxyPoolCache;
      const excluded = excludeIds.length > 0 ? new Set(excludeIds) : null;
      // Un proxy "pays sélectionnable" (countryFormat renseigné) matche n'importe quel pays demandé — son username est réécrit à la volée
      // plus bas (cf. applyCountrySelector), son `country` stocké n'a pas à correspondre (souvent null/générique pour ce genre de proxy).
      const countries = country ? new Set(country.split(',').map((c) => c.trim().toUpperCase())) : null;
      const hasRemoved = this.removedIds.size > 0;
      // VPN : seuls ceux dont le tunnel tourne MAINTENANT sont candidats (le pool peut en contenir bien plus que de tunnels actifs : rotation).
      const pool: UpstreamProxy[] = [];
      for (const p of base) {
        if (hasRemoved && this.removedIds.has(p.id)) continue;
        if (excluded && excluded.has(p.id)) continue;
        if ((p.provider === 'VPN' || p.provider === 'VPNGate') && !this.vpnTunnels.isUp(p.id)) continue;
        if (countries && !((p.country && countries.has(p.country)) || this.isCountrySelectable(p))) continue;
        pool.push(p);
      }
      if (pool.length > 0) {
        // Tirage pondéré par trust score sur TOUT le sous-ensemble filtré
        // (pool/pays/exclusions) — pas de fenêtre "top-N" arbitraire : depuis
        // que `loadProxyPoolCache` ne trie plus par successCount, un
        // sous-ensemble tronqué ne serait plus "les meilleurs" mais une
        // coupe arbitraire, qui recréerait le même problème d'exclusion
        // qu'on vient de corriger. `weightedPick` est un simple passage
        // linéaire — même sur plusieurs milliers de candidats, le coût reste
        // négligeable face au round-trip réseau qui suit.
        const picked = this.weightedPick(pool);
        if (picked) this.markPicked(picked.id);
        return picked;
      }
      // Rien dans le cache pour cette pool/pays (cache pas encore rafraîchi
      // depuis l'ajout de cette pool, filtre pays trop restrictif, etc.). Le
      // cache garde désormais une tranche PAR pool (voir `loadProxyPoolCache`),
      // mais on retombe quand même sur une requête DB ciblée (indexée sur
      // `pool`) par sécurité plutôt que de déclarer forfait — sinon ces
      // utilisateurs basculent en permanence sur le fallback résidentiel alors
      // que leurs proxies sont fonctionnels.
    }

    const where: any = { isWorking: true };
    if (poolName) where.pool = poolName;
    if (excludeIds.length > 0) where.id = { notIn: excludeIds };
    if (country) {
      const countryClause = country.includes(',')
        ? { in: country.split(',').map((c) => c.trim().toUpperCase()) }
        : country.toUpperCase();
      // Même règle que le cache mémoire ci-dessus : un proxy "pays
      // sélectionnable" matche n'importe quel filtre pays.
      where.OR = [{ country: countryClause }, { countryFormat: { not: null } }];
      if (poolName && this.poolProxyFormatMap.has(poolName)) where.OR.push({ url: { contains: '@' } });
    }
    // Pas de tri par `successCount` ici non plus (même raison que dans
    // `loadProxyPoolCache` : ça exclurait à jamais les proxies neufs de ce
    // fallback DB, pourtant censé être le filet de sécurité qui les
    // retrouve). `take` reste borné pour ne pas ramener des millions de
    // lignes sur une requête live, mais sans biaiser QUI rentre dans ce lot.
    const proxies = (
      await this.prisma.backendProxy.findMany({
        where,
        take: 2000,
      })
    ).filter((p) => (p.provider !== 'VPN' && p.provider !== 'VPNGate') || this.vpnTunnels.isUp(p.id));
    if (proxies.length === 0) return null;

    const picked = this.weightedPick(proxies as any);
    if (!picked) return null;
    this.markPicked(picked.id);
    return this.mapDbProxy(picked);
  }

  /**
   * Build a synthetic UpstreamProxy from SCRAPER_PROXY env var.
   *
   * `poolName` sélectionne le gabarit de username à utiliser pour injecter
   * le pays demandé : celui configuré sur la pool (`fallbackCountryFormat`,
   * ex. "{user}-country-{country}") si présent, sinon le format historique
   * du moteur ("{user}__country__{country}") — certains fournisseurs
   * résidentiels attendent une convention précise, pas toujours "__country__".
   */
  private getFallbackUpstream(country: string | null, poolName?: string | null): UpstreamProxy | null {
    let urlStr = buildProxyUrl(this.fallbackUrlFor(poolName));
    if (!urlStr) return null;
    try {
      const u = new URL(urlStr);
      // Residential fallback: inject country in username -> "user__country__xx:pass@host"
      // (ou le format custom de la pool, cf. doc ci-dessus).
      if (country && u.username) {
        const decodedUser = decodeURIComponent(u.username);
        const format = (poolName && this.poolFallbackFormatMap.get(poolName)) || '{user}__country__{country}';
        u.username = ProxyServerService.renderCountryFormat(format, decodedUser, country);
        urlStr = u.toString();
      }
      const parsed = new URL(urlStr);
      return {
        id: 'fallback',
        url: urlStr,
        protocol: parsed.protocol.replace(':', ''),
        ip: parsed.hostname,
        port: Number(parsed.port || 80),
        auth: parsed.username
          ? `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`
          : null,
      };
    } catch {
      return null;
    }
  }

  private mapDbProxy(p: any): UpstreamProxy | null {
    if (!p) return null;
    try {
      const u = new URL(p.url);
      if (u.username) {
        p.auth = `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`;
      } else {
        p.auth = null;
      }
    } catch {
      p.auth = null;
    }
    return p as UpstreamProxy;
  }

  // ===== Helpers ======================================================

  private extractHost(path: string, headers: string[]): string {
    let host = '';
    for (const h of headers) {
      if (h.toLowerCase().startsWith('host:')) {
        host = h.substring(h.indexOf(':') + 1).trim();
        break;
      }
    }
    if (!host) {
      try {
        const u = new URL(path);
        host = u.host;
      } catch {
        /* */
      }
    }
    // Repli neutre — un vrai nom de domaine ici (l'ancien 'google.com:80')
    // polluait silencieusement le tracking et le blocage par domaine dès
    // qu'un client HTTP omettait le header Host (rare mais déjà observé).
    if (!host) return 'unknown-host:80';
    if (!host.includes(':')) host = `${host}:80`;
    return host;
  }

  /**
   * Forward an HTTP (non-CONNECT) request to an already-tunneled upstream.
   * Reconstructs the absolute request line when needed, strips client-side
   * Proxy-Authorization, and injects upstream creds when present.
   */
  private async relayHttpRequest(
    client: Socket,
    upstreamSocket: Socket,
    upstream: UpstreamProxy,
    method: string,
    path: string,
    protocol: string,
    headers: string[],
    username: string,
    hostKey: string,
    counted: { read: number; written: number },
    throttle: PipeThrottle | undefined,
    pool: string | null,
    ctx: { ip: string; port: number },
    retry: { rules: RetryRuleCfg[]; username: string; pool: string | null; attempt: number; canSwitch: boolean } | null = null,
  ): Promise<{ rule: RetryRuleCfg; status: number } | null> {
    const proto = (upstream.protocol || 'http').toLowerCase();
    let finalPath = path;
    if (!path.startsWith('http') && proto === 'http') {
      let hostHeader = '';
      for (const h of headers) {
        if (h.toLowerCase().startsWith('host:')) {
          hostHeader = h.substring(h.indexOf(':') + 1).trim();
          break;
        }
      }
      finalPath = `http://${hostHeader}${path}`;
    }

    let req = `${method} ${finalPath} ${protocol}\r\n`;
    if (upstream.auth) {
      const b64 = Buffer.from(upstream.auth, 'utf8').toString('base64');
      req += `Proxy-Authorization: Basic ${b64}\r\n`;
    }
    // Une requête par connexion (`Connection: close`) : les requêtes
    // suivantes d'une connexion keep-alive passaient dans le pipe sans être
    // vues — attribuées au domaine de la 1re, comptées comme 1 seule requête,
    // et jamais contrôlées par `blockedDomains`. Le client rouvre simplement
    // une connexion (donc un vrai passage par l'auth et le routage) par requête.
    const body = planBody(headers);
    for (const h of body.headers) {
      const lower = h.toLowerCase();
      if (
        lower.startsWith('proxy-authorization:') ||
        lower.startsWith('connection:') ||
        lower.startsWith('proxy-connection:') ||
        lower.startsWith('keep-alive:')
      ) {
        continue;
      }
      req += `${h}\r\n`;
    }
    req += 'Connection: close\r\n\r\n';
    // La requête reconstruite est écrite ici directement (pas via le pipe) :
    // comptée côté upstream (octets réellement envoyés, identifiants upstream
    // inclus) + 1 requête, une fois écrite.
    const reqBuf = Buffer.from(req, 'latin1');
    upstreamSocket.write(reqBuf, (err) => {
      if (err) return;
      counted.written += reqBuf.length;
      this.meter(username, hostKey, reqBuf.length, 0, true, pool);
    });

    // Erreur RÉELLE du proxy amont : jamais montrée au client. Pour une requête sans corps (le client
    // n'attend rien d'autre), on lit l'en-tête de réponse avant de relayer : si c'est une erreur du proxy
    // amont (407 d'authentification chez le fournisseur, ou 502/503/504 d'un logiciel proxy identifié),
    // le client reçoit notre erreur JSON, et le détail réel va seulement dans les logs du panel.
    const hasBody = body.hasBody;
    let firstResponseChunk = true;
    if (!hasBody) {
      let head: Buffer;
      try {
        head = await readUntil(upstreamSocket, Buffer.from('\r\n\r\n'), this.timeoutMs, 32 * 1024);
      } catch {
        this.failures.record(username, true, { ip: ctx.ip, reason: 'upstream_error', port: ctx.port, hint: 'no response' });
        if (!client.destroyed) client.write(errorResponse('UHQ_UPSTREAM_FAILED'));
        return null;
      }
      const text = head.toString('latin1');
      const status = Number(/^HTTP\/\d(?:\.\d)? (\d{3})/.exec(text)?.[1] ?? 0);
      // Règle de retry : la réponse n'est PAS envoyée au client (déjà lue, comptée côté amont), l'appelant change de proxy.
      // Au-delà de `rule.retries`, la dernière réponse est relayée telle quelle.
      if (retry && retry.canSwitch && !client.destroyed) {
        const rule = pickRule(retry.rules, retry.username, retry.pool, status);
        if (rule && retry.attempt < rule.retries) {
          counted.read += head.length;
          this.meter(username, hostKey, 0, head.length, false, pool);
          return { rule, status };
        }
      }
      const proxyish = /^(via|x-squid-error|proxy-agent|x-cache-lookup):|^server:\s*(squid|tinyproxy|3proxy|privoxy|haproxy|mitmproxy)/im.test(text);
      if (status === 407 || ([502, 503, 504].includes(status) && proxyish)) {
        this.logger.warn(`Erreur amont ${upstream.ip}:${upstream.port} → HTTP ${status} (masquée au client)`);
        this.failures.record(username, true, { ip: ctx.ip, reason: 'upstream_error', port: ctx.port, hint: `HTTP ${status}` });
        if (!client.destroyed) client.write(errorResponse('UHQ_UPSTREAM_FAILED'));
        return null;
      }
      counted.read += head.length;
      this.meter(username, hostKey, 0, head.length, false, pool);
      firstResponseChunk = false;
      this.sniffTargetBlocking(username, hostKey, head);
      client.write(head);
    }
    await bidirectionalPipe(
      client,
      upstreamSocket,
      // Corps de requête éventuel (POST/PUT…) client → upstream.
      (chunk) => {
        counted.written += chunk.length;
        this.meter(username, hostKey, chunk.length, 0, false, pool);
      },
      (chunk) => {
        counted.read += chunk.length;
        this.meter(username, hostKey, 0, chunk.length, false, pool);
        // HTTP en clair : on peut sniffer le début de la réponse (blocage
        // cible) — code auparavant mort (jamais appelé avec isNewReq=true).
        if (firstResponseChunk) {
          firstResponseChunk = false;
          this.sniffTargetBlocking(username, hostKey, chunk);
        }
      },
      throttle,
      this.idleTimeoutMs,
      body.take,
    );
    return null;
  }

  /**
   * Clé "domaine" normalisée pour le détail par hôte (ProxyUsage) : sans port,
   * en minuscules, sans point final ; gère les littéraux IPv6 `[::1]:443`
   * (avant : coupés au premier ':' → clé "[").
   */
  private static hostKey(target: string): string {
    let h = target.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
    if (h.startsWith('[')) {
      const end = h.indexOf(']');
      h = end > 0 ? h.slice(1, end) : h.slice(1);
    } else if (h.indexOf(':') === h.lastIndexOf(':')) {
      h = h.split(':')[0]; // un seul ':' = séparateur de port (sinon IPv6 nu)
    }
    return h.toLowerCase().replace(/\.$/, '') || 'unknown-host';
  }

  /**
   * Comptabilise des octets échangés avec l'upstream pour le compte et
   * applique le quota en temps réel : dès que usedGb + octets pas encore
   * flushés atteint `totalGb`, tous les tunnels du compte sont coupés.
   */
  private meter(
    username: string,
    hostKey: string,
    sent: number,
    received: number,
    isNewReq: boolean,
    pool: string | null = null,
  ): void {
    // Multiplicateur de la catégorie (lu à chaque appel : un changement
    // s'applique aussi aux tunnels déjà ouverts).
    const multiplier = (pool && this.poolMultiplierMap.get(pool)) || 1;
    this.traffic.logTraffic(username, hostKey, sent, received, isNewReq, multiplier);
    const u = this.userListCache.get(username);
    if (u && this.isOverQuota(u)) this.disconnectAccount(username, 'data quota reached');
  }

  /** Seaux de débit partagés du compte (undefined = pas de limite). Recréés si la limite change. */
  private getThrottle(username: string, limitKBs: number | null | undefined): PipeThrottle | undefined {
    if (!limitKBs || limitKBs <= 0) return undefined;
    const cur = this.throttles.get(username);
    if (cur && cur.limit === limitKBs) return cur.throttle;
    const rate = Math.floor(limitKBs * 1024);
    const throttle = { aToB: new TokenBucket(rate), bToA: new TokenBucket(rate) };
    this.throttles.set(username, { limit: limitKBs, throttle });
    return throttle;
  }

  /** Détection légère de blocage côté cible sur le début d'une réponse HTTP en clair. */
  private sniffTargetBlocking(username: string, hostKey: string, data: Buffer): void {
    if (data.length <= 20) return;
    const snip = data.subarray(0, 1024).toString('latin1').toLowerCase();
    let reason: string | null = null;
    if (snip.includes('403 forbidden')) reason = '403 Forbidden';
    else if (snip.includes('captcha') || snip.includes('google.com/sorry'))
      reason = 'Captcha detected';
    else if (snip.includes('geo-blocked') || snip.includes('not available in your country'))
      reason = 'Geo-blocked';
    if (reason) {
      this.logger.warn(`Target blocking on ${hostKey}: ${reason}`);
      this.recordProxyUsageError(username, hostKey, reason);
    }
  }

  /**
   * Persiste une raison de blocage détectée (sniff HTTP en clair) — avant,
   * seul un `logger.warn()` transitoire existait, perdu dès que la ligne
   * sortait du ring buffer. Bucketing par jour, incrémenté (pas une ligne par
   * occurrence) pour rester léger sur du trafic à fort volume. Fire-and-forget :
   * ne doit jamais ralentir/faire échouer le relais de données en cours.
   */
  private recordProxyUsageError(username: string, hostname: string, reason: string): void {
    const userId = this.userListCache.get(username)?.id;
    if (!userId) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    this.prisma.proxyUsageError
      .upsert({
        where: { userProxyId_hostname_date_reason: { userProxyId: userId, hostname, date: today, reason } },
        create: { userProxyId: userId, hostname, date: today, reason, count: 1 },
        update: { count: { increment: 1 } },
      })
      .catch(() => undefined);
  }
}

/** Comparaison à temps constant — évite un timing attack sur le mot de passe proxy. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Observe les premiers enregistrements TLS envoyés par le CLIENT dans un
 * tunnel CONNECT (en-têtes d'enregistrement uniquement, jamais le contenu) et
 * détecte un rejet de la négociation :
 *  - `rejected` : un enregistrement "alert" (0x15) en clair (TLS 1.2), ou en
 *    TLS 1.3 un 1er enregistrement chiffré (0x17) de moins de 40 octets (une
 *    alerte chiffrée fait ~19-24 octets, un "Finished" légitime au moins 53) ;
 *  - `abandoned()` : le client n'a envoyé que son ClientHello (+ éventuel
 *    ChangeCipherSpec de compatibilité) et n'a jamais poursuivi alors que
 *    l'upstream a répondu — certains clients (ex. schannel/Windows) coupent
 *    sans alerte quand le certificat est refusé.
 */
class TlsClientWatch {
  done = false;
  rejected = false;
  private isTls = false;
  private progressed = false;
  private skip = 0;
  private hdr: number[] = [];
  private records = 0;

  /** Négociation laissée sans suite par le client (à évaluer en fin de tunnel). */
  abandoned(): boolean {
    return this.isTls && !this.progressed && !this.rejected;
  }

  feed(chunk: Buffer): void {
    let i = 0;
    while (!this.done && i < chunk.length) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, chunk.length - i);
        this.skip -= n;
        i += n;
        continue;
      }
      this.hdr.push(chunk[i++]);
      if (this.hdr.length < 5) continue;
      const [type, major] = this.hdr;
      const len = (this.hdr[3] << 8) | this.hdr[4];
      this.hdr = [];
      this.records += 1;
      if (this.records === 1) {
        if (type !== 0x16 || major !== 0x03) {
          this.done = true; // pas du TLS : rien à surveiller
          return;
        }
        this.isTls = true;
        this.skip = len;
        continue;
      }
      if (type === 0x15 || (type === 0x17 && len < 40)) {
        this.rejected = true;
        this.done = true;
        return;
      }
      if (type !== 0x14) this.progressed = true; // CCS de compatibilité : pas un signe de réussite
      if (type === 0x17 || this.records >= 6) {
        this.done = true; // données applicatives : négociation réussie
        return;
      }
      this.skip = len;
    }
  }
}
