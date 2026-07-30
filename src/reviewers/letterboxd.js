'use strict';

/**
 * Letterboxd — public film pages via decade browse.
 *
 * Browse: /films/decade/2020s/by/release/page/N/
 * Page ~10 currently lands on 2026 releases (override via env).
 *
 * Film page: average rating 0.5–5 when enough logs exist; otherwise null.
 * No official API keys required for this scrape path.
 */

const { resolveImdbId, sleep, mergeReview, gotoResilient } = require('./common');
const { starsOutOf5 } = require('../score-normalize');

const DECADE = process.env.LETTERBOXD_DECADE || '2020s';
const START_PAGE = Number(process.env.LETTERBOXD_START_PAGE || 8);
const END_PAGE = Number(process.env.LETTERBOXD_END_PAGE || 14);
const MAX_FILMS = Number(process.env.LETTERBOXD_MAX || 80);

function browseUrl(pageNum) {
    const base = `https://letterboxd.com/films/decade/${DECADE}/by/release/`;
    return pageNum <= 1 ? base : `${base}page/${pageNum}/`;
}

async function collectFilmSlugs(page, pageNum) {
    const url = browseUrl(pageNum);
    console.log(`[LB] browse ${url}`);
    await gotoResilient(page, url);

    return page.evaluate(() => {
        const out = [];
        const seen = new Set();
        // Poster grid links
        for (const a of document.querySelectorAll('a[href*="/film/"]')) {
            const href = (a.getAttribute('href') || '').split('?')[0];
            const m = href.match(/^\/film\/([a-z0-9-]+)\/?$/i);
            if (!m) continue;
            const slug = m[1];
            if (seen.has(slug)) continue;
            seen.add(slug);
            const name =
                a.getAttribute('data-original-title') ||
                a.getAttribute('title') ||
                a.querySelector('img')?.getAttribute('alt') ||
                slug;
            out.push({ slug, name: String(name).replace(/\s*\(\d{4}\)\s*$/, '').trim() });
        }
        return out;
    });
}

async function scrapeFilm(page, slug) {
    const url = `https://letterboxd.com/film/${slug}/`;
    await gotoResilient(page, url, { waitMs: 900 });

    return page.evaluate(() => {
        const title =
            document.querySelector('h1 .headline-1, h1 .name, h1')?.textContent?.trim() ||
            document.querySelector('meta[property="og:title"]')?.content?.replace(/\s*•.*$/, '').trim() ||
            '';

        let year = null;
        const yearEl = document.querySelector('a[href*="/films/year/"]');
        if (yearEl) year = (yearEl.textContent || '').trim();
        if (!year) {
            const ym = document.body.innerText.match(/\b(20[12]\d)\b/);
            if (ym) year = ym[1];
        }

        let avg = null;
        let count = null;

        // JSON-LD aggregateRating
        for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
            try {
                const j = JSON.parse(s.textContent || '{}');
                const nodes = Array.isArray(j) ? j : [j, ...(j['@graph'] || [])];
                for (const n of nodes) {
                    if (n?.aggregateRating?.ratingValue != null) {
                        avg = parseFloat(n.aggregateRating.ratingValue);
                        if (n.aggregateRating.ratingCount != null) {
                            count = parseInt(n.aggregateRating.ratingCount, 10);
                        }
                    }
                }
            } catch { /* ignore */ }
        }

        // Visible average (tooltip / rating section)
        if (avg == null) {
            const ratingEl = document.querySelector(
                '.average-rating .display-rating, .rating-histogram-legends, meta[name="twitter:data1"]'
            );
            if (ratingEl) {
                const v =
                    ratingEl.getAttribute('content') ||
                    ratingEl.getAttribute('data-average') ||
                    ratingEl.textContent;
                const n = parseFloat(String(v).replace(/[^\d.]/g, ''));
                if (!Number.isNaN(n) && n >= 0.5 && n <= 5) avg = n;
            }
        }

        // data-average on poster / rating module
        if (avg == null) {
            const da = document.querySelector('[data-average-rating], [data-rating]');
            if (da) {
                const n = parseFloat(da.getAttribute('data-average-rating') || da.getAttribute('data-rating'));
                if (!Number.isNaN(n) && n > 0) avg = n;
            }
        }

        // IMDb id sometimes in footer links
        let imdbId = null;
        for (const a of document.querySelectorAll('a[href*="imdb.com/title/"]')) {
            const m = (a.href || '').match(/imdb\.com\/title\/(tt\d+)/);
            if (m) {
                imdbId = m[1];
                break;
            }
        }

        return {
            title: title.replace(/\s*\(\d{4}\)\s*$/, '').trim(),
            year,
            avg: avg != null && !Number.isNaN(avg) ? avg : null,
            count,
            imdbId,
            url: location.href,
        };
    });
}

async function run(page) {
    console.log(
        `[LB] decade=${DECADE} pages ${START_PAGE}–${END_PAGE} maxFilms=${MAX_FILMS}`
    );

    const films = [];
    const seen = new Set();

    for (let p = START_PAGE; p <= END_PAGE && films.length < MAX_FILMS; p++) {
        try {
            const batch = await collectFilmSlugs(page, p);
            for (const f of batch) {
                if (seen.has(f.slug)) continue;
                seen.add(f.slug);
                films.push(f);
                if (films.length >= MAX_FILMS) break;
            }
            console.log(`[LB] page ${p}: +${batch.length} (total slugs ${films.length})`);
            await sleep(500);
        } catch (err) {
            console.error(`[LB] browse page ${p}:`, err.message);
            break;
        }
    }

    let merged = 0;
    let noScore = 0;
    let skipped = 0;

    for (const f of films) {
        try {
            const raw = await scrapeFilm(page, f.slug);

            if (raw.avg == null) {
                noScore++;
                // Still useful later; skip store for now
                console.log(`[LB] · no avg: ${raw.title || f.slug}`);
                continue;
            }

            const score = starsOutOf5(raw.avg);
            let imdbId = raw.imdbId;
            if (!imdbId) {
                imdbId = await resolveImdbId(raw.title || f.name, raw.year, 'movie');
            }
            if (!imdbId) {
                console.log(`[LB] ? unresolved: ${raw.title} (${raw.year}) ★${raw.avg}`);
                skipped++;
                continue;
            }

            mergeReview(imdbId, raw.title || f.name, 'letterboxd', {
                avg: raw.avg,
                count: raw.count,
                score,
                url: raw.url,
                slug: f.slug,
            });
            merged++;
            console.log(
                `[LB] + ${raw.title} (${raw.year}) → ${imdbId} ★${raw.avg} = ${score}` +
                    (raw.count ? ` (n=${raw.count})` : '')
            );
            await sleep(400);
        } catch (err) {
            console.error(`[LB] fail ${f.slug}:`, err.message);
        }
    }

    console.log(`[LB] done. merged=${merged} noScore=${noScore} skipped=${skipped}`);
    return merged;
}

module.exports = { run, browseUrl, scrapeFilm };
