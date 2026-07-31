'use strict';
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const t = line.trim();
        if (!t || t.startsWith('#') || !t.includes('=')) continue;
        const i = t.indexOf('=');
        const k = t.slice(0, i).trim();
        let v = t.slice(i + 1).trim();
        if (
            (v.startsWith('"') && v.endsWith('"')) ||
            (v.startsWith("'") && v.endsWith("'"))
        ) {
            v = v.slice(1, -1);
        }
        if (process.env[k] == null) process.env[k] = v;
    }
}

const vision = require('../src/vision/openrouter');
const dir = path.join(__dirname, '..', '.vision-debug');
const png = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.png'))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)[0];

if (!png) {
    console.error('No PNG in .vision-debug');
    process.exit(1);
}

const model = process.argv[2] || 'google/gemma-4-26b-a4b-it';
process.env.OPENROUTER_VISION_MODEL = model;

const buf = fs.readFileSync(path.join(dir, png.f));
console.log('png', png.f, 'bytes', buf.length, 'model', model);

vision
    .extractScoreFromImage(buf, {
        hint: 'Little White Lies film review. Look for Anticipation, Enjoyment, In Retrospect scores (1-5 each).',
        model,
    })
    .then((r) => {
        console.log(JSON.stringify(r, null, 2));
    })
    .catch((e) => {
        console.error(JSON.stringify(e.response?.data || e.message, null, 2));
        process.exit(1);
    });
