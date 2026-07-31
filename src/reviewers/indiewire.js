'use strict';

const { runOutlet, extractIndieWire } = require('./generic-review');

const cfg = {
    id: 'indiewire',
    label: 'IndieWire',
    listUrls: [
        'https://www.indiewire.com/t/film-reviews/',
        'https://www.indiewire.com/t/reviews/',
        'https://www.indiewire.com/criticism/',
    ],
    isReviewUrl: (href) =>
        /indiewire\.com\/.*review/i.test(href) &&
        !/\/t\/|\/author\/|\/tag\//i.test(href),
    extractDomScore: extractIndieWire,
    visionHint: 'IndieWire film or TV review letter grade or score',
    max: Number(process.env.INDIEWIRE_MAX || 40),
};

async function run(page) {
    return runOutlet(cfg, page);
}

module.exports = { run, cfg };
