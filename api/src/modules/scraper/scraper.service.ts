import { Prisma } from '@prisma/client';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { SettingsService } from '../../config/settings.service';
import { JobCoordinatorService } from '../../common/job-coordinator.service';
import { CountryMapper, GeoResolver } from './geo/geo.service';
import { BaseProxyProvider } from './providers/base.provider';
import { GroqAIProvider } from './providers/groq-ai.provider';
import { DynamicProvider } from './providers/dynamic.provider';
import { ProxyItem, urlOf } from './proxy-item';

/**
 * Orchestrateur de scraping. Par défaut, AUCUN provider codé en dur sauf l'IA
 * (Groq, si une clé est configurée). Toutes les autres sources sont définies
 * dans la table `ScraperSource` (URL + regex), éditables depuis le panel admin.
 * Tourne toutes les `scrapeInterval` secondes, dédoublonne par URL, normalise
 * les pays et bulk-upsert en base.
 */
@Injectable()
export class ScraperService implements OnModuleInit {
  private readonly logger = new Logger(ScraperService.name);
  // Intervalles lus dynamiquement depuis la config DB (fallback env).
  private get scrapeIntervalSec(): number {
    return this.settings.getPositiveNumber('scrapeInterval');
  }
  private get geoIntervalSec(): number {
    return this.settings.getPositiveNumber('geoResolveInterval');
  }
  private running = false;
  // Tor SOCKS ports — these "proxies" exit through a random Tor node, so their
  // country is unpredictable and breaks country filtering. Skip them entirely.
  private readonly torPorts = new Set([9050, 9150]);
  // Suivi en direct (page Scraper) — mis à jour pendant runOnce(), remis à
  // zéro entre les cycles. `loopEnabled` pilote startScrapeLoop() comme
  // CheckerService : stop() empêche seulement le PROCHAIN cycle planifié,
  // le cycle en cours va à son terme (Promise.all sur les sources n'est pas
  // annulable proprement — chaque fetch() n'a pas d'AbortController branché).
  private sourcesTotal = 0;
  private sourcesDone = 0;
  private itemsCollected = 0;
  private lastRunTimestamp: Date | null = null;
  private lastRunDurationMs = 0;
  private lastRunCollected = 0;
  // Faux par défaut — devient vrai uniquement via start() (bouton "Démarrer"
  // ou auto-start au boot), jamais juste par initialisation du champ. Sinon
  // le bouton "Arrêter" s'affichait dès le chargement de la page, avant même
  // que la boucle ait réellement démarré (30 s après le boot du process).
  private loopEnabled = false;
  private loopActive = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly geo: GeoResolver,
    private readonly settings: SettingsService,
    private readonly jobs: JobCoordinatorService,
  ) {}

  /**
   * Construit la liste des providers pour un cycle : provider IA (si clé Groq)
   * + un DynamicProvider par source `ScraperSource` activée. Applique le proxy
   * de sortie configuré (fallback résidentiel).
   */
  onModuleInit(): void {
    // Si désactivé, le scraper reste inerte au boot — cohérent avec
    // `checkerAutoStartEnabled` (CheckerService). Sans ce réglage, la boucle
    // démarrait TOUJOURS 30s après le boot sans aucun moyen de l'empêcher —
    // sur une install fraîche, "Arrêter" s'affichait alors que rien n'avait
    // été démarré manuellement.
    if (this.settings.getBool('scraperAutoStartEnabled')) {
      setTimeout(() => this.start(), 30_000);
    } else {
      this.logger.log('Démarrage automatique du scraper désactivé (Paramètres → Moteur proxy).');
    }
    // La résolution géo en arrière-plan (pays "Unknown") reste indépendante
    // de la boucle de scraping elle-même — utile même scraper à l'arrêt.
    setTimeout(() => this.startGeoLoop(), 60_000);
  }

  // -------------------- Scrape cycle --------------------

  // Nombre d'échecs consécutifs avant auto-désactivation.
  // Valeur volontairement haute : l'adaptive scaling peut déclencher plusieurs cycles/minute.
  private readonly FAIL_THRESHOLD = 10;
  // Certaines listes publiques "gratuites" renvoient des volumes aberrants
  // (vu : ~1 million d'entrées d'une seule source). Sans plafond, le dédoublonnage
  // synchrone ci-dessous peut bloquer l'event loop pendant plusieurs minutes —
  // y compris le serveur proxy live, qui tourne dans le même process Node.
  private readonly MAX_ITEMS_PER_SOURCE = 50_000;

  async runOnce(): Promise<void> {
    if (this.running) {
      this.logger.warn('Scrape already running; skipping.');
      return;
    }
    // Ne jamais tourner en même temps que le checker : les deux peuvent
    // charger/traiter jusqu'à ~150k proxies chacun, et le cumul a déjà causé
    // des crashes process (RAM/CPU) en prod. On attend que le checker se
    // libère plutôt que de risquer le chevauchement.
    const acquired = await this.jobs.acquireExclusive('scraper', ['checker']);
    if (!acquired) return;
    this.running = true;
    const startTime = Date.now();
    this.sourcesTotal = 0;
    this.sourcesDone = 0;
    this.itemsCollected = 0;
    let sourcesOk = 0; // historique des cycles (JobRun) — addon Analyse
    let sourcesFailed = 0;
    try {
      this.logger.log('Starting proxy scraping cycle...');

      const groqKey = this.settings.get('groqApiKey');
      const scraperProxy = this.settings.get('scraperProxy');

      let sources: { id: string; name: string; url: string; protocol: string; pattern: string | null; pool: string | null; failCount: number }[] = [];
      try {
        sources = await this.prisma.scraperSource.findMany({ where: { enabled: true } });
      } catch (e) {
        this.logger.warn(`Impossible de charger les sources de scraping: ${e}`);
      }

      if (!groqKey && sources.length === 0) {
        this.logger.warn('Aucune source de scraping configurée (ajoutez-en dans le panel).');
        return;
      }

      // Dédup INCRÉMENTAL : chaque source est repliée dans cette Map partagée
      // (clé = URL) dès qu'elle a fini de fetch, puis son tableau est relâché.
      // Évite d'accumuler des millions d'items simultanément dans un
      // `allProxies` géant (≈150 sources × jusqu'à 50k) avant de dédupliquer —
      // le pic mémoire tombe à ≈ (une source en vol) + (Map d'uniques) au lieu
      // de la SOMME de toutes les sources. Supprime aussi le `push(...items)`
      // (spread de 50k args, proche de la limite d'arguments V8).
      const dedup = new Map<string, ProxyItem>();
      const counters = { collected: 0, torSkipped: 0, urlSkipped: 0 };
      this.sourcesTotal = sources.length + (groqKey ? 1 : 0);

      // ── GroqAI provider ────────────────────────────────────────────────────
      if (groqKey) {
        const groq = new GroqAIProvider(groqKey);
        if (scraperProxy) groq.proxy = scraperProxy;
        try {
          const items = await groq.fetch();
          this.logger.log(`[GroqAI] → ${items.length} proxies`);
          await this.foldInto(dedup, items, counters);
          sourcesOk += 1;
        } catch (e) {
          sourcesFailed += 1;
          this.logger.warn(`[GroqAI] ERREUR: ${e}`);
        } finally {
          this.sourcesDone += 1;
          this.itemsCollected = counters.collected;
        }
      }

      // ── Dynamic sources (parallel, per-source tracking) ───────────────────
      await Promise.all(sources.map(async (s) => {
        const provider = new DynamicProvider(s.name, s.url, s.protocol, s.pattern, s.pool);
        if (scraperProxy) provider.proxy = scraperProxy;

        let items: ProxyItem[] = [];
        let fetchError: string | null = null;
        try {
          items = await provider.fetch();
        } catch (e) {
          fetchError = String((e as Error).message ?? e).slice(0, 500);
        }

        if (items.length > 0) {
          if (items.length > this.MAX_ITEMS_PER_SOURCE) {
            this.logger.warn(
              `[${s.name}] ${items.length} proxies → échantillon aléatoire de ${this.MAX_ITEMS_PER_SOURCE} ` +
                `(liste anormalement énorme — un échantillon différent sera pris à chaque cycle pour finir par tout couvrir)`,
            );
            items = sampleRandom(items, this.MAX_ITEMS_PER_SOURCE);
          }
          this.logger.log(`[${s.name}] → ${items.length} proxies`);
          await this.foldInto(dedup, items, counters);
          await this.prisma.scraperSource.update({
            where: { id: s.id },
            data: { failCount: 0, lastError: null, lastSuccess: new Date() },
          }).catch(() => undefined);
          sourcesOk += 1;
        } else {
          sourcesFailed += 1;
          const msg = fetchError ?? '0 proxies trouvés';
          const newFail = (s.failCount ?? 0) + 1;
          this.logger.warn(`[${s.name}] ÉCHEC: ${msg.slice(0, 120)} (${newFail}/${this.FAIL_THRESHOLD})`);
          const updates: Record<string, unknown> = { failCount: newFail, lastError: msg };
          if (newFail >= this.FAIL_THRESHOLD) {
            updates.enabled = false;
            this.logger.warn(`[${s.name}] Désactivée automatiquement (${this.FAIL_THRESHOLD} échecs consécutifs)`);
          }
          await this.prisma.scraperSource.update({ where: { id: s.id }, data: updates }).catch(() => undefined);
        }
        this.sourcesDone += 1;
        this.itemsCollected = counters.collected;
      }));

      // ── Upsert ─────────────────────────────────────────────────────────────
      // La dédup a déjà été faite incrémentalement (cf. `foldInto`) au fil des
      // sources, sans jamais matérialiser un tableau global de plusieurs
      // millions d'items.
      if (counters.torSkipped > 0) this.logger.log(`Skipped ${counters.torSkipped} Tor-port proxies`);
      if (counters.urlSkipped > 0) this.logger.warn(`Skipped ${counters.urlSkipped} proxies with oversized URL (auth trop long — données corrompues ?)`);

      const merged = [...dedup.values()];
      // Normalisation pays sur les UNIQUES seulement (moins de travail que de
      // mapper chaque doublon comme avant).
      for (const p of merged) {
        if (p.country) p.country = CountryMapper.toCode(p.country);
      }
      const dupes = counters.collected - counters.torSkipped - merged.length;
      this.logger.log(`Collecté ${merged.length} proxies uniques${dupes > 0 ? ` (${dupes} doublons ignorés)` : ''}`);

      await this.bulkUpsert(merged);
      this.backgroundGeo().catch((e) => this.logger.error(`Background geo failed: ${e}`));
      this.lastRunTimestamp = new Date();
      this.lastRunDurationMs = Date.now() - startTime;
      this.lastRunCollected = merged.length;
      this.prisma.jobRun
        .create({
          data: {
            kind: 'scraper',
            startedAt: new Date(startTime),
            durationMs: this.lastRunDurationMs,
            processed: merged.length,
            ok: sourcesOk,
            failed: sourcesFailed,
            extra: { collected: counters.collected, duplicates: dupes, sources: this.sourcesTotal },
          },
        })
        .catch((e) => this.logger.debug(`JobRun(scraper) non enregistré : ${e}`));
    } finally {
      this.running = false;
      this.jobs.release('scraper');
    }
  }

  /** Démarre la boucle automatique (no-op si déjà active). */
  start(): void {
    if (this.loopActive) return;
    this.loopEnabled = true;
    this.startScrapeLoop();
  }

  /** Arrête la boucle automatique — le cycle en cours va à son terme, aucun autre n'est planifié après. */
  stop(): void {
    this.loopEnabled = false;
  }

  getStatus() {
    return {
      running: this.running,
      loopEnabled: this.loopEnabled,
      loopActive: this.loopActive,
      sourcesTotal: this.sourcesTotal,
      sourcesDone: this.sourcesDone,
      itemsCollected: this.itemsCollected,
      lastRun: this.lastRunTimestamp,
      lastRunDurationMs: this.lastRunDurationMs,
      lastRunCollected: this.lastRunCollected,
    };
  }

  /**
   * Replie une liste d'items dans la Map de dédup partagée (clé = URL), en
   * appliquant les filtres Tor-port et URL trop longue (index btree ~2700 o).
   * Rend la main à l'event loop tous les `YIELD_EVERY` items pour ne jamais
   * geler le process (le serveur proxy live tourne dans le même process).
   *
   * Sûr en parallèle (appelé depuis plusieurs sources via `Promise.all`) : Node
   * est mono-thread et `Map.set` + les incréments de compteurs sont synchrones,
   * donc aucune section critique n'est jamais coupée par un `await`.
   */
  private async foldInto(
    dedup: Map<string, ProxyItem>,
    items: ProxyItem[],
    counters: { collected: number; torSkipped: number; urlSkipped: number },
  ): Promise<void> {
    const YIELD_EVERY = 50_000;
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      counters.collected++;
      if (this.torPorts.has(Number(p.port))) { counters.torSkipped++; continue; }
      const url = urlOf(p);
      if (url.length > 500) { counters.urlSkipped++; continue; }
      if (!dedup.has(url)) dedup.set(url, p);
      if (i > 0 && i % YIELD_EVERY === 0) await new Promise((r) => setImmediate(r));
    }
  }

  private async bulkUpsert(items: ProxyItem[]): Promise<void> {
    if (items.length === 0) return;
    const skipDead = this.settings.getBool('skipDeadProxies');
    const maxRetries = this.settings.getNumber('deadProxyMaxRetries');
    const deadSkipClause = skipDead
      ? `WHEN "BackendProxy"."isWorking" = FALSE AND "BackendProxy"."failCount" >= ${maxRetries} THEN FALSE`
      : '';
    const CHUNK = 1000;
    for (let i = 0; i < items.length; i += CHUNK) {
      const slice = items.slice(i, i + CHUNK);
      try {
        await this.prisma.withRetry(async () => {
          const values: string[] = [];
          const params: any[] = [];
          for (const p of slice) {
            const id = randomUUID();
            const base = params.length;
            params.push(
              id,
              urlOf(p),
              p.protocol,
              p.ip,
              p.port,
              p.country || 'Unknown',
              p.provider || 'Scraper',
              true,
              0,
              p.pool ?? null,
            );
            const ph = Array.from({ length: 10 }, (_, k) => `$${base + k + 1}`);
            values.push(
              `(${ph[0]}, ${ph[1]}, ${ph[2]}, ${ph[3]}, ${ph[4]}, ${ph[5]}, ${ph[6]}, ${ph[7]}, CURRENT_TIMESTAMP, ${ph[8]}, ${ph[9]})`,
            );
          }
          const sql = `
            INSERT INTO "BackendProxy" (id, url, protocol, ip, port, country, provider, "isWorking", "lastChecked", "failCount", pool)
            VALUES ${values.join(', ')}
            ON CONFLICT (url) DO UPDATE SET
              "lastChecked" = "BackendProxy"."lastChecked",
              "isWorking"   = CASE WHEN "BackendProxy"."isBlacklisted" = TRUE THEN FALSE
                                   ${deadSkipClause}
                                   ELSE EXCLUDED."isWorking" END,
              "country"     = COALESCE(NULLIF(EXCLUDED."country", 'Unknown'), "BackendProxy"."country"),
              pool          = EXCLUDED.pool
            WHERE "BackendProxy"."archived" = FALSE
          `;
          await this.prisma.$executeRawUnsafe(sql, ...params);
        });
        await new Promise((r) => setTimeout(r, 200));
      } catch (e) {
        this.logger.error(`Bulk upsert chunk failed: ${e}`);
      }
    }
  }

  private async backgroundGeo(): Promise<void> {
    // Les VPN en sont exclus : leur pays est celui de la SORTIE du tunnel, lu à la connexion.
    const missing = await this.prisma.backendProxy.findMany({
      where: { country: 'Unknown', vpnKind: null },
      select: { ip: true },
      take: 50_000,
    });
    if (missing.length === 0) return;
    this.logger.log(`Background geo: resolving ${missing.length} IPs`);
    const map = await this.geo.resolveBatch(missing.map((p) => p.ip));
    const found = Object.entries(map);
    // Une lecture de la table par lot de 2 000 adresses (`ip` n'est pas indexée : avant, une par pays ET par lot).
    for (let i = 0; i < found.length; i += 2000) {
      const values = Prisma.join(found.slice(i, i + 2000).map(([ip, cc]) => Prisma.sql`(${ip}::text, ${cc}::text)`));
      await this.prisma.$executeRaw`
        UPDATE "BackendProxy" AS b SET country = v.cc FROM (VALUES ${values}) AS v(ip, cc) WHERE b.ip = v.ip AND b.country = 'Unknown'`;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  // -------------------- Loops --------------------

  private async startScrapeLoop(): Promise<void> {
    this.loopActive = true;
    try {
      while (this.loopEnabled) {
        try {
          await this.runOnce();
          if (!this.loopEnabled) break;
          // Adaptive scaling: every minute, check if working pool < seuil configuré -> rescrape
          let accumulated = 0;
          while (accumulated < this.scrapeIntervalSec && this.loopEnabled) {
            await new Promise((r) => setTimeout(r, 60_000));
            accumulated += 60;
            const minPoolSize = this.settings.getPositiveNumber('scraperMinPoolSize');
            const working = await this.prisma.backendProxy.count({ where: { isWorking: true } });
            if (working < minPoolSize) {
              this.logger.warn(`Adaptive scaling: pool=${working}<${minPoolSize}, triggering early rescrape`);
              await this.runOnce();
              accumulated = 0;
            }
          }
        } catch (e) {
          this.logger.error(`Scraper loop error: ${e}`);
          await new Promise((r) => setTimeout(r, 60_000));
        }
      }
    } finally {
      this.loopActive = false;
    }
  }

  private async startGeoLoop(): Promise<void> {
    while (true) {
      try {
        await this.backgroundGeo();
      } catch (e) {
        this.logger.error(`Geo loop error: ${e}`);
      }
      await new Promise((r) => setTimeout(r, this.geoIntervalSec * 1000));
    }
  }
}

/**
 * Échantillon aléatoire de `k` éléments sans remise (partial Fisher-Yates,
 * O(k) swaps — pas besoin de mélanger tout le tableau pour n'en garder qu'une
 * fraction). Mute `arr` en place. Un échantillon différent à chaque appel
 * permet de finir par couvrir une liste source énorme sur plusieurs cycles,
 * plutôt que de retomber sur le même préfixe à chaque fois.
 */
function sampleRandom<T>(arr: T[], k: number): T[] {
  const n = arr.length;
  const take = Math.min(k, n);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(Math.random() * (n - i));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, take);
}
