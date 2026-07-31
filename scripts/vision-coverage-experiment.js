'use strict';

/**
 * Answer:
 *  1) How many more scores do we get with vision (vs DOM/text only)?
 *  2) Can we get enough text for sentiment on critic-less / hard pages?
 *
 * Usage: node scripts/vision-coverage-experiment.js
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const cheerio = require('cheerio');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const t = line.trim();
        if (!t || t.startsWith('#') || !t.includes('=')) continue;
        const eq = t.indexOf('=');
        const k = t.slice(0, eq).trim();
        let v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (k && process.env[k] == null) process.env[k] = v;
    }
}

const { chromium } = require('playwright');
const vision = require('../src/vision/openrouter');
const {
    dismissCookieBanners,
    extractReviewText,
    lexiconSentiment,
} = require('../src/browser-utils');
const { parseFfcStars, starsOutOf4, varietyLetterToScore, lwlFusedScore } = require('../src/score-normalize');

const SAMPLE = [
    {
        id: 'lwl-odyssey',
        url: 'https://lwlies.com/reviews/the-odyssey-2',
        source: 'lwl',
        hint: 'Little White Lies Anticipation Enjoyment In Retrospect 1-5',
    },
    {
        id: 'lwl-evil-dead',
        url: 'https://lwlies.com/reviews/evil-dead-burn',
        source: 'lwl',
        hint: 'Little White Lies scores 1-5',
    },
    {
        id: 'ffc-camp',
        url: 'https://filmfreakcentral.net/2026/07/camp-2026/',
        source: 'ffc',
        hint: 'Film Freak Central asterisk score ***/****',
    },
    {
        id: 'ffc-odyssey',
        url: 'https://filmfreakcentral.net/2026/07/the-odyssey-2026/',
        source: 'ffc',
        hint: 'Film Freak Central asterisk score',
    },
    {
        id: 'variety-spider',
        url: 'https://variety.com/2026/film/reviews/spider-man-brand-new-day-review-tom-holland-zendaya-1236821873/',
        source: 'variety',
        hint: 'Variety film review letter grade if present',
    },
    {
        id: 'slant-spider',
        url: 'https://www.slantmagazine.com/film/spider-man-brand-new-day-review-tom-holland-zendaya/',
        source: 'slant',
        hint: 'Slant Magazine star rating out of 4',
    },
];

function domExtract(source, html, bodyText) {
    const text = bodyText || '';
    if (source === 'lwl') {
        const enj = text.match(/(\d)\s*Enjoyment/i);
        const ret = text.match(/(\d)\s*In Retrospect/i);
        const e = enj ? parseInt(enj[1], 10) : null;
        const r = ret ? parseInt(ret[1], 10) : null;
        const score = lwlFusedScore(e, r);
        return { score, method: 'dom', detail: { enjoyment: e, retrospect: r } };
    }
    if (source === 'ffc') {
        const stars = parseFfcStars(text.slice(0, 1500));
        if (stars == null) return { score: null, method: 'dom' };
        return { score: starsOutOf4(stars), method: 'dom', detail: { stars } };
    }
    if (source === 'variety') {
        const m = text.match(/\bGrade\s*[:\-]?\s*([A-F][+\-]?)\b/i);
        if (!m) return { score: null, method: 'dom' };
        return { score: varietyLetterToScore(m[1]), method: 'dom', detail: { grade: m[1] } };
    }
    if (source === 'slant') {
        const m = text.match(/(\d(?:\.\d)?)\s*\/\s*4\b/) || text.match(/(\d(?:\.\d)?)\s*out of\s*4/i);
        if (!m) return { score: null, method: 'dom' };
        const stars = parseFloat(m[1]);
        return { score: Math.round((stars / 4) * 100), method: 'dom', detail: { stars } };
    }
    return { score: null, method: 'dom' };
}

async function processOne(browser, item) {
    const page = await browser.newPage({
        viewport: { width: 1280, height: 1100 },
        userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    });
    const row = {
        id: item.id,
        url: item.url,
        source: item.source,
        httpOk: false,
        cfBlocked: false,
        cookieCleared: false,
        domScore: null,
        visionScore: null,
        visionConf: null,
        visionSentiment: null,
        textChars: 0,
        textEnough: false,
        lexicon: null,
        error: null,
    };

    try {
        // HTTP text path (no browser) — baseline for sentiment + some DOM scores
        try {
            const { data, status } = await axios.get(item.url, {
                timeout: 20000,
                headers: {
                    'User-Agent':
                        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36',
                    Accept: 'text/html',
                },
                validateStatus: (s) => s < 500,
            });
            row.httpOk = status >= 200 && status < 400;
            if (typeof data === 'string' && data.length > 100) {
                const $ = cheerio.load(data);
                const bodyText = $('body').text().replace(/\s+/g, ' ');
                const dom = domExtract(item.source, data, bodyText);
                row.domScore = dom.score;
                // text for sentiment from HTTP HTML
                const article =
                    $('article').text() ||
                    $('.entry-content').text() ||
                    $('main').text() ||
                    bodyText;
                const cleaned = article.replace(/\s+/g, ' ').trim().slice(0, 4000);
                row.textChars = cleaned.length;
                row.textEnough =
                    cleaned.length >= 280 &&
                    /\b(film|movie|series|show|director|performance|story)\b/i.test(cleaned);
                row.lexicon = lexiconSentiment(cleaned);
            }
        } catch (e) {
            row.httpOk = false;
        }

        await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(1200);
        const title0 = await page.title();
        if (/just a moment|security verification/i.test(title0)) {
            row.cfBlocked = true;
            await page.waitForTimeout(8000);
        }

        await dismissCookieBanners(page);
        await page.waitForTimeout(500);
        await dismissCookieBanners(page);

        // Did we clear privacy modal?
        const stillBanner = await page.evaluate(() => {
            const t = document.body.innerText || '';
            return /we value your privacy|manage consent|cookie settings/i.test(t.slice(0, 3000));
        });
        row.cookieCleared = !stillBanner;

        // Browser text path (after cookie dismiss)
        const textInfo = await extractReviewText(page);
        if (textInfo.chars > row.textChars) {
            row.textChars = textInfo.chars;
            row.textEnough = textInfo.enough;
            row.lexicon = lexiconSentiment(textInfo.text);
        }

        // DOM from browser text if HTTP failed
        if (row.domScore == null) {
            const browserText = textInfo.text;
            const dom = domExtract(item.source, '', browserText);
            if (dom.score != null) row.domScore = dom.score;
        }

        // Vision only if configured
        if (vision.isConfigured() && process.env.VISION_SCORE_ENABLED !== 'false') {
            try {
                const clip = { x: 0, y: 0, width: 1280, height: 900 };
                const outDir = path.join(__dirname, '..', '.vision-debug');
                fs.mkdirSync(outDir, { recursive: true });
                await page.screenshot({
                    path: path.join(outDir, `cov-${item.id}.png`),
                    type: 'png',
                    clip,
                });
                const v = await vision.extractScoreFromPage(page, {
                    hint: item.hint,
                    clip,
                });
                row.visionScore = v.score;
                row.visionConf = v.confidence;
                row.visionSentiment = v.sentiment;
                row.visionRaw = (v.raw || '').slice(0, 200);
            } catch (e) {
                row.error = e.response?.data?.error?.message || e.message;
            }
        }
    } catch (e) {
        row.error = e.message;
    } finally {
        await page.close();
    }

    row.combinedScore = row.domScore != null ? row.domScore : row.visionScore;
    row.visionOnlyGain = row.domScore == null && row.visionScore != null;
    return row;
}

(async () => {
    console.log('Vision + text coverage experiment\n');
    console.log('Vision configured:', vision.isConfigured(), 'model:', vision.modelId());
    console.log('Pages:', SAMPLE.length, '\n');

    const browser = await chromium.launch({ headless: true });
    const rows = [];
    try {
        for (const item of SAMPLE) {
            process.stderr.write(`>> ${item.id}...\n`);
            const r = await processOne(browser, item);
            rows.push(r);
            console.log(
                [
                    r.id.padEnd(16),
                    'dom=',
                    String(r.domScore ?? '—').padStart(3),
                    'vis=',
                    String(r.visionScore ?? '—').padStart(3),
                    'gain=',
                    r.visionOnlyGain ? 'YES' : 'no',
                    'text=',
                    String(r.textChars).padStart(4),
                    r.textEnough ? 'ENOUGH' : 'thin',
                    'lex=',
                    (r.lexicon?.label || '?') + (r.lexicon?.score != null ? `(${r.lexicon.score})` : ''),
                    r.cookieCleared ? 'cookies:ok' : 'cookies:BLOCK',
                    r.cfBlocked ? 'CF' : '',
                    r.error ? `ERR:${r.error}` : '',
                ].join(' ')
            );
        }
    } finally {
        await browser.close();
    }

    const n = rows.length;
    const domHits = rows.filter((r) => r.domScore != null).length;
    const visHits = rows.filter((r) => r.visionScore != null).length;
    const either = rows.filter((r) => r.combinedScore != null).length;
    const gains = rows.filter((r) => r.visionOnlyGain).length;
    const textOk = rows.filter((r) => r.textEnough).length;
    const lexHits = rows.filter((r) => r.lexicon?.score != null).length;
    const cookieOk = rows.filter((r) => r.cookieCleared).length;

    console.log('\n========== ANSWERS ==========');
    console.log(
        `1) How many more scores with vision?\n` +
            `   DOM/text alone:  ${domHits}/${n}\n` +
            `   Vision alone:    ${visHits}/${n}\n` +
            `   Either path:     ${either}/${n}\n` +
            `   Vision-only GAIN (DOM miss → vision hit): ${gains}/${n}`
    );
    console.log(
        `2) Enough text for sentiment?\n` +
            `   Pages with enough prose (≥280 chars + film words): ${textOk}/${n}\n` +
            `   Lexicon could assign pos/mixed/neg: ${lexHits}/${n}\n` +
            `   Cookie banners cleared: ${cookieOk}/${n}`
    );

    const out = path.join(__dirname, '..', 'vision-coverage-results.json');
    fs.writeFileSync(out, JSON.stringify({ summary: { n, domHits, visHits, either, gains, textOk, lexHits, cookieOk }, rows }, null, 2));
    console.log('\nWrote', out);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
