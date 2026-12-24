ARG T3CLOUD_PERSONAL_PROVIDERS=0

FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile \
  && if [ -f apps/web/package.json ]; then bun run --cwd apps/web build; fi \
  && rm -rf node_modules apps/*/node_modules packages/*/node_modules t3/*/node_modules \
  && bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:1.4.5-slim AS runtime
WORKDIR /app
COPY --from=build --chown=bun:bun /app /app
ENV NODE_ENV=production \
  PORT=8787 \
  T3CLOUD_WEB_ROOT=/app/apps/web/dist
EXPOSE 8787
USER bun
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["bun", "apps/server/src/main.ts"]

FROM node:24-bookworm-slim AS provider-clis
RUN npm install --prefix /opt/t3cloud-agents @anthropic-ai/claude-code@2.1.352 @openai/codex@0.178.0
WORKDIR /opt/t3cloud-agents/node_modules
RUN mkdir /login-bin \
  && cp -L .bin/claude /login-bin/claude \
  && cp @openai/codex-linux-*/vendor/*/bin/codex /login-bin/codex

FROM runtime AS personal
COPY --from=provider-clis /login-bin/ /usr/local/bin/
COPY --from=provider-clis /opt/t3cloud-agents/node_modules/@anthropic-ai/claude-code/LICENSE.md /usr/local/share/doc/claude-code/LICENSE.md
RUN claude --version && codex --version

FROM runtime AS providers-0
FROM personal AS providers-1
FROM providers-${T3CLOUD_PERSONAL_PROVIDERS} AS production
