/**
 * Retrait des identifiants des URL. Les proxies fournisseurs sont payants : leurs mots de passe ne doivent apparaître ni dans les
 * journaux (lus par le rôle SUPPORT, écrits sur disque) ni dans les listes montrées à ce rôle. Sans import : testé seul.
 */
const QUERY_SECRET = /([?&](?:api[_-]?key|key|token|access_token|password|passwd|pass|pwd|secret|auth)=)[^&\s"'<>]{1,512}/gi;

/** Une seule URL de proxy : tout ce qui précède le dernier « @ » est masqué, quels que soient les caractères du mot de passe. */
export function maskProxyUrl(url: string): string {
  const at = url.lastIndexOf('@');
  const scheme = url.indexOf('://');
  if (at < 0) return url.replace(QUERY_SECRET, '$1***');
  return `${scheme >= 0 ? url.slice(0, scheme + 3) : ''}***@${url.slice(at + 1)}`;
}

/** Texte libre (ligne de journal, adresse d'une source) : identifiants d'URL et paramètres secrets masqués. */
export function redactText(text: string): string {
  if (!text.includes('://') && !text.includes('=')) return text;
  return text.replace(/([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/?#"'<>]{1,512}@/gi, '$1***@').replace(QUERY_SECRET, '$1***');
}
