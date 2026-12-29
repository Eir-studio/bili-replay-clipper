use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BiliAuthInfo {
    pub logged_in: bool,
    pub mid: String,
    pub uname: String,
    pub face: String,
    pub vip_status: i32,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrGenerateResult {
    pub qrcode_key: String,
    pub url: String,
    pub svg_data_uri: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPollResult {
    pub status: String, // "waiting" | "scanned" | "confirmed" | "expired" | "error"
    pub message: String,
    pub auth: Option<BiliAuthInfo>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliCollection {
    pub id: String,
    pub kind: String, // "series" | "season"
    pub name: String,
    pub total: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliAccount {
    pub uid: String,
    pub name: String,
    pub face: String,
    pub sign: String,
    pub keyword_filter: String,
    #[serde(default = "default_source_kind")]
    pub source_kind: String, // "all" | "series" | "season"
    #[serde(default)]
    pub source_id: String,
    #[serde(default)]
    pub source_name: String,
    #[serde(default)]
    pub collections: Vec<BiliCollection>,
    pub added_at: String,
    pub last_synced_at: Option<String>,
}

fn default_source_kind() -> String {
    "all".to_string()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedAccountInput {
    pub uid: String,
    pub source_kind: Option<String>,
    pub source_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightClip {
    pub id: String,
    pub start_sec: u64,
    pub end_sec: u64,
    pub summary: String,
    pub reason: String,
    pub score: f32,
    pub selected: bool,
    pub output_path: Option<String>,
    pub exported_at: Option<String>,
    #[serde(default = "default_clip_kind")]
    pub clip_kind: String, // "highlight" | "song"
    #[serde(default)]
    pub lyrics_snippet: Option<String>,
    #[serde(default)]
    pub audio_output_path: Option<String>,
    #[serde(default)]
    pub uploaded_bvid: Option<String>,
    #[serde(default)]
    pub uploaded_at: Option<String>,
}

fn default_clip_kind() -> String {
    "highlight".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayVideo {
    pub bvid: String,
    pub uid: String,
    pub uploader_name: String,
    pub title: String,
    pub pic: String,
    pub duration_sec: u64,
    pub duration_text: String,
    pub pubdate: i64,
    pub cid: Option<u64>,
    pub local_path: Option<String>,
    pub file_size_bytes: Option<u64>,
    pub download_status: String, // "idle" | "downloading" | "downloaded" | "error" | "cancelled"
    pub error_msg: Option<String>,
    pub highlights: Vec<HighlightClip>,
    #[serde(default)]
    pub analysis_mode: Option<String>, // "highlights" | "song_clips"
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    pub provider: String, // "antigravity_cli" | "gemini" | "openai_compatible"
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub custom_prompt: String,
    pub min_clips: u32,
    pub max_clips: u32,
    pub min_duration_sec: u64,
    pub max_duration_sec: u64,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            provider: "antigravity_cli".to_string(),
            base_url: String::new(),
            api_key: String::new(),
            model: "gemini-helium-medium".to_string(),
            custom_prompt: String::new(),
            min_clips: 3,
            max_clips: 8,
            min_duration_sec: 20,
            max_duration_sec: 150,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub download_dir: String,
    pub clips_dir: String,
    pub quality: String, // "1080p" | "720p" | "best"
    pub auto_analyze_and_clip: bool,
    pub clip_mode: String, // "copy" | "reencode"
    #[serde(default = "default_ai_concurrency")]
    pub ai_concurrency: usize,
    #[serde(default = "default_ai_input_mode")]
    pub ai_input_mode: String, // "audio_only" | "video_audio"
    #[serde(default = "default_analysis_mode")]
    pub default_analysis_mode: String, // "highlights" | "song_clips"
    #[serde(default)]
    pub export_song_mp3: bool,
    #[serde(default = "default_bili_upload_line")]
    pub bili_upload_line: String, // "auto" | "bldsa" | "bda2" | "tx" | "alia"
    #[serde(default = "default_bili_copyright")]
    pub bili_default_copyright: u8, // 1 = 自制, 2 = 转载
    #[serde(default = "default_bili_tid")]
    pub bili_default_tid: u16,
    #[serde(default)]
    pub agy_path: String,
    pub ytdlp_path: String,
    pub ffmpeg_path: String,
    pub ffprobe_path: String,
    pub ai: AiConfig,
}

fn default_ai_concurrency() -> usize {
    4
}

fn default_ai_input_mode() -> String {
    "audio_only".to_string()
}

fn default_analysis_mode() -> String {
    "highlights".to_string()
}

fn default_bili_upload_line() -> String {
    "auto".to_string()
}

fn default_bili_copyright() -> u8 {
    2
}

fn default_bili_tid() -> u16 {
    138
}

impl Default for AppSettings {
    fn default() -> Self {
        let (download_dir, clips_dir) = default_media_dirs();
        Self {
            download_dir: download_dir.to_string_lossy().to_string(),
            clips_dir: clips_dir.to_string_lossy().to_string(),
            quality: "1080p".to_string(),
            auto_analyze_and_clip: false,
            clip_mode: "copy".to_string(),
            ai_concurrency: default_ai_concurrency(),
            ai_input_mode: default_ai_input_mode(),
            default_analysis_mode: default_analysis_mode(),
            export_song_mp3: false,
            bili_upload_line: default_bili_upload_line(),
            bili_default_copyright: default_bili_copyright(),
            bili_default_tid: default_bili_tid(),
            agy_path: String::new(),
            ytdlp_path: String::new(),
            ffmpeg_path: String::new(),
            ffprobe_path: String::new(),
            ai: AiConfig::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppLibraryState {
    pub accounts: Vec<BiliAccount>,
    pub videos: Vec<ReplayVideo>,
    pub settings: AppSettings,
    #[serde(default)]
    pub media_tasks: Vec<MediaDownloadTask>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvToolStatus {
    pub name: String,
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallProgressEvent {
    pub tool: String,
    pub stage: String, // "downloading" | "extracting" | "done" | "error"
    pub percent: f64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub bvid: String,
    pub percent: f64,
    pub speed: String,
    pub eta: String,
    pub status: String, // "starting" | "downloading" | "merging" | "done" | "error" | "cancelled"
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    pub bvid: String,
    pub local_path: String,
    pub duration_sec: u64,
    pub file_size_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisProgressEvent {
    pub bvid: String,
    pub stage: String, // "preparing" | "uploading" | "waiting" | "analyzing" | "done" | "error"
    pub percent: f64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipProgressEvent {
    pub bvid: String,
    pub clip_id: String,
    pub index: usize,
    pub total: usize,
    pub status: String, // "running" | "done" | "error"
    pub output_path: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipExportItemResult {
    pub clip_id: String,
    pub output_path: String,
    pub exported_at: String,
    #[serde(default)]
    pub audio_output_path: Option<String>,
}

// === Bilibili Direct Uploader Models ===

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliPartitionChild {
    pub id: u16,
    pub name: String,
    pub desc: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliPartition {
    pub id: u16,
    pub name: String,
    pub children: Vec<BiliPartitionChild>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliUploadPartInput {
    pub clip_id: Option<String>,
    pub file_path: String,
    pub part_title: String,
    pub part_desc: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliUploadRequest {
    pub task_id: String,
    pub bvid_source: String,
    pub title: String,
    pub copyright: u8, // 1 = 自制, 2 = 转载
    pub source: String,
    pub tid: u16,
    pub tag: String,
    pub desc: String,
    pub dynamic_text: String,
    pub cover_path: Option<String>,
    pub auto_cover: bool,
    pub no_reprint: u8,
    pub line: String, // "auto" | "bldsa" | "bda2" | "tx" | "alia"
    pub parts: Vec<BiliUploadPartInput>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliUploadProgressEvent {
    pub task_id: String,
    pub stage: String, // "preparing" | "cover" | "uploading" | "merging" | "submitting" | "done" | "error" | "cancelled"
    pub part_index: usize,
    pub total_parts: usize,
    pub percent: f64,
    pub speed: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BiliUploadResult {
    pub task_id: String,
    pub bvid: String,
    pub aid: u64,
    pub url: String,
    pub uploaded_at: String,
    pub clip_ids: Vec<String>,
}

// === Video & Audio Track Downloader Models ===

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbeInfo {
    pub url: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail: String,
    pub duration_sec: u64,
    pub duration_text: String,
    pub extractor: String,
    pub available_heights: Vec<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadRequest {
    pub task_id: String,
    pub input: String,
    pub mode: String,         // "video_muxed" | "audio_only" | "video_and_audio" | "video_only"
    pub quality: String,      // "best" | "2160p" | "1080p" | "720p"
    pub audio_format: String, // "m4a" | "mp3" | "flac" | "wav"
    pub output_dir: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadProgressEvent {
    pub task_id: String,
    pub percent: f64,
    pub speed: String,
    pub eta: String,
    pub status: String, // "starting" | "downloading" | "extracting" | "merging" | "done" | "error" | "cancelled"
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadResult {
    pub task_id: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail: String,
    pub duration_sec: u64,
    pub video_path: Option<String>,
    pub audio_path: Option<String>,
    pub video_size_bytes: Option<u64>,
    pub audio_size_bytes: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDownloadTask {
    pub id: String,
    pub input: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail: String,
    pub duration_sec: u64,
    pub mode: String,
    pub quality: String,
    pub audio_format: String,
    pub status: String, // "downloading" | "done" | "error" | "cancelled"
    pub video_path: Option<String>,
    pub audio_path: Option<String>,
    pub video_size_bytes: Option<u64>,
    pub audio_size_bytes: Option<u64>,
    pub error_msg: Option<String>,
    pub created_at: String,
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

pub fn app_data_root() -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data).join("bili-replay-clipper");
        if let Ok(()) = fs::create_dir_all(&p) {
            return p;
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(home).join(".bili-replay-clipper");
        if let Ok(()) = fs::create_dir_all(&p) {
            return p;
        }
    }
    let p = std::env::temp_dir().join("bili-replay-clipper");
    let _ = fs::create_dir_all(&p);
    p
}

pub fn managed_bin_dir() -> PathBuf {
    let dir = app_data_root().join("bin");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn default_media_dirs() -> (PathBuf, PathBuf) {
    let base = if let Ok(profile) = std::env::var("USERPROFILE") {
        PathBuf::from(profile).join("Videos").join("B站录播智剪")
    } else {
        app_data_root().join("media")
    };
    (base.join("录播原片"), base.join("精彩切片"))
}

pub fn library_file_path() -> PathBuf {
    app_data_root().join("library.json")
}

pub fn auth_file_path() -> PathBuf {
    app_data_root().join("auth.json")
}

pub fn cookies_txt_path() -> PathBuf {
    app_data_root().join("cookies.txt")
}

pub fn atomic_write_file(target: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(".{}.{}.{}.tmp", file_name, pid, nanos);
    let tmp_path = match target.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(&tmp_name),
        _ => PathBuf::from(&tmp_name),
    };

    {
        let mut file =
            fs::File::create(&tmp_path).map_err(|e| format!("创建临时文件失败: {}", e))?;
        file.write_all(content.as_bytes()).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("写入临时文件失败: {}", e)
        })?;
        file.sync_all().map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("同步临时文件失败: {}", e)
        })?;
    }

    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..4 {
        match fs::rename(&tmp_path, target) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp_path);
    Err(format!(
        "原子替换文件失败: {}",
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "未知错误".to_string())
    ))
}

pub fn load_library() -> AppLibraryState {
    let path = library_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut state) = serde_json::from_str::<AppLibraryState>(&raw) {
            let has_agy = crate::downloader::resolve_agy_binary(&state.settings.agy_path).is_some();
            if state.settings.ai.provider == "gemini"
                && state.settings.ai.api_key.trim().is_empty()
                && has_agy
            {
                state.settings.ai.provider = "antigravity_cli".to_string();
                state.settings.ai.model = "gemini-helium-medium".to_string();
            } else if state.settings.ai.provider == "antigravity_cli" && !has_agy {
                // Friendly default on machines without Antigravity CLI installed
                state.settings.ai.provider = "gemini".to_string();
                if state.settings.ai.base_url.trim().is_empty() {
                    state.settings.ai.base_url =
                        "https://generativelanguage.googleapis.com".to_string();
                }
                if state.settings.ai.model.trim().is_empty()
                    || state.settings.ai.model == "gemini-helium-medium"
                {
                    state.settings.ai.model = "gemini-2.5-flash".to_string();
                }
            }
            return state;
        }
    }
    let mut state = AppLibraryState::default();
    if crate::downloader::resolve_agy_binary("").is_none() {
        state.settings.ai.provider = "gemini".to_string();
        state.settings.ai.base_url = "https://generativelanguage.googleapis.com".to_string();
        state.settings.ai.model = "gemini-2.5-flash".to_string();
    }
    state
}

pub fn save_library(state: &AppLibraryState) -> Result<(), String> {
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| format!("序列化工程库失败: {}", e))?;
    atomic_write_file(&library_file_path(), &json)
}

pub fn parse_uid_from_input(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入 UP主 UID 或 B站空间链接".to_string());
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Ok(trimmed.to_string());
    }
    if let Some(pos) = trimmed.find("space.bilibili.com/") {
        let rest = &trimmed[pos + "space.bilibili.com/".len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return Ok(digits);
        }
    }
    // Fallback: extract digits after mid=
    if let Some(pos) = trimmed.find("mid=") {
        let rest = &trimmed[pos + 4..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return Ok(digits);
        }
    }
    Err("无法识别 UP主 UID，请输入纯数字 UID 或类似 https://space.bilibili.com/123456 的链接".to_string())
}

pub fn parse_account_input(input: &str) -> Result<ParsedAccountInput, String> {
    let trimmed = input.trim();
    let uid = parse_uid_from_input(trimmed)?;
    let mut source_kind: Option<String> = None;
    let mut source_id: Option<String> = None;

    // New URL format: space.bilibili.com/{uid}/lists/{id}?type=series|season
    if let Some(pos) = trimmed.find("/lists/") {
        let rest = &trimmed[pos + "/lists/".len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            source_id = Some(digits);
            let lower = trimmed.to_lowercase();
            if lower.contains("type=season") {
                source_kind = Some("season".to_string());
            } else {
                source_kind = Some("series".to_string());
            }
        }
    }

    // Legacy URL format: channel/seriesdetail?sid=... or channel/collectiondetail?sid=...
    if source_id.is_none() {
        let lower = trimmed.to_lowercase();
        let is_series = lower.contains("seriesdetail");
        let is_season = lower.contains("collectiondetail");
        if is_series || is_season {
            if let Some(pos) = lower.find("sid=") {
                let rest = &trimmed[pos + 4..];
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() {
                    source_id = Some(digits);
                    source_kind = Some(if is_season { "season" } else { "series" }.to_string());
                }
            }
        }
    }

    Ok(ParsedAccountInput {
        uid,
        source_kind,
        source_id,
    })
}

pub fn parse_bvid_from_input(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入 BV 号或视频链接".to_string());
    }
    let bytes = trimmed.as_bytes();
    for i in 0..bytes.len() {
        if i + 2 <= bytes.len()
            && (bytes[i] == b'B' || bytes[i] == b'b')
            && (bytes[i + 1] == b'V' || bytes[i + 1] == b'v')
        {
            let rest = &trimmed[i + 2..];
            let code: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            if code.len() >= 10 {
                return Ok(format!("BV{}", &code[..code.len().min(12)]));
            }
        }
    }
    Err("无法识别 BV 号，请输入类似 BV1xx411c7mD 或完整 B站视频链接".to_string())
}

pub fn parse_duration_str(s: &str) -> u64 {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return 0;
    }
    if let Ok(sec) = trimmed.parse::<f64>() {
        return sec.max(0.0).round() as u64;
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    match parts.len() {
        2 => {
            let m = parts[0].trim().parse::<u64>().unwrap_or(0);
            let sec = parts[1].trim().parse::<f64>().unwrap_or(0.0).round() as u64;
            m * 60 + sec
        }
        3 => {
            let h = parts[0].trim().parse::<u64>().unwrap_or(0);
            let m = parts[1].trim().parse::<u64>().unwrap_or(0);
            let sec = parts[2].trim().parse::<f64>().unwrap_or(0.0).round() as u64;
            h * 3600 + m * 60 + sec
        }
        _ => 0,
    }
}

pub fn format_duration(total_sec: u64) -> String {
    let h = total_sec / 3600;
    let m = (total_sec % 3600) / 60;
    let s = total_sec % 60;
    if h > 0 {
        format!("{:02}:{:02}:{:02}", h, m, s)
    } else {
        format!("{:02}:{:02}", m, s)
    }
}

pub fn sanitize_filename(summary: &str, max_chars: usize) -> String {
    let mut cleaned = String::with_capacity(summary.len());
    let mut last_was_space = false;
    for ch in summary.trim().chars() {
        let forbidden = matches!(
            ch,
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\r' | '\n' | '\t'
        );
        if forbidden || ch.is_control() {
            if !last_was_space && !cleaned.is_empty() {
                cleaned.push('_');
                last_was_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !last_was_space && !cleaned.is_empty() {
                cleaned.push(' ');
                last_was_space = true;
            }
        } else {
            cleaned.push(ch);
            last_was_space = false;
        }
    }
    let trimmed = cleaned.trim().trim_matches(|c| c == '.' || c == '_' || c == ' ');
    let limited: String = trimmed.chars().take(max_chars).collect();
    let final_str = limited.trim().trim_matches(|c| c == '.' || c == '_' || c == ' ');
    if final_str.is_empty() {
        "精彩片段".to_string()
    } else {
        final_str.to_string()
    }
}

pub fn normalize_bili_image_url(url: &str) -> String {
    let t = url.trim();
    if t.is_empty() {
        return String::new();
    }
    if t.starts_with("//") {
        format!("https:{}", t)
    } else if let Some(rest) = t.strip_prefix("http://") {
        format!("https://{}", rest)
    } else {
        t.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_uid_works_for_plain_and_urls() {
        assert_eq!(parse_uid_from_input("123456").unwrap(), "123456");
        assert_eq!(
            parse_uid_from_input("https://space.bilibili.com/3493123456/video?tid=0").unwrap(),
            "3493123456"
        );
        assert_eq!(
            parse_uid_from_input("space.bilibili.com/9988").unwrap(),
            "9988"
        );
        assert!(parse_uid_from_input("abc").is_err());
    }

    #[test]
    fn parse_account_input_extracts_series_and_season() {
        let series = parse_account_input("https://space.bilibili.com/3821157/lists/215665?type=series").unwrap();
        assert_eq!(series.uid, "3821157");
        assert_eq!(series.source_kind.as_deref(), Some("series"));
        assert_eq!(series.source_id.as_deref(), Some("215665"));

        let season = parse_account_input("https://space.bilibili.com/3821157/lists/2038840?type=season").unwrap();
        assert_eq!(season.uid, "3821157");
        assert_eq!(season.source_kind.as_deref(), Some("season"));
        assert_eq!(season.source_id.as_deref(), Some("2038840"));

        let legacy = parse_account_input("https://space.bilibili.com/3821157/channel/seriesdetail?sid=215665").unwrap();
        assert_eq!(legacy.uid, "3821157");
        assert_eq!(legacy.source_kind.as_deref(), Some("series"));
        assert_eq!(legacy.source_id.as_deref(), Some("215665"));

        let plain = parse_account_input("3821157").unwrap();
        assert_eq!(plain.uid, "3821157");
        assert_eq!(plain.source_kind, None);
        assert_eq!(plain.source_id, None);
    }

    #[test]
    fn parse_bvid_works_for_plain_and_urls() {
        assert_eq!(
            parse_bvid_from_input("BV1xx411c7mD").unwrap(),
            "BV1xx411c7mD"
        );
        assert_eq!(
            parse_bvid_from_input("https://www.bilibili.com/video/BV1Ab4y1z789/?spm_id_from=333").unwrap(),
            "BV1Ab4y1z789"
        );
        assert!(parse_bvid_from_input("hello").is_err());
    }

    #[test]
    fn parse_duration_handles_formats() {
        assert_eq!(parse_duration_str("01:02:03"), 3723);
        assert_eq!(parse_duration_str("12:34"), 754);
        assert_eq!(parse_duration_str("95"), 95);
        assert_eq!(parse_duration_str("125.7"), 126);
        assert_eq!(format_duration(3723), "01:02:03");
        assert_eq!(format_duration(754), "12:34");
    }

    #[test]
    fn sanitize_filename_strips_windows_chars() {
        assert_eq!(
            sanitize_filename("主播/神操作: 全场沸腾?!*<>|\"", 40),
            "主播_神操作_全场沸腾_!"
        );
        assert_eq!(sanitize_filename("   \n\t  ", 40), "精彩片段");
        assert_eq!(
            sanitize_filename("一二三四五六七八九十", 5),
            "一二三四五"
        );
    }

    #[test]
    fn normalize_image_url_upgrades_to_https() {
        assert_eq!(
            normalize_bili_image_url("//i0.hdslb.com/bfs/face/a.jpg"),
            "https://i0.hdslb.com/bfs/face/a.jpg"
        );
        assert_eq!(
            normalize_bili_image_url("http://i0.hdslb.com/bfs/face/a.jpg"),
            "https://i0.hdslb.com/bfs/face/a.jpg"
        );
    }
}
