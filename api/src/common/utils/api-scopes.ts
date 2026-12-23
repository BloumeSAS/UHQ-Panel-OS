/**
 * Portées des clés API du panel. Les portées « admin » donnent une vue de TOUT le panel (pool partagé, autres comptes) : réservées à un
 * propriétaire ADMIN, et vérifiées à l'écriture ET à chaque appel (clé créée avant ce contrôle, propriétaire rétrogradé depuis).
 * Sans import : testé seul.
 */
export const USER_SCOPES = ['read:proxies', 'write:proxies', 'read:stats'];
export const ADMIN_SCOPES = ['read:pool', 'read:users', 'write:users'];

export function allowedScopes(role: string): string[] {
  return role === 'ADMIN' ? [...USER_SCOPES, ...ADMIN_SCOPES] : [...USER_SCOPES];
}

/** Portées enregistrées d'une clé réellement valables pour son propriétaire. Tout ce qui n'est pas un tableau vaut « aucune ». */
export function effectiveScopes(stored: string, role: string): string[] {
  let list: unknown;
  try {
    list = JSON.parse(stored);
  } catch {
    return [];
  }
  // `includes` sur un texte comparerait des morceaux de chaîne : un tableau, ou rien.
  if (!Array.isArray(list)) return [];
  return allowedScopes(role).filter((scope) => (list as unknown[]).includes(scope));
}
