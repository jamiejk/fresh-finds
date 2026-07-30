'use strict';

/**
 * Self-signed certificate generator for local HTTPS.
 *
 * Stremio's UI runs over HTTPS, so browsers block HTTP addon requests
 * (mixed content). We generate a self-signed cert on first run.
 *
 * Uses the `selfsigned` npm package (pure JS, no system openssl dependency).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const CERT_DIR = path.join(os.homedir(), '.fresh-finds-certs');
const KEY_PATH = path.join(CERT_DIR, 'localhost.key');
const CERT_PATH = path.join(CERT_DIR, 'localhost.crt');

/**
 * Ensure a self-signed cert exists. Generate one if not.
 * @returns {Promise<{ key: string, cert: string }>} PEM-encoded key and cert
 */
async function ensureCert() {
    // Check if we already have certs
    if (fs.existsSync(KEY_PATH) && fs.existsSync(CERT_PATH)) {
        return {
            key: fs.readFileSync(KEY_PATH, 'utf8'),
            cert: fs.readFileSync(CERT_PATH, 'utf8'),
        };
    }

    // Create cert directory
    fs.mkdirSync(CERT_DIR, { recursive: true });

    console.log('  Generating self-signed certificate for local HTTPS...');

    const selfsigned = require('selfsigned');
    const attrs = [{ name: 'commonName', value: 'localhost' }];
    const opts = {
        keySize: 2048,
        days: 365,
        algorithm: 'sha256',
        extensions: [
            { name: 'subjectAltName', altNames: [
                { type: 2, value: 'localhost' },
                { type: 7, ip: '127.0.0.1' },
            ]},
        ],
    };

    // selfsigned v5+ returns a Promise
    const pems = await selfsigned.generate(attrs, opts);

    fs.writeFileSync(KEY_PATH, pems.private);
    fs.writeFileSync(CERT_PATH, pems.cert);

    console.log('  Certificate generated at:', CERT_DIR);

    return { key: pems.private, cert: pems.cert };
}

module.exports = { ensureCert };
