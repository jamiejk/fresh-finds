'use strict';

/**
 * Measure how many catalog results each config produces.
 * Usage: node scripts/catalog-experiment.js
 */

const fs = require('fs');
const path = require('path');

// Load .env
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const t = line.trim();
        if (!t || t.startsWith('#') || !t.includes('=')) continue;
        const eq = t.indexOf('=');
        const k = t.slice(0, eq).trim();
        let v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (k && process.env[k] == null) process.env[k] = v;
    }
}

const { resolveConfig } = require('../src/config');
const { passesFreshFilter } = require('../src/fresh-score');
const { genreIdFor, matchesGenreLabel } = require('../src/genres');
const { discoverAll, enrichWithImdbIds, toStremioMeta } = require('../src/tmdb');
const { fetchScores } = require('../src/scores');
const tvmaze = require('../src/tvmaze');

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

function parseYmd(s) {
    if (!s || typeof s !== 'string') return null;
    const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
    return isNaN(d.getTime()) ? null : d;
}

function isFreshEnough(tmdbItem, details, dateAfter, dateBefore) {
    const raw =
        tmdbItem.release_date ||
        tmdbItem.first_air_date ||
        details?.release_date ||
        details?.first_air_date ||
        '';
    const d = parseYmd(raw);
    if (!d) return false;
    const after = parseYmd(dateAfter);
    const before = parseYmd(dateBefore);
    if (after && d < after) return false;
    if (before && d > before) return false;
    return true;
}

async function scoreItem(stremioType, item) {
    if (item.source === 'tvmaze') {
        const show = item.tvmaze;
        const meta = tvmaze.toStremioMeta(show);
        if (!meta) return null;
        const scores = { tmdbScore: null };
        try {
            const fetched = await fetchScores({
                imdbId: meta.id,
                title: meta.name,
                year: meta.year,
                type: 'series',
            });
            if (fetched) Object.assign(scores, fetched);
        } catch { /* ignore */ }
        return { meta, scores };
    }

    const meta = toStremioMeta(stremioType, item.tmdbData, item.details);
    if (!meta) return null;
    const tmdbScore = Math.round((item.tmdbData.vote_average || 0) * 10);
    const scores = { tmdbScore: tmdbScore || null };
    try {
        const fetched = await fetchScores({
            imdbId: meta.id,
            title: meta.name,
            year: meta.year,
            type: stremioType,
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
    return { meta, scores };
}

async function runOne(label, userConfig, stremioType, genreWanted = '') {
    const config = resolveConfig(userConfig);
    const tmdbType = stremioType === 'series' ? 'tv' : 'movie';
    const { dateAfter, dateBefore } = dateRange(config);
    const maxPages = Math.min(20, Math.max(5, Math.ceil(config.daysBack / 7)));
    const genreId = genreIdFor(tmdbType, genreWanted);
    const t0 = Date.now();

    const items = await discoverAll({
        type: tmdbType,
        dateAfter,
        dateBefore,
        maxPages,
        genreId,
        minVotes: config.minVoteCount,
    });
    let enriched = await enrichWithImdbIds(tmdbType, items);

    let mazeAdded = 0;
    if (stremioType === 'series') {
        try {
            const maze = await tvmaze.discoverPremieres({ dateAfter, dateBefore });
            const have = new Set(
                enriched
                    .map((e) => e.details?.imdb_id || e.details?.external_ids?.imdb_id)
                    .filter(Boolean)
            );
            for (const show of maze) {
                if (have.has(show.imdbId)) continue;
                if (genreWanted && !matchesGenreLabel(show.genres || [], genreWanted)) continue;
                enriched.push({
                    source: 'tvmaze',
                    tmdbData: {
                        name: show.name,
                        first_air_date: show.premiered,
                        overview: show.summary,
                        vote_average: 0,
                        vote_count: 0,
                    },
                    details: {
                        imdb_id: show.imdbId,
                        genres: (show.genres || []).map((g) => ({ name: g })),
                    },
                    tvmaze: show,
                });
                have.add(show.imdbId);
                mazeAdded++;
            }
        } catch { /* ignore */ }
    }

    let noImdb = 0;
    let old = 0;
    let genreDrop = 0;
    let scoreDrop = 0;
    let pass = 0;
    let tmdbOnly = 0;
    let withOutlet = 0;
    const ffScores = [];
    const BATCH = 20;

    for (let i = 0; i < enriched.length; i += BATCH) {
        const batch = enriched.slice(i, i + BATCH);
        const results = await Promise.all(batch.map((item) => scoreItem(stremioType, item)));
        for (let j = 0; j < results.length; j++) {
            const item = batch[j];
            const r = results[j];
            if (!r) {
                noImdb++;
                continue;
            }
            if (
                item.source !== 'tvmaze' &&
                !isFreshEnough(item.tmdbData, item.details, dateAfter, dateBefore)
            ) {
                old++;
                continue;
            }
            if (genreWanted && !matchesGenreLabel(r.meta.genres || [], genreWanted)) {
                genreDrop++;
                continue;
            }
            const { pass: ok, ff } = passesFreshFilter(r.scores, config);
            if (!ok) {
                scoreDrop++;
                continue;
            }
            pass++;
            if (ff.score != null) ffScores.push(ff.score);
            if (ff.usedTmdb) tmdbOnly++;
            else if (ff.parts?.some((p) => p.bucket !== 'fallback')) withOutlet++;
        }
    }

    ffScores.sort((a, b) => b - a);
    return {
        label,
        type: stremioType,
        genre: genreWanted || 'all',
        window: `${dateAfter}..${dateBefore}`,
        maxPages,
        discover: items.length,
        enriched: enriched.length,
        mazeAdded,
        noImdb,
        old,
        genreDrop,
        scoreDrop,
        results: pass,
        tmdbFallbackPass: tmdbOnly,
        outletPass: withOutlet,
        ffMin: ffScores.length ? ffScores[ffScores.length - 1] : null,
        ffMed: ffScores.length ? ffScores[Math.floor(ffScores.length / 2)] : null,
        ffMax: ffScores.length ? ffScores[0] : null,
        ms: Date.now() - t0,
        daysBack: config.daysBack,
        minFreshScore: config.minFreshScore,
        tmdbFallback: config.tmdbFallback,
    };
}

const scenarios = [
    ['default 30d FF≥70', { daysBack: 30, minFreshScore: 70 }, 'movie'],
    ['default 30d FF≥70', { daysBack: 30, minFreshScore: 70 }, 'series'],
    ['45d FF≥70', { daysBack: 45, minFreshScore: 70 }, 'movie'],
    ['45d FF≥70', { daysBack: 45, minFreshScore: 70 }, 'series'],
    ['60d FF≥70', { daysBack: 60, minFreshScore: 70 }, 'movie'],
    ['60d FF≥70', { daysBack: 60, minFreshScore: 70 }, 'series'],
    ['30d FF≥60', { daysBack: 30, minFreshScore: 60 }, 'movie'],
    ['30d FF≥60', { daysBack: 30, minFreshScore: 60 }, 'series'],
    ['30d FF≥50', { daysBack: 30, minFreshScore: 50 }, 'movie'],
    ['30d FF≥50', { daysBack: 30, minFreshScore: 50 }, 'series'],
    ['30d FF≥70 no TMDB fb', { daysBack: 30, minFreshScore: 70, tmdbFallback: false }, 'movie'],
    ['30d FF≥70 no TMDB fb', { daysBack: 30, minFreshScore: 70, tmdbFallback: false }, 'series'],
    ['30d FF≥70 RT+MC only', { daysBack: 30, minFreshScore: 70, enabledSources: 'rt,mc' }, 'movie'],
    ['30d FF≥70 RT+MC only', { daysBack: 30, minFreshScore: 70, enabledSources: 'rt,mc' }, 'series'],
    ['30d FF≥0 (no score gate)', { daysBack: 30, minFreshScore: 0 }, 'movie'],
    ['30d FF≥0 (no score gate)', { daysBack: 30, minFreshScore: 0 }, 'series'],
    ['30d FF≥70 Drama', { daysBack: 30, minFreshScore: 70 }, 'movie', 'Drama'],
    ['30d FF≥70 Comedy', { daysBack: 30, minFreshScore: 70 }, 'movie', 'Comedy'],
    ['30d FF≥70 Sci-Fi', { daysBack: 30, minFreshScore: 70 }, 'movie', 'Sci-Fi'],
    ['30d FF≥70 Drama', { daysBack: 30, minFreshScore: 70 }, 'series', 'Drama'],
    ['30d FF≥70 Comedy', { daysBack: 30, minFreshScore: 70 }, 'series', 'Comedy'],
];

(async () => {
    if (!process.env.TMDB_API_KEY) {
        console.error('TMDB_API_KEY required');
        process.exit(1);
    }

    console.log('Fresh Finds catalog size experiment\n');
    const rows = [];

    for (const s of scenarios) {
        const [label, cfg, type, genre] = s;
        process.stderr.write(`>> ${label} / ${type}${genre ? ' / ' + genre : ''}...\n`);
        try {
            const r = await runOne(label, cfg, type, genre || '');
            rows.push(r);
        } catch (e) {
            rows.push({ label, type, genre: genre || 'all', error: e.message });
            process.stderr.write(`   ERROR: ${e.message}\n`);
        }
    }

    // Table
    console.log(
        [
            'type'.padEnd(7),
            'results'.padStart(7),
            'cands'.padStart(6),
            'disc'.padStart(5),
            'scDrop'.padStart(6),
            'tmdbFB'.padStart(6),
            'outlet'.padStart(6),
            'ffMed'.padStart(5),
            'sec'.padStart(5),
            'config',
        ].join(' ')
    );
    console.log('-'.repeat(100));

    for (const r of rows) {
        if (r.error) {
            console.log(`${(r.type || '?').padEnd(7)} ERROR ${r.label}: ${r.error}`);
            continue;
        }
        const g = r.genre !== 'all' ? ` [${r.genre}]` : '';
        console.log(
            [
                r.type.padEnd(7),
                String(r.results).padStart(7),
                String(r.enriched).padStart(6),
                String(r.discover).padStart(5),
                String(r.scoreDrop).padStart(6),
                String(r.tmdbFallbackPass).padStart(6),
                String(r.outletPass).padStart(6),
                String(r.ffMed ?? '-').padStart(5),
                String(Math.round(r.ms / 1000)).padStart(5),
                r.label + g,
            ].join(' ')
        );
    }

    console.log('\n--- Funnel notes ---');
    console.log('cands  = after IMDb enrich (+ TVMaze for series)');
    console.log('scDrop = failed Fresh Finds score threshold');
    console.log('tmdbFB = passed using TMDB-only fallback (no RT/MC/etc yet)');
    console.log('outlet = passed with at least one real review outlet');
    console.log('Stremio shows first 50; more need skip/pagination.\n');

    // Write JSON for later
    const outPath = path.join(__dirname, '..', 'catalog-experiment-results.json');
    fs.writeFileSync(outPath, JSON.stringify(rows, null, 2));
    console.log('Wrote', outPath);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
