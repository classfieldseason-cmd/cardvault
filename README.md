# 影匣 CardVault

> **像手机自动备份到 NAS 一样轻松管理相机 SD 卡。**  
> 跨平台（**macOS / Windows / Android**）相机 SD 卡自动识别、多协议高速转存与智能整理工具。

[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Android-e89b3c)](#多平台支持)
[![Stack](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust%20%2B%20React-1f2937)](#技术架构)
[![License](https://img.shields.io/badge/License-MIT-2dd4a0)](LICENSE)

---

## 核心特性

### 1. 插卡自动识别与自动转存
- **品牌级相机卡识别**：自动扫描并识别 `DCIM/`、`PRIVATE/M4ROOT/CLIP`、`PRIVATE/AVCHD`、`Camera01` 等标准相机目录结构，精准识别 **Sony α / XAVC、Canon EOS、Nikon Z、Fujifilm X/GFX、DJI、GoPro、Leica、Ricoh GR、Panasonic Lumix、OM System、Insta360**。
- **插卡即弹窗自动同步**：后台监听新插入的 SD/CFexpress 读卡器（或安卓 USB-C OTG 读卡器），自动弹出多目标选择窗口（支持多选），**10 秒倒计时自动启动增量备份**；支持 **安全推出 SD 卡**；完成后自动展示 **成功与完成结算页面**，汇总文件数、平均速率、耗时并支持一键打开目标文件夹后返回首页。
- **移动硬盘优先目标模式**：可将外置移动 SSD / 机械硬盘设为「移动存储目标」——系统自动记住该设备，下次插入时直接显示为在线存储目标而**不会触发 SD 卡同步弹窗**；插入相机 SD 卡时自动按优先级默认选中已接入的移动硬盘，未接入移动硬盘时自动回退到上次使用的 NAS；随时可在「存储目标」页一键「取消目标（恢复为源设备）」。
- **高吞吐并发传输引擎**：SMB2/3 长连接会话复用 + 已建目录缓存 + 关闭冗余 LZ4 压缩 + `WriteBehind::Fixed(16)` 流水线写入 + 1 MiB 异步预读双缓冲 + 多文件并发上传，充分榨干 Wi-Fi 6 / 千兆局域网与高速读卡器带宽。
- **真正增量去重**：采用 `文件大小 + 首尾 64KB 快速指纹` 的本地同步账本（Ledger）+ 远端文件存在性比对，同一张卡多次拍摄插入时自动跳过已备份文件，只转存新照片与新视频。
- **零门槛内置演练**：无需立即插卡，点击「一键生成模拟 Sony SD 卡」即可体验扫描、EXIF/日期归档、进度监控、增量跳过与一键打开目标文件夹全流程。

### 2. 多存储方式 & 多目标同时备份
基于纯 Rust 实现的统一异步存储抽象层（零 C/OpenSSL 依赖，macOS / Windows / Android 全端通用）：

| 存储方式 | 支持范围与特性 |
| --- | --- |
| **NAS SMB2/SMB3** | 内置 **飞牛 fnOS、群晖 Synology、威联通 QNAP、绿联/极空间、通用 SMB** 预设；纯 Rust 流水线 SMB2/3 直连，支持加密签名与可用空间检测 |
| **第三方网盘挂载** | 专为 **CloudDrive2 (CD2)、Alist / OpenList 挂载、Rclone Mount、RaiDrive / Mountain Duck、网盘本地同步目录** 优化，内置 **挂载点健康防误写保护**（防止网盘掉线后误把大文件写入本地系统盘）及直写模式 |
| **FTP / FTPS** | 支持标准 FTP 与 **Explicit FTPS (TLS via rustls)**，被动模式 (PASV)，自动递归建目录与流式上传 |
| **WebDAV** | 支持 HTTP/HTTPS WebDAV（适配飞牛 fnOS、群晖、Alist、坚果云、Nextcloud），支持局域网自签名证书 |
| **本地 / 外置移动硬盘** | 适合高速移动 SSD、机械移动硬盘、雷电阵列或系统已挂载卷；支持标记为「**移动存储目标（同步优先）**」、安全推出、随时取消恢复为源设备，以及 `.part` 原子写入与可选 **SHA-256 校验** |

> 支持同时勾选多个目标（例如：**飞牛 NAS SMB + CloudDrive2 阿里云盘挂载**），一次插卡完成异地双备份！

### 3. 基于 EXIF / 视频元数据的智能自动整理
- 纯 Rust 解析照片 EXIF（JPEG / HEIF / RAW：`.ARW` `.CR2` `.CR3` `.NEF` `.RAF` `.DNG` `.ORF` `.RW2` 等）与视频创建时间（`.MP4` `.MOV`），无 EXIF 时优雅回退至文件修改时间。
- **Sidecar 附属文件自动跟随**：`.XMP`、索尼防抖元数据 `C0019M01.XML`、大疆字幕 `.SRT` 自动跟随主素材归入同一目录，方便 Lightroom / 达芬奇 / Catalyst Browse 读取。
- **内置 5 套归档模板 + 自定义变量**：
  - `{year}/{date}/{type}` → `2026/2026-12-20/RAW/DSC04821.ARW`
  - `{year}/{date}/{camera}/{type}` → `2026/2026-12-20/ILCE-7M4/RAW/DSC04821.ARW`
  - `{year}/{year}-{month}/{date}`、`{camera}/{year}/{date}`、`{date}`
  - 支持变量：`{year}` `{month}` `{day}` `{date}` `{camera}` `{type}` `{card}` `{ext}`

### 4. 实时进度监控 & 一键打开目标文件夹
- **实时转存控制台**：展示当前阶段（扫描 EXIF → 规划整理 → 高速转存 → 校验完成）、总进度条、实时速率（MB/s）、预计剩余时间（ETA）、新增/跳过/失败计数与滚动文件明细流。
- **一键打开目标文件夹**：
  - 本地目录 / 网盘挂载 / 本地已挂载 NAS：直接打开本次新生成的归档子目录（macOS Finder / Windows Explorer）。
  - NAS SMB：macOS 自动调用 Finder 打开 `smb://user@host/share/subpath`，Windows 自动调用资源管理器打开 `\\host\share\subpath`，Android 返回 SMB/本地路径供系统文件管理器或飞牛 App 打开。

---

## 多平台支持

| 平台 | 运行形态 | SD 卡接入方式 | 构建命令 |
| --- | --- | --- | --- |
| **macOS** (Apple Silicon & Intel) | 原生桌面 App (`.dmg` / `.app`) | 自动监听 `/Volumes` 外置读卡器与 SD 卡槽 | `pnpm tauri:build` |
| **Windows** (x64 / ARM64) | 原生桌面 App (`.msi` / `.exe`) | 自动监听可移动盘符（读卡器 / SD 卡） | `pnpm tauri:build` |
| **Android** (ARM64 APK) | 原生安卓 App (`.apk`) | 手机 SD 卡槽 + USB-C OTG 读卡器（Android SAF 授权 & `/storage` 检测） | `pnpm android:build` |

---

## 技术架构

```text
cardvault/
├── src/                        # React 19 + TypeScript + Tailwind CSS v4 响应式前端（桌面侧栏 + 移动底栏）
│   ├── components/
│   │   ├── OffloadView.tsx     # SD 卡检测、素材分析、实时转存控制台与文件流
│   │   ├── TargetsView.tsx     # 多存储目标管理、连接测试与一键打开文件夹
│   │   ├── TargetModal.tsx     # SMB / 网盘挂载 / FTP / WebDAV / 本地配置弹窗
│   │   ├── RulesView.tsx       # 整理模板编辑器、实时路径预览与自动同步设置
│   │   └── HistoryView.tsx     # 历史同步记录与错误排查
│   ├── api.ts                  # Tauri v2 IPC 与事件订阅封装
│   └── types.ts                # 前后端强类型契约
├── src-tauri/                  # Tauri v2 Rust 跨平台核心（macOS / Windows / Android 共享）
│   └── src/
│       ├── detector.rs         # 多平台 SD 卡检测与相机品牌识别
│       ├── metadata.rs         # 纯 Rust EXIF 与视频拍摄时间解析 (nom-exif)
│       ├── scanner.rs          # 媒体扫描、Sidecar 配对与快速指纹计算
│       ├── organizer.rs        # 模板路径整理、安全过滤与冲突重命名
│       ├── engine.rs           # 多目标增量转存调度引擎与实时事件推送
│       ├── opener.rs           # 跨平台一键打开目标文件夹实现
│       ├── state.rs            # 原子持久化配置、增量账本与历史记录
│       └── storage/
│           ├── local.rs        # 本地目录 + 第三方网盘挂载（含挂载健康防误写检测）
│           ├── smb.rs          # 纯 Rust SMB2/SMB3 协议客户端 (smb2)
│           ├── ftp.rs          # 纯 Rust FTP / Explicit FTPS 客户端 (suppaftp + rustls)
│           └── webdav.rs       # 纯 Rust WebDAV 客户端 (reqwest + rustls)
└── docs/
    └── ci-release.workflow.yml # GitHub Actions 多平台构建工作流模板（macOS / Windows / Android）
```

> **启用 GitHub Actions 自动构建（macOS / Windows / Android）**：将 [`docs/ci-release.workflow.yml`](docs/ci-release.workflow.yml) 复制到 `.github/workflows/ci-release.yml` 并推送（需 GitHub Token 含 `workflow` 权限，或在网页端直接添加）即可开启自动构建。

---

## 本地开发与构建

### 环境要求
- **Node.js** >= 20 与 **pnpm** >= 9
- **Rust** >= 1.90（`rustup`）
- **Android 构建额外需要**：JDK 17、Android SDK & NDK 27+、Rust 目标 `aarch64-linux-android`

### 快速启动（macOS / Windows）
```bash
# 1. 安装前端依赖
pnpm install

# 2. 启动 Tauri 桌面端开发模式
pnpm tauri:dev

# 3. 运行 Rust 核心单元测试 & 前端构建检查
pnpm test:rust
pnpm build

# 4. 打包桌面安装包（macOS .dmg / Windows .exe & .msi）
pnpm tauri:build
```

### Android APK 构建
```bash
# 1. 添加 Android Rust 编译目标
rustup target add aarch64-linux-android

# 2. 设置 Android SDK 与 NDK 环境变量
export ANDROID_HOME="$HOME/Library/Android/sdk"
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"

# 3. 初始化 Android 工程（首次）并打包 APK
pnpm android:init
pnpm android:build
```

---

## 常见问题（NAS 与网盘配置建议）

1. **飞牛 fnOS / 群晖 SMB 连不上？**
   - **macOS 15+ 用户特别注意**：首次连接局域网 NAS（如 `192.168.x.x`）时，系统会弹出「本地网络」访问授权，请务必点击 **「允许」**；若之前误点拒绝，请前往 **系统设置 → 隐私与安全性 → 本地网络** 开启 **CardVault** 开关后重试。
   - 请确认已在 NAS 后台开启 SMB 服务（飞牛 fnOS：系统设置 → 文件共享协议 → SMB）。在影匣中只需填写 NAS IP 和账号密码，点「连接并选择目标目录」即可像文件管理器一样直接点选共享与子文件夹，无需手填共享名。
2. **如何配合阿里云盘 / 115 / 夸克 / 百度网盘使用？**
   - 方式 A（推荐）：在电脑上使用 **CloudDrive2** 或 **Rclone / RaiDrive** 将网盘挂载为本地卷，然后在影匣中选择「**网盘挂载**」，开启「**挂载点防误写保护**」。
   - 方式 B（含安卓端适用）：使用 **Alist / OpenList** 或 NAS 内置的 **WebDAV** 服务，直接在影匣中添加「**WebDAV**」目标即可在 macOS、Windows、Android 三端直连网盘！

---

## License

[MIT](LICENSE)
