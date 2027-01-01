import * as dns from 'dns';
import * as net from 'net';
import * as os from 'os';
import { isPrivateIp } from '../../common/utils/ip-range';

/**
 * Destinations autorisées à travers le relais d'un tunnel OpenVPN. Le relais ouvre ses connexions DEPUIS le conteneur du panel :
 * sans ce contrôle, un compte proxy atteignait les services internes (127.0.0.1 : panel, addons, relais des autres tunnels).
 */
let own: { at: number; set: Set<string> } = { at: 0, set: new Set() };

function ownAddresses(): Set<string> {
  if (Date.now() - own.at > 5000) {
    own = { at: Date.now(), set: new Set(Object.values(os.networkInterfaces()).flatMap((list) => (list ?? []).map((i) => i.address))) };
  }
  return own.set;
}

export function isForbiddenDestination(ip: string): boolean {
  if (!net.isIPv4(ip)) return true;
  const first = Number(ip.split('.')[0]);
  // 0.0.0.0/8 désigne la machine elle-même ; 224 et au-delà = multidiffusion, réservé, diffusion.
  return first === 0 || first >= 224 || isPrivateIp(ip) || ownAddresses().has(ip);
}

/**
 * Adresse IPv4 à joindre pour `host`, ou null si la destination est interdite ou introuvable. Le nom est résolu ICI et c'est
 * l'adresse vérifiée qui est jointe : une seconde résolution pourrait répondre autre chose.
 */
export async function publicDestination(host: string): Promise<string | null> {
  if (net.isIPv6(host)) return null;
  let ip = host;
  if (!net.isIPv4(host)) {
    try {
      ip = (await dns.promises.lookup(host, { family: 4 })).address;
    } catch {
      return null;
    }
  }
  return isForbiddenDestination(ip) ? null : ip;
}
