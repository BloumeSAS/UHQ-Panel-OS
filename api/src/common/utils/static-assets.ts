import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const TYPES: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml' };
const br = promisify(brotliCompress);
const gz = promisify(gzip);

export function pickEncoding(accept: string): 'br' | 'gzip' | null {
  const ok = (name: string) => accept.split(',').some((part) => {
    const [enc, ...params] = part.trim().toLowerCase().split(';');
    return enc.trim() === name && !params.some((p) => /^\s*q=0(\.0*)?\s*$/.test(p));
  });
  return ok('br') ? 'br' : ok('gzip') ? 'gzip' : null;
}

/**
 * Fichiers versionnés du panel (/assets/nom-EMPREINTE.js) : compressés UNE fois (en mémoire, hors du fil principal) et gardés un an par le
 * navigateur, puisque leur nom change à chaque version. Avant : 2 Mo de JavaScript non compressés, revérifiés à chaque visite.
 */
export function compressedAssets(root: string) {
  const cache = new Map<string, Promise<Buffer>>();
  return async (req: any, res: any, next: (e?: unknown) => void) => {
    const m = /^\/assets\/([\w-][\w.-]*\.(js|css|svg))$/.exec(req.path);
    if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
    const encoding = pickEncoding(String(req.headers['accept-encoding'] ?? ''));
    const key = `${encoding ?? 'raw'}:${m[1]}`;
    let job = cache.get(key);
    if (!job) {
      job = readFile(join(root, 'assets', m[1])).then((raw) =>
        encoding === 'br' ? br(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }) : encoding === 'gzip' ? gz(raw) : raw,
      );
      cache.set(key, job);
    }
    let body: Buffer;
    try {
      body = await job;
    } catch {
      cache.delete(key); // fichier absent : jamais gardé en mémoire (noms inventés par un visiteur)
      return next();
    }
    res.setHeader('Content-Type', TYPES[m[2]]);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Vary', 'Accept-Encoding');
    if (encoding) res.setHeader('Content-Encoding', encoding);
    res.setHeader('Content-Length', body.length);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  };
}
