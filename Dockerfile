FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run build

FROM node:24-bookworm-slim AS deps
WORKDIR /src
COPY --from=build /src/package*.json ./
COPY --from=build /src/apps/server/package.json apps/server/
COPY --from=build /src/apps/studio/package.json apps/studio/
COPY --from=build /src/packages/uiir/package.json packages/uiir/
COPY --from=build /src/packages/psd-import/package.json packages/psd-import/
COPY --from=build /src/packages/game-kit/package.json packages/game-kit/
RUN npm ci --omit=dev --workspace @cocos-ui-studio/server --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=deps /src/node_modules ./node_modules
COPY --from=build /src/apps/server/package.json ./apps/server/
COPY --from=build /src/apps/server/src ./apps/server/src
COPY --from=build /src/apps/studio/dist ./apps/studio/dist
COPY --from=build /src/packages/game-kit ./packages/game-kit
COPY --from=build /src/packages/uiir/src ./packages/uiir/src
COPY --from=build /src/packages/uiir/package.json ./packages/uiir/
COPY --from=build /src/examples ./examples
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md ASSETS.md ./
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","--disable-warning=ExperimentalWarning","apps/server/src/main.ts"]
