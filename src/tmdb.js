'use strict';

const axios = require('axios');

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';

const client = axios.create({
    baseURL: TMDB_BASE,
    timeout: 10000,
    params: { api_key: process.env.TMDB_API_KEY },
});

/**
 * Discover movies or TV shows with date filtering.
 */
async function discover({ type, dateAfter, dateBefore, page = 1, genreId, minVotes = 0 }) {
    const isMovie = type === 'movie';
    const params = {
        // Popular within the fresh window (date filters enforce "new")
        sort_by: 'popularity.desc',
        page,
        'vote_count.gte': minVotes || undefined,
        with_genres: genreId || undefined,
        include_adult: false,
    };

    if (isMovie) {
        // Apply both primary and general release date filters (TMDB can be inconsistent)
        params['primary_release_date.gte'] = dateAfter;
        params['primary_release_date.lte'] = dateBefore;
        params['release_date.gte'] = dateAfter;
        params['release_date.lte'] = dateBefore;
    } else {
        params['first_air_date.gte'] = dateAfter;
        params['first_air_date.lte'] = dateBefore;
    }

    const { data } = await client.get(`/discover/${type}`, { params });
    return data;
}

/**
 * Fetch all pages up to maxPages, merge results.
 */
async function discoverAll({ type, dateAfter, dateBefore, maxPages = 3, genreId, minVotes }) {
    const all = [];
    for (let page = 1; page <= maxPages; page++) {
        try {
            const res = await discover({ type, dateAfter, dateBefore, page, genreId, minVotes });
            all.push(...res.results);
            if (page >= res.total_pages) break;
        } catch (err) {
            console.error(`TMDB discover ${type} page ${page} failed:`, err.message);
            break;
        }
    }
    return all;
}

/**
 * Enrich TMDB items with IMDB IDs by fetching details.
 */
async function enrichWithImdbIds(type, items) {
    const results = [];
    const BATCH = 5;
    for (let i = 0; i < items.length; i += BATCH) {
        const batch = items.slice(i, i + BATCH);
        const settled = await Promise.allSettled(
            batch.map(async (item) => {
                const { data } = await client.get(`/${type}/${item.id}`, {
                    params: { append_to_response: 'external_ids' },
                });
                return { tmdbData: item, details: data };
            })
        );
        for (const s of settled) {
            if (s.status === 'fulfilled') results.push(s.value);
        }
    }
    return results;
}

/**
 * Convert a TMDB item + details into a Stremio meta preview.
 */
function toStremioMeta(type, tmdbItem, details) {
    const imdbId = details?.imdb_id || details?.external_ids?.imdb_id;
    if (!imdbId) return null;

    const date = tmdbItem.release_date || tmdbItem.first_air_date || '';
    const year = date ? date.substring(0, 4) : '';

    return {
        id: imdbId,
        type: type === 'movie' ? 'movie' : 'series',
        name: tmdbItem.title || tmdbItem.name || 'Unknown',
        year,
        poster: tmdbItem.poster_path ? `${TMDB_IMG}/w500${tmdbItem.poster_path}` : undefined,
        background: tmdbItem.backdrop_path ? `${TMDB_IMG}/w1280${tmdbItem.backdrop_path}` : undefined,
        description: tmdbItem.overview || '',
        genres: details?.genres?.map(g => g.name) || [],
        releaseInfo: year,
    };
}

module.exports = { discover, discoverAll, enrichWithImdbIds, toStremioMeta };
