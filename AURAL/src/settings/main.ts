import { invoke } from "@tauri-apps/api/core";
import { getElement, settingsAction, subscribeSettings, testLrclib } from "../shared/ipc";
import type { LyricsCandidate, MatchSummary, MediaRow, SettingsAction, SettingsSnapshot } from "../shared/protocol";
import markup from "./index.html?raw";

document.body.innerHTML = markup;

const button = (id: string) => getElement<HTMLButtonElement>(id);
const input = (id: string) => getElement<HTMLInputElement>(id);
const toggle = button("toggle");
const overlayPill = getElement("overlay-pill");
const source = getElement<HTMLSelectElement>("source");
const track = getElement("track");
const cover = getElement("cover-color");
const position = getElement("position");
const media = getElement("media");
const browserBridge = getElement("browser-bridge");
const fallbackTimer = getElement("fallback-timer");
const restartTimer = button("restart-timer");
const seekBack = button("seek-back");
const seekForward = button("seek-forward");
const shift = getElement("shift");
const shiftBack = button("shift-back");
const shiftReset = button("shift-reset");
const shiftForward = button("shift-forward");
const lyricsStatus = getElement("lyrics-status");
const attach = button("attach");
const detach = button("detach");
const retry = button("retry");
const query = input("query");
const search = button("search");
const searchStatus = getElement("search-status");
const results = getElement("results");
const folder = input("folder");
const folders = getElement("folders");
const addFolder = button("add-folder");
const scale = input("scale");
const opacity = input("opacity");
const scaleValue = getElement<HTMLOutputElement>("scale-value");
const opacityValue = getElement<HTMLOutputElement>("opacity-value");
const renderer = getElement<HTMLSelectElement>("renderer");
const demo = input("demo");
const follow = input("follow");
const autostart = input("autostart");
const edit = button("edit");
const diagnostics = getElement<HTMLDetailsElement>("diagnostics");
const warnings = getElement("warnings");
const metrics = getElement("metrics");
const sessions = getElement("sessions");
const trace = getElement("trace");
const sample = button("sample");
const lrclib = button("lrclib");
const lookup = getElement("lookup");
const actionError = getElement("action-error");

let current: SettingsSnapshot | null = null;
let actionPending = false;
let searchPending = false;
let probePending = false;
let sourceOptions = "";
let folderOptions = "";
const editingSliders = new Set<HTMLInputElement>();

const playback: Record<MediaRow["playback"], string> = {
  Playing: "Воспроизведение", Paused: "Пауза", Stopped: "Остановлено",
  Changing: "Переключение", Closed: "Закрыта", Opened: "Открыта",
};

function node<K extends keyof HTMLElementTagNameMap>(tag: K, value: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function setText(element: HTMLElement, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

function clock(ms: number, precision = false): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = String(Math.floor(tenths / 10) % 60).padStart(2, "0");
  return minutes + ":" + seconds + (precision ? "." + tenths % 10 : "");
}

function update(snapshot: SettingsSnapshot): void {
  if (current && current.seq >= snapshot.seq) return;
  current = snapshot;
  drawSettings();
}

function drawSource(snapshot: SettingsSnapshot): void {
  const labels = new Map<string, string>();
  for (const session of snapshot.sessions) {
    const id = session.aumid;
    if (!id || (labels.has(id) && session.sessionKey !== snapshot.activeSession)) continue;
    const song = [session.metadata.artist, session.metadata.title].filter(Boolean).join(" — ");
    const player = id.includes("!") ? id.split("!").at(-1) || id : id;
    const parts = /^[\dA-F]{8,}$/i.test(id) ? [song, player] : [player, song];
    labels.set(id, parts.filter(Boolean).join(" · "));
  }
  const entries = [...labels].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  const pin = snapshot.pinnedSession;
  const options = JSON.stringify([entries, pin]);
  if (sourceOptions !== options) {
    sourceOptions = options;
    source.replaceChildren(new Option("Авто", ""), ...entries.map(([id, label]) => new Option(label, id)));
    if (pin && !labels.has(pin)) source.add(new Option(pin + " · ожидание", pin));
  }
  source.value = pin ?? "";
  source.disabled = actionPending || (entries.length === 0 && !pin);
}

function drawFolders(paths: string[]): void {
  const options = JSON.stringify(paths);
  if (folderOptions !== options) {
    folderOptions = options;
    folders.replaceChildren(...paths.map((path) => {
      const row = node("li", "");
      const remove = node("button", "Удалить");
      remove.type = "button";
      remove.setAttribute("aria-label", "Удалить папку " + path);
      remove.addEventListener("click", () => void apply({ type: "removeLrcDirectory", path }));
      row.append(node("span", path), remove);
      return row;
    }));
  }
  folders.querySelectorAll("button").forEach((item) => { item.disabled = actionPending; });
}

function drawSettings(): void {
  const s = current;
  if (!s) return;
  const active = s.sessions.find((session) => session.sessionKey === s.activeSession);
  const hasTrack = Boolean(s.currentTrackLabel);
  const color = s.accentColor && "#" + s.accentColor.map((channel) => channel.toString(16).padStart(2, "0")).join("");
  if (s.accentColor && color) {
    document.documentElement.style.setProperty("--accent", color);
    document.documentElement.style.setProperty("--accent-rgb", s.accentColor.join(", "));
  } else {
    document.documentElement.style.removeProperty("--accent");
    document.documentElement.style.removeProperty("--accent-rgb");
  }
  setText(track, s.currentTrackLabel || "Ожидание трека");
  setText(position, s.predictedPositionMs === null ? "—" : clock(s.predictedPositionMs, true));
  cover.style.backgroundColor = color || "";
  const coverLabel = color ? "Цвет обложки " + color.toUpperCase() : "Цвет обложки недоступен";
  cover.title = coverLabel;
  cover.setAttribute("aria-label", coverLabel);
  setText(media, active ? [active.aumid, playback[active.playback], s.mediaStatus].join(" · ") : s.mediaStatus);
  browserBridge.hidden = !s.bridgeActive;
  fallbackTimer.hidden = !s.timelineFallback;
  for (const control of [restartTimer, seekBack, seekForward]) {
    control.disabled = actionPending || !s.timelineFallback;
  }
  drawSource(s);
  setText(shift, "Сдвиг " + (s.userShiftMs > 0 ? "+" : "") + s.userShiftMs + " мс");
  setText(lyricsStatus, s.lyricsStatus);

  for (const control of [shiftBack, shiftForward, attach, retry]) control.disabled = actionPending || !hasTrack;
  shiftReset.disabled = actionPending || !hasTrack || s.userShiftMs === 0;
  detach.disabled = actionPending || !hasTrack || !s.hasAttachment;
  search.disabled = searchPending;
  results.querySelectorAll("button").forEach((item) => { item.disabled = actionPending || !hasTrack; });
  addFolder.disabled = actionPending;
  drawFolders(s.lrcDirectories);

  if (!editingSliders.has(scale)) scale.value = String(Math.round(s.scale * 100));
  if (!editingSliders.has(opacity)) opacity.value = String(Math.round(s.opacity * 100));
  scaleValue.value = scale.value + "%";
  opacityValue.value = opacity.value + "%";
  for (const control of [toggle, scale, opacity, renderer, demo, edit, autostart]) control.disabled = actionPending;
  follow.disabled = actionPending || !s.demo;
  renderer.value = s.renderer;
  demo.checked = s.demo;
  follow.checked = s.demoFollowPlayer;
  autostart.checked = s.autostart;
  setText(toggle, s.enabled ? "Скрыть оверлей" : "Показать оверлей");
  overlayPill.dataset.active = String(s.enabled);
  setText(overlayPill, s.enabled ? "● Оверлей вкл" : "○ Оверлей скрыт");
  setText(edit, s.visibility === "Editing" ? "Готово" : "Редактировать зоны");

  if (diagnostics.open) drawDiagnostics(s, active);
}

const hex = (value: number) => "0x" + value.toString(16).toUpperCase().padStart(8, "0");
const mark = (value: boolean) => value ? "+" : "−";
const utc = (value: number) => value ? new Date(value).toISOString() : "—";

function drawDiagnostics(s: SettingsSnapshot, active?: MediaRow): void {
  const { native: n, metrics: m } = s;
  const [left, top, right, bottom] = n.rect;
  const rows = [
    ["Режим", s.visibility + " · HWND " + (n.hwnd || "—")],
    ["GWL_EXSTYLE", [
      hex(n.exStyle) + " · маска " + hex(n.expectedMask),
      mark(n.topmost) + " TOPMOST  " + mark(n.transparent) + " TRANSPARENT  " + mark(n.layered) + " LAYERED",
      mark(n.noActivate) + " NOACTIVATE  " + mark(n.toolWindow) + " TOOLWINDOW",
    ].join("\n")],
    ["Фокус", (n.foregroundBefore || "—") + " → " + (n.foregroundAfter || "—") + " · " + (n.foregroundUnchanged ? "сохранён" : "изменился")],
    ["Окно", left + ", " + top + " · " + (right - left) + " × " + (bottom - top) + " px · " + n.dpi + " DPI · " + (n.visible ? "видимо" : "скрыто")],
    ["WebView2", n.webview2 || "—"],
    ["Рендерер", (m.renderer ?? "—") + " · " + m.framebuffer.join(" × ") + " px · до " + m.particleLimit + " частиц"],
    ["Кадры", "rAF в очереди " + m.pendingRaf + " · тики " + m.rafTicks + " · отрисовки " + m.draws + "\n" +
      m.fps.toFixed(1) + " FPS · " + m.drawMs.toFixed(2) + " мс CPU на кадр"],
  ];
  metrics.replaceChildren(...rows.flatMap(([label, value]) => [node("dt", label), node("dd", value)]));
  setText(warnings, [...new Set([s.bridgeError, s.surfaceError, n.error, m.fallback, ...s.hotkeyErrors].filter(Boolean))].join(" · "));
  sessions.replaceChildren(...s.sessions.map((session) => {
    const row = node("li", "");
    row.dataset.active = String(session.sessionKey === active?.sessionKey);
    const label = [session.metadata.artist, session.metadata.title].filter(Boolean).join(" — ");
    row.append(node("strong", label || session.aumid), node("span",
      session.aumid + " · " + playback[session.playback] + " · " + session.positionMs + " мс"));
    return row;
  }));
  setText(trace, s.trace.map((row) => {
    const session = row.session;
    const prefix = "#" + row.seq + " · трек " + row.trackGeneration + " · эпоха " + row.timelineEpoch;
    if (!session) return prefix + " · сессия закрылась";
    const predicted = row.predictedPositionMs === null ? "—" : Math.round(row.predictedPositionMs) + " мс";
    return prefix + " · t+" + session.receivedMonoMs + " мс · " + session.aumid + "\n    " +
      playback[session.playback] + " " + (session.rate ?? "—") + "× · raw " + session.positionMs +
      " · прогноз " + predicted + " · UTC " + utc(session.lastUpdatedUnixMs) + " · " +
      session.metadata.artist + " / " + session.metadata.title;
  }).join("\n"));
  sample.disabled = probePending;
  lrclib.disabled = probePending || !s.currentTrackLabel;
}

function showError(message = ""): void {
  actionError.hidden = !message;
  setText(actionError, message);
}

async function runAction(request: (snapshot: SettingsSnapshot) => Promise<SettingsSnapshot | null>): Promise<boolean> {
  if (!current || actionPending) return false;
  actionPending = true;
  showError();
  drawSettings();
  try {
    const result = await request(current);
    if (result) update(result);
    return result !== null;
  } catch (error) {
    showError(String(error));
    return false;
  } finally {
    actionPending = false;
    drawSettings();
  }
}

function apply(change: SettingsAction): Promise<boolean> {
  return runAction((snapshot) => settingsAction(snapshot.configRevision, change));
}

function describe(candidate: MatchSummary): string {
  const format = candidate.syncedCues ? "LRC · меток: " + candidate.syncedCues
    : candidate.instrumental ? "Инструментал"
    : candidate.hasPlainLyrics ? "Обычный текст" : "Текст отсутствует";
  return clock(candidate.durationSeconds * 1_000) + " · " + format;
}

function candidateRow(candidate: LyricsCandidate): HTMLLIElement {
  const row = node("li", "");
  const label = [candidate.artist, candidate.track].filter(Boolean).join(" — ");
  const info = node("div", "");
  info.append(
    node("strong", label),
    node("div", [candidate.album, describe(candidate)].filter(Boolean).join(" · ")),
  );
  info.lastElementChild?.classList.add("hint");
  row.append(info);
  if (candidate.hasSynced && candidate.syncedLyrics) {
    const syncedLyrics = candidate.syncedLyrics;
    const pick = node("button", "Выбрать");
    pick.type = "button";
    pick.setAttribute("aria-label", "Выбрать " + label + (candidate.album ? " · " + candidate.album : ""));
    pick.addEventListener("click", () => {
      void runAction((snapshot) => invoke("select_lyrics_candidate", {
        trackGeneration: snapshot.trackGeneration,
        syncedLyrics,
      }));
    });
    row.append(pick);
  }
  return row;
}

async function searchLyrics(): Promise<void> {
  const value = query.value.trim();
  if (!value || !current || searchPending) return;
  searchPending = true;
  results.replaceChildren();
  setText(searchStatus, "Поиск в LRCLIB…");
  drawSettings();
  try {
    const candidates = await invoke<LyricsCandidate[]>("search_lyrics", { query: value });
    results.replaceChildren(...candidates.map(candidateRow));
    setText(searchStatus, candidates.length ? "Результатов: " + candidates.length : "Совпадений нет");
  } catch (error) {
    setText(searchStatus, String(error));
  } finally {
    searchPending = false;
    drawSettings();
  }
}

async function probe(useSample: boolean): Promise<void> {
  if (probePending) return;
  probePending = true;
  setText(lookup, "Проверка LRCLIB…");
  drawSettings();
  try {
    const result = await testLrclib(useSample);
    const exact = "Err" in result.get ? result.get.Err : result.get.Ok
      ? [result.get.Ok.artist, result.get.Ok.track, describe(result.get.Ok)].join(" · ")
      : "Совпадений нет";
    const matches = "Err" in result.search ? result.search.Err
      : result.search.Ok.slice(0, 5).map((row) => [row.artist, row.track, describe(row)].join(" · ")).join("\n");
    setText(lookup, "/api/get\n" + exact + "\n\n/api/search\n" + (matches || "Совпадений нет"));
  } catch (error) {
    setText(lookup, String(error));
  } finally {
    probePending = false;
    drawSettings();
  }
}

toggle.addEventListener("click", () => void apply({ type: "toggle" }));
source.addEventListener("change", () => void apply({ type: "pinSession", aumid: source.value || null }));
shiftBack.addEventListener("click", () => void apply({ type: "shift", deltaMs: -100 }));
shiftReset.addEventListener("click", () => void apply({ type: "resetShift" }));
shiftForward.addEventListener("click", () => void apply({ type: "shift", deltaMs: 100 }));
restartTimer.addEventListener("click", () => void apply({ type: "restartTimer" }));
seekBack.addEventListener("click", () => void apply({ type: "seekRelative", deltaMs: -5_000 }));
seekForward.addEventListener("click", () => void apply({ type: "seekRelative", deltaMs: 5_000 }));
retry.addEventListener("click", () => void apply({ type: "retryLookup" }));
attach.addEventListener("click", () => void runAction((snapshot) =>
  invoke("attach_lrc", { trackGeneration: snapshot.trackGeneration }),
));
detach.addEventListener("click", () => {
  if (current) void apply({ type: "detachLrc", trackGeneration: current.trackGeneration });
});
getElement("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void searchLyrics();
});
getElement("folder-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const path = folder.value.trim();
  if (path && await apply({ type: "addLrcDirectory", path }) && folder.value.trim() === path) folder.value = "";
});
for (const [slider, output] of [[scale, scaleValue], [opacity, opacityValue]] as const) {
  slider.addEventListener("input", () => {
    editingSliders.add(slider);
    output.value = slider.value + "%";
  });
  slider.addEventListener("change", async () => {
    if (!current) return;
    await apply({
      type: "appearance",
      scale: slider === scale ? scale.valueAsNumber / 100 : current.scale,
      opacity: slider === opacity ? opacity.valueAsNumber / 100 : current.opacity,
    });
    editingSliders.delete(slider);
    drawSettings();
  });
  slider.addEventListener("blur", () => {
    if (!actionPending) editingSliders.delete(slider);
  });
}
renderer.addEventListener("change", () => void apply({
  type: "renderer", renderer: renderer.value === "canvas2d" ? "canvas2d" : "webgl2",
}));
demo.addEventListener("change", () => void apply({ type: "demo", enabled: demo.checked }));
follow.addEventListener("change", () => void apply({ type: "follow", enabled: follow.checked }));
autostart.addEventListener("change", () => void apply({ type: "autostart", enabled: autostart.checked }));
edit.addEventListener("click", () => void apply({ type: "edit" }));
diagnostics.addEventListener("toggle", drawSettings);
lrclib.addEventListener("click", () => void probe(false));
sample.addEventListener("click", () => void probe(true));
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && current?.visibility === "Editing") void apply({ type: "cancelEdit" });
});
void subscribeSettings(update).catch((error: unknown) => showError(String(error)));
