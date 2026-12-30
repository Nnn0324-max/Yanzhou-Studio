"use strict";

/**
 * 本机 Agent 内核冒烟测试（全部使用假内核，不访问网络、不消耗真实额度）。
 * 运行：node desktop/smoke-local-agent.cjs <临时目录>
 *
 * 覆盖：CLI stdin、{prompt} 参数、{model} 占位符、>30KB 大提示词（stdin 与 ACP 自动切换）、
 * ACP 握手/流式/权限拒绝/模型选择、超时、取消（AbortSignal 与 stop Set）、非零退出、输出上限、
 * 常见 JSON/NDJSON 输出解析、discover/configure（auto、dsh、opencode、antigravity、custom）、
 * status 兼容旧配置。
 */

const assert = require("node:assert/strict");
const { mkdir, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { delimiter, join, resolve } = require("node:path");
const { createLocalAgent } = require("./local-agent.cjs");

const FIXTURE_SOURCE = String.raw`
"use strict";
const fs = require("node:fs");
const { createInterface } = require("node:readline");

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

function logState(state) {
  if (process.env.MOCK_LOG) fs.writeFileSync(process.env.MOCK_LOG, JSON.stringify(state), "utf8");
}

function runAcp(state, options) {
  const fail = options && options.fail;
  const truncateText = options && options.truncateText;
  const counter = (method) => {
    if (process.env.MOCK_ACP_COUNTER) fs.appendFileSync(process.env.MOCK_ACP_COUNTER, JSON.stringify({ method }) + "\n");
  };
  const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
  let promptId = null;
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method, params, result } = message;
    if (method === "initialize") {
      counter("initialize");
      send({ id, result: { protocolVersion: 1, agentInfo: { name: "模拟 ACP", version: "1.0.0" } } });
      return;
    }
    if (method === "session/new") {
      counter("session/new");
      send({ id, result: {
        sessionId: "mock-session",
        configOptions: [
          { id: "model", name: "Model", category: "model", type: "select",
            currentValue: JSON.stringify(["mock", "mock-fast"]),
            options: [{ group: "mock", name: "Mock", options: [
              { value: JSON.stringify(["mock", "mock-fast"]), name: "Mock Fast" },
              { value: JSON.stringify(["mock", "mock-pro"]), name: "Mock Pro" },
            ] }] },
          { id: "reasoning_effort", name: "Reasoning effort", type: "select", currentValue: "high",
            options: [{ value: "high", name: "High" }] },
        ],
      } });
      return;
    }
    if (method === "session/set_config_option") {
      state.modelValue = params.value;
      logState(state);
      send({ id, result: { configOptions: [] } });
      return;
    }
    if (method === "session/prompt") {
      promptId = id;
      const text = params.prompt[0].text;
      state.promptLength = text.length;
      state.promptHead = text.slice(0, 40);
      logState(state);
      if (fail) {
        send({ id, error: { code: -32000, message: "模拟 ACP 失败" } });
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
      send({ id: promptId, result: { stopReason: truncateText ? "max_tokens" : "end_turn" } });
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

  if (mode === "cli-stdin") {
    const prompt = await readStdin();
    if (behavior === "fail") { process.stderr.write("模拟错误：登录失效\n"); process.exit(2); }
    if (behavior === "huge") { process.stdout.write("x".repeat(5000)); return; }
    if (behavior === "sleep") { setTimeout(() => { console.log("模拟命令行：" + prompt); }, 5000); return; }
    console.log("模拟命令行：" + prompt);
    return;
  }
  if (mode === "cli-arg") { console.log("模拟参数：" + process.argv[3]); return; }
  if (mode === "cli-model") { console.log("模拟模型：" + process.argv[3]); return; }

  if (mode === "cli-codex") {
    log({ type: "thread.started", thread_id: "mock" });
    log({ type: "item.completed", item: { id: "r1", type: "reasoning", text: "思考中" } });
    log({ type: "item.completed", item: { id: "m1", type: "agent_message", phase: "final_answer", text: "模拟 Codex：测试" } });
    log({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
    return;
  }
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
  if (mode === "cli-dsh") {
    const prompt = await readStdin();
    log({ type: "session", sessionId: "mock-dsh", cwd: process.cwd() });
    log({ type: "status", phase: "turn_start", turn: 1 });
    log({ type: "text", text: "中间文本" });
    log({ type: "final", sessionId: "mock-dsh", reason: { kind: "completed" }, text: "模拟 DSH：" + prompt });
    return;
  }
  if (mode === "cli-opencode") {
    log({ type: "step_start" });
    log({ type: "text", part: { type: "text", text: "模拟 Open" } });
    log({ type: "text", part: { type: "text", text: "Code：测试" } });
    log({ type: "step_finish" });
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
  if (mode === "cli-error-event") {
    log({ type: "error", message: "模拟事件错误" });
    return;
  }
  if (mode === "cli-garbage-json") {
    log({ type: "step_start" });
    log({ type: "step_finish" });
    return;
  }

  if (mode === "opencode-cli") {
    const sub = process.argv[3] || "";
    if (sub === "acp") { runAcp({}); return; }
    const prompt = await readStdin();
    const model = argValue("--model");
    log({ type: "step_start" });
    log({ type: "text", part: { type: "text", text: "模拟 OpenCode CLI：" + prompt + (model ? "｜模型：" + model : "") } });
    log({ type: "step_finish" });
    return;
  }
  if (mode === "agy-cli") {
    const sub = process.argv[3] || "";
    if (sub === "acp") { runAcp({}); return; }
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
    process.stdout.write(JSON.stringify({ type: "status", phase: "turn_start", turn: 1 }) + "\\n");
    process.stdout.write(JSON.stringify({ type: "final", sessionId: "mock-dsh", reason: { kind: "completed" }, text: "模拟 DSH headless：" + data }) + "\\n");
  });
} else {
  fixture.runAcp({});
}
`;

function cmdShim(nodeExe, fixture, dispatch) {
  return `@echo off\r\n"${nodeExe}" "${fixture}" ${dispatch} %*\r\n`;
}

async function test() {
  const root = resolve(process.argv[2] || tmpdir());
  // dataHome 故意用中文路径（验证中文工作区 cwd）；.cmd 批处理内容由 cmd.exe 按 OEM 代码页读取，
  // 所以 fixture 与 fakebin 放在纯 ASCII 临时目录，避免批处理里的中文路径乱码。
  const temp = await mkdtemp(join(root, "模拟 Agent 中文-"));
  const shimRoot = await mkdtemp(join(root, "yanzhou-agent-shim-"));
  const originalEnv = {
    PATH: process.env.PATH,
    Path: process.env.Path,
    DSH_INSTALL_DIR: process.env.DSH_INSTALL_DIR,
    DSH_NODE_EXECUTABLE: process.env.DSH_NODE_EXECUTABLE,
    YANZHOU_LOCAL_AGENT_SKIP_REGISTRY: process.env.YANZHOU_LOCAL_AGENT_SKIP_REGISTRY,
  };
  const fixture = join(shimRoot, "fixture.cjs");
  const fakeDshRoot = join(shimRoot, "fake-dsh");
  const fakeBin = join(shimRoot, "fakebin");
  const mockLog = join(shimRoot, "acp-log.json");
  await writeFile(fixture, FIXTURE_SOURCE, "utf8");
  await mkdir(join(fakeDshRoot, "lib"), { recursive: true });
  await mkdir(fakeBin, { recursive: true });
  await writeFile(join(fakeDshRoot, "lib", "bin.js"), FAKE_DSH_BIN, "utf8");
  await writeFile(join(fakeBin, "opencode.cmd"), cmdShim(process.execPath, fixture, "opencode-cli"), "utf8");
  await writeFile(join(fakeBin, "agy.cmd"), cmdShim(process.execPath, fixture, "agy-cli"), "utf8");

  const chooseCalls = { count: 0 };
  let confirmAnswer = true;
  const confirmCalls = { count: 0 };
  const stop = new Set();
  const chooseProgram = async () => {
    chooseCalls.count += 1;
    return process.execPath;
  };
  const confirm = async () => {
    confirmCalls.count += 1;
    return confirmAnswer;
  };

  const homeMain = join(temp, "home-main");
  const homeCustom = join(temp, "home-custom");
  const homeLegacy = join(temp, "home-legacy");
  await mkdir(homeMain, { recursive: true });
  await mkdir(homeCustom, { recursive: true });
  await mkdir(homeLegacy, { recursive: true });
  const mainAgent = createLocalAgent(homeMain, chooseProgram, confirm, stop);
  const customAgent = createLocalAgent(homeCustom, chooseProgram, confirm, stop);

  const largePrompt = "长".repeat(40_000);
  const withEnv = async (patch, action) => {
    const saved = {};
    for (const key of Object.keys(patch)) saved[key] = process.env[key];
    for (const key of Object.keys(patch)) {
      if (patch[key] === undefined) delete process.env[key];
      else process.env[key] = patch[key];
    }
    try {
      return await action();
    } finally {
      for (const key of Object.keys(saved)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  };
  const withBehavior = (behavior, action) => withEnv({ MOCK_BEHAVIOR: behavior }, action);
  const resetMockLog = async () => {
    await rm(mockLog, { force: true });
  };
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

    // ── 1. 未配置状态 ────────────────────────────────────────────────────────
    const emptyStatus = await mainAgent.status();
    assert.equal(emptyStatus.configured, false);
    assert.equal(emptyStatus.available, false);
    assert.equal(emptyStatus.label, "未配置");

    // ── 2. discover ──────────────────────────────────────────────────────────
    const discovered = await mainAgent.discover();
    assert.ok(Array.isArray(discovered.kernels));
    const ids = discovered.kernels.map((kernel) => kernel.id);
    assert.deepEqual(ids, ["dsh", "opencode", "codex", "antigravity", "claude", "gemini", "custom"]);
    for (const kernel of discovered.kernels) {
      assert.equal(typeof kernel.label, "string");
      assert.equal(typeof kernel.available, "boolean");
      assert.ok(Array.isArray(kernel.modes) && kernel.modes.length > 0);
      assert.ok(["cli", "acp"].includes(kernel.recommendedMode), "recommendedMode 应为 cli 或 acp");
      assert.equal(typeof kernel.supportsModel, "boolean");
      assert.equal(typeof kernel.note, "string");
    }
    const dshInfo = discovered.kernels.find((kernel) => kernel.id === "dsh");
    assert.equal(dshInfo.available, true);
    assert.equal(dshInfo.recommended, true);
    assert.equal(dshInfo.recommendedMode, "acp");
    assert.deepEqual(dshInfo.modes, ["acp", "cli"]);
    assert.equal(dshInfo.command, process.execPath);
    const opencodeInfo = discovered.kernels.find((kernel) => kernel.id === "opencode");
    assert.equal(opencodeInfo.available, true);
    assert.equal(opencodeInfo.recommendedMode, "acp");
    assert.match(opencodeInfo.command, /opencode\.cmd$/i);
    const codexInfo = discovered.kernels.find((kernel) => kernel.id === "codex");
    assert.equal(codexInfo.recommendedMode, "cli");
    const customInfo = discovered.kernels.find((kernel) => kernel.id === "custom");
    assert.equal(customInfo.available, true);

    // ── 3. configure dsh（默认 acp）不弹窗、不确认 ─────────────────────────────
    const dshConfigured = await mainAgent.configure({ preset: "dsh", activate: true });
    assert.equal(dshConfigured.configured, true);
    assert.equal(dshConfigured.preset, "dsh");
    assert.equal(dshConfigured.mode, "acp");
    assert.equal(chooseCalls.count, 0);
    assert.equal(confirmCalls.count, 0);
    const dshStatus = await mainAgent.status();
    assert.equal(dshStatus.configured, true);
    assert.equal(dshStatus.preset, "dsh");
    assert.equal(dshStatus.mode, "acp");
    assert.equal(dshStatus.available, true);
    assert.match(dshStatus.label, /DSH|DeepSeek Harness/);
    const dshJson = JSON.parse(await readFile(join(homeMain, "local-agent.json"), "utf8"));
    assert.deepEqual(Object.keys(dshJson).sort(), ["argv", "command", "env", "label", "mode", "model", "preset"]);
    assert.equal(dshJson.command, process.execPath);
    assert.equal(dshJson.env.ELECTRON_RUN_AS_NODE, "1");
    assert.deepEqual(dshJson.argv.slice(1, 4), ["--profile", "acp", "--patch"]);
    const acpPatch = dshJson.argv[4];
    assert.equal(acpPatch, join(homeMain, "dsh-acp.patch.yml"));
    assert.match(await readFile(acpPatch, "utf8"), /provider: deepseek-account/);
    assert.match(await readFile(join(homeMain, "dsh-headless.patch.yml"), "utf8"), /disabled: false/);

    assert.equal(await mainAgent.run("测试 DSH"), "模拟 ACP：测试 DSH");
    const dshProbe = await mainAgent.test();
    assert.equal(dshProbe.ok, true);
    assert.equal(dshProbe.text, "模拟 ACP：只回复 OK");
    assert.equal(typeof dshProbe.ms, "number");
    const dshTestByPreset = await mainAgent.test({ preset: "dsh" });
    assert.equal(dshTestByPreset.ok, true);

    // ── 4. DSH headless（cli 模式，stdin + NDJSON） ────────────────────────────
    const dshCli = await mainAgent.configure({ preset: "dsh", mode: "cli" });
    assert.equal(dshCli.configured, true);
    assert.equal(dshCli.mode, "cli");
    const dshCliJson = JSON.parse(await readFile(join(homeMain, "local-agent.json"), "utf8"));
    assert.deepEqual(dshCliJson.argv.slice(1, 5), ["--profile", "headless", "--patch", join(homeMain, "dsh-headless.patch.yml")]);
    assert.ok(dshCliJson.argv.includes("--json"));
    assert.ok(dshCliJson.argv.includes("--approval-policy"));
    assert.equal(dshCliJson.argv[dshCliJson.argv.length - 1], "-");
    assert.equal(await mainAgent.run("测试 DSH CLI"), "模拟 DSH headless：测试 DSH CLI");
    const dshLarge = await mainAgent.run(largePrompt);
    assert.equal(dshLarge, "模拟 DSH headless：" + largePrompt);
    assert.equal(dshLarge.length, "模拟 DSH headless：".length + largePrompt.length);

    // ── 5. OpenCode（ACP 与 CLI，含 .cmd shim 与模型参数） ──────────────────────
    const opencodeAcp = await mainAgent.configure({ preset: "opencode" });
    assert.equal(opencodeAcp.configured, true);
    assert.equal(opencodeAcp.mode, "acp");
    assert.equal(await mainAgent.run("测试 OpenCode ACP"), "模拟 ACP：测试 OpenCode ACP");
    const opencodeCli = await mainAgent.configure({
      preset: "opencode",
      mode: "cli",
      model: "opencode/deepseek-v4.1-flash-free",
    });
    assert.equal(opencodeCli.configured, true);
    const opencodeJson = JSON.parse(await readFile(join(homeMain, "local-agent.json"), "utf8"));
    assert.deepEqual(opencodeJson.argv.slice(0, 5), ["run", "--format", "json", "--standalone", "--model"]);
    assert.equal(opencodeJson.argv[5], "opencode/deepseek-v4.1-flash-free");
    assert.equal(
      await mainAgent.run("测试 OpenCode CLI"),
      "模拟 OpenCode CLI：测试 OpenCode CLI｜模型：opencode/deepseek-v4.1-flash-free",
    );
    assert.equal(await mainAgent.run(largePrompt), "模拟 OpenCode CLI：" + largePrompt + "｜模型：opencode/deepseek-v4.1-flash-free");

    // ── 6. Antigravity（CLI --print= 小提示词；>30KB 自动切 ACP + 模型选择） ─────
    const agyCli = await mainAgent.configure({ preset: "antigravity", mode: "cli", model: "mock-pro" });
    assert.equal(agyCli.configured, true);
    assert.equal(agyCli.mode, "cli");
    const agyJson = JSON.parse(await readFile(join(homeMain, "local-agent.json"), "utf8"));
    assert.ok(agyJson.argv.includes("--output-format"));
    assert.ok(agyJson.argv.includes("--print={prompt}"));
    assert.equal(await mainAgent.run("小提示"), "模拟 Antigravity CLI：小提示｜模型：mock-pro");
    await resetMockLog();
    const agyLarge = await mainAgent.run(largePrompt);
    assert.equal(agyLarge, "模拟 ACP：" + largePrompt);
    const agyLog = await readMockLog();
    assert.equal(agyLog.modelValue, JSON.stringify(["mock", "mock-pro"]));
    assert.equal(agyLog.promptLength, largePrompt.length);
    assert.equal(agyLog.permissionOutcome, "cancelled");

    // ── 7. auto 选择（dsh > opencode） ────────────────────────────────────────
    const autoDsh = await mainAgent.configure({ preset: "auto" });
    assert.equal(autoDsh.configured, true);
    assert.equal(autoDsh.preset, "dsh");
    assert.equal(autoDsh.mode, "acp");
    const autoOpencode = await withEnv({ DSH_INSTALL_DIR: undefined, DSH_NODE_EXECUTABLE: undefined }, async () => {
      const result = await mainAgent.configure({ preset: "auto" });
      assert.equal(result.configured, true);
      assert.equal(result.preset, "opencode");
      assert.equal(result.mode, "acp");
      return result;
    });
    assert.equal(autoOpencode.preset, "opencode");
    assert.equal(chooseCalls.count, 0);
    assert.equal(confirmCalls.count, 0);

    // ── 8. custom：CLI stdin / {prompt} / {model} / 大提示词 ───────────────────
    const customCli = await customAgent.configure({ mode: "cli", preset: "custom", args: [fixture, "cli-stdin"] });
    assert.equal(customCli.configured, true);
    assert.equal(chooseCalls.count, 1);
    assert.equal(confirmCalls.count, 1);
    assert.equal(await customAgent.run("测试小说"), "模拟命令行：测试小说");
    assert.equal(await customAgent.run(largePrompt), "模拟命令行：" + largePrompt);

    await configureCustom("cli", [fixture, "cli-arg", "{prompt}"]);
    assert.equal(await customAgent.run("测试参数"), "模拟参数：测试参数");
    await assert.rejects(() => customAgent.run(largePrompt), /提示词过长/);

    await configureCustom("cli", [fixture, "cli-model", "{model}"], "mock-x");
    assert.equal(await customAgent.run("x"), "模拟模型：mock-x");

    // ── 9. 超时 / 取消 / 非零退出 / 输出上限 ───────────────────────────────────
    await configureCustom("cli", [fixture, "cli-stdin"]);
    const timeoutStart = Date.now();
    await assert.rejects(() => withBehavior("sleep", () => customAgent.run("超时测试", { timeoutMs: 500 })), /超时/);
    assert.ok(Date.now() - timeoutStart < 4000, "超时应及时触发");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(stop.size, 0, "超时后应从 stop 集合移除子进程");

    await assert.rejects(() => withBehavior("fail", () => customAgent.run("失败测试")), (error) => {
      assert.match(error.message, /已退出（2）/);
      assert.match(error.message, /模拟错误：登录失效/);
      return true;
    });

    await assert.rejects(() => withBehavior("huge", () => customAgent.run("输出上限", { maxOutputBytes: 1024 })), /输出过大/);

    const controller = new AbortController();
    const abortStart = Date.now();
    const abortPromise = withBehavior("sleep", () => customAgent.run("取消测试", { signal: controller.signal }));
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(() => abortPromise, /取消/);
    assert.ok(Date.now() - abortStart < 4000, "取消应及时生效");

    const killPromise = withBehavior("sleep", () => customAgent.run("停止集合测试"));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(stop.size, 1, "运行中的子进程应登记在 stop 集合");
    for (const child of stop) child.kill();
    await assert.rejects(() => killPromise, /已退出/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(stop.size, 0);

    // ── 10. 输出解析（纯文本 / Codex / DSH / OpenCode / Antigravity / Claude / Gemini） ──
    const parseCases = [
      ["cli-codex", "模拟 Codex：测试"],
      ["cli-dsh", "模拟 DSH：测试输入"],
      ["cli-opencode", "模拟 OpenCode：测试"],
      ["cli-antigravity", "模拟 Antigravity：测试输入"],
      ["cli-claude", "模拟 Claude：测试输入"],
      ["cli-gemini", "模拟 Gemini：测试输入"],
    ];
    for (const [mode, expected] of parseCases) {
      await configureCustom("cli", [fixture, mode]);
      assert.equal(await customAgent.run("测试输入"), expected, `解析模式 ${mode}`);
    }
    await configureCustom("cli", [fixture, "cli-claude-error"]);
    await assert.rejects(() => customAgent.run("测试输入"), /返回错误.*模拟登录失效/);
    await configureCustom("cli", [fixture, "cli-error-event"]);
    await assert.rejects(() => customAgent.run("测试输入"), /模拟事件错误/);
    await configureCustom("cli", [fixture, "cli-garbage-json"]);
    await assert.rejects(() => customAgent.run("测试输入"), /未返回正文/);

    // ── 11. ACP：握手、流式拼接、权限拒绝、模型选择、大提示词、错误 ─────────────
    await configureCustom("acp", [fixture, "acp"]);
    await resetMockLog();
    assert.equal(await customAgent.run("测试小说"), "模拟 ACP：测试小说");
    let acpLog = await readMockLog();
    assert.equal(acpLog.promptLength, 4);
    assert.equal(acpLog.permissionOutcome, "cancelled");
    assert.equal(acpLog.modelValue, undefined, "未指定模型时不应调用 set_config_option");

    await configureCustom("acp", [fixture, "acp"], "mock-pro");
    await resetMockLog();
    assert.equal(await customAgent.run("测试模型"), "模拟 ACP：测试模型");
    acpLog = await readMockLog();
    assert.equal(acpLog.modelValue, JSON.stringify(["mock", "mock-pro"]));

    await resetMockLog();
    const acpLarge = await customAgent.run(largePrompt);
    assert.equal(acpLarge, "模拟 ACP：" + largePrompt);
    acpLog = await readMockLog();
    assert.equal(acpLog.promptLength, largePrompt.length);

    await configureCustom("acp", [fixture, "acp"], "mock-missing");
    await assert.rejects(() => customAgent.run("测试"), /不支持模型.*mock-missing/);

    await configureCustom("acp", [fixture, "acp-fail"]);
    await assert.rejects(() => customAgent.run("测试"), /ACP 请求失败.*模拟 ACP 失败/);

    // ── 12. 自定义取消确认 / 参数与模型校验 / 未知预设 ──────────────────────────
    confirmAnswer = false;
    const cancelled = await customAgent.configure({ mode: "cli", preset: "custom", args: [fixture, "cli-stdin"], command: process.execPath });
    assert.equal(cancelled.configured, false);
    confirmAnswer = true;
    await assert.rejects(() => customAgent.configure({ mode: "cli", preset: "custom", args: "not-array", command: process.execPath }), /参数应为/);
    await assert.rejects(() => customAgent.configure({ preset: "nope" }), /未知的本机 Agent 预设/);
    await assert.rejects(() => customAgent.configure({ preset: "dsh", model: "bad model!" }), /模型名称无效/);
    await assert.rejects(() => customAgent.configure({ preset: "dsh", args: ["--x"] }), /不接受自定义 args/);
    await assert.rejects(() => customAgent.configure({ preset: "codex", mode: "acp" }), /不支持 acp 模式/);

    // ── 13. 旧版 local-agent.json 兼容（无 label/model/env 字段） ───────────────
    await writeFile(
      join(homeLegacy, "local-agent.json"),
      JSON.stringify({ command: process.execPath, argv: [fixture, "cli-stdin"], mode: "cli", preset: "custom" }),
      "utf8",
    );
    const legacyAgent = createLocalAgent(homeLegacy, chooseProgram, confirm, stop);
    const legacyStatus = await legacyAgent.status();
    assert.equal(legacyStatus.configured, true);
    assert.equal(legacyStatus.available, true);
    assert.equal(legacyStatus.label, "自定义程序");
    assert.equal(legacyStatus.model, "");
    assert.equal(await legacyAgent.run("旧配置"), "模拟命令行：旧配置");
    await writeFile(
      join(homeLegacy, "local-agent.json"),
      JSON.stringify({ command: process.execPath, argv: [fixture, "cli-arg", "{prompt}"], mode: "cli", preset: "antigravity" }),
      "utf8",
    );
    const legacyAgy = await legacyAgent.status();
    assert.match(legacyAgy.label, /Antigravity/);
    assert.equal(legacyAgy.available, true);
    assert.equal(await legacyAgent.run("旧参数"), "模拟参数：旧参数");

    // ── 14. 无配置时 test() 返回 ok:false 而不抛异常 ───────────────────────────
    const emptyHome = join(temp, "home-empty");
    await mkdir(emptyHome, { recursive: true });
    const emptyAgent = createLocalAgent(emptyHome, chooseProgram, confirm, stop);
    const emptyProbe = await emptyAgent.test();
    assert.equal(emptyProbe.ok, false);
    assert.match(emptyProbe.error, /请先配置/);

    assert.ok(existsSync(join(homeMain, "local-agent.json")));
    // ── 15. v1.3.0：流式事件、截断原因、用量与 ACP 进程复用 ───────────────────
  await configureCustom("acp", [fixture, "acp"]);
  const streamedEvents = [];
  const acpDetailed = await customAgent.runDetailed("流式测试", { onEvent: (event) => streamedEvents.push(event), reasoningEffort: "high" });
  assert.equal(acpDetailed.content, "模拟 ACP：流式测试");
  assert.equal(acpDetailed.stopReason, "end_turn");
  assert.equal(acpDetailed.truncated, false);
  assert.equal(acpDetailed.streamed, true);
  assert.deepEqual(streamedEvents.filter((e) => e.type === "text_delta").map((e) => e.text).join(""), "模拟 ACP：流式测试");
  assert.ok(streamedEvents.some((e) => e.type === "phase" && e.phase === "waiting_model"));
  assert.ok(streamedEvents.some((e) => e.type === "phase" && e.phase === "completed"));
  assert.equal(acpDetailed.reasoning && acpDetailed.reasoning.supported, true, "ACP 会话声明 reasoning_effort 时应确认支持");
  assert.equal(acpDetailed.reasoning && acpDetailed.reasoning.applied, "high");
  assert.equal(typeof acpDetailed.kernelSessionId, "string");
  const poolAfterFirst = customAgent.getPoolSize();
  assert.ok(poolAfterFirst >= 1, "ACP 成功后应保留一个预热连接");
  // 第二次调用复用连接：initialize 只发生一次（由假内核累计计数验证）。
  const acpLogPath = process.env.MOCK_ACP_COUNTER;
  if (acpLogPath) await writeFile(acpLogPath, "", "utf8");
  const acpReuse = await customAgent.runDetailed("复用测试");
  assert.equal(acpReuse.content, "模拟 ACP：复用测试");
  assert.equal(acpReuse.streamed, true);
  assert.equal(customAgent.getPoolSize(), 1, "复用后空闲连接数仍为 1");
  if (acpLogPath) {
    const counterLines = (await readFile(acpLogPath, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const initializeCount = counterLines.filter((line) => line.method === "initialize").length;
    const sessionNewCount = counterLines.filter((line) => line.method === "session/new").length;
    // 计数器在第二轮开始前清空：复用连接时第二轮不应再次 initialize，只新建一次会话。
    assert.equal(initializeCount, 0, `复用连接时第二轮不应再次 initialize，实际 ${initializeCount}`);
    assert.equal(sessionNewCount, 1, `复用连接时第二轮只新建一次会话，实际 ${sessionNewCount}`);
  }
  customAgent.dispose();
  assert.equal(customAgent.getPoolSize(), 0);

  // ACP stopReason=max_tokens：保留正文并标记截断。
  await configureCustom("acp", [fixture, "acp-max-tokens"]);
  const truncatedEvents = [];
  const truncatedResult = await customAgent.runDetailed("截断测试", { onEvent: (event) => truncatedEvents.push(event) });
  assert.equal(truncatedResult.stopReason, "max_tokens");
  assert.equal(truncatedResult.truncated, true);
  assert.equal(truncatedResult.content, "模拟 ACP 截断正文");
  assert.equal(truncatedEvents.filter((e) => e.type === "text_delta").map((e) => e.text).join(""), "模拟 ACP 截断正文");
  customAgent.dispose();

  // CLI：Codex 用量/会话、DSH 截断保留正文、OpenCode 增量分片。
  await configureCustom("cli", [fixture, "cli-codex-usage"]);
  const codexEvents = [];
  const codexDetailed = await customAgent.runDetailed("用量测试", { onEvent: (event) => codexEvents.push(event) });
  assert.equal(codexDetailed.content, "模拟 Codex 用量");
  assert.equal(codexDetailed.usage && codexDetailed.usage.promptTokens, 11);
  assert.equal(codexDetailed.usage && codexDetailed.usage.completionTokens, 7);
  assert.equal(codexDetailed.usage && codexDetailed.usage.source, "kernel");
  assert.equal(codexDetailed.kernelSessionId, "thread-mock");
  assert.equal(codexDetailed.streamed, false, "Codex CLI 为消息级输出，不应伪造正文增量");

  await configureCustom("cli", [fixture, "cli-dsh-truncated"]);
  const dshTruncated = await customAgent.runDetailed("截断 CLI 测试");
  assert.equal(dshTruncated.stopReason, "max_tokens");
  assert.equal(dshTruncated.truncated, true);
  assert.match(dshTruncated.content, /模拟 DSH 截断/);

  await configureCustom("cli", [fixture, "cli-opencode"]);
  const opencodeEvents = [];
  const opencodeDetailed = await customAgent.runDetailed("测试输入", { onEvent: (event) => opencodeEvents.push(event) });
  assert.equal(opencodeDetailed.content, "模拟 OpenCode：测试");
  assert.equal(opencodeDetailed.streamed, true);
  assert.deepEqual(opencodeEvents.filter((e) => e.type === "text_delta").map((e) => e.text), ["模拟 Open", "Code：测试"]);

  await configureCustom("cli", [fixture, "cli-claude"]);
  const claudeEvents = [];
  const claudeDetailed = await customAgent.runDetailed("测试输入", { onEvent: (event) => claudeEvents.push(event) });
  assert.equal(claudeDetailed.streamed, false, "Claude CLI 当前只支持最终 JSON，不应伪造增量");
  assert.equal(claudeDetailed.content, "模拟 Claude：测试输入");

  console.log("PASS local-agent v1.3.0: streaming deltas / max_tokens truncation / usage metadata / ACP connection reuse / CLI capabilities");
  console.log("PASS local-agent: stdin/{prompt}/{model}/large-prompt/ACP/model-select/timeout/cancel/errors/output-parsing/discover/configure(auto,dsh,opencode,antigravity,custom)/legacy-config");
  } finally {
    for (const key of Object.keys(originalEnv)) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    delete process.env.MOCK_BEHAVIOR;
    delete process.env.MOCK_LOG;
  }
}

test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
