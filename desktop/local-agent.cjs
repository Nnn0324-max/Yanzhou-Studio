"use strict";

const { spawn } = require("node:child_process");
const { mkdir, readFile, rename, stat, writeFile } = require("node:fs/promises");
const { createInterface } = require("node:readline");
const { join } = require("node:path");
const presets = require("./local-agent-presets.cjs");

const DEFAULT_TIMEOUT_MS = 300_000;
const PROBE_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2_000_000;
const MAX_LINE_CHARS = 1_000_000;
const MAX_OUTPUT_CHARS = 4_000_000;
/** Windows CreateProcess 命令行上限 32767 个 UTF-16 单元；为 argv 其他部分留余量。 */
const MAX_PROMPT_ARG_CHARS = 20_000;
/** cmd.exe 命令行上限约 8191 个字符。 */
const MAX_CMD_PROMPT_ARG_CHARS = 7_000;
const PROBE_PROMPT = "只回复 OK";
const CANCEL_MESSAGE = "已取消本机 Agent 调用。";
const ACP_IDLE_TTL_MS = 120_000;
const ACP_MAX_IDLE = 2;
const ACP_CANCEL_GRACE_MS = 1_500;
const CLIENT_INFO = { name: "yanzhou-studio", version: "1.3.0" };
const TRUNCATION_REASONS = new Set(["max_tokens", "max_output_tokens", "length", "output_limit", "token_limit", "max_length"]);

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

function normalizeStopReason(value) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const reason = value.trim();
  const lower = reason.toLowerCase();
  if (lower === "end_turn" || lower === "completed" || lower === "complete" || lower === "stop" || lower === "success") return "end_turn";
  if (TRUNCATION_REASONS.has(lower)) return "max_tokens";
  if (lower === "cancelled" || lower === "canceled") return "cancelled";
  return reason;
}

function normalizeUsage(value) {
  if (!value || typeof value !== "object") return undefined;
  const pickNumber = (...candidates) => {
    for (const candidate of candidates) {
      if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) return Math.round(candidate);
    }
    return undefined;
  };
  const promptTokens = pickNumber(value.input_tokens, value.inputTokens, value.prompt_tokens, value.promptTokens, value.input);
  const completionTokens = pickNumber(value.output_tokens, value.outputTokens, value.completion_tokens, value.completionTokens, value.output);
  const totalTokens = pickNumber(value.total_tokens, value.totalTokens, value.total)
    ?? (promptTokens !== undefined || completionTokens !== undefined ? (promptTokens ?? 0) + (completionTokens ?? 0) : undefined);
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) return undefined;
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    source: "kernel",
  };
}

function normalizeCost(value, currency = "USD") {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return { amount: value, currency };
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

function metadataFromWholeObject(object) {
  const meta = {};
  const sessionId = object.session_id ?? object.sessionId ?? object.conversation_id;
  if (typeof sessionId === "string" && sessionId) meta.kernelSessionId = sessionId;
  const usage = normalizeUsage(object.usage);
  if (usage) meta.usage = usage;
  const cost = normalizeCost(object.total_cost_usd);
  if (cost) meta.cost = cost;
  const stopReason = normalizeStopReason(object.stop_reason ?? object.stopReason ?? object.finish_reason ?? object.subtype);
  if (stopReason) {
    meta.stopReason = stopReason;
    if (stopReason === "max_tokens") meta.truncated = true;
  }
  if (object.is_error === true) meta.stopReason = "error";
  return meta;
}

/**
 * 解析命令行内核的标准输出，保留结束原因、用量、内核会话 ID 等元数据。
 * 支持纯文本、单个 JSON 对象、NDJSON（DSH / Codex / OpenCode）。
 */
function extractCliResult(raw) {
  const cleaned = stripAnsi(String(raw).replace(/^\uFEFF/, "")).replace(/\r\n/g, "\n").trim();
  if (!cleaned) {
    return { content: "", stopReason: "end_turn", truncated: false, sawJson: false };
  }

  const whole = tryJson(cleaned);
  if (whole.ok && whole.value && typeof whole.value === "object" && !Array.isArray(whole.value)) {
    const text = extractFromObject(whole.value);
    if (text !== undefined) {
      return { content: text, sawJson: true, ...metadataFromWholeObject(whole.value) };
    }
  }

  let parsedJsonLines = 0;
  let finalText;
  let streamResult;
  let errorMessage;
  let truncated = false;
  let stopReason;
  let usage;
  let cost;
  let kernelSessionId;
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

    if (typeof event.session_id === "string" && event.session_id) kernelSessionId = event.session_id;
    if (typeof event.thread_id === "string" && event.thread_id) kernelSessionId = event.thread_id;
    if (typeof event.sessionId === "string" && event.sessionId) kernelSessionId = event.sessionId;

    if (type === "thread.started") {
      if (typeof event.thread_id === "string") kernelSessionId = event.thread_id;
      continue;
    }
    if (type === "turn.completed") {
      const turnUsage = normalizeUsage(event.usage);
      if (turnUsage) usage = turnUsage;
      if (typeof event.total_cost_usd === "number") cost = normalizeCost(event.total_cost_usd);
      continue;
    }
    if (type === "step_finish") {
      const part = event.part && typeof event.part === "object" ? event.part : event;
      const stepUsage = normalizeUsage(part.tokens ?? part.usage);
      if (stepUsage) usage = stepUsage;
      const stepCost = normalizeCost(part.cost);
      if (stepCost) cost = stepCost;
      if (typeof part.reason === "string" && normalizeStopReason(part.reason) === "max_tokens") {
        stopReason = "max_tokens";
        truncated = true;
      }
      continue;
    }
    if (type === "final") {
      if (typeof event.text === "string") finalText = event.text;
      if (typeof event.sessionId === "string") kernelSessionId = event.sessionId;
      const reason = event.reason;
      const kind = reason && typeof reason === "object" ? (reason.kind ?? reason.type) : reason;
      const normalizedKind = normalizeStopReason(kind);
      if (normalizedKind === "max_tokens") {
        // 达到输出上限时保留已生成正文并标记截断，不再把整段内容当失败丢弃。
        stopReason = "max_tokens";
        truncated = true;
      } else if (reason && typeof reason === "object" && kind && normalizedKind !== "end_turn") {
        errorMessage = `本机 Agent 运行失败：${errorDetailOf(reason.error) || kind}`;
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
      const resultUsage = normalizeUsage(event.usage);
      if (resultUsage) usage = resultUsage;
      if (typeof event.total_cost_usd === "number") cost = normalizeCost(event.total_cost_usd);
      if (typeof event.session_id === "string") kernelSessionId = event.session_id;
      if (event.is_error === true) {
        errorMessage = `本机 Agent 返回错误：${errorDetailOf(event.result || event.error || event.subtype) || "未知错误"}`;
      }
      if (typeof event.subtype === "string") {
        const normalizedSubtype = normalizeStopReason(event.subtype);
        if (normalizedSubtype === "max_tokens") {
          stopReason = "max_tokens";
          truncated = true;
        }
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
      if (typeof event.conversation_id === "string") kernelSessionId = event.conversation_id;
      continue;
    }
    if (typeof event.result === "string") {
      streamResult = event.result;
    }
  }

  if (errorMessage) throw new Error(errorMessage);
  const base = {
    sawJson: parsedJsonLines > 0 || whole.ok,
    ...(stopReason ? { stopReason } : {}),
    ...(stopReason ? {} : { stopReason: "end_turn" }),
    truncated: Boolean(truncated),
    ...(usage ? { usage } : {}),
    ...(cost ? { cost } : {}),
    ...(kernelSessionId ? { kernelSessionId } : {}),
  };
  if (finalText !== undefined) return { content: finalText, ...base };
  if (streamResult !== undefined) return { content: streamResult, ...base };
  if (codexMessages.length > 0) {
    const finals = codexMessages.filter((message) => message.phase === "final_answer");
    return { content: (finals.length > 0 ? finals[finals.length - 1] : codexMessages[codexMessages.length - 1]).text, ...base };
  }
  if (genericTexts.length > 0) return { content: genericTexts.join(""), ...base };
  if (plainLines.length > 0) return { content: plainLines.join("\n").trim(), ...base };
  if (parsedJsonLines > 0) return { content: "", ...base };
  return { content: cleaned, ...base };
}

/** 兼容旧接口：只返回最终正文。 */
function extractCliText(raw) {
  return extractCliResult(raw).content.trim();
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

function safeEmit(onEvent, event) {
  if (typeof onEvent !== "function") return;
  try {
    onEvent(event);
  } catch {
    /* 界面回调异常不能中断内核进程或导致重复收尾。 */
  }
}

function clampText(text) {
  const value = String(text);
  return value.length > MAX_OUTPUT_CHARS ? value.slice(0, MAX_OUTPUT_CHARS) : value;
}

/**
 * 长连接的 ACP 连接对象：进程与 initialize 结果跨调用复用；
 * 每次 run 仍创建独立 session，避免内核记忆与工作台重发的上下文叠加。
 */
function createAcpConnection({ config, cwd, extraEnv, onGone }) {
  const spawnSpec = buildSpawn(config.command, config.argv);
  const child = spawn(spawnSpec.file, spawnSpec.args, {
    cwd,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
    windowsVerbatimArguments: Boolean(spawnSpec.windowsVerbatimArguments),
  });
  let alive = true;
  let stderr = "";
  let nextId = 0;
  let initialized = null;
  let active = null;
  const pending = new Map();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

  function send(message) {
    if (!alive || !child.stdin.writable) return false;
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function failAll(error) {
    for (const call of pending.values()) {
      try {
        call.rejectCall(error);
      } catch {
        /* 忽略。 */
      }
    }
    pending.clear();
    if (active?.onGone) {
      try {
        active.onGone(error);
      } catch {
        /* 忽略。 */
      }
    }
  }

  function dispose(error) {
    if (!alive) return;
    alive = false;
    failAll(error || new Error("本机 Agent 连接已关闭。"));
    try {
      lines.close();
    } catch {
      /* 忽略。 */
    }
    terminate(child);
    onGone?.(connection);
  }

  function request(method, params, timeoutMs) {
    if (!alive) return Promise.reject(new Error("本机 Agent 连接已关闭。"));
    const id = ++nextId;
    return new Promise((resolveCall, rejectCall) => {
      let timer = null;
      const settle = (fn) => {
        if (timer) clearTimeout(timer);
        pending.delete(id);
        fn();
      };
      pending.set(id, {
        resolveCall: (value) => settle(() => resolveCall(value)),
        rejectCall: (error) => settle(() => rejectCall(error)),
      });
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (pending.has(id)) {
            try {
              pending.get(id).rejectCall(new Error(`ACP 请求超时（${method}）。`));
            } catch {
              /* 忽略。 */
            }
          }
        }, timeoutMs);
      }
      send({ id, method, params });
    });
  }

  function notify(method, params) {
    send({ method, params });
  }

  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parsed = tryJson(trimmed);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const message = parsed.value;

    if (message.method === "session/update") {
      const updateSessionId = message.params?.sessionId;
      if (active?.sessionId && updateSessionId && updateSessionId !== active.sessionId) return;
      const update = message.params?.update;
      if (update) {
        try {
          active?.onUpdate?.(update);
        } catch {
          /* 忽略监听器异常。 */
        }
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

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-8000);
  });
  child.stdin.on("error", (error) => {
    if (error && error.code === "EPIPE") return;
  });
  child.once("error", (error) => {
    dispose(new Error(`无法启动本机 Agent（${config.label || config.preset || "自定义程序"}）：${error.code || error.message}`));
  });
  child.once("close", (code, closeSignal) => {
    if (!alive) return;
    alive = false;
    const detail = stderrDetail(stderr);
    failAll(new Error(
      `本机 Agent 已退出（${code ?? closeSignal ?? "中止"}）。${detail ? ` ${detail}` : "请检查登录状态和命令参数。"}`,
    ));
    onGone?.(connection);
  });

  const connection = {
    get alive() {
      return alive;
    },
    get pid() {
      return child.pid;
    },
    initialize() {
      if (!initialized) {
        initialized = request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: CLIENT_INFO,
        }, 30_000).catch((error) => {
          initialized = null;
          throw error;
        });
      }
      return initialized;
    },
    request,
    notify,
    setActive(next) {
      active = next;
    },
    dispose,
    stderrTail: () => stderrDetail(stderr),
  };
  return connection;
}

function createLocalAgent(dataHome, chooseProgram, confirm, stop) {
  const settings = join(dataHome, "local-agent.json");
  const workArea = join(dataHome, "Agent工作区");
  const childSet = stop && typeof stop.add === "function" ? stop : new Set();
  const choose = typeof chooseProgram === "function" ? chooseProgram : async () => null;
  const notifyConfirm = typeof confirm === "function" ? confirm : async () => true;
  /** key → [{ connection, timer }] 空闲 ACP 连接池。 */
  const acpPool = new Map();
  let configVersion = 0;

  function disposePool() {
    for (const entries of acpPool.values()) {
      for (const entry of entries) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.connection.dispose();
      }
    }
    acpPool.clear();
  }

  function poolKey(config, extraEnv) {
    return JSON.stringify([config.command, config.argv, extraEnv || {}, config.preset || ""]);
  }

  function acquireIdleConnection(key) {
    const entries = acpPool.get(key);
    if (!entries || entries.length === 0) return null;
    const entry = entries.pop();
    if (!entries.length) acpPool.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    if (!entry.connection.alive) return acquireIdleConnection(key);
    return entry.connection;
  }

  function releaseConnection(key, connection) {
    if (!connection.alive) return;
    const entries = acpPool.get(key) ?? [];
    if (entries.length >= ACP_MAX_IDLE) {
      connection.dispose();
      return;
    }
    const entry = { connection, timer: null };
    entry.timer = setTimeout(() => {
      removeEntry(key, entry);
      connection.dispose();
    }, ACP_IDLE_TTL_MS);
    entry.timer.unref?.();
    entries.push(entry);
    acpPool.set(key, entries);
  }

  function removeEntry(key, entry) {
    const entries = acpPool.get(key);
    if (!entries) return;
    const index = entries.indexOf(entry);
    if (index >= 0) entries.splice(index, 1);
    if (entries.length === 0) acpPool.delete(key);
  }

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
    // 配置/模型改变后旧连接不再可信：释放所有空闲 ACP 连接。
    configVersion += 1;
    disposePool();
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

  async function runDetailed(prompt, runOptions) {
    const startedAt = Date.now();
    const options = runOptions && typeof runOptions === "object" ? runOptions : {};
    if (typeof prompt !== "string") throw new Error("提示词应为文本。");
    if (!prompt.trim()) throw new Error("提示词为空。");
    const onEvent = typeof options.onEvent === "function" ? options.onEvent : null;
    const emit = (event) => safeEmit(onEvent, event);
    const reasoningEffort = typeof options.reasoningEffort === "string" ? options.reasoningEffort.trim().toLowerCase() : "";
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

    const effectiveConfig = { ...config, argv, mode };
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
    const runConfig = { ...effectiveConfig, argv };

    if (mode === "acp") {
      return runAcpDetailed({ config: runConfig, prompt, options, signal, timeoutMs, maxOutputBytes, emit, reasoningEffort, startedAt, workArea, extraEnv, poolKey: poolKey(runConfig, extraEnv), acquireIdleConnection, releaseConnection });
    }
    return runCliDetailed({ config: runConfig, prompt, options, signal, timeoutMs, maxOutputBytes, emit, startedAt, workArea, extraEnv, promptInArg, childSet });
  }

  async function runCliDetailed(ctx) {
    const { config, prompt, signal, timeoutMs, maxOutputBytes, emit, startedAt, workArea, extraEnv, promptInArg, childSet } = ctx;
    const spawnSpec = buildSpawn(config.command, config.argv);
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: workArea,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...extraEnv },
      windowsVerbatimArguments: Boolean(spawnSpec.windowsVerbatimArguments),
    });
    emit({ type: "phase", phase: "initializing_kernel", label: "内核进程已启动" });

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      let volume = 0;
      let stdout = "";
      let stderr = "";
      let lineBuffer = "";
      let streamedText = false;
      let firstEventAt = null;
      let firstTextAt = null;
      const preset = config.preset;

      const onAbort = () => finish(new Error(CANCEL_MESSAGE));
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(
        () => finish(new Error(`本机 Agent 超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）。检查登录、权限或额度后再试。`)),
        timeoutMs,
      );

      function finish(error, value) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
        childSet.delete(child);
        terminate(child);
        if (error) reject(error);
        else resolve(value);
      }

      // 流式行解析：只对已确认是“追加分片”的协议发 text_delta（OpenCode CLI）。
      // 其他内核只发阶段事件，正文在进程结束时一次性给出，避免中间文本与最终结果重复。
      function handleStdoutLine(line) {
        const trimmed = line.trim();
        if (!trimmed) return;
        const parsed = tryJson(trimmed);
        if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) return;
        const event = parsed.value;
        if (event.type === "step_start") {
          emit({ type: "phase", phase: "waiting_model", label: "等待模型" });
          return;
        }
        if (event.type === "text" && event.part && typeof event.part === "object" && event.part.type === "text" && typeof event.part.text === "string" && preset !== "dsh") {
          if (firstTextAt === null) firstTextAt = Date.now();
          if (firstEventAt === null) firstEventAt = Date.now();
          streamedText = true;
          emit({ type: "text_delta", text: event.part.text });
          return;
        }
        if (event.type === "item.completed" && event.item && event.item.type === "agent_message" && typeof event.item.text === "string") {
          if (firstEventAt === null) firstEventAt = Date.now();
          emit({ type: "phase", phase: "generating", label: preset === "codex" ? "Codex 输出消息（消息级）" : "正在生成" });
          return;
        }
        if (event.type === "final" || event.type === "result" || typeof event.response === "string") {
          if (firstEventAt === null) firstEventAt = Date.now();
          emit({ type: "phase", phase: "generating", label: "正在生成" });
        }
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
        stdout = clampText(stdout + chunk);
        lineBuffer += chunk;
        if (lineBuffer.length > MAX_LINE_CHARS) {
          lineBuffer = "";
          return;
        }
        let newline = lineBuffer.indexOf("\n");
        while (newline >= 0) {
          const line = lineBuffer.slice(0, newline).replace(/\r$/, "");
          lineBuffer = lineBuffer.slice(newline + 1);
          try {
            handleStdoutLine(line);
          } catch {
            /* 单行解析失败不影响最终整段解析。 */
          }
          newline = lineBuffer.indexOf("\n");
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-8000);
      });
      child.stdin.on("error", (error) => {
        if (error && error.code === "EPIPE") return;
        finish(error instanceof Error ? error : new Error(String(error)));
      });
      child.once("error", (error) => {
        finish(new Error(`无法启动本机 Agent（${config.label || config.preset || "自定义程序"}）：${error.code || error.message}`));
      });
      child.once("close", (code, closeSignal) => {
        if (done) return;
        if (lineBuffer.trim()) {
          try {
            handleStdoutLine(lineBuffer);
          } catch {
            /* 忽略。 */
          }
        }
        if (code !== 0) {
          const detail = stderrDetail(stderr);
          finish(new Error(`本机 Agent 已退出（${code ?? closeSignal ?? "中止"}）。${detail ? ` ${detail}` : "请检查登录状态和命令参数。"}`));
          return;
        }
        let result;
        try {
          result = extractCliResult(stdout);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (!result.content || !result.content.trim()) {
          finish(new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。"));
          return;
        }
        const completedAt = Date.now();
        emit({ type: "phase", phase: "completed", label: "内核输出完成" });
        finish(null, {
          ...result,
          content: result.content.trim(),
          stopReason: result.stopReason || "end_turn",
          truncated: Boolean(result.truncated || result.stopReason === "max_tokens"),
          streamed: streamedText,
          kernel: preset || "custom",
          model: config.model || "",
          timing: {
            startedAt,
            firstEventAt: firstEventAt ?? completedAt,
            firstTextAt: firstTextAt ?? completedAt,
            completedAt,
            durationMs: completedAt - startedAt,
          },
        });
      });

      emit({ type: "phase", phase: "waiting_model", label: "等待模型" });
      try {
        if (promptInArg) child.stdin.end();
        else child.stdin.end(prompt);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async function runAcpDetailed(ctx) {
    const { config, prompt, signal, timeoutMs, maxOutputBytes, emit, reasoningEffort, startedAt, workArea, extraEnv, poolKey: key, acquireIdleConnection, releaseConnection } = ctx;
    const pooled = acquireIdleConnection(key);
    const createdNew = pooled === null;
    const connection = pooled ?? createAcpConnection({
      config,
      cwd: workArea,
      extraEnv,
      onGone: (conn) => {
        const entries = acpPool.get(key);
        if (entries) {
          const index = entries.findIndex((entry) => entry.connection === conn);
          if (index >= 0) {
            if (entries[index].timer) clearTimeout(entries[index].timer);
            entries.splice(index, 1);
            if (!entries.length) acpPool.delete(key);
          }
        }
      },
    });
    emit({ type: "phase", phase: "initializing_kernel", label: createdNew ? "正在启动内核进程" : "复用已预热内核连接" });

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      let volume = 0;
      let acpText = "";
      let acpSessionId = null;
      let stopReason;
      let truncated = false;
      let sawDelta = false;
      let firstEventAt = null;
      let firstTextAt = null;
      let promptInFlight = false;
      let promptSettled = false;

      const useConnection = (target) => {
        if (target) {
          target.setActive({
            sessionId: acpSessionId,
            onUpdate: handleUpdate,
            onGone: (error) => finish(error instanceof Error ? error : new Error(String(error)), true),
          });
        }
      };

      const onAbort = () => {
        if (acpSessionId) {
          try {
            connection.notify("session/cancel", { sessionId: acpSessionId });
          } catch {
            /* 忽略。 */
          }
        }
        // 给内核一个短暂的礼貌取消窗口；未返回则销毁连接（下次自动重建）。
        const grace = setTimeout(() => finish(new Error(CANCEL_MESSAGE), true), ACP_CANCEL_GRACE_MS);
        grace.unref?.();
        pendingCancelGrace = grace;
      };
      let pendingCancelGrace = null;

      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      const armTimer = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(
          () => finish(new Error(`本机 Agent 超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）。检查登录、权限或额度后再试。`), true),
          timeoutMs,
        );
      };
      armTimer();

      function handleUpdate(update) {
        armTimer();
        if (firstEventAt === null) firstEventAt = Date.now();
        const kind = update?.sessionUpdate;
        if (kind === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
          acpText += update.content.text;
          if (acpText.length > MAX_OUTPUT_CHARS) {
            finish(new Error("本机 Agent 输出过大。"), true);
            return;
          }
          if (firstTextAt === null) firstTextAt = Date.now();
          sawDelta = true;
          if (volume > maxOutputBytes) {
            finish(new Error("本机 Agent 输出过大。"), true);
            return;
          }
          volume += Buffer.byteLength(update.content.text, "utf8");
          emit({ type: "text_delta", text: update.content.text });
          return;
        }
        if (kind === "agent_thought_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
          emit({ type: "thinking_delta", text: update.content.text });
          return;
        }
        if (kind === "tool_call" || kind === "tool_call_update") {
          const toolCall = update.toolCall ?? update;
          emit({
            type: "tool",
            id: typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : undefined,
            name: typeof toolCall.title === "string" ? toolCall.title : typeof toolCall.kind === "string" ? toolCall.kind : "tool",
            status: typeof toolCall.status === "string" ? toolCall.status : kind === "tool_call" ? "pending" : "in_progress",
          });
          return;
        }
        if (kind === "plan" || kind === "current_mode_update" || kind === "available_commands_update") {
          emit({ type: "phase", phase: "generating", label: "内核正在执行" });
        }
      }

      function finish(error, disposeConnection = false, output = null) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (pendingCancelGrace) clearTimeout(pendingCancelGrace);
        if (signal) signal.removeEventListener("abort", onAbort);
        try {
          connection.setActive(null);
        } catch {
          /* 忽略。 */
        }
        if (disposeConnection) connection.dispose();
        else if (!error) releaseConnection(key, connection);
        else connection.dispose();
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve(output ?? {
          content: acpText.trim(),
          stopReason: stopReason || "end_turn",
          truncated,
          streamed: sawDelta,
          kernel: config.preset || "custom",
          model: config.model || "",
          ...(reasoningInfo ? { reasoning: reasoningInfo } : {}),
          timing: {
            startedAt,
            firstEventAt: firstEventAt ?? Date.now(),
            firstTextAt: firstTextAt ?? Date.now(),
            completedAt: Date.now(),
            durationMs: Date.now() - startedAt,
          },
        });
      }

      let reasoningInfo = null;

      async function applyConfigOption(session, configId, wanted, matcher) {
        const configOptions = Array.isArray(session.configOptions) ? session.configOptions : [];
        const option = configOptions.find((item) => item && (item.id === configId || matcher?.(item)));
        if (!option) return { supported: false };
        const choices = flattenModelChoices(option);
        const values = choices.map((choice) => choice.value);
        if (configId === "model") {
          const match = findModelChoice(choices, wanted);
          if (!match) {
            const available = choices.map((choice) => modelChoiceLabel(choice)).join("、") || "（无）";
            throw new Error(`本机 Agent 不支持模型“${wanted}”。可用模型：${available}`);
          }
          if (match.value !== option.currentValue) {
            await connection.request("session/set_config_option", { sessionId: acpSessionId, configId: option.id, value: match.value });
          }
          return { supported: true, applied: match.value, options: values };
        }
        // 思考强度：只有会话真实声明该选项并且值在可选列表中才发送，绝不猜测参数。
        const target = choices.find((choice) =>
          choice.value.toLowerCase() === wanted
          || choice.name.toLowerCase() === wanted
          || modelChoiceLabel(choice).toLowerCase() === wanted);
        if (!target) return { supported: true, applied: undefined, options: values, error: "unsupported_value" };
        if (target.value !== option.currentValue) {
          await connection.request("session/set_config_option", { sessionId: acpSessionId, configId: option.id, value: target.value });
        }
        return { supported: true, applied: target.value, options: values };
      }

      (async () => {
        try {
          await connection.initialize();
          emit({ type: "phase", phase: "session_ready", label: "协议就绪，创建会话" });
          const session = await connection.request("session/new", { cwd: workArea, mcpServers: [] });
          if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
            throw new Error("本机 Agent 未返回 ACP 会话 ID。");
          }
          acpSessionId = session.sessionId;
          useConnection(connection);
          if (typeof config.model === "string" && config.model.trim() && config.model !== "auto") {
            await applyConfigOption(session, "model", config.model.trim());
          }
          if (reasoningEffort && reasoningEffort !== "auto" && reasoningEffort !== "default") {
            reasoningInfo = {
              requested: reasoningEffort,
              ...(await applyConfigOption(session, "reasoning_effort", reasoningEffort, (item) =>
                typeof item.id === "string" && /reason|effort|thought/i.test(item.id))),
            };
          }
          if (signal?.aborted) throw new Error(CANCEL_MESSAGE);
          emit({ type: "phase", phase: "waiting_model", label: "请求已发送，等待模型" });
          promptInFlight = true;
          const result = await connection.request("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: prompt }],
          });
          promptInFlight = false;
          promptSettled = true;
          const rawStop = result?.stopReason;
          stopReason = normalizeStopReason(rawStop) || "end_turn";
          if (stopReason === "cancelled") throw new Error("本机 Agent 已取消。");
          if (stopReason === "max_tokens") {
            truncated = true;
          } else if (rawStop && stopReason !== "end_turn") {
            throw new Error(`本机 Agent 提前结束（${rawStop}）。`);
          }
          if (!acpText.trim()) {
            throw new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。");
          }
          const usage = normalizeUsage(result?.usage);
          const output = {
            content: acpText.trim(),
            stopReason,
            truncated,
            ...(usage ? { usage } : {}),
            kernelSessionId: acpSessionId,
            startedAt,
          };
          emit({ type: "phase", phase: "completed", label: "内核输出完成" });
          finish(null, false, {
            ...output,
            streamed: sawDelta,
            ...(reasoningInfo ? { reasoning: reasoningInfo } : {}),
            timing: {
              startedAt,
              firstEventAt: firstEventAt ?? Date.now(),
              firstTextAt: firstTextAt ?? Date.now(),
              completedAt: Date.now(),
              durationMs: Date.now() - startedAt,
            },
          });
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)), true);
        }
      })();
    });
  }

  function run(prompt, runOptions) {
    return runDetailed(prompt, runOptions).then((result) => result.content);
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
      const result = await runDetailed(prompt, { timeoutMs, signal: options.signal });
      return {
        ok: true,
        text: result.content.slice(0, 500),
        ms: Date.now() - started,
        preset: config.preset,
        label: config.label,
        stopReason: result.stopReason,
        truncated: result.truncated,
        ...(result.timing ? { timing: result.timing } : {}),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function discover() {
    return { kernels: await presets.discoverKernels(process.env) };
  }

  return { discover, configure, status, run, runDetailed, test, probe: test, dispose: disposePool, getPoolSize: () => [...acpPool.values()].reduce((sum, entries) => sum + entries.length, 0) };
}

module.exports = { createLocalAgent, extractCliText, extractCliResult };
