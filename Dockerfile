# ── Build stage: install production dependencies ───────────────────────────────
FROM node:22-alpine AS deps

# better-sqlite3 is a native addon — it needs python3, make, and g++ to compile
RUN apk add --no-cache python3 make g++

WORKDIR /app/backend

# Copy lockfile + manifest so npm ci can produce a reproducible install
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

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
