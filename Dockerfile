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
COPY themes/agent-os-glass ./themes/agent-os-glass
COPY README.md ./README.md

ENV NODE_ENV=production
# Everything that is not the code: /data/.system and /data/main/projects/...
ENV STRUCTURED_AI_ROOT=/data
# Approval mode baked into the image: deny. A headless container has no
# TTY, so AGENT_APPROVAL=prompt would have nowhere to ask the operator
# (the prompt refuses without a terminal anyway); interactive deployments
# override it — docker-compose.yml sets prompt for the bundled example,
# and the settings default outside the image is prompt (README).
ENV AGENT_APPROVAL=deny

# The application code stays owned by root and read-only for the runtime
# user: only /data (projects, settings, secrets) and the user's home are writable.
RUN groupadd --system structured && useradd --system --gid structured --home-dir /home/structured structured \
  && mkdir -p /data /home/structured \
  && chown -R structured:structured /data /home/structured

USER structured
VOLUME ["/data"]
EXPOSE 7777
ENTRYPOINT ["node", "bin/agent.js"]
