/**
 * Petits utilitaires de texte SANS expression régulière à retour arrière (CodeQL polynomial-redos) et de hasard non biaisé.
 */
import { randomInt } from 'crypto';

/** Retire les « / » finaux (ex. URL de base). */
export function stripTrailingSlashes(input: string): string {
  const s = String(input); // un paramètre de requête peut arriver en tableau (?x=a&x=b) : toujours traité comme une chaîne
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

/** Remplace chaque balise « <…> » par `repl` en un seul passage linéaire (une balise jamais fermée est laissée telle quelle). */
export function replaceTags(text: string, repl: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    const gt = text.indexOf('>', lt + 1);
    if (gt === -1) break;
    out += text.slice(i, lt) + repl;
    i = gt + 1;
  }
  return out + text.slice(i);
}

/** Retire les blocs <script …>…</script …> (toutes casses, espaces avant « > » compris), en un passage linéaire. */
export function stripScriptBlocks(text: string, repl = ' '): string {
  const low = text.toLowerCase();
  let out = '';
  let i = 0;
  while (i < text.length) {
    const start = low.indexOf('<script', i);
    if (start === -1) break;
    const close = low.indexOf('</script', start + 7);
    if (close === -1) {
      out += text.slice(i, start) + repl;
      return out;
    }
    const gt = low.indexOf('>', close + 8);
    out += text.slice(i, start) + repl;
    i = gt === -1 ? text.length : gt + 1;
  }
  return out + text.slice(i);
}

/** Nombre aléatoire cryptographique dans [0, 1). */
export function secureRandom(): number {
  return randomInt(0, 0x100000000) / 0x100000000;
}
