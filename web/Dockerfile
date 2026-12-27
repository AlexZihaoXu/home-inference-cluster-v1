# syntax=docker/dockerfile:1
# Web UI + API (INF-1). Multi-stage: build the UI with Vite, bundle the server with `bun build`
# (only reachable code: pi-ai, pi-agent-core, openai, … — no provider SDKs), run on a slim stage.
# Base image pinned by digest: oven/bun 1.4.5 (checked against the official release, INF-1 log).
ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

FROM ${BUN_IMAGE} AS ui-source
WORKDIR /src/ui
COPY ui/package.json ui/bun.lock ui/bunfig.toml ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY ui/ ./
COPY shared/ /src/shared/
# Test data for the parser and the drawing: the mock's samples, and what counts as a <photos> tag.
COPY dev/ /src/dev/

# The page without its tests, so that putting a tested version live is quick: scripts/check.sh runs them all first.
FROM ui-source AS ui
RUN bunx --bun vite build

# `docker build --target ui-test .`: the types and tests of the page.
FROM ui-source AS ui-test
RUN bunx tsc --noEmit -p . && bun test --timeout 20000 src

FROM ${BUN_IMAGE} AS server
WORKDIR /src/server
COPY server/package.json server/bun.lock server/bunfig.toml ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY server/ ./
COPY shared/ /src/shared/
COPY dev/ /src/dev/
# The package for pi, which the server hands out (server/src/connect/pi-package.ts). It's outside of web/, so it comes as a
# build context of its own: the compose files name it, `docker build` needs --build-context pi-package=remote/pi.
COPY --from=pi-package . /remote/pi/
RUN bunx tsc --noEmit -p . \
 && bun build src/index.ts src/web/read-page.ts src/uploads/find-process.ts src/places/make-index.ts --target=bun --splitting --outdir dist --entry-naming "[name].[ext]" --minify-syntax --minify-whitespace
# --splitting is required: without it Bun's bundler wraps pi-ai's lazily imported API module so that
# pi-ai's telemetry runs before its module state exists ("instrumentCache.get" on undefined). The
# bundle smoke test in the test stage guards this. read-page.js and find-process.js are entries too: the server starts them as processes of their
# own, for each web page it reads (src/web/pages.ts) and each search in files (src/uploads/find.ts). make-index.js is run by hand (scripts/web.sh places).

# `docker build --target test .` runs the unit and end-to-end tests (against the mock node),
# then the bundled server itself against the mock.
FROM server AS test
RUN bun test --timeout 20000 && bun test/bundle-smoke.ts dist/index.js

FROM ${BUN_IMAGE} AS base
ARG APP_UID=1000
ARG APP_GID=1000
RUN mkdir -p /data /config && chown ${APP_UID}:${APP_GID} /data
WORKDIR /app
USER ${APP_UID}:${APP_GID}

# The mock node for UI work without a GPU (dev only; not in the runtime image).
FROM base AS mock
COPY dev/mock-node.ts dev/mock-admin.ts dev/samples.ts dev/widget-samples.ts dev/file-samples.ts dev/long-samples.ts /app/
# How it names conversations is the server's code.
COPY server/src/nodes/threads.ts /server/src/nodes/
COPY server/src/outside/slices.ts /server/src/outside/
EXPOSE 8491
CMD ["bun", "/app/mock-node.ts", "--host", "0.0.0.0", "--port", "8491"]

FROM base AS runtime
COPY --from=server /src/server/dist/ /app/
# Licence of the third-party code in the bundle (src/web/ is partly adapted from pi-web-access, MIT).
COPY --from=server /src/server/NOTICE /app/NOTICE
COPY --from=ui /src/ui/dist/ /app/public/
ENV WEB_CONFIG=/config/config.json NODE_ENV=production
EXPOSE 8480
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:8480/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["bun", "/app/index.js"]
