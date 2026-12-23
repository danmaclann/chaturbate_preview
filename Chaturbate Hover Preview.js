// ==UserScript==
// @name         Chaturbate Hover Preview
// @namespace    https://github.com/danmaclann
// @version      1.200
// @license      MIT
// @description  Replaces the card image with a live stream (with audio) on hover.
// @author       danmaclann (modified)
// @match        https://chaturbate.com/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.8/hls.min.js
// @run-at       document-idle
// @grant        none
// @icon         https://web.static.mmcdn.com/favicons/favicon.ico
// ==/UserScript==

(function () {
    'use strict';

    // === CONFIGURATION ===
    const DEBUG = true;
    const HOVER_DELAY = 400;     // ms before preview starts
    const AUDIO = true;          // play sound
    const VOLUME = 0.4;          // 0.0 - 1.0
    const VIDEO_SCALE = 1.0;
    // =====================

    let currentPlayer = null;
    let currentVideo = null;
    let originalImg = null;
    let currentContainer = null;
    let guardObserver = null;
    let hoverTimeout = null;
    let requestId = 0;
    let followedPanelObserver = null;
    let isFollowedPanelOpen = false;

    const log = (...a) => { if (DEBUG) console.log('[CB-PREVIEW]', ...a); };

    function getCookie(name) {
        const m = document.cookie.split(';').map(c => c.trim()).find(c => c.startsWith(name + '='));
        return m ? decodeURIComponent(m.substring(name.length + 1)) : null;
    }

    async function getStreamUrl(roomSlug) {
        const csrftoken = getCookie('csrftoken');
        if (!csrftoken) throw new Error('No CSRF token');

        const body = new URLSearchParams();
        body.append('room_slug', roomSlug);
        body.append('bandwidth', 'high');

        const response = await fetch('/get_edge_hls_url_ajax/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'X-CSRFToken': csrftoken,
                'X-Requested-With': 'XMLHttpRequest'
            },
            body
        });
        if (!response.ok) throw new Error('Status ' + response.status);
        const data = await response.json();
        log('stream response', data);
        if (data.url) return data.url;
        throw new Error('No URL (room offline/private?)');
    }

    function startPlayback(video) {
        video.muted = !AUDIO;
        video.volume = VOLUME;
        const p = video.play();
        if (p && p.catch) {
            p.catch(err => {
                log('play() blocked:', err && err.name);
                if (AUDIO && !video.muted) {
                    video.muted = true;
                    video.play().catch(e => log('muted play failed', e));
                }
            });
        }
    }

    // If the site re-renders the card and drops our video, put it back
    function guardVideo(container) {
        if (guardObserver) guardObserver.disconnect();
        guardObserver = new MutationObserver(() => {
            if (!currentVideo || currentVideo.isConnected) return;
            const img = container.querySelector(
                'img.room_thumbnail, img[data-testid="room-card-image"], img.FollowedDropdown__room-image'
            );
            if (img) {
                log('video was dropped by re-render, re-inserting');
                originalImg = img;
                img.replaceWith(currentVideo);
                currentVideo.play().catch(() => {});
            }
        });
        guardObserver.observe(container, { childList: true, subtree: true });
    }

    function createVideoPlayer(container, m3u8Url, myId) {
        const img = container.querySelector(
            'img.room_thumbnail, img[data-testid="room-card-image"], img.FollowedDropdown__room-image'
        );
        if (!img) { log('no img found in container', container); return; }
        if (myId !== requestId) return;

        cleanupPlayer(true);

        const width = img.clientWidth;
        const height = img.clientHeight;

        originalImg = img;
        currentContainer = container;
        container.dataset.originalOverflow = container.style.overflow || '';

        const video = document.createElement('video');
        video.className = img.className;
        video.style.width = width + 'px';
        video.style.height = height + 'px';
        video.style.objectFit = 'cover';
        video.style.display = 'block';
        video.style.background = '#000';
        if (VIDEO_SCALE !== 1.0) {
            video.style.transform = 'scale(' + VIDEO_SCALE + ')';
            video.style.transformOrigin = 'center center';
            container.style.overflow = 'hidden';
        }
        video.playsInline = true;
        video.autoplay = true;
        video.muted = !AUDIO;
        video.volume = VOLUME;

        img.replaceWith(video);
        currentVideo = video;
        guardVideo(container);

        if (Hls.isSupported()) {
            const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
            let recovered = false;
            hls.loadSource(m3u8Url);
            hls.attachMedia(video);
            hls.on(Hls.Events.MANIFEST_PARSED, () => startPlayback(video));
            hls.on(Hls.Events.ERROR, (e, data) => {
                log('HLS error', data.type, data.details, 'fatal=' + data.fatal);
                if (!data.fatal) return;
                if (!recovered) {
                    recovered = true;
                    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) { hls.startLoad(); return; }
                    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
                }
                cleanupPlayer();
            });
            currentPlayer = hls;
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = m3u8Url;
            video.addEventListener('loadedmetadata', () => startPlayback(video));
        }
    }

    function cleanupPlayer(keepTimeout) {
        if (!keepTimeout && hoverTimeout) { clearTimeout(hoverTimeout); hoverTimeout = null; }
        requestId++;

        if (guardObserver) { guardObserver.disconnect(); guardObserver = null; }
        if (currentPlayer) { try { currentPlayer.destroy(); } catch (e) {} currentPlayer = null; }

        if (currentVideo) {
            try { currentVideo.pause(); currentVideo.removeAttribute('src'); currentVideo.load(); } catch (e) {}
            if (currentVideo.isConnected && originalImg) currentVideo.replaceWith(originalImg);
            else currentVideo.remove();
            currentVideo = null;
        }
        if (currentContainer) {
            currentContainer.style.overflow = currentContainer.dataset.originalOverflow || '';
            currentContainer = null;
        }
        originalImg = null;
    }

    function attachHoverEvents(card, containerNode, roomSlug) {
        if (!roomSlug) return;

        card.addEventListener('mouseenter', () => {
            if (hoverTimeout) clearTimeout(hoverTimeout);
            hoverTimeout = setTimeout(async () => {
                const myId = ++requestId;
                try {
                    const url = await getStreamUrl(roomSlug);
                    if (myId !== requestId) return;
                    if (!card.matches(':hover')) return;
                    createVideoPlayer(containerNode, url, myId);
                } catch (e) {
                    log('preview failed for', roomSlug, e.message);
                }
            }, HOVER_DELAY);
        });

        card.addEventListener('mouseleave', () => cleanupPlayer());
    }

    function addListeners() {
        document.querySelectorAll('li.roomCard, li[data-testid="room-card"]').forEach(card => {
            if (card.dataset.previewBound) return;
            card.dataset.previewBound = 'true';
            const thumb = card.querySelector('.room_thumbnail_container, [data-testid="room-card-image-anchor"]');
            if (!thumb) return;
            attachHoverEvents(card, thumb, thumb.getAttribute('data-room'));
        });

        document.querySelectorAll('div.FollowedDropdown__room').forEach(card => {
            if (card.dataset.previewBound) return;
            card.dataset.previewBound = 'true';
            const anchor = card.querySelector('a.FollowedDropdown__room-link');
            if (!anchor) return;
            const href = anchor.getAttribute('href');
            if (!href) return;
            attachHoverEvents(card, anchor, href.replace(/\//g, ''));
        });
    }

    function addFollowedListeners(panel) {
        panel.querySelectorAll('div.roomElement, li[data-testid="room-card"]').forEach(card => {
            if (card.dataset.previewBound) return;
            card.dataset.previewBound = 'true';
            const anchor = card.querySelector('a.roomElementAnchor[data-room], a[data-testid="room-card-image-anchor"][data-room]');
            if (!anchor) return;
            attachHoverEvents(card, anchor, anchor.getAttribute('data-room'));
        });
    }

    function onFollowedPanelOpen(panel) {
        addFollowedListeners(panel);
        if (followedPanelObserver) followedPanelObserver.disconnect();
        followedPanelObserver = new MutationObserver(() => addFollowedListeners(panel));
        followedPanelObserver.observe(panel, { childList: true, subtree: true });
    }

    function onFollowedPanelClose() {
        cleanupPlayer();
        if (followedPanelObserver) { followedPanelObserver.disconnect(); followedPanelObserver = null; }
    }

    function checkPanelState() {
        const panel = document.querySelector('[data-testid="followed-rooms-list"], .FollowedDropdown__rooms');
        const isVisible = panel && panel.getBoundingClientRect().height > 0;
        if (isVisible && !isFollowedPanelOpen) { isFollowedPanelOpen = true; onFollowedPanelOpen(panel); }
        else if (!isVisible && isFollowedPanelOpen) { isFollowedPanelOpen = false; onFollowedPanelClose(); }
    }

    const observer = new MutationObserver((mutations) => {
        if (mutations.some(m => m.addedNodes.length > 0)) addListeners();
        checkPanelState();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    document.addEventListener('click', () => setTimeout(checkPanelState, 100));

    addListeners();
    checkPanelState();
    log('Loaded (v1.200)');
})();
