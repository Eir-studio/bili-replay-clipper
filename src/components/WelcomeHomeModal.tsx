import { useMemo, useState } from "react";
import {
  FileText,
  FolderOpen,
  Home,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import {
  APP_META,
  HOME_PRESETS,
  type HomePresetDef,
} from "../config/workbenchConfig.ts";
import type { RecentFileEntry } from "../io/recentFiles.ts";

type HomeTab = "home" | "recent" | "presets" | "favorites";

const HOME_TABS: { id: HomeTab; label: string }[] = [
  { id: "home", label: "主页" },
  { id: "recent", label: "最近文档" },
  { id: "presets", label: "我的预设" },
  { id: "favorites", label: "收藏夹" },
];

function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return date.toLocaleDateString("zh-CN");
}

type WelcomeHomeModalProps = {
  open: boolean;
  recentFiles: RecentFileEntry[];
  showOnStartup: boolean;
  onToggleShowOnStartup: (val: boolean) => void;
  onClose: () => void;
  onNewBlank: () => void;
  onOpenFile: () => void;
  onOpenRecent: (entry: RecentFileEntry) => void;
  onToggleStar: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRevealPath: (path: string) => void;
  onStartPreset: (preset: HomePresetDef) => void;
};

export function WelcomeHomeModal({
  open,
  recentFiles,
  showOnStartup,
  onToggleShowOnStartup,
  onClose,
  onNewBlank,
  onOpenFile,
  onOpenRecent,
  onToggleStar,
  onRemoveRecent,
  onRevealPath,
  onStartPreset,
}: WelcomeHomeModalProps) {
  const [tab, setTab] = useState<HomeTab>("home");
  const [search, setSearch] = useState("");

  const filteredRecent = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return recentFiles;
    return recentFiles.filter(
      (e) =>
        e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q),
    );
  }, [recentFiles, search]);

  const starredFiles = useMemo(
    () => recentFiles.filter((e) => e.starred),
    [recentFiles],
  );

  if (!open) return null;

  const renderRecentCard = (entry: RecentFileEntry, compact = false) => (
    <div
      key={entry.path}
      onClick={() => onOpenRecent(entry)}
      className={`group relative flex cursor-pointer flex-col rounded-lg border p-2 transition-all ${
        compact ? "w-[152px] shrink-0" : "w-full"
      }`}
      style={{
        backgroundColor: "var(--bg-panel)",
        borderColor: "var(--border-subtle)",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = "var(--accent-border)";
        e.currentTarget.style.boxShadow = "var(--shadow-sm)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = "var(--border-subtle)";
        e.currentTarget.style.boxShadow = "none";
      }}
      title={entry.path}
    >
      <div
        className="relative mb-2 flex h-[72px] w-full items-center justify-center overflow-hidden rounded-[6px] border"
        style={{
          backgroundColor: "var(--bg-stage)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <FileText className="h-6 w-6 opacity-45" style={{ color: "var(--accent)" }} />

        <div className="absolute right-1 top-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            title={entry.starred ? "取消收藏" : "收藏"}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar(entry.path);
            }}
            className="flex h-5 w-5 items-center justify-center rounded bg-white/90 shadow-sm hover:bg-amber-50 dark:bg-slate-800"
          >
            <Star
              className="h-3 w-3"
              fill={entry.starred ? "#f59e0b" : "none"}
              color={entry.starred ? "#f59e0b" : "#64748b"}
            />
          </button>
          <button
            type="button"
            title="从最近列表移除"
            onClick={(e) => {
              e.stopPropagation();
              onRemoveRecent(entry.path);
            }}
            className="flex h-5 w-5 items-center justify-center rounded bg-white/90 shadow-sm hover:bg-red-50 dark:bg-slate-800"
          >
            <Trash2 className="h-3 w-3 text-slate-500 hover:text-red-500" />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-1">
        <span
          className="truncate text-[12px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          {entry.name}
        </span>
        {entry.starred && (
          <Star className="h-3 w-3 shrink-0" fill="#f59e0b" color="#f59e0b" />
        )}
      </div>
      <div
        className="mt-0.5 flex items-center justify-between gap-1 text-[10.5px]"
        style={{ color: "var(--text-muted)" }}
      >
        <span>{formatRelativeDate(entry.updatedAt)}</span>
        {!compact && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRevealPath(entry.path);
            }}
            className="shrink-0 hover:underline"
            style={{ color: "var(--accent-text-active)" }}
          >
            定位
          </button>
        )}
      </div>
    </div>
  );

  const renderEmptyRecent = () => (
    <div
      className="flex items-center justify-between gap-4 rounded-lg border border-dashed px-5 py-5"
      style={{
        backgroundColor: "var(--bg-panel-subtle)",
        borderColor: "var(--border-strong)",
      }}
    >
      <div>
        <p className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>
          暂无最近打开的文件
        </p>
        <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
          新建空白工程或打开本地文件后，会自动记录在此处方便下次继续。
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button type="button" className="wb-btn" onClick={onOpenFile}>
          <FolderOpen className="h-3.5 w-3.5" />
          打开文件
        </button>
        <button type="button" className="wb-btn wb-btn-primary" onClick={onNewBlank}>
          <Plus className="h-3.5 w-3.5" />
          新建空白工程
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="relative flex h-[78vh] max-h-[620px] w-[92vw] max-w-[920px] flex-col overflow-hidden rounded-[12px] border"
        style={{
          backgroundColor: "var(--bg-panel)",
          borderColor: "var(--border-strong)",
          boxShadow: "var(--shadow-lg)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="relative flex shrink-0 items-center justify-between px-6 pb-3 pt-5"
          style={{ backgroundColor: "var(--bg-panel)" }}
        >
          <button
            type="button"
            title="关闭 (Esc)"
            onClick={onClose}
            className="absolute right-3 top-2.5 flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-slate-200 dark:hover:bg-slate-700"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-3">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border"
              style={{
                backgroundColor: "#ffffff",
                borderColor: "#475569",
              }}
            >
              <svg width="18" height="18" viewBox="0 0 12 12" fill="none">
                <rect x="1" y="1" width="4" height="4" rx="1" fill="#2563eb" />
                <rect x="7" y="1" width="4" height="4" rx="1" fill="#64748b" />
                <rect x="1" y="7" width="4" height="4" rx="1" fill="#64748b" />
                <rect x="7" y="7" width="4" height="4" rx="1" fill="#94a3b8" />
              </svg>
            </div>
            <div>
              <h2
                className="text-[17px] font-semibold leading-tight"
                style={{ color: "var(--text-primary)" }}
              >
                欢迎使用
              </h2>
              <p className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                {APP_META.name} · {APP_META.subtitle}
              </p>
            </div>
          </div>

          <div className="mr-5 flex items-center gap-2">
            <button
              type="button"
              title="主页"
              onClick={() => setTab("home")}
              className="wb-btn-ghost flex h-9 w-9 items-center justify-center rounded-lg"
            >
              <Home className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              title="打开本地文件"
              onClick={onOpenFile}
              className="wb-btn-ghost flex h-9 w-9 items-center justify-center rounded-lg"
            >
              <FolderOpen className="h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              title="新建空白工程"
              onClick={onNewBlank}
              className="flex h-9 w-11 items-center justify-center rounded-lg text-white transition-colors"
              style={{ backgroundColor: "var(--accent)" }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = "var(--accent-strong)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = "var(--accent)";
              }}
            >
              <Plus className="h-5 w-5" strokeWidth={2.2} />
            </button>
          </div>
        </div>

        {/* Centered Tabs */}
        <div
          className="flex shrink-0 items-center justify-center gap-1 border-b pb-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {HOME_TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className="rounded-full px-4 py-1 text-[12.5px] transition-all"
                style={{
                  backgroundColor: active ? "var(--accent)" : "transparent",
                  color: active ? "#ffffff" : "var(--text-secondary)",
                  fontWeight: active ? 600 : 400,
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {tab === "home" && (
            <div className="space-y-5">
              <section>
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="text-[12.5px] font-semibold" style={{ color: "var(--text-primary)" }}>
                    最近文档
                  </h3>
                  {recentFiles.length > 0 && (
                    <button
                      type="button"
                      className="text-[11px] hover:underline"
                      style={{ color: "var(--text-muted)" }}
                      onClick={() => setTab("recent")}
                    >
                      查看更多...
                    </button>
                  )}
                </div>
                {recentFiles.length === 0 ? (
                  renderEmptyRecent()
                ) : (
                  <div className="flex gap-3 overflow-x-auto pb-1">
                    {recentFiles.slice(0, 6).map((entry) => renderRecentCard(entry, true))}
                  </div>
                )}
              </section>

              <section>
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="text-[12.5px] font-semibold" style={{ color: "var(--text-primary)" }}>
                    我的预设
                  </h3>
                  <button
                    type="button"
                    className="text-[11px] hover:underline"
                    style={{ color: "var(--text-muted)" }}
                    onClick={() => setTab("presets")}
                  >
                    查看更多...
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {HOME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onStartPreset(preset)}
                      className="flex flex-col items-center rounded-lg border px-3 py-4 text-center transition-all"
                      style={{
                        backgroundColor: "var(--bg-panel-subtle)",
                        borderColor: "var(--border-subtle)",
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.borderColor = "var(--accent-border)";
                        e.currentTarget.style.backgroundColor = "var(--accent-soft)";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.borderColor = "var(--border-subtle)";
                        e.currentTarget.style.backgroundColor = "var(--bg-panel-subtle)";
                      }}
                    >
                      <div className="mb-2 flex items-center gap-1.5">
                        {preset.dots.map((c, idx) => (
                          <span
                            key={idx}
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: c }}
                          />
                        ))}
                      </div>
                      <span
                        className="text-[13px] font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {preset.name}
                      </span>
                      <span className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {preset.subtitle}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}

          {tab === "recent" && (
            <div className="space-y-3">
              <div className="relative w-72">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  className="wb-input pl-8 text-xs"
                  placeholder="搜索文件名称或路径..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              {filteredRecent.length === 0 ? (
                renderEmptyRecent()
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                  {filteredRecent.map((entry) => renderRecentCard(entry, false))}
                </div>
              )}
            </div>
          )}

          {tab === "presets" && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {HOME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onStartPreset(preset)}
                  className="flex flex-col items-start rounded-xl border p-4 text-left transition-all"
                  style={{
                    backgroundColor: "var(--bg-panel-subtle)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="mb-2 flex items-center gap-1.5">
                    {preset.dots.map((c, idx) => (
                      <span
                        key={idx}
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                  <span className="text-[13px] font-semibold" style={{ color: "var(--text-primary)" }}>
                    {preset.name}
                  </span>
                  <span className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {preset.subtitle}
                  </span>
                </button>
              ))}
            </div>
          )}

          {tab === "favorites" &&
            (starredFiles.length === 0 ? (
              <div
                className="flex h-44 flex-col items-center justify-center rounded-lg border border-dashed text-center"
                style={{
                  backgroundColor: "var(--bg-panel-subtle)",
                  borderColor: "var(--border-strong)",
                }}
              >
                <Star className="mb-2 h-6 w-6 opacity-40" style={{ color: "var(--warning)" }} />
                <p className="text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
                  还没有收藏的文件
                </p>
                <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                  在「最近文档」中点击卡片右上角星标即可收藏。
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {starredFiles.map((entry) => renderRecentCard(entry, false))}
              </div>
            ))}
        </div>

        {/* Footer */}
        <div
          className="flex shrink-0 items-center justify-between border-t px-6 py-2.5 text-[11.5px]"
          style={{
            backgroundColor: "var(--bg-panel-subtle)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <label className="flex cursor-pointer items-center gap-2 select-none">
            <input
              type="checkbox"
              checked={showOnStartup}
              onChange={(e) => onToggleShowOnStartup(e.target.checked)}
              className="accent-blue-600"
            />
            <span>启动时显示欢迎主页</span>
          </label>
          <span style={{ color: "var(--text-muted)" }}>
            随时可点击左上角 🏠 按钮重新打开
          </span>
        </div>
      </div>
    </div>
  );
}
