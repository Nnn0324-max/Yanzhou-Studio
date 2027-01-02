# Changelog

[English](CHANGELOG.en.md) | 中文

## 砚舟小说工作台 v1.7.1（2027-01-02）

> 本版本聚焦**长文创作交互升级**与**「水上浮岛」全站视觉翻新**，并升级为**无边框桌面窗口**；后端检测、调用协议与数据格式保持 100% 向后兼容。

### 新增
- **边生成、边阅读、边改稿（段落块架构）**：
  - 正文按固定 ID 段落块管理，流式输出仅追加末尾、已生成段落立即可编辑、正在生成的末段只读并显示落笔光标；流式更新不打断中文拼音 IME 组词、光标、选区与阅读滚动位置。
  - 仅停留在底部时自动跟随，向上翻阅立即停止跟随并悬浮「回到最新」胶囊；手动编辑过的段落自动保护标记，绝不被自动步骤覆盖；提供「停止（保留全部已写内容）」与「从光标处续写」。
  - 审稿与修订改为逐段原文/建议对照卡片（逐段接受或忽略，绝不整章覆盖）；前文修改后生成结束仅温和提示「按修改重写后文」，由作者决定；停止输入 1 秒内自动保存草稿，重启可恢复未定稿，`Ctrl+Z` 仅撤销用户自身修改，定稿前自动归档版本并在更新设定前先展示变更清单确认。
- **常驻快捷换模型与多版对照**：
  - 一屏只保留 1 个模型切换入口（写作页在底部墨岛，非写作页在左下角紧凑胶囊），支持 `Ctrl+Shift+M` 呼出，从触发处向上展开常用模型与搜索，不每行重复「可用」「流式」，仅标注异常与不支持流式，免费模型在墨岛带 `免` 标。
  - 切换仅影响下一次生成、不打断当前任务；支持「换个模型再写一版」双栏并排对照选用，每版记录所用模型；失败保留已生成内容并提供「换模型重试」；写作/审稿/修订/对话分角色路由收进「高级路由」。
- **四步新建作品向导**：
  - 立意（仅故事简介必填、3 个书名建议、题材标签 + 自定义、折叠写作规格与同人原作导入）→ 设定（主角/配角/世界规则/核心冲突逐项可改、单独重写、锁定防 AI 覆盖）→ 大纲（卷纲 + 前 3 章意图拖动/箭头调序）→ 开写（进入第 1 章）。
  - 草稿自动保存、随时切换页面不阻塞、失败从断点继续、保留「后面全部自动生成」与共享草稿的「对话创建」。
- **「水上浮岛」全站视觉语言与无边框 Electron 窗口**：
  - 静止青绿/石青水色晕染底 + 30px 毛玻璃浮岛（`14px` 岛距、零分区分割线、三层立体阴影）+ 不透明 `28px` 宋体稿纸 + 底部悬浮深色「墨岛」（生成时平滑变形为进度/计时/停止）；书架升级为 `2:3` 水色竖排宋体封面卡。
  - Electron 升级为无边框窗口（`desktop/main.cjs` + 新增 `desktop/preload.cjs`），保留顶部拖曳与右上最小化/最大化/关闭，原桌面原生菜单 6 项（打开作品文件夹、备份、恢复、快速上手、检查更新、关于与许可证）全部迁入左栏「更多 → 桌面与备份」。

### 优化与修复
- 删去应用内顶栏与底栏，将快速跳转（`Ctrl+K`）、主题、语言、减少动态与工具箱收进左栏「更多」，网络状态仅离线时提示；支持 `prefers-reduced-motion` 与 `prefers-reduced-transparency` 降级为无动效实色。
- `1280×720` 视口默认收起空白右侧改稿岛让稿纸享有 `760px` 舒展宽度，向上滚阅自动吸顶章节名，手动展开四栏仍零重叠。
- 消除外层容器投影裁切、统一浅/深主色与克制暗色高亮态、连续 AI 未确认段合并为单块圆角淡色块（无左竖条）。

### 测试结果（如实记录）
- **自动化单测与编译**：`tsc --noEmit`、`vite build`、`tsc -p tsconfig.server.json` 全部通过；前端 Vitest 75/75 文件 741/741 用例通过；`desktop/main.cjs`、`preload.cjs`、`prepare-package.cjs` 语法检查通过。
- **真实引擎与界面回归**：
  - 使用 OpenCode 免费模型（`opencode/mimo-v2.6-flash-free`）端到端实测新建作品 → 设定 → 大纲 → 生成第 1 章，并在生成过程中完成拼音改稿、向上翻阅、切模型、停止与续写（14/14 项通过）。
  - 浮岛界面自动化回归 11/11 通过（浅色正文对比度 `15.19:1`、深色 `12.88:1`、`1280×720` 展开/收起均零重叠、墨岛变形与按钮逐项可用、零 JS 报错）。
  - 经多轮无上下文盲审模型逐帧走查并落地全部 P0/P1/P2 改进。
- **实机启动冒烟**：`Yanzhou-Studio-1.7.1-auto-win-x64-portable.exe` 独立临时 `--data-dir` 实机启动 10 秒存活正常（窗口标题 `砚舟小说工作台`、无 `启动错误.log`、作品库 `inkos.json` 初始化正常）。

### 已知问题与未验证项
- 未在 Windows 系统级无障碍设置中实机切换「减少动态 / 减少透明」截图验证（CSS 规则已实现）。
- 未执行 NSIS 安装包（`setup.exe`）的完整安装/卸载流程，未在真实 Electron 窗口内人工逐项点击右上三键及「更多 → 桌面与备份」6 项原生对话框。
- 无代码签名，首次运行可能触发 Windows SmartScreen 提示；后端仍为单次建书接口，分步建书草案由现有会话能力驱动。

### 升级与回滚说明
- 完全兼容 v1.7.0 及更早版本的作品目录与 `inkos.json`；升级前建议先使用「更多 → 备份作品」备份作品库。如需回滚，直接运行 `各版本源码与资产/v1.7.0/` 中的旧版便携版或安装版即可，不会破坏作品文件。

---
## 砚舟小说工作台 v1.7.0（2027-01-02）

> 本版本正式推出**全功能本地 Agent MCP 服务**（同时支持 Streamable HTTP 与独立 Stdio 双接入），并一次性补齐对话一站式内核/模型切换、章节专注模式与划词 AI 改写、上游 30 秒剧情图缓存修复、创作现场历史清理、Diff 一键全采纳与全站视觉排印升级。

### 新增
- **全功能本地 Agent MCP 服务（Model Context Protocol, JSON-RPC 2.0 `2025-03-26` / `2024-11-05`）**：
  - **双传输通道**：内置 Streamable HTTP 端点（`POST /api/v1/mcp`、`GET /api/v1/mcp/info`）与独立零依赖 Stdio 服务（`desktop/mcp-server.cjs`，可脱离 GUI 直接由外部客户端拉起）。
  - **14 个标准 Tools**：覆盖作品库查询（`yanzhou_list_books` / `yanzhou_get_book`）、章节读写与 SHA-256 冲突保护（`yanzhou_read_chapter` / `yanzhou_save_chapter`）、真相设定读写与严格路径防越界（`yanzhou_list_truth_files` / `yanzhou_read_truth_file` / `yanzhou_save_truth_file`）、任务监控（`yanzhou_list_tasks` / `yanzhou_get_task`）以及本机 Agent 全链路（`yanzhou_local_agent_discover` / `status` / `configure` / `quota` / `run`，支持指定 `model` 与 `reasoningEffort`，脱敏绝不泄露凭据）。
  - **Resources 与 Prompts**：暴露 `yanzhou://books`、`yanzhou://local-agent/status`、`yanzhou://tasks` 静态资源与 3 类动态资源模板，及 `polish-chapter` / `continue-chapter` / `check-consistency` 3 个写作提示词模板。
  - **项目设置「MCP 服务」管理中心**（`McpServerCard`）：一键复制 Claude Desktop / Cursor / OpenCode / Antigravity 标准配置 JSON，支持在线一键自检 MCP（验证握手、工具总数与响应延迟）并展开浏览全部能力清单。
- **章节编辑器「专注模式」与「划词 AI 改写」**：
  - 新增全屏沉浸式专注模式（支持 `Esc` 退出）及实时字数 / 预计阅读时长 / 上次保存时间状态条。
  - 编辑态划词选中任意段落即可唤出内联改写条（`润色文笔` / `细腻扩写` / `精简节奏` / `强化冲突` / 自定义要求），通过 `POST /api/v1/books/:id/chapters/:num/ai-rewrite` 返回候选稿并一键替换或放弃，完整走草稿队列与冲突保护。
- **创作现场历史清理与 Diff 一键全采纳**：
  - 新增 `POST /api/v1/tasks/clear-finished` 与 `DELETE /api/v1/tasks/:id`（严格保护运行中任务不被误删），支持一键清理历史任务或删除单条记录；多块差异对比新增「全部采纳」。
- **对话页一站式切换本机内核与记忆所选模型**：
  - 对话模型下拉支持直接切换其他已检测本机内核（无需跳转设置页）并将所选模型持久化至本地存储。
  - Antigravity 官方 `agy usage --json` 现完整保留双额度池（Gemini 池 + Claude/GPT 池）并在状态条悬浮提示中一并呈现。

### 优化与修复
- **彻底修复上游 30 秒缓存不刷新 Bug**：修复 `StoryGraphTree` 与 `FlowView` 保存/新增节点后未失效缓存并强制拉取的问题（同步刷新 `flushPendingInvalidations()` + `refetch({ force: true })`）。
- **侧栏与作品库升级**：侧栏展开书籍树状态持久化到 `localStorage` 并放宽至 `248px`；作品库顶部新增 4 项概览统计条，并支持切换查看「书籍作品 / 互动影游」。
- **全站视觉与排印比例升级**：精修浅/深色令牌（经对比度复核全文本 ≥ 5.39:1）、顶栏提升至 `52px`、主标题升级至 `24px`、`max-w-[1260px]` 居中留白与细腻卡片阴影层次。

---
## 砚舟小说工作台 v1.6.0（2027-01-02）

> 本版本是继 `v1.5.0-rc.2` 之后的体验整合正式版：彻底打通**对话页模型选择与思考强度调节**，重塑**「我的作品」与「创作现场」清晰树形父子层级**，并保留全部模型配置减负、对话主战场扩容与官方只读 CLI 额度能力。

### 新增与升级
- **对话页模型选择与思考强度（`reasoning_effort`）完整打通**：
  - **本机 Agent 真实模型列表与按轮覆盖**：`/api/v1/services/models` 与 `/api/v1/model-status` 现返回当前本机内核动态探测及内置候选的全部模型，对话输入栏可直接下拉切换模型或输入自定义模型 ID，并在发送消息时通过 `localAgentRunner` 真实透传至内核执行。
  - **自动零 Token 能力探测与思考强度选择器**：冷启动首次查询 `/api/v1/model-status` 时自动对 `app-server` / `acp` 内核执行去重缓存的零 Token 探测，即时拉取模型列表与 `reasoningOptions`；对话输入栏模型按钮旁新增直观的「思考」下拉选择器（支持本机 Codex/ACP 声明档位，以及 OpenAI `gpt-5`/`o1`/`o3`/`o4`、DeepSeek R1/Reasoner、Claude 3.7+/4/5、Gemini 2.5+/3/4、QwQ/Qwen3 等推理型 API 模型；普通非推理模型保持诚实不显示）。
- **左侧「我的作品」树与作品库层级重塑**：
  - 左侧导航栏以独立分隔线和计数徽标明确区分「我的作品」「互动影游」「自由对话」三大区；每部作品作为清晰父节点展示章数与悬停快捷 `+`（新建本书会话），展开后以左侧树形引导线与水平分支短线挂载「章节目录 / 设定」结构入口与「本书会话」子节点，彻底消除同级混排感。
  - 作品库主页新增轻量状态筛选（全部 / 创作中 / 已完结 / 暂停）、行内直达「章节目录 · 设定文件」，并在运行后台创作任务的作品正下方挂载子级实时进度条与「查看创作现场 →」直达入口。
- **「创作现场」四级树形父子结构与阅读区减负**：
  - 左侧任务栏重构为**作品（父） → 创作任务（子） → 执行阶段 & 实时产物（孙）**树形导航，搭配 4 态筛选胶囊（全部 / 进行中 / 完成 / 异常），一眼看清每部作品下的全部任务、当前执行阶段与产出文件。
  - 中间阅读区将原先 5 层叠放横条压实为「统一面包屑任务头 + 内联进度条」与「单行产物切换条」，去掉正文区重复标题，留出最大阅读空间。
  - 右侧检查器改为可一键展开/收起的轻量面板，聚焦运行参数与活动时间线，移除与左树重复的产物清单。
- **包含 `v1.5.0-rc.2` 全部更新**：模型配置三段下划线页签、本机 Agent 面板减负、对话主列拓宽至 `960px` 与三行全宽输入框、书侧栏桌面端折叠开关、Antigravity (`agy usage --json`) 与 OpenCode (`opencode stats --json --days 1`) 官方只读额度/统计接入，以及跨内核额度缓存隔离修复。

---
## 砚舟小说工作台 v1.5.0-rc.2（2027-01-02）

> 本版本聚焦**界面降噪与空间重构**（模型配置与对话创作主战场）及**官方 CLI 额度与用量接入**，在保持 `v1.5.0-rc.1` 全部创作引擎与作品库完全兼容的基础上小步迭代。

### 新增
- **官方只读 CLI 额度与本地统计接入（零凭据读取、零 Token 消耗）**：
  - **Antigravity (`agy`)**：接入官方 `agy usage --json`（支持 JSON 与 TSV 回退），在状态条展示 5h / 7d 窗口已用比例与重置时间提示，并按当前模型自动匹配 Gemini 或 Claude/GPT 额度池（60 秒缓存 + 并发去重）。
  - **OpenCode**：接入官方 `opencode stats --json --days 1`，在状态条展示当日累计 token 与费用统计（60 秒缓存 + 并发去重）。
- **书侧栏桌面端折叠开关**：对话页作品侧栏默认收窄至约 `24%`（`260px–360px`），支持一键折叠/展开并持久化到本地存储；窄于 `1440px` 视口默认收起以优先留给对话框，查看产物时自动展开。
- **调研文档**：新增 `docs/OpenCode登录态复用与开源额度机制调研.md`，整理 OpenCode `auth` 插件机制与开源额度查询方案的安全边界。

### 优化
- **模型配置页（`#/services`）减负重构**：改用「本机 Agent（免 Key） / API 服务商 / 封面与配置来源」三段下划线页签，将三大块平铺堆叠收敛为按需切换；本机 Agent 面板重构为单行「当前已启用」状态条 + 单行「本机已检测内核」列表（可执行路径收纳为悬停提示），「未检测到的内核」「能力与高级设置 / 自定义程序」默认折叠收纳。
- **对话工作区留白与输入空间扩容**：对话主列与输入区最大宽度由 `840px` 拓宽至 `960px`；输入框改为全宽三行起手（`78px–260px` 自适应），底部统一收纳 `+` / 附件 / 模型选择 / 续写与发送操作；顶部模式条与状态条（`ModelStatusBar`）压实为无边框单行轻提示，未发生单次调用时不常驻显示 `本次输入 / Token / 耗时` 噪声。

### 修复
- 修复切换本机 Agent 内核后 `getQuota()` 可能残留上一个 Codex 额度缓存的跨内核串味问题（`V131-FOLLOWUP-01`），`configure()` 切换内核时清空额度缓存并按当前生效预设严格隔离。
- 修复 `normalizeCodexRateLimits()` 窗口时长字段同步补充 `windowMinutes`，使 Codex 状态条准确显示 `5h / 7d` 标签而非通用「主窗口/次窗口」。

---
## 砚舟小说工作台 v1.5.0-rc.1（2026-12-31）

### 新增与升级
- 创作现场全面打通非长篇作品：短篇、剧本、分镜、互动影游、开放世界与翻译均可查看阶段进度、实时产物、耗时、错误与对应日志。
- 新增 6 大创作模式结构化表单（短篇/剧本/分镜/互动影游/分支互动/开放世界），可直接启动或切换对话。
- 升级新生产内核并保持旧作品库兼容：短篇、剧本、分镜、互动影游及新翻译走新版引擎，长篇与既有作品无缝兼容。
- 支持失败带参重试与阶段产物复用：落盘失败时复用已生成结果，翻译从已有段落续跑，进度条显示真实已完成阶段数。

---
## 砚舟小说工作台 v1.4.0（2026-12-31）

> 本版本为**客户端界面与交互体验专项重设计版本**：基于官方 v1.3.1（源码提交 `24fcbe07b04ffa706a27a2f1d0614550acbe6ea3`）进行纯表现层重构。所有创作、模型调用、Agent 协议、章节保存与草稿冲突检测、导出、更新、路由、状态管理与后端 API 代码保持原样；`desktop/` 桌面主进程代码零改动，版本号由打包参数 `-Version 1.4.0` 注入。

### 新增
- 全新「Prussian 校样墨青」视觉世界与 DTCG 设计令牌体系（`design/tokens` 源 JSON → 编译 `tokens.css`），完整支持浅色/深色双主题；全部文本/交互状态对比度经 `contrast.py` 校验通过 WCAG AA（最弱提示文本 ≥ 5.0:1）。
- 统一基础组件原语（`PageHeader`/`Section`/`Toolbar`/`StatusBadge`/`EmptyState`/`Field`/`SkeletonRows`）与 `.yz-btn` / `.yz-input` / `.yz-textarea` / `.yz-notice` / `.yz-kv` 组件类体系，统一控件 8 态与三通道禁用态（底色、文字色、`cursor: not-allowed`）。
- 全局快速跳转命令面板（快捷键 `Ctrl+K` / `Ctrl+P`，或顶栏「快速跳转」按钮）：支持按 `↑↓` 选择、`Enter` 执行、`Esc` 关闭，可跳转页面、切换深浅色主题、切换界面语言、开关减少动态效果、直达 12 种创作方式与最近作品；内建闭环 Tab 焦点陷阱，打开与关闭零位移动画。
- 顶栏「减少动态效果」快捷开关（与命令面板命令同源），采用双通道减少动态机制：操作系统 `prefers-reduced-motion` 与应用内开关（本地持久化，重启保留）任一开启即生效。
- 项目设置页新增分区快速定位导航（对话界面 / Agent Skills / 提示词 / 模型路由 / 联网研究 / 通知渠道 / AI 检测），采用 `scrollIntoView` 滚动定位而不改变 hash 路由。
- 章节编辑器新增上一章/下一章切换（快捷键 `[` / `]`，仅激活页生效）、`Ctrl+S` / `Cmd+S` 保存快捷键与黑体/宋体稿面切换；书内上下文条采用统一页面页签。
- 新增设计规范文档（`DESIGN.md`）、Skill 取舍分析、全量功能与入口对照清单、前后对比截图与本地对比页面、性能对比报告。

### 优化
- **视觉降噪与去模板感**：全项目去除毛玻璃（`backdrop-blur`）、大面积渐变、卡片套卡片、左侧彩色竖条、装饰性圆点与常驻扫光动画；状态表达改为文字颜色与紧凑方形语义徽标；标题统一为清晰现代黑体层级，阅读/稿面正文保留宋体阅读选项。
- **外壳与导航重构**：232px 可折叠至 60px 左侧主导航（主任务区固定、作品/会话树独立滚动、工具箱与项目设置固定底部）、48px 顶栏（快速跳转、创作现场、反馈与支持、减少动态、语言切换、主题切换）；书内顶部采用下划线上下文页签。
- **书架与章节账本**：书架改为 CSS Grid 行账本（长书名省略、题材/章数/状态/操作列对齐、Portal 菜单、实时日志井、分页 sentinel）；章节详情保留全项目唯一原生 `<table>` 账本并精简首行操作与「创作工具」下拉。所有 Markdown 表格（对话 Streamdown、设定文件、日志流、创作现场预览）统一以 CSS Grid `div` 网格渲染，避免隐藏常驻页干扰全局表格选择器。
- **创作核心链路**：对话创建/书内对话消息流、3 个灵感入口、Skill 选择浮层、模型选择下拉、工具执行步骤与确认卡、剧情多线推演分支卡片、章节工作台面板全部按统一令牌重排，完整保留输入法组合键守卫、草稿队列与 SHA-256 冲突保护。
- **模型与系统页面**：服务商管理（配置来源卡、本机 Agent 内核面板、分组搜索与快捷链接、封面模型配置折叠区）、服务商详情（含本机 Agent 详情页）、环境诊断（自检）、守护进程控制、日志控制台（单行紧凑网格、纯文字等级筛选、无圆点实时状态、三通道禁用与焦点归还确认弹窗）、性能诊断（发线分隔耗时条与 KV 对齐）统一重排。
- **工具与影游页面**：表单建书、设定文件（真相文件）、数据分析、题材/文风/翻译/导入（5 个内部标签保留）/市场雷达（仍为手动扫描）/语言选择页、互动影游玩法与剧情树/流程图/创作向导（步骤条去圆点与失效标记改为「待更新」文字提示，流程图配色改用设计令牌）、HUD 与产物抽屉全面统一。
- **无障碍（AX）**：全局非层叠 `:focus-visible` 焦点环（不被 `outline-none` 覆盖）；组合输入框采用容器 `focus-within` 下划线焦点指示；书侧栏拖拽柄支持键盘方向键调宽（`role="separator"` + `aria-valuenow`）并补全窄屏抽屉与图标按钮可访问名称（避开与章节「编辑/保存」撞名）；Base UI 菜单补 `data-highlighted` 键盘高亮；日志清空弹窗自动聚焦取消按钮、Tab 闭环并归还焦点。
- **减少重绘与动画开销**：移除 `Shimmer` 无限扫光位移（改静态文字色），关闭工具/思考折叠的滑入滑出动画，React Flow 路径流动动画与所有动画在减少动态双通道下自动停用；键盘导航切页（`.kbd-nav`）零过渡动画。
- **静态代码质量审查**：在相同 8 个基准文件上，Hallmark `sloplint` 失败项由基线 70 项降至 1 项（仅剩要求首行写 Hallmark 品牌印章注释的专有门禁与 1 项类名启发式提示），no-slop-design `slop_lint.py` 由基线 C 级提升至 **A 级（0 findings）**。

### 修复
- 修复创作向导（`#/studio/film/:id`）内嵌高度使用 `h-screen` 导致底部区域被应用外壳裁切的问题（改为 `h-full min-h-0` 闭合高度链）。
- 修复步骤数字徽标使用无效 Tailwind 类 `border-current/40`、`border-current/80` 导致边框不渲染的问题。
- 修复命令面板/对话框在键盘 Tab 循环下可能越过不可见焦点哨兵进入背景按钮的可达性缺陷。
- 修复诊断页在 `App.tsx` 中外包缺少统一页面内边距与最大宽度的问题（改为与其他流动页一致的 `flowPad`）。
- 清理部分暗色/浅色下对比度不足或破坏主题一致性的硬编码 Tailwind 调色板状态色（如浅色下不可读的 `text-emerald-300`）与流程图硬编码 hex 颜色（改为随浅/深色主题解析的 CSS 变量）。
- 补全中文输入法组合键（`isComposing` / `keyCode === 229`）守卫覆盖至侧栏会话重命名、快速跳转命令面板、全局快捷键与章节阅读器，并修复保活隐藏态下章节页 `[` / `]` 快捷键误触发问题。

### 已知问题（含上游 v1.3.1 既有问题，未在本次数据层零改动范围内修改）
- **上游既有：剧情树保存/流程图「加节点」后界面不及时刷新（Playwright e2e `authoring.spec.ts`、`flow-editor.spec.ts` 共 2 项失败）**：v1.3.1 原版中 `StoryGraphTree.saveNode` 与 `FlowView.post` 使用裸 `fetchJson(POST)` 不广播缓存失效，随后调用 `useApi.refetch()` 未传 `{ force: true }`，命中 `use-api.ts` 的 30 秒 TTL 缓存而未重新请求服务端（保存本身已 200 写盘，刷新浏览器页面后可见最新数据；拖拽节点持久化用例通过）。已通过在独立目录运行**未修改官方 `source.zip`** 的 A/B 对照实验与网络 trace 证实为原版既有行为（原版同样 2 项失败、逐字相同的报错；点击加节点后磁盘图已为 3 节点而浏览器未发出后续 GET），证据见 `docs/e2e-pristine-cache-bug-trace.json` 与测试报告。本次严格遵守数据获取层与业务 handler 零改动边界，未修改 `use-api.ts` 或相关保存逻辑。
- Windows Playwright e2e：13 个 spec 文件共 15 个测试函数中 **13 通过、2 失败**（上述 2 项上游既有失败）；影游列表、创作向导流转、试玩分支与结局变量、条件选项隐藏、剧情校验面板、分析面板、导出 HTML/JSON/Ink、节点配图、拖拽位置持久化、AI 对话提案确认流等其余 13 项全部通过。官方 `acceptance-v131`（mock-agent 12/12）与 `smoke-windows`（全部通过）全绿。
- Windows 非管理员权限下 Core `skill-agent-tool.test.ts` 的 2 个软链接（symlink）用例因系统 `EPERM` 权限限制失败（与 v1.3.1 基线 1856/1858 完全一致）。
- Claude Code、Gemini CLI 未在本机安装实测；真实付费模型未消耗费用，模型链路采用官方模拟内核与本地协议桩验证；线上更新服务器（`https://update.fossradar.com`）与商业代码签名证书未接入（保持官方 `auto` 通道配置，本机包未商业签名，Windows SmartScreen 可能提示）。
- `useApi` 30 秒缓存意味着跨页直接跳回部分刚保存的表单列表时可能短暂显示缓存快照（与 v1.3.1 行为一致）。

### 迁移与回滚方式
- **数据与作品完全兼容**：本版本未改动 `book.json`、`chapters/index.json`、`story/` 真相文件、`inkos.json`、数据库/索引结构、草稿格式（`.inkos/desktop-drafts`）或任何后端写入逻辑。旧作品库可直接打开，无需迁移步骤。
- **安装版升级与并存说明**：安装程序沿用与 v1.3.x 相同的用户级安装标识（`oneClick: false`），运行安装版会自动替换同用户下先前通过安装版注册的旧版安装目录，但不删除用户作品数据（`deleteAppDataOnUninstall: false`）。如需与旧版并存，请直接使用便携版运行。
- **便携版并行使用**：便携版 `Yanzhou-Studio-1.4.0-auto-win-x64-portable.exe` 与 v1.3.1 便携版可放在不同目录并行存在；若两者同时运行，因默认数据目录均为 `%APPDATA%\YanzhouStudio` 且受单实例锁约束，第二个进程会退出并激活已有窗口（与原版一致）。需要完全独立测试时可加参数 `--data-dir=<自定义目录>` 指定独立数据目录。
- **自动更新通道说明**：本次交付保持官方 `auto` 更新通道（`edition.json` `channel: "auto"`，更新地址 `https://update.fossradar.com`）。`latest.yml` / `latest.json` 已按 v1.4.0 生成；若不搭建分发服务器，请直接下载便携版或安装版使用，切勿将本地 `latest.json` 误当作已上线的服务器更新票证。
- **回滚到 v1.3.1**：直接运行官方 v1.3.1 安装包覆盖安装（或换用官方 v1.3.1 便携版）即可回到原版界面；因未修改数据格式，回滚后作品、草稿与模型配置照常读取。建议回滚前先关闭应用并备份 `作品库` 目录。

---
## 砚舟小说工作台 v1.3.1（2026-12-30）

### 新增
- Codex 官方 app-server 长连接适配器（默认推荐，cli 作为回退）：支持 model/list、真流式正文、公开思考摘要、真实用量与上下文窗口、官方 5h/7d 账户额度（严格脱敏）与 turn/interrupt 安全中断。
- 统一动态 8 项能力声明层、零 Token probeCapabilities()、getQuota()、getDiagnostics() 与无副作用 test()。
- 内置性能诊断页（#/diagnostics，GET /api/v1/diagnostics）：可见时每 3 秒采集脱敏指标。
- 创作现场增强：64 KiB 实时流式正文缓冲与 task:preview SSE、Markdown 渲染/原文切换、产物分类筛选、修订前后 diff 与逐段采纳（expectedHash）、新版 story/roles 子目录兼容、稳定产物 ID、悬浮「回到最新」、查看对应日志、检查点恢复（resume/retry）、<1024px 分页标签布局。
- 重构独立验收框架：acceptance-v131.cjs（零预置任务、动态倒序校验词、多内核遍历、5 视口裁切检测）与 negative-acceptance-test.cjs（19 项负向测试）。

### 修复
- 首次使用启用本机内核后常驻对话页未同步刷新模型列表（use-api.ts 失效 /api/v1/services/models*、LocalAgentPanel 刷新 useServiceStore、ChatPage /services/config 改用 useApi、action.ts !selectedModel 同步更新错误状态）。
- GET /api/v1/model-status 对同步 getQuota() 返回值安全包裹，消除 HTTP 500。
- DiagnosticsPage 字段映射、LocalAgentPanel 能力徽标属性、LiveStudio 产物标签换行。
- 本机 Agent / Core LLM：B-01/B-03/B-07/B-11、pi-stream 前缀缓冲与 cancelled→aborted、provider <think> 尾缓冲与 Anthropic max_tokens、agent-session 活跃运行防回收与 signal 取消。
- 状态/可靠性/日志/安全：atomicWriteFile 全量原子写入、只读 GET /books/:id 不写盘、损坏 JSON .corrupt.<ts>.bak 备份、reject 单书锁与草稿清理、baseSha256 草稿冲突与 expectedHash（409）、task-store 长中文文件名哈希、log-store 水合防重复 seq / instanceId / EBUSY 重试 / 清空删轮转 / 脱敏扩展、server.ts 实例隔离 / 路径遍历修复 / 移除 ?apiKey=、updater.cjs HTTPS 与来源校验。
- 性能：修复 Dashboard 误卸载与全部常驻页缺少 active 门控、根外壳隔离 SSE 风暴、pageScrollRefs 泄漏、移除外网字体与全屏 feTurbulence、长篇章节 50 行分页、Sidebar 宽度与题材中文化。

### 性能（Windows 11，50 本 + 200 章，无帧节流）
- 书架 API：245.7ms (v1.2.1) → 21.9ms (v1.3.0) → 12.8ms (v1.3.1，-94.8% vs v1.2.1)。
- 长篇详情 API：31.0ms → 69.9ms → 31.4ms（-55.1% vs v1.3.0）。
- 稳态 200 次切页 P95：R1 201.5 → 252.7 → 92.6ms（-63.4% vs v1.3.0）；R2 162.9 → 195.8 → 85.4ms（-56.4% vs v1.3.0）。
- 6 路由含日志与表单 P95：R1 316.3 → 76.3ms（-75.9%）；R2 258.9 → 78.4ms（-69.7%）。
- 进程树 RSS：1,079.7 → 1,081.9 → 742.0 MB（-31.4%）；编辑输入 P95：22.5–25.1ms。

### 已知问题
- 跨内核从 Codex 切换到其他内核后额度缓存残留显示 Codex 6%/9%（V131-FOLLOWUP-01）；安装包未商业签名；Windows 无管理员权限下 skill-agent-tool.test.ts 2 项软链测试 EPERM；Claude Code/Gemini CLI 未安装实测。

## 砚舟小说工作台 v1.3.0（2026-12-30）

### 新增

- 新增全局一级功能「创作现场」：三栏布局（任务列表与真实阶段 / 实时作品预览 / 任务详情与操作），支持停止、重试、从检查点恢复、查看作品、返回对话；重启后识别未完成任务并保留检查点。
- 新增统一模型状态栏（聊天输入区、模型配置、任务详情）：内核、模型、真实执行阶段、思考强度（请求值/内核确认值）、上下文与 Token 用量（内核实际/估算）、账户额度（内核未提供时如实显示）、请求耗时、首段响应耗时。
- 新增统一结构化日志：`log-store.ts` + NDJSON 轮转（2MB × 3 份），日志页支持实时追加、暂停/自动滚动、关键词/等级/模块/任务/时间筛选、复制、导出、清空，并区分加载中/首次无数据/读取失败/连接中断/筛选无结果。
- 新增书架只读摘要缓存（`book-summary-cache.ts`）：不触发状态初始化写盘、单本损坏隔离、并发上限 8、1 秒快照合并。
- 新增任务快照字段（request/phase/progress/model/service/kernel/reasoningEffort/usage/truncated/saveStatus/checkpoint/artifacts）与任务接口：`/api/v1/tasks`、`/api/v1/tasks/:id`、`/api/v1/tasks/:id/preview`、`/stop`、`/retry`、`/api/v1/model-status`、`/api/v1/books/:id/chapters/approve`（批量通过）。
- 本机 Agent：ACP 连接复用（进程与 initialize 只做一次，每轮新建会话）、空闲回收、异常重建；ACP/OpenCode 流式增量、真实 usage/stopReason/kernelSessionId；`max_tokens` 截断保留正文并标注；ACP 思考强度按会话声明传递并区分请求/确认值。
- 前端：常驻应用外壳 + 页面保活（上限 12，固定页不回收）、每页滚动位置记忆、160ms 页面过渡与 120ms 微交互、`prefers-reduced-motion` 降级、全局 Toast 提示、顶栏/侧栏运行中任务徽标。

### 修复

- 快速切章丢失最后 600ms 输入；正式保存期间继续输入丢失；撤销修改恢复旧草稿（草稿保存改为有序队列 + 修订号 + 卸载/切页立即冲刷）。
- 截断输出被当作完整结果；`chatCompletion` 本地通道保留截断信息。
- 过期 API 响应覆盖最新数据（请求序号 + 路径绑定 + AbortController + 去重 + LRU 缓存）。
- 单本作品损坏拖垮书架；批量审核重复刷新；多个 SSE 事件同时到达漏处理；首次 SSE 事件丢失。
- 对话创建与表单创建切换丢内容；后台创建完成强制跳转；创建等待 240 次轮询改为 SSE + 指数退避（15 分钟上限）。
- 中文输入法回车误发送、草稿会话双击重复发送、停止后迟到响应写成失败、确认卡失败后永久锁死、后台任务期间误禁用其它确认卡。
- 已启用本机内核无法修改模型、模型配置变更后页面不刷新、书详情设置覆盖不同步/清空变 0。
- 9 个工具页面刷新/后退丢页、非法 percent-encoding 白屏、侧栏展开会话记录误跳转、读取失败被吞。
- 思考分片晚到被丢弃、`thinking:end` 未关闭、`finalizeStream` 未重算；服务重启后未完成任务永久运行中；任务快照并发写覆盖。
- 日志页一直为空（读写来源不一致且吞异常）；单章 approve 不存在章节返回成功；同标题并发建书状态错乱；`.glass-panel` 无效 CSS。

### 性能（真实 Electron 打包程序，50 本 + 200 章测试库）

- 冷启动 1,978ms → 1,365ms；书架接口 42.9ms → 13.7ms；输入反馈 P95 41.5ms → 22.7ms；切页 P95 156.3ms → 145.1ms；100 次切页 API 请求 120 → 22。
- 本机 Agent 模拟 ACP：首段正文可见 886–933ms → 首次 75ms / 连接复用后 3ms（内核 800ms 后才结束）。
## 砚舟小说工作台 v1.2.1（2026-12-30）

### 修复

- 修复 `isLikelyFailedToolResult` 误判：此前会扫描工具结果全文中的“失败/error/failed”等词，导致本机 Agent 通过对话创建作品时，只要 `propose_action` 成功确认卡的简介里出现“调查失败”等创作用语，就被当成工具失败并返回 502 `AGENT_ACTION_NOT_EXECUTED`。现在以工具执行状态为准，`propose_action` 的成功结果不再做全文关键词匹配。
- 修复/完善本机 Agent 对话创建的参数规范：工具协议补充 `propose_action`（`create_book`）的 schema 示例，明确 `createBook` 只包含 `title/genre/platform/language/targetChapters/chapterWordCount`，不要加入 `blurb` 等 schema 外字段，故事简介写入 `instruction`。

### 优化

- 新书创作体验升级：
  - 对话创建页新增顶部模式条与「用表单精确创建」入口；空状态改为「从一个想法开始」，提供都市悬疑/近未来科幻/日常治愈 3 个灵感卡，**点击只填入输入框，不自动发送**，并显示当前模型。
  - 输入框提示改为「描述你想写的故事：题材、主角、核心冲突…」，降低首次使用门槛。
  - 新增 `/book/new/form` 结构化创建表单：可精确填写书名、题材、平台、目标章数、每章字数和故事简介；当默认模型为本机 Agent 时，表单隐藏 AI 草案助手并显示「本机 Agent 直连创建」说明，直接调用本机内核完成规划与基础设定。
  - 表单页提供「改用对话创建」按钮，两种创作方式可随时切换。
- `desktop/smoke-windows.cjs` 新增 `--no-model` 模式：不调用任何真实模型/本机 Agent，仅验证界面、旧作品库兼容、草稿自动保存/恢复与导出，便于不消耗模型额度时做回归。

### 测试结果

- Studio 全量测试：64 个测试文件 / 609 项通过（新增工具失败判定、本机 Agent 对话提案、创建表单路由等测试）。
- Core 受影响测试：5 个测试文件 / 160 项通过。
- 1.2.1 `auto` 打包（纯 ASCII 构建/输出路径）：通过，产出 `Yanzhou-Studio-1.2.1-auto-win-x64-setup.exe` 与 `Yanzhou-Studio-1.2.1-auto-win-x64-portable.exe`；`app.asar` 含 `local-agent-presets.cjs`、`edition.json`（`auto` / `https://update.fossradar.com` / `1.2.1`）、会话草稿与最新前端资源。
- 安装版 `--no-model` GUI 回归：通过（约 16s，不调用任何真实模型/本机 Agent）：工作台启动、无新手模式、旧作品库读取、新书对话空状态与 3 个灵感卡填词、表单切换、本机 Agent 表单直连说明（隐藏 AI 草案助手）、章节草稿自动保存/退出重启恢复/保存、UI 导出 TXT+Word、下载导出校验。
- 便携版 `--no-model` GUI 回归：通过（约 25s，不调用任何真实模型/本机 Agent），覆盖同上链路。
- 说明：1.2.1 的修复与界面改动仅通过单元测试、类型检查、构建与 `--no-model` GUI 回归验证，**未调用 Codex 或其他真实模型**，避免消耗用户额度；本机 Agent 真实创作链路的最后一次实测来自 1.2.0（Codex/DSH/OpenCode/Antigravity 等见 1.2.0 条目）。

### 已知问题

- 与 1.2.0 相同：安装包无商业签名；Claude Code/Gemini CLI 未真实安装验证；DSH 长文本创作可能较慢；1.2.1 未新增真实模型调用验证，依靠单元测试与无模型 GUI 回归验证界面与流程。

### 升级与回滚注意事项

- 由 1.2.0 原地升级到 1.2.1，不会清空 `%APPDATA%\YanzhouStudio\作品库`；`v1.2.0` 发行目录保持不变。
- 使用真实本机 Agent 创作仍会消耗对应内核账号的额度；本次 1.2.1 回归未调用 Codex。

## 砚舟小说工作台 v1.2.0（2026-12-30）

### 新增

- 本机 Agent 内核升级为一等模型服务（`service: "local-agent"`），无需填写 API Key：
  - 自动探测本机已安装并登录的 DeepSeek Harness（DSH）、OpenCode、Codex、Antigravity（agy）、Claude Code、Gemini CLI，以及「选择本机程序...」支持的自定义 CLI / ACP 程序。
  - 在「模型配置」页新增「本机 Agent 内核」面板，支持一键启用、设为当前默认模型、测试连接，并显示实际检测到的程序路径、可用模式、模型候选与隐私/计费说明。
  - Core 的普通补全通道（`chatCompletion`）与 Agent 对话通道（`guardedPiStream`）均支持本机 Agent；Studio 的模型列表、默认模型、服务探测、健康检查（Doctor）同步支持。
  - 新增 DSH 与 OpenCode 预设：DSH 通过 `ELECTRON_RUN_AS_NODE=1` 运行内置 CLI，使用 ACP JSON-RPC 或 headless `--json`，并生成 `--patch` 让 headless/ACP 复用桌面端已登录的 DeepSeek 账号；OpenCode 支持 ACP 与 `run --format json --standalone`；Codex、Antigravity、Claude Code、Gemini CLI 使用各自无界面参数。
  - 大提示词（20–60KB）通过 stdin 或 ACP JSON-RPC 传输；统一处理超时、取消、非零退出、输出上限与多种 JSON/NDJSON 输出解析；ACP 权限请求默认拒绝。
- 新增反馈邮箱 `contact@fossradar.com`：主界面顶栏「反馈与支持」、侧边栏「问题反馈」、仪表盘页脚与桌面菜单「帮助 → 问题反馈...」均支持直接唤起邮件客户端。

### 优化

- 前台统一使用「砚舟小说工作台」品牌：主界面、侧边栏、页面标题、错误/提示文案、系统提示词与工具描述不再出现 InkOS 字样；仅在桌面「帮助 → 关于与许可证」、`LICENSE` 以及内部包名/协议头/路径/配置键中保留必要标识。
- 模型配置页、服务详情页与模型选择器的「本机 Agent 内核」入口在 Web/非桌面环境静默隐藏或给出温和提示，不显示通用 API Key 表单。
- `desktop/prepare-package.cjs` 显式打包 `local-agent-presets.cjs`，并更新 1.2.0 版本号与构建说明；`desktop/快速上手.txt` 重写为本机 Agent 优先的 1.2.0 使用说明。

### 修复

- 修复旧版本本机 Agent 仅支持 Codex/Antigravity 自定义路径、提示词只能走命令行参数、缺少取消/超时/结构化输出解析的问题。
- 修复服务端错误文案与任务中断提示仍使用旧品牌/旧服务名称的问题。
- 更新 Studio 测试中模拟 `@actalk/inkos-core` 的 mock，补齐本机 Agent 注册与常量导出，避免服务端测试因缺少导出失败。

### 移除

- 删除新手模式：移除 `DesktopWelcome` 页面、顶部「新手创作」按钮、启动时的新手流程拦截，以及 `desktop-guided.ts`、`guided-budget.ts` 与相关导出/引用；桌面端启动后直接进入主工作台。
- 移除「免密钥演练」「新手创作」等用户可见文案与对应自检提示；1.2.0 正式发行包只构建自动更新版（`auto`），`standard` 仍保留在构建脚本中供后续使用。

### 测试结果（实测）

- `node desktop/smoke-local-agent.cjs <临时目录>`：通过。覆盖 CLI stdin、`{prompt}`/`{model}`、>30KB 大提示词、ACP、模型选择、超时/取消、错误退出、输出上限、多种输出解析、`discover`、`configure(auto,dsh,opencode,antigravity,custom)` 与旧配置兼容。
- 本机真实内核调用（`node desktop/smoke-local-agent-real.cjs`，实测日期 2026-12-30）：DSH ACP ~6.3s、DSH headless ~8.1s、DSH 30KB 提示词 ~6.0s、OpenCode ACP ~5.2s、OpenCode CLI ~5.7s、Codex ~7.5s、Antigravity ACP ~9.0s、Antigravity CLI ~11.1s，均真实返回 `OK`；Claude Code 与 Gemini CLI 本机未安装，仅由 mock 覆盖参数与解析。
- 真实创作链路（Codex 通过 `local-agent` 模型服务）：完整 `initBook` 135s；`writeNextChapter` 255s；作品基础设定与章节成功落盘（章节 710 字，审阅发现问题并按既有流程标记 `state-degraded`，未阻断保存）。
- `node desktop/smoke-updater.cjs`：通过（SemVer、自动更新版元数据、本地模拟更新服务端、更新口令校验与 SHA-256 校验）。
- Studio 全量测试：64 个测试文件 / 604 项通过（含本机 Agent API、章节草稿、LocalAgentPanel、反馈入口、服务详情和既有服务端测试）；Core 受影响测试：5 个测试文件 / 160 项通过。
- 1.2.0 `auto` 打包（构建/输出目录使用纯 ASCII 路径以规避 NSIS 中文路径问题）：通过，产出 `Yanzhou-Studio-1.2.0-auto-win-x64-setup.exe`、`Yanzhou-Studio-1.2.0-auto-win-x64-portable.exe`、blockmap 与源码包；解包确认 `app.asar` 含 `local-agent-presets.cjs`、`edition.json`（`auto` / `https://update.fossradar.com` / `1.2.0`）及章节草稿接口。
- GUI 实测（Windows 11 实机，Codex 真实本机内核）：
  - 安装版：静默安装到 `D:\yz-install-1.2.0` 成功；完整 `smoke-windows.cjs --agent=codex` 通过（总耗时约 525s：工作台启动、无新手模式、反馈邮箱、旧作品库兼容、启用本机 Agent 并真实测试连接 12.6s、续写下一章 492s、草稿自动保存、退出重启恢复并保存、UI 导出 TXT 与 Word、下载导出校验）。
  - 便携版：完整 `smoke-windows.cjs --agent=codex` 通过（总耗时约 526s：中文/空格路径启动、旧作品库兼容、启用本机 Agent 并真实测试连接 12.3s、续写下一章 485s、草稿自动保存、退出重启恢复并保存、UI 导出 TXT 与 Word、下载导出校验；NSIS 自解压包装器不参与第二进程退出探测）。

### 已知问题

- 安装包暂无商业代码签名证书，Windows 首次打开可能弹出 SmartScreen 提示，需核对来源与 SHA-256 后选择「更多信息 → 仍要运行」。
- Claude Code / Gemini CLI 未在本机真实安装验证；仅使用官方 CLI 参数实现并由 mock 覆盖。
- DSH ACP 在本机短提示词与 30KB 提示词调用正常，但长文本创作链路耗时明显高于 Codex，实测时可能超出 300 秒默认超时；1.2.0 的长文本 GUI 实测使用 Codex。若 DSH 长任务超时，可在「本机 Agent 内核」改用 Codex/OpenCode，或为 DSH 选择更快的账号模型。
- Windows 10 实机兼容性、以及线上 `https://update.fossradar.com` 部署 1.2.0 后的端到端更新下载未在本次构建机验证；安装包、源码包与校验值需由分发方上传到更新服务端。

### 升级与回滚注意事项

- 用户作品库仍位于 `%APPDATA%\YanzhouStudio\作品库`，升级到 1.2.0 不会清空作品；旧版布局作品（如 `story_bible.md`、`volume_outline.md`、`character_matrix.md`）可继续读取与续写。升级前仍建议使用「作品 → 备份作品」。
- 更新口令校验与 SHA-256 校验逻辑未改动；1.2.0 仅发布 `auto` 版安装包/便携版，v1.1.0 发行目录保持不动。
- 需要回退时，先备份作品并退出工作台，再重新安装/运行旧版本；`local-agent.json` 为新增可选配置，删除后重新启用内核即可，不影响作品数据。

## 砚舟小说工作台 v1.1.0（2026-12-30）

### 新增

- 支持一次构建双发行版：`standard`（买一次当前版本 / 单版买断版）与 `auto`（自动更新版），同步区分安装包与便携版文件名及菜单入口。
- 自动更新版新增内置更新器（`desktop/updater.cjs` 与独立更新窗口 `desktop/updater-ui.html`），对接 `https://update.fossradar.com`：
  - 支持启动静默检查新版本、手动「检查更新」、跳过指定版本。
  - 支持「设置更新口令」验证（按口令与设备配额授权下载，未填写口令不影响本地离线创作）。
  - 支持软件内带进度条下载、强制 SHA-256 完整性校验、安装版一键启动覆盖安装、便携版保存到同目录并定位文件，以及直接获取对应 AGPL 源码包链接。
- 打包脚本 `desktop/package-windows.ps1` 新增 `-Edition (standard|auto|all)`、`-Version`、`-UpdateBaseUrl` 参数。

### 优化

- 更新 `desktop/快速上手.txt` 与 `desktop/BUILD.md`，补充单版买断版与自动更新版的升级说明与双版本构建命令。

### 测试结果（实测）

- `node desktop/smoke-updater.cjs`：通过（SemVer 版本比较、`edition.json` 加载、本地模拟更新服务端校验与 SHA-256 校验）。
- `node desktop/smoke-windows.cjs`（Windows 11 实机运行 `1.1.0` 自动更新版解包 EXE）：通过（中文路径启动、单实例锁、免密钥演练规划/写作/审阅/修订/通过、TXT/Word 导出、草稿自动保存与重启恢复）。
- 双版本打包 `desktop/package-windows.ps1 -Version 1.1.0 -Edition all`：通过，产出 4 个 Windows x64 EXE（`standard` 安装版/便携版、`auto` 安装版/便携版）。

### 已知问题

- 安装包暂无商业代码签名证书，Windows 首次打开可能弹出 SmartScreen 提示，需点击“更多信息 → 仍要运行”。
- Windows 10 实机兼容性及线上真实 `https://update.fossradar.com` 部署后的端到端下载需在域名部署完成后实测确认。

### 升级与回滚注意事项

- 用户作品库独立保存在 `%APPDATA%\YanzhouStudio\作品库`，从 `1.0.0` 覆盖安装到 `1.1.0` 或回退到 `1.0.0` 均不会删除作品数据；升级前仍建议通过「作品 → 备份作品」备份。

## v1.8.0

### Release Focus

统一 Pi Agent Harness 与专业创作内核：Studio Chat、TUI、外部 Agent 和各类作品生产 worker 现在共享同一套 pi-agent 工具循环、结构化 action/result、Skill 绑定、检索与运行观测。Pipeline 保留为确定性生产能力，不再与 Agent 形成平行的自然语言决策系统。

### Agent Harness And Skills

- 新增统一 production harness，长篇、短篇、剧本、分镜、互动影游、Play 和翻译共用运行快照、观测、取消、恢复与原子提交语义
- 内置 15 个标准 `SKILL.md` 专业能力包，覆盖长篇写作 / 审稿、商业短篇、Play、剧本、分镜、互动影游、翻译、拆稿、市场研究、导入、封面和语义去 AI 味
- Production worker 在 pi-agent harness 内按作品类型绑定专用 Skill；复用 Skill 架构和执行底座，不把长篇提示词机械复用到其他作品类型
- Agent 调用轨迹新增标准化 run / tool / model 元数据，便于观测 kkaiapi 等模型调用、工具结果和真实完成状态

### Context, Retrieval, And Persistence

- 新增统一 SQLite FTS5 / BM25 本地检索内核，故事记忆、材料库和 Skill 参考资料共享可重建索引，原始文件继续作为权威来源
- 新增书籍参考资料绑定：材料可按用途绑定到具体书籍，在 Planner / Composer / Writer 等任务中按需检索相关段落
- 新增安全章节工作区和原子文件集提交；正文、状态、伏笔和运行快照校验通过后一起落盘，避免状态已消费但正文未保存
- 加强过期章节状态恢复、长篇上下文编排和 inactive stream 处理，减少旧状态、旧工具结果或无界等待污染当前生产

### Production And Workbench

- 多章写作作为一个后台任务顺序执行，保留取消、进度和失败恢复，不通过并发写入绕过单书锁
- Short、剧本、分镜、互动影游、Play 与翻译补齐统一 Skill、字数观测、状态快照和长输出完成策略
- Studio 新增安全章节重写工作区，展示候选文本、审稿问题与是否落盘；宽屏章节预览、外部母本导入和动态模型目录同步完善
- 新增 LM Studio 本地模型服务；支持持久化用户发现 / 添加的模型 ID、自定义封面 Base URL 和更可靠的流式首 Token / 空闲超时
- TUI 新增明确的 `/new`、`/short`、`/play`、`/cover`、`/write` 入口，结构化 `/confirm` / `/cancel`，会话级 `/model` 与终端明暗背景自适应；自由文本继续交给 Agent 理解
- 项目最低运行时提升到 Node.js 22，CI / Release 矩阵同步为 Node 22 / 24

## v1.7.2

### Release Focus

Agent Skills 兼容与单一 Skill 内核更新：InkOS 现在直接读取标准 `SKILL.md` 能力包，Chat Agent 可以根据用户意图自主调用，也可以由用户通过输入框 `+` 按钮或 `@skill-id` 强制启用。旧的 InkOS 私有 Skill 协议、关键词触发器和并行上下文规划器已被完整替换，不再叠加两套实现。

### Agent Skills

- 新增基于 pi-agent 工具循环的 `use_skill`：模型先读取可用 Skill 的名称与描述，再通过结构化工具调用激活所需专业能力
- Studio 支持导入包含 `SKILL.md` 的完整文件夹，静态参考资料会一并保存到项目 `.agents/skills/`；外部脚本不会被自动执行
- 支持项目 `skills/`、`.agents/skills/`，以及用户级 `~/.agents/skills/`、`~/.openclaw/skills/` 等标准位置
- 用户可在 Chat 输入区选择并强制启用 Skill；一次性意图激活不会永久污染后续会话或切换书籍后的上下文
- Studio 项目设置统一展示 Skill 来源，并支持删除项目导入的 Skill；删除后立即从 Agent 与选择列表中移除

### Compatibility

- 删除旧 `.inkos/skills` 私有加载路径，以及 `whenToUse`、`promptPacks`、`toolHints`、`contextNeeds` 等 InkOS 专用字段
- 提示词包继续由 Studio“项目设置 → 提示词”独立管理，不再伪装成 Skill 能力
- 旧 Skill 请迁移为标准目录：保留 `SKILL.md` 与静态参考资料，通过 Studio 重新导入或放入 `.agents/skills/`

## v1.7.1

### Release Focus

剧情多线推演与不中断的 Studio 协作更新：长篇作者可以在落笔前生成、横向比较并核验多条非正史未来分支；选择分支只保存候选计划，不改正文、大纲或正史。同时，写章等生产任务进入后台任务系统，用户可以继续聊天、刷新恢复进度、重试失败消息，并获得更可靠的任务与数据边界。

### Major Features

- 新增长篇剧情多线推演：基于当前正史生成 2-5 条隔离分支，比较未来章节节拍、人物决定、预计变化、风险、作者意图匹配度和不确定项
- Studio Chat 新增横向分支比较卡，可采用候选、重新核验过期推演；采用后只写入 `selected-branch-plan.md`，不会修改正文、设定、大纲或运行时正史
- CLI 新增 `inkos forecast create / show / select`，与 Core 的推演 schema、存储、上下文指纹、agent 和 runner 共用同一套非正史边界
- 新增整书备份 / 恢复与最新章节安全删除；删除章节时同步回滚章节状态，避免正文和运行时状态错位

### Collaboration And Task Reliability

- `write_next` 接入 Studio 后台任务系统；生产任务运行时仍可继续对话，不再用一个长请求占住整个 Chat
- 任务进度按 execution id 归属并持久化，刷新后可恢复正确任务卡；终态快照不会提前关闭仍在流式输出的聊天
- 新增失败消息重试、会话删除时中止对应生产任务、服务重启后清理僵尸任务快照等恢复路径
- 单任务槽改为原子预留；生产期间阻止冲突的书籍写操作，同时允许只读工具和剧情推演继续工作
- 修复直接调用终态工具后，刷新会话可能丢失工具卡的问题；完成态继续以真实 tool result 为准

### Data Safety And Compatibility

- 章节局部修改会同步维护章节索引字数，避免正文已变而统计仍停留在旧值
- 修复短篇确认与 runner 的长度校验不一致，并让短篇输出语言服从用户本轮要求
- 修复切换或回放任务快照时复活旧 Play 选项、删除会话后继续追加 transcript 等边界问题
- 更新 Xiaomi MiMo API 端点，并改进 Studio 事件归类，避免无 task id 或会话压缩事件污染后台任务卡

## v1.7.0

### Release Focus

多语言创作与长任务可靠性大版本：新增完整的长文翻译 / 本地化工作流，并把英文能力扩展到短篇、剧本、分镜、互动影游、Studio 与 CLI。与此同时，Chat 导入已有小说、可配置审稿修订、写锁自动恢复和中断信号传递，让长篇协作与跨平台运行更稳定。

### Major Features

- 新增翻译 / 本地化工作流：支持导入 EPUB、文本型 PDF、TXT 和 Markdown，按章节与语义段翻译，维护术语表并执行章节审校，可导出 TXT、Markdown 或 EPUB
- Studio 新增翻译工作台：可使用自然语言填写任意源语言 / 目标语言，创建项目、运行翻译、在网页内对照查看原文与译文、阅读审校报告并导出完整文件
- CLI 新增 `inkos translate init / run / export`；Studio Chat 也可通过确认动作创建翻译项目，不要求用户记忆 `zh`、`en` 等语言缩写
- 短篇、剧本、分镜和互动影游管线新增英文提示词分支；Studio 动态界面与 CLI 环境语言回退同步补齐，英文不再只是外层 UI 翻译
- Chat 新增 `import_chapters` 工具：可把本地文件 / 目录及对话附件中的已有小说导入为真实章节，自动逆向生成设定并重放章节状态；与只保存参考资料的 `ingest_material` 明确分工（#324）

### Collaboration And Control

- 修订判断标准新增 `writing.revisionGate`：支持 strict、lenient、always 三档，并可按项目或单本书覆盖；未落盘时返回前后审稿指标和具体剩余问题（#326）
- CLI 遵守单本书的 `writing.reviewMode`；新增 `inkos auto [book-id] <目标章号>` 连续写作到指定章节（#307）
- 通知渠道支持纯文本格式；`write next / write rewrite / auto / revise / audit` 支持通过 `--notify` 发送完成或失败通知（#308）
- Studio 可默认展开操作详情，read / grep 等工具结果也能直接查看，降低“做了但看不到结果”的不透明感（#306）

### Reliability And Compatibility

- 写锁升级为带所有权、心跳和租约的跨进程锁：同进程遗留锁、进程已退出的锁和过期锁会自动恢复；活跃冲突返回 `BOOK_BUSY`，不再要求用户手工删除 `.write.lock`（#337）
- Studio 中止操作会沿 pi-agent、写作管线和模型请求向下传播，避免界面已停止但后台仍继续写盘
- OpenRouter、NewAPI、kkaiapi、PPIO、硅基流动等动态模型服务不再用静态白名单拦截用户模型；OpenRouter 探测改用长期存在的 `openrouter/auto`（#300）
- MiniMax 默认启用 reasoning 分离，并统一剥离响应开头完整的 think 块，避免思考内容混入章节或聊天正文（#329）
- 上传附件和翻译源文件统一返回 POSIX 项目相对路径，修复 Windows 与其他平台之间的路径不一致

## v1.6.3

### Hotfix

- 修复 `@actalk/inkos@1.6.2` / `@actalk/inkos-studio@1.6.2` 发布到 npm 时 registry manifest 泄漏 `workspace:*` 的问题；Windows / npm 全局升级请直接安装 `1.6.3` 或更新到 `latest`
- 发布校验现在会拒绝 publishable manifest 中的 `workspace:` 依赖，避免同类安装错误复发
- MiniMax 官方 OpenAI-compatible 接入新增 `MiniMax-M3` 模型卡，并对 `MiniMax-M3*` 默认发送 `thinking: { "type": "disabled" }`，减少接口默认返回 thinking 内容的问题

## v1.6.2

### Release Focus

Chat 协作与可调提示词热更新：在 v1.6.0 的互动影游 / Skill 系统基础上，补齐用户上传文件、图片附件、长任务中断、材料归档检索和 Studio 提示词包编辑。核心目标是让 Chat 更像真实创作工作台：能看用户给的材料，能停下长任务，能把外部资料沉淀为可检索参考，也能让用户直接调整关键提示词。

### Improvements

- Studio Chat 支持上传文本 / Markdown / 图片附件；文本材料会进入 LLM 上下文，图片会作为多模态输入传给支持视觉的模型
- 新增长任务中断能力，用户可在 Chat 中主动停止当前 agent turn，避免长任务卡死后只能刷新
- 新增材料归档与检索工具：外部材料可保存到项目材料库，并在后续写作 / 讨论中用 evidence trace 检索引用
- 新增 Studio 提示词包编辑器：在“项目设置 → 提示词”集中查看和调整 longform、Play、互动影游等内置 prompt pack；修改保存为项目级覆盖文件，不改内置默认值
- Runtime Skill 可继续提供 prompt pack、上下文需求和专业规则；提示词包编辑器让这些规则能被人直接检查和微调
- 修复 Studio Chat 旧章修订时丢失本轮对话要求的问题：`sub_agent(reviser)` 现在会把用户本轮“重写 / 重修 / 调整方向”的话作为一次性修订 brief 传入长篇管线
- 修订未落盘时返回更具体的判定信息：展示修订前后 blocking / critical / AI-tell 指标、应用标准和剩余问题，不再只返回笼统的 “kept original chapter”
- 调整疑似章节正文未落盘兜底：不再默认引导“写下一章”，并避免把“第 N 章修改指令 / 重写方案”误判成正文

### Verification Notes

- 真实模型验收：`kkaiapi / deepseek-v4-flash` 能在回答中返回上传 Markdown 的唯一暗号，证明文档内容进入 LLM 上下文
- 真实模型验收：`kkaiapi / gpt-5.5` 能识别上传 PNG 的主体颜色，证明图片附件进入多模态输入链路

## v1.6.0

### Release Focus

互动影游与 Skill 系统大版本：把 InkOS 的创作入口从“小说 + Play”继续扩展到互动影游、剧本、分镜和可插拔专业能力。Studio Chat 现在可以按用户意图调用外部 / 内置 skills，也能在需要真实资料时生成可追溯研究报告，同时修复几类影响长任务继续推进和用户协作编辑的稳定性问题。

### Major Features

- 新增互动影游创作与工作台能力：支持分支剧情、变量 / 旗标、角色关系、结局、节点图片和可导出的交互项目包
- 新增 runtime Skill 系统：内置 / 外部 skill 可被自动匹配或用户强制指定，用于给 Chat / 创作入口注入专业规则、提示词包和上下文需求
- 新增联网研究工具 `research_web`：可用于世界观、年代、职业、地域、市场和事实核查，输出带 sources / queryLog / unknowns / confidence 的 Markdown 参考报告
- Studio Skill UI 支持选择、强制使用和添加外部 skill，让专业能力不再只能写死在系统提示词里
- 剧本、分镜、互动影游入口与 Chat action surface 对齐，重动作继续走确认卡，生成结果可在 Studio 内查看和导出

### Reliability And Fixes

- 修复 `patch_chapter_text` 只能精确命中文本的问题；现在轻微改写的目标段落可用高置信段落定位兜底，仍无法确认时继续明确失败，避免误改
- 修复审计 / 多章操作失败时可能把 `chapters/index.json` 写成空数组的问题；保存层会从磁盘章节文件重建索引，防止已有章节在 UI 中消失
- 修复多渠道同模型切换后会话丢失 bookId 的回归风险，并补充测试锁定 session-bound bookId 传递
- 研究报告保存为 `.inkos/research/` 下的参考材料，不直接污染 story truth、角色卡或正文

## v1.5.0

### Release Focus

InkOS Play 与创作工作台大版本：把 InkOS 从“自动写下一章”的管线工具推进到更完整的 Story Creation AI Agent。长篇、短篇、同人、番外、仿写、续写、封面和开放世界互动开始共享同一套 Studio Chat / CLI / TUI 交互内核，并围绕指令遵循、上下文管理和可视化体验做了系统性整理。

### Major Features

- 新增 **InkOS Play** 开放世界 / 分支互动入口：支持自由动作、可点击选择、世界契约、非固定时间推进、角色 agent、物品 / 证据 / 关系状态、HUD 和自动配图
- Studio 创作入口重组为一等入口：长篇小说、短篇小说、同人创作、番外创作、仿写创作、续写创作、分支互动、开放世界都可从工作台直接启动
- Play 世界状态可视化升级：侧边 HUD 展示世界时间、当前位置、面对对象、持有物、关系和配图；生成图进入对话流，可滚动回看
- 新增 / 完善番外、仿写、续写等创作链路，让已有 IP、设定和文风可以继续派生新内容
- Studio Chat、TUI 和 CLI 统一到 action surface：普通讨论、确认建书、短篇、封面、Play、长篇写章和重写续写不再依赖散落关键词抢跑

### Context And Reliability

- 长篇上下文进入 protected / compressible 分层：作者意图、当前焦点、活跃伏笔等高优先级内容不被静默压掉，旧历史和低相关背景只在超限时做语义压缩
- Composer 增加 outline 段级选择，避免整本设定文件直接撑爆上下文窗口
- 会话恢复改为摘要 + 最近对话，降低旧工具结果和历史消息淹没当前指令的问题
- provider / Studio 主 Chat 出网边界补齐上下文窗口守卫，超限时明确报错而不是等上游 400
- 弱模型格式鲁棒性增强：Planner / Architect 的模型输出协议从脆弱 YAML 前置转向更宽容的 Markdown / 宿主抽取，减少 MiniMax 等模型因格式偏差直接中断
- 审稿、修订和失败态更倾向于暴露真实问题，不再把模型口头声明当成完成结果

### Studio UX

- Studio 左侧导航、Play 对话区、查看世界面板、配图按钮、生成物预览和字体尺寸做了整体整理
- Play 配图支持角色、物品、证据、时刻等对象，图像显示在对话上下文里，不再只作为固定面板预览
- 模型配置、封面服务、聚合 API 入口和错误提示进一步区分：InkOS 执行错误、模型供应商错误和图片生成错误不再混在一起
- README 和 Skill 文档同步更新为 Story Creation AI Agent 定位，并展示 v1.5.0 Studio Play 实测截图

### Bug Fixes

- 修复 TUI / Studio / Chat 多处自然语言入口各自解释用户意图导致的执行不一致问题
- 修复建书不完整时可能被下游当作成功创建的问题，完成态以真实产物和工具结果为准
- 修复 Play HUD 持有物、关系边、状态值本地化、图片展示和选择按钮重复显示等问题
- 修复长篇 writer / reviewer / reviser 在格式解析失败时可能把解析错误误当成正文问题继续改稿的问题
- 修复多个 UI 截图、README 架构图、Kimi 合作展示和 1.5.0 发布图在 GitHub README 中渲染错位的问题

## v1.4.1

### Release Focus

Windows / provider 热修与长篇写作提速配置化：修复 MiniMax 默认端点不通的问题，保留长篇默认一轮自动修稿的速度收益，同时允许项目把自动修稿轮数配置回 3。

### Improvements

- 长篇章节写作的自动审稿修稿轮数新增 `writing.reviewRetries` 项目配置，默认仍为 1；需要更强修稿时可执行 `inkos config set writing.reviewRetries 3`
- Studio 写章链路会读取同一项目配置，CLI 和 Studio 行为保持一致
- README / 开发说明同步 v1.4.1 的 MiniMax 与长篇写作配置变化

### Bug Fixes

- 修复 MiniMax 默认 provider 仍指向已不可用的 Anthropic 端点，导致 Windows 原生环境测试连接失败的问题
- 修复 MiniMax endpoint 元数据覆盖逻辑过宽，可能影响其他服务商路由判断的问题

## v1.4.0

### Release Focus

短篇写作与 Studio Chat 协作大版本：新增公开短篇生产链路、封面制作工具、普通聊天持久化会话和生成物预览，并修复长篇长度归一化可能被输出上限截断的问题。

### Improvements

- 新增独立短篇写作链路：Studio Chat 和 CLI 可生成完整短篇正文、大纲记录、审稿记录、简介卖点和封面提示词
- 新增封面制作能力：支持单独生成 / 重做封面，并在 Studio 消息中直接预览生成后的封面图
- Studio 普通聊天支持项目级持久化 session，刷新或重启后可继续查看、切换、改名和删除会话
- Chat 可直接编辑项目内生成文本产物，适合调整章节、封面提示词、简介等文件后再继续使用 InkOS 写作链路
- 服务配置页新增封面生成配置区，封面文本模型和图片模型分工更清晰

### Bug Fixes

- 修复短篇 / 封面工具执行结果中的图片路径只显示文本、不渲染预览的问题
- 修复 Studio 工具调用详情在消息恢复后丢失的问题
- 修复 `LengthNormalizerAgent` 显式设置 `maxTokens` 可能导致长章节压缩 / 扩写输出被截断的问题

## v1.3.12

### Release Focus

Studio 服务配置体验小版本：把聚合服务入口放到更顺手的位置，补充官网 / 文档 / 模型页快捷访问，并把服务分组文案统一为“聚合 API”。

### Improvements

- Studio 服务列表和服务详情页为重点聚合服务补充外部快捷入口，配置前可直接打开官网、文档和模型列表
- 聚合服务分组标题统一为“聚合 API”，避免误导性表达

## v1.3.11

### Release Focus

Studio 服务与聚合模型接入更新：新增 kkaiapi 服务选项，修复自定义/本地 OpenAI-compatible 服务测试误用兜底模型、API Key 中文字符导致连接崩溃、服务配置删除缺失等问题，并补齐雷达历史、题材管理刷新和长篇多线比例落地。

### Improvements

- 新增 kkaiapi 聚合模型服务选项，Studio / CLI 服务配置可以直接选择并测试
- Studio 新建书籍改走共享对话交互内核，避免建书入口和真实创作链路行为分叉
- 雷达扫描结果持久化为历史记录，Studio 可浏览既有 scan 结果
- 长篇大纲 / 章纲会更明确承接用户设定的多线比例，减少“比例写了但结构里没体现”的情况

### Bug Fixes

- 修复自定义服务连接测试误用全局兜底模型或错误协议，导致 llama.cpp / 本地 OpenAI-compatible 服务被误判不可用的问题
- 修复 API Key 或请求头含中文等非 ASCII 字符时触发 ByteString 转换异常的问题
- 修复 Studio 缺少删除自定义服务 / 模型配置入口的问题
- 修复题材管理保存后文件已生成但 Studio 列表不刷新的问题
- 修复 `hooks.json` 里 hook id 可能出现重复横线或异常标点的问题

## v1.3.10

### Release Focus

建书 platform 热修：修复 `sub_agent.platform` 参数在网页和命令行建书时可能因中文/别名输入触发 schema 校验失败的问题，并把新书创建链路统一收口到合法平台值。

### Bug Fixes

- 修复建书过程中工具调用报 `Validation failed for tool "sub_agent": - platform: must be equal to constant`，导致无法生成书籍文件的问题
- 统一 Studio、CLI、TUI、agent create-book 链路的平台别名归一化，`番茄` / `fanqie` / `番茄小说` 等输入会落到合法枚举
- 对未知平台值降级为 `other`，避免错误平台 id 写入书籍配置后继续影响后续流程
- 更新 README 微信交流群二维码为 13 群

## v1.3.9

### Release Focus

Studio 建书与书籍设置热修：修复新建书籍链路被已有书籍 session 劫持的问题，并恢复可见的书籍设置页入口。

### Bug Fixes

- 修复 Studio 新建书籍 `/new`、`/create` 没有绑定独立 orphan session，导致建书请求可能被当前书籍工作台 session 接管的问题
- 修复建书完成后无法可靠跳转到新书 Chat 工作台的问题
- 恢复书籍设置页路由：`#/book/:id` 继续作为 Chat 工作台，`#/book/:id/settings` 用于修改书籍配置
- 修复 Dashboard 书籍菜单里的“书籍设置”实际打开 Chat 工作台的问题

## v1.3.8

### Release Focus

本地模型热修：修复 1.3.7 后 Ollama / 本地 OpenAI-compatible 端点在建书与续写链路里的配置回归，确保 Studio 与 CLI 都能继续使用无 API key 的本地模型。

### Bug Fixes

- 修复 Studio 服务测试、模型列表与建书链路强制要求 API key，导致 Ollama / 本地端点不可用的问题
- 修复 Studio 新建书籍页面实际 `/agent` 建书路径没有正确传递空 key 本地模型 client 的问题
- 修复 CLI / Studio 使用 Ollama 动态模型名时被内置模型表误拦的问题
- 修复 `write next --context` 没有真正进入章节规划和正文写作提示词的问题

## v1.3.7

### Release Focus

长篇写作质量收紧：把近期验证过的网文写法规则落到 Writer、Planner、Architect 与后置校验中，重点改善开篇抓人、章节密度、伏笔兑现、段落节奏和架构稿完整性。

### Improvements

- **网文写作规则入链路**：Writer prompt 新增看点密度、移动端段落、开篇第一屏、章节断章和人物行动动机等写作约束，让模型更少写空转铺垫和报告式正文
- **Planner / Architect 对齐写作目标**：章节规划和书籍架构稿更明确地承接黄金开篇、章节目标、hook 账和段落式 foundation 输出要求
- **Hook 兑现更具体**：hook ledger 要求 advance / resolve 项在正文里有可定位的动作、物件、对话或事件兑现，减少“账本里有、正文里没有”的断层
- **段落密度规则收紧**：强调密度来自语义和场景推进，不是把正文切成电报体；连续短段会被后置规则识别

### Bug Fixes

- 修复 Architect 在扩展输出时可能漏掉 5 个 foundation SECTION 块的问题
- 修复 hook ledger payoff 检查过于宽松，导致侧面暗示也可能被误判为兑现的问题
- 修复写作 prompt 对段落尺寸描述不够明确，模型容易在“1-3 点密度”规则下过度碎段的问题

## v1.3.6

### Release Focus

v13 书籍创建流程迁移：建书输出升级为段落式架构稿、卷级地图与一人一卡角色目录，并补齐旧书升级路径。

### Improvements

- **段落式架构稿**：Architect 生成 `outline/story_frame.md`、`outline/volume_map.md` 与 `roles/` 角色卡，保留 legacy shim 兼容旧读取路径
- **旧书升级路径**：agent architect 支持 `revise=true`，可把旧条目式架构稿转换为 Phase 5 布局；升级前会备份原架构稿，升级时不重置运行时状态文件
- **真相文件注入**：Agent 会把当前书籍 truth files 注入上下文；旧布局书会提示可升级到段落式架构稿
- **基础设定输出预算修复**：分离 `maxTokens` fallback 与 `maxTokensCap` 硬上限，避免 Architect 大输出被默认配置误裁
- **README 统计**：补充 Skills Download History 图表，并同步中文、英文、日文 README

### Bug Fixes

- 修复 Phase 5 二次升级时读取 shim 导致信息丢失的问题
- 修复 reviseFoundation 会重置 `current_state` / `pending_hooks` / runtime logs 的问题
- 修复角色改名或删除后旧 role 卡残留的问题

## v1.3.5

### Improvements

- **Session / Sidebar 体验重构**：Studio 引入 per-session runtime，`pendingBookArgs` 下沉到 session 级，session SSE 监听从 `App.tsx` 抽离；sidebar 支持按书折叠、草稿会话延迟展示、会话列表不再点击重排
- **会话标题简化**：不再走 LLM 生成标题；第一条用户消息直接成为 session title，并对历史 session 做 lazy migration
- **Draft Session 工作流**：新建会话延迟到第一条消息才持久化，未发送消息的草稿会话不会落盘，也不会在侧边栏出现
- **Session 列表性能提升**：`listBookSessions` 改为并发读取并返回轻量 summary，避免侧边栏一次读取大量完整 session 文件

### Bug Fixes

- **模型列表缓存修复**：`/services/:service/models` 的缓存 key 现在包含 `resolvedBaseUrl`，custom 服务切换端点后不再错误复用旧模型列表
- **会话删除确认弹窗定位**：`ConfirmDialog` 改走 portal，避免被 sidebar 的 containing block 锁在侧栏内
- **测试清理**：移除 `server.test.ts` 里已废弃的 `updateSessionTitle` mock 残留

## v1.3.4

### Bug Fixes

- **依赖版本钉死**：固定 `@mariozechner/pi-ai` / `pi-agent-core` 到 `0.67.1`，降低 npm 镜像滞后导致全局安装失败的概率
- **服务探测与模型列表提速**：`GET /models` 回到快路径，`knownModels` 服务不再走慢 probe；`/models` 不可用时会返回服务自己的 `knownModels`
- **服务验证更可靠**：`/models` 返回 `401/403` 时直接短路；服务详情页保存前先走 `/test` 验 key，页面加载时也会用 `/test` 校验真实连接状态
- **完整模型列表返回**：服务测试接口不再默认裁成 50 个模型

### Improvements

- **agent 通用文件工具面恢复**：`edit` 回归正常工具面，并新增 `write` 工具用于创建/覆盖写文件，路径仍限制在 `books/` 下
- **`sub_agent` 最小控制面扩展**：新增 `writer.chapterWordCount`、`reviser.mode`、`exporter.format`、`exporter.approvedOnly`
- **修订入口统一**：book-mode 下整章修订收敛到 `sub_agent(reviser)`，减少模型在 `revise_chapter` 与 `sub_agent` 之间摇摆

## v1.3.3

### Bug Fixes

- **聊天建书标题显式化**：agent 建书现在要求显式传入 `title`，`initBook` / `book.json` 直接吃结构化标题，不再允许空标题初始化
- **真实 EPUB 导出统一**：CLI、Studio 下载、共享交互层与 agent exporter 统一复用同一套真实 EPUB 实现，不再出现一条真 EPUB、一条假 HTML、一条未实现的分裂状态
- **高风险写作动作收口**：book-mode agent 对改设定、改名、局部修文、章节重写/精修优先使用 deterministic 工具，不再默认退回脆弱的通用 `edit`

### Improvements

- **TUI 普通聊天对齐 agent/session**：TUI 的普通输入改走本地 agent session 形式，保留少量本地控制命令 fast-path，进一步向 Studio 的交互模型靠拢
- **写作控制面更清晰**：agent prompt 明确区分重操作子代理与高风险 deterministic 写作工具，减少“模型理解了，但工具接不住”这类断层

## v1.3.2

### Bug Fixes

- **恢复 `architect` foundation 输出预算**：重新固定 `maxTokens: 16384`，降低本地模型与 LM Studio 在建书阶段因输出截断导致 foundation 缺段的概率
- **恢复旧的 OpenAI-compatible 兼容路径**：`provider=openai + 自定义兼容 baseUrl` 不再被错误送入更激进的 `custom fetch` 路径，Google/Gemma 一类旧兼容场景回归
- **自定义 Anthropic-compatible 原生 transport**：`service=custom` 且 `provider=anthropic` 也改走原生请求链，不再强绑 SDK
- **Windows Studio 启动修复**：`inkos studio` 在 Windows 下不再因绝对路径 loader 被当成非法 ESM URL 而崩溃
- **Bootstrap 项目回退到 env 配置**：空目录 auto-init 后的 Studio 项目，在未配置服务时会回退到全局 `.inkos/.env`，`book create` 不再先死在缺 key
- **统一服务路由真相**：`config-loader`、`service-resolver`、Studio 服务探测、`doctor` 统一从同一份 `service-presets` 读取 provider/api/chatBaseUrl/modelsBaseUrl，减少同一服务在不同链路上各猜一遍的问题

### 改进

- **空目录直接启动**：`inkos` / `inkos studio` 现在会自动初始化最小项目骨架并启动 Studio，不再要求显式先跑 `init`
- **Studio 自动探测 transport**：服务测试会自动尝试候选模型、`chat/responses` 与流式开关组合，尽量自动匹配可用配置
- **`doctor` 增强**：不再只死盯当前单一模型/单一组合，支持多 model、多协议、多流式探测
- **建书聊天 fresh session**：再次进入“创建书籍”时会清空旧对话，不再沿用上一次建书聊天记录
- **聊天模型选择器搜索**：Studio model picker 支持搜索过滤
- **侧栏刷新更克制**：读操作不再触发无意义 sidebar 刷新，只在写操作后刷新
- **服务保存流程更真实**：保存 API Key 后会走真实 `/test` 探测，而不是只靠 `/models`

## v1.3.1

### Bug Fixes

- **MiniMax baseUrl 修正**：从 `api.minimax.chat` 更正为 `api.minimaxi.com`（当前 OpenAI 兼容端点）
- **多服务 baseUrl 隔离**：agent 对话中选择非默认服务时，不再泄漏默认服务的 baseUrl（如 moonshot URL 被错误用于 minimax 请求）
- **resolveServiceModel 始终使用 preset**：不再直接使用 pi-ai 内置 model 对象（可能指向国际端点或错误的 API 格式），始终用 preset 的 baseUrl 和 api 格式构造 model
- **agent 建书后侧边栏刷新**：通过 agent 对话建书后，侧边栏书籍列表自动刷新（之前只有 POST /books/create 才广播 `book:created`）
- **`pnpm dev` 并行启动**：加 `--parallel`，解决 core tsc --watch 阻塞 studio 启动的问题

### 改进

- **MiniMax knownModels**：MiniMax 不支持 `GET /models`，改为硬编码 7 个模型（M2.7/M2.5/M2.1 及其 highspeed 版本 + M2）
- **测试连接不再发消息**：移除 chat completion 测试，只通过 `/models` + fallback 验证，秒回
- **custom 服务 URL 自动补 /v1**：`https://example.com`、`https://example.com/`、`https://example.com/v1` 三种写法等价
- **agent 系统提示词**：禁止 emoji、结构化内容用列表/表格、章节索引管理指引

### 测试

- 新增回归测试：service-presets（MiniMax baseUrl + knownModels）、service-resolver（preset 覆盖 pi-ai）、normalizeBaseUrl

## v1.3.0

### Release Focus

Studio 2.0 正式发布。`inkos` 现在默认直接启动 Studio，本地 Web 工作台成为主入口；TUI 保留为 `inkos tui`。

### 新功能

- **Studio 2.0 默认入口**：`inkos` 直接启动 Studio，首页、服务商管理、写作工作台统一为新的主交互入口
- **自定义 OpenAI-compatible 服务**：Studio 现支持自定义 `baseUrl`、协议类型（`chat` / `responses`）与流式开关，兼容更多中转站和聚合网关
- **配置来源切换**：Studio 新增 `.env` 与 Studio 配置的显式切换，不再只能被目录里的 `INKOS_LLM_*` 被动覆盖
- **原生 custom transport**：对 `custom` 服务新增原生 fetch 请求链，减少对 SDK 路径的单点依赖，提升兼容性

### 改进

- **服务测试更真实**：服务页测试不再只测 `/models`，还会执行最小生成探测，避免“测试连接通过但聊天失败”的假阳性
- **服务保存流程优化**：保存成功后自动返回服务商管理页，顶部首页和返回入口更醒目
- **密钥回填**：服务详情页会重新加载已保存的 key，避免重新打开后误以为 key 丢失
- **错误可见性增强**：Studio 聊天不再用 `Acknowledged.` 掩盖空回复，会直接显示真实上游错误

### Bug Fixes

- 修复 `llm.services + defaultModel + secrets` 与运行时加载契约不一致的问题
- 修复 `custom:*` 服务在测试连接、模型列表与 `/api/v1/agent` 之间链路不一致的问题
- 修复 `inkos` 启动 Studio 时因未设置默认模型而直接抛出 `llm.model` 校验错误
- 修复自定义服务非流式 / SSE 返回被误当作普通 JSON 解析的问题

## v1.2.0

### Release Focus

统一交互内核——TUI、Studio、`inkos interact`、OpenClaw Skill 共享同一套自然语言理解和执行运行时。

### 新功能

- **共享交互运行时**（`packages/core/src/interaction/`）：自然语言路由器（15+ intent）、会话管理、编辑事务控制器、事件追踪、阶段遥测
- **Ink TUI 仪表盘**：`inkos` 直接进入全屏 Ink + React 仪表盘，对话式创作，slash 命令 Tab 补全，主题动效（writing/auditing/revising/planning 各有独立动画），i18n 中英双语
- **Studio 助手面板**：右侧 AI 助手接入共享交互内核，自然语言操作书籍（写章、改名、审计、导出），SSE 实时状态推送，执行阶段图标
- **对话式建书**：通过 Studio 助手自然语言对话逐步构思书籍概念、设定、目标章数，草稿就绪后一键创建
- **全书实体改名**：`把林烬改成张三` / `/rename 林烬 => 张三`，全量扫描章节 + 真相文件一次替换
- **单章文本替换**：`/replace 5 旧文本 => 新文本`，精确修补指定章节
- **`inkos interact --json`**：共享交互 JSON 入口，返回 request / response / session / events，供 OpenClaw 和外部 Agent 直接调用
- **Thinking 模型温度夹制**（PR #174）：kimi-k2.5 等 thinking 模型自动 temperature=1，兼容 per-call 温度调参，每模型只 warn 一次

### 改进

- Studio ChatBar 去重：`executeCommand()` 提取公共逻辑，消除 handleSubmit/handleQuickCommand 80 行重复
- Studio ChatBar SSE effect 用 `loadingRef` 替代 stale closure
- Studio 下拉菜单 z-index 修复：移除 paper-sheet 的 transform（消除 stacking context），菜单打开时 card 提升 z-50
- Studio agent 响应修复：使用 `result.responseText` 而非 `session.messages.at(-1)`
- TUI 主题扩展：语义色（成功/错误/活跃/空闲）+ 角色色（用户/助手/系统）
- TUI 状态徽标：✓ 完成 / ✗ 失败 / ✎ 写作 / ◇ 规划 / ◈ 等待决策
- TUI i18n 修复：`stageLabels` 移入 TuiCopy，消除 hardcoded 状态字符串
- Studio 死代码清理（PR #176）：移除未使用的 shadcn 组件、`dotenv`、`shadcn`、`tw-animate-css`、`class-variance-authority`，-2800 行

### Bug Fixes

- Studio ChatBar 助手回复丢失：session 历史覆盖导致 response 被静默丢弃
- Studio BookMenu 下拉被下层 card 遮挡：fadeIn 动画的 transform 创建 stacking context
- Studio GenreManager 用 `window.confirm` 替换为 `ConfirmDialog`
- Studio BookDetail Nav `toTruth` 类型断言 hack 修复
- Studio ChapterReader/Dashboard approve/reject 缺失错误处理
- ChatBar curly quote 编码导致 esbuild 解析失败

---

## v1.1.1

### Release Focus

- 回退到稳定的 `v6 + bugfix` 主线，替换掉不稳定的 `v8` 最新版本

### Bug Fixes

- **#151** — Architect section 解析支持 `book-rules` / `Book Rules` / 全角冒号等标题漂移，不再因 `book_rules` 区块轻微变形而创建失败
- **#152** — State validator 改为 fail-closed：空响应直接报错，并恢复多行 JSON 平衡提取，避免 `passed` 字段丢失时被误判
- **#154** — 后写规则增加正文章节号指称检测，拦截 `第33章` / `Chapter 33` 一类叙述
- **#155** — `repair-state` 支持对最新 `state-degraded` 章节进行同章重算，不再报 `delta chapter N goes backwards`

### Improvements

- `ai-tells` / `sensitive-words` 增加中英双语规则路径，英文书修订链不再混入中文 issue
- import / continuation / series 的 prompt 与语言传递补齐，foundation reviewer 结果能更稳定回灌
- reviser 修订链重新接入 `hookDebtBlock`，局部修订时能看到 hook 债务证据

---

## v1.1.0

写作管线全面升级。通过 Meta-Harness 方法论驱动的多轮 autoresearch 实验，从零模式质量从 75 分提升至 92 分，同人模式从 39 分提升至 82+ 分。

### 新功能

- **Foundation Reviewer**：建书时新增独立审核 Agent，5 维度百分制打分（原作 DNA 保留、新叙事空间、核心冲突、开篇节奏、节奏可行性），不达 80 分自动驳回并将审核意见反馈给 Architect 重新生成
- **新时空要求**：同人模式（canon/au/ooc/cp）必须设计原创分岔点，不允许复述原作剧情
- **Hook Seed Excerpt**：伏笔回收时，Composer 从 chapter_summaries 提取原始种子场景的原文片段注入 Writer 上下文，替代了复杂的 lifecycle pressure 系统
- **Review Reject 回滚**：`inkos review reject` 回滚 state 到被拒章节之前的快照，丢弃下游章节和记忆索引
- **State Validation Recovery**：state 校验失败自动重试 settler，仍失败则降级保存，支持 `inkos write repair-state` 手动修复
- **Audit Drift 隔离**：审计纠偏写入独立的 `audit_drift.md`，不再追加到 `current_state.md`
- **标题坍缩修复**：检测近期标题主题聚集，从正文提取新关键词重生标题
- **Hook 预算提示**：活跃伏笔 ≥10 时显示预算警告，引导优先回收旧债
- **章节结尾摘要**：提取最近 3 章结尾句注入上下文，防止结构性重复
- **情绪/节奏检测**：mood 单调和标题聚集检测，序列级 warning 不计入修订 blockingCount
- **同人风格提取**：`fanfic init` 和 `import chapters` 自动生成 style_guide.md + style_profile.json
- **Governed 路径补全**：续写/同人的 parent_canon.md 和 fanfic_canon.md 通过 Governed 路径注入 Writer
- **自定义 HTTP Headers**：`INKOS_LLM_HEADERS` 环境变量注入自定义 HTTP 头

### Bug Fixes

- 章节号污染修复：叙事文本中的数字不再被误解析为章节进度
- hook 排序修复：mustAdvance 从降序修正为升序（选最久未推进的）
- Outline 匹配修复：支持章节范围格式，防止 Chapter 1 误匹配 Chapter 10
- approve 不覆盖快照、style 提取 graceful degrade、Studio 热加载 LLM 配置、主题持久化

---

## v1.0.2

### Bug Fixes

- **#127** — 修复 Studio Web 创建书籍时的误报失败：后台仍在异步创建时，前端延长等待窗口，不再过早提示 `Book not found`
- 段落碎片检测忽略纯对话行，减少误报

---

## v1.0.0

InkOS Studio + 稳定性加固。从 CLI 工具升级为 CLI + Web 工作台。

### InkOS Studio

- `inkos studio` 启动本地 Web 工作台（Vite + React + Hono，默认端口 4567）
- 书籍管理：创建、删除、导出（TXT/MD/EPUB）、配置
- 章节审阅与编辑：批准/拒绝、行内编辑、多模式修订（polish/spot-fix/rewrite/anti-detect）
- 实时写作进度：SSE 推送生成状态
- 市场雷达：AI 驱动的平台/题材趋势分析
- 数据分析：字数统计、审计通过率、章节排名、token 用量
- AI 检测：扫描章节 AI 生成痕迹
- 文风分析与导入：分析参考文本、注入写作风格
- 题材管理：创建/自定义题材（疲劳词、节奏规则、审计维度）
- 守护进程控制：启停后台写作、查看事件日志
- 真相文件编辑器：按书查看和编辑知识库
- 配置编辑器：LLM 提供商、模型路由、通知

### Bug Fixes

- unknown hook 在 resolve/defer 时不再抛异常，改为跳过
- Studio 创建书后等待完成再路由跳转
- Studio 异步创建失败时错误暴露给用户
- validator false positive：只在硬矛盾时 fail，减少误报

### Chore

- 清理 studio 合并带入的无关文件（.playwright-cli/、.superpowers/、推广文档）
- untrack docs/ 和 autoresearch/，加入 .gitignore
- SKILL.md 升级到 v2.2.0，新增 Studio workflow section
- 三语 README 更新 Studio 发布公告和路线图

---

## v0.6.3

### Bug Fixes

- **#113/#109** — StateValidator JSON 解析从贪婪正则改为平衡括号解析器，LLM 追加 markdown 不再导致解析失败
- **#114** — status 命令章节数改为数实际文件，不再受 poisoned runtime state 影响
- **#110** — book creation 改为原子操作（临时目录 → rename），失败不留半成品
- **#92/#93** — agent 执行层硬限制：write_draft 校验顺序写入、revise_chapter 校验目标章存在、write_truth_file 拦截进度篡改、import_chapters 要求 ≥2 章
- **#90** — 段落形态检测移到落盘前（覆盖 normalize + auto revise 后的最终内容）
- **#94** — 标题去重：writer prompt 加约束 + post-write validator 检测 + 自动改名

### Improvements

- **#111** — SKILL.md 补齐 13 个缺失命令（eval, consolidate, write rewrite, book update/delete, plan/compose, studio, fanfic show/refresh, genre create/copy）
- **#95** — doctor 命令新增版本迁移检测（识别 pre-v0.6 旧格式书籍）
- **#103** — 补充 rewrite 端到端回归测试（rewrite 2 → next 应为 3）
- 新增 `inkos eval` 命令 — 结构化质量评估报告
- SKILL.md 版本升级到 2.1.0

## v0.6.2

### Bug Fixes

- **伏笔崩溃** (#99/#101/#104) — duplicate active hook family 不再崩溃，改为自动吸收合并；新增 hook 仲裁机制降低重复频率
- **本地 LLM** (#100) — 本地/self-hosted OpenAI-compatible 端点（Ollama 等）不再要求 API key
- **0 字章节** (#105) — truth rebuild 不再覆盖最终章节内容
- **章号错误** (#108/#98) — poisoned manifest 在 bootstrap 时自动归一化到真实进度
- **坏章节写入** (#88) — state validator 空响应直接报错，章节文件保存移到校验通过之后
- **Provider 400** (#91) — streaming provider fallback 错误提示优化

### Improvements

- **段落质量** (#90) — 新增短段落检测和段落密度漂移 warning
- **Agent 工具约束** (#92/#93) — agent 工具描述加强边界约束，system prompt 新增禁止性规则
- Windows 兼容：tar 命令加 --force-local
- README 描述更新，OpenClaw 链接指向 skill 页面

## v0.6.1

- 修复 emphasized hook id 标准化
- 修复 poisoned runtime state 恢复

## v0.6

结构化状态 + 伏笔治理 + 字数治理。

重点解决三个长篇写作的系统性问题：**20+ 章后上下文膨胀导致写作变慢甚至 400 报错**、**伏笔只加不收、回收率接近 0%**、**字数偏差 50%+ 且 normalizer 可能毁章**。

### 架构

- 管线升级为 10-agent：新增 Planner、Composer、Observer、Reflector、Normalizer
- 真相文件迁移到 `story/state/*.json`（Zod 校验），Settler 输出 JSON delta 而非全量 markdown，旧书自动迁移
- Node 22+ 启用 SQLite 时序记忆数据库（`story/memory.db`），按相关性检索历史事实
- `createRequire` 修复 ESM 下 node:sqlite 加载

### 伏笔治理

- Planner 生成 `hookAgenda`（mustAdvance / eligibleResolve / staleDebt），排班伏笔推进与回收
- Settler working set 扩展为 `selected ∪ recent ∪ agenda ∪ dormant debt`，堵住检索盲区
- hookOps 新增 `mention` 语义——"只是被提到"不再更新 `lastAdvancedChapter`，防止假推进
- `analyzeHookHealth`：active 超上限 / 连续无推进 / stale 未处置 / 新开不回收 → 审计 warning
- `evaluateHookAdmission`：重复 hook 家族自动拦截，防止伏笔膨胀

### 字数治理

- `LengthSpec`（target / softMin-softMax / hardMin-hardMax）+ `countingMode`（zh_chars / en_words）
- 审计前 + 修订后各一次归一化机会，不暴力截断
- 安全网：归一化结果 <25% 原文直接拒绝，`stripCommonWrappers` 删超 50% 回退原文

### 质量

- 跨章重复检测（中文 6 字 ngram / 英文 3 词短语）
- 对话驱动引导（互动场景优先对话交锋）
- English variance brief（反重复短语/开头/结尾注入）
- 多角色场景阻力要求（至少一轮带阻力的直接交锋）

### Bug 修复

- 用户 `INKOS_LLM_MAX_TOKENS` 作为全局上限生效（#87）
- `stripReservedKeys` 防止 `llm.extra` 覆盖 max_tokens / temperature
- 章节摘要去重：append 前去重 + bootstrap 加载时去重 + JSON 自动修复
- `consolidate` 正则支持全角括号卷边界格式
- 双语 CLI 输出和日志
- Runtime state 中毒恢复

---

## v0.5.0

英文原生写作 + 系统稳定性修复。

### 英文小说写作

- 10 个英文题材（LitRPG、Progression Fantasy、Isekai、Romantasy、Sci-Fi、Cozy Fantasy、Tower Climber、Dungeon Core、System Apocalypse、Cultivation）
- `--lang en` 贯穿全管道：Architect 生成英文设定、Writer 英文创作、Settler 英文 truth files、Auditor 英文审计、Reviser 英文修订
- 英文写后验证器：AI-tell 词检测（delve/tapestry/testament 等）、段落长度、疲劳词
- 章节标题自动切换：`Chapter X:` vs `第X章`
- EPUB 导出 lang 标签适配

### 系统稳定性

- 原子写入锁：`acquireBookLock` 从 stat+write 改为 `open("wx")` 排他创建，消除竞态
- 调度器防重入：上一轮写作/雷达未完成时跳过新 tick
- 修订一致性：revision 链使用 `finalContent` 而非原始内容，spot-fix 不再丢失
- Agent override 客户端隔离：不同 API key 的 agent 不再共用连接
- Daemon pid 清理：启动失败时自动删除残留 pid 文件
- Studio 启动修复：构建后的 JS 用 node 而非 tsx 启动
- Import resume 计数修正：`--resume-from` 正确报告实际处理数

### CLI 增强

- `inkos book delete <id>`：删除书籍及全部数据（`--force` 跳过确认）
- `inkos status --chapters`：显示每章状态和 failed 章节的 critical issues
- 审计 JSON 解析容错（#51）
- `write_truth_file` agent 工具（#53）
- 审计漂移纠偏自动注入状态卡（#52）

---

## v0.4.6

日志系统 + 流式兼容性 + 本地模型容错 + CLI 增强。

### 结构化日志

- 新增 Logger 模块：ANSI 颜色输出（INFO=cyan, WARN=yellow, ERROR=red），JSON Lines 文件日志
- `inkos up` 自动写入 `inkos.log`，守护进程重启后可追溯
- `write next`、`draft`、`up` 支持 `-q, --quiet` 静默模式
- LLM 流式心跳：模型思考期间每 30 秒汇报进度（已接收字符数、中文字数）
- 管线内 17 处 `process.stderr.write` 替换为结构化 logger

### 流式兼容性

- Stream 自动降级：streaming 失败时自动用 sync 重试，中转站不支持 SSE 也能用
- 流中断部分内容恢复：已接收 ≥500 字符时返回截断内容而非报错（#21）
- 错误诊断增强：400/401/403/429/Connection error 附带 baseUrl、model 上下文和排查建议
- `inkos doctor` 失败时给出针对性 hints（检查 baseUrl、试 stream:false、检查 API Key）

### Bug 修复

- `rewrite` 快照恢复：`particle_ledger.md` 从必需改为可选，非数值题材不再报错（#37）
- `rewrite` 第 1 章：`initBook` 末尾生成 snapshot-0，chapter 1 可正确恢复（#34）
- 本地小模型空章节：`parseCreativeOutput` 增加 3 级 fallback（markdown heading → 正文标签 → 最长散文块），Qwen/Ollama 不再返回空内容（#13）

### CLI 增强

- `book create --brief <file>`：传入创作简报，Architect 基于你的脑洞生成设定（#43）
- `write rewrite` 第 1 章时正确恢复到 snapshot-0（之前跳过恢复）

---

## v0.4 (v0.4.0 – v0.4.5)

续写 + 番外写作 + 文风仿写 + 多 Provider 路由 + 写后验证器 + 审计闭环加固。

### 续写已有作品

把已有的小说（单文件或章节目录）导入 InkOS，系统自动拆章、逆向工程生成全套真相文件（世界状态、伏笔、角色矩阵等），之后直接 `write next` 续写。

```bash
inkos import chapters 我的小说 --from 已有章节/        # 从目录导入
inkos import chapters 我的小说 --from 全书.txt          # 从单文件导入（自动按"第X章"拆分）
inkos import chapters 我的小说 --from 全书.txt --split "Chapter\\s+\\d+"  # 自定义分章正则
inkos write next 我的小说                               # 无缝续写
```

单文件模式自动按 `第X章` 分章，也支持 `--split <regex>` 自定义。导入中断可用 `--resume-from <n>` 断点续导。

### 番外写作（Spinoff）

基于已有书创建前传、后传、外传或 if 线。番外和正传共享世界观和角色，但有独立剧情线。

```bash
inkos import canon 烈焰前传 --from 吞天魔帝   # 导入正传正典到番外
inkos write next 烈焰前传                     # 写手自动读取正典约束
```

导入后生成 `story/parent_canon.md`，包含正传的世界规则、角色快照（含信息边界）、关键事件时间线、伏笔状态。写手在动笔前参照正典，审计员自动激活 4 个番外专属维度：

| 维度 | 审查内容 |
|------|----------|
| 正传事件冲突 | 番外事件是否与正典约束表矛盾 |
| 未来信息泄露 | 角色是否引用了分歧点之后才揭示的信息 |
| 世界规则跨书一致性 | 番外是否违反正传世界规则（力量体系、地理、阵营） |
| 番外伏笔隔离 | 番外是否越权回收正传伏笔 |

检测到 `parent_canon.md` 自动激活，无需额外配置。

### 文风仿写

喂入真人小说片段，系统提取统计指纹 + 生成风格指南，后续每章自动注入写手 prompt。

```bash
inkos style analyze 参考小说.txt                     # 分析：句长、TTR、修辞特征
inkos style import 参考小说.txt 吞天魔帝 --name 某作者  # 导入文风到书
```

产出两个文件：
- `style_profile.json` — 统计指纹（句长分布、段落长度、词汇多样性、修辞密度）
- `style_guide.md` — LLM 生成的定性风格指南（节奏、语气、用词偏好、禁忌）

写手每章读取风格指南，审计员在文风维度对照检查。

### 写后验证器

11 条确定性规则，零 LLM 成本，每章写完立刻触发：

| 规则 | 说明 |
|------|------|
| 禁止句式 | 「不是……而是……」 |
| 禁止破折号 | 「——」 |
| 转折词密度 | 仿佛/忽然/竟然等，每 3000 字 ≤ 1 次 |
| 高疲劳词 | 题材疲劳词单章每词 ≤ 1 次 |
| 元叙事 | 编剧旁白式表述 |
| 报告术语 | 分析框架术语不入正文 |
| 作者说教 | 显然/不言而喻等 |
| 集体反应 | 「全场震惊」类套话 |
| 连续了字 | ≥ 6 句连续含「了」 |
| 段落过长 | ≥ 2 个段落超 300 字 |
| 本书禁忌 | book_rules.md 中的禁令 |

验证器发现 error 级违规时，自动触发 `spot-fix` 模式定点修复，不等 LLM 审计。

### 审计-修订闭环加固

实测发现 `rewrite` 模式引入 6 倍 AI 标记词，现在：

- 自动修订模式从 `rewrite` 改为 `spot-fix`（只改问题句，不碰其余正文）
- 修订后对比 AI 标记数，如果修订反而增多 AI 痕迹，丢弃修订保留原文
- 再审温度锁 0（消除审计随机性，同一章不再出现 0-6 个 critical 的波动）
- `polish` 模式加固边界（禁止增删段落、改人名、加新情节）

### 多 Provider 路由

不同 agent 可以走不同 API 提供商——不只是换模型名，是完全不同的 API 地址和 Key。例如写手用便宜模型高速出稿，审计员用强模型精审：

```bash
inkos config set-model writer gpt-4o-mini                                    # 简单模型覆盖
inkos config set-model auditor gemini-2.5-flash \
  --base-url https://generativelanguage.googleapis.com/v1beta/openai \
  --provider openai \
  --api-key-env GEMINI_API_KEY                                                # 走 Gemini API
inkos config set-model reviser claude-sonnet-4-20250514 \
  --base-url https://api.anthropic.com \
  --provider anthropic \
  --api-key-env ANTHROPIC_API_KEY                                             # 走 Anthropic API
inkos config show-models                                                      # 查看路由全景
```

每个 agent 独立配置 `--base-url`、`--provider`、`--api-key-env`、`--no-stream`。未覆盖的 agent 使用项目默认模型。

### 数据分析

```bash
inkos analytics 吞天魔帝          # 审计通过率、高频问题类别、问题最多的章节
inkos analytics 吞天魔帝 --json   # 结构化输出
```

### 其他 v0.4 变更

- 审计维度从 26 扩展到 33（+4 番外维度 + dim 27 敏感词 + dim 32 读者期待管理 + dim 33 大纲偏离检测）
- 审计员联网搜索：年代考据题材可联网核实真实事件/人物/地理（原生搜索能力）
- 调度器重写：AI 节奏（默认 15 分钟一轮）、并行书处理、立即重试、每日上限
- 修订者新增 `spot-fix` 模式（定点修复）
- `book_rules.md` 的 `additionalAuditDimensions` 支持中文名称匹配
- 全部 5 个题材激活 dim 24-26（支线停滞/弧线平坦/节奏单调）
- `inkos export` 支持 `--format md`、`--output <path>`、`--approved-only`
- 写后验证器「连续了字」阈值从 4 句上调至 6 句（减少中文叙事误报）
- 安全加固：`init`/`book create`/`import chapters` 防覆盖检查、`config set` 类型推断 + key 校验、`update` 防降级、`doctor` 项目外可测 API、状态显示一致性、`genre show` 拒绝无效 ID

---

## v0.3

创作规则三层分离 + 跨章记忆 + AIGC 检测 + Webhook。

### 跨章记忆与写作质量

Writer 每章自动生成摘要、更新支线/情感/角色矩阵，全部追加到真相文件。后续章节加载全量上下文，长线伏笔不再丢失。

| 真相文件 | 用途 |
|----------|------|
| `chapter_summaries.md` | 各章摘要：出场人物、关键事件、状态变化、伏笔动态 |
| `subplot_board.md` | 支线进度板：A/B/C 线状态追踪 |
| `emotional_arcs.md` | 情感弧线：按角色追踪情绪、触发事件、弧线方向 |
| `character_matrix.md` | 角色交互矩阵：相遇记录、信息边界 |

### AIGC 检测

| 功能 | 说明 |
|------|------|
| AI 痕迹审计 | 纯规则检测（不走 LLM）：段落等长、套话密度、公式化转折、列表式结构，自动合并到审计结果 |
| AIGC 检测 API | 外部 API 集成（GPTZero / Originality / 自定义端点），`inkos detect` 命令 |
| 文风指纹学习 | 从参考文本提取 StyleProfile（句长、TTR、修辞特征），注入 Writer prompt |
| 反检测改写 | ReviserAgent `anti-detect` 模式，检测→改写→重检测循环 |
| 检测反馈闭环 | `detection_history.json` 记录每次检测/改写结果，`inkos detect --stats` 查看统计 |

```bash
inkos style analyze reference.txt         # 分析参考文本文风
inkos style import reference.txt 吞天魔帝  # 导入文风到书
inkos detect 吞天魔帝 --all               # 全书 AIGC 检测
inkos detect --stats                      # 检测统计
```

### Webhook + 智能调度

管线事件 POST JSON 到配置 URL（HMAC-SHA256 签名），支持事件过滤（`chapter-complete`、`audit-failed`、`pipeline-error` 等）。守护进程增加质量门控：审计失败自动重试（调高 temperature）、连续失败暂停书籍。

### 题材自定义

内置 5 个题材，每个题材带一套完整的创作规则：章节类型、禁忌清单、疲劳词、语言铁律、审计维度。

| 题材 | 自带规则 |
|------|----------|
| 玄幻 | 数值系统、战力体系、同质吞噬衰减公式、打脸/升级/收益兑现节奏 |
| 仙侠 | 修炼/悟道节奏、法宝体系、天道规则 |
| 都市 | 年代考据、商战/社交驱动、法律术语年代匹配、无数值系统 |
| 恐怖 | 氛围递进、恐惧层级、克制叙事、无战力审计 |
| 通用 | 最小化兜底 |

创建书时指定题材，对应规则自动生效：

```bash
inkos book create --title "吞天魔帝" --genre xuanhuan
```

题材规则可以查看、复制到项目中修改、或从零创建：

```bash
inkos genre list                      # 查看所有题材
inkos genre show xuanhuan             # 查看玄幻的完整规则
inkos genre copy xuanhuan             # 复制到项目中，随意改
inkos genre create wuxia --name 武侠   # 从零创建新题材
```

复制到项目后，增删禁忌、调整疲劳词、修改节奏规则、自定义语言铁律——改完下次写章自动生效。

每个题材有专属语言铁律（带 ✗→✓ 示例），写手和审计员同时执行：

- **玄幻**：✗ "火元从12缕增加到24缕" → ✓ "手臂比先前有力了，握拳时指骨发紧"
- **都市**：✗ "迅速分析了当前的债务状况" → ✓ "把那叠皱巴巴的白条翻了三遍"
- **恐怖**：✗ "感到一阵恐惧" → ✓ "后颈的汗毛一根根立起来"

### 单本书规则

每本书有独立的 `book_rules.md`，建筑师 agent 创建书时自动生成，也可以随时手改。写在这里的规则注入每一章的 prompt：

```yaml
protagonist:
  name: 林烬
  personalityLock: ["强势冷静", "能忍能杀", "有脑子不是疯狗"]
  behavioralConstraints: ["不圣母不留手", "对盟友有温度但不煽情"]
numericalSystemOverrides:
  hardCap: 840000000
  resourceTypes: ["微粒", "血脉浓度", "灵石"]
prohibitions:
  - 主角关键时刻心软
  - 无意义后宫暧昧拖剧情
  - 配角戏份喧宾夺主
fatigueWordsOverride: ["瞳孔骤缩", "不可置信"]   # 覆盖题材默认
```

主角人设锁定、数值上限、自定义禁令、疲劳词覆盖——每本书的规则独立调整，不影响题材模板。

### 33 维度审计

审计细化为 33 个维度，按题材自动启用对应的子集：

OOC检查、时间线、设定冲突、战力崩坏、数值检查、伏笔、节奏、文风、信息越界、词汇疲劳、利益链断裂、年代考据、配角降智、配角工具人化、爽点虚化、台词失真、流水账、知识库污染、视角一致性、段落等长、套话密度、公式化转折、列表式结构、支线停滞、弧线平坦、节奏单调、敏感词检查、正传事件冲突、未来信息泄露、世界规则跨书一致性、番外伏笔隔离、读者期待管理、大纲偏离检测

dim 20-23（AI 痕迹）+ dim 27（敏感词）由纯规则引擎检测，不消耗 LLM 调用。dim 28-31（番外维度）检测到 `parent_canon.md` 自动激活。dim 32（读者期待管理）、dim 33（大纲偏离检测）始终开启。

### 去 AI 味

5 条通用规则 + 每个题材的专属语言规则，控制 AI 标记词密度和叙述习惯：

- AI 标记词限频：仿佛/忽然/竟然/不禁/宛如/猛地，每 3000 字 ≤ 1 次
- 叙述者不替读者下结论，只写动作
- 禁止分析报告式语言（"核心动机""信息落差"不入正文）
- 同一意象渲染不超过两轮
- 方法论术语不入正文

词汇疲劳审计 + AI 痕迹审计（dim 20-23）双重检测。文风指纹注入进一步降低 AI 文本特征。

### 其他 v0.3 变更

- 支持 OpenAI + Anthropic 原生 + 所有 OpenAI 兼容接口
- 修订者支持 polish / rewrite / rework / anti-detect / spot-fix 五种模式
- 无数值系统的题材不生成资源账本
- 所有命令支持 `--json` 结构化输出，OpenClaw / 外部 Agent 可直接解析
- book-id 自动检测：项目只有一本书时省略 book-id
- `inkos update` 一键更新、`inkos init` 支持当前目录初始化
- API 错误附带中文诊断提示，`inkos doctor` 含 API 连通性测试
