import { create } from "zustand";
import { saveLibraryState } from "../io/tauriApi.ts";
import type {
  AnalysisMode,
  AnalysisProgressEvent,
  AppLibraryState,
  AppSettings,
  BiliAccount,
  BiliAuthInfo,
  BiliUploadProgressEvent,
  ClipExportItemResult,
  ClipProgressEvent,
  DownloadProgressEvent,
  EnvToolStatus,
  HighlightClip,
  MediaDownloadProgressEvent,
  MediaDownloadTask,
  ReplayVideo,
} from "../types/app.ts";

export const DEFAULT_SETTINGS: AppSettings = {
  downloadDir: "",
  clipsDir: "",
  quality: "1080p",
  autoAnalyzeAndClip: false,
  clipMode: "copy",
  aiConcurrency: 4,
  aiInputMode: "audio_only",
  defaultAnalysisMode: "highlights",
  exportSongMp3: false,
  biliUploadLine: "auto",
  biliDefaultCopyright: 2,
  biliDefaultTid: 138,
  agyPath: "",
  ytdlpPath: "",
  ffmpegPath: "",
  ffprobePath: "",
  ai: {
    provider: "antigravity_cli",
    baseUrl: "",
    apiKey: "",
    model: "gemini-helium-medium",
    customPrompt: "",
    minClips: 3,
    maxClips: 8,
    minDurationSec: 20,
    maxDurationSec: 150,
  },
};

const EMPTY_AUTH: BiliAuthInfo = {
  loggedIn: false,
  mid: "",
  uname: "",
  face: "",
  vipStatus: 0,
  updatedAt: "",
};

let persistTimer: number | null = null;

function schedulePersist(getState: () => AppStoreState) {
  if (!getState().hydrated) return;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    const s = getState();
    const payload: AppLibraryState = {
      accounts: s.accounts,
      videos: s.videos,
      settings: s.settings,
      mediaTasks: s.mediaTasks,
    };
    void saveLibraryState(payload);
  }, 350);
}

type AppStoreState = {
  hydrated: boolean;
  auth: BiliAuthInfo;
  qrModalOpen: boolean;
  accounts: BiliAccount[];
  videos: ReplayVideo[];
  settings: AppSettings;
  tools: EnvToolStatus[];
  mediaTasks: MediaDownloadTask[];

  selectedAccountUid: string | null; // null = 全部账号 / 手动导入
  selectedClipBvid: string | null;

  downloadProgress: Record<string, DownloadProgressEvent>;
  analysisProgress: Record<string, AnalysisProgressEvent>;
  clipProgress: Record<string, ClipProgressEvent>;
  uploadProgress: Record<string, BiliUploadProgressEvent>;
  mediaDownloadProgress: Record<string, MediaDownloadProgressEvent>;

  setQrModalOpen: (open: boolean) => void;
  setAuth: (auth: BiliAuthInfo) => void;
  setTools: (tools: EnvToolStatus[]) => void;
  hydrateFromLibrary: (lib: AppLibraryState) => void;
  setSelectedAccountUid: (uid: string | null) => void;
  setSelectedClipBvid: (bvid: string | null) => void;

  upsertAccount: (account: BiliAccount) => void;
  removeAccount: (uid: string) => void;
  updateAccountSyncTime: (uid: string, iso: string) => void;
  updateAccountKeyword: (uid: string, keyword: string) => void;
  updateAccountMeta: (uid: string, patch: Partial<BiliAccount>) => void;

  mergeFetchedVideos: (fetched: ReplayVideo[]) => void;
  replaceAccountVideos: (uid: string, fetched: ReplayVideo[], append?: boolean) => void;
  upsertSingleVideo: (video: ReplayVideo) => void;
  updateVideo: (bvid: string, patch: Partial<ReplayVideo>) => void;
  removeVideo: (bvid: string) => void;

  setVideoHighlights: (
    bvid: string,
    highlights: HighlightClip[],
    analysisMode?: AnalysisMode,
  ) => void;
  updateHighlight: (bvid: string, clipId: string, patch: Partial<HighlightClip>) => void;
  removeHighlight: (bvid: string, clipId: string) => void;
  applyExportResults: (bvid: string, results: ClipExportItemResult[]) => void;
  applyUploadResult: (
    bvid: string,
    clipIds: string[],
    uploadedBvid: string,
    uploadedAt: string,
  ) => void;

  upsertMediaTask: (task: MediaDownloadTask) => void;
  updateMediaTask: (id: string, patch: Partial<MediaDownloadTask>) => void;
  removeMediaTask: (id: string) => void;

  updateSettings: (patch: Partial<AppSettings>) => void;
  updateAiSettings: (patch: Partial<AppSettings["ai"]>) => void;

  onDownloadProgress: (ev: DownloadProgressEvent) => void;
  onAnalysisProgress: (ev: AnalysisProgressEvent) => void;
  onClipProgress: (ev: ClipProgressEvent) => void;
  onUploadProgress: (ev: BiliUploadProgressEvent) => void;
  onMediaDownloadProgress: (ev: MediaDownloadProgressEvent) => void;
  clearAnalysisProgress: (bvid: string) => void;
  clearClipProgress: (bvid: string) => void;
  clearUploadProgress: (taskId: string) => void;

  exportLibrarySnapshot: () => AppLibraryState;
};

export const useAppStore = create<AppStoreState>((set, get) => ({
  hydrated: false,
  auth: EMPTY_AUTH,
  qrModalOpen: false,
  accounts: [],
  videos: [],
  settings: DEFAULT_SETTINGS,
  tools: [],
  mediaTasks: [],

  selectedAccountUid: null,
  selectedClipBvid: null,

  downloadProgress: {},
  analysisProgress: {},
  clipProgress: {},
  uploadProgress: {},
  mediaDownloadProgress: {},

  setQrModalOpen: (qrModalOpen) => set({ qrModalOpen }),
  setAuth: (auth) => set({ auth }),
  setTools: (tools) => set({ tools }),

  hydrateFromLibrary: (lib) => {
    const firstDownloaded = lib.videos.find((v) => v.localPath)?.bvid ?? null;
    set({
      hydrated: true,
      accounts: (lib.accounts ?? []).map((a) => ({
        ...a,
        sourceKind: a.sourceKind || "all",
        sourceId: a.sourceId || "",
        sourceName: a.sourceName || "全部投稿",
        collections: a.collections ?? [],
      })),
      videos: (lib.videos ?? []).map((v) => ({
        ...v,
        downloadStatus:
          v.downloadStatus === "downloading" ? "idle" : v.downloadStatus,
      })),
      mediaTasks: (lib.mediaTasks ?? []).map((t) => ({
        ...t,
        status: t.status === "downloading" ? "cancelled" : t.status,
      })),
      settings: {
        ...DEFAULT_SETTINGS,
        ...(lib.settings ?? {}),
        aiConcurrency: lib.settings?.aiConcurrency ?? 4,
        aiInputMode: lib.settings?.aiInputMode ?? "audio_only",
        defaultAnalysisMode: lib.settings?.defaultAnalysisMode ?? "highlights",
        exportSongMp3: lib.settings?.exportSongMp3 ?? false,
        biliUploadLine: lib.settings?.biliUploadLine ?? "auto",
        biliDefaultCopyright: lib.settings?.biliDefaultCopyright ?? 2,
        biliDefaultTid: lib.settings?.biliDefaultTid ?? 138,
        ai: {
          ...DEFAULT_SETTINGS.ai,
          ...(lib.settings?.ai ?? {}),
        },
      },
      selectedAccountUid: lib.accounts?.[0]?.uid ?? null,
      selectedClipBvid: firstDownloaded,
    });
  },

  setSelectedAccountUid: (selectedAccountUid) => set({ selectedAccountUid }),
  setSelectedClipBvid: (selectedClipBvid) => set({ selectedClipBvid }),

  upsertAccount: (account) => {
    set((state) => {
      const exists = state.accounts.some((a) => a.uid === account.uid);
      const next = exists
        ? state.accounts.map((a) => (a.uid === account.uid ? { ...a, ...account } : a))
        : [account, ...state.accounts];
      return { accounts: next, selectedAccountUid: account.uid };
    });
    schedulePersist(get);
  },

  removeAccount: (uid) => {
    set((state) => {
      const nextAccounts = state.accounts.filter((a) => a.uid !== uid);
      return {
        accounts: nextAccounts,
        selectedAccountUid:
          state.selectedAccountUid === uid
            ? nextAccounts[0]?.uid ?? null
            : state.selectedAccountUid,
      };
    });
    schedulePersist(get);
  },

  updateAccountSyncTime: (uid, iso) => {
    set((state) => ({
      accounts: state.accounts.map((a) =>
        a.uid === uid ? { ...a, lastSyncedAt: iso } : a,
      ),
    }));
    schedulePersist(get);
  },

  updateAccountKeyword: (uid, keywordFilter) => {
    set((state) => ({
      accounts: state.accounts.map((a) =>
        a.uid === uid ? { ...a, keywordFilter } : a,
      ),
    }));
    schedulePersist(get);
  },

  updateAccountMeta: (uid, patch) => {
    set((state) => ({
      accounts: state.accounts.map((a) =>
        a.uid === uid ? { ...a, ...patch } : a,
      ),
    }));
    schedulePersist(get);
  },

  mergeFetchedVideos: (fetched) => {
    set((state) => {
      const byBvid = new Map<string, ReplayVideo>();
      for (const existing of state.videos) {
        byBvid.set(existing.bvid, existing);
      }
      for (const incoming of fetched) {
        const prev = byBvid.get(incoming.bvid);
        if (prev) {
          byBvid.set(incoming.bvid, {
            ...incoming,
            localPath: prev.localPath,
            fileSizeBytes: prev.fileSizeBytes,
            downloadStatus: prev.downloadStatus,
            errorMsg: prev.errorMsg,
            highlights: prev.highlights,
            cid: prev.cid ?? incoming.cid,
            durationSec: prev.durationSec || incoming.durationSec,
            durationText: prev.durationSec ? prev.durationText : incoming.durationText,
          });
        } else {
          byBvid.set(incoming.bvid, incoming);
        }
      }
      const next = Array.from(byBvid.values()).sort((a, b) => b.pubdate - a.pubdate);
      return { videos: next };
    });
    schedulePersist(get);
  },

  replaceAccountVideos: (uid, fetched, append = false) => {
    set((state) => {
      const byBvid = new Map<string, ReplayVideo>();
      for (const existing of state.videos) {
        const keep =
          existing.uid !== uid ||
          append ||
          Boolean(existing.localPath) ||
          existing.downloadStatus === "downloading" ||
          existing.highlights.length > 0;
        if (keep) {
          byBvid.set(existing.bvid, existing);
        }
      }
      for (const incoming of fetched) {
        const prev = byBvid.get(incoming.bvid);
        if (prev) {
          byBvid.set(incoming.bvid, {
            ...incoming,
            localPath: prev.localPath,
            fileSizeBytes: prev.fileSizeBytes,
            downloadStatus: prev.downloadStatus,
            errorMsg: prev.errorMsg,
            highlights: prev.highlights,
            cid: prev.cid ?? incoming.cid,
            durationSec: prev.durationSec || incoming.durationSec,
            durationText: prev.durationSec ? prev.durationText : incoming.durationText,
          });
        } else {
          byBvid.set(incoming.bvid, incoming);
        }
      }
      const next = Array.from(byBvid.values()).sort((a, b) => b.pubdate - a.pubdate);
      return { videos: next };
    });
    schedulePersist(get);
  },

  upsertSingleVideo: (video) => {
    set((state) => {
      const prev = state.videos.find((v) => v.bvid === video.bvid);
      if (prev) {
        return {
          videos: state.videos.map((v) =>
            v.bvid === video.bvid
              ? {
                  ...video,
                  localPath: prev.localPath,
                  fileSizeBytes: prev.fileSizeBytes,
                  downloadStatus: prev.downloadStatus,
                  highlights: prev.highlights,
                }
              : v,
          ),
        };
      }
      return { videos: [video, ...state.videos] };
    });
    schedulePersist(get);
  },

  updateVideo: (bvid, patch) => {
    set((state) => ({
      videos: state.videos.map((v) => (v.bvid === bvid ? { ...v, ...patch } : v)),
    }));
    schedulePersist(get);
  },

  removeVideo: (bvid) => {
    set((state) => ({
      videos: state.videos.filter((v) => v.bvid !== bvid),
      selectedClipBvid:
        state.selectedClipBvid === bvid ? null : state.selectedClipBvid,
    }));
    schedulePersist(get);
  },

  setVideoHighlights: (bvid, highlights, analysisMode) => {
    set((state) => ({
      videos: state.videos.map((v) =>
        v.bvid === bvid
          ? {
              ...v,
              highlights,
              analysisMode: analysisMode ?? v.analysisMode ?? "highlights",
            }
          : v,
      ),
    }));
    schedulePersist(get);
  },

  updateHighlight: (bvid, clipId, patch) => {
    set((state) => ({
      videos: state.videos.map((v) =>
        v.bvid === bvid
          ? {
              ...v,
              highlights: v.highlights.map((c) =>
                c.id === clipId ? { ...c, ...patch } : c,
              ),
            }
          : v,
      ),
    }));
    schedulePersist(get);
  },

  removeHighlight: (bvid, clipId) => {
    set((state) => ({
      videos: state.videos.map((v) =>
        v.bvid === bvid
          ? { ...v, highlights: v.highlights.filter((c) => c.id !== clipId) }
          : v,
      ),
    }));
    schedulePersist(get);
  },

  applyExportResults: (bvid, results) => {
    const map = new Map(results.map((r) => [r.clipId, r]));
    set((state) => ({
      videos: state.videos.map((v) =>
        v.bvid === bvid
          ? {
              ...v,
              highlights: v.highlights.map((c) => {
                const hit = map.get(c.id);
                return hit
                  ? {
                      ...c,
                      outputPath: hit.outputPath,
                      exportedAt: hit.exportedAt,
                      audioOutputPath: hit.audioOutputPath ?? c.audioOutputPath ?? null,
                    }
                  : c;
              }),
            }
          : v,
      ),
    }));
    schedulePersist(get);
  },

  applyUploadResult: (bvid, clipIds, uploadedBvid, uploadedAt) => {
    const idSet = new Set(clipIds);
    set((state) => ({
      videos: state.videos.map((v) =>
        v.bvid === bvid
          ? {
              ...v,
              highlights: v.highlights.map((c) =>
                idSet.has(c.id)
                  ? { ...c, uploadedBvid, uploadedAt }
                  : c,
              ),
            }
          : v,
      ),
    }));
    schedulePersist(get);
  },

  upsertMediaTask: (task) => {
    set((state) => {
      const exists = state.mediaTasks.some((t) => t.id === task.id);
      const next = exists
        ? state.mediaTasks.map((t) => (t.id === task.id ? task : t))
        : [task, ...state.mediaTasks];
      return { mediaTasks: next.slice(0, 60) };
    });
    schedulePersist(get);
  },

  updateMediaTask: (id, patch) => {
    set((state) => ({
      mediaTasks: state.mediaTasks.map((t) =>
        t.id === id ? { ...t, ...patch } : t,
      ),
    }));
    schedulePersist(get);
  },

  removeMediaTask: (id) => {
    set((state) => ({
      mediaTasks: state.mediaTasks.filter((t) => t.id !== id),
    }));
    schedulePersist(get);
  },

  updateSettings: (patch) => {
    set((state) => ({
      settings: { ...state.settings, ...patch },
    }));
    schedulePersist(get);
  },

  updateAiSettings: (patch) => {
    set((state) => ({
      settings: {
        ...state.settings,
        ai: { ...state.settings.ai, ...patch },
      },
    }));
    schedulePersist(get);
  },

  onDownloadProgress: (ev) => {
    set((state) => ({
      downloadProgress: { ...state.downloadProgress, [ev.bvid]: ev },
    }));
  },

  onAnalysisProgress: (ev) => {
    set((state) => ({
      analysisProgress: { ...state.analysisProgress, [ev.bvid]: ev },
    }));
  },

  onClipProgress: (ev) => {
    set((state) => ({
      clipProgress: { ...state.clipProgress, [ev.bvid]: ev },
    }));
  },

  onUploadProgress: (ev) => {
    set((state) => ({
      uploadProgress: { ...state.uploadProgress, [ev.taskId]: ev },
    }));
  },

  onMediaDownloadProgress: (ev) => {
    set((state) => ({
      mediaDownloadProgress: { ...state.mediaDownloadProgress, [ev.taskId]: ev },
    }));
  },

  clearAnalysisProgress: (bvid) => {
    set((state) => {
      const next = { ...state.analysisProgress };
      delete next[bvid];
      return { analysisProgress: next };
    });
  },

  clearClipProgress: (bvid) => {
    set((state) => {
      const next = { ...state.clipProgress };
      delete next[bvid];
      return { clipProgress: next };
    });
  },

  clearUploadProgress: (taskId) => {
    set((state) => {
      const next = { ...state.uploadProgress };
      delete next[taskId];
      return { uploadProgress: next };
    });
  },

  exportLibrarySnapshot: () => {
    const s = get();
    return {
      accounts: s.accounts,
      videos: s.videos,
      settings: s.settings,
      mediaTasks: s.mediaTasks,
    };
  },
}));
