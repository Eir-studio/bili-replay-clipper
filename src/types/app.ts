export type BiliAuthInfo = {
  loggedIn: boolean;
  mid: string;
  uname: string;
  face: string;
  vipStatus: number;
  updatedAt: string;
};

export type QrGenerateResult = {
  qrcodeKey: string;
  url: string;
  svgDataUri: string;
};

export type QrPollResult = {
  status: "waiting" | "scanned" | "confirmed" | "expired" | "error";
  message: string;
  auth: BiliAuthInfo | null;
};

export type BiliCollection = {
  id: string;
  kind: "series" | "season";
  name: string;
  total: number;
};

export type BiliAccount = {
  uid: string;
  name: string;
  face: string;
  sign: string;
  keywordFilter: string;
  sourceKind: "all" | "series" | "season";
  sourceId: string;
  sourceName: string;
  collections: BiliCollection[];
  addedAt: string;
  lastSyncedAt: string | null;
};

export type HighlightClip = {
  id: string;
  startSec: number;
  endSec: number;
  summary: string;
  reason: string;
  score: number;
  selected: boolean;
  outputPath: string | null;
  exportedAt: string | null;
};

export type DownloadStatus =
  | "idle"
  | "downloading"
  | "downloaded"
  | "error"
  | "cancelled";

export type ReplayVideo = {
  bvid: string;
  uid: string;
  uploaderName: string;
  title: string;
  pic: string;
  durationSec: number;
  durationText: string;
  pubdate: number;
  cid: number | null;
  localPath: string | null;
  fileSizeBytes: number | null;
  downloadStatus: DownloadStatus;
  errorMsg: string | null;
  highlights: HighlightClip[];
};

export type AiProvider = "antigravity_cli" | "gemini" | "openai_compatible";

export type AiConfig = {
  provider: AiProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  customPrompt: string;
  minClips: number;
  maxClips: number;
  minDurationSec: number;
  maxDurationSec: number;
};

export type AppSettings = {
  downloadDir: string;
  clipsDir: string;
  quality: "1080p" | "720p" | "best";
  autoAnalyzeAndClip: boolean;
  clipMode: "copy" | "reencode";
  aiConcurrency: number;
  agyPath: string;
  ytdlpPath: string;
  ffmpegPath: string;
  ffprobePath: string;
  ai: AiConfig;
};

export type AppLibraryState = {
  accounts: BiliAccount[];
  videos: ReplayVideo[];
  settings: AppSettings;
};

export type EnvToolStatus = {
  name: string;
  found: boolean;
  path: string | null;
  version: string | null;
};

export type ToolInstallProgressEvent = {
  tool: string;
  stage: "downloading" | "extracting" | "done" | "error";
  percent: number;
  message: string;
};

export type DownloadProgressEvent = {
  bvid: string;
  percent: number;
  speed: string;
  eta: string;
  status: "starting" | "downloading" | "merging" | "done" | "error" | "cancelled";
  message: string;
};

export type DownloadResult = {
  bvid: string;
  localPath: string;
  durationSec: number;
  fileSizeBytes: number;
};

export type AnalysisProgressEvent = {
  bvid: string;
  stage: "preparing" | "uploading" | "waiting" | "analyzing" | "done" | "error";
  percent: number;
  message: string;
};

export type ClipProgressEvent = {
  bvid: string;
  clipId: string;
  index: number;
  total: number;
  status: "running" | "done" | "error";
  outputPath: string | null;
  message: string;
};

export type ClipExportItemResult = {
  clipId: string;
  outputPath: string;
  exportedAt: string;
};

export function formatSec(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function parseTimeText(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.round(Number(trimmed)));
  }
  const parts = trimmed.split(":").map((p) => Number(p.trim()));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1]);
  if (parts.length === 3) {
    return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  return null;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatPubDate(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return "未知日期";
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function previewClipFileName(index1Based: number, summary: string): string {
  const cleaned = summary
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[._\s]+|[._\s]+$/g, "")
    .slice(0, 42) || "精彩片段";
  return `${String(index1Based).padStart(2, "0")}_${cleaned}.mp4`;
}
