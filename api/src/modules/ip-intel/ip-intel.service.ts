import { Injectable, Logger } from '@nestjs/common';
import * as path from 'path';
import { IpIntel, IpIntelDb, updateSources } from './ip-intel.core';

/**
 * Type d'IP (résidentiel / datacenter / mobile) d'après les bases de `DATA_DIR/ip-intel`.
 * Rien n'est chargé ni téléchargé tant que personne n'appelle `lookup()` ou `refresh()`.
 */
@Injectable()
export class IpIntelService {
  private readonly logger = new Logger(IpIntelService.name);
  private readonly dir = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'ip-intel');
  private db: Promise<IpIntelDb> | null = null;
  private refreshing: ReturnType<typeof updateSources> | null = null;

  async lookup(ip: string): Promise<IpIntel> {
    return (await (this.db ??= IpIntelDb.load(this.dir))).lookup(ip);
  }

  /** Télécharge les bases périmées puis recharge. Un seul passage à la fois. */
  refresh(force = false) {
    return (this.refreshing ??= this.run(force).finally(() => {
      this.refreshing = null;
    }));
  }

  private async run(force: boolean) {
    const results = await updateSources(this.dir, { force });
    for (const r of results) if (!r.ok) this.logger.warn(`Base ${r.id} : ${r.error}`);
    if (results.some((r) => r.ok)) {
      const next = await IpIntelDb.load(this.dir); // l'ancienne base répond pendant le rechargement
      this.db = Promise.resolve(next);
    }
    return results;
  }
}
