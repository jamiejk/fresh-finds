'use strict';

/**
 * Fresh Finds Score (FFS) — aggregate of enabled review sources → 0–100.
 *
 * Priority:
 *  1. Hard outlets (RT, MC, FFC, LWL, Slant, Variety, Letterboxd)
 *  2. Soft signals if no hard outlets: review/overview sentiment
 *  3. TMDB vote×10 last resort (optional blend with sentiment)
 */

const { scoresFromEnabled } = require('./config');

const WEIGHTS = {
    rtCritic: 1,
    mc: 1,
    ffc: 1,
    lwl: 1,
    slant: 1,
    variety: 1,
    indiewire: 1,
    ebert: 1,
    paste: 0.95,
    avclub: 0.95,
    vulture: 0.9,
    thr: 0.9,
    rtAudience: 1,
    letterboxd: 1,
    mcUser: 0.8,
    sentiment: 0.7,
    tmdb: 0.5,
};

function weightedMean(entries) {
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
 * @param {object} scores
 * @param {object} config
 */
function computeFreshFindsScore(scores, config) {
    const enabled = config?.enabledSources || [];
    const { used, hasHardOutlets } = scoresFromEnabled(scores, enabled);

    const criticEntries = [];
    const audienceEntries = [];
    const parts = [];

    const push = (id, value, bucket) => {
        if (value == null || Number.isNaN(Number(value))) return;
        const v = Number(value);
        const weight = WEIGHTS[id] ?? 1;
        parts.push({ id, value: Math.round(v), bucket });
        const row = { id, value: v, weight, bucket };
        if (bucket === 'critic') criticEntries.push(row);
        else if (bucket === 'audience') audienceEntries.push(row);
        else if (bucket === 'soft') criticEntries.push(row); // soft counts toward critic blend
    };

    if (used.rtCritic != null) push('rtCritic', used.rtCritic, 'critic');
    if (used.mc != null) push('mc', used.mc, 'critic');
    if (used.ffc != null) push('ffc', used.ffc, 'critic');
    if (used.lwl != null) push('lwl', used.lwl, 'critic');
    if (used.slant != null) push('slant', used.slant, 'critic');
    if (used.variety != null) push('variety', used.variety, 'critic');
    for (const key of ['indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr']) {
        if (used[key] != null) push(key, used[key], 'critic');
    }
    if (used.rtAudience != null) push('rtAudience', used.rtAudience, 'audience');
    if (used.letterboxd != null) push('letterboxd', used.letterboxd, 'audience');
    if (used.mcUser != null) push('mcUser', used.mcUser, 'audience');

    let criticAvg = weightedMean(criticEntries);
    let audienceAvg = weightedMean(audienceEntries);
    let usedTmdb = false;
    let usedSentiment = false;

    const tmdbFallback = config?.tmdbFallback !== false && config?.tmdbFallback !== 'false';
    const sentimentOn = process.env.SENTIMENT_IN_FF !== 'false';

    const tmdbRaw =
        scores?.tmdbScore != null
            ? Number(scores.tmdbScore)
            : scores?.tmdb?.score != null
                ? Number(scores.tmdb.score)
                : null;
    const tmdbOk = tmdbRaw != null && !Number.isNaN(tmdbRaw) && tmdbRaw > 0;
    const sentRaw = used.sentiment != null ? Number(used.sentiment) : null;
    const sentOk = sentimentOn && sentRaw != null && !Number.isNaN(sentRaw);

    // Soft layer only when no hard outlet scores.
    // Use max(sentiment, TMDB) so a positive review lean can rescue a mid-TMDB
    // title without dragging high-TMDB titles below the gate.
    if (!hasHardOutlets) {
        if (sentOk && tmdbFallback && tmdbOk) {
            criticAvg = Math.max(sentRaw, tmdbRaw);
            usedSentiment = sentRaw >= tmdbRaw;
            usedTmdb = tmdbRaw >= sentRaw;
            parts.push({ id: 'sentiment', value: Math.round(sentRaw), bucket: 'soft' });
            parts.push({ id: 'tmdb', value: Math.round(tmdbRaw), bucket: 'fallback' });
            usedSentiment = true;
            usedTmdb = true;
        } else if (sentOk) {
            criticAvg = sentRaw;
            usedSentiment = true;
            parts.push({ id: 'sentiment', value: Math.round(sentRaw), bucket: 'soft' });
        } else if (tmdbFallback && tmdbOk) {
            criticAvg = tmdbRaw;
            usedTmdb = true;
            parts.push({ id: 'tmdb', value: Math.round(tmdbRaw), bucket: 'fallback' });
        }
    } else if (tmdbFallback && criticAvg == null && audienceAvg == null && tmdbOk) {
        criticAvg = tmdbRaw;
        usedTmdb = true;
        parts.push({ id: 'tmdb', value: Math.round(tmdbRaw), bucket: 'fallback' });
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
        usedSentiment,
        hasHardOutlets: !!hasHardOutlets,
    };
}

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
