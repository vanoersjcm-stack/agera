# Production image for the NestJS backend (used by docker-compose.prod.yml).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY seed ./seed
COPY assets ./assets
# Fresh named volumes mounted here inherit this ownership, so the app can write uploads and demo-mail snapshots.
RUN mkdir -p /uploads /demomail-data && chown node:node /uploads /demomail-data
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
