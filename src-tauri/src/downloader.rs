use crate::bilibili::active_cookies_file;
use crate::models::{
    format_duration, normalize_bili_image_url, parse_bvid_from_input, managed_bin_dir,
    sanitize_filename, AppSettings, DownloadProgressEvent, DownloadResult, EnvToolStatus,
    MediaDownloadProgressEvent, MediaDownloadRequest, MediaDownloadResult, MediaProbeInfo,
    ToolInstallProgressEvent,
};
use std::collections::BTreeSet;
use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Default)]
pub struct DownloadManager {
    pub active_pids: Mutex<HashMap<String, u32>>,
}

fn hidden_std_command(program: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

fn hidden_tokio_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd
}

pub fn resolve_binary_in_dir(dir: &Path, default_name: &str) -> Option<String> {
    let candidates: Vec<String> = if cfg!(target_os = "windows") {
        let lower = default_name.to_lowercase();
        if lower.ends_with(".exe") || lower.ends_with(".cmd") || lower.ends_with(".bat") {
            vec![default_name.to_string()]
        } else {
            vec![
                format!("{}.exe", default_name),
                format!("{}.cmd", default_name),
                format!("{}.bat", default_name),
                default_name.to_string(),
            ]
        }
    } else {
        vec![default_name.to_string()]
    };
    for file in &candidates {
        let full = dir.join(file);
        if full.is_file() {
            return Some(full.to_string_lossy().to_string());
        }
    }
    None
}

pub fn resolve_binary(configured: &str, default_name: &str) -> Option<String> {
    let trimmed = configured.trim();
    if !trimmed.is_empty() && Path::new(trimmed).is_file() {
        return Some(trimmed.to_string());
    }
    // 1. Check app-managed bin dir (%LOCALAPPDATA%\bili-replay-clipper\bin)
    if let Some(found) = resolve_binary_in_dir(&managed_bin_dir(), default_name) {
        return Some(found);
    }
    // 2. Check next to executable (<exe_dir>\bin and <exe_dir>)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if let Some(found) = resolve_binary_in_dir(&exe_dir.join("bin"), default_name) {
                return Some(found);
            }
            if let Some(found) = resolve_binary_in_dir(exe_dir, default_name) {
                return Some(found);
            }
        }
    }
    // 3. Check system PATH (UTF-16 safe on Windows)
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            if dir.as_os_str().is_empty() {
                continue;
            }
            if let Some(found) = resolve_binary_in_dir(&dir, default_name) {
                return Some(found);
            }
        }
    }
    None
}

async fn download_url_to_file_with_progress(
    client: &Client,
    url: &str,
    dest: &Path,
    app: &AppHandle,
    tool: &str,
    label: &str,
) -> Result<(), String> {
    let mut resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载 {} 失败: {}", label, e))?;
    if !resp.status().is_success() {
        return Err(format!("下载 {} 返回异常状态: {}", label, resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }
    let tmp_path = dest.with_extension("tmp");
    let mut file = fs::File::create(&tmp_path).map_err(|e| format!("创建临时文件失败: {}", e))?;
    let mut downloaded: u64 = 0;
    let mut last_pct: f64 = -1.0;

    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("读取 {} 下载流失败: {}", label, e)
    })? {
        file.write_all(&chunk).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("写入 {} 失败: {}", label, e)
        })?;
        downloaded += chunk.len() as u64;
        if total > 0 {
            let pct = (downloaded as f64 / total as f64) * 100.0;
            if pct - last_pct >= 1.5 || downloaded == total {
                last_pct = pct;
                let _ = app.emit(
                    "tools-install-progress",
                    ToolInstallProgressEvent {
                        tool: tool.to_string(),
                        stage: "downloading".to_string(),
                        percent: pct.clamp(0.0, 100.0),
                        message: format!(
                            "正在下载 {}（{:.1} / {:.1} MB）…",
                            label,
                            downloaded as f64 / 1024.0 / 1024.0,
                            total as f64 / 1024.0 / 1024.0
                        ),
                    },
                );
            }
        }
    }
    file.sync_all().map_err(|e| format!("同步 {} 失败: {}", label, e))?;
    drop(file);
    let _ = fs::remove_file(dest);
    fs::rename(&tmp_path, dest).map_err(|e| format!("保存 {} 失败: {}", label, e))?;
    Ok(())
}

fn extract_ffmpeg_binaries_from_zip(zip_path: &Path, bin_dir: &Path) -> Result<(), String> {
    let file = fs::File::open(zip_path).map_err(|e| format!("打开 ffmpeg 压缩包失败: {}", e))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("解析 ffmpeg 压缩包失败: {}", e))?;
    let mut extracted = 0usize;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取压缩包条目失败: {}", e))?;
        let name = entry.name().replace('\\', "/");
        if name.ends_with("/bin/ffmpeg.exe") || name == "ffmpeg.exe" {
            let out_path = bin_dir.join("ffmpeg.exe");
            let mut out =
                fs::File::create(&out_path).map_err(|e| format!("写入 ffmpeg.exe 失败: {}", e))?;
            std::io::copy(&mut entry, &mut out)
                .map_err(|e| format!("解压 ffmpeg.exe 失败: {}", e))?;
            extracted += 1;
        } else if name.ends_with("/bin/ffprobe.exe") || name == "ffprobe.exe" {
            let out_path = bin_dir.join("ffprobe.exe");
            let mut out =
                fs::File::create(&out_path).map_err(|e| format!("写入 ffprobe.exe 失败: {}", e))?;
            std::io::copy(&mut entry, &mut out)
                .map_err(|e| format!("解压 ffprobe.exe 失败: {}", e))?;
            extracted += 1;
        }
        if extracted >= 2 {
            break;
        }
    }
    if extracted == 0 {
        return Err("压缩包中未找到 ffmpeg.exe / ffprobe.exe".to_string());
    }
    Ok(())
}

pub async fn install_missing_tools(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<Vec<EnvToolStatus>, String> {
    let bin_dir = managed_bin_dir();
    fs::create_dir_all(&bin_dir).map_err(|e| format!("创建依赖目录失败: {}", e))?;
    let client = Client::builder()
        .timeout(Duration::from_secs(300))
        .user_agent("bili-replay-clipper/1.1.0")
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {}", e))?;

    if resolve_binary(&settings.ytdlp_path, "yt-dlp").is_none() {
        let dest = bin_dir.join("yt-dlp.exe");
        download_url_to_file_with_progress(
            &client,
            "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
            &dest,
            app,
            "yt-dlp",
            "yt-dlp.exe",
        )
        .await?;
    }

    let need_ffmpeg = resolve_binary(&settings.ffmpeg_path, "ffmpeg").is_none()
        || resolve_binary(&settings.ffprobe_path, "ffprobe").is_none();
    if need_ffmpeg {
        let tmp_zip = std::env::temp_dir().join("bili_clipper_ffmpeg_pkg.zip");
        let urls = [
            "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
            "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
        ];
        let mut last_err = String::new();
        let mut ok = false;
        for url in urls {
            match download_url_to_file_with_progress(
                &client,
                url,
                &tmp_zip,
                app,
                "ffmpeg",
                "ffmpeg 压缩包",
            )
            .await
            {
                Ok(()) => {
                    ok = true;
                    break;
                }
                Err(e) => {
                    last_err = e;
                }
            }
        }
        if !ok {
            let _ = fs::remove_file(&tmp_zip);
            return Err(format!("下载 ffmpeg 失败：{}", last_err));
        }

        let _ = app.emit(
            "tools-install-progress",
            ToolInstallProgressEvent {
                tool: "ffmpeg".to_string(),
                stage: "extracting".to_string(),
                percent: 96.0,
                message: "正在解压 ffmpeg.exe 与 ffprobe.exe…".to_string(),
            },
        );
        let extract_res = extract_ffmpeg_binaries_from_zip(&tmp_zip, &bin_dir);
        let _ = fs::remove_file(&tmp_zip);
        extract_res?;
    }

    let _ = app.emit(
        "tools-install-progress",
        ToolInstallProgressEvent {
            tool: "all".to_string(),
            stage: "done".to_string(),
            percent: 100.0,
            message: "依赖组件已全部配置完成！".to_string(),
        },
    );
    Ok(detect_local_tools(settings))
}

fn probe_tool_version(bin: &str, arg: &str) -> Option<String> {
    let output = hidden_std_command(bin).arg(arg).output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let first = stdout
        .lines()
        .chain(stderr.lines())
        .map(|l| l.trim())
        .find(|l| !l.is_empty())?;
    Some(first.chars().take(80).collect())
}

pub fn resolve_agy_binary(configured: &str) -> Option<String> {
    if let Some(found) = resolve_binary(configured, "agy") {
        return Some(found);
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let candidate = PathBuf::from(local_app_data)
            .join("agy")
            .join("bin")
            .join("agy.exe");
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}

pub fn detect_local_tools(settings: &AppSettings) -> Vec<EnvToolStatus> {
    let mut results = Vec::new();
    let agy_path = resolve_agy_binary(&settings.agy_path);
    let agy_ver = agy_path.as_deref().and_then(|p| probe_tool_version(p, "--version"));
    results.push(EnvToolStatus {
        name: "agy".to_string(),
        found: agy_path.is_some(),
        path: agy_path,
        version: agy_ver,
    });

    let specs = [
        ("yt-dlp", settings.ytdlp_path.as_str(), "--version"),
        ("ffmpeg", settings.ffmpeg_path.as_str(), "-version"),
        ("ffprobe", settings.ffprobe_path.as_str(), "-version"),
    ];
    for (name, configured, ver_arg) in specs {
        let path = resolve_binary(configured, name);
        let version = path.as_deref().and_then(|p| probe_tool_version(p, ver_arg));
        results.push(EnvToolStatus {
            name: name.to_string(),
            found: path.is_some(),
            path,
            version,
        });
    }
    results
}

pub async fn probe_video_duration_and_size(ffprobe_bin: &str, file_path: &Path) -> (u64, u64) {
    let size = fs::metadata(file_path).map(|m| m.len()).unwrap_or(0);
    let mut cmd = hidden_tokio_command(ffprobe_bin);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(file_path)
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    let duration_sec = match cmd.output().await {
        Ok(out) if out.status.success() => {
            serde_json::from_slice::<Value>(&out.stdout)
                .ok()
                .and_then(|json| {
                    json.pointer("/format/duration")
                        .and_then(|v| v.as_str())
                        .and_then(|s| s.parse::<f64>().ok())
                })
                .map(|d| d.max(0.0).round() as u64)
                .unwrap_or(0)
        }
        _ => 0,
    };
    (duration_sec, size)
}

fn parse_ytdlp_item_line(line: &str) -> Option<(usize, usize)> {
    // Example: [download] Downloading item 2 of 3
    let after = line.split("Downloading item ").nth(1)?;
    let mut parts = after.split(" of ");
    let cur = parts.next()?.trim().parse::<usize>().ok()?;
    let total_token = parts.next()?.split_whitespace().next()?;
    let total = total_token.trim().parse::<usize>().ok()?;
    if cur >= 1 && total >= cur {
        Some((cur, total))
    } else {
        None
    }
}

fn parse_ytdlp_progress_line(line: &str) -> Option<(f64, String, String)> {
    // Example: [download]  42.3% of   1.20GiB at   12.34MiB/s ETA 01:05
    if !line.contains("[download]") || !line.contains('%') {
        return None;
    }
    let after = line.split("[download]").nth(1)?.trim();
    let pct_end = after.find('%')?;
    let pct_str = after[..pct_end].trim();
    let percent = pct_str.parse::<f64>().ok()?;

    let speed = after
        .split(" at ")
        .nth(1)
        .and_then(|s| s.split(" ETA ").next())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let eta = after
        .split(" ETA ")
        .nth(1)
        .map(|s| s.split(" (frag").next().unwrap_or(s).trim().to_string())
        .unwrap_or_default();

    Some((percent, speed, eta))
}

fn build_ffmpeg_concat_list(parts: &[PathBuf]) -> String {
    parts
        .iter()
        .map(|p| {
            let normalized = p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
            format!("file '{}'", normalized)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn emit_ytdlp_line_progress(
    app: &AppHandle,
    bvid: &str,
    line: &str,
    item_state: &Arc<Mutex<(usize, usize)>>,
) {
    if let Some((cur, total)) = parse_ytdlp_item_line(line) {
        if let Ok(mut guard) = item_state.lock() {
            *guard = (cur, total);
        }
        let overall = ((cur.saturating_sub(1)) as f64 / total.max(1) as f64) * 100.0;
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                bvid: bvid.to_string(),
                percent: overall,
                speed: String::new(),
                eta: String::new(),
                status: "downloading".to_string(),
                message: format!("准备下载分P ({}/{})…", cur, total),
            },
        );
        return;
    }

    if let Some((pct, speed, eta)) = parse_ytdlp_progress_line(line) {
        let (cur, total) = item_state.lock().map(|g| *g).unwrap_or((1, 1));
        let (overall_pct, msg) = if total > 1 {
            let p = (((cur.saturating_sub(1)) as f64 * 100.0) + pct) / total as f64;
            (p.clamp(0.0, 100.0), format!("正在下载分P ({}/{})…", cur, total))
        } else {
            (pct.clamp(0.0, 100.0), "正在下载录播…".to_string())
        };
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                bvid: bvid.to_string(),
                percent: overall_pct,
                speed,
                eta,
                status: "downloading".to_string(),
                message: msg,
            },
        );
    } else if line.contains("[Merger]") || line.contains("Merging formats") {
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                bvid: bvid.to_string(),
                percent: 98.0,
                speed: String::new(),
                eta: String::new(),
                status: "merging".to_string(),
                message: "正在使用 ffmpeg 合并音视频…".to_string(),
            },
        );
    }
}

pub async fn download_replay(
    app: &AppHandle,
    manager: &DownloadManager,
    bvid: String,
    uploader_name: String,
    settings: AppSettings,
) -> Result<DownloadResult, String> {
    let ytdlp_bin = resolve_binary(&settings.ytdlp_path, "yt-dlp")
        .ok_or_else(|| "未检测到 yt-dlp，请先在「AI与下载设置」中检查环境或指定路径".to_string())?;
    let ffmpeg_bin = resolve_binary(&settings.ffmpeg_path, "ffmpeg")
        .ok_or_else(|| "未检测到 ffmpeg，请先在「AI与下载设置」中检查环境或指定路径".to_string())?;
    let ffprobe_bin = resolve_binary(&settings.ffprobe_path, "ffprobe")
        .unwrap_or_else(|| "ffprobe".to_string());

    let safe_uploader = sanitize_filename(&uploader_name, 36);
    let target_dir = PathBuf::from(&settings.download_dir).join(safe_uploader);
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建下载目录失败: {}", e))?;

    let format_expr = match settings.quality.as_str() {
        "720p" => "bestvideo[height<=720]+bestaudio/best[height<=720]/best",
        "best" => "bestvideo+bestaudio/best",
        _ => "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best",
    };

    let output_tpl = target_dir
        .join(format!("{}_%(title).50s.%(ext)s", bvid))
        .to_string_lossy()
        .to_string();
    let video_url = format!("https://www.bilibili.com/video/{}", bvid);

    let _ = app.emit(
        "download-progress",
        DownloadProgressEvent {
            bvid: bvid.clone(),
            percent: 0.0,
            speed: String::new(),
            eta: String::new(),
            status: "starting".to_string(),
            message: "正在解析视频流信息…".to_string(),
        },
    );

    let mut cmd = hidden_tokio_command(&ytdlp_bin);
    cmd.env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .arg("--no-quiet")
        .arg("--progress")
        .arg("--newline")
        .arg("--no-color")
        .arg("--merge-output-format")
        .arg("mp4")
        .arg("-f")
        .arg(format_expr)
        .arg("--print")
        .arg("after_move:filepath")
        .arg("-o")
        .arg(&output_tpl);

    if let Some(ffmpeg_dir) = Path::new(&ffmpeg_bin).parent() {
        cmd.arg("--ffmpeg-location").arg(ffmpeg_dir);
    }
    if let Some(cookies_file) = active_cookies_file() {
        cmd.arg("--cookies").arg(cookies_file);
    }

    cmd.arg(&video_url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 yt-dlp 下载进程失败: {}", e))?;

    if let Some(pid) = child.id() {
        if let Ok(mut guard) = manager.active_pids.lock() {
            guard.insert(bvid.clone(), pid);
        }
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let app_out = app.clone();
    let bvid_out = bvid.clone();
    let item_state = Arc::new(Mutex::new((1usize, 1usize)));
    let item_state_out = Arc::clone(&item_state);
    let app_err = app.clone();
    let bvid_err = bvid.clone();
    let item_state_err = Arc::clone(&item_state);

    let stdout_task = tokio::spawn(async move {
        let mut collected: Vec<PathBuf> = Vec::new();
        if let Some(stream) = stdout {
            let mut reader = BufReader::new(stream).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                emit_ytdlp_line_progress(&app_out, &bvid_out, trimmed, &item_state_out);
                let cand = PathBuf::from(trimmed);
                if cand.is_file() && !collected.iter().any(|p| p == &cand) {
                    collected.push(cand);
                }
            }
        }
        collected
    });

    let stderr_task = tokio::spawn(async move {
        let mut last_lines: Vec<String> = Vec::new();
        if let Some(stream) = stderr {
            let mut reader = BufReader::new(stream).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim().to_string();
                if !trimmed.is_empty() {
                    emit_ytdlp_line_progress(&app_err, &bvid_err, &trimmed, &item_state_err);
                    if !trimmed.starts_with("[download]") {
                        last_lines.push(trimmed);
                        if last_lines.len() > 8 {
                            last_lines.remove(0);
                        }
                    }
                }
            }
        }
        last_lines
    });

    let status = child
        .wait()
        .await
        .map_err(|e| format!("等待下载进程结束失败: {}", e))?;

    let was_removed = if let Ok(mut guard) = manager.active_pids.lock() {
        guard.remove(&bvid).is_none()
    } else {
        false
    };

    let mut parts = stdout_task.await.unwrap_or_default();
    let err_lines = stderr_task.await.unwrap_or_default();

    if !status.success() {
        if was_removed {
            let _ = app.emit(
                "download-progress",
                DownloadProgressEvent {
                    bvid: bvid.clone(),
                    percent: 0.0,
                    speed: String::new(),
                    eta: String::new(),
                    status: "cancelled".to_string(),
                    message: "下载已取消".to_string(),
                },
            );
            return Err("下载已取消".to_string());
        }
        let err_msg = err_lines.join(" | ");
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                bvid: bvid.clone(),
                percent: 0.0,
                speed: String::new(),
                eta: String::new(),
                status: "error".to_string(),
                message: format!("下载失败：{}", err_msg),
            },
        );
        return Err(format!("下载失败：{}", err_msg));
    }

    // Resolve output file(s) (fallback: scan directory for prefix {bvid}_)
    parts.retain(|p| p.is_file());
    if parts.is_empty() {
        let prefix = format!("{}_", bvid);
        if let Ok(entries) = fs::read_dir(&target_dir) {
            let mut scanned: Vec<PathBuf> = entries
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| {
                    p.is_file()
                        && p.extension()
                            .and_then(|x| x.to_str())
                            .map(|x| x.eq_ignore_ascii_case("mp4") || x.eq_ignore_ascii_case("mkv"))
                            .unwrap_or(false)
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .map(|n| n.starts_with(&prefix) && !n.ends_with("_完整合集.mp4"))
                            .unwrap_or(false)
                })
                .collect();
            scanned.sort();
            parts = scanned;
        }
    }

    if parts.is_empty() {
        return Err("下载已完成，但未定位到输出视频文件".to_string());
    }

    let resolved_path = if parts.len() == 1 {
        parts.remove(0)
    } else {
        // Multi-part replay: losslessly concatenate into a single MP4
        let part_count = parts.len();
        let _ = app.emit(
            "download-progress",
            DownloadProgressEvent {
                bvid: bvid.clone(),
                percent: 99.0,
                speed: String::new(),
                eta: String::new(),
                status: "merging".to_string(),
                message: format!("正在无损合并 {} 个分P 为完整录播…", part_count),
            },
        );

        let merged_path = target_dir.join(format!("{}_完整合集.mp4", bvid));
        let list_path = std::env::temp_dir().join(format!("bili_concat_{}.txt", bvid));
        let list_content = build_ffmpeg_concat_list(&parts);
        fs::write(&list_path, list_content)
            .map_err(|e| format!("写入分P合并清单失败: {}", e))?;

        let merge_out = hidden_tokio_command(&ffmpeg_bin)
            .args(["-y", "-f", "concat", "-safe", "0", "-i"])
            .arg(&list_path)
            .args(["-c", "copy", "-movflags", "+faststart"])
            .arg(&merged_path)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .await
            .map_err(|e| {
                let _ = fs::remove_file(&list_path);
                format!("启动 ffmpeg 分P合并失败: {}", e)
            })?;

        let _ = fs::remove_file(&list_path);

        if !merge_out.status.success() {
            let err = String::from_utf8_lossy(&merge_out.stderr);
            return Err(format!(
                "分P无损合并失败：{}",
                err.lines().last().unwrap_or("未知错误")
            ));
        }

        let merged_size = fs::metadata(&merged_path).map(|m| m.len()).unwrap_or(0);
        if merged_size > 1024 * 1024 {
            for p in &parts {
                if p != &merged_path {
                    let _ = fs::remove_file(p);
                }
            }
        }
        merged_path
    };

    let (duration_sec, file_size_bytes) =
        probe_video_duration_and_size(&ffprobe_bin, &resolved_path).await;
    let final_str = resolved_path.to_string_lossy().to_string();

    let _ = app.emit(
        "download-progress",
        DownloadProgressEvent {
            bvid: bvid.clone(),
            percent: 100.0,
            speed: String::new(),
            eta: String::new(),
            status: "done".to_string(),
            message: "下载完成".to_string(),
        },
    );

    Ok(DownloadResult {
        bvid,
        local_path: final_str,
        duration_sec,
        file_size_bytes,
    })
}

pub fn cancel_download(manager: &DownloadManager, bvid: &str) -> Result<bool, String> {
    let pid_opt = manager
        .active_pids
        .lock()
        .map_err(|_| "下载管理器锁定失败".to_string())?
        .remove(bvid);

    let Some(pid) = pid_opt else {
        return Ok(false);
    };

    #[cfg(target_os = "windows")]
    {
        let _ = hidden_std_command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output();
    }
    Ok(true)
}

// === Standalone Video & Audio Track Downloader / Extractor ===

pub fn normalize_media_input_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入视频链接或 B站 BV 号".to_string());
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return Ok(trimmed.to_string());
    }
    if let Ok(bvid) = parse_bvid_from_input(trimmed) {
        return Ok(format!("https://www.bilibili.com/video/{}", bvid));
    }
    Err("无法识别该输入，请粘贴完整的 http(s):// 视频链接或 B站 BV 号".to_string())
}

pub fn is_bilibili_url(url: &str) -> bool {
    let lower = url.trim().to_lowercase();
    let without_scheme = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .unwrap_or(&lower);
    let host = without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    host == "bilibili.com"
        || host.ends_with(".bilibili.com")
        || host == "b23.tv"
        || host.ends_with(".b23.tv")
}

pub fn build_media_format_expr(mode: &str, quality: &str) -> String {
    match mode {
        "audio_only" => "bestaudio/best".to_string(),
        "video_only" => match quality {
            "2160p" => "bestvideo[height<=2160]/bestvideo".to_string(),
            "1080p" => "bestvideo[height<=1080]/bestvideo".to_string(),
            "720p" => "bestvideo[height<=720]/bestvideo".to_string(),
            _ => "bestvideo/best".to_string(),
        },
        _ => match quality {
            "2160p" => "bestvideo[height<=2160]+bestaudio/best[height<=2160]/best".to_string(),
            "1080p" => "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best".to_string(),
            "720p" => "bestvideo[height<=720]+bestaudio/best[height<=720]/best".to_string(),
            _ => "bestvideo+bestaudio/best".to_string(),
        },
    }
}

fn normalized_audio_ext(audio_format: &str) -> &'static str {
    match audio_format.trim().to_lowercase().as_str() {
        "mp3" => "mp3",
        "flac" => "flac",
        "wav" => "wav",
        _ => "m4a",
    }
}

pub fn build_audio_extract_args(input: &Path, output: &Path, audio_format: &str) -> Vec<String> {
    let src = input.to_string_lossy().to_string();
    let out = output.to_string_lossy().to_string();
    match normalized_audio_ext(audio_format) {
        "mp3" => vec![
            "-y", "-i", &src, "-vn", "-c:a", "libmp3lame", "-b:a", "320k", &out,
        ]
        .into_iter()
        .map(String::from)
        .collect(),
        "flac" => vec!["-y", "-i", &src, "-vn", "-c:a", "flac", &out]
            .into_iter()
            .map(String::from)
            .collect(),
        "wav" => vec!["-y", "-i", &src, "-vn", "-c:a", "pcm_s16le", &out]
            .into_iter()
            .map(String::from)
            .collect(),
        _ => vec![
            "-y", "-i", &src, "-vn", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", &out,
        ]
        .into_iter()
        .map(String::from)
        .collect(),
    }
}

fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let safe_stem = sanitize_filename(stem, 64);
    let cand = dir.join(format!("{}.{}", safe_stem, ext));
    if !cand.exists() {
        return cand;
    }
    for n in 2..999 {
        let alt = dir.join(format!("{}_{}.{}", safe_stem, n, ext));
        if !alt.exists() {
            return alt;
        }
    }
    dir.join(format!("{}_dup.{}", safe_stem, ext))
}

pub async fn probe_media_url(
    input: &str,
    settings: &AppSettings,
) -> Result<MediaProbeInfo, String> {
    let url = normalize_media_input_url(input)?;
    let ytdlp_bin = resolve_binary(&settings.ytdlp_path, "yt-dlp")
        .ok_or_else(|| "未检测到 yt-dlp，请先一键自动下载缺失依赖".to_string())?;

    let mut cmd = hidden_tokio_command(&ytdlp_bin);
    cmd.env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .arg("--dump-single-json")
        .arg("--no-playlist")
        .arg("--no-warnings");
    if is_bilibili_url(&url) {
        if let Some(cf) = active_cookies_file() {
            cmd.arg("--cookies").arg(cf);
        }
    }
    cmd.arg(&url).stdout(Stdio::piped()).stderr(Stdio::piped());

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("调用 yt-dlp 解析失败: {}", e))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "解析链接失败：{}",
            err.lines().last().unwrap_or("请检查链接是否有效或需要登录")
        ));
    }

    let json: Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("解析视频信息 JSON 失败: {}", e))?;
    let title = json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("未命名视频")
        .to_string();
    let uploader = json
        .get("uploader")
        .or_else(|| json.get("channel"))
        .and_then(|v| v.as_str())
        .unwrap_or("未知作者")
        .to_string();
    let thumbnail = json
        .get("thumbnail")
        .and_then(|v| v.as_str())
        .map(normalize_bili_image_url)
        .unwrap_or_default();
    let duration_sec = json
        .get("duration")
        .and_then(|v| v.as_f64())
        .map(|d| d.max(0.0).round() as u64)
        .unwrap_or(0);
    let extractor = json
        .get("extractor_key")
        .or_else(|| json.get("extractor"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut heights: BTreeSet<u64> = BTreeSet::new();
    if let Some(formats) = json.get("formats").and_then(|v| v.as_array()) {
        for fmt in formats {
            let vcodec = fmt.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
            if vcodec == "none" {
                continue;
            }
            if let Some(h) = fmt.get("height").and_then(|v| v.as_u64()) {
                if h >= 240 {
                    heights.insert(h);
                }
            }
        }
    }
    let mut available_heights: Vec<u64> = heights.into_iter().collect();
    available_heights.reverse();

    Ok(MediaProbeInfo {
        url,
        title,
        uploader,
        thumbnail,
        duration_sec,
        duration_text: format_duration(duration_sec),
        extractor,
        available_heights,
    })
}

pub async fn extract_local_audio_track(
    video_path: &str,
    audio_format: &str,
    output_dir: Option<&str>,
    settings: &AppSettings,
) -> Result<String, String> {
    let source = Path::new(video_path);
    if !source.is_file() {
        return Err(format!("找不到本地视频文件：{}", video_path));
    }
    let ffmpeg_bin = resolve_binary(&settings.ffmpeg_path, "ffmpeg")
        .ok_or_else(|| "未检测到 ffmpeg，无法提取音轨".to_string())?;

    let ext = normalized_audio_ext(audio_format);
    let target_dir = if let Some(dir) = output_dir.filter(|d| !d.trim().is_empty()) {
        PathBuf::from(dir.trim())
    } else if let Some(parent) = source.parent() {
        parent.to_path_buf()
    } else {
        PathBuf::from(&settings.download_dir).join("音视频提取")
    };
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建音轨输出目录失败: {}", e))?;

    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("audio");
    let out_path = unique_output_path(&target_dir, &format!("{}_音轨", stem), ext);

    // For M4A, attempt lossless stream copy first for instant extraction
    if ext == "m4a" {
        let copy_out = hidden_tokio_command(&ffmpeg_bin)
            .arg("-y")
            .arg("-i")
            .arg(source)
            .args(["-vn", "-c:a", "copy", "-movflags", "+faststart"])
            .arg(&out_path)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .await;
        if let Ok(o) = copy_out {
            if o.status.success()
                && fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) > 1024
            {
                return Ok(out_path.to_string_lossy().to_string());
            }
        }
    }

    let args = build_audio_extract_args(source, &out_path, ext);
    let out = hidden_tokio_command(&ffmpeg_bin)
        .args(&args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("启动 ffmpeg 提取音轨失败: {}", e))?;

    if !out.status.success() || !out_path.is_file() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "提取音轨失败：{}",
            err.lines().last().unwrap_or("未知错误")
        ));
    }

    Ok(out_path.to_string_lossy().to_string())
}

pub async fn download_media_asset(
    app: &AppHandle,
    manager: &DownloadManager,
    req: MediaDownloadRequest,
    settings: AppSettings,
) -> Result<MediaDownloadResult, String> {
    let url = normalize_media_input_url(&req.input)?;
    let ytdlp_bin = resolve_binary(&settings.ytdlp_path, "yt-dlp")
        .ok_or_else(|| "未检测到 yt-dlp，请先一键自动下载缺失依赖".to_string())?;
    let ffmpeg_bin = resolve_binary(&settings.ffmpeg_path, "ffmpeg")
        .ok_or_else(|| "未检测到 ffmpeg，请先一键自动下载缺失依赖".to_string())?;
    let ffprobe_bin = resolve_binary(&settings.ffprobe_path, "ffprobe")
        .unwrap_or_else(|| "ffprobe".to_string());

    let target_dir = if !req.output_dir.trim().is_empty() {
        PathBuf::from(req.output_dir.trim())
    } else {
        PathBuf::from(&settings.download_dir).join("音视频提取")
    };
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建输出目录失败: {}", e))?;

    let emit = |pct: f64, speed: &str, eta: &str, status: &str, msg: &str| {
        let _ = app.emit(
            "media-download-progress",
            MediaDownloadProgressEvent {
                task_id: req.task_id.clone(),
                percent: pct,
                speed: speed.to_string(),
                eta: eta.to_string(),
                status: status.to_string(),
                message: msg.to_string(),
            },
        );
    };

    emit(0.0, "", "", "starting", "正在解析媒体信息…");
    let probe = probe_media_url(&url, &settings).await.ok();
    let format_expr = build_media_format_expr(&req.mode, &req.quality);
    let ext = normalized_audio_ext(&req.audio_format);
    let suffix = match req.mode.as_str() {
        "audio_only" => "_音轨",
        "video_only" => "_无声视频",
        _ => "",
    };
    let output_tpl = target_dir
        .join(format!("%(title).60s{} [%(id)s].%(ext)s", suffix))
        .to_string_lossy()
        .to_string();

    let mut cmd = hidden_tokio_command(&ytdlp_bin);
    cmd.env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .arg("--no-quiet")
        .arg("--progress")
        .arg("--newline")
        .arg("--no-color")
        .arg("--no-playlist")
        .arg("-f")
        .arg(&format_expr);

    match req.mode.as_str() {
        "audio_only" => {
            cmd.args(["-x", "--audio-format", ext, "--audio-quality", "0"]);
        }
        "video_only" => {
            cmd.args(["--remux-video", "mp4"]);
        }
        _ => {
            cmd.args(["--merge-output-format", "mp4"]);
        }
    }

    cmd.args(["--print", "after_move:filepath", "-o", &output_tpl]);
    if let Some(ffmpeg_dir) = Path::new(&ffmpeg_bin).parent() {
        cmd.arg("--ffmpeg-location").arg(ffmpeg_dir);
    }
    if is_bilibili_url(&url) {
        if let Some(cf) = active_cookies_file() {
            cmd.arg("--cookies").arg(cf);
        }
    }
    cmd.arg(&url).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 yt-dlp 下载进程失败: {}", e))?;

    if let Some(pid) = child.id() {
        if let Ok(mut guard) = manager.active_pids.lock() {
            guard.insert(req.task_id.clone(), pid);
        }
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let app_out = app.clone();
    let tid_out = req.task_id.clone();
    let app_err = app.clone();
    let tid_err = req.task_id.clone();
    let mode_clone = req.mode.clone();

    let handle_line = move |app_h: &AppHandle, tid: &str, line: &str| {
        if let Some((pct, speed, eta)) = parse_ytdlp_progress_line(line) {
            let scaled = if mode_clone == "video_and_audio" {
                pct * 0.85
            } else {
                pct
            };
            let _ = app_h.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    task_id: tid.to_string(),
                    percent: scaled.clamp(0.0, 99.0),
                    speed,
                    eta,
                    status: "downloading".to_string(),
                    message: "正在下载…".to_string(),
                },
            );
        } else if line.contains("[Merger]") || line.contains("Merging formats") {
            let _ = app_h.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    task_id: tid.to_string(),
                    percent: 88.0,
                    speed: String::new(),
                    eta: String::new(),
                    status: "merging".to_string(),
                    message: "正在合并音视频流…".to_string(),
                },
            );
        } else if line.contains("[ExtractAudio]") {
            let _ = app_h.emit(
                "media-download-progress",
                MediaDownloadProgressEvent {
                    task_id: tid.to_string(),
                    percent: 92.0,
                    speed: String::new(),
                    eta: String::new(),
                    status: "extracting".to_string(),
                    message: "正在转换音轨格式…".to_string(),
                },
            );
        }
    };

    let stdout_task = tokio::spawn(async move {
        let mut files: Vec<PathBuf> = Vec::new();
        if let Some(stream) = stdout {
            let mut reader = BufReader::new(stream).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                handle_line(&app_out, &tid_out, t);
                let cand = PathBuf::from(t);
                if cand.is_file() {
                    files.push(cand);
                }
            }
        }
        files
    });

    let stderr_task = tokio::spawn(async move {
        let mut errs: Vec<String> = Vec::new();
        if let Some(stream) = stderr {
            let mut reader = BufReader::new(stream).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let t = line.trim();
                if t.is_empty() {
                    continue;
                }
                if parse_ytdlp_progress_line(t).is_some()
                    || t.contains("[Merger]")
                    || t.contains("[ExtractAudio]")
                {
                    let _ = app_err.emit(
                        "media-download-progress",
                        MediaDownloadProgressEvent {
                            task_id: tid_err.clone(),
                            percent: parse_ytdlp_progress_line(t)
                                .map(|(p, _, _)| p)
                                .unwrap_or(92.0),
                            speed: parse_ytdlp_progress_line(t)
                                .map(|(_, s, _)| s)
                                .unwrap_or_default(),
                            eta: parse_ytdlp_progress_line(t)
                                .map(|(_, _, e)| e)
                                .unwrap_or_default(),
                            status: "downloading".to_string(),
                            message: "正在处理…".to_string(),
                        },
                    );
                } else {
                    errs.push(t.to_string());
                    if errs.len() > 8 {
                        errs.remove(0);
                    }
                }
            }
        }
        errs
    });

    let status = child
        .wait()
        .await
        .map_err(|e| format!("等待下载进程失败: {}", e))?;

    let was_cancelled = manager
        .active_pids
        .lock()
        .map(|mut g| g.remove(&req.task_id).is_none())
        .unwrap_or(false);

    let files = stdout_task.await.unwrap_or_default();
    let errs = stderr_task.await.unwrap_or_default();

    if !status.success() {
        if was_cancelled {
            emit(0.0, "", "", "cancelled", "下载已取消");
            return Err("下载已取消".to_string());
        }
        let msg = format!("下载失败：{}", errs.join(" | "));
        emit(0.0, "", "", "error", &msg);
        return Err(msg);
    }

    let primary = files
        .into_iter()
        .rev()
        .find(|p| p.is_file())
        .ok_or_else(|| "下载已完成，但未定位到输出文件".to_string())?;

    let mut video_path: Option<String> = None;
    let mut audio_path: Option<String> = None;
    let mut video_size_bytes: Option<u64> = None;
    let mut audio_size_bytes: Option<u64> = None;

    if req.mode == "audio_only" {
        audio_size_bytes = fs::metadata(&primary).ok().map(|m| m.len());
        audio_path = Some(primary.to_string_lossy().to_string());
    } else if req.mode == "video_and_audio" {
        video_size_bytes = fs::metadata(&primary).ok().map(|m| m.len());
        video_path = Some(primary.to_string_lossy().to_string());
        emit(90.0, "", "", "extracting", &format!("正在分离导出 {} 独立音轨…", ext.to_uppercase()));
        let extracted = extract_local_audio_track(
            &primary.to_string_lossy(),
            ext,
            Some(&target_dir.to_string_lossy()),
            &settings,
        )
        .await?;
        audio_size_bytes = fs::metadata(&extracted).ok().map(|m| m.len());
        audio_path = Some(extracted);
    } else {
        video_size_bytes = fs::metadata(&primary).ok().map(|m| m.len());
        video_path = Some(primary.to_string_lossy().to_string());
    }

    let (probed_dur, _) = probe_video_duration_and_size(&ffprobe_bin, &primary).await;
    emit(100.0, "", "", "done", "下载完成");

    Ok(MediaDownloadResult {
        task_id: req.task_id,
        title: probe
            .as_ref()
            .map(|p| p.title.clone())
            .unwrap_or_else(|| {
                primary
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("媒体文件")
                    .to_string()
            }),
        uploader: probe.as_ref().map(|p| p.uploader.clone()).unwrap_or_default(),
        thumbnail: probe.as_ref().map(|p| p.thumbnail.clone()).unwrap_or_default(),
        duration_sec: if probed_dur > 0 {
            probed_dur
        } else {
            probe.as_ref().map(|p| p.duration_sec).unwrap_or(0)
        },
        video_path,
        audio_path,
        video_size_bytes,
        audio_size_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ytdlp_progress_extracts_fields() {
        let line = "[download]  42.3% of   1.20GiB at   12.34MiB/s ETA 01:05";
        let (pct, speed, eta) = parse_ytdlp_progress_line(line).unwrap();
        assert!((pct - 42.3).abs() < 0.01);
        assert_eq!(speed, "12.34MiB/s");
        assert_eq!(eta, "01:05");
        let frag = "[download]  80.0% of ~500.00MiB at 10.00MiB/s ETA 00:12 (frag 40/50)";
        let (_, _, eta2) = parse_ytdlp_progress_line(frag).unwrap();
        assert_eq!(eta2, "00:12");
        assert!(parse_ytdlp_progress_line("[Merger] Merging formats into foo.mp4").is_none());
    }

    #[test]
    fn parse_ytdlp_item_line_extracts_counts() {
        assert_eq!(
            parse_ytdlp_item_line("[download] Downloading item 2 of 3"),
            Some((2, 3))
        );
        assert_eq!(
            parse_ytdlp_item_line("Downloading item 1 of 10"),
            Some((1, 10))
        );
        assert_eq!(parse_ytdlp_item_line("[download] 50% of 100MiB"), None);
    }

    #[test]
    fn build_ffmpeg_concat_list_escapes_quotes_and_slashes() {
        let parts = vec![
            PathBuf::from(r"C:\Users\赵文硕\Videos\it's p01.mp4"),
            PathBuf::from(r"C:\Users\赵文硕\Videos\p02.mp4"),
        ];
        let out = build_ffmpeg_concat_list(&parts);
        assert_eq!(
            out,
            "file 'C:/Users/赵文硕/Videos/it'\\''s p01.mp4'\nfile 'C:/Users/赵文硕/Videos/p02.mp4'"
        );
    }

    #[test]
    fn resolve_binary_handles_unicode_directory_in_path() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("bili_中文路径测试_{}", nanos));
        fs::create_dir_all(&dir).unwrap();
        let fake_exe = dir.join("my-unicode-tool.exe");
        fs::write(&fake_exe, b"MZ").unwrap();

        let prev_path = std::env::var_os("PATH").unwrap_or_default();
        let mut paths: Vec<PathBuf> = std::env::split_paths(&prev_path).collect();
        paths.insert(0, dir.clone());
        let joined = std::env::join_paths(paths).unwrap();
        std::env::set_var("PATH", &joined);

        let found = resolve_binary("", "my-unicode-tool");
        std::env::set_var("PATH", &prev_path);
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(
            found.as_deref(),
            Some(fake_exe.to_string_lossy().as_ref())
        );
    }

    #[test]
    fn resolve_binary_in_dir_finds_exe() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("bili_bin_dir_{}", nanos));
        fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("sample-tool.exe");
        fs::write(&fake, b"MZ").unwrap();
        let found = resolve_binary_in_dir(&dir, "sample-tool");
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(found.as_deref(), Some(fake.to_string_lossy().as_ref()));
    }

    #[test]
    fn normalize_media_input_url_expands_bvid_and_validates() {
        assert_eq!(
            normalize_media_input_url("BV1xx411c7mD").unwrap(),
            "https://www.bilibili.com/video/BV1xx411c7mD"
        );
        assert_eq!(
            normalize_media_input_url("https://www.youtube.com/watch?v=abc").unwrap(),
            "https://www.youtube.com/watch?v=abc"
        );
        assert!(normalize_media_input_url("   ").is_err());
        assert!(normalize_media_input_url("not-a-url").is_err());
    }

    #[test]
    fn is_bilibili_url_scopes_cookies_safely() {
        assert!(is_bilibili_url("https://www.bilibili.com/video/BV1xx411c7mD"));
        assert!(is_bilibili_url("https://b23.tv/abc123"));
        assert!(!is_bilibili_url("https://www.youtube.com/watch?v=abc"));
        assert!(!is_bilibili_url("https://evil-bilibili.com/fake"));
    }

    #[test]
    fn build_media_format_expr_covers_all_modes() {
        assert_eq!(build_media_format_expr("audio_only", "1080p"), "bestaudio/best");
        assert!(build_media_format_expr("video_only", "720p").contains("bestvideo[height<=720]"));
        assert!(build_media_format_expr("video_muxed", "2160p").contains("height<=2160"));
        assert_eq!(
            build_media_format_expr("video_and_audio", "best"),
            "bestvideo+bestaudio/best"
        );
    }

    #[test]
    fn build_audio_extract_args_maps_formats() {
        let inp = Path::new("in.mp4");
        let out = Path::new("out.mp3");
        let mp3 = build_audio_extract_args(inp, out, "mp3");
        assert!(mp3.contains(&"libmp3lame".to_string()));
        assert!(mp3.contains(&"320k".to_string()));
        let flac = build_audio_extract_args(inp, Path::new("out.flac"), "flac");
        assert!(flac.contains(&"flac".to_string()));
        let wav = build_audio_extract_args(inp, Path::new("out.wav"), "wav");
        assert!(wav.contains(&"pcm_s16le".to_string()));
        let m4a = build_audio_extract_args(inp, Path::new("out.m4a"), "m4a");
        assert!(m4a.contains(&"aac".to_string()));
    }
}
