use crate::bilibili::{build_cookie_header, get_stored_cookies};
use crate::downloader::{probe_video_duration_and_size, resolve_binary};
use crate::models::{
    app_data_root, now_iso, AppSettings, BiliPartition, BiliPartitionChild,
    BiliUploadProgressEvent, BiliUploadRequest, BiliUploadResult,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::header::{CONTENT_LENGTH, CONTENT_TYPE, COOKIE, ORIGIN, REFERER};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio::process::Command;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UPLOAD_REFERER: &str = "https://member.bilibili.com/platform/upload/video/frame";
const PROBE_LIST_TIMEOUT: Duration = Duration::from_secs(12);
const PROBE_LINE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PROBE_POST_MB: f64 = 4.0;
const DEFAULT_PROBE_POST_MB: f64 = 0.1;

#[derive(Default)]
pub struct UploadManager {
    pub cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl UploadManager {
    fn register(&self, task_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.cancels.lock() {
            guard.insert(task_id.to_string(), Arc::clone(&flag));
        }
        flag
    }

    fn unregister(&self, task_id: &str) {
        if let Ok(mut guard) = self.cancels.lock() {
            guard.remove(task_id);
        }
    }

    pub fn cancel(&self, task_id: &str) -> bool {
        if let Ok(guard) = self.cancels.lock() {
            if let Some(flag) = guard.get(task_id) {
                flag.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }
}

fn hidden_tokio_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd
}

#[derive(Clone, Debug)]
struct UploadLine {
    name: &'static str,
    query: String,
    probe_url: String,
}

fn preset_line(name: &str) -> UploadLine {
    match name {
        "bda2" => UploadLine {
            name: "bda2",
            query: "probe_version=20221109&upcdn=bda2&zone=cs".to_string(),
            probe_url: "//upos-cs-upcdnbda2.bilivideo.com/OK".to_string(),
        },
        "tx" => UploadLine {
            name: "tx",
            query: "zone=cs&upcdn=tx&probe_version=20221109".to_string(),
            probe_url: "//upos-cs-upcdntx.bilivideo.com/OK".to_string(),
        },
        "alia" => UploadLine {
            name: "alia",
            query: "zone=cs&upcdn=alia&probe_version=20221109".to_string(),
            probe_url: "//upos-cs-upcdnalia.bilivideo.com/OK".to_string(),
        },
        _ => UploadLine {
            name: "bldsa",
            query: "zone=cs&upcdn=bldsa&probe_version=20221109".to_string(),
            probe_url: "//upos-cs-upcdnbldsa.bilivideo.com/OK".to_string(),
        },
    }
}

#[derive(Deserialize, Debug)]
struct ProbeResponse {
    #[serde(rename = "OK")]
    ok: u8,
    #[serde(default)]
    lines: Vec<Value>,
    #[serde(default)]
    probe: Value,
}

#[derive(Deserialize, Debug, Clone)]
struct UposBucket {
    chunk_size: usize,
    auth: String,
    endpoint: String,
    biz_id: u64,
    upos_uri: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct UposPart {
    part_number: usize,
    e_tag: String,
}

#[derive(Serialize, Debug)]
struct StudioVideoPart {
    title: String,
    filename: String,
    desc: String,
}

fn build_http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(CHROME_UA)
        .build()
        .map_err(|e| format!("初始化上传 HTTP 客户端失败: {}", e))
}

fn require_auth_cookies() -> Result<(BTreeMap<String, String>, String), String> {
    let cookies = get_stored_cookies()
        .ok_or_else(|| "尚未登录 B站账号，请先在左下角点击「扫码登录」".to_string())?;
    let has_sess = cookies
        .get("SESSDATA")
        .is_some_and(|v| !v.trim().is_empty());
    let csrf = cookies
        .get("bili_jct")
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    if !has_sess || csrf.is_none() {
        return Err("B站登录凭证缺少 SESSDATA 或 bili_jct，请重新扫码登录".to_string());
    }
    Ok((cookies, csrf.unwrap()))
}

pub fn truncate_bili_title(title: &str, max_chars: usize) -> String {
    let trimmed = title.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    if max_chars <= 3 {
        return trimmed.chars().take(max_chars).collect();
    }
    let prefix: String = trimmed.chars().take(max_chars - 3).collect();
    format!("{}...", prefix)
}

pub fn normalize_bili_tags(raw: &str) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for piece in raw.replace('，', ",").replace('、', ",").split(',') {
        let tag = piece.trim();
        if tag.is_empty() {
            continue;
        }
        let clipped: String = tag.chars().take(20).collect();
        if seen.insert(clipped.to_lowercase()) {
            out.push(clipped);
            if out.len() >= 10 {
                break;
            }
        }
    }
    out
}

pub fn extract_upos_filename(upos_uri: &str) -> Result<String, String> {
    let trimmed = upos_uri.trim().trim_start_matches("upos://");
    let file_name = trimmed.rsplit('/').next().unwrap_or(trimmed);
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    if stem.is_empty() {
        Err(format!("UPOS 响应缺少有效 filename：{}", upos_uri))
    } else {
        Ok(stem.to_string())
    }
}

fn normalize_endpoint(endpoint: &str) -> String {
    let t = endpoint.trim().trim_end_matches('/');
    if t.starts_with("http://") || t.starts_with("https://") {
        t.to_string()
    } else {
        format!("https:{}", t)
    }
}

pub fn validate_upload_request(req: &BiliUploadRequest) -> Result<(String, Vec<String>), String> {
    let title = truncate_bili_title(&req.title, 80);
    if title.is_empty() {
        return Err("稿件标题不能为空".to_string());
    }
    let tags = normalize_bili_tags(&req.tag);
    if tags.is_empty() {
        return Err("请至少填写 1 个视频标签（用逗号分隔）".to_string());
    }
    if req.copyright == 2 && req.source.trim().is_empty() {
        return Err("转载稿件必须填写转载来源链接".to_string());
    }
    if req.tid == 0 {
        return Err("请选择投稿分区".to_string());
    }
    if req.parts.is_empty() {
        return Err("没有可上传的视频分P".to_string());
    }
    Ok((title, tags))
}

fn build_studio_payload(
    req: &BiliUploadRequest,
    title: &str,
    tags_joined: &str,
    cover_url: &str,
    videos: &[StudioVideoPart],
) -> Value {
    json!({
        "copyright": req.copyright,
        "source": if req.copyright == 2 { req.source.trim() } else { "" },
        "tid": req.tid,
        "cover": cover_url,
        "title": title,
        "desc_format_id": 0,
        "desc": req.desc.trim(),
        "dynamic": req.dynamic_text.trim(),
        "subtitle": {
            "open": 0,
            "lan": ""
        },
        "tag": tags_joined,
        "videos": videos,
        "no_reprint": if req.copyright == 1 { req.no_reprint } else { 0 },
        "open_elec": 0,
        "dolby": 0,
        "lossless_music": 0,
        "interactive": 0,
        "charging_pay": 0
    })
}

pub fn parse_typelist_json(json: &Value) -> Vec<BiliPartition> {
    let Some(arr) = json.pointer("/data/typelist").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for parent in arr {
        let Some(pid) = parent.get("id").and_then(|v| v.as_u64()) else {
            continue;
        };
        let pname = parent
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if pname.is_empty() {
            continue;
        }
        let mut children = Vec::new();
        if let Some(ch_arr) = parent.get("children").and_then(|v| v.as_array()) {
            for ch in ch_arr {
                let Some(cid) = ch.get("id").and_then(|v| v.as_u64()) else {
                    continue;
                };
                let cname = ch
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let desc = ch
                    .get("desc")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !cname.is_empty() {
                    children.push(BiliPartitionChild {
                        id: cid as u16,
                        name: cname,
                        desc,
                    });
                }
            }
        }
        if !children.is_empty() {
            out.push(BiliPartition {
                id: pid as u16,
                name: pname,
                children,
            });
        }
    }
    out
}

pub fn default_bili_partitions() -> Vec<BiliPartition> {
    vec![
        BiliPartition {
            id: 3,
            name: "音乐".to_string(),
            children: vec![
                BiliPartitionChild {
                    id: 31,
                    name: "翻唱".to_string(),
                    desc: "一切非官方人声演绎的歌曲作品".to_string(),
                },
                BiliPartitionChild {
                    id: 29,
                    name: "音乐现场".to_string(),
                    desc: "音乐实况/直播歌切现场".to_string(),
                },
                BiliPartitionChild {
                    id: 59,
                    name: "演奏".to_string(),
                    desc: "器乐演奏/弹唱".to_string(),
                },
                BiliPartitionChild {
                    id: 130,
                    name: "音乐综合".to_string(),
                    desc: "综合音乐内容".to_string(),
                },
            ],
        },
        BiliPartition {
            id: 160,
            name: "生活".to_string(),
            children: vec![
                BiliPartitionChild {
                    id: 138,
                    name: "搞笑".to_string(),
                    desc: "各种沙雕搞笑名场面".to_string(),
                },
                BiliPartitionChild {
                    id: 21,
                    name: "日常".to_string(),
                    desc: "直播日常/杂谈切片".to_string(),
                },
            ],
        },
        BiliPartition {
            id: 4,
            name: "游戏".to_string(),
            children: vec![
                BiliPartitionChild {
                    id: 17,
                    name: "单机游戏".to_string(),
                    desc: "单机游戏实况切片".to_string(),
                },
                BiliPartitionChild {
                    id: 171,
                    name: "电子竞技".to_string(),
                    desc: "电竞比赛与高能操作".to_string(),
                },
                BiliPartitionChild {
                    id: 65,
                    name: "网络游戏".to_string(),
                    desc: "网络游戏精彩集锦".to_string(),
                },
                BiliPartitionChild {
                    id: 172,
                    name: "手机游戏".to_string(),
                    desc: "手机游戏内容".to_string(),
                },
            ],
        },
        BiliPartition {
            id: 5,
            name: "娱乐".to_string(),
            children: vec![
                BiliPartitionChild {
                    id: 71,
                    name: "综艺".to_string(),
                    desc: "娱乐综艺/直播节目".to_string(),
                },
                BiliPartitionChild {
                    id: 265,
                    name: "娱乐杂谈".to_string(),
                    desc: "娱乐相关杂谈与切片".to_string(),
                },
            ],
        },
        BiliPartition {
            id: 1,
            name: "动画".to_string(),
            children: vec![BiliPartitionChild {
                id: 27,
                name: "综合".to_string(),
                desc: "综合二次元/虚拟主播内容".to_string(),
            }],
        },
    ]
}

pub async fn fetch_upload_partitions() -> Result<Vec<BiliPartition>, String> {
    let (cookies, _) = require_auth_cookies()?;
    let client = build_http_client(15)?;
    let resp = client
        .get("https://member.bilibili.com/x/vupre/web/archive/pre")
        .header(COOKIE, build_cookie_header(&cookies))
        .header(REFERER, UPLOAD_REFERER)
        .send()
        .await;

    if let Ok(r) = resp {
        if let Ok(json) = r.json::<Value>().await {
            if json.get("code").and_then(|c| c.as_i64()) == Some(0) {
                let parsed = parse_typelist_json(&json);
                if !parsed.is_empty() {
                    return Ok(parsed);
                }
            }
        }
    }
    Ok(default_bili_partitions())
}

pub async fn extract_clip_cover(
    video_path: &str,
    settings: &AppSettings,
) -> Result<String, String> {
    let source = Path::new(video_path);
    if !source.is_file() {
        return Err(format!("找不到视频文件：{}", video_path));
    }
    let ffmpeg_bin = resolve_binary(&settings.ffmpeg_path, "ffmpeg")
        .ok_or_else(|| "未检测到 ffmpeg，无法截取封面".to_string())?;
    let ffprobe_bin = resolve_binary(&settings.ffprobe_path, "ffprobe")
        .unwrap_or_else(|| "ffprobe".to_string());

    let (dur, _) = probe_video_duration_and_size(&ffprobe_bin, source).await;
    let seek_sec = if dur >= 12 {
        (dur / 4).max(3).min(dur.saturating_sub(2))
    } else if dur >= 4 {
        dur / 2
    } else {
        1
    };

    let covers_dir = app_data_root().join("covers");
    fs::create_dir_all(&covers_dir).map_err(|e| format!("创建封面缓存目录失败: {}", e))?;

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let out_path = covers_dir.join(format!("cover_{}.jpg", nanos));

    let out = hidden_tokio_command(&ffmpeg_bin)
        .args(["-y", "-ss", &seek_sec.to_string()])
        .arg("-i")
        .arg(source)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale='min(1280,iw)':-2",
            "-q:v",
            "3",
        ])
        .arg(&out_path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("截取封面失败: {}", e))?;

    if !out.status.success() || !out_path.is_file() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "ffmpeg 截取封面失败：{}",
            err.lines().last().unwrap_or("未知错误")
        ));
    }

    Ok(out_path.to_string_lossy().to_string())
}

async fn select_upload_line(client: &Client, requested: &str) -> UploadLine {
    match requested {
        "bldsa" | "bda2" | "tx" | "alia" => return preset_line(requested),
        _ => {}
    }

    let probe_res = client
        .get("https://member.bilibili.com/preupload?r=probe")
        .timeout(PROBE_LIST_TIMEOUT)
        .send()
        .await;

    let Ok(resp) = probe_res else {
        return preset_line("bldsa");
    };
    let Ok(body) = resp.json::<ProbeResponse>().await else {
        return preset_line("bldsa");
    };
    if body.ok != 1 {
        return preset_line("bldsa");
    }

    let post_mb = body
        .probe
        .get("post")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(DEFAULT_PROBE_POST_MB)
        .min(MAX_PROBE_POST_MB);
    let use_get = !body.probe.get("get").is_none_or(|v| v.is_null());

    let mut best: Option<(u128, UploadLine)> = None;
    for raw in body.lines {
        if raw.get("os").and_then(|v| v.as_str()) != Some("upos") {
            continue;
        }
        let Some(query) = raw.get("query").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(probe_url_raw) = raw.get("probe_url").and_then(|v| v.as_str()) else {
            continue;
        };
        let url = normalize_endpoint(probe_url_raw);
        let started = Instant::now();
        let req_fut = if use_get {
            client.get(&url).timeout(PROBE_LINE_TIMEOUT).send()
        } else {
            let payload_len = (post_mb * 1024.0 * 1024.0) as usize;
            client
                .post(&url)
                .body(vec![0u8; payload_len])
                .timeout(PROBE_LINE_TIMEOUT)
                .send()
        };
        if let Ok(Ok(r)) = tokio::time::timeout(PROBE_LINE_TIMEOUT, req_fut).await {
            if r.status().is_success() {
                let cost = started.elapsed().as_millis();
                if best.as_ref().is_none_or(|(best_cost, _)| cost < *best_cost) {
                    best = Some((
                        cost,
                        UploadLine {
                            name: "auto",
                            query: query.to_string(),
                            probe_url: probe_url_raw.to_string(),
                        },
                    ));
                }
            }
        }
    }

    best.map(|(_, line)| line)
        .unwrap_or_else(|| preset_line("bldsa"))
}

async fn upload_cover_image(
    client: &Client,
    cookies: &BTreeMap<String, String>,
    csrf: &str,
    cover_path: &Path,
) -> Result<String, String> {
    let bytes = fs::read(cover_path).map_err(|e| format!("读取封面文件失败: {}", e))?;
    let mime = match cover_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "image/jpeg",
    };
    let data_uri = format!("data:{};base64,{}", mime, BASE64.encode(&bytes));
    let form_body = format!(
        "cover={}&csrf={}",
        urlencoding::encode(&data_uri),
        urlencoding::encode(csrf)
    );

    let resp = client
        .post("https://member.bilibili.com/x/vu/web/cover/up")
        .header(COOKIE, build_cookie_header(cookies))
        .header(REFERER, UPLOAD_REFERER)
        .header(ORIGIN, "https://member.bilibili.com")
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
        .map_err(|e| format!("上传封面失败: {}", e))?;

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析封面上传响应失败: {}", e))?;
    if body.get("code").and_then(|c| c.as_i64()) != Some(0) {
        let msg = body
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("未知错误");
        return Err(format!("上传封面被拒绝：{}", msg));
    }
    body.pointer("/data/url")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "封面上传成功但未返回 URL".to_string())
}

fn translate_bili_submit_error(code: i64, message: &str) -> String {
    let lower = message.to_lowercase();
    if code == -101 {
        return "B站登录状态已失效，请重新扫码登录".to_string();
    }
    if code == 601 {
        return "上传请求过于频繁（B站限流 code=601），请稍后再试".to_string();
    }
    if code == 21015
        || code == 21070
        || message.contains("验证")
        || message.contains("风控")
        || lower.contains("captcha")
    {
        return format!(
            "触发 B站风控/人机验证（code={}: {}）。请稍后重试，或前往 B站创作中心网页端完成验证后发布",
            code, message
        );
    }
    format!("B站投稿失败（code={}）：{}", code, message)
}

#[allow(clippy::too_many_arguments)]
async fn upload_single_part_upos(
    app: &AppHandle,
    client: &Client,
    cookies: &BTreeMap<String, String>,
    line: &UploadLine,
    task_id: &str,
    part_index: usize,
    total_parts: usize,
    file_path: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<String, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("上传已取消".to_string());
    }
    let meta = fs::metadata(file_path).map_err(|e| format!("读取视频文件失败: {}", e))?;
    let total_size = meta.len();
    if total_size == 0 {
        return Err("视频文件为空，无法上传".to_string());
    }
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("video.mp4")
        .to_string();

    // 1. preupload
    let preupload_url = format!(
        "https://member.bilibili.com/preupload?{}&name={}&r=upos&profile={}&ssl=0&version=2.14.0&build=2140000&size={}",
        line.query,
        urlencoding::encode(&file_name),
        urlencoding::encode("ugcupos/bup"),
        total_size
    );
    let pre_resp = client
        .get(&preupload_url)
        .header(COOKIE, build_cookie_header(cookies))
        .header(REFERER, UPLOAD_REFERER)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("申请 UPOS 预上传失败: {}", e))?;

    let pre_status = pre_resp.status();
    let pre_text = pre_resp.text().await.unwrap_or_default();
    if !pre_status.is_success() {
        if let Ok(j) = serde_json::from_str::<Value>(&pre_text) {
            let code = j.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
            let msg = j.get("message").and_then(|m| m.as_str()).unwrap_or(&pre_text);
            return Err(translate_bili_submit_error(code, msg));
        }
        return Err(format!("UPOS 预上传失败 ({}): {}", pre_status, pre_text));
    }

    let bucket: UposBucket = serde_json::from_str(&pre_text)
        .map_err(|e| format!("解析 UPOS 预上传信息失败: {}（{}）", e, pre_text))?;
    let chunk_size = bucket.chunk_size.max(2 * 1024 * 1024) as u64;
    let total_chunks = total_size.div_ceil(chunk_size) as usize;
    let upos_url = format!(
        "{}/{}",
        normalize_endpoint(&bucket.endpoint),
        bucket.upos_uri.trim_start_matches("upos://")
    );

    // 2. Init multipart upload
    let init_resp = client
        .post(format!("{}?uploads&output=json", upos_url))
        .header("X-Upos-Auth", &bucket.auth)
        .timeout(Duration::from_secs(45))
        .send()
        .await
        .map_err(|e| format!("初始化 UPOS 分片会话失败: {}", e))?;
    let init_json: Value = init_resp
        .json()
        .await
        .map_err(|e| format!("解析 UPOS 初始化响应失败: {}", e))?;
    let upload_id = init_json
        .get("upload_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("UPOS 未返回 upload_id：{}", init_json))?
        .to_string();

    // 3. Concurrent chunk upload (up to 3 concurrent, reading each chunk from disk after permit)
    let sem = Arc::new(Semaphore::new(3));
    let uploaded_bytes = Arc::new(AtomicU64::new(0));
    let started_at = Instant::now();
    let mut join_set: JoinSet<Result<UposPart, String>> = JoinSet::new();

    for chunk_idx in 0..total_chunks {
        let start = (chunk_idx as u64) * chunk_size;
        let end = (start + chunk_size).min(total_size);
        let len = (end - start) as usize;
        let part_number = chunk_idx + 1;

        let sem_c = Arc::clone(&sem);
        let cancel_c = Arc::clone(cancel);
        let uploaded_c = Arc::clone(&uploaded_bytes);
        let client_c = client.clone();
        let upos_url_c = upos_url.clone();
        let auth_c = bucket.auth.clone();
        let upload_id_c = upload_id.clone();
        let file_path_c = file_path.to_path_buf();
        let app_c = app.clone();
        let task_id_c = task_id.to_string();

        join_set.spawn(async move {
            let _permit = sem_c
                .acquire()
                .await
                .map_err(|_| "上传并发槽位异常".to_string())?;
            if cancel_c.load(Ordering::SeqCst) {
                return Err("上传已取消".to_string());
            }

            let mut file = tokio::fs::File::open(&file_path_c)
                .await
                .map_err(|e| format!("打开视频分片失败: {}", e))?;
            file.seek(SeekFrom::Start(start))
                .await
                .map_err(|e| format!("定位视频分片失败: {}", e))?;
            let mut buf = vec![0u8; len];
            file.read_exact(&mut buf)
                .await
                .map_err(|e| format!("读取视频分片失败: {}", e))?;

            let mut last_err = String::new();
            for attempt in 0..3 {
                if cancel_c.load(Ordering::SeqCst) {
                    return Err("上传已取消".to_string());
                }
                let req = client_c
                    .put(&upos_url_c)
                    .header("X-Upos-Auth", &auth_c)
                    .header(CONTENT_LENGTH, len)
                    .header(CONTENT_TYPE, "application/octet-stream")
                    .query(&[
                        ("uploadId", upload_id_c.as_str()),
                        ("chunks", &total_chunks.to_string()),
                        ("total", &total_size.to_string()),
                        ("chunk", &chunk_idx.to_string()),
                        ("size", &len.to_string()),
                        ("partNumber", &part_number.to_string()),
                        ("start", &start.to_string()),
                        ("end", &end.to_string()),
                    ])
                    .timeout(Duration::from_secs(240))
                    .body(buf.clone());

                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let done = uploaded_c.fetch_add(len as u64, Ordering::Relaxed) + len as u64;
                        let part_pct = (done as f64 / total_size as f64) * 100.0;
                        let overall_pct = (((part_index.saturating_sub(1)) as f64)
                            + (done as f64 / total_size as f64))
                            / total_parts.max(1) as f64
                            * 92.0;
                        let elapsed = started_at.elapsed().as_secs_f64().max(0.2);
                        let speed_mb = (done as f64 / 1024.0 / 1024.0) / elapsed;
                        let _ = app_c.emit(
                            "bili-upload-progress",
                            BiliUploadProgressEvent {
                                task_id: task_id_c,
                                stage: "uploading".to_string(),
                                part_index,
                                total_parts,
                                percent: overall_pct.clamp(1.0, 94.0),
                                speed: format!("{:.2} MB/s", speed_mb),
                                message: format!(
                                    "正在上传 P{}/{}（{:.1}%）…",
                                    part_index, total_parts, part_pct
                                ),
                            },
                        );
                        return Ok(UposPart {
                            part_number,
                            e_tag: "etag".to_string(),
                        });
                    }
                    Ok(resp) => {
                        let st = resp.status();
                        let txt = resp.text().await.unwrap_or_default();
                        last_err = format!("分片 {} 上传失败 ({}): {}", part_number, st, txt);
                    }
                    Err(e) => {
                        last_err = format!("分片 {} 网络异常: {}", part_number, e);
                    }
                }
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(800 * (attempt + 1) as u64)).await;
                }
            }
            Err(last_err)
        });
    }

    let mut parts: Vec<UposPart> = Vec::with_capacity(total_chunks);
    while let Some(res) = join_set.join_next().await {
        match res {
            Ok(Ok(part)) => parts.push(part),
            Ok(Err(e)) => {
                join_set.abort_all();
                return Err(e);
            }
            Err(e) => {
                join_set.abort_all();
                return Err(format!("上传分片任务异常中断: {}", e));
            }
        }
    }

    parts.sort_by_key(|p| p.part_number);
    for (idx, part) in parts.iter().enumerate() {
        if part.part_number != idx + 1 {
            return Err(format!(
                "分片序号不连续：期望 {}，实际 {}",
                idx + 1,
                part.part_number
            ));
        }
    }

    // 4. Complete multipart upload
    let _ = app.emit(
        "bili-upload-progress",
        BiliUploadProgressEvent {
            task_id: task_id.to_string(),
            stage: "merging".to_string(),
            part_index,
            total_parts,
            percent: ((part_index as f64) / total_parts.max(1) as f64) * 92.0,
            speed: String::new(),
            message: format!("正在合并 P{}/{} 分片…", part_index, total_parts),
        },
    );

    let complete_resp = client
        .post(&upos_url)
        .header("X-Upos-Auth", &bucket.auth)
        .query(&[
            ("name", file_name.as_str()),
            ("uploadId", upload_id.as_str()),
            ("biz_id", &bucket.biz_id.to_string()),
            ("output", "json"),
            ("profile", "ugcupos/bup"),
        ])
        .json(&json!({ "parts": parts }))
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("通知 UPOS 合片失败: {}", e))?;

    let complete_json: Value = complete_resp
        .json()
        .await
        .map_err(|e| format!("解析 UPOS 合片响应失败: {}", e))?;
    if complete_json.get("OK").and_then(|v| v.as_i64()) != Some(1) {
        return Err(format!("UPOS 合片未确认成功：{}", complete_json));
    }

    extract_upos_filename(&bucket.upos_uri)
}

pub async fn upload_video_to_bilibili(
    app: &AppHandle,
    manager: &UploadManager,
    req: BiliUploadRequest,
    settings: AppSettings,
) -> Result<BiliUploadResult, String> {
    let (title, tags) = validate_upload_request(&req)?;
    let (cookies, csrf) = require_auth_cookies()?;
    let client = build_http_client(60)?;
    let cancel = manager.register(&req.task_id);
    let total_parts = req.parts.len();

    let emit = |stage: &str, part_index: usize, percent: f64, speed: &str, msg: &str| {
        let _ = app.emit(
            "bili-upload-progress",
            BiliUploadProgressEvent {
                task_id: req.task_id.clone(),
                stage: stage.to_string(),
                part_index,
                total_parts,
                percent,
                speed: speed.to_string(),
                message: msg.to_string(),
            },
        );
    };

    let outcome = async {
        emit("preparing", 0, 2.0, "", "正在检测并选择最佳 B站上传线路…");
        let line = select_upload_line(&client, &req.line).await;

        let mut cover_url = String::new();
        let chosen_cover: Option<PathBuf> = if let Some(cp) = &req.cover_path {
            let p = PathBuf::from(cp.trim());
            if p.is_file() {
                Some(p)
            } else {
                None
            }
        } else if req.auto_cover {
            extract_clip_cover(&req.parts[0].file_path, &settings)
                .await
                .ok()
                .map(PathBuf::from)
        } else {
            None
        };

        if let Some(cover_file) = chosen_cover {
            emit("cover", 0, 4.0, "", "正在上传视频封面…");
            if let Ok(url) = upload_cover_image(&client, &cookies, &csrf, &cover_file).await {
                cover_url = url;
            }
        }

        let mut uploaded_videos: Vec<StudioVideoPart> = Vec::with_capacity(total_parts);
        let mut clip_ids: Vec<String> = Vec::new();
        for (idx, part) in req.parts.iter().enumerate() {
            let path = Path::new(&part.file_path);
            if !path.is_file() {
                return Err(format!("找不到待上传视频文件：{}", part.file_path));
            }
            let filename = upload_single_part_upos(
                app,
                &client,
                &cookies,
                &line,
                &req.task_id,
                idx + 1,
                total_parts,
                path,
                &cancel,
            )
            .await?;
            let p_title = truncate_bili_title(
                if part.part_title.trim().is_empty() {
                    &title
                } else {
                    part.part_title.trim()
                },
                80,
            );
            uploaded_videos.push(StudioVideoPart {
                title: p_title,
                filename,
                desc: part.part_desc.trim().to_string(),
            });
            if let Some(cid) = &part.clip_id {
                if !cid.trim().is_empty() {
                    clip_ids.push(cid.clone());
                }
            }
        }

        if cancel.load(Ordering::SeqCst) {
            return Err("上传已取消".to_string());
        }

        emit("submitting", total_parts, 96.0, "", "正在提交稿件信息至 B站创作中心…");
        let ts_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let submit_url = format!(
            "https://member.bilibili.com/x/vu/web/add/v3?t={}&csrf={}",
            ts_ms,
            urlencoding::encode(&csrf)
        );
        let payload = build_studio_payload(
            &req,
            &title,
            &tags.join(","),
            &cover_url,
            &uploaded_videos,
        );

        let resp = client
            .post(&submit_url)
            .header(COOKIE, build_cookie_header(&cookies))
            .header(REFERER, UPLOAD_REFERER)
            .header(ORIGIN, "https://member.bilibili.com")
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("提交投稿请求失败: {}", e))?;

        let body: Value = resp
            .json()
            .await
            .map_err(|e| format!("解析投稿响应失败: {}", e))?;
        let code = body.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
        if code != 0 {
            let msg = body
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("未知错误");
            return Err(translate_bili_submit_error(code, msg));
        }

        let bvid = body
            .pointer("/data/bvid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let aid = body
            .pointer("/data/aid")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let url = if !bvid.is_empty() {
            format!("https://www.bilibili.com/video/{}", bvid)
        } else {
            format!("https://www.bilibili.com/video/av{}", aid)
        };
        let uploaded_at = now_iso();
        Ok(BiliUploadResult {
            task_id: req.task_id.clone(),
            bvid,
            aid,
            url,
            uploaded_at,
            clip_ids,
        })
    }
    .await;

    manager.unregister(&req.task_id);

    match &outcome {
        Ok(res) => {
            emit(
                "done",
                total_parts,
                100.0,
                "",
                &format!("投稿成功！稿件号：{}", res.bvid),
            );
        }
        Err(err) => {
            let stage = if err.contains("取消") {
                "cancelled"
            } else {
                "error"
            };
            emit(stage, 0, 0.0, "", err);
        }
    }

    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::BiliUploadPartInput;

    fn sample_req() -> BiliUploadRequest {
        BiliUploadRequest {
            task_id: "t1".to_string(),
            bvid_source: "BV1xx411c7mD".to_string(),
            title: "测试歌切标题".to_string(),
            copyright: 2,
            source: "https://www.bilibili.com/video/BV1xx411c7mD".to_string(),
            tid: 31,
            tag: "直播歌切，翻唱, 直播歌切, 音乐".to_string(),
            desc: "来自直播回放".to_string(),
            dynamic_text: String::new(),
            cover_path: None,
            auto_cover: true,
            no_reprint: 0,
            line: "auto".to_string(),
            parts: vec![BiliUploadPartInput {
                clip_id: Some("c1".to_string()),
                file_path: "a.mp4".to_string(),
                part_title: "《晴天》".to_string(),
                part_desc: String::new(),
            }],
        }
    }

    #[test]
    fn truncate_bili_title_handles_chinese_80_chars() {
        let short = "直播歌切《晴天》";
        assert_eq!(truncate_bili_title(short, 80), short);
        let long = "歌".repeat(90);
        let out = truncate_bili_title(&long, 80);
        assert_eq!(out.chars().count(), 80);
        assert!(out.ends_with("..."));
    }

    #[test]
    fn normalize_bili_tags_splits_cn_comma_and_dedups() {
        let tags = normalize_bili_tags("直播歌切，翻唱、 直播歌切, 音乐,,");
        assert_eq!(tags, vec!["直播歌切", "翻唱", "音乐"]);
    }

    #[test]
    fn extract_upos_filename_parses_uri_stem() {
        assert_eq!(
            extract_upos_filename("upos://ugc_bucket/n240101abc123.mp4").unwrap(),
            "n240101abc123"
        );
        assert!(extract_upos_filename("upos://").is_err());
    }

    #[test]
    fn validate_upload_request_enforces_source_for_repost() {
        let mut req = sample_req();
        assert!(validate_upload_request(&req).is_ok());
        req.source = "   ".to_string();
        assert!(validate_upload_request(&req).is_err());
        req.copyright = 1;
        assert!(validate_upload_request(&req).is_ok());
    }

    #[test]
    fn parse_typelist_json_reads_hierarchy() {
        let raw = json!({
            "code": 0,
            "data": {
                "typelist": [
                    {
                        "id": 3,
                        "name": "音乐",
                        "children": [
                            { "id": 31, "name": "翻唱", "desc": "人声翻唱" }
                        ]
                    }
                ]
            }
        });
        let parsed = parse_typelist_json(&raw);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, 3);
        assert_eq!(parsed[0].children[0].id, 31);
        assert_eq!(parsed[0].children[0].name, "翻唱");
    }

    #[test]
    fn build_studio_payload_matches_web_add_v3_schema() {
        let req = sample_req();
        let payload = build_studio_payload(
            &req,
            "测试标题",
            "直播歌切,翻唱",
            "https://archive.biliimg.com/a.jpg",
            &[StudioVideoPart {
                title: "P1".to_string(),
                filename: "n240101abc".to_string(),
                desc: String::new(),
            }],
        );
        assert_eq!(payload["copyright"], 2);
        assert_eq!(payload["tid"], 31);
        assert_eq!(payload["tag"], "直播歌切,翻唱");
        assert_eq!(payload["videos"][0]["filename"], "n240101abc");
        assert_eq!(payload["source"], "https://www.bilibili.com/video/BV1xx411c7mD");
        assert_eq!(payload["cover"], "https://archive.biliimg.com/a.jpg");
    }
}
