import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowDownToLine, Home, Moon, RefreshCw, Sun } from "lucide-react";
import { APP_META, WORKBENCH_VIEWS } from "../config/workbenchConfig.ts";
import {
  isTauriRuntime,
  type FrontendHotUpdatePayload,
  type HotUpdateStatus,
} from "../io/hotUpdate.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";

type WindowChromeProps = {
  hotStatus: HotUpdateStatus;
  autoHotReload: boolean;
  pendingHotUpdate: FrontendHotUpdatePayload | null;
  appVersion?: string;
  availableUpdateVersion?: string | null;
  checkingUpdate?: boolean;
  onCheckUpdate?: () => void;
  onOpenUpdateModal?: () => void;
  onToggleAutoHotReload: () => void;
  onManualHotReload: () => void;
  onOpenHotDir: () => void;
  onOpenHome: () => void;
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  onRevealFile: () => void;
  onOpenShortcuts: () => void;
};

type MenuKey = "file" | "edit" | "view" | "tools" | "help" | null;

export function WindowChrome({
  hotStatus,
  autoHotReload,
  pendingHotUpdate,
  appVersion = "",
  availableUpdateVersion = null,
  checkingUpdate = false,
  onCheckUpdate,
  onOpenUpdateModal,
  onToggleAutoHotReload,
  onManualHotReload,
  onOpenHotDir,
  onOpenHome,
  onNew,
  onOpen,
  onSave,
  onRevealFile,
  onOpenShortcuts,
}: WindowChromeProps) {
  const projectName = useWorkbenchStore((s) => s.projectName);
  const filePath = useWorkbenchStore((s) => s.filePath);
  const isDirty = useWorkbenchStore((s) => s.isDirty);
  const activeView = useWorkbenchStore((s) => s.activeView);
  const theme = useWorkbenchStore((s) => s.theme);

  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const toggleTheme = useWorkbenchStore((s) => s.toggleTheme);
  const setProjectName = useWorkbenchStore((s) => s.setProjectName);

  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);
  const [isMaximized, setIsMaximized] = useState(false);
  const menuBarRef = useRef<HTMLDivElement>(null);

  const activeTabLabel =
    WORKBENCH_VIEWS.find((t) => t.id === activeView)?.label ?? "";

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onDocDown);
    return () => window.removeEventListener("mousedown", onDocDown);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized).catch(() => {});
  }, []);

  const commitName = () => {
    setEditingName(false);
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== projectName) {
      setProjectName(trimmed);
    } else {
      setNameDraft(projectName);
    }
  };

  const handleMinimize = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = async () => {
    if (!isTauriRuntime()) return;
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      setIsMaximized(await win.isMaximized());
    } catch {
      // Ignore
    }
  };

  const handleClose = () => {
    if (!isTauriRuntime()) return;
    getCurrentWindow().close().catch(() => {});
  };

  const runAction = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  const renderDropdownItem = (
    label: string,
    onClick: () => void,
    options?: { shortcut?: string; disabled?: boolean; danger?: boolean },
  ) => (
    <button
      key={label}
      type="button"
      disabled={options?.disabled}
      onClick={() => runAction(onClick)}
      className="flex w-full items-center justify-between gap-6 rounded px-2.5 py-1.5 text-left text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-40"
      style={{
        color: options?.danger ? "var(--danger)" : "var(--text-primary)",
      }}
      onMouseEnter={(e) => {
        if (!options?.disabled) {
          e.currentTarget.style.backgroundColor = "var(--accent-soft)";
          e.currentTarget.style.color = options?.danger
            ? "var(--danger)"
            : "var(--accent-text-active)";
        }
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.backgroundColor = "transparent";
        e.currentTarget.style.color = options?.danger
          ? "var(--danger)"
          : "var(--text-primary)";
      }}
    >
      <span>{label}</span>
      {options?.shortcut && (
        <span className="font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
          {options.shortcut}
        </span>
      )}
    </button>
  );

  const menuDefs: { key: Exclude<MenuKey, null>; label: string; items: React.ReactNode }[] = [
    {
      key: "file",
      label: "文件",
      items: (
        <>
          {renderDropdownItem("欢迎主页…", onOpenHome)}
          <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />
          {renderDropdownItem("新建空白工程", onNew)}
          {renderDropdownItem("打开文件…", onOpen)}
          <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />
          {renderDropdownItem("保存", onSave, { shortcut: "Ctrl+S" })}
          {renderDropdownItem("在资源管理器中定位", onRevealFile, { disabled: !filePath })}
        </>
      ),
    },
    {
      key: "edit",
      label: "编辑",
      items: (
        <>
          {renderDropdownItem("重命名项目", () => {
            setNameDraft(projectName);
            setEditingName(true);
          })}
        </>
      ),
    },
    {
      key: "view",
      label: "视图",
      items: (
        <>
          {WORKBENCH_VIEWS.map((view) =>
            renderDropdownItem(view.label, () => setActiveView(view.id), {
              shortcut: view.shortcut,
            }),
          )}
          <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />
          {renderDropdownItem(
            theme === "light" ? "切换到深色主题" : "切换到浅色主题",
            toggleTheme,
          )}
        </>
      ),
    },
    {
      key: "tools",
      label: "工具",
      items: (
        <>
          {renderDropdownItem(
            `${autoHotReload ? "✓ " : "    "}自动热更新（改前端免重启）`,
            onToggleAutoHotReload,
          )}
          {renderDropdownItem("立即热重载界面", onManualHotReload, {
            shortcut: "Ctrl+Shift+R",
          })}
          {renderDropdownItem("打开热更新 dist 目录", onOpenHotDir, {
            disabled: !hotStatus.enabled,
          })}
        </>
      ),
    },
    {
      key: "help",
      label: "帮助",
      items: (
        <>
          {renderDropdownItem(
            availableUpdateVersion
              ? `发现新版本 v${availableUpdateVersion}（点击更新）`
              : checkingUpdate
                ? "正在检查软件更新…"
                : "检查软件更新…",
            () => {
              if (availableUpdateVersion && onOpenUpdateModal) {
                onOpenUpdateModal();
              } else if (onCheckUpdate) {
                onCheckUpdate();
              }
            },
            { disabled: checkingUpdate },
          )}
          <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />
          {renderDropdownItem("快捷键指南", onOpenShortcuts)}
          {appVersion && (
            <div
              className="px-2.5 py-1 text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              当前版本：v{appVersion}
            </div>
          )}
        </>
      ),
    },
  ];

  return (
    <div className="shrink-0 select-none">
      {/* Row 1: 40px Desktop Menu Bar + Frameless Window Controls */}
      <div
        ref={menuBarRef}
        className="flex h-10 items-center justify-between border-b px-3"
        style={{
          backgroundColor: "var(--bg-menu)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 items-center gap-0.5">
          {/* App Icon Box */}
          <div
            data-tauri-drag-region
            className="mr-2 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px]"
            style={{
              background: "linear-gradient(135deg, #ff7aa2 0%, #fb7299 55%, #ec4899 100%)",
              boxShadow: "0 1px 2px rgba(236, 72, 153, 0.35)",
            }}
            title={APP_META.name}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M5.2 2.4L7 4.4M10.8 2.4L9 4.4" stroke="#ffffff" strokeWidth="1.4" strokeLinecap="round" />
              <rect x="2.2" y="4.5" width="11.6" height="8.5" rx="2.4" fill="#ffffff" />
              <path d="M6.8 6.8L10.4 8.75L6.8 10.7V6.8Z" fill="#0ea5e9" />
            </svg>
          </div>

          {/* Home button */}
          <button
            type="button"
            title="欢迎主页"
            onClick={onOpenHome}
            className="wb-btn-ghost mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded"
          >
            <Home className="h-3.5 w-3.5" />
          </button>

          {/* 5 Classic Dropdown Menus */}
          {menuDefs.map((menu) => {
            const active = openMenu === menu.key;
            return (
              <div key={menu.key} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(active ? null : menu.key)}
                  onMouseEnter={() => {
                    if (openMenu && openMenu !== menu.key) setOpenMenu(menu.key);
                  }}
                  className="rounded px-2.5 py-1 text-[13px] leading-tight transition-colors"
                  style={{
                    backgroundColor: active ? "var(--border-subtle)" : "transparent",
                    color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  {menu.label}
                </button>
                {active && (
                  <div
                    className="absolute left-0 top-full z-50 mt-1 min-w-[200px] rounded-lg border p-1"
                    style={{
                      backgroundColor: "var(--bg-panel-elevated)",
                      borderColor: "var(--border-strong)",
                      boxShadow: "var(--shadow-lg)",
                    }}
                  >
                    {menu.items}
                  </div>
                )}
              </div>
            );
          })}

          <div
            className="mx-2 h-4 w-px"
            style={{ backgroundColor: "var(--border-subtle)" }}
          />

          {/* Compact project name + dirty dot */}
          <div className="flex min-w-0 items-center gap-1.5">
            {editingName ? (
              <input
                autoFocus
                className="wb-input h-6 w-44 px-1.5 py-0 text-xs font-medium"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitName();
                  if (e.key === "Escape") {
                    setEditingName(false);
                    setNameDraft(projectName);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                title="双击重命名项目"
                onDoubleClick={() => {
                  setNameDraft(projectName);
                  setEditingName(true);
                }}
                className="max-w-[200px] truncate rounded px-1.5 py-0.5 text-xs font-medium transition-colors hover:opacity-80"
                style={{ color: "var(--text-primary)" }}
              >
                {projectName}
              </button>
            )}
            {isDirty && (
              <span
                title="有未保存更改"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: "var(--warning)" }}
              />
            )}
          </div>
        </div>

        {/* Center Draggable Region */}
        <div
          data-tauri-drag-region
          onDoubleClick={handleToggleMaximize}
          className="h-full min-w-[40px] flex-1"
        />

        {/* Right Status + Frameless Window Controls */}
        <div className="flex items-center gap-0.5">
          {availableUpdateVersion && onOpenUpdateModal && (
            <button
              type="button"
              onClick={onOpenUpdateModal}
              title={`发现 GitHub 新版本 v${availableUpdateVersion}，点击查看并一键更新`}
              className="mr-2 inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:opacity-90"
              style={{
                backgroundColor: "var(--accent)",
                borderColor: "var(--accent)",
                color: "#ffffff",
              }}
            >
              <ArrowDownToLine className="h-3 w-3" />
              <span>发现新版 v{availableUpdateVersion}</span>
            </button>
          )}
          {pendingHotUpdate ? (
            <button
              type="button"
              onClick={onManualHotReload}
              title={`检测到新界面版本 (${pendingHotUpdate.buildId})，点击保留状态立即热更新`}
              className="mr-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: "var(--accent)",
                borderColor: "var(--accent)",
                color: "#ffffff",
              }}
            >
              <RefreshCw className="h-3 w-3" />
              <span>发现新界面 · 点击热更新</span>
            </button>
          ) : hotStatus.enabled ? (
            <button
              type="button"
              onClick={onManualHotReload}
              title={`前端热更新已就绪\n监听目录：${hotStatus.distDir ?? ""}\n构建ID：${hotStatus.buildId ?? "—"}\n点击手动热重载（保留当前状态）`}
              className="mr-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors hover:opacity-90"
              style={{
                backgroundColor: "var(--success-soft)",
                borderColor: "rgba(5, 150, 105, 0.25)",
                color: "var(--success)",
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: "var(--success)" }}
              />
              <span>热更新</span>
            </button>
          ) : null}

          <button
            type="button"
            title="最小化"
            onClick={handleMinimize}
            className="flex h-7 w-[34px] items-center justify-center rounded text-[13px] transition-colors hover:bg-slate-200 dark:hover:bg-slate-700"
            style={{ color: "var(--text-secondary)" }}
          >
            —
          </button>
          <button
            type="button"
            title={isMaximized ? "还原" : "最大化"}
            onClick={() => void handleToggleMaximize()}
            className="flex h-7 w-[34px] items-center justify-center rounded text-[13px] transition-colors hover:bg-slate-200 dark:hover:bg-slate-700"
            style={{ color: "var(--text-secondary)" }}
          >
            {isMaximized ? "❐" : "□"}
          </button>
          <button
            type="button"
            title="关闭"
            onClick={handleClose}
            className="flex h-7 w-[34px] items-center justify-center rounded text-[15px] transition-colors hover:bg-[#ef4444] hover:text-white"
            style={{ color: "var(--text-secondary)" }}
          >
            ×
          </button>
        </div>
      </div>

      {/* Row 2: 48px Capsule Segmented View Switcher */}
      <div
        className="flex h-12 items-center justify-between gap-3 border-b px-3.5"
        style={{
          backgroundColor: "var(--bg-panel)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div
          className="inline-flex items-center gap-1 rounded-full border p-[3px]"
          style={{
            backgroundColor: "var(--bg-pill-track)",
            borderColor: "var(--border-strong)",
          }}
        >
          {WORKBENCH_VIEWS.map((tab) => {
            const active = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveView(tab.id)}
                className="rounded-full px-3.5 py-[5px] text-[13px] leading-tight transition-all"
                style={{
                  backgroundColor: active ? "var(--bg-panel)" : "transparent",
                  color: active ? "var(--accent-text-active)" : "var(--text-secondary)",
                  fontWeight: active ? 600 : 400,
                  border: active
                    ? "1px solid var(--accent-border)"
                    : "1px solid transparent",
                  boxShadow: active ? "0 1px 3px rgba(37, 99, 235, 0.16)" : "none",
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === "light" ? "切换深色模式" : "切换浅色模式"}
            className="wb-btn-ghost flex h-7 w-7 items-center justify-center rounded-full"
          >
            {theme === "light" ? (
              <Moon className="h-3.5 w-3.5" />
            ) : (
              <Sun className="h-3.5 w-3.5" />
            )}
          </button>

          <span
            className="hidden text-[12px] sm:inline"
            style={{ color: "var(--text-muted)" }}
          >
            当前视图：{activeTabLabel}
          </span>
        </div>
      </div>
    </div>
  );
}
