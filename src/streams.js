'use strict';

/**
 * Stream availability probe — multi-index.
 *
 * Checks public Stremio stream addons in parallel. A title "has streams" if
 * ANY probe returns at least one real stream.
 *
 * Default probes:
 *   - Torrentio
 *   - Peerflix
 *   - ThePirateBay+
 *
 * Override with STREAM_PROBE_URLS=comma-separated bases
 * Optional single STREAM_PROBE_URL still supported (prepended).
 *
 * Cached on disk 24h.
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_PROBES = [
    'https://torrentio.strem.fun',
    'https://peerflix.mov',
    'https://thepiratebay-plus.strem.fun',
];

function buildProbeList() {
    const list = [];
    if (process.env.STREAM_PROBE_URL) {
        list.push(process.env.STREAM_PROBE_URL.replace(/\/$/, ''));
    }
    if (process.env.STREAM_PROBE_URLS) {
        for (const u of process.env.STREAM_PROBE_URLS.split(',')) {
            const t = u.trim().replace(/\/$/, '');
            if (t) list.push(t);
        }
    }
    if (!list.length) list.push(...DEFAULT_PROBES);
    // dedupe
    return [...new Set(list)];
}

const PROBE_BASES = buildProbeList();
const CACHE_PATH = path.join(os.homedir(), '.fresh-finds-streams.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CONCURRENCY = 6;
const PROBE_TIMEOUT = 8000;

let cache = { entries: {} };
let saveTimer = null;

function load() {
    try {
        if (fs.existsSync(CACHE_PATH)) {
            cache = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
            if (!cache.entries) cache.entries = {};
        }
    } catch {
        cache = { entries: {} };
    }
}

function save() {
    try {
        fs.writeFileSync(CACHE_PATH, JSON.stringify(cache));
    } catch (err) {
        console.error('[streams] cache save failed:', err.message);
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        save();
    }, 500);
}

load();

function cacheKey(type, imdbId) {
    return `${type}:${imdbId}`;
}

function getCached(type, imdbId) {
    const e = cache.entries[cacheKey(type, imdbId)];
    if (!e) return null;
    if (Date.now() - e.checkedAt > CACHE_TTL_MS) return null;
    return e;
}

function setCached(type, imdbId, result) {
    cache.entries[cacheKey(type, imdbId)] = {
        available: !!result.available,
        count: result.count || 0,
        sources: result.sources || [],
        checkedAt: Date.now(),
    };
    scheduleSave();
}

function isRealStream(s) {
    if (!s || typeof s !== 'object') return false;
    // AIOStreams config-error cards etc.
    const title = `${s.title || ''} ${s.name || ''}`;
    if (/❌|configure|install|error|no streams/i.test(title) && !s.infoHash && !s.url) {
        return false;
    }
    return !!(s.infoHash || s.url || s.ytId || s.externalUrl);
}

async function probeOneBase(base, stremioType, imdbId) {
    const paths = stremioType === 'series'
        ? [`/stream/series/${imdbId}:1:1.json`, `/stream/series/${imdbId}.json`]
        : [`/stream/movie/${imdbId}.json`];

    for (const p of paths) {
        try {
            const { data, status } = await axios.get(`${base}${p}`, {
                timeout: PROBE_TIMEOUT,
                headers: {
                    Accept: 'application/json',
                    'User-Agent': 'FreshFinds/1.0',
                },
                validateStatus: (s) => s >= 200 && s < 500,
            });
            if (status >= 400) continue;
            const streams = (Array.isArray(data?.streams) ? data.streams : [])
                .filter(isRealStream);
            if (streams.length > 0) {
                return { base, count: streams.length };
            }
        } catch {
            // try next path / base
        }
    }
    return null;
}

/**
 * Probe all indexes in parallel. Available if ANY returns streams.
 * @returns {Promise<{ available: boolean, count: number, sources: string[] }>}
 */
async function probeStreams(type, imdbId) {
    if (!imdbId || !String(imdbId).startsWith('tt')) {
        return { available: false, count: 0, sources: [] };
    }

    const hit = getCached(type, imdbId);
    if (hit) {
        return {
            available: hit.available,
            count: hit.count || 0,
            sources: hit.sources || [],
        };
    }

    const stremioType = type === 'series' ? 'series' : 'movie';
    const settled = await Promise.all(
        PROBE_BASES.map((base) => probeOneBase(base, stremioType, imdbId))
    );

    const hits = settled.filter(Boolean);
    const count = hits.reduce((n, h) => n + h.count, 0);
    const sources = hits.map((h) => {
        try { return new URL(h.base).hostname; } catch { return h.base; }
    });

    const result = {
        available: hits.length > 0,
        count,
        sources,
    };
    setCached(type, imdbId, result);
    return result;
}

/**
 * @param {Array<{ imdbId: string, type?: string }>} items
 * @returns {Promise<Map<string, boolean>>}
 */
async function filterWithStreams(items) {
    const results = new Map();
    let i = 0;

    async function worker() {
        while (i < items.length) {
            const idx = i++;
            const item = items[idx];
            if (!item?.imdbId) continue;
            try {
                const r = await probeStreams(item.type || 'movie', item.imdbId);
                results.set(item.imdbId, r.available);
            } catch {
                results.set(item.imdbId, false);
            }
        }
    }

    const n = Math.min(CONCURRENCY, Math.max(1, items.length));
    await Promise.all(Array.from({ length: n }, () => worker()));
    return results;
}

module.exports = {
    probeStreams,
    filterWithStreams,
    getCached,
    PROBE_BASES,
    CACHE_PATH,
    DEFAULT_PROBES,
};
