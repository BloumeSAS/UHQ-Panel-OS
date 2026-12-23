// Fonctions pures (seul import : crypto) : testées seules.
import { createHash } from 'node:crypto';

/**
 * Identité d'une configuration VPN, SANS son nom d'affichage : les listes publiques renomment sans cesse les mêmes serveurs
 * (« #🇫🇷 FR 12 ms » puis « #🇫🇷 FR 15 ms »), et chaque nom créait une nouvelle ligne — le stock atteignait des centaines de milliers de copies.
 */
export function vpnIdentity(kind: string, config: string): string {
  if (kind !== 'link') return config;
  const link = config.trim();
  if (/^vmess:\/\//i.test(link)) {
    // vmess : tout est dans le base64, le nom est le champ « ps ».
    try {
      const json = JSON.parse(Buffer.from(link.slice(8).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      delete json.ps;
      return 'vmess://' + JSON.stringify(json, Object.keys(json).sort());
    } catch {
      return link;
    }
  }
  const hash = link.indexOf('#');
  return hash >= 0 ? link.slice(0, hash) : link;
}

/** URL unique d'un VPN dans le pool (dédoublonnage) : identique pour un même serveur, quel que soit son nom. */
export function vpnUrlOf(it: { kind: string; host: string; port: number; config: string }): string {
  const hash = createHash('sha1').update(vpnIdentity(it.kind, it.config)).digest('hex').slice(0, 8);
  return `vpn://${it.kind}/${it.host}:${it.port}/${hash}`;
}
