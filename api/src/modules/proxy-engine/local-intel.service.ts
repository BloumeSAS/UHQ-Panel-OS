import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { AsnResponse, Reader } from 'mmdb-lib';
import { SettingsService } from '../../config/settings.service';
import { fetchPublicText } from '../vpn/vpn.service';
import { CidrIndex, FLAG, formatCidr, IntelType, INTEL_TYPES, parseCidr, typesOfFlags } from './cidr-trie';

/** Listes publiques par défaut (mises à jour chaque jour par leurs auteurs) : plages de VPN, d'hébergeurs et sorties Tor. */
export const DEFAULT_LISTS: { type: IntelType; url: string }[] = [
  { type: 'vpn', url: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv4.txt' },
  { type: 'datacenter', url: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv4.txt' },
  { type: 'tor', url: 'https://check.torproject.org/torbulkexitlist' },
];

const REFRESH_AFTER_MS = 24 * 3600_000;
const CHECK_EVERY_MS = 30 * 60_000;
const GEOLITE_AFTER_MS = 7 * 86_400_000;
const GEOLITE_MIRRORS = [
  'https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-ASN.mmdb',
  'https://cdn.jsdelivr.net/gh/P3TERX/GeoLite.mmdb@download/GeoLite2-ASN.mmdb',
  'https://raw.githubusercontent.com/P3TERX/GeoLite.mmdb/download/GeoLite2-ASN.mmdb',
];
const MAX_DB_BYTES = 120_000_000;

/** Coupe la réception dès que le plafond est dépassé, sans attendre d'avoir tout reçu. */
async function* capped(source: AsyncIterable<Buffer>) {
  let received = 0;
  for await (const chunk of source) {
    received += chunk.length;
    if (received > MAX_DB_BYTES) throw new Error('fichier trop gros');
    yield chunk;
  }
}

interface ListMeta {
  type: IntelType;
  url: string;
  file: string;
  updatedAt?: number;
  entries?: number;
  error?: string;
}
interface Meta {
  lists: ListMeta[];
  geolite?: { updatedAt?: number; sizeBytes?: number; error?: string; lastTryAt?: number };
}

/** Intitulé d'organisation (ASN) → catégorie : un hébergeur / cloud = datacenter, une marque de VPN = vpn. Heuristique, comme la base DB-IP. */
const VPN_BRANDS = [
  'vpn', 'proxy', 'nordvpn', 'nord security', 'expressvpn', 'surfshark', 'protonvpn', 'proton ag', 'mullvad', 'private internet access',
  'ipvanish', 'windscribe', 'tunnelbear', 'cyberghost', 'psiphon', 'hide.me', 'torguard', 'zenmate', 'hola', 'perfect privacy', 'privado',
  'astrill', 'purevpn', 'ivpn',
];
const HOSTING = [
  'hosting', 'hebergement', 'hébergement', 'datacenter', 'data center', 'dedicated server', 'colocation', 'colo', 'cloud', 'server',
  'digitalocean', 'digital ocean', 'ovh', 'hetzner', 'amazon', 'aws', 'google cloud', 'microsoft azure', 'azure', 'linode', 'akamai', 'vultr',
  'm247', 'choopa', 'leaseweb', 'scaleway', 'contabo', 'oracle cloud', 'alibaba', 'tencent', 'hostinger', 'hostwinds', 'ionos', 'psychz',
];
export function classifyOrg(org: string): IntelType[] {
  const o = org.toLowerCase();
  if (VPN_BRANDS.some((k) => o.includes(k))) return ['vpn'];
  if (HOSTING.some((k) => o.includes(k))) return ['datacenter'];
  return [];
}

/**
 * Détection GRATUITE et locale (aucune requête par IP, aucune IP cliente envoyée à un tiers) :
 *  - listes de plages CIDR (VPN, hébergeurs, Tor) chargées dans un arbre radix binaire en mémoire ;
 *  - base GeoLite2-ASN (téléchargée automatiquement, sans compte) lue en mémoire, organisation → catégorie.
 * Les données sont écrites dans `DATA_DIR/antivpn` : elles survivent aux redémarrages (chargées au démarrage, même hors ligne) et sont
 * rafraîchies automatiquement toutes les 24 h.
 */
@Injectable()
export class LocalIntelService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LocalIntelService.name);
  private readonly dir = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'antivpn');
  private index = new CidrIndex();
  private geo: Reader<AsnResponse> | null = null;
  private meta: Meta = { lists: [] };
  private timer?: NodeJS.Timeout;
  private busy = false;
  private loadedFromDisk = false;

  constructor(private readonly settings: SettingsService) {}

  onModuleInit() {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    } catch (e) {
      this.logger.warn(`Dossier anti-VPN inaccessible (${this.dir}) : ${(e as Error).message}`);
    }
    // Chargement immédiat des données déjà sur disque, puis vérification régulière (téléchargement seulement si activé et périmé).
    void this.loadFromDisk().then(() => this.refreshIfDue());
    this.timer = setInterval(() => void this.refreshIfDue(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Couche locale utilisée ? (service « local » choisi, ou option « listes locales » cochée). */
  enabled(): boolean {
    return this.settings.get('vpnCheckProvider') === 'local' || this.settings.getBool('vpnLocalLists');
  }

  /** Listes actives : celles par défaut, ou la liste personnalisée du réglage `vpnCidrSources` (une ligne « type|https://… »). */
  private wantedLists(): { type: IntelType; url: string }[] {
    const custom = this.settings
      .get('vpnCidrSources')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [type, ...rest] = l.split('|');
        const t = type.trim().toLowerCase() as IntelType;
        return INTEL_TYPES.includes(t) ? { type: t, url: rest.join('|').trim() } : null;
      })
      .filter((x): x is { type: IntelType; url: string } => !!x && /^https:\/\//i.test(x.url))
      .slice(0, 20);
    return custom.length ? custom : DEFAULT_LISTS;
  }

  private fileFor(url: string) {
    return `list-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 12)}.txt`;
  }

  private metaPath() {
    return path.join(this.dir, 'meta.json');
  }

  private saveMeta() {
    try {
      fs.writeFileSync(this.metaPath(), JSON.stringify(this.meta), { mode: 0o600 });
    } catch {
      /* disque en lecture seule : les données restent en mémoire */
    }
  }

  /** (Re)construit l'arbre à partir des fichiers du disque. */
  async loadFromDisk(): Promise<void> {
    try {
      this.meta = JSON.parse(fs.readFileSync(this.metaPath(), 'utf8'));
    } catch {
      this.meta = { lists: [] };
    }
    this.rebuild();
    const gl = path.join(this.dir, 'GeoLite2-ASN.mmdb');
    if (fs.existsSync(gl)) {
      try {
        this.geo = new Reader(fs.readFileSync(gl));
      } catch (e) {
        this.logger.warn(`GeoLite2-ASN illisible : ${(e as Error).message}`);
      }
    }
    this.loadedFromDisk = true;
  }

  private rebuild() {
    const idx = new CidrIndex();
    for (const l of this.meta.lists) {
      try {
        const text = fs.readFileSync(path.join(this.dir, l.file), 'utf8');
        for (const line of text.split(/\r?\n/)) idx.add(line, FLAG[l.type]);
      } catch {
        /* fichier absent : la liste sera retéléchargée */
      }
    }
    this.index = idx;
  }

  /** Télécharge ce qui manque ou date de plus de 24 h (si la couche est activée). `force` : tout, tout de suite. */
  async refreshIfDue(force = false): Promise<void> {
    if (!force && (this.busy || !this.enabled())) return;
    // Mise à jour demandée à la main pendant un passage automatique : on attend la fin de celui-ci puis on refait un passage complet.
    for (let i = 0; this.busy && i < 600; i++) await new Promise((r) => setTimeout(r, 200));
    if (this.busy) return;
    this.busy = true;
    try {
      if (!this.loadedFromDisk) await this.loadFromDisk();
      const now = Date.now();
      let changed = false;
      const wanted = this.wantedLists();
      // Listes retirées de la configuration : oubliées.
      this.meta.lists = this.meta.lists.filter((l) => wanted.some((w) => w.url === l.url && w.type === l.type));
      for (const w of wanted) {
        let m = this.meta.lists.find((l) => l.url === w.url && l.type === w.type);
        if (!m) {
          m = { type: w.type, url: w.url, file: this.fileFor(w.url) };
          this.meta.lists.push(m);
        }
        if (!force && m.updatedAt && now - m.updatedAt < REFRESH_AFTER_MS) continue;
        try {
          const text = await fetchPublicText(w.url);
          // Seules les plages reconnues sont gardées, sous leur forme canonique : rien d'autre du fichier distant n'atteint le disque.
          const ranges: string[] = [];
          for (const line of text.split(/\r?\n/)) {
            const cidr = parseCidr(line);
            if (cidr) ranges.push(formatCidr(cidr));
          }
          // Garde-fou : une page d'erreur (aucune plage) n'écrase jamais une liste valide.
          if (ranges.length === 0) throw new Error('aucune plage reconnue');
          fs.writeFileSync(path.join(this.dir, m.file), ranges.join('\n'), { mode: 0o600 });
          m.updatedAt = now;
          m.entries = ranges.length;
          m.error = undefined;
          changed = true;
        } catch (e) {
          m.error = (e as Error).message.slice(0, 160);
          this.logger.warn(`Liste anti-VPN ${w.type} (${w.url}) : ${m.error}`);
        }
      }
      if (changed) {
        this.rebuild();
        this.logger.log(`Listes anti-VPN rafraîchies : ${this.index.ranges} plages (${this.index.nodes} nœuds).`);
      }
      await this.refreshGeolite(force);
      this.saveMeta();
    } catch (e) {
      this.logger.warn(`Rafraîchissement anti-VPN : ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Base ASN GeoLite2, téléchargée sans compte depuis un miroir public (même méthode que BloumeID), renouvelée tous les 7 jours. */
  private async refreshGeolite(force: boolean) {
    const g = (this.meta.geolite ??= {});
    const now = Date.now();
    if (!force && g.updatedAt && now - g.updatedAt < GEOLITE_AFTER_MS) return;
    // Après un échec : pas plus d'un essai par heure.
    if (!force && g.lastTryAt && now - g.lastTryAt < 3600_000) return;
    g.lastTryAt = now;
    const errors: string[] = [];
    const tmp = path.join(this.dir, 'GeoLite2-ASN.mmdb.tmp');
    for (const url of GEOLITE_MIRRORS) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { 'User-Agent': 'UHQ-Panel' } });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        await pipeline(Readable.fromWeb(res.body as any), capped, fs.createWriteStream(tmp, { mode: 0o600 }));
        const data = fs.readFileSync(tmp);
        if (data.length < 1_000_000) throw new Error(`taille inattendue (${data.length} octets)`);
        const reader = new Reader<AsnResponse>(data); // valide la base avant de remplacer l'ancienne
        fs.renameSync(tmp, path.join(this.dir, 'GeoLite2-ASN.mmdb'));
        this.geo = reader;
        g.updatedAt = now;
        g.sizeBytes = data.length;
        g.error = undefined;
        this.logger.log(`GeoLite2-ASN mise à jour (${Math.round(data.length / 1024)} Ko).`);
        return;
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        errors.push(`${new URL(url).hostname} : ${(e as Error).message}`);
      }
    }
    g.error = errors.join(' | ').slice(0, 160);
    this.logger.warn(`GeoLite2-ASN : ${g.error}`);
  }

  /** Catégories de l'adresse d'après les listes CIDR et GeoLite2 (vide = rien trouvé ou couche inactive). */
  lookup(ip: string): { types: IntelType[]; org?: string; asn?: number } {
    if (!this.enabled()) return { types: [] };
    const set = new Set<IntelType>(typesOfFlags(this.index.lookup(ip)));
    let org: string | undefined;
    let asn: number | undefined;
    if (this.geo) {
      try {
        const r = this.geo.get(ip);
        org = r?.autonomous_system_organization;
        asn = r?.autonomous_system_number;
        if (org) for (const t of classifyOrg(org)) set.add(t);
      } catch {
        /* adresse non gérée par la base */
      }
    }
    return { types: [...set], org, asn };
  }

  status() {
    const g = this.meta.geolite;
    return {
      enabled: this.enabled(),
      ranges: this.index.ranges,
      nodes: this.index.nodes,
      lists: this.meta.lists.map((l) => ({ type: l.type, url: l.url, entries: l.entries ?? 0, updatedAt: l.updatedAt ?? null, error: l.error ?? null })),
      geolite: {
        loaded: !!this.geo,
        updatedAt: g?.updatedAt ?? null,
        sizeBytes: g?.sizeBytes ?? null,
        error: g?.error ?? null,
      },
    };
  }
}
