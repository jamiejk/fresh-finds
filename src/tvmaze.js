'use strict';

/**
 * TVMaze discovery — series premieres with IMDB ids.
 *
 * Walks recent TVMaze show pages (id-ordered) and keeps titles whose
 * premiere date falls in [dateAfter, dateBefore]. Complements TMDB discover
 * for series that TMDB popularity ranking underserves.
 */

const axios = require('axios');
const { cached } = require('./cache');

const TVMAZE = 'https://api.tvmaze.com';
const client = axios.create({
    baseURL: TVMAZE,
    timeout: 15000,
    headers: { 'User-Agent': 'FreshFinds/1.0', Accept: 'application/json' },
});

// TVMaze /shows?page=N is ~250 shows/page, ordered by id.
// 2026 premieres cluster in higher pages — scan a sliding window.
const PAGE_START = Number(process.env.TVMAZE_PAGE_START || 290);
const PAGE_COUNT = Number(process.env.TVMAZE_PAGE_COUNT || 40);

/**
 * @returns {Promise<Array<{
 *   imdbId: string,
 *   name: string,
 *   premiered: string,
 *   summary: string,
 *   genres: string[],
 *   poster: string|null,
 *   language: string|null,
 *   type: string|null,
 *   tvmazeId: number,
 * }>>}
 */
async function discoverPremieres({ dateAfter, dateBefore }) {
    const cacheKey = `tvmaze:${dateAfter}:${dateBefore}:${PAGE_START}:${PAGE_COUNT}`;
    return cached(cacheKey, async () => {
        const out = [];
        const seen = new Set();

        for (let page = PAGE_START; page < PAGE_START + PAGE_COUNT; page++) {
            try {
                const { data: shows } = await client.get('/shows', { params: { page } });
                if (!Array.isArray(shows) || shows.length === 0) break;

                for (const s of shows) {
                    const premiered = s.premiered || '';
                    if (!premiered) continue;
                    if (premiered < dateAfter || premiered > dateBefore) continue;

                    const imdbId = s.externals?.imdb;
                    if (!imdbId || !String(imdbId).startsWith('tt')) continue;
                    if (seen.has(imdbId)) continue;
                    seen.add(imdbId);

                    // Prefer scripted / animation over news/talk for "Fresh Finds"
                    const showType = (s.type || '').toLowerCase();
                    if (['news', 'sports', 'reality', 'game show', 'talk show', 'variety'].includes(showType)) {
                        continue;
                    }

                    const img = s.image?.original || s.image?.medium || null;
                    out.push({
                        imdbId,
                        name: s.name || 'Unknown',
                        premiered,
                        summary: stripHtml(s.summary || ''),
                        genres: Array.isArray(s.genres) ? s.genres : [],
                        poster: img,
                        language: s.language || null,
                        type: s.type || null,
                        tvmazeId: s.id,
                        status: s.status || null,
                        weight: s.weight || 0,
                    });
                }
            } catch (err) {
                // 404 = past last page
                if (err.response?.status === 404) break;
                console.error(`[TVMaze] page ${page}:`, err.message);
                break;
            }
        }

        // Weight desc (TVMaze popularity-ish), then premiere desc
        out.sort((a, b) => (b.weight - a.weight) || b.premiered.localeCompare(a.premiered));
        console.log(`[TVMaze] ${out.length} premieres in ${dateAfter}..${dateBefore}`);
        return out;
    }, 60 * 60 * 1000);
}

function stripHtml(html) {
    return String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Convert a TVMaze show into a Stremio meta preview (series).
 */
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
};
