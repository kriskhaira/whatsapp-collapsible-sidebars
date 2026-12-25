// ==UserScript==
// @name        WhatsApp Collapsible Sidebars (kriskhaira fork)
// @namespace   kriskhaira
// @version     1.5.4
// @grant       none
// @license     GNU GPLv3
// @author      JackMBurch
// @contributor imxitiz (original author)
// @contributor kriskhaira (fork: carets follow the resize drag, hide under popovers; panes adapt to a narrow window)
// @homepageURL https://github.com/kriskhaira/whatsapp-collapsible-sidebars
// @match       https://web.whatsapp.com/*
// @noframes
// @description Collapse/expand the WhatsApp Web icon rail AND the chat list with clickable carets (chat-list caret on by default; falls back to hover show/hide when disabled), plus a draggable handle to resize the chat list width. In a narrow window the list shrinks to avatars with initials, then the rail hides, so the open chat always fits.
// @downloadURL https://raw.githubusercontent.com/kriskhaira/whatsapp-collapsible-sidebars/main/whatsapp-collapsible-sidebars.user.js
// @updateURL   https://raw.githubusercontent.com/kriskhaira/whatsapp-collapsible-sidebars/main/whatsapp-collapsible-sidebars.user.js
// ==/UserScript==

(() => {
    "use strict";

    // ============================================================
    // DEBUG SYSTEM — Toggle with localStorage.setItem('WHC_DEBUG','true')
    // ============================================================
    const DEBUG = localStorage.getItem("WHC_DEBUG") === "true";
    const log = (...args) => DEBUG && console.log("[WHC]", ...args);
    const warn = (...args) => DEBUG && console.warn("[WHC]", ...args);
    const error = (...args) => console.error("[WHC]", ...args);

    log("Script loaded. DEBUG mode:", DEBUG);
    log("Tip: Set localStorage.setItem('WHC_DEBUG','true') and reload for detailed logs.");

    // ============================================================
    // WHY THIS SCRIPT IS SO CAREFUL ABOUT DOM MUTATIONS
    // ============================================================
    // WhatsApp Web runs its OWN MutationObserver ("trackElements") and performs
    // IndexedDB work during its initial load/sync. If a userscript mutates the
    // DOM heavily *during* that window, WhatsApp's observer fires IndexedDB
    // operations against a transaction that has already closed, throwing
    // "TransactionInactiveError" and freezing the whole app on the loading
    // screen.
    //
    // To avoid this we:
    //   1. Do NOTHING until WhatsApp is fully loaded AND the DOM has gone quiet
    //      (see whenReady()).
    //   2. Drive show/hide/resize by rewriting a <style> element in <head>
    //      (which WhatsApp's app-subtree observer never sees) instead of
    //      mutating #side and its thousands of descendants.
    //   3. Add only two DOM nodes total (a caret + a resize handle), once,
    //      after WhatsApp has settled.
    // ============================================================

    // ============================================================
    // SELECTOR STRATEGY
    // ============================================================
    // SIDEBAR: the chat list pane (#side) — the element we grow/shrink.
    // HEADER / ICON RAIL: the leftmost vertical navigation rail holding the
    //   Chats / Status / Channels / Communities / Meta AI / settings / profile
    //   buttons. In the current DOM this is the <header data-testid=
    //   "chatlist-header"> (the direct <header> child of div.two).
    const Selectors = {
        sidebar: [
            "div.two > div:has(> #side)",
            "#side",
        ],
        header: [
            'header[data-testid="chatlist-header"]',
            "div.two > header",
            "header",
        ],
    };

    const foundElements = {};
    // Cache resolved elements so we don't re-run expensive selectors (notably
    // the :has() one) on every mousemove. Auto-invalidated when detached.
    const elementCache = {};

    function queryFirst(selectorList, label) {
        const cached = elementCache[label];
        if (cached && cached.isConnected) {
            return cached;
        }
        for (let i = 0; i < selectorList.length; i++) {
            const sel = selectorList[i];
            try {
                const el = document.querySelector(sel);
                if (el) {
                    if (!foundElements[label]) {
                        foundElements[label] = true;
                        log(`Found "${label}" with: "${sel}"`);
                    }
                    elementCache[label] = el;
                    return el;
                }
            } catch (e) {
                warn(`Invalid selector "${sel}" for "${label}":`, e.message);
            }
        }
        warn(`No selector matched for "${label}" — tried:`, selectorList);
        return null;
    }

    // ============================================================
    // SETTINGS
    // ============================================================
    // USE_CHATLIST_CARET: when true (default), the chat list is controlled by a
    // dedicated clickable caret (a second handle, next to the icon-rail caret)
    // instead of by mouse hover/placement. Set to false to restore the old
    // behavior where the chat list reveals on hover near the left edge.
    const USE_CHATLIST_CARET = true;

    // ============================================================
    // TUNING — Hover behavior (used only when USE_CHATLIST_CARET is false)
    // ============================================================
    // OPEN_BUFFER: width (px) of the grace zone along the LEFT edge of the
    //   screen that OPENS the chat list when the pointer enters it. This lets
    //   you reveal the chat list without slamming the cursor into the very
    //   edge of the screen (especially when the icon rail is collapsed).
    //   Larger = bigger, easier-to-hit open zone.
    const OPEN_BUFFER = 120;
    // CLOSE_BUFFER: once the chat list is open, how many px to the RIGHT of its
    //   edge the pointer may stray before it starts to hide. Smaller = the chat
    //   list collapses sooner after you move away from it.
    const CLOSE_BUFFER = 30;
    // HIDE_DELAY: grace period (ms) after the pointer leaves before the chat
    //   list actually hides, so brief overshoots don't collapse it.
    const HIDE_DELAY = 450;

    // Readiness gate: require the chat list pane to exist, then wait for the
    // DOM to go quiet (SETTLE_MS) before doing anything — capped by MAX_WAIT_MS.
    const SETTLE_MS = 700;
    const MAX_WAIT_MS = 5000;

    // ============================================================
    // NARROW WINDOWS — the panes give way so the open chat always fits
    // ============================================================
    // WhatsApp stops shrinking at 748px: below that it keeps the page 748px
    // wide and scrolls sideways, cutting the chat off on the right. We lift
    // that floor and give up room in this order: the list shrinks, then turns
    // into avatars with initials, then the icon rail hides. From 748px up
    // nothing changes by itself. The divider can be dragged to any width in any
    // window: names alone on a thin list, avatars with initials at its thinnest.
    const APP_MIN = 748;
    const RAIL_WIDTH = 64;
    const THIN_WIDTH = 72; // avatars + initials
    const NAMES_MIN = 120; // thinner than this, initials stand in for names
    const TEXT_MIN = 220; // narrowest list with a name and a time on one line
    const CHAT_MIN = 420; // a photo album or PDF card fits whole
    const SEARCH_WIDTH = 280; // the thin list, opened over the chat to search

    const MESSAGE = '[data-testid^="chatlist-message"]'; // a search hit: name, date, words, no picture
    const ROWS = `:is([data-testid="cell-frame-container"], [data-testid="out-contact-cell"], ${MESSAGE})`;

    // Pure: window and settings in, pane widths out. No state, so widening
    // the window again brings back exactly what was set before.
    // `peek` is a width he pulled the list out to for the moment, in a window too
    // narrow to give it: the list is drawn over the chat, which stays where it is.
    // `drag` is the pointer's width while the divider is held: the list follows it.
    function fitPanes({ vw, wanted, thinSet, railOff, railForced, listOff, searching = false, peek = 0, drag = 0 }) {
        const narrow = vw < APP_MIN;
        const rail = railOff ? 0 : RAIL_WIDTH;
        let list = listOff ? 0 : wanted;
        let thin = !listOff && (thinSet || wanted < NAMES_MIN);
        let room = Infinity; // the widest the list may be
        if (narrow) {
            // Never ask for more chat than his own list width left at 748px.
            room = vw - rail - Math.min(CHAT_MIN, Math.max(300, APP_MIN - rail - wanted));
            if (!listOff && !thin && room < wanted) {
                if (room >= TEXT_MIN) list = room;
                else thin = true;
            }
        }
        if (thin) list = THIN_WIDTH;
        const railAuto = narrow && !railOff && vw - RAIL_WIDTH - list < CHAT_MIN;
        const railHidden = railOff || (railAuto && !railForced);
        // Pulled wider than the window gives: over the chat, a strip of it left.
        const free = vw - (railHidden ? 0 : RAIL_WIDTH);
        let drawn = list;
        if (!listOff) {
            const widest = narrow ? free - 48 : Math.min(free - 48, vw * 0.8);
            if (narrow) drawn = Math.max(drawn, Math.min(peek, widest));
            // Results can't be read as initials, nor as names alone.
            if (searching && drawn < TEXT_MIN) drawn = Math.min(SEARCH_WIDTH, widest);
            if (drag) drawn = Math.min(Math.max(drag, THIN_WIDTH), widest);
            // While dragging: the chat makes way if there's room for both.
            if (drag && (!narrow || drawn < list)) list = drawn;
        }
        const names = drawn < NAMES_MIN ? "initials" : drawn < TEXT_MIN ? "names" : "full";
        return { narrow, thin, list, drawn, names, room, railAuto, railHidden, chat: free - list, tight: narrow && free - list < 415 };
    }

    // "Blue Lotus Studio" → BLS, "Lotus Studio" → LS. One word: its first letter and next consonant,
    // "Marbles" → MR, "TOOQII" → TQ, or the second letter when there is none,
    // "Lee" → LE. A bare number → its last 4 digits. Never blank for a name.
    // Runs in the page only: nothing is stored or sent.
    function initialsOf(name) {
        const clean = String(name || "")
            .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
            .normalize("NFC")
            .trim();
        const digits = clean.replace(/\D/g, "");
        if (/^\d{1,4}$/.test(clean)) return clean;
        if (digits.length >= 5 && /^[+\d\s().\-\u2010-\u2015]+$/.test(clean)) return digits.slice(-4);
        // Hangul fillers count as letters but draw nothing.
        const wordsIn = (t) =>
            t
                .replace(/[\u115f\u1160\u3164\uffa0]/g, " ")
                .split(/[\s/|·•,_&+\u2010-\u2015-]+/)
                .filter((w) => /[\p{L}\p{N}]/u.test(w));
        // Skip what's in brackets, unless the whole name is in brackets.
        let words = wordsIn(clean.replace(/[([{][^)\]}]*[)\]}]?/g, " "));
        if (!words.length) words = wordsIn(clean);
        if (!words.length) {
            // Emoji or symbols only: the first one that draws something.
            const seen = characters(clean).find((c) => /[^\p{C}\p{Z}\p{M}\u2800\u3164]/u.test(c));
            return seen || (name ? "?" : "");
        }
        const letter = (w) => w.match(/[\p{L}\p{N}]/u)[0];
        const upper = (t) => t.toLocaleUpperCase();
        if (words.length > 1) {
            // "Hana A Pinch of Salt" → HPS: small words don't count, but a first one does.
            const main = words.length > 2 ? words.filter((w, i) => !i || !JOINING.test(w)) : words;
            return upper((main.length > 1 ? main : words).slice(0, 3).map(letter).join(""));
        }
        // Two words run together, "BlueLotus", read as two.
        const joined = words[0].match(/\p{Ll}(\p{Lu})/u);
        if (joined) return upper(letter(words[0]) + joined[1]);
        const [head, ...rest] = characters(words[0]).filter((c) => /[\p{L}\p{N}]/u.test(c));
        const vowel = (c) => /^[aeiouæœøı]/i.test(c.normalize("NFD"));
        const next = (/^\p{Script=Latin}/u.test(head) && rest.find((c) => !vowel(c))) || rest[0] || "";
        return upper(head + next);
    }
    const JOINING = /^(?:an?|and|at|by|for|in|of|on|the|to|with|bin|binti|bte|dan|di|de|la)$/i;
    // What a reader sees as one character: a letter with its marks, a whole emoji.
    function characters(text) {
        if (!Intl.Segmenter) return text.match(/\P{M}\p{M}*/gu) || [];
        return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
    }

    // ============================================================
    // STATE
    // ============================================================
    // The list width he set, in px. Kept across window resizes; worked out
    // again only when the list is redrawn in a window of 748px or more.
    let wantedPx = 0;
    // The divider was dragged down to the avatars.
    let thinSet = getLocalStorageItem("chatListThin") === "true";
    // He asked for the rail back while a narrow window had hidden it.
    let railForced = false;
    let searching = false; // typing in the list's search box
    let peekPx = 0; // the list pulled out for the moment (narrow window only)
    let dragPx = 0; // the divider is being dragged: the pointer's width
    let fit = null; // the last fitPanes() result
    let resizingWindow = false;
    let resizeTimer = null;
    let rowObserver = null;
    let rowRaf = null;
    let hasInitialized = false;
    let eventParent;
    let isResizing = false;
    let userDefinedFlexBasis =
        parseFloat(getLocalStorageItem("userDefinedFlexBasis")) || 30;
    let chatListVisible = false;
    let hideTimer = null;
    let lastVisibility = null;
    let railCollapsed = getLocalStorageItem("railCollapsed") === "true";
    // Persisted collapsed state of the chat list (only used in caret mode).
    // Default false → chat list shown on load.
    let chatListCollapsed = getLocalStorageItem("chatListCollapsed") === "true";
    // Handle for the requestAnimationFrame loop that keeps the caret(s) glued
    // to the moving panel edges during collapse/expand animations.
    let caretRaf = null;
    // The <style> element whose contents we rewrite to show/hide/resize the
    // chat list without mutating WhatsApp's own DOM nodes.
    let dynamicStyleEl = null;

    // ============================================================
    // STORAGE HELPERS
    // ============================================================
    function setLocalStorageItem(key, value) {
        localStorage.setItem(key, value);
    }
    function getLocalStorageItem(key) {
        return localStorage.getItem(key);
    }

    // ============================================================
    // CHAT LIST VISIBILITY (CSS-driven — no #side DOM mutation)
    // ============================================================
    /**
     * Pixel width for the chat list based on userDefinedFlexBasis (percentage).
     * flex-basis percentages are unreliable in some flex contexts, so we
     * compute pixels from the parent's width.
     */
    function getParentWidth() {
        const sidebar = queryFirst(Selectors.sidebar, "sidebar");
        return sidebar && sidebar.parentElement ? sidebar.parentElement.clientWidth : window.innerWidth;
    }

    function getSidebarPixelWidth(sidebar) {
        const parentWidth = sidebar.parentElement
            ? sidebar.parentElement.clientWidth
            : window.innerWidth;
        // Below 748px WhatsApp's page used to stay 748px wide.
        return Math.round(Math.max(parentWidth, APP_MIN) * (userDefinedFlexBasis / 100));
    }

    function computeFit() {
        const sidebar = queryFirst(Selectors.sidebar, "sidebar");
        if (sidebar && (!wantedPx || (!resizingWindow && window.innerWidth >= APP_MIN))) {
            wantedPx = getSidebarPixelWidth(sidebar);
        }
        fit = fitPanes({
            vw: window.innerWidth,
            wanted: wantedPx,
            thinSet,
            railOff: railCollapsed,
            railForced,
            listOff: !chatListVisible,
            searching,
            peek: peekPx,
            drag: dragPx,
        });
        if (!fit.railAuto) railForced = false; // wide enough again: back to normal
        if (!fit.narrow) peekPx = 0;
        return fit;
    }

    // Tell the static stylesheet which look applies. On <html>, outside <body>,
    // to stay clear of WhatsApp's observer.
    function markLook() {
        const look = [
            fit.narrow && "narrow",
            chatListVisible && fit.names === "initials" && "thin",
            chatListVisible && fit.names === "names" && "names",
            fit.drawn > fit.list && "over",
            fit.tight && "tight",
            isResizing && "dragging",
            fit.railAuto && "rail-auto",
        ].filter(Boolean).join(" ");
        if (document.documentElement.dataset.whc !== look) {
            document.documentElement.dataset.whc = look;
        }
        watchRows(chatListVisible && fit.names === "initials");
    }

    // ============================================================
    // INITIALS — the thin list shows them in place of the name
    // ============================================================
    // Pictures seen beside a name, in memory only: a message found by a search
    // comes with no picture, so it borrows its chat's.
    const faces = new Map();

    function labelRows() {
        rowRaf = null;
        const side = document.getElementById("side");
        if (!side) return;
        side.querySelectorAll(ROWS).forEach((cell) => {
            const span =
                cell.querySelector('[data-testid="cell-frame-title"] span[title]') ||
                cell.querySelector("span[title]");
            const title = cell.querySelector('[data-testid="cell-frame-title"]');
            // WhatsApp draws emoji as pictures: their text is in alt.
            const drawn = title ? [...title.querySelectorAll("img[alt]")].map((i) => i.alt).join("") : "";
            const name = (span ? span.getAttribute("title") : title ? title.textContent.trim() || drawn : "").trim();
            const message = cell.matches(MESSAGE);
            const text = (id) => (cell.querySelector(`[data-testid="${id}"]`)?.textContent || "").trim();
            const label = message ? `${name}, ${text("cell-frame-primary-detail")}\n${text("cell-frame-secondary")}` : name;
            const photo = !message && name && cell.querySelector(":scope > div:first-child img");
            if (photo && photo.src) {
                if (faces.size > 500) faces.clear();
                faces.set(name, photo.src);
            }
            if (cell.dataset.whcName === label) return;
            cell.dataset.whcName = label;
            cell.dataset.whcInitials = initialsOf(name);
            cell.title = label;
            cell.setAttribute("aria-label", label);
            if (message) {
                if (faces.has(name)) cell.style.setProperty("--whc-face", `url("${faces.get(name)}")`);
                else cell.style.removeProperty("--whc-face");
            }
        });
    }

    function watchRows(on) {
        const side = document.getElementById("side");
        if (on && side && !rowObserver) {
            // WhatsApp reuses rows as the list scrolls and reorders.
            rowObserver = new MutationObserver((changes) => {
                // The label just put on a row is no news.
                if (changes.every((c) => c.type === "attributes" && c.target.dataset.whcName !== undefined)) return;
                if (!rowRaf) rowRaf = requestAnimationFrame(labelRows);
            });
            rowObserver.observe(side, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["title"] });
            labelRows();
        } else if (!on && rowObserver) {
            rowObserver.disconnect();
            rowObserver = null;
            document.querySelectorAll("[data-whc-name]").forEach((cell) => {
                delete cell.dataset.whcName;
                delete cell.dataset.whcInitials;
                cell.removeAttribute("title");
                cell.removeAttribute("aria-label");
                cell.style.removeProperty("--whc-face");
            });
        }
    }

    // SEARCH — the thin list opens over the chat while he chooses a result, and
    // goes thin again once he has picked one, clicked in the chat or cleared the
    // box. Results stay in the thin list; a click on the search box opens it again.
    const SEARCH_BOX = '#side [data-testid="chat-list-search-container"]';
    let searchTimer = null;
    function setSearching(on) {
        clearTimeout(searchTimer);
        if (searching === on) return;
        searching = on;
        renderChatListStyle();
        animateCarets(420);
    }
    function onSearchFocus(e) {
        if (!e.target.closest) return;
        const box = e.target.matches("input, [contenteditable]") && e.target.closest(SEARCH_BOX);
        if (e.type === "focusin") {
            if (box) setSearching(true);
            else if (searching && e.target.closest("#main")) setSearching(false); // Enter on a result
        } else if (box && !(e.target.value || e.target.textContent)) {
            // Left empty: nothing to choose from.
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => setSearching(false), 300);
        }
    }

    // The window changed size: same settings, new fit.
    function onWindowResize() {
        resizingWindow = true;
        clearTimeout(resizeTimer);
        const railWas = fit && fit.railHidden;
        renderChatListStyle();
        if (fit.railHidden !== railWas) applyRailState();
        refreshCaretIcons();
        positionCarets();
        resizeTimer = setTimeout(() => {
            resizingWindow = false;
            animateCarets(420);
        }, 200);
    }

    /**
     * Rewrite the dynamic <style> element to reflect the current visibility,
     * width and resize state. This mutates a <style> node in <head> only —
     * WhatsApp's app-subtree observer never sees it, so it can't trigger the
     * IndexedDB crash.
     */
    function renderChatListStyle() {
        if (!dynamicStyleEl) return;
        const { list, drawn: px } = computeFit();
        markLook();
        const transition = isResizing || resizingWindow
            ? "none"
            : "flex-basis .35s ease, max-width .35s ease, min-width .35s ease, width .35s ease";

        let css =
            `.whc-chatlist{position:relative!important;overflow:hidden!important;` +
            `transition:${transition};}`;

        if (chatListVisible) {
            css +=
                `.whc-chatlist{flex:0 0 ${px}px!important;` +
                `max-width:${px}px!important;min-width:${px}px!important;}`;
            if (px !== list) {
                // Drawn wider over the chat, which doesn't move.
                css += `.whc-chatlist{margin-inline-end:${list - px}px!important;z-index:300!important;}`;
            }
        } else {
            // A 0-width box still renders its borders as a 1px line, so we must
            // explicitly zero them out — otherwise a stray "edge" line lingers
            // where the chat list used to be.
            css +=
                `.whc-chatlist{flex:0 0 0!important;width:0!important;` +
                `max-width:0!important;min-width:0!important;padding:0!important;` +
                `border:0!important;}`;
            // Clip descendants WhatsApp sets to overflow:visible so nothing
            // bleeds out of the 0-width pane. Scope to #side only — not
            // #main / the conversation compose box (outside .whc-chatlist).
            css +=
                `.whc-chatlist #side,` +
                `.whc-chatlist #side *{overflow:hidden!important;}`;
        }

        // DRAWER DIVIDERS: WhatsApp places two empty drawer holders
        // (data-testid="drawer-left" and "drawer-middle") between the icon rail
        // and the chat list. Each one carries a 1px border-inline-start. Those
        // borders normally hug the rail's right edge, but when the rail is
        // collapsed (or the chat list is hidden) they float free and show up as
        // two stray grey vertical lines. Zero them out in those states.
        if (fit.railHidden || !chatListVisible) {
            css +=
                `[data-testid="drawer-left"],[data-testid="drawer-middle"]` +
                `{border-inline-start-width:0!important;}`;
        }

        dynamicStyleEl.textContent = css;
    }

    function setChatListVisible(show) {
        chatListVisible = show;
        if (lastVisibility !== show) {
            lastVisibility = show;
            log("Visibility:", show ? "SHOW" : "HIDE");
        }
        renderChatListStyle();
    }

    /**
     * Show/hide with a grace period. Showing is immediate; hiding is deferred
     * by HIDE_DELAY so brief pointer overshoots don't snap it shut. Any "show"
     * cancels a pending hide. On steady state this performs NO mutation.
     */
    function requestVisibility(show) {
        if (show) {
            if (hideTimer) {
                clearTimeout(hideTimer);
                hideTimer = null;
            }
            if (!chatListVisible) {
                setChatListVisible(true);
            }
        } else if (chatListVisible && !hideTimer) {
            hideTimer = setTimeout(() => {
                hideTimer = null;
                setChatListVisible(false);
            }, HIDE_DELAY);
        }
    }

    // ============================================================
    // RESIZE HANDLE
    // ============================================================
    function createResizeHandle() {
        try {
            const sidebar = queryFirst(Selectors.sidebar, "sidebar");
            if (!sidebar) throw new Error("Sidebar element not found");
            if (document.getElementById("resize-handle")) return;

            const resizeHandle = document.createElement("div");
            resizeHandle.id = "resize-handle";
            resizeHandle.style.width = "10px";
            resizeHandle.style.height = "100%";
            resizeHandle.style.position = "absolute";
            resizeHandle.style.top = "0";
            resizeHandle.style.right = "0";
            resizeHandle.style.cursor = "ew-resize";
            resizeHandle.style.zIndex = "1000";
            sidebar.appendChild(resizeHandle);

            resizeHandle.addEventListener("mousedown", (e) => {
                e.preventDefault();
                isResizing = true;
                renderChatListStyle(); // disable transition during the drag
                document.addEventListener("mousemove", resizeChatList);
                document.addEventListener("mouseup", stopResize);
            });
            log("Resize handle created");
        } catch (err) {
            error("Error creating resize handle:", err);
        }
    }

    function resizeChatList(e) {
        if (!isResizing) return;
        // Let go where the page couldn't hear it (another window, a dialog).
        if (!(e.buttons & 1)) return stopResize();
        const sidebar = queryFirst(Selectors.sidebar, "sidebar");
        if (!sidebar) return;
        dragPx = Math.max(1, e.clientX - sidebar.getBoundingClientRect().left);
        renderChatListStyle();
        refreshCaretIcons();
        positionCarets(); // keep the chat-list caret on the edge being dragged
    }

    // The divider was let go at `px`: what that means for his settings.
    function settleDrag(px) {
        const { narrow, room, thin } = fitPanes({
            vw: window.innerWidth, wanted: wantedPx, thinSet, railOff: railCollapsed, railForced, listOff: false,
        });
        peekPx = 0;
        if (narrow && (thin || px > room)) {
            // Wider than this window gives: for the moment only. Nothing is
            // saved, so the width he set for a wide window stays as it was.
            if (px >= NAMES_MIN) peekPx = Math.round(px);
            return;
        }
        thinSet = px < NAMES_MIN;
        setLocalStorageItem("chatListThin", thinSet);
        if (thinSet) return; // the last readable width is remembered
        const base = Math.max(getParentWidth(), APP_MIN);
        wantedPx = Math.round(Math.min(px, base * 0.8));
        userDefinedFlexBasis = (wantedPx / base) * 100;
        setLocalStorageItem("userDefinedFlexBasis", userDefinedFlexBasis);
    }

    // The pulled-out list goes back when he picks a chat in it or clicks in the
    // open chat (or drags it back). Never by itself: no timer, not on a scroll.
    function onClickAway(e) {
        if (isResizing || !e.target.closest) return;
        // Asked now: WhatsApp may redraw the list, and the clicked row with it.
        const row = e.target.closest('#pane-side [role="row"], #pane-side [role="listitem"]');
        const button = e.target.closest("button, [aria-haspopup]");
        const rowMenu = row && button && row.contains(button); // the row's own menu
        const away = row ? !rowMenu : !!e.target.closest("#main");
        // The rest after WhatsApp's own handler, so the click has done its job.
        setTimeout(() => closePulledOut(away));
    }
    function closePulledOut(away) {
        if (searching && !document.querySelector(`${SEARCH_BOX} input:focus`)) {
            const input = document.querySelector(`${SEARCH_BOX} input`);
            if (input && !input.value) setSearching(false); // the ✕ emptied it
        }
        if (!away || (!peekPx && !searching)) return;
        peekPx = 0;
        clearTimeout(searchTimer);
        searching = false;
        renderChatListStyle();
        animateCarets(420);
    }

    function stopResize() {
        isResizing = false;
        if (dragPx) settleDrag(dragPx);
        dragPx = 0;
        renderChatListStyle(); // restore transition
        positionCarets();
        document.removeEventListener("mousemove", resizeChatList);
        document.removeEventListener("mouseup", stopResize);
    }

    // ============================================================
    // UTILITY
    // ============================================================
    function isMouseOver(element) {
        return element && eventParent && element.contains(eventParent.target);
    }

    // ============================================================
    // LEFT ICON RAIL — collapse/expand with a caret toggle
    // ============================================================
    function applyRailState() {
        const rail = queryFirst(Selectors.header, "header");
        if (!rail) return;
        computeFit();
        rail.style.transition = resizingWindow
            ? "none"
            : "width .25s ease, min-width .25s ease, opacity .25s ease";
        if (fit.railHidden) {
            rail.style.width = "0px";
            rail.style.minWidth = "0px";
            rail.style.maxWidth = "0px";
            rail.style.overflow = "hidden";
            rail.style.opacity = "0";
            rail.style.pointerEvents = "none";
            // A 0-width box still paints its borders as a 1px line; zero them
            // so no "edge" line lingers where the rail used to be.
            rail.style.borderWidth = "0px";
            // The rail has horizontal padding (~12px each side). With the
            // default content-box sizing, max-width:0 only zeroes the CONTENT
            // box — the ~24px of padding remains and keeps pushing the chat
            // list ~24px to the right. Zero the padding so the rail truly
            // collapses to 0 and the chat list sits flush at the left edge.
            rail.style.padding = "0px";
            // WhatsApp reserves the rail's space via the --navbar-width CSS
            // variable (default 64px on :root): drawer-left's margin, the
            // conversation pane width calc, etc. all derive from it. Collapsing
            // the rail ELEMENT to 0 doesn't change that variable, so the chat
            // list and everything to its right stay offset ~64px. Override the
            // variable to 0 so the reserved space collapses with the rail. Set
            // on <html> (outside <body>) to stay clear of WhatsApp's observer.
            document.documentElement.style.setProperty("--navbar-width", "0px");
        } else {
            rail.style.width = "";
            rail.style.minWidth = "";
            rail.style.maxWidth = "";
            rail.style.overflow = "";
            rail.style.opacity = "";
            rail.style.pointerEvents = "";
            rail.style.borderWidth = "";
            rail.style.padding = "";
            document.documentElement.style.removeProperty("--navbar-width");
        }
        // The collapsed/expanded rail state changes whether the drawer divider
        // lines should be hidden, so refresh the dynamic stylesheet too.
        renderChatListStyle();
        refreshCaretIcons();
        positionCarets();
    }

    function toggleRail() {
        if (fit && fit.railAuto) {
            // Hidden by the narrow window, not by him: show or hide it for now
            // only, and leave his own setting alone.
            railForced = !railForced;
            applyRailState();
            animateCarets(420);
            return;
        }
        railCollapsed = !railCollapsed;
        setLocalStorageItem("railCollapsed", railCollapsed);
        log("Icon rail collapsed:", railCollapsed);
        applyRailState();
        // Track the panel edges through the rail's width animation (.25s).
        animateCarets(420);
    }

    function createCaretButton() {
        if (document.getElementById("whc-rail-toggle")) return;
        const btn = document.createElement("button");
        btn.id = "whc-rail-toggle";
        btn.type = "button";
        btn.setAttribute("aria-label", "Collapse or expand the icon rail");
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleRail();
        });
        document.body.appendChild(btn);
        log("Rail toggle caret created");
    }

    // ============================================================
    // CHAT LIST — collapse/expand with a caret toggle (caret mode)
    // ============================================================
    function createChatListCaret() {
        if (document.getElementById("whc-chatlist-toggle")) return;
        const btn = document.createElement("button");
        btn.id = "whc-chatlist-toggle";
        btn.type = "button";
        btn.setAttribute("aria-label", "Collapse or expand the chat list");
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleChatList();
        });
        document.body.appendChild(btn);
        log("Chat list toggle caret created");
    }

    function toggleChatList() {
        chatListCollapsed = !chatListCollapsed;
        setLocalStorageItem("chatListCollapsed", chatListCollapsed);
        log("Chat list collapsed:", chatListCollapsed);
        setChatListVisible(!chatListCollapsed);
        refreshCaretIcons();
        // Track the chat list's right edge through its width animation (.35s).
        animateCarets(420);
    }

    // ============================================================
    // CARET RENDERING
    // ============================================================
    // Set the arrow glyph + tooltip. Each caret points toward the action it
    // performs: collapse (◂, points toward where the panel goes) when open,
    // expand (▸) when collapsed.
    function refreshCaretIcons() {
        const railBtn = document.getElementById("whc-rail-toggle");
        if (railBtn) {
            const hidden = fit ? fit.railHidden : railCollapsed;
            railBtn.textContent = hidden ? "\u25B8" : "\u25C2";
            railBtn.title = hidden ? "Show icon rail" : "Hide icon rail";
        }
        const chatBtn = document.getElementById("whc-chatlist-toggle");
        if (chatBtn) {
            chatBtn.textContent = chatListVisible ? "\u25C2" : "\u25B8";
            chatBtn.title = chatListVisible
                ? "Hide chat list"
                : "Show chat list";
        }
    }

    // Position both carets by LIVE-measuring the chat list container's edges:
    //   - rail caret  → container's LEFT edge  (= the icon rail's right edge)
    //   - chat caret  → container's RIGHT edge (= the chat list's right edge;
    //                    collapses to the left edge when the chat list is hidden)
    // Measuring live (each animation frame, via animateCarets) keeps the carets
    // perfectly glued to the panels regardless of which animation is running or
    // its easing/duration — no CSS `left` transition is used on the carets.
    function positionCarets() {
        const container = queryFirst(Selectors.sidebar, "sidebar");
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const railBtn = document.getElementById("whc-rail-toggle");
        if (railBtn) {
            railBtn.style.left = `${Math.max(0, Math.round(rect.left))}px`;
        }
        const chatBtn = document.getElementById("whc-chatlist-toggle");
        if (chatBtn) {
            chatBtn.style.left = `${Math.max(0, Math.round(rect.right))}px`;
        }
    }

    // Run a short rAF loop that re-positions the carets every frame for the
    // duration of a collapse/expand animation, so they stay glued to the
    // moving edges (works for both the rail's .25s and the chat list's .35s
    // animations without any easing/duration matching).
    function animateCarets(duration) {
        if (caretRaf) cancelAnimationFrame(caretRaf);
        const start = performance.now();
        const step = (now) => {
            positionCarets();
            if (now - start < duration) {
                caretRaf = requestAnimationFrame(step);
            } else {
                caretRaf = null;
                positionCarets();
            }
        };
        caretRaf = requestAnimationFrame(step);
    }

    // ============================================================
    // OCCLUSION — let WhatsApp's popovers cover the carets
    // ============================================================
    // The carets sit at z-index 100000 so they stay above the panes, which
    // also put them on top of WhatsApp's own popovers (emoji/GIF picker,
    // menus, dialogs). WhatsApp's z-index values aren't stable, so instead of
    // picking a number we look at what's painted under each caret's centre:
    // if it's a floating layer rather than the plain chat list or
    // conversation, the caret fades out and lets clicks through.
    const OCCLUSION_INTERVAL = 300;

    function isFloatingLayer(el, root) {
        const style = getComputedStyle(el);
        if (style.position !== "fixed" && style.position !== "absolute") {
            return false;
        }
        if (style.position === "absolute" && style.zIndex === "auto") {
            return false;
        }
        // A layer that fills the whole pane (e.g. the wallpaper) is layout,
        // not a popover.
        const r = el.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        return r.width < rr.width * 0.98 || r.height < rr.height * 0.98;
    }

    function isCaretOccluded(btn) {
        const rect = btn.getBoundingClientRect();
        if (!rect.width) return false;
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const under = document
            .elementsFromPoint(x, y)
            .find((el) => !el.id || !el.id.startsWith("whc-"));
        if (!under) return false;
        const root = under.closest(".whc-chatlist, #main");
        if (!root) return true; // a portal outside the panes: menu, modal
        // The compose footer never reaches the carets' height on its own, so
        // anything of it under a caret is its emoji/GIF/sticker panel.
        if (under.closest("#main footer")) return true;
        for (let el = under; el && el !== root; el = el.parentElement) {
            if (isFloatingLayer(el, root)) return true;
        }
        return false;
    }

    function updateCaretOcclusion() {
        ["whc-rail-toggle", "whc-chatlist-toggle"].forEach((id) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            // In a narrow window the rail button has its own place under the
            // avatars, clear of any popover.
            const occluded = !(id === "whc-rail-toggle" && fit && fit.railAuto) && isCaretOccluded(btn);
            if (btn.classList.contains("whc-occluded") !== occluded) {
                btn.classList.toggle("whc-occluded", occluded);
                log(id, occluded ? "occluded" : "visible");
            }
        });
    }

    // ============================================================
    // MOUSEMOVE — hover show/hide (only active after setup)
    // ============================================================
    function updateSidebarVisibility() {
        const sidebar = queryFirst(Selectors.sidebar, "sidebar");
        const inboxSwitcher = queryFirst(Selectors.header, "header");
        if (!sidebar || !inboxSwitcher) return;

        // Re-assert our class if WhatsApp re-rendered #side (cheap read; only
        // mutates on the rare re-render).
        if (!sidebar.classList.contains("whc-chatlist")) {
            sidebar.classList.add("whc-chatlist");
            renderChatListStyle();
        }
        // Keep the rail in its persisted state across re-renders.
        if (fit && fit.railHidden && inboxSwitcher.style.width !== "0px") {
            applyRailState();
        }

        // In caret mode the chat list is driven solely by its caret — skip all
        // hover-based show/hide. We still ran the cheap re-assert above so the
        // chat list / rail survive WhatsApp re-renders.
        if (USE_CHATLIST_CARET) return;

        const x = eventParent.clientX;
        const overSidebar =
            isMouseOver(sidebar) || isMouseOver(inboxSwitcher);

        let show;
        if (overSidebar || isResizing || x <= OPEN_BUFFER) {
            show = true;
        } else if (
            chatListVisible &&
            x <= sidebar.getBoundingClientRect().right + CLOSE_BUFFER
        ) {
            show = true;
        } else {
            show = false;
        }

        requestVisibility(show);
    }

    function onMouseMove(event) {
        eventParent = event;
        try {
            updateSidebarVisibility();
        } catch (err) {
            error("updateSidebarVisibility failed:", err);
        }
    }

    // ============================================================
    // STYLES
    // ============================================================
    // Looks for a narrow window and a thin list, switched by <html data-whc>.
    // Keyed to data-testid, role and id: WhatsApp's class names change.
    // ROWS, declared with the thin list's settings, are a chat, a contact who isn't
    // on WhatsApp, and a message found by a search.
    const CELL = '[data-testid="cell-frame-container"]';
    const THIN = 'html[data-whc~="thin"] .whc-chatlist';
    const NAMES = 'html[data-whc~="names"] .whc-chatlist';
    const BADGE = '[data-testid="icon-unread-count"]';
    // Drawn in a message's circle until its chat's picture is known.
    const BUBBLE = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path d="M15 16h18a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H22l-5 4v-4h-2a2 2 0 0 1-2-2V18a2 2 0 0 1 2-2z" fill="#8696a0"/></svg>')}")`;
    const REST = ':is([data-testid="cell-frame-secondary"], [data-testid="cell-frame-title"] > div)';
    // The badge is placed from the row's corner. WhatsApp makes one of the
    // lines in between its anchor now and then, which put it a line too low.
    const NO_ANCHOR = `position: static !important; transform: none !important; translate: none !important;
                    animation: none !important; will-change: auto !important; contain: none !important; filter: none !important;`;
    const NARROW_CSS = `
                /* WhatsApp's 748px floor is what made the page scroll sideways. */
                @media (max-width: 747.98px) {
                    div.two { min-width: 0 !important; }
                }
                /* One line each, cut with an ellipsis, never broken mid-word. */
                .whc-chatlist [data-testid="cell-frame-primary-detail"] span {
                    white-space: nowrap !important;
                }
                html[data-whc~="narrow"] #pane-side ~ [role="button"] span {
                    white-space: nowrap !important;
                    overflow: hidden !important;
                    text-overflow: ellipsis !important;
                }
                html[data-whc~="narrow"] #pane-side > button * {
                    white-space: nowrap !important;
                }
                /* New chat, Settings and the like open in this drawer: 45% of a
                   narrow window is too thin to use. */
                html[data-whc~="narrow"] [data-testid="drawer-left"] {
                    flex: 0 0 min(340px, 100%) !important;
                    width: min(340px, 100%) !important;
                    max-width: 100% !important;
                }

                /* ---- thin list: avatar, initials, unread badge ---- */
                ${THIN} > header [data-testid="drawer-title-body"],
                ${THIN} > header :has(> [data-testid="new-chat-prefetch-wrapper"]) > :not([data-testid="new-chat-prefetch-wrapper"]),
                ${THIN} #side > [data-testid="chat_list_filters_row"],
                ${THIN} #side > [data-testid="chat-butterbar"],
                ${THIN} #side > [role="status"],
                ${THIN} #pane-side ~ * {
                    display: none !important;
                }
                ${THIN} > header > header {
                    padding-inline: 0 !important;
                }
                ${THIN} > header > header > div {
                    justify-content: center !important;
                }
                ${THIN} [data-testid="chat-list-search-container"] {
                    padding-inline: 16px !important;
                }
                ${THIN} [data-testid="chat-list-search-container"] div:has(> div > input) {
                    position: relative !important;
                    width: 40px !important;
                    min-width: 0 !important;
                    padding-inline: 0 !important;
                    justify-content: center !important;
                }
                ${THIN} [data-testid="chat-list-search-container"] div:has(> div > input) > div {
                    margin: 0 !important;
                    flex-grow: 0 !important;
                }
                /* The box stays clickable; its text doesn't show. */
                ${THIN} [data-testid="chat-list-search-container"] input {
                    position: absolute !important;
                    inset: 0 !important;
                    width: 100% !important;
                    height: 100% !important;
                    opacity: 0 !important;
                    cursor: pointer !important;
                }
                ${THIN} #pane-side {
                    scrollbar-width: none !important;
                }
                ${THIN} #pane-side > button {
                    position: relative !important;
                    overflow: hidden !important;
                }
                ${THIN} #pane-side > button * {
                    position: static !important;
                    visibility: hidden !important;
                }
                ${THIN} #pane-side > button :is(svg, svg *) {
                    visibility: visible !important;
                }
                ${THIN} #pane-side > button svg {
                    position: absolute !important;
                    inset: 0 !important;
                    margin: auto !important;
                }
                ${THIN} ${ROWS} {
                    flex-direction: column !important;
                    align-items: center !important;
                    justify-content: center !important;
                    gap: 1px !important;
                    padding: 0 !important;
                    margin-inline: 4px !important;
                }
                ${THIN} ${ROWS} > div:first-child {
                    zoom: 0.83;
                }
                ${THIN} ${ROWS} > div:first-child > div {
                    padding: 0 !important;
                    height: auto !important;
                }
                ${THIN} ${ROWS} > div:nth-child(2) {
                    position: absolute !important;
                    inset: 0 !important;
                    padding: 0 !important;
                    visibility: hidden !important;
                    pointer-events: none !important;
                }
                /* WhatsApp sets visibility on some of the text itself. Nothing
                   in here may be the badge's own frame of reference, or it
                   lands beside its line of text instead of on the avatar. */
                ${THIN} ${ROWS} > div:nth-child(2) * {
                    visibility: hidden !important;
                    ${NO_ANCHOR}
                }
                ${THIN} ${ROWS}::after {
                    content: attr(data-whc-initials);
                    font-size: 12px;
                    line-height: 14px;
                    font-weight: 400;
                    color: var(--WDS-content-default);
                    white-space: nowrap;
                }
                ${THIN} ${ROWS} > div:nth-child(2) ${BADGE},
                ${THIN} ${ROWS} > div:nth-child(2) ${BADGE} * {
                    visibility: visible !important;
                }
                ${THIN} ${ROWS} > div:nth-child(2) ${BADGE} {
                    position: absolute !important;
                    top: 3px !important;
                    inset-inline-end: 4px !important;
                    box-shadow: 0 0 0 2px var(--WDS-surface-default, #fff);
                }

                /* ---- the same, for what a search finds ---- */
                /* Rows end in an empty column or an Invite button. */
                ${THIN} ${ROWS} > div:nth-child(n + 3),
                ${THIN} [data-testid="chatlist-e2e-message"] {
                    display: none !important;
                }
                ${THIN} ${MESSAGE} > div:first-child {
                    width: 48px !important;
                    height: 48px !important;
                    border-radius: 50% !important;
                    background: var(--whc-face, ${BUBBLE}) center / cover no-repeat rgba(134, 150, 160, 0.22) !important;
                }
                /* Section titles: a thin line between sections instead. */
                ${THIN} [data-testid^="list-item-"]:not(:has([role="gridcell"])) > * {
                    visibility: hidden !important;
                }
                ${THIN} [data-testid^="list-item-"]:not(:has([role="gridcell"])) > * * {
                    visibility: hidden !important;
                }
                ${THIN} [data-testid^="list-item-"]:not(:has([role="gridcell"])):not([style*="translateY(0px)"])::after {
                    content: "";
                    position: absolute;
                    inset: 50% 20px auto;
                    border-top: 1px solid rgba(134, 150, 160, 0.35);
                }
                /* The search icon and the ✕, side by side; both can be clicked. */
                ${THIN} [data-testid="chat-list-search-container"]:has(button) {
                    padding-inline: 8px !important;
                }
                ${THIN} [data-testid="chat-list-search-container"]:has(button) div:has(> div > input) {
                    width: 56px !important;
                    justify-content: space-evenly !important;
                }
                ${THIN} [data-testid="chat-list-search-container"] :is(button, div:has(> button), div:has(> div > button)) {
                    position: relative !important;
                    z-index: 1 !important;
                    width: 24px !important;
                    min-width: 0 !important;
                    padding: 0 !important;
                }
                ${THIN} [data-testid="chat-list-search-container"] button div {
                    padding: 0 !important;
                    width: auto !important;
                }

                /* ---- names only: too thin for the time and the preview ---- */
                ${NAMES} > header [data-testid="drawer-title-body"],
                ${NAMES} > header :has(> [data-testid="new-chat-prefetch-wrapper"]) > :not([data-testid="new-chat-prefetch-wrapper"]),
                ${NAMES} #side > [data-testid="chat_list_filters_row"],
                ${NAMES} #side > [data-testid="chat-butterbar"],
                ${NAMES} #side > [role="status"],
                ${NAMES} #pane-side ~ *,
                ${NAMES} ${ROWS} > div:nth-child(n + 3),
                ${NAMES} ${ROWS} [data-testid="cell-frame-primary-detail"] {
                    display: none !important;
                }
                ${NAMES} > header > header {
                    padding-inline: 12px !important;
                }
                ${NAMES} > header > header > div {
                    justify-content: flex-start !important;
                }
                ${NAMES} [data-testid="chat-list-search-container"] {
                    padding-inline: 12px !important;
                }
                ${NAMES} #pane-side > button * {
                    white-space: nowrap !important;
                }
                ${NAMES} ${CELL} {
                    padding-inline: 0 !important;
                    margin-inline: 4px !important;
                }
                ${NAMES} ${CELL} > div:nth-child(2) {
                    padding-inline-end: 12px !important;
                }
                /* The second line, and what sits beside a community's name,
                   leave only the unread badge, which goes on the avatar. */
                ${NAMES} ${CELL} ${REST} {
                    width: 0 !important;
                    height: 0 !important;
                    min-height: 0 !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    flex: none !important;
                    overflow: hidden !important;
                }
                ${NAMES} ${CELL} ${REST},
                ${NAMES} ${CELL} ${REST} * {
                    visibility: hidden !important;
                }
                ${NAMES} ${CELL} > div:nth-child(2):has(${BADGE}),
                ${NAMES} ${CELL} > div:nth-child(2) :has(${BADGE}) {
                    ${NO_ANCHOR}
                }
                ${NAMES} ${CELL} > div:nth-child(2) ${BADGE}${BADGE},
                ${NAMES} ${CELL} > div:nth-child(2) ${BADGE}${BADGE} * {
                    visibility: visible !important;
                }
                ${NAMES} ${CELL} > div:nth-child(2) ${BADGE}${BADGE} {
                    position: absolute !important;
                    top: 8px !important;
                    inset-inline-start: 44px !important;
                    box-shadow: 0 0 0 2px var(--WDS-surface-default, #fff);
                }
                /* The pulled-out list lies over the chat. */
                html[data-whc~="over"] .whc-chatlist {
                    box-shadow: 0 0 12px rgba(0, 0, 0, 0.25) !important;
                }

                /* ---- the rail's button, once the window has hidden the rail ---- */
                html[data-whc~="rail-auto"] #whc-rail-toggle {
                    top: auto;
                    bottom: 10px;
                    transform: translateX(20px);
                    width: 32px;
                    height: 32px;
                    line-height: 32px;
                    border-radius: 16px;
                }
                html[data-whc~="rail-auto"] .whc-chatlist #side {
                    padding-bottom: 52px !important;
                    box-sizing: border-box !important;
                }

                /* ---- a chat pane thinner than an album or a PDF card ---- */
                html[data-whc~="tight"] #main div:has(> [data-testid="msg-container"]) {
                    padding-inline: 14px !important;
                }
                html[data-whc~="tight"] #main [data-testid="msg-container"] {
                    max-width: 100% !important;
                }
                html[data-whc~="tight"] #main [data-testid="msg-container"] :is(img, video, [style*="width"]) {
                    max-width: 100% !important;
                }
                html[data-whc~="tight"] #main [data-testid="conversation-header"] > div:last-child > div,
                html[data-whc~="tight"] #main [data-testid="conversation-header"] > div:last-child > div > div {
                    column-gap: 0 !important;
                    margin-inline-start: 0 !important;
                }
    `;

    function injectStyles() {
        if (!document.getElementById("whc-static-style")) {
            const staticStyle = document.createElement("style");
            staticStyle.id = "whc-static-style";
            staticStyle.textContent = `
                #whc-rail-toggle,
                #whc-chatlist-toggle {
                    position: fixed;
                    transform: translateY(-50%);
                    left: 0;
                    z-index: 100000;
                    width: 24px;
                    height: 56px;
                    padding: 0;
                    border: none;
                    border-radius: 0 12px 12px 0;
                    background: rgba(0, 0, 0, 0.35);
                    color: #fff;
                    font-size: 18px;
                    line-height: 56px;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    opacity: 0.5;
                    /* No 'left' transition: position is driven per-frame by
                       requestAnimationFrame so the carets stay glued to the
                       moving panel edges. */
                    transition: background .2s ease, opacity .2s ease;
                }
                /* Stack the two carets vertically so they never overlap when
                   the chat list is hidden and both sit at the rail's edge. */
                #whc-rail-toggle { top: calc(50% - 32px); }
                #whc-chatlist-toggle { top: calc(50% + 32px); }
                /* The chat-list caret stacks a small chat-bubble glyph above
                   its arrow so it's obvious which caret controls the chat
                   list. The arrow itself is the button's textContent (updated
                   by refreshCaretIcons); the bubble is a generated ::before
                   flex item sitting above it. */
                #whc-chatlist-toggle {
                    flex-direction: column;
                    /* Center the bubble+arrow stack as a group so the midpoint
                       between them lands at the button's center. */
                    justify-content: center;
                    align-items: center;
                    gap: 8px;
                    line-height: 1;
                }
                #whc-chatlist-toggle::before {
                    content: "\\1F4AC";
                    font-size: 11px;
                    line-height: 1;
                }
                /* Under a WhatsApp popover: hide and let clicks through. */
                #whc-rail-toggle.whc-occluded,
                #whc-chatlist-toggle.whc-occluded {
                    opacity: 0 !important;
                    pointer-events: none;
                }
                #whc-rail-toggle:hover,
                #whc-chatlist-toggle:hover {
                    background: rgba(0, 0, 0, 0.65);
                    opacity: 1;
                }
                /* The divider: a 10px grip that shows as a hairline, and as a
                   3px bar under the pointer. */
                #resize-handle::after {
                    content: "";
                    position: absolute;
                    inset-block: 0;
                    inset-inline-end: 0;
                    width: 1px;
                    background: rgba(134, 150, 160, 0.3);
                }
                html[data-whc~="thin"] #resize-handle {
                    width: 12px !important;
                }
                #resize-handle:hover::after,
                html[data-whc~="dragging"] #resize-handle::after {
                    width: 3px;
                    background: rgba(134, 150, 160, 0.8);
                }
                html[data-whc~="dragging"] * {
                    cursor: ew-resize !important;
                }
                /* Conversation compose: keep typed text the theme default
                   (white in dark mode). Scoped to #main footer so the chat
                   list search box keeps its own placeholder styling. */
                #main div[data-lexical-editor="true"],
                #main footer div[contenteditable="true"][role="textbox"] {
                    color: var(--WDS-content-default) !important;
                    caret-color: var(--WDS-content-default) !important;
                }
                #main span[data-lexical-text="true"] {
                    color: inherit !important;
                }
                ${NARROW_CSS}
            `;
            document.head.appendChild(staticStyle);
        }
        if (!dynamicStyleEl) {
            dynamicStyleEl = document.createElement("style");
            dynamicStyleEl.id = "whc-dynamic-style";
            document.head.appendChild(dynamicStyleEl);
        }
    }

    // ============================================================
    // SETUP — runs ONCE, only after WhatsApp has loaded and settled
    // ============================================================
    function setup() {
        if (hasInitialized) return;
        const sidebar = queryFirst(Selectors.sidebar, "sidebar");
        if (!sidebar) {
            // pane-side existed but #side isn't resolvable yet; try shortly.
            setTimeout(setup, 500);
            return;
        }
        hasInitialized = true;
        log("Setting up — WhatsApp is loaded & settled.");

        injectStyles();
        // Tag the chat list element; all sizing is driven via this class in the
        // dynamic stylesheet (single attribute mutation, done once).
        sidebar.classList.add("whc-chatlist");

        // In caret mode, restore the persisted chat list state (default shown).
        // In hover mode, start hidden and let the pointer reveal it.
        chatListVisible = USE_CHATLIST_CARET ? !chatListCollapsed : false;
        renderChatListStyle();

        createResizeHandle();
        createCaretButton();
        if (USE_CHATLIST_CARET) {
            createChatListCaret();
        }
        applyRailState();
        refreshCaretIcons();
        positionCarets();
        // applyRailState() may kick off a collapse animation (when the rail
        // starts collapsed on load), so the panel edges keep moving for a beat
        // after this point. A single positionCarets() above would measure the
        // pre-animation (open-rail) edge and leave the carets floating. Track
        // the edges across the animation so they settle flush against it.
        animateCarets(420);

        // The mousemove listener is always attached: in hover mode it drives
        // show/hide; in caret mode it only re-asserts our state across WhatsApp
        // re-renders (it returns early before any hover logic).
        document.addEventListener("mousemove", onMouseMove);
        window.addEventListener("resize", onWindowResize);
        document.addEventListener("click", onClickAway, true);
        document.addEventListener("focusin", onSearchFocus);
        document.addEventListener("focusout", onSearchFocus);
        document.addEventListener("input", (e) => {
            if (e.target.closest && e.target.closest(SEARCH_BOX) && e.target.value) setSearching(true);
        });
        setInterval(() => {
            try {
                updateCaretOcclusion();
            } catch (err) {
                error("updateCaretOcclusion failed:", err);
            }
        }, OCCLUSION_INTERVAL);
        log("Setup complete.");
    }

    // ============================================================
    // READINESS GATE — wait for full load + a quiet DOM before doing anything
    // ============================================================
    function whenReady(cb) {
        let settleTimer = null;
        let paneSeenAt = 0;
        let done = false;

        const finish = (reason) => {
            if (done) return;
            done = true;
            if (settleTimer) clearTimeout(settleTimer);
            observer.disconnect();
            log("Ready (", reason, ") — initializing.");
            cb();
        };

        const check = () => {
            // The chat list pane only exists once WhatsApp is past its initial
            // load/sync (and the user is logged in). Until then, do nothing.
            if (!document.getElementById("pane-side")) return;
            if (!paneSeenAt) paneSeenAt = Date.now();
            if (Date.now() - paneSeenAt >= MAX_WAIT_MS) {
                finish("max-wait");
                return;
            }
            if (settleTimer) clearTimeout(settleTimer);
            settleTimer = setTimeout(() => finish("settled"), SETTLE_MS);
        };

        const observer = new MutationObserver(check);
        observer.observe(document.body, { childList: true, subtree: true });
        check();
    }

    // ============================================================
    // BOOT
    // ============================================================
    function init() {
        log("=== INIT START ===");
        whenReady(setup);
        log("Waiting for WhatsApp to finish loading…");
    }

    function safeInit() {
        try {
            init();
        } catch (err) {
            error("init failed:", err);
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", safeInit);
    } else {
        safeInit();
    }
})();
