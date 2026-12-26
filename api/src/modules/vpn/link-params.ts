// Fonctions pures (aucun import) : testées seules.
// Listes publiques : une valeur que sing-box refuse fait échouer TOUT le processus partagé. Corrigée quand le sens est clair, refusée sinon.

const UTLS = new Set(['chrome', 'firefox', 'edge', 'safari', '360', 'qq', 'ios', 'android', 'random', 'randomized']);
const SS_METHODS = new Set([
  'none', 'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'aes-128-ctr', 'aes-192-ctr',
  'aes-256-ctr', 'aes-128-cfb', 'aes-192-cfb', 'aes-256-cfb', 'rc4-md5', 'chacha20-ietf', 'xchacha20',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
]);
const SS_ALIASES: Record<string, string> = { 'chacha20-poly1305': 'chacha20-ietf-poly1305', 'xchacha20-poly1305': 'xchacha20-ietf-poly1305' };

export function ssCipher(method: string, password: string): string {
  const m = method.trim().toLowerCase();
  const name = SS_ALIASES[m] ?? m;
  if (!SS_METHODS.has(name)) throw new Error('méthode de chiffrement inconnue');
  if (name.startsWith('2022-')) {
    // Clé(s) en base64 de taille imposée par la méthode.
    const size = name.includes('128') ? 16 : 32;
    if (!password.split(':').every((k) => /^[A-Za-z0-9+/]+={0,2}$/.test(k) && Buffer.from(k, 'base64').length === size)) throw new Error('clé illisible');
  }
  return name;
}

export function vlessFlow(flow: string | null): string {
  if (!flow || flow === 'none') return '';
  if (flow === 'xtls-rprx-vision' || flow === 'xtls-rprx-vision-udp443') return 'xtls-rprx-vision';
  throw new Error('flux non pris en charge');
}

/** Empreinte TLS imitée : « unsafe » (Xray) = aucune, empreinte inconnue = Chrome ; REALITY en exige toujours une. */
export function utlsFingerprint(fp: string | null, reality: boolean): string | null {
  const f = fp?.toLowerCase();
  if (f && UTLS.has(f)) return f;
  if (reality) return 'chrome';
  return f && f !== 'unsafe' ? 'chrome' : null;
}

export function realityParams(pbk: string | null, sid: string | null): { public_key: string; short_id: string } {
  const publicKey = (pbk ?? '').replace(/=$/, '');
  const shortId = sid ?? '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(publicKey)) throw new Error('clé publique REALITY illisible');
  if (!/^(?:[0-9a-fA-F]{2}){0,8}$/.test(shortId)) throw new Error('identifiant court REALITY illisible');
  return { public_key: publicKey, short_id: shortId };
}

/** « % » isolé dans un chemin : sing-box refuse le chemin. */
export function safePath(path: string | null): string {
  return (path || '/').replace(/%(?![0-9a-fA-F]{2})/g, '%25');
}

export function isTrue(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}

/** WebSocket et HTTPUpgrade ne passent qu'en HTTP/1.1 : un `alpn=h2` recopié tel quel faisait échouer la connexion. */
export function alpnFor(alpn: string | null, transport: string | null): string[] | null {
  const list = (alpn ?? '').split(',').map((a) => a.trim()).filter(Boolean);
  if (list.length === 0) return null;
  const type = transport?.toLowerCase();
  return type === 'ws' || type === 'httpupgrade' ? ['http/1.1'] : list;
}

/** `?ed=2048` dans un chemin WebSocket est un réglage Xray (données anticipées), pas une partie du chemin. */
export function wsPath(path: string): { path: string; max_early_data?: number; early_data_header_name?: string } {
  const cut = path.indexOf('?');
  if (cut < 0) return { path };
  const query = path.slice(cut + 1).split('&');
  const ed = query.find((q) => /^ed=\d{1,5}$/.test(q));
  if (!ed) return { path };
  const rest = query.filter((q) => q !== ed).join('&');
  return { path: (path.slice(0, cut) || '/') + (rest ? `?${rest}` : ''), max_early_data: Number(ed.slice(3)), early_data_header_name: 'Sec-WebSocket-Protocol' };
}
