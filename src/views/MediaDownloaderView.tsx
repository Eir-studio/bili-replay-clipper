import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Download,
  FileAudio,
  Film,
  FolderOpen,
  Link2,
  Loader2,
  Music,
  Play,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  cancelDownload,
  downloadMediaAsset,
  extractLocalAudioTrack,
  isTauriRuntime,
  mediaProbeUrl,
  openPathDefault,
  revealInExplorer,
} from "../io/tauriApi.ts";
import { useAppStore } from "../store/useAppStore.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";
import {
  formatBytes,
  formatSec,
  type AudioTrackFormat,
  type MediaDownloadMode,
  type MediaProbeInfo,
  type MediaQuality,
} from "../types/app.ts";

const MODE_LABELS: Record<MediaDownloadMode, string> = {
  video_muxed: "视频 + 音频 (MP4)",
  audio_only: "仅下载纯音轨",
  video_and_audio: "视频 + 独立音轨（双文件）",
  video_only: "仅无声视频轨",
};

export function MediaDownloaderView() {
  const settings = useAppStore((s) => s.settings);
  const mediaTasks = useAppStore((s) => s.mediaTasks);
  const mediaDownloadProgress = useAppStore((s) => s.mediaDownloadProgress);
  const upsertMediaTask = useAppStore((s) => s.upsertMediaTask);
  const updateMediaTask = useAppStore((s) => s.updateMediaTask);
  const removeMediaTask = useAppStore((s) => s.removeMediaTask);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [inputUrl, setInputUrl] = useState("");
  const [mode, setMode] = useState<MediaDownloadMode>("video_and_audio");
  const [quality, setQuality] = useState<MediaQuality>("1080p");
  const [audioFormat, setAudioFormat] = useState<AudioTrackFormat>("mp3");
  const [customOutputDir, setCustomOutputDir] = useState("");

  const [probing, setProbing] = useState(false);
  const [probeInfo, setProbeInfo] = useState<MediaProbeInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const [extractingLocal, setExtractingLocal] = useState(false);

  const effectiveOutputDir =
    customOutputDir.trim() ||
    (settings.downloadDir ? `${settings.downloadDir}\\音视频提取` : "");

  const needsVideoQuality = mode !== "audio_only";
  const needsAudioFormat = mode === "audio_only" || mode === "video_and_audio";

  const handlePickOutputDir = async () => {
    if (!isTauriRuntime()) return;
    const chosen = await openDialog({ directory: true, multiple: false });
    if (typeof chosen === "string" && chosen) {
      setCustomOutputDir(chosen);
    }
  };

  const handleProbe = async () => {
    if (!inputUrl.trim()) {
      showToast("请先输入视频链接或 B站 BV 号", "warning");
      return;
    }
    setProbing(true);
    setProbeInfo(null);
    try {
      const info = await mediaProbeUrl(inputUrl.trim(), settings);
      setProbeInfo(info);
      showToast(`已解析：${info.title}`, "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setProbing(false);
    }
  };

  const handleStartDownload = async () => {
    if (!inputUrl.trim()) {
      showToast("请先输入视频链接或 B站 BV 号", "warning");
      return;
    }
    const taskId = `media-${Date.now()}`;
    const rawInput = inputUrl.trim();
    setStarting(true);

    upsertMediaTask({
      id: taskId,
      input: rawInput,
      title: probeInfo?.title || rawInput,
      uploader: probeInfo?.uploader || "",
      thumbnail: probeInfo?.thumbnail || "",
      durationSec: probeInfo?.durationSec || 0,
      mode,
      quality,
      audioFormat,
      status: "downloading",
      videoPath: null,
      audioPath: null,
      videoSizeBytes: null,
      audioSizeBytes: null,
      errorMsg: null,
      createdAt: new Date().toISOString(),
    });

    try {
      const res = await downloadMediaAsset(
        {
          taskId,
          input: rawInput,
          mode,
          quality,
          audioFormat,
          outputDir: effectiveOutputDir,
        },
        settings,
      );
      updateMediaTask(taskId, {
        title: res.title,
        uploader: res.uploader,
        thumbnail: res.thumbnail,
        durationSec: res.durationSec,
        status: "done",
        videoPath: res.videoPath,
        audioPath: res.audioPath,
        videoSizeBytes: res.videoSizeBytes,
        audioSizeBytes: res.audioSizeBytes,
        errorMsg: null,
      });
      showToast(`下载完成：${res.title}`, "success");
    } catch (err) {
      const msg = String(err);
      updateMediaTask(taskId, {
        status: msg.includes("取消") ? "cancelled" : "error",
        errorMsg: msg,
      });
      showToast(msg, msg.includes("取消") ? "info" : "error");
    } finally {
      setStarting(false);
    }
  };

  const handleExtractLocal = async () => {
    if (!isTauriRuntime()) {
      showToast("请在桌面端中使用本地音轨提取", "info");
      return;
    }
    const selected = await openDialog({
      multiple: false,
      filters: [
        {
          name: "视频文件",
          extensions: ["mp4", "mkv", "mov", "flv", "webm", "avi"],
        },
      ],
    });
    if (!selected || typeof selected !== "string") return;

    const fileName = selected.split(/[/\\]/).pop() || selected;
    const taskId = `local-audio-${Date.now()}`;
    setExtractingLocal(true);
    upsertMediaTask({
      id: taskId,
      input: selected,
      title: `${fileName}（本地提取音轨）`,
      uploader: "本地文件",
      thumbnail: "",
      durationSec: 0,
      mode: "audio_only",
      quality: "best",
      audioFormat,
      status: "downloading",
      videoPath: selected,
      audioPath: null,
      videoSizeBytes: null,
      audioSizeBytes: null,
      errorMsg: null,
      createdAt: new Date().toISOString(),
    });

    try {
      const outPath = await extractLocalAudioTrack({
        videoPath: selected,
        audioFormat,
        outputDir: effectiveOutputDir || undefined,
        settings,
      });
      updateMediaTask(taskId, {
        status: "done",
        audioPath: outPath,
        errorMsg: null,
      });
      showToast("本地视频音轨提取完成！", "success");
    } catch (err) {
      const msg = String(err);
      updateMediaTask(taskId, {
        status: "error",
        errorMsg: msg,
      });
      showToast(msg, "error");
    } finally {
      setExtractingLocal(false);
    }
  };

  return (
    <div
      className="h-full w-full overflow-y-auto p-5"
      style={{ backgroundColor: "var(--bg-stage)" }}
    >
      <div className="mx-auto max-w-4xl space-y-4">
        {/* Main Download Card */}
        <section
          className="space-y-4 rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-panel)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                className="text-[15px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                视频与独立音轨下载 / 提取
              </h2>
              <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                支持粘贴 B站 BV 号、视频链接，或任意 yt-dlp 支持的视频网址；也可直接从本地视频提取纯音轨
              </p>
            </div>
            <button
              type="button"
              disabled={extractingLocal}
              onClick={() => void handleExtractLocal()}
              className="wb-btn wb-btn-soft h-8 shrink-0 px-3"
            >
              {extractingLocal ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileAudio className="h-3.5 w-3.5" />
              )}
              <span>从本地视频提取音轨</span>
            </button>
          </div>

          {/* URL input row */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[260px] flex-1">
              <Link2
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                className="wb-input h-9 pl-8 text-[12.5px]"
                placeholder="输入 B站 BV 号或完整视频链接（https://...）"
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleProbe();
                }}
              />
            </div>
            <button
              type="button"
              disabled={probing}
              onClick={() => void handleProbe()}
              className="wb-btn h-9 shrink-0 px-3.5"
            >
              {probing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              <span>解析信息</span>
            </button>
            <button
              type="button"
              disabled={starting}
              onClick={() => void handleStartDownload()}
              className="wb-btn wb-btn-primary h-9 shrink-0 px-4"
            >
              {starting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>开始下载</span>
            </button>
          </div>

          {/* Mode + Quality + Format + Output dir */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label
                className="mb-1 block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                下载内容
              </label>
              <select
                className="wb-select h-8 w-full text-[12px]"
                value={mode}
                onChange={(e) => setMode(e.target.value as MediaDownloadMode)}
              >
                <option value="video_and_audio">视频 + 独立音轨（双文件）</option>
                <option value="video_muxed">完整视频（MP4 含声音）</option>
                <option value="audio_only">仅下载纯音轨</option>
                <option value="video_only">仅下载无声视频轨</option>
              </select>
            </div>

            {needsVideoQuality && (
              <div>
                <label
                  className="mb-1 block text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  视频画质
                </label>
                <select
                  className="wb-select h-8 w-full text-[12px]"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as MediaQuality)}
                >
                  <option value="best">最高可用画质</option>
                  <option value="2160p">4K（2160P）</option>
                  <option value="1080p">1080P（推荐）</option>
                  <option value="720p">720P（更省空间）</option>
                </select>
              </div>
            )}

            {needsAudioFormat && (
              <div>
                <label
                  className="mb-1 block text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  音轨格式
                </label>
                <select
                  className="wb-select h-8 w-full text-[12px]"
                  value={audioFormat}
                  onChange={(e) =>
                    setAudioFormat(e.target.value as AudioTrackFormat)
                  }
                >
                  <option value="mp3">MP3（320kbps 通用）</option>
                  <option value="m4a">M4A（原声直出 / AAC）</option>
                  <option value="flac">FLAC（无损压缩）</option>
                  <option value="wav">WAV（无损未压缩）</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span
              className="shrink-0 text-[11.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              输出目录：
            </span>
            <input
              className="wb-input h-7 flex-1 font-mono text-[11.5px]"
              value={effectiveOutputDir}
              onChange={(e) => setCustomOutputDir(e.target.value)}
              placeholder="默认保存到 下载目录\音视频提取"
            />
            <button
              type="button"
              onClick={() => void handlePickOutputDir()}
              className="wb-btn h-7 shrink-0 px-2.5 text-[11.5px]"
            >
              <FolderOpen className="h-3 w-3" />
              <span>浏览</span>
            </button>
          </div>

          {/* Probe preview */}
          {probeInfo && (
            <div
              className="flex gap-3.5 rounded-xl border p-3"
              style={{
                backgroundColor: "var(--bg-panel-subtle)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {probeInfo.thumbnail ? (
                <img
                  src={probeInfo.thumbnail}
                  alt={probeInfo.title}
                  referrerPolicy="no-referrer"
                  className="h-20 w-36 shrink-0 rounded-lg object-cover"
                />
              ) : (
                <div
                  className="flex h-20 w-36 shrink-0 items-center justify-center rounded-lg text-[11px] opacity-60"
                  style={{ backgroundColor: "var(--bg-pill-track)" }}
                >
                  无封面
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <div
                  className="line-clamp-2 text-[13px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {probeInfo.title}
                </div>
                <div
                  className="flex flex-wrap items-center gap-x-3 text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>{probeInfo.uploader}</span>
                  <span>时长 {probeInfo.durationText}</span>
                  {probeInfo.extractor && <span>来源 {probeInfo.extractor}</span>}
                </div>
                {probeInfo.availableHeights.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {probeInfo.availableHeights.slice(0, 6).map((h) => (
                      <span
                        key={h}
                        className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent-text-active)",
                        }}
                      >
                        {h}p
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Tasks history */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <span
              className="text-[12.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              下载与音轨提取记录（{mediaTasks.length}）
            </span>
            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              仅 B站链接会自动携带扫码登录 Cookie，保护你的账号安全
            </span>
          </div>

          {mediaTasks.length === 0 ? (
            <div
              className="rounded-xl border border-dashed p-10 text-center text-[12.5px]"
              style={{
                backgroundColor: "var(--bg-panel)",
                borderColor: "var(--border-strong)",
                color: "var(--text-muted)",
              }}
            >
              粘贴链接并点击「开始下载」，或点击右上角「从本地视频提取音轨」。
            </div>
          ) : (
            <div className="space-y-2.5">
              {mediaTasks.map((task) => {
                const prog = mediaDownloadProgress[task.id];
                const isRunning = task.status === "downloading";
                return (
                  <div
                    key={task.id}
                    className="space-y-2 rounded-xl border p-3.5"
                    style={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      boxShadow: "var(--shadow-sm)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                            style={{
                              backgroundColor:
                                task.mode === "audio_only"
                                  ? "var(--violet-soft)"
                                  : "var(--accent-soft)",
                              color:
                                task.mode === "audio_only"
                                  ? "var(--violet)"
                                  : "var(--accent-text-active)",
                            }}
                          >
                            {task.mode === "audio_only" ? (
                              <Music className="h-3 w-3" />
                            ) : (
                              <Film className="h-3 w-3" />
                            )}
                            <span>{MODE_LABELS[task.mode]}</span>
                          </span>
                          <span
                            className="truncate text-[13px] font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {task.title}
                          </span>
                        </div>
                        <div
                          className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {task.uploader && <span>{task.uploader}</span>}
                          {task.durationSec > 0 && (
                            <span>{formatSec(task.durationSec)}</span>
                          )}
                          {task.videoSizeBytes ? (
                            <span>视频 {formatBytes(task.videoSizeBytes)}</span>
                          ) : null}
                          {task.audioSizeBytes ? (
                            <span>音轨 {formatBytes(task.audioSizeBytes)}</span>
                          ) : null}
                          {task.status === "done" && (
                            <span style={{ color: "var(--success)" }}>已完成</span>
                          )}
                          {task.status === "cancelled" && <span>已取消</span>}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => removeMediaTask(task.id)}
                        className="wb-btn-ghost flex h-7 w-7 shrink-0 items-center justify-center rounded hover:text-red-500"
                        title="移除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {isRunning && (
                      <div className="space-y-1">
                        <div
                          className="flex items-center justify-between text-[11px]"
                          style={{ color: "var(--accent-text-active)" }}
                        >
                          <span>{prog?.message || "正在下载处理…"}</span>
                          <span>
                            {prog ? `${prog.percent.toFixed(1)}%` : "0%"}
                            {prog?.speed ? ` · ${prog.speed}` : ""}
                            {prog?.eta ? ` · 剩余 ${prog.eta}` : ""}
                          </span>
                        </div>
                        <div
                          className="h-1.5 w-full overflow-hidden rounded-full"
                          style={{ backgroundColor: "var(--bg-pill-track)" }}
                        >
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.max(3, Math.min(100, prog?.percent ?? 0))}%`,
                              backgroundColor: "var(--accent)",
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {task.status === "error" && task.errorMsg && (
                      <div
                        className="truncate text-[11.5px]"
                        style={{ color: "var(--danger)" }}
                        title={task.errorMsg}
                      >
                        {task.errorMsg}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {isRunning ? (
                        <button
                          type="button"
                          onClick={() => void cancelDownload(task.id)}
                          className="wb-btn wb-btn-danger h-7 px-2.5 text-[11.5px]"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>取消下载</span>
                        </button>
                      ) : (
                        <>
                          {task.videoPath && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void revealInExplorer(task.videoPath!).catch(
                                    (e) => showToast(String(e), "error"),
                                  )
                                }
                                className="wb-btn h-7 px-2.5 text-[11.5px]"
                              >
                                <FolderOpen className="h-3 w-3" />
                                <span>定位视频</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void openPathDefault(task.videoPath!).catch(
                                    (e) => showToast(String(e), "error"),
                                  )
                                }
                                className="wb-btn h-7 px-2.5 text-[11.5px]"
                              >
                                <Play className="h-3 w-3" />
                                <span>播放视频</span>
                              </button>
                            </>
                          )}
                          {task.audioPath && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void revealInExplorer(task.audioPath!).catch(
                                    (e) => showToast(String(e), "error"),
                                  )
                                }
                                className="wb-btn wb-btn-soft h-7 px-2.5 text-[11.5px]"
                              >
                                <FileAudio className="h-3 w-3" />
                                <span>定位音轨</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void openPathDefault(task.audioPath!).catch(
                                    (e) => showToast(String(e), "error"),
                                  )
                                }
                                className="wb-btn h-7 px-2.5 text-[11.5px]"
                              >
                                <Music className="h-3 w-3" />
                                <span>试听音轨</span>
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
