'use strict';

/**
 * Shared browser helpers — aggressive cookie/CMP dismissal for scrapers + vision.
 */

/**
 * Try many strategies to clear consent overlays (OneTrust, IAB, Quantcast, custom).
 * Safe to call multiple times.
 * @param {import('playwright').Page} page
 */
async function dismissCookieBanners(page) {
    // 1) Known selector list
    const selectors = [
        '#onetrust-accept-btn-handler',
        '#accept-recommended-btn-handler',
        'button#onetrust-accept-btn-handler',
        '.onetrust-close-btn-handler',
        '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
        '#CybotCookiebotDialogBodyButtonAccept',
        '.fc-cta-consent',
        'button.fc-cta-consent',
        '.cc-btn.cc-dismiss',
        '.cc-allow',
        '#didomi-notice-agree-button',
        '#didomi-notice-disagree-button',
        '.sp_choice_type_11', // Sourcepoint Accept
        'button[title="Accept"]',
        'button[aria-label="Accept"]',
        'button[aria-label="Accept all"]',
        'button[aria-label="Agree"]',
        '[data-testid="cookie-policy-dialog-accept-button"]',
        'button.cookie-accept',
        '#cookie-accept',
        '.js-cookie-consent-agree',
        '#cookie_action_close_header',
        'button.osano-cm-accept-all',
        '.osano-cm-accept-all',
        '#tarteaucitronPersonalize2',
        '#tarteaucitronAllAllowed',
        'button.tarteaucitronAllow',
    ];

    for (const sel of selectors) {
        try {
            const loc = page.locator(sel).first();
            if (await loc.isVisible({ timeout: 250 })) {
                await loc.click({ timeout: 2000, force: true });
                await page.waitForTimeout(300);
            }
        } catch {
            /* continue */
        }
    }

    // 2) Playwright role/name (case variants)
    const names = [
        'AGREE',
        'Agree',
        'Accept',
        'Accept all',
        'Accept All',
        'Accept cookies',
        'I agree',
        'I Accept',
        'Allow all',
        'Allow All',
        'Got it',
        'OK',
        'Continue',
        'Yes',
        'Consent',
    ];
    for (const name of names) {
        try {
            const btn = page.getByRole('button', { name, exact: true });
            if (await btn.first().isVisible({ timeout: 200 })) {
                await btn.first().click({ timeout: 1500, force: true });
                await page.waitForTimeout(250);
            }
        } catch {
            /* continue */
        }
    }

    // 3) DOM walk (main frame)
    try {
        await page.evaluate(clickConsentInDocument);
    } catch {
        /* ignore */
    }

    // 4) Same inside same-origin iframes
    for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        try {
            await frame.evaluate(clickConsentInDocument);
        } catch {
            /* cross-origin */
        }
    }

    // 5) Remove common overlay nodes as last resort (so screenshot isn't blocked)
    try {
        await page.evaluate(() => {
            const kill = [
                '#onetrust-banner-sdk',
                '#onetrust-consent-sdk',
                '.fc-consent-root',
                '#didomi-host',
                '.cc-window',
                '#cookie-law-info-bar',
                '[class*="cookie-banner"]',
                '[id*="cookie-banner"]',
                '[class*="CookieBanner"]',
                '[aria-modal="true"]',
            ];
            for (const sel of kill) {
                document.querySelectorAll(sel).forEach((el) => {
                    const t = (el.textContent || '').toLowerCase();
                    if (
                        t.includes('cookie') ||
                        t.includes('privacy') ||
                        t.includes('consent') ||
                        t.includes('partners')
                    ) {
                        el.remove();
                    }
                });
            }
            // Un-freeze scroll / pointer
            document.documentElement.style.overflow = 'auto';
            document.body.style.overflow = 'auto';
            document.body.style.pointerEvents = 'auto';
        });
    } catch {
        /* ignore */
    }

    await page.waitForTimeout(400);
}

/**
 * Runs in browser context.
 */
function clickConsentInDocument() {
    const labelRe =
        /^(agree|accept|accept all|accept all cookies|i agree|i accept|allow all|allow cookies|got it|ok|continue|yes,? i agree|consent|save.?prefer|confirm)$/i;
    const softRe = /\b(accept all|agree|allow all)\b/i;

    const clickable = [
        ...document.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]'),
    ];

    const tryClick = (el) => {
        try {
            el.click();
            return true;
        } catch {
            try {
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                return true;
            } catch {
                return false;
            }
        }
    };

    // Prefer exact short labels
    for (const el of clickable) {
        if (!(el instanceof HTMLElement)) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const t = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
        if (!t || t.length > 40) continue;
        if (labelRe.test(t) && tryClick(el)) return 'exact';
    }

    // Soft match longer buttons
    for (const el of clickable) {
        if (!(el instanceof HTMLElement)) continue;
        const t = (el.innerText || '').trim();
        if (t.length > 60) continue;
        if (softRe.test(t) && /cookie|consent|privacy|partner/i.test(document.body.innerText.slice(0, 5000))) {
            if (tryClick(el)) return 'soft';
        }
    }

    return null;
}

/**
 * Extract plain review-ish text for sentiment (no vision).
 * @param {import('playwright').Page} page
 * @returns {Promise<{ text: string, chars: number, enough: boolean, title: string }>}
 */
async function extractReviewText(page) {
    const data = await page.evaluate(() => {
        const title =
            document.querySelector('h1')?.textContent?.trim() ||
            document.title ||
            '';

        // Prefer article / main content
        const roots = [
            document.querySelector('article'),
            document.querySelector('[itemprop="reviewBody"]'),
            document.querySelector('.entry-content'),
            document.querySelector('.post-content'),
            document.querySelector('main'),
            document.body,
        ].filter(Boolean);

        const root = roots[0];
        let text = root ? root.innerText : '';

        // Drop nav/footer noise
        text = text
            .replace(/\b(cookie|privacy|consent|partners? store)\b[\s\S]{0,200}/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        return { title, text };
    });

    // Keep a usable window for sentiment (lede + body sample)
    const text = data.text.slice(0, 4000);
    const chars = text.length;
    // Heuristic: need some prose beyond a title
    const enough = chars >= 280 && /\b(film|movie|series|show|director|performance|story)\b/i.test(text);

    return {
        title: data.title,
        text,
        chars,
        enough,
    };
}

/**
 * Very cheap lexicon sentiment → rough 0–100 + label.
 * Not LLM — for "do we have enough text?" experiments.
 */
function lexiconSentiment(text) {
    if (!text || text.length < 80) {
        return { label: 'unknown', score: null, hits: 0 };
    }
    const t = text.toLowerCase();
    const pos = [
        'brilliant', 'masterpiece', 'excellent', 'outstanding', 'superb', 'wonderful',
        'thrilling', 'moving', 'beautiful', 'compelling', 'remarkable', 'magnificent',
        'must-see', 'must see', 'hilarious', 'delightful', 'powerful', 'great film',
        'highly recommend', 'stunning', 'impressive', 'enjoyable', 'absorbing',
    ];
    const neg = [
        'terrible', 'awful', 'boring', 'dull', 'mediocre', 'disappointing', 'failed',
        'mess', 'waste', 'unwatchable', 'painful', 'clunky', 'lifeless', 'hollow',
        'forgettable', 'pointless', 'disastrous', 'bad movie', 'not worth',
    ];
    let p = 0;
    let n = 0;
    for (const w of pos) if (t.includes(w)) p++;
    for (const w of neg) if (t.includes(w)) n++;
    const hits = p + n;
    if (hits === 0) return { label: 'unknown', score: null, hits: 0 };
    if (p > n + 1) return { label: 'positive', score: 78, hits };
    if (n > p + 1) return { label: 'negative', score: 32, hits };
    return { label: 'mixed', score: 55, hits };
}

module.exports = {
    dismissCookieBanners,
    extractReviewText,
    lexiconSentiment,
};
