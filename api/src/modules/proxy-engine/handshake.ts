import { Socket, connect as netConnect, isIP } from 'net';
import { promises as dnsPromises } from 'dns';
import { UpstreamProxy } from './types';

/**
 * Cache DNS (60 s) des noms résolus par le moteur : passerelles upstream
 * données par nom d'hôte (reseller, listes privées, fallback) et cibles
 * résolues localement pour SOCKS. Node ne met RIEN en cache (chaque
 * `connect({ host })` refait un getaddrinfo, sans cache non plus sous musl/
 * Alpine) — soit un aller-retour DNS de plus à chaque connexion proxy.
 */
const DNS_TTL_MS = 60_000;
const dnsCache = new Map<string, { address: string; family: number; expires: number }>();

async function cachedLookup(host: string, family?: 4): Promise<{ address: string; family: number }> {
  const key = family ? `${host}|4` : host;
  const hit = dnsCache.get(key);
  if (hit && hit.expires > Date.now()) return hit;
  const res = family ? await dnsPromises.lookup(host, { family }) : await dnsPromises.lookup(host);
  if (dnsCache.size > 5000) dnsCache.clear();
  dnsCache.set(key, { ...res, expires: Date.now() + DNS_TTL_MS });
  return res;
}

/** Oublie une entrée (échec de connexion : l'IP a peut-être changé). */
function forgetLookup(host: string): void {
  dnsCache.delete(host);
  dnsCache.delete(`${host}|4`);
}

/**
 * Open a raw TCP socket with a connect timeout. Equivalent of
 * `asyncio.wait_for(asyncio.open_connection(...), timeout)`. Les noms d'hôte
 * passent par le cache DNS ci-dessus (inclus dans le timeout).
 */
export async function tcpConnect(host: string, port: number, timeoutMs: number): Promise<Socket> {
  const started = Date.now();
  let address = host;
  if (!isIP(host)) {
    try {
      address = (await withTimeout(cachedLookup(host), timeoutMs, `DNS timeout for ${host}`)).address;
    } catch (e) {
      forgetLookup(host);
      throw e;
    }
  }
  const remaining = Math.max(1, timeoutMs - (Date.now() - started));
  return connectIp(address, port, remaining, host).catch((e) => {
    if (address !== host) forgetLookup(host);
    throw e;
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function connectIp(address: string, port: number, timeoutMs: number, label: string): Promise<Socket> {
  const host = label;
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: address, port });
    // Filet de sécurité PERMANENT : le `.once('error', ...)` ci-dessous ne
    // couvre que la phase de connexion et s'auto-retire après son premier
    // déclenchement (même une fois `settled`, où il ne fait rien). Une erreur
    // socket ultérieure (ex. ECONNRESET pendant le relais réel) se retrouve
    // alors sans AUCUN listener 'error' — Node la relance en exception non
    // interceptée, qui remonte jusqu'au process (observé en prod : crashs
    // `read ECONNRESET` répétés). Un listener permanent garantit qu'il y en a
    // toujours au moins un, quels que soient les listeners ponctuels ajoutés
    // ensuite (readUntil, handshake, bidirectionalPipe).
    socket.on('error', () => {});
    let settled = false;
    const t = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy(new Error(`Connect timeout to ${host}:${port}`));
      reject(new Error(`Connect timeout to ${host}:${port}`));
    }, timeoutMs);

    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      resolve(socket);
    });
    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      try {
        socket.destroy();
      } catch {
        /* swallow */
      }
      reject(err);
    });
  });
}

/**
 * Read from socket until a delimiter is encountered or `maxBytes` is reached.
 * Returns the buffer consumed (delimiter included).
 *
 * Important: `socket.unshift()` synchronously re-emits 'data'. We therefore
 * MUST detach our own `data` listener *before* calling unshift, otherwise we
 * recursively re-enter `onData`, duplicate the buffer on every iteration,
 * and crash with `RangeError [ERR_OUT_OF_RANGE]` once `Buffer.concat`
 * exceeds the 4 GB ceiling.
 */
export function readUntil(
  socket: Socket,
  delimiter: Buffer,
  timeoutMs: number,
  maxBytes = 64 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    let t: NodeJS.Timeout;

    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onEnd);
      clearTimeout(t);
      // Pause BEFORE any unshift: while flowing with an empty internal buffer,
      // Node re-emits an unshifted chunk synchronously — but our 'data' listener
      // is already gone, so the bytes would be dropped and the NEXT readUntil
      // would hang until timeout. Pausing forces the leftover (and anything that
      // arrives before the next read attaches its listener) to be buffered; the
      // next `socket.on('data')` resumes the flow and delivers it intact.
      socket.pause();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onData = (chunk: Buffer) => {
      if (settled) return; // defensive: should never fire after cleanup
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf(delimiter);
      if (idx !== -1) {
        settled = true;
        const consumed = buf.subarray(0, idx + delimiter.length);
        const leftover = buf.subarray(idx + delimiter.length);
        // Detach BEFORE unshift to break the re-entrant 'data' emit chain.
        cleanup();
        if (leftover.length > 0) socket.unshift(leftover);
        resolve(consumed);
      } else if (buf.length > maxBytes) {
        fail(new Error('readUntil exceeded maxBytes without delimiter'));
      }
    };
    const onError = (e: Error) => fail(e);
    const onEnd = () => fail(new Error('Socket ended before delimiter'));

    t = setTimeout(() => fail(new Error('readUntil timeout')), timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('end', onEnd);
    // The previous read paused the socket (see cleanup). Adding a 'data'
    // listener does NOT auto-resume a socket whose `flowing` is already false,
    // so the unshifted leftover (and any buffered bytes) would never be
    // delivered. Resume explicitly to flush them into onData.
    socket.resume();
  });
}

/**
 * Read exactly `n` bytes from the socket. Same re-entrance caveat as
 * `readUntil`: detach the data listener before calling `unshift()` so the
 * synchronous 'data' re-emit doesn't recurse into us.
 */
export function readExactly(
  socket: Socket,
  n: number,
  timeoutMs: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    let t: NodeJS.Timeout;

    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onEnd);
      clearTimeout(t);
      // See readUntil: pause before unshift so the leftover isn't emitted into
      // the void while flowing and lost before the next read attaches.
      socket.pause();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onData = (chunk: Buffer) => {
      if (settled) return;
      buf = Buffer.concat([buf, chunk]);
      if (buf.length >= n) {
        settled = true;
        const consumed = buf.subarray(0, n);
        const leftover = buf.subarray(n);
        // Detach BEFORE unshift to avoid re-entry.
        cleanup();
        if (leftover.length > 0) socket.unshift(leftover);
        resolve(consumed);
      }
    };
    const onError = (e: Error) => fail(e);
    const onEnd = () =>
      fail(new Error(`Incomplete read: got ${buf.length}/${n} bytes`));

    t = setTimeout(
      () => fail(new Error(`readExactly timeout (${buf.length}/${n})`)),
      timeoutMs,
    );
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('end', onEnd);
    // See readUntil: explicitly resume in case a prior read left the socket paused.
    socket.resume();
  });
}

function writeAndDrain(socket: Socket, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = socket.write(data, (err) => (err ? reject(err) : resolve()));
    if (!ok) socket.once('drain', () => resolve());
  });
}

/**
 * Resolve host to IPv4 — used by SOCKS4 / SOCKS5 to choose between IP and
 * domain-name addressing. Best-effort: failure → caller falls back to
 * SOCKS4a (0.0.0.1 + domain) or SOCKS5 ATYP=0x03.
 */
async function resolve4(host: string): Promise<string | null> {
  if (isIP(host) === 4) return host;
  try {
    const { address } = await cachedLookup(host, 4);
    return address;
  } catch {
    return null;
  }
}

function ipToBuffer(ip: string): Buffer {
  const parts = ip.split('.').map((n) => parseInt(n, 10));
  return Buffer.from(parts);
}

/**
 * Perform the protocol-specific handshake to tell the upstream proxy
 * "please tunnel me to target_host_port".
 *
 * Mirrors `_perform_handshake` in server.py — HTTP CONNECT / SOCKS4 / SOCKS4a / SOCKS5.
 * Throws on failure; the caller catches `"CODE 400"` / `"CODE 407"` strings to
 * trigger permanent blacklisting (HTTP) or generic dead-mark (SOCKS).
 */
export async function performHandshake(
  socket: Socket,
  upstream: UpstreamProxy,
  targetHostPort: string,
  timeoutMs: number,
): Promise<void> {
  const protocol = (upstream.protocol || 'http').toLowerCase();

  try {
    if (protocol === 'http') {
      let authHeader = '';
      if (upstream.auth) {
        const b64 = Buffer.from(upstream.auth, 'utf8').toString('base64');
        authHeader = `Proxy-Authorization: Basic ${b64}\r\n`;
      }
      // Le header `Host` est requis par HTTP/1.1 : beaucoup de passerelles
      // commerciales (ex. proxies résidentiels rotatifs) rejettent un CONNECT
      // qui en est dépourvu. On ajoute aussi User-Agent + Proxy-Connection pour
      // imiter un client standard (curl/navigateur) et maximiser la compat.
      const req =
        `CONNECT ${targetHostPort} HTTP/1.1\r\n` +
        `Host: ${targetHostPort}\r\n` +
        authHeader +
        `User-Agent: uhq-proxy\r\n` +
        `Proxy-Connection: Keep-Alive\r\n` +
        `\r\n`;
      await writeAndDrain(socket, Buffer.from(req, 'utf8'));

      const resp = await readUntil(socket, Buffer.from('\r\n\r\n'), timeoutMs);
      const respStr = resp.toString('latin1');
      if (!/\s2\d\d\s/.test(respStr) && !respStr.toUpperCase().includes(' 200 ')) {
        // Extract status code if possible
        const m = respStr.match(/HTTP\/\d\.\d\s+(\d+)/i);
        const code = m ? m[1] : 'Unknown';
        const msg = `HTTP CONNECT rejected with code ${code}`;
        throw new Error(msg);
      }
      return;
    }

    if (protocol === 'socks4') {
      const [host, portStr] = targetHostPort.split(':');
      const port = parseInt(portStr, 10);

      const resolved = await resolve4(host);
      const portBytes = Buffer.alloc(2);
      portBytes.writeUInt16BE(port, 0);

      let packet: Buffer;
      if (resolved) {
        // SOCKS4 with IPv4
        packet = Buffer.concat([
          Buffer.from([0x04, 0x01]),
          portBytes,
          ipToBuffer(resolved),
          Buffer.from('uhq\x00', 'latin1'),
        ]);
      } else {
        // SOCKS4a: 0.0.0.1 marker + domain
        packet = Buffer.concat([
          Buffer.from([0x04, 0x01]),
          portBytes,
          Buffer.from([0x00, 0x00, 0x00, 0x01]),
          Buffer.from('uhq\x00', 'latin1'),
          Buffer.from(host, 'utf8'),
          Buffer.from([0x00]),
        ]);
      }
      await writeAndDrain(socket, packet);

      const resp = await readExactly(socket, 8, timeoutMs);
      if (resp[1] !== 0x5a) {
        throw new Error(`SOCKS4 status 0x${resp[1].toString(16)}`);
      }
      return;
    }

    if (protocol === 'socks5') {
      // 1) auth negotiation
      const methods = upstream.auth ? [0x00, 0x02] : [0x00];
      await writeAndDrain(socket, Buffer.from([0x05, methods.length, ...methods]));
      const negotiate = await readExactly(socket, 2, timeoutMs);
      
      if (negotiate[1] === 0x02 && upstream.auth) {
        // Username/Password authentication (RFC 1929)
        const parts = upstream.auth.split(':');
        const username = parts[0] || '';
        const password = parts[1] || '';
        const userBuf = Buffer.from(username, 'utf8');
        const passBuf = Buffer.from(password, 'utf8');
        const authPacket = Buffer.concat([
          Buffer.from([0x01, userBuf.length]),
          userBuf,
          Buffer.from([passBuf.length]),
          passBuf,
        ]);
        await writeAndDrain(socket, authPacket);
        
        const authResp = await readExactly(socket, 2, timeoutMs);
        if (authResp[1] !== 0x00) {
          throw new Error(`SOCKS5 auth failed with status 0x${authResp[1].toString(16)}`);
        }
      } else if (negotiate[1] !== 0x00) {
        throw new Error(`SOCKS5 auth/status 0x${negotiate[1].toString(16)}`);
      }

      // 2) request — connect
      const [host, portStr] = targetHostPort.split(':');
      const port = parseInt(portStr, 10);
      const resolved = await resolve4(host);

      let addrBytes: Buffer;
      let atyp: number;
      if (resolved) {
        atyp = 0x01;
        addrBytes = ipToBuffer(resolved);
      } else {
        atyp = 0x03;
        const dom = Buffer.from(host, 'utf8');
        addrBytes = Buffer.concat([Buffer.from([dom.length]), dom]);
      }
      const portBytes = Buffer.alloc(2);
      portBytes.writeUInt16BE(port, 0);
      const req = Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, atyp]),
        addrBytes,
        portBytes,
      ]);
      await writeAndDrain(socket, req);

      // 3) response header (first 4 bytes)
      const head = await readExactly(socket, 4, timeoutMs);
      if (head[1] !== 0x00) {
        throw new Error(`SOCKS5 error status 0x${head[1].toString(16)}`);
      }
      const respAtyp = head[3];
      if (respAtyp === 0x01) {
        await readExactly(socket, 4 + 2, timeoutMs);
      } else if (respAtyp === 0x03) {
        const lenByte = await readExactly(socket, 1, timeoutMs);
        await readExactly(socket, lenByte[0] + 2, timeoutMs);
      } else if (respAtyp === 0x04) {
        await readExactly(socket, 16 + 2, timeoutMs);
      } else {
        throw new Error(`SOCKS5 unknown atyp 0x${respAtyp.toString(16)}`);
      }
      return;
    }

    throw new Error(`Unsupported upstream protocol: ${protocol}`);
  } catch (e) {
    const text = (e as Error)?.message || (e as Error)?.name || 'unknown';
    throw new Error(`${protocol.toUpperCase()} Error: ${text}`);
  }
}

/** Délai max pour finir de livrer ce qui reste dû à un côté une fois l'autre fermé. */
const HALF_CLOSE_GRACE_MS = 30_000;

/**
 * Seau à jetons (octets/s, rafale max = 1 s de débit), recharge paresseuse.
 * Partagé entre TOUS les tunnels d'un compte (cf. ProxyServerService) : la
 * limite `bandwidthLimit` s'applique au compte, pas à chaque connexion.
 */
export class TokenBucket {
  private tokens: number;
  private last = Date.now();

  constructor(readonly ratePerSec: number) {
    this.tokens = ratePerSec;
  }

  /** Prélève jusqu'à `max` octets ; retourne le nombre accordé (0 = attendre). */
  take(max: number): number {
    const now = Date.now();
    this.tokens = Math.min(this.ratePerSec, this.tokens + (this.ratePerSec * (now - this.last)) / 1000);
    this.last = now;
    const n = Math.min(max, Math.floor(this.tokens));
    if (n > 0) this.tokens -= n;
    return n;
  }
}

export interface PipeThrottle {
  /** Sens a → b (client → upstream). */
  aToB: TokenBucket;
  /** Sens b → a (upstream → client). */
  bToA: TokenBucket;
}

/**
 * Bidirectional TCP relay between client (`a`) and upstream (`b`).
 *
 * Comptage côté UPSTREAM (v2.4.64) — ce que le fournisseur du proxy
 * upstream (reseller) mesure et facture :
 *  - `onAtoB(chunk)` : appelé quand le chunk a été ÉCRIT sur `b` (callback de
 *    `write()` sans erreur) = octets envoyés à l'upstream ;
 *  - `onBtoA(chunk)` : appelé dès que le chunk est LU sur `b` = octets reçus de
 *    l'upstream, qu'ils atteignent ou non le client ensuite.
 * La backpressure (source en pause tant que la destination n'a pas vidé son
 * buffer) borne ce qui est lu de l'upstream à ce que le client absorbe
 * réellement, et la mémoire par tunnel à ~highWaterMark.
 *
 * `throttle` : seaux partagés au niveau du COMPTE (cf. TokenBucket).
 *
 * Fermeture propre : quand un côté termine ('end'/'close'), on `end()`
 * l'autre (ce qui vide d'abord ses écritures en attente) au lieu de tout
 * détruire immédiatement — avant, la fin d'un téléchargement encore en
 * transit vers un client lent était tronquée. Résout dès qu'un côté est
 * fermé ET que l'autre a tout reçu, sur erreur, ou après `HALF_CLOSE_GRACE_MS`.
 *
 * `idleTimeoutMs` : ferme le tunnel si AUCUNE donnée n'a circulé dans ce
 * délai, dans un sens ou l'autre. Sans ça, un pair qui disparaît sans
 * FIN/RST propre (poste client éteint brutalement, coupure réseau) ne
 * déclenche jamais 'end'/'error'/'close' côté Node — le socket reste ouvert
 * indéfiniment (observé en prod : threads "actifs" restés plus d'un jour).
 */
export function bidirectionalPipe(
  a: Socket,
  b: Socket,
  onAtoB: (chunk: Buffer) => void,
  onBtoA: (chunk: Buffer) => void,
  throttle?: PipeThrottle,
  idleTimeoutMs?: number,
  filterAtoB?: (chunk: Buffer) => Buffer,
): Promise<void> {
  return new Promise((resolve) => {
    let closed = false;
    let graceTimer: NodeJS.Timeout | null = null;
    const intervals: NodeJS.Timeout[] = [];
    const finish = () => {
      if (closed) return;
      closed = true;
      if (graceTimer) clearTimeout(graceTimer);
      for (const t of intervals) clearInterval(t);
      try {
        a.destroy();
      } catch {
        /* */
      }
      try {
        b.destroy();
      } catch {
        /* */
      }
      resolve();
    };

    if (idleTimeoutMs && idleTimeoutMs > 0) {
      a.setTimeout(idleTimeoutMs);
      b.setTimeout(idleTimeoutMs);
      a.once('timeout', finish);
      b.once('timeout', finish);
    }

    /** Écrit vers `dest` (`onWritten` après écriture effective). Retourne false si `dest` est saturé. */
    const send = (dest: Socket, chunk: Buffer, onWritten?: (chunk: Buffer) => void): boolean => {
      if (dest.destroyed || dest.writableEnded) return true;
      if (!onWritten) return dest.write(chunk);
      return dest.write(chunk, (err) => {
        if (!err) onWritten(chunk);
      });
    };
    const endDest = (dest: Socket) => {
      if (!dest.destroyed && !dest.writableEnded) dest.end();
    };

    /**
     * Relais d'un sens `source` → `dest`. `onRead` compte à la lecture sur
     * `source`, `onWritten` à l'écriture effective sur `dest`. Retourne la
     * fonction à appeler quand `source` a terminé : ferme proprement `dest`
     * une fois tout livré.
     */
    const relay = (
      source: Socket,
      dest: Socket,
      bucket: TokenBucket | undefined,
      onRead?: (chunk: Buffer) => void,
      onWritten?: (chunk: Buffer) => void,
      /** Ne garde que la partie à transmettre (le reste est jeté, jamais compté). */
      filter: (chunk: Buffer) => Buffer = (chunk) => chunk,
    ): (() => void) => {
      if (!bucket) {
        let waitingDrain = false;
        source.on('data', (received: Buffer) => {
          const chunk = filter(received);
          if (chunk.length === 0) return;
          onRead?.(chunk);
          if (!send(dest, chunk, onWritten) && !waitingDrain) {
            waitingDrain = true;
            source.pause();
            dest.once('drain', () => {
              waitingDrain = false;
              if (!closed) source.resume();
            });
          }
        });
        return () => endDest(dest);
      }

      const queue: Buffer[] = [];
      let paused = false;
      let sourceEnded = false;

      const flush = () => {
        while (queue.length > 0 && !dest.writableNeedDrain && !dest.destroyed) {
          const chunk = queue[0];
          const grant = bucket.take(chunk.length);
          if (grant <= 0) break;
          let piece: Buffer;
          if (grant >= chunk.length) {
            queue.shift();
            piece = chunk;
          } else {
            piece = chunk.subarray(0, grant);
            queue[0] = chunk.subarray(grant);
          }
          send(dest, piece, onWritten);
        }
        if (queue.length > 0) return;
        if (sourceEnded) endDest(dest);
        else if (paused && !dest.writableNeedDrain) {
          paused = false;
          source.resume();
        }
      };

      // Réessaie toutes les 50 ms quand le seau (partagé) est vide.
      intervals.push(setInterval(flush, 50));
      dest.on('drain', flush);
      source.on('data', (received: Buffer) => {
        const chunk = filter(received);
        if (chunk.length === 0) return;
        onRead?.(chunk);
        queue.push(chunk);
        flush();
        if ((queue.length > 0 || dest.writableNeedDrain) && !paused) {
          paused = true;
          source.pause();
        }
      });
      // La file d'attente du throttle est encore livrée après la fin de la
      // source (avant : jetée à la fermeture, donc jamais reçue par le client).
      return () => {
        sourceEnded = true;
        flush();
      };
    };

    // a → b : compté à l'écriture sur l'upstream ; b → a : compté à la lecture sur l'upstream.
    const endAtoB = relay(a, b, throttle?.aToB, undefined, onAtoB, filterAtoB);
    const endBtoA = relay(b, a, throttle?.bToA, onBtoA, undefined);

    // Un côté fermé : il ne reste qu'à finir de livrer ce qui est dû à
    // l'autre (son 'finish' = tout écrit + FIN envoyé), puis on libère le
    // tunnel — sans attendre que l'autre pair ferme à son tour, pour ne pas
    // garder un slot thread occupé inutilement.
    const whenFlushed = (other: Socket) => {
      if (closed) return;
      if (other.destroyed || other.writableFinished) return finish();
      other.once('finish', finish);
      if (!graceTimer) graceTimer = setTimeout(finish, HALF_CLOSE_GRACE_MS);
    };
    a.once('end', endAtoB);
    b.once('end', endBtoA);
    a.once('close', () => {
      endAtoB();
      whenFlushed(b);
    });
    b.once('close', () => {
      endBtoA();
      whenFlushed(a);
    });
    a.once('error', finish);
    b.once('error', finish);
    // Both sockets may have been paused by the preceding readUntil/handshake
    // reads (cleanup() pauses). Adding 'data' listeners alone won't resume a
    // socket whose `flowing` is false, so resume both explicitly — otherwise
    // the tunnel is established but no bytes ever flow.
    a.resume();
    b.resume();
  });
}
