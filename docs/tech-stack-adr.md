# Tech Stack Selection & Architecture Decision Record (ADR-001)

- **Status**: Candidate Comparison Recorded (Pending Final Selection Before Implementation)
- **Date**: 2026-12-09
- **Target OS**: Windows 10 / 11
- **Related Spec**: [Sigil DSL & File Protocol Spec](./sigil-dsl-spec.md)

---

## 1. 背景与硬性约束 (Context & Constraints)

本工具面向个人开发者日常高频使用，需同时满足以下工程指标：
1. **低开发期与运行时开销**：拒绝动辄数十 GB 的项目编译缓存膨胀，常驻资源占用可控。
2. **UI 精美且开发快、易调试**：利用现代 Web UI 生态快速打磨桌面美学，支持热更新与高效率 AI 结对调试。
3. **热键响应 `< 100ms`**：按下全局快捷键后瞬间呼出快速捕获条（Quick Capture）。
4. **本地工具链现状**：本机已具备 **Go** 与 **Rust** 环境，**暂不引入 C# / .NET**。
5. **生态复用**：核心业务（Sigil DSL 解析、状态机、Markdown 读写）需能同时服务于桌面端、未来 CLI（如联动 Raycast）与 MCP Server（联动 Antigravity / DeepSeek Harness）。

---

## 2. 共同底座（两条路线完全一致的部分）

无论最终选择 Go 还是 Rust 作为桌面宿主，**90% 以上的核心与界面代码保持完全一致**：

* **共享核心层 (`packages/core`)**：**100% TypeScript**
  * 实现 [Sigil DSL v1.0](./sigil-dsl-spec.md) 词法解析、保护区屏蔽、文本清洗、冷静期计算与路由矩阵。
  * 测试框架使用 **Vitest**，直接覆盖 T1–T10 验收矩阵。
  * 未来制作 `apps/cli` 与 `apps/mcp-server` 时直接通过 `pnpm workspace` 复用，零跨语言重写成本。
* **桌面 UI 前端 (`apps/desktop`)**：**React + TypeScript + Tailwind CSS**
  * 使用 Vite 开发期毫秒级热更新（HMR）。
  * 渲染引擎统一复用 Windows 原生 **Edge WebView2**（安装包极小，无需随包捆绑 Chromium）。
* **宿主边界原则（“哑巴系统胶水”）**：
  * 后端原生代码（Go 或 Rust）**严格控制在约 100~150 行范围**，只负责 4 件系统级职责：
    1. 全局快捷键注册与预热隐藏窗的 `show / hide / focus`；
    2. Windows 系统托盘图标与菜单；
    3. 安全的原子文件读写（UTF-8 无 BOM、保留原 CRLF/LF、临时文件重命名覆盖）；
    4. 仅针对 `INBOX.md` 与 `pinned` 核心项目的轻量 File Watcher（其余冷门项目按需惰性扫描）。

---

## 3. `< 100ms` 热键瞬时响应与渲染铁律（两条路线通用）

WebView2 在 Windows 上通常存在 **~80–120 MB** 的基础引擎内存占用（整应用空载总计约 **110–150 MB**），为确保热键体感接近零延迟，必须遵守以下三条铁律：

1. **预热隐藏窗体（Pre-warmed Hidden Window）**：开机/启动时后台初始化并隐藏捕获窗口，严禁按下热键后再冷创建 WebView2 实例；热键触发时仅执行定位 + `show()` + `set_focus()` + 前端 `input.focus()`。
2. **呼出时零阻塞磁盘 I/O**：项目列表（`&ws`）与别名索引在后台预先缓存于内存，呼出时只读内存完成自动补全。
3. **克制重型透明合成**：慎用易引发 DWM 掉帧的原生窗口级 Acrylic/Blur 实时模糊；优先采用无边框圆角 + 精致深色半透明感纯色底 + 1px 微亮描边 + CSS 阴影，弹出过渡动画控制在 `60ms–80ms`。

---

## 4. 两条最终候选宿主路线对比

### 候选路线 A：Wails v3（Go + WebView2）
> *定位：编译秒级、彻底解决磁盘膨胀、原生多窗口与托盘开箱即用。*

* **核心依据**：Wails `v3.0.0` 已正式稳定（2026-10），原生提供多窗口管理（`app.Window.New()`，完美适配“快速捕获条 + 桌面便签板”双窗口）、Windows 系统托盘集成及窗口挂载能力。
* **优势**：
  * **无每项目磁盘爆炸**：Go 编译缓存全局共享，项目目录不会产生数 GB~数十 GB 的 `target/` 文件夹；
  * **构建极快**：后端修改后 1–2 秒内完成重编译，产物单文件约 5–15 MB；
  * **心智负担低**：Go 语法简单，极易由人或 AI 快速排查系统胶水代码。
* **劣势 / 注意点**：
  * 运行时与 Tauri 一样依赖 WebView2，内存占用相当（约 120–150 MB）；
  * 若使用全局快捷键等 Windows 原生 API，需配合轻量 Go/Win32 绑定或 Wails v3 插件生态验证。

### 候选路线 B：Tauri v2（Rust + WebView2）
> *定位：极致精简运行时与安全边界，需配合磁盘瘦身策略。*

* **优势**：
  * 二进制产物体积最小（约 3–10 MB），官方插件生态成熟（全局快捷键 `global-hotkey`、托盘、文件系统插件等开箱即用）；
  * 内存管理无 GC 停顿，在同样使用 WebView2 的前提下背景壳开销最小（总计约 110–140 MB）。
* **劣势与必须采取的“止血配置”**：
  * Windows 下默认 `target/debug` 增量编译与 `.pdb` 符号极易膨胀到数 GB 乃至数十 GB，且首次编译耗时较长；
  * **若选用本路线，开工初始化时必须强制配置**：
    1. 配置全局共享的环境变量 `CARGO_TARGET_DIR`（避免每个项目单独堆积 GB 级编译产物）；
    2. 在 `src-tauri/Cargo.toml` 中优化 dev profile 以削减符号与增量体积：
       ```toml
       [profile.dev]
       debug = 0
       incremental = false
       ```

---

## 5. 下一步决策提示 (Next Step)

在正式 `init` 工程骨架前，仅需在两条候选宿主间二选一：
* **偏向零磁盘负担、最快迭代速度** → 选 **候选路线 A（Wails v3 + Go）**
* **偏向复用现有 Rust 习惯及 Tauri 官方插件生态（且愿意配好 `CARGO_TARGET_DIR`）** → 选 **候选路线 B（Tauri v2 + Rust）**
