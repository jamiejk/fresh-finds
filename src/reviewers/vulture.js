'use strict';

const { runOutlet, extractVulture } = require('./generic-review');

const cfg = {
    id: 'vulture',
    label: 'Vulture',
    listUrls: [
        'https://www.vulture.com/tags/movie-review/',
        'https://www.vulture.com/tags/tv-review/',
        'https://www.vulture.com/movie-reviews/',
    ],
    isReviewUrl: (href) =>
        /vulture\.com\/(article|movie|tv)\//i.test(href) ||
        /vulture\.com\/\d{4}\/\d{2}\//.test(href),
    extractDomScore: extractVulture,
    visionHint: 'Vulture review — score if any, otherwise overall verdict',
    max: Number(process.env.VULTURE_MAX || 30),
    // Vision/sentiment heavy — open pages in browser when available
    preferBrowser: false,
};

async function run(page) {
    return runOutlet(cfg, page);
}

module.exports = { run, cfg };
