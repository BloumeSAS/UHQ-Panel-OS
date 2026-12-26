import { Injectable, Logger } from '@nestjs/common';
import { ProxyAgent, request } from 'undici';
import { SettingsService } from '../../../config/settings.service';
import { buildProxyUrl } from '../../../common/utils/proxy-parse';
import { geoBatchRequest, geoProviderOf, geoRefused, parseGeoBatch, UnknownIps, type GeoProvider } from './geo-providers';

/** Un appel de `resolveBatch` : son service, et si InternetData a déjà refusé (clé, forfait ou quota). */
interface GeoRun {
  provider: GeoProvider;
  apiKey: string;
  refused: boolean;
  dispatcher?: ProxyAgent;
}

/**
 * Port of `app/utils/geo.py::GeoResolver`. Resolves IP → country code in
 * batches of 100 via the `geoProvider` setting's service (ip-api.com by default). Uses a process-level cache + optional
 * MaxMind local DB (TODO: add `geoip-lite` or `maxmind` npm bindings).
 */
@Injectable()
export class GeoResolver {
  private readonly logger = new Logger(GeoResolver.name);
  private readonly cache = new Map<string, string>();
  /** InternetData seulement : chaque IP redemandée y compte pour une requête. */
  private readonly unknown = new UnknownIps(24 * 3600 * 1000);
  private readonly batchSize = 100;
  private readonly maxConcurrency = 50;
  private inflight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly settings: SettingsService) {}

  /** Resolve a list of IPs. Returns a `{ ip: countryCode }` map. */
  async resolveBatch(ips: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const toResolve: string[] = [];
    const apiKey = this.settings.get('internetdataApiKey').trim();
    const run: GeoRun = { provider: geoProviderOf(this.settings.get('geoProvider'), apiKey), apiKey, refused: false };
    for (const ip of ips) {
      const cached = this.cache.get(ip);
      if (cached) {
        out[ip] = cached;
      } else if (run.provider !== 'internetdata' || !this.unknown.has(ip)) {
        toResolve.push(ip);
      }
    }
    if (toResolve.length === 0) return out;

    this.logger.log(`Resolving ${toResolve.length} IPs (concurrency=${this.maxConcurrency})`);
    const proxy = buildProxyUrl(this.settings.get('scraperProxy'));
    if (proxy) {
      try { run.dispatcher = new ProxyAgent(proxy); } catch { /* URL invalide, requête directe */ }
    }

    const batches: string[][] = [];
    for (let i = 0; i < toResolve.length; i += this.batchSize) {
      batches.push(toResolve.slice(i, i + this.batchSize));
    }
    await Promise.all(batches.map((b) => this.resolveWithFallback(b, out, run)));
    return out;
  }

  /** Populate cache externally (used by ScraperManager warm-up). */
  prime(ip: string, country: string): void {
    this.cache.set(ip, country);
  }

  private async acquire(): Promise<void> {
    if (this.inflight < this.maxConcurrency) {
      this.inflight += 1;
      return;
    }
    await new Promise<void>((r) => this.waiters.push(r));
    this.inflight += 1;
  }
  private release(): void {
    this.inflight -= 1;
    const w = this.waiters.shift();
    if (w) w();
  }

  /** Un lot, puis chez ip-api.com les IP qu'InternetData a refusées. */
  private async resolveWithFallback(batch: string[], out: Record<string, string>, run: GeoRun): Promise<void> {
    const left = await this.resolveOne(batch, out, run, run.provider);
    if (left.length > 0) await this.resolveOne(left, out, run, 'ip-api');
  }

  /** Une seule ligne par appel de `resolveBatch`, quel que soit le nombre de lots refusés. */
  private refuse(run: GeoRun, why: string): void {
    if (!run.refused) this.logger.warn(`InternetData refused the lookups (${why}), using ip-api.com for this run`);
    run.refused = true;
  }

  /** Un lot chez un service. Renvoie les IP qu'InternetData a refusées. */
  private async resolveOne(
    batch: string[],
    out: Record<string, string>,
    run: GeoRun,
    provider: GeoProvider,
  ): Promise<string[]> {
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.acquire();
      try {
        // Un autre lot a pu être refusé pendant l'attente : celui-ci le serait aussi.
        if (provider === 'internetdata' && run.refused) return batch;
        const { url, headers, body } = geoBatchRequest(provider, batch, run.apiKey);
        const res = await request(url, {
          method: 'POST',
          headers,
          body,
          dispatcher: run.dispatcher,
          headersTimeout: 30_000,
          bodyTimeout: 30_000,
        });
        if (res.statusCode === 200) {
          const { countries, unknown, refused } = parseGeoBatch(provider, await res.body.json());
          for (const [ip, country] of Object.entries(countries)) {
            this.cache.set(ip, country);
            out[ip] = country;
          }
          for (const ip of unknown) this.unknown.add(ip);
          if (refused.length > 0) this.refuse(run, 'quota used');
          // NB: release happens in `finally` — do NOT release here too, or the
          // semaphore double-decrements and the concurrency cap stops working.
          return refused;
        }
        if (geoRefused(provider, res.statusCode, res.headers['retry-after'])) {
          await res.body.dump();
          this.refuse(run, `HTTP ${res.statusCode}`);
          return batch;
        }
        if (res.statusCode === 429) {
          await new Promise((r) => setTimeout(r, 20_000 * (attempt + 1)));
        } else {
          await new Promise((r) => setTimeout(r, 2_000));
        }
      } catch (e) {
        if (attempt === 2) this.logger.error(`Geo batch failed: ${e}`);
      } finally {
        this.release();
      }
    }
    return [];
  }
}

/**
 * Minimal port of `CountryMapper`. Returns alpha-2 codes; for names we keep
 * the original string (the Python version uses `pycountry` for fuzzy lookup).
 */
export class CountryMapper {
  static toCode(input?: string | null): string {
    if (!input) return 'Unknown';
    const s = input.trim();
    if (s.length === 2) return s.toUpperCase();
    return s; // Caller may add an offline lookup table later.
  }
}
