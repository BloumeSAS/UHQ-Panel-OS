import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Socket, isIP } from 'net';
import { PrismaService } from '../../database/prisma.service';
import { SettingsService } from '../../config/settings.service';
import { performHandshake, tcpConnect } from '../proxy-engine/handshake';
import { UpstreamProxy } from '../proxy-engine/types';
import { NotificationService } from '../notifications/notification.service';
import { extractCleanIpPort, isValidIPv4 } from '../../common/utils/proxy-parse';
import { JobCoordinatorService } from '../../common/job-coordinator.service';
import { parsePurgeMode, purgeWhere } from './dead-purge';

/**
 * Port of `app/proxy_engine/checker.py::ProxyChecker`. Pulls a large slice of
 * proxies (~150k) and, with `CHECKER_CONCURRENCY` workers, tests each one.
 *
 * Two-phase per proxy:
 *   1. liveness — HTTPS CONNECT to google.com:443 (unchanged definition of
 *      "working", so we never shrink the pool versus the old behaviour).
 *   2. exit country — ONLY for live proxies: fetch `http://ip-api.com/line`
 *      *through* the proxy and record the REAL exit country. This fixes the
 *      country filter, which previously matched the geo of the proxy's own IP
 *      (meaningless for Tor SOCKS / relays whose exit differs from the entry).
 *
 * Results are streamed to a decoupled committer that batches DB updates.
 */
@Injectable()
export class CheckerService implements OnModuleInit {
  private readonly logger = new Logger(CheckerService.name);
  // Concurrence, timeout et intervalle lus depuis la config DB (fallback env).
  private get concurrency(): number {
    return this.settings.getNumber('checkerConcurrency');
  }
  // Trop bas, un proxy lent (résidentiel, longue distance) est compté KO à
  // tort ; configurable car la valeur idéale dépend fortement du mix de
  // sources scrapées (datacenter rapide vs résidentiel lent).
  private get timeoutMs(): number {
    return this.settings.getPositiveNumber('checkerTimeout') * 1000;
  }
  private get intervalSec(): number {
    return this.settings.getPositiveNumber('proxyCheckInterval');
  }
  private running = false;
  private totalCount = 0;
  private processedCount = 0;
  private lastRunTimestamp: Date | null = null;
  private lastRunDurationMs = 0;
  private lastRunProcessed = 0;
  // Boucle automatique (indépendante de `running`, qui ne couvre qu'un cycle) :
  // `loopEnabled` piloté par start()/stop() ; `loopActive` évite de lancer
  // deux boucles en parallèle si start() est appelé pendant qu'une boucle
  // existe déjà (ex. double-clic).
  private loopEnabled = false;
  private loopActive = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notificationService: NotificationService,
    private readonly jobs: JobCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Si désactivé, le checker reste inerte au boot — déclenchable manuellement
    // depuis /checker (bouton "Démarrer") ou un cycle ponctuel ("Lancer un cycle").
    if (!this.settings.getBool('checkerAutoStartEnabled')) {
      this.logger.log('Démarrage automatique du checker désactivé (Paramètres → Moteur proxy).');
      return;
    }
    setTimeout(() => this.start(), 60_000);
  }

  /** Démarre la boucle automatique (no-op si déjà active). */
  start(): void {
    if (this.loopActive) return;
    this.loopEnabled = true;
    this.startBackgroundLoop();
  }

  /**
   * Arrête la boucle automatique — n'interrompt PAS un cycle en cours
   * (`runOnce` continue jusqu'à son terme naturel, cf. commentaire sur
   * `running`), seulement la planification du prochain. "Lancer un cycle"
   * reste utilisable même boucle arrêtée.
   */
  stop(): void {
    this.loopEnabled = false;
  }

  isLoopEnabled(): boolean {
    return this.loopEnabled;
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    // Ne jamais tourner en même temps que le scraper (cf. JobCoordinatorService) —
    // les deux traitent jusqu'à ~150k proxies chacun, le cumul a déjà crashé le process.
    const acquired = await this.jobs.acquireExclusive('checker', ['scraper']);
    if (!acquired) return;
    this.running = true;
    this.totalCount = 0;
    this.processedCount = 0;
    const startTime = Date.now();
    try {
      await this.prisma.ensureConnection();

      // Pools "Toujours en ligne" : leurs proxies ne sont jamais testés (donc
      // jamais marqués KO) — on les force d'abord à isWorking=true (rattrape
      // tout état mort antérieur) puis on les exclut du cycle de vérification.
      const alwaysOnlineNames = (
        await this.prisma.proxyPool.findMany({ where: { alwaysOnline: true }, select: { name: true } })
      ).map((p) => p.name);
      if (alwaysOnlineNames.length > 0) {
        await this.prisma.backendProxy.updateMany({
          where: { pool: { in: alwaysOnlineNames }, isWorking: false },
          data: { isWorking: true, failCount: 0 },
        });
      }

      // Pools "Checker désactivé" : leurs proxies ne sont ni testés ni
      // touchés (statut figé tel quel) — contrairement à "Toujours en ligne"
      // qui force isWorking=true, ici on ne remonte rien automatiquement. Le
      // bouton "Tester" manuel reste actif (checkOne n'en tient pas compte).
      const checkerDisabledNames = (
        await this.prisma.proxyPool.findMany({ where: { checkerEnabled: false }, select: { name: true } })
      ).map((p) => p.name);
      const skippedNames = [...new Set([...alwaysOnlineNames, ...checkerDisabledNames])];

      const skipDead = this.settings.getBool('skipDeadProxies');
      const maxRetries = this.settings.getNumber('deadProxyMaxRetries');
      // Archivé = mort définitif : jamais re-testé (et jamais réactivé par un
      // re-scrape, cf. scraper.service.ts). Seule une suppression manuelle
      // admin peut le faire sortir de la base.
      const andConditions: any[] = [{ isBlacklisted: false }, { archived: false }, { vpnKind: null }];
      if (skippedNames.length > 0) {
        // `pool` est nullable : un simple `notIn` exclurait à tort les lignes
        // sans pool (NULL NOT IN (...) = NULL côté SQL) — OR explicite requis.
        andConditions.push({ OR: [{ pool: null }, { pool: { notIn: skippedNames } }] });
      }
      if (skipDead) {
        andConditions.push({ OR: [{ isWorking: true }, { failCount: { lt: maxRetries } }] });
      }
      // Ne charger QUE les colonnes réellement relues côté JS pendant le
      // cycle (id/url/ip/port/protocol). Les ~15 autres colonnes de
      // BackendProxy (failCount, country, averageLatency, successCount,
      // failureCount, isWorking, pool, provider, archived…) ne sont jamais
      // lues ici — les mises à jour les touchent en SQL (updateMany /
      // $executeRawUnsafe), pas depuis ces objets. Les tirer pour 150k
      // lignes ne fait que gonfler la RAM : sélection ciblée ≈ ÷3 sur
      // l'empreinte du lot de candidats.
      const CANDIDATE_SELECT = { id: true, url: true, ip: true, port: true, protocol: true } as const;
      const CANDIDATE_TAKE = 150_000;
      let rawCandidates: Array<{ id: string; url: string; ip: string; port: number; protocol: string }>;
      if (this.settings.getBool('checkerPrioritizeUnknownCountry')) {
        // Deux requêtes plutôt qu'un ORDER BY "nulls first" : reste correct
        // quelle que soit la version de Prisma, et le plan requête est trivial
        // (deux scans indexés) — pas besoin de finesse ici pour 150k lignes max.
        const unknownWhere = { AND: [...andConditions, { OR: [{ country: null }, { country: '' }] }] };
        const unknownRows = await this.prisma.backendProxy.findMany({
          where: unknownWhere,
          orderBy: { lastChecked: 'asc' },
          take: CANDIDATE_TAKE,
          select: CANDIDATE_SELECT,
        });
        const remaining = CANDIDATE_TAKE - unknownRows.length;
        const knownRows = remaining > 0
          ? await this.prisma.backendProxy.findMany({
              where: { AND: [...andConditions, { AND: [{ country: { not: null } }, { country: { not: '' } }] }] },
              orderBy: { lastChecked: 'asc' },
              take: remaining,
              select: CANDIDATE_SELECT,
            })
          : [];
        rawCandidates = [...unknownRows, ...knownRows];
      } else {
        rawCandidates = await this.prisma.backendProxy.findMany({
          where: { AND: andConditions },
          orderBy: { lastChecked: 'asc' },
          take: CANDIDATE_TAKE,
          select: CANDIDATE_SELECT,
        });
      }

      // Hygiène : une ligne scrapée malformée (ex. export Tor "ExitAddress
      // <ip> <date>" sans port réel) peut avoir glissé en base avant le
      // filtre côté scraper. `ip` n'a PAS besoin d'être une IPv4 stricte —
      // les proxies importés manuellement (provider Manual) ont souvent un
      // hostname (`gate.provider.com`) au lieu d'une IP, et c'est valide
      // (résolution DNS native côté connect). Seule une valeur contenant un
      // ESPACE est une signature fiable de ligne polluée (un hostname ou une
      // IP n'en contient jamais) : récupérable (un couple ip:port collé
      // trouvé ailleurs dans la ligne) → corrigé en base ; sinon → supprimé,
      // JAMAIS testé ni notifié KO — ce n'était jamais un vrai proxy.
      const validCandidates: typeof rawCandidates = [];
      const garbageIds: string[] = [];
      const toFix: Array<{ id: string; ip: string; port: number; url: string }> = [];
      for (const p of rawCandidates) {
        if (isValidIPv4(p.ip) || !/\s/.test(p.ip)) {
          validCandidates.push(p);
          continue;
        }
        const fixed = extractCleanIpPort(`${p.ip} ${p.url}`);
        if (fixed) {
          p.ip = fixed.ip;
          p.port = fixed.port;
          validCandidates.push(p);
          toFix.push({ id: p.id, ip: fixed.ip, port: fixed.port, url: `${p.protocol}://${fixed.ip}:${fixed.port}` });
        } else {
          garbageIds.push(p.id);
        }
      }
      // Lots distincts (delete vs update) — batché plutôt que fire-and-forget
      // par ligne, pour ne pas saturer le pool de connexions pendant le cycle.
      if (garbageIds.length > 0) {
        await this.prisma.backendProxy
          .deleteMany({ where: { id: { in: garbageIds } } })
          .then((r) => this.logger.warn(`${r.count} entrée(s) invalide(s) supprimée(s) (ip non reconnaissable, ex. export Tor).`))
          .catch((e) => this.logger.error(`Nettoyage entrées invalides échoué: ${e}`));
      }
      if (toFix.length > 0) {
        await Promise.all(
          toFix.map((f) =>
            this.prisma.backendProxy
              .update({ where: { id: f.id }, data: { ip: f.ip, port: f.port, url: f.url } })
              .catch(() => this.prisma.backendProxy.delete({ where: { id: f.id } }).catch(() => undefined)),
          ),
        );
        this.logger.warn(`${toFix.length} entrée(s) corrigée(s) (ip:port récupéré dans une ligne polluée).`);
      }

      // Ne PAS pré-parser l'auth des (jusqu'à) 150k lignes ici : enchaîner
      // 150k `new URL()` synchrones gèle l'event loop — partagé avec le serveur
      // proxy live (:990) tournant dans le même process. L'auth est désormais
      // résolue paresseusement dans le worker (répartie sur les tâches async,
      // donc jamais bloquante). Cf. `parseProxyAuth`.
      const candidates = validCandidates as unknown as UpstreamProxy[];
      this.totalCount = candidates.length;
      if (candidates.length === 0) {
        this.logger.log('No proxies to check.');
        return;
      }
      this.logger.log(`SpeedCheck: ${candidates.length} proxies queued`);

      const results: CheckResult[] = [];
      let cursor = 0;
      let processed = 0;
      let aliveCount = 0; // historique des cycles (JobRun) — addon Analyse
      // `workersDone` is the explicit termination signal for the committer.
      // It mirrors `asyncio.Event` used in the Python original (`checker.py`).
      let workersDone = false;

      const worker = async () => {
        while (cursor < candidates.length) {
          const p = candidates[cursor++];
          if (!p) break;
          // Auth résolue ici (async), pas en amont : évite le gel event-loop
          // d'un parse synchrone de tout le lot.
          const r = await this.checkSingle({ ...p, auth: parseProxyAuth(p.url) });
          results.push({ id: p.id, url: p.url, ...r });
          if (r.alive) aliveCount += 1;
          processed += 1;
          this.processedCount = processed;
          if (processed % 1000 === 0) {
            this.logger.log(`Progress: ${processed}/${candidates.length} proxies processed`);
          }
        }
      };

      // Decoupled committer task: drains `results` in chunks of 5000 and
      // exits cleanly once workers are done AND the buffer is empty.
      const committer = (async () => {
        while (!workersDone || results.length > 0) {
          if (results.length === 0) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          await this.commitBatch(results.splice(0, 5_000));
        }
      })();

      const workerTasks = Array.from({ length: this.concurrency }, () => worker());
      await Promise.all(workerTasks);
      workersDone = true;
      await committer;

      this.logger.log(`Verification cycle complete (${processed} processed).`);
      this.lastRunTimestamp = new Date();
      this.lastRunDurationMs = Date.now() - startTime;
      this.lastRunProcessed = processed;
      // Historique : best-effort, ne doit jamais faire échouer un cycle.
      this.prisma.jobRun
        .create({
          data: {
            kind: 'checker',
            startedAt: new Date(startTime),
            durationMs: this.lastRunDurationMs,
            processed,
            ok: aliveCount,
            failed: processed - aliveCount,
          },
        })
        .catch((e) => this.logger.debug(`JobRun(checker) non enregistré : ${e}`));
      await this.purgeDead(aliveCount).catch((e) => this.logger.error(`Purge des KO échouée: ${e}`));
    } finally {
      this.running = false;
      this.jobs.release('checker');
    }
  }

  /**
   * On-demand single-proxy check (Pool UI "Tester" button). Runs the exact
   * same retry + latency + country logic as the bulk cycle, but persists the
   * result immediately instead of waiting for this proxy's turn in the next
   * `proxyCheckInterval` sweep.
   */
  async checkOne(id: string): Promise<{ id: string; alive: boolean; latencyMs: number | null; country: string | null }> {
    const row = await this.prisma.backendProxy.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Proxy introuvable');
    const result = await this.checkSingle({ ...row, auth: parseProxyAuth(row.url) } as UpstreamProxy);

    // Pool "Toujours en ligne" : le test réel s'exécute (diagnostic visible
    // par l'admin), mais le résultat persisté en DB ne marque jamais ce proxy
    // KO — même comportement que le cycle automatique.
    const poolRow = row.pool
      ? await this.prisma.proxyPool.findUnique({ where: { name: row.pool }, select: { alwaysOnline: true } })
      : null;
    const alwaysOnline = poolRow?.alwaysOnline ?? false;
    const effectiveAlive = alwaysOnline ? true : result.alive;

    const data: Record<string, unknown> = {
      isWorking: effectiveAlive,
      lastChecked: new Date(),
      failCount: effectiveAlive ? 0 : { increment: 1 },
      successCount: effectiveAlive ? { increment: 1 } : undefined,
      failureCount: effectiveAlive ? undefined : { increment: 1 },
    };
    if (result.alive && result.country) data.country = result.country;
    if (result.latencyMs !== null) {
      data.averageLatency =
        row.averageLatency != null ? row.averageLatency * 0.7 + result.latencyMs * 0.3 : result.latencyMs;
    }
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    if (!effectiveAlive) {
      const maxRetries = this.settings.getNumber('deadProxyMaxRetries');
      if (row.failCount + 1 >= maxRetries) data.archived = true;
    }
    await this.prisma.backendProxy.update({ where: { id }, data });

    if (!effectiveAlive) {
      void this.notificationService.notifyProxyDead(row.url, 'Manual check failed');
    }
    return { id, alive: effectiveAlive, latencyMs: result.latencyMs, country: effectiveAlive ? result.country : null };
  }

  /**
   * Purge automatique des proxies morts (setting `deadProxyPurge`), à la fin d'un cycle. Sautée si le cycle n'a trouvé aucun
   * proxy vivant : c'est le signe d'une panne réseau du serveur, pas d'un pool réellement mort.
   */
  private async purgeDead(aliveCount: number): Promise<void> {
    const mode = parsePurgeMode(this.settings.get('deadProxyPurge'));
    if (mode === 'off') return;
    if (aliveCount === 0) {
      this.logger.warn('Purge des KO ignorée : aucun proxy vivant sur ce cycle (panne réseau probable).');
      return;
    }
    const keepPools = (await this.prisma.proxyPool.findMany({ where: { OR: [{ alwaysOnline: true }, { checkerEnabled: false }] }, select: { name: true } })).map((p) => p.name);
    const where = purgeWhere(mode, { includeManual: this.settings.getBool('deadProxyPurgeManual'), keepPools });
    if (!where) return;
    const res = await this.prisma.withRetry(() => this.prisma.backendProxy.deleteMany({ where }));
    if (res.count) this.logger.log(`Purge automatique (${mode === 'ko' ? 'tous les KO' : 'morts définitifs'}) : ${res.count} proxies supprimés.`);
  }

  /**
   * Liveness check, then — only if alive — probe the real exit country so we
   * never pay the country round-trip on the (majority) dead proxies.
   *
   * A single failed attempt is retried once before declaring the proxy dead:
   * a transient blip (dropped SYN, momentary overload) would otherwise sink
   * a perfectly functional proxy for a full `proxyCheckInterval` cycle.
   */
  private async checkSingle(
    proxy: UpstreamProxy,
  ): Promise<{ alive: boolean; country: string | null; latencyMs: number | null }> {
    let attempt = await this.connectCheck(proxy);
    if (!attempt.alive) attempt = await this.connectCheck(proxy);
    if (!attempt.alive) return { alive: false, country: null, latencyMs: null };
    const country = await this.probeExitCountry(proxy).catch(() => null);
    return { alive: true, country, latencyMs: attempt.latencyMs };
  }

  /**
   * Liveness check. SOCKS4/5 : négociation SOCKS puis tunnel vers
   * google.com:443. HTTP : beaucoup de proxies bas de gamme n'implémentent
   * QUE le relais GET en forme absolue et rejettent la méthode CONNECT
   * (réservée en pratique au tunneling HTTPS) — les tester via CONNECT les
   * marquait morts à tort alors qu'ils fonctionnent parfaitement en usage
   * réel. On teste donc les proxies HTTP avec un GET absolu, comme le fait
   * déjà `probeExitCountry` pour la géolocalisation.
   */
  private async connectCheck(proxy: UpstreamProxy): Promise<{ alive: boolean; latencyMs: number | null }> {
    const startedAt = Date.now();
    let socket: Socket | null = null;
    try {
      socket = await tcpConnect(proxy.ip, proxy.port, this.timeoutMs);
      const protocol = (proxy.protocol || 'http').toLowerCase();
      if (protocol === 'http') {
        let authHeader = '';
        if (proxy.auth) {
          const b64 = Buffer.from(proxy.auth, 'utf8').toString('base64');
          authHeader = `Proxy-Authorization: Basic ${b64}\r\n`;
        }
        const req =
          'GET http://www.gstatic.com/generate_204 HTTP/1.1\r\n' +
          'Host: www.gstatic.com\r\n' +
          authHeader +
          'User-Agent: uhq-checker\r\nConnection: close\r\n\r\n';
        socket.write(Buffer.from(req, 'latin1'));
        const resp = await this.collectResponse(socket, this.timeoutMs);
        if (!/^HTTP\/\d\.\d\s+(200|204|301|302)\b/.test(resp)) throw new Error('bad response');
        return { alive: true, latencyMs: Date.now() - startedAt };
      }
      await performHandshake(socket, proxy, 'google.com:443', this.timeoutMs);
      return { alive: true, latencyMs: Date.now() - startedAt };
    } catch {
      return { alive: false, latencyMs: null };
    } finally {
      if (socket) {
        try {
          socket.destroy();
        } catch {
          /* */
        }
      }
    }
  }

  /**
   * Fetch `http://ip-api.com/line?fields=countryCode` THROUGH the proxy and
   * return the 2-letter exit country, or null. For an HTTP proxy we send an
   * absolute-form GET directly; for SOCKS we tunnel to ip-api.com:80 first.
   * The exit country is whatever IP actually reaches ip-api — the real one.
   */
  private async probeExitCountry(proxy: UpstreamProxy): Promise<string | null> {
    const cc = await this.probeExitCountryVia(proxy, 'ip-api.com', '/line?fields=countryCode');
    if (cc) return cc;
    // Sortie IPv6 (node, VPN) : ip-api.com n'a pas d'IPv6. IP de sortie lue sur un service double pile, pays demandé directement.
    const ip = await this.probeExitCountryVia(proxy, 'api64.ipify.org', '/');
    if (!ip || !isIP(ip)) return null;
    const geo: any = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=countryCode`, { signal: AbortSignal.timeout(5000) })
      .then((r) => r.json())
      .catch(() => null);
    return /^[A-Z]{2}$/.test(String(geo?.countryCode ?? '')) ? geo.countryCode : null;
  }

  /** GET http://<host><path> à travers le proxy ; renvoie le 1er mot du corps (code pays ou IP), ou null. */
  private async probeExitCountryVia(proxy: UpstreamProxy, host: string, pathQ: string): Promise<string | null> {
    let socket: Socket | null = null;
    try {
      socket = await tcpConnect(proxy.ip, proxy.port, this.timeoutMs);
      const proto = (proxy.protocol || 'http').toLowerCase();
      let request: string;
      if (proto === 'http') {
        const auth = proxy.auth ? `Proxy-Authorization: Basic ${Buffer.from(proxy.auth, 'utf8').toString('base64')}\r\n` : '';
        request = `GET http://${host}${pathQ} HTTP/1.1\r\nHost: ${host}\r\n${auth}User-Agent: uhq-checker\r\nConnection: close\r\n\r\n`;
      } else {
        await performHandshake(socket, proxy, `${host}:80`, this.timeoutMs);
        request = `GET ${pathQ} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: uhq-checker\r\nConnection: close\r\n\r\n`;
      }
      socket.write(Buffer.from(request, 'latin1'));
      const resp = await this.collectResponse(socket, this.timeoutMs);
      if (!/^HTTP\/\d\.\d\s+200/.test(resp)) return null;
      const idx = resp.indexOf('\r\n\r\n');
      const body = idx >= 0 ? resp.slice(idx + 4).trim() : '';
      const word = body.split(/\s+/)[0] || '';
      if (host === 'ip-api.com') return /^[A-Z]{2}$/i.test(word) ? word.toUpperCase() : null;
      return word || null;
    } catch {
      return null;
    } finally {
      if (socket) {
        try {
          socket.destroy();
        } catch {
          /* */
        }
      }
    }
  }

  /** Collect a short HTTP response (headers + tiny body) until close/timeout. */
  private collectResponse(socket: Socket, timeoutMs: number): Promise<string> {
    return new Promise((resolve) => {
      let buf = Buffer.alloc(0);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        socket.off('data', onData);
        socket.off('end', finish);
        socket.off('error', finish);
        clearTimeout(t);
        resolve(buf.toString('latin1'));
      };
      const onData = (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        if (buf.length > 8192) finish(); // headers + a 2-byte body — more than enough
      };
      const t = setTimeout(finish, timeoutMs);
      socket.on('data', onData);
      socket.once('end', finish);
      socket.once('error', finish);
      // A preceding SOCKS handshake (readExactly/readUntil) leaves the socket
      // paused — resume explicitly or no data is ever delivered.
      socket.resume();
    });
  }

  /**
   * Batch-commit results. Alive proxies with a known exit country are grouped
   * by country (one updateMany each) so we can write the real country; alive
   * proxies without a country only flip isWorking/lastChecked (country left
   * untouched); dead proxies are marked not working.
   */
  private async commitBatch(batch: CheckResult[]): Promise<void> {
    if (batch.length === 0) return;
    const dead = batch.filter((b) => !b.alive).map((b) => b.id);
    const aliveNoCountry = batch.filter((b) => b.alive && !b.country).map((b) => b.id);
    const byCountry = new Map<string, string[]>();
    void this.notificationService.notifyProxiesDead(batch.filter((b) => !b.alive).map((b) => b.url), 'Liveness health check failed');
    for (const b of batch) {
      if (b.alive && b.country) {
        const arr = byCountry.get(b.country) ?? [];
        arr.push(b.id);
        byCountry.set(b.country, arr);
      }
    }

    try {
      if (dead.length > 0) {
        await this.prisma.withRetry(() =>
          this.prisma.backendProxy.updateMany({
            where: { id: { in: dead } },
            data: { isWorking: false, lastChecked: new Date(), failCount: { increment: 1 } },
          }),
        );
        // Archivage : passé le seuil, plus jamais re-testé/re-scrapé/supprimé auto.
        const maxRetries = this.settings.getNumber('deadProxyMaxRetries');
        await this.prisma.withRetry(() =>
          this.prisma.backendProxy.updateMany({
            where: { id: { in: dead }, failCount: { gte: maxRetries } },
            data: { archived: true },
          }),
        );
      }
      if (aliveNoCountry.length > 0) {
        await this.prisma.withRetry(() =>
          this.prisma.backendProxy.updateMany({
            where: { id: { in: aliveNoCountry } },
            data: { isWorking: true, lastChecked: new Date(), failCount: 0 },
          }),
        );
      }
      for (const [cc, ids] of byCountry) {
        for (let i = 0; i < ids.length; i += 1000) {
          const slice = ids.slice(i, i + 1000);
          await this.prisma.withRetry(() =>
            this.prisma.backendProxy.updateMany({
              where: { id: { in: slice } },
              data: { isWorking: true, lastChecked: new Date(), country: cc, failCount: 0 },
            }),
          );
        }
      }
      await this.updateCounters(batch);
    } catch (e) {
      this.logger.error(`Committer batch failed: ${e}`);
    }
  }

  /**
   * Bulk-write per-proxy `averageLatency`/`successCount`/`failureCount`.
   * These columns are read by `ProxyServerService.getUpstreamProxy()`'s
   * scoring and by the Pool UI's latency column, but nothing in the codebase
   * ever wrote them — every proxy scored identically regardless of real
   * performance. `updateMany` can't express a distinct value per row, so this
   * uses a single `UPDATE ... FROM (VALUES ...)` per chunk instead of one
   * round-trip per proxy.
   */
  private async updateCounters(batch: CheckResult[]): Promise<void> {
    const CHUNK = 1000;
    for (let i = 0; i < batch.length; i += CHUNK) {
      const slice = batch.slice(i, i + CHUNK);
      const values: string[] = [];
      const params: unknown[] = [];
      for (const r of slice) {
        const base = params.length;
        params.push(r.id, r.latencyMs, r.alive);
        values.push(`($${base + 1}, $${base + 2}::float, $${base + 3}::boolean)`);
      }
      const sql = `
        UPDATE "BackendProxy" AS b
        SET "averageLatency" = CASE
              WHEN v.latency_ms IS NOT NULL
              THEN COALESCE(b."averageLatency" * 0.7 + v.latency_ms * 0.3, v.latency_ms)
              ELSE b."averageLatency"
            END,
            "successCount" = b."successCount" + CASE WHEN v.alive THEN 1 ELSE 0 END,
            "failureCount" = b."failureCount" + CASE WHEN v.alive THEN 0 ELSE 1 END
        FROM (VALUES ${values.join(', ')}) AS v(id, latency_ms, alive)
        WHERE b.id = v.id
      `;
      try {
        await this.prisma.withRetry(() => this.prisma.$executeRawUnsafe(sql, ...params));
      } catch (e) {
        this.logger.error(`Counters update failed: ${e}`);
      }
    }
  }

  private async startBackgroundLoop(): Promise<void> {
    this.loopActive = true;
    try {
      while (this.loopEnabled) {
        try {
          await this.runOnce();
        } catch (e) {
          this.logger.error(`Checker cycle error: ${e}`);
        }
        if (!this.loopEnabled) break;
        this.logger.log(`Sleeping ${this.intervalSec}s before next check cycle`);
        await new Promise((r) => setTimeout(r, this.intervalSec * 1000));
      }
    } finally {
      this.loopActive = false;
    }
  }

  getStatus() {
    return {
      running: this.running,
      // `loopEnabled` = état DÉSIRÉ (peut être true avant même que la boucle
      // ait réellement démarré, ex. juste après un boot avec auto-start).
      // `loopActive` = la coroutine tourne RÉELLEMENT (en cycle ou en attente
      // entre deux cycles) — c'est CE champ que l'UI doit utiliser pour
      // décider d'afficher "Démarrer" ou "Arrêter", sinon le bouton "Arrêter"
      // peut s'afficher alors que rien n'a encore démarré.
      loopEnabled: this.loopEnabled,
      loopActive: this.loopActive,
      total: this.totalCount,
      processed: this.processedCount,
      progress: this.totalCount > 0 ? Math.round((this.processedCount / this.totalCount) * 1000) / 10 : 0,
      lastRun: this.lastRunTimestamp,
      lastRunDurationMs: this.lastRunDurationMs,
      lastRunProcessed: this.lastRunProcessed,
    };
  }
}

interface CheckResult {
  id: string;
  url: string;
  alive: boolean;
  country: string | null;
  latencyMs: number | null;
}

/** Extrait "user:pass" d'une URL de proxy, ou null. Tolérant (ne throw jamais). */
function parseProxyAuth(url: string): string | null {
  try {
    const u = new URL(url);
    return u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}` : null;
  } catch {
    return null;
  }
}
