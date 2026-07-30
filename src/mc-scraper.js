'use strict';

/**
 * Metacritic scraper using Playwright headless browser.
 *
 * MC blocks non-browser requests (400/403), but a real browser engine
 * renders the full page with all data in the DOM.
 *
 * Scrapes:
 *   https://www.metacritic.com/browse/movie/.../new/
 *   https://www.metacritic.com/browse/tv/.../new/
 *
 * Extracts: title, date, Metascore
 *
 * Run periodically (cron) to populate the score store.
 * Usage: node src/mc-scraper.js
 */

const { chromium } = require('playwright');
const axios = require('axios');

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_KEY = process.env.TMDB_API_KEY;

const MC_URLS = {
    movie: 'https://www.metacritic.com/browse/movie/all/all/all-time/new/',
    tv: 'https://www.metacritic.com/browse/tv/all/all/all-time/new/',
};

/**
 * Scrape MC browse page — extract title + Metascore pairs.
 */
async function scrapeMC(category, page) {
    const baseUrl = MC_URLS[category];
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 95); // ~3 months

    const allItems = [];

    // MC uses page-based pagination (?page=N). ~24 items/page.
    // 3 months of releases can span many pages of low-profile titles.
    for (let pageNum = 1; pageNum <= 40; pageNum++) {
        const url = pageNum === 1 ? baseUrl : `${baseUrl}?page=${pageNum}`;
        console.log(`[MC] ${category}: loading page ${pageNum}...`);

        try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForTimeout(2500);

            // Extract data from the rendered DOM
            const items = await page.evaluate((cat) => {
                const results = [];
                const hrefPattern = cat === 'movie' ? '/movie/' : '/tv/';
                const links = document.querySelectorAll(`a[href*="${hrefPattern}"]`);

                for (const link of links) {
                    const text = link.textContent || '';
                    const href = link.getAttribute('href') || '';

                    const heading = link.querySelector('h3, [data-testid="title"]');
                    const title = heading ? heading.textContent.trim() : null;
                    if (!title) continue;

                    const metascoreMatch = text.match(/(\d{1,3})\s*(?:out of 100)?\s*Metascore/i);
                    const metascore = metascoreMatch ? parseInt(metascoreMatch[1]) : null;

                    // MC uses title-case months: "Jul 29, 2026"
                    const dateMatch = text.match(/([A-Za-z]{3}\s+\d{1,2},\s*\d{4})/);
                    const date = dateMatch ? dateMatch[1] : null;

                    if (title && (metascore || date)) {
                        results.push({
                            title: title.replace(/\s*\(\d{4}\)\s*$/, '').trim(),
                            metascore,
                            date,
                            mcUrl: href.startsWith('http') ? href : `https://www.metacritic.com${href}`,
                        });
                    }
                }
                return results;
            }, category);

            allItems.push(...items);
            console.log(`[MC] ${category}: page ${pageNum} got ${items.length} items (total: ${allItems.length})`);

            // Check if oldest item on this page is past 3-month cutoff
            const oldestDate = items
                .map(i => i.date)
                .filter(Boolean)
                .map(d => new Date(d))
                .filter(d => !isNaN(d))
                .sort((a, b) => a - b)[0];

            if (oldestDate && oldestDate < cutoff) {
                console.log(`[MC] ${category}: reached 3-month cutoff (${oldestDate.toDateString()}), stopping`);
                break;
            }

            // MC pagination is SPA spans (not <a href>), so always try next page
            // until we hit cutoff, empty page, or max pages.
            if (items.length === 0) {
                console.log(`[MC] ${category}: empty page, stopping`);
                break;
            }

            // Small delay between pages
            await page.waitForTimeout(1000);

        } catch (err) {
            console.error(`[MC] ${category} page ${pageNum} failed:`, err.message);
            break;
        }
    }

    console.log(`[MC] ${category}: extracted ${allItems.length} total items across pages`);

    // Dedupe by title (MC can repeat titles across card variants)
    const seen = new Set();
    const unique = [];
    for (const item of allItems) {
        const key = item.title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(item);
    }

    // Keep only last ~3 months
    const recent = unique.filter(item => {
        if (!item.date) return item.metascore != null; // keep scored undated
        const d = new Date(item.date);
        return !isNaN(d) && d >= cutoff;
    });

    console.log(`[MC] ${category}: ${unique.length} unique, ${recent.length} within 3 months`);
    return recent;
}

/**
 * Resolve a title + year to an IMDB ID via TMDB search.
 * Prefers exact title match and year proximity — critical for TV.
 */
async function resolveImdbId(title, year, type) {
    try {
        const tmdbType = type === 'tv' ? 'tv' : 'movie';
        const cleanTitle = String(title || '').replace(/\s*\(\d{4}\)\s*$/, '').trim();
        const yearNum = year ? parseInt(year, 10) : null;

        const { data } = await axios.get(`${TMDB_BASE}/search/${tmdbType}`, {
            params: {
                api_key: TMDB_KEY,
                query: cleanTitle,
                first_air_date_year: tmdbType === 'tv' && yearNum ? yearNum : undefined,
                year: tmdbType === 'movie' && yearNum ? yearNum : undefined,
                include_adult: false,
            },
            timeout: 5000,
        });

        const results = data.results || [];
        if (!results.length) return null;

        const norm = (s) => String(s || '').toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
        const want = norm(cleanTitle);

        // Score candidates: exact title + year match wins
        const scored = results.map((r) => {
            const name = r.title || r.name || '';
            const date = r.release_date || r.first_air_date || '';
            const y = date ? parseInt(date.slice(0, 4), 10) : null;
            let score = 0;
            if (norm(name) === want) score += 100;
            else if (norm(name).includes(want) || want.includes(norm(name))) score += 40;
            if (yearNum && y) {
                if (y === yearNum) score += 50;
                else if (Math.abs(y - yearNum) === 1) score += 20;
                else score -= Math.min(30, Math.abs(y - yearNum));
            }
            score += Math.min(10, (r.popularity || 0) / 20);
            return { r, score, name, y };
        });
        scored.sort((a, b) => b.score - a.score);
        const best = scored[0].r;

        const { data: details } = await axios.get(`${TMDB_BASE}/${tmdbType}/${best.id}`, {
            params: { api_key: TMDB_KEY, append_to_response: 'external_ids' },
            timeout: 5000,
        });
        return details.imdb_id || details.external_ids?.imdb_id || null;
    } catch {
        return null;
    }
}

/**
 * Main: scrape MC, resolve to IMDB IDs, output JSON for the score store.
 */
async function main() {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    await page.setExtraHTTPHeaders({
        'Accept-Language': 'en-US,en;q=0.9',
    });

    // Load existing score store
    const scoreStore = require('./score-store');
    let merged = 0;

    for (const [category, type] of [['movie', 'movie'], ['tv', 'series']]) {
        try {
            const items = await scrapeMC(category, page);

            for (const item of items) {
                const year = item.date ? item.date.match(/\d{4}/)?.[0] : null;
                const imdbId = await resolveImdbId(item.title, year, category);

                if (imdbId && item.metascore != null) {
                    // Merge MC score into existing score store entry
                    const existing = scoreStore.get(imdbId, null) || {};
                    existing.mc = { criticScore: item.metascore, userScore: null };
                    existing.mcTitle = item.title;
                    existing.title = item.title;
                    if (existing.bestCritic == null || item.metascore > existing.bestCritic) {
                        existing.bestCritic = item.metascore;
                    }
                    // Don't leave stale empty rt blocking usefulness checks
                    if (!existing.rt) existing.rt = null;
                    scoreStore.set(imdbId, existing);
                    merged++;
                    console.log(`[MC] + ${item.title} (${year}) -> ${imdbId} MC=${item.metascore}`);
                } else if (item.metascore != null) {
                    console.log(`[MC] ? unresolved: ${item.title} (${year}) MC=${item.metascore}`);
                }

                await new Promise(r => setTimeout(r, 200)); // TMDB rate limit
            }

            const withScore = items.filter(i => i.metascore != null).length;
            console.log(`[MC] ${category}: ${withScore}/${items.length} have Metascores, ${merged} merged into store`);
        } catch (err) {
            console.error(`[MC] ${category} failed:`, err.message);
        }
    }

    await browser.close();

    console.log(`\n[MC] Done. ${merged} MC scores merged into score store.`);
    return merged;
}

module.exports = { scrapeMC, resolveImdbId, main };

if (require.main === module) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
