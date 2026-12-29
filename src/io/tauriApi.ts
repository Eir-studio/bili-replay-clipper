import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./hotUpdate.ts";
import type {
  AiConfig,
  AnalysisMode,
  AnalysisProgressEvent,
  AppLibraryState,
  AppSettings,
  AudioTrackFormat,
  BiliAccount,
  BiliAuthInfo,
  BiliCollection,
  BiliPartition,
  BiliUploadProgressEvent,
  BiliUploadRequest,
  BiliUploadResult,
  ClipExportItemResult,
  ClipProgressEvent,
  DownloadProgressEvent,
  DownloadResult,
  EnvToolStatus,
  HighlightClip,
  MediaDownloadProgressEvent,
  MediaDownloadRequest,
  MediaDownloadResult,
  MediaProbeInfo,
  QrGenerateResult,
  QrPollResult,
  ReplayVideo,
  ToolInstallProgressEvent,
} from "../types/app.ts";

export { isTauriRuntime };

export function toLocalVideoSrc(path: string | null | undefined): string {
  if (!path) return "";
  if (!isTauriRuntime()) return "";
  return convertFileSrc(path);
}

function assertTauri(): void {
  if (!isTauriRuntime()) {
    throw new Error("当前为浏览器预览模式，请在桌面端 .exe 中使用完整功能");
  }
}

export async function loadLibraryState(): Promise<AppLibraryState | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AppLibraryState>("load_library_state");
}

export async function saveLibraryState(state: AppLibraryState): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("save_library_state", { state });
}

export async function detectLocalTools(settings: AppSettings): Promise<EnvToolStatus[]> {
  if (!isTauriRuntime()) return [];
  return invoke<EnvToolStatus[]>("detect_local_tools", { settings });
}

export async function installMissingTools(settings: AppSettings): Promise<EnvToolStatus[]> {
  assertTauri();
  return invoke<EnvToolStatus[]>("install_missing_tools", { settings });
}

export async function openPathDefault(path: string): Promise<void> {
  assertTauri();
  await invoke("open_path_default", { path });
}

export async function revealInExplorer(path: string): Promise<void> {
  assertTauri();
  await invoke("reveal_in_explorer", { path });
}

export async function biliGetAuthStatus(): Promise<BiliAuthInfo> {
  if (!isTauriRuntime()) {
    return {
      loggedIn: false,
      mid: "",
      uname: "",
      face: "",
      vipStatus: 0,
      updatedAt: "",
    };
  }
  return invoke<BiliAuthInfo>("bili_get_auth_status");
}

export async function biliQrGenerate(): Promise<QrGenerateResult> {
  assertTauri();
  return invoke<QrGenerateResult>("bili_qr_generate");
}

export async function biliQrPoll(qrcodeKey: string): Promise<QrPollResult> {
  assertTauri();
  return invoke<QrPollResult>("bili_qr_poll", { qrcodeKey });
}

export async function biliLogout(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("bili_logout");
}

export async function biliAddAccount(
  input: string,
  keywordFilter: string,
  ytdlpPath: string,
): Promise<BiliAccount> {
  assertTauri();
  return invoke<BiliAccount>("bili_add_account", {
    input,
    keywordFilter,
    ytdlpPath,
  });
}

export async function biliFetchAccountCollections(
  uid: string,
): Promise<BiliCollection[]> {
  if (!isTauriRuntime()) return [];
  return invoke<BiliCollection[]>("bili_fetch_account_collections", { uid });
}

export async function biliFetchAccountVideos(params: {
  uid: string;
  sourceKind?: "all" | "series" | "season";
  sourceId?: string;
  uploaderName?: string;
  keyword: string;
  ytdlpPath: string;
  page?: number;
  limit?: number;
}): Promise<ReplayVideo[]> {
  assertTauri();
  return invoke<ReplayVideo[]>("bili_fetch_account_videos", {
    uid: params.uid,
    sourceKind: params.sourceKind ?? "all",
    sourceId: params.sourceId ?? "",
    uploaderName: params.uploaderName ?? "",
    keyword: params.keyword,
    page: params.page ?? 1,
    limit: params.limit ?? 24,
    ytdlpPath: params.ytdlpPath,
  });
}

export async function biliFetchSingleVideo(
  input: string,
  ytdlpPath: string,
): Promise<ReplayVideo> {
  assertTauri();
  return invoke<ReplayVideo>("bili_fetch_single_video", {
    input,
    ytdlpPath,
  });
}

export async function downloadReplay(
  bvid: string,
  uploaderName: string,
  settings: AppSettings,
): Promise<DownloadResult> {
  assertTauri();
  return invoke<DownloadResult>("download_replay", {
    bvid,
    uploaderName,
    settings,
  });
}

export async function cancelDownload(bvid: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("cancel_download", { bvid });
}

export async function testAiConnection(
  ai: AiConfig,
  agyPath = "",
): Promise<string> {
  assertTauri();
  return invoke<string>("test_ai_connection", { ai, agyPath });
}

export async function analyzeReplayHighlights(params: {
  videoPath: string;
  bvid: string;
  cid: number | null;
  videoTitle: string;
  durationSec: number;
  settings: AppSettings;
  extraHint: string;
  analysisMode?: AnalysisMode;
}): Promise<HighlightClip[]> {
  assertTauri();
  return invoke<HighlightClip[]>("analyze_replay_highlights", params);
}

export async function exportClips(params: {
  videoPath: string;
  bvid: string;
  uploaderName: string;
  clips: HighlightClip[];
  settings: AppSettings;
  indexOffset?: number;
  exportMp3?: boolean;
}): Promise<ClipExportItemResult[]> {
  assertTauri();
  return invoke<ClipExportItemResult[]>("export_clips", params);
}

export async function biliFetchUploadPartitions(): Promise<BiliPartition[]> {
  assertTauri();
  return invoke<BiliPartition[]>("bili_fetch_upload_partitions");
}

export async function biliExtractClipCover(
  videoPath: string,
  settings: AppSettings,
): Promise<string> {
  assertTauri();
  return invoke<string>("bili_extract_clip_cover", { videoPath, settings });
}

export async function biliUploadVideo(
  request: BiliUploadRequest,
  settings: AppSettings,
): Promise<BiliUploadResult> {
  assertTauri();
  return invoke<BiliUploadResult>("bili_upload_video", { request, settings });
}

export async function biliCancelUpload(taskId: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("bili_cancel_upload", { taskId });
}

export async function mediaProbeUrl(
  input: string,
  settings: AppSettings,
): Promise<MediaProbeInfo> {
  assertTauri();
  return invoke<MediaProbeInfo>("media_probe_url", { input, settings });
}

export async function downloadMediaAsset(
  request: MediaDownloadRequest,
  settings: AppSettings,
): Promise<MediaDownloadResult> {
  assertTauri();
  return invoke<MediaDownloadResult>("download_media_asset", {
    request,
    settings,
  });
}

export async function extractLocalAudioTrack(params: {
  videoPath: string;
  audioFormat: AudioTrackFormat;
  outputDir?: string;
  settings: AppSettings;
}): Promise<string> {
  assertTauri();
  return invoke<string>("extract_local_audio_track", params);
}

export async function subscribeUploadProgress(
  handler: (ev: BiliUploadProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<BiliUploadProgressEvent>("bili-upload-progress", (e) =>
    handler(e.payload),
  );
}

export async function subscribeMediaDownloadProgress(
  handler: (ev: MediaDownloadProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<MediaDownloadProgressEvent>("media-download-progress", (e) =>
    handler(e.payload),
  );
}

export async function subscribeDownloadProgress(
  handler: (ev: DownloadProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<DownloadProgressEvent>("download-progress", (e) => handler(e.payload));
}

export async function subscribeAnalysisProgress(
  handler: (ev: AnalysisProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<AnalysisProgressEvent>("analysis-progress", (e) => handler(e.payload));
}

export async function subscribeClipProgress(
  handler: (ev: ClipProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<ClipProgressEvent>("clip-progress", (e) => handler(e.payload));
}

export async function subscribeToolsInstallProgress(
  handler: (ev: ToolInstallProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<ToolInstallProgressEvent>("tools-install-progress", (e) =>
    handler(e.payload),
  );
}
