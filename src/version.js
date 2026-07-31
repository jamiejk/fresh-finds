'use strict';

/**
 * Single place for addon version + short release notes.
 * Bump when shipping user-visible changes. Stremio reads manifest.version;
 * some clients prompt to reinstall when it changes.
 */
const ADDON_VERSION = '1.2.0';

const RELEASE_NOTES = [
    '1.2.0 — Score seed (670 titles) ships with deploy; more critic outlets; soft sentiment',
    '1.1.0 — Fresh Finds aggregate score; genre fixes; faster TV path',
    '1.0.0 — Initial release',
];

/** One-line note for configure page / API */
function latestNote() {
    return RELEASE_NOTES[0] || `v${ADDON_VERSION}`;
}

module.exports = {
    ADDON_VERSION,
    RELEASE_NOTES,
    latestNote,
};
