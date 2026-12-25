# Two images from one build: `server` (API + worker + agents) and `web` (the board).
FROM node:22-bookworm-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@10.33.0
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# The browser talks to the API directly, so its URL is baked into the web bundle.
ARG NEXT_PUBLIC_API_URL=http://localhost:4100
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM base AS server
ARG INSTALL_CODEX=0
# safe.directory: repos are bind-mounted from the host and owned by another uid.
RUN npm install -g @anthropic-ai/claude-code \
  && if [ "$INSTALL_CODEX" = "1" ]; then npm install -g @openai/codex; fi \
  && git config --system --add safe.directory '*' \
  && mkdir -p /home/shipyard && chmod 1777 /home/shipyard
ENV HOME=/home/shipyard NODE_ENV=production
COPY --from=build /app /app
WORKDIR /app/apps/server
EXPOSE 4100
ENTRYPOINT ["/app/scripts/docker-server.sh"]

FROM base AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app /app
WORKDIR /app/apps/web
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
