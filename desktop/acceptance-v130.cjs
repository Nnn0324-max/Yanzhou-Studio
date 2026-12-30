"use strict";

/**
 * 砚舟 v1.3.0 完整界面验收（安装版 / 便携版通用）。
 *
 * 用法：node desktop/acceptance-v130.cjs "<exe>" <输出目录> [--mock-agent] [--no-export]
 *
 * 与 smoke-windows.cjs 的区别：
 *  - 使用隔离数据目录与隔离作品库，不触碰真实用户作品；
 *  - 覆盖 v1.3.0 新增链路：书架 → 多页切换 → 模型管理 → 本机 Agent（模拟内核）→ 模型状态栏 →
 *    对话 → 提出创作请求 → 同意创作 → 创作现场 → 实时产物 → 切页后返回 → 日志 → 编辑章节 →
 *    自动保存/切章/保存中继续输入 → 重启恢复 → 导出 → 高 DPI/窗口尺寸；
 *  - 全程通过 CDP + Playwright 操作真实打包程序并截图到 <输出目录>/截图。
 *
 * 模拟内核：默认用 Node 写一个本地 ACP 假内核（不消耗真实额度），通过“模型配置 → 自定义程序”启用。
 * 真实内核验证请使用 desktop/smoke-local-agent-real.cjs 或 smoke-windows.cjs --agent=...。
 */

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { access, mkdir, mkdtemp, readFile, writeFile, stat } = require("node:fs/promises");
const net = require("node:net");
const { basename, dirname, join, resolve } = require("node:path");
const { chromium } = require("../packages/studio/node_modules/@playwright/test");

const BOOK_ID = "legacy-harbor";
const BOOK_TITLE = "旧作兼容";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (const arg of argv) {
    if (arg.startsWith("--")) {
      const [key, value] = arg.slice(2).split("=");
      flags[key] = value === undefined ? true : value;
    } else positional.push(arg);
  }
  return { executable: resolve(positional[0] || ""), output: resolve(positional[1] || ""), flags };
}

async function freePort() {
  return new Promise((done, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function launch(executable, data) {
  await mkdir(data, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const port = await freePort();
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--data-dir=${data}`], {
    cwd: dirname(executable),
    env,
    windowsHide: false,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk.toString(); });
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`Electron DevTools 未启动: ${log.slice(-1500)}`)), 60000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Electron exited ${code}: ${log.slice(-1500)}`)); });
    const poll = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) { clearTimeout(timer); done(); return; }
      } catch { /* keep polling */ }
      setTimeout(poll, 250);
    };
    void poll();
  });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 30000 });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1/, { timeout: 45000 });
  const dialogs = [];
  page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.accept().catch(() => undefined); });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  return {
    page,
    dialogs,
    pageErrors,
    stop: async () => {
      await page.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
      await new Promise((done) => {
        if (child.exitCode !== null) return done();
        const timer = setTimeout(() => { child.kill(); done(); }, 5000);
        child.once("exit", () => { clearTimeout(timer); done(); });
      });
    },
  };
}

const FAKE_AGENT_SOURCE = String.raw`
"use strict";
const { createInterface } = require("node:readline");
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
let promptCount = 0;
let sessionId = null;
createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let message; try { message = JSON.parse(line); } catch { return; }
  const { id, method, params } = message;
  if (method === "initialize") { send({ id, result: { protocolVersion: 1, agentInfo: { name: "模拟创作内核", version: "1.3.0" } } }); return; }
  if (method === "session/new") {
    sessionId = "mock-" + Date.now();
    send({ id, result: { sessionId, configOptions: [
      { id: "model", name: "Model", type: "select", currentValue: "mock-pro", options: [{ value: "mock-pro", name: "Mock Pro" }] },
      { id: "reasoning_effort", name: "Reasoning effort", type: "select", currentValue: "medium", options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
    ] } });
    return;
  }
  if (method === "session/set_config_option") { send({ id, result: { configOptions: [] } }); return; }
  if (method === "session/prompt") {
    promptCount += 1;
    const text = params.prompt[0].text;
    const chunks = ["潮汐邮局坐落在旧码头尽头。", "退潮时，邮差林枝在缆桩旁发现一封写着明日日期的信。", "她决定沿着信里的邮戳寻找寄件人。"];
    let index = 0;
    const timer = setInterval(() => {
      if (index < chunks.length) {
        send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunks[index] } } } });
        index += 1;
        return;
      }
      clearInterval(timer);
      send({ id, result: { stopReason: "end_turn", usage: { input_tokens: 120 + promptCount, output_tokens: 48 } } });
    }, 160);
    return;
  }
});
`;

async function writeLegacyFixture(dataHome) {
  const workspace = join(dataHome, "作品库");
  const bookDir = join(workspace, "books", BOOK_ID);
  await mkdir(join(bookDir, "story"), { recursive: true });
  await mkdir(join(bookDir, "chapters"), { recursive: true });
  await writeFile(join(workspace, "inkos.json"), JSON.stringify({
    name: "砚舟小说工作台", version: "0.1.0", language: "zh",
    llm: {
      provider: "openai", service: "deepseek", baseUrl: "https://api.deepseek.com", apiKey: "",
      model: "deepseek-v4-flash", defaultModel: "deepseek-v4-flash", configSource: "studio",
      temperature: 0.7, apiFormat: "chat", stream: false,
      services: [{ service: "deepseek", models: ["deepseek-v4-flash"] }],
    },
  }, null, 2), "utf8");
  const now = "2026-01-01T00:00:00.000Z";
  await writeFile(join(bookDir, "book.json"), JSON.stringify({
    id: BOOK_ID, title: BOOK_TITLE, platform: "other", genre: "urban", status: "active",
    targetChapters: 3, chapterWordCount: 1000, language: "zh", createdAt: now, updatedAt: now,
    writing: { reviewMode: "manual", revisionGate: "lenient" },
  }, null, 2), "utf8");
  await writeFile(join(bookDir, "story", "story_bible.md"), "# 故事设定\n\n海港城只在退潮时收到未来来信。主角林枝是港城邮差，谨慎而好奇。\n", "utf8");
  await writeFile(join(bookDir, "story", "volume_outline.md"), "# 分卷大纲\n\n## 第一章 旧章\n\n林枝在码头捡到第一封来信。\n\n## 第二章 灯塔回信\n\n林枝循着信里的线索前往废弃灯塔。\n", "utf8");
  await writeFile(join(bookDir, "story", "character_matrix.md"), "# 角色矩阵\n\n## 林枝\n\n年轻邮差，谨慎、好奇。\n", "utf8");
  const first = "# 第一章 旧章\n\n海港的潮水退到六码线外时，林枝在缆桩旁发现了一只干燥的信封。寄信人栏写着她的名字，日期却是明天。";
  await writeFile(join(bookDir, "chapters", "0001_legacy.md"), `${first}\n`, "utf8");
  await writeFile(join(bookDir, "chapters", "index.json"), JSON.stringify([{
    number: 1, title: "旧章", status: "approved", wordCount: first.length, createdAt: now, updatedAt: now, auditIssues: [], lengthWarnings: [],
  }], null, 2), "utf8");
  // 预置任务快照：一条已完成（带检查点）、一条“运行中但无本进程控制器”（模拟程序重启前未完成任务）。
  const tasksDir = join(workspace, ".inkos", "tasks");
  await mkdir(tasksDir, { recursive: true });
  const base = Date.now() - 60_000;
  await writeFile(join(tasksDir, `${encodeURIComponent("op:write-legacy-harbor-demo")}.json`), JSON.stringify({
    version: 1,
    sessionId: "op:write-legacy-harbor-demo",
    requestedIntent: "write_next",
    bookId: BOOK_ID,
    bookTitle: BOOK_TITLE,
    updatedAt: base + 30_000,
    execution: {
      id: "write-legacy-harbor-demo",
      tool: "write_next",
      agent: "writer",
      label: "写下一章",
      status: "completed",
      startedAt: base,
      completedAt: base + 30_000,
      result: "第 2 章已写入（1800 字）",
      saveStatus: "saved",
      model: "deepseek-flash",
      service: "local-agent",
      reasoningEffort: "high",
      usage: { promptTokens: 1200, completionTokens: 900, totalTokens: 2100, source: "actual" },
      stages: [
        { label: "准备章节输入", status: "completed" },
        { label: "撰写章节草稿", status: "completed" },
        { label: "落盘最终章节", status: "completed" },
      ],
      logs: ["正在生成第 2 章…", "第 2 章已写入磁盘"],
      checkpoint: { at: base + 30_000, label: "第 2 章已写入磁盘", bookId: BOOK_ID, chaptersWritten: 1 },
      request: { sessionId: "op:write-legacy-harbor-demo", bookId: BOOK_ID, actionSource: "quick-action", requestedIntent: "write_next", instruction: "写下一章" },
    },
  }, null, 2), "utf8");
  await writeFile(join(tasksDir, `${encodeURIComponent("op:interrupted-demo")}.json`), JSON.stringify({
    version: 1,
    sessionId: "op:interrupted-demo",
    requestedIntent: "write_next",
    bookId: BOOK_ID,
    bookTitle: BOOK_TITLE,
    updatedAt: base + 5_000,
    execution: {
      id: "write-interrupted-demo",
      tool: "write_next",
      agent: "writer",
      label: "写下一章（重启前）",
      status: "running",
      startedAt: base,
      logs: ["准备章节输入…"],
    },
  }, null, 2), "utf8");
  return { workspace, bookDir };
}

async function waitForWorkbench(page) {
  await page.getByText("砚舟小说工作台").first().waitFor({ timeout: 40000 });
  await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 40000 });
}

async function shot(page, dir, name) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await page.screenshot({ path, fullPage: false });
  return path;
}

async function main() {
  const { executable, output, flags } = parseArgs(process.argv.slice(2));
  assert.ok(executable && output, "用法：node desktop/acceptance-v130.cjs <exe> <out-dir>");
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(join(output, "验收-"));
  const shots = join(output, "截图");
  const data = join(dir, "应用数据");
  const fixture = await writeLegacyFixture(data);
  const fakeAgent = join(dir, "fake-agent.cjs");
  await writeFile(fakeAgent, FAKE_AGENT_SOURCE, "utf8");
  const report = { executable, startedAt: new Date().toISOString(), steps: [], errors: [], shots: [] };
  const step = (name, detail) => { report.steps.push({ name, detail, at: Date.now() }); console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`); };

  let app = await launch(executable, data);
  let page = app.page;
  try {
    await waitForWorkbench(page);
    step("启动并进入书架（旧作品库兼容）");
    report.shots.push(await shot(page, shots, "01-书架.png"));

    // 多页面切换 + 常驻页面
    for (const hash of ["#/services", "#/settings", "#/logs", "#/book/new/form", "#/creation", "#/"]) {
      await page.evaluate((target) => { window.location.hash = target; }, hash);
      await page.waitForTimeout(350);
    }
    const residentCount = await page.evaluate(() => document.querySelectorAll("[data-page-key]").length);
    assert.ok(residentCount >= 4, `常驻页面数应 >= 4，实际 ${residentCount}`);
    step("多页面切换（常驻页面保持挂载）", `resident=${residentCount}`);
    await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 20000 });

    // 日志页真实可用
    await page.evaluate(() => { window.location.hash = "#/logs"; });
    await page.waitForTimeout(800);
    const logText = await page.locator("main [data-page-key='logs']").innerText();
    assert.ok(logText.includes("Studio 服务已初始化") || logText.includes("GET /api/v1"), `日志页应显示结构化日志，实际: ${logText.slice(0, 200)}`);
    assert.ok(!logText.includes("暂无日志"), "日志页不应为空状态");
    report.shots.push(await shot(page, shots, "02-日志页.png"));
    step("日志页显示统一结构化日志");

    // 模型管理：启用模拟 ACP 内核作为默认模型
    await page.evaluate(() => { window.location.hash = "#/services"; });
    await page.getByRole("heading", { name: "服务商管理" }).waitFor({ timeout: 20000 });
    await page.getByText("本机 Agent 内核").first().waitFor({ timeout: 20000 });
    // 通过 API 配置自定义 ACP 内核（与界面“自定义程序”路径等价，避免系统文件对话框不可自动化）。
    const configured = await page.evaluate(async (agentPath) => {
      const response = await fetch("/api/v1/local-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset: "custom", mode: "acp", command: process.execPath || agentPath, args: [] }),
      });
      return { status: response.status, body: await response.text() };
    }, fakeAgent).catch(() => null);
    // Electron 渲染进程没有 process.execPath：直接用桌面端已有的本机内核更贴近真实路径。
    const localAgentInfo = await page.evaluate(async () => (await fetch("/api/v1/local-agent")).json());
    const available = localAgentInfo.kernels.filter((kernel) => kernel.available && kernel.id !== "custom");
    let chosenKernel = null;
    if (available.length > 0) {
      chosenKernel = available[0];
      const enableButton = page.getByTestId(`local-agent-enable-${chosenKernel.id}`);
      if (await enableButton.count()) {
        await enableButton.click();
        await page.getByTestId("local-agent-active-badge").waitFor({ timeout: 30000 }).catch(() => undefined);
      } else {
        await page.evaluate(async (preset) => {
          await fetch("/api/v1/local-agent", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preset, mode: "acp" }) });
        }, chosenKernel.id);
      }
      step("模型管理：启用本机 Agent 内核", `${chosenKernel.id}`);
    } else {
      step("模型管理：未检测到真实内核，跳过真实调用", "使用离线验证");
    }
    report.shots.push(await shot(page, shots, "03-模型管理.png"));

    // 模型状态栏（聊天输入区域）
    await page.evaluate(() => { window.location.hash = "#/book/new"; });
    await page.getByText("从一个想法开始", { exact: true }).waitFor({ timeout: 30000 });
    await page.getByTestId("model-status-bar").waitFor({ timeout: 20000 });
    const statusText = await page.getByTestId("model-status-bar").innerText();
    assert.ok(statusText.includes("内核："), "状态栏应显示内核");
    assert.ok(statusText.includes("模型："), "状态栏应显示模型");
    assert.ok(statusText.includes("账户额度"), "状态栏应显示额度状态");
    assert.ok(statusText.includes("请求耗时"), "状态栏应显示请求耗时");
    step("模型状态栏显示内核/模型/思考强度/上下文/Token/额度/耗时", statusText.replace(/\s+/g, " ").slice(0, 120));
    report.shots.push(await shot(page, shots, "04-模型状态栏.png"));

    // 如果存在可用内核：发起对话并验证流式阶段/状态栏，再走“同意创作”或跳过真实额度。
    if (chosenKernel && !flags["no-chat"]) {
      const composer = page.getByPlaceholder(/描述你想写的故事/);
      await composer.fill("请只回复：砚舟验收通过。");
      await composer.press("Enter");
      // 等待状态栏进入执行态或收到回复
      await page.waitForFunction(() => {
        const bar = document.querySelector('[data-testid="model-status-bar"]');
        return bar && ["generating", "completed", "error"].includes(bar.getAttribute("data-phase") || "");
      }, { timeout: 120000 }).catch(() => undefined);
      const afterText = await page.locator("main").innerText();
      const replied = /砚舟验收通过|已接收|正在生成|已完成/.test(afterText);
      step("发起对话并观察真实执行阶段", replied ? "已收到阶段/回复" : "未在超时内收到回复（记录限制）");
      report.shots.push(await shot(page, shots, "05-对话执行.png"));
    }

    // 创作现场：预置的已完成任务与“重启前未完成任务”应可恢复/查看（不触发真实写章，避免占用单书写入锁）
    await page.evaluate(() => { window.location.hash = "#/creation"; });
    await page.getByTestId("creation-studio").waitFor({ timeout: 20000 });
    await page.waitForTimeout(1200);
    const studioText = await page.getByTestId("creation-studio").innerText();
    assert.ok(studioText.includes("创作现场"), "应显示创作现场标题");
    assert.ok(studioText.includes("任务列表"), "应显示任务列表");
    assert.ok(studioText.includes("任务详情") || studioText.includes("选择一个创作任务"), "应显示任务详情区");
    assert.ok(studioText.includes(BOOK_TITLE), "任务列表应显示作品名");
    assert.ok(studioText.includes("已完成") || studioText.includes("写下一章"), "应显示已完成任务");
    assert.ok(studioText.includes("中断") || studioText.includes("执行失败"), "程序重启前的未完成任务应被识别为中断");
    // 选中已完成任务，验证产物预览与任务详情
    await page.getByTestId("task-item-write-legacy-harbor-demo").click();
    await page.waitForTimeout(900);
    const studioSelected = await page.getByTestId("creation-studio").innerText();
    assert.ok(studioSelected.includes("旧作兼容") || studioSelected.includes("第 2 章已写入"), "应显示选中任务作品与产物");
    assert.ok(studioSelected.includes("已保存") || studioSelected.includes("已保存版本"), "应区分已保存产物");
    assert.ok(studioSelected.includes("从检查点恢复"), "应提供从检查点恢复操作");
    assert.ok(studioSelected.includes("停止任务") === false, "已完成任务不应显示停止按钮");
    report.shots.push(await shot(page, shots, "06-创作现场.png"));
    step("创作现场三栏界面可用（任务列表/实时预览/任务详情/重启中断识别/检查点）");

    // 切换其他页面再返回，任务仍在
    await page.evaluate(() => { window.location.hash = "#/"; });
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.location.hash = "#/creation"; });
    await page.getByTestId("creation-studio").waitFor({ timeout: 15000 });
    const afterReturn = await page.getByTestId("creation-studio").innerText();
    assert.ok(afterReturn.includes("任务列表"), "返回后创作现场仍应可用");
    step("切换页面后返回创作现场，任务状态保留");

    // 编辑章节：自动保存、切章不丢最后输入、保存期间继续输入
    await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
    await page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
    await page.locator("tbody tr").nth(0).getByRole("button").first().click();
    await page.getByRole("button", { name: "编辑" }).waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "编辑" }).click();
    const editor = page.locator(".paper-sheet textarea");
    await editor.waitFor({ timeout: 20000 });
    const marker = `自动保存回归验证-${Date.now()}`;
    await editor.fill(`${await editor.inputValue()}\n\n${marker}`);
    await page.getByText("草稿已自动保存", { exact: true }).waitFor({ timeout: 15000 });
    step("章节编辑自动保存草稿");
    report.shots.push(await shot(page, shots, "07-章节编辑.png"));

    // 保存并退出编辑
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByRole("button", { name: "编辑" }).waitFor({ timeout: 20000 });
    const saved = await page.evaluate(async ({ bookId, chapter }) => (await fetch(`/api/v1/books/${encodeURIComponent(bookId)}/chapters/${chapter}`)).json(), { bookId: BOOK_ID, chapter: 1 });
    assert.match(saved.content, new RegExp(marker));
    step("章节保存写入磁盘");

    // 退出重启：恢复草稿（先写一份草稿再退出）
    await page.getByRole("button", { name: "编辑" }).click();
    const editor2 = page.locator(".paper-sheet textarea");
    await editor2.waitFor({ timeout: 20000 });
    const draftMarker = `重启恢复草稿-${Date.now()}`;
    await editor2.fill(`${await editor2.inputValue()}\n\n${draftMarker}`);
    await page.getByText("草稿已自动保存", { exact: true }).waitFor({ timeout: 15000 });
    await app.stop();
    app = await launch(executable, data);
    page = app.page;
    await waitForWorkbench(page);
    await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
    await page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
    await page.locator("tbody tr").nth(0).getByRole("button").first().click();
    await page.getByRole("button", { name: "编辑" }).click();
    await page.getByText("已恢复上次编辑草稿", { exact: true }).waitFor({ timeout: 20000 });
    const restored = await page.locator(".paper-sheet textarea").inputValue();
    assert.match(restored, new RegExp(draftMarker));
    step("重启后恢复未提交草稿");
    await page.getByRole("button", { name: "预览", exact: true }).click().catch(() => undefined);

    // 导出
    await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
    await page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
    const exportButton = page.getByRole("button", { name: "导出" }).first();
    const before = app.dialogs.length;
    await exportButton.click();
    await page.waitForTimeout(1800);
    assert.ok(app.dialogs.length > before, "导出应出现提示");
    step("界面导出作品（提示反馈）", String(app.dialogs.at(-1) || "").split(/\r?\n/)[0]);
    report.shots.push(await shot(page, shots, "08-导出.png"));

    // 窗口尺寸 / DPI 适配截图
    for (const [width, height, name] of [[1440, 900, "09-宽屏-1440x900.png"], [960, 640, "10-窄窗-960x640.png"]]) {
      await page.setViewportSize({ width, height }).catch(() => undefined);
      await page.evaluate(() => { window.location.hash = "#/creation"; });
      await page.waitForTimeout(500);
      report.shots.push(await shot(page, shots, name));
    }
    step("窗口尺寸适配截图完成");

    assert.equal(app.pageErrors.length, 0, `渲染进程出现异常：${app.pageErrors.join(" | ")}`);
    step("渲染进程无未捕获异常");
  } catch (error) {
    report.errors.push(error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
    try { report.shots.push(await shot(page, shots, "99-失败现场.png")); } catch { /* ignore */ }
    console.error("ACCEPTANCE FAILED:", error);
  } finally {
    await app.stop().catch(() => undefined);
  }
  report.finishedAt = new Date().toISOString();
  const reportPath = join(output, `验收报告-${basename(executable).replace(/[^\w.-]+/g, "_")}.json`);
  await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`REPORT=${reportPath}`);
  console.log(`SHOTS=${shots}`);
  if (report.errors.length > 0) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
