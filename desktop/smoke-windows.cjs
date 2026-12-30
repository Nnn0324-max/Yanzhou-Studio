"use strict";

/**
 * 砚舟小说工作台 1.2.x Windows GUI 回归。
 *
 * 用法：node desktop/smoke-windows.cjs <Yanzhou Studio.exe> <输出目录> [--agent=codex|opencode|dsh|antigravity] [--no-model]
 *       --no-model 不会调用任何真实模型/本机 Agent，只验证界面、旧作品库、草稿与导出。
 *
 * 实测覆盖：
 *  - 中文/空格路径启动、单实例锁、受保护的 127.0.0.1 回环 API
 *  - 无新手模式，直接进入「砚舟小说工作台」工作台；反馈邮箱链接存在
 *  - 旧作品库兼容：预先写入 1.1.0 风格 inkos.json 与旧版布局作品，首页可读
 *  - 模型配置页检测本机 Agent，一键启用、设为默认模型并真实调用「测试连接」
 *  - 通过首页「写下一章」用本机 Agent 续写旧作品并落盘
 *  - 章节编辑草稿自动保存、退出重启后恢复、手工保存
 *  - 作品设置页导出 TXT 与 Word（UI 导出 + 下载接口），校验导出内容
 *  - 菜单与品牌检查（不出现新手创作/高级工作台）
 */

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { access, mkdir, mkdtemp, readFile, readdir, stat, writeFile } = require("node:fs/promises");
const net = require("node:net");
const { basename, dirname, join, resolve } = require("node:path");
const { chromium } = require("../packages/studio/node_modules/@playwright/test");

const BOOK_ID = "legacy-harbor";
const BOOK_TITLE = "旧作兼容";
const MARKER = "自动保存回归验证。";

function parseArgs(argv) {
  const positional = [];
  let agent = process.env.YANZHOU_SMOKE_AGENT || "codex";
  let noModel = false;
  for (const arg of argv) {
    if (arg.startsWith("--agent=")) agent = arg.slice("--agent=".length);
    else if (arg === "--no-model") noModel = true;
    else positional.push(arg);
  }
  return { executable: resolve(positional[0] || ""), output: resolve(positional[1] || ""), agent, noModel };
}

async function launch(executable, data) {
  await mkdir(data, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const port = await new Promise((done, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: found } = probe.address();
      probe.close(() => done(found));
    });
  });
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--data-dir=${data}`], {
    cwd: dirname(executable),
    env,
    windowsHide: false,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk.toString(); });
  await new Promise((done, reject) => {
    const started = Date.now();
    const timer = setTimeout(() => reject(new Error(`Electron DevTools did not start on port ${port}: ${log}`)), 60000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Electron exited ${code}: ${log}`)); });
    const poll = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) { clearTimeout(timer); done(); return; }
      } catch { /* keep polling */ }
      if (Date.now() - started > 60000) return;
      setTimeout(poll, 300);
    };
    void poll();
  }).catch((error) => { child.kill(); throw error; });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 30000 });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1/, { timeout: 45000 });
  const dialogs = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.accept().catch(() => undefined);
  });
  return {
    page,
    dialogs,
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

async function checkSingleInstance(executable, data) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const second = spawn(executable, [`--data-dir=${data}`], { cwd: dirname(executable), env, windowsHide: true, stdio: "ignore" });
  await new Promise((done, reject) => {
    const timeout = setTimeout(() => { second.kill(); reject(new Error("Second instance did not close")); }, 15000);
    second.once("error", (error) => { clearTimeout(timeout); reject(error); });
    second.once("exit", () => { clearTimeout(timeout); done(); });
  });
}

async function writeLegacyFixture(dataHome, preferLocalAgent = false) {
  const workspace = join(dataHome, "作品库");
  const bookDir = join(workspace, "books", BOOK_ID);
  await mkdir(join(bookDir, "story"), { recursive: true });
  await mkdir(join(bookDir, "chapters"), { recursive: true });
  await writeFile(join(workspace, "inkos.json"), JSON.stringify({
    name: "砚舟小说工作台",
    version: "0.1.0",
    language: "zh",
    llm: preferLocalAgent
      ? {
          provider: "custom",
          service: "local-agent",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: "",
          model: "auto",
          defaultModel: "auto",
          configSource: "studio",
          temperature: 0.7,
          apiFormat: "chat",
          stream: false,
          services: [{ service: "local-agent", models: ["auto"], apiFormat: "chat", stream: false }],
        }
      : {
          provider: "openai",
          service: "deepseek",
          baseUrl: "https://api.deepseek.com",
          apiKey: "",
          model: "deepseek-v4-flash",
          defaultModel: "deepseek-v4-flash",
          configSource: "studio",
          temperature: 0.7,
          apiFormat: "chat",
          stream: false,
          services: [{ service: "deepseek", models: ["deepseek-v4-flash"] }],
        },
  }, null, 2), "utf8");
  const now = "2026-01-01T00:00:00.000Z";
  await writeFile(join(bookDir, "book.json"), JSON.stringify({
    id: BOOK_ID,
    title: BOOK_TITLE,
    platform: "other",
    genre: "urban",
    status: "active",
    targetChapters: 3,
    chapterWordCount: 1000,
    language: "zh",
    createdAt: now,
    updatedAt: now,
    writing: { reviewMode: "manual", revisionGate: "lenient" },
  }, null, 2), "utf8");
  await writeFile(join(bookDir, "story", "story_bible.md"), [
    "# 故事设定",
    "",
    "海港城只在退潮时收到未来来信。主角林枝是港城邮差，谨慎而好奇。",
    "旧作兼容测试：作品采用 1.1.0 旧版剧情文件布局，没有 outline/story_frame.md。",
    "",
  ].join("\n"), "utf8");
  await writeFile(join(bookDir, "story", "volume_outline.md"), [
    "# 分卷大纲",
    "",
    "## 第一章 旧章",
    "林枝在码头捡到第一封来信。",
    "",
    "## 第二章 灯塔回信",
    "林枝循着信里的线索前往废弃灯塔，寻找寄件人。",
    "",
  ].join("\n"), "utf8");
  await writeFile(join(bookDir, "story", "character_matrix.md"), [
    "# 角色矩阵",
    "",
    "## 林枝",
    "",
    "年轻邮差，谨慎、好奇，习惯把疑问记在邮戳本上。",
    "",
  ].join("\n"), "utf8");
  await writeFile(join(bookDir, "story", "pending_hooks.md"), "# 伏笔\n\n- 未来来信是谁寄出的？\n", "utf8");
  await writeFile(join(bookDir, "story", "current_state.md"), "# 当前状态\n\n- 林枝刚收到第一封未来来信，尚未前往灯塔。\n", "utf8");
  const first = "# 第一章 旧章\n\n海港的潮水退到六码线外时，林枝在缆桩旁发现了一只干燥的信封。寄信人栏写着她的名字，日期却是明天。";
  await writeFile(join(bookDir, "chapters", "0001_legacy.md"), `${first}\n`, "utf8");
  await writeFile(join(bookDir, "chapters", "index.json"), JSON.stringify([{
    number: 1,
    title: "旧章",
    status: "approved",
    wordCount: first.length,
    createdAt: now,
    updatedAt: now,
    auditIssues: [],
    lengthWarnings: [],
  }], null, 2), "utf8");
  return { workspace, bookDir };
}

async function waitForWorkbench(page) {
  await page.getByText("砚舟小说工作台").first().waitFor({ timeout: 30000 });
  await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 30000 });
  const body = await page.locator("body").innerText();
  assert.doesNotMatch(body, /新手创作|高级工作台|免密钥演练/);
  assert.equal(await page.title(), "砚舟小说工作台");
  const mailto = await page.locator('a[href^="mailto:contact@fossradar.com"]').count();
  assert.ok(mailto >= 1, "缺少 contact@fossradar.com 反馈入口");
}

async function chooseAgent(page, preferred) {
  const info = await page.evaluate(async () => (await fetch("/api/v1/local-agent")).json());
  const available = info.kernels.filter((kernel) => kernel.available && kernel.id !== "custom");
  assert.ok(available.length > 0, "未检测到任何可用的本机 Agent 内核");
  const chosen = available.find((kernel) => kernel.id === preferred) ?? available[0];
  console.log(`AGENT_DETECTED ${available.map((kernel) => `${kernel.id}:${kernel.mode || kernel.recommendedMode || "cli"}`).join(", ")}`);
  await page.getByTestId(`local-agent-enable-${chosen.id}`).click();
  await page.getByTestId("local-agent-active-badge").waitFor({ timeout: 30000 });
  await page.getByTestId("local-agent-message").filter({ hasText: "已启用" }).waitFor({ timeout: 30000 });
  return chosen;
}

async function waitForChapterCount(page, count, timeoutMs, dialogs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (dialogs.some((message) => /失败|错误|failed|error/i.test(message))) {
      throw new Error(`创作过程弹出错误：${dialogs.at(-1)}`);
    }
    const payload = await page.evaluate(async (bookId) => {
      const response = await fetch(`/api/v1/books/${encodeURIComponent(bookId)}`);
      if (!response.ok) return null;
      return response.json();
    }, BOOK_ID);
    if (payload && (payload.chapters?.length ?? 0) >= count) return Date.now() - started;
    await new Promise((done) => setTimeout(done, 1500));
  }
  throw new Error(`等待章节数达到 ${count} 超时（${timeoutMs}ms）`);
}

async function openChapterFromDetail(page, rowIndex = 1) {
  await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
  await page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
  await page.locator("tbody tr").nth(rowIndex).getByRole("button").first().click();
  await page.getByRole("button", { name: "编辑" }).waitFor({ timeout: 20000 });
}

async function saveExportViaApi(page, label, filename, outDir) {
  const href = `/api/v1/books/${encodeURIComponent(BOOK_ID)}/export?format=${filename.endsWith(".docx") ? "docx" : "txt"}`;
  const result = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return { status: response.status, bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
  }, href);
  assert.equal(result.status, 200, `${label} 下载失败`);
  const target = join(outDir, filename);
  await writeFile(target, Buffer.from(result.bytes));
  const bytes = await readFile(target);
  if (filename.endsWith(".docx")) assert.equal(bytes.subarray(0, 2).toString(), "PK");
  else assert.match(bytes.toString("utf8"), new RegExp(MARKER));
  return target;
}

async function main() {
  const { executable, output, agent: preferredAgent, noModel } = parseArgs(process.argv.slice(2));
  assert.ok(executable && output, "用法：node desktop/smoke-windows.cjs <exe> <output-dir> [--agent=dsh]");
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(join(output, "验证 中文 空格-"));
  const data = join(dir, "应用数据 中文");
  await writeLegacyFixture(data, noModel);
  const started = Date.now();
  let app = await launch(executable, data);
  let page = app.page;
  page.on("pageerror", (error) => console.error("RENDERER", error.message));
  try {
    const url = new URL(page.url());
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal((await fetch(new URL("/api/v1/project", url))).status, 403);
    console.log("PASS first-run window, authenticated loopback and 403 without session");
    await waitForWorkbench(page);
    console.log("PASS workbench default entry, brand, feedback mailto and legacy library listing");
    if (/portable/i.test(basename(executable))) {
      // 便携版是 NSIS 自解压包装器，包装器进程会等待子进程退出，不能用“包装器是否退出”判断单实例。
      console.log("SKIP second-process probe for NSIS portable wrapper (wrapper waits for child)");
    } else {
      await checkSingleInstance(executable, data);
      console.log("PASS second process exits and existing workspace stays open");
    }

    if (noModel) {
      await page.evaluate(() => { window.location.hash = "#/book/new"; });
      await page.getByText("从一个想法开始", { exact: true }).waitFor({ timeout: 30000 });
      await page.getByTestId("book-create-starters").waitFor({ timeout: 20000 });
      assert.equal(await page.locator('[data-testid="book-create-starters"] button').count(), 3);
      await page.getByTestId("book-create-starters").locator("button").first().click();
      const composer = page.getByPlaceholder(/描述你想写的故事/);
      await composer.waitFor({ timeout: 20000 });
      assert.match(await composer.inputValue(), /都市悬疑/);
      await page.getByTestId("book-create-form-link").click();
      await page.getByTestId("book-create-chat-link").waitFor({ timeout: 20000 });
      await page.getByTestId("book-create-local-agent-note").waitFor({ timeout: 20000 });
      assert.equal(await page.getByText("需要先让 AI 帮你补设定？").count(), 0);
      console.log("PASS new-book chat empty state, inspiration fill, form switch and local-agent form mode");
      await page.getByTestId("book-create-chat-link").click();
      await page.getByText("从一个想法开始", { exact: true }).waitFor({ timeout: 20000 });
      await page.evaluate(() => { window.location.hash = "#/"; });
      await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 30000 });
    } else {
      await page.getByRole("button", { name: "模型配置" }).click();
      await page.getByTestId("local-agent-panel").waitFor({ timeout: 30000 });
      const chosen = await chooseAgent(page, preferredAgent);
      const inkAfterEnable = JSON.parse(await readFile(join(data, "作品库", "inkos.json"), "utf8"));
      assert.equal(inkAfterEnable.llm.service, "local-agent");
      assert.equal(inkAfterEnable.llm.model, "auto");
      assert.ok(await stat(join(data, "local-agent.json")).then(() => true, () => false));
      console.log(`PASS local agent enabled as default model (${chosen.id})`);
      const testStarted = Date.now();
      await page.getByTestId("local-agent-test").click();
      await page.getByTestId("local-agent-message").filter({ hasText: /连接成功/ }).waitFor({ timeout: 150000 });
      console.log(`PASS real local agent test connection via GUI (${chosen.id}, ${Date.now() - testStarted}ms)`);

      await page.evaluate(() => { window.location.hash = "#/"; });
      await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 30000 });
      await page.getByRole("button", { name: "写下一章" }).first().click();
      const writeMs = await waitForChapterCount(page, 2, 720000, app.dialogs);
      console.log(`PASS local agent wrote next chapter of legacy book (${writeMs}ms)`);
    }

    const rowIndex = noModel ? 0 : 1;
    const chapterNumber = noModel ? 1 : 2;
    await openChapterFromDetail(page, rowIndex);
    await page.getByRole("button", { name: "编辑" }).click();
    const editor = page.locator(".paper-sheet textarea");
    await editor.waitFor({ timeout: 20000 });
    await editor.fill(`${await editor.inputValue()}\n\n${MARKER}`);
    await page.getByText("草稿已自动保存", { exact: true }).waitFor({ timeout: 15000 });
    console.log("PASS chapter editor autosaved draft");
    await app.stop();
    const closingUntil = Date.now() + 6000;
    while (Date.now() < closingUntil && await fetch(new URL("/", url)).then(() => true, () => false)) await new Promise((done) => setTimeout(done, 200));
    await assert.rejects(fetch(new URL("/", url)));
    console.log("PASS loopback closed with app");

    app = await launch(executable, data);
    page = app.page;
    await waitForWorkbench(page);
    await openChapterFromDetail(page, rowIndex);
    await page.getByRole("button", { name: "编辑" }).click();
    await page.getByText("已恢复上次编辑草稿", { exact: true }).waitFor({ timeout: 20000 });
    const restored = page.locator(".paper-sheet textarea");
    assert.match(await restored.inputValue(), new RegExp(MARKER));
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByRole("button", { name: "编辑" }).waitFor({ timeout: 20000 });
    const savedChapter = await page.evaluate(async ({ bookId, chapter }) => {
      const response = await fetch(`/api/v1/books/${encodeURIComponent(bookId)}/chapters/${chapter}`);
      return response.json();
    }, { bookId: BOOK_ID, chapter: chapterNumber });
    assert.match(savedChapter.content, new RegExp(MARKER));
    console.log("PASS reopen, restore draft and save chapter to disk");

    // v1.3.0 起章节路由写入 hash（刷新后仍停留在章节页）；导出回归显式进入作品设置页。
    await page.reload();
    await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 30000 });
    await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
    const formatSelect = page.locator("select").filter({ has: page.locator('option[value="docx"]') }).first();
    await formatSelect.waitFor({ timeout: 20000 });
    const exportButtons = page.getByRole("button", { name: "导出" });
    const beforeTxt = app.dialogs.length;
    await exportButtons.click();
    await new Promise((done) => setTimeout(done, 1500));
    assert.ok(app.dialogs.length > beforeTxt, "TXT 导出未出现成功提示");
    assert.match(app.dialogs.at(-1), /已导出到项目目录/);
    const txtPath = app.dialogs.at(-1).split(/\r?\n/)[1]?.trim();
    assert.ok(txtPath && await stat(txtPath).then(() => true, () => false), "TXT 导出文件不存在");
    assert.match(await readFile(txtPath, "utf8"), new RegExp(MARKER));

    await formatSelect.selectOption("docx");
    const beforeDocx = app.dialogs.length;
    await exportButtons.click();
    await new Promise((done) => setTimeout(done, 1500));
    assert.ok(app.dialogs.length > beforeDocx, "Word 导出未出现成功提示");
    assert.match(app.dialogs.at(-1), /已导出到项目目录/);
    const docxPath = app.dialogs.at(-1).split(/\r?\n/)[1]?.trim();
    assert.ok(docxPath && await stat(docxPath).then(() => true, () => false), "Word 导出文件不存在");
    assert.equal((await readFile(docxPath)).subarray(0, 2).toString(), "PK");
    console.log("PASS UI export TXT and Word to project directory");

    const dlTxt = await saveExportViaApi(page, "TXT", "作品.txt", dir);
    const dlDocx = await saveExportViaApi(page, "Word", "作品.docx", dir);
    console.log(`PASS export downloads: ${dlTxt.split(/[\\/]/).pop()}, ${dlDocx.split(/[\\/]/).pop()}`);
    await page.screenshot({ path: join(dir, "重启恢复.png") });
    console.log(`DATA=${dir}`);
    console.log(`TOTAL_MS=${Date.now() - started}`);
  } finally {
    await app.stop().catch(() => undefined);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
