'use strict';

const { runOutlet, extractEbert } = require('./generic-review');

const cfg = {
    id: 'ebert',
    label: 'RogerEbert',
    listUrls: [
        'https://www.rogerebert.com/reviews',
        'https://www.rogerebert.com/genre/drama',
    ],
    isReviewUrl: (href) =>
        /rogerebert\.com\/reviews\/[a-z0-9-]+/i.test(href) &&
        !/\/reviews\/?$/i.test(href.replace(/\/$/, '')),
    extractDomScore: extractEbert,
    visionHint: 'RogerEbert.com star rating out of 4',
    max: Number(process.env.EBERT_MAX || 40),
    preferBrowser: true, // bare HTTP often 403
};

async function run(page) {
    return runOutlet(cfg, page);
}

module.exports = { run, cfg };
