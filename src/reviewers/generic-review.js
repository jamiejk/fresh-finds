'use strict';

/**
 * Shared pipeline for a review outlet:
 * collect URLs → HTTP (or browser) extract → DOM score → vision → sentiment → store.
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
const { sentimentFromText, persistSentiment } = require('../enrich');
const { extractReviewText } = require('../browser-utils');
const { varietyLetterToScore, starsOutOf4, starsOutOf5, parseFfcStars } = require('../score-normalize');

/**
 * @typedef {object} OutletConfig
 * @property {string} id - store key (indiewire, ebert, …)
 * @property {string} label - log prefix
 * @property {string[]} listUrls
 * @property {(href: string, base: string) => boolean} isReviewUrl
 * @property {(html: string, text: string, $: any) => { score: number|null, detail?: object, via?: string }} extractDomScore
 * @property {string} visionHint
 * @property {number} [max]
 * @property {boolean} [preferBrowser] - collect + open via Playwright
 */

function parseTitleFromH1(h1) {
    let title = String(h1 || '').trim();
    title = title
        .replace(/^[''‘’"](.+?)[''‘’"]\s*Review.*/i, '$1')
        .replace(/\s*movie review.*$/i, '')
        .replace(/\s*film review.*$/i, '')
        .replace(/\s*TV review.*$/i, '')
        .replace(/\s*review\s*[&|:].*$/i, '')
        .replace(/\s*review\s*$/i, '')
        .replace(/\s*\|\s*.*$/, '')
        .trim();
    return title;
}

function extractYear(html, text) {
    const m =
        html.match(/datePublished["']?\s*:\s*["'](20\d{2})/) ||
        text.match(/\b(20[2-3]\d)\b/);
    return m ? m[1] : null;
}

async function collectUrlsHttp(listUrls, isReviewUrl, max) {
    const out = [];
    const seen = new Set();
    for (const listUrl of listUrls) {
        try {
            const html = await fetchHtml(listUrl);
            const $ = loadCheerio(html);
            $('a[href]').each((_, el) => {
                const href = absUrl(listUrl, $(el).attr('href'));
                if (!href || seen.has(href)) return;
                if (!isReviewUrl(href, listUrl)) return;
                const clean = href.split('?')[0].replace(/\/$/, '');
                if (seen.has(clean)) return;
                seen.add(clean);
                out.push(clean);
            });
        } catch (err) {
            console.error(`[${listUrl}] list failed:`, err.message);
        }
    }
    return out.slice(0, max);
}

async function collectUrlsBrowser(page, listUrls, isReviewUrl, max) {
    const out = [];
    const seen = new Set();
    for (const listUrl of listUrls) {
        try {
            await gotoResilient(page, listUrl, { waitMs: 1500 });
            const hrefs = await page.evaluate(() =>
                [...document.querySelectorAll('a[href]')].map((a) => a.href)
            );
            for (const href of hrefs) {
                if (!href || seen.has(href)) continue;
                if (!isReviewUrl(href, listUrl)) continue;
                const clean = href.split('?')[0].replace(/\/$/, '');
                if (seen.has(clean)) continue;
                seen.add(clean);
                out.push(clean);
                if (out.length >= max) return out;
            }
        } catch (err) {
            console.error(`[browser list] ${listUrl}:`, err.message);
        }
    }
    return out.slice(0, max);
}

/**
 * @param {OutletConfig} cfg
 * @param {import('playwright').Page|null} page
 */
async function runOutlet(cfg, page) {
    const max = cfg.max || Number(process.env[`${cfg.id.toUpperCase()}_MAX`] || 35);
    console.log(`[${cfg.label}] collecting (max=${max})...`);

    let urls = [];
    if (cfg.preferBrowser && page) {
        urls = await collectUrlsBrowser(page, cfg.listUrls, cfg.isReviewUrl, max);
    } else {
        urls = await collectUrlsHttp(cfg.listUrls, cfg.isReviewUrl, max);
    }
    console.log(`[${cfg.label}] ${urls.length} candidate URLs`);

    let merged = 0;
    let skipped = 0;
    let visionN = 0;
    let sentN = 0;

    for (const url of urls) {
        try {
            let html = '';
            let text = '';
            let title = '';
            let year = null;
            let isTv = /\/tv\/|television|series/i.test(url);

            // Prefer HTTP body for speed
            try {
                html = await fetchHtml(url);
                const $ = loadCheerio(html);
                title = parseTitleFromH1($('h1').first().text());
                text = (
                    $('article').text() ||
                    $('[itemprop="reviewBody"]').text() ||
                    $('.entry-content').text() ||
                    $('main').text() ||
                    $('body').text() ||
                    ''
                )
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 6000);
                year = extractYear(html, text);
            } catch (e) {
                if (!page) throw e;
            }

            let dom = cfg.extractDomScore(html, text, null);
            let score = dom.score;
            let via = score != null ? (dom.via || 'dom') : null;
            let detail = dom.detail || {};

            // Browser + vision if needed
            if ((score == null || cfg.preferBrowser) && page) {
                try {
                    await gotoResilient(page, url, { waitMs: 900 });
                    if (!title) {
                        title = parseTitleFromH1(await page.locator('h1').first().textContent().catch(() => ''));
                    }
                    const browserText = (await extractReviewText(page)).text;
                    if (browserText.length > text.length) text = browserText;
                    if (score == null) {
                        dom = cfg.extractDomScore('', text, null);
                        if (dom.score != null) {
                            score = dom.score;
                            via = 'dom-browser';
                            detail = dom.detail || {};
                        }
                    }
                    if (score == null) {
                        const vis = await visionScoreFallback(
                            page,
                            `${cfg.visionHint}: ${title || url}`
                        );
                        if (vis?.score != null) {
                            score = vis.score;
                            via = 'vision';
                            visionN++;
                            if (vis.letterGrade) detail.grade = vis.letterGrade;
                            if (vis.stars != null) detail.stars = vis.stars;
                        }
                    }
                } catch (err) {
                    if (err.code === 'CF_BLOCKED') {
                        console.log(`[${cfg.label}] CF block: ${url}`);
                    }
                }
            }

            const sent = await sentimentFromText(text, { title });
            if (score == null && sent.score != null) {
                score = sent.score;
                via = `sentiment-${sent.via}`;
                sentN++;
            }

            if (score == null) {
                skipped++;
                console.log(`[${cfg.label}] · no score: ${title || url}`);
                continue;
            }

            const mediaType = isTv ? 'tv' : 'movie';
            const imdbId = await resolveImdbId(title, year, mediaType);
            if (!imdbId) {
                skipped++;
                console.log(`[${cfg.label}] ? unresolved: ${title} (${year})`);
                continue;
            }

            mergeReview(imdbId, title, cfg.id, {
                score,
                url,
                via,
                type: mediaType,
                ...detail,
            });
            if (sent.score != null) {
                persistSentiment(
                    imdbId,
                    title,
                    { ...sent, source: cfg.id },
                    { url }
                );
            }
            merged++;
            console.log(
                `[${cfg.label}] + ${title} (${year || '?'}) → ${imdbId} ${score} (${via})`
            );
            await sleep(280);
        } catch (err) {
            console.error(`[${cfg.label}] fail ${url}:`, err.message);
        }
    }

    console.log(
        `[${cfg.label}] done. merged=${merged} skipped=${skipped} vision=${visionN} sentimentFill=${sentN}`
    );
    return merged;
}

// ── DOM extractors ───────────────────────────────────────

function extractIndieWire(html, text) {
    // Letter grades common: Grade: B+  or  "B+" in rating widget
    const patterns = [
        /\bGrade\s*[:\-]?\s*([A-F][+\-]?)\b/i,
        /\b([A-F][+\-]?)\s*\/\s*A\+?\b/,
        /"ratingValue"\s*:\s*"([A-F][+\-]?)"/i,
        /class="[^"]*grade[^"]*"[^>]*>\s*([A-F][+\-]?)/i,
    ];
    for (const re of patterns) {
        const m = text.match(re) || html.match(re);
        if (m) {
            const score = varietyLetterToScore(m[1]);
            if (score != null) return { score, detail: { grade: m[1].toUpperCase() } };
        }
    }
    // Sometimes 0-100 or x/10
    const pct = text.match(/\b(\d{2,3})\s*\/\s*100\b/) || html.match(/"ratingValue"\s*:\s*"?(\d{1,3})"?/);
    if (pct) {
        const n = parseInt(pct[1], 10);
        if (n >= 0 && n <= 100) return { score: n, detail: { percent: n } };
    }
    const ten = text.match(/\b(\d(?:\.\d)?)\s*\/\s*10\b/);
    if (ten) {
        const n = Math.round(parseFloat(ten[1]) * 10);
        return { score: n, detail: { outOfTen: parseFloat(ten[1]) } };
    }
    return { score: null };
}

function extractEbert(html, text) {
    // star rating in text / schema: 3.5/4 or "ratingValue": 3.5
    const schema = html.match(/"ratingValue"\s*:\s*"?(\d(?:\.\d)?)"?/);
    if (schema) {
        const stars = parseFloat(schema[1]);
        if (stars <= 4) return { score: starsOutOf4(stars), detail: { stars } };
        if (stars <= 5) return { score: starsOutOf5(stars), detail: { stars } };
    }
    const m4 = text.match(/(\d(?:\.\d)?)\s*(?:out of|\/)\s*4(?:\s*stars?)?/i);
    if (m4) {
        const stars = parseFloat(m4[1]);
        return { score: starsOutOf4(stars), detail: { stars } };
    }
    // count filled star icons often leaves "star rating" repeated
    const stars = parseFfcStars(text.slice(0, 2000));
    if (stars != null) return { score: starsOutOf4(stars), detail: { stars } };
    return { score: null };
}

function extractPaste(html, text) {
    const m10 = text.match(/\b(\d(?:\.\d)?)\s*\/\s*10\b/) || html.match(/"ratingValue"\s*:\s*"?(\d(?:\.\d)?)"?/);
    if (m10) {
        const n = parseFloat(m10[1]);
        if (n <= 10) return { score: Math.round(n * 10), detail: { outOfTen: n } };
        if (n <= 100) return { score: Math.round(n), detail: { percent: n } };
    }
    const grade = text.match(/\bGrade\s*[:\-]?\s*([A-F][+\-]?)\b/i);
    if (grade) {
        const score = varietyLetterToScore(grade[1]);
        if (score != null) return { score, detail: { grade: grade[1].toUpperCase() } };
    }
    return { score: null };
}

function extractVulture(html, text) {
    // Rarely numeric — leave null for vision/sentiment
    const m = text.match(/\b(\d(?:\.\d)?)\s*\/\s*(?:5|10|4)\b/);
    if (m) {
        const n = parseFloat(m[1]);
        const denom = text.includes('/5') ? 5 : text.includes('/4') ? 4 : 10;
        if (denom === 5) return { score: starsOutOf5(n), detail: { stars: n } };
        if (denom === 4) return { score: starsOutOf4(n), detail: { stars: n } };
        return { score: Math.round(n * 10), detail: { outOfTen: n } };
    }
    return { score: null };
}

function extractAvClub(html, text) {
    // Letter grades classic AV Club
    const patterns = [
        /\bGrade\s*[:\-]?\s*([A-F][+\-]?)\b/i,
        /"ratingValue"\s*:\s*"([A-F][+\-]?)"/i,
        /letter-grade[^>]*>\s*([A-F][+\-]?)/i,
    ];
    for (const re of patterns) {
        const m = text.match(re) || html.match(re);
        if (m) {
            const score = varietyLetterToScore(m[1]);
            if (score != null) return { score, detail: { grade: m[1].toUpperCase() } };
        }
    }
    return { score: null };
}

function extractThr(html, text) {
    // Hollywood Reporter — often no grade; try stars
    const m = text.match(/(\d(?:\.\d)?)\s*(?:out of|\/)\s*5/i) || html.match(/"ratingValue"\s*:\s*"?(\d(?:\.\d)?)"?/);
    if (m) {
        const stars = parseFloat(m[1]);
        if (stars <= 5) return { score: starsOutOf5(stars), detail: { stars } };
    }
    return { score: null };
}

module.exports = {
    runOutlet,
    parseTitleFromH1,
    extractIndieWire,
    extractEbert,
    extractPaste,
    extractVulture,
    extractAvClub,
    extractThr,
};
