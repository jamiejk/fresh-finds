'use strict';

/**
 * Probe OpenRouter Gemma 4 on a review URL screenshot.
 *
 * Usage:
 *   node scripts/vision-score-probe.js https://lwlies.com/reviews/the-odyssey-2
 *   node scripts/vision-score-probe.js https://filmfreakcentral.net/2026/07/camp-2026/
 */

const path = require('path');
const fs = require('fs');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const t = line.trim();
        if (!t || t.startsWith('#') || !t.includes('=')) continue;
        const eq = t.indexOf('=');
        const k = t.slice(0, eq).trim();
        let v = t.slice(eq + 1).trim();
        if (
            (v.startsWith('"') && v.endsWith('"')) ||
            (v.startsWith("'") && v.endsWith("'"))
        ) {
            v = v.slice(1, -1);
        }
        if (process.env[k] == null) process.env[k] = v;
    }
}

const { chromium } = require('playwright');
const vision = require('../src/vision/openrouter');
const { dismissCookieBanners, extractReviewText, lexiconSentiment } = require('../src/browser-utils');

async function main() {
    const url = process.argv[2];
    const modelArg = process.argv[3];
    if (!url) {
        console.error('Usage: node scripts/vision-score-probe.js <review-url> [model]');
        process.exit(1);
    }
    if (!vision.isConfigured()) {
        console.error('Set OPENROUTER_API_KEY in .env');
        process.exit(1);
    }
    if (modelArg) process.env.OPENROUTER_VISION_MODEL = modelArg;

    console.log('Model:', vision.modelId());
    console.log('URL:', url);

    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
        viewport: { width: 1280, height: 1100 },
        userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    });

    try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(1200);
        await dismissCookieBanners(page);
        await page.waitForTimeout(500);
        await dismissCookieBanners(page);

        const title = await page.title();
        console.log('Page title:', title);

        const textInfo = await extractReviewText(page);
        const lex = lexiconSentiment(textInfo.text);
        console.log('\nText extract:');
        console.log(
            JSON.stringify(
                {
                    chars: textInfo.chars,
                    enoughForSentiment: textInfo.enough,
                    lexicon: lex,
                    sample: textInfo.text.slice(0, 220),
                },
                null,
                2
            )
        );

        const outDir = path.join(__dirname, '..', '.vision-debug');
        fs.mkdirSync(outDir, { recursive: true });
        const shotPath = path.join(outDir, `probe-${Date.now()}.png`);
        const clip = { x: 0, y: 0, width: 1280, height: 900 };
        await page.screenshot({ path: shotPath, type: 'png', clip });
        console.log('\nScreenshot:', shotPath);

        const result = await vision.extractScoreFromPage(page, {
            hint: `Film/TV review page: ${url}. Extract the review score widget if present.`,
            clip,
        });

        console.log('\nVision extracted:');
        console.log(JSON.stringify(result, null, 2));
    } finally {
        await browser.close();
    }
}

main().catch((err) => {
    console.error(err.response?.data || err.message || err);
    process.exit(1);
});
