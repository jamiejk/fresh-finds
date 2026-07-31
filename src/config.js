'use strict';

/**
 * User configuration defaults and helper.
 * The SDK passes config as a JSON object via args.config — no base64 encoding needed.
 */

/** All known score sources (keys used in config + score store). */
const SOURCE_DEFS = [
    { id: 'rt', label: 'Rotten Tomatoes', role: 'both', hint: 'Critic % + audience %' },
    { id: 'mc', label: 'Metacritic', role: 'critic', hint: 'Metascore 0–100' },
    { id: 'ffc', label: 'Film Freak Central', role: 'critic', hint: '4★ → 0–100' },
    { id: 'lwl', label: 'Little White Lies', role: 'critic', hint: 'Enjoyment + In Retrospect' },
    { id: 'slant', label: 'Slant Magazine', role: 'critic', hint: '4★ → 0–100' },
    { id: 'variety', label: 'Variety', role: 'critic', hint: 'Letter grade → 0–100' },
    { id: 'indiewire', label: 'IndieWire', role: 'critic', hint: 'Letter grade / vision' },
    { id: 'ebert', label: 'RogerEbert.com', role: 'critic', hint: '4★ scale' },
    { id: 'paste', label: 'Paste Magazine', role: 'critic', hint: 'x/10 or grade' },
    { id: 'avclub', label: 'AV Club', role: 'critic', hint: 'Letter grade' },
    { id: 'vulture', label: 'Vulture', role: 'critic', hint: 'Vision / sentiment' },
    { id: 'thr', label: 'Hollywood Reporter', role: 'critic', hint: 'Vision / sentiment' },
    { id: 'letterboxd', label: 'Letterboxd', role: 'audience', hint: 'Community ★ → 0–100' },
];

const ALL_SOURCE_IDS = SOURCE_DEFS.map((s) => s.id);

const DEFAULTS = {
    // Primary gate: Fresh Finds aggregate score (0–100)
    minFreshScore: 70,
    // Legacy keys still accepted (map into minFreshScore if minFreshScore omitted)
    minCriticScore: 70,
    minAudienceScore: 0,
    scoreSource: 'either',
    // Comma-separated; all on by default
    enabledSources: ALL_SOURCE_IDS.join(','),
    daysBack: 30,
    daysAhead: 0,
    contentType: 'all',
    minVoteCount: 0,
    requireStreams: false,
    requireOnline: false,
    watchRegions: 'GB,US',
    // If no RT/MC/LWL/… score yet, include TMDB×10 in the Fresh Finds aggregate
    tmdbFallback: true,
};

function truthy(v) {
    if (v === true || v === 1) return true;
    if (v === false || v === 0 || v == null) return false;
    const s = String(v).toLowerCase().trim();
    return s === 'true' || s === '1' || s === 'yes' || s === 'on';
}

function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
}

/**
 * Parse enabledSources from string, array, or object of flags.
 * @returns {string[]}
 */
function parseEnabledSources(raw) {
    if (Array.isArray(raw)) {
        return raw.map(String).map((s) => s.trim().toLowerCase()).filter((id) => ALL_SOURCE_IDS.includes(id));
    }
    if (raw && typeof raw === 'object') {
        return ALL_SOURCE_IDS.filter((id) => truthy(raw[id]));
    }
    const s = String(raw ?? DEFAULTS.enabledSources);
    const list = s
        .split(/[,|;]+/)
        .map((x) => x.trim().toLowerCase())
        .filter((id) => ALL_SOURCE_IDS.includes(id));
    // Empty string = none selected (explicit); missing falls through to defaults in resolveConfig
    return list;
}

function resolveConfig(userConfig = {}) {
    const config = { ...DEFAULTS, ...userConfig };
    config.minCriticScore = clamp(parseInt(config.minCriticScore, 10) || 0, 0, 100);
    config.minAudienceScore = clamp(parseInt(config.minAudienceScore, 10) || 0, 0, 100);
    // Prefer explicit minFreshScore; else legacy minCriticScore
    const rawFresh = userConfig.minFreshScore != null
        ? userConfig.minFreshScore
        : (userConfig.minCriticScore != null ? userConfig.minCriticScore : DEFAULTS.minFreshScore);
    config.minFreshScore = clamp(parseInt(rawFresh, 10) || 0, 0, 100);
    config.daysBack = clamp(parseInt(config.daysBack, 10) || 30, 1, 365);
    config.daysAhead = clamp(parseInt(config.daysAhead, 10) || 0, 0, 365);
    config.minVoteCount = Math.max(0, parseInt(config.minVoteCount, 10) || 0);
    config.requireStreams = truthy(config.requireStreams);
    config.requireOnline = truthy(config.requireOnline);
    // Default true unless explicitly disabled
    if (Object.prototype.hasOwnProperty.call(userConfig, 'tmdbFallback')) {
        config.tmdbFallback = truthy(config.tmdbFallback);
    } else {
        config.tmdbFallback = true;
    }

    if (Object.prototype.hasOwnProperty.call(userConfig, 'enabledSources')) {
        config.enabledSources = parseEnabledSources(userConfig.enabledSources);
    } else {
        config.enabledSources = parseEnabledSources(DEFAULTS.enabledSources);
    }
    if (!config.enabledSources.length) {
        // Safety: never filter with zero sources in a broken install URL — fall back to all
        config.enabledSources = [...ALL_SOURCE_IDS];
    }

    const regions = String(config.watchRegions || DEFAULTS.watchRegions)
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    config.watchRegions = regions.length ? regions : ['GB', 'US'];
    return config;
}

/**
 * Critic / audience numbers from only the sources the user enabled.
 * @returns {{ bestCritic: number|null, bestAudience: number|null, used: object }}
 */
function scoresFromEnabled(scores, enabledList) {
    const enabled = new Set(
        (enabledList || ALL_SOURCE_IDS).map((s) => String(s).toLowerCase())
    );
    const critic = [];
    const audience = [];
    const used = {};

    if (enabled.has('rt')) {
        if (scores?.rt?.criticScore != null) {
            critic.push(Number(scores.rt.criticScore));
            used.rtCritic = scores.rt.criticScore;
        }
        if (scores?.rt?.audienceScore != null) {
            audience.push(Number(scores.rt.audienceScore));
            used.rtAudience = scores.rt.audienceScore;
        }
    }
    if (enabled.has('mc') && scores?.mc?.criticScore != null) {
        critic.push(Number(scores.mc.criticScore));
        used.mc = scores.mc.criticScore;
    }
    if (enabled.has('ffc') && scores?.ffc?.score != null) {
        critic.push(Number(scores.ffc.score));
        used.ffc = scores.ffc.score;
    }
    if (enabled.has('lwl') && scores?.lwl?.score != null) {
        critic.push(Number(scores.lwl.score));
        used.lwl = scores.lwl.score;
    }
    if (enabled.has('slant') && scores?.slant?.score != null) {
        critic.push(Number(scores.slant.score));
        used.slant = scores.slant.score;
    }
    if (enabled.has('variety') && scores?.variety?.score != null) {
        critic.push(Number(scores.variety.score));
        used.variety = scores.variety.score;
    }
    for (const key of ['indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr']) {
        if (enabled.has(key) && scores?.[key]?.score != null) {
            critic.push(Number(scores[key].score));
            used[key] = scores[key].score;
        }
    }
    if (enabled.has('letterboxd') && scores?.letterboxd?.score != null) {
        audience.push(Number(scores.letterboxd.score));
        used.letterboxd = scores.letterboxd.score;
    }
    // MC user score rarely set; treat as audience if present and mc enabled
    if (enabled.has('mc') && scores?.mc?.userScore != null) {
        audience.push(Number(scores.mc.userScore));
        used.mcUser = scores.mc.userScore;
    }

    // Soft signals (vision/sentiment) — used only when hard outlets are empty
    if (scores?.sentiment?.score != null) {
        used.sentiment = Number(scores.sentiment.score);
    }
    // Outlet stored with via:vision still counts above via score fields

    return {
        bestCritic: critic.length ? Math.max(...critic) : null,
        bestAudience: audience.length ? Math.max(...audience) : null,
        used,
        hasHardOutlets: critic.length > 0 || audience.length > 0,
    };
}

/**
 * Score gate using enabled sources only.
 * minCriticScore / minAudienceScore of 0 means that threshold is DISABLED.
 *
 * When no enabled critic outlet has scored a title yet (common for brand-new
 * releases), optionally fall back to TMDB vote_average×10 so the catalogue
 * isn't empty while RT/MC/etc. catch up. Controlled by config.tmdbFallback
 * (default true).
 */
function passesFilter(scores, config) {
    let { bestCritic, bestAudience } = scoresFromEnabled(scores, config.enabledSources);

    const tmdbFallback = config.tmdbFallback !== false && config.tmdbFallback !== 'false';
    if (bestCritic == null && tmdbFallback) {
        const tmdb =
            scores?.tmdbScore != null
                ? Number(scores.tmdbScore)
                : scores?.tmdb?.score != null
                    ? Number(scores.tmdb.score)
                    : null;
        if (tmdb != null && !Number.isNaN(tmdb) && tmdb > 0) {
            bestCritic = tmdb;
        }
    }

    const criticEnabled = config.minCriticScore > 0;
    const audienceEnabled = config.minAudienceScore > 0;
    const criticOk = bestCritic != null && bestCritic >= config.minCriticScore;
    const audienceOk = bestAudience != null && bestAudience >= config.minAudienceScore;

    if (!criticEnabled && !audienceEnabled) return true;

    switch (config.scoreSource) {
        case 'critic':
            return !criticEnabled || criticOk;
        case 'audience':
            return !audienceEnabled || audienceOk;
        case 'both':
            return (!criticEnabled || criticOk) && (!audienceEnabled || audienceOk);
        case 'either':
        default:
            if (criticEnabled && audienceEnabled) return criticOk || audienceOk;
            if (criticEnabled) return criticOk;
            return audienceOk;
    }
}

module.exports = {
    resolveConfig,
    DEFAULTS,
    SOURCE_DEFS,
    ALL_SOURCE_IDS,
    parseEnabledSources,
    scoresFromEnabled,
    passesFilter,
};
