'use strict';

/**
 * Among recent titles that pass FF≥70, how many lack critic outlets,
 * and of those, how many have streams?
 *
 * Usage: node scripts/stream-coverage-experiment.js
 */

const fs = require('fs');
const path = require('path');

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
const { passesFreshFilter, computeFreshFindsScore } = require('../src/fresh-score');
const { discoverAll, enrichWithImdbIds, toStremioMeta } = require('../src/tmdb');
const { fetchScores } = require('../src/scores');
const { probeStreams, PROBE_BASES } = require('../src/streams');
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

function hasOutletScores(scores) {
    if (scores?.rt?.criticScore != null || scores?.rt?.audienceScore != null) return true;
    if (scores?.mc?.criticScore != null) return true;
    if (scores?.ffc?.score != null) return true;
    if (scores?.lwl?.score != null) return true;
    if (scores?.slant?.score != null) return true;
    if (scores?.variety?.score != null) return true;
    if (scores?.letterboxd?.score != null) return true;
    return false;
}

async function scoreItem(stremioType, item) {
    if (item.source === 'tvmaze') {
        const meta = tvmaze.toStremioMeta(item.tvmaze);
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

async function collectPassing(stremioType, daysBack = 30, minFreshScore = 70) {
    const config = resolveConfig({ daysBack, minFreshScore, tmdbFallback: true });
    const tmdbType = stremioType === 'series' ? 'tv' : 'movie';
    const { dateAfter, dateBefore } = dateRange(config);
    const maxPages = Math.min(20, Math.max(5, Math.ceil(config.daysBack / 7)));

    console.error(`[collect] ${stremioType} ${dateAfter}..${dateBefore} pages=${maxPages}`);

    const items = await discoverAll({
        type: tmdbType,
        dateAfter,
        dateBefore,
        maxPages,
        minVotes: 0,
    });
    let enriched = await enrichWithImdbIds(tmdbType, items);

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
                enriched.push({
                    source: 'tvmaze',
                    tmdbData: {
                        name: show.name,
                        first_air_date: show.premiered,
                        overview: show.summary,
                        vote_average: 0,
                    },
                    details: {
                        imdb_id: show.imdbId,
                        genres: (show.genres || []).map((g) => ({ name: g })),
                    },
                    tvmaze: show,
                });
                have.add(show.imdbId);
            }
        } catch { /* ignore */ }
    }

    const passing = [];
    const BATCH = 20;
    for (let i = 0; i < enriched.length; i += BATCH) {
        const batch = enriched.slice(i, i + BATCH);
        const results = await Promise.all(batch.map((item) => scoreItem(stremioType, item)));
        for (let j = 0; j < results.length; j++) {
            const item = batch[j];
            const r = results[j];
            if (!r) continue;
            if (
                item.source !== 'tvmaze' &&
                !isFreshEnough(item.tmdbData, item.details, dateAfter, dateBefore)
            ) {
                continue;
            }
            const { pass, ff } = passesFreshFilter(r.scores, config);
            if (!pass) continue;
            const outlet = hasOutletScores(r.scores);
            passing.push({
                imdbId: r.meta.id,
                name: r.meta.name,
                type: stremioType,
                ff: ff.score,
                usedTmdb: !!ff.usedTmdb,
                hasOutlet: outlet,
                tmdbScore: r.scores.tmdbScore,
            });
        }
    }
    return { config, dateAfter, dateBefore, passing };
}

async function probeList(titles, stremioType) {
    // Probe with limited concurrency (streams.js workers use 6 internally for filterWithStreams)
    const CONCURRENCY = 6;
    let i = 0;
    const out = [];

    async function worker() {
        while (i < titles.length) {
            const idx = i++;
            const t = titles[idx];
            if (idx % 10 === 0) {
                process.stderr.write(`  probe ${idx + 1}/${titles.length} ${stremioType}...\n`);
            }
            try {
                const r = await probeStreams(stremioType, t.imdbId);
                out[idx] = {
                    ...t,
                    streamAvailable: r.available,
                    streamCount: r.count || 0,
                    streamSources: r.sources || [],
                };
            } catch {
                out[idx] = {
                    ...t,
                    streamAvailable: false,
                    streamCount: 0,
                    streamSources: [],
                };
            }
        }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, titles.length) }, () => worker()));
    return out.filter(Boolean);
}

function summarize(label, rows) {
    const n = rows.length;
    const withStream = rows.filter((r) => r.streamAvailable).length;
    const pct = n ? Math.round((100 * withStream) / n) : 0;
    return { label, n, withStream, withoutStream: n - withStream, pct };
}

(async () => {
    if (!process.env.TMDB_API_KEY) {
        console.error('TMDB_API_KEY required');
        process.exit(1);
    }

    console.log('Stream coverage: titles that pass FF≥70 (30 days)\n');
    console.log('Probing indexes:', PROBE_BASES.join(', '));
    console.log('(Torrentio / Peerflix / TPB+ — “has streams” if ANY returns real streams)\n');

    const allRows = [];

    for (const type of ['movie', 'series']) {
        const { passing, dateAfter, dateBefore } = await collectPassing(type, 30, 70);
        console.error(`[collect] ${type}: ${passing.length} pass FF≥70 in ${dateAfter}..${dateBefore}`);

        const noCritic = passing.filter((p) => !p.hasOutlet || p.usedTmdb);
        // more precise: no outlet scores at all
        const lackingCritic = passing.filter((p) => !p.hasOutlet);
        const withCritic = passing.filter((p) => p.hasOutlet);

        console.error(`[probe] ${type}: ${lackingCritic.length} lacking critic data, ${withCritic.length} with outlets`);

        // Probe both groups (cap each group for time if huge — shouldn't be for 30d)
        const probedLacking = await probeList(lackingCritic, type);
        const probedWith = await probeList(withCritic, type);

        allRows.push(...probedLacking.map((r) => ({ ...r, group: 'no_outlet' })));
        allRows.push(...probedWith.map((r) => ({ ...r, group: 'has_outlet' })));

        const sLack = summarize(`${type} / no critic outlets`, probedLacking);
        const sHave = summarize(`${type} / has critic outlets`, probedWith);
        const sAll = summarize(`${type} / all FF≥70`, [...probedLacking, ...probedWith]);

        console.log('---');
        console.log(type.toUpperCase());
        console.log(
            `  All FF≥70:              ${sAll.n} total, ${sAll.withStream} with streams (${sAll.pct}%)`
        );
        console.log(
            `  No critic/audience data: ${sLack.n} total, ${sLack.withStream} with streams (${sLack.pct}%)`
        );
        console.log(
            `  Has outlet score:        ${sHave.n} total, ${sHave.withStream} with streams (${sHave.pct}%)`
        );

        // Sample names for the interesting cell
        const lackWith = probedLacking.filter((r) => r.streamAvailable).slice(0, 8);
        const lackWithout = probedLacking.filter((r) => !r.streamAvailable).slice(0, 5);
        if (lackWith.length) {
            console.log('  Examples: no critic data BUT has streams:');
            for (const r of lackWith) {
                console.log(`    · ${r.name} (${r.imdbId}) FF=${r.ff} streams≈${r.streamCount} [${(r.streamSources || []).join(',')}]`);
            }
        }
        if (lackWithout.length) {
            console.log('  Examples: no critic data AND no streams:');
            for (const r of lackWithout) {
                console.log(`    · ${r.name} (${r.imdbId}) FF=${r.ff} tmdb=${r.tmdbScore}`);
            }
        }
        console.log('');
    }

    const outPath = path.join(__dirname, '..', 'stream-coverage-results.json');
    fs.writeFileSync(outPath, JSON.stringify(allRows, null, 2));
    console.log('Wrote', outPath);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
