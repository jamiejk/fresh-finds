'use strict';

/**
 * Little White Lies — HTTP scrape (no Playwright needed).
 * Fused score = avg(Enjoyment, In Retrospect) on 1–5 → 0–100.
 */

const {
    fetchHtml,
    loadCheerio,
    resolveImdbId,
    sleep,
    mergeReview,
    absUrl,
} = require('./common');
const { lwlFusedScore } = require('../score-normalize');
const { sentimentFromText, persistSentiment } = require('../enrich');

const REVIEWS = 'https://lwlies.com/reviews';
const MAX = Number(process.env.LWL_MAX || 50);

function parseAxes(text) {
    const compact = String(text).replace(/\s+/g, ' ');
    const anticipation = compact.match(/(\d)\s*Anticipation/i);
    const enjoyment = compact.match(/(\d)\s*Enjoyment/i);
    const retrospect = compact.match(/(\d)\s*In Retrospect/i);
    const n = (m) => {
        if (!m) return null;
        const v = parseInt(m[1], 10);
        return v >= 1 && v <= 5 ? v : null;
    };
    return {
        anticipation: n(anticipation),
        enjoyment: n(enjoyment),
        retrospect: n(retrospect),
    };
}

async function collectReviewUrls() {
    const html = await fetchHtml(REVIEWS);
    const $ = loadCheerio(html);
    const out = [];
    const seen = new Set();
    $('a[href*="/reviews/"]').each((_, el) => {
        const href = absUrl(REVIEWS, $(el).attr('href'));
        if (!href) return;
        const clean = href.split('?')[0].replace(/\/$/, '');
        // https://lwlies.com/reviews/some-slug
        if (!/^https?:\/\/[^/]*lwlies\.com\/reviews\/[a-z0-9-]+$/i.test(clean)) return;
        if (seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
    });
    return out.slice(0, MAX);
}

async function scrapeReview(url) {
    const html = await fetchHtml(url);
    const $ = loadCheerio(html);
    const h1 = $('h1').first().text().trim();
    let title = h1
        .replace(/\s+review\s*[–—-].*$/i, '')
        .replace(/\s+review\s*$/i, '')
        .trim();

    const bodyText = $('body').text();
    const axes = parseAxes(bodyText);

    // Released 17 Jul 2026 / Published 15 Jul 2026
    const yearM =
        bodyText.match(/Released\s+\d{1,2}\s+\w+\s+(20\d{2})/i) ||
        bodyText.match(/Published\s+\d{1,2}\s+\w+\s+(20\d{2})/i) ||
        bodyText.match(/\b(20[12]\d)\b/);
    const year = yearM ? yearM[1] : null;

    return { title, year, url, ...axes };
}

/**
 * @param {import('playwright').Page} [_page] unused — HTTP path
 */
async function run(_page) {
    console.log('[LWL] collecting reviews (HTTP)...');
    const urls = await collectReviewUrls();
    console.log(`[LWL] ${urls.length} candidate URLs`);

    let merged = 0;
    let skipped = 0;

    for (const url of urls) {
        try {
            const raw = await scrapeReview(url);
            let score = lwlFusedScore(raw.enjoyment, raw.retrospect);
            let via = score != null ? 'dom' : null;

            // Full page text for sentiment
            let pageText = '';
            try {
                const html = await fetchHtml(url);
                const $ = loadCheerio(html);
                pageText = ($('article').text() || $('body').text() || '').replace(/\s+/g, ' ').trim();
            } catch {
                pageText = '';
            }
            const sent = await sentimentFromText(pageText, { title: raw.title });
            if (score == null && sent.score != null) {
                score = sent.score;
                via = `sentiment-${sent.via}`;
            }

            if (score == null) {
                console.log(`[LWL] · no enjoyment/retrospect: ${raw.title || url}`);
                skipped++;
                continue;
            }

            const imdbId = await resolveImdbId(raw.title, raw.year, 'movie');
            if (!imdbId) {
                console.log(
                    `[LWL] ? unresolved: ${raw.title} (${raw.year}) E${raw.enjoyment}/R${raw.retrospect}`
                );
                skipped++;
                continue;
            }

            mergeReview(imdbId, raw.title, 'lwl', {
                anticipation: raw.anticipation,
                enjoyment: raw.enjoyment,
                retrospect: raw.retrospect,
                score,
                url: raw.url,
                via,
            });
            if (sent.score != null) {
                persistSentiment(imdbId, raw.title, { ...sent, source: 'lwl' }, { url: raw.url });
            }
            merged++;
            console.log(
                `[LWL] + ${raw.title} (${raw.year}) → ${imdbId} ${score}` +
                    (raw.enjoyment != null ? ` E${raw.enjoyment}+R${raw.retrospect}` : '') +
                    ` (${via})`
            );
            await sleep(200);
        } catch (err) {
            console.error(`[LWL] fail ${url}:`, err.message);
        }
    }

    console.log(`[LWL] done. merged=${merged} skipped=${skipped}`);
    return merged;
}

module.exports = { run, parseAxes, collectReviewUrls };
