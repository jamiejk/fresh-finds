'use strict';

const { runOutlet, extractPaste } = require('./generic-review');

const cfg = {
    id: 'paste',
    label: 'Paste',
    listUrls: [
        'https://www.pastemagazine.com/movies/reviews',
        'https://www.pastemagazine.com/tv/reviews',
    ],
    isReviewUrl: (href) =>
        /pastemagazine\.com\/(movies|tv|film)\/.+/i.test(href) &&
        !/\/reviews\/?$/i.test(href.replace(/\/$/, '')),
    extractDomScore: extractPaste,
    visionHint: 'Paste Magazine review score out of 10 or letter grade',
    max: Number(process.env.PASTE_MAX || 35),
};

async function run(page) {
    return runOutlet(cfg, page);
}

module.exports = { run, cfg };
