// Faux « internet » + N serveurs VPN Shadowsocks (un processus sing-box), écoute sur toutes les interfaces.
const fs = require('fs'), http = require('http'), cp = require('child_process');
const N = Number(process.env.N || 120), BASE = 21000;
http.createServer((req, res) => res.end(req.url.startsWith('/line') ? 'FR\n203.0.113.9\n' : 'ok-from-fake-internet')).listen(80, '127.0.0.1');
const cfg = { log: { level: 'error' }, inbounds: [], outbounds: [{ type: 'direct', tag: 'direct' }] };
for (let i = 0; i < N; i++) cfg.inbounds.push({ type: 'shadowsocks', tag: 's' + i, listen: '0.0.0.0', listen_port: BASE + i, method: 'aes-128-gcm', password: 'pw' + i });
fs.writeFileSync('/tmp/farm.json', JSON.stringify(cfg));
cp.spawn('sing-box', ['run', '-c', '/tmp/farm.json'], { stdio: 'inherit' });
console.log('farm prête', N);
