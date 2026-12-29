import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckSquare,
  Copy,
  ExternalLink,
  FileAudio,
  Film,
  FolderOpen,
  Headphones,
  Loader2,
  Music,
  Play,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { BiliUploadModal } from "../components/BiliUploadModal.tsx";
import {
  analyzeReplayHighlights,
  exportClips,
  openPathDefault,
  revealInExplorer,
  toLocalVideoSrc,
} from "../io/tauriApi.ts";
import { useAppStore } from "../store/useAppStore.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";
import {
  formatBytes,
  formatSec,
  formatSongTracklist,
  parseTimeText,
  previewClipFileName,
  type AnalysisMode,
  type HighlightClip,
} from "../types/app.ts";

export function ClipsWorkbenchView() {
  const videos = useAppStore((s) => s.videos);
  const settings = useAppStore((s) => s.settings);
  const selectedClipBvid = useAppStore((s) => s.selectedClipBvid);
  const analysisProgress = useAppStore((s) => s.analysisProgress);
  const clipProgress = useAppStore((s) => s.clipProgress);

  const setSelectedClipBvid = useAppStore((s) => s.setSelectedClipBvid);
  const setVideoHighlights = useAppStore((s) => s.setVideoHighlights);
  const updateHighlight = useAppStore((s) => s.updateHighlight);
  const removeHighlight = useAppStore((s) => s.removeHighlight);
  const applyExportResults = useAppStore((s) => s.applyExportResults);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>(
    settings.defaultAnalysisMode || "highlights",
  );
  const [extraHint, setExtraHint] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uploadClips, setUploadClips] = useState<HighlightClip[] | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const downloadedVideos = useMemo(
    () => videos.filter((v) => Boolean(v.localPath)),
    [videos],
  );

  const activeVideo = useMemo(() => {
    if (selectedClipBvid) {
      const hit = downloadedVideos.find((v) => v.bvid === selectedClipBvid);
      if (hit) return hit;
    }
    return downloadedVideos[0] ?? null;
  }, [downloadedVideos, selectedClipBvid]);

  useEffect(() => {
    if (activeVideo?.analysisMode) {
      setAnalysisMode(activeVideo.analysisMode);
    }
  }, [activeVideo?.bvid, activeVideo?.analysisMode]);

  const activeAiProg = activeVideo ? analysisProgress[activeVideo.bvid] : undefined;
  const activeClipProg = activeVideo ? clipProgress[activeVideo.bvid] : undefined;
  const selectedCount = activeVideo
    ? activeVideo.highlights.filter((c) => c.selected).length
    : 0;
  const exportedSelectedClips = activeVideo
    ? activeVideo.highlights.filter((c) => c.selected && Boolean(c.outputPath))
    : [];
  const isSongMode = analysisMode === "song_clips";
  const isAudioOnly = (settings.aiInputMode ?? "audio_only") !== "video_audio";

  const seekPreview = (sec: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, sec);
    void el.play().catch(() => {});
  };

  const handleAnalyze = async () => {
    if (!activeVideo || !activeVideo.localPath) return;
    if (
      settings.ai.provider !== "antigravity_cli" &&
      !settings.ai.apiKey.trim()
    ) {
      showToast("请先到「④ AI与下载设置」填写 AI API Key（或切换为反重力 CLI）", "warning");
      setActiveView("settings");
      return;
    }
    setAnalyzing(true);
    try {
      const highlights = await analyzeReplayHighlights({
        videoPath: activeVideo.localPath,
        bvid: activeVideo.bvid,
        cid: activeVideo.cid,
        videoTitle: activeVideo.title,
        durationSec: activeVideo.durationSec,
        settings,
        extraHint,
        analysisMode,
      });
      setVideoHighlights(activeVideo.bvid, highlights, analysisMode);
      showToast(
        isSongMode
          ? `AI 已识别出 ${highlights.length} 首歌曲`
          : `AI 已挑出 ${highlights.length} 个精彩片段`,
        "success",
      );
    } catch (err) {
      showToast(`分析失败：${String(err)}`, "error");
    } finally {
      setAnalyzing(false);
    }
  };

  const handleExport = async (singleClip?: HighlightClip, indexOffset?: number) => {
    if (!activeVideo || !activeVideo.localPath) return;
    const targets = singleClip
      ? [{ ...singleClip, selected: true }]
      : activeVideo.highlights;
    if (!targets.some((c) => c.selected)) {
      showToast("请先勾选要导出的片段", "warning");
      return;
    }
    const wantMp3 =
      isSongMode || targets.some((c) => c.clipKind === "song")
        ? Boolean(settings.exportSongMp3)
        : false;
    setExporting(true);
    try {
      const results = await exportClips({
        videoPath: activeVideo.localPath,
        bvid: activeVideo.bvid,
        uploaderName: activeVideo.uploaderName || "UP主",
        clips: targets,
        settings,
        indexOffset,
        exportMp3: wantMp3,
      });
      applyExportResults(activeVideo.bvid, results);
      showToast(
        wantMp3
          ? `已成功导出 ${results.length} 个切片及 MP3 纯音频`
          : `已成功剪出 ${results.length} 个无损切片`,
        "success",
      );
    } catch (err) {
      showToast(`切片失败：${String(err)}`, "error");
    } finally {
      setExporting(false);
    }
  };

  const handleCopyTracklist = async () => {
    if (!activeVideo || activeVideo.highlights.length === 0) return;
    const text = formatSongTracklist(activeVideo.highlights);
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制 B站时间轴歌单到剪贴板", "success");
    } catch {
      showToast("复制失败，请检查剪贴板权限", "error");
    }
  };

  const handleOpenClipsDir = async () => {
    const firstOutput = activeVideo?.highlights.find((c) => c.outputPath)?.outputPath;
    if (firstOutput) {
      await revealInExplorer(firstOutput).catch((e) =>
        showToast(String(e), "error"),
      );
      return;
    }
    if (settings.clipsDir) {
      await openPathDefault(settings.clipsDir).catch((e) =>
        showToast(String(e), "error"),
      );
    }
  };

  return (
    <div className="flex h-full w-full min-h-0 overflow-hidden">
      {/* Left Sidebar: Downloaded replays */}
      <aside
        className="flex w-[280px] shrink-0 flex-col border-r"
        style={{
          backgroundColor: "var(--bg-panel-subtle)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div
          className="border-b px-3.5 py-3 text-[12.5px] font-semibold"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          已下载录播（{downloadedVideos.length}）
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {downloadedVideos.length === 0 ? (
            <div
              className="mt-8 px-3 text-center text-[12px]"
              style={{ color: "var(--text-muted)" }}
            >
              还没有已下载的录播
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => setActiveView("accounts")}
                  className="wb-btn wb-btn-soft h-7 text-[11.5px]"
                >
                  去下载录播
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              {downloadedVideos.map((v) => {
                const active = activeVideo?.bvid === v.bvid;
                const exportedCount = v.highlights.filter((c) => c.outputPath).length;
                return (
                  <button
                    key={v.bvid}
                    type="button"
                    onClick={() => setSelectedClipBvid(v.bvid)}
                    className="w-full rounded-lg border p-2.5 text-left transition"
                    style={{
                      backgroundColor: active ? "var(--bg-panel)" : "transparent",
                      borderColor: active
                        ? "var(--accent-border)"
                        : "transparent",
                      boxShadow: active ? "var(--shadow-sm)" : "none",
                    }}
                  >
                    <div
                      className="line-clamp-2 text-[12px] font-medium leading-snug"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {v.title}
                    </div>
                    <div
                      className="mt-1 flex items-center justify-between text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <span>
                        {v.durationText} · {formatBytes(v.fileSizeBytes)}
                      </span>
                      <span
                        style={{
                          color:
                            v.highlights.length > 0
                              ? "var(--accent-text-active)"
                              : undefined,
                        }}
                      >
                        {v.highlights.length > 0
                          ? `${exportedCount}/${v.highlights.length} 已剪`
                          : "待分析"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <section
        className="flex min-w-0 flex-1 flex-col overflow-hidden"
        style={{ backgroundColor: "var(--bg-stage)" }}
      >
        {!activeVideo ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <div className="space-y-2">
              <Scissors
                className="mx-auto h-9 w-9 opacity-35"
                style={{ color: "var(--text-muted)" }}
              />
              <div
                className="text-[14px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                先在「① 账号与录播」下载一场录播
              </div>
              <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                下载完成后，这里会直接将视频交给 AI 挑选精彩片段，并保持原画面无损切出。
              </div>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mx-auto max-w-5xl space-y-4">
              {/* Top Video Preview + AI Controls */}
              <div
                className="grid gap-4 rounded-xl border p-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]"
                style={{
                  backgroundColor: "var(--bg-panel)",
                  borderColor: "var(--border-subtle)",
                  boxShadow: "var(--shadow-sm)",
                }}
              >
                <div className="overflow-hidden rounded-lg bg-black">
                  <video
                    key={activeVideo.bvid}
                    ref={videoRef}
                    controls
                    className="aspect-video w-full object-contain"
                    src={toLocalVideoSrc(activeVideo.localPath)}
                  />
                </div>

                <div className="flex flex-col justify-between gap-3">
                  <div>
                    <h2
                      className="line-clamp-2 text-[14.5px] font-semibold leading-snug"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {activeVideo.title}
                    </h2>
                    <div
                      className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <span>{activeVideo.uploaderName}</span>
                      <span>时长 {formatSec(activeVideo.durationSec)}</span>
                      <span>{formatBytes(activeVideo.fileSizeBytes)}</span>
                      <span
                        className="rounded px-1.5 py-0.5 text-[10.5px]"
                        style={{
                          backgroundColor: "var(--bg-pill-track)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        原画面无损 · 不加特效与字幕
                      </span>
                    </div>

                    {/* Mode & AI Input Switchers */}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <div
                        className="inline-flex rounded-lg border p-0.5"
                        style={{
                          backgroundColor: "var(--bg-pill-track)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setAnalysisMode("highlights")}
                          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition"
                          style={{
                            backgroundColor: !isSongMode
                              ? "var(--bg-panel)"
                              : "transparent",
                            color: !isSongMode
                              ? "var(--accent-text-active)"
                              : "var(--text-secondary)",
                            boxShadow: !isSongMode ? "var(--shadow-sm)" : "none",
                          }}
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>精彩切片</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setAnalysisMode("song_clips")}
                          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition"
                          style={{
                            backgroundColor: isSongMode
                              ? "var(--bg-panel)"
                              : "transparent",
                            color: isSongMode
                              ? "var(--violet)"
                              : "var(--text-secondary)",
                            boxShadow: isSongMode ? "var(--shadow-sm)" : "none",
                          }}
                        >
                          <Music className="h-3 w-3" />
                          <span>直播歌切</span>
                        </button>
                      </div>

                      <div
                        className="inline-flex rounded-lg border p-0.5"
                        style={{
                          backgroundColor: "var(--bg-pill-track)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => updateSettings({ aiInputMode: "audio_only" })}
                          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition"
                          style={{
                            backgroundColor: isAudioOnly
                              ? "var(--bg-panel)"
                              : "transparent",
                            color: isAudioOnly
                              ? "var(--success)"
                              : "var(--text-secondary)",
                            boxShadow: isAudioOnly ? "var(--shadow-sm)" : "none",
                          }}
                          title="跳过视频画面解码与传输，提速 3~5 倍，适合歌切/杂谈/吐槽/反应"
                        >
                          <Headphones className="h-3 w-3" />
                          <span>仅读音轨（极速）</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => updateSettings({ aiInputMode: "video_audio" })}
                          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition"
                          style={{
                            backgroundColor: !isAudioOnly
                              ? "var(--bg-panel)"
                              : "transparent",
                            color: !isAudioOnly
                              ? "var(--accent-text-active)"
                              : "var(--text-secondary)",
                            boxShadow: !isAudioOnly ? "var(--shadow-sm)" : "none",
                          }}
                          title="同时读取画面与音频，适合沉默秀操作或依赖画面字幕的录播"
                        >
                          <Film className="h-3 w-3" />
                          <span>音视频同看</span>
                        </button>
                      </div>
                    </div>

                    <div
                      className="mt-1.5 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {isAudioOnly
                        ? "当前仅提取轻量 MP3 音轨给 AI（不解视频帧，速度最快）；导出切片仍保持原片完整画面。"
                        : "当前同时压缩视频画面与音轨给 AI，适合沉默操作局或强依赖画面字幕/点歌单的场景。"}
                    </div>

                    <div className="mt-2.5">
                      <label
                        className="mb-1 block text-[11.5px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {isSongMode
                          ? "本场歌切补充说明（可选）"
                          : "本场 AI 挑选补充要求（可选）"}
                      </label>
                      <textarea
                        rows={2}
                        className="wb-textarea text-[12px]"
                        placeholder={
                          isSongMode
                            ? "例如：包含日文歌/吉他弹唱，留意右上角点歌单字幕（已启用 5 分钟宽重叠防截断）"
                            : "例如：重点挑出笑场、高能反杀或金句互动，每段 30~90 秒"
                        }
                        value={extraHint}
                        onChange={(e) => setExtraHint(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    {isSongMode && (
                      <label className="flex cursor-pointer items-center gap-2 text-[11.5px]">
                        <input
                          type="checkbox"
                          checked={Boolean(settings.exportSongMp3)}
                          onChange={(e) =>
                            updateSettings({ exportSongMp3: e.target.checked })
                          }
                          className="h-3.5 w-3.5 accent-violet-600"
                        />
                        <span style={{ color: "var(--text-secondary)" }}>
                          导出歌切时同时生成 320k MP3 纯音频
                        </span>
                      </label>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={analyzing || exporting}
                        onClick={() => void handleAnalyze()}
                        className="wb-btn wb-btn-primary h-8 px-3.5"
                      >
                        {analyzing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : isSongMode ? (
                          <Music className="h-3.5 w-3.5" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {analyzing
                            ? isSongMode
                              ? "AI 正在识曲…"
                              : "AI 正在看片…"
                            : isSongMode
                              ? "AI 识别全部歌曲"
                              : "AI 挑选精彩片段"}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={exporting || analyzing || selectedCount === 0}
                        onClick={() => void handleExport()}
                        className="wb-btn wb-btn-soft h-8 px-3.5"
                      >
                        {exporting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Scissors className="h-3.5 w-3.5" />
                        )}
                        <span>一键导出已选（{selectedCount}）</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleOpenClipsDir()}
                        className="wb-btn h-8 px-2.5"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>切片目录</span>
                      </button>
                    </div>

                    {activeAiProg && analyzing && (
                      <div
                        className="rounded-lg px-2.5 py-1.5 text-[11.5px]"
                        style={{
                          backgroundColor: "var(--violet-soft)",
                          color: "var(--violet)",
                        }}
                      >
                        {activeAiProg.message}
                      </div>
                    )}

                    {activeClipProg && exporting && (
                      <div
                        className="rounded-lg px-2.5 py-1.5 text-[11.5px]"
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent-text-active)",
                        }}
                      >
                        {activeClipProg.message}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Highlights List */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <span
                    className="text-[12.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {isSongMode
                      ? `识别歌曲清单（${activeVideo.highlights.length}）`
                      : `精彩片段清单（${activeVideo.highlights.length}）`}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeVideo.highlights.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleCopyTracklist()}
                        className="wb-btn h-7 px-2.5 text-[11.5px]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>复制 B站时间轴歌单</span>
                      </button>
                    )}
                    {exportedSelectedClips.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setUploadClips(exportedSelectedClips)}
                        className="wb-btn wb-btn-primary h-7 px-2.5 text-[11.5px]"
                      >
                        <Upload className="h-3 w-3" />
                        <span>
                          {exportedSelectedClips.length > 1
                            ? `合集投稿到 B站（${exportedSelectedClips.length}P）`
                            : "投稿到 B站"}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {activeVideo.highlights.length === 0 ? (
                  <div
                    className="rounded-xl border border-dashed p-10 text-center text-[12.5px]"
                    style={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-muted)",
                    }}
                  >
                    点击上方「AI 挑选精彩片段」，模型会自动看完视频并给出每段起止时间与简短概括。
                  </div>
                ) : (
                  activeVideo.highlights.map((clip, idx) => {
                    const dur = Math.max(0, clip.endSec - clip.startSec);
                    return (
                      <div
                        key={clip.id}
                        className="rounded-xl border p-3.5 transition"
                        style={{
                          backgroundColor: "var(--bg-panel)",
                          borderColor: clip.selected
                            ? "var(--border-strong)"
                            : "var(--border-subtle)",
                          opacity: clip.selected ? 1 : 0.72,
                          boxShadow: "var(--shadow-sm)",
                        }}
                      >
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              updateHighlight(activeVideo.bvid, clip.id, {
                                selected: !clip.selected,
                              })
                            }
                            className="mt-1 shrink-0"
                            style={{
                              color: clip.selected
                                ? "var(--accent)"
                                : "var(--text-muted)",
                            }}
                          >
                            {clip.selected ? (
                              <CheckSquare className="h-4 w-4" />
                            ) : (
                              <Square className="h-4 w-4" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                                style={{
                                  backgroundColor:
                                    clip.clipKind === "song"
                                      ? "var(--violet-soft)"
                                      : "var(--accent-soft)",
                                  color:
                                    clip.clipKind === "song"
                                      ? "var(--violet)"
                                      : "var(--accent-text-active)",
                                }}
                              >
                                {clip.clipKind === "song"
                                  ? `🎵 #${String(idx + 1).padStart(2, "0")}`
                                  : `#${String(idx + 1).padStart(2, "0")}`}
                              </span>
                              <input
                                className="wb-input min-w-[240px] flex-1 font-medium"
                                value={clip.summary}
                                onChange={(e) =>
                                  updateHighlight(activeVideo.bvid, clip.id, {
                                    summary: e.target.value,
                                  })
                                }
                                placeholder={
                                  clip.clipKind === "song"
                                    ? "输入歌名（将作为歌切文件名）"
                                    : "输入简短概括（将作为切片文件名）"
                                }
                              />
                              <span
                                className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                                style={{
                                  backgroundColor: "var(--warning-soft)",
                                  color: "var(--warning)",
                                }}
                              >
                                ★ {clip.score.toFixed(1)}
                              </span>
                              {clip.uploadedBvid && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void openPathDefault(
                                      `https://www.bilibili.com/video/${clip.uploadedBvid}`,
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10.5px] font-medium"
                                  style={{
                                    backgroundColor: "var(--success-soft)",
                                    color: "var(--success)",
                                  }}
                                >
                                  <span>已投 {clip.uploadedBvid}</span>
                                  <ExternalLink className="h-2.5 w-2.5" />
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[11.5px]">
                              <div className="flex items-center gap-1.5">
                                <span style={{ color: "var(--text-muted)" }}>起</span>
                                <input
                                  className="wb-input h-6 w-20 px-1.5 text-center font-mono text-[11.5px]"
                                  defaultValue={formatSec(clip.startSec)}
                                  key={`s-${clip.id}-${clip.startSec}`}
                                  onBlur={(e) => {
                                    const parsed = parseTimeText(e.target.value);
                                    if (parsed !== null && parsed < clip.endSec) {
                                      updateHighlight(activeVideo.bvid, clip.id, {
                                        startSec: parsed,
                                      });
                                    }
                                  }}
                                />
                                <span style={{ color: "var(--text-muted)" }}>止</span>
                                <input
                                  className="wb-input h-6 w-20 px-1.5 text-center font-mono text-[11.5px]"
                                  defaultValue={formatSec(clip.endSec)}
                                  key={`e-${clip.id}-${clip.endSec}`}
                                  onBlur={(e) => {
                                    const parsed = parseTimeText(e.target.value);
                                    if (parsed !== null && parsed > clip.startSec) {
                                      updateHighlight(activeVideo.bvid, clip.id, {
                                        endSec: parsed,
                                      });
                                    }
                                  }}
                                />
                                <span style={{ color: "var(--text-muted)" }}>
                                  （{dur} 秒）
                                </span>
                              </div>

                              <span
                                className="truncate font-mono text-[11px]"
                                style={{ color: "var(--text-muted)" }}
                                title="预计输出文件名"
                              >
                                文件名：{previewClipFileName(idx + 1, clip.summary)}
                              </span>
                            </div>

                            {clip.lyricsSnippet && (
                              <div
                                className="rounded-md px-2 py-1 text-[11.5px]"
                                style={{
                                  backgroundColor: "var(--violet-soft)",
                                  color: "var(--violet)",
                                }}
                              >
                                识别歌词：{clip.lyricsSnippet}
                              </div>
                            )}

                            {clip.reason && (
                              <div
                                className="text-[11.5px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {clip.clipKind === "song" ? "演唱说明：" : "理由："}
                                {clip.reason}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              <button
                                type="button"
                                onClick={() => seekPreview(clip.startSec)}
                                className="wb-btn h-7 px-2.5 text-[11.5px]"
                              >
                                <Play className="h-3 w-3" />
                                <span>跳到此处预览</span>
                              </button>
                              <button
                                type="button"
                                disabled={exporting}
                                onClick={() => void handleExport(clip, idx + 1)}
                                className="wb-btn wb-btn-soft h-7 px-2.5 text-[11.5px]"
                              >
                                <Scissors className="h-3 w-3" />
                                <span>单独剪出</span>
                              </button>
                              {clip.outputPath && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void revealInExplorer(clip.outputPath!).catch(
                                        (e) => showToast(String(e), "error"),
                                      )
                                    }
                                    className="wb-btn h-7 px-2.5 text-[11.5px]"
                                    style={{ color: "var(--success)" }}
                                  >
                                    <FolderOpen className="h-3 w-3" />
                                    <span>定位 MP4</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setUploadClips([clip])}
                                    className="wb-btn wb-btn-soft h-7 px-2.5 text-[11.5px]"
                                  >
                                    <Upload className="h-3 w-3" />
                                    <span>
                                      {clip.uploadedBvid ? "重新投稿" : "上传到 B站"}
                                    </span>
                                  </button>
                                </>
                              )}
                              {clip.audioOutputPath && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void revealInExplorer(clip.audioOutputPath!).catch(
                                      (e) => showToast(String(e), "error"),
                                    )
                                  }
                                  className="wb-btn h-7 px-2.5 text-[11.5px]"
                                  style={{ color: "var(--violet)" }}
                                >
                                  <FileAudio className="h-3 w-3" />
                                  <span>定位 MP3</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  removeHighlight(activeVideo.bvid, clip.id)
                                }
                                className="wb-btn wb-btn-ghost ml-auto h-7 px-2 text-[11.5px] hover:text-red-500"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>删除</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      <BiliUploadModal
        open={Boolean(uploadClips && uploadClips.length > 0)}
        video={activeVideo}
        clips={uploadClips ?? []}
        onClose={() => setUploadClips(null)}
      />
    </div>
  );
}
