# syntax=docker/dockerfile:1
#
# Multi-stage build for the HSuite smart-app.
#
# Goal: a CVE-clean runtime image (0 Critical / 0 High) that still boots the
# NestJS app, with no package-manager / fetch-and-exec surface in the runtime.
#
# The naive single-stage predecessor COPY'd the 664 MB *dev* pnpm tree
# (devDependencies + the whole .pnpm store) straight into the image, dragging in
# the full eslint/jest/ts-node dev toolchain (~27 High CVEs) and letting the
# vulnerable protobufjs@8.0.0 (CVE-2026-41242, Critical) reach the runtime. This
# build resolves a *production-only* node_modules from the lockfile and copies
# only that.
#
# What eliminates the CVEs:
#   1. `pnpm.overrides` in package.json pin the patched protobufjs (8.6.6) so no
#      transitive path (incl. the peer-resolved @hashgraph/proto) can reintroduce
#      the vulnerable 8.0.0. THIS is what kills the Critical — not dropping any
#      one package. A few other transitives (ws, multer, @grpc/grpc-js, lodash)
#      are pinned to their published High-CVE fixes the same way.
#   2. `pnpm install --prod` drops the devDependency tree (jest, eslint, ts-node,
#      …), removing the bulk of the High CVEs.
#   3. Base on node:24-alpine (active LTS; Node 20 is EOL, matches CI), on the
#      patched Alpine + OpenSSL that cleared the libssl3/libcrypto3 base-image
#      Highs the old node:20-alpine tag carried.
#   4. Every package manager is stripped from the runtime stage (see below).
#
# Note on @hashgraph/sdk: it is a *peerDependency* of the prod
# @hsuite/smart-engines-sdk, so `pnpm install --prod` still resolves it (and its
# ~94 MB @hashgraph/react-native subtree) into node_modules/.pnpm. It is NOT
# symlinked into the top-level node_modules and is never require()d by the
# compiled SDK dist — `require('@hashgraph/sdk')` fails at the app level — so it
# is inert at runtime and, with protobufjs pinned to 8.6.6, carries no
# Critical/High. (Pruning that unreachable peer tree would need the SDK to mark
# the peer optional upstream; tracked as a follow-up size optimisation.)
#
# Result: the image scans 0 Critical / 0 High (down from 1 Critical / 32 High).

# ---------- Stage 1: deps (production-only node_modules) ----------
FROM node:24-alpine AS deps
WORKDIR /app

# Enable the pnpm shipped via corepack; pin to the lockfile's pnpm major.
# (This stage is discarded — corepack does NOT reach the runtime image.)
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate

# Only the resolution inputs — maximises Docker layer cache hits: this layer is
# rebuilt only when deps actually change, not on every source edit.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Resolve a production-only tree from the frozen lockfile.
#  --prod            : no devDependencies (jest, eslint, ts-node, ...).
#  --frozen-lockfile : fail if package.json and pnpm-lock.yaml disagree.
#  --ignore-scripts  : no lifecycle scripts (none are needed at runtime; also
#                      the app already ships a prebuilt dist/).
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --ignore-scripts

# ---------- Stage 2: runtime (slim) ----------
FROM node:24-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3200

# Strip every package manager from the runtime image. The base bundles the npm
# CLI (its vendored sigstore/picomatch trip Trivy Highs), plus corepack — a
# *network-capable* pnpm/yarn download-and-exec shim still invocable via
# `node /usr/local/lib/node_modules/corepack/dist/pnpm.js` even after its bin
# symlink is gone — and a standalone yarn under /opt. None are used at runtime
# (`node dist/main.js` only), and shipping a fetch-and-install-arbitrary-package
# tool in a customer image is an isolation hole. Remove the PACKAGES (not just
# the bin symlinks) and fail the build if any package manager survives.
RUN set -eux; \
    rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg \
           /opt/yarn-v*; \
    for t in npm npx pnpm yarn corepack; do \
      if command -v "$t" >/dev/null 2>&1; then echo "FATAL: $t still resolvable on PATH" >&2; exit 1; fi; \
    done; \
    for d in npm corepack yarn; do \
      if [ -e "/usr/local/lib/node_modules/$d" ]; then echo "FATAL: /usr/local/lib/node_modules/$d survives" >&2; exit 1; fi; \
    done

# Copy only what the app needs to run: the pruned prod deps, the prebuilt
# server bundle, the SPA assets, and package.json (for module resolution /
# "main" + "exports" lookups at require time). Files are owned by node (the
# stock unprivileged user); the smart-engines deployer additionally pins the
# tenant container to runAsUser=1001 + drop-ALL-caps, so the running process
# owns none of the 0644 code and cannot rewrite its own dist/ or node_modules.
COPY --chown=node:node --from=deps /app/node_modules ./node_modules
COPY --chown=node:node dist ./dist
COPY --chown=node:node public ./public
COPY --chown=node:node package.json ./package.json

# Drop root — the stock node:*-alpine image ships an unprivileged `node` user.
USER node

EXPOSE 3200
CMD ["node", "dist/main.js"]
