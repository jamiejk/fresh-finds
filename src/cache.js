'use strict';

/**
 * TTL cache + single-flight (in-flight promise sharing).
 * Concurrent callers with the same key share one fetcher — no stampedes.
 */

const { LRUCache } = require('lru-cache');

const cache = new LRUCache({
    max: 5000,
    ttl: 6 * 60 * 60 * 1000, // 6 hours default
});

/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

/**
 * Get-or-fetch: cache hit, else run fetcher once for all waiters.
 * @param {string} key
 * @param {Function} fetcher - async () => data
 * @param {number} [ttlMs] - override TTL
 * @returns {Promise<any>}
 */
async function cached(key, fetcher, ttlMs) {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;

    if (inflight.has(key)) return inflight.get(key);

    const p = (async () => {
        try {
            const data = await fetcher();
            cache.set(key, data, { ttl: ttlMs });
            return data;
        } finally {
            inflight.delete(key);
        }
    })();

    inflight.set(key, p);
    return p;
}

function cacheHas(key) {
    return cache.has(key);
}

function cacheGet(key) {
    return cache.get(key);
}

function cacheSet(key, data, ttlMs) {
    cache.set(key, data, { ttl: ttlMs });
}

module.exports = { cache, cached, cacheHas, cacheGet, cacheSet, inflight };
