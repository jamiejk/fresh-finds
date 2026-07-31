'use strict';

/**
 * Score fetcher — RT (SilverCrocus) + OMDb + offline store (MC + reviewers).
 *
 * Empty results are NOT permanently cached — only useful scores stick forever.
 * Failed/empty lookups retry after EMPTY_TTL so new RT/MC pages can appear.
 *
 * Reviewer sources (ffc, lwl, slant, variety, letterboxd) are populated by
 * `node src/reviewers/run.js` and merged into bestCritic / bestAudience.
 */

const axios = require('axios');
const scoreStore = require('./score-store');
const { cached } = require('./cache');
const { recomputeBests, hasAnyReviewerScore } = require('./score-normalize');
const {
    softSentimentForNewTitle,
    hasHardOutletScores,
} = require('./enrich');

const RT_API_BASE = process.env.RT_API_BASE_URL || 'http://localhost:8001';
const RT_API_KEY = process.env.RT_API_KEY || 'rt_local_dev_key';
const OMDB_API_KEY = process.env.OMDB_API_KEY || 'thewdb';
const OMDB_BASE = 'https://www.omdbapi.com';

const AUDIENCE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days — refresh audience
const EMPTY_TTL = 6 * 60 * 60 * 1000; // 6 hours — retry misses

function hasUsefulScores(entry) {
    if (!entry) return false;
    if (entry.rt?.criticScore != null || entry.rt?.audienceScore != null) return true;
    if (entry.mc?.criticScore != null || entry.mc?.userScore != null) return true;
    if (entry.imdbRating) return true;
    if (hasAnyReviewerScore(entry)) return true;
    if (entry.sentiment?.score != null) return true;
    return false;
}

function normalizeTitle(t) {
    return String(t || '')
        .toLowerCase()
        .replace(/\s*\(\d{4}\)\s*$/, '')
        .replace(/[^\w\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Find MC score in store by normalized title (for TV where IMDB resolve mismatched).
 */
function findMcByTitle(title) {
    if (!title) return null;
    const want = normalizeTitle(title);
    if (!want) return null;
    const all = scoreStore.getAll();
    for (const [imdbId, entry] of Object.entries(all)) {
        if (!entry?.mc || entry.mc.criticScore == null) continue;
        const candidates = [entry.mcTitle, entry.title].filter(Boolean);
        for (const c of candidates) {
            if (normalizeTitle(c) === want) {
                return { imdbId, mc: entry.mc, mcTitle: c };
            }
        }
    }
    return null;
}

/**
 * Find any reviewer blob by title when IMDb keys diverge.
 */
function findReviewerByTitle(title) {
    if (!title) return null;
    const want = normalizeTitle(title);
    if (!want) return null;
    const all = scoreStore.getAll();
    for (const [imdbId, entry] of Object.entries(all)) {
        if (!hasAnyReviewerScore(entry)) continue;
        if (normalizeTitle(entry.title) === want) {
            return { imdbId, entry };
        }
    }
    return null;
}

async function fetchFromRTAPI(imdbId) {
    return cached(`rtapi:${imdbId}`, async () => {
        try {
            const { data } = await axios.get(`${RT_API_BASE}/api/v1/movie/${imdbId}`, {
                headers: { 'X-API-Key': RT_API_KEY },
                timeout: 10000,
            });
            if (data.criticScore == null && data.audienceScore == null) return null;
            return {
                criticScore: data.criticScore ?? null,
                audienceScore: data.audienceScore ?? null,
                criticRating: data.criticRating || null,
                consensus: data.consensus || null,
                rtUrl: data.rtUrl || null,
            };
        } catch (err) {
            if (err.response?.status !== 404) {
                console.error(`[RT API] ${imdbId}: ${err.message}`);
            }
            return null;
        }
    }, 30 * 60 * 1000);
}

async function fetchFromOMDb(imdbId) {
    return cached(`omdb:${imdbId}`, async () => {
        try {
            const { data } = await axios.get(OMDB_BASE, {
                params: { i: imdbId, apikey: OMDB_API_KEY },
                timeout: 5000,
            });
            if (data.Response === 'False') return null;

            const ratings = data.Ratings || [];
            const rtRating = ratings.find((r) => r.Source === 'Rotten Tomatoes');
            const mcRating = ratings.find((r) => r.Source === 'Metacritic');

            return {
                rtCriticScore: rtRating ? parseInt(rtRating.Value, 10) : null,
                mcCriticScore: mcRating
                    ? parseInt(String(mcRating.Value).split('/')[0], 10)
                    : (data.Metascore && data.Metascore !== 'N/A' ? parseInt(data.Metascore, 10) : null),
                imdbRating: data.imdbRating && data.imdbRating !== 'N/A' ? data.imdbRating : null,
                title: data.Title || null,
                type: data.Type || null,
                plot: data.Plot && data.Plot !== 'N/A' ? data.Plot : null,
            };
        } catch (err) {
            console.error(`[OMDb] ${imdbId}: ${err.message}`);
            return null;
        }
    }, 30 * 60 * 1000);
}

/**
 * Overlay offline reviewer / MC fields from store onto a live result.
 */
function attachStoreExtras(result, prior, title) {
    if (!prior && !title) return result;

    const p = prior || {};

    // Preserve multi-source blobs from scrapers
    for (const key of [
        'ffc', 'lwl', 'slant', 'variety', 'letterboxd', 'mc', 'sentiment',
        'indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr',
    ]) {
        if (p[key] && !result[key]) result[key] = p[key];
        else if (p[key] && result[key]) result[key] = { ...p[key], ...result[key] };
    }

    if (p.mcTitle) result.mcTitle = p.mcTitle;

    // Title-based MC fill
    if (result.mc?.criticScore == null && title) {
        const byTitle = findMcByTitle(title);
        if (byTitle) {
            result.mc = byTitle.mc;
            result.mcTitle = byTitle.mcTitle;
        }
    }

    // Title-based reviewer fill (wrong imdb key edge case)
    if (!hasAnyReviewerScore(result) && title) {
        const byTitle = findReviewerByTitle(title);
        if (byTitle?.entry) {
            for (const key of [
                'ffc', 'lwl', 'slant', 'variety', 'letterboxd', 'sentiment',
                'indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr',
            ]) {
                if (byTitle.entry[key]) result[key] = byTitle.entry[key];
            }
        }
    }

    recomputeBests(result);
    return result;
}

/**
 * Ensure soft sentiment exists for new/unscored titles (overview text).
 */
async function ensureSoftSentiment(result, item) {
    if (!result || hasHardOutletScores(result)) return result;
    if (result.sentiment?.score != null) return result;

    const overview = item.overview || item.plot || '';
    if (!overview || overview.length < 40) return result;

    try {
        const sent = await softSentimentForNewTitle({
            title: item.title || result.title,
            year: item.year,
            overview,
            imdbId: item.imdbId,
        });
        if (sent?.score != null) {
            result.sentiment = sent;
            if (item.imdbId) {
                scoreStore.merge(item.imdbId, {
                    title: item.title || result.title,
                    sentiment: sent,
                });
            }
        }
    } catch (err) {
        console.error('[scores] soft sentiment:', err.message);
    }
    return result;
}

/**
 * @param {{ imdbId: string, title?: string, year?: string, type?: string }} item
 */
async function fetchScores(item) {
    if (!item.imdbId) return null;

    const storedUseful = scoreStore.get(item.imdbId, null);
    if (storedUseful && hasUsefulScores(storedUseful)) {
        const age = storedUseful.fetchedAt ? Date.now() - storedUseful.fetchedAt : 0;
        const needsAudienceRefresh =
            storedUseful.rt?.audienceScore == null &&
            storedUseful.letterboxd?.score == null &&
            age > AUDIENCE_TTL;

        if (!needsAudienceRefresh) {
            let enriched = attachStoreExtras({ ...storedUseful }, storedUseful, item.title);
            enriched = await ensureSoftSentiment(enriched, item);
            // Persist title-based fills if any
            if (JSON.stringify(enriched) !== JSON.stringify(storedUseful)) {
                scoreStore.set(item.imdbId, enriched);
            } else {
                recomputeBests(enriched);
            }
            return enriched;
        }
    }

    const recentEmpty = scoreStore.get(item.imdbId, EMPTY_TTL);
    if (recentEmpty && hasUsefulScores(recentEmpty) === false) {
        let filled = attachStoreExtras({ ...recentEmpty }, recentEmpty, item.title);
        filled = await ensureSoftSentiment(filled, item);
        if (hasUsefulScores(filled)) {
            scoreStore.set(item.imdbId, filled);
            return filled;
        }
        // Still try soft sentiment even on empty cache
        filled = await ensureSoftSentiment(filled || { ...recentEmpty }, item);
        if (hasUsefulScores(filled)) {
            scoreStore.set(item.imdbId, filled);
            return filled;
        }
        return recentEmpty;
    }

    const [rtData, omdbData] = await Promise.allSettled([
        fetchFromRTAPI(item.imdbId),
        fetchFromOMDb(item.imdbId),
    ]);

    const rt = rtData.status === 'fulfilled' ? rtData.value : null;
    const omdb = omdbData.status === 'fulfilled' ? omdbData.value : null;
    const prior = scoreStore.get(item.imdbId, null) || {};

    let mcCritic = omdb?.mcCriticScore ?? prior?.mc?.criticScore ?? null;
    let mcTitle = prior?.mcTitle || null;

    if (mcCritic == null && item.title) {
        const byTitle = findMcByTitle(item.title);
        if (byTitle) {
            mcCritic = byTitle.mc.criticScore;
            mcTitle = byTitle.mcTitle;
        }
    }

    const rtCritic = rt?.criticScore ?? omdb?.rtCriticScore ?? null;
    const rtAudience = rt?.audienceScore ?? null;

    let result = {
        rt: (rtCritic != null || rtAudience != null)
            ? {
                criticScore: rtCritic,
                audienceScore: rtAudience,
                criticRating: rt?.criticRating || null,
            }
            : prior.rt || null,
        mc: mcCritic != null ? { criticScore: mcCritic, userScore: prior.mc?.userScore ?? null } : prior.mc || null,
        imdbRating: omdb?.imdbRating || prior?.imdbRating || null,
        title: item.title || omdb?.title || prior?.title || null,
        mcTitle: mcTitle || null,
        ffc: prior.ffc || null,
        lwl: prior.lwl || null,
        slant: prior.slant || null,
        variety: prior.variety || null,
        letterboxd: prior.letterboxd || null,
        indiewire: prior.indiewire || null,
        ebert: prior.ebert || null,
        paste: prior.paste || null,
        avclub: prior.avclub || null,
        vulture: prior.vulture || null,
        thr: prior.thr || null,
        sentiment: prior.sentiment || null,
        fetchedAt: Date.now(),
    };

    result = attachStoreExtras(result, prior, item.title);
    result = await ensureSoftSentiment(result, {
        ...item,
        overview: item.overview || item.plot || omdb?.plot,
        title: result.title || item.title,
    });
    recomputeBests(result);
    scoreStore.set(item.imdbId, result);
    return result;
}

module.exports = {
    fetchScores,
    fetchFromRTAPI,
    fetchFromOMDb,
    hasUsefulScores,
    findMcByTitle,
    normalizeTitle,
};
