use crate::downloader::{resolve_agy_binary, resolve_binary};
use crate::models::{
    format_duration, parse_duration_str, AiConfig, AnalysisProgressEvent, AppSettings,
    HighlightClip,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::Client;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

const MAX_GEMINI_CHUNK_SEC: u64 = 45 * 60; // 45 min
const MAX_AGY_CHUNK_SEC: u64 = 30 * 60; // 30 min (keeps proxy MP4 well under 100 MB)
const GEMINI_CHUNK_OVERLAP_SEC: u64 = 30;
const SONG_CHUNK_OVERLAP_SEC: u64 = 300; // 5 min overlap to avoid cutting songs across chunk edges

pub fn build_analysis_chunks(
    duration_sec: u64,
    max_chunk_sec: u64,
    overlap_sec: u64,
) -> Vec<(u64, u64)> {
    let effective_dur = duration_sec.max(60);
    let safe_max = max_chunk_sec.max(60);
    let tail_grace = if overlap_sec >= 120 { 60 } else { 90 };
    if effective_dur <= safe_max + tail_grace {
        return vec![(0, effective_dur)];
    }
    let step = safe_max.saturating_sub(overlap_sec).max(60);
    let mut chunks: Vec<(u64, u64)> = Vec::new();
    let mut start = 0u64;
    while start < effective_dur {
        let len = safe_max.min(effective_dur - start);
        chunks.push((start, len));
        if start + len >= effective_dur {
            break;
        }
        start = start.saturating_add(step);
    }
    chunks
}

fn hidden_tokio_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd
}

fn trim_base_url(raw: &str, default_url: &str) -> String {
    let t = raw.trim().trim_end_matches('/');
    if t.is_empty() {
        default_url.to_string()
    } else {
        t.to_string()
    }
}

pub fn parse_agy_cli_json_output(stdout: &str) -> Result<String, String> {
    let last_json_line = stdout
        .lines()
        .map(|l| l.trim())
        .rev()
        .find(|l| l.starts_with('{') && l.ends_with('}'))
        .ok_or_else(|| {
            format!(
                "反重力 CLI 未返回有效 JSON（输出：{}）",
                stdout.chars().take(180).collect::<String>()
            )
        })?;

    let val: Value = serde_json::from_str(last_json_line)
        .map_err(|e| format!("解析反重力 CLI JSON 失败: {}", e))?;

    let status = val.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "SUCCESS" {
        let err_msg = val
            .get("error")
            .or_else(|| val.get("response"))
            .and_then(|v| v.as_str())
            .unwrap_or("未知状态");
        return Err(format!("反重力 CLI 执行未成功（{}）：{}", status, err_msg));
    }

    let response = val
        .get("response")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "反重力 CLI JSON 缺少 response 字段".to_string())?;
    Ok(response.trim().to_string())
}

pub async fn test_ai_connection(ai: &AiConfig, agy_path: &str) -> Result<String, String> {
    if ai.provider == "antigravity_cli" {
        let agy_bin = resolve_agy_binary(agy_path)
            .ok_or_else(|| "未检测到反重力 CLI（agy.exe），请先安装或手动指定路径".to_string())?;
        let mut cmd = hidden_tokio_command(&agy_bin);
        cmd.args([
            "-p",
            "请只回复：连接成功",
            "--output-format",
            "json",
            "--disable-slash-commands",
            "--mode",
            "auto",
            "--print-timeout",
            "60s",
        ]);
        if !ai.model.trim().is_empty() {
            cmd.args(["--model", ai.model.trim()]);
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let out = cmd
            .output()
            .await
            .map_err(|e| format!("启动反重力 CLI 失败: {}", e))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        if !out.status.success() {
            return Err(format!(
                "反重力 CLI 返回错误：{}",
                stderr.lines().last().unwrap_or(stdout.trim())
            ));
        }
        let reply = parse_agy_cli_json_output(&stdout)?;
        let dur = stdout
            .lines()
            .map(|l| l.trim())
            .rev()
            .find(|l| l.starts_with('{'))
            .and_then(|l| serde_json::from_str::<Value>(l).ok())
            .and_then(|v| v.get("duration_seconds").and_then(|d| d.as_f64()))
            .map(|s| format!("（{:.1}s）", s))
            .unwrap_or_default();
        return Ok(format!("反重力 CLI 连接正常{}：{}", dur, reply.chars().take(24).collect::<String>()));
    }

    if ai.api_key.trim().is_empty() {
        return Err("请先填写 API Key".to_string());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| format!("创建网络客户端失败: {}", e))?;

    if ai.provider == "gemini" {
        let base = trim_base_url(&ai.base_url, "https://generativelanguage.googleapis.com");
        let model = if ai.model.trim().is_empty() {
            "gemini-2.5-flash"
        } else {
            ai.model.trim()
        };
        let url = format!(
            "{}/v1beta/models/{}:generateContent?key={}",
            base,
            urlencoding::encode(model),
            urlencoding::encode(ai.api_key.trim())
        );
        let body = json!({
            "contents": [{ "parts": [{ "text": "请只回复：连接成功" }] }],
            "generationConfig": { "maxOutputTokens": 16 }
        });
        let resp = client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("连接 Gemini 失败: {}", e))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("Gemini 返回错误 ({}): {}", status, text.chars().take(240).collect::<String>()));
        }
        Ok(format!("Gemini ({}) 连接正常", model))
    } else {
        let mut base = trim_base_url(&ai.base_url, "https://api.openai.com/v1");
        if !base.ends_with("/v1") && !base.contains("/v1/") {
            // Keep custom path if user already includes version suffix like /compatible-mode/v1
        }
        let endpoint = if base.ends_with("/chat/completions") {
            base
        } else {
            format!("{}/chat/completions", {
                base.truncate(base.len());
                base
            })
        };
        let model = if ai.model.trim().is_empty() {
            "gpt-4o-mini"
        } else {
            ai.model.trim()
        };
        let body = json!({
            "model": model,
            "messages": [{ "role": "user", "content": "请只回复：连接成功" }],
            "max_tokens": 16
        });
        let resp = client
            .post(&endpoint)
            .bearer_auth(ai.api_key.trim())
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("连接接口失败: {}", e))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("接口返回错误 ({}): {}", status, text.chars().take(240).collect::<String>()));
        }
        Ok(format!("OpenAI 兼容接口 ({}) 连接正常", model))
    }
}

fn build_highlight_prompt(
    title: &str,
    chunk_duration_sec: u64,
    ai: &AiConfig,
    danmaku_hint: Option<&str>,
    extra_hint: &str,
    is_multi_chunk: bool,
    audio_only: bool,
) -> String {
    let (min_c, max_c) = if is_multi_chunk {
        (0u32, ai.max_clips.clamp(1, 3))
    } else {
        (ai.min_clips.max(1), ai.max_clips.max(ai.min_clips.max(1)))
    };
    let count_clause = if is_multi_chunk {
        format!(
            "挑出本段最精彩的 {} 到 {} 个高能片段（若整段都很平淡可返回空数组 []）",
            min_c, max_c
        )
    } else {
        format!("直接挑出最精彩的 {} 到 {} 个高能片段", min_c, max_c)
    };
    let lead = if audio_only {
        format!(
            "你是一位专业、克制的 B站录播剪辑师。请仔细聆听这段录播的**纯音轨**（标题：《{}》，当前音频长度：{}），通过主播的语气起伏、笑声、破防、吐槽、金句、高能反应或互动节奏，{}。",
            title,
            format_duration(chunk_duration_sec),
            count_clause
        )
    } else {
        format!(
            "你是一位专业、克制的 B站录播剪辑师。请观看这段录播视频（标题：《{}》，当前视频长度：{}），{}。",
            title,
            format_duration(chunk_duration_sec),
            count_clause
        )
    };
    let mut prompt = format!(
        "{}\n\
要求：\n\
1. 每个片段时长控制在 {} 秒到 {} 秒之间，边界尽量完整（留出起因与反应）。\n\
2. summary 字段是一段简短概括（10 到 22 个汉字），将直接作为切片视频的文件名！不要使用 \\ / : * ? \" < > | 这些符号，不要堆砌感叹号，直接准确概括发生了什么。\n\
3. reason 字段简短说明为什么精彩（不超过 35 字）。\n\
4. score 为 1 到 10 的整数或一位小数。\n\
5. 只返回纯 JSON 数组，不要输出任何额外说明或 Markdown 以外的文字。\n\
JSON 格式示例：\n\
[{{\"startTime\":\"00:12:30\",\"endTime\":\"00:14:05\",\"summary\":\"主播残血反杀三人全场欢呼\",\"reason\":\"操作拉满且反应很有节目效果\",\"score\":9.2}}]",
        lead,
        ai.min_duration_sec.max(5),
        ai.max_duration_sec.max(ai.min_duration_sec.max(15))
    );

    if !ai.custom_prompt.trim().is_empty() {
        prompt.push_str("\n用户全局偏好：\n");
        prompt.push_str(ai.custom_prompt.trim());
    }
    if !extra_hint.trim().is_empty() {
        prompt.push_str("\n本场录播额外要求：\n");
        prompt.push_str(extra_hint.trim());
    }
    if let Some(dm) = danmaku_hint {
        if !dm.trim().is_empty() {
            prompt.push_str("\n附带 B站弹幕高密度参考（仅供辅助定位）：\n");
            prompt.push_str(dm.trim());
        }
    }
    prompt
}

fn build_song_clip_prompt(
    title: &str,
    chunk_duration_sec: u64,
    ai: &AiConfig,
    extra_hint: &str,
    audio_only: bool,
) -> String {
    let lead = if audio_only {
        format!(
            "你是一位专业、克制的 B站直播歌切剪辑师。请仔细聆听这段录播的**纯音轨（人声、歌词、旋律与伴奏起止）**（标题：《{}》，当前音频长度：{}）。",
            title,
            format_duration(chunk_duration_sec)
        )
    } else {
        format!(
            "你是一位专业、克制的 B站直播歌切剪辑师。请仔细聆听这段录播视频的**音轨（人声、歌词、伴奏起止）**并观察**画面（点歌单、歌词字幕）**（标题：《{}》，当前视频长度：{}）。",
            title,
            format_duration(chunk_duration_sec)
        )
    };
    let mut prompt = format!(
        "{}\n\
请找出本段中主播**完整演唱的每一首歌**（不要为了少挑而漏掉歌曲；如果整段都是纯杂谈、没有唱歌，请直接返回空数组 []）。\n\
要求：\n\
1. 跳过纯聊天、调音试音、随口哼唱（不足 20 秒）或无演唱的纯 BGM 段落。\n\
2. 起止时间尽量准确：前奏/第一句开唱前留 1~3 秒，尾奏/收尾后留 1~3 秒。单曲允许 35 秒到 480 秒（若只唱了半首/清唱副歌也可保留，并在 reason 中注明）。\n\
3. summary 字段将直接作为歌切视频文件名！格式为《歌名》或《歌名》原唱（例如：《晴天》周杰伦）；如果实在听不出歌名，请填写《未识别歌名》- 一句代表性歌词。不要使用 \\ / : * ? \" < > | 这些符号。\n\
4. lyrics 字段填写 1 到 2 句你听清的代表性歌词片段，便于用户人工核对歌名是否准确。\n\
5. reason 字段简短说明演唱形式或完整度（例如：伴奏完整翻唱、吉他弹唱、清唱副歌）。\n\
6. score 为 1 到 10 的整数或一位小数（按演唱完整度与表现打分）。\n\
7. 只返回纯 JSON 数组，不要输出任何额外解释。\n\
JSON 格式示例：\n\
[{{\"startTime\":\"00:08:15\",\"endTime\":\"00:12:40\",\"summary\":\"《晴天》周杰伦\",\"lyrics\":\"故事的小黄花 从出生那年就飘着\",\"reason\":\"伴奏完整翻唱\",\"score\":9.2}}]",
        lead,
    );
    if !ai.custom_prompt.trim().is_empty() {
        prompt.push_str("\n用户全局偏好：\n");
        prompt.push_str(ai.custom_prompt.trim());
    }
    if !extra_hint.trim().is_empty() {
        prompt.push_str("\n本场歌切额外要求：\n");
        prompt.push_str(extra_hint.trim());
    }
    prompt
}

fn parse_time_field(val: &Value) -> u64 {
    if let Some(n) = val.as_f64() {
        return n.max(0.0).round() as u64;
    }
    if let Some(n) = val.as_u64() {
        return n;
    }
    if let Some(s) = val.as_str() {
        return parse_duration_str(s);
    }
    0
}

fn strip_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(start_brace) = trimmed.find('[') {
        if let Some(end_brace) = trimmed.rfind(']') {
            if end_brace > start_brace {
                return &trimmed[start_brace..=end_brace];
            }
        }
    }
    trimmed
}

pub fn parse_ai_highlights_json_allow_empty(
    raw_text: &str,
    video_duration_sec: u64,
    is_song_mode: bool,
) -> Result<Vec<HighlightClip>, String> {
    let json_slice = strip_code_fences(raw_text);
    let parsed: Value = serde_json::from_str(json_slice)
        .map_err(|e| format!("AI 返回结果不是合法 JSON: {}（原文：{}）", e, raw_text.chars().take(180).collect::<String>()))?;

    let arr = if let Some(a) = parsed.as_array() {
        a
    } else if let Some(a) = parsed.get("clips").and_then(|v| v.as_array()) {
        a
    } else if let Some(a) = parsed.get("highlights").and_then(|v| v.as_array()) {
        a
    } else if let Some(a) = parsed.get("songs").and_then(|v| v.as_array()) {
        a
    } else {
        return Err("AI 返回 JSON 缺少片段数组".to_string());
    };

    let min_dur = if is_song_mode { 25 } else { 5 };
    let mut clips = Vec::new();
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    for (idx, item) in arr.iter().enumerate() {
        let mut start_sec = item
            .get("startTime")
            .or_else(|| item.get("start_time"))
            .or_else(|| item.get("start"))
            .map(parse_time_field)
            .unwrap_or(0);
        let mut end_sec = item
            .get("endTime")
            .or_else(|| item.get("end_time"))
            .or_else(|| item.get("end"))
            .map(parse_time_field)
            .unwrap_or(0);

        if video_duration_sec > 0 {
            if start_sec >= video_duration_sec {
                continue;
            }
            if end_sec > video_duration_sec {
                end_sec = video_duration_sec;
            }
        }
        if end_sec <= start_sec || end_sec.saturating_sub(start_sec) < min_dur {
            continue;
        }
        if start_sec > end_sec {
            std::mem::swap(&mut start_sec, &mut end_sec);
        }

        let summary = item
            .get("summary")
            .or_else(|| item.get("title"))
            .or_else(|| item.get("songName"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                if is_song_mode {
                    format!("《未识别歌曲{}》", idx + 1)
                } else {
                    format!("精彩片段{}", idx + 1)
                }
            });

        let reason = item
            .get("reason")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        let lyrics_snippet = item
            .get("lyrics")
            .or_else(|| item.get("lyricsSnippet"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let score = item
            .get("score")
            .and_then(|v| v.as_f64())
            .map(|s| s.clamp(0.0, 10.0) as f32)
            .unwrap_or(8.0);

        clips.push(HighlightClip {
            id: format!("clip-{}-{}", ts, idx),
            start_sec,
            end_sec,
            summary,
            reason,
            score,
            selected: true,
            output_path: None,
            exported_at: None,
            clip_kind: if is_song_mode {
                "song".to_string()
            } else {
                "highlight".to_string()
            },
            lyrics_snippet,
            audio_output_path: None,
            uploaded_bvid: None,
            uploaded_at: None,
        });
    }

    clips.sort_by_key(|c| c.start_sec);
    Ok(clips)
}

#[allow(dead_code)]
pub fn parse_ai_highlights_json(
    raw_text: &str,
    video_duration_sec: u64,
) -> Result<Vec<HighlightClip>, String> {
    let clips = parse_ai_highlights_json_allow_empty(raw_text, video_duration_sec, false)?;
    if clips.is_empty() {
        return Err("AI 未返回有效的精彩片段（可能是时间越界或片段过短）".to_string());
    }
    Ok(clips)
}

fn has_clear_song_name(summary: &str) -> bool {
    !summary.trim().is_empty() && !summary.contains("未识别")
}

pub fn merge_and_dedup_song_clips(mut all_clips: Vec<HighlightClip>) -> Vec<HighlightClip> {
    // Prefer longer (more complete) song rendition when deduplicating across 5-min chunk overlap.
    // When durations are within 15s, prefer clear song title, lyrics snippet, then higher score.
    all_clips.sort_by(|a, b| {
        let dur_a = a.end_sec.saturating_sub(a.start_sec);
        let dur_b = b.end_sec.saturating_sub(b.start_sec);
        let diff = dur_a.abs_diff(dur_b);
        if diff > 15 {
            return dur_b.cmp(&dur_a);
        }
        let named_a = has_clear_song_name(&a.summary);
        let named_b = has_clear_song_name(&b.summary);
        if named_a != named_b {
            return named_b.cmp(&named_a);
        }
        let lyr_a = a.lyrics_snippet.as_ref().is_some_and(|s| !s.is_empty());
        let lyr_b = b.lyrics_snippet.as_ref().is_some_and(|s| !s.is_empty());
        if lyr_a != lyr_b {
            return lyr_b.cmp(&lyr_a);
        }
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| dur_b.cmp(&dur_a))
    });

    let mut deduped: Vec<HighlightClip> = Vec::new();
    for clip in all_clips {
        let clip_dur = clip.end_sec.saturating_sub(clip.start_sec).max(1);
        let dup = deduped.iter().any(|prev| {
            let overlap_start = prev.start_sec.max(clip.start_sec);
            let overlap_end = prev.end_sec.min(clip.end_sec);
            if overlap_end <= overlap_start {
                return false;
            }
            let overlap = overlap_end - overlap_start;
            let prev_dur = prev.end_sec.saturating_sub(prev.start_sec).max(1);
            let shorter = prev_dur.min(clip_dur);
            overlap >= 20 || (overlap * 100) >= shorter * 35
        });
        if !dup {
            deduped.push(clip);
        }
    }

    // Never truncate in song mode: preserve every detected song chronologically
    deduped.sort_by_key(|c| c.start_sec);
    deduped
}

pub fn merge_and_rank_chunk_clips(
    mut all_clips: Vec<HighlightClip>,
    max_clips: usize,
) -> Vec<HighlightClip> {
    // Prefer higher score when deduplicating overlapping clips across chunk boundaries
    all_clips.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut deduped: Vec<HighlightClip> = Vec::new();
    for clip in all_clips {
        let dup = deduped.iter().any(|prev| {
            let overlap_start = prev.start_sec.max(clip.start_sec);
            let overlap_end = prev.end_sec.min(clip.end_sec);
            overlap_end > overlap_start && (overlap_end - overlap_start) >= 15
        });
        if !dup {
            deduped.push(clip);
        }
    }
    if max_clips > 0 && deduped.len() > max_clips {
        deduped.truncate(max_clips);
    }
    deduped.sort_by_key(|c| c.start_sec);
    deduped
}

async fn make_temp_analysis_dir(bvid: &str) -> Result<PathBuf, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("bili-clipper-ai-{}-{}", bvid, nanos));
    fs::create_dir_all(&dir).map_err(|e| format!("创建临时分析目录失败: {}", e))?;
    Ok(dir)
}

pub fn build_fast_proxy_args(
    source_path: &Path,
    output_path: &Path,
    start_sec: u64,
    chunk_len_sec: u64,
    is_song_mode: bool,
) -> Vec<String> {
    let ss = start_sec.to_string();
    let dur = chunk_len_sec.to_string();
    let src = source_path.to_string_lossy().to_string();
    let out = output_path.to_string_lossy().to_string();
    let audio_rate = if is_song_mode { "24000" } else { "16000" };
    let audio_bitrate = if is_song_mode { "64k" } else { "48k" };
    vec![
        "-y".to_string(),
        "-discard".to_string(),
        "nokey".to_string(),
        "-ss".to_string(),
        ss.clone(),
        "-t".to_string(),
        dur.clone(),
        "-i".to_string(),
        src.clone(),
        "-vn".to_string(),
        "-ss".to_string(),
        ss,
        "-t".to_string(),
        dur,
        "-i".to_string(),
        src,
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "1:a:0?".to_string(),
        "-vf".to_string(),
        "fps=0.5,scale='min(480,iw)':-2".to_string(),
        "-threads".to_string(),
        "2".to_string(),
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "ultrafast".to_string(),
        "-crf".to_string(),
        "32".to_string(),
        "-c:a".to_string(),
        "aac".to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-ar".to_string(),
        audio_rate.to_string(),
        "-b:a".to_string(),
        audio_bitrate.to_string(),
        "-shortest".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        out,
    ]
}

async fn create_proxy_chunk(
    ffmpeg_bin: &str,
    source_path: &Path,
    output_path: &Path,
    start_sec: u64,
    chunk_len_sec: u64,
    is_song_mode: bool,
) -> Result<(), String> {
    // 1. Fast path: demuxer-level -discard nokey + separate audio-only input (20x+ faster on AV1/HEVC)
    let fast_args =
        build_fast_proxy_args(source_path, output_path, start_sec, chunk_len_sec, is_song_mode);
    if let Ok(fast_out) = hidden_tokio_command(ffmpeg_bin)
        .args(&fast_args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
    {
        if fast_out.status.success() {
            if let Ok(meta) = fs::metadata(output_path) {
                if meta.len() > 16 * 1024 {
                    return Ok(());
                }
            }
        }
    }

    let audio_rate = if is_song_mode { "24000" } else { "16000" };
    let audio_bitrate = if is_song_mode { "64k" } else { "48k" };

    // 2. Fallback: standard single-input transcode
    let mut cmd = hidden_tokio_command(ffmpeg_bin);
    cmd.args(["-y", "-ss", &start_sec.to_string(), "-t", &chunk_len_sec.to_string()])
        .arg("-i")
        .arg(source_path)
        .args([
            "-vf",
            "fps=0.5,scale='min(480,iw)':-2",
            "-threads",
            "2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "32",
            "-ac",
            "1",
            "-ar",
            audio_rate,
            "-b:a",
            audio_bitrate,
            "-movflags",
            "+faststart",
        ])
        .arg(output_path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("生成轻量分析视频失败: {}", e))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "ffmpeg 转码分析视频失败: {}",
            err.lines().last().unwrap_or("未知错误")
        ));
    }
    Ok(())
}

pub fn build_fast_audio_proxy_args(
    source_path: &Path,
    output_path: &Path,
    start_sec: u64,
    chunk_len_sec: u64,
    is_song_mode: bool,
) -> Vec<String> {
    let ss = start_sec.to_string();
    let dur = chunk_len_sec.to_string();
    let src = source_path.to_string_lossy().to_string();
    let out = output_path.to_string_lossy().to_string();
    let audio_rate = if is_song_mode { "24000" } else { "16000" };
    let audio_bitrate = if is_song_mode { "64k" } else { "40k" };
    vec![
        "-y".to_string(),
        "-vn".to_string(),
        "-ss".to_string(),
        ss,
        "-t".to_string(),
        dur,
        "-i".to_string(),
        src,
        "-map".to_string(),
        "0:a:0?".to_string(),
        "-threads".to_string(),
        "2".to_string(),
        "-c:a".to_string(),
        "libmp3lame".to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-ar".to_string(),
        audio_rate.to_string(),
        "-b:a".to_string(),
        audio_bitrate.to_string(),
        out,
    ]
}

async fn create_proxy_audio_chunk(
    ffmpeg_bin: &str,
    source_path: &Path,
    output_path: &Path,
    start_sec: u64,
    chunk_len_sec: u64,
    is_song_mode: bool,
) -> Result<(), String> {
    // Fast path: -vn before -i skips video demuxing/decoding completely
    let fast_args = build_fast_audio_proxy_args(
        source_path,
        output_path,
        start_sec,
        chunk_len_sec,
        is_song_mode,
    );
    if let Ok(fast_out) = hidden_tokio_command(ffmpeg_bin)
        .args(&fast_args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
    {
        if fast_out.status.success()
            && fs::metadata(output_path).map(|m| m.len()).unwrap_or(0) > 4 * 1024
        {
            return Ok(());
        }
    }

    let audio_rate = if is_song_mode { "24000" } else { "16000" };
    let audio_bitrate = if is_song_mode { "64k" } else { "40k" };

    // Fallback: place -vn after -i
    let out = hidden_tokio_command(ffmpeg_bin)
        .args([
            "-y",
            "-ss",
            &start_sec.to_string(),
            "-t",
            &chunk_len_sec.to_string(),
        ])
        .arg("-i")
        .arg(source_path)
        .args([
            "-vn",
            "-threads",
            "2",
            "-c:a",
            "libmp3lame",
            "-ac",
            "1",
            "-ar",
            audio_rate,
            "-b:a",
            audio_bitrate,
        ])
        .arg(output_path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("提取轻量音轨失败: {}", e))?;

    if !out.status.success() || fs::metadata(output_path).map(|m| m.len()).unwrap_or(0) <= 4 * 1024 {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "ffmpeg 提取音轨失败: {}",
            err.lines().last().unwrap_or("未知错误（请确认原片包含音轨）")
        ));
    }
    Ok(())
}

async fn analyze_with_gemini_chunk(
    client: &Client,
    base_url: &str,
    api_key: &str,
    model: &str,
    proxy_path: &Path,
    prompt: &str,
    chunk_dur_sec: u64,
    is_song_mode: bool,
    audio_only: bool,
    app: &AppHandle,
    bvid: &str,
    chunk_label: &str,
) -> Result<Vec<HighlightClip>, String> {
    let bytes = fs::read(proxy_path).map_err(|e| format!("读取代理媒体失败: {}", e))?;
    let total_len = bytes.len();
    let mime_type = if audio_only { "audio/mpeg" } else { "video/mp4" };
    let media_label = if audio_only { "轻量音轨" } else { "轻量视频" };

    let _ = app.emit(
        "analysis-progress",
        AnalysisProgressEvent {
            bvid: bvid.to_string(),
            stage: "uploading".to_string(),
            percent: 35.0,
            message: format!(
                "正在上传{}至 Gemini{}（{:.1} MB）…",
                media_label,
                chunk_label,
                total_len as f64 / 1024.0 / 1024.0
            ),
        },
    );

    // 1. Start resumable upload
    let start_url = format!(
        "{}/upload/v1beta/files?key={}",
        base_url,
        urlencoding::encode(api_key)
    );
    let start_resp = client
        .post(&start_url)
        .header("X-Goog-Upload-Protocol", "resumable")
        .header("X-Goog-Upload-Command", "start")
        .header("X-Goog-Upload-Header-Content-Length", total_len.to_string())
        .header("X-Goog-Upload-Header-Content-Type", mime_type)
        .json(&json!({
            "file": { "display_name": format!("bili_replay_{}", bvid) }
        }))
        .send()
        .await
        .map_err(|e| format!("发起 Gemini 上传失败: {}", e))?;

    if !start_resp.status().is_success() {
        let status = start_resp.status();
        let body = start_resp.text().await.unwrap_or_default();
        return Err(format!("Gemini 上传初始化失败 ({}): {}", status, body.chars().take(240).collect::<String>()));
    }

    let upload_url = start_resp
        .headers()
        .get("x-goog-upload-url")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Gemini 上传响应缺少 x-goog-upload-url".to_string())?
        .to_string();

    // 2. Upload bytes
    let put_resp = client
        .post(&upload_url)
        .header("Content-Length", total_len.to_string())
        .header("X-Goog-Upload-Offset", "0")
        .header("X-Goog-Upload-Command", "upload, finalize")
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("上传视频数据到 Gemini 失败: {}", e))?;

    if !put_resp.status().is_success() {
        let status = put_resp.status();
        let body = put_resp.text().await.unwrap_or_default();
        return Err(format!("Gemini 文件上传失败 ({}): {}", status, body.chars().take(240).collect::<String>()));
    }

    let file_json: Value = put_resp
        .json()
        .await
        .map_err(|e| format!("解析 Gemini 文件响应失败: {}", e))?;
    let file_name = file_json
        .pointer("/file/name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gemini 响应缺少 file.name".to_string())?
        .to_string();
    let file_uri = file_json
        .pointer("/file/uri")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gemini 响应缺少 file.uri".to_string())?
        .to_string();

    // 3. Poll until ACTIVE
    let poll_url = format!(
        "{}/v1beta/{}?key={}",
        base_url,
        file_name,
        urlencoding::encode(api_key)
    );
    let mut active = file_json.pointer("/file/state").and_then(|v| v.as_str()) == Some("ACTIVE");
    for attempt in 0..90 {
        if active {
            break;
        }
        let _ = app.emit(
            "analysis-progress",
            AnalysisProgressEvent {
                bvid: bvid.to_string(),
                stage: "waiting".to_string(),
                percent: 50.0 + (attempt as f64).min(20.0),
                message: format!("Gemini 正在解析视频内容{}（第 {} 秒）…", chunk_label, attempt * 2 + 2),
            },
        );
        tokio::time::sleep(Duration::from_secs(2)).await;
        if let Ok(r) = client.get(&poll_url).send().await {
            if let Ok(j) = r.json::<Value>().await {
                match j.get("state").and_then(|v| v.as_str()) {
                    Some("ACTIVE") => {
                        active = true;
                        break;
                    }
                    Some("FAILED") => {
                        let _ = client.delete(&poll_url).send().await;
                        return Err("Gemini 服务端视频处理失败".to_string());
                    }
                    _ => {}
                }
            }
        }
    }

    if !active {
        let _ = client.delete(&poll_url).send().await;
        return Err("等待 Gemini 视频处理超时".to_string());
    }

    // 4. Call generateContent
    let _ = app.emit(
        "analysis-progress",
        AnalysisProgressEvent {
            bvid: bvid.to_string(),
            stage: "analyzing".to_string(),
            percent: 78.0,
            message: format!("正在让 Gemini 挑选精彩片段并写概括{}…", chunk_label),
        },
    );

    let gen_url = format!(
        "{}/v1beta/models/{}:generateContent?key={}",
        base_url,
        urlencoding::encode(model),
        urlencoding::encode(api_key)
    );
    let gen_body = json!({
        "contents": [{
            "parts": [
                { "fileData": { "mimeType": mime_type, "fileUri": file_uri } },
                { "text": prompt }
            ]
        }],
        "generationConfig": {
            "temperature": 0.3,
            "responseMimeType": "application/json"
        }
    });

    let gen_resp = client
        .post(&gen_url)
        .json(&gen_body)
        .send()
        .await;

    // Best-effort cleanup of remote uploaded video regardless of outcome
    let _ = client.delete(&poll_url).send().await;

    let resp = gen_resp.map_err(|e| format!("调用 Gemini 分析失败: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Gemini 分析报错 ({}): {}", status, body.chars().take(280).collect::<String>()));
    }
    let resp_json: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 Gemini 分析响应失败: {}", e))?;
    let raw_text = resp_json
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gemini 响应中未找到文本内容".to_string())?;

    parse_ai_highlights_json_allow_empty(raw_text, chunk_dur_sec, is_song_mode)
}

async fn analyze_with_openai_compatible(
    client: &Client,
    ai: &AiConfig,
    ffmpeg_bin: &str,
    video_path: &Path,
    temp_dir: &Path,
    title: &str,
    duration_sec: u64,
    danmaku_hint: Option<&str>,
    extra_hint: &str,
    is_song_mode: bool,
    app: &AppHandle,
    bvid: &str,
) -> Result<Vec<HighlightClip>, String> {
    let frame_count: usize = 24.min((duration_sec / 20).max(6) as usize);
    let _ = app.emit(
        "analysis-progress",
        AnalysisProgressEvent {
            bvid: bvid.to_string(),
            stage: "preparing".to_string(),
            percent: 25.0,
            message: if is_song_mode {
                format!("正在抽取 {} 张关键帧（提示：该模式仅抽帧，推荐反重力 CLI / Gemini 听音做歌切）…", frame_count)
            } else {
                format!("正在抽取 {} 张关键帧供视觉模型分析…", frame_count)
            },
        },
    );

    let mut content_parts: Vec<Value> = Vec::new();
    let prompt = if is_song_mode {
        build_song_clip_prompt(title, duration_sec, ai, extra_hint, false)
    } else {
        build_highlight_prompt(title, duration_sec, ai, danmaku_hint, extra_hint, false, false)
    };
    content_parts.push(json!({ "type": "text", "text": prompt }));

    for i in 0..frame_count {
        let t = if frame_count <= 1 {
            0
        } else {
            (duration_sec.saturating_sub(2) * i as u64) / ((frame_count - 1) as u64)
        };
        let frame_path = temp_dir.join(format!("frame_{:02}.jpg", i));
        let status = hidden_tokio_command(ffmpeg_bin)
            .args(["-y", "-ss", &t.to_string()])
            .arg("-i")
            .arg(video_path)
            .args(["-frames:v", "1", "-vf", "scale='min(512,iw)':-2", "-q:v", "6"])
            .arg(&frame_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;

        if status.map(|s| s.success()).unwrap_or(false) {
            if let Ok(bytes) = fs::read(&frame_path) {
                let data_url = format!("data:image/jpeg;base64,{}", BASE64.encode(&bytes));
                content_parts.push(json!({
                    "type": "text",
                    "text": format!("画面时间点：[{}]", format_duration(t))
                }));
                content_parts.push(json!({
                    "type": "image_url",
                    "image_url": { "url": data_url }
                }));
            }
        }
    }

    let _ = app.emit(
        "analysis-progress",
        AnalysisProgressEvent {
            bvid: bvid.to_string(),
            stage: "analyzing".to_string(),
            percent: 70.0,
            message: "正在调用 OpenAI 兼容模型识别精彩片段…".to_string(),
        },
    );

    let base = trim_base_url(&ai.base_url, "https://api.openai.com/v1");
    let endpoint = if base.ends_with("/chat/completions") {
        base
    } else {
        format!("{}/chat/completions", base)
    };
    let model = if ai.model.trim().is_empty() {
        "gpt-4o-mini"
    } else {
        ai.model.trim()
    };

    let body = json!({
        "model": model,
        "temperature": 0.3,
        "messages": [
            { "role": "user", "content": content_parts }
        ]
    });

    let resp = client
        .post(&endpoint)
        .bearer_auth(ai.api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("调用模型接口失败: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "模型接口报错 ({}): {}",
            status,
            err_body.chars().take(280).collect::<String>()
        ));
    }

    let resp_json: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析模型响应失败: {}", e))?;
    let raw_text = resp_json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "模型响应中未找到 message.content".to_string())?;

    let clips = parse_ai_highlights_json_allow_empty(raw_text, duration_sec, is_song_mode)?;
    if clips.is_empty() {
        return Err(if is_song_mode {
            "未识别到有效歌曲片段".to_string()
        } else {
            "AI 未返回有效的精彩片段（可能是时间越界或片段过短）".to_string()
        });
    }
    Ok(clips)
}

pub fn build_agy_chunk_prompt(
    proxy_abs: &str,
    prompt_body: &str,
    chunk_dur_sec: u64,
    audio_only: bool,
) -> String {
    if audio_only {
        let end_ms = (chunk_dur_sec.min(1800) * 1000).max(1000);
        format!(
            "请直接调用 read_file 工具读取并聆听这个本地音频文件：{}\n\
务必传入参数：AudioOptions={{\"StartTime\":0,\"EndTime\":{}}}（一次性读完完整音频，不要只读默认前 5 分钟）。\n\
听完音频后，严格按以下要求输出最终结果（不要修改或创建任何文件，最终回复只输出纯 JSON 数组）：\n\n{}",
            proxy_abs, end_ms, prompt_body
        )
    } else {
        format!(
            "请直接调用 read_file 工具读取并观看这个本地视频文件：{}\n\
建议参数：VideoOptions={{\"ContentLayers\":[\"frames\",\"audio\"],\"FPS\":0.25,\"MediaResolution\":\"low\"}}。\n\
看完视频后，严格按以下要求输出最终结果（不要修改或创建任何文件，最终回复只输出纯 JSON 数组）：\n\n{}",
            proxy_abs, prompt_body
        )
    }
}

async fn analyze_with_agy_chunk(
    agy_bin: &str,
    temp_dir: &Path,
    proxy_path: &Path,
    prompt_body: &str,
    model: &str,
    chunk_dur_sec: u64,
    is_song_mode: bool,
    audio_only: bool,
    app: &AppHandle,
    bvid: &str,
    chunk_label: &str,
) -> Result<Vec<HighlightClip>, String> {
    let proxy_abs = proxy_path.to_string_lossy().replace('\\', "/");
    let full_prompt = build_agy_chunk_prompt(&proxy_abs, prompt_body, chunk_dur_sec, audio_only);

    if chunk_label.is_empty() {
        let _ = app.emit(
            "analysis-progress",
            AnalysisProgressEvent {
                bvid: bvid.to_string(),
                stage: "analyzing".to_string(),
                percent: 60.0,
                message: if audio_only && is_song_mode {
                    "反重力 CLI 正在纯音轨识别歌词与歌曲…".to_string()
                } else if audio_only {
                    "反重力 CLI 正在纯音轨听音挑精彩片段…".to_string()
                } else if is_song_mode {
                    "反重力 CLI 正在音视频识别歌词与歌曲…".to_string()
                } else {
                    "反重力 CLI 正在观看视频并挑选精彩片段…".to_string()
                },
            },
        );
    }

    let mut cmd = hidden_tokio_command(agy_bin);
    cmd.current_dir(temp_dir)
        .args(["--add-dir"])
        .arg(temp_dir)
        .args([
            "--output-format",
            "json",
            "--disable-slash-commands",
            "--mode",
            "auto",
            "--print-timeout",
            "10m",
        ]);
    if !model.trim().is_empty() {
        cmd.args(["--model", model.trim()]);
    }
    cmd.args(["-p", &full_prompt])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("启动反重力 CLI 失败: {}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        return Err(format!(
            "反重力 CLI 分析失败{}：{}",
            chunk_label,
            stderr.lines().last().unwrap_or(stdout.trim())
        ));
    }

    let raw_reply = parse_agy_cli_json_output(&stdout)?;
    parse_ai_highlights_json_allow_empty(&raw_reply, chunk_dur_sec, is_song_mode)
}

fn emit_pipeline_progress(
    app: &AppHandle,
    bvid: &str,
    conc: usize,
    encoded_done: usize,
    analyzed_done: usize,
    total_chunks: usize,
    is_song_mode: bool,
    audio_only: bool,
) {
    let pct = ((encoded_done as f64 * 0.35 + analyzed_done as f64 * 0.65)
        / total_chunks.max(1) as f64)
        * 95.0;
    let prefix = match (audio_only, is_song_mode) {
        (true, true) => "纯音轨歌切分析中",
        (true, false) => "纯音轨极速分析中",
        (false, true) => "音视频歌切分析中",
        (false, false) => "音视频并发分析中",
    };
    let enc_label = if audio_only { "已提音轨" } else { "已压制" };
    let _ = app.emit(
        "analysis-progress",
        AnalysisProgressEvent {
            bvid: bvid.to_string(),
            stage: "analyzing".to_string(),
            percent: pct.clamp(5.0, 96.0),
            message: format!(
                "{}（{}路，跳过弹幕）：{} {}/{} 段 · 已完成识别 {}/{} 段",
                prefix, conc, enc_label, encoded_done, total_chunks, analyzed_done, total_chunks
            ),
        },
    );
}

pub async fn analyze_replay_highlights(
    app: &AppHandle,
    video_path: String,
    bvid: String,
    _cid: Option<u64>,
    video_title: String,
    duration_sec: u64,
    settings: AppSettings,
    extra_hint: String,
    analysis_mode: String,
) -> Result<Vec<HighlightClip>, String> {
    let is_song_mode = analysis_mode == "song_clips";
    let audio_only = settings.ai_input_mode != "video_audio";
    if settings.ai.provider != "antigravity_cli" && settings.ai.api_key.trim().is_empty() {
        return Err("请先在「AI与下载设置」中填写 AI 模型的 API Key（或切换为反重力 CLI）".to_string());
    }
    let source = PathBuf::from(&video_path);
    if !source.is_file() {
        return Err(format!("找不到本地录播文件：{}", video_path));
    }
    let ffmpeg_bin = resolve_binary(&settings.ffmpeg_path, "ffmpeg")
        .ok_or_else(|| "未检测到 ffmpeg，无法预处理视频".to_string())?;

    let client = Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))?;

    let ai_conc = settings.ai_concurrency.clamp(1, 8);
    let ffmpeg_conc = ai_conc.clamp(1, 3);
    let temp_dir = make_temp_analysis_dir(&bvid).await?;
    let overlap_sec = if is_song_mode {
        SONG_CHUNK_OVERLAP_SEC
    } else {
        GEMINI_CHUNK_OVERLAP_SEC
    };

    let result = if settings.ai.provider == "antigravity_cli" {
        let Some(agy_bin) = resolve_agy_binary(&settings.agy_path) else {
            let _ = fs::remove_dir_all(&temp_dir);
            return Err("未检测到反重力 CLI（agy.exe），请先安装或在「AI与下载设置」中指定路径".to_string());
        };

        let chunks = build_analysis_chunks(duration_sec, MAX_AGY_CHUNK_SEC, overlap_sec);
        let total_chunks = chunks.len();
        let is_multi = total_chunks > 1;
        let ffmpeg_sem = Arc::new(Semaphore::new(ffmpeg_conc));
        let ai_sem = Arc::new(Semaphore::new(ai_conc));
        let encoded_done = Arc::new(AtomicUsize::new(0));
        let analyzed_done = Arc::new(AtomicUsize::new(0));

        emit_pipeline_progress(app, &bvid, ai_conc, 0, 0, total_chunks, is_song_mode, audio_only);

        let mut join_set: JoinSet<Result<Vec<HighlightClip>, String>> = JoinSet::new();
        for (idx, (start_sec, len_sec)) in chunks.into_iter().enumerate() {
            let ff_sem = Arc::clone(&ffmpeg_sem);
            let a_sem = Arc::clone(&ai_sem);
            let enc_counter = Arc::clone(&encoded_done);
            let ana_counter = Arc::clone(&analyzed_done);
            let ffmpeg_bin_c = ffmpeg_bin.clone();
            let agy_bin_c = agy_bin.clone();
            let source_c = source.clone();
            let temp_dir_c = temp_dir.clone();
            let title_c = video_title.clone();
            let ai_cfg = settings.ai.clone();
            let extra_c = extra_hint.clone();
            let app_c = app.clone();
            let bvid_c = bvid.clone();

            join_set.spawn(async move {
                let proxy_path = temp_dir_c.join(if audio_only {
                    format!("proxy_{}.mp3", idx)
                } else {
                    format!("proxy_{}.mp4", idx)
                });
                {
                    let _permit = ff_sem
                        .acquire()
                        .await
                        .map_err(|_| "转码并发槽位异常".to_string())?;
                    if audio_only {
                        create_proxy_audio_chunk(
                            &ffmpeg_bin_c,
                            &source_c,
                            &proxy_path,
                            start_sec,
                            len_sec,
                            is_song_mode,
                        )
                        .await?;
                    } else {
                        create_proxy_chunk(
                            &ffmpeg_bin_c,
                            &source_c,
                            &proxy_path,
                            start_sec,
                            len_sec,
                            is_song_mode,
                        )
                        .await?;
                    }
                }
                let enc_now = enc_counter.fetch_add(1, Ordering::Relaxed) + 1;
                let ana_now = ana_counter.load(Ordering::Relaxed);
                emit_pipeline_progress(
                    &app_c,
                    &bvid_c,
                    ai_conc,
                    enc_now,
                    ana_now,
                    total_chunks,
                    is_song_mode,
                    audio_only,
                );

                let label = if is_multi {
                    format!("（分段 {}/{}）", idx + 1, total_chunks)
                } else {
                    String::new()
                };
                let prompt = if is_song_mode {
                    build_song_clip_prompt(&title_c, len_sec, &ai_cfg, &extra_c, audio_only)
                } else {
                    build_highlight_prompt(
                        &title_c,
                        len_sec,
                        &ai_cfg,
                        None,
                        &extra_c,
                        is_multi,
                        audio_only,
                    )
                };

                let res = {
                    let _permit = a_sem
                        .acquire()
                        .await
                        .map_err(|_| "AI 并发槽位异常".to_string())?;
                    analyze_with_agy_chunk(
                        &agy_bin_c,
                        &temp_dir_c,
                        &proxy_path,
                        &prompt,
                        &ai_cfg.model,
                        len_sec,
                        is_song_mode,
                        audio_only,
                        &app_c,
                        &bvid_c,
                        &label,
                    )
                    .await
                };

                let _ = fs::remove_file(&proxy_path);
                let ana_now = ana_counter.fetch_add(1, Ordering::Relaxed) + 1;
                let enc_now = enc_counter.load(Ordering::Relaxed);
                emit_pipeline_progress(
                    &app_c,
                    &bvid_c,
                    ai_conc,
                    enc_now,
                    ana_now,
                    total_chunks,
                    is_song_mode,
                    audio_only,
                );

                let mut clips = res?;
                for clip in &mut clips {
                    clip.start_sec += start_sec;
                    clip.end_sec += start_sec;
                    clip.id = format!("{}-a{}", clip.id, idx);
                }
                Ok(clips)
            });
        }

        let mut all_clips: Vec<HighlightClip> = Vec::new();
        let mut last_err: Option<String> = None;
        let mut succeeded_chunks = 0usize;

        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(clips)) => {
                    succeeded_chunks += 1;
                    all_clips.extend(clips);
                }
                Ok(Err(e)) => {
                    last_err = Some(e);
                }
                Err(e) => {
                    last_err = Some(format!("并发任务异常中断: {}", e));
                }
            }
        }

        if succeeded_chunks == 0 {
            Err(last_err.unwrap_or_else(|| "所有分段分析均失败".to_string()))
        } else {
            let final_clips = if is_song_mode {
                merge_and_dedup_song_clips(all_clips)
            } else {
                merge_and_rank_chunk_clips(all_clips, settings.ai.max_clips as usize)
            };
            if final_clips.is_empty() {
                Err(if is_song_mode {
                    "本场录播未识别到完整歌曲".to_string()
                } else {
                    "AI 未返回有效的精彩片段".to_string()
                })
            } else {
                Ok(final_clips)
            }
        }
    } else if settings.ai.provider == "gemini" {
        let base_url = trim_base_url(
            &settings.ai.base_url,
            "https://generativelanguage.googleapis.com",
        );
        let model = if settings.ai.model.trim().is_empty() {
            "gemini-2.5-flash".to_string()
        } else {
            settings.ai.model.trim().to_string()
        };

        let chunks = build_analysis_chunks(duration_sec, MAX_GEMINI_CHUNK_SEC, overlap_sec);
        let total_chunks = chunks.len();
        let is_multi = total_chunks > 1;
        let ffmpeg_sem = Arc::new(Semaphore::new(ffmpeg_conc));
        let ai_sem = Arc::new(Semaphore::new(ai_conc));
        let encoded_done = Arc::new(AtomicUsize::new(0));
        let analyzed_done = Arc::new(AtomicUsize::new(0));

        emit_pipeline_progress(app, &bvid, ai_conc, 0, 0, total_chunks, is_song_mode, audio_only);

        let mut join_set: JoinSet<Result<Vec<HighlightClip>, String>> = JoinSet::new();
        for (idx, (start_sec, len_sec)) in chunks.into_iter().enumerate() {
            let ff_sem = Arc::clone(&ffmpeg_sem);
            let a_sem = Arc::clone(&ai_sem);
            let enc_counter = Arc::clone(&encoded_done);
            let ana_counter = Arc::clone(&analyzed_done);
            let ffmpeg_bin_c = ffmpeg_bin.clone();
            let client_c = client.clone();
            let base_url_c = base_url.clone();
            let api_key_c = settings.ai.api_key.trim().to_string();
            let model_c = model.clone();
            let source_c = source.clone();
            let temp_dir_c = temp_dir.clone();
            let title_c = video_title.clone();
            let ai_cfg = settings.ai.clone();
            let extra_c = extra_hint.clone();
            let app_c = app.clone();
            let bvid_c = bvid.clone();

            join_set.spawn(async move {
                let proxy_path = temp_dir_c.join(if audio_only {
                    format!("proxy_{}.mp3", idx)
                } else {
                    format!("proxy_{}.mp4", idx)
                });
                {
                    let _permit = ff_sem
                        .acquire()
                        .await
                        .map_err(|_| "转码并发槽位异常".to_string())?;
                    if audio_only {
                        create_proxy_audio_chunk(
                            &ffmpeg_bin_c,
                            &source_c,
                            &proxy_path,
                            start_sec,
                            len_sec,
                            is_song_mode,
                        )
                        .await?;
                    } else {
                        create_proxy_chunk(
                            &ffmpeg_bin_c,
                            &source_c,
                            &proxy_path,
                            start_sec,
                            len_sec,
                            is_song_mode,
                        )
                        .await?;
                    }
                }
                let enc_now = enc_counter.fetch_add(1, Ordering::Relaxed) + 1;
                let ana_now = ana_counter.load(Ordering::Relaxed);
                emit_pipeline_progress(
                    &app_c,
                    &bvid_c,
                    ai_conc,
                    enc_now,
                    ana_now,
                    total_chunks,
                    is_song_mode,
                    audio_only,
                );

                let label = if is_multi {
                    format!("（分段 {}/{}）", idx + 1, total_chunks)
                } else {
                    String::new()
                };
                let prompt = if is_song_mode {
                    build_song_clip_prompt(&title_c, len_sec, &ai_cfg, &extra_c, audio_only)
                } else {
                    build_highlight_prompt(
                        &title_c,
                        len_sec,
                        &ai_cfg,
                        None,
                        &extra_c,
                        is_multi,
                        audio_only,
                    )
                };

                let res = {
                    let _permit = a_sem
                        .acquire()
                        .await
                        .map_err(|_| "AI 并发槽位异常".to_string())?;
                    analyze_with_gemini_chunk(
                        &client_c,
                        &base_url_c,
                        &api_key_c,
                        &model_c,
                        &proxy_path,
                        &prompt,
                        len_sec,
                        is_song_mode,
                        audio_only,
                        &app_c,
                        &bvid_c,
                        &label,
                    )
                    .await
                };

                let _ = fs::remove_file(&proxy_path);
                let ana_now = ana_counter.fetch_add(1, Ordering::Relaxed) + 1;
                let enc_now = enc_counter.load(Ordering::Relaxed);
                emit_pipeline_progress(
                    &app_c,
                    &bvid_c,
                    ai_conc,
                    enc_now,
                    ana_now,
                    total_chunks,
                    is_song_mode,
                    audio_only,
                );

                let mut clips = res?;
                for clip in &mut clips {
                    clip.start_sec += start_sec;
                    clip.end_sec += start_sec;
                    clip.id = format!("{}-c{}", clip.id, idx);
                }
                Ok(clips)
            });
        }

        let mut all_clips: Vec<HighlightClip> = Vec::new();
        let mut last_err: Option<String> = None;
        let mut succeeded_chunks = 0usize;

        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(clips)) => {
                    succeeded_chunks += 1;
                    all_clips.extend(clips);
                }
                Ok(Err(e)) => {
                    last_err = Some(e);
                }
                Err(e) => {
                    last_err = Some(format!("并发任务异常中断: {}", e));
                }
            }
        }

        if succeeded_chunks == 0 {
            Err(last_err.unwrap_or_else(|| "所有分段分析均失败".to_string()))
        } else {
            let final_clips = if is_song_mode {
                merge_and_dedup_song_clips(all_clips)
            } else {
                merge_and_rank_chunk_clips(all_clips, settings.ai.max_clips as usize)
            };
            if final_clips.is_empty() {
                Err(if is_song_mode {
                    "本场录播未识别到完整歌曲".to_string()
                } else {
                    "AI 未返回有效的精彩片段".to_string()
                })
            } else {
                Ok(final_clips)
            }
        }
    } else {
        analyze_with_openai_compatible(
            &client,
            &settings.ai,
            &ffmpeg_bin,
            &source,
            &temp_dir,
            &video_title,
            duration_sec.max(60),
            None,
            &extra_hint,
            is_song_mode,
            app,
            &bvid,
        )
        .await
    };

    let _ = fs::remove_dir_all(&temp_dir);

    match &result {
        Ok(clips) => {
            let _ = app.emit(
                "analysis-progress",
                AnalysisProgressEvent {
                    bvid,
                    stage: "done".to_string(),
                    percent: 100.0,
                    message: if is_song_mode {
                        format!("AI 已识别出 {} 首歌曲", clips.len())
                    } else {
                        format!("AI 已挑出 {} 个精彩片段", clips.len())
                    },
                },
            );
        }
        Err(e) => {
            let _ = app.emit(
                "analysis-progress",
                AnalysisProgressEvent {
                    bvid,
                    stage: "error".to_string(),
                    percent: 0.0,
                    message: e.clone(),
                },
            );
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ai_highlights_strips_markdown_and_clamps() {
        let raw = "```json\n[\n  {\"startTime\":\"00:01:10\",\"endTime\":\"00:02:05\",\"summary\":\"开场高能操作\",\"reason\":\"操作流畅\",\"score\":9.5},\n  {\"startTime\":\"00:05:00\",\"endTime\":\"00:05:02\",\"summary\":\"太短应丢弃\",\"reason\":\"\",\"score\":5},\n  {\"startTime\":200,\"endTime\":400,\"summary\":\"结尾超界自动裁剪\",\"reason\":\"反应搞笑\",\"score\":8.1}\n]\n```";
        let clips = parse_ai_highlights_json(raw, 300).unwrap();
        assert_eq!(clips.len(), 2);
        assert_eq!(clips[0].start_sec, 70);
        assert_eq!(clips[0].end_sec, 125);
        assert_eq!(clips[0].summary, "开场高能操作");
        assert_eq!(clips[1].start_sec, 200);
        assert_eq!(clips[1].end_sec, 300);
    }

    #[test]
    fn parse_ai_highlights_handles_object_wrapper() {
        let raw = r#"{"highlights":[{"start":10,"end":45,"title":"精彩反杀","reason":"极限","score":8}]}"#;
        let clips = parse_ai_highlights_json(raw, 600).unwrap();
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].summary, "精彩反杀");
    }

    #[test]
    fn parse_agy_cli_json_output_extracts_response() {
        let stdout = "warning: something\n{\"conversation_id\":\"abc\",\"status\":\"SUCCESS\",\"response\":\"[{\\\"startTime\\\":\\\"00:01:00\\\",\\\"endTime\\\":\\\"00:02:00\\\",\\\"summary\\\":\\\"测试\\\"}]\",\"duration_seconds\":5.2}\n";
        let resp = parse_agy_cli_json_output(stdout).unwrap();
        assert!(resp.contains("00:01:00"));
        assert!(parse_agy_cli_json_output("{\"status\":\"FAILED\",\"error\":\"boom\"}").is_err());
    }

    #[test]
    fn merge_and_rank_chunk_clips_dedupes_and_limits() {
        let make = |id: &str, s: u64, e: u64, score: f32| HighlightClip {
            id: id.to_string(),
            start_sec: s,
            end_sec: e,
            summary: id.to_string(),
            reason: String::new(),
            score,
            selected: true,
            output_path: None,
            exported_at: None,
            clip_kind: "highlight".to_string(),
            lyrics_snippet: None,
            audio_output_path: None,
            uploaded_bvid: None,
            uploaded_at: None,
        };
        let merged = merge_and_rank_chunk_clips(
            vec![
                make("a", 100, 150, 8.0),
                make("a_dup", 110, 160, 9.2),
                make("b", 500, 560, 7.5),
                make("c", 900, 950, 9.8),
            ],
            2,
        );
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].id, "a_dup");
        assert_eq!(merged[1].id, "c");
    }

    #[test]
    fn build_fast_proxy_args_places_discard_and_vn_before_inputs() {
        let args = build_fast_proxy_args(
            Path::new("src.mp4"),
            Path::new("out.mp4"),
            1800,
            1800,
            false,
        );
        let discard_idx = args.iter().position(|a| a == "-discard").unwrap();
        let first_i = args.iter().position(|a| a == "-i").unwrap();
        let vn_idx = args.iter().position(|a| a == "-vn").unwrap();
        let second_i = args.iter().rposition(|a| a == "-i").unwrap();
        assert!(discard_idx < first_i);
        assert!(first_i < vn_idx && vn_idx < second_i);
        assert!(args.iter().any(|a| a == "1:a:0?"));
        assert!(args.iter().any(|a| a == "16000"));
        assert!(args.iter().any(|a| a == "48k"));

        let song_args = build_fast_proxy_args(
            Path::new("src.mp4"),
            Path::new("out.mp4"),
            0,
            1800,
            true,
        );
        assert!(song_args.iter().any(|a| a == "24000"));
        assert!(song_args.iter().any(|a| a == "64k"));
    }

    #[test]
    fn build_analysis_chunks_uses_wide_overlap_for_song_mode() {
        let chunks = build_analysis_chunks(3600, 1800, SONG_CHUNK_OVERLAP_SEC);
        assert!(chunks.len() >= 2);
        assert_eq!(chunks[0], (0, 1800));
        // Step is 1800 - 300 = 1500
        assert_eq!(chunks[1], (1500, 1800));
        assert_eq!(chunks[2], (3000, 600));
        let single = build_analysis_chunks(900, 1800, SONG_CHUNK_OVERLAP_SEC);
        assert_eq!(single, vec![(0, 900)]);
    }

    #[test]
    fn build_song_clip_prompt_includes_lyrics_and_song_rules() {
        let prompt = build_song_clip_prompt("歌杂回放", 1800, &AiConfig::default(), "留意日文歌", true);
        assert!(prompt.contains("歌词"));
        assert!(prompt.contains("纯音轨"));
        assert!(prompt.contains("lyrics"));
        assert!(prompt.contains("《晴天》"));
        assert!(prompt.contains("留意日文歌"));
        assert!(prompt.contains("不要为了少挑而漏掉歌曲"));
    }

    #[test]
    fn build_fast_audio_proxy_args_skips_video_before_input() {
        let hl = build_fast_audio_proxy_args(
            Path::new("src.mp4"),
            Path::new("out.mp3"),
            1800,
            1800,
            false,
        );
        let vn_idx = hl.iter().position(|a| a == "-vn").unwrap();
        let i_idx = hl.iter().position(|a| a == "-i").unwrap();
        assert!(vn_idx < i_idx);
        assert!(hl.iter().any(|a| a == "libmp3lame"));
        assert!(hl.iter().any(|a| a == "16000"));
        assert!(hl.iter().any(|a| a == "40k"));

        let song = build_fast_audio_proxy_args(
            Path::new("src.mp4"),
            Path::new("out.mp3"),
            0,
            1800,
            true,
        );
        assert!(song.iter().any(|a| a == "24000"));
        assert!(song.iter().any(|a| a == "64k"));
    }

    #[test]
    fn build_agy_prompt_specifies_full_audio_window_for_audio_only() {
        let audio_prompt =
            build_agy_chunk_prompt("C:/tmp/proxy_0.mp3", "BODY", 1800, true);
        assert!(audio_prompt.contains("AudioOptions"));
        assert!(audio_prompt.contains("\"EndTime\":1800000"));
        assert!(!audio_prompt.contains("VideoOptions"));

        let video_prompt =
            build_agy_chunk_prompt("C:/tmp/proxy_0.mp4", "BODY", 1800, false);
        assert!(video_prompt.contains("VideoOptions"));
        assert!(!video_prompt.contains("AudioOptions"));
    }

    #[test]
    fn parse_ai_highlights_song_mode_extracts_lyrics_and_filters_short_humming() {
        let raw = r#"[
          {"startTime":"00:01:00","endTime":"00:01:15","summary":"随口哼唱","lyrics":"啦啦啦","reason":"哼唱","score":4},
          {"startTime":"00:02:00","endTime":"00:05:30","summary":"《晴天》周杰伦","lyrics":"故事的小黄花 从出生那年就飘着","reason":"伴奏完整翻唱","score":9.3}
        ]"#;
        let clips = parse_ai_highlights_json_allow_empty(raw, 600, true).unwrap();
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].clip_kind, "song");
        assert_eq!(clips[0].summary, "《晴天》周杰伦");
        assert_eq!(
            clips[0].lyrics_snippet.as_deref(),
            Some("故事的小黄花 从出生那年就飘着")
        );
    }

    #[test]
    fn merge_and_dedup_song_clips_prefers_complete_song_without_truncating() {
        let make_song = |id: &str, s: u64, e: u64, name: &str, score: f32| HighlightClip {
            id: id.to_string(),
            start_sec: s,
            end_sec: e,
            summary: name.to_string(),
            reason: String::new(),
            score,
            selected: true,
            output_path: None,
            exported_at: None,
            clip_kind: "song".to_string(),
            lyrics_snippet: Some("歌词".to_string()),
            audio_output_path: None,
            uploaded_bvid: None,
            uploaded_at: None,
        };
        let mut input = vec![
            make_song("cut_edge", 1700, 1800, "《跨段歌曲》", 9.9),
            make_song("full", 1690, 1940, "《跨段歌曲》", 8.5),
        ];
        for i in 0..10 {
            let base = 2100 + i * 300;
            input.push(make_song(&format!("s{}", i), base, base + 200, &format!("《歌曲{}》", i), 8.0));
        }
        let merged = merge_and_dedup_song_clips(input);
        assert_eq!(merged.len(), 11);
        assert_eq!(merged[0].id, "full");
        assert_eq!(merged[1].id, "s0");
        assert_eq!(merged[10].id, "s9");
    }
}
