FROM node:22-bookworm-slim AS dependencies

WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && npm ci --omit=dev

FROM node:22-bookworm-slim

# bubblewrap is the OS sandbox for the agent's commands (PROCESS_SANDBOX_MODE=bwrap,
# see deploy/docker-compose.bwrap.yml); git for the agent's git tools.
RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY agent ./agent
COPY bin ./bin
COPY web ./web
COPY README.md ./README.md

ENV NODE_ENV=production
ENV WORKSPACE_ROOT=/workspace
ENV AGENT_APPROVAL=deny

# The application code stays owned by root and read-only for the runtime
# user: only the workspace and the user's home (data, secrets) are writable.
RUN groupadd --system structured && useradd --system --gid structured --home-dir /home/structured structured \
  && mkdir -p /workspace /home/structured \
  && chown -R structured:structured /workspace /home/structured

USER structured
VOLUME ["/workspace"]
EXPOSE 7777
ENTRYPOINT ["node", "bin/agent.js"]
