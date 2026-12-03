FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY rest-api/package.json rest-api/package.json
COPY graphql-service/package.json graphql-service/package.json
COPY websocket-service/package.json websocket-service/package.json
COPY file-service/package.json file-service/package.json
RUN npm ci
COPY rest-api rest-api
COPY graphql-service graphql-service
COPY websocket-service websocket-service
COPY file-service file-service
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
CMD ["node", "rest-api/dist/main.js"]
