# IPTV Web Player

A self-hosted web IPTV player with a Node.js/Express backend that proxies IPTV streams from a provider to the browser. The browser only sees local channel/proxy URLs, not the provider playlist or upstream stream URLs.

## Features

- **Web player** (`/`) — browse, search, favorite, and watch enabled channels.
- **Admin panel** (`/admin`) — add M3U/M3U8 sources, enable channels, manage EPG sources, and change the admin password.
- **EPG guide** (`/guide`) — browse XMLTV programme data in a grid and jump into playback.
- **Stream proxying** — supports HLS manifests/segments and direct HTTP/MPEG-TS style streams.
- **M3U/XMLTV exports** — serve enabled channels and EPG data to other apps.
- **HDHomeRun-compatible endpoints** — expose `/discover.json`, `/lineup.json`, `/lineup_status.json`, and `/device.xml` for Plex/Emby/Jellyfin/xTeVe-style discovery.
- **Docker support** — published image plus local build option.

## Architecture

```text
Browser / IPTV client ──► Backend (Node.js + Express) ──► IPTV provider
                              │
                              ├── /api/channels       Public enabled channel list + M3U export
                              ├── /api/stream/:id     Stream proxy by channel id
                              ├── /api/proxy          Signed HLS segment/sub-playlist proxy
                              ├── /api/epg            EPG lookup, guide schedule, XMLTV export
                              ├── /api/admin/*        Admin API, JWT protected
                              └── /discover.json      HDHomeRun emulation endpoints
```

Runtime data is stored in SQLite under `data/`, and uploaded playlist files are stored under `uploads/`.

## Setup from source

### 1. Install dependencies

```bash
cd backend
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env and set strong random JWT_SECRET and PROXY_SECRET values.
```

Production startup fails if `JWT_SECRET` or `PROXY_SECRET` are left at insecure defaults.

### 3. Start the server

```bash
npm start
# or for development with auto-reload:
npm run dev
```

The server starts on <http://localhost:3000> by default.

### 4. First login

On first run, a default admin account is created:

- **Username:** `admin`
- **Password:** `admin123`

Go to <http://localhost:3000/admin> and change the password immediately.

## Docker Compose

Create a `.env` file next to `docker-compose.yml` with strong secrets:

```bash
JWT_SECRET=$(openssl rand -hex 32)
PROXY_SECRET=$(openssl rand -hex 32)
```

Then run:

```bash
docker compose up -d
```

By default the compose file maps persistent data to `/user/iptvwebplayer/data` and `/user/iptvwebplayer/uploads`; change those host paths if needed.

To build locally instead of pulling the published image, uncomment the `build:` section in `docker-compose.yml`.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port used by Express. |
| `JWT_SECRET` | none/insecure example | Secret used to sign admin JWTs. Must be strong in production. |
| `PROXY_SECRET` | none/insecure example | Secret used to sign HLS proxy URLs. Must be strong in production. |
| `ADMIN_TOKEN_EXPIRY` | `24h` | Lifetime for admin JWTs. |
| `EPG_SYNC_INTERVAL_HOURS` | `12` | How often URL-based XMLTV/EPG sources are auto-synced. Minimum 1 hour. |
| `M3U_SYNC_INTERVAL_HOURS` | `24` | How often URL-based M3U playlist sources are auto-synced. Minimum 1 hour. File uploads are not auto-synced. |
| `XMLTV_MAX_LINES` | `50000` | Maximum XMLTV line count accepted by the parser to avoid runaway memory/parser work. |

## Usage

### Admin panel

1. Open `/admin` and log in.
2. Add an M3U source:
   - Paste a URL, or
   - Upload an `.m3u` / `.m3u8` file.
3. Click **Sync** to parse the playlist and import channels.
4. Enable channels individually or in bulk by source/group.
5. Add XMLTV/EPG source URLs, sync them, and optionally override channel EPG IDs.
6. Change the default admin password under settings.

### Player

- Open `/`.
- Browse the sidebar, filter by category, or search by channel name.
- Click a channel to start playback.
- Use favorites and keyboard shortcuts for quicker navigation.

### Guide

- Open `/guide`.
- Browse programme data by time window/day.
- Filter guide rows by channel or category.
- Click a channel row to jump back to playback.

## Exports and integration endpoints

| Endpoint | Purpose |
| --- | --- |
| `/m3u` or `/playlist.m3u` | Redirects to the enabled-channel M3U export. |
| `/api/channels/m3u` | M3U playlist for enabled channels, using proxied stream URLs. |
| `/xmltv.xml` or `/epg.xml` | Redirects to XMLTV export. |
| `/api/epg/xmltv` | XMLTV export for enabled channels with stored programme data. |
| `/discover.json` | HDHomeRun discovery metadata. |
| `/lineup.json` | HDHomeRun-style channel lineup. |
| `/lineup_status.json` | HDHomeRun-style scan/source status. |
| `/device.xml` | UPnP device description. |
| `/healthz` | Health check endpoint. |

## Supported stream types

| Type | Support |
| --- | --- |
| HLS (`.m3u8`) | Manifest and segments are proxied; URLs are rewritten and signed. |
| MPEG-TS/direct HTTP | Piped through by the backend. |
| Other HTTP streams | Best-effort proxying. |

## Security notes

- The player (`/`) is public by design. Put the app behind your own auth/reverse proxy if the player should not be public.
- The admin panel (`/admin`) requires a JWT token.
- Change the default admin password immediately after first login.
- Set strong `JWT_SECRET` and `PROXY_SECRET` values before production use.
- M3U playlists often contain provider credentials. Do not commit playlist files or runtime data.
- Admin-configured source URLs are fetched by the server; only give admin access to trusted users.

## Development

Run tests:

```bash
cd backend
npm test
```

Run coverage:

```bash
npm run test:coverage
```

Run syntax checks:

```bash
node --check server.js
for f in src/*.js src/routes/*.js src/middleware/*.js src/utils/*.js __tests__/*.js __tests__/helpers/*.js; do
  node --check "$f"
done
```

## File structure

```text
IPTVWebPlayer/
├── backend/
│   ├── server.js                 Main entry point
│   ├── .env.example              Environment config template
│   ├── __tests__/                Jest/Supertest test suite
│   ├── src/
│   │   ├── db.js                 SQLite database schema and queries
│   │   ├── m3uParser.js          M3U/M3U8 playlist parser
│   │   ├── xmltvParser.js        XMLTV parser
│   │   ├── scheduler.js          EPG auto-sync scheduler
│   │   ├── m3uScheduler.js       M3U auto-sync scheduler
│   │   ├── middleware/auth.js    JWT middleware
│   │   └── routes/               Admin, channels, EPG, HDHR, stream routes
│   └── package.json
├── frontend/
│   ├── index.html                Player UI
│   ├── admin.html                Admin UI
│   ├── guide.html                EPG guide UI
│   ├── css/main.css
│   └── js/                       Frontend scripts
├── data/                         SQLite database directory (runtime, ignored)
├── uploads/                      Uploaded playlist directory (runtime, ignored)
├── Dockerfile
└── docker-compose.yml
```
