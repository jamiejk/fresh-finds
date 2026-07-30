# Fresh Finds — Stremio Addon

Surfaces highly-rated **new** movies and TV shows using a **Fresh Finds Score** — an aggregate of Rotten Tomatoes, Metacritic, Little White Lies, Slant, Film Freak Central, Variety, and Letterboxd (not IMDb as the headline rating).

## Quick Start

```bash
# 1. Get a free TMDB API key: https://www.themoviedb.org/settings/api

# 2. Set up
cp .env.example .env
# Edit .env, add your TMDB_API_KEY

# 3. Run
npm install
npm start
```

The server starts on **HTTPS** (port 7000) with a self-signed cert.

### ⚠️ One-time cert acceptance (local dev only)

Stremio's UI runs over HTTPS, so browsers block HTTP addon requests (mixed content). We serve HTTPS locally to fix this, but you need to accept the self-signed cert **once**:

1. Start the addon: `npm start`
2. Open `https://localhost:7000/configure` in your browser
3. You'll see a "Your connection is not private" warning
4. Click **"Advanced"** → **"Proceed to localhost (unsafe)"**
5. You should now see the configure page — set your preferences and click **Install in Stremio**

After this, Stremio can fetch your addon's manifest. The cert is valid for 365 days and stored at `~/.fresh-finds-certs/`.

### Permanent home (recommended): Render free tier

Quick tunnels (`*.trycloudflare.com`) get a **new random hostname every restart** and die when your PC sleeps. For a stable Stremio install URL:

1. Push this repo to GitHub
2. On [render.com](https://render.com): **New → Web Service** → connect the repo  
   (or **Blueprint** with the included `render.yaml`)
3. Build: `npm install --production` · Start: `npm start`
4. Env vars:
   - `TMDB_API_KEY` (required)
   - `USE_HTTPS=false` (Render terminates HTTPS)
   - `OMDB_API_KEY` (optional, better RT/MC coverage)
   - `PUBLIC_BASE_URL=https://YOUR-SERVICE.onrender.com` (set after first deploy)
5. Open `https://YOUR-SERVICE.onrender.com/configure` → Install in Stremio

**Note:** free Render services **sleep after ~15 min** idle; first catalog load after sleep is slow. Paid always-on avoids that.

### Local quick tunnel (temporary testing only)

```powershell
powershell -ExecutionPolicy Bypass -File .\start-tunnel.ps1
```

Uses a disposable `*.trycloudflare.com` URL. Fine for testing; **not** a permanent home.

### Named Cloudflare Tunnel (optional permanent custom domain)

If you already have a Cloudflare account + domain:

```bash
cloudflared tunnel login
cloudflared tunnel create fresh-finds
# route DNS, e.g. fresh-finds.yourdomain.com → tunnel
cloudflared tunnel run --url http://127.0.0.1:7000 fresh-finds
```

See [Cloudflare Tunnel docs](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/).

## Fresh Finds Score

Enabled sources each map to 0–100. We average **critic** outlets and **audience** outlets separately, then:

- **75% critics + 25% audience** when both exist  
- Otherwise whichever side we have  
- **TMDB ×10** only if no enabled outlet has scored the title yet  

Stremio’s poster rating field shows **FF÷10** (e.g. 78 → `7.8`), not IMDb. Descriptions still list the breakdown.

Filter default: **Fresh Finds Score ≥ 70**.

## Architecture

```
TMDB discover (date window + genre) ± TVMaze (series)
   │
   ▼
Score enrichment (OMDb / RT API + offline store: MC, LWL, FFC, …)
   │
   ▼
Fresh Finds Score (aggregate) → filter ≥ threshold → sort
   │
   ▼
Stremio catalog (tt… ids; optional stream / watch-provider gates)
```

Built on the **official `stremio-addon-sdk`**.

## Score sources

| Source | Access | Scale → 0–100 | Notes |
|--------|--------|---------------|--------|
| Rotten Tomatoes | SilverCrocus / OMDb | native % | Live fetch |
| Metacritic | Playwright browse scrape | native 0–100 | `npm run scrape:mc` |
| Film Freak Central | Playwright | stars/4 × 100 | `npm run scrape:ffc` |
| Little White Lies | Playwright | avg(Enjoyment, In Retrospect)/5 × 100 | `npm run scrape:lwl` |
| Slant Magazine | Playwright | stars/4 × 100 | `npm run scrape:slant` |
| Variety | Playwright | letter grade map (A+=97 … F=35) | `npm run scrape:variety` |
| Letterboxd | Playwright decade browse | avg/5 × 100 | `npm run scrape:letterboxd` |

Offline scrapers write to `~/.fresh-finds-scores.json`. The addon merges them into `bestCritic` / `bestAudience` on catalog load.

```bash
# All reviewer sources (FFC, LWL, Slant, Variety, Letterboxd)
npm run scrape:reviewers

# One source
npm run scrape:ffc
```

**HTTP scrapers** (no browser): LWL, Variety.

**Playwright scrapers** (Cloudflare may challenge bots): FFC, Slant, Letterboxd.

If Cloudflare blocks:

```bash
# Solve the challenge once in a real window, cookies persist
set HEADLESS=false
set BROWSER_USER_DATA_DIR=%USERPROFILE%\.fresh-finds-browser
npm run scrape:letterboxd
```

Letterboxd env knobs (optional):

- `LETTERBOXD_START_PAGE` / `LETTERBOXD_END_PAGE` — decade browse pages (default 8–14; ~page 10 is 2026-ish)
- `LETTERBOXD_MAX` — max film pages to open (default 80)

Official Letterboxd API is request-only; this path uses public HTML for now. Variety letter grades are sparse on recent pages — we store them when present.

Set `RT_API_BASE_URL` and `RT_API_KEY` for the RT API.

## Limitations

- **Metacritic scraping is fragile** — no API exists; MC may change markup
- **First load is slow** (~10-15s) — fetches scores for ~60 titles, cached for 6h
- **No streams** — discovery addon only. Playback from your other addons
- **Render free tier sleeps** after 15min inactivity

## License

MIT
