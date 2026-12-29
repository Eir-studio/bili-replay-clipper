# B站录播智剪（bili-replay-clipper）

基于 **Tauri v2 + Rust + React 19 + TypeScript + Tailwind CSS v4** 构建的 Windows 桌面端工具，用于自动抓取并下载 B站主播录播，交由 AI 直接观看挑选精彩片段，并保持原画面无损切出（以简短概括命名）。

## 功能亮点

- **一键安装 & GitHub 自动更新**：
  - 提供标准 Windows 中文安装包（`bili-replay-clipper_<version>_x64-setup.exe`，免管理员权限安装，自动创建桌面/开始菜单快捷方式）。
  - 启动时后台静默检测 GitHub Releases 新版本（也可通过顶部 **「帮助 → 检查软件更新…」** 手动检查），支持弹窗查看更新日志、验签下载并一键重启升级。
- **零命令行门槛（依赖一键自动配置）**：
  - 若电脑未安装 `yt-dlp` / `ffmpeg` / `ffprobe`，在软件内点击 **「一键自动下载缺失依赖」** 即可自动配置到本机应用目录，无需手动折腾环境变量。
- **B站二维码扫码登录**：内置官方 Passport 二维码生成与状态轮询，登录态仅保存在本机应用目录，并自动导出 Netscape `cookies.txt` 供下载器与投稿拉取使用。
- **UP主 / 「系列 · 直播回放」智能抓取**：
  - 支持输入纯 UID、空间链接，或直接粘贴 `space.bilibili.com/<uid>/lists/<id>?type=series|season` 链接。
  - 自动发现 UP主名下的 **「直播回放」** 系列，支持来源/合集切换、关键词过滤与分页加载更多，也支持粘贴单个 BV 号导入。
- **高速录播下载与多 P 自动无损合并**：
  - 实时显示下载百分比、网速与剩余时间，支持取消任务。
  - 多 P 超长录播下载完成后自动通过 `ffmpeg -f concat -c copy` 无损拼成单个 `<BV号>_完整合集.mp4`。
  - 完整适配 Windows 中文用户名与中文视频标题路径（UTF-16 安全 `PATH` 解析 + `PYTHONUTF8=1`）。
- **AI 直接看片挑精彩片段（支持 3 种方式）**：
  - **Google Gemini 原生视频直传 API**：默认推荐（未安装反重力 CLI 的电脑自动默认此模式），支持官方或兼容中转站。
  - **OpenAI 兼容多模态接口**：适配 GPT-4o / Qwen-VL 等（自动均匀抽帧）。
  - **Antigravity（反重力 CLI，免 API Key）**：本机已安装并登录 `agy.exe` 时自动切换此模式，无需额外填写 API Key。
- **AI 极速「仅读音轨」分析模式（v1.2.1 新增，默认开启）**：
  - 本地依然下载完整原片视频（切片输出保持完整高清画面），但送给 AI 评判时默认仅用 `ffmpeg -vn` 秒提轻量单声道 MP3 音轨（跳过 AV1/HEVC 视频解码与视觉传输，提速 3~5 倍）。
  - 歌切、杂谈、吐槽、情绪高能场景准确率几乎无损；遇到沉默操作局或强依赖画面字幕时，可在切片页或设置中一键切回 **「音视频同看」**。
- **AV1/HEVC 极速跳帧压缩与多段流水线并发**：
  - 双输入解封装层跳帧（`-discard nokey`）+ 音频直提（`-vn`），30 分钟 1080p60 AV1 录播仅需数十秒即可压制完成。
  - 多段自动流水线并发压制与并发看片（默认 4 路，可在设置调节）。
- **原画面无损切片 + 简短概括命名**：
  - 视频画面完全保持原片不动，**不加字幕、标题文字或特效**。
  - 默认 `ffmpeg -c copy` 极速无损剪切（可选精准帧重编码），自动以 `01_<简短概括>.mp4` 命名并防止重名覆盖。
- **直播歌切模式（v1.2.0 新增）**：
  - AI 结合音轨（人声/歌词/伴奏）与画面歌单字幕识别每一首完整演唱歌曲，采用 **5 分钟宽重叠分段**防止歌曲跨段被拦腰截断，且**不限条数**完整保留整场歌单。
  - 展示识别到的代表性歌词便于人工核对歌名，支持一键 **复制 B站时间轴歌单** 与可选同步导出 **320k MP3 纯音频**。
- **主动上传到 B站（v1.2.0 新增）**：
  - 参考开源项目 [`biliup/biliup`](https://github.com/biliup/biliup) 的 Rust UPOS 分片上传与 Web 投稿协议，直接复用本软件已有的扫码登录 Cookie，无需二次登录。
  - 支持自动测速选线、封面截帧预览与上传、单条切片或 **多P合集一键投稿**（自动填充转载出处与分P歌单）。
- **视频与独立音轨下载 / 提取（v1.2.0 新增）**：
  - 新增独立工作台 **「③ 视频与音轨下载」**，支持粘贴 B站 BV/链接或任意 `yt-dlp` 支持的视频链接，按需下载 **完整视频 (MP4) / 仅纯音轨 (M4A·MP3·FLAC·WAV) / 视频+独立音轨双文件 / 仅无声视频轨**。
  - 支持对已下载录播或任意本地视频一键提取高质量音轨；仅在 B站域名链接携带登录 Cookie，保护账号安全。

## 安装与快速使用

1. 前往 [Releases](https://github.com/Eir-studio/bili-replay-clipper/releases/latest) 下载 **`bili-replay-clipper_1.2.1_x64-setup.exe`**（推荐安装包）或便携版 `.zip`。
2. 双击安装并打开软件。
3. 如顶部提示缺少 `yt-dlp` / `ffmpeg`，点击 **「一键自动下载缺失依赖」** 等待自动完成（仅首次需要）。
4. 在左侧栏点击 **「扫码登录 B站账号」**，用哔哩哔哩 App 扫码登录。
5. 在 **「④ AI与下载设置」** 填写你的 AI API Key（或使用本机已登录的反重力 CLI）。
6. 添加 UP主 UID 或直播回放系列链接，点击 **「下载录播」** 或 **「一键下载并AI切片」**，完成后在 **「② 精彩切片」** 预览、切换「精彩切片 / 直播歌切」模式、一键导出或直接投稿到 B站。
7. 如需单独下载视频或提取音轨，切换到 **「③ 视频与音轨下载」** 即可。

> **隐私说明**：B站 Cookie、本地剪辑库配置、自动安装的依赖与下载的录播均保存在你自己的电脑上（`%LOCALAPPDATA%\bili-replay-clipper` 与 `Videos\B站录播智剪`），不会上传到任何第三方服务器。

## 本地开发与发版

```powershell
# 安装前端依赖
npm install

# 前端开发预览 (http://localhost:1433)
npm run dev

# 前端类型检查与构建（同时推送热更新）
npm run build

# 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 仅编译本地 release .exe 并启动
npm run app:update

# 一键打包签名 NSIS 安装包 + 生成 latest.json 并发布到 GitHub Releases
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release-github.ps1 -Publish -Notes "更新说明"
```

## 致谢

- B站 UPOS 分片上传与 Web 投稿协议设计参考自开源项目 [biliup/biliup](https://github.com/biliup/biliup)。

## License

MIT
