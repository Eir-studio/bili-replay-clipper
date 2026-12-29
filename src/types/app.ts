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

export type AnalysisMode = "highlights" | "song_clips";
export type AiInputMode = "audio_only" | "video_audio";
export type BiliUploadLine = "auto" | "bldsa" | "bda2" | "tx" | "alia";
export type MediaDownloadMode =
  | "video_muxed"
  | "audio_only"
  | "video_and_audio"
  | "video_only";
export type AudioTrackFormat = "m4a" | "mp3" | "flac" | "wav";
export type MediaQuality = "best" | "2160p" | "1080p" | "720p";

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
  clipKind?: "highlight" | "song";
  lyricsSnippet?: string | null;
  audioOutputPath?: string | null;
  uploadedBvid?: string | null;
  uploadedAt?: string | null;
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
  analysisMode?: AnalysisMode | null;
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
  aiInputMode: AiInputMode;
  defaultAnalysisMode: AnalysisMode;
  exportSongMp3: boolean;
  biliUploadLine: BiliUploadLine;
  biliDefaultCopyright: 1 | 2;
  biliDefaultTid: number;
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
  mediaTasks?: MediaDownloadTask[];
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
  audioOutputPath?: string | null;
};

export type BiliPartitionChild = {
  id: number;
  name: string;
  desc: string;
};

export type BiliPartition = {
  id: number;
  name: string;
  children: BiliPartitionChild[];
};

export type BiliUploadPartInput = {
  clipId: string | null;
  filePath: string;
  partTitle: string;
  partDesc: string;
};

export type BiliUploadRequest = {
  taskId: string;
  bvidSource: string;
  title: string;
  copyright: 1 | 2;
  source: string;
  tid: number;
  tag: string;
  desc: string;
  dynamicText: string;
  coverPath: string | null;
  autoCover: boolean;
  noReprint: number;
  line: BiliUploadLine;
  parts: BiliUploadPartInput[];
};

export type BiliUploadProgressEvent = {
  taskId: string;
  stage:
    | "preparing"
    | "cover"
    | "uploading"
    | "merging"
    | "submitting"
    | "done"
    | "error"
    | "cancelled";
  partIndex: number;
  totalParts: number;
  percent: number;
  speed: string;
  message: string;
};

export type BiliUploadResult = {
  taskId: string;
  bvid: string;
  aid: number;
  url: string;
  uploadedAt: string;
  clipIds: string[];
};

export type MediaProbeInfo = {
  url: string;
  title: string;
  uploader: string;
  thumbnail: string;
  durationSec: number;
  durationText: string;
  extractor: string;
  availableHeights: number[];
};

export type MediaDownloadRequest = {
  taskId: string;
  input: string;
  mode: MediaDownloadMode;
  quality: MediaQuality;
  audioFormat: AudioTrackFormat;
  outputDir: string;
};

export type MediaDownloadProgressEvent = {
  taskId: string;
  percent: number;
  speed: string;
  eta: string;
  status:
    | "starting"
    | "downloading"
    | "extracting"
    | "merging"
    | "done"
    | "error"
    | "cancelled";
  message: string;
};

export type MediaDownloadResult = {
  taskId: string;
  title: string;
  uploader: string;
  thumbnail: string;
  durationSec: number;
  videoPath: string | null;
  audioPath: string | null;
  videoSizeBytes: number | null;
  audioSizeBytes: number | null;
};

export type MediaDownloadTask = {
  id: string;
  input: string;
  title: string;
  uploader: string;
  thumbnail: string;
  durationSec: number;
  mode: MediaDownloadMode;
  quality: MediaQuality;
  audioFormat: AudioTrackFormat;
  status: "downloading" | "done" | "error" | "cancelled";
  videoPath: string | null;
  audioPath: string | null;
  videoSizeBytes: number | null;
  audioSizeBytes: number | null;
  errorMsg: string | null;
  createdAt: string;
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

export function formatSongTracklist(clips: HighlightClip[]): string {
  return [...clips]
    .sort((a, b) => a.startSec - b.startSec)
    .map((clip) => `${formatSec(clip.startSec)} ${clip.summary.trim()}`)
    .join("\n");
}
