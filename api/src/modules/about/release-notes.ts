/** Notes de version en deux langues. Fonctions pures (aucun import), testées seules. */

export interface Notes {
  title: string;
  body: string;
}

/** Repère écrit par scripts/release.mjs dans le corps d'une release GitHub : anglais avant, français après (avec son titre). */
const FR_MARK = /<!-- fr: (.*?) -->/;

export function splitNotes(name: string, body: string): { en: Notes | null; fr: Notes } {
  const m = FR_MARK.exec(body);
  if (!m) return { en: null, fr: { title: name, body } }; // versions ≤ 2.36 : notes françaises seulement
  const tag = name.split(' — ')[0];
  const fr = body.slice(m.index + m[0].length).replace(/^\s*## [^\n]*\n/, '');
  return { en: { title: name, body: body.slice(0, m.index).replace(/\s*---\s*$/, '').trim() }, fr: { title: `${tag} — ${m[1]}`, body: fr.trim() } };
}

/** CHANGELOG.md (anglais) → notes par version : traduction des versions publiées en français seulement. */
export function parseChangelog(md: string): Map<string, Notes> {
  const out = new Map<string, Notes>();
  for (const part of md.replace(/\r\n/g, '\n').split(/^### /m).slice(1)) {
    const nl = part.indexOf('\n');
    const title = (nl < 0 ? part : part.slice(0, nl)).trim();
    const tag = /^v\d+\.\d+\.\d+/.exec(title)?.[0];
    if (!tag || out.has(tag) || nl < 0) continue;
    const body = part.slice(nl + 1).split(/^## /m)[0].trim();
    if (body) out.set(tag, { title, body });
  }
  return out;
}
