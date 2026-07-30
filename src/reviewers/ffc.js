'use strict';

/**
 * Film Freak Central — Walter Chaw.
 * Score: four-star asterisks (with optional half) at top of review.
 */

const {
    resolveImdbId,
    sleep,
    mergeReview,
    gotoResilient,
} = require('./common');
const { parseFfcStars, starsOutOf4 } = require('../score-normalize');

const HOME = 'https://filmfreakcentral.net/';
const MAX_LIST = Number(process.env.FFC_MAX || 40);

async function collectReviewUrls(page) {
    await gotoResilient(page, HOME);

    const urls = await page.evaluate(() => {
        const out = [];
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href*="filmfreakcentral.net"]')) {
            const href = a.href || '';
            // Article URLs: /YYYY/MM/slug/
            if (!/\/20\d{2}\/\d{2}\//.test(href)) continue;
            if (/\/category\/|\/tag\/|\/author|\/page\//i.test(href)) continue;
            if (seen.has(href)) continue;
            seen.add(href);
            out.push(href);
        }
        return out;
    });
    return urls.slice(0, MAX_LIST);
}

async function scrapeReview(page, url) {
    await gotoResilient(page, url, { waitMs: 800 });

    return page.evaluate(() => {
        const h1 = document.querySelector('h1.entry-title, h1')?.textContent?.trim() || '';
        // Body text near top often has the star rating before "starring"
        const article =
            document.querySelector('article, .entry-content, .post-content, main')?.innerText ||
            document.body.innerText ||
            '';
        const head = article.slice(0, 1200);
        return { titleRaw: h1, head, url: location.href };
    });
}

async function run(page) {
    console.log('[FFC] collecting recent reviews...');
    const urls = await collectReviewUrls(page);
    console.log(`[FFC] ${urls.length} candidate URLs`);

    let merged = 0;
    let skipped = 0;

    for (const url of urls) {
        try {
            const raw = await scrapeReview(page, url);
            const yearMatch = raw.titleRaw.match(/\((\d{4})\)\s*$/);
            const year = yearMatch ? yearMatch[1] : null;
            const title = raw.titleRaw.replace(/\s*\(\d{4}\)\s*$/, '').trim();

            const stars = parseFfcStars(raw.head);
            if (stars == null) {
                console.log(`[FFC] · no score: ${title || url}`);
                skipped++;
                continue;
            }
            const score = starsOutOf4(stars);
            const imdbId = await resolveImdbId(title, year, 'movie');
            if (!imdbId) {
                console.log(`[FFC] ? unresolved: ${title} (${year}) ${stars}/4`);
                skipped++;
                continue;
            }

            mergeReview(imdbId, title, 'ffc', {
                stars,
                score,
                url: raw.url,
                raw: `${stars}/4`,
            });
            merged++;
            console.log(`[FFC] + ${title} (${year}) → ${imdbId} ${stars}/4 = ${score}`);
            await sleep(250);
        } catch (err) {
            console.error(`[FFC] fail ${url}:`, err.message);
        }
    }

    console.log(`[FFC] done. merged=${merged} skipped=${skipped}`);
    return merged;
}

module.exports = { run, parseFfcStars, collectReviewUrls };
