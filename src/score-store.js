'use strict';

/**
 * Score store — persistent JSON file for cached scores.
 * Critic scores are effectively permanent (write-once per source).
 * Audience scores refresh on a 7-day TTL (handled by scores.js).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { recomputeBests } = require('./score-normalize');

const STORE_PATH = path.join(os.homedir(), '.fresh-finds-scores.json');

let store = { scores: {} };
let saveTimer = null;

function load() {
    try {
        if (fs.existsSync(STORE_PATH)) {
            store = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
            if (!store.scores) store.scores = {};
        }
    } catch {
        store = { scores: {} };
    }
}

function save() {
    try {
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

/**
 * Get a score from the store.
 * @param {string} imdbId
 * @param {number|null} maxAgeMs - max age in ms; null = never expire
 * @returns {object|null}
 */
function get(imdbId, maxAgeMs) {
    const entry = store.scores[imdbId];
    if (!entry) return null;
    if (maxAgeMs && entry.fetchedAt) {
        const age = Date.now() - entry.fetchedAt;
        if (age > maxAgeMs) return null;
    }
    return entry;
}

/**
 * Replace entire entry (legacy path used by scores.js / mc-scraper).
 * @param {string} imdbId
 * @param {object} scores
 */
function set(imdbId, scores) {
    const entry = recomputeBests({
        ...scores,
        fetchedAt: Date.now(),
    });
    store.scores[imdbId] = entry;
    scheduleSave();
}

/**
 * Merge one source blob into an existing entry and recompute bests.
 * Does not wipe other sources.
 *
 * @param {string} imdbId
 * @param {object} patch - { title?, sourceKey, data, ...topLevel }
 *   e.g. mergeSource('tt1', { title: 'X', ffc: { score: 88, stars: 3.5, url } })
 * @returns {object} updated entry
 */
function merge(imdbId, patch) {
    if (!imdbId) throw new Error('merge requires imdbId');
    const existing = store.scores[imdbId] || {};
    const next = {
        ...existing,
        ...patch,
        fetchedAt: Date.now(),
    };
    // Shallow-merge known nested source objects if both exist
    for (const key of ['rt', 'mc', 'ffc', 'lwl', 'slant', 'variety', 'letterboxd']) {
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

load();

module.exports = {
    get,
    set,
    merge,
    getAll,
    load,
    save,
    flush,
    STORE_PATH,
};
