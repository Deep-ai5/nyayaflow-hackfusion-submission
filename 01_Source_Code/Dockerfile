FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY Other_Files/scripts/local-env.mjs ./Other_Files/scripts/
RUN NYAYAFLOW_SKIP_LOCAL_SETUP=1 npm ci
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production WEB_CONCURRENCY=1
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/Database ./Database
COPY --from=build /app/Other_Files/integrations ./Other_Files/integrations
COPY --from=build /app/package.json /app/metadata.json ./
RUN mkdir -p data && chown node:node data
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/healthz" || exit 1
CMD ["node","--enable-source-maps","dist/server/cluster.mjs"]
