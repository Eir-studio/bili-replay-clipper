mod ai_analyzer;
mod bili_uploader;
mod bilibili;
mod clipper;
mod downloader;
mod models;

use downloader::DownloadManager;
use models::{
    atomic_write_file, default_media_dirs, load_library, parse_account_input,
    parse_bvid_from_input, save_library, AiConfig, AppLibraryState, AppSettings, BiliAccount,
    BiliAuthInfo, BiliCollection, BiliPartition, BiliUploadRequest, BiliUploadResult,
    ClipExportItemResult, DownloadResult, EnvToolStatus, HighlightClip, MediaDownloadRequest,
    MediaDownloadResult, MediaProbeInfo, QrGenerateResult, QrPollResult, ReplayVideo,
};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{AppHandle, Assets, Emitter, Runtime, State};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FrontendHotUpdatePayload {
    build_id: String,
    built_at: String,
    dist_dir: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HotUpdateStatus {
    enabled: bool,
    mode: String,
    dist_dir: Option<String>,
    build_id: Option<String>,
    built_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HotStampFile {
    build_id: String,
    built_at: Option<String>,
}

#[derive(Default)]
struct HotUpdateInner {
    dist_dir: Option<PathBuf>,
    last_emitted_build_id: Option<String>,
    last_built_at: Option<String>,
}

struct HotUpdateState {
    watcher: Mutex<Option<RecommendedWatcher>>,
    inner: Arc<Mutex<HotUpdateInner>>,
}

impl Default for HotUpdateState {
    fn default() -> Self {
        Self {
            watcher: Mutex::new(None),
            inner: Arc::new(Mutex::new(HotUpdateInner::default())),
        }
    }
}

struct EmptyAssets;

impl<R: Runtime> Assets<R> for EmptyAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

struct LiveOverrideAssets<R: Runtime> {
    fallback: Box<dyn Assets<R>>,
    override_dir: Arc<RwLock<Option<PathBuf>>>,
}

impl<R: Runtime> Assets<R> for LiveOverrideAssets<R> {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        if let Ok(guard) = self.override_dir.read() {
            if let Some(dir) = guard.as_ref() {
                if dir.join("index.html").is_file() {
                    if let Some(candidate) = safe_join_asset_path(dir, key.as_ref()) {
                        if candidate.is_file() {
                            if let Ok(bytes) = fs::read(&candidate) {
                                return Some(Cow::Owned(bytes));
                            }
                        }
                    }
                }
            }
        }
        self.fallback.get(key)
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.fallback.iter()
    }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.fallback.csp_hashes(html_path)
    }
}

fn safe_join_asset_path(base: &Path, key: &str) -> Option<PathBuf> {
    let trimmed = key.trim_start_matches('/').trim_start_matches('\\');
    let rel = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };
    let rel_path = Path::new(rel);
    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return None;
            }
        }
    }
    Some(base.join(rel_path))
}

fn discover_live_dist_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(env_dir) = std::env::var("WORKBENCH_LIVE_DIST") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("dist"));
            if let Some(repo_root) = exe_dir
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
            {
                candidates.push(repo_root.join("dist"));
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("dist"));
    }

    if let Some(manifest_parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        candidates.push(manifest_parent.join("dist"));
    }

    for cand in candidates {
        if cand.join("index.html").is_file() {
            return Some(fs::canonicalize(&cand).unwrap_or(cand));
        }
    }

    None
}

fn hash_content(content: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in content.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn parse_hot_stamp(raw: &str) -> Option<(String, Option<String>)> {
    let parsed: HotStampFile = serde_json::from_str(raw).ok()?;
    let id = parsed.build_id.trim().to_string();
    if id.is_empty() {
        return None;
    }
    Some((id, parsed.built_at))
}

fn now_epoch_string() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".to_string())
}

fn read_current_build_stamp(dist_dir: &Path) -> Option<(String, String)> {
    let stamp_path = dist_dir.join(".hot-version.json");
    if let Ok(raw) = fs::read_to_string(&stamp_path) {
        if let Some((build_id, built_at)) = parse_hot_stamp(&raw) {
            return Some((build_id, built_at.unwrap_or_else(now_epoch_string)));
        }
    }
    let index_path = dist_dir.join("index.html");
    let html = fs::read_to_string(&index_path).ok()?;
    let hash = format!("html-{:016x}", hash_content(&html));
    Some((hash, now_epoch_string()))
}

fn path_matches_filename(event_path: &Path, target_name_lower: &str) -> bool {
    event_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.to_lowercase() == target_name_lower)
        .unwrap_or(false)
}

fn start_dist_watcher(
    app: &AppHandle,
    dist_dir: PathBuf,
    hot_state: &HotUpdateState,
) -> Result<(), String> {
    let initial_stamp = read_current_build_stamp(&dist_dir);
    {
        let mut inner = hot_state
            .inner
            .lock()
            .map_err(|_| "热更新状态锁定失败".to_string())?;
        inner.dist_dir = Some(dist_dir.clone());
        if let Some((bid, bat)) = initial_stamp {
            inner.last_emitted_build_id = Some(bid);
            inner.last_built_at = Some(bat);
        }
    }

    let inner_clone = Arc::clone(&hot_state.inner);
    let dist_clone = dist_dir.clone();
    let app_handle = app.clone();

    let mut watcher = RecommendedWatcher::new(
        move |res: Result<Event, notify::Error>| {
            let Ok(event) = res else {
                return;
            };
            let is_stamp_change = event
                .paths
                .iter()
                .any(|p| path_matches_filename(p, ".hot-version.json"));
            let is_index_change = event
                .paths
                .iter()
                .any(|p| path_matches_filename(p, "index.html"));

            if !is_stamp_change && !is_index_change {
                return;
            }
            if !is_stamp_change && dist_clone.join(".hot-version.json").is_file() {
                return;
            }

            std::thread::sleep(Duration::from_millis(180));
            if !dist_clone.join("index.html").is_file() {
                return;
            }

            let Some((build_id, built_at)) = read_current_build_stamp(&dist_clone) else {
                return;
            };

            let should_emit = {
                let Ok(mut inner) = inner_clone.lock() else {
                    return;
                };
                if inner.last_emitted_build_id.as_deref() == Some(build_id.as_str()) {
                    false
                } else {
                    inner.last_emitted_build_id = Some(build_id.clone());
                    inner.last_built_at = Some(built_at.clone());
                    true
                }
            };

            if should_emit {
                let _ = app_handle.emit(
                    "frontend-hot-update",
                    FrontendHotUpdatePayload {
                        build_id,
                        built_at,
                        dist_dir: dist_clone.to_string_lossy().to_string(),
                    },
                );
            }
        },
        Config::default(),
    )
    .map_err(|e| format!("初始化前端热更新监听失败: {}", e))?;

    watcher
        .watch(&dist_dir, RecursiveMode::NonRecursive)
        .map_err(|e| format!("启动 dist 目录监听失败: {}", e))?;

    let mut slot = hot_state
        .watcher
        .lock()
        .map_err(|_| "热更新监听器槽位锁定失败".to_string())?;
    *slot = Some(watcher);
    Ok(())
}

// === Template Base Commands ===

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("读取文件失败: {}", e))
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    atomic_write_file(Path::new(&path), &content)
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let normalized = path.replace('/', "\\").replace('"', "");
        Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", normalized))
            .spawn()
            .map_err(|e| format!("打开资源管理器失败: {}", e))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前系统暂不支持在资源管理器中定位".to_string())
    }
}

#[tauri::command]
fn get_hot_update_status(state: State<'_, HotUpdateState>) -> HotUpdateStatus {
    let Ok(inner) = state.inner.lock() else {
        return HotUpdateStatus {
            enabled: false,
            mode: "embedded".to_string(),
            dist_dir: None,
            build_id: None,
            built_at: None,
        };
    };

    if let Some(dir) = &inner.dist_dir {
        HotUpdateStatus {
            enabled: true,
            mode: "live_dist".to_string(),
            dist_dir: Some(dir.to_string_lossy().to_string()),
            build_id: inner.last_emitted_build_id.clone(),
            built_at: inner.last_built_at.clone(),
        }
    } else {
        HotUpdateStatus {
            enabled: false,
            mode: "embedded".to_string(),
            dist_dir: None,
            build_id: None,
            built_at: None,
        }
    }
}

#[tauri::command]
fn open_hot_update_dir(state: State<'_, HotUpdateState>) -> Result<(), String> {
    let dir = {
        let inner = state
            .inner
            .lock()
            .map_err(|_| "热更新状态锁定失败".to_string())?;
        inner.dist_dir.clone()
    };
    let Some(target_dir) = dir else {
        return Err("当前为内嵌资源模式，未检测到外部 dist 热更新目录".to_string());
    };
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let normalized = target_dir
            .to_string_lossy()
            .replace('/', "\\")
            .replace('"', "");
        Command::new("explorer")
            .raw_arg(format!("\"{}\"", normalized))
            .spawn()
            .map_err(|e| format!("打开热更新目录失败: {}", e))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = target_dir;
        Err("当前系统暂不支持打开目录".to_string())
    }
}

// === App Domain Commands ===

#[tauri::command]
fn load_library_state() -> AppLibraryState {
    load_library()
}

#[tauri::command]
fn save_library_state(state: AppLibraryState) -> Result<(), String> {
    save_library(&state)
}

#[tauri::command]
fn get_default_dirs() -> (String, String) {
    let (d, c) = default_media_dirs();
    (
        d.to_string_lossy().to_string(),
        c.to_string_lossy().to_string(),
    )
}

#[tauri::command]
fn detect_local_tools(settings: AppSettings) -> Vec<EnvToolStatus> {
    downloader::detect_local_tools(&settings)
}

#[tauri::command]
async fn install_missing_tools(
    app: AppHandle,
    settings: AppSettings,
) -> Result<Vec<EnvToolStatus>, String> {
    downloader::install_missing_tools(&app, &settings).await
}

#[tauri::command]
fn open_path_default(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let target = Path::new(&path);
        if target.is_dir() {
            let normalized = path.replace('/', "\\").replace('"', "");
            Command::new("explorer")
                .raw_arg(format!("\"{}\"", normalized))
                .spawn()
                .map_err(|e| format!("打开文件夹失败: {}", e))?;
        } else {
            let normalized = path.replace('/', "\\").replace('"', "");
            Command::new("cmd")
                .raw_arg(format!("/C start \"\" \"{}\"", normalized))
                .creation_flags(0x08000000)
                .spawn()
                .map_err(|e| format!("打开文件失败: {}", e))?;
        }
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前系统暂不支持此操作".to_string())
    }
}

#[tauri::command]
async fn bili_get_auth_status() -> BiliAuthInfo {
    bilibili::get_auth_status().await
}

#[tauri::command]
async fn bili_qr_generate() -> Result<QrGenerateResult, String> {
    bilibili::generate_qr_code().await
}

#[tauri::command]
async fn bili_qr_poll(qrcode_key: String) -> Result<QrPollResult, String> {
    bilibili::poll_qr_code(qrcode_key).await
}

#[tauri::command]
fn bili_logout() -> Result<(), String> {
    bilibili::logout()
}

#[tauri::command]
async fn bili_fetch_account_collections(uid: String) -> Vec<BiliCollection> {
    bilibili::fetch_account_collections(&uid).await
}

#[tauri::command]
async fn bili_add_account(
    input: String,
    keyword_filter: String,
    ytdlp_path: String,
) -> Result<BiliAccount, String> {
    let parsed = parse_account_input(&input)?;
    let bin = downloader::resolve_binary(&ytdlp_path, "yt-dlp")
        .unwrap_or_else(|| "yt-dlp".to_string());
    bilibili::fetch_account_info(&parsed, &keyword_filter, &bin).await
}

#[tauri::command]
async fn bili_fetch_account_videos(
    uid: String,
    source_kind: Option<String>,
    source_id: Option<String>,
    uploader_name: Option<String>,
    keyword: String,
    page: Option<usize>,
    limit: Option<usize>,
    ytdlp_path: String,
) -> Result<Vec<ReplayVideo>, String> {
    let bin = downloader::resolve_binary(&ytdlp_path, "yt-dlp")
        .unwrap_or_else(|| "yt-dlp".to_string());
    bilibili::fetch_account_videos(
        &uid,
        source_kind.as_deref().unwrap_or("all"),
        source_id.as_deref().unwrap_or(""),
        uploader_name.as_deref().unwrap_or(""),
        &keyword,
        page.unwrap_or(1),
        limit.unwrap_or(24),
        &bin,
    )
    .await
}

#[tauri::command]
async fn bili_fetch_single_video(
    input: String,
    ytdlp_path: String,
) -> Result<ReplayVideo, String> {
    let bvid = parse_bvid_from_input(&input)?;
    let bin = downloader::resolve_binary(&ytdlp_path, "yt-dlp")
        .unwrap_or_else(|| "yt-dlp".to_string());
    bilibili::fetch_single_video_info(&bvid, &bin).await
}

#[tauri::command]
async fn download_replay(
    app: AppHandle,
    manager: State<'_, DownloadManager>,
    bvid: String,
    uploader_name: String,
    settings: AppSettings,
) -> Result<DownloadResult, String> {
    downloader::download_replay(&app, &manager, bvid, uploader_name, settings).await
}

#[tauri::command]
fn cancel_download(
    manager: State<'_, DownloadManager>,
    bvid: String,
) -> Result<bool, String> {
    downloader::cancel_download(&manager, &bvid)
}

#[tauri::command]
async fn test_ai_connection(ai: AiConfig, agy_path: Option<String>) -> Result<String, String> {
    ai_analyzer::test_ai_connection(&ai, agy_path.as_deref().unwrap_or("")).await
}

#[tauri::command]
async fn analyze_replay_highlights(
    app: AppHandle,
    video_path: String,
    bvid: String,
    cid: Option<u64>,
    video_title: String,
    duration_sec: u64,
    settings: AppSettings,
    extra_hint: String,
    analysis_mode: Option<String>,
) -> Result<Vec<HighlightClip>, String> {
    ai_analyzer::analyze_replay_highlights(
        &app,
        video_path,
        bvid,
        cid,
        video_title,
        duration_sec,
        settings,
        extra_hint,
        analysis_mode.unwrap_or_else(|| "highlights".to_string()),
    )
    .await
}

#[tauri::command]
async fn export_clips(
    app: AppHandle,
    video_path: String,
    bvid: String,
    uploader_name: String,
    clips: Vec<HighlightClip>,
    settings: AppSettings,
    index_offset: Option<usize>,
    export_mp3: Option<bool>,
) -> Result<Vec<ClipExportItemResult>, String> {
    clipper::export_clips(
        &app,
        video_path,
        bvid,
        uploader_name,
        clips,
        settings,
        index_offset,
        export_mp3.unwrap_or(false),
    )
    .await
}

#[tauri::command]
async fn bili_fetch_upload_partitions() -> Result<Vec<BiliPartition>, String> {
    bili_uploader::fetch_upload_partitions().await
}

#[tauri::command]
async fn bili_extract_clip_cover(
    video_path: String,
    settings: AppSettings,
) -> Result<String, String> {
    bili_uploader::extract_clip_cover(&video_path, &settings).await
}

#[tauri::command]
async fn bili_upload_video(
    app: AppHandle,
    manager: State<'_, bili_uploader::UploadManager>,
    request: BiliUploadRequest,
    settings: AppSettings,
) -> Result<BiliUploadResult, String> {
    bili_uploader::upload_video_to_bilibili(&app, &manager, request, settings).await
}

#[tauri::command]
fn bili_cancel_upload(
    manager: State<'_, bili_uploader::UploadManager>,
    task_id: String,
) -> bool {
    manager.cancel(&task_id)
}

#[tauri::command]
async fn media_probe_url(
    input: String,
    settings: AppSettings,
) -> Result<MediaProbeInfo, String> {
    downloader::probe_media_url(&input, &settings).await
}

#[tauri::command]
async fn download_media_asset(
    app: AppHandle,
    manager: State<'_, DownloadManager>,
    request: MediaDownloadRequest,
    settings: AppSettings,
) -> Result<MediaDownloadResult, String> {
    downloader::download_media_asset(&app, &manager, request, settings).await
}

#[tauri::command]
async fn extract_local_audio_track(
    video_path: String,
    audio_format: String,
    output_dir: Option<String>,
    settings: AppSettings,
) -> Result<String, String> {
    downloader::extract_local_audio_track(
        &video_path,
        &audio_format,
        output_dir.as_deref(),
        &settings,
    )
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    let initial_dist = discover_live_dist_dir();
    let override_dir = Arc::new(RwLock::new(initial_dist.clone()));

    let fallback_assets = context.set_assets(Box::new(EmptyAssets));
    context.set_assets(Box::new(LiveOverrideAssets {
        fallback: fallback_assets,
        override_dir,
    }));

    let hot_state = HotUpdateState::default();
    let setup_dist = initial_dist;

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(hot_state)
        .manage(DownloadManager::default())
        .manage(bili_uploader::UploadManager::default())
        .setup(move |app| {
            if let Some(dist_dir) = setup_dist.clone() {
                use tauri::Manager;
                let state = app.state::<HotUpdateState>();
                let _ = start_dist_watcher(app.handle(), dist_dir, &state);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            write_text_file,
            reveal_in_explorer,
            get_hot_update_status,
            open_hot_update_dir,
            load_library_state,
            save_library_state,
            get_default_dirs,
            detect_local_tools,
            install_missing_tools,
            open_path_default,
            bili_get_auth_status,
            bili_qr_generate,
            bili_qr_poll,
            bili_logout,
            bili_fetch_account_collections,
            bili_add_account,
            bili_fetch_account_videos,
            bili_fetch_single_video,
            download_replay,
            cancel_download,
            test_ai_connection,
            analyze_replay_highlights,
            export_clips,
            bili_fetch_upload_partitions,
            bili_extract_clip_cover,
            bili_upload_video,
            bili_cancel_upload,
            media_probe_url,
            download_media_asset,
            extract_local_audio_track,
        ])
        .run(context)
        .expect("error while running B站录播智剪");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_join_asset_path_handles_valid_and_blocks_traversal() {
        let base = Path::new("dist");
        assert_eq!(
            safe_join_asset_path(base, "/"),
            Some(base.join("index.html"))
        );
        assert_eq!(
            safe_join_asset_path(base, "/assets/app.js"),
            Some(base.join("assets/app.js"))
        );
        assert_eq!(safe_join_asset_path(base, "/../secret.txt"), None);
        assert_eq!(safe_join_asset_path(base, "..\\windows\\system32"), None);
    }

    #[test]
    fn parse_hot_stamp_reads_valid_json() {
        let raw = r#"{"buildId":"123-abc","builtAt":"2026-12-27T08:00:00Z"}"#;
        let parsed = parse_hot_stamp(raw);
        assert_eq!(
            parsed,
            Some(("123-abc".to_string(), Some("2026-12-27T08:00:00Z".to_string())))
        );
        assert_eq!(parse_hot_stamp(r#"{"buildId":"  "}"#), None);
        assert_eq!(parse_hot_stamp("not json"), None);
    }

    #[test]
    fn atomic_write_creates_and_replaces_file() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("workbench_tpl_test_{}", nanos));
        let target = dir.join("nested").join("project.json");

        atomic_write_file(&target, "{\"v\":1}").expect("first write failed");
        assert_eq!(fs::read_to_string(&target).unwrap(), "{\"v\":1}");

        atomic_write_file(&target, "{\"v\":2}").expect("second write failed");
        assert_eq!(fs::read_to_string(&target).unwrap(), "{\"v\":2}");

        let _ = fs::remove_dir_all(&dir);
    }
}
