import { replaceTags } from '../../common/utils/safe-text';
import { alpnFor, isTrue, realityParams, safePath, ssCipher, utlsFingerprint, vlessFlow, wsPath } from './link-params';
/**
 * Détection et conversion des configurations VPN :
 *  - OpenVPN (.ovpn)          → tunnel noyau géré par OpenVPN ;
 *  - WireGuard (.conf)        → sing-box (endpoint wireguard, userspace) ;
 *  - liens vless:// vmess:// trojan:// ss:// hy2:// hysteria2:// → sing-box (outbound correspondant).
 * Tout vient de sources non fiables (listes publiques) : on ne conserve que ce dont on a besoin et on retire les directives OpenVPN qui
 * exécuteraient des commandes.
 */
export type VpnKind = 'openvpn' | 'wireguard' | 'link';

export interface ParsedVpn {
  kind: VpnKind;
  config: string;
  /** Serveur distant (pour l'affichage / dédoublonnage). */
  host: string;
  port: number;
  name?: string;
}

/**
 * LISTE BLANCHE des directives OpenVPN acceptées. Les configurations viennent de listes publiques non fiables et OpenVPN est ensuite lancé
 * avec des privilèges élevés : tout ce qui n'est pas explicitement connu et inoffensif est supprimé (exécution de commandes, plugins, inclusion
 * ou lecture de fichiers locaux, scripts, gestion à distance…). Les directives qui référencent un fichier (ca/cert/key/tls-auth/auth-user-pass
 * avec chemin) sont aussi retirées : seuls les blocs en ligne <ca>, <cert>, <key>, <tls-auth>, <tls-crypt>, <tls-crypt-v2> sont conservés.
 */
const OVPN_ALLOWED = new Set([
  'client', 'tls-client', 'pull', 'proto', 'remote', 'port', 'rport', 'nobind', 'persist-key', 'resolv-retry', 'cipher', 'data-ciphers',
  'data-ciphers-fallback', 'ncp-ciphers', 'auth', 'verb', 'mute', 'key-direction', 'remote-cert-tls', 'remote-cert-ku', 'remote-cert-eku',
  'ns-cert-type', 'verify-x509-name', 'comp-lzo', 'compress', 'keepalive', 'ping', 'ping-restart', 'ping-exit', 'tls-cipher', 'tls-ciphersuites',
  'tls-version-min', 'tls-version-max', 'tls-cert-profile', 'reneg-sec', 'tun-mtu', 'link-mtu', 'mssfix', 'fragment', 'sndbuf', 'rcvbuf', 'float',
  'explicit-exit-notify', 'remote-random', 'connect-retry', 'connect-retry-max', 'connect-timeout', 'server-poll-timeout', 'single-session',
  'allow-compression', 'auth-retry', 'multihome', 'key-method', 'tran-window', 'hand-window', 'replay-window', 'engine-none',
]);
const OVPN_BLOCKS = new Set(['ca', 'cert', 'key', 'tls-auth', 'tls-crypt', 'tls-crypt-v2']);
const OVPN_SAFE_ARG = /^[A-Za-z0-9_.:,+\/=@-]*$/;

/** Nettoie un .ovpn (liste blanche). Lève une erreur si un bloc en ligne est mal fermé ou non autorisé. */
export function sanitizeOvpn(text: string): string {
  const out: string[] = [];
  let inBlock: string | null = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (inBlock) {
      if (new RegExp(`^</${inBlock}>$`, 'i').test(line)) {
        out.push(line);
        inBlock = null;
      } else if (/^<\/?[a-z]/i.test(line)) {
        throw new Error('bloc OpenVPN invalide');
      } else {
        out.push(line); // contenu PEM / clé
      }
      continue;
    }
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const open = /^<([a-z0-9-]+)>$/i.exec(line);
    if (open) {
      const tag = open[1].toLowerCase();
      if (!OVPN_BLOCKS.has(tag)) {
        // Bloc inconnu (ex. <connection>, <extra-certs>) : on refuse tout le fichier plutôt que de deviner.
        throw new Error(`bloc OpenVPN non autorisé : <${tag}>`);
      }
      inBlock = tag;
      out.push(`<${tag}>`);
      continue;
    }
    // « --option » autorisé dans un fichier : on normalise ; guillemets / échappements : directive ignorée.
    const norm = line.replace(/^--/, '');
    if (/["'\\`$;|&<>]/.test(norm)) continue;
    const parts = norm.split(/\s+/);
    const name = parts[0].toLowerCase();
    if (!OVPN_ALLOWED.has(name)) continue;
    if (!parts.slice(1).every((a) => OVPN_SAFE_ARG.test(a))) continue;
    out.push([name, ...parts.slice(1)].join(' '));
  }
  if (inBlock) throw new Error('bloc OpenVPN non fermé');
  return out.join('\n').trim() + '\n';
}

// En début de ligne (drapeau m), jamais `\s*` : il avale les lignes suivantes, et un texte piégé (lignes vides) coûtait un temps
// quadratique qui figeait le panel ET le moteur proxy. Seuls les blancs d'une même ligne : `[ \t\u00a0\ufeff]`.
function ovpnRemote(text: string): { host: string; port: number } {
  // Hôte = tout sauf les séparateurs ci-contre (classes disjointes : l'analyseur CodeQL lit `\S` comme pouvant contenir \u00a0).
  const m = /^[ \t\u00a0\ufeff]*remote[ \t\u00a0]+([^ \t\u00a0\r\n]+)(?:[ \t\u00a0]+(\d+))?/im.exec(text);
  const port = /^[ \t\u00a0\ufeff]*port[ \t\u00a0]+(\d+)/im.exec(text);
  return { host: m?.[1] ?? '', port: Number(m?.[2] ?? port?.[1] ?? 1194) };
}

function parseWireGuard(text: string): ParsedVpn | null {
  if (!/\[Interface\]/i.test(text) || !/\[Peer\]/i.test(text)) return null;
  const ep = (/^[ \t\u00a0\ufeff]*Endpoint[ \t\u00a0]*=(.*)$/im.exec(text)?.[1] ?? '').trim();
  const i = ep.lastIndexOf(':');
  return { kind: 'wireguard', config: text.trim() + '\n', host: i > 0 ? ep.slice(0, i).replace(/^\[|\]$/g, '') : ep, port: i > 0 ? Number(ep.slice(i + 1)) : 51820 };
}

function b64decode(s: string): string {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

/** Hôte + port exploitables (rejette NaN, 0, hôtes mangés par du Markdown/HTML…) : sinon Prisma refuse TOUT l'import. */
export function validEndpoint(host: string, port: number): boolean {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const h = (host || '').replace(/^\[|\]$/g, '');
  return h.length > 0 && h.length <= 253 && /^[A-Za-z0-9._:-]+$/.test(h);
}

function parseLink(line: string): ParsedVpn | null {
  const r = parseLinkRaw(line);
  return r && validEndpoint(r.host, r.port) ? r : null;
}

function parseLinkRaw(line: string): ParsedVpn | null {
  const l = line.trim().replace(/&amp;/g, '&'); // liens recopiés d'une page HTML : sans cela, tous leurs réglages étaient ignorés
  const scheme = /^([a-z0-9]+):\/\//i.exec(l)?.[1]?.toLowerCase();
  if (!scheme || !['vless', 'vmess', 'trojan', 'ss', 'hy2', 'hysteria2', 'tuic', 'ssh'].includes(scheme)) return null;
  try {
    if (scheme === 'vmess') {
      const j = JSON.parse(b64decode(l.slice(8)));
      return { kind: 'link', config: l, host: String(j.add ?? ''), port: Number(j.port ?? 443), name: j.ps };
    }
    if (scheme === 'ss') {
      const u = ssUrl(l);
      return u ? { kind: 'link', config: l, host: u.host, port: u.port, name: u.name } : null;
    }
    const u = new URL(l);
    return { kind: 'link', config: l, host: u.hostname, port: Number(u.port || 443), name: decodeURIComponent(u.hash.replace(/^#/, '')) || undefined };
  } catch {
    return null;
  }
}

function ssUrl(l: string): { method: string; password: string; host: string; port: number; name?: string } | null {
  const noScheme = l.slice(5);
  const hashIdx = noScheme.indexOf('#');
  const name = hashIdx >= 0 ? decodeURIComponent(noScheme.slice(hashIdx + 1)) : undefined;
  const path = (hashIdx >= 0 ? noScheme.slice(0, hashIdx) : noScheme).split('?')[0];
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end--; // pas de /\/+$/ : quadratique sur une longue suite de « / »
  const main = path.slice(0, end);
  let creds: string;
  let hostPort: string;
  if (main.includes('@')) {
    const at = main.lastIndexOf('@');
    creds = main.slice(0, at);
    hostPort = main.slice(at + 1);
    if (!creds.includes(':')) creds = b64decode(creds);
  } else {
    const dec = b64decode(main);
    const at = dec.lastIndexOf('@');
    if (at < 0) return null;
    creds = dec.slice(0, at);
    hostPort = dec.slice(at + 1);
  }
  const c = creds.indexOf(':');
  const p = hostPort.lastIndexOf(':');
  if (c < 0 || p < 0) return null;
  return { method: creds.slice(0, c), password: creds.slice(c + 1), host: hostPort.slice(0, p).replace(/^\[|\]$/g, ''), port: Number(hostPort.slice(p + 1)), name };
}

/** Découpe un texte collé (plusieurs liens, un ou plusieurs fichiers) en configurations reconnues. */
export function parseVpnText(text: string): ParsedVpn[] {
  const out: ParsedVpn[] = [];
  const t = text.replace(/\r/g, '');
  // Blocs OpenVPN : de « client » / première directive jusqu'au prochain </ca>… difficile à couper : on accepte UN .ovpn par appel.
  if (/^[ \t\u00a0\ufeff]*remote[ \t\u00a0]+\S/im.test(t) && /<ca>|^[ \t\u00a0\ufeff]*ca[ \t\u00a0]+/im.test(t)) {
    try {
      const clean = sanitizeOvpn(t);
      const r = ovpnRemote(clean);
      if (validEndpoint(r.host, r.port)) out.push({ kind: 'openvpn', config: clean, host: r.host, port: r.port });
    } catch {
      /* configuration refusée : rien n'est importé */
    }
    return out;
  }
  if (/\[Interface\]/i.test(t)) {
    const wg = parseWireGuard(t);
    if (wg) out.push(wg);
    return out;
  }
  for (const line of t.split('\n')) {
    const p = parseLink(line);
    if (p && p.host) out.push(p);
  }
  return out;
}

/**
 * Import manuel : le texte collé, puis chaque fichier choisi lu SÉPARÉMENT. `parseVpnText` ne rend qu'UN .ovpn / .conf par texte :
 * concaténer les fichiers n'en importait qu'un et perdait les liens des autres. `unreadable` = rangs des fichiers sans configuration.
 */
export function parseVpnInputs(text: string, files: string[]): { parsed: ParsedVpn[]; unreadable: number[] } {
  const parsed = parseVpnText(text);
  const unreadable: number[] = [];
  files.forEach((file, i) => {
    const found = parseVpnText(file);
    if (!found.length) unreadable.push(i);
    for (const p of found) parsed.push(p); // pas de push(...found) : une grosse liste dépasserait la pile
  });
  return { parsed, unreadable };
}

export function ovpnEndpoint(config: string): { host: string; port: number } {
  return ovpnRemote(config);
}

// ───────────────────────────── sing-box ─────────────────────────────

function tlsFrom(params: URLSearchParams, defaults: { enabled: boolean; server?: string }): Record<string, unknown> | undefined {
  // `||` et non `??` : les listes publiques laissent des champs vides (`security=&sni=`), à lire comme absents.
  const security = params.get('security')?.toLowerCase() || (defaults.enabled ? 'tls' : 'none');
  if (security === 'none') return undefined;
  const tls: Record<string, any> = { enabled: true };
  const sni = params.get('sni') || params.get('peer') || params.get('host') || defaults.server;
  if (sni) tls.server_name = sni;
  if (['allowInsecure', 'insecure', 'allow_insecure', 'skip-cert-verify'].some((k) => isTrue(params.get(k)))) tls.insecure = true;
  const alpn = alpnFor(params.get('alpn'), params.get('type'));
  if (alpn) tls.alpn = alpn;
  const fingerprint = utlsFingerprint(params.get('fp'), security === 'reality');
  if (fingerprint) tls.utls = { enabled: true, fingerprint };
  if (security === 'reality') tls.reality = { enabled: true, ...realityParams(params.get('pbk'), params.get('sid')) };
  return tls;
}

function transportFrom(params: URLSearchParams): Record<string, unknown> | undefined {
  const type = params.get('type')?.toLowerCase() || 'tcp';
  // Transports propres à Xray, absents de sing-box : passés pour du TCP simple, ils échouaient toujours, après trois essais.
  if (['xhttp', 'splithttp', 'kcp', 'mkcp', 'quic'].includes(type)) throw new Error(`transport ${type} non pris en charge`);
  const path = safePath(params.get('path'));
  if (type === 'ws') {
    const host = params.get('host');
    return { type: 'ws', ...wsPath(path), ...(host ? { headers: { Host: host } } : {}) };
  }
  if (type === 'grpc') return { type: 'grpc', service_name: params.get('serviceName') || params.get('path') || '' };
  if (type === 'httpupgrade') return { type: 'httpupgrade', path: wsPath(path).path, host: params.get('host') || undefined };
  // TCP déguisé en HTTP (`headerType=http`) : même transport « http » côté sing-box.
  if (type === 'http' || type === 'h2' || params.get('headerType') === 'http') {
    const hosts = (params.get('host') ?? '').split(',').map((h) => h.trim()).filter(Boolean);
    return { type: 'http', path: path.split(',')[0], ...(type === 'http' || type === 'h2' ? {} : { method: 'GET' }), ...(hosts.length ? { host: hosts } : {}) };
  }
  return undefined;
}

/** Sortie sing-box d'un lien (hors WireGuard). */
function linkOutbound(link: string): Record<string, unknown> {
  const scheme = /^([a-z0-9]+):\/\//i.exec(link)![1].toLowerCase();
  if (scheme === 'vmess') {
    const j = JSON.parse(b64decode(link.slice(8)));
    const p = new URLSearchParams();
    if (j.tls === 'tls') p.set('security', 'tls');
    if (j.sni) p.set('sni', j.sni);
    if (j.host) p.set('host', j.host);
    if (j.path) p.set('path', j.path);
    if (j.net) p.set('type', j.net);
    if (j.fp) p.set('fp', j.fp);
    if (j.alpn) p.set('alpn', String(j.alpn));
    if (j.type === 'http') p.set('headerType', 'http');
    if (isTrue(j.allowInsecure ?? j.insecure ?? j['skip-cert-verify']) || j.verify_cert === false) p.set('insecure', '1');
    return {
      type: 'vmess', tag: 'proxy', server: j.add, server_port: Number(j.port), uuid: j.id, security: j.scy || 'auto', alter_id: Number(j.aid || 0),
      ...(tlsFrom(p, { enabled: false, server: j.add }) ? { tls: tlsFrom(p, { enabled: false, server: j.add }) } : {}),
      ...(transportFrom(p) ? { transport: transportFrom(p) } : {}),
    };
  }
  if (scheme === 'ss') {
    const u = ssUrl(link)!;
    return { type: 'shadowsocks', tag: 'proxy', server: u.host, server_port: u.port, method: ssCipher(u.method, u.password), password: u.password };
  }
  const u = new URL(link);
  const params = u.searchParams;
  const base = { tag: 'proxy', server: u.hostname, server_port: Number(u.port || 443) };
  if (scheme === 'vless') {
    const tls = tlsFrom(params, { enabled: false, server: u.hostname });
    const tr = transportFrom(params);
    const flow = vlessFlow(params.get('flow'));
    return { type: 'vless', ...base, uuid: decodeURIComponent(u.username), ...(flow ? { flow } : {}), ...(tls ? { tls } : {}), ...(tr ? { transport: tr } : {}) };
  }
  if (scheme === 'trojan') {
    const tls = tlsFrom(params, { enabled: true, server: u.hostname });
    const tr = transportFrom(params);
    return { type: 'trojan', ...base, password: decodeURIComponent(u.username), ...(tls ? { tls } : {}), ...(tr ? { transport: tr } : {}) };
  }
  if (scheme === 'ssh') {
    return { type: 'ssh', ...base, server_port: Number(u.port || 22), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  }
  if (scheme === 'tuic') {
    const tls = tlsFrom(params, { enabled: true, server: u.hostname }) ?? { enabled: true, server_name: u.hostname };
    return {
      type: 'tuic', ...base, uuid: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      congestion_control: params.get('congestion_control') ?? params.get('congestion-control') ?? 'bbr', udp_relay_mode: params.get('udp_relay_mode') ?? 'native', tls,
    };
  }
  // hy2 / hysteria2
  const tls = tlsFrom(params, { enabled: true, server: u.hostname }) ?? { enabled: true, server_name: u.hostname };
  return { type: 'hysteria2', ...base, password: decodeURIComponent(u.username || u.password), tls };
}

function wireGuardEndpoint(conf: string): Record<string, unknown> {
  const section = (name: string): Record<string, string> => {
    const m = new RegExp(`\\[${name}\\]([\\s\\S]*?)(?=\\n\\[|$)`, 'i').exec(conf);
    const o: Record<string, string> = {};
    for (const line of (m?.[1] ?? '').split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) o[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    return o;
  };
  const itf = section('Interface');
  const peer = section('Peer');
  const ep = peer.endpoint ?? '';
  const i = ep.lastIndexOf(':');
  return {
    type: 'wireguard',
    tag: 'proxy',
    address: (itf.address ?? '10.0.0.2/32').split(',').map((s) => s.trim()),
    private_key: itf.privatekey,
    mtu: itf.mtu ? Number(itf.mtu) : 1280,
    peers: [
      {
        address: ep.slice(0, i).replace(/^\[|\]$/g, ''),
        port: Number(ep.slice(i + 1)),
        public_key: peer.publickey,
        ...(peer.presharedkey ? { pre_shared_key: peer.presharedkey } : {}),
        allowed_ips: (peer.allowedips ?? '0.0.0.0/0, ::/0').split(',').map((s) => s.trim()),
        ...(peer.persistentkeepalive ? { persistent_keepalive_interval: Number(peer.persistentkeepalive) } : {}),
      },
    ],
  };
}

/** Configuration sing-box complète : entrée SOCKS5 locale → sortie VPN. */
export function singBoxConfig(kind: VpnKind, config: string, port: number): Record<string, unknown> {
  const proxy = kind === 'wireguard' ? wireGuardEndpoint(config) : linkOutbound(config.trim());
  return {
    log: { level: 'warn' },
    dns: { servers: [{ type: 'local', tag: 'local' }] },
    inbounds: [{ type: 'socks', tag: 'in', listen: '127.0.0.1', listen_port: port }],
    ...(kind === 'wireguard' ? { endpoints: [proxy] } : { outbounds: [proxy] }),
    route: { final: 'proxy', default_domain_resolver: 'local' },
  };
}


export interface ShardItem {
  id: string;
  kind: VpnKind;
  config: string;
  port: number;
}

/**
 * UN seul processus sing-box pour plusieurs tunnels : une entrée SOCKS5 locale par VPN (tag `in<i>`), reliée par une règle de routage à
 * SA sortie (tag `out<i>`). Un processus Go coûte ~25 Mo au repos ; 500 processus saturaient la mémoire, 10 processus de 50 tunnels non.
 * Une configuration illisible fait échouer tout le processus au démarrage : l'appelant retire alors le fautif (cf. `shardFaultyIndexes`).
 */
export function singBoxShardConfig(items: ShardItem[]): Record<string, unknown> {
  const outbounds: Record<string, unknown>[] = [];
  const endpoints: Record<string, unknown>[] = [];
  const inbounds: Record<string, unknown>[] = [];
  const rules: Record<string, unknown>[] = [];
  items.forEach((it, i) => {
    const node = { ...(it.kind === 'wireguard' ? wireGuardEndpoint(it.config) : linkOutbound(it.config.trim())), tag: `out${i}` };
    (it.kind === 'wireguard' ? endpoints : outbounds).push(node);
    inbounds.push({ type: 'socks', tag: `in${i}`, listen: '127.0.0.1', listen_port: it.port });
    rules.push({ inbound: [`in${i}`], outbound: `out${i}` });
  });
  return {
    log: { level: 'warn' },
    dns: { servers: [{ type: 'local', tag: 'local' }] },
    inbounds,
    ...(outbounds.length ? { outbounds } : {}),
    ...(endpoints.length ? { endpoints } : {}),
    route: { rules, final: 'out0', default_domain_resolver: 'local' },
  };
}

/** Libellé de protocole affiché dans le pool (le proxy réel est un SOCKS5 local ; l'utilisateur voit le vrai protocole du VPN). */
export function protocolLabel(kind: VpnKind, config: string): string {
  if (kind === 'openvpn') return 'openvpn';
  if (kind === 'wireguard') return 'wireguard';
  const scheme = /^([a-z0-9]+):\/\//i.exec(config.trim())?.[1]?.toLowerCase() ?? 'link';
  return scheme === 'hysteria2' ? 'hy2' : scheme;
}

/** Contenu d'une page / d'un abonnement : texte brut, liste de liens, ou liste encodée en base64 (format « subscription »). */
export function parseSubscription(body: string): ParsedVpn[] {
  const direct = parseVpnText(body);
  if (direct.length) return direct;
  const compact = body.replace(/\s+/g, '');
  if (compact.length > 40 && /^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    try {
      const dec = Buffer.from(compact.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      return parseVpnText(dec);
    } catch {
      return [];
    }
  }
  // Page HTML : on cherche les liens dans le texte (entités HTML décodées a minima).
  // Balises d'abord, puis entités (&#x2F; avant &amp; : jamais de double décodage).
  const text = replaceTags(body, '\n').replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');
  return parseVpnText(text);
}
