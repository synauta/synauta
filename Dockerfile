# SPDX-License-Identifier: AGPL-3.0-only
# Licensing updated; previously distributed under Apache-2.0. See NOTICE.
FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS build
RUN npm install --global pnpm@10.33.2
ARG SYNAUTA_BUILD_COMMIT=unknown
ARG SYNAUTA_BUILD_TIME
ENV SYNAUTA_BUILD_COMMIT=$SYNAUTA_BUILD_COMMIT SYNAUTA_BUILD_TIME=$SYNAUTA_BUILD_TIME
WORKDIR /workspace
COPY . .
RUN pnpm install --frozen-lockfile --filter @synauta/server... --filter @synauta/web... \
    && pnpm --filter @synauta/contracts build \
    && pnpm --filter @synauta/server build \
    && pnpm --filter @synauta/web build \
    && pnpm --filter @synauta/server deploy --prod /output

FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
ENV NODE_ENV=production HOST=0.0.0.0 PORT=18790
WORKDIR /app
COPY --from=build --chown=node:node /output ./
COPY --from=build --chown=node:node /workspace/apps/web/dist ./web
COPY --from=build --chown=node:node /workspace/apps/web/LICENSE /workspace/apps/web/NOTICE ./web/
COPY --from=build --chown=node:node /workspace/LICENSES ./LICENSES
USER node
EXPOSE 18790
CMD ["node", "dist/main.js"]
