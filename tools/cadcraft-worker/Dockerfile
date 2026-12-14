FROM node:22-bookworm-slim

ARG CADCRAFT_VERSION=0.21.0
ARG TARGETARCH

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tar \
  && rm -rf /var/lib/apt/lists/* \
  && ARCH_STR=$([ "$TARGETARCH" = "arm64" ] && echo "aarch64" || echo "x86_64") \
  && TAR_NAME="cadcraft-${CADCRAFT_VERSION}-linux-${ARCH_STR}.tar.gz" \
  && curl -fsSL "https://github.com/storytold/cadcraft/releases/download/v${CADCRAFT_VERSION}/${TAR_NAME}" -o "/tmp/${TAR_NAME}" \
  && curl -fsSL "https://github.com/storytold/cadcraft/releases/download/v${CADCRAFT_VERSION}/SHA256SUMS.txt" -o /tmp/SHA256SUMS.txt \
  && cd /tmp && grep " ${TAR_NAME}\$" SHA256SUMS.txt | sha256sum -c - \
  && tar -xzf "/tmp/${TAR_NAME}" -C /tmp \
  && find /tmp -maxdepth 3 -name cadcraft-cli -type f -exec install -m 0755 {} /usr/local/bin/cadcraft-cli \; \
  && rm -rf /tmp/cadcraft* /tmp/SHA256SUMS.txt \
  && cadcraft-cli --version

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.mjs dxf-import-analyzer.mjs ./

ENV NODE_ENV=production
ENV PORT=8789
ENV HOST=0.0.0.0
ENV CADCRAFT_CLI_PATH=/usr/local/bin/cadcraft-cli

EXPOSE 8789

CMD ["node", "server.mjs"]
