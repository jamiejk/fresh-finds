'use strict';

const { runOutlet, extractThr } = require('./generic-review');

const cfg = {
    id: 'thr',
    label: 'HollywoodReporter',
    listUrls: [
        'https://www.hollywoodreporter.com/c/movies/movie-reviews/',
        'https://www.hollywoodreporter.com/t/movie-reviews/',
        'https://www.hollywoodreporter.com/c/tv/tv-reviews/',
    ],
    isReviewUrl: (href) =>
        /hollywoodreporter\.com\/.*review/i.test(href) &&
        !/\/c\/|\/t\/|\/author\//i.test(href.replace(/hollywoodreporter\.com/, '')),
    extractDomScore: extractThr,
    visionHint: 'Hollywood Reporter film or TV review score or verdict',
    max: Number(process.env.THR_MAX || 30),
    preferBrowser: true,
};

async function run(page) {
    return runOutlet(cfg, page);
}

module.exports = { run, cfg };
