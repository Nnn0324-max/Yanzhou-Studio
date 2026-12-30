# GOAL_PROGRESS — 砚舟小说工作台 v1.3.1 独立审计、优化与交付

> 更新时间：2026-12-30  
> 目标版本：`v1.3.1`（发行目录：`D:\桌面\工作台\发行包\v1.3.1`）  
> 开发分支：`release/v1.3.1`（基于 `release/v1.3.0` 提交 `2dec92c4`；保留 `v1.2.1-delivery` / `5cafdc5b` 与 `release/v1.3.0` 不动）  
> 构建环境：Windows 11 专业版 `10.0.26300`，Node.js `v26.13.1`，12 逻辑核 / 15.7GB RAM

## 总体阶段状态

- [x] 检查项目结构、Git 分支、历史提交、现有文档与工具环境
- [x] 创建独立开发分支 `release/v1.3.1`
- [x] 第一阶段：独立源码审计（4 个并行审计 Agent + 主 Agent 协议/截图/性能原始数据核查，共确认 **125 项源码缺陷 + 12 项实测追加发现**）
- [x] 第二阶段：重构验收脚本与负向测试（`acceptance-v131.cjs`、`negative-acceptance-test.cjs` 19/19 PASS、修复 `smoke-local-agent.cjs`/`smoke-updater.cjs`/`smoke-windows.cjs`/`perf-benchmark.cjs`）
- [x] 第三阶段：本机 Agent 深度优化（Codex `app-server` 长连接、动态 8 项能力、真实 5h/7d 额度、零 Token 探测、4 内核对照与 GUI 全真验收 PASS）
- [x] 第四阶段：创作现场深度审查与修复（真实 64 KiB 流式正文预览、Markdown 渲染与原文、分类筛选、diff 逐段采纳、Phase 5 子目录、检查点恢复、`<1024px` 分页标签）
- [x] 第五阶段：页面性能与桌面体验优化（三版本无帧节流同条件基准：稳态切页 P95 `252.7/195.8 → 92.6/85.4ms`，6 路由 `316.3 → 76.3ms`，RSS `1,081.9 → 742.0 MB`；10/50/200 本及 500/1000 章压测完成）
- [x] 第六阶段：独立 UI/UX 审查（多轮截图检查，5 种视口 `960×640～1920×1080` 零溢出零裁切；如实记录 125%/150%/200% OS DPI `NOT VERIFIED`）
- [x] 第七阶段：数据可靠性与异常恢复（`atomicWriteFile`、只读 GET 不写盘、`.corrupt.<ts>.bak`、`baseSha256` 草稿冲突、`expectedHash` 409、任务文件名 SHA-256 哈希、拒绝/删书加锁清理）
- [x] 第八阶段：日志与诊断系统（启动水合防重复 `seq`、`instanceId`、`EBUSY` 轮转重试、清空删轮转文件、扩展脱敏、新增 `#/diagnostics` 性能诊断页）
- [~] 第九阶段：全量独立测试与最终安装版/便携版真实验收（`mock-agent` 双形态 12/12 PASS、`smoke-windows` 双形态 PASS、4 真实内核 GUI 对话全 PASS、正在完成 OpenCode 完整写章落盘闭环 `task-639`）
- [~] 第十阶段：v1.3.1 打包、校验、三版本对比与完整文档交付（二进制与大部分报告/截图/原始数据已就位；待 `task-639` 完成后补齐最后 2 份报告、Git 提交、`source.zip`、`latest.json` 与 UTF-8 `SHA256SUMS.txt`）

## 正在执行

- `task-639`：在最终安装的 `v1.3.1` 程序上执行 OpenCode 免费模型完整 `write_next`（540s 上限，含切页返回与落盘检查）。

## 剩余收尾步骤

1. 读取 `task-639` 结果与截图（`01/02/03-opencode-*.png`）。
2. 撰写《创作现场完整业务验收报告.md》与《完整测试报告.md》，拷贝 `full-biz-complete` 截图与 JSON。
3. 在 `release/v1.3.1` 设置仓库本地 `user.name`/`user.email` 并提交检查点。
4. 通过 `git archive` 生成 `Yanzhou-Studio-1.3.1-source.zip`；生成 `latest.json` 与 UTF-8 `SHA256SUMS.txt` 并逐条回算校验。
5. 核对全部 24 项交付文件及 `v1.2.1`/`v1.3.0` 原封未动，输出最终 15 问汇总报告。
