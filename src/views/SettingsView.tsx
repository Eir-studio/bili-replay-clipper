import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Loader2,
  RefreshCw,
  Sparkles,
  XCircle,
} from "lucide-react";
import {
  detectLocalTools,
  installMissingTools,
  isTauriRuntime,
  subscribeToolsInstallProgress,
  testAiConnection,
} from "../io/tauriApi.ts";
import { useAppStore } from "../store/useAppStore.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";
import type {
  AiInputMode,
  AnalysisMode,
  BiliUploadLine,
  ToolInstallProgressEvent,
} from "../types/app.ts";

export function SettingsView() {
  const settings = useAppStore((s) => s.settings);
  const tools = useAppStore((s) => s.tools);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const updateAiSettings = useAppStore((s) => s.updateAiSettings);
  const setTools = useAppStore((s) => s.setTools);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [showKey, setShowKey] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [probingTools, setProbingTools] = useState(false);
  const [installingTools, setInstallingTools] = useState(false);
  const [installProg, setInstallProg] = useState<ToolInstallProgressEvent | null>(
    null,
  );

  useEffect(() => {
    let unsub: (() => void) | null = null;
    subscribeToolsInstallProgress((ev) => setInstallProg(ev)).then((fn) => {
      unsub = fn;
    });
    return () => {
      if (unsub) unsub();
    };
  }, []);

  const hasMissingCoreTools = tools.some(
    (t) =>
      (t.name === "yt-dlp" || t.name === "ffmpeg" || t.name === "ffprobe") &&
      !t.found,
  );

  const handleInstallMissingTools = async () => {
    setInstallingTools(true);
    setInstallProg({
      tool: "init",
      stage: "downloading",
      percent: 0,
      message: "正在准备下载缺失的依赖组件…",
    });
    try {
      const updated = await installMissingTools(settings);
      setTools(updated);
      showToast("依赖组件已全部配置完成！", "success");
    } catch (err) {
      showToast(`自动配置失败：${String(err)}`, "error");
    } finally {
      setInstallingTools(false);
    }
  };

  const pickDirectory = async (key: "downloadDir" | "clipsDir") => {
    if (!isTauriRuntime()) {
      showToast("浏览器预览模式暂不支持系统文件夹选择", "info");
      return;
    }
    const chosen = await openDialog({ directory: true, multiple: false });
    if (typeof chosen === "string" && chosen) {
      updateSettings({ [key]: chosen });
    }
  };

  const handleTestAi = async () => {
    setTestingAi(true);
    try {
      const msg = await testAiConnection(settings.ai, settings.agyPath);
      showToast(msg, "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setTestingAi(false);
    }
  };

  const handleProbeTools = async () => {
    setProbingTools(true);
    try {
      const res = await detectLocalTools(settings);
      setTools(res);
      showToast("环境工具检测完成", "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setProbingTools(false);
    }
  };

  return (
    <div
      className="h-full w-full overflow-y-auto p-5"
      style={{ backgroundColor: "var(--bg-stage)" }}
    >
      <div className="mx-auto max-w-3xl space-y-4">
        {/* AI Config Card */}
        <section
          className="rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-panel)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2
                className="text-[14.5px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                AI 模型配置（直接挑精彩片段与简短概括）
              </h2>
              <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                默认仅提取轻量 MP3 音轨交给 AI 评判（提速 3~5 倍），也可随时切换为音视频同看
              </p>
            </div>
            <button
              type="button"
              disabled={testingAi}
              onClick={() => void handleTestAi()}
              className="wb-btn wb-btn-soft h-8 shrink-0 px-3"
            >
              {testingAi ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>测试连接</span>
            </button>
          </div>

          {/* Quick presets */}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              快捷填充：
            </span>
            <button
              type="button"
              onClick={() =>
                updateAiSettings({
                  provider: "antigravity_cli",
                  baseUrl: "",
                  model: "gemini-helium-medium",
                })
              }
              className="wb-btn wb-btn-soft h-7 text-[11.5px]"
            >
              反重力 CLI（免 API Key，推荐）
            </button>
            <button
              type="button"
              onClick={() =>
                updateAiSettings({
                  provider: "gemini",
                  baseUrl: "https://generativelanguage.googleapis.com",
                  model: "gemini-2.5-flash",
                })
              }
              className="wb-btn h-7 text-[11.5px]"
            >
              Google Gemini API
            </button>
            <button
              type="button"
              onClick={() =>
                updateAiSettings({
                  provider: "openai_compatible",
                  baseUrl: "https://api.openai.com/v1",
                  model: "gpt-4o-mini",
                })
              }
              className="wb-btn h-7 text-[11.5px]"
            >
              OpenAI GPT-4o
            </button>
            <button
              type="button"
              onClick={() =>
                updateAiSettings({
                  provider: "openai_compatible",
                  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
                  model: "qwen-vl-max",
                })
              }
              className="wb-btn h-7 text-[11.5px]"
            >
              通义 Qwen-VL
            </button>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                接口类型
              </label>
              <select
                className="wb-select h-8 w-full"
                value={settings.ai.provider}
                onChange={(e) => {
                  const next = e.target.value as
                    | "antigravity_cli"
                    | "gemini"
                    | "openai_compatible";
                  if (next === "antigravity_cli") {
                    updateAiSettings({
                      provider: next,
                      baseUrl: "",
                      model: "gemini-helium-medium",
                    });
                  } else if (next === "gemini") {
                    updateAiSettings({
                      provider: next,
                      baseUrl: "https://generativelanguage.googleapis.com",
                      model: "gemini-2.5-flash",
                    });
                  } else {
                    updateAiSettings({
                      provider: next,
                      baseUrl: "https://api.openai.com/v1",
                      model: "gpt-4o-mini",
                    });
                  }
                }}
              >
                <option value="antigravity_cli">
                  Antigravity（反重力 CLI · 免 API Key 直接看片）
                </option>
                <option value="gemini">Gemini 原生视频直传（需 API Key）</option>
                <option value="openai_compatible">
                  OpenAI 兼容多模态（抽帧+弹幕）
                </option>
              </select>
            </div>

            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                模型名称
              </label>
              {settings.ai.provider === "antigravity_cli" ? (
                <select
                  className="wb-select h-8 w-full"
                  value={settings.ai.model}
                  onChange={(e) => updateAiSettings({ model: e.target.value })}
                >
                  <option value="gemini-helium-medium">
                    Gemini Helium (Medium) · 推荐高速
                  </option>
                  <option value="gemini-4-neon-medium">
                    Gemini Neon (Medium) · 均衡
                  </option>
                  <option value="gemini-4-neon-high">
                    Gemini Neon (High) · 强推理
                  </option>
                  <option value="gemini-4-hydrogen-medium">
                    Gemini Hydrogen (Medium)
                  </option>
                  <option value="">跟随 CLI 默认模型</option>
                </select>
              ) : (
                <input
                  className="wb-input h-8"
                  value={settings.ai.model}
                  onChange={(e) => updateAiSettings({ model: e.target.value })}
                  placeholder="例如 gemini-2.5-flash"
                />
              )}
            </div>

            {settings.ai.provider === "antigravity_cli" ? (
              <div className="space-y-2.5 sm:col-span-2">
                <div
                  className="rounded-lg border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: "var(--success-soft)",
                    borderColor: "rgba(5, 150, 105, 0.25)",
                    color: "var(--success)",
                  }}
                >
                  已启用本机反重力 CLI 模式：直接复用你已登录的 Antigravity 账号与额度，无需填写 API Key。软件会自动把录播压成轻量视频（每段 ≤ 30 分钟），交由反重力直接观看并返回精彩片段 JSON。
                </div>
                <div>
                  <label
                    className="mb-1 block text-[12px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    agy.exe 自定义路径（可选，留空自动探测）
                  </label>
                  <input
                    className="wb-input h-8 font-mono text-[12px]"
                    value={settings.agyPath}
                    onChange={(e) =>
                      updateSettings({ agyPath: e.target.value })
                    }
                    placeholder="默认自动探测 %LOCALAPPDATA%\agy\bin\agy.exe"
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="sm:col-span-2">
                  <label
                    className="mb-1 block text-[12px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Base URL（中转站可改这里）
                  </label>
                  <input
                    className="wb-input h-8 font-mono text-[12px]"
                    value={settings.ai.baseUrl}
                    onChange={(e) =>
                      updateAiSettings({ baseUrl: e.target.value })
                    }
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    className="mb-1 block text-[12px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    API Key
                  </label>
                  <div className="relative">
                    <input
                      type={showKey ? "text" : "password"}
                      className="wb-input h-8 pr-9 font-mono text-[12px]"
                      value={settings.ai.apiKey}
                      onChange={(e) =>
                        updateAiSettings({ apiKey: e.target.value })
                      }
                      placeholder="粘贴你的 API Key"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="wb-btn-ghost absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded"
                    >
                      {showKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </>
            )}

            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                每场挑选片段数（最少 / 最多）
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={20}
                  className="wb-input h-8"
                  value={settings.ai.minClips}
                  onChange={(e) =>
                    updateAiSettings({
                      minClips: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                />
                <span style={{ color: "var(--text-muted)" }}>~</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  className="wb-input h-8"
                  value={settings.ai.maxClips}
                  onChange={(e) =>
                    updateAiSettings({
                      maxClips: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                />
              </div>
            </div>

            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                单段时长范围（秒）
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={5}
                  max={600}
                  className="wb-input h-8"
                  value={settings.ai.minDurationSec}
                  onChange={(e) =>
                    updateAiSettings({
                      minDurationSec: Math.max(5, Number(e.target.value) || 20),
                    })
                  }
                />
                <span style={{ color: "var(--text-muted)" }}>~</span>
                <input
                  type="number"
                  min={10}
                  max={900}
                  className="wb-input h-8"
                  value={settings.ai.maxDurationSec}
                  onChange={(e) =>
                    updateAiSettings({
                      maxDurationSec: Math.max(10, Number(e.target.value) || 150),
                    })
                  }
                />
              </div>
            </div>

            <div className="grid gap-3.5 sm:col-span-2 sm:grid-cols-2">
              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  AI 分析读取方式
                </label>
                <select
                  className="wb-select h-8 w-full"
                  value={settings.aiInputMode || "audio_only"}
                  onChange={(e) =>
                    updateSettings({
                      aiInputMode: e.target.value as AiInputMode,
                    })
                  }
                >
                  <option value="audio_only">
                    仅读音轨（极速，默认，提速 3~5 倍）
                  </option>
                  <option value="video_audio">
                    音视频同看（含画面，适合沉默操作局/看字幕）
                  </option>
                </select>
              </div>

              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  长视频分段并发数（跳过弹幕）
                </label>
                <select
                  className="wb-select h-8 w-full"
                  value={settings.aiConcurrency}
                  onChange={(e) =>
                    updateSettings({
                      aiConcurrency: Math.max(1, Math.min(8, Number(e.target.value) || 4)),
                    })
                  }
                >
                  <option value={2}>2 路（低负载）</option>
                  <option value={3}>3 路（稳定）</option>
                  <option value={4}>4 路（推荐）</option>
                  <option value={6}>6 路（极速，CPU 占用较高）</option>
                </select>
              </div>
            </div>

            <div className="sm:col-span-2">
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                全局选片偏好 Prompt（可选）
              </label>
              <textarea
                rows={2}
                className="wb-textarea"
                value={settings.ai.customPrompt}
                onChange={(e) =>
                  updateAiSettings({ customPrompt: e.target.value })
                }
                placeholder="例如：优先选游戏高光、爆笑失误和弹幕沸腾瞬间，概括语气简洁客观。"
              />
            </div>
          </div>
        </section>

        {/* Download & Clipping Settings */}
        <section
          className="rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-panel)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <h2
            className="mb-4 text-[14.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            下载与切片设置
          </h2>

          <div className="space-y-3.5">
            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                录播原片下载目录
              </label>
              <div className="flex items-center gap-2">
                <input
                  className="wb-input h-8 font-mono text-[12px]"
                  value={settings.downloadDir}
                  onChange={(e) =>
                    updateSettings({ downloadDir: e.target.value })
                  }
                />
                <button
                  type="button"
                  onClick={() => void pickDirectory("downloadDir")}
                  className="wb-btn h-8 shrink-0 px-3"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>浏览</span>
                </button>
              </div>
            </div>

            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                精彩切片输出目录
              </label>
              <div className="flex items-center gap-2">
                <input
                  className="wb-input h-8 font-mono text-[12px]"
                  value={settings.clipsDir}
                  onChange={(e) => updateSettings({ clipsDir: e.target.value })}
                />
                <button
                  type="button"
                  onClick={() => void pickDirectory("clipsDir")}
                  className="wb-btn h-8 shrink-0 px-3"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>浏览</span>
                </button>
              </div>
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  下载画质偏好
                </label>
                <select
                  className="wb-select h-8 w-full"
                  value={settings.quality}
                  onChange={(e) =>
                    updateSettings({
                      quality: e.target.value as "1080p" | "720p" | "best",
                    })
                  }
                >
                  <option value="1080p">1080P（推荐，体积适中）</option>
                  <option value="720p">720P（下载更快、更省空间）</option>
                  <option value="best">最高画质（需登录或大会员）</option>
                </select>
              </div>

              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  切片导出模式（均不加画面文字/特效）
                </label>
                <select
                  className="wb-select h-8 w-full"
                  value={settings.clipMode}
                  onChange={(e) =>
                    updateSettings({
                      clipMode: e.target.value as "copy" | "reencode",
                    })
                  }
                >
                  <option value="copy">极速无损剪切（-c copy，推荐）</option>
                  <option value="reencode">精准帧重编码（边界更精确）</option>
                </select>
              </div>
              <div>
                <label
                  className="mb-1 block text-[12px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  默认 AI 分析模式
                </label>
                <select
                  className="wb-select h-8 w-full"
                  value={settings.defaultAnalysisMode || "highlights"}
                  onChange={(e) =>
                    updateSettings({
                      defaultAnalysisMode: e.target.value as AnalysisMode,
                    })
                  }
                >
                  <option value="highlights">精彩切片（按高光与评分精选）</option>
                  <option value="song_clips">直播歌切（识曲/歌词，5 分钟防跨段截断）</option>
                </select>
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-[12.5px]">
              <input
                type="checkbox"
                checked={Boolean(settings.exportSongMp3)}
                onChange={(e) =>
                  updateSettings({ exportSongMp3: e.target.checked })
                }
                className="h-4 w-4 accent-violet-600"
              />
              <span style={{ color: "var(--text-primary)" }}>
                导出直播歌切时，同时生成 320k MP3 纯音频文件
              </span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px]">
              <input
                type="checkbox"
                checked={settings.autoAnalyzeAndClip}
                onChange={(e) =>
                  updateSettings({ autoAnalyzeAndClip: e.target.checked })
                }
                className="h-4 w-4 accent-blue-600"
              />
              <span style={{ color: "var(--text-primary)" }}>
                每次下载录播完成后，自动交由 AI 分析并导出切片
              </span>
            </label>
          </div>
        </section>

        {/* Bilibili Uploader Defaults */}
        <section
          className="rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-panel)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <h2
            className="mb-3.5 text-[14.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            B站投稿默认设置
          </h2>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                默认稿件类型
              </label>
              <select
                className="wb-select h-8 w-full"
                value={settings.biliDefaultCopyright ?? 2}
                onChange={(e) =>
                  updateSettings({
                    biliDefaultCopyright: Number(e.target.value) === 1 ? 1 : 2,
                  })
                }
              >
                <option value={2}>转载（推荐切片/歌切，自动填原录播链接）</option>
                <option value={1}>自制</option>
              </select>
            </div>

            <div>
              <label
                className="mb-1 block text-[12px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                默认 UPOS 上传线路
              </label>
              <select
                className="wb-select h-8 w-full"
                value={settings.biliUploadLine || "auto"}
                onChange={(e) =>
                  updateSettings({
                    biliUploadLine: e.target.value as BiliUploadLine,
                  })
                }
              >
                <option value="auto">自动测速选择最快线路（推荐）</option>
                <option value="bldsa">bldsa（B站自建）</option>
                <option value="bda2">bda2（百度云）</option>
                <option value="tx">tx（腾讯云）</option>
                <option value="alia">alia（阿里云海外）</option>
              </select>
            </div>
          </div>
        </section>

        {/* Local Tools Status */}
        <section
          className="rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-panel)",
            borderColor: "var(--border-subtle)",
            boxShadow: "var(--shadow-sm)",
          }}
        >
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <h2
              className="text-[14.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              本地工具环境自检
            </h2>
            <div className="flex items-center gap-2">
              {hasMissingCoreTools && (
                <button
                  type="button"
                  disabled={installingTools}
                  onClick={() => void handleInstallMissingTools()}
                  className="wb-btn wb-btn-primary h-7 px-3 text-[11.5px]"
                >
                  {installingTools ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  <span>
                    {installingTools ? "正在下载配置…" : "一键自动下载缺失依赖"}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={probingTools || installingTools}
                onClick={() => void handleProbeTools()}
                className="wb-btn h-7 px-2.5 text-[11.5px]"
              >
                <RefreshCw
                  className={`h-3 w-3 ${probingTools ? "animate-spin" : ""}`}
                />
                <span>重新检测</span>
              </button>
            </div>
          </div>

          {installingTools && installProg && (
            <div className="mb-3 space-y-1 rounded-lg border px-3 py-2" style={{ backgroundColor: "var(--accent-soft)", borderColor: "var(--accent-border)" }}>
              <div className="flex items-center justify-between text-[11.5px]" style={{ color: "var(--accent-text-active)" }}>
                <span>{installProg.message}</span>
                <span>{installProg.percent.toFixed(0)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: "var(--bg-panel)" }}>
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${Math.max(4, installProg.percent)}%`,
                    backgroundColor: "var(--accent)",
                  }}
                />
              </div>
            </div>
          )}

          <div className="space-y-2">
            {(tools.length > 0
              ? tools
              : [
                  { name: "agy", found: false, path: null, version: null },
                  { name: "yt-dlp", found: false, path: null, version: null },
                  { name: "ffmpeg", found: false, path: null, version: null },
                  { name: "ffprobe", found: false, path: null, version: null },
                ]
            ).map((tool) => (
              <div
                key={tool.name}
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-panel-subtle)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {tool.found ? (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0"
                      style={{ color: "var(--success)" }}
                    />
                  ) : (
                    <XCircle
                      className="h-4 w-4 shrink-0"
                      style={{ color: "var(--danger)" }}
                    />
                  )}
                  <span
                    className="w-16 shrink-0 font-mono font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {tool.name}
                  </span>
                  <span
                    className="truncate font-mono text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                    title={tool.path ?? ""}
                  >
                    {tool.found ? tool.path : "未检测到，请安装并加入 PATH"}
                  </span>
                </div>
                {tool.version && (
                  <span
                    className="hidden shrink-0 text-[11px] sm:inline"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {tool.version.slice(0, 28)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
