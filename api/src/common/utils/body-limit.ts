import { json, type Request, type RequestHandler } from 'express';
import { timingSafeEqual } from 'crypto';

/**
 * Taille des corps JSON. Le panel partage son processus avec le moteur proxy : analyser des dizaines de Mo envoyés sans identification
 * l'arrêtait le temps de l'analyse. 1 Mo pour tout le monde ; 25 Mo seulement sur les routes d'import, avec un identifiant valide.
 */
const SMALL_BYTES = 1024 * 1024;

// Les comptes proxy en font partie : leur liste privée d'amonts peut dépasser 1 Mo.
const LARGE_ROUTES =
  /^\/api\/(panel\/(monitoring\/proxies\/import|vpn\/|subusers|users\/bulk|settings|backup\/settings\/import)|v1\/(nodes\/sync|sub-user)|v2\/(pool\/proxies|accounts))/i;

export function largeBodyCandidate(req: Pick<Request, 'path' | 'headers'>): boolean {
  const length = Number(req.headers['content-length'] ?? NaN);
  const plain = !req.headers['content-encoding'] && Number.isFinite(length) && length <= SMALL_BYTES;
  return !plain && LARGE_ROUTES.test(req.path);
}

export interface BodyTrust {
  /** Rôle porté par un jeton de session à la signature valide, sinon null. */
  sessionRole(token: string): string | null;
  masterKey(): string;
  /** Vraie clé API active (multi-clés `uhq_…`). */
  apiKeyValid(key: string): Promise<boolean>;
}

export async function hasValidCredential(req: Pick<Request, 'headers'>, trust: BodyTrust): Promise<boolean> {
  const auth = String(req.headers['authorization'] ?? '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (bearer) {
    const role = trust.sessionRole(bearer);
    if (role === 'ADMIN' || role === 'SUPPORT') return true;
  }
  let key = String(req.headers['x-api-key'] ?? '') || bearer;
  if (!key && auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    key = decoded.slice(decoded.indexOf(':') + 1);
  }
  if (!key) return false;
  const master = Buffer.from(trust.masterKey());
  const given = Buffer.from(key);
  if (master.length && master.length === given.length && timingSafeEqual(master, given)) return true;
  return key.startsWith('uhq_') && key.length >= 12 && trust.apiKeyValid(key);
}

export function jsonBody(trust: BodyTrust): RequestHandler {
  const small = json({ limit: SMALL_BYTES });
  const large = json({ limit: '25mb' });
  return (req, res, next) => {
    if (!largeBodyCandidate(req)) return small(req, res, next);
    // Le corps n'est pas encore lu : le flux attend que la vérification soit terminée.
    hasValidCredential(req, trust).then(
      (ok) => (ok ? large : small)(req, res, next),
      () => small(req, res, next),
    );
  };
}
