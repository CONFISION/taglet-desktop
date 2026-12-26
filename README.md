<div align="center">

<img src="docs/assets/banner.svg" alt="Taglet Banner" width="100%" />

<br />

[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8D8?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-Native_Host-000000?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org)
[![React 18](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D6?style=flat-square&logo=windows&logoColor=white)](#-windows-快速启动)
[![Local First](https://img.shields.io/badge/Storage-Pure_Markdown-F59E0B?style=flat-square&logo=markdown&logoColor=white)](#-windows-快速启动)
[![CI](https://github.com/CONFISION/taglet-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/CONFISION/taglet-desktop/actions/workflows/ci.yml)
[![Release](https://github.com/CONFISION/taglet-desktop/actions/workflows/release.yml/badge.svg)](https://github.com/CONFISION/taglet-desktop/actions/workflows/release.yml)

**把待办钉在桌面上，把文件挂在便签边。**
静默驻留托盘 · 毫秒级符号捕获 · 无框透明桌面浮签 · 真实物理柔绳吊牌

[工作流示意](#-工作流示意) · [核心亮点](#-核心亮点) · [符号速记](#-符号速记语法sigil-dsl-v10) · [快捷键](#-全局快捷键与托盘) · [快速启动](#-windows-快速启动)

</div>

## 🗺 工作流示意

<p align="center">
  <img src="docs/assets/workflow-diagram.svg" alt="Taglet Workflow" width="100%" />
</p>

## ✨ 核心亮点

- **🏷 物理柔绳文件吊牌（Style B）**：待办中引用本地文件或代码路径时，便签右侧自动打孔垂挂一枚磨砂胶囊吊牌。内置 **2D Verlet 柔绳物理引擎**，拖动或缩放便签时产生真实惯性摆动；鼠标悬停 `220ms` 防误触切换为水平刚性展开，**左键直接打开文件、右键在资源管理器定位**。
- **⚡ 严格按需懒加载**：无文件附件的便签永远不会加载或挂载物理引擎模块（`React.lazy`）、零额外透明区域、零窗口移动监听；带附件便签静止后 `requestAnimationFrame` 自动休眠至 **0% CPU**。
- **🪟 真·原生多窗口透明架构**：Spotlight 捕获条、`INBOX.md`、每个工作区便签以及 `Taglet.config` 都是独立的 Windows 原生透明无边框窗口，可跨副屏自由摆放，自动记忆位置与尺寸，禁用双击最大化与贴边分屏吸附。
- **🔇 静默驻留托盘 + 开机自启**：启动默认直接驻留系统托盘不弹任何窗口，支持在配置便签内一键开启 **随 Windows 开机自动启动**（写入当前用户 `HKCU\...\Run` 注册表，无需管理员权限）。
- **📄 纯本地 Markdown + 全目录热更新**：零数据库、零云端锁定。支持将任意工作区绑定到本地项目目录的 `TODO.md`，Rust 侧多目录防抖监听（`80ms`），你在 VS Code / Obsidian 中编辑文件会毫秒级同步到桌面便签。

## 🔣 符号速记语法（Sigil DSL v1.0）

<p align="center">
  <img src="docs/assets/dsl-cheatsheet.svg" alt="Sigil DSL Cheatsheet" width="100%" />
</p>

<details>
<summary><b>展开查看捕获示例与文件引用规则</b></summary>

<br />

- **全角输入法免切英文**：支持 `＆` `＠` `！` `？` `＃`，中文输入法下照常高速录入。
- **动态 Tab 补全**：输入 `&` `@` `!` `#` `?` 即时弹出磨砂候选列表；输入 `?7` 自动展开 `?7d / ?7w / ?7m / ?7y`。
- **冷静期缓冲**：`!idea` 默认进入冷静期暂存 `INBOX.md` 并携带 `ws:<工作区>`，到期后直接在便签内一键转正、顺延或丢弃；附带 `?0` 可取消冷静期直落项目。
- **拖拽与粘贴文件**：捕获条失焦保持悬浮，直接从 Windows 资源管理器拖入文件（或复制粘贴多行 Windows 路径），工作区内文件自动转 `[文件名](./相对路径)`，外部文件自动转 `[文件名](file:///...)`。
- **保护区间**：成对反引号 `` `...` ``、成对双引号 `"..."`、`http(s)://` 与 `file:///` 内的符号不会被误解析。

```markdown
# 捕获输入示例
&harness 修复空格路径解析 [parser.ts](./src/parser.ts) !bug @ds #win

# 落盘后的标准 Markdown 行（纯文本可读，兼容任意编辑器）
- [ ] 修复空格路径解析 [parser.ts](./src/parser.ts) <!-- id:a7k2 at:2026-12-11 to:ds #win -->
```

</details>

## ⌨️ 全局快捷键与托盘

| 快捷键 / 操作 | 行为 |
| :--- | :--- |
| **`Alt + Space`** | 呼出 / 收起 Spotlight 捕获条（不影响桌面便签） |
| **`Alt + N`** | 呼出 / 收起全部桌面便签（不影响捕获条） |
| **`Alt + B`** | 全部呼出 / 全部收起（捕获条 + 全部便签） |
| **左键点击托盘图标** | 呼出捕获条与全部便签 |
| **右键点击托盘图标** | 切换窗口层级（常驻桌面 / 始终置顶 / 快捷键呼出）、深浅色、打开 `Taglet.config` |

## 🚀 Windows 快速启动

### 开发调试

```powershell
# 推荐：配置全局 CARGO_TARGET_DIR 避免项目目录膨胀
$env:CARGO_TARGET_DIR = "$env:USERPROFILE\.cargo-target"

pnpm install
pnpm test
pnpm dev:tauri
```

### 打包正式安装包（推荐用于开机自启）

```powershell
pnpm --filter @sigil/desktop tauri build
```

安装完成后打开 `Taglet.config` → **常规与外观** → 开启 **随 Windows 开机自启**，每次开机即自动静默驻留托盘。

### 持续集成与发布

| 触发 | 流水线 | 做什么 |
| :--- | :--- | :--- |
| Push `main` / PR / 手动 | [ci.yml](.github/workflows/ci.yml) | Sigil DSL 单测（T1–T10）· Desktop 类型检查 · `cargo check`；`rustfmt`/`clippy` 先只报告不拦门 |
| 打 tag `v*` / 手动 | [release.yml](.github/workflows/release.yml) | 校验 tag 与三处版本号一致 → `tauri-action` 出 MSI + NSIS → 生成 **draft** Release，人工确认后发布 |

发版流程（版本号三处必须同步：`tauri.conf.json` / `apps/desktop/package.json` / `Cargo.toml`）：

```powershell
git tag v1.0.1
git push origin v1.0.1
```

版本号不一致会在出包前直接失败并列出差异，不会产出错误版本的安装包。

<details>
<summary><b>📁 数据存储与项目目录结构</b></summary>

<br />

- **默认数据目录**：`%USERPROFILE%\.sigil-workspace\`（包含 `INBOX.md`、默认工作区 `<ws>/TODO.md` 及 `.sigil-ui-state.json`，兼容历史数据无缝升级）。
- **自定义路径绑定**：在 `Taglet.config` → `工作区 (&)` 中可将任意工作区指向磁盘上的项目目录或具体 `.md` 文件。

```text
taglet-desktop/
├── packages/core/             # Sigil DSL v1.0 解析器、序列化与 Vitest 单测
├── apps/desktop/
│   ├── src/
│   │   ├── windows/           # CaptureWindow · StickyNoteWindow · SettingsWindow
│   │   ├── components/        # HangTagOverlay (按需懒加载 Verlet 吊牌) · PromoteDropdown
│   │   └── lib/               # Tauri IPC Bridge · File Reference Extractor
│   └── src-tauri/             # Rust 多窗口宿主 · 文件热监听 · 开机自启 · 几何持久化
└── docs/
    ├── assets/                # README 矢量示意图
    ├── sigil-dsl-spec.md      # Sigil DSL v1.0 规范
    └── tech-stack-adr.md      # ADR-001 架构决策记录
```

</details>

## 📜 许可协议

Taglet 采用 [PolyForm Noncommercial License 1.0.0](./LICENSE)，属于源码可用（source-available）的非商业许可，并非 OSI 开源协议。

- **非商业用途免费**：个人学习、研究、爱好项目等非商业用途可按许可条款使用、修改和分发。
- **商业用途另行授权**：包括企业内部经营用途在内的商业使用，需事先取得版权持有人的书面商业授权。
- **保留声明**：分发时须附带完整许可文本及 `Required Notice: Copyright (c) 2026 Kuinehisa`。

商业授权请通过 [@CONFISION](https://github.com/CONFISION) 联系版权持有人。第三方依赖仍适用各自许可。
