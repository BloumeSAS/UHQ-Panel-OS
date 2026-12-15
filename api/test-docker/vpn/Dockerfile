FROM node:22-alpine
ARG SINGBOX_VERSION=1.14.4
RUN apk add --no-cache curl tar procps \
 && curl -fsSL "https://github.com/SagerNet/sing-box/releases/download/v${SINGBOX_VERSION}/sing-box-${SINGBOX_VERSION}-linux-amd64-musl.tar.gz" -o /tmp/sb.tgz \
 && tar -xzf /tmp/sb.tgz -C /tmp && mv /tmp/sing-box-*/sing-box /usr/local/bin/sing-box && rm -rf /tmp/sb.tgz /tmp/sing-box-* && sing-box version | head -1
