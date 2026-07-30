'use strict';

/**
 * Simple TTL cache layer using lru-cache.
 * Keys: imdbId or source:imdbId
 */

const { LRUCache } = require('lru-cache');

const cache = new LRUCache({
    max: 5000,           // max 5000 entries
    ttl: 6 * 60 * 60 * 1000,  // 6 hours
});

/**
 * Get-or-fetch helper: check cache, run fetcher if miss, store result.
 * @param {string} key
 * @param {Function} fetcher - async () => data
 * @param {number} [ttlMs] - override TTL
 * @returns {Promise<any>}
 */
async function cached(key, fetcher, ttlMs) {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;

    const data = await fetcher();
    cache.set(key, data, { ttl: ttlMs });
    return data;
}

module.exports = { cache, cached };
