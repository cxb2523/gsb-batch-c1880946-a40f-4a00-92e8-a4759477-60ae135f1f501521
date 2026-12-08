FROM node:22-bookworm-slim AS runtime

WORKDIR /workspace

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@11.24.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    HUSKY=0 pnpm --filter @video/api... install --frozen-lockfile --ignore-scripts

COPY apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma/ apps/api/prisma/
RUN --mount=type=cache,target=/root/.cache/prisma pnpm db:generate

COPY packages/contracts/dist/ packages/contracts/dist/
COPY apps/api/dist/ apps/api/dist/

WORKDIR /workspace/apps/api
USER node

FROM node:22-bookworm-slim AS media-runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
RUN apt-get -o Acquire::Retries=3 update \
  && apt-get -o Acquire::Retries=3 install -y --no-install-recommends fonts-wqy-microhei \
  && rm -rf /var/lib/apt/lists/*

FROM media-runtime AS worker
COPY --from=runtime /workspace /workspace
WORKDIR /workspace/apps/api
USER node
ENTRYPOINT ["node", "dist/worker/index.js"]

FROM runtime AS api
CMD ["node", "dist/server.js"]
