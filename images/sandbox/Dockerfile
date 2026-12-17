ARG BASE=node:24-bookworm
FROM ${BASE}
ARG T3_VERSION=0.1.16
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep && rm -rf /var/lib/apt/lists/*
RUN npm install --global t3@${T3_VERSION} @anthropic-ai/claude-code @openai/codex opencode-ai && t3 --version
COPY entrypoint.sh /usr/local/bin/berth-entrypoint
RUN chmod +x /usr/local/bin/berth-entrypoint
ENV BERTH_HOME=/berth/home
EXPOSE 3773
ENTRYPOINT ["berth-entrypoint"]
