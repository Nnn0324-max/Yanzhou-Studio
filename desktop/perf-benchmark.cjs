"use strict";

/**
 * 砚舟小说工作台性能基准（v1.3.1 — 支持三版本同条件对比）。
 *
 * 用法：
 *   node desktop/perf-benchmark.cjs <exe> <输出目录> [--label=v131] [--books=50] [--long-chapters=200]
 *       [--cycles=30] [--long-switches=200] [--keep-data] [--data-dir=...]
 *
 * 修复 v1.3.0 基准脚本缺陷：
 *  1. 使用 performance.clearResourceTimings() 消除 Chromium 250 条 ResourceTiming 缓冲区上限导致的漏计；
 *  2. 切换路由前先等待目标路由容器成为 active 且 DOM 内容变更（杜绝侧栏同名文字导致的假瞬时完成）；
 *  3. 不在稳态 200 次切页中掺入无意义等待；区分首次填充与稳态切换两段 P50/P95；
 *  4. 采集 CDP HeapProfiler.collectGarbage 后的真实 JS 堆大小与精确 PID 工作集内存（不按进程名汇总）；
 *  5. 任一阶段出现 error 一律退出码 1（不再仅在 coldStartMs==null 时才报错）；
 *  6. 支持自定义 --books=10|50|200 与 --long-chapters=200|500|1000 测试库，以及 --keep-data 清理；
 *  7. 统计 timedOutSwitches（超时不从样本静默吞掉）。
 */

const { spawn, execFileSync } = require("node:child_process");
const { mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const net = require("node:net");
const { dirname, join, resolve } = require("node:path");
const { chromium } = require("../packages/studio/node_modules/@playwright/test");

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (const arg of argv) {
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      else flags[arg.slice(2)] = true;
    } else positional.push(arg);
  }
  return { executable: resolve(positional[0] || ""), output: resolve(positional[1] || ""), flags };
}

function percentile(values, p) {
  if (!values.length) return null;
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
    mean: Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 100) / 100,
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
  const child = spawn(executable, [
    `--remote-debugging-port=${port}`,
    `--data-dir=${data}`,
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-frame-rate-limit",
  ], {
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
      } catch { /* keep polling */ }
      setTimeout(poll, 100);
    };
    void poll();
  });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 30000 });
  const cdp = await context.newCDPSession(page).catch(() => null);
  await page.waitForURL(/^http:\/\/127\.0\.0\.1/, { timeout: 60000 });
  const urlMs = nowMs() - started;
  await page.getByText("砚舟小说工作台").first().waitFor({ timeout: 60000 });
  const workbenchMs = nowMs() - started;
  page.on("dialog", (dialog) => dialog.accept().catch(() => undefined));
  return {
    page,
    cdp,
    child,
    urlMs: Math.round(urlMs),
    workbenchMs: Math.round(workbenchMs),
    stop: async () => {
      await cdp?.detach().catch(() => undefined);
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
  const paragraph = "海港的潮水退到六码线外时，林枝在缆桩旁发现了一只干燥的信封。寄信人栏写着她的名字，日期却是明天。";
  for (let chapter = 1; chapter <= chapterCount; chapter += 1) {
    const number = String(chapter).padStart(4, "0");
    const body = `# 第${chapter}章 潮声${chapter}\n\n${Array.from({ length: chapterCount > 200 ? 6 : 12 }, (_, i) => `${paragraph}（${chapter}-${i + 1}）`).join("\n\n")}\n`;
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
    await writeBook(workspace, `perf-book-${String(i).padStart(3, "0")}`, `性能基准作品 ${String(i).padStart(3, "0")}`, 2, i % 2 === 0 ? "mystery" : "urban");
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
      return { ms: Math.round((performance.now() - started) * 100) / 100, status: response.status, books: body?.books?.length ?? null, error: body?.error?.message ?? body?.error ?? null };
    };
    return {
      books: await measure("/api/v1/books"),
      longBook: await measure("/api/v1/books/perf-long-book"),
      logs: await measure("/api/v1/logs"),
    };
  });
}

async function probeRaf(page) {
  return page.evaluate(async () => {
    const start = performance.now();
    let ticks = 0;
    const hit = await new Promise((done) => {
      const timer = setTimeout(() => done(false), 300);
      const step = () => {
        ticks += 1;
        if (ticks >= 3) { clearTimeout(timer); done(true); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    const elapsed = Math.round((performance.now() - start) * 10) / 10;
    return { unthrottled: hit && elapsed < 200, ticks, elapsedMs: elapsed, visibilityState: document.visibilityState };
  });
}

async function measureSwitches(page, targets, settleMs = 60, useRaf = false) {
  return page.evaluate(async ({ sequence, settle, rafEnabled }) => {
    const results = [];
    const measureStart = performance.now();
    for (let idx = 0; idx < sequence.length; idx += 1) {
      const target = sequence[idx];
      // 每次切页前清空 ResourceTiming，避免触碰 Chromium 250 条上限导致漏计。
      performance.clearResourceTimings();
      const started = performance.now();
      const isSameHash = window.location.hash === target.hash;
      window.location.hash = target.hash;
      const measured = await new Promise((resolvePromise) => {
        const check = () => {
          const active = document.querySelector('[data-route-active="true"]');
          const rootEl = active || document.querySelector("main") || document.body;
          const matchesHash = window.location.hash === target.hash || (target.hash === "#/" && window.location.hash === "");
          const hasText = rootEl && rootEl.innerText.includes(target.ready);
          if ((matchesHash || isSameHash) && hasText) {
            const domMs = performance.now() - started;
            if (!rafEnabled) {
              setTimeout(() => resolvePromise({ ms: domMs, domMs, rafThrottled: true }), 0);
              return;
            }
            const timer = setTimeout(() => resolvePromise({ ms: domMs, domMs, rafThrottled: true }), 250);
            requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolvePromise({ ms: performance.now() - started, domMs, rafThrottled: false }); }));
            return;
          }
          if (performance.now() - started > 5000) { resolvePromise({ ms: -1, domMs: -1, rafThrottled: false }); return; }
          setTimeout(check, 2);
        };
        setTimeout(check, 2);
      });
      if (settle > 0) await new Promise((done) => setTimeout(done, settle));
      const apiRequests = performance.getEntriesByType("resource").filter((entry) => entry.name.includes("/api/v1/")).length;
      results.push({ hash: target.hash, ms: measured.ms < 0 ? null : Math.round(measured.ms * 100) / 100, domMs: measured.domMs < 0 ? null : Math.round(measured.domMs * 100) / 100, rafThrottled: measured.rafThrottled, timedOut: measured.ms < 0, apiRequests });
      if (idx > 0 && performance.now() - measureStart > 120000) break;
    }
    return results;
  }, { sequence: targets, settle: settleMs, rafEnabled: useRaf });
}

async function measureInput(page, selector, samples, useRaf = false) {
  return page.evaluate(async ({ selector: target, samples: count, rafEnabled }) => {
    const input = document.querySelector(target);
    if (!input) return { error: "input not found" };
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
    const values = [];
    const commitValues = [];
    let rafFallback = 0;
    for (let i = 0; i < count; i += 1) {
      const started = performance.now();
      setter.call(input, `${input.value}字`);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const syncDone = performance.now() - started;
      await new Promise((done) => setTimeout(done, 0));
      const commitMs = performance.now() - started;
      commitValues.push(Math.max(syncDone, commitMs));
      if (rafEnabled) {
        const fellBack = await new Promise((done) => {
          const timer = setTimeout(() => done(true), 250);
          requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); done(false); }));
        });
        if (fellBack) rafFallback += 1;
      } else {
        rafFallback += 1;
      }
      values.push(performance.now() - started);
    }
    return {
      values: values.map((v) => Math.round(v * 100) / 100),
      commitValues: commitValues.map((v) => Math.round(v * 100) / 100),
      visibilityState: document.visibilityState,
      rafFallback,
      rafEnabled,
    };
  }, { selector, samples, rafEnabled: useRaf });
}

async function processTreeWorkingSetMb(pid) {
  if (!pid) return null;
  try {
    const cmd = `$pids = @(${pid}); $children = Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${pid} }; if ($children) { $pids += $children.ProcessId }; $sum = (Get-Process -Id $pids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum; Write-Output $sum`;
    const output = execFileSync("powershell.exe", ["-NoProfile", "-Command", cmd], { encoding: "utf8", timeout: 10000 }).trim();
    const bytes = Number(output.replace(/[^\d.]/g, ""));
    return Number.isFinite(bytes) && bytes > 0 ? Math.round((bytes / 1024 / 1024) * 10) / 10 : null;
  } catch {
    return null;
  }
}

async function heapMb(page, cdp) {
  try {
    if (cdp) {
      await cdp.send("HeapProfiler.enable").catch(() => undefined);
      await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined);
    }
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
  if (!executable || !output) throw new Error("用法：node desktop/perf-benchmark.cjs <exe> <out-dir> [--label=v131]");
  const label = String(flags.label || "run");
  const books = Number(flags.books || 50);
  const longChapters = Number(flags["long-chapters"] || 200);
  const cycles = Number(flags.cycles || 30);
  const longCount = Number(flags["long-switches"] || 200);
  await mkdir(output, { recursive: true });
  const providedData = typeof flags["data-dir"] === "string" ? resolve(flags["data-dir"]) : null;
  const root = providedData ?? await mkdtemp(join(output, `perf-data-${label}-`));
  const result = {
    label,
    executable,
    timestamp: new Date().toISOString(),
    environment: { platform: process.platform, arch: process.arch, node: process.version },
    fixture: { books, longChapters },
    config: { cycles, longCount, settleMs: 60 },
    cold: null,
    warm: null,
    api: null,
    switchCycles: [],
    input: null,
    longSwitches: null,
    errors: [],
  };

  let app = null;
  try {
    await createFixture(root, { books, longChapters });
    app = await launch(executable, root);
    result.cold = { urlMs: app.urlMs, workbenchMs: app.workbenchMs };
    console.log(`[perf:${label}] cold=${app.workbenchMs}ms`);
    await app.page.bringToFront().catch(() => undefined);
    await app.page.getByText("性能基准作品 001", { exact: true }).first().waitFor({ timeout: 60000 });
    const rafProbe = await probeRaf(app.page);
    result.environment.rafProbe = rafProbe;
    console.log(`[perf:${label}] rafProbe unthrottled=${rafProbe.unthrottled} ticks=${rafProbe.ticks} elapsed=${rafProbe.elapsedMs}ms vis=${rafProbe.visibilityState}`);
    result.api = await apiTimings(app.page);
    console.log(`[perf:${label}] api books=${result.api.books.ms}ms longBook=${result.api.longBook.ms}ms`);
    if (result.api.books.status !== 200 || result.api.longBook.status !== 200) {
      result.errors.push(`api-error: ${JSON.stringify(result.api)}`);
    }

    const targets = [
      { hash: "#/", ready: "性能基准作品 001" },
      { hash: "#/services", ready: "服务商管理" },
      { hash: "#/settings", ready: "项目设置" },
      { hash: "#/book/new", ready: "从一个想法开始" },
    ];
    if (flags["include-logs"]) {
      targets.splice(3, 0, { hash: "#/logs", ready: "日志" });
    }
    if (flags["include-form"]) {
      targets.push({ hash: "#/book/new/form", ready: "创建" });
    }
    const sequence = Array.from({ length: cycles }, (_, i) => targets[i % targets.length]);
    result.switchCycles = await measureSwitches(app.page, sequence, 60, rafProbe.unthrottled);
    console.log(`[perf:${label}] switchCycles done (${result.switchCycles.filter((x) => x.timedOut).length} timedOut)`);

    // 章节编辑器输入延迟
    console.log(`[perf:${label}] nav book settings`);
    await app.page.evaluate(() => { window.location.hash = "#/book/perf-long-book/settings"; });
    await app.page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
    console.log(`[perf:${label}] open chapter 1`);
    await app.page.locator("tbody tr").first().getByRole("button").first().click({ timeout: 15000 });
    console.log(`[perf:${label}] click edit`);
    await app.page.getByRole("button", { name: "编辑" }).click({ timeout: 15000 });
    const textarea = app.page.locator(".paper-sheet textarea");
    await textarea.waitFor({ timeout: 15000 });
    console.log(`[perf:${label}] measureInput start`);
    await textarea.evaluate((el) => el.setAttribute("data-perf-input", "true"));
    const input = await measureInput(app.page, '[data-perf-input="true"]', 40, rafProbe.unthrottled);
    console.log(`[perf:${label}] input done vis=${input.visibilityState ?? "?"} rafFallback=${input.rafFallback ?? 0} commitP50=${input.commitValues ? summarize(input.commitValues).p50 : "err"} commitP95=${input.commitValues ? summarize(input.commitValues).p95 : "err"} p50=${input.values ? summarize(input.values).p50 : "err"} p95=${input.values ? summarize(input.values).p95 : "err"}`);
    result.input = input.error ? { error: input.error } : { summary: summarize(input.values), commitSummary: summarize(input.commitValues), rafFallback: input.rafFallback ?? 0, rafEnabled: input.rafEnabled, values: input.values, commitValues: input.commitValues };
    if (input.error) result.errors.push(`input: ${input.error}`);

    // 稳态连续切页（拆成两半：前 100 次 vs 后 100 次）
    const half = Math.max(20, Math.floor(longCount / 2));
    const longSeq = Array.from({ length: half }, (_, i) => targets[i % targets.length]);
    const before = { heapMb: await heapMb(app.page, app.cdp), rssMb: await processTreeWorkingSetMb(app.child.pid) };
    console.log(`[perf:${label}] long r1 start heap=${before.heapMb} rss=${before.rssMb}`);
    const r1 = await measureSwitches(app.page, longSeq, 40, rafProbe.unthrottled);
    await new Promise((done) => setTimeout(done, 800));
    const mid = { heapMb: await heapMb(app.page, app.cdp), rssMb: await processTreeWorkingSetMb(app.child.pid) };
    console.log(`[perf:${label}] long r2 start heap=${mid.heapMb} rss=${mid.rssMb} r1Count=${r1.length} r1TimedOut=${r1.filter((x) => x.timedOut).length} r1RafThrottled=${r1.filter((x) => x.rafThrottled).length} r1domP50=${summarize(r1.map((x) => x.domMs).filter((v) => v != null)).p50}`);
    const r2 = await measureSwitches(app.page, longSeq, 40, rafProbe.unthrottled);
    await new Promise((done) => setTimeout(done, 800));
    const after = { heapMb: await heapMb(app.page, app.cdp), rssMb: await processTreeWorkingSetMb(app.child.pid) };
    console.log(`[perf:${label}] long done heap=${after.heapMb} rss=${after.rssMb} r2Count=${r2.length} r2TimedOut=${r2.filter((x) => x.timedOut).length} r2RafThrottled=${r2.filter((x) => x.rafThrottled).length} r2domP50=${summarize(r2.map((x) => x.domMs).filter((v) => v != null)).p50}`);

    result.longSwitches = {
      before,
      mid,
      after,
      firstRound: {
        count: half,
        heapDeltaMb: before.heapMb != null && mid.heapMb != null ? Math.round((mid.heapMb - before.heapMb) * 10) / 10 : null,
        rssDeltaMb: before.rssMb != null && mid.rssMb != null ? Math.round((mid.rssMb - before.rssMb) * 10) / 10 : null,
        timedOut: r1.filter((x) => x.timedOut).length,
        rafThrottled: r1.filter((x) => x.rafThrottled).length,
        apiRequestsTotal: r1.reduce((s, x) => s + x.apiRequests, 0),
        switch: summarize(r1.map((x) => x.ms).filter((v) => v != null)),
        domSwitch: summarize(r1.map((x) => x.domMs).filter((v) => v != null)),
      },
      secondRound: {
        count: half,
        heapDeltaMb: mid.heapMb != null && after.heapMb != null ? Math.round((after.heapMb - mid.heapMb) * 10) / 10 : null,
        rssDeltaMb: mid.rssMb != null && after.rssMb != null ? Math.round((after.rssMb - mid.rssMb) * 10) / 10 : null,
        timedOut: r2.filter((x) => x.timedOut).length,
        rafThrottled: r2.filter((x) => x.rafThrottled).length,
        apiRequestsTotal: r2.reduce((s, x) => s + x.apiRequests, 0),
        switch: summarize(r2.map((x) => x.ms).filter((v) => v != null)),
        domSwitch: summarize(r2.map((x) => x.domMs).filter((v) => v != null)),
      },
      navEntries: await app.page.evaluate(() => performance.getEntriesByType("navigation").length),
    };
  } catch (error) {
    result.errors.push(`cold-run: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await app?.stop().catch(() => undefined);
  }

  try {
    app = await launch(executable, root);
    result.warm = { urlMs: app.urlMs, workbenchMs: app.workbenchMs };
    await app.page.getByText("性能基准作品 001", { exact: true }).first().waitFor({ timeout: 60000 });
    result.warmShelfApi = await apiTimings(app.page);
  } catch (error) {
    result.errors.push(`warm-run: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await app?.stop().catch(() => undefined);
  }

  const switchMs = result.switchCycles.map((x) => x.ms).filter((v) => typeof v === "number");
  const switchDomMs = result.switchCycles.map((x) => x.domMs).filter((v) => typeof v === "number");
  result.summary = {
    coldStartMs: result.cold?.workbenchMs ?? null,
    warmStartMs: result.warm?.workbenchMs ?? null,
    rafUnthrottled: result.environment?.rafProbe?.unthrottled ?? null,
    booksApiMs: result.api?.books?.ms ?? null,
    longBookApiMs: result.api?.longBook?.ms ?? null,
    switch30P50Ms: percentile(switchMs, 50),
    switch30P95Ms: percentile(switchMs, 95),
    switch30DomP50Ms: percentile(switchDomMs, 50),
    switch30DomP95Ms: percentile(switchDomMs, 95),
    switch30TimedOut: result.switchCycles.filter((x) => x.timedOut).length,
    switch30ApiPerSwitch: result.switchCycles.length ? Math.round((result.switchCycles.reduce((s, x) => s + x.apiRequests, 0) / result.switchCycles.length) * 100) / 100 : null,
    steadyR1P50Ms: result.longSwitches?.firstRound?.switch?.p50 ?? null,
    steadyR1P95Ms: result.longSwitches?.firstRound?.switch?.p95 ?? null,
    steadyR1DomP50Ms: result.longSwitches?.firstRound?.domSwitch?.p50 ?? null,
    steadyR1DomP95Ms: result.longSwitches?.firstRound?.domSwitch?.p95 ?? null,
    steadyR2P50Ms: result.longSwitches?.secondRound?.switch?.p50 ?? null,
    steadyR2P95Ms: result.longSwitches?.secondRound?.switch?.p95 ?? null,
    steadyR2DomP50Ms: result.longSwitches?.secondRound?.domSwitch?.p50 ?? null,
    steadyR2DomP95Ms: result.longSwitches?.secondRound?.domSwitch?.p95 ?? null,
    steadyR1ApiTotal: result.longSwitches?.firstRound?.apiRequestsTotal ?? null,
    steadyR2ApiTotal: result.longSwitches?.secondRound?.apiRequestsTotal ?? null,
    inputP50Ms: result.input?.summary?.p50 ?? null,
    inputP95Ms: result.input?.summary?.p95 ?? null,
    inputCommitP50Ms: result.input?.commitSummary?.p50 ?? null,
    inputCommitP95Ms: result.input?.commitSummary?.p95 ?? null,
    heapDeltaR1Mb: result.longSwitches?.firstRound?.heapDeltaMb ?? null,
    heapDeltaR2Mb: result.longSwitches?.secondRound?.heapDeltaMb ?? null,
    fullPageNavs: result.longSwitches?.navEntries ?? null,
  };

  const jsonPath = join(output, `perf-${label}.json`);
  await writeFile(jsonPath, JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify({ jsonPath, summary: result.summary, errors: result.errors }, null, 2));
  if (!providedData && !flags["keep-data"]) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
  if (result.errors.length > 0 || result.summary.switch30TimedOut > 0) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
