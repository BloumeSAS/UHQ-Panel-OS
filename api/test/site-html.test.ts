import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderIndex, robotsTxt, sitemapXml } from '../src/common/utils/site-html.ts';
import { compressedAssets, pickEncoding } from '../src/common/utils/static-assets.ts';
import { parseChangelog, splitNotes } from '../src/modules/about/release-notes.ts';

const HTML = '<!doctype html><html lang="fr"><head><title>UHQ Panel OS</title></head><body></body></html>';
const meta = { name: 'Mon Site', description: '', lang: 'en', logoUrl: '/static/logo.png', baseUrl: 'https://p.test' };

test('page publique : titre, langue, description, adresse canonique', () => {
  const h = renderIndex(HTML, '/', 'N', meta);
  assert.match(h, /<html lang="en"/);
  assert.match(h, /<title>Mon Site<\/title>/);
  assert.match(h, /name="csp-nonce" content="N"/);
  assert.match(h, /<link rel="canonical" href="https:\/\/p\.test\/">/);
  assert.match(h, /og:image" content="https:\/\/p\.test\/static\/logo\.png"/);
  assert.doesNotMatch(h, /noindex/);
});

test('page privée ou à jeton : non indexée, sans adresse canonique', () => {
  for (const p of ['/users', '/share/abc', '/reset-password']) {
    const h = renderIndex(HTML, p, 'N', meta);
    assert.match(h, /noindex, nofollow/);
    assert.doesNotMatch(h, /canonical/);
  }
});

test('valeurs du site échappées, « $& » jamais interprété', () => {
  const h = renderIndex(HTML, '/', 'N', { ...meta, name: '"><script>x</script>$&', lang: '"><b>', logoUrl: 'javascript:alert(1)' });
  assert.doesNotMatch(h, /<script>x/);
  assert.doesNotMatch(h, /javascript:/);
  assert.match(h, /<html lang="fr"/);
  assert.ok(h.includes('$&amp;'));
});

test('robots.txt et sitemap', () => {
  assert.match(robotsTxt('https://p.test'), /Sitemap: https:\/\/p\.test\/sitemap\.xml/);
  assert.doesNotMatch(robotsTxt(null), /Sitemap/);
  assert.match(sitemapXml('https://p.test', ['/', '/status']), /<loc>https:\/\/p\.test\/status<\/loc>/);
});

test('compression : choix de l’encodage, chemins hors du dossier ignorés', async () => {
  assert.equal(pickEncoding('gzip, deflate, br'), 'br');
  assert.equal(pickEncoding('gzip'), 'gzip');
  assert.equal(pickEncoding('br;q=0, gzip;q=0.5'), 'gzip');
  assert.equal(pickEncoding(''), null);
  const mw = compressedAssets('/nulle-part');
  for (const path of ['/assets/../secret.js', '/assets/a/b.js', '/assets/absent.js', '/api/x.js']) {
    let passed = false;
    await mw({ method: 'GET', path, headers: {} }, {}, () => { passed = true; });
    assert.ok(passed, path);
  }
});

test('notes de version en deux langues', () => {
  const r = splitNotes('v2.37.0 — English title', 'Hello\n\n---\n\n<!-- fr: Titre français -->\n## 🇫🇷 Titre français\n\nBonjour\n');
  assert.deepEqual(r.en, { title: 'v2.37.0 — English title', body: 'Hello' });
  assert.deepEqual(r.fr, { title: 'v2.37.0 — Titre français', body: 'Bonjour' });
  assert.equal(splitNotes('v2.0.0', 'Ancien').en, null);
  const m = parseChangelog('# C\n\n## v2.1.x\n\n### v2.1.1 — B\n- b\n\n### v2.1.0\n- a\n## v2.0.x\n### v2.0.9\n- z\n');
  assert.deepEqual(m.get('v2.1.0'), { title: 'v2.1.0', body: '- a' });
  assert.equal(m.size, 3);
});
