# Banc d'essai VPN dans Docker (règle : tout test VPN passe par là)

Image jetable avec sing-box : `docker build -t uhqtest-singbox api/test-docker/vpn`.

1. **Mémoire / démarrage** (vrai `VpnService`, vraie base, N faux serveurs Shadowsocks) — dans l'image du panel, avec une base de test
   JETABLE (sa table des proxies est vidée) :
   `docker build -t uhqtest-panel .`, un réseau `uhqtest-net` + un `postgres:16-alpine` nommé `uhqtest-db` (`POSTGRES_PASSWORD=x`), puis
   `docker run --rm --network uhqtest-net --add-host ip-api.com:127.0.0.1 -e DATABASE_URL=postgresql://postgres:x@uhqtest-db:5432/postgres -e NODE_PATH=/app/node_modules -e DATA_DIR=/tmp -e N=500 -e SHARD=100 -v "<ce dossier>:/t:ro" --user root --entrypoint sh uhqtest-panel -c "npx prisma db push --skip-generate && node /t/harness.cjs"`
   (`SHARD=1` = ancien comportement ; `MAXT`, `ROTATE`, `SOAK`, `KILL=1` pour la rotation et la reprise après arrêt d'un processus).
   Même commande avec `node /t/import.cjs` : un import à la main pendant que 5 000 liens morts sont en file (délai avant connexion,
   doublons, plafond atteint). Variables `LIVE`, `BACKLOG`, `SHARD`.
2. **Panel complet** : `docker build -t uhqtest-panel .`, réseau + `postgres:16-alpine` + `farm.cjs` (faux VPN) + le panel (`SETUP_TOKEN=off`), puis
   `python e2e.py <ip de la ferme> 500` (installation, import, attente des tunnels, création d'un compte proxy) et des `curl -x` via le port proxy.
Nettoyer ensuite : `docker rm -f uhqtest-*`, `docker network rm uhqtest-net`. Ne jamais toucher aux conteneurs `uhq-demo-*`, `uhqrec-*`, `bcrec-*`, `bloumeid-*`.
