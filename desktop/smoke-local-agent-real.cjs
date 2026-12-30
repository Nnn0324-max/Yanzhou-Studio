"use strict";

/**
 * 本机 Agent 内核真实调用探测（会使用本机已登录内核的账号/额度）。
 * 运行：node desktop/smoke-local-agent-real.cjs [--large] [preset...]
 * 依赖：本机已安装并登录 DSH / OpenCode / Codex / Antigravity。
 * 每次运行使用独立临时 dataHome，不修改用户已保存的 local-agent.json。
 */

const { mkdtemp, readFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createLocalAgent } = require("./local-agent.cjs");

const args = process.argv.slice(2);
const large = args.includes("--large");
const dirArg = args.find((arg) => arg.startsWith("--dir="));
const presets = args.filter((arg) => !arg.startsWith("--"));
const targets = presets.length > 0 ? presets : ["dsh", "opencode", "codex", "antigravity"];

function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function main() {
  const base = dirArg ? dirArg.slice("--dir=".length) : tmpdir();
  const temp = await mkdtemp(join(base, "yanzhou-agent-real-"));
  print({ step: "temp", dataHomeRoot: temp, large });

  const probeAgent = createLocalAgent(
    join(temp, "_discover"),
    async () => {
      throw new Error("已知预设不应弹出文件选择对话框。");
    },
    async () => {
      throw new Error("已知预设不应弹出确认对话框。");
    },
    new Set(),
  );
  const discovered = await probeAgent.discover();
  print({
    step: "discover",
    kernels: discovered.kernels.map((kernel) => ({
      id: kernel.id,
      available: kernel.available,
      command: kernel.command,
      modes: kernel.modes,
      recommendedMode: kernel.recommendedMode,
      recommended: Boolean(kernel.recommended),
      note: kernel.note,
    })),
  });

  let anyOk = false;
  for (const preset of targets) {
    const stop = new Set();
    const agent = createLocalAgent(
      join(temp, preset),
      async () => {
        throw new Error("已知预设不应弹出文件选择对话框。");
      },
      async () => {
        throw new Error("已知预设不应弹出确认对话框。");
      },
      stop,
    );
    const startedConfigure = Date.now();
    try {
      const configured = await agent.configure({ preset });
      const saved = JSON.parse(await readFile(join(temp, preset, "local-agent.json"), "utf8"));
      print({
        step: "configure",
        preset,
        ms: Date.now() - startedConfigure,
        configured: configured.configured,
        mode: configured.mode,
        command: configured.command,
        model: configured.model || "",
        argv: saved.argv,
        env: saved.env || null,
      });
    } catch (error) {
      print({ step: "configure", preset, ms: Date.now() - startedConfigure, ok: false, error: error.message });
      continue;
    }
    const status = await agent.status();
    print({
      step: "status",
      preset,
      configured: status.configured,
      available: status.available,
      mode: status.mode,
      label: status.label,
      command: status.command,
      model: status.model,
    });
    const probe = await agent.test();
    print({ step: "test", preset, ok: probe.ok, ms: probe.ms, text: probe.text, error: probe.error });
    if (probe.ok) anyOk = true;
    if (probe.ok && large) {
      const filler = "风".repeat(30_000);
      const prompt = `下面是一段用于验证长提示词传输的填充文字，请忽略它。\n${filler}\n请只回复 OK。`;
      const started = Date.now();
      try {
        const text = await agent.run(prompt);
        print({
          step: "run-large",
          preset,
          promptChars: prompt.length,
          ms: Date.now() - started,
          ok: true,
          textLength: text.length,
          textHead: text.slice(0, 80),
          textTail: text.slice(-80),
        });
      } catch (error) {
        print({ step: "run-large", preset, promptChars: prompt.length, ms: Date.now() - started, ok: false, error: error.message });
      }
    }
    if (stop.size > 0) {
      for (const child of stop) child.kill();
    }
  }
  print({ step: "done", anyOk, temp });
  process.exitCode = anyOk ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
