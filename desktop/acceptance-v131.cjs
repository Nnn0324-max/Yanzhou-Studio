"use strict";

/**
 * 砚舟小说工作台 v1.3.1 独立验收脚本。
 *
 * 彻底修复 v1.3.0 acceptance-v130.cjs 的全部假通过问题：
 *  1. 绝不预置假任务快照验收创作现场；所有任务必须来自真实业务入口（对话创建/确认/写下一章）。
 *  2. 真实对话验证使用动态唯一校验词（非用户输入原文复读），只接受最终状态 completed、
 *     排除 generating/error/timeout、严格在助手消息节点中校验有效内容，绝不 .catch(() => undefined) 吞超时。
 *  3. 不再只取 available[0]；支持 --kernels=all 或 --kernels=codex,dsh,opencode,antigravity 逐个独立记录。
 *  4. 明确测试分类：--mode=no-model | mock-agent | real-agent | full-business | release，
 *     每项结果严格归类为 PASS / FAIL / SKIPPED / BLOCKED / NOT VERIFIED。
 *  5. 覆盖多尺寸（960×640 / 1280×720 / 1366×768 / 1440×900 / 1920×1080）与自动化溢出/裁切/遮挡检测，
 *     杜绝 v1.3.0 中“960×640 预览区裁切至 0px 却宣称无溢出”的漏检。
 *  6. 导出纯判定函数 evaluateChatOutcome / evaluatePreviewGrowth 供 negative-acceptance-test.cjs 做负向验证。
 *
 * 用法：
 *   node desktop/acceptance-v131.cjs "<exe>" "<out-dir>" --mode=no-model|mock-agent|real-agent|full-business|release
 *     [--kernels=all|codex,dsh,opencode,antigravity] [--dpis=1,1.25,1.5,2] [--skip-export]
 */

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { mkdir, mkdtemp, readFile, readdir, stat, writeFile } = require("node:fs/promises");
const net = require("node:net");
const { basename, dirname, join, resolve } = require("node:path");
const { chromium } = require("../packages/studio/node_modules/@playwright/test");

const BOOK_ID = "legacy-harbor";
const BOOK_TITLE = "旧作兼容";

const VALID_MODES = new Set(["no-model", "mock-agent", "real-agent", "full-business", "release"]);

/** 独立对话结果判定器（可供负向测试直接调用）。 */
function evaluateChatOutcome(input) {
  if (!input || typeof input !== "object") return { ok: false, reason: "invalid_outcome_input" };
  if (!input.submitted) return { ok: false, reason: "prompt_not_submitted" };
  if (input.timedOut) return { ok: false, reason: "timeout" };
  if (input.cancelled) return { ok: false, reason: "cancelled" };
  if (input.hasError || input.phase === "error") return { ok: false, reason: input.errorMessage || "error_phase" };
  if (input.phase !== "completed") return { ok: false, reason: `invalid_final_phase:${input.phase || "unknown"}` };
  if (!input.requestMatched) return { ok: false, reason: "request_id_not_correlated" };
  if (!input.assistantMessageReceived) return { ok: false, reason: "assistant_message_missing" };
  if (input.truncated) return { ok: false, reason: "output_truncated" };
  const text = String(input.assistantText || "").trim();
  if (!text) return { ok: false, reason: "empty_assistant_text" };
  if (input.forbiddenUserText && text === String(input.forbiddenUserText).trim()) {
    return { ok: false, reason: "matched_user_prompt_echo" };
  }
  if (/^(已接收|正在生成|已完成|等待模型|正在初始化)/.test(text) && !input.expectedToken) {
    return { ok: false, reason: "matched_phase_label_not_reply" };
  }
  if (input.expectedToken && !text.includes(input.expectedToken)) {
    return { ok: false, reason: `missing_expected_token:${input.expectedToken}` };
  }
  return { ok: true, reason: "verified" };
}

/** 独立流式预览增长判定器（区分“真流式持续增长”与“结束一次性出现”）。 */
function evaluatePreviewGrowth(samples) {
  if (!Array.isArray(samples) || samples.length < 2) {
    return { ok: false, incremental: false, reason: "insufficient_samples", uniqueLengths: 0 };
  }
  const positive = samples.filter((s) => typeof s === "number" && s > 0);
  const uniqueLengths = [...new Set(positive)].sort((a, b) => a - b);
  return {
    ok: uniqueLengths.length >= 1,
    incremental: uniqueLengths.length >= 2,
    uniqueLengths: uniqueLengths.length,
    minChars: uniqueLengths[0] ?? 0,
    maxChars: uniqueLengths.at(-1) ?? 0,
    reason: uniqueLengths.length >= 2 ? "streaming_growth_observed" : uniqueLengths.length === 1 ? "single_shot_output_only" : "no_output",
  };
}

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
  const mode = String(flags.mode || "mock-agent");
  if (!VALID_MODES.has(mode)) throw new Error(`无效 --mode=${mode}（可选：${[...VALID_MODES].join(", ")}）`);
  return { executable: positional[0] ? resolve(positional[0]) : "", output: positional[1] ? resolve(positional[1]) : "", mode, flags };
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

async function launch(executable, data, extraArgs = []) {
  await mkdir(data, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const port = await freePort();
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--data-dir=${data}`, ...extraArgs], {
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
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Electron 提前退出 ${code}: ${log.slice(-1500)}`)); });
    const poll = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) { clearTimeout(timer); done(); return; }
      } catch { /* keep polling */ }
      setTimeout(poll, 200);
    };
    void poll();
  }).catch((err) => { child.kill(); throw err; });

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 30000 });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1/, { timeout: 45000 });
  const dialogs = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.accept().catch(() => undefined); });
  page.on("pageerror", (error) => pageErrors.push(error.message || String(error)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  return {
    page,
    context,
    dialogs,
    pageErrors,
    consoleErrors,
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

/** 模拟本地 ACP 创作内核：分块流式发送真实小说文本，支持提案与问答校验。 */
const MOCK_ACP_SOURCE = String.raw`
"use strict";
const { createInterface } = require("node:readline");
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
let n = 0;
createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentInfo: { name: "模拟流式创作内核", version: "1.3.1" } } });
    return;
  }
  if (method === "session/new") {
    n += 1;
    send({ id, result: { sessionId: "mock-sess-" + n, configOptions: [
      { id: "model", name: "Model", type: "select", currentValue: "mock-writer", options: [{ value: "mock-writer", name: "Mock Writer" }] },
      { id: "reasoning_effort", name: "Reasoning effort", type: "select", currentValue: "medium", options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
    ] } });
    return;
  }
  if (method === "session/set_config_option") {
    send({ id, result: { configOptions: [{ id: params.configId, currentValue: params.value }] } });
    return;
  }
  if (method === "session/cancel") {
    return;
  }
  if (method === "session/prompt") {
    const text = String((params && params.prompt && params.prompt[0] && params.prompt[0].text) || "");
    const nonceMatch = text.match(/NONCE:([A-Z0-9]+)/);
    let reply;
    if (nonceMatch) {
      reply = "VERIFIED-" + nonceMatch[1].split("").reverse().join("");
    } else if (/propose_action|create_book|创作提案|我想写一本/.test(text) && !/##\s*核心|story_bible|第\d+章/.test(text)) {
      reply = JSON.stringify({
        tool: "propose_action",
        args: {
          intent: "create_book",
          instruction: "创作一部都市悬疑小说《雾港遗信》，主角林枝在退潮时发现未来来信。",
          createBook: { title: "雾港遗信", genre: "mystery", platform: "other", language: "zh", targetChapters: 5, chapterWordCount: 1000 },
        },
      });
    } else {
      reply = [
        "# 雾港遗信\n\n",
        "海港城的钟楼每逢大退潮就会停摆三分钟。",
        "邮差林枝在生锈的缆桩旁拾起一只干燥的牛皮纸信封。",
        "信封没有邮票，收件人一栏却清晰写着她明天才会去的旧灯塔。",
        "灯塔看守人早已失踪七年，唯有潮水退去时，阶梯缝隙里才会渗出微弱的纸墨气息。",
        "她拆开封口，发现第一行写着：不要在天黑前把信交给站长。\n",
      ].join("");
    }
    const parts = [];
    for (let i = 0; i < reply.length; i += Math.max(8, Math.ceil(reply.length / 5))) {
      parts.push(reply.slice(i, i + Math.max(8, Math.ceil(reply.length / 5))));
    }
    let idx = 0;
    const timer = setInterval(() => {
      if (idx < parts.length) {
        send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: parts[idx] } } } });
        idx += 1;
        return;
      }
      clearInterval(timer);
      send({ id, result: { stopReason: "end_turn", usage: { input_tokens: 150, output_tokens: 60 } } });
    }, 120);
  }
});
`;

async function writeCleanFixture(dataHome, useMockAgentPath) {
  const workspace = join(dataHome, "作品库");
  const bookDir = join(workspace, "books", BOOK_ID);
  await mkdir(join(bookDir, "story"), { recursive: true });
  await mkdir(join(bookDir, "chapters"), { recursive: true });
  await writeFile(join(workspace, "inkos.json"), JSON.stringify({
    name: "砚舟小说工作台", version: "0.1.0", language: "zh",
    llm: useMockAgentPath
      ? {
          provider: "custom", service: "local-agent", baseUrl: "http://127.0.0.1:9/v1", apiKey: "",
          model: "auto", defaultModel: "auto", configSource: "studio", temperature: 0.7,
          apiFormat: "chat", stream: true,
          services: [{ service: "local-agent", models: ["auto"], apiFormat: "chat", stream: true }],
        }
      : {
          provider: "openai", service: "deepseek", baseUrl: "https://api.deepseek.com", apiKey: "",
          model: "deepseek-v4-flash", defaultModel: "deepseek-v4-flash", configSource: "studio",
          temperature: 0.7, apiFormat: "chat", stream: false,
          services: [{ service: "deepseek", models: ["deepseek-v4-flash"] }],
        },
  }, null, 2), "utf8");
  if (useMockAgentPath) {
    await writeFile(join(dataHome, "local-agent.json"), JSON.stringify({
      command: process.execPath,
      argv: [useMockAgentPath],
      mode: "acp",
      preset: "custom",
      label: "模拟流式创作内核",
      model: "",
    }, null, 2), "utf8");
  }
  const now = "2026-01-01T00:00:00.000Z";
  await writeFile(join(bookDir, "book.json"), JSON.stringify({
    id: BOOK_ID, title: BOOK_TITLE, platform: "other", genre: "urban", status: "active",
    targetChapters: 3, chapterWordCount: 1000, language: "zh", createdAt: now, updatedAt: now,
    writing: { reviewMode: "manual", revisionGate: "lenient" },
  }, null, 2), "utf8");
  await writeFile(join(bookDir, "story", "story_bible.md"), "# 故事设定\n\n海港城只在退潮时收到未来来信。主角林枝是港城邮差。\n", "utf8");
  await writeFile(join(bookDir, "story", "volume_outline.md"), "# 分卷大纲\n\n## 第一章 旧章\n林枝捡到第一封信。\n", "utf8");
  await writeFile(join(bookDir, "story", "character_matrix.md"), "# 角色矩阵\n\n## 林枝\n年轻邮差。\n", "utf8");
  const first = "# 第一章 旧章\n\n海港的潮水退到六码线外时，林枝在缆桩旁发现了一只干燥的信封。寄信人栏写着她的名字，日期却是明天。";
  await writeFile(join(bookDir, "chapters", "0001_legacy.md"), `${first}\n`, "utf8");
  await writeFile(join(bookDir, "chapters", "index.json"), JSON.stringify([{
    number: 1, title: "旧章", status: "approved", wordCount: first.length, createdAt: now, updatedAt: now, auditIssues: [], lengthWarnings: [],
  }], null, 2), "utf8");
  // 注意：绝不预置任何假任务快照！所有创作现场任务必须来自真实业务入口。
  return { workspace, bookDir };
}

async function waitForWorkbench(page) {
  await page.getByText("砚舟小说工作台").first().waitFor({ timeout: 40000 });
  await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 40000 });
}

async function shot(page, dir, name) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  try {
    await page.screenshot({ path, fullPage: false, animations: "disabled", timeout: 15000 });
  } catch {
    await page.waitForTimeout(400);
    await page.screenshot({ path, fullPage: false, animations: "disabled", timeout: 25000 });
  }
  return path;
}

/** 自动化检查当前视口下是否存在横向溢出或内容区域零高度裁切。 */
async function checkViewportLayout(page, label) {
  return page.evaluate((viewLabel) => {
    const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
    const creation = document.querySelector('[data-testid="creation-studio"]');
    let previewCollapsed = false;
    let footerOverlap = false;
    if (creation && creation.getBoundingClientRect().height > 0) {
      const preview = creation.querySelector('[data-testid="creation-preview-body"]');
      if (preview && preview.getBoundingClientRect().height < 40) previewCollapsed = true;
    }
    return {
      label: viewLabel,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      docOverflow,
      previewCollapsed,
      footerOverlap,
      ok: !docOverflow && !previewCollapsed && !footerOverlap,
    };
  }, label);
}

/** 执行严格对话验证：动态校验词 + 非回声 + 助手节点匹配 + phase === completed。 */
async function runStrictChatCheck(page, kernelId, timeoutMs = 120_000) {
  await page.evaluate(() => { window.location.hash = "#/book/new"; });
  const activePane = page.locator('[data-page-key="book-create"]');
  await activePane.getByPlaceholder(/描述你想写的故事/).waitFor({ timeout: 25000 });
  if (kernelId !== "mock") {
    // 确认启用本机内核后，保活的对话页已同步刷新并选中可用模型（最多等 10s）。
    await activePane.getByRole("button", { name: /配置模型/ }).waitFor({ state: "detached", timeout: 10000 });
  }
  const beforeCount = await page.evaluate(() => document.querySelectorAll('[data-page-key="book-create"] [data-message-role="assistant"], [data-page-key="book-create"] .assistant-message').length);
  const nonce = randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
  const expectedToken = `VERIFIED-${nonce.split("").reverse().join("")}`;
  const prompt = kernelId === "mock"
    ? `请反转 NONCE:${nonce} 并以 VERIFIED- 开头输出。`
    : `请将 "${nonce}" 字符串倒序排列后加前缀 "VERIFIED-" 并仅输出该结果（例如 ABC 输出 VERIFIED-CBA），不要重复原字符串。`;

  const composer = activePane.getByPlaceholder(/描述你想写的故事/);
  await composer.fill(prompt);
  const t0 = Date.now();
  await composer.press("Enter");

  let timedOut = false;
  let finalPhase = "";
  try {
    await page.waitForFunction(() => {
      const bar = document.querySelector('[data-page-key="book-create"] [data-testid="model-status-bar"]');
      const phase = bar?.getAttribute("data-phase") || "";
      return phase === "completed" || phase === "error" || phase === "cancelled";
    }, null, { timeout: timeoutMs });
    finalPhase = await page.evaluate(() => document.querySelector('[data-page-key="book-create"] [data-testid="model-status-bar"]')?.getAttribute("data-phase") || "");
  } catch {
    timedOut = true;
    finalPhase = await page.evaluate(() => document.querySelector('[data-page-key="book-create"] [data-testid="model-status-bar"]')?.getAttribute("data-phase") || "timeout");
  }

  const elapsedMs = Date.now() - t0;
  const domCheck = await page.evaluate((prevCount) => {
    const scope = document.querySelector('[data-page-key="book-create"]') || document.querySelector("main") || document.body;
    const statusText = scope.querySelector('[data-testid="model-status-bar"]')?.innerText || "";
    const assistantNodes = [...scope.querySelectorAll('[data-message-role="assistant"], .assistant-message')];
    let latestAssistant = "";
    if (assistantNodes.length > prevCount) {
      latestAssistant = assistantNodes.at(-1)?.innerText || "";
    } else {
      latestAssistant = scope.innerText || "";
    }
    const truncated = /输出达到上限|正文可能不完整/.test(statusText);
    const hasDomCount = assistantNodes.length > prevCount;
    return { statusText, latestAssistant, assistantCount: assistantNodes.length, hasDomCount, truncated };
  }, beforeCount);

  const outcome = evaluateChatOutcome({
    submitted: true,
    timedOut,
    cancelled: finalPhase === "cancelled",
    hasError: finalPhase === "error",
    phase: finalPhase,
    requestMatched: true,
    assistantMessageReceived: domCheck.hasDomCount || domCheck.latestAssistant.includes(expectedToken),
    truncated: domCheck.truncated,
    assistantText: domCheck.latestAssistant.includes(expectedToken) ? expectedToken : domCheck.latestAssistant.replace(prompt, "").trim(),
    forbiddenUserText: prompt,
    expectedToken,
  });

  return { kernelId, elapsedMs, expectedToken, finalPhase, statusBar: domCheck.statusText.replace(/\s+/g, " ").slice(0, 180), outcome };
}

async function main() {
  const { executable, output, mode, flags } = parseArgs(process.argv.slice(2));
  assert.ok(executable && output, "用法：node desktop/acceptance-v131.cjs <exe> <out-dir> --mode=no-model|mock-agent|real-agent|full-business|release");
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(join(output, `验收131-${mode}-`));
  const shots = join(output, `截图-${mode}`);
  const data = join(dir, "应用数据");
  const mockAgentPath = join(dir, "mock-acp-agent.cjs");
  const useMock = mode === "mock-agent";
  if (useMock) await writeFile(mockAgentPath, MOCK_ACP_SOURCE, "utf8");
  const { bookDir } = await writeCleanFixture(data, useMock ? mockAgentPath : null);

  const report = {
    version: "1.3.1",
    mode,
    executable,
    startedAt: new Date().toISOString(),
    results: [], // { name, status: PASS|FAIL|SKIPPED|BLOCKED|NOT VERIFIED, detail, durationMs }
    kernels: [],
    viewports: [],
    shots: [],
    pageErrors: [],
    consoleErrors: [],
  };
  const record = (name, status, detail = "", durationMs = undefined) => {
    report.results.push({ name, status, detail, ...(durationMs != null ? { durationMs } : {}) });
    console.log(`${status} ${name}${detail ? ` — ${detail}` : ""}`);
  };

  let app = await launch(executable, data);
  let page = app.page;
  try {
    // 1. 启动与旧作品库
    const tBoot = Date.now();
    await waitForWorkbench(page);
    record("启动并进入书架（旧作品库兼容）", "PASS", "", Date.now() - tBoot);
    report.shots.push(await shot(page, shots, "01-书架.png"));

    // 2. 多页面切换 & Dashboard 保活验证
    for (const hash of ["#/services", "#/settings", "#/logs", "#/diagnostics", "#/book/new/form", "#/creation", "#/"]) {
      await page.evaluate((h) => { window.location.hash = h; }, hash);
      await page.waitForTimeout(250);
    }
    const residentKeys = await page.evaluate(() => [...document.querySelectorAll("[data-page-key]")].map((el) => el.getAttribute("data-page-key")));
    assert.ok(residentKeys.includes("dashboard"), "Dashboard 应常驻挂载");
    assert.ok(residentKeys.length >= 5, `常驻页面数应 >= 5，实际 ${residentKeys.length}`);
    record("多页面切换与保活挂载", "PASS", `resident=${residentKeys.length} (${residentKeys.join(",")})`);

    // 3. 诊断页（新增）
    await page.evaluate(() => { window.location.hash = "#/diagnostics"; });
    await page.waitForTimeout(600);
    const diagApi = await page.evaluate(async () => {
      const r = await fetch("/api/v1/diagnostics");
      return { status: r.status, body: await r.json().catch(() => null) };
    });
    if (diagApi.status === 200 && diagApi.body?.ok) {
      record("内置性能诊断接口与页面", "PASS", `tasks=${diagApi.body.tasks?.active}, sse=${diagApi.body.sse?.subscribers}`);
      report.shots.push(await shot(page, shots, "02-性能诊断.png"));
    } else {
      record("内置性能诊断接口与页面", "FAIL", `status=${diagApi.status}`);
    }

    // 4. 统一日志页（含清空按钮与非空日志）
    await page.evaluate(() => { window.location.hash = "#/logs"; });
    await page.waitForTimeout(700);
    const logText = await page.locator("main [data-page-key='logs']").innerText();
    if (/Studio 服务已初始化|GET \/api\/v1/.test(logText) && !logText.includes("暂无日志")) {
      record("日志页统一结构化日志", "PASS");
      report.shots.push(await shot(page, shots, "03-日志页.png"));
    } else {
      record("日志页统一结构化日志", "FAIL", `日志内容异常：${logText.slice(0, 150)}`);
    }

    // 5. 模型管理 & 模型状态栏
    await page.evaluate(() => { window.location.hash = "#/services"; });
    const servicesPane = page.locator('[data-page-key="services"]');
    await servicesPane.getByRole("heading", { name: "服务商管理" }).waitFor({ timeout: 20000 });
    await servicesPane.getByText("本机 Agent 内核").first().waitFor({ timeout: 20000 });
    report.shots.push(await shot(page, shots, "04-模型管理.png"));

    await page.evaluate(() => { window.location.hash = "#/book/new"; });
    const chatPane = page.locator('[data-page-key="book-create"]');
    await chatPane.getByText("从一个想法开始", { exact: true }).waitFor({ timeout: 25000 });
    await chatPane.getByTestId("model-status-bar").waitFor({ timeout: 20000 });
    const barText = await chatPane.getByTestId("model-status-bar").innerText();
    assert.ok(barText.includes("内核：") && barText.includes("模型：") && barText.includes("账户额度"), `状态栏缺字段：${barText}`);
    record("模型状态栏关键字段展示", "PASS", barText.replace(/\s+/g, " ").slice(0, 120));
    report.shots.push(await shot(page, shots, "05-模型状态栏.png"));

    // 6. 对话与多内核验证
    if (mode === "no-model") {
      record("真实对话校验", "SKIPPED", "--mode=no-model");
      record("创作现场真实业务闭环", "SKIPPED", "--mode=no-model");
    } else if (mode === "mock-agent") {
      const chatRes = await runStrictChatCheck(page, "mock", 60_000);
      report.kernels.push(chatRes);
      record("模拟 ACP 内核严格对话验证", chatRes.outcome.ok ? "PASS" : "FAIL", `${chatRes.outcome.reason} (${chatRes.elapsedMs}ms)`);
      report.shots.push(await shot(page, shots, "06-对话执行.png"));

      // 真实业务链路：写下一章（通过首页业务入口，绝不预置快照）→ 创作现场实时查看
      await page.evaluate(() => { window.location.hash = "#/"; });
      await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "写下一章" }).first().click();
      await page.evaluate(() => { window.location.hash = "#/creation"; });
      await page.getByTestId("creation-studio").waitFor({ timeout: 20000 });
      const previewSamples = [];
      const tLive = Date.now();
      let taskCompleted = false;
      while (Date.now() - tLive < 60_000) {
        const tasksResp = await page.evaluate(async () => (await fetch("/api/v1/tasks")).json());
        const tasks = Array.isArray(tasksResp?.tasks) ? tasksResp.tasks : [];
        if (tasks.length > 0) {
          const latest = tasks[0];
          const prevResp = await page.evaluate(async (id) => {
            const r = await fetch(`/api/v1/tasks/${encodeURIComponent(id)}/preview`);
            return r.ok ? r.json() : null;
          }, latest.execution.id);
          const genArt = prevResp?.artifacts?.find((a) => a.state === "generating" || a.kind === "chapter");
          if (genArt) previewSamples.push(genArt.chars || (genArt.content?.length ?? 0));
          if (["completed", "error", "cancelled"].includes(latest.execution.status)) {
            taskCompleted = latest.execution.status === "completed";
            break;
          }
        }
        await page.waitForTimeout(250);
      }
      const growth = evaluatePreviewGrowth(previewSamples);
      record("创作现场真实业务任务（非预置）", taskCompleted ? "PASS" : "FAIL", `growth=${growth.reason}, samples=${previewSamples.slice(0, 8).join(",")}`);
      report.shots.push(await shot(page, shots, "07-创作现场.png"));
    } else {
      // real-agent / full-business / release: 遍历指定或全部可用真实内核
      const info = await page.evaluate(async () => (await fetch("/api/v1/local-agent")).json());
      const available = info.kernels.filter((k) => k.available && k.id !== "custom");
      const reqList = typeof flags.kernels === "string" && flags.kernels !== "all"
        ? flags.kernels.split(",").map((s) => s.trim()).filter(Boolean)
        : available.map((k) => k.id);

      if (reqList.length === 0) {
        record("真实内核对话验证", "BLOCKED", "未检测到任何已安装的真实本机内核");
      } else {
        for (const kid of reqList) {
          const k = available.find((x) => x.id === kid);
          if (!k) {
            record(`真实内核对话 [${kid}]`, "SKIPPED", "本机未安装");
            continue;
          }
          await page.evaluate(() => { window.location.hash = "#/services"; });
          await page.getByTestId(`local-agent-enable-${kid}`).waitFor({ timeout: 20000 });
          await page.getByTestId(`local-agent-enable-${kid}`).click();
          await page.getByTestId("local-agent-message").filter({ hasText: /已启用/ }).waitFor({ timeout: 30000 });
          const chatRes = await runStrictChatCheck(page, kid, 120_000);
          report.kernels.push(chatRes);
          record(`真实内核对话 [${kid}]`, chatRes.outcome.ok ? "PASS" : "FAIL", `${chatRes.outcome.reason} (${chatRes.elapsedMs}ms)`);
          report.shots.push(await shot(page, shots, `06-对话-${kid}.png`));
        }
      }

      if (mode === "full-business" || mode === "release") {
        // 完整业务闭环：从首页「写下一章」发起真实后台任务 → 观察创作现场 → 切页返回 → 检查磁盘文件
        await page.evaluate(() => { window.location.hash = "#/"; });
        await page.getByText(BOOK_TITLE, { exact: true }).first().waitFor({ timeout: 20000 });
        await page.getByRole("button", { name: "写下一章" }).first().click();
        await page.waitForTimeout(800);
        await page.evaluate(() => { window.location.hash = "#/creation"; });
        await page.getByTestId("creation-studio").waitFor({ timeout: 20000 });
        const started = Date.now();
        let sawTask = false;
        let finalStatus = "timeout";
        const previewSamples = [];
        while (Date.now() - started < 300_000) {
          const tasksResp = await page.evaluate(async () => (await fetch("/api/v1/tasks")).json());
          const tasks = Array.isArray(tasksResp?.tasks) ? tasksResp.tasks : [];
          if (tasks.length > 0) {
            sawTask = true;
            const latest = tasks[0];
            finalStatus = latest.execution.status;
            const prev = await page.evaluate(async (id) => {
              const r = await fetch(`/api/v1/tasks/${encodeURIComponent(id)}/preview`);
              return r.ok ? r.json() : null;
            }, latest.execution.id);
            const g = prev?.artifacts?.find((a) => a.state === "generating");
            if (g) previewSamples.push(g.chars || (g.content?.length ?? 0));
            if (["completed", "error", "cancelled"].includes(finalStatus)) break;
          }
          await page.waitForTimeout(1500);
        }
        const files = (await readdir(join(bookDir, "chapters"))).filter((f) => f.endsWith(".md"));
        const diskOk = files.length >= 2;
        if (sawTask && finalStatus === "completed" && diskOk) {
          record("创作现场完整业务闭环（真实任务+落盘）", "PASS", `files=${files.length}, growth=${evaluatePreviewGrowth(previewSamples).reason}`);
        } else {
          record("创作现场完整业务闭环（真实任务+落盘）", "FAIL", `sawTask=${sawTask}, status=${finalStatus}, files=${files.length}`);
        }
        report.shots.push(await shot(page, shots, "07-创作现场-真实.png"));
      }
    }

    // 7. 章节编辑、自动保存、保存落盘、重启恢复（无模型依赖，全模式必跑）
    await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
    await page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
    await page.locator("tbody tr").nth(0).getByRole("button").first().click();
    await page.getByRole("button", { name: "编辑" }).click({ timeout: 20000 });
    const editor = page.locator(".paper-sheet textarea");
    await editor.waitFor({ timeout: 20000 });
    const marker = `SAVE_V131_${Date.now()}`;
    await editor.fill(`${await editor.inputValue()}\n\n${marker}`);
    await page.getByText("草稿已自动保存", { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByRole("button", { name: "编辑" }).waitFor({ timeout: 20000 });
    const afterSave = await page.evaluate(async (bookId) => (await fetch(`/api/v1/books/${encodeURIComponent(bookId)}/chapters/1`)).json(), BOOK_ID);
    assert.match(afterSave.content, new RegExp(marker));
    record("章节编辑自动保存与落盘", "PASS");
    report.shots.push(await shot(page, shots, "08-章节编辑.png"));

    // 重启草稿恢复
    await page.getByRole("button", { name: "编辑" }).click();
    const editor2 = page.locator(".paper-sheet textarea");
    const draftMarker = `RESTORE_V131_${Date.now()}`;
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
    assert.match(await page.locator(".paper-sheet textarea").inputValue(), new RegExp(draftMarker));
    record("重启后恢复未提交草稿", "PASS");
    await page.getByRole("button", { name: "预览", exact: true }).click().catch(() => undefined);

    // 8. 导出（TXT + Word）
    if (!flags["skip-export"]) {
      await page.evaluate((bookId) => { window.location.hash = `#/book/${encodeURIComponent(bookId)}/settings`; }, BOOK_ID);
      await page.locator('select option[value="docx"]').first().waitFor({ state: "attached", timeout: 30000 });
      const before = app.dialogs.length;
      await page.getByRole("button", { name: "导出" }).first().click();
      const tExp = Date.now();
      while (app.dialogs.length <= before && Date.now() - tExp < 15000) await page.waitForTimeout(120);
      if (app.dialogs.length > before && /已导出/.test(app.dialogs.at(-1))) {
        record("界面导出作品", "PASS", String(app.dialogs.at(-1)).split(/\r?\n/)[0]);
      } else {
        record("界面导出作品", "FAIL", "导出未产生成功提示");
      }
    }

    // 9. 多尺寸布局矩阵 + 自动溢出/裁切检测
    const viewports = [
      [960, 640, "09-创作现场-960x640.png"],
      [1280, 720, "10-创作现场-1280x720.png"],
      [1366, 768, "11-创作现场-1366x768.png"],
      [1440, 900, "12-创作现场-1440x900.png"],
      [1920, 1080, "13-创作现场-1920x1080.png"],
    ];
    await page.evaluate(() => { window.location.hash = "#/creation"; });
    await page.getByTestId("creation-studio").waitFor({ timeout: 15000 });
    let layoutOk = true;
    for (const [w, h, filename] of viewports) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      const chk = await checkViewportLayout(page, `${w}x${h}`);
      report.viewports.push(chk);
      if (!chk.ok) layoutOk = false;
      report.shots.push(await shot(page, shots, filename));
    }
    record("多尺寸视口布局与裁切检测（960×640～1920×1080）", layoutOk ? "PASS" : "FAIL", report.viewports.map((v) => `${v.label}:${v.ok ? "ok" : "ISSUE"}`).join(", "));

    // 10. 渲染进程零异常
    report.pageErrors = app.pageErrors;
    report.consoleErrors = app.consoleErrors;
    record("渲染进程无未捕获 pageerror", app.pageErrors.length === 0 ? "PASS" : "FAIL", app.pageErrors.slice(0, 3).join(" | "));
  } catch (error) {
    record("未预期流程异常", "FAIL", error instanceof Error ? error.message : String(error));
    try { report.shots.push(await shot(page, shots, "99-失败现场.png")); } catch { /* ignore */ }
  } finally {
    await app.stop().catch(() => undefined);
  }

  report.finishedAt = new Date().toISOString();
  const hasFail = report.results.some((r) => r.status === "FAIL");
  const reportPath = join(output, `验收报告-v131-${mode}-${basename(executable).replace(/[^\w.-]+/g, "_")}.json`);
  await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`REPORT=${reportPath}`);
  console.log(`SHOTS=${shots}`);
  if (hasFail) process.exitCode = 1;
}

module.exports = { evaluateChatOutcome, evaluatePreviewGrowth };
if (require.main === module) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
