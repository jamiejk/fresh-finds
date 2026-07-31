'use strict';

/**
 * CLI: scrape reviewer sources into ~/.fresh-finds-scores.json
 *
 * Usage:
 *   node src/reviewers/run.js              # all sources
 *   node src/reviewers/run.js ffc lwl ebert
 *   node src/reviewers/run.js new          # only newly added outlets
 *
 * Core: ffc | lwl | slant | variety | letterboxd
 * New:  indiewire | ebert | paste | avclub | vulture | thr
 */

const {
    loadDotEnv,
    launchBrowser,
    newPage,
    closeBrowser,
    scoreStore,
    tmdbKey,
} = require('./common');

loadDotEnv();

/** Sources that benefit from Playwright (CF, vision, better HTML) */
const BROWSER_SOURCES = new Set([
    'ffc',
    'slant',
    'letterboxd',
    'indiewire',
    'ebert',
    'paste',
    'avclub',
    'vulture',
    'thr',
    'variety', // vision fallback when no letter grade
]);

const SOURCES = {
    ffc: () => require('./ffc'),
    lwl: () => require('./lwl'),
    slant: () => require('./slant'),
    variety: () => require('./variety'),
    letterboxd: () => require('./letterboxd'),
    indiewire: () => require('./indiewire'),
    ebert: () => require('./ebert'),
    paste: () => require('./paste'),
    avclub: () => require('./avclub'),
    vulture: () => require('./vulture'),
    thr: () => require('./thr'),
};

const NEW_SOURCES = ['indiewire', 'ebert', 'paste', 'avclub', 'vulture', 'thr'];

async function main() {
    const args = process.argv.slice(2).map((a) => a.toLowerCase());
    let list;
    if (!args.length || args.includes('all')) {
        list = Object.keys(SOURCES);
    } else if (args.includes('new')) {
        list = NEW_SOURCES;
    } else {
        list = args.filter((a) => SOURCES[a]);
    }

    if (!list.length) {
        console.error('Unknown source. Use:', Object.keys(SOURCES).join(' | '), '| new | all');
        process.exit(1);
    }

    if (!tmdbKey()) {
        console.error('TMDB_API_KEY required in .env (for IMDb resolve)');
        process.exit(1);
    }

    const needsBrowser = list.some((n) => BROWSER_SOURCES.has(n));

    console.log(`\nFresh Finds reviewer scrape: ${list.join(', ')}`);
    console.log(`Score store: ${scoreStore.STORE_PATH}`);
    if (needsBrowser) {
        console.log(
            'Browser sources: if Cloudflare blocks, re-run with HEADLESS=false and/or BROWSER_USER_DATA_DIR=%USERPROFILE%\\.fresh-finds-browser'
        );
    }
    console.log('');

    let browser = null;
    let page = null;
    const totals = {};

    try {
        if (needsBrowser) {
            browser = await launchBrowser();
            page = await newPage(browser);
        }

        for (const name of list) {
            console.log(`\n═══ ${name.toUpperCase()} ═══`);
            try {
                const mod = SOURCES[name]();
                totals[name] = await mod.run(page);
            } catch (err) {
                console.error(`[${name}] aborted:`, err.message);
                if (err.code === 'CF_BLOCKED') {
                    console.error(
                        '  Tip: HEADLESS=false BROWSER_USER_DATA_DIR=%USERPROFILE%\\.fresh-finds-browser npm run scrape:' +
                            name
                    );
                }
                totals[name] = 0;
            }
        }
    } finally {
        await closeBrowser(browser);
        scoreStore.flush();
    }

    console.log('\n── Summary ──');
    for (const [k, v] of Object.entries(totals)) {
        console.log(`  ${k}: ${v} merged`);
    }
    console.log(`  store: ${scoreStore.STORE_PATH}\n`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
