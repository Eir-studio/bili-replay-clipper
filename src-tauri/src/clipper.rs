use crate::downloader::resolve_binary;
use crate::models::{
    now_iso, sanitize_filename, AppSettings, ClipExportItemResult, ClipProgressEvent,
    HighlightClip,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

fn hidden_tokio_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd
}

pub fn build_clip_output_path(
    clips_dir: &str,
    uploader_name: &str,
    bvid: &str,
    index_1based: usize,
    summary: &str,
) -> PathBuf {
    let safe_uploader = sanitize_filename(uploader_name, 32);
    let safe_bvid = sanitize_filename(bvid, 20);
    let safe_summary = sanitize_filename(summary, 42);
    let dir = PathBuf::from(clips_dir).join(safe_uploader).join(safe_bvid);
    let base_name = format!("{:02}_{}", index_1based, safe_summary);
    let candidate = dir.join(format!("{}.mp4", base_name));
    if !candidate.exists() {
        return candidate;
    }
    for n in 2..999 {
        let alt = dir.join(format!("{}_{}.mp4", base_name, n));
        if !alt.exists() {
            return alt;
        }
    }
    dir.join(format!("{}_dup.mp4", base_name))
}

pub async fn export_clips(
    app: &AppHandle,
    video_path: String,
    bvid: String,
    uploader_name: String,
    clips: Vec<HighlightClip>,
    settings: AppSettings,
    index_offset: Option<usize>,
    export_mp3: bool,
) -> Result<Vec<ClipExportItemResult>, String> {
    let source = Path::new(&video_path);
    if !source.is_file() {
        return Err(format!("找不到原录播文件：{}", video_path));
    }
    let ffmpeg_bin = resolve_binary(&settings.ffmpeg_path, "ffmpeg")
        .ok_or_else(|| "未检测到 ffmpeg，无法执行切片".to_string())?;

    let targets: Vec<HighlightClip> = clips
        .into_iter()
        .filter(|c| c.selected && c.end_sec > c.start_sec)
        .collect();
    if targets.is_empty() {
        return Err("没有可导出的已选片段".to_string());
    }

    let total = targets.len();
    let start_index = index_offset.unwrap_or(1).max(1);
    let mut results = Vec::new();

    for (idx, clip) in targets.into_iter().enumerate() {
        let out_path = build_clip_output_path(
            &settings.clips_dir,
            &uploader_name,
            &bvid,
            start_index + idx,
            &clip.summary,
        );
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建切片输出目录失败: {}", e))?;
        }

        let _ = app.emit(
            "clip-progress",
            ClipProgressEvent {
                bvid: bvid.clone(),
                clip_id: clip.id.clone(),
                index: idx + 1,
                total,
                status: "running".to_string(),
                output_path: None,
                message: format!("正在剪出 ({}/{})：{}", idx + 1, total, clip.summary),
            },
        );

        let duration = clip.end_sec.saturating_sub(clip.start_sec).max(1);
        let mut cmd = hidden_tokio_command(&ffmpeg_bin);
        cmd.arg("-y")
            .arg("-ss")
            .arg(clip.start_sec.to_string())
            .arg("-i")
            .arg(source)
            .arg("-t")
            .arg(duration.to_string());

        // Strictly keep original video frame untouched — no text overlay or effects
        if settings.clip_mode == "reencode" {
            cmd.args([
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "18",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
            ]);
        } else {
            cmd.args([
                "-c",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                "-movflags",
                "+faststart",
            ]);
        }

        cmd.arg(&out_path)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let output = cmd
            .output()
            .await
            .map_err(|e| format!("启动 ffmpeg 切片失败: {}", e))?;

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            let msg = format!(
                "切片失败（{}）：{}",
                clip.summary,
                err.lines().last().unwrap_or("未知错误")
            );
            let _ = app.emit(
                "clip-progress",
                ClipProgressEvent {
                    bvid: bvid.clone(),
                    clip_id: clip.id.clone(),
                    index: idx + 1,
                    total,
                    status: "error".to_string(),
                    output_path: None,
                    message: msg.clone(),
                },
            );
            return Err(msg);
        }

        let out_str = out_path.to_string_lossy().to_string();
        let mut audio_output_path: Option<String> = None;

        if export_mp3 {
            let mp3_path = out_path.with_extension("mp3");
            let mp3_out = hidden_tokio_command(&ffmpeg_bin)
                .arg("-y")
                .arg("-i")
                .arg(&out_path)
                .args(["-vn", "-c:a", "libmp3lame", "-b:a", "320k"])
                .arg(&mp3_path)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .output()
                .await;
            if let Ok(o) = mp3_out {
                if o.status.success() && mp3_path.is_file() {
                    audio_output_path = Some(mp3_path.to_string_lossy().to_string());
                }
            }
        }

        let exported_at = now_iso();
        let _ = app.emit(
            "clip-progress",
            ClipProgressEvent {
                bvid: bvid.clone(),
                clip_id: clip.id.clone(),
                index: idx + 1,
                total,
                status: "done".to_string(),
                output_path: Some(out_str.clone()),
                message: format!("已完成 ({}/{})：{}", idx + 1, total, clip.summary),
            },
        );
        results.push(ClipExportItemResult {
            clip_id: clip.id,
            output_path: out_str,
            exported_at,
            audio_output_path,
        });
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn build_clip_output_path_deduplicates_names() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base_dir = std::env::temp_dir().join(format!("bili_clipper_path_test_{}", nanos));
        let p1 = build_clip_output_path(
            &base_dir.to_string_lossy(),
            "测试UP",
            "BV1xx411c7mD",
            1,
            "神级操作: 反杀!",
        );
        assert!(p1.to_string_lossy().ends_with("01_神级操作_反杀!.mp4"));
        fs::create_dir_all(p1.parent().unwrap()).unwrap();
        fs::write(&p1, b"test").unwrap();

        let p2 = build_clip_output_path(
            &base_dir.to_string_lossy(),
            "测试UP",
            "BV1xx411c7mD",
            1,
            "神级操作: 反杀!",
        );
        assert!(p2.to_string_lossy().ends_with("01_神级操作_反杀!_2.mp4"));
        let _ = fs::remove_dir_all(&base_dir);
    }
}
