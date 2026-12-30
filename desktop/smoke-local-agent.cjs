"use strict";

/**
 * 本机 Agent 内核模拟冒烟测试（v1.3.1）。
 * 全部使用假内核，不访问网络、不消耗真实额度。
 * 运行：node desktop/smoke-local-agent.cjs [临时目录]
 *
 * 相比 v1.3.0 修复：
 *  - 真正设置 process.env.MOCK_ACP_COUNTER，确保 ACP 连接复用断言执行（不再是死代码）；
 *  - 假 ACP 会话初始 reasoning_effort="medium"，请求 "high" 时验证 session/set_config_option 真实发出；
 *  - 新增 Codex app-server 模拟协议全链路：initialize/model/list/account/rateLimits/read/thread/start/
 *    turn/start/item/agentMessage/delta/item/reasoning/summaryTextDelta（屏蔽私有 textDelta）/
 *    thread/tokenUsage/updated/turn/interrupt/turn/completed/权限拒绝/连接复用；
 *  - 新增 test() 不覆盖现有 local-agent.json 与连接池验证；
 *  - 新增 ACP 取消、超时、输出上限、进程异常退出、不支持思考档位、onEvent 抛异常、.cmd 自定义、
 *    DSH final.reason.kind=cancelled、OpenCode 多 step usage 累加、finally 清理临时目录。
 */

const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { mkdir, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { delimiter, join, resolve } = require("node:path");
const { createLocalAgent } = require("./local-agent.cjs");

const FIXTURE_SOURCE = String.raw`
"use strict";
const fs = require("node:fs");
const { createInterface } = require("node:readline");

function readStdin() {
  return new Promise((done) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => done(data));
  });
}

function logState(state) {
  if (process.env.MOCK_LOG) fs.writeFileSync(process.env.MOCK_LOG, JSON.stringify(state), "utf8");
}

function counter(method, extra) {
  if (process.env.MOCK_ACP_COUNTER) {
    fs.appendFileSync(process.env.MOCK_ACP_COUNTER, JSON.stringify({ method, ...(extra || {}) }) + "\n");
  }
}

function runAcp(state, options) {
  const fail = options && options.fail;
  const truncateText = options && options.truncateText;
  const slowMs = (options && options.slowMs) || 0;
  const empty = options && options.empty;
  const crashOnPrompt = options && options.crashOnPrompt;
  const cancelGrace = options && options.cancelGrace;
  const huge = options && options.huge;
  const badJson = options && options.badJson;
  const ignoreCancel = options && options.ignoreCancel;
  const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
  let promptId = null;
  let promptTimer = null;
  let sessionCounter = 0;

  createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params, result } = message;
    if (method === "initialize") {
      counter("initialize");
      send({ id, result: { protocolVersion: 1, agentInfo: { name: "模拟 ACP", version: "1.3.1" } } });
      return;
    }
    if (method === "session/new") {
      sessionCounter += 1;
      const sid = "mock-session-" + sessionCounter;
      counter("session/new", { sessionId: sid });
      send({
        id,
        result: {
          sessionId: sid,
          configOptions: [
            {
              id: "model", name: "Model", category: "model", type: "select",
              currentValue: JSON.stringify(["mock", "mock-fast"]),
              options: [{
                group: "mock", name: "Mock",
                options: [
                  { value: JSON.stringify(["mock", "mock-fast"]), name: "Mock Fast" },
                  { value: JSON.stringify(["mock", "mock-pro"]), name: "Mock Pro" },
                ],
              }],
            },
            {
              id: "reasoning_effort", name: "Reasoning effort", type: "select",
              currentValue: "medium",
              options: [
                { value: "low", name: "Low" },
                { value: "medium", name: "Medium" },
                { value: "high", name: "High" },
              ],
            },
          ],
        },
      });
      return;
    }
    if (method === "session/set_config_option") {
      if (params.configId === "model") state.modelValue = params.value;
      else state.reasoningValue = params.value;
      state.configCalls = (state.configCalls || 0) + 1;
      logState(state);
      counter("session/set_config_option", { configId: params.configId, value: params.value });
      send({ id, result: { configOptions: [{ id: params.configId, currentValue: params.value }] } });
      return;
    }
    if (method === "session/cancel") {
      counter("session/cancel");
      if (ignoreCancel) return;
      if (promptTimer) { clearTimeout(promptTimer); promptTimer = null; }
      if (cancelGrace && promptId != null) {
        const pid = promptId; promptId = null;
        send({ id: pid, result: { stopReason: "cancelled" } });
      }
      return;
    }
    if (method === "session/prompt") {
      promptId = id;
      const text = params.prompt[0].text;
      state.promptLength = text.length;
      state.promptHead = text.slice(0, 40);
      logState(state);
      if (badJson) { process.stdout.write("{NOT-JSON}\n"); send({ id, result: { stopReason: "end_turn" } }); return; }
      if (crashOnPrompt) { process.stderr.write("模拟 ACP 崩溃\n"); process.exit(9); }
      if (fail) { send({ id, error: { code: -32000, message: "模拟 ACP 失败" } }); return; }
      if (empty) { send({ id, result: { stopReason: "end_turn" } }); return; }
      if (huge) {
        send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Z".repeat(4000) } } } });
        send({ id, result: { stopReason: "end_turn" } });
        return;
      }
      if (slowMs > 0) {
        promptTimer = setTimeout(() => {
          send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "迟到正文" } } } });
          send({ id, result: { stopReason: "end_turn" } });
        }, slowMs);
        return;
      }
      const full = truncateText || ("模拟 ACP：" + text);
      const middle = Math.ceil(full.length / 2);
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: full.slice(0, middle) } } } });
      send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: full.slice(middle) } } } });
      send({ id: 99, method: "session/request_permission", params: {} });
      return;
    }
    if (id === 99 && result) {
      state.permissionOutcome = result && result.outcome && result.outcome.outcome;
      logState(state);
      send({ id: promptId, result: { stopReason: truncateText ? "max_tokens" : "end_turn", usage: { input_tokens: 21, output_tokens: 9 } } });
    }
  });
}

function runCodexAppServer() {
  const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
  let threadCounter = 0;
  let turnCounter = 0;
  let activeTimer = null;
  let activeTurn = null;
  let activeThread = null;
  const behavior = process.env.MOCK_CODEX_BEHAVIOR || "";

  createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (method === "initialize") {
      counter("codex:initialize");
      send({ id, result: { userAgent: "mock-codex/0.179.0", platformOs: "windows" } });
      return;
    }
    if (method === "initialized") return;
    if (method === "model/list") {
      counter("codex:model/list");
      send({
        id,
        result: {
          data: [
            {
              id: "mock-codex-default",
              model: "mock-codex-default",
              displayName: "Mock Codex Default",
              isDefault: true,
              defaultReasoningEffort: "low",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Low" },
                { reasoningEffort: "medium", description: "Medium" },
                { reasoningEffort: "high", description: "High" },
              ],
            },
          ],
        },
      });
      return;
    }
    if (method === "account/rateLimits/read") {
      counter("codex:rateLimits");
      send({
        id,
        result: {
          ordinaryUsageAllowed: true,
          accountId: "SHOULD-BE-STRIPPED-SECRET-ID",
          rateLimits: {
            limitId: "codex",
            primary: { usedPercent: 4, windowDurationMins: 300, resetsAt: 1798652422 },
            secondary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: 1799219737 },
            credits: { hasCredits: false, unlimited: false, balance: "0" },
            spendControlReached: false,
            planType: "plus",
            rateLimitReachedType: null,
          },
        },
      });
      return;
    }
    if (method === "thread/start") {
      threadCounter += 1;
      activeThread = "thr-" + threadCounter;
      counter("codex:thread/start", { threadId: activeThread, sandbox: params && params.sandbox, ephemeral: params && params.ephemeral });
      send({ id, result: { thread: { id: activeThread } } });
      return;
    }
    if (method === "turn/start") {
      turnCounter += 1;
      activeTurn = "turn-" + turnCounter;
      const prompt = (params && params.input && params.input[0] && params.input[0].text) || "";
      counter("codex:turn/start", { turnId: activeTurn, effort: params && params.effort, model: params && params.model });
      send({ id, result: { turn: { id: activeTurn, status: "inProgress" } } });
      send({ method: "turn/started", params: { threadId: activeThread, turn: { id: activeTurn, status: "inProgress" } } });
      if (behavior === "slow" || prompt.includes("SLOW_MODE")) {
        activeTimer = setTimeout(() => {
          send({ method: "item/agentMessage/delta", params: { threadId: activeThread, turnId: activeTurn, itemId: "m1", delta: "不应看到" } });
          send({ method: "turn/completed", params: { threadId: activeThread, turn: { id: activeTurn, status: "completed" } } });
        }, 5000);
        return;
      }
      if (behavior === "fail" || prompt.includes("FAIL_MODE")) {
        send({ method: "turn/completed", params: { threadId: activeThread, turn: { id: activeTurn, status: "failed", error: { message: "模拟 Codex turn 失败" } } } });
        return;
      }
      // 发送公开思考摘要 + 私有思考全文（适配器不得暴露私有 textDelta）
      send({ method: "item/reasoning/summaryTextDelta", params: { threadId: activeThread, turnId: activeTurn, itemId: "r1", delta: "公开摘要：" } });
      send({ method: "item/reasoning/textDelta", params: { threadId: activeThread, turnId: activeTurn, itemId: "r1", delta: "PRIVATE_REASONING_LEAK" } });
      const full = "模拟 CodexApp：" + prompt;
      const mid = Math.ceil(full.length / 2);
      setTimeout(() => {
        send({ method: "item/agentMessage/delta", params: { threadId: activeThread, turnId: activeTurn, itemId: "m1", delta: full.slice(0, mid) } });
        setTimeout(() => {
          send({ method: "item/agentMessage/delta", params: { threadId: activeThread, turnId: activeTurn, itemId: "m1", delta: full.slice(mid) } });
          send({ method: "item/completed", params: { threadId: activeThread, turnId: activeTurn, item: { id: "m1", type: "agentMessage", text: full } } });
          send({ method: "thread/tokenUsage/updated", params: { threadId: activeThread, turnId: activeTurn, tokenUsage: { total: { inputTokens: 30, outputTokens: 12, reasoningOutputTokens: 4, totalTokens: 42 }, last: { inputTokens: 30, outputTokens: 12, reasoningOutputTokens: 4, totalTokens: 42 }, modelContextWindow: 128000 } } });
          send({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 1798652422 }, secondary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: 1799219737 }, planType: "plus" } } });
          send({ method: "turn/completed", params: { threadId: activeThread, turn: { id: activeTurn, status: "completed" } } });
        }, 15);
      }, 15);
      return;
    }
    if (method === "turn/interrupt") {
      counter("codex:turn/interrupt");
      if (activeTimer) { clearTimeout(activeTimer); activeTimer = null; }
      send({ id, result: {} });
      send({ method: "turn/completed", params: { threadId: params && params.threadId, turn: { id: params && params.turnId, status: "interrupted" } } });
      return;
    }
  });
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : "";
}

async function main() {
  const mode = process.argv[2] || "";
  const behavior = process.env.MOCK_BEHAVIOR || "";
  const log = (value) => process.stdout.write(JSON.stringify(value) + "\n");

  if (mode === "acp") { runAcp({}); return; }
  if (mode === "acp-fail") { runAcp({}, { fail: true }); return; }
  if (mode === "acp-max-tokens") { runAcp({}, { truncateText: "模拟 ACP 截断正文" }); return; }
  if (mode === "acp-slow") { runAcp({}, { slowMs: 5000 }); return; }
  if (mode === "acp-cancel-grace") { runAcp({}, { slowMs: 5000, cancelGrace: true }); return; }
  if (mode === "acp-ignore-cancel") { runAcp({}, { slowMs: 5000, ignoreCancel: true }); return; }
  if (mode === "acp-empty") { runAcp({}, { empty: true }); return; }
  if (mode === "acp-crash") { runAcp({}, { crashOnPrompt: true }); return; }
  if (mode === "acp-huge") { runAcp({}, { huge: true }); return; }
  if (mode === "acp-bad-json") { runAcp({}, { badJson: true }); return; }

  if (mode === "codex-cli") {
    if (process.argv[3] === "app-server") { runCodexAppServer(); return; }
    log({ type: "thread.started", thread_id: "thread-mock" });
    log({ type: "item.completed", item: { id: "m1", type: "agent_message", phase: "final_answer", text: "模拟 Codex CLI：" + (await readStdin()) } });
    log({ type: "turn.completed", usage: { input_tokens: 11, output_tokens: 7 } });
    return;
  }

  if (mode === "cli-stdin") {
    const prompt = await readStdin();
    if (behavior === "fail") { process.stderr.write("模拟错误：登录失效\n"); process.exit(2); }
    if (behavior === "huge") { process.stdout.write("x".repeat(5000)); return; }
    if (behavior === "sleep") { setTimeout(() => { console.log("模拟命令行：" + prompt); }, 5000); return; }
    if (behavior === "empty") { return; }
    console.log("模拟命令行：" + prompt);
    return;
  }
  if (mode === "cli-arg") { console.log("模拟参数：" + process.argv[3]); return; }
  if (mode === "cli-model") { console.log("模拟模型：" + process.argv[3]); return; }
  if (mode === "cli-codex-usage") {
    log({ type: "thread.started", thread_id: "thread-mock" });
    log({ type: "item.completed", item: { id: "m1", type: "agent_message", phase: "final_answer", text: "模拟 Codex 用量" } });
    log({ type: "turn.completed", usage: { input_tokens: 11, output_tokens: 7 } });
    return;
  }
  if (mode === "cli-dsh-truncated") {
    const prompt = await readStdin();
    log({ type: "session", sessionId: "mock-dsh", cwd: process.cwd() });
    log({ type: "final", sessionId: "mock-dsh", reason: { kind: "max_tokens" }, text: "模拟 DSH 截断：" + prompt });
    return;
  }
  if (mode === "cli-dsh-cancelled") {
    log({ type: "session", sessionId: "mock-dsh", cwd: process.cwd() });
    log({ type: "final", sessionId: "mock-dsh", reason: { kind: "cancelled" }, text: "" });
    return;
  }
  if (mode === "cli-dsh") {
    const prompt = await readStdin();
    log({ type: "session", sessionId: "mock-dsh", cwd: process.cwd() });
    log({ type: "status", phase: "turn_start", turn: 1 });
    log({ type: "text", text: "中间文本" });
    log({ type: "final", sessionId: "mock-dsh", reason: { kind: "completed" }, text: "模拟 DSH：" + prompt });
    return;
  }
  if (mode === "cli-opencode-multistep") {
    log({ type: "step_start" });
    log({ type: "text", part: { type: "text", text: "第一段" } });
    log({ type: "step_finish", part: { tokens: { input: 10, output: 5 } } });
    log({ type: "step_start" });
    log({ type: "text", part: { type: "text", text: "第二段" } });
    log({ type: "step_finish", part: { tokens: { input: 12, output: 8 } } });
    return;
  }
  if (mode === "cli-antigravity") {
    const prompt = await readStdin();
    log({ conversation_id: "mock", status: "SUCCESS", response: "模拟 Antigravity：" + prompt, duration_seconds: 0 });
    return;
  }
  if (mode === "cli-claude") {
    const prompt = await readStdin();
    log({ type: "result", subtype: "success", is_error: false, result: "模拟 Claude：" + prompt });
    return;
  }
  if (mode === "cli-claude-error") {
    log({ type: "result", subtype: "success", is_error: true, result: "API Error: 模拟登录失效" });
    return;
  }
  if (mode === "cli-gemini") {
    const prompt = await readStdin();
    log({ response: "模拟 Gemini：" + prompt, stats: { models: {} } });
    return;
  }
  if (mode === "cli-error-event") { log({ type: "error", message: "模拟事件错误" }); return; }
  if (mode === "cli-garbage-json") { log({ type: "step_start" }); log({ type: "step_finish" }); return; }
  if (mode === "opencode-cli") {
    if ((process.argv[3] || "") === "acp") { runAcp({}); return; }
    const prompt = await readStdin();
    const model = argValue("--model");
    log({ type: "step_start" });
    log({ type: "text", part: { type: "text", text: "模拟 OpenCode CLI：" + prompt + (model ? "｜模型：" + model : "") } });
    log({ type: "step_finish" });
    return;
  }
  if (mode === "agy-cli") {
    if ((process.argv[3] || "") === "acp") { runAcp({}); return; }
    const printArg = process.argv.find((arg) => arg.startsWith("--print="));
    const prompt = printArg ? printArg.slice("--print=".length) : "";
    const model = argValue("--model");
    log({ conversation_id: "mock", status: "SUCCESS", response: "模拟 Antigravity CLI：" + prompt + (model ? "｜模型：" + model : ""), duration_seconds: 0 });
    return;
  }
  process.stderr.write("未知的模拟模式：" + mode + "\n");
  process.exit(3);
}

module.exports = { runAcp };
if (require.main === module) main().catch((error) => { process.stderr.write(String(error && error.stack || error) + "\n"); process.exit(1); });
`;

const FAKE_DSH_BIN = `"use strict";
const path = require("node:path");
const fixture = require(path.join(__dirname, "..", "..", "fixture.cjs"));
if (process.argv.includes("headless")) {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (data += chunk));
  process.stdin.on("end", () => {
    process.stdout.write(JSON.stringify({ type: "session", sessionId: "mock-dsh", cwd: process.cwd() }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "final", sessionId: "mock-dsh", reason: { kind: "completed" }, text: "模拟 DSH headless：" + data }) + "\\n");
  });
} else {
  fixture.runAcp({});
}
`;

function cmdShim(nodeExe, fixture, dispatch) {
  return `@echo off\r\n"${nodeExe}" "${fixture}" ${dispatch} %*\r\n`;
}

async function readCounter(path) {
  const raw = await readFile(path, "utf8").catch(() => "");
  return raw.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function test() {
  const root = resolve(process.argv[2] || tmpdir());
  const temp = await mkdtemp(join(root, "模拟 Agent 中文-"));
  const shimRoot = await mkdtemp(join(root, "yanzhou-agent-shim-"));
  const originalEnv = {
    PATH: process.env.PATH,
    Path: process.env.Path,
    DSH_INSTALL_DIR: process.env.DSH_INSTALL_DIR,
    DSH_NODE_EXECUTABLE: process.env.DSH_NODE_EXECUTABLE,
    YANZHOU_LOCAL_AGENT_SKIP_REGISTRY: process.env.YANZHOU_LOCAL_AGENT_SKIP_REGISTRY,
    MOCK_ACP_COUNTER: process.env.MOCK_ACP_COUNTER,
    MOCK_LOG: process.env.MOCK_LOG,
    MOCK_BEHAVIOR: process.env.MOCK_BEHAVIOR,
    MOCK_CODEX_BEHAVIOR: process.env.MOCK_CODEX_BEHAVIOR,
  };
  const fixture = join(shimRoot, "fixture.cjs");
  const fakeDshRoot = join(shimRoot, "fake-dsh");
  const fakeBin = join(shimRoot, "fakebin");
  const mockLog = join(shimRoot, "acp-log.json");
  const mockCounter = join(shimRoot, "acp-counter.ndjson");
  await writeFile(fixture, FIXTURE_SOURCE, "utf8");
  await mkdir(join(fakeDshRoot, "lib"), { recursive: true });
  await mkdir(fakeBin, { recursive: true });
  await writeFile(join(fakeDshRoot, "lib", "bin.js"), FAKE_DSH_BIN, "utf8");
  await writeFile(join(fakeBin, "opencode.cmd"), cmdShim(process.execPath, fixture, "opencode-cli"), "utf8");
  await writeFile(join(fakeBin, "agy.cmd"), cmdShim(process.execPath, fixture, "agy-cli"), "utf8");
  await writeFile(join(fakeBin, "codex.cmd"), cmdShim(process.execPath, fixture, "codex-cli"), "utf8");

  const chooseCalls = { count: 0 };
  let confirmAnswer = true;
  const confirmCalls = { count: 0 };
  const stop = new Set();
  const chooseProgram = async () => { chooseCalls.count += 1; return process.execPath; };
  const confirm = async () => { confirmCalls.count += 1; return confirmAnswer; };

  const homeMain = join(temp, "home-main");
  const homeCustom = join(temp, "home-custom");
  const homeCodex = join(temp, "home-codex");
  const homeLegacy = join(temp, "home-legacy");
  for (const d of [homeMain, homeCustom, homeCodex, homeLegacy]) await mkdir(d, { recursive: true });
  const mainAgent = createLocalAgent(homeMain, chooseProgram, confirm, stop);
  const customAgent = createLocalAgent(homeCustom, chooseProgram, confirm, stop);
  const codexAgent = createLocalAgent(homeCodex, chooseProgram, confirm, stop);

  const largePrompt = "长".repeat(40_000);
  const withEnv = async (patch, action) => {
    const saved = {};
    for (const key of Object.keys(patch)) saved[key] = process.env[key];
    for (const key of Object.keys(patch)) {
      if (patch[key] === undefined) delete process.env[key];
      else process.env[key] = patch[key];
    }
    try { return await action(); } finally {
      for (const key of Object.keys(saved)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  };
  const resetMockLog = () => rm(mockLog, { force: true });
  const readMockLog = async () => JSON.parse(await readFile(mockLog, "utf8"));
  const configureCustom = async (mode, args, model) => {
    const result = await customAgent.configure({ mode, preset: "custom", args, model, command: process.execPath });
    assert.equal(result.configured, true);
    return result;
  };

  try {
    process.env.YANZHOU_LOCAL_AGENT_SKIP_REGISTRY = "1";
    process.env.PATH = `${fakeBin}${delimiter}${originalEnv.PATH || originalEnv.Path || ""}`;
    process.env.DSH_INSTALL_DIR = fakeDshRoot;
    process.env.DSH_NODE_EXECUTABLE = process.execPath;
    process.env.MOCK_LOG = mockLog;
    process.env.MOCK_ACP_COUNTER = mockCounter;

    // 1. discover & unified capabilities
    const discovered = await mainAgent.discover();
    const ids = discovered.kernels.map((k) => k.id);
    assert.deepEqual(ids, ["dsh", "opencode", "codex", "antigravity", "claude", "gemini", "custom"]);
    const codexInfo = discovered.kernels.find((k) => k.id === "codex");
    assert.ok(codexInfo.modes.includes("app-server"), "Codex 应支持 app-server 模式");
    assert.equal(codexInfo.recommendedMode, "app-server", "Codex 推荐模式应为 app-server");
    for (const k of discovered.kernels) {
      if (k.capabilities) {
        for (const flag of ["supportsStreaming", "supportsUsage", "supportsQuota", "supportsReasoningEffort", "supportsSessionReuse", "supportsCancellation", "supportsModelSelection", "supportsContextUsage"]) {
          assert.equal(typeof k.capabilities[flag], "boolean", `${k.id}.capabilities.${flag} 应为布尔值`);
        }
      }
    }

    // 2. DSH / OpenCode / Antigravity configure & run
    await mainAgent.configure({ preset: "dsh", activate: true });
    assert.equal(await mainAgent.run("测试 DSH"), "模拟 ACP：测试 DSH");
    const savedBeforeTest = await readFile(join(homeMain, "local-agent.json"), "utf8");
    // test({ preset: "opencode" }) 不得覆盖已保存的 DSH local-agent.json！
    const opencodeProbe = await mainAgent.test({ preset: "opencode" });
    assert.equal(opencodeProbe.ok, true);
    const savedAfterTest = await readFile(join(homeMain, "local-agent.json"), "utf8");
    assert.equal(savedAfterTest, savedBeforeTest, "test() 不得覆盖用户已保存的 local-agent.json");

    // 3. OpenCode CLI 多 step usage 累加 & DSH cancelled 区分
    await configureCustom("cli", [fixture, "cli-opencode-multistep"]);
    const ocEvents = [];
    const ocMulti = await customAgent.runDetailed("多步测试", { onEvent: (e) => ocEvents.push(e) });
    assert.equal(ocMulti.content, "第一段第二段");
    assert.equal(ocMulti.streamed, true);
    assert.equal(ocMulti.usage?.promptTokens, 22, "OpenCode 多 step 输入 token 应累加为 22");
    assert.equal(ocMulti.usage?.completionTokens, 13, "OpenCode 多 step 输出 token 应累加为 13");

    await configureCustom("cli", [fixture, "cli-dsh-cancelled"]);
    const dshCancelled = await customAgent.runDetailed("取消语义");
    assert.equal(dshCancelled.stopReason, "cancelled", "DSH final.reason.kind=cancelled 应返回 stopReason=cancelled");
    await assert.rejects(() => customAgent.run("取消语义"), /取消/);

    // 4. Codex app-server 持久化连接、真流式、公开摘要屏蔽私有推理、真实额度、取消、失败
    await codexAgent.configure({ preset: "codex", mode: "app-server" });
    await writeFile(mockCounter, "", "utf8");
    const codexEvents = [];
    const codexRes1 = await codexAgent.runDetailed("你好Codex", {
      reasoningEffort: "high",
      onEvent: (e) => codexEvents.push(e),
    });
    assert.equal(codexRes1.content, "模拟 CodexApp：你好Codex");
    assert.equal(codexRes1.streamed, true);
    assert.equal(codexRes1.kernel, "codex");
    assert.equal(codexRes1.reasoning?.applied, "high");
    assert.equal(codexRes1.usage?.promptTokens, 30);
    assert.equal(codexRes1.usage?.completionTokens, 12);
    assert.equal(codexRes1.contextWindow, 128000);
    assert.equal(codexRes1.quota?.supported, true);
    assert.equal(codexRes1.quota?.primary?.usedPercent, 5, "turn 期间 account/rateLimits/updated 应实时更新额度至 5%");
    assert.ok(!JSON.stringify(codexRes1.quota).includes("SHOULD-BE-STRIPPED"), "不得泄露 accountId");
    const thinkingJoined = codexEvents.filter((e) => e.type === "thinking_delta").map((e) => e.text).join("");
    assert.ok(thinkingJoined.includes("公开摘要"), "应透传公开推理摘要");
    assert.ok(!thinkingJoined.includes("PRIVATE_REASONING_LEAK"), "严禁透传私有推理全文");
    assert.equal(codexAgent.getPoolSize(), 1, "Codex app-server 应保留常驻连接");

    // 第二轮复用：不得再次 initialize / model/list
    await writeFile(mockCounter, "", "utf8");
    const codexRes2 = await codexAgent.runDetailed("第二轮", { reasoningEffort: "low" });
    assert.equal(codexRes2.content, "模拟 CodexApp：第二轮");
    const c2Events = await readCounter(mockCounter);
    assert.equal(c2Events.filter((e) => e.method === "codex:initialize").length, 0, "Codex app-server 第二轮不应重新 initialize");
    assert.equal(c2Events.filter((e) => e.method === "codex:thread/start").length, 1, "每轮应新建独立 ephemeral thread");
    assert.equal(c2Events.find((e) => e.method === "codex:turn/start")?.effort, "low");

    // 取消：应发 turn/interrupt 并保留连接（clean interrupted 返回 stopReason=cancelled）
    const codexAbort = new AbortController();
    const codexSlowPromise = codexAgent.runDetailed("SLOW_MODE 慢请求", { signal: codexAbort.signal });
    setTimeout(() => codexAbort.abort(), 120);
    const codexAbortResult = await codexSlowPromise;
    assert.equal(codexAbortResult.stopReason, "cancelled", "Codex turn/interrupt 应干净返回 cancelled");
    assert.equal(codexAgent.getPoolSize(), 1, "干净取消后应保留 Codex app-server 长连接");
    await assert.rejects(() => codexAgent.runDetailed("FAIL_MODE 失败请求"), /模拟 Codex turn 失败/);
    codexAgent.dispose();
    assert.equal(codexAgent.getPoolSize(), 0);

    // 5. ACP 真实连接复用 + reasoning_effort set_config_option + onEvent 抛异常容错
    await configureCustom("acp", [fixture, "acp"]);
    await resetMockLog();
    await writeFile(mockCounter, "", "utf8");
    const streamedEvents = [];
    const acpDetailed = await customAgent.runDetailed("流式测试", {
      reasoningEffort: "high",
      onEvent: (event) => {
        streamedEvents.push(event);
        if (event.type === "phase" && event.phase === "waiting_model") throw new Error("UI 回调异常不应中断内核");
      },
    });
    assert.equal(acpDetailed.content, "模拟 ACP：流式测试");
    assert.equal(acpDetailed.kernel, "custom");
    assert.equal(acpDetailed.streamed, true);
    assert.equal(acpDetailed.reasoning?.applied, "high");
    assert.equal(acpDetailed.usage?.promptTokens, 21);
    const acpLog1 = await readMockLog();
    assert.equal(acpLog1.reasoningValue, "high", "初始为 medium，请求 high 必须真正发送 session/set_config_option");
    const firstCounter = await readCounter(mockCounter);
    assert.equal(firstCounter.filter((e) => e.method === "initialize").length, 1);
    assert.equal(firstCounter.filter((e) => e.method === "session/set_config_option" && e.configId === "reasoning_effort").length, 1);

    // 清空计数器并执行第二轮：必须验证 initialize === 0 且 session/new === 1！
    await writeFile(mockCounter, "", "utf8");
    const acpReuse = await customAgent.runDetailed("复用测试");
    assert.equal(acpReuse.content, "模拟 ACP：复用测试");
    const secondCounter = await readCounter(mockCounter);
    assert.equal(secondCounter.filter((e) => e.method === "initialize").length, 0, "ACP 第二轮不应重新 initialize");
    assert.equal(secondCounter.filter((e) => e.method === "session/new").length, 1, "ACP 第二轮应新建独立 session");
    assert.equal(customAgent.getPoolSize(), 1);

    // 不支持的思考档位应返回 error: unsupported_value 而不是伪造 applied
    const badEffort = await customAgent.runDetailed("不支持档位", { reasoningEffort: "ultra" });
    assert.equal(badEffort.reasoning?.supported, true);
    assert.equal(badEffort.reasoning?.applied, undefined);
    assert.equal(badEffort.reasoning?.error, "unsupported_value");

    // 6. ACP 负向用例：截断、空响应、崩溃、超限、超时、干净取消、拒绝取消
    await configureCustom("acp", [fixture, "acp-max-tokens"]);
    const trunc = await customAgent.runDetailed("截断");
    assert.equal(trunc.stopReason, "max_tokens");
    assert.equal(trunc.truncated, true);
    assert.equal(trunc.content, "模拟 ACP 截断正文");

    await configureCustom("acp", [fixture, "acp-empty"]);
    await assert.rejects(() => customAgent.runDetailed("空返回"), /未返回正文/);

    await configureCustom("acp", [fixture, "acp-crash"]);
    await assert.rejects(() => customAgent.runDetailed("崩溃"), /已退出|模拟 ACP 崩溃/);

    await configureCustom("acp", [fixture, "acp-huge"]);
    await assert.rejects(() => customAgent.runDetailed("超限", { maxOutputBytes: 1024 }), /输出过大/);

    await configureCustom("acp", [fixture, "acp-slow"]);
    await assert.rejects(() => customAgent.runDetailed("超时", { timeoutMs: 500 }), /超时/);

    await configureCustom("acp", [fixture, "acp-cancel-grace"]);
    const cancelOk = new AbortController();
    const cancelOkPromise = customAgent.runDetailed("干净取消", { signal: cancelOk.signal });
    setTimeout(() => cancelOk.abort(), 120);
    const cancelOkRes = await cancelOkPromise;
    assert.equal(cancelOkRes.stopReason, "cancelled", "ACP 干净取消应返回 stopReason=cancelled");
    assert.equal(customAgent.getPoolSize(), 1, "内核干净返回 cancelled 时应保留 ACP 连接池");

    await configureCustom("acp", [fixture, "acp-ignore-cancel"]);
    const cancelHard = new AbortController();
    const cancelHardPromise = customAgent.runDetailed("忽略取消", { signal: cancelHard.signal });
    setTimeout(() => cancelHard.abort(), 120);
    await assert.rejects(() => cancelHardPromise, /取消/);
    assert.equal(customAgent.getPoolSize(), 0, "内核忽略取消超时销毁后连接池应归零");

    await configureCustom("acp", [fixture, "acp-fail"]);
    await assert.rejects(() => customAgent.runDetailed("失败"), /ACP 请求失败.*模拟 ACP 失败/);
    customAgent.dispose();

    // 7. CLI：stdin / {prompt} / 大提示词 / 超时 / 取消 / stop 集合清理 / 错误解析 / 旧配置兼容
    await configureCustom("cli", [fixture, "cli-stdin"]);
    assert.equal(await customAgent.run("测试小说"), "模拟命令行：测试小说");
    assert.equal(await customAgent.run(largePrompt), "模拟命令行：" + largePrompt);
    await assert.rejects(() => withEnv({ MOCK_BEHAVIOR: "empty" }, () => customAgent.run("空CLI")), /未返回正文/);
    await assert.rejects(() => withEnv({ MOCK_BEHAVIOR: "fail" }, () => customAgent.run("失败CLI")), /模拟错误：登录失效/);
    await assert.rejects(() => withEnv({ MOCK_BEHAVIOR: "huge" }, () => customAgent.run("超限CLI", { maxOutputBytes: 1024 })), /输出过大/);

    const cliAbort = new AbortController();
    const cliAbortPromise = withEnv({ MOCK_BEHAVIOR: "sleep" }, () => customAgent.run("取消CLI", { signal: cliAbort.signal }));
    setTimeout(() => cliAbort.abort(), 120);
    await assert.rejects(() => cliAbortPromise, /取消/);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(stop.size, 0, "取消后 stop 集合应清空");

    // 校验无副作用的 CLI 思考强度声明
    const cliRes = await customAgent.runDetailed("CLI思考", { reasoningEffort: "high" });
    assert.equal(cliRes.reasoning?.supported, false);
    assert.equal(cliRes.timing?.firstTextAt, null, "非流式 CLI 不应伪造 firstTextAt");

    // Antigravity 大提示词切 ACP
    await mainAgent.configure({ preset: "antigravity", mode: "cli", model: "mock-pro" });
    await resetMockLog();
    assert.equal(await mainAgent.run(largePrompt), "模拟 ACP：" + largePrompt);
    const agyLog = await readMockLog();
    assert.equal(agyLog.modelValue, JSON.stringify(["mock", "mock-pro"]));

    // 参数/拒绝确认校验
    confirmAnswer = false;
    assert.equal((await customAgent.configure({ mode: "cli", preset: "custom", args: [fixture, "cli-stdin"], command: process.execPath })).configured, false);
    confirmAnswer = true;
    await assert.rejects(() => customAgent.configure({ preset: "nope" }), /未知的本机 Agent 预设/);
    await assert.rejects(() => customAgent.configure({ preset: "dsh", model: "bad model!" }), /模型名称无效/);
    await assert.rejects(() => customAgent.configure({ preset: "codex", mode: "acp" }), /不支持 acp 模式/);

    // .cmd 自定义脚本兼容（v1.3.1 修复）
    const customCmdPath = join(fakeBin, "custom-echo.cmd");
    await writeFile(customCmdPath, cmdShim(process.execPath, fixture, "cli-stdin"), "utf8");
    const cmdCfg = await customAgent.configure({ mode: "cli", preset: "custom", command: customCmdPath, args: [] });
    assert.equal(cmdCfg.configured, true);
    assert.equal(await customAgent.run("批处理测试"), "模拟命令行：批处理测试");

    // 旧版 local-agent.json 兼容
    await writeFile(join(homeLegacy, "local-agent.json"), JSON.stringify({ command: process.execPath, argv: [fixture, "cli-stdin"], mode: "cli", preset: "custom" }), "utf8");
    const legacyAgent = createLocalAgent(homeLegacy, chooseProgram, confirm, stop);
    assert.equal(await legacyAgent.run("旧配置"), "模拟命令行：旧配置");

    assert.ok(existsSync(join(homeMain, "local-agent.json")));
    mainAgent.dispose();
    customAgent.dispose();
    codexAgent.dispose();
    console.log("PASS smoke-local-agent v1.3.1: Codex app-server (streaming/quota/redaction/reuse/interrupt) + ACP reuse verified (MOCK_ACP_COUNTER active) + set_config_option + negative cases + non-mutating test()");
  } finally {
    mainAgent.dispose?.();
    customAgent.dispose?.();
    codexAgent.dispose?.();
    for (const key of Object.keys(originalEnv)) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    await rm(shimRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
