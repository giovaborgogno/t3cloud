FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile \
  && if [ -f apps/web/package.json ]; then bun run --cwd apps/web build; fi \
  && rm -rf node_modules apps/*/node_modules packages/*/node_modules t3/*/node_modules \
  && bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY --from=build --chown=bun:bun /app /app
ENV NODE_ENV=production \
  PORT=8787 \
  BERTH_WEB_ROOT=/app/apps/web/dist
EXPOSE 8787
USER bun
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["bun", "apps/server/src/main.ts"]
