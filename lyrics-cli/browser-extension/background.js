const api = typeof browser === "undefined" ? chrome : browser;
const endpoint = "http://127.0.0.1:47621/bridge/state";
const frames = new Map();
const instanceId = Math.random().toString(36).slice(2);
let browserName = "";
let selected = null;
let pending = null;
let sending = false;
let lastTick = 0;
let selectedState = null;

if (typeof api.runtime.getBrowserInfo === "function") {
  api.runtime.getBrowserInfo().then(({ name }) => { browserName = name; }).catch(() => {});
}

function choose(now) {
  let best = null;
  for (const [key, state] of frames) {
    if (now - state.sentAtMs >= (state.paused ? 30_000 : 4_000)) {
      frames.delete(key);
      continue;
    }
    if (!best || (best.paused && !state.paused)
        || (best.paused === state.paused && state.sentAtMs >= best.sentAtMs)) {
      best = state;
    }
  }
  return best;
}

async function post() {
  sending = true;
  while (pending) {
    const state = pending;
    pending = null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 650);
    try {
      await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state),
        signal: controller.signal,
        credentials: "omit",
      });
    } catch {
      // The desktop app may be closed.
    } finally {
      clearTimeout(timeout);
    }
  }
  sending = false;
}

function forward(source, event) {
  const now = Date.now();
  const best = choose(now);
  const changed = selected !== (best?.sourceId ?? null);
  if (!changed && (!best || best !== source)) return;
  if (!changed && event === "tick" && now - lastTick < 350) return;
  selected = best?.sourceId ?? null;
  lastTick = now;
  const previous = selectedState;
  selectedState = best;
  pending = best
    ? { ...best, seeked: (best === source && event === "seeked")
        || (pending?.sourceId === selected && pending.seeked === true) }
    : { ...previous, ended: true, playing: false, paused: true, sentAtMs: now };
  if (!sending) void post();
}

api.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "lyrics-cli:media" || sender.tab?.id == null) return;
  const key = sender.tab.id + ":" + (sender.frameId ?? 0);
  const previous = frames.get(key);
  if (!message.state) {
    if (previous?.documentId !== message.documentId) return;
    frames.delete(key);
    forward(null, message.event);
    return;
  }
  const { mediaId, ended, ...state } = message.state;
  const source = {
    ...state,
    tabUrl: (sender.tab.url || state.tabUrl).slice(0, 2048),
    ended,
    documentId: message.documentId,
    sourceId: instanceId + ":" + key + ":" + message.documentId + ":" + mediaId,
    browserName,
  };
  if (ended) frames.delete(key);
  else frames.set(key, source);
  forward(source, message.event);
});

api.tabs.onRemoved.addListener((tabId) => {
  for (const key of frames.keys()) {
    if (key.startsWith(tabId + ":")) frames.delete(key);
  }
  forward(null, "tab-closed");
});
setInterval(() => forward(null, "expiry"), 1000);
