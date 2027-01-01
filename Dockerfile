# syntax=docker/dockerfile:1.6
# ---------------------------------------------------------------
# UHQ Panel OS — multi-stage Dockerfile (image unique)
# Stage 1 (web-builder)   : build le panel React (web/ → web/dist)
# Stage 2 (addons-builder): clone + build les addons officiels "embarqués"
#                           (ceux qui déclarent bundlePort dans addons.json)
# Stage 3 (builder)       : install deps, generate Prisma client, build TS
# Stage 4 (runner)        : runtime Alpine minimal (API + proxy + panel + addons)
# ---------------------------------------------------------------

# ----- Stage 1 : panel React ------------------------------------
FROM node:22-alpine AS web-builder
WORKDIR /web
COPY web/package*.json ./
RUN npm install --no-audit --no-fund --legacy-peer-deps
COPY web/ ./
RUN npm run build


# ----- Stage 2 : addons officiels embarqués ("bundlePort" dans addons.json) --
# Ajouter un futur addon officiel embarqué = ajouter une entrée avec
# "bundlePort" + "repository" dans addons/addons.json — RIEN à changer ici,
# le script boucle dynamiquement sur ce fichier (voir addons/build-bundled.sh).
FROM node:22-alpine AS addons-builder
RUN apk add --no-cache git jq
WORKDIR /addons-build
COPY addons/addons.json addons/build-bundled.sh ./
RUN chmod +x build-bundled.sh && ./build-bundled.sh


# ----- Stage 3 : backend NestJS (dossier api/) ------------------
FROM node:22-alpine AS builder
WORKDIR /app

# Prisma needs OpenSSL at build time to download the correct engine
RUN apk add --no-cache openssl

# Install ALL deps (dev included) — needed to compile TS
COPY api/package*.json ./
COPY api/prisma ./prisma
RUN npm install --no-audit --no-fund --legacy-peer-deps

# Generate the Prisma client against the schema
RUN npx prisma generate

# Copy the rest and build
COPY api/tsconfig*.json api/nest-cli.json ./
COPY api/src ./src
COPY api/static ./static
RUN npm run build

# Drop dev dependencies — keeps the runtime image lean
RUN npm prune --production --legacy-peer-deps


# ----- Stage 4 : runner -----------------------------------------
# ----- Stage : sing-box (client V2Ray / VLESS / VMess / Trojan / Shadowsocks / WireGuard / Hysteria2, SANS privilèges) -----
FROM alpine:3.25 AS singbox
ARG TARGETARCH
ARG SINGBOX_VERSION=1.14.4
# Empreintes publiées par GitHub pour cette version : à changer avec SINGBOX_VERSION.
ARG SINGBOX_SHA256_AMD64=8f7c5f0651238850d96a0e488e5473cd77ec1a0098f63942e943f475a12057ca
ARG SINGBOX_SHA256_ARM64=b95e25f921dc5e17a4cf13327243d1177642c7e35425bf5372862c477c359f56
RUN apk add --no-cache curl tar  && case "${TARGETARCH:-amd64}" in arm64) A=arm64; S=${SINGBOX_SHA256_ARM64};; *) A=amd64; S=${SINGBOX_SHA256_AMD64};; esac  && curl -fsSL "https://github.com/SagerNet/sing-box/releases/download/v${SINGBOX_VERSION}/sing-box-${SINGBOX_VERSION}-linux-${A}-musl.tar.gz" -o /tmp/sb.tgz  && echo "$S  /tmp/sb.tgz" | sha256sum -c -  && tar -xzf /tmp/sb.tgz -C /tmp && mv /tmp/sing-box-*/sing-box /sing-box && chmod +x /sing-box

# Alpine 3.22 : dernière version qui fournit postgresql16 (restauration de sauvegardes PGDATA 16) ; node:22-alpine flottant est passé à 3.25.
FROM node:22-alpine3.22 AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8000
# Dossier de config runtime persistante (lien base saisi au setup, etc.)
ENV DATA_DIR=/app/data
# Increase the per-process file descriptor ceiling. The proxy engine
# holds thousands of concurrent sockets.
ENV UV_THREADPOOL_SIZE=16

# OpenSSL for the Prisma engine, curl for the HEALTHCHECK.
# postgresql16 (+ client) : UNIQUEMENT pour la restauration d'une sauvegarde depuis /setup
# (instance temporaire sur le dossier de données + pg_dump/psql) — jamais lancé en service.
RUN apk add --no-cache openssl curl postgresql16 postgresql16-client

# Utilisateur non-root, ids FIXES (100:101 = ceux des images précédentes : les volumes de données existants leur appartiennent).
# Créé AVANT les paquets qui ajoutent des utilisateurs système (openvpn) pour que les ids ne se décalent jamais.
RUN addgroup -S -g 101 app && adduser -S -u 100 -G app app

# VPN dans les catégories de proxies : OpenVPN (tunnel noyau, nécessite NET_ADMIN + /dev/net/tun — voir docker-compose.yml) et iproute2
# (routage par adresse source : chaque tunnel a SON IP de sortie). Le panel tourne en non-root : il appelle UNIQUEMENT l'aide ci-dessous
# via sudo (sous-commandes et arguments validés — cf. api/docker/uhq-vpn-helper.sh).
RUN apk add --no-cache openvpn iproute2 sudo
COPY api/docker/uhq-vpn-helper.sh /usr/local/bin/uhq-vpn-helper
RUN sed -i 's/\r$//' /usr/local/bin/uhq-vpn-helper \
 && chown root:root /usr/local/bin/uhq-vpn-helper && chmod 755 /usr/local/bin/uhq-vpn-helper \
 && echo 'app ALL=(root) NOPASSWD: /usr/local/bin/uhq-vpn-helper' > /etc/sudoers.d/uhq-vpn && chmod 440 /etc/sudoers.d/uhq-vpn
COPY --from=singbox /sing-box /usr/local/bin/sing-box

# Non-root user (good hygiene + Coolify-friendly)
# Dossier de données inscriptible par l'utilisateur non-root (monté en volume).
RUN mkdir -p /app/data && chown app:app /app/data

COPY --from=builder --chown=app:app /app/node_modules ./node_modules
COPY --from=builder --chown=app:app /app/dist ./dist
COPY --from=builder --chown=app:app /app/prisma ./prisma
COPY --from=builder --chown=app:app /app/static ./static
COPY --from=builder --chown=app:app /app/package*.json ./
# Panel React buildé — servi en statique par NestJS (ServeStaticModule → web/dist).
COPY --from=web-builder --chown=app:app /web/dist ./web/dist

# Registre + addons officiels embarqués (out/<slug>/ pour chaque entrée avec
# bundlePort — vide si aucun n'en déclare). Lus par BundledAddonsService pour
# savoir ce qui est réellement disponible à activer dans CETTE image.
COPY --from=addons-builder --chown=app:app /addons-build/addons.json ./addons/addons.json
COPY --from=addons-builder --chown=app:app /addons-build/out ./addons/bundled
# Dossier de données des addons embarqués (fichiers wallet-data.json etc.),
# persistant via le même volume /app/data que le panel.
RUN mkdir -p /app/data/addons && chown app:app /app/data/addons

USER app

# Only EXPOSE the HTTP API port. The TCP proxy on 990 is still listened on
# by Node and published to the host via the compose `ports:` mapping, but
# we deliberately HIDE it from Docker's exposed-ports metadata so Traefik
# auto-detects the right port for HTTP routing without ambiguity.
#
# (When two ports are exposed AND Coolify's SERVICE_FQDN_<NAME>_<PORT> magic
# var fails to emit the loadbalancer.server.port label — which happens in
# some Coolify versions — Traefik silently picks the wrong port and returns
# 504 because it speaks HTTP to a TCP-only listener.)
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/health || exit 1

# `prisma db push` compares schema.prisma to the live database and applies
# any drift idempotently (no-op if nothing changed). Safer than migrate
# deploy when starting from a DB that already has the right tables but no
# migration history — which is our case (the original FastAPI app populated
# the schema). The `--skip-generate` flag avoids regenerating the client
# (already done at build time); `--accept-data-loss` only kicks in if a
# field shrinks, and it suppresses the otherwise-blocking interactive prompt.
# `prisma db push` applique le schéma SI la base est joignable. On ne bloque PAS
# le démarrage en cas d'échec : sans base configurée, l'app démarre quand même
# pour servir l'assistant de configuration (puis l'app applique le schéma à la
# saisie du lien). Avec une base présente (env/compose), le push s'exécute.
# `exec` : garantit que node REMPLACE le shell (PID 1) et reçoit le SIGTERM
# de `docker stop`/redeploy (busybox ash le fait déjà implicitement, pas
# d'autres shells). En PID 1, un signal sans handler est ignoré : c'est
# `app.enableShutdownHooks()` (main.ts) qui installe le handler — sans lui,
# node était tué par SIGKILL au bout de 10s, sans écrire le trafic en mémoire.
CMD ["sh", "-c", "npx prisma db push --skip-generate --accept-data-loss || echo 'DB non configurée — démarrage en mode configuration'; exec node dist/main.js"]
