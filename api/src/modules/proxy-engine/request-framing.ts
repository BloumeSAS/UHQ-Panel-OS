/**
 * HTTP en clair : UNE requête par connexion client. Seuls les octets du corps de CETTE requête partent vers l'amont ;
 * tout ce qui suit (2e requête enchaînée) est jeté, sinon il échappait au blocage de domaines et au comptage.
 * Module pur (testé), sans import.
 */
export interface BodyPlan {
  /** En-têtes à transmettre, avec un cadrage du corps sans ambiguïté. */
  headers: string[];
  hasBody: boolean;
  /** Partie de `chunk` (client → amont) qui appartient au corps ; le reste est à jeter. */
  take: (chunk: Buffer) => Buffer;
}

export function planBody(headers: string[]): BodyPlan {
  // Lignes qu'un amont tolérant pourrait lire autrement que nous : LF/CR isolé, ligne repliée, espace avant « : ».
  const clean = headers.filter((h) => !/[\r\n]/.test(h) && !/^\s/.test(h) && !/^[^:]*\s:/.test(h));
  const valuesOf = (name: string) => clean.filter((h) => h.toLowerCase().startsWith(name + ':')).map((h) => h.slice(name.length + 1).trim());
  const te = valuesOf('transfer-encoding');
  const cl = valuesOf('content-length');
  const other = clean.filter((h) => !/^(content-length|transfer-encoding):/i.test(h));

  if (te.length === 1 && te[0].toLowerCase() === 'chunked') {
    return { headers: [...other, 'Transfer-Encoding: chunked'], hasBody: true, take: chunkedTaker() };
  }
  const valid = te.length === 0 && cl.length > 0 && cl.every((v) => v === cl[0]) && /^\d{1,15}$/.test(cl[0]);
  let left = valid ? Number(cl[0]) : 0;
  return {
    headers: valid ? [...other, `Content-Length: ${cl[0]}`] : other,
    hasBody: left > 0,
    take: (chunk) => {
      const part = chunk.subarray(0, left);
      left -= part.length;
      return part;
    },
  };
}

function chunkedTaker(): (chunk: Buffer) => Buffer {
  let state: 'size' | 'data' | 'dataEnd' | 'trailer' | 'done' = 'size';
  let line = '';
  let left = 0;
  return (chunk) => {
    let i = 0;
    while (i < chunk.length && state !== 'done') {
      if (state === 'data') {
        const n = Math.min(left, chunk.length - i);
        i += n;
        left -= n;
        if (left === 0) state = 'dataEnd';
        continue;
      }
      const c = String.fromCharCode(chunk[i]);
      // CR et LF uniquement par paire : un LF ou CR isolé arrête le relais avant lui.
      if ((c === '\n') !== line.endsWith('\r') || line.length > 1024) {
        state = 'done';
        break;
      }
      i++;
      line += c;
      if (c !== '\n') continue;
      const text = line.slice(0, -2);
      line = '';
      if (state === 'size') {
        const m = /^([0-9a-f]{1,12})(;.*)?$/i.exec(text);
        if (!m) state = 'done';
        else {
          left = parseInt(m[1], 16);
          state = left === 0 ? 'trailer' : 'data';
        }
      } else if (state === 'dataEnd') state = text === '' ? 'size' : 'done';
      else if (text === '') state = 'done';
    }
    return chunk.subarray(0, i);
  };
}
