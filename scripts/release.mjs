#!/usr/bin/env node
/**
 * Publication d'une version d'UHQ Panel OS — UNE seule commande, toutes les
 * étapes, avec vérifications. À utiliser pour CHAQUE version (humain ou IA) :
 *
 *   node scripts/release.mjs --version 2.4.71 --title "Résumé court" --title-en "Short summary" \
 *     --notes notes.md --notes-en notes.en.md [--docs docs.md] [--docs-en docs.en.md] [--message "fix(x): ..."] [--dry-run]
 *
 *   Tout est publié en FRANÇAIS ET EN ANGLAIS (obligatoire) : release GitHub (anglais puis français), CHANGELOG.md / CHANGELOG.fr.md,
 *   changelog de la doc (/changelog et /en/changelog). Le panel affiche la langue de l'utilisateur (repère « <!-- fr: titre --> »).
 *
 *   --notes    fichier Markdown (FR) = partie française de la release GitHub ; --notes-en = partie anglaise
 *   --docs     fichier Markdown (FR, puces "- ...") = entrée du changelog de la
 *              doc (UHQ-Panel-OS-Docs/changelog.md). Défaut : --notes. --docs-en : idem en anglais.
 *   --message  message du commit (défaut : "chore(release): vX.Y.Z"). Tout ce
 *              qui n'est pas encore commité est inclus dans ce commit.
 *
 * Étapes (chacune sautée si déjà faite → relançable après un échec) :
 *   1. version X.Y.Z dans package.json, api/package.json, web/package.json
 *      (le footer du panel l'affiche) + BUILD MARKER de api/src/main.ts
 *   2. commit + push de main
 *   3. tag vX.Y.Z sur ce commit + push du tag (JAMAIS déplacé s'il existe)
 *   4. release GitHub vX.Y.Z (marquée Latest)
 *   5. entrée dans le changelog de la doc + commit + push du repo Docs
 *   6. vérification finale : le tag DISTANT contient bien la version X.Y.Z
 *      dans les 3 package.json et le BUILD MARKER ; la release existe.
 *
 * Coolify construit depuis les sources : après ce script, il reste UNIQUEMENT
 * à cliquer "Redeploy" dans Coolify, puis vérifier la version dans le footer.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = resolve(ROOT, '..', 'UHQ-Panel-OS-Docs');
const REPO = 'BloumeSAS/UHQ-Panel-OS';
const PKGS = ['package.json', 'api/package.json', 'web/package.json'];
const MAIN_TS = 'api/src/main.ts';
const CO_AUTHOR = process.env.RELEASE_CO_AUTHOR ?? '';

// ------------------------------------------------------------------ helpers
const args = parseArgs(process.argv.slice(2));
const DRY = !!args['dry-run'];
const version = String(args.version ?? '').replace(/^v/, '');
const title = String(args.title ?? '');
const titleEn = typeof args['title-en'] === 'string' ? args['title-en'] : '';
if (!/^\d+\.\d+\.\d+$/.test(version) || !title || !titleEn || !args.notes || !args['notes-en']) {
  fail('Usage : node scripts/release.mjs --version X.Y.Z --title "..." --title-en "..." --notes notes.md --notes-en notes.en.md [--docs docs.md] [--docs-en docs.en.md] [--message "..."] [--dry-run]');
}
const tag = `v${version}`;
const notesPath = resolve(String(args.notes));
const docsPath = resolve(String(args.docs ?? args.notes));
const notesEnPath = resolve(String(args['notes-en']));
const docsEnPath = resolve(String(args['docs-en'] ?? args['notes-en']));
for (const p of [notesPath, docsPath, notesEnPath, docsEnPath]) if (!existsSync(p)) fail(`Fichier introuvable : ${p}`);
const commitMessage = String(args.message ?? `chore(release): ${tag}`);

/** Entrée de cette version en tête d'un changelog (groupe « ## vX.Y.x » créé si besoin) ; null = déjà présente. */
function withEntry(text, entryTitle, bodyPath) {
  const cl = text.replace(/\r\n/g, '\n');
  if (cl.includes(`### ${tag} `) || cl.includes(`### ${tag}\n`)) return null;
  const [maj, min] = version.split('.');
  const group = `## v${maj}.${min}.x`;
  const entry = `### ${tag} — ${entryTitle}\n${readFileSync(bodyPath, 'utf8').replace(/\r\n/g, '\n').trim()}\n- [UHQ Panel OS ${tag}](https://github.com/${REPO}/releases/tag/${tag})\n`;
  const g = cl.indexOf(`${group}\n`);
  if (g >= 0) return `${cl.slice(0, g)}${group}\n\n${entry}\n${cl.slice(g + group.length).trimStart()}`;
  const at = cl.search(/^## v/m);
  if (at < 0) fail('Changelog sans aucune version : format inattendu.');
  return `${cl.slice(0, at)}${group}\n\n${entry}\n${cl.slice(at)}`;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}
function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}
function step(msg) {
  console.log(`\n▶ ${msg}`);
}
function ok(msg) {
  console.log(`  ✓ ${msg}`);
}
function run(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, { cwd: opts.cwd ?? ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function tryRun(cmd, cmdArgs, opts = {}) {
  try {
    return run(cmd, cmdArgs, opts);
  } catch {
    return null;
  }
}
function mutate(desc, fn) {
  if (DRY) console.log(`  (dry-run) ${desc}`);
  else fn();
}
function withCoAuthor(msg) {
  return CO_AUTHOR ? `${msg}\n\n${CO_AUTHOR}` : msg;
}
function cmpVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}
function versionsAt(ref) {
  const out = {};
  for (const p of PKGS) {
    const txt = tryRun('git', ['show', `${ref}:${p}`]);
    out[p] = txt ? JSON.parse(txt).version : null;
  }
  const main = tryRun('git', ['show', `${ref}:${MAIN_TS}`]) ?? '';
  out[MAIN_TS] = (main.match(/BUILD MARKER: panel-os-v([\d.]+)/) ?? [])[1] ?? null;
  return out;
}

// ------------------------------------------------------------------ 0. préconditions
step(`Préconditions pour ${tag}${DRY ? ' (dry-run)' : ''}`);
if (!tryRun('gh', ['auth', 'status'])) fail('gh non authentifié (gh auth login).');
const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch !== 'main') fail(`Branche courante "${branch}" — la publication se fait depuis main.`);
run('git', ['fetch', '--quiet', '--tags', 'origin']);
const behind = Number(run('git', ['rev-list', '--count', 'HEAD..origin/main']));
if (behind > 0) fail(`main est en retard de ${behind} commit(s) sur origin/main — faire git pull d'abord.`);
const remoteTagCommit = (tryRun('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}^{}`]) || tryRun('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) || '').split(/\s+/)[0] || null;
const localTagCommit = tryRun('git', ['rev-list', '-n', '1', tag]);
const tagCommit = remoteTagCommit || localTagCommit;
if (tagCommit) {
  const v = versionsAt(tagCommit);
  const bad = Object.entries(v).filter(([, x]) => x !== version);
  if (bad.length) {
    fail(
      `Le tag ${tag} existe déjà sur un commit où la version n'est PAS ${version} ` +
        `(${bad.map(([f, x]) => `${f}=${x}`).join(', ')}). Ne jamais déplacer un tag publié : ` +
        `publier la version suivante à la place.`,
    );
  }
  ok(`tag ${tag} déjà présent et cohérent (${tagCommit.slice(0, 7)}) → reprise aux étapes suivantes`);
} else {
  const current = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const lastTag = (tryRun('git', ['tag', '--list', 'v*', '--sort=-v:refname']) || '').split('\n')[0]?.replace(/^v/, '');
  for (const ref of [current, lastTag].filter(Boolean)) {
    if (cmpVersion(version, ref) < 0) fail(`${version} est inférieure à la version existante ${ref}.`);
  }
  if (lastTag && cmpVersion(version, lastTag) === 0) fail(`La version ${version} a déjà un tag.`);
  ok(`nouvelle version ${version} (package.json actuel ${current}, dernier tag v${lastTag ?? '—'})`);
}

// ------------------------------------------------------------------ 1-3. version, commit, push, tag
if (!tagCommit) {
  step('Version dans les 3 package.json + BUILD MARKER');
  for (const p of PKGS) {
    const file = join(ROOT, p);
    const json = JSON.parse(readFileSync(file, 'utf8'));
    if (json.version !== version) {
      mutate(`${p} : ${json.version} → ${version}`, () => {
        json.version = version;
        writeFileSync(file, JSON.stringify(json, null, 2) + '\n', 'utf8');
      });
    }
    ok(`${p} = ${version}`);
  }
  const mainFile = join(ROOT, MAIN_TS);
  const mainSrc = readFileSync(mainFile, 'utf8');
  if (!/BUILD MARKER: panel-os-v[\d.]+/.test(mainSrc)) fail(`BUILD MARKER introuvable dans ${MAIN_TS}.`);
  mutate(`BUILD MARKER → panel-os-v${version}`, () =>
    writeFileSync(mainFile, mainSrc.replace(/BUILD MARKER: panel-os-v[\d.]+/, `BUILD MARKER: panel-os-v${version}`), 'utf8'),
  );
  ok(`BUILD MARKER = panel-os-v${version}`);

  // Changelogs du dépôt (anglais et français), inclus dans le commit de la release.
  for (const [file, t, body] of [['CHANGELOG.md', titleEn, docsEnPath], ['CHANGELOG.fr.md', title, docsPath]]) {
    const next = withEntry(readFileSync(join(ROOT, file), 'utf8'), t, body);
    if (next) mutate(file, () => writeFileSync(join(ROOT, file), next, 'utf8'));
    ok(`${file} à jour`);
  }

  step('Commit + push de main');
  mutate('git add -A && git commit', () => {
    run('git', ['add', '-A']);
    if (run('git', ['status', '--porcelain'])) run('git', ['commit', '-q', '-m', withCoAuthor(commitMessage)]);
  });
  mutate('git push origin main', () => run('git', ['push', '-q', 'origin', 'main']));
  ok(`main poussé (${DRY ? 'dry-run' : run('git', ['rev-parse', '--short', 'HEAD'])})`);

  step(`Tag ${tag}`);
  mutate(`git tag ${tag} && git push origin ${tag}`, () => {
    run('git', ['tag', tag]);
    run('git', ['push', '-q', 'origin', tag]);
  });
  ok(`tag ${tag} poussé`);
}

// ------------------------------------------------------------------ 4. release GitHub
step(`Release GitHub ${tag}`);
if (tryRun('gh', ['release', 'view', tag, '-R', REPO, '--json', 'tagName'])) {
  ok('release déjà publiée');
} else {
  mutate(`gh release create ${tag}`, () => {
    const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n').trim();
    const bodyFile = join(mkdtempSync(join(tmpdir(), 'uhq-release-')), 'body.md');
    // Un « > » dans le titre pourrait couper le repère lu par le panel (api/src/modules/about/release-notes.ts).
    writeFileSync(bodyFile, `${read(notesEnPath)}\n\n---\n\n<!-- fr: ${title.replaceAll('>', '›')} -->\n## 🇫🇷 ${title}\n\n${read(notesPath)}\n`, 'utf8');
    run('gh', ['release', 'create', tag, '-R', REPO, '--verify-tag', '--latest', '--title', `${tag} — ${titleEn}`, '--notes-file', bodyFile]);
  });
  ok('release publiée');
}

// ------------------------------------------------------------------ 5. changelog de la doc
step('Changelog de la doc (UHQ-Panel-OS-Docs)');
if (!existsSync(join(DOCS, 'changelog.md'))) {
  console.warn(`  ⚠ ${DOCS}\\changelog.md introuvable — étape sautée (À FAIRE à la main).`);
} else {
  const changed = [];
  for (const [file, t, body] of [['changelog.md', title, docsPath], ['en/changelog.md', titleEn, docsEnPath]]) {
    const next = withEntry(readFileSync(join(DOCS, file), 'utf8'), t, body);
    if (!next) {
      ok(`${file} : entrée déjà présente`);
      continue;
    }
    mutate(`écriture ${file}`, () => writeFileSync(join(DOCS, file), next, 'utf8'));
    changed.push(file);
  }
  if (changed.length) {
    mutate('commit + push de la doc', () => {
      run('git', ['add', ...changed], { cwd: DOCS });
      run('git', ['commit', '-q', '-m', withCoAuthor(`changelog: ${tag} — ${titleEn}`)], { cwd: DOCS });
      run('git', ['push', '-q'], { cwd: DOCS });
    });
    ok('changelogs (français et anglais) publiés');
  }
}

// ------------------------------------------------------------------ 6. vérification finale
step('Vérification finale (état DISTANT)');
if (DRY) {
  ok('dry-run : rien à vérifier');
} else {
  run('git', ['fetch', '--quiet', '--tags', 'origin']);
  const remote = (run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) || '').split(/\s+/)[0];
  if (!remote) fail(`le tag ${tag} n'est pas sur origin.`);
  const v = versionsAt(tag);
  const bad = Object.entries(v).filter(([, x]) => x !== version);
  if (bad.length) fail(`incohérence au tag ${tag} : ${bad.map(([f, x]) => `${f}=${x}`).join(', ')}`);
  ok(`tag ${tag} sur origin, versions cohérentes (${Object.keys(v).join(', ')} = ${version})`);
  const rel = tryRun('gh', ['release', 'view', tag, '-R', REPO, '--json', 'url', '-q', '.url']);
  if (!rel) fail('release introuvable sur GitHub.');
  ok(`release : ${rel}`);
  const unpushed = Number(run('git', ['rev-list', '--count', 'origin/main..HEAD']));
  if (unpushed > 0) fail(`${unpushed} commit(s) local(aux) non poussé(s).`);
  ok('main à jour sur origin');
  console.log(`\n✅ ${tag} publiée. Reste à faire : "Redeploy" dans Coolify, puis vérifier "v${version}" dans le footer du panel.\n`);
}
