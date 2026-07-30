'use strict';

/**
 * Fresh Finds Score (FFS) — aggregate of enabled review sources → 0–100.
 *
 * Not a max-of (that favours the single highest outlet). Not IMDb.
 * Equal-weight mean within critic / audience buckets, then blend:
 *   75% critics + 25% audience when both exist.
 * TMDB is only a last-resort fill when no outlet has scored yet.
 */

const { scoresFromEnabled } = require('./config');

/** Per-source weight when averaging within a bucket (all equal for now). */
const WEIGHTS = {
    rtCritic: 1,
    mc: 1,
    ffc: 1,
    lwl: 1,
    slant: 1,
    variety: 1,
    rtAudience: 1,
    letterboxd: 1,
    mcUser: 0.8,
    tmdb: 0.5, // only if nothing else
};

function weightedMean(entries) {
    // entries: [{ value, weight }]
    let num = 0;
    let den = 0;
    for (const e of entries) {
        if (e.value == null || Number.isNaN(e.value)) continue;
        const w = e.weight > 0 ? e.weight : 1;
        num += Number(e.value) * w;
        den += w;
    }
    if (den <= 0) return null;
    return num / den;
}

/**
 * @param {object} scores - store / live blobs + optional tmdbScore
 * @param {object} config - resolveConfig() result
 * @returns {{
 *   score: number|null,
 *   criticAvg: number|null,
 *   audienceAvg: number|null,
 *   parts: Array<{ id: string, value: number, bucket: string }>,
 *   usedTmdb: boolean,
 * }}
 */
function computeFreshFindsScore(scores, config) {
    const enabled = config?.enabledSources || [];
    const { used } = scoresFromEnabled(scores, enabled);

    const criticEntries = [];
    const audienceEntries = [];
    const parts = [];

    const push = (id, value, bucket) => {
        if (value == null || Number.isNaN(Number(value))) return;
        const v = Number(value);
        const weight = WEIGHTS[id] ?? 1;
        const row = { id, value: v, weight, bucket };
        parts.push({ id, value: Math.round(v), bucket });
        if (bucket === 'critic') criticEntries.push(row);
        else audienceEntries.push(row);
    };

    if (used.rtCritic != null) push('rtCritic', used.rtCritic, 'critic');
    if (used.mc != null) push('mc', used.mc, 'critic');
    if (used.ffc != null) push('ffc', used.ffc, 'critic');
    if (used.lwl != null) push('lwl', used.lwl, 'critic');
    if (used.slant != null) push('slant', used.slant, 'critic');
    if (used.variety != null) push('variety', used.variety, 'critic');
    if (used.rtAudience != null) push('rtAudience', used.rtAudience, 'audience');
    if (used.letterboxd != null) push('letterboxd', used.letterboxd, 'audience');
    if (used.mcUser != null) push('mcUser', used.mcUser, 'audience');

    let criticAvg = weightedMean(criticEntries);
    let audienceAvg = weightedMean(audienceEntries);
    let usedTmdb = false;

    const tmdbFallback = config?.tmdbFallback !== false && config?.tmdbFallback !== 'false';
    if (criticAvg == null && audienceAvg == null && tmdbFallback) {
        const tmdb =
            scores?.tmdbScore != null
                ? Number(scores.tmdbScore)
                : scores?.tmdb?.score != null
                    ? Number(scores.tmdb.score)
                    : null;
        if (tmdb != null && !Number.isNaN(tmdb) && tmdb > 0) {
            criticAvg = tmdb;
            usedTmdb = true;
            parts.push({ id: 'tmdb', value: Math.round(tmdb), bucket: 'fallback' });
        }
    }

    let score = null;
    if (criticAvg != null && audienceAvg != null) {
        score = 0.75 * criticAvg + 0.25 * audienceAvg;
    } else if (criticAvg != null) {
        score = criticAvg;
    } else if (audienceAvg != null) {
        score = audienceAvg;
    }

    if (score != null) score = Math.max(0, Math.min(100, Math.round(score)));

    return {
        score,
        criticAvg: criticAvg != null ? Math.round(criticAvg) : null,
        audienceAvg: audienceAvg != null ? Math.round(audienceAvg) : null,
        parts,
        usedTmdb,
    };
}

/**
 * Primary catalogue gate on Fresh Finds Score.
 * minFreshScore of 0 disables the FFS threshold.
 */
function passesFreshFilter(scores, config) {
    const ff = computeFreshFindsScore(scores, config);
    const min = config.minFreshScore != null ? config.minFreshScore : config.minCriticScore;
    if (!min || min <= 0) return { pass: true, ff };

    if (ff.score == null) return { pass: false, ff };
    return { pass: ff.score >= min, ff };
}

module.exports = {
    computeFreshFindsScore,
    passesFreshFilter,
    WEIGHTS,
};
