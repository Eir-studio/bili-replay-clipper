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
    description: "AI 精彩切片 / 直播歌切、歌单与 MP3 导出、一键投稿 B站",
  },
  {
    id: "media_download",
    label: "③ 视频与音轨下载",
    shortcut: "3",
    description: "按链接下载完整视频、纯音轨或分离双文件，支持本地视频提取音轨",
  },
  {
    id: "settings",
    label: "④ AI与下载设置",
    shortcut: "4",
    description: "配置 AI 模型、歌切/投稿默认参数、输出目录与本地工具环境",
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
    name: "精彩切片 / 直播歌切",
    subtitle: "AI 识曲切歌 · 歌单导出 · 投稿 B站",
    targetView: "clips",
    dots: ["#7c3aed", "#2563eb", "#059669"],
  },
  {
    id: "preset-media",
    name: "视频与独立音轨下载",
    subtitle: "MP4 视频 / M4A·MP3·FLAC·WAV 音轨提取",
    targetView: "media_download",
    dots: ["#059669", "#0284c7", "#d97706"],
  },
];
