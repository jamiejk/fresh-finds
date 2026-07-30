'use strict';

const express = require('express');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { addonBuilder, getRouter } = require('stremio-addon-sdk');
const { resolveConfig } = require('./config');
const { computeFreshFindsScore, passesFreshFilter } = require('./fresh-score');
const { GENRE_OPTIONS, genreIdFor, matchesGenreLabel } = require('./genres');
const { discoverAll, enrichWithImdbIds, toStremioMeta } = require('./tmdb');
const { fetchScores } = require('./scores');
const { cached } = require('./cache');
const { CONFIGURE_HTML } = require('./configure-page');
const { ensureCert } = require('./cert');
const { filterWithStreams } = require('./streams');
const tvmaze = require('./tvmaze');
const { getWatchProvidersBatch } = require('./watch-providers');

const PORT = process.env.PORT || 7000;
const USE_HTTPS = process.env.USE_HTTPS !== 'false' && !process.env.PUBLIC_BASE_URL;
const PROTOCOL = USE_HTTPS ? 'https' : 'http';
const BASE_URL = process.env.PUBLIC_BASE_URL || `${PROTOCOL}://localhost:${PORT}`;

/**
 * Prefer the public URL the client actually used (tunnel / reverse proxy).
 * Avoids restarting the process just to refresh PUBLIC_BASE_URL.
 */
function publicBaseFromReq(req) {
    const xfProto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const xfHost = (req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    const host = xfHost || req.headers.host;
    if (host && !/^localhost\b|^127\.0\.0\.1\b/i.test(host)) {
        const proto = xfProto || (USE_HTTPS ? 'https' : 'https'); // tunnels are HTTPS
        return `${proto}://${host}`;
    }
    // Optional runtime file written by start-tunnel.ps1
    try {
        const tunnelFile = path.join(__dirname, '..', '.tunnel-url.txt');
        if (fs.existsSync(tunnelFile)) {
            const u = fs.readFileSync(tunnelFile, 'utf8').trim();
            if (u.startsWith('http')) return u.replace(/\/$/, '');
        }
    } catch { /* ignore */ }
    return BASE_URL;
}

// ── Manifest ─────────────────────────────────────────────
//
// The `config` array defines form fields that the SDK's built-in configure
// page and landing template know how to render. Values are passed to handlers
// as args.config (an object).
//
// We use the SDK's native config mechanism rather than a custom URL scheme.

const manifest = {
    id: 'org.jamie.freshfinds',
    version: '1.1.0',
    name: 'Fresh Finds',
    description: 'New movies & TV ranked by Fresh Finds Score — aggregate of RT, MC, LWL, Slant, FFC, Variety, Letterboxd',
    resources: ['catalog', 'meta'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: [
        {
            type: 'movie',
            id: 'fresh-finds',
            name: 'Fresh Finds',
            extra: [
                { name: 'skip', isRequired: false },
                { name: 'genre', isRequired: false, options: GENRE_OPTIONS },
            ],
        },
        {
            type: 'series',
            id: 'fresh-finds',
            name: 'Fresh Finds',
            extra: [
                { name: 'skip', isRequired: false },
                { name: 'genre', isRequired: false, options: GENRE_OPTIONS },
            ],
        },
    ],
    config: [
        { key: 'minFreshScore', title: 'Minimum Fresh Finds Score (0-100)', type: 'number', default: '70' },
        { key: 'enabledSources', title: 'Enabled sources (comma: rt,mc,ffc,lwl,slant,variety,letterboxd)', type: 'text', default: 'rt,mc,ffc,lwl,slant,variety,letterboxd' },
        { key: 'daysBack', title: 'Look Back (days)', type: 'number', default: '30' },
        { key: 'daysAhead', title: 'Look Ahead (days)', type: 'number', default: '0' },
        { key: 'requireStreams', title: 'Only show titles with streams available', type: 'checkbox', default: 'false' },
        { key: 'requireOnline', title: 'Only show titles available online (any service)', type: 'checkbox', default: 'false' },
        { key: 'watchRegions', title: 'Watch regions (e.g. GB,US)', type: 'text', default: 'GB,US' },
    ],
    behaviorHints: {
        configurable: true,
        configurationRequired: false,
    },
};

// ── Helpers ──────────────────────────────────────────────

function dateRange(config) {
    const now = new Date();
    const after = new Date(now);
    after.setDate(after.getDate() - config.daysBack);
    const before = new Date(now);
    before.setDate(before.getDate() + config.daysAhead);
    return {
        dateAfter: after.toISOString().split('T')[0],
        dateBefore: before.toISOString().split('T')[0],
    };
}

/**
 * Parse YYYY-MM-DD; return null if missing/invalid.
 */
function parseYmd(s) {
    if (!s || typeof s !== 'string') return null;
    const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
    return isNaN(d.getTime()) ? null : d;
}

/**
 * Hard freshness gate — never trust discover alone.
 * Uses the title's own release / first-air date from TMDB.
 */
function isFreshEnough(tmdbItem, details, dateAfter, dateBefore) {
    const raw =
        tmdbItem.release_date ||
        tmdbItem.first_air_date ||
        details?.release_date ||
        details?.first_air_date ||
        '';
    const d = parseYmd(raw);
    if (!d) return false; // no date = not "new"
    const after = parseYmd(dateAfter);
    const before = parseYmd(dateBefore);
    if (after && d < after) return false;
    if (before && d > before) return false;
    return true;
}

function buildDescription(originalDesc, scores) {
    const parts = [];
    if (scores.rt?.criticScore != null) parts.push(`RT Critic: ${scores.rt.criticScore}%`);
    if (scores.rt?.audienceScore != null) parts.push(`RT Audience: ${scores.rt.audienceScore}%`);
    if (scores.mc?.criticScore != null) parts.push(`MC Metascore: ${scores.mc.criticScore}`);
    if (scores.mc?.userScore != null) parts.push(`MC User: ${(scores.mc.userScore / 10).toFixed(1)}`);
    if (scores.ffc?.score != null) parts.push(`FFC: ${scores.ffc.score}`);
    if (scores.lwl?.score != null) parts.push(`LWL: ${scores.lwl.score}`);
    if (scores.slant?.score != null) parts.push(`Slant: ${scores.slant.score}`);
    if (scores.variety?.score != null) parts.push(`Variety: ${scores.variety.grade || scores.variety.score}`);
    if (scores.letterboxd?.score != null) parts.push(`Letterboxd: ${scores.letterboxd.score}`);

    const scoreLine = parts.length ? parts.join('  |  ') : 'No scores found';
    const desc = originalDesc ? originalDesc.slice(0, 200) : '';
    return `${scoreLine}\n\n${desc}`;
}

// ── Build the addon ──────────────────────────────────────

const builder = new addonBuilder(manifest);

// ── Catalog handler ──────────────────────────────────────

builder.defineCatalogHandler(async ({ type, id, extra, config: userConfig }) => {
    // Only handle our catalog IDs
    if (id !== 'fresh-finds') {
        return { metas: [] };
    }

    const config = resolveConfig(userConfig);
    const stremioType = type === 'series' ? 'series' : 'movie';
    const tmdbType = stremioType === 'series' ? 'tv' : 'movie';
    const skip = parseInt(extra?.skip) || 0;

    // Stremio may pass genre as string or omit; treat blank as all
    const genreWanted = (extra?.genre && String(extra.genre).trim()) || '';
    const genreId = genreIdFor(tmdbType, genreWanted);
    const { dateAfter, dateBefore } = dateRange(config);
    // Wider windows need more TMDB pages (~20 results/page).
    // 45 days → ~7 pages (~140 titles) before score filtering.
    const maxPages = Math.min(20, Math.max(5, Math.ceil(config.daysBack / 7)));

    try {
        // Cache TMDB discovery + IMDB enrichment (1h TTL)
                const cacheKey = `disc:${tmdbType}:${dateAfter}:${dateBefore}:${genreId}:${config.minVoteCount}:${maxPages}`;
                let enriched = await cached(cacheKey, async () => {
                    console.log(`[TMDB] Discovering ${tmdbType} ${dateAfter}->${dateBefore} (pages=${maxPages})`);
                    const items = await discoverAll({
                        type: tmdbType,
                        dateAfter,
                        dateBefore,
                        maxPages,
                        genreId,
                        minVotes: config.minVoteCount,
                    });
                    console.log(`[TMDB] Got ${items.length} items, enriching with IMDB IDs...`);
                    return await enrichWithImdbIds(tmdbType, items);
                }, 60 * 60 * 1000);

                // Series: merge TVMaze premieres (IMDB-linked) not already in TMDB set
                if (stremioType === 'series') {
                    try {
                        const mazeShows = await tvmaze.discoverPremieres({ dateAfter, dateBefore });
                        const have = new Set(
                            enriched
                                .map((e) => e.details?.imdb_id || e.details?.external_ids?.imdb_id)
                                .filter(Boolean)
                        );
                        let added = 0;
                        for (const show of mazeShows) {
                            if (have.has(show.imdbId)) continue;
                            if (genreWanted && !matchesGenreLabel(show.genres || [], genreWanted)) {
                                continue;
                            }
                            // Synthetic shape compatible with the score/meta loop
                            enriched.push({
                                source: 'tvmaze',
                                tmdbData: {
                                    name: show.name,
                                    first_air_date: show.premiered,
                                    overview: show.summary,
                                    vote_average: 0,
                                    vote_count: 0,
                                    poster_path: null,
                                },
                                details: {
                                    imdb_id: show.imdbId,
                                    genres: (show.genres || []).map((g) => ({ name: g })),
                                },
                                tvmaze: show,
                            });
                            have.add(show.imdbId);
                            added++;
                        }
                        if (added) console.log(`[TVMaze] merged ${added} extra series premieres`);
                    } catch (err) {
                        console.error('[TVMaze] merge failed:', err.message);
                    }
                }

                // Build metas with score enrichment
                // Freshness is enforced on the title's own release date (hard gate).
                const metas = [];
                const BATCH = 10;
                let droppedOld = 0;
                let droppedGenre = 0;
                let droppedScore = 0;

                for (let i = 0; i < enriched.length; i += BATCH) {
                    const batch = enriched.slice(i, i + BATCH);
                    const scored = await Promise.allSettled(
                        batch.map(async (item) => {
                            // TVMaze items already date-filtered; still run gate on premiere
                            if (item.source === 'tvmaze') {
                                const show = item.tvmaze;
                                const meta = tvmaze.toStremioMeta(show);
                                if (!meta) return null;

                                const scores = {
                                    rt: null, mc: null, ffc: null, lwl: null,
                                    slant: null, variety: null, letterboxd: null,
                                    bestCritic: null, bestAudience: null,
                                    imdbRating: null, tmdbScore: null,
                                };
                                try {
                                    const fetched = await fetchScores({
                                        imdbId: meta.id,
                                        title: meta.name,
                                        year: meta.year,
                                        type: 'series',
                                    });
                                    if (fetched) {
                                        for (const key of [
                                            'rt', 'mc', 'ffc', 'lwl', 'slant', 'variety', 'letterboxd',
                                            'imdbRating', 'bestCritic', 'bestAudience',
                                        ]) {
                                            if (fetched[key] != null) scores[key] = fetched[key];
                                        }
                                    }
                                } catch { /* ignore */ }

                                return {
                                    meta,
                                    scores,
                                    tmdbScore: 0,
                                    voteCount: 0,
                                    releaseDate: show.premiered || '',
                                    tmdbId: null,
                                };
                            }

                            // HARD freshness gate — drop classics even if discover was wrong
                            if (!isFreshEnough(item.tmdbData, item.details, dateAfter, dateBefore)) {
                                return { drop: 'old' };
                            }

                            const meta = toStremioMeta(stremioType, item.tmdbData, item.details);
                            if (!meta) return null;

                            const tmdbScore = Math.round((item.tmdbData.vote_average || 0) * 10);
                            const voteCount = item.tmdbData.vote_count || 0;
                            const releaseDate =
                                item.tmdbData.release_date ||
                                item.tmdbData.first_air_date ||
                                item.details?.release_date ||
                                item.details?.first_air_date ||
                                '';

                            // tmdbScore kept for fallback when no critic outlet has scored yet
                            const scores = {
                                rt: null,
                                mc: null,
                                ffc: null,
                                lwl: null,
                                slant: null,
                                variety: null,
                                letterboxd: null,
                                bestCritic: null,
                                bestAudience: null,
                                imdbRating: null,
                                tmdbScore: tmdbScore || null,
                            };

                            try {
                                const fetched = await fetchScores({
                                    imdbId: meta.id,
                                    title: meta.name,
                                    year: meta.year,
                                    type: stremioType,
                                });
                                if (fetched) {
                                    // Preserve multi-source blobs from score store + live APIs
                                    for (const key of [
                                        'rt', 'mc', 'ffc', 'lwl', 'slant', 'variety', 'letterboxd',
                                        'imdbRating', 'bestCritic', 'bestAudience',
                                    ]) {
                                        if (fetched[key] != null) scores[key] = fetched[key];
                                    }
                                }
                            } catch { /* score fetch failed — TMDB fallback still available */ }

                            if (releaseDate) {
                                meta.releaseInfo = releaseDate;
                                meta.year = releaseDate.substring(0, 4);
                            }

                            const tmdbId = item.details?.id || item.tmdbData?.id || null;
                            return { meta, scores, tmdbScore, voteCount, releaseDate, tmdbId };
                        })
                    );

                    for (const s of scored) {
                        if (s.status !== 'fulfilled' || !s.value) continue;
                        if (s.value.drop === 'old') { droppedOld++; continue; }
                        const { meta, scores, tmdbScore, voteCount, releaseDate, tmdbId } = s.value;

                        // Post-filter genre (TMDB discover can be loose; TVMaze needs this)
                        if (genreWanted) {
                            const names = meta.genres || [];
                            if (!matchesGenreLabel(names, genreWanted)) {
                                droppedGenre++;
                                continue;
                            }
                        }

                        const { pass, ff } = passesFreshFilter(scores, config);
                        if (!pass) {
                            droppedScore++;
                            continue;
                        }

                        const parts = [];
                        if (ff.score != null) {
                            parts.push(`✨ Fresh Finds: ${ff.score}`);
                            if (ff.usedTmdb) parts.push('(TMDB fallback)');
                        }
                        parts.push(`📅 ${releaseDate || meta.year || '?'}`);
                        // Breakdown of outlets that fed the aggregate
                        const en = new Set(config.enabledSources);
                        if (en.has('rt') && scores.rt?.criticScore != null) parts.push(`🍅 RT: ${scores.rt.criticScore}%`);
                        if (en.has('rt') && scores.rt?.audienceScore != null) parts.push(`🍿 RT Aud: ${scores.rt.audienceScore}%`);
                        if (en.has('mc') && scores.mc?.criticScore != null) parts.push(`⭐ MC: ${scores.mc.criticScore}`);
                        if (en.has('ffc') && scores.ffc?.score != null) parts.push(`🎬 FFC: ${scores.ffc.score}`);
                        if (en.has('lwl') && scores.lwl?.score != null) parts.push(`📖 LWL: ${scores.lwl.score}`);
                        if (en.has('slant') && scores.slant?.score != null) parts.push(`📐 Slant: ${scores.slant.score}`);
                        if (en.has('variety') && scores.variety?.score != null) {
                            parts.push(`📰 Variety: ${scores.variety.grade || scores.variety.score}`);
                        }
                        if (en.has('letterboxd') && scores.letterboxd?.score != null) {
                            parts.push(`📗 LB: ★${scores.letterboxd.avg ?? '?'}`);
                        }
                        if (tmdbScore && !ff.usedTmdb) {
                            parts.push(`TMDB: ${(tmdbScore / 10).toFixed(1)}`);
                        }
                        if (scores.imdbRating) parts.push(`IMDb: ${scores.imdbRating}`);

                        meta.description = parts.join('  |  ') + '\n\n' + (meta.description || '').slice(0, 200);
                        // Stremio shows imdbRating on posters — use Fresh Finds (÷10), not IMDb
                        if (ff.score != null) {
                            meta.imdbRating = (ff.score / 10).toFixed(1);
                        } else if (scores.imdbRating) {
                            meta.imdbRating = String(scores.imdbRating);
                        }
                        meta._tmdbId = tmdbId;
                        meta._ffScore = ff.score;
                        metas.push(meta);
                    }
                }

                // Sort by Fresh Finds score (best first)
                metas.sort((a, b) => (b._ffScore || 0) - (a._ffScore || 0));

                console.log(
                    `[Filter] ${stremioType}: kept=${metas.length} droppedOld=${droppedOld} ` +
                    `droppedGenre=${droppedGenre} droppedScore=${droppedScore} ` +
                    `(candidates≈${enriched.length}, pages=${maxPages}, FF≥${config.minFreshScore}, ` +
                    `genre=${genreWanted || 'all'}, sources=${config.enabledSources.join('+')})`
                );

                let filtered = metas;
                let droppedNoStream = 0;
                let droppedOffline = 0;

                // Digital / online availability (TMDB watch providers — any service type)
                if (filtered.length > 0) {
                    const withTmdb = filtered.filter((m) => m._tmdbId);
                    if (withTmdb.length) {
                        try {
                            const watchMap = await getWatchProvidersBatch(
                                tmdbType,
                                withTmdb.map((m) => m._tmdbId),
                                config.watchRegions
                            );
                            for (const m of filtered) {
                                if (!m._tmdbId) continue;
                                const w = watchMap.get(m._tmdbId);
                                if (w?.available && w.summary) {
                                    // Prepend online line into description
                                    m.description = `📺 ${w.summary}\n` + (m.description || '');
                                    m._online = true;
                                } else {
                                    m._online = false;
                                }
                            }
                        } catch (err) {
                            console.error('[watch] batch failed:', err.message);
                        }
                    }

                    if (config.requireOnline) {
                        const before = filtered.length;
                        filtered = filtered.filter((m) => m._online === true);
                        droppedOffline = before - filtered.length;
                        console.log(`[Online] ${filtered.length} kept, ${droppedOffline} not on digital services (${config.watchRegions.join('/')})`);
                    }
                }

                if (config.requireStreams && filtered.length > 0) {
                    console.log(`[Streams] Probing ${filtered.length} ${stremioType} titles (multi-index)...`);
                    const availability = await filterWithStreams(
                        filtered.map((m) => ({ imdbId: m.id, type: stremioType }))
                    );
                    const before = filtered.length;
                    filtered = filtered.filter((m) => availability.get(m.id));
                    droppedNoStream = before - filtered.length;
                    console.log(`[Streams] ${filtered.length} kept, ${droppedNoStream} dropped (no streams)`);
                }

                // Strip internal fields before returning to Stremio
                for (const m of filtered) {
                    delete m._tmdbId;
                    delete m._online;
                    delete m._ffScore;
                }

                const paged = filtered.slice(skip, skip + 50);
                console.log(`[Done] ${stremioType}: ${paged.length} items (skip=${skip}, droppedOld=${droppedOld}, droppedOffline=${droppedOffline}, droppedNoStream=${droppedNoStream}, window=${dateAfter}..${dateBefore})`);
                return { metas: paged };
    } catch (err) {
        console.error('Catalog error:', err.message);
        return { metas: [] };
    }
});

// ── Meta handler ─────────────────────────────────────────

builder.defineMetaHandler(async ({ type, id, config: userConfig }) => {
    try {
        const scores = await fetchScores({
            imdbId: id,
            title: '',
            year: '',
            type,
        });

        const meta = {};
        if (scores.rt || scores.mc) {
            meta.description = buildDescription('', scores);
        }
        return { meta };
    } catch {
        return { meta: {} };
    }
});

// ── Server setup ─────────────────────────────────────────
//
// Stremio's UI runs over HTTPS (web.stremio.com or the desktop app's internal
// browser). Browsers block HTTP requests from HTTPS pages ("mixed content").
// So for local development we MUST serve over HTTPS with a self-signed cert.
// The user accepts the cert warning once, then Stremio can fetch the manifest.
//
// In production (Render etc.), the hosting platform provides HTTPS termination.

const app = express();

// SDK router — handles /manifest.json, /catalog/, etc. with CORS built in
app.use(getRouter(builder.getInterface()));

// Our custom configure page (richer than the SDK's built-in one)
app.get('/configure', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.send(CONFIGURE_HTML.replace(/__BASE_URL__/g, publicBaseFromReq(req)));
});

// Root redirect
app.get('/', (_req, res) => {
    res.redirect('/configure');
});

if (USE_HTTPS) {
    ensureCert().then(({ key, cert }) => {
        https.createServer({ key, cert }, app).listen(PORT, () => {
            console.log(`\n  Fresh Finds running at ${BASE_URL}`);
            warmup();
        });
    }).catch(() => {
        app.listen(PORT, () => {
            console.log(`\n  Fresh Finds running at http://localhost:${PORT}`);
            warmup();
        });
    });
} else {
    app.listen(PORT, () => {
        console.log(`\n  Fresh Finds running at ${BASE_URL}`);
        warmup();
    });
}

// ── Warmup: pre-fetch both catalogs on boot so first user request is instant ─
function warmup() {
    const defaults = resolveConfig({});
    const { dateAfter, dateBefore } = dateRange(defaults);
    const maxPages = Math.min(10, Math.max(3, Math.ceil(defaults.daysBack / 15)));

    for (const tmdbType of ['movie', 'tv']) {
        const stremioType = tmdbType === 'movie' ? 'movie' : 'series';
        // Must match catalog handler cache key shape
        const cacheKey = `disc:${tmdbType}:${dateAfter}:${dateBefore}::0:${maxPages}`;

        cached(cacheKey, async () => {
            console.log(`[Warmup] Pre-fetching ${tmdbType} ${dateAfter}->${dateBefore}...`);
            const items = await discoverAll({
                type: tmdbType, dateAfter, dateBefore,
                maxPages, minVotes: 0,
            });
            // Drop anything outside the window before scoring
            const fresh = items.filter(it => isFreshEnough(it, it, dateAfter, dateBefore));
            const enriched = await enrichWithImdbIds(tmdbType, fresh);

            // Pre-fetch scores for all titles in the background
            // (persisted to disk — subsequent requests are instant)
            const BATCH = 10;
            for (let i = 0; i < enriched.length; i += BATCH) {
                await Promise.allSettled(
                    enriched.slice(i, i + BATCH).map(async (item) => {
                        const meta = toStremioMeta(stremioType, item.tmdbData, item.details);
                        if (!meta) return;
                        try {
                            await fetchScores({
                                imdbId: meta.id,
                                title: meta.name,
                                year: meta.year,
                                type: stremioType,
                            });
                        } catch { /* ignore */ }
                    })
                );
            }
            console.log(`[Warmup] ${tmdbType}: ${enriched.length} titles, scores cached`);
            return enriched;
        }, 60 * 60 * 1000).catch(err => {
            console.error(`[Warmup] ${tmdbType} failed:`, err.message);
        });
    }
}
