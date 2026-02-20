# Figma Asset Extractor

Extract, compress, and download all photos and SVG icons from any Figma file — in one click.

---

## Features

- **Paste any Figma URL** — works with design files, prototypes, or individual frames
- **Smart asset detection** — walks the node tree to find all IMAGE fills (photos) and vector/component icons (SVGs)
- **Raw photo extraction** — uses Figma's fill assets API to pull the original image without baked-in text overlays
- **WebP compression** — photos are converted to WebP at 80% quality, resized to a sensible max width
- **Preview grid** — see thumbnails, names, type badges, and dimensions before downloading
- **Selective download** — check/uncheck individual assets; bulk select/deselect all
- **ZIP download** — one click packages everything into `photos/*.webp` + `icons/*.svg`
- **Token management** — enter your Figma Personal Access Token in the UI; it's saved to `localStorage`
- **Server-side token** — drop a token in `.claude/.env` on the server so teammates don't need their own

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Node.js 20 + Express 4 |
| Image processing | sharp (WebP conversion) |
| ZIP creation | archiver |
| Frontend | Vanilla HTML/CSS/JS (no build step) |
| Hosting | Vercel (`@vercel/node`) |

---

## Local Setup

```bash
# 1. Clone the repo
git clone https://github.com/YOUR_ORG/figma-asset-extractor.git
cd figma-asset-extractor

# 2. Install dependencies
npm install

# 3. (Optional) Add a server-side token
mkdir -p .claude
echo "FIGMA_TOKEN=your_token_here" > .claude/.env

# 4. Start
npm start
# Opens http://localhost:3000 automatically
```

**Requirements:** Node.js ≥ 20

---

## Team Deployment (Vercel)

### First deploy

```bash
# Install Vercel CLI (once)
npm i -g vercel

# Link and deploy
vercel

# Set your Figma token as an env var
vercel env add FIGMA_TOKEN production
# Paste the token value when prompted

# Deploy to production
vercel --prod
```

### Subsequent deploys

```bash
vercel --prod
```

### Custom domain

1. Go to Vercel dashboard → your project → **Settings → Domains**
2. Add your domain (e.g. `assets.yourcompany.com`)
3. Follow Vercel's DNS instructions

> **Note:** `maxDuration: 60` in `vercel.json` requires a **Vercel Pro** plan. On Hobby (free), the limit is 10 seconds — parallel downloads make this achievable for most typical Figma files.

---

## How to Use

1. Open the tool URL (local or deployed)
2. Click **No token** in the top-right to enter your Figma Personal Access Token
   - Generate one in Figma → Settings → Security → Personal access tokens (read-only scope)
3. Paste a Figma design URL into the input field
4. Click **Scan Design** — the tool walks the node tree and shows all detected assets
5. Uncheck any assets you don't want
6. Click **Download ZIP** — a ZIP file downloads with:
   - `photos/` — WebP images (original fills, no text overlays)
   - `icons/` — SVG vector files

---

## Environment Variables

| Variable | Where | Description |
|----------|-------|-------------|
| `FIGMA_TOKEN` | Vercel env / `.claude/.env` | Figma Personal Access Token (read-only). If set, users don't need to enter their own. |
| `PORT` | Local only | Port to run the dev server on (default: `3000`) |

---

## Architecture

```
figma-asset-extractor/
├── server.js          # Express backend + Figma API proxy
├── public/
│   ├── index.html     # Single-page UI
│   ├── app.js         # Client-side state machine + fetch calls
│   └── style.css      # CSS variables + component styles
├── vercel.json        # Vercel build + routing config
└── package.json
```

**Request flow:**

1. `POST /api/scan` — walks the Figma node tree, returns asset metadata + thumbnail URLs
2. `POST /api/download` — fetches fill assets / export URLs in parallel, compresses photos, streams a ZIP

**Asset detection logic (`walkTree` in `server.js`):**

- Node has an `IMAGE` fill → `type: photo` (deduped by `imageRef`)
- Node type is `VECTOR`, `LINE`, `ELLIPSE`, `POLYGON`, `STAR`, or `BOOLEAN_OPERATION` → `type: svg`
- `INSTANCE` node ≤ 100×100px with a non-layout name → `type: svg` (deduped by `componentId`)

---

## Known Limitations

- **Vercel Hobby timeout**: Large files with many photos may exceed the 10s function limit. Use Vercel Pro (`maxDuration: 60`) or self-host for large extractions.
- **Private components**: Icons that live in external shared libraries may not export if the token doesn't have access to those files.
- **Depth limit**: The tree walker stops at depth 8. Very deeply nested components may be missed.
- **No auth**: The tool has no login system — anyone with the URL can use it. Protect it with Vercel's password protection or restrict by IP if needed.
