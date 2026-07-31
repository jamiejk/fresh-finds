'use strict';

/**
 * Custom HTML for the /configure page.
 * Uses the SDK's native config format: URL-encoded JSON in the path.
 * The SDK's getRouter parses this and passes it as args.config to handlers.
 *
 * The placeholder __BASE_URL__ is replaced at serve time.
 */

const CONFIGURE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Fresh Finds — Configure</title>
<style>
:root {
  --bg: #0f1117;
  --card: #1a1d29;
  --accent: #7b5cff;
  --accent-hover: #9177ff;
  --text: #e4e4e7;
  --muted: #8b8d97;
  --border: #2a2d3a;
  --ok: #3dd68c;
  --chip: #252836;
}
* { margin: 0; padding: 0; box-sizing: border-box; }
body {
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  min-height: 100vh;
  padding: 2rem 1rem;
  display: flex;
  justify-content: center;
}
.container { max-width: 620px; width: 100%; }
h1 { font-size: 1.6rem; margin-bottom: .4rem; }
.subtitle { color: var(--muted); margin-bottom: 2rem; font-size: .95rem; line-height: 1.45; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1.5rem;
  margin-bottom: 1.5rem;
}
.card h2 { font-size: 1.1rem; margin-bottom: .35rem; }
.card .card-desc { color: var(--muted); font-size: .82rem; margin-bottom: 1rem; line-height: 1.4; }
.field { margin-bottom: 1.2rem; }
.field:last-child { margin-bottom: 0; }
label {
  display: block;
  font-size: .85rem;
  color: var(--muted);
  margin-bottom: .4rem;
  font-weight: 500;
}
select, input[type="number"], input[type="text"] {
  width: 100%;
  padding: .6rem .8rem;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text);
  font-size: .95rem;
  outline: none;
  transition: border-color .15s;
}
select:focus, input:focus { border-color: var(--accent); }
.hint { font-size: .8rem; color: var(--muted); margin-top: .3rem; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
.score-row { display: flex; align-items: center; gap: .8rem; }
.score-row input { max-width: 100px; }
.score-row span { font-size: 1rem; color: var(--muted); }

/* Source matrix */
.matrix {
  width: 100%;
  border-collapse: collapse;
  font-size: .9rem;
}
.matrix th {
  text-align: left;
  font-size: .72rem;
  text-transform: uppercase;
  letter-spacing: .04em;
  color: var(--muted);
  font-weight: 600;
  padding: .4rem .5rem .6rem;
  border-bottom: 1px solid var(--border);
}
.matrix td {
  padding: .65rem .5rem;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}
.matrix tr:last-child td { border-bottom: none; }
.matrix .src-name { font-weight: 600; color: var(--text); }
.matrix .src-hint { font-size: .75rem; color: var(--muted); margin-top: .15rem; }
.role-pill {
  display: inline-block;
  font-size: .7rem;
  font-weight: 600;
  padding: .2rem .5rem;
  border-radius: 999px;
  background: var(--chip);
  color: var(--muted);
  white-space: nowrap;
}
.role-pill.critic { color: #c4b5fd; }
.role-pill.audience { color: #6ee7b7; }
.role-pill.both { color: #93c5fd; }
.matrix input[type="checkbox"] {
  width: 1.15rem;
  height: 1.15rem;
  accent-color: var(--accent);
  cursor: pointer;
}
.matrix-actions {
  display: flex;
  gap: .75rem;
  margin-top: .9rem;
  flex-wrap: wrap;
}
.matrix-actions button {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--muted);
  border-radius: 8px;
  padding: .35rem .75rem;
  font-size: .8rem;
  cursor: pointer;
}
.matrix-actions button:hover { border-color: var(--accent); color: var(--text); }

.score-source-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: .5rem;
}
.score-source-grid label {
  display: flex;
  align-items: center;
  gap: .4rem;
  padding: .5rem .8rem;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  color: var(--text);
  font-size: .88rem;
  margin: 0;
  font-weight: 400;
}
.score-source-grid input[type="radio"] { accent-color: var(--accent); }

.defaults-note {
  font-size: .8rem;
  color: var(--ok);
  margin-top: .75rem;
}

.install-btn {
  display: block;
  width: 100%;
  padding: 1rem;
  background: var(--accent);
  color: white;
  border: none;
  border-radius: 10px;
  font-size: 1.05rem;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  text-align: center;
  transition: background .15s;
}
.install-btn:hover { background: var(--accent-hover); }
.install-url {
  margin-top: 1rem;
  padding: .8rem;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-family: monospace;
  font-size: .8rem;
  color: var(--muted);
  word-break: break-all;
}
@media (max-width: 520px) {
  .row { grid-template-columns: 1fr; }
  .score-source-grid { grid-template-columns: 1fr; }
  .matrix .src-hint { display: none; }
}
</style>
</head>
<body>
<div class="container">
  <h1>Fresh Finds <span style="font-size:.95rem;color:var(--muted);font-weight:500">v__ADDON_VERSION__</span></h1>
  <p class="subtitle">Highly-rated <strong>new</strong> movies &amp; TV ranked by a <strong>Fresh Finds Score</strong> — aggregate of the sources you enable (not IMDb). Default: all sources on, FF ≥ 70.</p>

  <div class="card" style="border-color:var(--accent);padding:1rem 1.25rem;margin-bottom:1.25rem">
    <h2 style="font-size:1rem;margin-bottom:.35rem">What’s new</h2>
    <p style="font-size:.88rem;color:var(--text);margin-bottom:.5rem">__RELEASE_NOTE__</p>
    <p style="font-size:.8rem;color:var(--muted);margin-bottom:.6rem">
      Score database on this server: <strong style="color:var(--ok)">__SCORE_COUNT__</strong> titles loaded.
      Machine-readable: <a href="/version" style="color:var(--accent)">/version</a>
    </p>
    <details style="font-size:.8rem;color:var(--muted)">
      <summary style="cursor:pointer;color:var(--text)">Recent versions</summary>
      <ul style="margin:.5rem 0 0 1.1rem;line-height:1.5">__RELEASE_NOTES_LIST__</ul>
    </details>
    <p style="font-size:.78rem;color:var(--muted);margin-top:.75rem;line-height:1.4">
      <strong>Do you need to reinstall?</strong> Usually <strong>no</strong> — catalogs and scores update on the server automatically.
      Reinstall only if you want new config defaults, new source toggles, or Stremio shows an outdated addon version.
      Tip: open this page anytime to see the live version number.
    </p>
  </div>

  <p class="subtitle" style="margin-top:-.5rem;margin-bottom:1.5rem;font-size:.85rem;padding:.75rem 1rem;background:var(--card);border:1px solid var(--border);border-radius:10px;line-height:1.45">
    <strong>About load times:</strong> the <em>first</em> open of Movies or TV after the server wakes (or after config changes) can take <strong>30–90 seconds</strong> while we discover and score titles.
    After that, lists are cached (~30 min) and should feel quick. Free hosting (e.g. Render) also sleeps when idle — that first wake-up is the slow one.
  </p>

  <div class="card">
    <h2>Score sources</h2>
    <p class="card-desc">Choose which outlets count toward the filter. Scores are normalized to 0–100. Unchecked sources are ignored even if we have data.</p>

    <table class="matrix" id="sourceMatrix">
      <thead>
        <tr>
          <th style="width:2.5rem">On</th>
          <th>Source</th>
          <th style="width:5.5rem">Role</th>
        </tr>
      </thead>
      <tbody>
        <tr data-id="rt">
          <td><input type="checkbox" class="src-toggle" data-id="rt" checked></td>
          <td><div class="src-name">🍅 Rotten Tomatoes</div><div class="src-hint">Tomatometer + audience score</div></td>
          <td><span class="role-pill both">both</span></td>
        </tr>
        <tr data-id="mc">
          <td><input type="checkbox" class="src-toggle" data-id="mc" checked></td>
          <td><div class="src-name">⭐ Metacritic</div><div class="src-hint">Metascore 0–100</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="ffc">
          <td><input type="checkbox" class="src-toggle" data-id="ffc" checked></td>
          <td><div class="src-name">🎬 Film Freak Central</div><div class="src-hint">Walter Chaw · 4★ scale</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="lwl">
          <td><input type="checkbox" class="src-toggle" data-id="lwl" checked></td>
          <td><div class="src-name">📖 Little White Lies</div><div class="src-hint">Enjoyment + In Retrospect</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="slant">
          <td><input type="checkbox" class="src-toggle" data-id="slant" checked></td>
          <td><div class="src-name">📐 Slant Magazine</div><div class="src-hint">4★ scale → 0–100</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="variety">
          <td><input type="checkbox" class="src-toggle" data-id="variety" checked></td>
          <td><div class="src-name">📰 Variety</div><div class="src-hint">Letter grades when present</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="indiewire">
          <td><input type="checkbox" class="src-toggle" data-id="indiewire" checked></td>
          <td><div class="src-name">🎬 IndieWire</div><div class="src-hint">Letter grade · vision fallback</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="ebert">
          <td><input type="checkbox" class="src-toggle" data-id="ebert" checked></td>
          <td><div class="src-name">👍 RogerEbert.com</div><div class="src-hint">4★ scale</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="paste">
          <td><input type="checkbox" class="src-toggle" data-id="paste" checked></td>
          <td><div class="src-name">📋 Paste</div><div class="src-hint">x/10 or grade</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="avclub">
          <td><input type="checkbox" class="src-toggle" data-id="avclub" checked></td>
          <td><div class="src-name">🥑 AV Club</div><div class="src-hint">Letter grade</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="vulture">
          <td><input type="checkbox" class="src-toggle" data-id="vulture" checked></td>
          <td><div class="src-name">🗽 Vulture</div><div class="src-hint">Vision / sentiment</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="thr">
          <td><input type="checkbox" class="src-toggle" data-id="thr" checked></td>
          <td><div class="src-name">🎥 Hollywood Reporter</div><div class="src-hint">Vision / sentiment</div></td>
          <td><span class="role-pill critic">critic</span></td>
        </tr>
        <tr data-id="letterboxd">
          <td><input type="checkbox" class="src-toggle" data-id="letterboxd" checked></td>
          <td><div class="src-name">📗 Letterboxd</div><div class="src-hint">Community average ★</div></td>
          <td><span class="role-pill audience">audience</span></td>
        </tr>
      </tbody>
    </table>
    <div class="matrix-actions">
      <button type="button" id="btnAll">Select all</button>
      <button type="button" id="btnNone">Select none</button>
      <button type="button" id="btnCritics">Critics only</button>
    </div>
  </div>

  <div class="card">
    <h2>Fresh Finds Score</h2>
    <p class="card-desc">
      We average enabled <em>critic</em> outlets and enabled <em>audience</em> outlets separately,
      then blend <strong>75% critics + 25% audience</strong> when both exist.
      Poster rating in Stremio shows this score (÷10), not IMDb.
    </p>

    <div class="field">
      <label>Minimum Fresh Finds Score</label>
      <div class="score-row">
        <input type="number" id="minFreshScore" min="0" max="100" value="70" step="5">
        <span>/ 100</span>
      </div>
      <p class="hint">0 disables the score gate (date filter only). Default 70.</p>
    </div>
    <p class="defaults-note">If no enabled outlet has scored a title yet, TMDB is used as a soft fallback so brand-new releases still appear.</p>
  </div>

  <div class="card">
    <h2>Freshness & availability</h2>

    <div class="row">
      <div class="field">
        <label>Look back (days)</label>
        <input type="number" id="daysBack" min="1" max="365" value="30">
      </div>
      <div class="field">
        <label>Look ahead (days)</label>
        <input type="number" id="daysAhead" min="0" max="365" value="0">
        <p class="hint">Upcoming releases</p>
      </div>
    </div>

    <div class="field" style="margin-top:1.2rem">
      <label style="display:flex;align-items:center;gap:.6rem;color:var(--text);cursor:pointer;font-weight:500">
        <input type="checkbox" id="requireStreams" style="width:auto;accent-color:var(--accent)">
        Only show titles with streams available
      </label>
      <p class="hint">Probes public stream indexes (Torrentio, Peerflix, TPB+). Cached 24h.</p>
    </div>

    <div class="field" style="margin-top:1rem">
      <label style="display:flex;align-items:center;gap:.6rem;color:var(--text);cursor:pointer;font-weight:500">
        <input type="checkbox" id="requireOnline" style="width:auto;accent-color:var(--accent)">
        Only show titles available online (any service)
      </label>
      <p class="hint">TMDB watch providers — stream, free, ads, rent, or buy.</p>
    </div>

    <div class="field" style="margin-top:1rem">
      <label>Watch regions</label>
      <input type="text" id="watchRegions" value="GB,US" placeholder="GB,US">
      <p class="hint">Comma-separated ISO country codes</p>
    </div>
  </div>

  <a href="#" class="install-btn" id="installBtn">Install in Stremio</a>
  <div class="install-url" id="installUrl"></div>
</div>

<script>
const ALL_SOURCES = ['rt','mc','ffc','lwl','slant','variety','indiewire','ebert','paste','avclub','vulture','thr','letterboxd'];
const CRITIC_SOURCES = ['rt','mc','ffc','lwl','slant','variety','indiewire','ebert','paste','avclub','vulture','thr'];

function enabledSources() {
  return ALL_SOURCES.filter(id => {
    const el = document.querySelector('.src-toggle[data-id="' + id + '"]');
    return el && el.checked;
  });
}

function getSettings() {
  const src = enabledSources();
  const minFresh = document.getElementById('minFreshScore').value || '70';
  return {
    minFreshScore: minFresh,
    // legacy key so older installs still parse
    minCriticScore: minFresh,
    minAudienceScore: '0',
    scoreSource: 'either',
    enabledSources: src.length ? src.join(',') : ALL_SOURCES.join(','),
    daysBack: document.getElementById('daysBack').value,
    daysAhead: document.getElementById('daysAhead').value,
    requireStreams: document.getElementById('requireStreams').checked,
    requireOnline: document.getElementById('requireOnline').checked,
    watchRegions: document.getElementById('watchRegions').value || 'GB,US',
  };
}

function updateUrl() {
  const settings = getSettings();
  const encoded = encodeURIComponent(JSON.stringify(settings));
  const host = window.location.host;
  const installHref = 'stremio://' + host + '/' + encoded + '/manifest.json';
  document.getElementById('installBtn').href = installHref;
  document.getElementById('installUrl').textContent =
    window.location.protocol + '//' + host + '/' + encoded + '/manifest.json';
}

function setSources(ids) {
  const set = new Set(ids);
  document.querySelectorAll('.src-toggle').forEach(el => {
    el.checked = set.has(el.dataset.id);
  });
  updateUrl();
}

document.getElementById('btnAll').addEventListener('click', () => setSources(ALL_SOURCES));
document.getElementById('btnNone').addEventListener('click', () => {
  document.querySelectorAll('.src-toggle').forEach(el => { el.checked = false; });
  updateUrl();
});
document.getElementById('btnCritics').addEventListener('click', () => setSources(CRITIC_SOURCES));

document.querySelectorAll('input, select').forEach(el => {
  el.addEventListener('input', updateUrl);
  el.addEventListener('change', updateUrl);
});

updateUrl();
</script>
</body>
</html>`;

module.exports = { CONFIGURE_HTML };
