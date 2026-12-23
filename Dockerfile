# Nimit360 CRM: one image with the API and the built web app (the API serves it, so both share one origin).
# Build:  docker build -t nimit360 .
# Run:    docker run -p 3000:3000 --env-file .env nimit360
# On start it applies pending database migrations, then starts the API.

FROM node:22-bookworm-slim AS build
# Prisma's query engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/gst/package.json packages/gst/
COPY packages/money/package.json packages/money/
COPY packages/prorata/package.json packages/prorata/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
# Packages first, then the API (prisma generate + tsc) and the web app (vite build).
RUN pnpm -r run build

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIST=/app/apps/web/dist
COPY --from=build /app /app
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]
