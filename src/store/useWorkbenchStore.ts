import { create } from "zustand";
import { APP_META, WORKBENCH_VIEWS } from "../config/workbenchConfig.ts";

export type ThemeMode = "light" | "dark";

export type ToastState = {
  id: number;
  message: string;
  tone: "info" | "success" | "warning" | "error";
};

const THEME_STORAGE_KEY = `${APP_META.storagePrefix}-theme`;

function loadInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage errors
  }
  return "light";
}

function applyThemeAttr(theme: ThemeMode) {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme);
  }
}

const initialTheme = loadInitialTheme();
applyThemeAttr(initialTheme);

type WorkbenchStoreState = {
  activeView: string;
  projectName: string;
  filePath: string | null;
  isDirty: boolean;
  theme: ThemeMode;
  toast: ToastState | null;

  setActiveView: (viewId: string) => void;
  setProjectName: (name: string) => void;
  setFilePath: (path: string | null) => void;
  setDirty: (dirty: boolean) => void;
  toggleTheme: () => void;
  showToast: (message: string, tone?: ToastState["tone"]) => void;
  clearToast: () => void;
  resetWorkspace: (nextName?: string) => void;
};

let toastSeq = 1;

export const useWorkbenchStore = create<WorkbenchStoreState>((set) => ({
  activeView: WORKBENCH_VIEWS[0]?.id ?? "workspace-1",
  projectName: APP_META.defaultProjectName,
  filePath: null,
  isDirty: false,
  theme: initialTheme,
  toast: null,

  setActiveView: (viewId) => set({ activeView: viewId }),
  setProjectName: (name) => set({ projectName: name, isDirty: true }),
  setFilePath: (filePath) => set({ filePath }),
  setDirty: (isDirty) => set({ isDirty }),

  toggleTheme: () =>
    set((state) => {
      const next: ThemeMode = state.theme === "light" ? "dark" : "light";
      applyThemeAttr(next);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return { theme: next };
    }),

  showToast: (message, tone = "info") =>
    set({ toast: { id: toastSeq++, message, tone } }),

  clearToast: () => set({ toast: null }),

  resetWorkspace: (nextName) =>
    set({
      projectName: nextName ?? APP_META.defaultProjectName,
      filePath: null,
      isDirty: false,
      activeView: WORKBENCH_VIEWS[0]?.id ?? "workspace-1",
    }),
}));
