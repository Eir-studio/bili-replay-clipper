import { useEffect, useMemo, useState } from "react";
import {
  Download,
  FileAudio,
  FolderOpen,
  Link2,
  Loader2,
  LogOut,
  Music,
  Plus,
  QrCode,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  UserPlus,
  XCircle,
} from "lucide-react";
import {
  analyzeReplayHighlights,
  biliAddAccount,
  biliFetchAccountCollections,
  biliFetchAccountVideos,
  biliFetchSingleVideo,
  biliLogout,
  cancelDownload,
  downloadReplay,
  exportClips,
  extractLocalAudioTrack,
  installMissingTools,
  revealInExplorer,
  subscribeToolsInstallProgress,
} from "../io/tauriApi.ts";
import { useAppStore } from "../store/useAppStore.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";
import {
  formatBytes,
  formatPubDate,
  type AnalysisMode,
  type BiliAccount,
  type ReplayVideo,
  type ToolInstallProgressEvent,
} from "../types/app.ts";

export function AccountsReplaysView() {
  const auth = useAppStore((s) => s.auth);
  const accounts = useAppStore((s) => s.accounts);
  const videos = useAppStore((s) => s.videos);
  const settings = useAppStore((s) => s.settings);
  const tools = useAppStore((s) => s.tools);
  const setTools = useAppStore((s) => s.setTools);
  const selectedAccountUid = useAppStore((s) => s.selectedAccountUid);
  const downloadProgress = useAppStore((s) => s.downloadProgress);
  const analysisProgress = useAppStore((s) => s.analysisProgress);

  const setQrModalOpen = useAppStore((s) => s.setQrModalOpen);
  const setAuth = useAppStore((s) => s.setAuth);
  const setSelectedAccountUid = useAppStore((s) => s.setSelectedAccountUid);
  const setSelectedClipBvid = useAppStore((s) => s.setSelectedClipBvid);
  const upsertAccount = useAppStore((s) => s.upsertAccount);
  const removeAccount = useAppStore((s) => s.removeAccount);
  const updateAccountSyncTime = useAppStore((s) => s.updateAccountSyncTime);
  const updateAccountMeta = useAppStore((s) => s.updateAccountMeta);
  const replaceAccountVideos = useAppStore((s) => s.replaceAccountVideos);
  const upsertSingleVideo = useAppStore((s) => s.upsertSingleVideo);
  const updateVideo = useAppStore((s) => s.updateVideo);
  const setVideoHighlights = useAppStore((s) => s.setVideoHighlights);
  const applyExportResults = useAppStore((s) => s.applyExportResults);

  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [accountInput, setAccountInput] = useState("");
  const [keywordInput, setKeywordInput] = useState("");
  const [addingAccount, setAddingAccount] = useState(false);

  const [syncingUid, setSyncingUid] = useState<string | null>(null);
  const [pageByUid, setPageByUid] = useState<Record<string, number>>({});
  const [keywordDraft, setKeywordDraft] = useState("");
  const [singleBvInput, setSingleBvInput] = useState("");
  const [importingBv, setImportingBv] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");
  const [installingTools, setInstallingTools] = useState(false);
  const [installProg, setInstallProg] = useState<ToolInstallProgressEvent | null>(
    null,
  );
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>(
    settings.defaultAnalysisMode || "highlights",
  );
  const [extractingBvid, setExtractingBvid] = useState<string | null>(null);

  useEffect(() => {
    let unsub: (() => void) | null = null;
    subscribeToolsInstallProgress((ev) => setInstallProg(ev)).then((fn) => {
      unsub = fn;
    });
    return () => {
      if (unsub) unsub();
    };
  }, []);

  const missingCoreTools = useMemo(
    () =>
      tools.filter(
        (t) =>
          (t.name === "yt-dlp" || t.name === "ffmpeg" || t.name === "ffprobe") &&
          !t.found,
      ),
    [tools],
  );

  const handleInstallMissingTools = async () => {
    setInstallingTools(true);
    setInstallProg({
      tool: "init",
      stage: "downloading",
      percent: 0,
      message: "正在准备下载缺失的依赖组件…",
    });
    try {
      const updated = await installMissingTools(settings);
      setTools(updated);
      showToast("依赖组件已全部配置完成！", "success");
    } catch (err) {
      showToast(`自动配置失败：${String(err)}`, "error");
    } finally {
      setInstallingTools(false);
    }
  };

  const activeAccount = useMemo(
    () => accounts.find((a) => a.uid === selectedAccountUid) ?? null,
    [accounts, selectedAccountUid],
  );

  useEffect(() => {
    setKeywordDraft(activeAccount?.keywordFilter ?? "");
  }, [activeAccount?.uid, activeAccount?.keywordFilter]);

  const visibleVideos = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return videos.filter((v) => {
      if (selectedAccountUid && v.uid !== selectedAccountUid) return false;
      if (q && !v.title.toLowerCase().includes(q) && !v.bvid.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [videos, selectedAccountUid, searchFilter]);

  const handleLogout = async () => {
    await biliLogout();
    setAuth({
      loggedIn: false,
      mid: "",
      uname: "",
      face: "",
      vipStatus: 0,
      updatedAt: "",
    });
    showToast("已退出 B站登录", "info");
  };

  const handleSyncAccount = async (
    acc: BiliAccount,
    opts?: {
      page?: number;
      append?: boolean;
      overrideSourceKind?: "all" | "series" | "season";
      overrideSourceId?: string;
      overrideSourceName?: string;
      overrideKeyword?: string;
    },
  ) => {
    const page = opts?.page ?? 1;
    const append = opts?.append ?? false;
    setSyncingUid(acc.uid);
    try {
      let sourceKind = opts?.overrideSourceKind ?? acc.sourceKind ?? "all";
      let sourceId = opts?.overrideSourceId ?? acc.sourceId ?? "";
      let sourceName = opts?.overrideSourceName ?? acc.sourceName ?? "全部投稿";
      let keyword =
        opts?.overrideKeyword !== undefined
          ? opts.overrideKeyword
          : acc.keywordFilter;

      // Auto-upgrade legacy accounts to discover their "直播回放" series
      if (
        !opts?.overrideSourceKind &&
        page === 1 &&
        (!acc.collections || acc.collections.length === 0)
      ) {
        const cols = await biliFetchAccountCollections(acc.uid);
        if (cols.length > 0) {
          const replayCol = cols.find(
            (c) =>
              c.name.includes("直播回放") ||
              c.name.includes("回放") ||
              c.name.includes("录播"),
          );
          if (replayCol && sourceKind === "all") {
            sourceKind = replayCol.kind;
            sourceId = replayCol.id;
            sourceName = replayCol.name;
            if (keyword === "录播") {
              keyword = "";
              setKeywordDraft("");
            }
          }
          updateAccountMeta(acc.uid, {
            collections: cols,
            sourceKind,
            sourceId,
            sourceName,
            keywordFilter: keyword,
          });
        }
      }

      const list = await biliFetchAccountVideos({
        uid: acc.uid,
        sourceKind,
        sourceId,
        uploaderName: acc.name,
        keyword,
        ytdlpPath: settings.ytdlpPath,
        page,
        limit: 24,
      });
      replaceAccountVideos(acc.uid, list, append);
      setPageByUid((prev) => ({ ...prev, [acc.uid]: page }));
      updateAccountSyncTime(acc.uid, new Date().toISOString());
      showToast(
        append
          ? `已追加 ${list.length} 条视频`
          : `已拉取 ${list.length} 条视频（${sourceName}）`,
        "success",
      );
    } catch (err) {
      showToast(`拉取失败：${String(err)}`, "error");
    } finally {
      setSyncingUid(null);
    }
  };

  const handleAddAccount = async () => {
    if (!accountInput.trim()) {
      showToast("请输入 UP主 UID、空间链接或直播回放系列链接", "warning");
      return;
    }
    setAddingAccount(true);
    try {
      const acc = await biliAddAccount(
        accountInput.trim(),
        keywordInput.trim(),
        settings.ytdlpPath,
      );
      upsertAccount(acc);
      setKeywordDraft(acc.keywordFilter);
      setAccountInput("");
      showToast(
        `已添加 ${acc.name}（来源：${acc.sourceName || "全部投稿"}）`,
        "success",
      );
      await handleSyncAccount(acc, { page: 1, append: false });
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setAddingAccount(false);
    }
  };

  const handleImportSingleBv = async () => {
    if (!singleBvInput.trim()) return;
    setImportingBv(true);
    try {
      const video = await biliFetchSingleVideo(
        singleBvInput.trim(),
        settings.ytdlpPath,
      );
      upsertSingleVideo(video);
      setSingleBvInput("");
      setSelectedAccountUid(null);
      showToast(`已导入：${video.title}`, "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setImportingBv(false);
    }
  };

  const runAiAndOptionallyClip = async (
    video: ReplayVideo,
    localPath: string,
    durationSec: number,
    autoExport: boolean,
  ) => {
    if (
      settings.ai.provider !== "antigravity_cli" &&
      !settings.ai.apiKey.trim()
    ) {
      showToast("尚未配置 AI API Key，请先到「④ AI与下载设置」填写或切换为反重力 CLI", "warning");
      setActiveView("settings");
      return;
    }
    const isSong = analysisMode === "song_clips";
    try {
      const highlights = await analyzeReplayHighlights({
        videoPath: localPath,
        bvid: video.bvid,
        cid: video.cid,
        videoTitle: video.title,
        durationSec,
        settings,
        extraHint: "",
        analysisMode,
      });
      setVideoHighlights(video.bvid, highlights, analysisMode);
      setSelectedClipBvid(video.bvid);
      showToast(
        isSong
          ? `AI 已识别出 ${highlights.length} 首歌曲`
          : `AI 已挑出 ${highlights.length} 个精彩片段`,
        "success",
      );

      if (autoExport && highlights.length > 0) {
        const exported = await exportClips({
          videoPath: localPath,
          bvid: video.bvid,
          uploaderName: video.uploaderName || "UP主",
          clips: highlights,
          settings,
          exportMp3: isSong && Boolean(settings.exportSongMp3),
        });
        applyExportResults(video.bvid, exported);
        showToast(`已完成 ${exported.length} 个切片导出`, "success");
      }
      setActiveView("clips");
    } catch (err) {
      showToast(`AI 分析/切片失败：${String(err)}`, "error");
    }
  };

  const handleExtractAudioFromReplay = async (video: ReplayVideo) => {
    if (!video.localPath) return;
    setExtractingBvid(video.bvid);
    try {
      const outPath = await extractLocalAudioTrack({
        videoPath: video.localPath,
        audioFormat: "mp3",
        settings,
      });
      showToast("音轨已提取为 MP3，正在定位文件", "success");
      await revealInExplorer(outPath);
    } catch (err) {
      showToast(`提取音轨失败：${String(err)}`, "error");
    } finally {
      setExtractingBvid(null);
    }
  };

  const handleDownload = async (video: ReplayVideo, forceAutoAiClip = false) => {
    updateVideo(video.bvid, { downloadStatus: "downloading", errorMsg: null });
    try {
      const res = await downloadReplay(
        video.bvid,
        video.uploaderName || activeAccount?.name || "UP主",
        settings,
      );
      updateVideo(video.bvid, {
        downloadStatus: "downloaded",
        localPath: res.localPath,
        fileSizeBytes: res.fileSizeBytes,
        durationSec: res.durationSec || video.durationSec,
        errorMsg: null,
      });
      setSelectedClipBvid(video.bvid);
      showToast(`下载完成：${video.title}`, "success");

      if (forceAutoAiClip || settings.autoAnalyzeAndClip) {
        await runAiAndOptionallyClip(
          video,
          res.localPath,
          res.durationSec || video.durationSec,
          true,
        );
      }
    } catch (err) {
      const msg = String(err);
      updateVideo(video.bvid, {
        downloadStatus: msg.includes("取消") ? "cancelled" : "error",
        errorMsg: msg,
      });
      showToast(msg, msg.includes("取消") ? "info" : "error");
    }
  };

  const handleCancel = async (bvid: string) => {
    await cancelDownload(bvid);
  };

  return (
    <div className="flex h-full w-full min-h-0 overflow-hidden">
      {/* Left Sidebar: B站登录 + UP主列表 */}
      <aside
        className="flex w-[288px] shrink-0 flex-col border-r"
        style={{
          backgroundColor: "var(--bg-panel-subtle)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {/* B站 Login Status Card */}
        <div
          className="border-b p-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {auth.loggedIn ? (
            <div
              className="flex items-center justify-between gap-2.5 rounded-xl border p-2.5"
              style={{
                backgroundColor: "var(--bg-panel)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                {auth.face ? (
                  <img
                    src={auth.face}
                    alt={auth.uname}
                    referrerPolicy="no-referrer"
                    className="h-9 w-9 shrink-0 rounded-full border object-cover"
                    style={{ borderColor: "var(--border-subtle)" }}
                  />
                ) : (
                  <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
                    style={{
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--accent-text-active)",
                    }}
                  >
                    B
                  </div>
                )}
                <div className="min-w-0">
                  <div
                    className="truncate text-[12.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {auth.uname}
                  </div>
                  <div
                    className="truncate text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    UID: {auth.mid}
                  </div>
                </div>
              </div>
              <button
                type="button"
                title="退出登录"
                onClick={() => void handleLogout()}
                className="wb-btn-ghost flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setQrModalOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-2.5 text-[12.5px] font-medium transition hover:opacity-90"
              style={{
                backgroundColor: "var(--accent-soft)",
                borderColor: "var(--accent-border)",
                color: "var(--accent-text-active)",
              }}
            >
              <QrCode className="h-4 w-4" />
              <span>扫码登录 B站账号</span>
            </button>
          )}
        </div>

        {/* Add UP主 Form */}
        <div
          className="space-y-2 border-b p-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div
            className="flex items-center gap-1.5 text-[12px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>添加 UP主 / 录播组</span>
          </div>
          <input
            className="wb-input"
            placeholder="UID / 空间链接 / 直播回放系列链接"
            value={accountInput}
            onChange={(e) => setAccountInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleAddAccount();
            }}
          />
          <div className="flex items-center gap-2">
            <input
              className="wb-input"
              placeholder="标题关键词（可选，留空看全部）"
              value={keywordInput}
              onChange={(e) => setKeywordInput(e.target.value)}
            />
            <button
              type="button"
              disabled={addingAccount}
              onClick={() => void handleAddAccount()}
              className="wb-btn wb-btn-primary shrink-0 px-3"
            >
              {addingAccount ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>添加</span>
            </button>
          </div>
        </div>

        {/* Accounts List */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          <button
            type="button"
            onClick={() => setSelectedAccountUid(null)}
            className="mb-1.5 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] transition"
            style={{
              backgroundColor:
                selectedAccountUid === null ? "var(--accent-soft)" : "transparent",
              color:
                selectedAccountUid === null
                  ? "var(--accent-text-active)"
                  : "var(--text-secondary)",
              fontWeight: selectedAccountUid === null ? 600 : 400,
            }}
          >
            <span>全部录播视频</span>
            <span className="text-[11px] opacity-75">{videos.length}</span>
          </button>

          {accounts.length === 0 ? (
            <div
              className="mt-8 px-3 text-center text-[12px]"
              style={{ color: "var(--text-muted)" }}
            >
              尚未添加关注账号
              <div className="mt-1 text-[11px]">在上方输入 UID 或空间链接即可添加</div>
            </div>
          ) : (
            <div className="space-y-1">
              {accounts.map((acc) => {
                const active = selectedAccountUid === acc.uid;
                const count = videos.filter((v) => v.uid === acc.uid).length;
                const isSyncing = syncingUid === acc.uid;
                return (
                  <div
                    key={acc.uid}
                    onClick={() => {
                      setSelectedAccountUid(acc.uid);
                      setKeywordDraft(acc.keywordFilter || "");
                    }}
                    className="group flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition"
                    style={{
                      backgroundColor: active
                        ? "var(--bg-panel)"
                        : "transparent",
                      borderColor: active
                        ? "var(--accent-border)"
                        : "transparent",
                      boxShadow: active ? "var(--shadow-sm)" : "none",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {acc.face ? (
                        <img
                          src={acc.face}
                          alt={acc.name}
                          referrerPolicy="no-referrer"
                          className="h-7 w-7 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold"
                          style={{
                            backgroundColor: "var(--bg-pill-track)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {acc.name.slice(0, 1)}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div
                          className="truncate text-[12.5px] font-medium"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {acc.name}
                        </div>
                        <div
                          className="truncate text-[10.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {acc.sourceName && acc.sourceKind !== "all"
                            ? `${acc.sourceName}`
                            : acc.keywordFilter
                              ? `筛选：${acc.keywordFilter}`
                              : "全部投稿"}
                          {" · "}
                          {count} 条
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                      <button
                        type="button"
                        title="刷新该 UP主投稿"
                        disabled={isSyncing}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleSyncAccount(acc, { page: 1, append: false });
                        }}
                        className="wb-btn-ghost flex h-6 w-6 items-center justify-center rounded"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${isSyncing ? "animate-spin" : ""}`}
                        />
                      </button>
                      <button
                        type="button"
                        title="移除账号"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeAccount(acc.uid);
                        }}
                        className="wb-btn-ghost flex h-6 w-6 items-center justify-center rounded hover:text-red-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content: Video list */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {missingCoreTools.length > 0 && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-[12px]"
            style={{
              backgroundColor: "var(--warning-soft)",
              borderColor: "rgba(217, 119, 6, 0.25)",
              color: "var(--warning)",
            }}
          >
            <span>
              {installingTools && installProg
                ? `${installProg.message}（${installProg.percent.toFixed(0)}%）`
                : `首次使用检测到缺少组件：${missingCoreTools.map((t) => t.name).join("、")}，点击右侧即可自动下载配置。`}
            </span>
            <button
              type="button"
              disabled={installingTools}
              onClick={() => void handleInstallMissingTools()}
              className="wb-btn wb-btn-primary h-7 shrink-0 px-3 text-[11.5px]"
            >
              {installingTools ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Download className="h-3 w-3" />
              )}
              <span>
                {installingTools ? "正在下载配置…" : "一键自动下载缺失依赖"}
              </span>
            </button>
          </div>
        )}
        {/* Top Toolbar */}
        <div
          className="space-y-2 border-b px-4 py-2.5"
          style={{
            backgroundColor: "var(--bg-panel)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2
                className="truncate text-[14px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {activeAccount ? activeAccount.name : "全部录播视频"}
              </h2>
              {activeAccount && (
                <>
                  <select
                    className="wb-select h-7 max-w-[240px] text-[11.5px]"
                    value={
                      activeAccount.sourceKind === "all"
                        ? "all:"
                        : `${activeAccount.sourceKind}:${activeAccount.sourceId}`
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "all:") {
                        updateAccountMeta(activeAccount.uid, {
                          sourceKind: "all",
                          sourceId: "",
                          sourceName: "全部投稿",
                        });
                        void handleSyncAccount(activeAccount, {
                          overrideSourceKind: "all",
                          overrideSourceId: "",
                          overrideSourceName: "全部投稿",
                          page: 1,
                        });
                      } else {
                        const [kind, id] = val.split(":");
                        const col = activeAccount.collections?.find(
                          (c) => c.kind === kind && c.id === id,
                        );
                        const sk = kind === "season" ? "season" : "series";
                        const name = col?.name ?? val;
                        updateAccountMeta(activeAccount.uid, {
                          sourceKind: sk,
                          sourceId: id,
                          sourceName: name,
                        });
                        void handleSyncAccount(activeAccount, {
                          overrideSourceKind: sk,
                          overrideSourceId: id,
                          overrideSourceName: name,
                          page: 1,
                        });
                      }
                    }}
                  >
                    <option value="all:">全部投稿</option>
                    {(activeAccount.collections ?? []).map((col) => (
                      <option
                        key={`${col.kind}:${col.id}`}
                        value={`${col.kind}:${col.id}`}
                      >
                        {col.kind === "series" ? "系列" : "合集"} · {col.name}（
                        {col.total}）
                      </option>
                    ))}
                  </select>

                  <input
                    className="wb-input h-7 w-32 text-[11.5px]"
                    placeholder="关键词过滤（可空）"
                    value={keywordDraft}
                    onChange={(e) => setKeywordDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        updateAccountMeta(activeAccount.uid, {
                          keywordFilter: keywordDraft.trim(),
                        });
                        void handleSyncAccount(activeAccount, {
                          overrideKeyword: keywordDraft.trim(),
                          page: 1,
                        });
                      }
                    }}
                  />

                  <button
                    type="button"
                    disabled={syncingUid === activeAccount.uid}
                    onClick={() => {
                      updateAccountMeta(activeAccount.uid, {
                        keywordFilter: keywordDraft.trim(),
                      });
                      void handleSyncAccount(activeAccount, {
                        overrideKeyword: keywordDraft.trim(),
                        page: 1,
                        append: false,
                      });
                    }}
                    className="wb-btn wb-btn-soft h-7 px-2.5 text-[11.5px]"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${syncingUid === activeAccount.uid ? "animate-spin" : ""}`}
                    />
                    <span>刷新录播列表</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <div
                className="inline-flex h-7 items-center rounded-md border p-0.5"
                style={{
                  backgroundColor: "var(--bg-pill-track)",
                  borderColor: "var(--border-subtle)",
                }}
                title="一键AI切片使用的分析模式"
              >
                <button
                  type="button"
                  onClick={() => setAnalysisMode("highlights")}
                  className="inline-flex h-full items-center gap-1 rounded px-2 text-[11px] font-medium"
                  style={{
                    backgroundColor:
                      analysisMode === "highlights" ? "var(--bg-panel)" : "transparent",
                    color:
                      analysisMode === "highlights"
                        ? "var(--accent-text-active)"
                        : "var(--text-secondary)",
                  }}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>精彩</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAnalysisMode("song_clips")}
                  className="inline-flex h-full items-center gap-1 rounded px-2 text-[11px] font-medium"
                  style={{
                    backgroundColor:
                      analysisMode === "song_clips" ? "var(--bg-panel)" : "transparent",
                    color:
                      analysisMode === "song_clips"
                        ? "var(--violet)"
                        : "var(--text-secondary)",
                  }}
                >
                  <Music className="h-3 w-3" />
                  <span>歌切</span>
                </button>
              </div>
              <input
                className="wb-input h-7 w-36 text-[12px]"
                placeholder="本地搜索标题/BV…"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
              />
              <div className="relative shrink-0">
                <Link2
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  className="wb-input h-7 w-56 pl-7 text-[12px]"
                  placeholder="粘贴单个 BV 号或视频链接"
                  value={singleBvInput}
                  onChange={(e) => setSingleBvInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleImportSingleBv();
                  }}
                />
              </div>
              <button
                type="button"
                disabled={importingBv}
                onClick={() => void handleImportSingleBv()}
                className="wb-btn h-7 shrink-0 px-2.5 text-[11.5px]"
              >
                {importingBv ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                <span>导入</span>
              </button>
            </div>
          </div>
        </div>

        {/* Video Cards */}
        <div
          className="min-h-0 flex-1 overflow-y-auto p-4"
          style={{ backgroundColor: "var(--bg-stage)" }}
        >
          {visibleVideos.length === 0 ? (
            <div
              className="flex h-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed p-10 text-center"
              style={{
                backgroundColor: "var(--bg-panel)",
                borderColor: "var(--border-strong)",
                color: "var(--text-muted)",
              }}
            >
              <Download className="h-8 w-8 opacity-40" />
              <div className="text-[13.5px] font-medium" style={{ color: "var(--text-secondary)" }}>
                暂无录播视频
              </div>
              <div className="max-w-md text-[12px]">
                在左侧添加 UP主 UID（建议先扫码登录 B站），或在右上角直接粘贴单个 BV 号体验下载与 AI 切片。
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleVideos.map((video) => {
                const prog = downloadProgress[video.bvid];
                const aiProg = analysisProgress[video.bvid];
                const isDownloading = video.downloadStatus === "downloading";
                const isDownloaded = Boolean(video.localPath);
                const isAnalyzing =
                  aiProg &&
                  ["preparing", "uploading", "waiting", "analyzing"].includes(
                    aiProg.stage,
                  );

                return (
                  <div
                    key={video.bvid}
                    className="flex gap-4 rounded-xl border p-3 transition"
                    style={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      boxShadow: "var(--shadow-sm)",
                    }}
                  >
                    {/* Cover */}
                    <div
                      className="relative h-[96px] w-[168px] shrink-0 overflow-hidden rounded-lg border"
                      style={{
                        backgroundColor: "var(--bg-pill-track)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      {video.pic ? (
                        <img
                          src={video.pic}
                          alt={video.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[11px] opacity-50">
                          无封面
                        </div>
                      )}
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10.5px] text-white">
                        {video.durationText || "—"}
                      </span>
                    </div>

                    {/* Info + Actions */}
                    <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3
                            className="line-clamp-2 text-[13.5px] font-semibold leading-snug"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {video.title}
                          </h3>
                          {isDownloaded && (
                            <span
                              className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                              style={{
                                backgroundColor: "var(--success-soft)",
                                color: "var(--success)",
                              }}
                            >
                              已下载
                            </span>
                          )}
                        </div>
                        <div
                          className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <span>{video.uploaderName || "UP主"}</span>
                          <span>{video.bvid}</span>
                          <span>{formatPubDate(video.pubdate)}</span>
                          {video.fileSizeBytes ? (
                            <span>{formatBytes(video.fileSizeBytes)}</span>
                          ) : null}
                          {video.highlights.length > 0 && (
                            <span style={{ color: "var(--accent-text-active)" }}>
                              已识别 {video.highlights.length} 段精彩
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Download progress bar */}
                      {isDownloading && (
                        <div className="space-y-1">
                          <div
                            className="flex items-center justify-between text-[11px]"
                            style={{ color: "var(--accent-text-active)" }}
                          >
                            <span>{prog?.message || "准备下载…"}</span>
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
                                width: `${Math.min(100, Math.max(2, prog?.percent ?? 0))}%`,
                                backgroundColor: "var(--accent)",
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {isAnalyzing && (
                        <div
                          className="flex items-center gap-1.5 text-[11px]"
                          style={{ color: "var(--violet)" }}
                        >
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>{aiProg.message}</span>
                        </div>
                      )}

                      {video.downloadStatus === "error" && video.errorMsg && (
                        <div
                          className="truncate text-[11px]"
                          style={{ color: "var(--danger)" }}
                          title={video.errorMsg}
                        >
                          {video.errorMsg}
                        </div>
                      )}

                      {/* Action buttons */}
                      <div className="flex flex-wrap items-center gap-2">
                        {isDownloading ? (
                          <button
                            type="button"
                            onClick={() => void handleCancel(video.bvid)}
                            className="wb-btn wb-btn-danger h-7 px-2.5 text-[11.5px]"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>取消下载</span>
                          </button>
                        ) : !isDownloaded ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDownload(video, false)}
                              className="wb-btn wb-btn-primary h-7 px-3 text-[11.5px]"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>下载录播</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownload(video, true)}
                              className="wb-btn wb-btn-soft h-7 px-3 text-[11.5px]"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              <span>一键下载并AI切片</span>
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={Boolean(isAnalyzing)}
                              onClick={() =>
                                void runAiAndOptionallyClip(
                                  video,
                                  video.localPath!,
                                  video.durationSec,
                                  false,
                                )
                              }
                              className="wb-btn wb-btn-primary h-7 px-3 text-[11.5px]"
                            >
                              {analysisMode === "song_clips" ? (
                                <Music className="h-3.5 w-3.5" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {analysisMode === "song_clips"
                                  ? "AI 直播歌切"
                                  : "AI 挑精彩片段"}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedClipBvid(video.bvid);
                                setActiveView("clips");
                              }}
                              className="wb-btn wb-btn-soft h-7 px-3 text-[11.5px]"
                            >
                              <Scissors className="h-3.5 w-3.5" />
                              <span>进入切片页</span>
                            </button>
                            <button
                              type="button"
                              disabled={extractingBvid === video.bvid}
                              onClick={() => void handleExtractAudioFromReplay(video)}
                              className="wb-btn h-7 px-2.5 text-[11.5px]"
                            >
                              {extractingBvid === video.bvid ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <FileAudio className="h-3.5 w-3.5" />
                              )}
                              <span>提取音轨</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void revealInExplorer(video.localPath!).catch((e) =>
                                  showToast(String(e), "error"),
                                )
                              }
                              className="wb-btn h-7 px-2.5 text-[11.5px]"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                              <span>定位原片</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {activeAccount && (
                <div className="flex justify-center pt-2 pb-4">
                  <button
                    type="button"
                    disabled={syncingUid === activeAccount.uid}
                    onClick={() =>
                      void handleSyncAccount(activeAccount, {
                        page: (pageByUid[activeAccount.uid] ?? 1) + 1,
                        append: true,
                      })
                    }
                    className="wb-btn h-8 px-4 text-[12px]"
                  >
                    {syncingUid === activeAccount.uid ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>加载更多回放</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
