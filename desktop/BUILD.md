# 砚舟小说工作台 Windows 构建

上游来源为 InkOS v1.8.0，提交 `52075bb97422a07315a27094c666dd87e60506b7`。砚舟修改日期为 2026-12-30。保留上游版权、许可证和历史。发行方应随二进制提供完整对应源码及构建脚本，并遵循 GNU AGPL-3.0-only。允许收费分发及依照许可证再分发。

在 Windows x64 构建机上准备 Node.js 24 或 26、npm 和 PowerShell，运行 `powershell -ExecutionPolicy Bypass -File desktop/package-windows.ps1 -Version 1.1.0 -Edition all -UpdateBaseUrl https://update.fossradar.com -BuildDirectory C:\path\to\build -OutputDirectory C:\path\to\delivery`。`-Edition` 支持 `standard`（单版买断版）、`auto`（自动更新版）或 `all`（一次构建两套）。构建将从 lockfile 获取 Node 依赖，下载固定的 Electron Windows 运行时和 NSIS 工具。最终安装程序与便携程序使用本地应用运行时。源码和工具锁文件可复现依赖版本，编译时间戳和压缩元数据可能因机器而异。

验证可运行 `npx --yes pnpm@10.15.1 build`、`npx --yes pnpm@10.15.1 typecheck` 和 `npx --yes pnpm@10.15.1 test`。建议先构建 Core，再运行 Studio 的独立类型检查。构建机联网下载依赖，终端用户无需这些工具。

本机 Agent 协议测试使用 `node desktop/smoke-local-agent.cjs C:\path\to\test`。构建后 GUI 回归使用 `node desktop/smoke-windows.cjs "C:\path\to\Yanzhou Studio.exe" C:\path\to\test`。GUI 测试用独立中文目录和无联网演练稿，不需要真实密钥。CLI 接入使用 `codex exec` 或 Antigravity 的 `--print`。ACP 接入使用 Antigravity 的 `acp` 命令或用户指定的 ACP 程序，关闭权限许可请求，不继承作品目录作为 Agent 工作目录。

桌面通过随机端口在 127.0.0.1 提供现有 Studio API 与资源，启动会话使用进程内随机访问凭证，窗口退出时关闭该服务。桌面窗口隔离 Node API，安装包面向当前用户。作品目录与程序分开。源码中的上游命令行、项目目录格式和非桌面工作流仍可使用。

`desktop/main.cjs` 提供 Windows 入口、进程管理和备份。`DesktopWelcome` 与 `desktop-guided.ts` 提供新手流程。`guided-budget.ts` 在新手上下文内限制已知文本模型调用。Word 导出扩展上游已有的手稿导出接口。
