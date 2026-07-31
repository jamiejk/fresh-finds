'use strict';

/**
 * OpenRouter vision — extract review scores from a page screenshot.
 *
 * Default model: google/gemma-4-26b-a:free (override with OPENROUTER_VISION_MODEL)
 *
 * Env:
 *   OPENROUTER_API_KEY   — required
 *   OPENROUTER_VISION_MODEL — optional
 *   OPENROUTER_SITE_URL  — optional (HTTP-Referer)
 *   OPENROUTER_APP_NAME  — optional (X-Title)
 */

const axios = require('axios');

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
// Paid MoE is cheap (~$0.07/M in) and more reliable than free-tier rate limits
const DEFAULT_MODEL = process.env.OPENROUTER_VISION_MODEL || 'google/gemma-4-26b-a4b-it';

function isConfigured() {
    return Boolean(process.env.OPENROUTER_API_KEY);
}

function modelId() {
    return process.env.OPENROUTER_VISION_MODEL || DEFAULT_MODEL;
}

/**
 * @param {Buffer|string} pngBuffer - PNG bytes or base64 string
 * @param {object} [opts]
 * @param {string} [opts.hint] - e.g. "Film Freak Central four-star rating"
 * @param {string} [opts.model]
 * @returns {Promise<{
 *   score: number|null,
 *   starsOutOf4: number|null,
 *   starsOutOf5: number|null,
 *   letterGrade: string|null,
 *   percent: number|null,
 *   sentiment: 'positive'|'mixed'|'negative'|'unknown'|null,
 *   confidence: number|null,
 *   raw: string,
 *   model: string,
 * }>}
 */
async function extractScoreFromImage(pngBuffer, opts = {}) {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
        throw new Error('OPENROUTER_API_KEY not set');
    }

    const model = opts.model || modelId();
    const b64 = Buffer.isBuffer(pngBuffer)
        ? pngBuffer.toString('base64')
        : String(pngBuffer).replace(/^data:image\/\w+;base64,/, '');

    const dataUrl = `data:image/png;base64,${b64}`;
    const hint = opts.hint || 'film/TV review page score widget';

    const prompt = `You are extracting a movie or TV review score from a screenshot.

Context: ${hint}

Return ONLY valid JSON (no markdown fences) with this shape:
{
  "score": <number 0-100 or null if no score visible>,
  "starsOutOf4": <number 0-4 with halves allowed, or null>,
  "starsOutOf5": <number 0-5 with halves allowed, or null>,
  "letterGrade": <"A+"|"A"|"A-"|...|"F" or null>,
  "percent": <0-100 if a percentage is shown, else null>,
  "sentiment": <"positive"|"mixed"|"negative"|"unknown">,
  "confidence": <0-1 how sure you are a real review score is present>
}

Rules:
- Prefer explicit numeric scores (stars, %, letter grades, Metascore).
- Asterisk ratings like ***/**** or ***½/**** are OUT OF 4: count stars before the slash (½ = 0.5). Example: ***½/**** = 3.5 stars → score 88.
- Convert 4-star scales: score = round(stars/4*100).
- Convert 5-star scales: score = round(stars/5*100).
- Convert letter grades roughly: A+=97 A=93 A-=90 B+=86 B=83 B-=79 C+=74 C=70 C-=66 D=55 F=35.
- If only prose (no grade), set score null and fill sentiment.
- Ignore cookie/privacy banners — if the screenshot is only a consent dialog, score=null, confidence 0.
- If no review score is visible, score=null, confidence low.`;

    const { data } = await axios.post(
        OPENROUTER_URL,
        {
            model,
            temperature: 0.1,
            max_tokens: 400,
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: prompt },
                        {
                            type: 'image_url',
                            image_url: { url: dataUrl },
                        },
                    ],
                },
            ],
        },
        {
            timeout: 90000,
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': process.env.OPENROUTER_SITE_URL || 'https://github.com/jamiejk/fresh-finds',
                'X-Title': process.env.OPENROUTER_APP_NAME || 'Fresh Finds',
            },
        }
    );

    const raw = data?.choices?.[0]?.message?.content || '';
    const parsed = parseJsonLoose(raw);
    return normalizeExtract(parsed, raw, model);
}

function parseJsonLoose(text) {
    if (!text) return {};
    let s = String(text).trim();
    // strip ```json fences
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
    try {
        return JSON.parse(s);
    } catch {
        return {};
    }
}

function normalizeExtract(parsed, raw, model) {
    let score = parsed.score != null ? Number(parsed.score) : null;
    let starsOutOf4 = parsed.starsOutOf4 != null ? Number(parsed.starsOutOf4) : null;
    let starsOutOf5 = parsed.starsOutOf5 != null ? Number(parsed.starsOutOf5) : null;
    let percent = parsed.percent != null ? Number(parsed.percent) : null;
    const letterGrade = parsed.letterGrade
        ? String(parsed.letterGrade).trim().toUpperCase()
        : null;

    if ((score == null || Number.isNaN(score)) && starsOutOf4 != null && !Number.isNaN(starsOutOf4)) {
        score = Math.round((starsOutOf4 / 4) * 100);
    }
    if ((score == null || Number.isNaN(score)) && starsOutOf5 != null && !Number.isNaN(starsOutOf5)) {
        score = Math.round((starsOutOf5 / 5) * 100);
    }
    if ((score == null || Number.isNaN(score)) && percent != null && !Number.isNaN(percent)) {
        score = Math.round(percent);
    }
    if ((score == null || Number.isNaN(score)) && letterGrade) {
        const map = {
            'A+': 97, A: 93, 'A-': 90,
            'B+': 86, B: 83, 'B-': 79,
            'C+': 74, C: 70, 'C-': 66,
            'D+': 60, D: 55, 'D-': 50,
            F: 35,
        };
        if (map[letterGrade] != null) score = map[letterGrade];
    }

    if (score != null && !Number.isNaN(score)) {
        score = Math.max(0, Math.min(100, Math.round(score)));
    } else {
        score = null;
    }

    let sentiment = parsed.sentiment || null;
    if (sentiment) {
        sentiment = String(sentiment).toLowerCase();
        if (!['positive', 'mixed', 'negative', 'unknown'].includes(sentiment)) {
            sentiment = 'unknown';
        }
    }

    // Soft score from sentiment only when no numeric score
    if (score == null && sentiment === 'positive') score = 78;
    if (score == null && sentiment === 'mixed') score = 55;
    if (score == null && sentiment === 'negative') score = 32;

    let confidence = parsed.confidence != null ? Number(parsed.confidence) : null;
    if (confidence != null && !Number.isNaN(confidence)) {
        confidence = Math.max(0, Math.min(1, confidence));
    } else {
        confidence = score != null ? 0.5 : 0.1;
    }

    return {
        score,
        starsOutOf4: starsOutOf4 != null && !Number.isNaN(starsOutOf4) ? starsOutOf4 : null,
        starsOutOf5: starsOutOf5 != null && !Number.isNaN(starsOutOf5) ? starsOutOf5 : null,
        letterGrade,
        percent: percent != null && !Number.isNaN(percent) ? percent : null,
        sentiment,
        confidence,
        raw: String(raw).slice(0, 2000),
        model,
    };
}

/**
 * Playwright helper: screenshot viewport (or clip) and run vision extract.
 * @param {import('playwright').Page} page
 * @param {object} [opts] - hint, clip {x,y,width,height}, fullPage
 */
async function extractScoreFromPage(page, opts = {}) {
    const shotOpts = { type: 'png' };
    if (opts.clip) shotOpts.clip = opts.clip;
    if (opts.fullPage) shotOpts.fullPage = true;
    // Prefer top-of-page crop when no clip — score widgets are usually above the fold
    if (!opts.clip && !opts.fullPage) {
        const vp = page.viewportSize() || { width: 1280, height: 900 };
        shotOpts.clip = {
            x: 0,
            y: 0,
            width: Math.min(vp.width, 1280),
            height: Math.min(Math.floor(vp.height * 0.55), 700),
        };
    }
    const buf = await page.screenshot(shotOpts);
    return extractScoreFromImage(buf, { hint: opts.hint, model: opts.model });
}

module.exports = {
    isConfigured,
    modelId,
    extractScoreFromImage,
    extractScoreFromPage,
    parseJsonLoose,
    normalizeExtract,
    DEFAULT_MODEL,
};
