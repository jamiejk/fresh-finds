'use strict';

/**
 * Enrichment: vision scores when DOM misses + text sentiment when no numeric score.
 * Used by scrapers and by fetchScores soft-fill for new titles.
 */

const axios = require('axios');
const { lexiconSentiment } = require('./browser-utils');
const scoreStore = require('./score-store');

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * Lexicon and optional OpenRouter text sentiment → 0–100.
 * @param {string} text
 * @param {object} [opts]
 * @returns {Promise<{ score: number|null, label: string, via: string, hits?: number, raw?: string }>}
 */
async function sentimentFromText(text, opts = {}) {
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 4500);
    if (cleaned.length < 80) {
        return { score: null, label: 'unknown', via: 'none' };
    }

    const lex = lexiconSentiment(cleaned);
    if (lex.score != null && !opts.forceLlm) {
        // Strong lexicon signal is enough
        if (lex.hits >= 2) {
            return { score: lex.score, label: lex.label, via: 'lexicon', hits: lex.hits };
        }
    }

    // LLM text sentiment when key present and lexicon weak/unknown
    if (process.env.OPENROUTER_API_KEY && process.env.SENTIMENT_LLM !== 'false') {
        try {
            const llm = await openRouterTextSentiment(cleaned, opts.title);
            if (llm.score != null) return llm;
        } catch (err) {
            console.error('[sentiment] LLM failed:', err.response?.data?.error?.message || err.message);
        }
    }

    if (lex.score != null) {
        return { score: lex.score, label: lex.label, via: 'lexicon', hits: lex.hits };
    }
    return { score: null, label: 'unknown', via: 'none' };
}

async function openRouterTextSentiment(text, title) {
    const model =
        process.env.OPENROUTER_TEXT_MODEL ||
        process.env.OPENROUTER_VISION_MODEL ||
        'google/gemma-4-26b-a4b-it';

    const prompt = `Rate the critical verdict of this film/TV review text on a 0-100 scale (100=rave, 50=mixed, 0=pan).
Title: ${title || 'Unknown'}

Review text:
"""
${text.slice(0, 3500)}
"""

Return ONLY JSON: {"score":0-100,"label":"positive"|"mixed"|"negative","confidence":0-1}`;

    const { data } = await axios.post(
        OPENROUTER_URL,
        {
            model,
            temperature: 0.1,
            max_tokens: 120,
            messages: [{ role: 'user', content: prompt }],
        },
        {
            timeout: 60000,
            headers: {
                Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': process.env.OPENROUTER_SITE_URL || 'https://github.com/jamiejk/fresh-finds',
                'X-Title': process.env.OPENROUTER_APP_NAME || 'Fresh Finds',
            },
        }
    );

    const raw = data?.choices?.[0]?.message?.content || '';
    let parsed = {};
    try {
        const m = raw.match(/\{[\s\S]*\}/);
        if (m) parsed = JSON.parse(m[0]);
    } catch {
        parsed = {};
    }

    let score = parsed.score != null ? Math.round(Number(parsed.score)) : null;
    if (score != null && !Number.isNaN(score)) {
        score = Math.max(0, Math.min(100, score));
    } else {
        score = null;
    }
    let label = String(parsed.label || 'unknown').toLowerCase();
    if (!['positive', 'mixed', 'negative'].includes(label)) {
        if (score != null) {
            label = score >= 70 ? 'positive' : score >= 45 ? 'mixed' : 'negative';
        } else {
            label = 'unknown';
        }
    }
    return { score, label, via: 'llm', raw: raw.slice(0, 300) };
}

/**
 * Soft fill for a title with no outlet scores yet (new releases).
 * Uses overview/plot text → sentiment. Does not call vision (no page).
 *
 * @param {{ title: string, year?: string, overview?: string, imdbId?: string }} item
 * @returns {Promise<object|null>} sentiment blob or null
 */
async function softSentimentForNewTitle(item) {
    const text = [item.title, item.year, item.overview].filter(Boolean).join('. ');
    if (!item.overview || item.overview.length < 40) {
        return null;
    }
    // Plot/overview is weaker than a review — only if enabled
    if (process.env.OVERVIEW_SENTIMENT === 'false') return null;

    const sent = await sentimentFromText(item.overview, {
        title: item.title,
        forceLlm: process.env.OVERVIEW_SENTIMENT_LLM === 'true',
    });
    if (sent.score == null) return null;

    // Down-weight certainty for overview-only
    return {
        score: sent.score,
        label: sent.label,
        via: `overview-${sent.via}`,
        source: 'overview',
        title: item.title,
        fetchedAt: Date.now(),
    };
}

/**
 * Attach sentiment + optional score to store for a resolved IMDb id.
 */
function persistSentiment(imdbId, title, sentiment, extra = {}) {
    if (!imdbId || !sentiment) return;
    const patch = {
        title: title || undefined,
        sentiment: {
            score: sentiment.score,
            label: sentiment.label,
            via: sentiment.via,
            source: sentiment.source || extra.source,
            url: extra.url,
            fetchedAt: Date.now(),
        },
        ...extra.outletPatch,
    };
    scoreStore.merge(imdbId, patch);
}

/**
 * Build soft score object for catalog from store entry.
 */
function hasHardOutletScores(entry) {
    if (!entry) return false;
    if (entry.rt?.criticScore != null || entry.rt?.audienceScore != null) return true;
    if (entry.mc?.criticScore != null) return true;
    if (entry.ffc?.score != null || entry.lwl?.score != null) return true;
    if (entry.slant?.score != null || entry.variety?.score != null) return true;
    if (entry.letterboxd?.score != null) return true;
    return false;
}

module.exports = {
    sentimentFromText,
    softSentimentForNewTitle,
    persistSentiment,
    hasHardOutletScores,
    openRouterTextSentiment,
};
