FROM oven/bun:1.4.5 AS bun

FROM node:24-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN bun run setup && bun scripts/build.ts out

FROM node:24-bookworm-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates procps \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code @openai/codex opencode-ai \
  && npm cache clean --force
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile && node_modules/.bin/t3 --version
COPY --from=build /app/out ./src
COPY src/page.html ./src/page.html
COPY drizzle ./drizzle

ENV BERTH_HOST=0.0.0.0 \
  BERTH_DIR=/data \
  NODE_ENV=production
EXPOSE 43918
STOPSIGNAL SIGTERM
CMD ["bun", "src/cli.js", "up"]
