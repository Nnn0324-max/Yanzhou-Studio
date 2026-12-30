"use strict";

/**
 * 验收框架负向验证测试（v1.3.1）。
 * 验证测试判定器与底层适配器能够准确识别全部 10 类故障模式，绝不产生假通过。
 * 运行：node desktop/negative-acceptance-test.cjs
 */

const assert = require("node:assert/strict");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { evaluateChatOutcome, evaluatePreviewGrowth } = require("./acceptance-v131.cjs");
const { createLocalAgent } = require("./local-agent.cjs");

const FAULT_KERNEL_SOURCE = String.raw`
"use strict";
const { createInterface } = require("node:readline");
const mode = process.argv[2] || "";
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");

if (mode === "no-return") {
  setTimeout(() => {}, 10000);
} else if (mode === "empty-cli") {
  process.exit(0);
} else if (mode === "crash-cli") {
  process.stderr.write("fatal kernel crash\n");
  process.exit(139);
} else if (mode === "bad-format") {
  process.stdout.write("{broken json protocol\n");
  process.stdout.write("{\"type\":\"error\",\"message\":\"protocol_corrupt\"}\n");
} else if (mode === "acp-truncated") {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: "fault", version: "1" } } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s1", configOptions: [] } });
    if (m.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "半截正文" } } } });
      send({ id: m.id, result: { stopReason: "max_tokens" } });
    }
  });
} else if (mode === "acp-sse-drop") {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: "fault", version: "1" } } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s1", configOptions: [] } });
    if (m.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "断流前" } } } });
      setTimeout(() => process.exit(4), 60);
    }
  });
}
`;

async function main() {
  const dir = await mkdtemp(join(tmpdir(), "yz-neg-test-"));
  const faultPath = join(dir, "fault-kernel.cjs");
  await writeFile(faultPath, FAULT_KERNEL_SOURCE, "utf8");
  const agent = createLocalAgent(dir, async () => process.execPath, async () => true, new Set());
  const passed = [];
  const check = (name, fn) => Promise.resolve().then(fn).then(() => { passed.push(name); console.log(`PASS NEGATIVE: ${name}`); });

  try {
    // 1. 判定器层：绝不假通过
    const base = {
      submitted: true,
      timedOut: false,
      cancelled: false,
      hasError: false,
      phase: "completed",
      requestMatched: true,
      assistantMessageReceived: true,
      truncated: false,
      assistantText: "VERIFIED-ABC123",
      forbiddenUserText: "请反转 ABC123",
      expectedToken: "VERIFIED-ABC123",
    };
    await check("判定器接受合法最终回复", () => assert.equal(evaluateChatOutcome(base).ok, true));
    await check("1. 模型不返回（超时）→ FAIL", () => assert.equal(evaluateChatOutcome({ ...base, timedOut: true, phase: "waiting_model" }).ok, false));
    await check("2. 返回空字符串 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, assistantText: "   " }).ok, false));
    await check("3. 返回错误状态 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, hasError: true, phase: "error" }).ok, false));
    await check("4. 仍处于 generating → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, phase: "generating" }).ok, false));
    await check("5. 用户原话回声误匹配 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, assistantText: base.forbiddenUserText }).ok, false));
    await check("6. 阶段文字误匹配 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, expectedToken: undefined, assistantText: "正在生成" }).ok, false));
    await check("7. 模型输出被截断 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, truncated: true }).ok, false));
    await check("8. 用户主动取消 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, cancelled: true, phase: "cancelled" }).ok, false));
    await check("9. 请求 ID 未关联 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, requestMatched: false }).ok, false));
    await check("10. 缺助手消息节点 → FAIL", () => assert.equal(evaluateChatOutcome({ ...base, assistantMessageReceived: false }).ok, false));
    await check("11. 单次终态输出不得标为流式增长", () => {
      const g = evaluatePreviewGrowth([0, 0, 120]);
      assert.equal(g.incremental, false);
      assert.equal(evaluatePreviewGrowth([0, 35, 80, 120]).incremental, true);
    });

    // 2. 真实适配器层：故障内核必须被准确拒绝/标注
    await agent.configure({ preset: "custom", mode: "cli", command: process.execPath, args: [faultPath, "no-return"] });
    await check("适配器识别模型不返回超时", async () => {
      await assert.rejects(() => agent.runDetailed("hi", { timeoutMs: 500 }), /超时/);
    });

    await agent.configure({ preset: "custom", mode: "cli", command: process.execPath, args: [faultPath, "empty-cli"] });
    await check("适配器识别空字符串返回", async () => {
      await assert.rejects(() => agent.runDetailed("hi"), /未返回正文/);
    });

    await agent.configure({ preset: "custom", mode: "cli", command: process.execPath, args: [faultPath, "crash-cli"] });
    await check("适配器识别进程崩溃退出", async () => {
      await assert.rejects(() => agent.runDetailed("hi"), /已退出|crash/);
    });

    await agent.configure({ preset: "custom", mode: "cli", command: process.execPath, args: [faultPath, "bad-format"] });
    await check("适配器识别畸形格式/错误事件", async () => {
      await assert.rejects(() => agent.runDetailed("hi"), /protocol_corrupt|返回错误/);
    });

    await agent.configure({ preset: "custom", mode: "cli", command: process.execPath, args: [faultPath, "no-return"] });
    await check("适配器响应用户主动取消", async () => {
      const ac = new AbortController();
      const p = agent.runDetailed("hi", { signal: ac.signal, timeoutMs: 5000 });
      setTimeout(() => ac.abort(), 120);
      await assert.rejects(() => p, /取消/);
    });

    await agent.configure({ preset: "custom", mode: "acp", command: process.execPath, args: [faultPath, "acp-truncated"] });
    await check("适配器保留截断正文并标记 truncated=true", async () => {
      const r = await agent.runDetailed("hi");
      assert.equal(r.truncated, true);
      assert.equal(r.stopReason, "max_tokens");
      assert.equal(r.content, "半截正文");
      assert.equal(evaluateChatOutcome({ ...base, truncated: r.truncated, assistantText: r.content, expectedToken: undefined }).ok, false);
    });

    await agent.configure({ preset: "custom", mode: "acp", command: process.execPath, args: [faultPath, "acp-sse-drop"] });
    await check("适配器识别流式输出中途进程中断", async () => {
      await assert.rejects(() => agent.runDetailed("hi"), /已退出|关闭/);
    });

    console.log(`\nALL ${passed.length} NEGATIVE TESTS PASSED`);
  } finally {
    agent.dispose?.();
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error("NEGATIVE TEST FAILED:", err);
  process.exitCode = 1;
});
