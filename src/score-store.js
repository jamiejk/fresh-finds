'use strict';

/**
 * Score store — persistent JSON for cached scores.
 *
 * Paths (first writable wins for saves):
 *   1. SCORE_STORE_PATH env
 *   2. ~/.fresh-finds-scores.json  (local dev)
 *   3. data/scores-runtime.json   (Render / containers)
 *
 * On boot: load runtime store if present, else seed from data/scores-seed.json
 * (committed snapshot so git push ships scores to Render without SSH).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { recomputeBests } = require('./score-normalize');

const ROOT = path.join(__dirname, '..');
const SEED_PATH = path.join(ROOT, 'data', 'scores-seed.json');

function resolveStorePath() {
    if (process.env.SCORE_STORE_PATH) return process.env.SCORE_STORE_PATH;
    const home = path.join(os.homedir(), '.fresh-finds-scores.json');
    // Prefer home when it already exists (local scraper workflow)
    if (fs.existsSync(home)) return home;
    // Writable path inside the app tree (works on Render)
    return path.join(ROOT, 'data', 'scores-runtime.json');
}

const STORE_PATH = resolveStorePath();

let store = { scores: {} };
let saveTimer = null;

function readJson(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!data || typeof data !== 'object') return null;
        if (!data.scores) data.scores = {};
        return data;
    } catch {
        return null;
    }
}

function load() {
    // 1) Runtime store (local home or data/scores-runtime.json)
    const runtime = readJson(STORE_PATH);
    if (runtime && Object.keys(runtime.scores).length) {
        store = runtime;
        console.log(`[ScoreStore] loaded ${Object.keys(store.scores).length} from ${STORE_PATH}`);
        return;
    }

    // 2) Also try home if STORE_PATH was runtime but home has data
    const home = path.join(os.homedir(), '.fresh-finds-scores.json');
    if (STORE_PATH !== home) {
        const homeData = readJson(home);
        if (homeData && Object.keys(homeData.scores).length) {
            store = homeData;
            console.log(`[ScoreStore] loaded ${Object.keys(store.scores).length} from ${home}`);
            return;
        }
    }

    // 3) Seed from repo (deployed with git)
    const seed = readJson(SEED_PATH);
    if (seed && Object.keys(seed.scores).length) {
        store = seed;
        console.log(`[ScoreStore] seeded ${Object.keys(store.scores).length} from ${SEED_PATH}`);
        // Persist to runtime so subsequent saves merge cleanly
        try {
            fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
            fs.writeFileSync(STORE_PATH, JSON.stringify(store));
        } catch (err) {
            console.warn('[ScoreStore] could not write runtime copy:', err.message);
        }
        return;
    }

    store = { scores: {} };
    console.log('[ScoreStore] empty (no runtime or seed)');
}

function save() {
    try {
        fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
        fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));
    } catch (err) {
        console.error('[ScoreStore] Failed to save:', err.message);
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        save();
    }, 400);
}

function get(imdbId, maxAgeMs) {
    const entry = store.scores[imdbId];
    if (!entry) return null;
    if (maxAgeMs && entry.fetchedAt) {
        const age = Date.now() - entry.fetchedAt;
        if (age > maxAgeMs) return null;
    }
    return entry;
}

function set(imdbId, scores) {
    const entry = recomputeBests({
        ...scores,
        fetchedAt: Date.now(),
    });
    store.scores[imdbId] = entry;
    scheduleSave();
}

function merge(imdbId, patch) {
    if (!imdbId) throw new Error('merge requires imdbId');
    const existing = store.scores[imdbId] || {};
    const next = {
        ...existing,
        ...patch,
        fetchedAt: Date.now(),
    };
    for (const key of [
        'rt', 'mc', 'ffc', 'lwl', 'slant', 'variety', 'letterboxd',
        'indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr', 'sentiment',
    ]) {
        if (patch[key] && existing[key] && typeof patch[key] === 'object') {
            next[key] = { ...existing[key], ...patch[key] };
        }
    }
    recomputeBests(next);
    store.scores[imdbId] = next;
    scheduleSave();
    return next;
}

function getAll() {
    return store.scores;
}

function flush() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    save();
}

/**
 * Merge another scores object (e.g. refreshed seed) into memory + disk.
 */
function importScores(incoming, { overwrite = false } = {}) {
    const scores = incoming?.scores || incoming || {};
    let added = 0;
    let updated = 0;
    for (const [id, entry] of Object.entries(scores)) {
        if (!entry || typeof entry !== 'object') continue;
        if (!store.scores[id]) {
            store.scores[id] = entry;
            added++;
        } else if (overwrite) {
            store.scores[id] = { ...store.scores[id], ...entry };
            updated++;
        } else {
            // shallow-merge source blobs, keep richer data
            const cur = store.scores[id];
            const next = { ...cur, ...entry };
            for (const key of Object.keys(entry)) {
                if (entry[key] && typeof entry[key] === 'object' && cur[key]) {
                    next[key] = { ...cur[key], ...entry[key] };
                }
            }
            store.scores[id] = next;
            updated++;
        }
    }
    flush();
    return { added, updated, total: Object.keys(store.scores).length };
}

load();

module.exports = {
    get,
    set,
    merge,
    getAll,
    load,
    save,
    flush,
    importScores,
    STORE_PATH,
    SEED_PATH,
};
