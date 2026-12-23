/**
 * Arbre radix binaire de plages CIDR (IPv4 et IPv6), en mémoire. Fonctions et classes PURES (aucun import Nest, aucun réseau) : testées seules.
 *
 * Chaque plage insérée porte un masque de drapeaux (VPN, hébergeur, Tor, proxy). Une recherche descend l'arbre bit par bit (au plus 32 ou
 * 128 niveaux, indépendamment du nombre de plages) et cumule (OU) les drapeaux de toutes les plages qui contiennent l'adresse. Les nœuds sont
 * stockés dans des tableaux typés : une centaine de milliers de plages tiennent dans quelques Mo, sans objet par nœud.
 */
export const FLAG = { vpn: 1, datacenter: 2, tor: 4, proxy: 8 } as const;
export type IntelType = keyof typeof FLAG;
export const INTEL_TYPES = Object.keys(FLAG) as IntelType[];

export interface ParsedIp {
  v: 4 | 6;
  bytes: Uint8Array;
}

/** Adresse IPv4 / IPv6 (y compris `::ffff:a.b.c.d`, traitée comme IPv4) → octets ; null si invalide. */
export function parseIp(input: string): ParsedIp | null {
  const ip = String(input ?? '').trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return null;
  if (!ip.includes(':')) return parseV4(ip);
  // Dernier groupe écrit en IPv4 (::ffff:1.2.3.4) : converti en deux groupes hexadécimaux.
  let text = ip;
  const tail = /:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(text);
  if (tail) {
    const v4 = parseV4(tail[1]);
    if (!v4) return null;
    const hex = (a: number, b: number) => ((a << 8) | b).toString(16);
    text = text.slice(0, text.length - tail[1].length) + `${hex(v4.bytes[0], v4.bytes[1])}:${hex(v4.bytes[2], v4.bytes[3])}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = halves.length === 1 ? head : [...head, ...Array(missing).fill('0'), ...rest];
  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(groups[i])) return null;
    const n = parseInt(groups[i], 16);
    out[i * 2] = n >> 8;
    out[i * 2 + 1] = n & 255;
  }
  // ::ffff:a.b.c.d (IPv4 vue par un socket IPv6) → IPv4.
  const mapped = out.subarray(0, 10).every((b) => b === 0) && out[10] === 255 && out[11] === 255;
  return mapped ? { v: 4, bytes: out.slice(12, 16) } : { v: 6, bytes: out };
}

function parseV4(ip: string): ParsedIp | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(parts[i])) return null;
    const n = Number(parts[i]);
    if (n > 255) return null;
    out[i] = n;
  }
  return { v: 4, bytes: out };
}

export interface ParsedCidr extends ParsedIp {
  len: number;
}

/** « a.b.c.d/24 », « 2001:db8::/32 » ou une adresse seule (/32 ou /128) ; commentaires (`#`, `;`) et espaces tolérés. */
export function parseCidr(line: string): ParsedCidr | null {
  const text = String(line ?? '').split(/[#;]/)[0].trim().split(/\s+/)[0];
  if (!text) return null;
  const [addr, lenText] = text.split('/');
  const ip = parseIp(addr);
  if (!ip) return null;
  const max = ip.v === 4 ? 32 : 128;
  // Une adresse IPv6 « mappée » devient IPv4 : un /96+n d'IPv6 mappé n'est pas géré (rarissime) — rejeté.
  let len = max;
  if (lenText !== undefined) {
    if (!/^\d{1,3}$/.test(lenText)) return null;
    len = Number(lenText);
    if (addr.includes(':') && ip.v === 4) {
      if (len < 96) return null;
      len -= 96;
    }
    if (len > max) return null;
  }
  return { ...ip, len };
}

/** Forme canonique d'une plage, reconstruite à partir des nombres lus : sert à n'écrire sur disque que des plages validées. */
export function formatCidr(c: ParsedCidr): string {
  const addr =
    c.v === 4
      ? Array.from(c.bytes).join('.')
      : Array.from({ length: 8 }, (_, i) => ((c.bytes[i * 2] << 8) | c.bytes[i * 2 + 1]).toString(16)).join(':');
  return `${addr}/${c.len}`;
}

/** Arbre binaire d'une famille d'adresses (32 ou 128 bits). */
export class CidrTrie {
  private left: Int32Array;
  private right: Int32Array;
  private flags: Uint8Array;
  private count = 1; // le nœud 0 est la racine

  private readonly bits: number;

  constructor(bits: number, capacity = 1024) {
    this.bits = bits;
    this.left = new Int32Array(capacity);
    this.right = new Int32Array(capacity);
    this.flags = new Uint8Array(capacity);
  }

  get nodes(): number {
    return this.count;
  }

  private grow() {
    const cap = this.left.length * 2;
    const l = new Int32Array(cap);
    l.set(this.left);
    const r = new Int32Array(cap);
    r.set(this.right);
    const f = new Uint8Array(cap);
    f.set(this.flags);
    this.left = l;
    this.right = r;
    this.flags = f;
  }

  insert(bytes: Uint8Array, len: number, flag: number): void {
    let node = 0;
    for (let i = 0; i < len; i++) {
      const bit = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
      let next = bit ? this.right[node] : this.left[node];
      if (next === 0) {
        if (this.count === this.left.length) this.grow();
        next = this.count++;
        if (bit) this.right[node] = next;
        else this.left[node] = next;
      }
      node = next;
    }
    this.flags[node] |= flag;
  }

  /** OU des drapeaux de toutes les plages qui contiennent l'adresse (0 = aucune). */
  lookup(bytes: Uint8Array): number {
    let node = 0;
    let acc = this.flags[0];
    for (let i = 0; i < this.bits; i++) {
      const bit = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
      node = bit ? this.right[node] : this.left[node];
      if (node === 0) break;
      acc |= this.flags[node];
    }
    return acc;
  }
}

/** IPv4 + IPv6. */
export class CidrIndex {
  private readonly v4 = new CidrTrie(32);
  private readonly v6 = new CidrTrie(128);
  ranges = 0;

  /** Ajoute une ligne (CIDR ou adresse) avec ce drapeau ; false si la ligne n'est pas lisible. */
  add(line: string, flag: number): boolean {
    const c = parseCidr(line);
    if (!c) return false;
    (c.v === 4 ? this.v4 : this.v6).insert(c.bytes, c.len, flag);
    this.ranges += 1;
    return true;
  }

  /** Drapeaux de l'adresse (0 = inconnue ou illisible). */
  lookup(ip: string): number {
    const p = parseIp(ip);
    if (!p) return 0;
    return (p.v === 4 ? this.v4 : this.v6).lookup(p.bytes);
  }

  get nodes(): number {
    return this.v4.nodes + this.v6.nodes;
  }
}

/** Masque de drapeaux → types. */
export function typesOfFlags(mask: number): IntelType[] {
  return INTEL_TYPES.filter((t) => (mask & FLAG[t]) !== 0);
}
