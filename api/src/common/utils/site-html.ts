/** Balises de référencement de la page du panel, robots.txt et sitemap.xml. Fonctions pures (aucun import), testées seules. */

export interface SiteMeta {
  name: string;
  description: string;
  lang: string;
  logoUrl: string;
  /** Adresse publique du panel (réglage « URL publique du panel »), jamais l'en-tête Host. */
  baseUrl: string | null;
}

/** Pages publiques : les seules proposées aux moteurs de recherche. Tout le reste demande une connexion ou porte un jeton dans l'adresse. */
const PUBLIC_PATHS = ['/', '/login', '/register', '/status'];

export const isPublicPath = (path: string) => PUBLIC_PATHS.includes(path.replace(/(.)\/$/, '$1'));

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const DEFAULT_DESCRIPTION: Record<string, string> = {
  fr: '{name} : achetez et gérez vos proxies en ligne (trafic, sessions, pays, statistiques).',
  en: '{name}: buy and manage your proxies online (traffic, sessions, countries, statistics).',
  es: '{name}: compra y gestiona tus proxies en línea (tráfico, sesiones, países, estadísticas).',
};

/** Page du panel avec le nonce CSP, la langue, le titre et les balises de référencement. Toutes les valeurs du site sont échappées. */
export function renderIndex(html: string, path: string, nonce: string, m: SiteMeta): string {
  const lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(m.lang) ? m.lang : 'fr';
  const name = escapeHtml(m.name.trim() || 'UHQ Panel OS');
  const description = escapeHtml((m.description.trim() || (DEFAULT_DESCRIPTION[lang.slice(0, 2)] ?? DEFAULT_DESCRIPTION.en).replace('{name}', () => m.name.trim() || 'UHQ Panel OS')).slice(0, 300));
  const head = [`<meta name="csp-nonce" content="${nonce}">`];
  if (isPublicPath(path)) {
    const canonical = m.baseUrl ? escapeHtml(m.baseUrl + (path === '/' ? '/' : path.replace(/\/$/, ''))) : '';
    const logo = /^https?:\/\//i.test(m.logoUrl) ? m.logoUrl : m.baseUrl && m.logoUrl.startsWith('/') ? m.baseUrl + m.logoUrl : '';
    head.push(
      `<meta name="description" content="${description}">`,
      '<meta property="og:type" content="website">',
      `<meta property="og:site_name" content="${name}">`,
      `<meta property="og:title" content="${name}">`,
      `<meta property="og:description" content="${description}">`,
      '<meta name="twitter:card" content="summary">',
    );
    if (canonical) head.push(`<link rel="canonical" href="${canonical}">`, `<meta property="og:url" content="${canonical}">`);
    if (logo) head.push(`<meta property="og:image" content="${escapeHtml(logo)}">`);
  } else {
    head.push('<meta name="robots" content="noindex, nofollow">');
  }
  // Remplacements par fonction : un « $& » dans le nom du site n'est jamais interprété.
  return html
    .replace(/<html lang="[^"]*"/i, () => `<html lang="${lang}"`)
    .replace(/<title>[^<]*<\/title>/i, () => `<title>${name}</title>`)
    .replace(/<head>/i, () => `<head>${head.join('')}`);
}

export function robotsTxt(baseUrl: string | null): string {
  const lines = ['User-agent: *', 'Disallow: /api/', 'Disallow: /docs', 'Disallow: /setup', 'Disallow: /addon-proxy/*/api/', 'Allow: /'];
  if (baseUrl) lines.push('', `Sitemap: ${baseUrl}/sitemap.xml`);
  return lines.join('\n') + '\n';
}

export function sitemapXml(baseUrl: string, paths: string[]): string {
  const urls = paths.map((p) => `  <url><loc>${escapeHtml(baseUrl + p)}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
