'use strict';

/**
 * Map heterogeneous critic / audience scales onto 0–100.
 * Native values are stored alongside; filters use normalized scores.
 */

function clamp100(n) {
    if (n == null || Number.isNaN(n)) return null;
    return Math.max(0, Math.min(100, Math.round(n)));
}

/** 0–4 star scales (FFC, Slant) including halves */
function starsOutOf4(stars) {
    if (stars == null || Number.isNaN(stars)) return null;
    return clamp100((Number(stars) / 4) * 100);
}

/** 0.5–5 scales (Letterboxd) or 1–5 (LWL axes) */
function starsOutOf5(stars) {
    if (stars == null || Number.isNaN(stars)) return null;
    return clamp100((Number(stars) / 5) * 100);
}

/**
 * Little White Lies: fuse Enjoyment + In Retrospect (average of present axes).
 * Anticipation is hype, not verdict — left out of the fused score.
 */
function lwlFusedScore(enjoyment, retrospect) {
    const parts = [enjoyment, retrospect]
        .map((x) => (x == null ? null : Number(x)))
        .filter((x) => x != null && !Number.isNaN(x));
    if (!parts.length) return null;
    const avg = parts.reduce((a, b) => a + b, 0) / parts.length;
    return starsOutOf5(avg);
}

/**
 * Variety-style letter grades → 0–100 (rough Metacritic-ish midpoints).
 * Accepts "A+", "a-", "B +", etc.
 */
const VARIETY_LETTER_MAP = {
    'A+': 97,
    A: 93,
    'A-': 90,
    'B+': 86,
    B: 83,
    'B-': 79,
    'C+': 74,
    C: 70,
    'C-': 66,
    'D+': 60,
    D: 55,
    'D-': 50,
    F: 35,
    'F+': 40,
    'F-': 30,
};

function varietyLetterToScore(grade) {
    if (grade == null) return null;
    const g = String(grade).trim().toUpperCase().replace(/\s+/g, '');
    if (!g) return null;
    if (VARIETY_LETTER_MAP[g] != null) return VARIETY_LETTER_MAP[g];
    // Single letter without +/- already handled; bare fail
    return null;
}

/**
 * Parse FFC-style four-star strings (asterisks over 4, optional half).
 * @returns {number|null} stars out of 4
 */
function parseFfcStars(text) {
    if (!text) return null;
    const s = String(text).replace(/\s+/g, ' ').trim();

    if (/zero\s*stars?/i.test(s) || /^0\s*\/\s*\*{0,4}/.test(s)) return 0;

    // e.g. three stars + half over four, or four over four
    const m = s.match(/([*]{0,4})\s*([½1\/.5]|1\/2)?\s*\/\s*\*{1,4}/);
    if (m) {
        let stars = (m[1] || '').length;
        const frac = m[2] || '';
        if (frac && /[½]|1\/2|\.5/.test(frac)) stars += 0.5;
        if (stars > 4) stars = 4;
        return stars;
    }

    // Fallback: N/4 or N.5/4
    const n4 = s.match(/(\d(?:\.\d)?)\s*\/\s*4\b/);
    if (n4) return Math.min(4, parseFloat(n4[1]));

    return null;
}

/**
 * Parse Slant-style ratings: "3/4", "★★★☆", "3.5 out of 4"
 */
function parseSlantStars(text) {
    if (!text) return null;
    const s = String(text);

    const n4 = s.match(/(\d(?:\.\d)?)\s*\/\s*4\b/) || s.match(/(\d(?:\.\d)?)\s*out of\s*4/i);
    if (n4) return Math.min(4, parseFloat(n4[1]));

    const filled = (s.match(/★/g) || []).length;
    const half = /½|✭|⭐️?\.5/.test(s) ? 0.5 : 0;
    if (filled > 0) return Math.min(4, filled + half);

    return parseFfcStars(s);
}

/**
 * Recompute bestCritic / bestAudience from all known source blobs on an entry.
 */
function recomputeBests(entry) {
    if (!entry || typeof entry !== 'object') return entry;

    const criticParts = [
        entry.rt?.criticScore,
        entry.mc?.criticScore,
        entry.ffc?.score,
        entry.lwl?.score,
        entry.slant?.score,
        entry.variety?.score,
        entry.indiewire?.score,
        entry.ebert?.score,
        entry.paste?.score,
        entry.avclub?.score,
        entry.vulture?.score,
        entry.thr?.score,
        entry.sentiment?.score,
    ].filter((s) => s != null && !Number.isNaN(Number(s))).map(Number);

    const audienceParts = [
        entry.rt?.audienceScore,
        entry.letterboxd?.score,
        entry.mc?.userScore != null ? entry.mc.userScore : null, // already 0–100-ish if set
    ].filter((s) => s != null && !Number.isNaN(Number(s))).map(Number);

    entry.bestCritic = criticParts.length ? Math.max(...criticParts) : null;
    entry.bestAudience = audienceParts.length ? Math.max(...audienceParts) : null;
    return entry;
}

function hasAnyReviewerScore(entry) {
    if (!entry) return false;
    const keys = [
        'ffc', 'lwl', 'slant', 'variety', 'letterboxd',
        'indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr',
    ];
    if (keys.some((k) => entry[k]?.score != null)) return true;
    if (entry.sentiment?.score != null) return true;
    return false;
}

module.exports = {
    clamp100,
    starsOutOf4,
    starsOutOf5,
    lwlFusedScore,
    varietyLetterToScore,
    VARIETY_LETTER_MAP,
    parseFfcStars,
    parseSlantStars,
    recomputeBests,
    hasAnyReviewerScore,
};
