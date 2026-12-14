import { Channel, invoke } from "@tauri-apps/api/core";
import {
  PROTOCOL_VERSION,
  type EditAction,
  type OverlaySnapshot,
  type ProbeResult,
  type RenderMetrics,
  type SettingsAction,
  type SettingsSnapshot,
} from "./protocol";

interface Sequenced {
  protocolVersion: number;
  seq: number;
}

async function subscribe<T extends Sequenced>(
  command: string,
  apply: (message: T) => void,
): Promise<T> {
  const channel = new Channel<T>();
  let seq = -1;
  let initialized = false;
  let buffered: T | undefined;

  const accept = (snapshot: T) => {
    if (snapshot.protocolVersion !== PROTOCOL_VERSION || snapshot.seq <= seq) return;
    seq = snapshot.seq;
    apply(snapshot);
  };

  channel.onmessage = (snapshot) => {
    if (initialized) accept(snapshot);
    else if (!buffered || snapshot.seq > buffered.seq) buffered = snapshot;
  };
  const initial = await invoke<T>(command, { channel });
  if (initial.protocolVersion !== PROTOCOL_VERSION) throw new Error("Версия протокола IPC не поддерживается");
  accept(initial);
  initialized = true;
  if (buffered) accept(buffered);
  return initial;
}

export const subscribeOverlay = (apply: (snapshot: OverlaySnapshot) => void) =>
  subscribe("subscribe_overlay", apply);

export const subscribeSettings = (apply: (snapshot: SettingsSnapshot) => void) =>
  subscribe("subscribe_settings", apply);

export const overlayReady = (generation: number, seq: number) =>
  invoke<void>("overlay_ready", { generation, seq });

export const overlayMetrics = (generation: number, metrics: RenderMetrics) =>
  invoke<void>("overlay_metrics", { generation, metrics });

export const overlayEdit = (generation: number, revision: number, action: EditAction) =>
  invoke<void>("overlay_edit", { generation, revision, action });

export const settingsAction = (revision: number, action: SettingsAction) =>
  invoke<SettingsSnapshot>("settings_action", { revision, action });

export const testLrclib = (sample: boolean) => invoke<ProbeResult>("test_lrclib", { sample });

export function getElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error("Отсутствует элемент " + id);
  return element as T;
}
