'use strict';

/**
 * Measure impact of sentiment soft scores on catalog size (30d, FF≥70).
 * Compares: outlets only | +TMDB | +sentiment+TMDB blend
 */

const fs = require('fs');
const path = require('path');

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

const { resolveConfig } = require('../src/config');
const { computeFreshFindsScore, passesFreshFilter } = require('../src/fresh-score');
const { discoverAll, enrichWithImdbIds, toStremioMeta } = require('../src/tmdb');
const { fetchScores } = require('../src/scores');
const { hasHardOutletScores } = require('../src/enrich');

function dateRange(daysBack) {
    const now = new Date();
    const after = new Date(now);
    after.setDate(after.getDate() - daysBack);
    return {
        dateAfter: after.toISOString().split('T')[0],
        dateBefore: now.toISOString().split('T')[0],
    };
}

async function collect(type) {
    const config = resolveConfig({ daysBack: 30, minFreshScore: 70, tmdbFallback: true });
    const tmdbType = type === 'series' ? 'tv' : 'movie';
    const { dateAfter, dateBefore } = dateRange(30);
    const maxPages = 5;
    const items = await discoverAll({
        type: tmdbType,
        dateAfter,
        dateBefore,
        maxPages,
        minVotes: 0,
    });
    const enriched = await enrichWithImdbIds(tmdbType, items);
    const rows = [];
    const BATCH = 15;
    for (let i = 0; i < enriched.length; i += BATCH) {
        const batch = enriched.slice(i, i + BATCH);
        await Promise.all(
            batch.map(async (item) => {
                const meta = toStremioMeta(type, item.tmdbData, item.details);
                if (!meta) return;
                const tmdbScore = Math.round((item.tmdbData.vote_average || 0) * 10);
                const fetched = await fetchScores({
                    imdbId: meta.id,
                    title: meta.name,
                    year: meta.year,
                    type,
                    overview: item.tmdbData.overview || '',
                });
                const scores = { tmdbScore, ...(fetched || {}) };
                rows.push({
                    id: meta.id,
                    name: meta.name,
                    scores,
                    hard: hasHardOutletScores(scores),
                    hasSentiment: scores.sentiment?.score != null,
                    tmdbScore,
                });
            })
        );
        process.stderr.write(`  scored ${Math.min(i + BATCH, enriched.length)}/${enriched.length}\n`);
    }
    return rows;
}

function countModes(rows, type) {
    const cfg = resolveConfig({ daysBack: 30, minFreshScore: 70, tmdbFallback: true });
    const cfgNoTmdb = resolveConfig({ daysBack: 30, minFreshScore: 70, tmdbFallback: false });

    let hardOnly = 0;
    let withTmdb = 0;
    let withSent = 0;
    let withSentOrTmdb = 0;
    let sentHelped = 0; // passes with sentiment but not with TMDB-only path when tmdb low?

    for (const r of rows) {
        const hardScores = { ...r.scores, sentiment: null, tmdbScore: null };
        // strip soft for hard-only test — only outlet fields
        const hardOnlyObj = {
            rt: r.scores.rt,
            mc: r.scores.mc,
            ffc: r.scores.ffc,
            lwl: r.scores.lwl,
            slant: r.scores.slant,
            variety: r.scores.variety,
            letterboxd: r.scores.letterboxd,
        };
        if (passesFreshFilter(hardOnlyObj, cfgNoTmdb).pass) hardOnly++;

        const tmdbOnly = {
            ...hardOnlyObj,
            tmdbScore: r.tmdbScore,
            sentiment: null,
        };
        const tmdbPass = passesFreshFilter(tmdbOnly, cfg).pass;
        if (tmdbPass) withTmdb++;

        const sentOnly = {
            ...hardOnlyObj,
            sentiment: r.scores.sentiment,
            tmdbScore: null,
        };
        const cfgSent = { ...cfg, tmdbFallback: false };
        if (passesFreshFilter(sentOnly, cfgSent).pass) withSent++;

        const full = r.scores;
        if (passesFreshFilter(full, cfg).pass) withSentOrTmdb++;

        // Sentiment contributed: full passes, but tmdb-only (no sent) would fail if we remove tmdb when sent exists
        const noSent = { ...r.scores, sentiment: null };
        if (
            passesFreshFilter(full, cfg).pass &&
            !passesFreshFilter(noSent, cfg).pass
        ) {
            sentHelped++;
        } else if (
            passesFreshFilter(full, cfg).pass &&
            r.hasSentiment &&
            !r.hard &&
            r.tmdbScore < 70 &&
            r.scores.sentiment?.score >= 70
        ) {
            sentHelped++;
        }
    }

    // Better sentHelped: pass with full, fail if sentiment stripped and tmdb < 70
    sentHelped = 0;
    for (const r of rows) {
        const full = passesFreshFilter(r.scores, cfg).pass;
        const noSent = passesFreshFilter({ ...r.scores, sentiment: null }, cfg).pass;
        if (full && !noSent) sentHelped++;
    }

    return {
        type,
        candidates: rows.length,
        hardOnly,
        withTmdbNoSent: withTmdb, // wait recount cleanly
        withSentimentBlend: withSentOrTmdb,
        sentimentOnlyGate: withSent,
        sentimentUnlocked: sentHelped,
        hardCount: rows.filter((r) => r.hard).length,
        sentimentCount: rows.filter((r) => r.hasSentiment).length,
    };
}

// cleaner recount
function recount(rows) {
    const cfg = resolveConfig({ daysBack: 30, minFreshScore: 70, tmdbFallback: true });
    let hardOnly = 0;
    let tmdbPath = 0;
    let fullPath = 0;
    let sentimentUnlocked = 0;
    let softBlendExamples = [];

    for (const r of rows) {
        const outlets = {
            rt: r.scores.rt,
            mc: r.scores.mc,
            ffc: r.scores.ffc,
            lwl: r.scores.lwl,
            slant: r.scores.slant,
            variety: r.scores.variety,
            letterboxd: r.scores.letterboxd,
        };
        if (passesFreshFilter(outlets, { ...cfg, tmdbFallback: false }).pass) hardOnly++;

        const tmdbOnly = { ...outlets, tmdbScore: r.tmdbScore };
        if (passesFreshFilter(tmdbOnly, cfg).pass) tmdbPath++;

        if (passesFreshFilter(r.scores, cfg).pass) fullPath++;

        const withoutSent = { ...r.scores, sentiment: null };
        if (
            passesFreshFilter(r.scores, cfg).pass &&
            !passesFreshFilter(withoutSent, cfg).pass
        ) {
            sentimentUnlocked++;
            if (softBlendExamples.length < 5) {
                softBlendExamples.push({
                    name: r.name,
                    ff: computeFreshFindsScore(r.scores, cfg).score,
                    sent: r.scores.sentiment?.score,
                    tmdb: r.tmdbScore,
                    label: r.scores.sentiment?.label,
                    via: r.scores.sentiment?.via,
                });
            }
        }
    }

    return {
        candidates: rows.length,
        hardOnly,
        tmdbOrHard: tmdbPath,
        fullWithSentiment: fullPath,
        sentimentUnlocked,
        hardCount: rows.filter((r) => r.hard).length,
        sentimentCount: rows.filter((r) => r.hasSentiment).length,
        softBlendExamples,
    };
}

(async () => {
    console.log('Measuring soft scores (sentiment) impact — 30 days, FF≥70\n');
    const out = {};
    for (const type of ['movie', 'series']) {
        console.error(`Collecting ${type}...`);
        const rows = await collect(type);
        const s = recount(rows);
        out[type] = s;
        console.log(`\n=== ${type.toUpperCase()} ===`);
        console.log(`  Candidates scored:     ${s.candidates}`);
        console.log(`  Hard outlets only:     ${s.hardOnly}  (RT/MC/FFC/…)`);
        console.log(`  + TMDB fallback:       ${s.tmdbOrHard}`);
        console.log(`  + Sentiment blend:     ${s.fullWithSentiment}`);
        console.log(`  Unlocked by sentiment: ${s.sentimentUnlocked}  (would fail without it)`);
        console.log(`  Have hard scores:      ${s.hardCount}`);
        console.log(`  Have sentiment blob:   ${s.sentimentCount}`);
        if (s.softBlendExamples.length) {
            console.log('  Examples unlocked by sentiment:');
            for (const e of s.softBlendExamples) {
                console.log(
                    `    · ${e.name} FF=${e.ff} sent=${e.sent}(${e.label}/${e.via}) tmdb=${e.tmdb}`
                );
            }
        }
    }
    fs.writeFileSync(
        path.join(__dirname, '..', 'soft-score-measure.json'),
        JSON.stringify(out, null, 2)
    );
    console.log('\nWrote soft-score-measure.json');
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
