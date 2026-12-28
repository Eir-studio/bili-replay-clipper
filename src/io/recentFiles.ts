import { APP_META } from "../config/workbenchConfig.ts";

export type RecentFileEntry = {
  path: string;
  name: string;
  updatedAt: string;
  starred?: boolean;
};

const RECENT_KEY = `${APP_META.storagePrefix}-recent-files-v1`;
const SHOW_HOME_KEY = `${APP_META.storagePrefix}-show-home-on-startup`;
const MAX_RECENT = 20;

export function loadRecentFiles(): RecentFileEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is RecentFileEntry =>
        !!e && typeof e.path === "string" && typeof e.name === "string",
    );
  } catch {
    return [];
  }
}

export function saveRecentFiles(list: RecentFileEntry[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    // Ignore storage errors
  }
}

export function recordRecentFile(
  current: RecentFileEntry[],
  entry: Omit<RecentFileEntry, "updatedAt">,
): RecentFileEntry[] {
  const existing = current.find((e) => e.path === entry.path);
  const next: RecentFileEntry = {
    ...entry,
    starred: existing?.starred ?? entry.starred ?? false,
    updatedAt: new Date().toISOString(),
  };
  const merged = [next, ...current.filter((e) => e.path !== entry.path)].slice(
    0,
    MAX_RECENT,
  );
  saveRecentFiles(merged);
  return merged;
}

export function toggleRecentStar(
  current: RecentFileEntry[],
  path: string,
): RecentFileEntry[] {
  const merged = current.map((e) =>
    e.path === path ? { ...e, starred: !e.starred } : e,
  );
  saveRecentFiles(merged);
  return merged;
}

export function removeRecentFile(
  current: RecentFileEntry[],
  path: string,
): RecentFileEntry[] {
  const merged = current.filter((e) => e.path !== path);
  saveRecentFiles(merged);
  return merged;
}

export function loadShowHomeOnStartup(): boolean {
  try {
    const raw = localStorage.getItem(SHOW_HOME_KEY);
    if (raw === null) return true;
    return raw === "true";
  } catch {
    return true;
  }
}

export function saveShowHomeOnStartup(val: boolean): void {
  try {
    localStorage.setItem(SHOW_HOME_KEY, val ? "true" : "false");
  } catch {
    // Ignore
  }
}
