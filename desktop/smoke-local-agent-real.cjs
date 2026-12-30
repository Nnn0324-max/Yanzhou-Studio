"use strict";

/**
 * 本机 Agent 内核真实调用对照脚本（v1.3.1）。
 * 会真实调用已登录内核并消耗少量额度，请控制提示词长度与轮次。
 *
 * 用法：
 *   node desktop/smoke-local-agent-real.cjs [--large] [--probe-only] [--reuse] [--out=report.json] [preset...]
 *   preset 可选：dsh opencode codex antigravity（默认遍历全部可用内核）
 *   支持指定模式：codex:app-server codex:cli dsh:acp opencode:acp antigravity:acp
 *
 * 修复 v1.3.0 缺陷：
 *  - 任一目标内核或 --large 失败即返回非 0 退出码（不再用 anyOk 掩盖部分失败）；
 *  - 校验回复必须包含唯一动态校验词（不把空回复/错误提示当通过）；
 *  - 记录完整计时分解（spawnMs/initMs/sessionNewMs/submitMs/firstEventMs/firstTextMs/durationMs）、
 *    真实 usage、stopReason、truncated、reasoning、quota（脱敏）、streamed；
 *  - 退出前调用 dispose() 释放连接池并清理临时目录。
 */

const { randomUUID } = require("node:crypto");
const { mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { createLocalAgent } = require("./local-agent.cjs");

const rawArgs = process.argv.slice(2);
const flags = {};
const specs = [];
for (const arg of rawArgs) {
  if (arg.startsWith("--")) {
    const eq = arg.indexOf("=");
    if (eq > 0) flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    else flags[arg.slice(2)] = true;
  } else {
    specs.push(arg);
  }
}

const KNOWN_FLAGS = new Set(["large", "probe-only", "reuse", "dir", "out", "keep-temp", "effort", "model"]);
for (const k of Object.keys(flags)) {
  if (!KNOWN_FLAGS.has(k)) throw new Error(`未知参数 --${k}`);
}

const defaultTargets = ["dsh", "opencode", "codex", "antigravity"];
const targets = (specs.length > 0 ? specs : defaultTargets).map((spec) => {
  const [preset, mode] = spec.split(":");
  return { preset, mode: mode || undefined };
});

function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function summarizeTiming(timing) {
  if (!timing) return null;
  const startedAt = timing.startedAt;
  return {
    spawnMs: timing.spawnMs ?? null,
    initMs: timing.initMs ?? null,
    sessionNewMs: timing.sessionNewMs ?? null,
    submitMs: timing.submitMs ?? null,
    firstEventMs: timing.firstEventAt != null && startedAt != null ? timing.firstEventAt - startedAt : null,
    firstTextMs: timing.firstTextAt != null && startedAt != null ? timing.firstTextAt - startedAt : null,
    durationMs: timing.durationMs ?? null,
  };
}

function makeChallenge(prefix) {
  const code = randomUUID().slice(0, 6).toUpperCase();
  const expected = `${prefix}-${code}`;
  const prompt = `请把字符串 "${prefix}" 和 "${code}" 用一个英文连字符拼接后仅输出拼接结果，不要输出其他任何字符。`;
  return { code, expected, prompt };
}

async function main() {
  const base = typeof flags.dir === "string" ? resolve(flags.dir) : tmpdir();
  await mkdir(base, { recursive: true });
  const temp = await mkdtemp(join(base, "yanzhou-agent-real-"));
  const report = { startedAt: new Date().toISOString(), flags, discovered: [], results: [], summary: { pass: 0, fail: 0, skipped: 0 } };

  const probeAgent = createLocalAgent(
    join(temp, "_discover"),
    async () => { throw new Error("已知预设不应弹出文件选择框。"); },
    async () => { throw new Error("已知预设不应弹出确认框。"); },
    new Set(),
  );

  try {
    const discovered = await probeAgent.discover();
    report.discovered = discovered.kernels.map((k) => ({
      id: k.id,
      available: k.available,
      modes: k.modes,
      recommendedMode: k.recommendedMode,
      command: k.command || null,
      capabilities: k.capabilities || null,
    }));
    print({ step: "discover", kernels: report.discovered });

    for (const target of targets) {
      const kInfo = report.discovered.find((k) => k.id === target.preset);
      const entry = { preset: target.preset, mode: target.mode || kInfo?.recommendedMode || null, status: "NOT VERIFIED", checks: [] };
      if (!kInfo || !kInfo.available) {
        entry.status = "SKIPPED";
        entry.reason = "本机未安装或未检测到该内核";
        report.results.push(entry);
        report.summary.skipped += 1;
        print({ step: "skip", preset: target.preset, reason: entry.reason });
        continue;
      }

      const stop = new Set();
      const agent = createLocalAgent(
        join(temp, `${target.preset}-${entry.mode || "default"}`),
        async () => { throw new Error("已知预设不应弹出文件选择框。"); },
        async () => { throw new Error("已知预设不应弹出确认框。"); },
        stop,
      );

      try {
        const cfg = await agent.configure({
          preset: target.preset,
          mode: target.mode,
          model: typeof flags.model === "string" ? flags.model : undefined,
        });
        entry.mode = cfg.mode;
        entry.command = cfg.command;
        entry.model = cfg.model || "auto";

        if (typeof agent.probeCapabilities === "function") {
          const capT0 = Date.now();
          const probed = await agent.probeCapabilities({ preset: target.preset, mode: cfg.mode, model: cfg.model || undefined });
          entry.probeCapabilities = { ok: probed?.ok !== false, ms: Date.now() - capT0, ...probed };
          print({ step: "probe-capabilities", preset: target.preset, mode: cfg.mode, ms: Date.now() - capT0, ok: probed?.ok !== false, model: probed?.model || null, quotaSupported: Boolean(probed?.quota?.supported), planType: probed?.quota?.planType || null, used5h: probed?.quota?.primary?.usedPercent ?? null, used7d: probed?.quota?.secondary?.usedPercent ?? null, reasoningOptions: probed?.reasoningEffort?.options || probed?.reasoningOptions || [] });
        }

        if (flags["probe-only"]) {
          entry.status = entry.probeCapabilities?.ok !== false ? "PASS" : "FAIL";
          report.results.push(entry);
          if (entry.status === "PASS") report.summary.pass += 1; else report.summary.fail += 1;
          continue;
        }

        // 第 1 次（冷启动）
        const c1 = makeChallenge("YZ1");
        const events1 = [];
        const res1 = await agent.runDetailed(c1.prompt, {
          timeoutMs: 90_000,
          reasoningEffort: typeof flags.effort === "string" ? flags.effort : undefined,
          onEvent: (e) => events1.push(e),
        });
        const ok1 = res1.content.includes(c1.expected) && !res1.truncated;
        const check1 = {
          name: "cold-call",
          status: ok1 ? "PASS" : "FAIL",
          expected: c1.expected,
          outputHead: res1.content.slice(0, 120),
          streamed: Boolean(res1.streamed),
          deltaCount: events1.filter((e) => e.type === "text_delta").length,
          stopReason: res1.stopReason,
          truncated: Boolean(res1.truncated),
          usage: res1.usage || null,
          contextWindow: res1.contextWindow ?? null,
          reasoning: res1.reasoning || null,
          quota: res1.quota || null,
          kernelSessionId: res1.kernelSessionId || null,
          timing: summarizeTiming(res1.timing),
        };
        entry.checks.push(check1);
        print({ step: "cold-call", preset: target.preset, mode: cfg.mode, ...check1 });

        // 第 2 次（复用连接）
        if (flags.reuse) {
          const c2 = makeChallenge("YZ2");
          const events2 = [];
          const poolBefore = agent.getPoolSize?.() ?? 0;
          const res2 = await agent.runDetailed(c2.prompt, {
            timeoutMs: 90_000,
            reasoningEffort: typeof flags.effort === "string" ? flags.effort : undefined,
            onEvent: (e) => events2.push(e),
          });
          const ok2 = res2.content.includes(c2.expected) && !res2.truncated;
          const check2 = {
            name: "warm-reuse-call",
            status: ok2 ? "PASS" : "FAIL",
            poolBefore,
            expected: c2.expected,
            outputHead: res2.content.slice(0, 120),
            streamed: Boolean(res2.streamed),
            deltaCount: events2.filter((e) => e.type === "text_delta").length,
            usage: res2.usage || null,
            reasoning: res2.reasoning || null,
            timing: summarizeTiming(res2.timing),
          };
          entry.checks.push(check2);
          print({ step: "warm-reuse-call", preset: target.preset, mode: cfg.mode, ...check2 });
        }

        // 大提示词（>30KB）
        if (flags.large) {
          const cl = makeChallenge("YZL");
          const prompt = `下面是一段填充文字，请忽略。\n${"风".repeat(30_000)}\n${cl.prompt}`;
          const resL = await agent.runDetailed(prompt, { timeoutMs: 120_000 });
          const okL = resL.content.includes(cl.expected) && !resL.truncated;
          const checkL = {
            name: "large-prompt-30k",
            status: okL ? "PASS" : "FAIL",
            promptChars: prompt.length,
            expected: cl.expected,
            outputHead: resL.content.slice(0, 120),
            timing: summarizeTiming(resL.timing),
          };
          entry.checks.push(checkL);
          print({ step: "large-prompt-30k", preset: target.preset, mode: cfg.mode, ...checkL });
        }

        entry.status = entry.checks.every((c) => c.status === "PASS") ? "PASS" : "FAIL";
        if (entry.status === "PASS") report.summary.pass += 1; else report.summary.fail += 1;
      } catch (error) {
        entry.status = "FAIL";
        entry.error = error instanceof Error ? error.message : String(error);
        report.summary.fail += 1;
        print({ step: "fail", preset: target.preset, mode: entry.mode, error: entry.error });
      } finally {
        agent.dispose?.();
        for (const child of stop) { try { child.kill(); } catch { /* ignore */ } }
        report.results.push(entry);
      }
    }

    report.finishedAt = new Date().toISOString();
    if (typeof flags.out === "string") {
      const outPath = resolve(flags.out);
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, JSON.stringify(report, null, 2), "utf8");
      print({ step: "saved", outPath });
    }
    print({ step: "done", summary: report.summary });
    process.exitCode = report.summary.fail > 0 ? 1 : 0;
  } finally {
    probeAgent.dispose?.();
    if (!flags["keep-temp"]) await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
