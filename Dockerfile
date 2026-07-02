# ── Build stage: install production dependencies ───────────────────────────────
FROM node:22-alpine AS deps

# better-sqlite3 is a native addon — needs python3/make/g++ to compile from source.
# In practice npm downloads a prebuilt musl binary for Node 22 + Alpine, so
# compilation only happens if the prebuilt is unavailable (kept as a fallback).
RUN apk add --no-cache python3 make g++

WORKDIR /app/backend

# Copy lockfile + manifest so npm ci produces a reproducible install
COPY backend/package.json backend/package-lock.json ./

# --mount=type=cache persists the npm download/prebuilt cache across builds.
# When package-lock.json changes this layer re-runs, but npm reuses cached
# tarballs and prebuilt binaries instead of redownloading or recompiling —
# cutting the arm64/QEMU compilation step from ~2 min to a few seconds.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev

# ── Final image ────────────────────────────────────────────────────────────────
FROM node:22-alpine

# Non-root user for security
RUN addgroup -S iptv && adduser -S iptv -G iptv

WORKDIR /app

# Copy installed modules from deps stage
COPY --from=deps /app/backend/node_modules ./backend/node_modules

# Copy application source
COPY backend/ ./backend/
COPY frontend/ ./frontend/

# Data directory (SQLite + uploads) — owned by the app user
RUN mkdir -p data uploads && chown -R iptv:iptv /app

USER iptv

WORKDIR /app/backend

EXPOSE 3000

# Health check — verifies the server is responding
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:3000/healthz || exit 1

CMD ["node", "server.js"]
