# IPTV Web Player

A self-hosted web IPTV player with a Node.js backend that proxies streams from an IPTV provider so the browser never connects directly to the provider.

## Architecture

```
Browser ──► Backend (Node.js) ──► IPTV Provider
               │
               ├── /api/channels      (list enabled channels)
               ├── /api/stream/:id    (proxy video stream)
               ├── /api/proxy         (proxy HLS segments)
               └── /api/admin/*       (admin API, JWT protected)
```

- **Player** (`/`) — browse and watch enabled channels
- **Admin** (`/admin`) — manage sources, enable/disable channels

## Setup

### 1. Install dependencies

```bash
cd backend
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env and change JWT_SECRET and PROXY_SECRET to random values
```

### 3. Start the server

```bash
npm start
# or for development with auto-reload:
npm run dev
```

The server starts on **http://localhost:3000** by default.

### 4. First login

On first run, a default admin account is created:

- **Username:** `admin`
- **Password:** `admin123`

Go to http://localhost:3000/admin and change the password immediately.

## Usage

### Admin panel

1. **Sources** — Add your M3U playlist:
   - Paste a URL (the backend fetches it)
   - Upload an `.m3u` / `.m3u8` file
2. Click **Sync** to parse the playlist and import channels
3. **Channels** — Toggle individual channels on/off, or use bulk actions per group
4. Enabled channels appear instantly in the player

### Player

- Browse channels in the left sidebar
- Filter by category or search by name
- Click a channel to start streaming

## Supported stream types

| Type | Support |
|------|---------|
| HLS (`.m3u8`) | Full (manifest + segments proxied, URLs rewritten) |
| MPEG-TS (direct HTTP) | Piped through |
| Other HTTP streams | Piped through |

## Security

- The player (`/`) has no authentication — share freely
- The admin panel (`/admin`) requires a JWT token
- Stream URLs are never exposed to the browser — only the channel ID
- HLS segment proxy URLs are HMAC-signed so only URLs the server generates can be fetched

## File structure

```
IPTVWebPlayer/
├── backend/
│   ├── server.js            Main entry point
│   ├── .env                 Environment config
│   ├── src/
│   │   ├── db.js            SQLite database (auto-created in data/)
│   │   ├── m3uParser.js     M3U/M3U8 playlist parser
│   │   ├── middleware/
│   │   │   └── auth.js      JWT middleware
│   │   └── routes/
│   │       ├── admin.js     Admin API (sources, channels, auth)
│   │       ├── channels.js  Public channels API
│   │       └── stream.js    Stream + proxy handlers
│   └── package.json
├── frontend/
│   ├── index.html           Player UI
│   ├── admin.html           Admin UI
│   ├── css/main.css
│   └── js/
│       ├── player.js
│       └── admin.js
└── data/
    └── iptv.db              SQLite database (auto-created)
```
