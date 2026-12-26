// Mémoire des configurations déjà essayées et écartées (seuls imports : crypto, fs) : testée seule.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';

const RECORD = 12; // empreinte (float64) + heure d'expiration (uint32)

/**
 * Les listes publiques republient sans fin les mêmes serveurs morts ou en double : supprimés du stock, ils revenaient à la synchronisation
 * suivante et étaient réessayés pour rien. On retient une empreinte de 48 bits par configuration écartée, avec une durée d'oubli
 * (un serveur peut revenir). Bornée : les plus anciennes sont oubliées d'abord.
 */
export class SeenConfigs {
  private readonly map = new Map<number, number>();
  private readonly max: number;
  private dirty = false;

  constructor(max = 500_000) {
    this.max = max;
  }

  private static key(url: string): number {
    return createHash('sha1').update(url).digest().readUIntBE(0, 6);
  }

  get size(): number {
    return this.map.size;
  }

  add(url: string, ttlHours: number, now = Date.now()): void {
    const k = SeenConfigs.key(url);
    this.map.delete(k); // remis en fin de file
    this.map.set(k, Math.ceil(now / 3600_000) + ttlHours);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
    this.dirty = true;
  }

  has(url: string, now = Date.now()): boolean {
    const until = this.map.get(SeenConfigs.key(url));
    return until !== undefined && until * 3600_000 > now;
  }

  async load(file: string, now = Date.now()): Promise<void> {
    const buf = await fs.promises.readFile(file).catch(() => null);
    if (!buf) return;
    for (let i = 0; i + RECORD <= buf.length && this.map.size < this.max; i += RECORD) {
      const until = buf.readUInt32LE(i + 8);
      if (until * 3600_000 > now) this.map.set(buf.readDoubleLE(i), until);
    }
  }

  /** Écrit dans un fichier provisoire puis renommé (jamais de fichier à moitié écrit). */
  async save(file: string, now = Date.now()): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    for (const [k, until] of this.map) if (until * 3600_000 <= now) this.map.delete(k);
    const buf = Buffer.allocUnsafe(this.map.size * RECORD);
    let i = 0;
    for (const [k, until] of this.map) {
      buf.writeDoubleLE(k, i);
      buf.writeUInt32LE(until, i + 8);
      i += RECORD;
    }
    await fs.promises.writeFile(`${file}.part`, buf, { mode: 0o600 });
    await fs.promises.rename(`${file}.part`, file);
  }
}
