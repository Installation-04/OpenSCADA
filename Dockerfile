# syntax=docker/dockerfile:1
# OpenSCADA — multi-stage image (build -> small Node runtime, non-root).

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV PNPM_HOME=/pnpm CI=true
WORKDIR /src
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile \
 && pnpm build \
 && pnpm --filter @openscada/cli deploy --prod --legacy /out \
 && cp -r packages/web/dist /out/web \
 && cp -r examples /out/examples

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
LABEL org.opencontainers.image.title="OpenSCADA" \
      org.opencontainers.image.description="Open source, modular, vendor-neutral web SCADA/HMI" \
      org.opencontainers.image.source="https://github.com/Installation-04/OpenSCADA" \
      org.opencontainers.image.licenses="Apache-2.0"
ENV NODE_ENV=production \
    OPENSCADA_HOST=0.0.0.0 \
    OPENSCADA_PORT=8080 \
    OPENSCADA_WEB_ROOT=/app/web \
    OPENSCADA_DATA_DIR=/data
WORKDIR /app
COPY --from=build /out /app
COPY docker/entrypoint.sh /usr/local/bin/openscada-entrypoint
RUN chmod 0755 /usr/local/bin/openscada-entrypoint \
 && ln -s /app/dist/bin.js /usr/local/bin/openscada \
 && chmod 0755 /app/dist/bin.js \
 && mkdir -p /project /data \
 && chown -R node:node /project /data
USER node
VOLUME ["/project", "/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "/app/dist/bin.js", "healthcheck"]
ENTRYPOINT ["openscada-entrypoint"]
CMD ["start", "/project"]
