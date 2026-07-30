'use strict';

/**
 * TMDB watch providers — general digital / online availability.
 *
 * Not Netflix-only: any of flatrate | free | ads | rent | buy in the
 * configured region(s) counts as "available online".
 *
 * Uses existing TMDB_API_KEY.
 */

const axios = require('axios');
const { cached } = require('./cache');

const TMDB_BASE = 'https://api.themoviedb.org/3';
const client = axios.create({
    baseURL: TMDB_BASE,
    timeout: 10000,
    params: { api_key: process.env.TMDB_API_KEY },
});

// Default UK + US — covers most Jamie-relevant digital storefronts
const DEFAULT_REGIONS = (process.env.WATCH_REGIONS || 'GB,US')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

const OFFER_TYPES = ['flatrate', 'free', 'ads', 'rent', 'buy'];

/**
 * @param {'movie'|'tv'} tmdbType
 * @param {number} tmdbId
 * @param {string[]} [regions]
 * @returns {Promise<{
 *   available: boolean,
 *   providers: Array<{ name: string, type: string, region: string }>,
 *   summary: string,
 * }>}
 */
async function getWatchProviders(tmdbType, tmdbId, regions = DEFAULT_REGIONS) {
    if (!tmdbId) {
        return { available: false, providers: [], summary: '' };
    }

    const type = tmdbType === 'tv' || tmdbType === 'series' ? 'tv' : 'movie';
    const cacheKey = `watch:${type}:${tmdbId}:${regions.join(',')}`;

    return cached(cacheKey, async () => {
        try {
            const { data } = await client.get(`/${type}/${tmdbId}/watch/providers`);
            const results = data.results || {};
            const providers = [];
            const seen = new Set();

            for (const region of regions) {
                const block = results[region];
                if (!block) continue;
                for (const offerType of OFFER_TYPES) {
                    for (const p of block[offerType] || []) {
                        const name = p.provider_name || p.provider_id;
                        if (!name) continue;
                        const key = `${region}:${offerType}:${name}`;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        providers.push({
                            name,
                            type: offerType,
                            region,
                        });
                    }
                }
            }

            // Prefer streaming over rent/buy in summary
            const rank = { flatrate: 0, free: 1, ads: 2, rent: 3, buy: 4 };
            providers.sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9));

            const names = [...new Set(providers.map((p) => p.name))].slice(0, 6);
            const summary = names.length
                ? `Online: ${names.join(', ')}${providers.length > names.length ? '…' : ''}`
                : '';

            return {
                available: providers.length > 0,
                providers,
                summary,
            };
        } catch (err) {
            console.error(`[watch] ${type}/${tmdbId}:`, err.message);
            return { available: false, providers: [], summary: '' };
        }
    }, 12 * 60 * 60 * 1000);
}

/**
 * Batch helper — Map keyed by tmdbId.
 */
async function getWatchProvidersBatch(tmdbType, tmdbIds, regions) {
    const map = new Map();
    const ids = [...new Set(tmdbIds.filter(Boolean))];
    const BATCH = 8;
    for (let i = 0; i < ids.length; i += BATCH) {
        const slice = ids.slice(i, i + BATCH);
        const settled = await Promise.allSettled(
            slice.map(async (id) => {
                const r = await getWatchProviders(tmdbType, id, regions);
                return [id, r];
            })
        );
        for (const s of settled) {
            if (s.status === 'fulfilled') {
                map.set(s.value[0], s.value[1]);
            }
        }
    }
    return map;
}

module.exports = {
    getWatchProviders,
    getWatchProvidersBatch,
    DEFAULT_REGIONS,
    OFFER_TYPES,
};
