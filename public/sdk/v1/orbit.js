// orbit experience web SDK v1: the single script any web app adds to send
// consented events, stitch user identities, and render live in-app nudges.
//
// Served at /sdk/v1/orbit.js (and /orbit.js).
//
// Add with the async loader:
//   <script>
//     !function(w,d,u,c){var o=w.Orbit=w.Orbit||{q:[],config:c};
//     ["track","identify","consent","pageView","decide","refreshPlacements","showConsentBanner","debug"]
//     .forEach(function(m){o[m]=o[m]||function(){var a=arguments;return new Promise(function(r){o.q.push([m,a,r])})}});
//     var s=d.createElement("script");s.async=1;s.src=u;d.head.appendChild(s)
//     }(window,document,"https://YOUR-ORBIT-EXP/sdk/v1/orbit.js",{key:"YOUR_WRITE_KEY",privacyUrl:"/privacy"});
//   </script>

(function () {
  "use strict";
  const VERSION = "1.0.0";

  if (window.Orbit && window.Orbit.version) return;
  const stub = window.Orbit && Array.isArray(window.Orbit.q) ? window.Orbit : null;

  const QUEUE_KEY = "orbit_exp_queue";
  const VISITOR_KEY = "orbit_exp_visitor_id";
  const CONSENT_KEY = "orbit_exp_consent";
  const DEBUG_KEY = "orbit_exp_debug";
  const FIRST_RETRY_MS = 1000;
  const MAX_RETRY_MS = 30000;
  const GATHER_MS = 250;
  const MAX_BATCH_BYTES = 56 * 1024;
  const MAX_BATCH_EVENTS = 50;
  const MAX_QUEUE = 500;

  const script = document.currentScript;
  const stubConfig = (stub && stub.config) || {};
  const option = (name, fallback) => (script && script.dataset[name]) || stubConfig[name] || fallback;
  const scriptOrigin = script && script.src ? new URL(script.src).origin : location.origin;
  const config = window.ORBIT_CONFIG || {};
  const endpoint = config.endpoint || `${scriptOrigin}/collect`;
  const batchEndpoint = config.batchEndpoint || `${endpoint}/batch`;
  const decideEndpoint = config.decideEndpoint || `${scriptOrigin}/api/decide`;
  const consentMode = option("consent", option("consentBanner", "on") === "off" ? "external" : "banner");
  const autoPageViews = option("autoPageviews", "on") !== "off";
  const watchRoutes = option("spa", "on") !== "off";
  const privacyUrl = option("privacyUrl", "");
  const writeKey = option("key", config.writeKey || "");

  const memory = {};
  function readStorage(key) {
    try { return window.localStorage.getItem(key); } catch { return memory[key] ?? null; }
  }
  function writeStorage(key, value) {
    try { window.localStorage.setItem(key, value); } catch { memory[key] = value; }
  }
  function removeStorage(key) {
    try { window.localStorage.removeItem(key); } catch { delete memory[key]; }
  }

  function announce(name, detail) {
    window.dispatchEvent(new CustomEvent(`orbit:${name}`, { detail }));
  }

  let debugOn = option("debug", "off") === "on" || /[?&]orbit_debug=1(&|$)/.test(location.search);
  try { debugOn = debugOn || window.sessionStorage.getItem(DEBUG_KEY) === "1"; } catch { /* blocked */ }
  function log(level, message, extra) {
    if (!debugOn) return;
    const args = [`%corbit%c ${message}`, "background:#01044B;color:#FFFFFF;font-weight:700;padding:1px 6px;border-radius:4px", "font-weight:600"];
    if (extra !== undefined) args.push(extra);
    console[level](...args);
  }
  function debug(on) {
    debugOn = Boolean(on);
    try {
      if (debugOn) window.sessionStorage.setItem(DEBUG_KEY, "1");
      else window.sessionStorage.removeItem(DEBUG_KEY);
    } catch { /* blocked */ }
    if (debugOn) log("info", `debug on · SDK ${VERSION} · consent ${consentState() || "not asked"} · key ${writeKey ? writeKey.slice(0, 12) + "…" : "MISSING"} · sends to ${batchEndpoint}`);
    return debugOn;
  }

  function consentState() {
    if (navigator.globalPrivacyControl === true) return "denied";
    const stored = readStorage(CONSENT_KEY);
    return stored === "granted" || stored === "denied" ? stored : null;
  }
  const allowed = () => consentState() === "granted";

  function setConsent(granted) {
    if (navigator.globalPrivacyControl === true && granted) {
      log("warn", "consent not recorded: this browser sends Global Privacy Control");
      return;
    }
    writeStorage(CONSENT_KEY, granted ? "granted" : "denied");
    if (!granted) {
      removeStorage(VISITOR_KEY);
      removeStorage(QUEUE_KEY);
    }
    log("info", `consent ${granted ? "granted" : "denied"}`);
    removeBanner();
    announce("consent", { granted });
    if (granted) {
      autoPageView();
      refreshPlacements();
      flush();
    }
  }

  function getVisitorId() {
    let id = readStorage(VISITOR_KEY);
    if (!id) {
      id = crypto.randomUUID();
      writeStorage(VISITOR_KEY, id);
    }
    return id;
  }

  function loadQueue() {
    try { return JSON.parse(readStorage(QUEUE_KEY) || "[]"); } catch { return []; }
  }
  function saveQueue(queue) {
    writeStorage(QUEUE_KEY, JSON.stringify(queue.slice(-MAX_QUEUE)));
  }
  function removeFromQueue(eventIds) {
    const gone = new Set(eventIds);
    if (gone.size) saveQueue(loadQueue().filter((event) => !gone.has(event.eventId)));
  }

  function nextBatch() {
    const batch = [];
    let bytes = 100;
    for (const event of loadQueue()) {
      const size = JSON.stringify(event).length + 1;
      if (batch.length && (bytes + size > MAX_BATCH_BYTES || batch.length >= MAX_BATCH_EVENTS)) break;
      batch.push(event);
      bytes += size;
    }
    return batch;
  }

  const batchUrl = () => `${batchEndpoint}?k=${encodeURIComponent(writeKey)}`;
  const batchBody = (events) => JSON.stringify({ sentAt: new Date().toISOString(), sdk: `web/${VERSION}`, events });

  async function sendBatch(events) {
    const body = batchBody(events);
    try {
      const response = await fetch(batchUrl(), {
        method: "POST", headers: { "Content-Type": "text/plain" }, body, credentials: "omit",
        keepalive: body.length < 60000,
      });
      return { status: response.status, answer: await response.json().catch(() => null) };
    } catch {
      return { status: 0, answer: null };
    }
  }

  let flushing = false;
  let retryDelay = FIRST_RETRY_MS;
  let retryTimer = null;
  let gatherTimer = null;

  function scheduleRetry(events) {
    clearTimeout(retryTimer);
    log("warn", `no answer or server busy; trying ${events.length} event(s) again in ${retryDelay / 1000} s`);
    for (const event of events) announce("retrying", { eventId: event.eventId, type: event.type, inMs: retryDelay });
    retryTimer = setTimeout(() => { retryTimer = null; flush(); }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
  }

  function scheduleFlush() {
    if (gatherTimer || retryTimer) return;
    gatherTimer = setTimeout(() => { gatherTimer = null; flush(); }, GATHER_MS);
  }

  async function flush() {
    if (flushing || !allowed()) return;
    flushing = true;
    try {
      for (;;) {
        const batch = nextBatch();
        if (!batch.length) return;
        const { status, answer } = await sendBatch(batch);
        const results = answer && Array.isArray(answer.results) ? answer.results : null;
        if (status === 200 && results) {
          const done = [];
          const again = [];
          batch.forEach((event, i) => {
            const result = results[i] || { status: 500 };
            if (result.status === 201 || result.status === 200) {
              done.push(event.eventId);
              announce("delivered", { eventId: event.eventId, type: event.type, payload: event.payload, duplicate: result.status === 200 });
            } else if (result.status >= 400 && result.status < 500) {
              done.push(event.eventId);
              log("warn", `refused ${event.type}: ${result.code} ${result.message}`, event.payload);
              announce("rejected", { eventId: event.eventId, type: event.type, status: result.status, code: result.code, message: result.message });
            } else {
              again.push(event);
            }
          });
          removeFromQueue(done);
          log("info", `sent ${batch.length} event(s): ${answer.stored} stored, ${answer.duplicates} already had, ${answer.refused} refused`);
          if (again.length) return scheduleRetry(again);
          retryDelay = FIRST_RETRY_MS;
        } else if (status >= 400 && status < 500 && status !== 429) {
          removeFromQueue(batch.map((event) => event.eventId));
          const error = (answer && answer.error) || {};
          log("error", `batch refused (${status}) ${error.code || ""}: ${error.message || ""}${writeKey ? "" : " · this page has no write key"}`);
          for (const event of batch) announce("rejected", { eventId: event.eventId, type: event.type, status, code: error.code, message: error.message });
        } else {
          return scheduleRetry(batch);
        }
      }
    } finally {
      flushing = false;
    }
  }

  function sendBeaconNow() {
    if (!allowed() || !navigator.sendBeacon) return;
    const batch = nextBatch();
    if (!batch.length) return;
    const ok = navigator.sendBeacon(batchUrl(), new Blob([batchBody(batch)], { type: "text/plain" }));
    log("info", `page hidden: handed ${batch.length} event(s) to sendBeacon (${ok ? "accepted" : "refused"})`);
  }

  function track(type, payload) {
    if (!allowed()) {
      log("info", `not sent (${consentState() || "no consent yet"}): ${type}`);
      return null;
    }
    const event = { eventId: crypto.randomUUID(), visitorId: getVisitorId(), type, timestamp: new Date().toISOString(), payload: payload || {} };
    const queue = loadQueue();
    queue.push(event);
    saveQueue(queue);
    log("info", `queued ${type}`, event.payload);
    scheduleFlush();
    return event.eventId;
  }

  function cleanUrl(href) {
    try {
      const url = new URL(href, location.href);
      return url.origin + url.pathname;
    } catch {
      return "";
    }
  }

  const UTM_KEYS = { utm_source: "utmSource", utm_medium: "utmMedium", utm_campaign: "utmCampaign", utm_content: "utmContent", utm_term: "utmTerm" };
  function campaignTags() {
    const tags = {};
    const params = new URLSearchParams(location.search);
    for (const [param, field] of Object.entries(UTM_KEYS)) {
      const value = (params.get(param) || "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 100);
      if (value) tags[field] = value;
    }
    return tags;
  }

  function pageView(referrerOverride) {
    const payload = { url: cleanUrl(location.href), ...campaignTags() };
    if (document.title) payload.title = document.title.slice(0, 300);
    const referrer = typeof referrerOverride === "string" ? referrerOverride : cleanUrl(document.referrer);
    if (referrer) payload.referrer = referrer;
    return track("page.viewed", payload);
  }

  let lastAutoUrl = null;
  function autoPageView() {
    if (!autoPageViews || !allowed()) return;
    const url = cleanUrl(location.href);
    if (url === lastAutoUrl) return;
    const referrer = lastAutoUrl;
    lastAutoUrl = url;
    pageView(referrer === null ? undefined : referrer);
  }

  function routeChanged() {
    if (cleanUrl(location.href) === lastAutoUrl) return;
    log("info", `route changed to ${location.pathname}`);
    autoPageView();
    refreshPlacements();
  }

  if (watchRoutes) {
    for (const name of ["pushState", "replaceState"]) {
      const original = history[name];
      history[name] = function (...args) {
        const result = original.apply(this, args);
        setTimeout(routeChanged, 50);
        return result;
      };
    }
    window.addEventListener("popstate", () => setTimeout(routeChanged, 50));
  }

  function identify(customerId) {
    return track("user.identified", { customerId: String(customerId) });
  }

  async function decide(placement, timeoutMs) {
    if (!allowed()) return null;
    const query = new URLSearchParams({ visitorId: getVisitorId(), placement });
    if (writeKey) query.set("k", writeKey);
    try {
      const response = await fetch(`${decideEndpoint}?${query}`, { signal: AbortSignal.timeout(timeoutMs || 1000), credentials: "omit" });
      const decision = response.ok ? await response.json() : null;
      log("info", `decide ${placement}: ${decision && decision.offer ? decision.offer.name || decision.offer.id : "no nudge"}`, decision && decision.reason);
      return decision;
    } catch {
      log("warn", `decide ${placement}: no answer within ${timeoutMs || 1000} ms; defaults stay`);
      return null;
    }
  }

  let banner = null;
  function removeBanner() {
    if (banner) banner.remove();
    banner = null;
  }

  function drawBanner() {
    banner = document.createElement("div");
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", "Privacy and experience choice");
    Object.assign(banner.style, {
      position: "fixed", left: "1rem", right: "1rem", bottom: "1rem", zIndex: "2147483647",
      maxWidth: "40rem", margin: "0 auto", padding: "1rem 1.2rem", borderRadius: "16px",
      background: "#01044B", color: "#FFFFFF", font: "0.92rem/1.45 Inter, system-ui, sans-serif",
      boxShadow: "0 16px 36px rgba(1,4,75,.28)", display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center",
      border: "1px solid rgba(255,255,255,0.14)",
    });
    const text = document.createElement("p");
    Object.assign(text.style, { margin: "0", flex: "1 1 16rem", color: "#E2E4EC" });
    text.textContent = "Allow anonymous usage telemetry so orbit can measure friction and show helpful nudges? No names, emails or amounts are sent.";
    if (/^(https?:\/\/|\/)/.test(privacyUrl)) {
      const link = document.createElement("a");
      link.href = privacyUrl;
      link.textContent = "Privacy notice";
      Object.assign(link.style, { color: "#B9BDF0", marginLeft: "0.35rem", textDecoration: "underline" });
      text.append(" ", link);
    }
    const button = (label, primary, granted) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      Object.assign(b.style, {
        padding: "0.55rem 0.95rem", borderRadius: "10px", cursor: "pointer", font: "600 0.875rem Inter, system-ui, sans-serif",
        border: primary ? "none" : "1px solid #464653", background: primary ? "#FFFFFF" : "transparent", color: primary ? "#01044B" : "#FFFFFF",
      });
      b.addEventListener("click", () => setConsent(granted));
      return b;
    };
    banner.append(text, button("Decline", false, false), button("Allow", true, true));
    document.body.append(banner);
  }

  function showConsentBanner() {
    if (!banner) drawBanner();
  }

  const shownNudges = new WeakMap();

  function fillPlacement(element, decision) {
    const offer = decision && decision.offer;
    const placement = element.dataset.orbitPlacement;
    const isPreview = Boolean(decision && decision.preview);
    if (!isPreview && element.querySelector("[data-orbit-preview-badge]")) return;
    if (offer && (isPreview || shownNudges.get(element) !== offer.id)) {
      const set = (selector, text) => {
        const node = element.querySelector(selector);
        if (node && text) node.textContent = text;
      };
      set("[data-orbit-headline]", offer.headline);
      set("[data-orbit-body]", offer.body);
      const cta = element.querySelector("[data-orbit-cta]");
      if (cta) {
        cta.textContent = offer.ctaLabel;
        if (/^(\/|#|https:)/.test(offer.ctaTarget)) cta.setAttribute("href", offer.ctaTarget);
        cta.title = decision.reason || "";
      }
      if (isPreview) {
        markPreview(element);
      } else {
        shownNudges.set(element, offer.id);
        element.dataset.orbitNudgeId = offer.id;
        track("nudge.displayed", { nudgeId: offer.id, placement });
      }
    }
    element.classList.remove("orbit-deciding");
  }

  function markPreview(element) {
    if (element.querySelector("[data-orbit-preview-badge]")) return;
    const badge = document.createElement("span");
    badge.setAttribute("data-orbit-preview-badge", "");
    badge.textContent = "Preview";
    Object.assign(badge.style, {
      position: "absolute", top: "-0.7rem", right: "0.75rem", padding: "0.15rem 0.55rem", borderRadius: "999px",
      background: "#171C8F", color: "#FFFFFF", font: "700 0.7rem/1.4 Inter, system-ui, sans-serif", letterSpacing: "0.04em",
    });
    if (getComputedStyle(element).position === "static") element.style.position = "relative";
    element.append(badge);
    element.style.outline = "2px dashed #171C8F";
    element.style.outlineOffset = "3px";
  }

  function previewOfferId() {
    const match = /(?:^#|&)orbit-preview=([0-9a-f-]{36})(?:&|$)/i.exec(location.hash);
    return match ? match[1].toLowerCase() : null;
  }

  async function showPreview(offerId) {
    let filled = 0;
    await Promise.all(placements().map(async (element) => {
      const query = new URLSearchParams({ placement: element.dataset.orbitPlacement, preview: offerId });
      if (writeKey) query.set("k", writeKey);
      try {
        const response = await fetch(`${decideEndpoint}?${query}`, { signal: AbortSignal.timeout(3000), credentials: "omit" });
        const decision = response.ok ? await response.json() : null;
        if (decision && decision.offer) {
          fillPlacement(element, decision);
          filled += 1;
        }
      } catch { /* ignore */ }
    }));
    if (filled === 0) console.warn("orbit preview: no spot on this page shows that nudge");
  }

  function placements() {
    return [...document.querySelectorAll("[data-orbit-placement]")];
  }

  async function refreshPlacements() {
    await Promise.all(placements().map(async (element) => {
      fillPlacement(element, await decide(element.dataset.orbitPlacement, 1000));
    }));
  }

  document.addEventListener("click", (event) => {
    const cta = event.target instanceof Element ? event.target.closest("[data-orbit-cta]") : null;
    const element = cta && cta.closest("[data-orbit-placement]");
    if (element && element.dataset.orbitNudgeId) {
      track("nudge.clicked", { nudgeId: element.dataset.orbitNudgeId, placement: element.dataset.orbitPlacement });
    }
  });

  const api = {
    version: VERSION, consent: setConsent, consentState, showConsentBanner, track, send: track, identify,
    pageView: () => pageView(), decide, refreshPlacements, flush, debug,
  };
  window.Orbit = api;

  window.addEventListener("online", () => { clearTimeout(retryTimer); retryTimer = null; flush(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") sendBeaconNow(); });
  window.addEventListener("pagehide", sendBeaconNow);

  if (debugOn) debug(true);
  if (!writeKey) console.warn("orbit experience: no write key on this page (data-key), so events will be refused");

  function replayQueuedCalls() {
    if (!stub) return;
    for (const [method, args, resolve] of stub.q) {
      const fn = api[method];
      const result = typeof fn === "function" ? fn(...args) : undefined;
      if (typeof resolve === "function") resolve(result);
    }
    log("info", `replayed ${stub.q.length} call(s) made before the SDK loaded`);
  }

  const start = () => {
    replayQueuedCalls();
    const preview = previewOfferId();
    if (preview) showPreview(preview);
    const state = consentState();
    if (state === "granted") {
      flush();
      autoPageView();
      refreshPlacements();
    } else {
      for (const element of placements()) element.classList.remove("orbit-deciding");
      removeStorage(VISITOR_KEY);
      removeStorage(QUEUE_KEY);
      if (state === null && consentMode !== "external") drawBanner();
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
