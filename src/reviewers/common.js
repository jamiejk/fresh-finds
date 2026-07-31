'use strict';

/**
 * Shared helpers for reviewer scrapers (HTTP + Playwright + TMDB + store).
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const cheerio = require('cheerio');
const { chromium } = require('playwright');
const scoreStore = require('../score-store');

const TMDB_BASE = 'https://api.themoviedb.org/3';

const BROWSER_HEADERS = {
    'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
};

function loadDotEnv() {
    const envPath = path.join(__dirname, '..', '..', '.env');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq < 1) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (process.env[key] == null || process.env[key] === '') {
            process.env[key] = val;
        }
    }
}

function tmdbKey() {
    return process.env.TMDB_API_KEY;
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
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
 * Plain HTTP GET → HTML string (works for LWL, Variety, some others).
 */
async function fetchHtml(url, timeout = 20000) {
    const { data, status } = await axios.get(url, {
        headers: BROWSER_HEADERS,
        timeout,
        maxRedirects: 5,
        validateStatus: (s) => s >= 200 && s < 400,
    });
    if (status >= 400) throw new Error(`HTTP ${status}`);
    return typeof data === 'string' ? data : String(data);
}

function loadCheerio(html) {
    return cheerio.load(html);
}

/**
 * Resolve title + year → IMDb via TMDB (same scoring as mc-scraper).
 */
async function resolveImdbId(title, year, type = 'movie') {
    const key = tmdbKey();
    if (!key || !title) return null;

    try {
        const tmdbType = type === 'tv' || type === 'series' ? 'tv' : 'movie';
        const cleanTitle = String(title).replace(/\s*\(\d{4}\)\s*$/, '').trim();
        const yearNum = year ? parseInt(year, 10) : null;

        const { data } = await axios.get(`${TMDB_BASE}/search/${tmdbType}`, {
            params: {
                api_key: key,
                query: cleanTitle,
                first_air_date_year: tmdbType === 'tv' && yearNum ? yearNum : undefined,
                year: tmdbType === 'movie' && yearNum ? yearNum : undefined,
                include_adult: false,
            },
            timeout: 8000,
        });

        const results = data.results || [];
        if (!results.length) return null;

        const want = normalizeTitle(cleanTitle);
        const scored = results.map((r) => {
            const name = r.title || r.name || '';
            const date = r.release_date || r.first_air_date || '';
            const y = date ? parseInt(date.slice(0, 4), 10) : null;
            let score = 0;
            if (normalizeTitle(name) === want) score += 100;
            else if (normalizeTitle(name).includes(want) || want.includes(normalizeTitle(name))) score += 40;
            if (yearNum && y) {
                if (y === yearNum) score += 50;
                else if (Math.abs(y - yearNum) === 1) score += 20;
                else score -= Math.min(30, Math.abs(y - yearNum));
            }
            score += Math.min(10, (r.popularity || 0) / 20);
            return { r, score };
        });
        scored.sort((a, b) => b.score - a.score);
        const best = scored[0].r;

        const { data: details } = await axios.get(`${TMDB_BASE}/${tmdbType}/${best.id}`, {
            params: { api_key: key, append_to_response: 'external_ids' },
            timeout: 8000,
        });
        return details.imdb_id || details.external_ids?.imdb_id || null;
    } catch {
        return null;
    }
}

/**
 * Launch browser. Cloudflare-heavy sites often need:
 *   HEADLESS=false  (solve challenge once)
 *   BROWSER_USER_DATA_DIR=~/.fresh-finds-browser  (reuse cookies)
 */
async function launchBrowser() {
    const headless = process.env.HEADLESS !== 'false';
    const userDataDir = process.env.BROWSER_USER_DATA_DIR || null;
    const args = [
        '--disable-blink-features=AutomationControlled',
        '--disable-dev-shm-usage',
    ];

    const opts = {
        headless,
        args,
        ignoreDefaultArgs: ['--enable-automation'],
    };

    // Prefer system Chrome when available (slightly better CF success)
    try {
        if (userDataDir) {
            return chromium.launchPersistentContext(userDataDir, {
                ...opts,
                channel: 'chrome',
                viewport: { width: 1280, height: 900 },
                userAgent: BROWSER_HEADERS['User-Agent'],
                locale: 'en-US',
            });
        }
        return await chromium.launch({ ...opts, channel: 'chrome' });
    } catch {
        if (userDataDir) {
            return chromium.launchPersistentContext(userDataDir, {
                ...opts,
                viewport: { width: 1280, height: 900 },
                userAgent: BROWSER_HEADERS['User-Agent'],
                locale: 'en-US',
            });
        }
        return chromium.launch(opts);
    }
}

/**
 * @param {import('playwright').Browser|import('playwright').BrowserContext} browserOrCtx
 */
async function newPage(browserOrCtx) {
    // Browser has newContext; BrowserContext does not
    const isBrowser = typeof browserOrCtx.newContext === 'function';
    if (isBrowser) {
        const page = await browserOrCtx.newPage({
            userAgent: BROWSER_HEADERS['User-Agent'],
            viewport: { width: 1280, height: 900 },
        });
        await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
        return page;
    }
    return browserOrCtx.newPage();
}

async function closeBrowser(browserOrCtx) {
    if (!browserOrCtx) return;
    try {
        await browserOrCtx.close();
    } catch { /* ignore */ }
}

/**
 * Navigate and wait out Cloudflare "Just a moment..." when possible.
 */
async function gotoResilient(page, url, { timeout = 90000, waitMs = 2000 } = {}) {
    const { dismissCookieBanners } = require('../browser-utils');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
        const title = await page.title();
        const blocked = /just a moment|attention required|security verification|cf-browser-verification/i.test(
            title
        );
        if (!blocked) break;
        await page.waitForTimeout(1500);
    }
    await page.waitForTimeout(Math.min(waitMs, 1200));
    try {
        await dismissCookieBanners(page);
        await page.waitForTimeout(400);
        await dismissCookieBanners(page);
    } catch {
        /* non-fatal */
    }
    await page.waitForTimeout(Math.max(0, waitMs - 1200));
    const title = await page.title();
    if (/just a moment|attention required|security verification/i.test(title)) {
        const err = new Error(`Cloudflare blocked: ${url}`);
        err.code = 'CF_BLOCKED';
        throw err;
    }
    return page;
}

/**
 * Merge a scored item into the store.
 */
function mergeReview(imdbId, title, sourceKey, sourceData) {
    const patch = {
        title: title || undefined,
        [sourceKey]: {
            ...sourceData,
            fetchedAt: Date.now(),
        },
    };
    return scoreStore.merge(imdbId, patch);
}

/**
 * Optional vision fallback when DOM extract finds no score.
 * Requires OPENROUTER_API_KEY. Uses Gemma 4 via OpenRouter by default.
 *
 * @param {import('playwright').Page} page
 * @param {string} hint
 * @returns {Promise<{ score: number, via: 'vision', ... }|null>}
 */
async function visionScoreFallback(page, hint) {
    if (process.env.VISION_SCORE_ENABLED === 'false') return null;
    try {
        const vision = require('../vision/openrouter');
        if (!vision.isConfigured()) return null;
        const minConf = Number(process.env.VISION_MIN_CONFIDENCE || 0.45);
        const result = await vision.extractScoreFromPage(page, { hint });
        if (result.score == null) return null;
        if (result.confidence != null && result.confidence < minConf) {
            console.log(`[vision] low confidence ${result.confidence} — skip`);
            return null;
        }
        console.log(
            `[vision] ${vision.modelId()} → score=${result.score} conf=${result.confidence} ` +
                `(${result.letterGrade || result.starsOutOf4 || result.sentiment || '?'})`
        );
        return {
            score: result.score,
            via: 'vision',
            model: result.model,
            confidence: result.confidence,
            letterGrade: result.letterGrade,
            stars: result.starsOutOf4 ?? result.starsOutOf5,
            sentiment: result.sentiment,
        };
    } catch (err) {
        console.error('[vision] fallback failed:', err.response?.data?.error?.message || err.message);
        return null;
    }
}

/**
 * Absolute URL helper.
 */
function absUrl(base, href) {
    if (!href) return null;
    try {
        return new URL(href, base).href;
    } catch {
        return null;
    }
}

module.exports = {
    loadDotEnv,
    tmdbKey,
    sleep,
    normalizeTitle,
    resolveImdbId,
    fetchHtml,
    loadCheerio,
    launchBrowser,
    newPage,
    closeBrowser,
    gotoResilient,
    mergeReview,
    visionScoreFallback,
    absUrl,
    scoreStore,
    BROWSER_HEADERS,
};
