import { useEffect, useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  QrCode,
  RefreshCw,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import {
  biliCancelUpload,
  biliExtractClipCover,
  biliFetchUploadPartitions,
  biliUploadVideo,
  isTauriRuntime,
  openPathDefault,
  toLocalVideoSrc,
} from "../io/tauriApi.ts";
import { useAppStore } from "../store/useAppStore.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";
import {
  formatSongTracklist,
  type BiliPartition,
  type BiliUploadLine,
  type BiliUploadResult,
  type HighlightClip,
  type ReplayVideo,
} from "../types/app.ts";

type Props = {
  open: boolean;
  video: ReplayVideo | null;
  clips: HighlightClip[];
  onClose: () => void;
};

export function BiliUploadModal({ open, video, clips, onClose }: Props) {
  const auth = useAppStore((s) => s.auth);
  const settings = useAppStore((s) => s.settings);
  const uploadProgress = useAppStore((s) => s.uploadProgress);
  const setQrModalOpen = useAppStore((s) => s.setQrModalOpen);
  const applyUploadResult = useAppStore((s) => s.applyUploadResult);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const isMultiPart = clips.length > 1;
  const isSongBatch = useMemo(
    () =>
      clips.some((c) => c.clipKind === "song") ||
      video?.analysisMode === "song_clips",
    [clips, video?.analysisMode],
  );

  const [taskId, setTaskId] = useState("");
  const [title, setTitle] = useState("");
  const [copyright, setCopyright] = useState<1 | 2>(2);
  const [source, setSource] = useState("");
  const [tid, setTid] = useState<number>(138);
  const [tag, setTag] = useState("");
  const [desc, setDesc] = useState("");
  const [noReprint, setNoReprint] = useState(false);
  const [line, setLine] = useState<BiliUploadLine>("auto");
  const [partTitles, setPartTitles] = useState<Record<string, string>>({});

  const [partitions, setPartitions] = useState<BiliPartition[]>([]);
  const [loadingPartitions, setLoadingPartitions] = useState(false);

  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [useAutoCover, setUseAutoCover] = useState(true);
  const [extractingCover, setExtractingCover] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<BiliUploadResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !video || clips.length === 0) return;

    const newTaskId = `up-${video.bvid}-${Date.now()}`;
    setTaskId(newTaskId);
    setResult(null);
    setErrorMsg(null);
    setUploading(false);

    const uploader = video.uploaderName || "主播";
    const defaultTitle = isMultiPart
      ? isSongBatch
        ? `【${uploader}】直播歌切合集（共${clips.length}首）`
        : `【${uploader}】直播精彩切片合集（${clips.length}P）`
      : isSongBatch
        ? `【${uploader}】${clips[0].summary}`
        : `${clips[0].summary}【${uploader}】`;
    setTitle(defaultTitle.slice(0, 80));

    setCopyright(settings.biliDefaultCopyright ?? 2);
    setSource(`https://www.bilibili.com/video/${video.bvid}`);
    setTid(isSongBatch ? 31 : settings.biliDefaultTid || 138);
    setNoReprint(false);
    setLine(settings.biliUploadLine || "auto");

    const defaultTags = isSongBatch
      ? ["直播歌切", "翻唱", uploader, "现场"].filter(Boolean)
      : ["直播切片", "录播", uploader, "名场面"].filter(Boolean);
    setTag(defaultTags.join(","));

    const lines = [`原直播回放：https://www.bilibili.com/video/${video.bvid}`];
    if (video.title) lines.push(`原标题：${video.title}`);
    if (isMultiPart && isSongBatch) {
      lines.push("", "【分P歌单时间轴】", formatSongTracklist(clips));
    }
    setDesc(lines.join("\n"));

    const initialPartTitles: Record<string, string> = {};
    for (const c of clips) {
      initialPartTitles[c.id] = c.summary;
    }
    setPartTitles(initialPartTitles);

    setCoverPath(null);
    setUseAutoCover(true);

    if (auth.loggedIn && isTauriRuntime()) {
      setLoadingPartitions(true);
      biliFetchUploadPartitions()
        .then((list) => {
          setPartitions(list);
          // Ensure selected tid exists in list
          const allIds = list.flatMap((p) => p.children.map((ch) => ch.id));
          if (allIds.length > 0 && !allIds.includes(isSongBatch ? 31 : settings.biliDefaultTid || 138)) {
            setTid(allIds[0]);
          }
        })
        .catch(() => {})
        .finally(() => setLoadingPartitions(false));
    }

    const firstFile = clips[0].outputPath;
    if (firstFile && isTauriRuntime()) {
      setExtractingCover(true);
      biliExtractClipCover(firstFile, settings)
        .then((p) => setCoverPath(p))
        .catch(() => {})
        .finally(() => setExtractingCover(false));
    }
  }, [open, video, clips, auth.loggedIn, isMultiPart, isSongBatch, settings]);

  if (!open || !video || clips.length === 0) return null;

  const progress = taskId ? uploadProgress[taskId] : undefined;

  const quickTags = isSongBatch
    ? ["直播歌切", "翻唱", "歌回", "音乐现场", video.uploaderName].filter(Boolean)
    : ["直播切片", "录播", "搞笑", "名场面", video.uploaderName].filter(Boolean);

  const appendTag = (t: string) => {
    const parts = tag
      .replace(/，/g, ",")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.includes(t)) {
      setTag([...parts, t].join(","));
    }
  };

  const handleReExtractCover = async () => {
    const firstFile = clips[0].outputPath;
    if (!firstFile) return;
    setExtractingCover(true);
    try {
      const p = await biliExtractClipCover(firstFile, settings);
      setCoverPath(p);
      setUseAutoCover(true);
    } catch (err) {
      showToast(`截帧失败：${String(err)}`, "error");
    } finally {
      setExtractingCover(false);
    }
  };

  const handlePickCover = async () => {
    if (!isTauriRuntime()) return;
    const chosen = await openDialog({
      multiple: false,
      filters: [{ name: "封面图片", extensions: ["jpg", "jpeg", "png", "webp"] }],
    });
    if (typeof chosen === "string" && chosen) {
      setCoverPath(chosen);
      setUseAutoCover(true);
    }
  };

  const handleSubmit = async () => {
    if (!auth.loggedIn) {
      setQrModalOpen(true);
      return;
    }
    const validParts = clips.filter((c) => Boolean(c.outputPath));
    if (validParts.length === 0) {
      showToast("没有已导出的切片视频文件", "warning");
      return;
    }

    setUploading(true);
    setErrorMsg(null);
    setResult(null);
    try {
      const res = await biliUploadVideo(
        {
          taskId,
          bvidSource: video.bvid,
          title,
          copyright,
          source,
          tid,
          tag,
          desc,
          dynamicText: "",
          coverPath: useAutoCover ? coverPath : null,
          autoCover: useAutoCover,
          noReprint: copyright === 1 && noReprint ? 1 : 0,
          line,
          parts: validParts.map((c) => ({
            clipId: c.id,
            filePath: c.outputPath!,
            partTitle: partTitles[c.id] || c.summary,
            partDesc: "",
          })),
        },
        settings,
      );
      setResult(res);
      applyUploadResult(video.bvid, res.clipIds, res.bvid, res.uploadedAt);
      showToast(`投稿成功！稿件号：${res.bvid}`, "success");
    } catch (err) {
      const msg = String(err);
      setErrorMsg(msg);
      showToast(msg, msg.includes("取消") ? "info" : "error");
    } finally {
      setUploading(false);
    }
  };

  const handleCancel = async () => {
    if (!taskId) return;
    await biliCancelUpload(taskId);
  };

  const titleLen = Array.from(title.trim()).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!uploading) onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: "var(--bg-panel-elevated)",
          borderColor: "var(--border-strong)",
          boxShadow: "var(--shadow-lg)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h3
              className="text-[14.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {isMultiPart
                ? `合集投稿到 B站（共 ${clips.length}P）`
                : "上传切片到 B站"}
            </h3>
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-pill-track)",
                color: "var(--text-muted)",
              }}
            >
              参考 biliup UPOS 协议
            </span>
          </div>
          <button
            type="button"
            disabled={uploading}
            onClick={onClose}
            className="wb-btn-ghost flex h-7 w-7 items-center justify-center rounded-md"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          {!auth.loggedIn ? (
            <div
              className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-6 text-center"
              style={{
                backgroundColor: "var(--warning-soft)",
                borderColor: "rgba(217, 119, 6, 0.35)",
              }}
            >
              <div className="text-[13px] font-medium" style={{ color: "var(--warning)" }}>
                投稿功能需要先扫码登录你的 B站账号
              </div>
              <button
                type="button"
                onClick={() => setQrModalOpen(true)}
                className="wb-btn wb-btn-primary h-8 px-4"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>打开扫码登录</span>
              </button>
            </div>
          ) : result ? (
            <div
              className="space-y-3 rounded-xl border p-5 text-center"
              style={{
                backgroundColor: "var(--success-soft)",
                borderColor: "rgba(5, 150, 105, 0.3)",
              }}
            >
              <CheckCircle2
                className="mx-auto h-10 w-10"
                style={{ color: "var(--success)" }}
              />
              <div
                className="text-[15px] font-semibold"
                style={{ color: "var(--success)" }}
              >
                投稿提交成功！
              </div>
              <div
                className="font-mono text-[13px]"
                style={{ color: "var(--text-primary)" }}
              >
                稿件 BV 号：{result.bvid || `av${result.aid}`}
              </div>
              <div className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                稿件已进入 B站审核队列，可点击下方按钮在浏览器中查看。
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void openPathDefault(result.url)}
                  className="wb-btn wb-btn-primary h-8 px-4"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>打开稿件页面</span>
                </button>
                <button type="button" onClick={onClose} className="wb-btn h-8 px-4">
                  完成
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Title */}
              <div>
                <div className="mb-1 flex items-center justify-between text-[12px]">
                  <label
                    className="font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    稿件标题
                  </label>
                  <span
                    className="font-mono text-[11px]"
                    style={{
                      color:
                        titleLen > 80 ? "var(--danger)" : "var(--text-muted)",
                    }}
                  >
                    {titleLen} / 80
                  </span>
                </div>
                <input
                  className="wb-input h-8"
                  value={title}
                  disabled={uploading}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="填写 B站稿件标题"
                />
              </div>

              {/* Cover preview + Copyright + Partition */}
              <div className="grid gap-3.5 sm:grid-cols-[200px_minmax(0,1fr)]">
                <div className="space-y-1.5">
                  <label
                    className="block text-[12px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    封面预览
                  </label>
                  <div
                    className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border"
                    style={{
                      backgroundColor: "var(--bg-pill-track)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    {extractingCover ? (
                      <Loader2 className="h-5 w-5 animate-spin opacity-60" />
                    ) : useAutoCover && coverPath ? (
                      <img
                        src={toLocalVideoSrc(coverPath)}
                        alt="封面预览"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1 text-[11px] opacity-60">
                        <ImageIcon className="h-4 w-4" />
                        <span>由 B站自动选帧</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={uploading || extractingCover}
                      onClick={() => void handleReExtractCover()}
                      className="wb-btn h-6 px-2 text-[11px]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>截帧</span>
                    </button>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => void handlePickCover()}
                      className="wb-btn h-6 px-2 text-[11px]"
                    >
                      <span>本地图</span>
                    </button>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => setUseAutoCover((v) => !v)}
                      className="wb-btn h-6 px-2 text-[11px]"
                    >
                      <span>{useAutoCover ? "清空" : "启用"}</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        className="mb-1 block text-[12px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        稿件类型
                      </label>
                      <select
                        className="wb-select h-8 w-full"
                        value={copyright}
                        disabled={uploading}
                        onChange={(e) =>
                          setCopyright(Number(e.target.value) === 1 ? 1 : 2)
                        }
                      >
                        <option value={2}>转载（推荐切片/歌切）</option>
                        <option value={1}>自制</option>
                      </select>
                    </div>

                    <div>
                      <label
                        className="mb-1 block text-[12px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        上传线路
                      </label>
                      <select
                        className="wb-select h-8 w-full"
                        value={line}
                        disabled={uploading}
                        onChange={(e) =>
                          setLine(e.target.value as BiliUploadLine)
                        }
                      >
                        <option value="auto">自动测速（推荐）</option>
                        <option value="bldsa">bldsa（B站自建）</option>
                        <option value="bda2">bda2（百度云）</option>
                        <option value="tx">tx（腾讯云）</option>
                        <option value="alia">alia（阿里云海外）</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label
                      className="mb-1 block text-[12px] font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      投稿分区 {loadingPartitions ? "（拉取中…）" : ""}
                    </label>
                    <select
                      className="wb-select h-8 w-full"
                      value={tid}
                      disabled={uploading}
                      onChange={(e) => setTid(Number(e.target.value))}
                    >
                      {partitions.length === 0 ? (
                        <>
                          <option value={31}>音乐 · 翻唱</option>
                          <option value={29}>音乐 · 音乐现场</option>
                          <option value={138}>生活 · 搞笑</option>
                          <option value={21}>生活 · 日常</option>
                          <option value={17}>游戏 · 单机游戏</option>
                          <option value={171}>游戏 · 电子竞技</option>
                        </>
                      ) : (
                        partitions.map((group) => (
                          <optgroup key={group.id} label={group.name}>
                            {group.children.map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                {group.name} · {ch.name}
                              </option>
                            ))}
                          </optgroup>
                        ))
                      )}
                    </select>
                  </div>

                  {copyright === 2 ? (
                    <div>
                      <label
                        className="mb-1 block text-[12px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        转载来源链接
                      </label>
                      <input
                        className="wb-input h-8 font-mono text-[11.5px]"
                        value={source}
                        disabled={uploading}
                        onChange={(e) => setSource(e.target.value)}
                      />
                    </div>
                  ) : (
                    <label className="flex cursor-pointer items-center gap-2 pt-1 text-[12px]">
                      <input
                        type="checkbox"
                        checked={noReprint}
                        disabled={uploading}
                        onChange={(e) => setNoReprint(e.target.checked)}
                        className="h-4 w-4 accent-blue-600"
                      />
                      <span style={{ color: "var(--text-secondary)" }}>
                        未经作者授权，禁止转载
                      </span>
                    </label>
                  )}
                </div>
              </div>

              {/* Tags */}
              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  视频标签（逗号分隔，最多 10 个）
                </label>
                <input
                  className="wb-input h-8"
                  value={tag}
                  disabled={uploading}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="直播歌切,翻唱,音乐"
                />
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {quickTags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      disabled={uploading}
                      onClick={() => appendTag(t)}
                      className="rounded-full border px-2 py-0.5 text-[10.5px] transition hover:opacity-80"
                      style={{
                        backgroundColor: "var(--bg-panel-subtle)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      + {t}
                    </button>
                  ))}
                </div>
              </div>

              {/* Description */}
              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  稿件简介
                </label>
                <textarea
                  rows={isMultiPart ? 4 : 2}
                  className="wb-textarea text-[12px]"
                  value={desc}
                  disabled={uploading}
                  onChange={(e) => setDesc(e.target.value)}
                />
              </div>

              {/* Multi-part list */}
              {isMultiPart && (
                <div
                  className="space-y-1.5 rounded-xl border p-3"
                  style={{
                    backgroundColor: "var(--bg-panel-subtle)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[11.5px] font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    分P标题清单（共 {clips.length}P）
                  </div>
                  <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                    {clips.map((c, i) => (
                      <div key={c.id} className="flex items-center gap-2">
                        <span
                          className="w-8 shrink-0 font-mono text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          P{i + 1}
                        </span>
                        <input
                          className="wb-input h-7 text-[11.5px]"
                          value={partTitles[c.id] ?? c.summary}
                          disabled={uploading}
                          onChange={(e) =>
                            setPartTitles((prev) => ({
                              ...prev,
                              [c.id]: e.target.value,
                            }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Upload progress */}
              {uploading && progress && (
                <div
                  className="space-y-1.5 rounded-lg border px-3 py-2.5"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    borderColor: "var(--accent-border)",
                  }}
                >
                  <div
                    className="flex items-center justify-between text-[12px]"
                    style={{ color: "var(--accent-text-active)" }}
                  >
                    <span>{progress.message}</span>
                    <span className="font-mono text-[11px]">
                      {progress.percent.toFixed(1)}%
                      {progress.speed ? ` · ${progress.speed}` : ""}
                    </span>
                  </div>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: "var(--bg-panel)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(3, Math.min(100, progress.percent))}%`,
                        backgroundColor: "var(--accent)",
                      }}
                    />
                  </div>
                </div>
              )}

              {errorMsg && (
                <div
                  className="rounded-lg border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: "var(--danger-soft)",
                    borderColor: "rgba(220, 38, 38, 0.25)",
                    color: "var(--danger)",
                  }}
                >
                  {errorMsg}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {auth.loggedIn && !result && (
          <div
            className="flex items-center justify-end gap-2 border-t px-5 py-3"
            style={{
              backgroundColor: "var(--bg-panel-subtle)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {uploading ? (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="wb-btn wb-btn-danger h-8 px-4"
              >
                <XCircle className="h-3.5 w-3.5" />
                <span>取消上传</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="wb-btn h-8 px-3.5"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  className="wb-btn wb-btn-primary h-8 px-4"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>
                    {isMultiPart
                      ? `开始上传并投稿（${clips.length}P）`
                      : "开始上传并投稿"}
                  </span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
