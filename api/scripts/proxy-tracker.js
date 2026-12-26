#!/usr/bin/env node
/**
 * proxy-tracker.js — script de TEST autonome (aucune dépendance npm).
 *
 * Envoie N requêtes à travers le proxy UHQ.Monster et "tracke" l'utilisateur :
 *   • côté client : IP de sortie + pays (rotation), latence, taux de succès, octets reçus
 *   • côté serveur (optionnel, si --admin) : conso GB + threads actifs via l'API admin
 *
 * Lancer :
 *   node scripts/proxy-tracker.js --user u_Jy7Qnscx --pass V19ThkC7CDyuGiyp -n 20 -c 5
 *
 * Options :
 *   --host <h>      hôte du proxy            (def: prx.uhq.monster)
 *   --port <p>      port du proxy            (def: 990)
 *   --user <u>      username proxy           (REQUIS)
 *   --pass <p>      password proxy           (REQUIS)
 *   --session <s>   id de session sticky     (def: aucune — IP rotative)
 *   --country <cc>  filtre pays (ex: FR,US)  (def: aucun)
 *   --target <url>  URL cible                (def: http://ip-api.com/json)
 *   -n <N>          nombre de requêtes       (def: 10)
 *   -c <N>          concurrence              (def: 3)
 *   --admin <pass>  ADMIN_PASSWORD → active le tracking serveur
 *   --api <url>     base de l'API admin      (def: https://prx.uhq.monster)
 *   --verbose       affiche chaque requête
 *
 *   --- mode SOAK (endurance, longue durée) ---
 *   --soak          active le mode endurance (1 requête à intervalle régulier)
 *   --interval <d>  délai entre requêtes     (def: 60 = 1 req/min ; ex: 30s, 5m)
 *   --duration <d>  durée totale             (def: 0 = infini, Ctrl+C pour stopper)
 *                   accepte un suffixe s/m/h (ex: 90s, 30m, 2h)
 *
 * NB : par défaut la cible est en HTTP (ip-api.com expose /json en clair), ce qui
 * permet aussi de lire l'IP de sortie dans le champ JSON "query". Les cibles HTTPS
 * sont gérées via un tunnel CONNECT + TLS.
 */

'use strict';
const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');
const { URL } = require('url');

// ----- parsing des arguments -------------------------------------------------
function parseArgs(argv) {
  const a = {
    host: 'prx.uhq.monster',
    port: 990,
    user: null,
    pass: null,
    session: null,
    country: null,
    target: 'http://ip-api.com/json',
    n: 10,
    c: 3,
    admin: null,
    api: 'https://prx.uhq.monster',
    verbose: false,
    soak: false,
    interval: 60,
    duration: 0,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    switch (k) {
      case '--host': a.host = next(); break;
      case '--port': a.port = Number(next()); break;
      case '--user': a.user = next(); break;
      case '--pass': a.pass = next(); break;
      case '--session': a.session = next(); break;
      case '--country': a.country = next(); break;
      case '--target': a.target = next(); break;
      case '-n': a.n = Number(next()); break;
      case '-c': a.c = Number(next()); break;
      case '--admin': a.admin = next(); break;
      case '--api': a.api = next(); break;
      case '--verbose': a.verbose = true; break;
      case '--soak': a.soak = true; break;
      case '--interval': a.interval = parseDuration(next()); break;
      case '--duration': a.duration = parseDuration(next()); break;
      case '--help': case '-h': printHelpAndExit(); break;
      default:
        console.error(`Option inconnue : ${k}`);
        printHelpAndExit(1);
    }
  }
  if (!a.user || !a.pass) {
    console.error('Erreur : --user et --pass sont requis.\n');
    printHelpAndExit(1);
  }
  return a;
}

function printHelpAndExit(code = 0) {
  console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(2, 38).join('\n').replace(/\*\/?/g, ''));
  process.exit(code);
}

// ----- credentials proxy (format user[:session][:country]:pass) --------------
function buildProxyAuth(a) {
  // Le serveur lit l'username de façon POSITIONNELLE : user[:session[:country]].
  // Le pays doit donc être en 3e position — si on veut un pays sans session,
  // il faut une session vide (user::FR), sinon "FR" serait pris pour la session.
  const parts = [a.user];
  if (a.country) {
    parts.push(a.session || ''); // slot session (vide si non fourni)
    parts.push(a.country);
  } else if (a.session) {
    parts.push(a.session);
  }
  const userField = parts.join(':');
  return 'Basic ' + Buffer.from(`${userField}:${a.pass}`).toString('base64');
}

// ----- une requête à travers le proxy ----------------------------------------
// Renvoie { ok, status, ms, bytes, body, error }
function requestThroughProxy(a, auth) {
  const target = new URL(a.target);
  const isHttps = target.protocol === 'https:';
  const started = process.hrtime.bigint();
  const done = (res) => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    return { ms: Math.round(ms * 10) / 10, ...res };
  };

  if (!isHttps) {
    // HTTP : on parle au proxy en forme absolue (GET http://host/path)
    return new Promise((resolve) => {
      const req = http.request(
        {
          host: a.host,
          port: a.port,
          method: 'GET',
          path: a.target, // URL absolue → le proxy route
          headers: {
            Host: target.host,
            'Proxy-Authorization': auth,
            'User-Agent': 'uhq-proxy-tracker/1.0',
            'Proxy-Connection': 'close',
            Accept: '*/*',
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (d) => chunks.push(d));
          res.on('end', () => {
            const body = Buffer.concat(chunks);
            resolve(done({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, bytes: body.length, body: body.toString('utf8') }));
          });
        },
      );
      req.setTimeout(15000, () => req.destroy(new Error('timeout')));
      req.on('error', (e) => resolve(done({ ok: false, status: 0, bytes: 0, body: '', error: e.message })));
      req.end();
    });
  }

  // HTTPS : tunnel CONNECT puis TLS
  return new Promise((resolve) => {
    const socket = net.connect(a.port, a.host);
    let settled = false;
    const finish = (res) => { if (settled) return; settled = true; resolve(done(res)); };
    socket.setTimeout(15000, () => { socket.destroy(); finish({ ok: false, status: 0, bytes: 0, body: '', error: 'timeout' }); });
    socket.once('error', (e) => finish({ ok: false, status: 0, bytes: 0, body: '', error: e.message }));
    socket.once('connect', () => {
      const port = target.port || 443;
      socket.write(`CONNECT ${target.hostname}:${port} HTTP/1.1\r\nHost: ${target.hostname}:${port}\r\nProxy-Authorization: ${auth}\r\n\r\n`);
      let head = Buffer.alloc(0);
      const onData = (d) => {
        head = Buffer.concat([head, d]);
        const idx = head.indexOf('\r\n\r\n');
        if (idx === -1) return;
        socket.removeListener('data', onData);
        const status = parseInt((head.toString('latin1').match(/HTTP\/\d\.\d\s+(\d+)/) || [])[1], 10);
        if (status !== 200) return finish({ ok: false, status, bytes: 0, body: '', error: `CONNECT ${status}` });
        const tlsSock = tls.connect({ socket, servername: target.hostname, rejectUnauthorized: false }, () => {
          tlsSock.write(`GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\nUser-Agent: uhq-proxy-tracker/1.0\r\nConnection: close\r\nAccept: */*\r\n\r\n`);
        });
        const chunks = [];
        tlsSock.on('data', (c) => chunks.push(c));
        tlsSock.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const sep = raw.indexOf('\r\n\r\n');
          const statusLine = raw.slice(0, raw.indexOf('\r\n'));
          const code = parseInt((statusLine.match(/HTTP\/\d\.\d\s+(\d+)/) || [])[1], 10) || 0;
          const body = sep >= 0 ? raw.slice(sep + 4) : raw;
          finish({ ok: code >= 200 && code < 400, status: code, bytes: Buffer.byteLength(body), body });
        });
        tlsSock.on('error', (e) => finish({ ok: false, status: 0, bytes: 0, body: '', error: e.message }));
      };
      socket.on('data', onData);
    });
  });
}

// ----- extraction IP/pays de sortie (si la cible est ip-api.com) -------------
function parseExit(body) {
  try {
    const j = JSON.parse(body);
    if (j && j.query) return { ip: j.query, country: j.countryCode || j.country || '?' };
  } catch { /* corps non-JSON (proxy douteux) */ }
  return null;
}

// ----- appel API admin (tracking serveur) ------------------------------------
function adminGet(apiBase, path, adminPass) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, apiBase);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      u,
      { method: 'GET', headers: { Authorization: 'Basic ' + Buffer.from(`admin:${adminPass}`).toString('base64') }, rejectUnauthorized: false },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch (e) { reject(new Error(`réponse non-JSON (${res.statusCode})`)); }
        });
      },
    );
    req.setTimeout(10000, () => req.destroy(new Error('timeout API')));
    req.on('error', reject);
    req.end();
  });
}

async function resolveSubUserId(a) {
  const list = await adminGet(a.api, '/api/v1/sub-user/list', a.admin);
  const items = (list && (list.data || list.proxies || list.users)) || [];
  const found = items.find((x) => x.username === a.user || x.user === a.user);
  if (!found) throw new Error(`username ${a.user} introuvable dans sub-user/list`);
  return found.id;
}

async function getUsageById(a, id) {
  const stat = await adminGet(a.api, `/api/v1/sub-user/usage-stat/get?id=${encodeURIComponent(id)}`, a.admin);
  return stat.data || stat;
}

async function fetchServerUsage(a) {
  // résout l'id du sous-utilisateur depuis son username, puis lit usage-stat
  try {
    const id = await resolveSubUserId(a);
    return await getUsageById(a, id);
  } catch (e) {
    return { error: e.message };
  }
}

// "60" | "30s" | "5m" | "2h" → secondes
function parseDuration(s) {
  if (s == null) return 0;
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*([smh]?)$/i);
  if (!m) { console.error(`Durée invalide : ${s}`); process.exit(1); }
  const v = parseFloat(m[1]);
  const mult = { s: 1, m: 60, h: 3600, '': 1 }[m[2].toLowerCase()];
  return Math.round(v * mult);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// attend jusqu'à ms mais sort tôt si shouldStop() devient vrai (Ctrl+C / fin de durée)
async function sleepInterruptible(ms, shouldStop) {
  const step = 250;
  let waited = 0;
  while (waited < ms) {
    if (shouldStop()) return;
    await sleep(Math.min(step, ms - waited));
    waited += step;
  }
}

// ----- stats utilitaires -----------------------------------------------------
function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}
function fmtBytes(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(2)} MB`;
  return `${(b / 1024 ** 3).toFixed(3)} GB`;
}

// ----- pool de concurrence ---------------------------------------------------
async function runPool(total, concurrency, worker) {
  const results = new Array(total);
  let next = 0;
  async function lane() {
    while (true) {
      const i = next++;
      if (i >= total) return;
      results[i] = await worker(i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, lane));
  return results;
}

// ----- mode SOAK (endurance) -------------------------------------------------
async function soakMode(a, auth) {
  console.log('═'.repeat(64));
  console.log(' UHQ.Monster — Proxy Tracker  [MODE SOAK / endurance]');
  console.log('═'.repeat(64));
  console.log(` Proxy    : ${a.host}:${a.port}`);
  console.log(` User     : ${a.user}${a.session ? `  (session=${a.session})` : '  (IP rotative)'}${a.country ? `  pays=${a.country}` : ''}`);
  console.log(` Cible    : ${a.target}`);
  console.log(` Intervalle: 1 requête / ${a.interval}s`);
  console.log(` Durée    : ${a.duration > 0 ? `${a.duration}s` : 'infinie (Ctrl+C pour arrêter)'}`);
  console.log('─'.repeat(64));

  // résolution serveur (id + snapshot de départ)
  let serverId = null;
  let beforeBytes = null;
  if (a.admin) {
    try {
      serverId = await resolveSubUserId(a);
      const u = await getUsageById(a, serverId);
      beforeBytes = typeof u.total_bytes === 'number' ? u.total_bytes : null;
    } catch (e) {
      console.log(` [serveur] indisponible (${e.message}) — tracking serveur désactivé`);
    }
  }

  const startedAt = Date.now();
  const endAt = a.duration > 0 ? startedAt + a.duration * 1000 : Infinity;
  let stop = false;
  process.on('SIGINT', () => {
    if (stop) process.exit(130); // 2e Ctrl+C → sortie immédiate
    stop = true;
    console.log('\n  ⏹  arrêt demandé — résumé en cours…');
  });

  const agg = { count: 0, ok: 0, fail: 0, lat: [], bytes: 0, ips: new Set(), byCountry: {}, errKinds: {} };
  let lastIp = null;
  let ipChanges = 0;
  let tick = 0;

  while (!stop && Date.now() < endAt) {
    tick++;
    const r = await requestThroughProxy(a, auth);
    r.exit = r.ok ? parseExit(r.body) : null;
    agg.count++;
    if (r.ok) {
      agg.ok++;
      agg.lat.push(r.ms);
      if (r.exit) {
        agg.ips.add(r.exit.ip);
        agg.byCountry[r.exit.country] = (agg.byCountry[r.exit.country] ?? 0) + 1;
        if (lastIp && r.exit.ip !== lastIp) ipChanges++;
        lastIp = r.exit.ip;
      }
    } else {
      agg.fail++;
      const k = r.error || `HTTP ${r.status}`;
      agg.errKinds[k] = (agg.errKinds[k] ?? 0) + 1;
    }
    agg.bytes += r.bytes || 0;

    const ts = new Date().toTimeString().slice(0, 8);
    const exit = r.exit ? `${r.exit.ip} [${r.exit.country}]` : (r.error || `HTTP ${r.status}`);
    const rate = ((agg.ok / agg.count) * 100).toFixed(0);
    const elapsedMin = ((Date.now() - startedAt) / 60000).toFixed(1);
    console.log(
      `[${ts}] #${String(tick).padStart(4)} ${r.ok ? 'OK ' : 'ERR'} ${String(r.ms).padStart(7)}ms ` +
      `${fmtBytes(r.bytes).padStart(9)}  ${exit.padEnd(24)} | ok ${agg.ok}/${agg.count} (${rate}%) | ${elapsedMin}min`,
    );

    // état serveur périodique (toutes les 5 requêtes)
    if (serverId && tick % 5 === 0) {
      try {
        const u = await getUsageById(a, serverId);
        console.log(`         ↳ serveur: ${u.gb_used} GB cumulés • ${u.active_threads}/${u.threads_limit} threads actifs`);
      } catch { /* on continue */ }
    }

    if (stop || Date.now() >= endAt) break;
    await sleepInterruptible(a.interval * 1000, () => stop || Date.now() >= endAt);
  }

  // ----- résumé final -----
  const lat = agg.lat.slice().sort((x, y) => x - y);
  const totalMin = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log('─'.repeat(64));
  console.log(' RÉSUMÉ SOAK');
  console.log('─'.repeat(64));
  console.log(` Durée réelle   : ${totalMin} min  •  ${agg.count} requêtes`);
  console.log(` Succès         : ${agg.ok}/${agg.count}  (${agg.count ? ((agg.ok / agg.count) * 100).toFixed(1) : 0} %)`);
  console.log(` Échecs         : ${agg.fail}`);
  for (const [k, v] of Object.entries(agg.errKinds).sort((x, y) => y[1] - x[1])) console.log(`    ↳ ${v}× ${k}`);
  if (lat.length) {
    console.log(` Latence (ms)   : min ${lat[0]} | p50 ${pct(lat, 50)} | p95 ${pct(lat, 95)} | max ${lat[lat.length - 1]}`);
  }
  console.log(` Octets reçus   : ${fmtBytes(agg.bytes)}`);
  console.log(` IPs de sortie  : ${agg.ips.size} unique(s) • ${ipChanges} changement(s) d'IP`);
  if (a.session) {
    console.log(`    → session sticky : ${agg.ips.size === 1 ? 'OK (IP stable ✅)' : `instable (${agg.ips.size} IPs ⚠️)`}`);
  }
  if (Object.keys(agg.byCountry).length) {
    const dist = Object.entries(agg.byCountry).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${c}:${n}`).join('  ');
    console.log(` Pays           : ${dist}`);
  }

  if (serverId) {
    try {
      await sleep(6000); // laisse le flush 5s s'exécuter
      const after = await getUsageById(a, serverId);
      console.log('─'.repeat(64));
      console.log(' TRACKING SERVEUR (API admin)');
      console.log('─'.repeat(64));
      console.log(` GB consommés (cumul) : ${after.gb_used}`);
      console.log(` Threads actifs       : ${after.active_threads}/${after.threads_limit}`);
      if (beforeBytes !== null && typeof after.total_bytes === 'number') {
        console.log(` Δ sur ce soak        : ${fmtBytes(Math.max(0, after.total_bytes - beforeBytes))} comptabilisés serveur`);
      }
    } catch (e) {
      console.log(` [serveur] usage final indisponible (${e.message})`);
    }
  }
  console.log('═'.repeat(64));
  process.exit(agg.count > 0 && agg.fail === agg.count ? 1 : 0);
}

// ----- main ------------------------------------------------------------------
(async () => {
  const a = parseArgs(process.argv);
  const auth = buildProxyAuth(a);

  // mode endurance : 1 requête à intervalle régulier sur une durée
  if (a.soak) {
    await soakMode(a, auth);
    return;
  }

  console.log('═'.repeat(64));
  console.log(' UHQ.Monster — Proxy Tracker');
  console.log('═'.repeat(64));
  console.log(` Proxy   : ${a.host}:${a.port}`);
  console.log(` User    : ${a.user}${a.session ? `  (session=${a.session})` : '  (IP rotative)'}${a.country ? `  pays=${a.country}` : ''}`);
  console.log(` Cible   : ${a.target}`);
  console.log(` Requêtes: ${a.n}  •  Concurrence: ${a.c}`);
  console.log('─'.repeat(64));

  // snapshot serveur AVANT
  let before = null;
  if (a.admin) {
    try { before = await fetchServerUsage(a); }
    catch (e) { console.log(` [serveur] usage avant : indisponible (${e.message})`); }
  }

  const t0 = Date.now();
  const results = await runPool(a.n, a.c, async (i) => {
    const r = await requestThroughProxy(a, auth);
    r.exit = r.ok ? parseExit(r.body) : null;
    if (a.verbose) {
      const tag = r.ok ? 'OK ' : 'ERR';
      const exit = r.exit ? `${r.exit.ip} [${r.exit.country}]` : (r.error || `HTTP ${r.status}`);
      console.log(`  #${String(i + 1).padStart(3)}  ${tag}  ${String(r.ms).padStart(7)}ms  ${fmtBytes(r.bytes).padStart(9)}  ${exit}`);
    }
    return r;
  });
  const elapsed = (Date.now() - t0) / 1000;

  // agrégats client
  const ok = results.filter((r) => r.ok);
  const fail = results.filter((r) => !r.ok);
  const lat = ok.map((r) => r.ms).sort((x, y) => x - y);
  const totalBytes = results.reduce((s, r) => s + (r.bytes || 0), 0);
  const exits = ok.map((r) => r.exit).filter(Boolean);
  const uniqIps = new Set(exits.map((e) => e.ip));
  const byCountry = {};
  for (const e of exits) byCountry[e.country] = (byCountry[e.country] ?? 0) + 1;
  const errKinds = {};
  for (const r of fail) { const k = r.error || `HTTP ${r.status}`; errKinds[k] = (errKinds[k] ?? 0) + 1; }

  console.log('─'.repeat(64));
  console.log(' RÉSULTAT (côté client)');
  console.log('─'.repeat(64));
  console.log(` Succès        : ${ok.length}/${a.n}  (${((ok.length / a.n) * 100).toFixed(1)} %)`);
  console.log(` Échecs        : ${fail.length}`);
  if (Object.keys(errKinds).length) {
    for (const [k, v] of Object.entries(errKinds).sort((x, y) => y[1] - x[1])) console.log(`    ↳ ${v}× ${k}`);
  }
  console.log(` Durée totale  : ${elapsed.toFixed(1)}s  (${(a.n / elapsed).toFixed(1)} req/s)`);
  if (lat.length) {
    console.log(` Latence (ms)  : min ${lat[0]} | p50 ${pct(lat, 50)} | p95 ${pct(lat, 95)} | max ${lat[lat.length - 1]}`);
  }
  console.log(` Octets reçus  : ${fmtBytes(totalBytes)}`);
  console.log(` IPs de sortie : ${uniqIps.size} unique(s) sur ${exits.length} réponse(s) lisibles`);
  if (Object.keys(byCountry).length) {
    const dist = Object.entries(byCountry).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${c}:${n}`).join('  ');
    console.log(` Pays          : ${dist}`);
  }
  if (uniqIps.size > 0 && uniqIps.size <= 10) {
    console.log(` Détail IPs    : ${[...uniqIps].join(', ')}`);
  }

  // snapshot serveur APRÈS + delta
  if (a.admin) {
    try {
      // le TrafficService flush en base toutes les 5s — on patiente un cycle
      // pour que les octets de ce test soient comptabilisés côté serveur.
      console.log(' [serveur] attente du flush de conso (6s)…');
      await new Promise((r) => setTimeout(r, 6000));
      const after = await fetchServerUsage(a);
      console.log('─'.repeat(64));
      console.log(' TRACKING SERVEUR (API admin)');
      console.log('─'.repeat(64));
      if (after && !after.error) {
        console.log(` GB consommés (cumul) : ${after.gb_used}`);
        console.log(` Threads actifs       : ${after.active_threads} / ${after.threads_limit}`);
        if (before && !before.error && typeof before.total_bytes === 'number') {
          const delta = (after.total_bytes - before.total_bytes);
          console.log(` Δ sur ce test        : ${fmtBytes(Math.max(0, delta))} comptabilisés serveur`);
        }
      } else {
        console.log(` indisponible : ${after && after.error}`);
      }
    } catch (e) {
      console.log(` [serveur] usage après : indisponible (${e.message})`);
    }
  } else {
    console.log('─'.repeat(64));
    console.log(' Astuce : ajoute --admin <ADMIN_PASSWORD> pour le tracking serveur (GB, threads).');
  }
  console.log('═'.repeat(64));

  process.exit(fail.length === a.n ? 1 : 0);
})();
