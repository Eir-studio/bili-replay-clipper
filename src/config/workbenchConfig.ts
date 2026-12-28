export type WorkbenchViewDef = {
  id: string;
  label: string;
  shortcut?: string;
  description?: string;
};

export type HomePresetDef = {
  id: string;
  name: string;
  subtitle: string;
  targetView: string;
  dots: string[];
};

export const APP_META = {
  name: "B站录播智剪",
  subtitle: "B站录播下载与 AI 精彩切片工作台",
  defaultProjectName: "我的录播剪辑库",
  storagePrefix: "bili-replay-clipper",
  fileExtension: "json",
};

export const WORKBENCH_VIEWS: WorkbenchViewDef[] = [
  {
    id: "accounts",
    label: "① 账号与录播",
    shortcut: "1",
    description: "扫码登录 B站、添加 UP主 / 录播组并下载录播原片",
  },
  {
    id: "clips",
    label: "② 精彩切片",
    shortcut: "2",
    description: "直接交由 AI 挑选精彩片段，按简短概括命名无损切出",
  },
  {
    id: "settings",
    label: "③ AI与下载设置",
    shortcut: "3",
    description: "配置 AI 模型、下载与切片输出目录及本地工具环境",
  },
];

export const HOME_PRESETS: HomePresetDef[] = [
  {
    id: "preset-accounts",
    name: "扫码登录并添加 UP主",
    subtitle: "管理关注账号 · 一键拉取录播投稿",
    targetView: "accounts",
    dots: ["#2563eb", "#0ea5e9", "#64748b"],
  },
  {
    id: "preset-clips",
    name: "查看录播与精彩切片",
    subtitle: "AI 挑片段 · 原画面无损剪辑命名",
    targetView: "clips",
    dots: ["#7c3aed", "#2563eb", "#059669"],
  },
  {
    id: "preset-settings",
    name: "配置 AI 模型参数",
    subtitle: "Gemini 视频直传 · OpenAI 兼容多模态",
    targetView: "settings",
    dots: ["#059669", "#0284c7", "#d97706"],
  },
];
