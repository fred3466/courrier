# Courrier : construction, puis image d'exécution sans outils de développement ni serveurs de démonstration.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY shared/package.json shared/package-lock.json shared/
COPY server/package.json server/package-lock.json server/.npmrc server/
COPY web/package.json web/package-lock.json web/
RUN npm --prefix shared ci && npm --prefix server ci && npm --prefix web ci
COPY shared shared
COPY server server
COPY web web
RUN npm run build && npm --prefix server ci --omit=dev --omit=optional

FROM node:22-bookworm-slim
ENV NODE_ENV=production COURRIER_HOST=0.0.0.0 COURRIER_PORT=8080 COURRIER_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/server/package.json server/package.json
COPY --from=build /app/server/node_modules server/node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
RUN mkdir /data && chown node:node /data && chmod 700 /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.COURRIER_PORT}/api/v1/auth/status`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/dist/index.js"]
