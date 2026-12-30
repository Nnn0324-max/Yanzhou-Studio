"use strict";

const { spawn } = require("node:child_process");
const { mkdir, readFile, rename, stat, writeFile } = require("node:fs/promises");
const { createInterface } = require("node:readline");
const { join } = require("node:path");
const presets = require("./local-agent-presets.cjs");

const DEFAULT_TIMEOUT_MS = 300_000;
const PROBE_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2_000_000;
/** Windows CreateProcess 命令行上限 32767 个 UTF-16 单元；为 argv 其他部分留余量。 */
const MAX_PROMPT_ARG_CHARS = 20_000;
/** cmd.exe 命令行上限约 8191 个字符。 */
const MAX_CMD_PROMPT_ARG_CHARS = 7_000;
const PROBE_PROMPT = "只回复 OK";
const CANCEL_MESSAGE = "已取消本机 Agent 调用。";

async function fileExists(path) {
  if (!path) return false;
  return stat(path)
    .then((info) => info.isFile())
    .catch(() => false);
}

function stripAnsi(value) {
  return String(value)
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, "");
}

function tryJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function errorDetailOf(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    if (typeof value.message === "string" && value.message) return value.message;
    if (value.data && typeof value.data.message === "string" && value.data.message) return value.data.message;
    if (typeof value.code === "string" && value.code) return value.code;
    try {
      return JSON.stringify(value).slice(0, 500);
    } catch {
      return "";
    }
  }
  return String(value);
}

/** 从单个 JSON 对象（整段输出）提取最终文本或抛出业务错误。 */
function extractFromObject(object) {
  const type = typeof object.type === "string" ? object.type : "";
  if (type === "error" || (type === "result" && object.is_error === true)) {
    throw new Error(
      `本机 Agent 返回错误：${errorDetailOf(object.message || object.result || object.error || object.subtype) || "未知错误"}`,
    );
  }
  if (object.error && typeof object.error === "object" && object.is_error !== false) {
    const status = typeof object.status === "string" ? object.status : "";
    if (!status || status.toUpperCase() !== "SUCCESS") {
      throw new Error(`本机 Agent 返回错误：${errorDetailOf(object.error) || "未知错误"}`);
    }
  } else if (typeof object.error === "string" && object.error) {
    const status = typeof object.status === "string" ? object.status : "";
    if (!status || status.toUpperCase() !== "SUCCESS") {
      throw new Error(`本机 Agent 返回错误：${object.error}`);
    }
  }
  if (typeof object.response === "string") return object.response;
  if (typeof object.result === "string") return object.result;
  if (typeof object.text === "string" && (type === "final" || type === "text" || type === "message" || type === "")) {
    return object.text;
  }
  if (typeof object.final === "string") return object.final;
  if (typeof object.content === "string" && (type === "" || type === "message" || type === "assistant")) {
    return object.content;
  }
  return undefined;
}

/**
 * 解析命令行内核的标准输出。支持：
 *  - 纯文本（直接返回）
 *  - 单个 JSON 对象：Antigravity {status,response}、Claude {type:"result",result,is_error}、Gemini {response,error}
 *  - NDJSON：DSH headless {type:"final",text,reason}、Codex {type:"item.completed",item:{type:"agent_message",text}}、
 *    OpenCode {type:"text",part:{type:"text",text}}
 */
function extractCliText(raw) {
  const cleaned = stripAnsi(String(raw).replace(/^\uFEFF/, "")).replace(/\r\n/g, "\n").trim();
  if (!cleaned) return "";

  const whole = tryJson(cleaned);
  if (whole.ok && whole.value && typeof whole.value === "object" && !Array.isArray(whole.value)) {
    const text = extractFromObject(whole.value);
    if (text !== undefined) return text;
  }

  let parsedJsonLines = 0;
  let finalText;
  let streamResult;
  let errorMessage;
  const plainLines = [];
  const genericTexts = [];
  const codexMessages = [];

  for (const line of cleaned.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = tryJson(trimmed);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
      plainLines.push(line);
      continue;
    }
    parsedJsonLines += 1;
    const event = parsed.value;
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "final") {
      if (typeof event.text === "string") finalText = event.text;
      const reason = event.reason;
      if (reason && typeof reason === "object" && reason.kind && reason.kind !== "completed" && reason.kind !== "end_turn") {
        errorMessage = `本机 Agent 运行失败：${errorDetailOf(reason.error) || reason.kind}`;
      }
      continue;
    }
    if (type === "error") {
      errorMessage = `本机 Agent 返回错误：${errorDetailOf(event.message || event.error || event) || "未知错误"}`;
      continue;
    }
    if (type === "turn.failed") {
      errorMessage = `本机 Agent 运行失败：${errorDetailOf(event.error || event.message) || "未知错误"}`;
      continue;
    }
    if (type === "item.completed" && event.item && typeof event.item === "object") {
      const item = event.item;
      if (item.type === "agent_message" && typeof item.text === "string") {
        codexMessages.push({ text: item.text, phase: typeof item.phase === "string" ? item.phase : "" });
      } else if (item.type === "error" && typeof item.message === "string") {
        errorMessage = `本机 Agent 返回错误：${item.message}`;
      }
      continue;
    }
    if (type === "result") {
      if (typeof event.result === "string") streamResult = event.result;
      else if (typeof event.response === "string") streamResult = event.response;
      if (event.is_error === true) {
        errorMessage = `本机 Agent 返回错误：${errorDetailOf(event.result || event.error || event.subtype) || "未知错误"}`;
      }
      continue;
    }
    if (type === "text") {
      if (event.part && typeof event.part === "object" && event.part.type === "text" && typeof event.part.text === "string") {
        genericTexts.push(event.part.text);
      } else if (typeof event.text === "string") {
        genericTexts.push(event.text);
      }
      continue;
    }
    if (typeof event.response === "string") {
      const status = typeof event.status === "string" ? event.status.toUpperCase() : "";
      if (event.error && status !== "SUCCESS") {
        errorMessage = `本机 Agent 返回错误：${errorDetailOf(event.error) || "未知错误"}`;
      } else {
        streamResult = event.response;
      }
      continue;
    }
    if (typeof event.result === "string") {
      streamResult = event.result;
    }
  }

  if (errorMessage) throw new Error(errorMessage);
  if (finalText !== undefined) return finalText;
  if (streamResult !== undefined) return streamResult;
  if (codexMessages.length > 0) {
    const finals = codexMessages.filter((message) => message.phase === "final_answer");
    return (finals.length > 0 ? finals[finals.length - 1] : codexMessages[codexMessages.length - 1]).text;
  }
  if (genericTexts.length > 0) return genericTexts.join("");
  if (plainLines.length > 0) return plainLines.join("\n").trim();
  if (parsedJsonLines > 0) return "";
  return cleaned;
}

function stderrDetail(stderr, limit = 600) {
  const text = stripAnsi(String(stderr || "")).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > limit ? `…${text.slice(-limit)}` : text;
}

/** .cmd/.bat 需要通过 cmd.exe 运行；其余直接 spawn（shell:false）。 */
function buildSpawn(command, argv) {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
    const quote = (token) => `"${String(token).replaceAll('"', '""')}"`;
    const inner = [command, ...argv].map(quote).join(" ");
    return {
      file: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", quote(inner)],
      windowsVerbatimArguments: true,
    };
  }
  return { file: command, args: argv, windowsVerbatimArguments: false };
}

function terminate(child) {
  if (!child) return;
  if (child.exitCode !== null || child.killed) {
    try {
      child.kill();
    } catch {
      /* 已退出。 */
    }
    return;
  }
  if (process.platform === "win32" && child.pid) {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.on("error", () => {});
      killer.unref?.();
    } catch {
      /* 退回到 child.kill()。 */
    }
  }
  try {
    child.kill();
  } catch {
    /* 已退出。 */
  }
}

function flattenModelChoices(option) {
  const choices = [];
  const rawOptions = Array.isArray(option.options) ? option.options : [];
  for (const entry of rawOptions) {
    if (!entry || typeof entry !== "object") continue;
    if (Array.isArray(entry.options)) {
      const group = typeof entry.group === "string" ? entry.group : typeof entry.name === "string" ? entry.name : "";
      for (const sub of entry.options) {
        if (sub && typeof sub === "object" && typeof sub.value === "string") {
          choices.push({ value: sub.value, name: typeof sub.name === "string" ? sub.name : sub.value, group });
        }
      }
    } else if (typeof entry.value === "string") {
      choices.push({ value: entry.value, name: typeof entry.name === "string" ? entry.name : entry.value, group: "" });
    }
  }
  return choices;
}

function modelChoiceLabel(choice) {
  if (choice.value.startsWith("[")) {
    const parsed = tryJson(choice.value);
    if (
      parsed.ok &&
      Array.isArray(parsed.value) &&
      parsed.value.length >= 2 &&
      typeof parsed.value[0] === "string" &&
      typeof parsed.value[1] === "string"
    ) {
      return `${parsed.value[0]}/${parsed.value[1]}`;
    }
  }
  if (choice.group && !choice.value.startsWith(`${choice.group}/`)) return `${choice.group}/${choice.value}`;
  return choice.value;
}

function findModelChoice(choices, wanted) {
  const target = wanted.trim();
  const lower = target.toLowerCase();
  const direct = choices.find(
    (choice) =>
      choice.value === target ||
      choice.value.toLowerCase() === lower ||
      choice.name.toLowerCase() === lower ||
      modelChoiceLabel(choice).toLowerCase() === lower,
  );
  if (direct) return direct;
  const parsedWanted = presets.parseProviderModel(target);
  if (!parsedWanted) return null;
  for (const choice of choices) {
    const label = modelChoiceLabel(choice);
    const info = presets.parseProviderModel(choice.value) || presets.parseProviderModel(label);
    if (!info) continue;
    if (parsedWanted.provider) {
      if (info.provider === parsedWanted.provider && info.model === parsedWanted.model) return choice;
    } else if (info.model === parsedWanted.model) {
      return choice;
    }
  }
  return null;
}

function createLocalAgent(dataHome, chooseProgram, confirm, stop) {
  const settings = join(dataHome, "local-agent.json");
  const workArea = join(dataHome, "Agent工作区");
  const childSet = stop && typeof stop.add === "function" ? stop : new Set();
  const choose = typeof chooseProgram === "function" ? chooseProgram : async () => null;
  const notifyConfirm = typeof confirm === "function" ? confirm : async () => true;

  const current = () =>
    readFile(settings, "utf8")
      .then((text) => JSON.parse(text))
      .catch(() => null);

  async function configure(input) {
    const options = input && typeof input === "object" ? input : {};
    // options.activate 由 Studio 服务端处理，这里忽略（以及任何未知字段）。
    let preset =
      typeof options.preset === "string" && options.preset.trim()
        ? options.preset.trim().toLowerCase()
        : "custom";

    if (preset === "auto") {
      const kernels = await presets.discoverKernels(process.env);
      const best = kernels.find((kernel) => kernel.id !== "custom" && kernel.available);
      if (!best) {
        throw new Error(
          "未发现可用的本机 Agent 内核。请安装并登录 DSH、OpenCode、Codex、Antigravity、Claude Code 或 Gemini CLI，或选择自定义程序。",
        );
      }
      preset = best.id;
    }
    if (preset !== "custom" && !presets.PRIORITY.includes(preset)) {
      throw new Error(`未知的本机 Agent 预设“${preset}”。`);
    }

    const model = presets.normalizeModel(options.model);
    let config;
    await mkdir(dataHome, { recursive: true });

    if (preset === "custom") {
      const mode = options.mode;
      if (mode !== "cli" && mode !== "acp") throw new Error("请选择命令行或 ACP。");
      let command = typeof options.command === "string" && options.command.trim() ? options.command.trim() : null;
      if (!command) command = await choose();
      if (!command) return { configured: false };
      if (!/\.exe$/i.test(command)) throw new Error("请选择本地 Agent 的 EXE 程序。");
      if (!(await fileExists(command))) throw new Error(`找不到本机 Agent 程序：${command}`);
      let argv = options.args;
      if (
        !Array.isArray(argv) ||
        argv.length > 30 ||
        argv.some((arg) => typeof arg !== "string" || arg.length > 500 || arg.includes("\0"))
      ) {
        throw new Error("参数应为 JSON 字符串数组，每一项对应一个命令行参数。");
      }
      argv = [...argv];
      if (!(await notifyConfirm(command, argv))) return { configured: false };
      config = { command, argv, mode, preset: "custom", label: presets.LABELS.custom, model };
    } else {
      if (options.args !== undefined) {
        if (!Array.isArray(options.args)) {
          throw new Error("参数应为 JSON 字符串数组，每一项对应一个命令行参数。");
        }
        if (options.args.length > 0) {
          throw new Error("内置预设的参数由程序自动生成，不接受自定义 args；如需自定义请选择 custom 预设。");
        }
      }
      const built = await presets.buildPresetConfig(preset, {
        mode: options.mode,
        model,
        command: typeof options.command === "string" && options.command.trim() ? options.command.trim() : undefined,
        dataHome,
        env: process.env,
      });
      for (const file of built.files) await writeFile(file.path, file.content, "utf8");
      config = built.config;
    }

    const temporary = `${settings}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, JSON.stringify(config, null, 2), "utf8");
    await rename(temporary, settings);
    return {
      configured: true,
      mode: config.mode,
      preset: config.preset,
      label: config.label,
      command: config.command,
      model: config.model || "",
    };
  }

  async function status() {
    const config = await current();
    if (!config || typeof config.command !== "string" || !config.command) {
      return {
        configured: false,
        mode: undefined,
        preset: undefined,
        label: "未配置",
        command: undefined,
        model: "",
        available: false,
      };
    }
    const label =
      typeof config.label === "string" && config.label
        ? config.label
        : presets.LABELS[config.preset] || config.preset || presets.LABELS.custom;
    return {
      configured: true,
      mode: config.mode,
      preset: config.preset,
      label,
      command: config.command,
      model: typeof config.model === "string" ? config.model : "",
      available: await fileExists(config.command),
    };
  }

  async function run(prompt, runOptions) {
    const options = runOptions && typeof runOptions === "object" ? runOptions : {};
    if (typeof prompt !== "string") throw new Error("提示词应为文本。");
    if (!prompt.trim()) throw new Error("提示词为空。");
    const config = await current();
    if (!config || typeof config.command !== "string" || !config.command) {
      throw new Error("请先配置本机 Agent 内核。");
    }
    const signal =
      options.signal && typeof options.signal.addEventListener === "function" ? options.signal : null;
    if (signal && signal.aborted) throw new Error(CANCEL_MESSAGE);
    const timeoutMs =
      Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? Math.max(500, Math.floor(options.timeoutMs))
        : DEFAULT_TIMEOUT_MS;
    const maxOutputBytes =
      Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0
        ? Math.max(1024, Math.floor(options.maxOutputBytes))
        : DEFAULT_MAX_OUTPUT_BYTES;
    if (!(await fileExists(config.command))) {
      throw new Error(`找不到本机 Agent 程序：${config.command}。请在模型设置中重新选择内核。`);
    }
    await mkdir(workArea, { recursive: true });

    let mode = config.mode === "acp" ? "acp" : "cli";
    let argv = Array.isArray(config.argv) ? config.argv.filter((arg) => typeof arg === "string") : [];
    let extraEnv = config.env && typeof config.env === "object" ? { ...config.env } : {};
    const hasPromptPlaceholder = argv.some((arg) => arg.includes("{prompt}"));
    const commandIsShim = /\.(cmd|bat)$/i.test(config.command);
    const argLimit = commandIsShim ? MAX_CMD_PROMPT_ARG_CHARS : MAX_PROMPT_ARG_CHARS;

    // 提示词只能通过命令行参数传入的内核（如 Antigravity --print=），超长时自动切到 ACP。
    if (mode === "cli" && hasPromptPlaceholder && prompt.length > argLimit) {
      const canFallback = presets.PRIORITY.includes(config.preset) && presets.MODES[config.preset]?.includes("acp");
      if (!canFallback) {
        throw new Error(
          `提示词过长（${prompt.length} 字符），当前内核只支持通过命令行参数传入提示词。请改用 ACP 模式或选择支持 stdin 的内核。`,
        );
      }
      const built = await presets.buildPresetConfig(config.preset, {
        mode: "acp",
        model: config.model,
        dataHome,
        env: process.env,
      });
      await mkdir(dataHome, { recursive: true });
      for (const file of built.files) await writeFile(file.path, file.content, "utf8");
      mode = "acp";
      argv = built.config.argv;
      extraEnv = { ...extraEnv, ...(built.config.env || {}) };
    }

    if (typeof config.model === "string" && config.model) {
      argv = argv.map((arg) => arg.replaceAll("{model}", config.model));
    }

    let promptInArg = false;
    if (mode === "cli") {
      argv = argv.map((arg) => {
        if (arg.includes("{prompt}")) {
          promptInArg = true;
          return arg.replaceAll("{prompt}", prompt);
        }
        return arg;
      });
    }

    const spawnSpec = buildSpawn(config.command, argv);
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: workArea,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...extraEnv },
      windowsVerbatimArguments: Boolean(spawnSpec.windowsVerbatimArguments),
    });

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      let volume = 0;
      let stdout = "";
      let stderr = "";
      let acpText = "";
      let acpSessionId = null;
      let nextId = 0;
      const pending = new Map();

      const onAbort = () => finish(new Error(CANCEL_MESSAGE));
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(
        () =>
          finish(
            new Error(
              `本机 Agent 超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）。检查登录、权限或额度后再试。`,
            ),
          ),
        timeoutMs,
      );

      function finish(error, value) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
        childSet.delete(child);
        for (const call of pending.values()) {
          try {
            call.rejectCall(new Error("本机 Agent 调用已结束。"));
          } catch {
            /* 忽略。 */
          }
        }
        pending.clear();
        terminate(child);
        if (error) reject(error);
        else resolve(value);
      }

      function send(message) {
        if (done || !child.stdin.writable) return;
        try {
          child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
        } catch {
          /* 管道已关闭，由 close/error 处理。 */
        }
      }

      function request(method, params) {
        const id = ++nextId;
        return new Promise((resolveCall, rejectCall) => {
          pending.set(id, { resolveCall, rejectCall });
          send({ id, method, params });
        });
      }

      childSet.add(child);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");

      child.stdout.on("data", (chunk) => {
        volume += Buffer.byteLength(chunk, "utf8");
        if (volume > maxOutputBytes) {
          finish(new Error("本机 Agent 输出过大。"));
          return;
        }
        if (mode === "cli") stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-8000);
      });
      child.stdin.on("error", (error) => {
        if (error && error.code === "EPIPE") return;
        finish(error instanceof Error ? error : new Error(String(error)));
      });
      child.once("error", (error) => {
        finish(
          new Error(
            `无法启动本机 Agent（${config.label || config.preset || "自定义程序"}）：${error.code || error.message}`,
          ),
        );
      });
      child.once("close", (code, closeSignal) => {
        if (done) return;
        if (mode === "cli") {
          if (code !== 0) {
            const detail = stderrDetail(stderr);
            finish(
              new Error(
                `本机 Agent 已退出（${code ?? closeSignal ?? "中止"}）。${detail ? ` ${detail}` : "请检查登录状态和命令参数。"}`,
              ),
            );
            return;
          }
          let text;
          try {
            text = extractCliText(stdout);
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          if (!text || !text.trim()) {
            finish(new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。"));
            return;
          }
          finish(null, text.trim());
          return;
        }
        const detail = stderrDetail(stderr);
        finish(
          new Error(
            `本机 Agent 已退出（${code ?? closeSignal ?? "中止"}）。${detail ? ` ${detail}` : "请检查登录状态和命令参数。"}`,
          ),
        );
      });

      if (mode === "cli") {
        try {
          if (promptInArg) child.stdin.end();
          else child.stdin.end(prompt);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
        return;
      }

      // ── ACP（JSON-RPC over stdio） ───────────────────────────────────────────
      async function applyAcpModel(session, model) {
        const wanted = typeof model === "string" ? model.trim() : "";
        if (!wanted || wanted === "auto") return;
        const configOptions = Array.isArray(session.configOptions) ? session.configOptions : [];
        const modelOption = configOptions.find((option) => option && option.id === "model");
        if (!modelOption) {
          throw new Error(`本机 Agent 的 ACP 会话未提供模型选择，无法选择“${wanted}”。`);
        }
        const choices = flattenModelChoices(modelOption);
        const match = findModelChoice(choices, wanted);
        if (!match) {
          const available = choices.map((choice) => modelChoiceLabel(choice)).join("、") || "（无）";
          throw new Error(`本机 Agent 不支持模型“${wanted}”。可用模型：${available}`);
        }
        if (match.value === modelOption.currentValue) return;
        await request("session/set_config_option", {
          sessionId: acpSessionId,
          configId: "model",
          value: match.value,
        });
      }

      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const parsed = tryJson(trimmed);
        if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
        const message = parsed.value;

        if (message.method === "session/update") {
          if (acpSessionId && message.params?.sessionId && message.params.sessionId !== acpSessionId) return;
          const update = message.params?.update;
          if (
            update?.sessionUpdate === "agent_message_chunk" &&
            update.content?.type === "text" &&
            typeof update.content.text === "string"
          ) {
            acpText += update.content.text;
          }
          return;
        }
        if (message.method && message.id != null) {
          if (message.method === "session/request_permission") {
            send({ id: message.id, result: { outcome: { outcome: "cancelled" } } });
          } else {
            send({ id: message.id, error: { code: -32601, message: "Unsupported client method" } });
          }
          return;
        }
        if (message.id != null && pending.has(message.id)) {
          const call = pending.get(message.id);
          pending.delete(message.id);
          if (message.error) {
            const detail = message.error.message || "未知错误";
            const stderrHint = stderrDetail(stderr, 300);
            call.rejectCall(
              new Error(
                `ACP 请求失败（${message.error.code ?? "?"}）：${detail}${stderrHint ? `（${stderrHint}）` : ""}`,
              ),
            );
          } else {
            call.resolveCall(message.result);
          }
        }
      });

      void (async () => {
        await request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "yanzhou-studio", version: "1.2.0" },
        });
        const session = await request("session/new", { cwd: workArea, mcpServers: [] });
        if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
          throw new Error("本机 Agent 未返回 ACP 会话 ID。");
        }
        acpSessionId = session.sessionId;
        await applyAcpModel(session, config.model);
        const result = await request("session/prompt", {
          sessionId: acpSessionId,
          prompt: [{ type: "text", text: prompt }],
        });
        const stopReason = result?.stopReason;
        if (stopReason === "cancelled") throw new Error("本机 Agent 已取消。");
        if (stopReason && stopReason !== "end_turn" && !(stopReason === "max_tokens" && acpText.trim())) {
          throw new Error(`本机 Agent 提前结束（${stopReason}）。`);
        }
        if (!acpText.trim()) {
          throw new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。");
        }
        finish(null, acpText.trim());
      })().catch((error) => finish(error instanceof Error ? error : new Error(String(error))));
    });
  }

  async function test(input) {
    try {
      const options = input && typeof input === "object" ? input : {};
      if (options.preset && String(options.preset).toLowerCase() !== "custom") {
        const result = await configure({
          preset: options.preset,
          mode: options.mode,
          model: options.model,
          command: options.command,
          args: options.args,
        });
        if (!result?.configured) return { ok: false, error: "未选择可用的本机 Agent 内核。" };
      }
      const config = await current();
      if (!config) return { ok: false, error: "请先配置本机 Agent 内核。" };
      const timeoutMs =
        Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
          ? Math.max(1000, Math.floor(options.timeoutMs))
          : PROBE_TIMEOUT_MS;
      const prompt = typeof options.prompt === "string" && options.prompt.trim() ? options.prompt : PROBE_PROMPT;
      const started = Date.now();
      const text = await run(prompt, { timeoutMs, signal: options.signal });
      return {
        ok: true,
        text: text.slice(0, 500),
        ms: Date.now() - started,
        preset: config.preset,
        label: config.label,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function discover() {
    return { kernels: await presets.discoverKernels(process.env) };
  }

  return { discover, configure, status, run, test, probe: test };
}

module.exports = { createLocalAgent, extractCliText };
