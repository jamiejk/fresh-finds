'use strict';

/**
 * TVMaze discovery — series premieres with IMDB ids.
 *
 * Fast path: daily /schedule over the date window (parallel).
 * Fallback: limited show-page scan if schedule yields little.
 */

const axios = require('axios');
const { cached } = require('./cache');

const TVMAZE = 'https://api.tvmaze.com';
const client = axios.create({
    baseURL: TVMAZE,
    timeout: 12000,
    headers: { 'User-Agent': 'FreshFinds/1.0', Accept: 'application/json' },
});

// Legacy page scan (fallback only) — keep small
const PAGE_START = Number(process.env.TVMAZE_PAGE_START || 300);
const PAGE_COUNT = Number(process.env.TVMAZE_PAGE_COUNT || 12);
const SCHEDULE_CONCURRENCY = Number(process.env.TVMAZE_SCHEDULE_CONCURRENCY || 8);
const TVMAZE_ENABLED = process.env.TVMAZE_ENABLED !== 'false';

function eachDate(dateAfter, dateBefore) {
    const out = [];
    const start = new Date(`${dateAfter}T00:00:00Z`);
    const end = new Date(`${dateBefore}T00:00:00Z`);
    if (isNaN(start) || isNaN(end) || start > end) return out;
    // Cap schedule walk (avoid 365 sequential days of API spam)
    const maxDays = Number(process.env.TVMAZE_MAX_DAYS || 60);
    let d = new Date(start);
    let n = 0;
    while (d <= end && n < maxDays) {
        out.push(d.toISOString().slice(0, 10));
        d.setUTCDate(d.getUTCDate() + 1);
        n++;
    }
    return out;
}

function showToRow(s) {
    const imdbId = s?.externals?.imdb;
    if (!imdbId || !String(imdbId).startsWith('tt')) return null;
    const showType = (s.type || '').toLowerCase();
    if (['news', 'sports', 'reality', 'game show', 'talk show', 'variety'].includes(showType)) {
        return null;
    }
    const img = s.image?.original || s.image?.medium || null;
    return {
        imdbId,
        name: s.name || 'Unknown',
        premiered: s.premiered || '',
        summary: stripHtml(s.summary || ''),
        genres: Array.isArray(s.genres) ? s.genres : [],
        poster: img,
        language: s.language || null,
        type: s.type || null,
        tvmazeId: s.id,
        status: s.status || null,
        weight: s.weight || 0,
    };
}

/**
 * Pull premieres from country schedules (broadcast + web).
 */
async function discoverViaSchedule(dateAfter, dateBefore) {
    const dates = eachDate(dateAfter, dateBefore);
    const out = [];
    const seen = new Set();
    let i = 0;

    async function worker() {
        while (i < dates.length) {
            const idx = i++;
            const day = dates[idx];
            for (const path of ['/schedule', '/schedule/web']) {
                try {
                    const { data } = await client.get(path, {
                        params: path === '/schedule'
                            ? { country: process.env.TVMAZE_COUNTRY || 'US', date: day }
                            : { date: day },
                    });
                    if (!Array.isArray(data)) continue;
                    for (const ep of data) {
                        // Prefer season-1 episode-1 or show premiered that day
                        const sn = ep.season;
                        const num = ep.number;
                        const show = ep.show;
                        if (!show) continue;
                        const premiered = show.premiered || '';
                        const isPremiere =
                            premiered === day ||
                            (sn === 1 && (num === 1 || num == null));
                        if (!isPremiere) continue;
                        if (premiered && (premiered < dateAfter || premiered > dateBefore)) continue;

                        const row = showToRow(show);
                        if (!row || seen.has(row.imdbId)) continue;
                        if (!row.premiered) row.premiered = premiered || day;
                        seen.add(row.imdbId);
                        out.push(row);
                    }
                } catch (err) {
                    if (err.response?.status !== 404) {
                        // soft-fail single day
                    }
                }
            }
        }
    }

    const n = Math.min(SCHEDULE_CONCURRENCY, Math.max(1, dates.length));
    await Promise.all(Array.from({ length: n }, () => worker()));
    return out;
}

/**
 * Fallback: scan a short window of /shows pages.
 */
async function discoverViaPages(dateAfter, dateBefore) {
    const out = [];
    const seen = new Set();
    const pages = [];
    for (let page = PAGE_START; page < PAGE_START + PAGE_COUNT; page++) pages.push(page);

    let i = 0;
    async function worker() {
        while (i < pages.length) {
            const page = pages[i++];
            try {
                const { data: shows } = await client.get('/shows', { params: { page } });
                if (!Array.isArray(shows) || shows.length === 0) continue;
                for (const s of shows) {
                    const premiered = s.premiered || '';
                    if (!premiered || premiered < dateAfter || premiered > dateBefore) continue;
                    const row = showToRow(s);
                    if (!row || seen.has(row.imdbId)) continue;
                    seen.add(row.imdbId);
                    out.push(row);
                }
            } catch (err) {
                if (err.response?.status === 404) break;
            }
        }
    }
    await Promise.all(Array.from({ length: 4 }, () => worker()));
    return out;
}

/**
 * @returns {Promise<Array>}
 */
async function discoverPremieres({ dateAfter, dateBefore }) {
    if (!TVMAZE_ENABLED) {
        console.log('[TVMaze] disabled (TVMAZE_ENABLED=false)');
        return [];
    }

    const cacheKey = `tvmaze:v2:${dateAfter}:${dateBefore}:${PAGE_START}:${PAGE_COUNT}`;
    return cached(cacheKey, async () => {
        const t0 = Date.now();
        let out = [];
        try {
            out = await discoverViaSchedule(dateAfter, dateBefore);
            console.log(`[TVMaze] schedule path: ${out.length} in ${Date.now() - t0}ms`);
        } catch (err) {
            console.error('[TVMaze] schedule failed:', err.message);
        }

        // If schedule is thin, top up with a short page scan
        if (out.length < 15) {
            try {
                const extra = await discoverViaPages(dateAfter, dateBefore);
                const have = new Set(out.map((r) => r.imdbId));
                for (const r of extra) {
                    if (have.has(r.imdbId)) continue;
                    out.push(r);
                    have.add(r.imdbId);
                }
                console.log(`[TVMaze] after page top-up: ${out.length}`);
            } catch (err) {
                console.error('[TVMaze] page fallback failed:', err.message);
            }
        }

        out.sort((a, b) => (b.weight - a.weight) || b.premiered.localeCompare(a.premiered));
        console.log(`[TVMaze] ${out.length} premieres in ${dateAfter}..${dateBefore} (${Date.now() - t0}ms)`);
        return out;
    }, 60 * 60 * 1000);
}

function stripHtml(html) {
    return String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function toStremioMeta(show) {
    if (!show?.imdbId) return null;
    const year = show.premiered ? show.premiered.substring(0, 4) : '';
    return {
        id: show.imdbId,
        type: 'series',
        name: show.name,
        year,
        poster: show.poster || undefined,
        description: show.summary || '',
        genres: show.genres || [],
        releaseInfo: show.premiered || year,
    };
}

module.exports = {
    discoverPremieres,
    toStremioMeta,
    stripHtml,
    TVMAZE_ENABLED,
};
