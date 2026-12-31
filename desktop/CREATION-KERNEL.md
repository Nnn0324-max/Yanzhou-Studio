# 创作现场与内核接入

砚舟 v1.5.0-rc.1 的创作现场改动基于砚舟 v1.4.0 提交 `f0d1b74b`。

## 源码与兼容性

- `packages/production-core` 来自 InkOS 2.0.0 源码主分支提交 `9a46f831a14d9b1e18dfa88ad578b26a6f395241`，遵循 GNU AGPL-3.0-only。上游项目与贡献者保留在仓库历史和许可证说明中。
- 短篇、剧本、分镜、互动影游的生产操作，以及新翻译项目的创建和翻译执行，使用 2.0 内核。工作目录为 `works/<作品 ID>/source`。安装包同时包含既有 `books`、`translations` 和互动世界所需的 1.8 兼容执行路径。现有作品不自动执行迁移。
- 工作台的对话提案、小说章节工作流、衍生创作和 Play 延用 1.8 路径。桌面本机 Agent 的调用方式继续经过原适配器。
- 2.0 项目的创作任务在同一份工作文件上续跑。短篇复用已落盘的阶段和稿件。剧本、分镜、互动影游先持久化通过结构校验的生成结果，落盘失败时用相同输入恢复。翻译按已保存段落继续。没有生成成功的阶段仍需再次调用模型。

## 验证与构建

```powershell
npx --yes pnpm@10.15.1 install --frozen-lockfile
npx --yes pnpm@10.15.1 -r build
npx --yes pnpm@10.15.1 --filter @actalk/inkos-studio typecheck
npx --yes pnpm@10.15.1 --filter @actalk/inkos-studio exec vitest run src/api/production-flow.test.ts
npx --yes pnpm@10.15.1 --filter @yanzhou/production-core exec vitest run .flow.test.ts
```

Windows 的安装版和便携版继续使用 `desktop/package-windows.ps1`。为构建和产物目录使用纯 ASCII 路径，版本参数传入 `1.5.0-rc.1`。软件包的原生 Node 模块和 DLL 存放在 `app.asar.unpacked`。
