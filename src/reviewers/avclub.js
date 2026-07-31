'use strict';

const { runOutlet, extractAvClub } = require('./generic-review');

const cfg = {
    id: 'avclub',
    label: 'AVClub',
    listUrls: [
        'https://www.avclub.com/film',
        'https://www.avclub.com/tv',
        'https://www.avclub.com/reviews',
    ],
    isReviewUrl: (href) =>
        /avclub\.com\//i.test(href) &&
        /review|film|movie|tv/i.test(href) &&
        !/\/author\/|\/tag\//i.test(href),
    extractDomScore: extractAvClub,
    visionHint: 'AV Club letter grade A+ to F',
    max: Number(process.env.AVCLUB_MAX || 35),
};

async function run(page) {
    return runOutlet(cfg, page);
}

module.exports = { run, cfg };
