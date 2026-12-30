"use strict";

/**
 * 砚舟小说工作台性能基准（修改前/后通用）。
 *
 * 用法：node desktop/perf-benchmark.cjs <Yanzhou Studio.exe> <输出目录> [--label=before] [--keep-data] [--data-dir=...]
 *
 * 测量：
 *  - 冷启动（全新数据目录）与热启动（同一数据目录再次启动）
 *  - 大型作品库（50 本 + 1 本 200 章长篇）书架加载耗时与请求数
 *  - 连续切页 30 次的切换耗时（P50/P95）、整页导航次数、产生的 API 请求数
 *  - 章节编辑器输入反馈 P50/P95
 *  - 连续切页 100 次前后的 JS 堆与渲染进程工作集
 * 所有数字来自真实 Electron 运行，不使用模拟值。
 */

const { spawn, execFileSync } = require("node:child_process");
const { mkdir, mkdtemp, writeFile, readFile, stat } = require("node:fs/promises");
const net = require("node:net");
const { dirname, join, resolve } = require("node:path");
const { chromium } = require("../packages/studio/node_modules/@playwright/test");

const SAMPLES = 5;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (const arg of argv) {
    if (arg.startsWith("--")) {
      const [key, value] = arg.slice(2).split("=");
      flags[key] = value === undefined ? true : value;
    } else {
      positional.push(arg);
    }
  }
  return { executable: resolve(positional[0] || ""), output: resolve(positional[1] || ""), flags };
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

function summarize(values) {
  if (!values.length) return { count: 0, p50: null, p95: null, max: null, mean: null };
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: Math.round(Math.max(...values) * 100) / 100,
    mean: Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100,
  };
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

function nowMs() {
  return Number(process.hrtime.bigint() / 1000n) / 1000;
}

async function launch(executable, data) {
  await mkdir(data, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const port = await freePort();
  const started = nowMs();
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--data-dir=${data}`], {
    cwd: dirname(executable),
    env,
    windowsHide: false,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk.toString(); });
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`DevTools 未启动: ${log.slice(-2000)}`)), 90000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Electron 提前退出 ${code}: ${log.slice(-2000)}`)); });
    const poll = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) { clearTimeout(timer); done(); return; }
      } catch { /* 继续轮询 */ }
      setTimeout(poll, 100);
    };
    void poll();
  });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 30000 });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1/, { timeout: 60000 });
  const urlMs = nowMs() - started;
  await page.getByText("砚舟小说工作台").first().waitFor({ timeout: 60000 });
  const workbenchMs = nowMs() - started;
  page.on("dialog", (dialog) => dialog.accept().catch(() => undefined));
  return {
    page,
    child,
    urlMs: Math.round(urlMs),
    workbenchMs: Math.round(workbenchMs),
    stop: async () => {
      await page.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
      await new Promise((done) => {
        if (child.exitCode !== null) return done();
        const timer = setTimeout(() => { child.kill(); done(); }, 4000);
        child.once("exit", () => { clearTimeout(timer); done(); });
      });
    },
  };
}

async function writeBook(workspace, id, title, chapterCount, genre = "urban") {
  const bookDir = join(workspace, "books", id);
  await mkdir(join(bookDir, "story"), { recursive: true });
  await mkdir(join(bookDir, "chapters"), { recursive: true });
  const now = "2026-01-01T00:00:00.000Z";
  await writeFile(join(bookDir, "book.json"), JSON.stringify({
    id, title, platform: "other", genre, status: "active",
    targetChapters: Math.max(chapterCount, 20), chapterWordCount: 2000, language: "zh",
    createdAt: now, updatedAt: now, writing: { reviewMode: "manual", revisionGate: "lenient" },
  }, null, 2), "utf8");
  await writeFile(join(bookDir, "story", "story_bible.md"), `# ${title}\n\n这是一部用于性能基准测试的作品。主角在潮汐与旧信之间寻找答案。\n`, "utf8");
  await writeFile(join(bookDir, "story", "volume_outline.md"), "# 分卷大纲\n\n## 第一卷\n\n潮汐邮局收到未来来信。\n", "utf8");
  const index = [];
  for (let chapter = 1; chapter <= chapterCount; chapter += 1) {
    const number = String(chapter).padStart(4, "0");
    const titleText = `第${chapter}章 潮声${chapter}`;
    const paragraph = `海港的潮水退到六码线外时，林枝在缆桩旁发现了一只干燥的信封。寄信人栏写着她的名字，日期却是明天。她沿着旧码头走到灯塔下，听见风里传来细小的回信声。第${chapter}次潮汐带来新的线索，她把每一封信按日期排好，决定在天亮前找到寄件人。`;
    const body = `# ${titleText}\n\n${Array.from({ length: 12 }, (_, i) => `${paragraph}（${i + 1}）`).join("\n\n")}\n`;
    await writeFile(join(bookDir, "chapters", `${number}_chapter.md`), body, "utf8");
    index.push({ number: chapter, title: `潮声${chapter}`, status: chapter % 3 === 0 ? "approved" : "drafted", wordCount: body.length, createdAt: now, updatedAt: now, auditIssues: [], lengthWarnings: [] });
  }
  await writeFile(join(bookDir, "chapters", "index.json"), JSON.stringify(index, null, 2), "utf8");
}

async function createFixture(data, { books, longChapters }) {
  const workspace = join(data, "作品库");
  await mkdir(join(workspace, "books"), { recursive: true });
  await writeFile(join(workspace, "inkos.json"), JSON.stringify({
    name: "砚舟小说工作台", version: "0.1.0", language: "zh",
    llm: {
      provider: "openai", service: "deepseek", baseUrl: "https://api.deepseek.com", apiKey: "",
      model: "deepseek-v4-flash", defaultModel: "deepseek-v4-flash", configSource: "studio",
      temperature: 0.7, apiFormat: "chat", stream: false,
      services: [{ service: "deepseek", models: ["deepseek-v4-flash"] }],
    },
  }, null, 2), "utf8");
  for (let i = 1; i <= books; i += 1) {
    const id = `perf-book-${String(i).padStart(3, "0")}`;
    await writeBook(workspace, id, `性能基准作品 ${String(i).padStart(3, "0")}`, 2, i % 2 === 0 ? "mystery" : "urban");
  }
  if (longChapters > 0) {
    await writeBook(workspace, "perf-long-book", "长篇基准作品", longChapters, "fantasy");
  }
  return workspace;
}

async function apiTimings(page) {
  return page.evaluate(async () => {
    const measure = async (url) => {
      const started = performance.now();
      const response = await fetch(url);
      const body = await response.json().catch(() => null);
      return { ms: performance.now() - started, status: response.status, books: body?.books?.length ?? null, error: body?.error?.message ?? body?.error ?? null };
    };
    return {
      books: await measure("/api/v1/books"),
      longBook: await measure("/api/v1/books/perf-long-book"),
      logs: await measure("/api/v1/logs"),
    };
  });
}

async function measureSwitches(page, targets) {
  return page.evaluate(async (sequence) => {
    const waitForRoute = ({ hash, ready, selector }) => new Promise((resolvePromise) => {
      const started = performance.now();
      const visible = () => {
        if (selector) {
          const element = document.querySelector(selector);
          if (element && element.getBoundingClientRect().height > 0) return true;
        }
        if (ready) {
          const active = document.querySelector('[data-route-active="true"]');
          if (active && active.innerText.includes(ready)) return true;
          if (!active && document.body.innerText.includes(ready)) return true;
        }
        return false;
      };
      const check = () => {
        if (visible()) {
          requestAnimationFrame(() => requestAnimationFrame(() => resolvePromise(performance.now() - started)));
          return;
        }
        if (performance.now() - started > 8000) { resolvePromise(-1); return; }
        requestAnimationFrame(check);
      };
      window.location.hash = hash;
      requestAnimationFrame(check);
    });
    const results = [];
    const resourcesOf = () => performance.getEntriesByType("resource").filter((entry) => entry.name.includes("/api/v1/")).length;
    for (const target of sequence) {
      const before = resourcesOf();
      const ms = await waitForRoute(target);
      await new Promise((done) => setTimeout(done, 120));
      results.push({ hash: target.hash, ms: ms < 0 ? null : Math.round(ms * 100) / 100, apiRequests: resourcesOf() - before });
    }
    return results;
  }, targets);
}

async function measureInput(page, selector, samples) {
  return page.evaluate(async ({ selector: target, samples: count }) => {
    const input = document.querySelector(target);
    if (!input) return { error: "input not found" };
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
    const values = [];
    for (let i = 0; i < count; i += 1) {
      const started = performance.now();
      setter.call(input, `${input.value}字`);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      await new Promise((done) => setTimeout(done, 0));
      values.push(performance.now() - started);
    }
    return { values: values.map((value) => Math.round(value * 100) / 100) };
  }, { selector, samples });
}

async function processWorkingSetMb() {
  try {
    const output = execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Process -Name 'Yanzhou Studio' -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum"], { encoding: "utf8" }).trim();
    const bytes = Number(output.replace(/[^\d.]/g, ""));
    return Number.isFinite(bytes) && bytes > 0 ? Math.round((bytes / 1024 / 1024) * 10) / 10 : null;
  } catch {
    return null;
  }
}

async function heapMb(page) {
  try {
    return await page.evaluate(() => {
      const memory = performance.memory;
      return memory ? Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10 : null;
    });
  } catch {
    return null;
  }
}

async function main() {
  const { executable, output, flags } = parseArgs(process.argv.slice(2));
  if (!executable || !output) throw new Error("用法：node desktop/perf-benchmark.cjs <exe> <out-dir> [--label=before]");
  const label = String(flags.label || "run");
  await mkdir(output, { recursive: true });
  const providedData = typeof flags["data-dir"] === "string" ? resolve(flags["data-dir"]) : null;
  const root = providedData ?? await mkdtemp(join(output, `perf-data-${label}-`));
  const result = { label, executable, timestamp: new Date().toISOString(), fixture: { books: 50, longChapters: 200 }, cold: null, warm: null, api: null, switchCycles: [], input: null, longSwitches: null, errors: [] };

  // 冷启动：全新数据目录。
  await createFixture(root, { books: 50, longChapters: 200 });
  let app = await launch(executable, root);
  result.cold = { urlMs: app.urlMs, workbenchMs: app.workbenchMs };
  try {
    // 书架接口与首屏。
    await app.page.getByText("性能基准作品 001", { exact: true }).first().waitFor({ timeout: 60000 });
    result.api = await apiTimings(app.page);

    // 30 次切页：首页 / 模型 / 设置 / 日志 / 表单 / 创作对话。
    const targets = [
      { hash: "#/", ready: "性能基准作品 001" },
      { hash: "#/services", ready: "服务商管理" },
      { hash: "#/settings", ready: "项目设置" },
      { hash: "#/logs", ready: "日志" },
      { hash: "#/book/new/form", ready: "创建书籍" },
      { hash: "#/book/new", ready: "从一个想法开始" },
    ];
    const sequence = Array.from({ length: 30 }, (_, index) => targets[index % targets.length]);
    result.switchCycles = await measureSwitches(app.page, sequence);

    // 章节编辑器输入延迟：进入长篇作品设置 → 打开第一章 → 编辑。
    await app.page.evaluate(() => { window.location.hash = "#/"; });
    await new Promise((done) => setTimeout(done, 600));
    await app.page.evaluate(() => { window.location.hash = "#/book/perf-long-book/settings"; });
    await app.page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
    await app.page.locator("tbody tr").nth(2).getByRole("button").first().click();
    await app.page.getByRole("button", { name: "编辑" }).click({ timeout: 20000 });
    const textarea = app.page.locator(".paper-sheet textarea");
    await textarea.waitFor({ timeout: 20000 });
    await textarea.evaluate((element) => element.setAttribute("data-perf-input", "true"));
    const input = await measureInput(app.page, '[data-perf-input="true"]', 40);
    result.input = input.error ? { error: input.error } : { summary: summarize(input.values), values: input.values };

    // 连续 100 次切页观察资源增长。
    const before = { heapMb: await heapMb(app.page), rssMb: await processWorkingSetMb() };
    const longSequence = Array.from({ length: 100 }, (_, index) => [targets[0], targets[1], targets[3], targets[2], targets[5]][index % 5]);
    const longResults = await measureSwitches(app.page, longSequence);
    await new Promise((done) => setTimeout(done, 1500));
    const after = { heapMb: await heapMb(app.page), rssMb: await processWorkingSetMb() };
    result.longSwitches = {
      before,
      after,
      heapDeltaMb: before.heapMb != null && after.heapMb != null ? Math.round((after.heapMb - before.heapMb) * 10) / 10 : null,
      rssDeltaMb: before.rssMb != null && after.rssMb != null ? Math.round((after.rssMb - before.rssMb) * 10) / 10 : null,
      switch: summarize(longResults.map((item) => item.ms).filter((value) => value != null)),
      apiRequestsTotal: longResults.reduce((sum, item) => sum + item.apiRequests, 0),
      navEntries: await app.page.evaluate(() => performance.getEntriesByType("navigation").length),
    };
    // 第二轮 100 次切页：区分“常驻页面首次填充”与持续泄漏（缓存有上限，第二轮应趋于平稳）。
    const mid = { heapMb: await heapMb(app.page), rssMb: await processWorkingSetMb() };
    const secondResults = await measureSwitches(app.page, longSequence);
    await new Promise((done) => setTimeout(done, 1500));
    const end = { heapMb: await heapMb(app.page), rssMb: await processWorkingSetMb() };
    result.longSwitches.secondRound = {
      before: mid,
      after: end,
      heapDeltaMb: mid.heapMb != null && end.heapMb != null ? Math.round((end.heapMb - mid.heapMb) * 10) / 10 : null,
      rssDeltaMb: mid.rssMb != null && end.rssMb != null ? Math.round((end.rssMb - mid.rssMb) * 10) / 10 : null,
      apiRequestsTotal: secondResults.reduce((sum, item) => sum + item.apiRequests, 0),
      switch: summarize(secondResults.map((item) => item.ms).filter((value) => value != null)),
    };
  } catch (error) {
    result.errors.push(`cold-run: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await app.stop().catch(() => undefined);
  }

  // 热启动：同一数据目录再次启动。
  try {
    app = await launch(executable, root);
    result.warm = { urlMs: app.urlMs, workbenchMs: app.workbenchMs };
    await app.page.getByText("性能基准作品 001", { exact: true }).first().waitFor({ timeout: 60000 });
    result.warmShelfApi = await apiTimings(app.page);
  } catch (error) {
    result.errors.push(`warm-run: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await app.stop().catch(() => undefined);
  }

  const switchMs = result.switchCycles.map((item) => item.ms).filter((value) => typeof value === "number");
  result.summary = {
    coldStartMs: result.cold?.workbenchMs ?? null,
    warmStartMs: result.warm?.workbenchMs ?? null,
    switchP50Ms: percentile(switchMs, 50),
    switchP95Ms: percentile(switchMs, 95),
    switchApiPerSwitch: result.switchCycles.length ? Math.round((result.switchCycles.reduce((sum, item) => sum + item.apiRequests, 0) / result.switchCycles.length) * 100) / 100 : null,
    booksApiMs: result.api?.books?.ms != null ? Math.round(result.api.books.ms * 100) / 100 : null,
    booksApiBooks: result.api?.books?.books ?? null,
    inputP95Ms: result.input?.summary?.p95 ?? null,
    heapDelta100SwitchesMb: result.longSwitches?.heapDeltaMb ?? null,
    heapDeltaSecond100SwitchesMb: result.longSwitches?.secondRound?.heapDeltaMb ?? null,
    apiRequests100Switches: result.longSwitches?.apiRequestsTotal ?? null,
    fullPageNavs: result.longSwitches?.navEntries ?? null,
  };

  const jsonPath = join(output, `perf-${label}.json`);
  await writeFile(jsonPath, JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify({ jsonPath, summary: result.summary, errors: result.errors }, null, 2));
  if (result.errors.length > 0 && result.summary.coldStartMs == null) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
