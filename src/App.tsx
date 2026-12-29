import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { check as checkAppUpdate, type Update } from "@tauri-apps/plugin-updater";
import { X } from "lucide-react";
import { AppUpdateModal } from "./components/AppUpdateModal.tsx";
import { QrLoginModal } from "./components/QrLoginModal.tsx";
import { WelcomeHomeModal } from "./components/WelcomeHomeModal.tsx";
import { WindowChrome } from "./components/WindowChrome.tsx";
import {
  APP_META,
  WORKBENCH_VIEWS,
  type HomePresetDef,
} from "./config/workbenchConfig.ts";
import {
  consumeHotSessionSnapshot,
  getHotUpdateStatus,
  isTauriRuntime,
  loadAutoHotReload,
  openHotUpdateDir,
  performHotReload,
  saveAutoHotReload,
  subscribeFrontendHotUpdate,
  type FrontendHotUpdatePayload,
  type HotUpdateStatus,
} from "./io/hotUpdate.ts";
import {
  loadRecentFiles,
  loadShowHomeOnStartup,
  recordRecentFile,
  removeRecentFile,
  saveShowHomeOnStartup,
  toggleRecentStar,
  type RecentFileEntry,
} from "./io/recentFiles.ts";
import {
  biliGetAuthStatus,
  detectLocalTools,
  loadLibraryState,
  subscribeAnalysisProgress,
  subscribeClipProgress,
  subscribeDownloadProgress,
  subscribeMediaDownloadProgress,
  subscribeUploadProgress,
} from "./io/tauriApi.ts";
import { useAppStore } from "./store/useAppStore.ts";
import { useWorkbenchStore } from "./store/useWorkbenchStore.ts";
import type { AppLibraryState } from "./types/app.ts";
import { AccountsReplaysView } from "./views/AccountsReplaysView.tsx";
import { ClipsWorkbenchView } from "./views/ClipsWorkbenchView.tsx";
import { MediaDownloaderView } from "./views/MediaDownloaderView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";

export function App() {
  const activeView = useWorkbenchStore((s) => s.activeView);
  const projectName = useWorkbenchStore((s) => s.projectName);
  const filePath = useWorkbenchStore((s) => s.filePath);
  const toast = useWorkbenchStore((s) => s.toast);

  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const setProjectName = useWorkbenchStore((s) => s.setProjectName);
  const setFilePath = useWorkbenchStore((s) => s.setFilePath);
  const setDirty = useWorkbenchStore((s) => s.setDirty);
  const resetWorkspace = useWorkbenchStore((s) => s.resetWorkspace);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const clearToast = useWorkbenchStore((s) => s.clearToast);

  const hydrateFromLibrary = useAppStore((s) => s.hydrateFromLibrary);
  const setAuth = useAppStore((s) => s.setAuth);
  const setTools = useAppStore((s) => s.setTools);
  const onDownloadProgress = useAppStore((s) => s.onDownloadProgress);
  const onAnalysisProgress = useAppStore((s) => s.onAnalysisProgress);
  const onClipProgress = useAppStore((s) => s.onClipProgress);
  const onUploadProgress = useAppStore((s) => s.onUploadProgress);
  const onMediaDownloadProgress = useAppStore((s) => s.onMediaDownloadProgress);
  const exportLibrarySnapshot = useAppStore((s) => s.exportLibrarySnapshot);
  const setQrModalOpen = useAppStore((s) => s.setQrModalOpen);

  const [visitedViews, setVisitedViews] = useState<string[]>([
    WORKBENCH_VIEWS[0]?.id ?? "accounts",
  ]);
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>(() =>
    loadRecentFiles(),
  );
  const [showHomeOnStartup, setShowHomeOnStartup] = useState<boolean>(() =>
    loadShowHomeOnStartup(),
  );
  const [homeOpen, setHomeOpen] = useState<boolean>(() =>
    loadShowHomeOnStartup(),
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [hotStatus, setHotStatus] = useState<HotUpdateStatus>({
    enabled: false,
    mode: isTauriRuntime() ? "embedded" : "browser",
    distDir: null,
    buildId: null,
    builtAt: null,
  });
  const [autoHotReload, setAutoHotReload] = useState<boolean>(() =>
    loadAutoHotReload(),
  );
  const [pendingHotUpdate, setPendingHotUpdate] =
    useState<FrontendHotUpdatePayload | null>(null);
  const [appVersion, setAppVersion] = useState<string>("1.2.0");
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const runUpdateCheck = useCallback(
    async (manual: boolean) => {
      if (!isTauriRuntime()) {
        if (manual) showToast("请在桌面端中使用软件自动更新", "info");
        return;
      }
      setCheckingUpdate(true);
      try {
        const found = await checkAppUpdate();
        if (found) {
          setAvailableUpdate(found);
          if (manual) {
            setUpdateModalOpen(true);
          } else {
            showToast(`发现新版本 v${found.version}，点击右上角即可一键更新`, "info");
          }
        } else if (manual) {
          showToast("当前已是最新版本", "success");
        }
      } catch (err) {
        if (manual) {
          showToast(`检查更新失败：${String(err)}`, "error");
        }
      } finally {
        setCheckingUpdate(false);
      }
    },
    [showToast],
  );

  // Read current version and silently check GitHub Releases after startup
  useEffect(() => {
    if (!isTauriRuntime()) return;
    getVersion()
      .then((v) => setAppVersion(v))
      .catch(() => {});
    const timer = window.setTimeout(() => {
      void runUpdateCheck(false);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [runUpdateCheck]);

  // Hydrate persistent library, B站 auth status, and local tools
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const lib = await loadLibraryState();
        if (active && lib) {
          hydrateFromLibrary(lib);
          const detected = await detectLocalTools(lib.settings);
          if (active) setTools(detected);
        }
      } catch {
        // Ignore initial load errors in preview mode
      }
      try {
        const authInfo = await biliGetAuthStatus();
        if (active) setAuth(authInfo);
      } catch {
        // Ignore network errors
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateFromLibrary, setAuth, setTools]);

  // Subscribe to backend progress events
  useEffect(() => {
    let unsubDownload: (() => void) | null = null;
    let unsubAnalysis: (() => void) | null = null;
    let unsubClip: (() => void) | null = null;
    let unsubUpload: (() => void) | null = null;
    let unsubMedia: (() => void) | null = null;

    subscribeDownloadProgress(onDownloadProgress).then((fn) => {
      unsubDownload = fn;
    });
    subscribeAnalysisProgress(onAnalysisProgress).then((fn) => {
      unsubAnalysis = fn;
    });
    subscribeClipProgress(onClipProgress).then((fn) => {
      unsubClip = fn;
    });
    subscribeUploadProgress(onUploadProgress).then((fn) => {
      unsubUpload = fn;
    });
    subscribeMediaDownloadProgress(onMediaDownloadProgress).then((fn) => {
      unsubMedia = fn;
    });

    return () => {
      if (unsubDownload) unsubDownload();
      if (unsubAnalysis) unsubAnalysis();
      if (unsubClip) unsubClip();
      if (unsubUpload) unsubUpload();
      if (unsubMedia) unsubMedia();
    };
  }, [
    onAnalysisProgress,
    onClipProgress,
    onDownloadProgress,
    onMediaDownloadProgress,
    onUploadProgress,
  ]);

  // Track visited views for Keep-Alive lazy mounting
  useEffect(() => {
    setVisitedViews((prev) =>
      prev.includes(activeView) ? prev : [...prev, activeView],
    );
  }, [activeView]);

  // Restore snapshot after live hot reload
  useEffect(() => {
    const snap = consumeHotSessionSnapshot();
    if (!snap) return;
    useWorkbenchStore.setState({
      projectName: snap.projectName,
      filePath: snap.filePath,
      isDirty: snap.isDirty,
      activeView: snap.activeView,
    });
    setHomeOpen(snap.homeOpen);
    showToast(`界面已热更新（${snap.buildId.slice(0, 8)}）`, "success");
  }, [showToast]);

  // Auto-dismiss toast
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => clearToast(), 3200);
    return () => window.clearTimeout(timer);
  }, [toast, clearToast]);

  const triggerHotReload = useCallback(
    (payload?: FrontendHotUpdatePayload) => {
      const s = useWorkbenchStore.getState();
      performHotReload({
        projectName: s.projectName,
        filePath: s.filePath,
        isDirty: s.isDirty,
        activeView: s.activeView,
        homeOpen,
        buildId: payload?.buildId ?? hotStatus.buildId ?? String(Date.now()),
        builtAt:
          payload?.builtAt ?? hotStatus.builtAt ?? new Date().toISOString(),
      });
    },
    [homeOpen, hotStatus.buildId, hotStatus.builtAt],
  );

  // Subscribe to Rust live-dist hot updates
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    getHotUpdateStatus().then((status) => {
      if (active) setHotStatus(status);
    });

    subscribeFrontendHotUpdate((payload) => {
      if (!active) return;
      if (autoHotReload) {
        triggerHotReload(payload);
      } else {
        setPendingHotUpdate(payload);
        showToast("检测到新前端构建，点击右上角按钮立即热更新", "info");
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [autoHotReload, showToast, triggerHotReload]);

  const handleToggleAutoHotReload = () => {
    const next = !autoHotReload;
    setAutoHotReload(next);
    saveAutoHotReload(next);
    showToast(next ? "已开启自动热更新" : "已切换为手动确认热更新", "info");
  };

  const handleOpenHotDir = () => {
    openHotUpdateDir().catch((err) => {
      showToast(String(err), "error");
    });
  };

  const handleNew = useCallback(() => {
    resetWorkspace();
    setHomeOpen(false);
    showToast("已切换至主工作区", "success");
  }, [resetWorkspace, showToast]);

  const handleOpenFile = useCallback(async () => {
    if (!isTauriRuntime()) {
      showToast("浏览器预览模式下不支持导入工程文件", "info");
      return;
    }
    try {
      const selected = await openDialog({
        multiple: false,
        filters: [{ name: "剪辑库备份", extensions: [APP_META.fileExtension] }],
      });
      if (!selected || typeof selected !== "string") return;
      const raw = await invoke<string>("read_text_file", { path: selected });
      const parsed = JSON.parse(raw) as Partial<AppLibraryState>;
      if (parsed.accounts || parsed.videos || parsed.settings) {
        hydrateFromLibrary({
          accounts: parsed.accounts ?? [],
          videos: parsed.videos ?? [],
          settings: parsed.settings ?? useAppStore.getState().settings,
        });
      }
      const baseName =
        selected.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, "") ||
        APP_META.defaultProjectName;
      setFilePath(selected);
      setProjectName(baseName);
      setDirty(false);
      setRecentFiles((prev) =>
        recordRecentFile(prev, { path: selected, name: baseName }),
      );
      setHomeOpen(false);
      showToast(`已导入 ${baseName}`, "success");
    } catch (err) {
      showToast(`导入失败：${String(err)}`, "error");
    }
  }, [hydrateFromLibrary, setDirty, setFilePath, setProjectName, showToast]);

  const handleSave = useCallback(async () => {
    if (!isTauriRuntime()) {
      setDirty(false);
      showToast("浏览器预览模式下已模拟保存", "success");
      return;
    }
    try {
      let targetPath = filePath;
      if (!targetPath) {
        const chosen = await saveDialog({
          defaultPath: `${projectName}.${APP_META.fileExtension}`,
          filters: [{ name: "剪辑库备份", extensions: [APP_META.fileExtension] }],
        });
        if (!chosen) return;
        targetPath = chosen;
      }
      const payload = JSON.stringify(exportLibrarySnapshot(), null, 2);
      await invoke("write_text_file", { path: targetPath, content: payload });
      setFilePath(targetPath);
      setDirty(false);
      setRecentFiles((prev) =>
        recordRecentFile(prev, { path: targetPath!, name: projectName }),
      );
      showToast("剪辑库已备份保存", "success");
    } catch (err) {
      showToast(`保存失败：${String(err)}`, "error");
    }
  }, [exportLibrarySnapshot, filePath, projectName, setDirty, setFilePath, showToast]);

  const handleRevealPath = useCallback(
    (targetPath: string) => {
      if (!isTauriRuntime()) return;
      invoke("reveal_in_explorer", { path: targetPath }).catch((err) => {
        showToast(String(err), "error");
      });
    },
    [showToast],
  );

  const handleOpenRecent = useCallback(
    async (entry: RecentFileEntry) => {
      if (!isTauriRuntime()) {
        setProjectName(entry.name);
        setFilePath(entry.path);
        setDirty(false);
        setHomeOpen(false);
        return;
      }
      try {
        const raw = await invoke<string>("read_text_file", { path: entry.path });
        const parsed = JSON.parse(raw) as Partial<AppLibraryState>;
        if (parsed.accounts || parsed.videos || parsed.settings) {
          hydrateFromLibrary({
            accounts: parsed.accounts ?? [],
            videos: parsed.videos ?? [],
            settings: parsed.settings ?? useAppStore.getState().settings,
          });
        }
        setProjectName(entry.name);
        setFilePath(entry.path);
        setDirty(false);
        setRecentFiles((prev) =>
          recordRecentFile(prev, { path: entry.path, name: entry.name }),
        );
        setHomeOpen(false);
        showToast(`已打开 ${entry.name}`, "success");
      } catch (err) {
        showToast(`无法读取文件：${String(err)}`, "error");
      }
    },
    [hydrateFromLibrary, setDirty, setFilePath, setProjectName, showToast],
  );

  const handleStartPreset = useCallback(
    (preset: HomePresetDef) => {
      setActiveView(preset.targetView);
      setHomeOpen(false);
      if (preset.id === "preset-accounts" && !useAppStore.getState().auth.loggedIn) {
        setQrModalOpen(true);
      }
    },
    [setActiveView, setQrModalOpen],
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        if (useAppStore.getState().qrModalOpen) {
          setQrModalOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (homeOpen) {
          setHomeOpen(false);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        triggerHotReload();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
        return;
      }

      if (inInput || e.ctrlKey || e.metaKey || e.altKey) return;

      const matchedView = WORKBENCH_VIEWS.find((v) => v.shortcut === e.key);
      if (matchedView) {
        e.preventDefault();
        setActiveView(matchedView.id);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave, homeOpen, setActiveView, setQrModalOpen, shortcutsOpen, triggerHotReload]);

  const renderView = (viewId: string) => {
    switch (viewId) {
      case "accounts":
        return <AccountsReplaysView />;
      case "clips":
        return <ClipsWorkbenchView />;
      case "media_download":
        return <MediaDownloaderView />;
      case "settings":
        return <SettingsView />;
      default:
        return <AccountsReplaysView />;
    }
  };

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-app)" }}
    >
      <WindowChrome
        hotStatus={hotStatus}
        autoHotReload={autoHotReload}
        pendingHotUpdate={pendingHotUpdate}
        appVersion={appVersion}
        availableUpdateVersion={availableUpdate?.version ?? null}
        checkingUpdate={checkingUpdate}
        onCheckUpdate={() => void runUpdateCheck(true)}
        onOpenUpdateModal={() => setUpdateModalOpen(true)}
        onToggleAutoHotReload={handleToggleAutoHotReload}
        onManualHotReload={() => triggerHotReload(pendingHotUpdate ?? undefined)}
        onOpenHotDir={handleOpenHotDir}
        onOpenHome={() => setHomeOpen(true)}
        onNew={handleNew}
        onOpen={() => void handleOpenFile()}
        onSave={() => void handleSave()}
        onRevealFile={() => filePath && handleRevealPath(filePath)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      {/* Keep-Alive View Container */}
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {WORKBENCH_VIEWS.map((view) => {
          if (!visitedViews.includes(view.id)) return null;
          const isActive = activeView === view.id;
          return (
            <div
              key={view.id}
              className="h-full w-full"
              style={{ display: isActive ? "flex" : "none" }}
            >
              {renderView(view.id)}
            </div>
          );
        })}
      </main>

      <QrLoginModal />

      <AppUpdateModal
        open={updateModalOpen}
        currentVersion={appVersion}
        update={availableUpdate}
        onClose={() => setUpdateModalOpen(false)}
      />

      <WelcomeHomeModal
        open={homeOpen}
        recentFiles={recentFiles}
        showOnStartup={showHomeOnStartup}
        onToggleShowOnStartup={(val) => {
          setShowHomeOnStartup(val);
          saveShowHomeOnStartup(val);
        }}
        onClose={() => setHomeOpen(false)}
        onNewBlank={handleNew}
        onOpenFile={() => void handleOpenFile()}
        onOpenRecent={(entry) => void handleOpenRecent(entry)}
        onToggleStar={(path) =>
          setRecentFiles((prev) => toggleRecentStar(prev, path))
        }
        onRemoveRecent={(path) =>
          setRecentFiles((prev) => removeRecentFile(prev, path))
        }
        onRevealPath={handleRevealPath}
        onStartPreset={handleStartPreset}
      />

      {/* Shortcuts Dialog */}
      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]"
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl border p-5"
            style={{
              backgroundColor: "var(--bg-panel-elevated)",
              borderColor: "var(--border-strong)",
              boxShadow: "var(--shadow-lg)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3
                className="text-[14px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                快捷键指南
              </h3>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                className="wb-btn-ghost flex h-6 w-6 items-center justify-center rounded"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 text-[12px]">
              {[
                { key: "1 / 2 / 3 / 4", label: "切换顶部视图标签" },
                { key: "Ctrl + S", label: "导出备份剪辑库 JSON" },
                { key: "Ctrl + Shift + R", label: "保留状态热重载界面" },
                { key: "Esc", label: "关闭弹窗 / 欢迎主页" },
              ].map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between rounded-md px-2 py-1.5"
                  style={{ backgroundColor: "var(--bg-panel-subtle)" }}
                >
                  <span style={{ color: "var(--text-secondary)" }}>
                    {item.label}
                  </span>
                  <kbd
                    className="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                    style={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {item.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className="fixed bottom-5 right-5 z-50 rounded-lg border px-3.5 py-2 text-[12.5px] font-medium"
          style={{
            backgroundColor:
              toast.tone === "error"
                ? "var(--danger-soft)"
                : toast.tone === "success"
                  ? "var(--success-soft)"
                  : toast.tone === "warning"
                    ? "var(--warning-soft)"
                    : "var(--bg-panel-elevated)",
            borderColor:
              toast.tone === "error"
                ? "var(--danger)"
                : toast.tone === "success"
                  ? "var(--success)"
                  : toast.tone === "warning"
                    ? "var(--warning)"
                    : "var(--border-strong)",
            color:
              toast.tone === "error"
                ? "var(--danger)"
                : toast.tone === "success"
                  ? "var(--success)"
                  : toast.tone === "warning"
                    ? "var(--warning)"
                    : "var(--text-primary)",
            boxShadow: "var(--shadow-md)",
          }}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}

export default App;
