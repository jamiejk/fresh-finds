'use strict';

/**
 * Slant Magazine — film (+ optional TV) reviews, typically x/4 stars.
 */

const {
    resolveImdbId,
    sleep,
    mergeReview,
    gotoResilient,
    visionScoreFallback,
} = require('./common');
const { parseSlantStars, starsOutOf4 } = require('../score-normalize');
const { sentimentFromText, persistSentiment } = require('../enrich');
const { extractReviewText } = require('../browser-utils');

const FILM_CAT = 'https://www.slantmagazine.com/category/film/';
const TV_CAT = 'https://www.slantmagazine.com/category/tv/';
const MAX = Number(process.env.SLANT_MAX || 40);

async function collectFromCategory(page, catUrl, max) {
    await gotoResilient(page, catUrl);

    return page.evaluate((limit) => {
        const out = [];
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="/film/"], a[href*="/tv/"]')) {
            const href = (a.href || '').split('?')[0];
            if (!/slantmagazine\.com\/(film|tv)\/[a-z0-9-]+/i.test(href)) continue;
            if (/\/category\//.test(href)) continue;
            if (seen.has(href)) continue;
            seen.add(href);
            out.push(href);
            if (out.length >= limit) break;
        }
        return out;
    }, max);
}

async function scrapeReview(page, url) {
    await gotoResilient(page, url, { waitMs: 1000 });

    return page.evaluate(() => {
        const h1 = document.querySelector('h1')?.textContent?.trim() || '';
        // "'Title' Review: …" → Title
        let title = h1.replace(/^[''"](.+?)[''"]\s*Review.*/i, '$1').trim();
        if (title === h1) {
            title = h1.replace(/\s*Review\s*:.*$/i, '').replace(/^[''"]|[''"]$/g, '').trim();
        }

        const body = document.body.innerText || '';
        const head = body.slice(0, 2500);

        // Rating widget / meta
        let ratingText = '';
        const ratingEl = document.querySelector(
            '[class*="rating"], [class*="score"], .post-rating, meta[itemprop="ratingValue"]'
        );
        if (ratingEl) {
            ratingText =
                ratingEl.getAttribute('content') ||
                ratingEl.getAttribute('data-rating') ||
                ratingEl.textContent ||
                '';
        }

        // Year from "Year: 2026" or similar
        const yearM = body.match(/\bYear:\s*(20\d{2})\b/i) || head.match(/\b(20[12]\d)\b/);
        const year = yearM ? yearM[1] : null;

        const isTv = /\/tv\//.test(location.pathname);

        return { title, year, head, ratingText, isTv, url: location.href };
    });
}

async function run(page) {
    console.log('[Slant] collecting reviews...');
    const filmUrls = await collectFromCategory(page, FILM_CAT, MAX);
    const tvUrls = await collectFromCategory(page, TV_CAT, Math.floor(MAX / 2));
    const urls = [...new Set([...filmUrls, ...tvUrls])];
    console.log(`[Slant] ${urls.length} candidate URLs (film=${filmUrls.length} tv=${tvUrls.length})`);

    let merged = 0;
    let skipped = 0;

    for (const url of urls) {
        try {
            const raw = await scrapeReview(page, url);
            let stars =
                parseSlantStars(raw.ratingText) ??
                parseSlantStars(raw.head);
            let score = stars != null ? starsOutOf4(stars) : null;
            let via = 'dom';

            if (score == null) {
                const vis = await visionScoreFallback(page, `Slant review: ${raw.title || url}`);
                if (vis?.score != null) {
                    score = vis.score;
                    stars = vis.stars != null ? vis.stars : stars;
                    via = 'vision';
                }
            }

            const textInfo = await extractReviewText(page);
            const sent = await sentimentFromText(textInfo.text, { title: raw.title });
            if (score == null && sent.score != null) {
                score = sent.score;
                via = `sentiment-${sent.via}`;
            }

            if (score == null) {
                console.log(`[Slant] · no score: ${raw.title || url}`);
                skipped++;
                continue;
            }

            const type = raw.isTv ? 'tv' : 'movie';
            const imdbId = await resolveImdbId(raw.title, raw.year, type);
            if (!imdbId) {
                console.log(`[Slant] ? unresolved: ${raw.title} (${raw.year}) ${score}`);
                skipped++;
                continue;
            }

            mergeReview(imdbId, raw.title, 'slant', {
                stars: stars ?? null,
                score,
                url: raw.url,
                type,
                via,
            });
            if (sent.score != null) {
                persistSentiment(imdbId, raw.title, { ...sent, source: 'slant' }, { url: raw.url });
            }
            merged++;
            console.log(`[Slant] + ${raw.title} (${raw.year}) → ${imdbId} ${score} (${via})`);
            await sleep(300);
        } catch (err) {
            console.error(`[Slant] fail ${url}:`, err.message);
        }
    }

    console.log(`[Slant] done. merged=${merged} skipped=${skipped}`);
    return merged;
}

module.exports = { run };
