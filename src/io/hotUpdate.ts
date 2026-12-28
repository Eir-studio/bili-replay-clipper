import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { APP_META } from "../config/workbenchConfig.ts";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export type HotUpdateStatus = {
  enabled: boolean;
  mode: "live_dist" | "embedded" | "browser";
  distDir: string | null;
  buildId: string | null;
  builtAt: string | null;
};

export type FrontendHotUpdatePayload = {
  buildId: string;
  builtAt: string;
  distDir: string;
};

export type HotSessionSnapshot = {
  projectName: string;
  filePath: string | null;
  isDirty: boolean;
  activeView: string;
  homeOpen: boolean;
  buildId: string;
  builtAt: string;
};

const AUTO_HOT_KEY = `${APP_META.storagePrefix}-auto-hot-reload`;
const SESSION_SNAPSHOT_KEY = `${APP_META.storagePrefix}-hot-session-v1`;

export async function getHotUpdateStatus(): Promise<HotUpdateStatus> {
  if (!isTauriRuntime()) {
    return {
      enabled: false,
      mode: "browser",
      distDir: null,
      buildId: null,
      builtAt: null,
    };
  }
  try {
    return await invoke<HotUpdateStatus>("get_hot_update_status");
  } catch {
    return {
      enabled: false,
      mode: "embedded",
      distDir: null,
      buildId: null,
      builtAt: null,
    };
  }
}

export async function openHotUpdateDir(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("open_hot_update_dir");
}

export async function subscribeFrontendHotUpdate(
  onUpdate: (payload: FrontendHotUpdatePayload) => void,
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) return null;
  return listen<FrontendHotUpdatePayload>("frontend-hot-update", (event) => {
    onUpdate(event.payload);
  });
}

export function loadAutoHotReload(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_HOT_KEY);
    if (raw === null) return true;
    return raw === "true";
  } catch {
    return true;
  }
}

export function saveAutoHotReload(val: boolean): void {
  try {
    localStorage.setItem(AUTO_HOT_KEY, val ? "true" : "false");
  } catch {
    // Ignore
  }
}

export function saveHotSessionSnapshot(snapshot: HotSessionSnapshot): void {
  try {
    sessionStorage.setItem(SESSION_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore
  }
}

export function consumeHotSessionSnapshot(): HotSessionSnapshot | null {
  try {
    const raw = sessionStorage.getItem(SESSION_SNAPSHOT_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(SESSION_SNAPSHOT_KEY);
    const parsed = JSON.parse(raw) as HotSessionSnapshot;
    if (!parsed || typeof parsed !== "object" || !parsed.activeView) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function performHotReload(snapshot: HotSessionSnapshot): void {
  saveHotSessionSnapshot(snapshot);
  const url = new URL(window.location.href);
  url.searchParams.set("_hot", snapshot.buildId || String(Date.now()));
  window.location.replace(url.toString());
}
