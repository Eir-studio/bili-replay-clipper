import { useState } from "react";
import { relaunch } from "@tauri-apps/plugin-process";
import type { Update } from "@tauri-apps/plugin-updater";
import { ArrowDownToLine, Loader2, Sparkles, X } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";

type AppUpdateModalProps = {
  open: boolean;
  currentVersion: string;
  update: Update | null;
  onClose: () => void;
};

export function AppUpdateModal({
  open,
  currentVersion,
  update,
  onClose,
}: AppUpdateModalProps) {
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState("");

  if (!open || !update) return null;

  const handleInstall = async () => {
    setInstalling(true);
    setProgress(0);
    setStatusText("正在连接 GitHub Releases 下载更新包…");
    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength ?? 0;
          setStatusText("开始下载新版本安装包…");
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            const pct = Math.min(100, (downloadedBytes / totalBytes) * 100);
            setProgress(pct);
            setStatusText(
              `正在下载更新包（${(downloadedBytes / 1024 / 1024).toFixed(1)} / ${(totalBytes / 1024 / 1024).toFixed(1)} MB）…`,
            );
          } else {
            setStatusText(
              `正在下载更新包（${(downloadedBytes / 1024 / 1024).toFixed(1)} MB）…`,
            );
          }
        } else if (event.event === "Finished") {
          setProgress(100);
          setStatusText("下载完成，正在安装并准备重启…");
        }
      });
      showToast("更新安装完成，正在重启软件…", "success");
      await relaunch();
    } catch (err) {
      setInstalling(false);
      setStatusText("");
      showToast(`更新失败：${String(err)}`, "error");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!installing) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border p-5"
        style={{
          backgroundColor: "var(--bg-panel-elevated)",
          borderColor: "var(--border-strong)",
          boxShadow: "var(--shadow-lg)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent-text-active)",
              }}
            >
              <Sparkles className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3
                className="text-[15px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                发现新版本 v{update.version}
              </h3>
              <p
                className="text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                当前版本 v{currentVersion} · 来自 GitHub Releases 官方签发
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={installing}
            onClick={onClose}
            className="wb-btn-ghost flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border p-3 text-[12px] leading-relaxed"
          style={{
            backgroundColor: "var(--bg-panel-subtle)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {update.body?.trim() || "本次更新包含体验优化与问题修复。"}
        </div>

        {installing && (
          <div className="mt-3.5 space-y-1.5">
            <div
              className="flex items-center justify-between text-[11.5px]"
              style={{ color: "var(--accent-text-active)" }}
            >
              <span>{statusText}</span>
              <span>{progress.toFixed(0)}%</span>
            </div>
            <div
              className="h-2 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: "var(--bg-pill-track)" }}
            >
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.max(4, progress)}%`,
                  backgroundColor: "var(--accent)",
                }}
              />
            </div>
          </div>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={installing}
            onClick={onClose}
            className="wb-btn h-8 px-3.5"
          >
            稍后提醒
          </button>
          <button
            type="button"
            disabled={installing}
            onClick={() => void handleInstall()}
            className="wb-btn wb-btn-primary h-8 px-4"
          >
            {installing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ArrowDownToLine className="h-3.5 w-3.5" />
            )}
            <span>{installing ? "正在更新…" : "立即下载并重启更新"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
