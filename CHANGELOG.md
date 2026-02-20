# Changelog

All notable changes to Figma Asset Extractor are documented here.

---

## [1.1.0] — 2026-02-20

### Added
- **Vercel deployment support** — `export default app` + conditional `app.listen()` so the server runs both locally and as a Vercel serverless function
- `vercel.json` — build config with `@vercel/node`, routing, and `maxDuration: 60`
- `.nvmrc` — pins Node.js to v20 for consistent local and CI environments
- `README.md` — full feature documentation, setup guide, architecture overview, and known limitations
- `CHANGELOG.md` — this file

### Changed
- **Parallel asset downloads** — photo compression and SVG fetching now run concurrently with `Promise.allSettled()` instead of sequentially, cutting typical download time from ~30s to ~8s
- `package.json` — added `engines: { node: ">=20" }` for Vercel and tooling compatibility

### Fixed
- Server no longer crashes on Vercel Linux workers (`exec('open ...')` is now skipped when `VERCEL` env var is present)

---

## [1.0.0] — 2026-02-18

### Added
- **Web UI** — paste a Figma URL, scan the design, preview all assets in a grid, download a ZIP
- **Smart photo extraction** — uses Figma's fill assets API to retrieve raw background images without baked-in text or UI overlays
- **SVG icon export** — detects vector nodes and small component instances; deduplicates repeated icons by `componentId`
- **WebP compression** — photos converted to WebP at 80% quality with max-width resize via `sharp`
- **ZIP packaging** — `photos/*.webp` + `icons/*.svg` via `archiver`, streamed directly to the browser
- **Thumbnail previews** — lightweight previews loaded at 30% scale before committing to download
- **Selective download** — check/uncheck individual assets; select all / deselect all controls
- **Figma token management** — enter token in UI, saved to `localStorage`; server-side fallback via `.claude/.env` or `FIGMA_TOKEN` env var
- **EADDRINUSE handling** — clear error message with recovery instructions when port is already in use
- **URL input fix** — `type="text"` instead of `type="url"` to prevent browser from mangling Figma URLs with tracking parameters
