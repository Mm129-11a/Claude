# Web + bot de Elite Football League (Northflank u otro hosting con Docker)
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Herramientas por si better-sqlite3 tiene que compilarse
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json ./
RUN npm install --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json index.js ./
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "index.js"]
