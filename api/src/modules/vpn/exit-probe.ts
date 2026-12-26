// Lecture des réponses « quelle est mon IP de sortie ? » (fonctions pures, testées seules).
import * as net from 'node:net';

export interface ExitInfo {
  country: string;
  ip: string;
}

/** Service interrogé à travers le tunnel, en HTTP clair. */
export interface ExitService {
  host: string;
  path: string;
  read(body: string): { cc?: string; ip?: string };
}

/**
 * ip-api.com limite à 45 requêtes par minute et par IP : l'IP de sortie d'un VPN public est partagée par des centaines de personnes, le
 * quota y est souvent épuisé et un tunnel qui marche passait pour mort. Cloudflare sert de second avis.
 */
export const EXIT_SERVICES: ExitService[] = [
  {
    host: 'ip-api.com',
    path: '/line?fields=countryCode,query',
    read: (body) => {
      const [cc, ip] = body.trim().split(/\r?\n/);
      return { cc, ip };
    },
  },
  {
    host: 'www.cloudflare.com',
    path: '/cdn-cgi/trace',
    read: (body) => {
      const field = (name: string) => body.split(/\r?\n/).find((l) => l.startsWith(`${name}=`))?.slice(name.length + 1);
      return { cc: field('loc'), ip: field('ip') };
    },
  },
];

/** Vraie IP + code pays, sinon `null` (page HTML d'un serveur qui intercepte le trafic, quota atteint, portail…). */
export function parseExit(service: ExitService, response: string): ExitInfo | null {
  const cut = response.indexOf('\r\n\r\n');
  if (cut < 0 || !/^HTTP\/1\.[01] 200\b/.test(response)) return null;
  const { cc, ip } = service.read(response.slice(cut + 4));
  const addr = (ip ?? '').trim();
  const country = (cc ?? '').trim().toUpperCase();
  return net.isIP(addr) && /^[A-Z]{2}$/.test(country) ? { country, ip: addr } : null;
}

/** Réponse complète ? (`Connection: close` : sinon on attend la fermeture.) */
export function responseComplete(response: string): boolean {
  const cut = response.indexOf('\r\n\r\n');
  if (cut < 0) return false;
  const length = /\r\ncontent-length:[ \t]*(\d+)/i.exec(response.slice(0, cut));
  return !!length && Buffer.byteLength(response) - Buffer.byteLength(response.slice(0, cut + 4)) >= Number(length[1]);
}

/** Tunnels à remplacer à cette rotation : aucun tant qu'il reste des places libres (les VPN en attente les prennent directement). */
export function rotationCount(up: number, max: number, percent: number): number {
  if (max <= 0 || up < max * 0.95) return 0;
  return Math.ceil((up * percent) / 100);
}
