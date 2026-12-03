# HaLo Gateway server image, built from sources.
#
#   docker build -t halo-gateway .
#   docker run --rm -p 32842:32842 halo-gateway
#
# See docs/halo-gateway.md for details.

# Node.js v24.22.1 is the first v24 release with the fixes from the October 2026 Node.js security release.
ARG NODE_IMAGE=node:24.22.1-trixie-slim@sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a

FROM ${NODE_IMAGE} AS build

# YARN_ENABLE_SCRIPTS=0: halo-gateway doesn't use any native addons (PC/SC etc.), so skip building them
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    YARN_ENABLE_TELEMETRY=0 \
    YARN_ENABLE_SCRIPTS=0

RUN corepack enable

WORKDIR /app

COPY package.json yarn.lock .yarnrc.yml ./
COPY core/package.json core/
COPY cli/package.json cli/
RUN yarn install --immutable

COPY core/ core/
COPY cli/ cli/

# core: tsc produces lib.esm/ which is imported by cli, webpack produces libhalo.js
# and copies it into cli/assets/static/
RUN cd core && yarn tsc && yarn webpack
RUN cd cli && yarn webpack

FROM ${NODE_IMAGE}

ENV NODE_ENV=production

# The webpack bundle resolves its assets relative to the cli/ directory it was built in (/app/cli),
# so the bundle and assets must keep the same location in this image.
COPY --from=build /app/cli/dist_webpack/entry_gateway.bundle.cjs /app/cli/entry_gateway.bundle.cjs
COPY --from=build /app/cli/assets/ /app/cli/assets/

# The gateway reads ./themes/ and writes ./logs/ relative to the working directory.
# Themes bundled in the repository are included, mount your own directory over /data/themes to replace them.
WORKDIR /data
COPY --chown=node:node cli/themes/ /data/themes/
RUN mkdir -p /data/logs && chown node:node /data /data/logs

USER node

EXPOSE 32842

ENTRYPOINT ["node", "/app/cli/entry_gateway.bundle.cjs", "--listen-host", "0.0.0.0"]
