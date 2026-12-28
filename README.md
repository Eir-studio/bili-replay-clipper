# B站录播智剪（bili-replay-clipper）

基于 **Tauri v2 + Rust + React 19 + TypeScript + Tailwind CSS v4** 构建的 Windows 桌面端工具，用于自动抓取并下载 B站主播录播，交由 AI 直接观看挑选精彩片段，并保持原画面无损切出（以简短概括命名）。

## 功能亮点

- **B站二维码扫码登录**：内置官方 Passport 二维码生成与状态轮询，登录态仅保存在本机应用目录，并自动导出 Netscape `cookies.txt` 供下载器与投稿拉取使用。
- **UP主 / 「系列 · 直播回放」智能抓取**：
  - 支持输入纯 UID、空间链接，或直接粘贴 `space.bilibili.com/<uid>/lists/<id>?type=series|season` 链接。
  - 自动发现 UP主名下的 **「直播回放」** 系列，支持来源/合集切换、关键词过滤与分页加载更多，也支持粘贴单个 BV 号导入。
- **高速录播下载与多 P 自动无损合并**：
  - 调用本地 `yt-dlp` + `ffmpeg`，实时显示下载百分比、网速与剩余时间，支持取消任务。
  - 多 P 超长录播下载完成后自动通过 `ffmpeg -f concat -c copy` 无损拼成单个 `<BV号>_完整合集.mp4`。
  - 完整适配 Windows 中文用户名与中文视频标题路径（UTF-16 安全 `PATH` 解析 + `PYTHONUTF8=1`）。
- **AI 直接看片挑精彩片段（支持 3 种方式）**：
  - **Antigravity（反重力 CLI，推荐免 API Key）**：直接复用本机已登录的 `agy.exe`，无需额外填写 API Key。
  - **Google Gemini 原生视频直传 API**：支持官方或兼容中转站 Base URL。
  - **OpenAI 兼容多模态接口**：适配 GPT-4o / Qwen-VL 等（自动均匀抽帧）。
- **AV1/HEVC 极速跳帧压缩与多段流水线并发**：
  - 使用双输入解封装层跳帧（`-discard nokey`）+ 音频直提（`-vn`），30 分钟 1080p60 AV1 录播仅需数十秒即可压制完成。
  - 多段自动流水线并发压制与并发看片（默认 4 路，可在设置调节）。
- **原画面无损切片 + 简短概括命名**：
  - 视频画面完全保持原片不动，**不加字幕、标题文字或特效**。
  - 默认 `ffmpeg -c copy` 极速无损剪切（可选精准帧重编码），自动以 `01_<简短概括>.mp4` 命名并防止重名覆盖。
  - 内置本地视频播放器，点击任意片段即可跳转到对应时间点预览核对，支持直接编辑概括与起止时间。

## 环境依赖

运行前请确保本机已安装并加入 `PATH`：

- [`yt-dlp`](https://github.com/yt-dlp/yt-dlp)（录播下载）
- `ffmpeg` & `ffprobe`（音视频合并、轻量代理压缩与无损切片）
- **可选（免 API Key 模式）**：[Antigravity CLI (`agy`)](https://antigravity.google)（安装后运行一次 `agy` 登录即可）

软件内置 **「③ AI与下载设置 → 本地工具环境自检」**，可一键查看各工具状态与路径。

## 快速使用

1. 下载 [Releases](../../releases) 中的便携压缩包 `bili-replay-clipper-v1.0.0-windows-x64.zip`，解压后双击 `bili-replay-clipper.exe` 运行。
2. 在左侧栏点击 **「扫码登录 B站账号」**，用哔哩哔哩 App 扫码登录。
3. 在左侧输入 UP主 UID 或直播回放系列链接并添加（或右上角直接粘贴单个 BV 号导入）。
4. 在 **「③ AI与下载设置」** 确认 AI 模式（本机已装 `agy` 会自动默认反重力免 Key 模式，无需填写 API Key）。
5. 点击 **「下载录播」** 或 **「一键下载并AI切片」**，完成后在 **「② 精彩切片」** 预览微调并一键导出。

> **隐私说明**：B站 Cookie、本地剪辑库配置与下载的录播均保存在你自己的电脑上（`%LOCALAPPDATA%\bili-replay-clipper` 与 `Videos\B站录播智剪`），不会上传到任何第三方服务器。

## 本地开发与打包

```powershell
# 安装前端依赖
npm install

# 前端开发预览 (http://localhost:1433)
npm run dev

# 运行前端类型检查与构建（同时推送热更新）
npm run build

# 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 编译 Windows release 可执行文件
npm run app:build
```

## License

MIT
