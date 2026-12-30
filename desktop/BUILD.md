# 砚舟小说工作台 Windows 构建

上游来源为 InkOS v1.8.0，提交 `52075bb97422a07315a27094c666dd87e60506b7`。砚舟修改日期为 2026-12-30。保留上游版权、许可证和历史。发行方应随二进制提供完整对应源码及构建脚本，并遵循 GNU AGPL-3.0-only。允许收费分发及依照许可证再分发。

当前发行版本为 **1.3.1**，仅提供持续更新版（`auto`）。在 Windows x64 构建机上准备 Node.js 24 或 26、npm 和 PowerShell，运行：

```powershell
powershell -ExecutionPolicy Bypass -File desktop/package-windows.ps1 -Version 1.3.1 -Edition auto -UpdateBaseUrl https://update.fossradar.com -BuildDirectory C:\path\to\build -OutputDirectory C:\path\to\delivery
```

> **NSIS 路径注意**：实测 NSIS 3.0.4.1 在部分 Windows 环境中，如果 `-BuildDirectory`（NSIS 工具缓存所在处）或 `-OutputDirectory` 包含中文等非 ASCII 字符，会报 `Can't open output file` 或 `!tempfile: Unable to create temporary file!`。请把这两个参数指向纯 ASCII 路径（例如 `D:\yz-build-1.2.1`、`D:\yz-out-1.2.1`），构建完成后再把产物复制到 `发行包\vX.Y.Z`。源码目录本身含中文时通常不影响已解压的 NSIS 工具，但把构建/输出目录设为 ASCII 最稳妥。

`-Edition` 仍支持 `standard`、`auto` 或 `all` 供后续开发使用，但 1.2.x 正式发行包只构建 `auto`。构建将从 lockfile 获取 Node 依赖，下载固定的 Electron Windows 运行时和 NSIS 工具。最终安装程序与便携程序使用本地应用运行时。源码和工具锁文件可复现依赖版本，编译时间戳和压缩元数据可能因机器而异。

验证可运行 `npx --yes pnpm@10.15.1 build`、`npx --yes pnpm@10.15.1 typecheck` 和 `npx --yes pnpm@10.15.1 test`。建议先构建 Core，再运行 Studio 的独立类型检查。构建机联网下载依赖，终端用户无需这些工具。

## 1.3.1 变更要点

- 新增 Codex 官方 `app-server --listen stdio://` 长连接适配器（默认推荐，`cli` 作为回退）与官方 5h/7d 账户额度读取（严格剥离 `accountId`/邮箱/令牌）；统一动态 8 项能力声明层与零 Token `probeCapabilities()`。
- 新增内置性能诊断页（`#/diagnostics`）与 `GET /api/v1/diagnostics`；创作现场补齐真实 64 KiB 流式正文预览、Markdown 渲染与原文切换、产物分类筛选、修订差异对比与逐段采纳、新版 `story/roles` 子目录兼容与 `<1024px` 响应式分页标签布局。
- 全量原子写入 `atomicWriteFile`、只读 `GET /api/v1/books/:id` 不写盘、损坏 JSON `.corrupt.<ts>.bak` 备份、`baseSha256` 草稿冲突与 `expectedHash`（409）、`task-store.ts` 长中文文件名哈希、`log-store.ts` 启动水合防重复 `seq` 与 `EBUSY` 轮转重试。
- 修复 `Dashboard` 误卸载与全部常驻页缺少 `active` 门控、根外壳 SSE 风暴、`pageScrollRefs` 泄漏、外网字体与全屏 `feTurbulence`；修复首次使用启用本机内核后常驻对话页未刷新模型列表与 `model-status` 同步返回导致 HTTP 500 的问题。
- 重构 `desktop/acceptance-v131.cjs`（零预置假任务、动态倒序校验词、多内核遍历、5 视口裁切检测）、`desktop/negative-acceptance-test.cjs`（19 项负向测试），修复 `smoke-local-agent.cjs`、`smoke-updater.cjs` 与 `perf-benchmark.cjs` 的假通过/测量缺陷。
- `desktop/package-windows.ps1`：`Resolve-PnpmCommand` 仅匹配 pnpm `9/10`，避开全局 pnpm `12` 的 `ERR_PNPM_VERIFY_DEPS_BEFORE_RUN`。

## 1.2.1 变更要点

- 修复 `isLikelyFailedToolResult` 误判：成功的 `propose_action` 确认卡只要正文含“失败/error”等词就会被当成工具失败并返回 502；现在以工具状态为准，且 `propose_action` 成功结果不再做全文字符串匹配。这修复了本机 Agent 通过对话创建作品时偶发 `AGENT_ACTION_NOT_EXECUTED` 的问题。
- 改进新书创作体验：对话创建空状态新增「从一个想法开始」引导、3 个可点击灵感卡（只填入输入框，不自动发送）、表单创建切换入口与更清晰的输入提示；新增 `/book/new/form` 结构化表单路由，使用本机 Agent 时隐藏 AI 草案助手并给出直连创建说明。
- 本机 Agent 工具协议补充 `propose_action` 的 `create_book` 参数规范与示例，明确 `createBook` 只允许 schema 字段，故事简介写入 `instruction`。
- `smoke-windows.cjs` 新增 `--no-model` 模式：不调用任何真实模型/本机 Agent，用于验证界面、旧作品库、草稿与导出，适合在不想消耗额度时做回归。

## 1.3.0 变更要点

- 新增全局一级「创作现场」（三栏：任务与阶段 / 实时作品预览 / 任务详情与操作），对话创建、表单创建、写下一章、草稿、修订、重写统一写入任务快照；支持停止、重试、从检查点恢复、重启后识别未完成任务。
- 常驻应用外壳与页面保活（固定页 + LRU 上限 12）、每页独立滚动容器与滚动位置记忆、160ms 页面过渡、120ms 微交互、`prefers-reduced-motion` 降级、全局 Toast 提示；`useApi` 增加 LRU 缓存、并发去重、过期响应保护与 AbortController。
- 书架改为只读摘要缓存（`book-summary-cache.ts`）：不触发状态初始化写盘、单本损坏隔离、并发上限 8、1 秒快照合并；大库 24 本分批 + 搜索。
- 统一结构化日志（`log-store.ts`）：内存环形缓冲 + `.inkos/logs/studio.ndjson`（2MB 轮转 × 3 份），API/Pipeline/Agent/任务/作品写入全部接入；`/api/v1/logs` 支持过滤查询与清空；日志页支持实时追加、筛选、复制、导出、清空与多种空/错状态。
- 本机 Agent（`local-agent.cjs`）：新增 `runDetailed` 与 `onEvent`；ACP 连接池复用进程与 `initialize`（每轮 `session/new`），空闲回收与异常重建；ACP/OpenCode 流式增量、真实 `usage/stopReason/kernelSessionId`；`max_tokens` 保留正文并标记截断；ACP 思考强度按 `configOptions` 声明传递并区分请求/确认值；`dispose()` 随应用退出释放连接。
- 模型状态栏（聊天输入区、模型配置、任务详情）：内核、模型、真实阶段、思考强度、上下文与 Token（内核实际/估算）、额度（未提供则明确显示“内核未提供”）、耗时与首段响应。
- 新增接口：`GET/DELETE /api/v1/logs`、`GET /api/v1/tasks`、`GET /api/v1/tasks/:id`、`GET /api/v1/tasks/:id/preview`、`POST /api/v1/tasks/:id/stop|retry`、`GET /api/v1/model-status`、`POST /api/v1/books/:id/chapters/approve`（批量通过）。
- 数据安全：章节草稿按序队列 + 修订号，切章/切页/保存前立即冲刷；保存期间继续输入不丢失；撤销回到原文有序清理草稿；修复审查报告列出的 10 项问题及 20 项新发现缺陷（详见发行目录《源码审查与修复记录.md》）。
- 回归脚本：`desktop/perf-benchmark.cjs`（前后性能基准）、`desktop/acceptance-v130.cjs`（v1.3.0 完整 GUI 验收链，支持 `--no-chat` 跳过真实对话）；`smoke-windows.cjs` 适配章节路由写入 hash；`smoke-local-agent.cjs` 新增流式/截断/用量/ACP 连接复用用例。

## 1.2.0 变更要点

- 删除新手模式与 `DesktopWelcome` 页面，桌面版启动后直接进入「砚舟小说工作台」主工作台。`desktop-guided` 与 `guided-budget` 已删除。
- 本机 Agent 升级为一等模型服务（`service: "local-agent"`）：`desktop/local-agent.cjs` 与 `desktop/local-agent-presets.cjs` 自动探测并复用本机已登录的 DSH、OpenCode、Codex、Antigravity（agy）、Claude Code、Gemini CLI；Core 的 `chatCompletion` 与 `guardedPiStream` 均支持该通道，Studio 的模型设置可直接启用、测试并设为默认模型，无需填写 API Key。
- 打包显式文件清单已包含 `local-agent-presets.cjs`，缺失会导致打包版启动 `MODULE_NOT_FOUND`，发版前必须确认。
- 前台统一使用「砚舟小说工作台」品牌；InkOS 字样仅保留在「帮助 → 关于与许可证」、`LICENSE` 及内部协议/包名/路径中。
- 新增反馈邮箱 `contact@fossradar.com`：顶栏、侧边栏、仪表盘页脚与桌面「帮助 → 问题反馈...」菜单均可唤起邮件客户端。

## 本机 Agent 协议测试

```powershell
node desktop/smoke-local-agent.cjs C:\path\to\test
```

脚本用假内核覆盖 CLI stdin、`{prompt}` 参数、大提示词、ACP、超时/取消、错误退出、输出解析、`discover`/`configure(auto,dsh,opencode)` 和旧配置兼容。真实已登录内核回归（会消耗真实额度）可运行：

```powershell
node desktop/smoke-local-agent-real.cjs dsh opencode codex antigravity
```

1.2.0 构建机实测通过的调用方式：

- DSH 0.4.0-rc.2：`ELECTRON_RUN_AS_NODE=1` 运行 `resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile acp --patch <dataHome>/dsh/dsh-acp.patch.yml`（ACP JSON-RPC；patch 将模型路由指向桌面端已登录的 `deepseek-account`）。CLI 模式使用 `--profile headless --patch ... --json --approval-policy never -`。
- OpenCode 2.7.0：`opencode acp`（推荐）或 `opencode run --format json --standalone`。
- Codex 0.179.0：`codex exec --sandbox read-only --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules --no-subagents --color never --json -`。
- Antigravity agy 1.6.1：`agy acp --sandbox --disable-telemetry`（推荐）或 `agy --sandbox --mode plan --no-server --output-format json --print={prompt}`。
- Claude Code / Gemini CLI：按官方 `-p` / `--output-format json` 无界面参数实现；构建机未安装，仅由 mock 验证，未做真实调用。

本机 Agent 复用用户已登录的官方客户端会话与额度；工作台不保存、不读取其凭据文件，只调用公开 CLI/ACP 接口。提示词会发送给该内核所调用的模型提供方，费用与额度由该提供方管理。

## 桌面与 GUI 回归

桌面通过随机端口在 127.0.0.1 提供现有 Studio API 与资源，启动会话使用进程内随机访问凭证，窗口退出时关闭该服务。桌面窗口隔离 Node API，安装包面向当前用户。作品目录与程序分开。源码中的上游命令行、项目目录格式和非桌面工作流仍可使用。

构建后 GUI 回归：

```powershell
node desktop/smoke-windows.cjs "C:\path\to\Yanzhou Studio.exe" C:\path\to\test --agent=codex

# 不调用任何真实模型/本机 Agent，仅验证界面、旧作品库、草稿保存恢复与导出
node desktop/smoke-windows.cjs "C:\path\to\Yanzhou Studio.exe" C:\path\to\test --no-model
```

1.2.x 的 GUI 回归覆盖：无新手模式直接进入工作台；新书对话/表单创建界面；模型设置检测本机 Agent 内核并真实调用（需带 `--agent` 或使用 `--no-model` 跳过）；旧作品库兼容读取；用本机 Agent 续写章节、保存并导出 TXT/Word；重启后草稿恢复；安装版和便携版均需执行。使用真实本机 Agent 的回归会消耗该内核账号额度，运行前请确认。

`desktop/main.cjs` 提供 Windows 入口、进程管理、邮件菜单与备份。`DesktopWelcome`、`desktop-guided.ts` 与 `guided-budget.ts` 已在 1.2.0 移除。Word 导出扩展上游已有的手稿导出接口。

## 自动更新

`auto` 版本保留 `update.fossradar.com` 自动更新：`desktop/updater.cjs` 负责更新口令校验、下载票据与 SHA-256 校验，`desktop/updater-ui.html` 提供更新窗口。本次不修改更新协议与校验算法；发版前运行 `node desktop/smoke-updater.cjs`，并将对应版本安装包、源码包与校验值上传到更新服务端。
