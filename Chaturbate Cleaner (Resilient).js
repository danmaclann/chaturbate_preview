// ==UserScript==
// @name         Chaturbate Cleaner (Resilient)
// @namespace    http://tampermonkey.net/
// @version      3.2
// @license      MIT
// @description  Permanently block unwanted elements on Chaturbate, including entire cards and selected image requests
// @author       You
// @match        https://chaturbate.com/*
// @run-at       document-start
// @grant        none
// @icon         https://web.static.mmcdn.com/favicons/favicon.ico
// ==/UserScript==

(function () {
    'use strict';

    // ---- CONFIG ----
    const HIDE = ['male', 'trans'];             // add 'couple' if wanted
    const CLASS_CODES = ['genderm', 'genders']; // m = male, s = trans, c = couple, f = female
    const DEBUG = true;

    // Always load (checked FIRST, overrides every block rule below)
    const ALLOW_PREFIXES = [
        'web2.static.mmcdn.com/tsdefaultassets/'
    ];

    // Always block
    const BLOCK_PREFIXES = [
        'web2.static.mmcdn.com/images/',
        'camo.mmcdn.com/'
    ];

    const BLOCK_ALL_SVG = false;          // blanket SVG block (allow list still wins)
    const BLOCK_SVG_DATA_URI = false;     // only matters if BLOCK_ALL_SVG = true

    const log = (...a) => { if (DEBUG) console.log('[Cleaner]', ...a); };

    // ---- CSS (injected at document-start, no flash) ----
    const style = document.createElement('style');
    style.type = 'text/css';
    style.innerHTML = `
        /* Hide entire Male and Trans room cards (original rules) */
        li:has(span.camAltTextColor[title="Male"][data-testid="room-card-gender"]),
        li:has(span.camAltTextColor[title="Trans"][data-testid="room-card-gender"]) {
            display: none !important;
        }

        /* Hide Tip button */
        .defaultColor > div > .sendTipButton {
            display: none !important;
        }

        /* Hide advertisements */
        .ad > a[data-testid="header-ad-anchor"],
        [data-testid="header-ad-anchor"] {
            display: none !important;
        }

        /* Hide gender nav buttons (new markup) */
        button[data-testid="gender-nav-m"],
        button[data-testid="gender-nav-t"] {
            display: none !important;
        }

        /* Hide images from blocked paths (no broken-image boxes) */
        img[src*="web2.static.mmcdn.com/images/"],
        img[src*="camo.mmcdn.com/"] {
            display: none !important;
        }

        /* Hide site notices, footer, and other elements (original list) */
        img.cbLogo,
        #chat-close-btn,
        .chatInnerDiv,
        .theater-overlay,
        .wrapper,
        .siteNotice,
        #site_notices,
        #FollowSettingsModal,
        .FollowNotificationButton,
        #merch,
        .fanclubButton,
        button:nth-of-type(3),
        a.tabLink:nth-of-type(4),
        li.gender-tab:nth-of-type(5),
        a.tabElementLink.inactiveRoom.tabElement.gender-tab:nth-of-type(5),
        li.gender-tab:nth-of-type(3),
        a.tabElementLink.inactiveRoom.tabElement.gender-tab:nth-of-type(3),
        .footer-holder,
        #satisfactionScore > div > div > div:nth-of-type(2),
        div.dm-adjust.msg-text > .roomNotice:not(.isTip) {
            display: none !important;
        }

        /* Cards hidden by the resilient scanner */
        [data-cleaner-hidden] { display: none !important; }
    `;
    (document.head || document.documentElement).appendChild(style);
    log('Custom CSS rules injected for permanent filtering.');

    // ---- Request blocking ----
    const blockImageRequests = (url) => {
        if (!url) return false;
        const s = String(url).trim();

        // 1) Allow list wins
        if (ALLOW_PREFIXES.some(p => s.includes(p))) return false;

        // 2) Block list
        if (BLOCK_PREFIXES.some(p => s.includes(p))) return true;

        // 3) Optional blanket SVG block
        if (BLOCK_ALL_SVG) {
            if (/^data:image\/svg/i.test(s)) return BLOCK_SVG_DATA_URI;
            if (/\.svg$/i.test(s.split(/[?#]/)[0])) return true;
        }
        return false;
    };

    // fetch
    const originalFetch = window.fetch;
    window.fetch = function (input, ...args) {
        const url = typeof input === 'string' ? input : (input && input.url);
        if (blockImageRequests(url)) {
            log('Blocked image request (fetch):', url);
            return Promise.reject(new Error('Blocked by Tampermonkey script'));
        }
        return originalFetch.call(this, input, ...args);
    };

    // XMLHttpRequest
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.__blocked = blockImageRequests(url);
        if (this.__blocked) log('Blocked image request (XHR):', url);
        return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
        if (this.__blocked) {
            try { this.abort(); } catch (e) {}
            this.dispatchEvent(new Event('error'));
            return;
        }
        return origSend.apply(this, args);
    };

    // <img>.src = "..."
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (srcDesc && srcDesc.set) {
        Object.defineProperty(HTMLImageElement.prototype, 'src', {
            configurable: true,
            enumerable: srcDesc.enumerable,
            get: srcDesc.get,
            set(v) {
                if (blockImageRequests(v)) { log('Blocked img.src:', v); return; }
                srcDesc.set.call(this, v);
            }
        });
    }

    // setAttribute('src' / 'srcset')
    const origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
        if (this instanceof HTMLImageElement || this instanceof HTMLSourceElement) {
            const n = String(name).toLowerCase();
            if (n === 'src' && blockImageRequests(value)) {
                log('Blocked setAttribute src:', value);
                return;
            }
            if (n === 'srcset' && String(value).split(',').some(p => blockImageRequests(p.trim().split(/\s+/)[0]))) {
                log('Blocked setAttribute srcset:', value);
                return;
            }
        }
        return origSetAttr.call(this, name, value);
    };

    // Strip blocked images already in the DOM
    function stripBlockedImgs(root) {
        root.querySelectorAll('img[src], img[srcset], source[src], source[srcset]').forEach(el => {
            const src = el.getAttribute('src');
            const set = el.getAttribute('srcset');
            if (blockImageRequests(src)) { el.removeAttribute('src'); log('Stripped src:', src); }
            if (set && set.split(',').some(p => blockImageRequests(p.trim().split(/\s+/)[0]))) {
                el.removeAttribute('srcset'); log('Stripped srcset:', set);
            }
        });
    }

    // ---- Card filtering (works even if class names change) ----
    const SELECTOR = [
        '[data-testid*="gender" i]',
        '[class*="gender" i]',
        '[title="Male"]', '[title="Trans"]',
        '[aria-label="Male"]', '[aria-label="Trans"]'
    ].join(',');

    const lc = (v) => (typeof v === 'string' ? v : '').toLowerCase();

    function isHiddenGender(el) {
        const title = lc(el.getAttribute('title'));
        const aria  = lc(el.getAttribute('aria-label'));
        const cls   = lc(el.getAttribute('class'));
        const own   = lc(el.childElementCount === 0 ? el.textContent : '').trim();
        if (HIDE.includes(title) || HIDE.includes(aria) || HIDE.includes(own)) return true;
        return CLASS_CODES.some(c => cls.split(/\s+/).includes(c));
    }

    function scanCards(root) {
        root.querySelectorAll(SELECTOR).forEach(el => {
            if (el.closest('.gender-tab, nav, [role="tablist"], [class*="tab" i]')) return;
            if (!isHiddenGender(el)) return;
            const card = el.closest('li, article');
            if (!card || card.hasAttribute('data-cleaner-hidden')) return;
            if (!card.querySelector('a[href^="/"]')) return;
            card.setAttribute('data-cleaner-hidden', '1');
            log('Hid card:', card);
        });
    }

    // ---- Delete outright ----
    const REMOVE_SELECTORS = 'img.cbLogo, img[src*="logo-white-watermark"]';
    function removeUnwanted(root) {
        root.querySelectorAll(REMOVE_SELECTORS).forEach(el => {
            el.remove();
            log('Removed:', el);
        });
    }

    // ---- Observer ----
    function run() {
        try {
            scanCards(document);
            removeUnwanted(document);
            stripBlockedImgs(document);
        } catch (e) {
            console.error('[Cleaner]', e);
        }
    }

    let queued = false;
    const obs = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; run(); });
    });

    function start() {
        run();
        obs.observe(document.body, { childList: true, subtree: true });
    }

    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start);

    log('Image blocking logic initialized.');
})();
