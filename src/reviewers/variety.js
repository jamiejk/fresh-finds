'use strict';

/**
 * Variety film/TV reviews — HTTP.
 * Letter grades when present (A+…F); many modern pieces have no grade.
 */

const {
    fetchHtml,
    loadCheerio,
    resolveImdbId,
    sleep,
    mergeReview,
    absUrl,
    visionScoreFallback,
    gotoResilient,
} = require('./common');
const { varietyLetterToScore } = require('../score-normalize');
const { sentimentFromText, persistSentiment } = require('../enrich');

const FILM = 'https://variety.com/v/film/reviews/';
const TV = 'https://variety.com/v/tv/reviews/';
const MAX = Number(process.env.VARIETY_MAX || 40);

async function collectFrom(sectionUrl, max) {
    const html = await fetchHtml(sectionUrl);
    const $ = loadCheerio(html);
    const out = [];
    const seen = new Set();
    $('a[href*="/reviews/"]').each((_, el) => {
        const href = absUrl(sectionUrl, $(el).attr('href'));
        if (!href) return;
        if (!/variety\.com\/\d{4}\/(film|tv)\/reviews\//i.test(href)) return;
        const clean = href.split('?')[0];
        if (seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
    });
    return out.slice(0, max);
}

function extractGrade(html, text) {
    const patterns = [
        /\bGrade\s*[:\-]?\s*([A-F][+\-]?)\b/i,
        /\bCrix['’]?s?\s*pick[^A-F]{0,40}([A-F][+\-]?)\b/i,
        /"reviewRating"[^}]{0,80}"ratingValue"\s*:\s*"([A-F][+\-]?)"/i,
        /ratingValue["']?\s*:\s*["']([A-F][+\-]?)["']/i,
    ];
    for (const re of patterns) {
        const m = text.match(re) || html.match(re);
        if (m) return m[1].toUpperCase();
    }
    return null;
}

async function scrapeReview(url) {
    const html = await fetchHtml(url);
    const $ = loadCheerio(html);
    const h1 = $('h1').first().text().trim();
    let title = h1.replace(/^[''‘’"](.+?)[''‘’"]\s*Review.*/i, '$1').trim();
    if (title === h1) {
        title = h1.replace(/\s*Review\s*:.*$/i, '').replace(/^[''‘’"]|[''‘’"]$/g, '').trim();
    }

    const text = $('body').text().replace(/\s+/g, ' ');
    const grade = extractGrade(html, text);

    const yearM =
        html.match(/datePublished["']?\s*:\s*["'](20\d{2})/) ||
        text.match(/\b(20[12]\d)\b/);
    const year = yearM ? yearM[1] : null;
    const isTv = /\/tv\//.test(url);

    const article =
        $('article').text() ||
        $('[itemprop="reviewBody"]').text() ||
        $('.c-content').text() ||
        text;
    return {
        title,
        year,
        grade,
        isTv,
        url,
        text: String(article || text).replace(/\s+/g, ' ').trim().slice(0, 5000),
        html,
    };
}

/**
 * @param {import('playwright').Page} [page]
 */
async function run(page) {
    console.log('[Variety] collecting reviews (HTTP + sentiment/vision fallback)...');
    const film = await collectFrom(FILM, MAX);
    const tv = await collectFrom(TV, Math.floor(MAX / 2));
    const urls = [...new Set([...film, ...tv])];
    console.log(`[Variety] ${urls.length} candidate URLs`);

    let merged = 0;
    let noGrade = 0;
    let skipped = 0;
    let sentimentFills = 0;
    let visionFills = 0;

    for (const url of urls) {
        try {
            const raw = await scrapeReview(url);
            let score = raw.grade ? varietyLetterToScore(raw.grade) : null;
            let via = raw.grade ? 'dom' : null;
            let grade = raw.grade;

            // Text sentiment from article body
            const sent = await sentimentFromText(raw.text, { title: raw.title });

            // Vision if still no grade and we have a browser page
            if (score == null && page) {
                try {
                    await gotoResilient(page, url, { waitMs: 800 });
                    const vis = await visionScoreFallback(
                        page,
                        `Variety review: ${raw.title || url}`
                    );
                    if (vis?.score != null) {
                        score = vis.score;
                        via = 'vision';
                        visionFills++;
                        if (vis.letterGrade) grade = vis.letterGrade;
                    }
                } catch (e) {
                    /* CF etc. */
                }
            }

            if (score == null && sent.score != null) {
                score = sent.score;
                via = `sentiment-${sent.via}`;
                sentimentFills++;
            }

            if (score == null) {
                console.log(`[Variety] · no score/sentiment: ${raw.title || url}`);
                noGrade++;
                continue;
            }

            const type = raw.isTv ? 'tv' : 'movie';
            const imdbId = await resolveImdbId(raw.title, raw.year, type);
            if (!imdbId) {
                console.log(`[Variety] ? unresolved: ${raw.title} (${raw.year})`);
                skipped++;
                continue;
            }

            mergeReview(imdbId, raw.title, 'variety', {
                grade: grade || null,
                score,
                url: raw.url,
                type,
                via,
            });
            if (sent.score != null) {
                persistSentiment(imdbId, raw.title, { ...sent, source: 'variety' }, { url: raw.url });
            }
            merged++;
            console.log(
                `[Variety] + ${raw.title} (${raw.year}) → ${imdbId} ${score}` +
                    (grade ? ` ${grade}` : '') +
                    ` (${via})`
            );
            await sleep(250);
        } catch (err) {
            console.error(`[Variety] fail ${url}:`, err.message);
        }
    }

    console.log(
        `[Variety] done. merged=${merged} noGrade=${noGrade} skipped=${skipped} ` +
            `sentimentFills=${sentimentFills} visionFills=${visionFills}`
    );
    return merged;
}

module.exports = { run, extractGrade };
