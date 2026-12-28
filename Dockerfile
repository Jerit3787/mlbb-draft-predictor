FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    UPDATE_IMAGE=ghcr.io/jerit3787/mlbb-draft-predictor:latest

# An empty folder owned by the app's user, so a new volume is writable.
COPY --chown=node:node docker/empty /data
COPY scripts/serve.mjs /app/scripts/
COPY server/main.mjs server/registry.mjs server/updater.mjs server/recover.html /app/server/

USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "/app/server/main.mjs"]

# Must stay the last layer: running containers download it to update themselves.
COPY web /app/web
