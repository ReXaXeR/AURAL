(() => {
  const mediaSelector = "audio, video";
  const media = new Map();
  const documentId = Math.random().toString(36).slice(2);
  let nextId = 0;
  let order = 0;
  let selected = null;
  let tick = null;
  let hidden = false;

  function send(state, event) {
    const message = { type: "lyrics-cli:media", documentId, state, event };
    try {
      if (typeof browser !== "undefined") {
        browser.runtime.sendMessage(message).catch(() => {});
      } else {
        chrome.runtime.sendMessage(message, () => { void chrome.runtime.lastError; });
      }
    } catch {
      // The extension can be reloaded while this document is still open.
    }
  }

  function observe(element) {
    if (!media.has(element)) {
      media.set(element, {
        id: ++nextId,
        played: element.paused ? 0 : ++order,
        waiting: false,
      });
    }
    return media.get(element);
  }

  function bestMedia() {
    let best = null;
    let bestRank = 0;
    let recent = 0;
    for (const [element, state] of media) {
      if (!element.isConnected || element.ended || element.readyState === 0) continue;
      const audible = !element.muted && element.volume > 0;
      const longEnough = Number.isFinite(element.duration) && element.duration > 5;
      const rank = element.paused ? (state.played ? 1 : 0) : (audible && longEnough ? 3 : 2);
      if (rank > bestRank || (rank > 0 && rank === bestRank && state.played > recent)) {
        best = element;
        bestRank = rank;
        recent = state.played;
      }
    }
    return best;
  }

  const field = (value) => (value ?? "").trim().slice(0, 512);

  function report(event, target = selected, force = false) {
    if (hidden) return;
    const previous = selected;
    selected = bestMedia();
    const running = selected && !selected.paused;
    if (running && tick === null) {
      tick = setInterval(() => report("tick"), 400);
    } else if (!running && tick !== null) {
      clearInterval(tick);
      tick = null;
    }
    if (!force && previous === selected && target !== selected) return;
    if (!selected) {
      if (previous) send(null, event);
      return;
    }
    const { id, waiting } = media.get(selected);
    const metadata = navigator.mediaSession?.metadata;
    send({
      mediaId: id,
      tabUrl: location.href.slice(0, 2048),
      playing: Boolean(running && !selected.seeking && !waiting),
      paused: selected.paused,
      ended: selected.ended,
      positionMs: Math.round(selected.currentTime * 1000),
      durationMs: Number.isFinite(selected.duration) ? Math.round(selected.duration * 1000) : 0,
      playbackRate: selected.playbackRate,
      title: field(metadata?.title) || field(document.title),
      artist: field(metadata?.artist),
      album: field(metadata?.album),
      sentAtMs: Date.now(),
    }, event === "seeked" && target !== selected ? "selection" : event);
  }

  function onMediaEvent({ type, target }) {
    if (!(target instanceof HTMLMediaElement) || !target.isConnected) return;
    const state = observe(target);
    if (type === "play" || (type === "playing" && !state.played)) state.played = ++order;
    if (type === "waiting") state.waiting = true;
    if (type === "playing" || type === "pause" || type === "emptied") state.waiting = false;
    if (type === "emptied" || type === "ended") state.played = 0;
    report(type, target);
  }

  for (const event of [
    "play", "playing", "pause", "seeking", "seeked", "waiting", "ratechange",
    "loadedmetadata", "durationchange", "ended", "emptied", "volumechange",
  ]) {
    document.addEventListener(event, onMediaEvent, true);
  }

  function discover(node) {
    if (node instanceof HTMLMediaElement) observe(node);
    node.querySelectorAll?.(mediaSelector).forEach(observe);
  }

  const observer = new MutationObserver((mutations) => {
    const previousSize = media.size;
    let removed = false;
    let titleChanged = false;
    for (const mutation of mutations) {
      mutation.addedNodes.forEach(discover);
      removed ||= mutation.removedNodes.length > 0;
      titleChanged ||= mutation.target.parentElement?.closest("title") != null
        || mutation.target.nodeName === "TITLE";
    }
    const added = media.size > previousSize;
    if (removed) {
      for (const element of media.keys()) {
        if (!element.isConnected) media.delete(element);
      }
    }
    if (titleChanged || added || (selected && !selected.isConnected)) {
      report("document");
    }
  });
  observer.observe(document, { childList: true, subtree: true, characterData: true });
  discover(document);
  report("document");

  window.addEventListener("pagehide", () => {
    hidden = true;
    clearInterval(tick);
    tick = null;
    if (selected) send(null, "pagehide");
  });
  window.addEventListener("pageshow", () => {
    hidden = false;
    report("pageshow", selected, true);
  });
})();
