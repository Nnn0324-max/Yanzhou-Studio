const { spawn } = require("node:child_process");
const { mkdir, readFile, rename, stat, writeFile } = require("node:fs/promises");
const { createInterface } = require("node:readline");
const { join } = require("node:path");

function createLocalAgent(dataHome, chooseProgram, confirm, stop) {
  const settings = join(dataHome, "local-agent.json");
  const workArea = join(dataHome, "Agent工作区");
  const current = () => readFile(settings, "utf8").then(JSON.parse).catch(() => null);

  async function configure({ mode, preset, args, model }) {
    if (mode !== "cli" && mode !== "acp") throw new Error("请选择命令行或 ACP。");
    let command;
    if (preset === "antigravity") {
      const installed = join(process.env.LOCALAPPDATA || "", "agy", "bin", "agy.exe");
      command = await stat(installed).then(() => installed).catch(() => null);
    }
    if (preset === "codex") {
      if (mode !== "cli") throw new Error("Codex 预设使用官方 exec 命令。");
      const installed = join(process.env.LOCALAPPDATA || "", "Programs", "OpenAI", "Codex", "bin", "codex.exe");
      command = await stat(installed).then(() => installed).catch(() => null);
    }
    if (!command) command = await chooseProgram();
    if (!command) return { configured: false };
    if (!/\.exe$/i.test(command)) throw new Error("请选择本地 Agent 的 EXE 程序。");
    const selectedModel = typeof model === "string" ? model.trim() : "";
    if (selectedModel && !/^[\w./:-]{1,100}$/.test(selectedModel)) throw new Error("模型名称无效。");
    const modelOption = selectedModel ? ["--model", selectedModel] : [];
    let argv = args;
    if (preset === "antigravity") argv = mode === "acp" ? ["acp", "--sandbox", "--disable-telemetry"] : ["--sandbox", "--mode", "plan", "--no-server", ...modelOption, "--print", "{prompt}"];
    if (preset === "codex") argv = ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--no-subagents", "--color", "never", ...modelOption, "-"];
    if (!Array.isArray(argv) || argv.length > 30 || argv.some((arg) => typeof arg !== "string" || arg.length > 500 || arg.includes("\0"))) {
      throw new Error("参数应为 JSON 字符串数组，每一项对应一个命令行参数。");
    }
    if (!await confirm(command, argv)) return { configured: false };
    const temporary = `${settings}.tmp`;
    await writeFile(temporary, JSON.stringify({ command, argv, mode, preset }), "utf8");
    await rename(temporary, settings);
    return { configured: true, mode, preset };
  }

  async function run(prompt) {
    const config = await current();
    if (!config) throw new Error("请先配置本机 Agent 内核。");
    await mkdir(workArea, { recursive: true });
    const toArg = config.mode === "cli" && config.argv.includes("{prompt}");
    const child = spawn(config.command, config.argv.map((arg) => toArg && arg === "{prompt}" ? prompt : arg), {
      cwd: workArea, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    stop.add(child);

    return new Promise((resolve, reject) => {
      let stdout = "";
      let volume = 0;
      let done = false;
      let nextId = 0;
      const pending = new Map();
      const timeout = setTimeout(() => finish(new Error("本机 Agent 超时。检查登录、权限或额度后再试。")), 300_000);

      function finish(error) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        if (!child.killed) child.kill();
        if (error) reject(error);
        else if (!stdout.trim()) reject(new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。"));
        else resolve(stdout.trim());
      }

      function send(message) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      }

      function request(method, params) {
        const id = ++nextId;
        return new Promise((resolveCall, rejectCall) => {
          pending.set(id, { resolveCall, rejectCall });
          send({ id, method, params });
        });
      }

      child.stdout.on("data", (chunk) => {
        volume += chunk.length;
        if (volume > 2_000_000) finish(new Error("本机 Agent 输出过大。"));
      });
      child.stdin.on("error", (error) => finish(error));
      child.stderr.resume();
      child.once("error", (error) => finish(error));
      child.once("close", (code) => {
        stop.delete(child);
        if (config.mode === "cli" && code === 0) finish();
        else finish(new Error(`本机 Agent 已退出（${code ?? "中止"}）。请检查登录状态和命令参数。`));
      });

      if (config.mode === "cli") {
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => { stdout += chunk; });
        child.stdin.end(toArg ? undefined : prompt);
        return;
      }

      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.method === "session/update") {
          const update = message.params?.update;
          if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") stdout += update.content.text;
        } else if (message.method && message.id != null) {
          if (message.method === "session/request_permission") send({ id: message.id, result: { outcome: { outcome: "cancelled" } } });
          else send({ id: message.id, error: { code: -32601, message: "Unsupported client method" } });
        } else if (message.id != null && pending.has(message.id)) {
          const call = pending.get(message.id);
          pending.delete(message.id);
          if (message.error) call.rejectCall(new Error(`ACP 请求失败（${message.error.code}）。请检查本机 Agent。`));
          else call.resolveCall(message.result);
        }
      });

      void (async () => {
        await request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "yanzhou-studio", version: "1.0.0" } });
        const session = await request("session/new", { cwd: workArea, mcpServers: [] });
        const result = await request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: prompt }] });
        if (result.stopReason !== "end_turn") throw new Error(`本机 Agent 提前结束（${result.stopReason}）。`);
        finish();
      })().catch(finish);
    });
  }

  return { configure, run, status: async () => {
    const config = await current();
    return { configured: Boolean(config), mode: config?.mode, preset: config?.preset };
  } };
}

module.exports = { createLocalAgent };
