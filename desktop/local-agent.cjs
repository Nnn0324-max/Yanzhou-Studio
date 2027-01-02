"use strict";

const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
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
const QUOTA_QUERY_TTL_MS = 60_000;
const QUOTA_QUERY_ERROR_TTL_MS = 15_000;
const QUOTA_QUERY_TIMEOUT_MS = 8_000;
const RECENT_LATENCY_LIMIT = 20;
const CLIENT_INFO = { name: "yanzhou-studio", title: "Yanzhou Studio", version: "1.7.0" };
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
  if (lower === "cancelled" || lower === "canceled" || lower === "interrupted") return "cancelled";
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
  const reasoningOutputTokens = pickNumber(value.reasoning_output_tokens, value.reasoningOutputTokens);
  const totalTokens = pickNumber(value.total_tokens, value.totalTokens, value.total)
    ?? (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined);
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined && reasoningOutputTokens === undefined) {
    return undefined;
  }
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    source: "kernel",
  };
}

function accumulateUsage(previous, next) {
  if (!next) return previous;
  if (!previous) return { ...next };
  const addField = (key) => {
    const a = typeof previous[key] === "number" ? previous[key] : undefined;
    const b = typeof next[key] === "number" ? next[key] : undefined;
    if (a === undefined && b === undefined) return undefined;
    return (a ?? 0) + (b ?? 0);
  };
  const promptTokens = addField("promptTokens");
  const completionTokens = addField("completionTokens");
  const reasoningOutputTokens = addField("reasoningOutputTokens");
  const totalTokens = addField("totalTokens")
    ?? (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined);
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    source: "kernel",
  };
}

function normalizeCost(value, currency = "USD") {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return { amount: value, currency };
}

function accumulateCost(previous, next) {
  if (!next) return previous;
  if (!previous) return { ...next };
  if (previous.currency !== next.currency) return next;
  return { amount: previous.amount + next.amount, currency: previous.currency };
}

/**
 * 归一化 Codex app-server 返回的额度快照；严格剥离 accountId、邮箱、token 等身份/凭据字段。
 */
function normalizeCodexRateLimits(raw, previous) {
  if (!raw || typeof raw !== "object") return null;
  const snap = raw.rateLimits && typeof raw.rateLimits === "object" ? raw.rateLimits : raw;
  const normWindow = (windowData) => {
    if (!windowData || typeof windowData !== "object") return null;
    const windowDurationMins = typeof windowData.windowDurationMins === "number" && Number.isFinite(windowData.windowDurationMins)
      ? windowData.windowDurationMins
      : null;
    return {
      usedPercent: typeof windowData.usedPercent === "number" && Number.isFinite(windowData.usedPercent)
        ? windowData.usedPercent
        : null,
      windowDurationMins,
      ...(windowDurationMins !== null ? { windowMinutes: windowDurationMins } : {}),
      resetsAt: windowData.resetsAt ?? null,
    };
  };
  const normCredits = (creditsData) => {
    if (!creditsData || typeof creditsData !== "object") return null;
    return {
      hasCredits: typeof creditsData.hasCredits === "boolean" ? creditsData.hasCredits : null,
      unlimited: typeof creditsData.unlimited === "boolean" ? creditsData.unlimited : null,
      balance: creditsData.balance ?? null,
    };
  };
  const ordinaryUsageAllowed = typeof raw.ordinaryUsageAllowed === "boolean"
    ? raw.ordinaryUsageAllowed
    : typeof snap.ordinaryUsageAllowed === "boolean"
      ? snap.ordinaryUsageAllowed
      : typeof previous?.ordinaryUsageAllowed === "boolean"
        ? previous.ordinaryUsageAllowed
        : null;
  return {
    supported: true,
    source: "kernel",
    planType: typeof snap.planType === "string" ? snap.planType : (previous?.planType ?? null),
    ordinaryUsageAllowed,
    spendControlReached: typeof snap.spendControlReached === "boolean"
      ? snap.spendControlReached
      : (typeof previous?.spendControlReached === "boolean" ? previous.spendControlReached : null),
    rateLimitReachedType: typeof snap.rateLimitReachedType === "string"
      ? snap.rateLimitReachedType
      : null,
    primary: snap.primary !== undefined ? normWindow(snap.primary) : (previous?.primary ?? null),
    secondary: snap.secondary !== undefined ? normWindow(snap.secondary) : (previous?.secondary ?? null),
    credits: snap.credits !== undefined ? normCredits(snap.credits) : (previous?.credits ?? null),
    updatedAt: Date.now(),
  };
}

/** 从 CLI 混合输出中提取顶层 JSON 对象（容忍前置日志）。 */
function parseFirstJsonObject(raw) {
  const clean = stripAnsi(String(raw || "")).trim();
  if (!clean) return null;
  const direct = tryJson(clean);
  if (direct.ok && direct.value && typeof direct.value === "object") return direct.value;
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const sliced = tryJson(clean.slice(start, end + 1));
    if (sliced.ok && sliced.value && typeof sliced.value === "object") return sliced.value;
  }
  return null;
}

/**
 * 解析 Antigravity 官方 `agy usage --json` 输出为脱敏额度快照。
 * 严格只提取官方 5h / weekly 剩余比例与重置时间，不触碰任何凭据或账号标识。
 */
function parseAntigravityUsageOutput(stdout, selectedModel) {
  const parsed = parseFirstJsonObject(stdout);
  const modelHint = typeof selectedModel === "string" ? selectedModel.trim() : "";
  const preferThirdParty = /(?:claude|gpt|sonnet|opus|haiku|\bo1\b|\bo3\b|\bo4\b)/i.test(modelHint);

  const clampPct = (fraction) => {
    const clamped = Math.max(0, Math.min(1, fraction));
    const remainingPercent = Math.round(clamped * 100);
    return { remainingPercent, usedPercent: 100 - remainingPercent };
  };

  const groups = Array.isArray(parsed?.command?.data?.groups) ? parsed.command.data.groups : null;
  if (groups && groups.length > 0) {
    const normalizeGroup = (grp) => {
      const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
      const pickBucket = (predicate, windowMinutes) => {
        const hit = buckets.find(predicate);
        if (!hit || typeof hit.remaining_fraction !== "number" || !Number.isFinite(hit.remaining_fraction)) return null;
        const { remainingPercent, usedPercent } = clampPct(hit.remaining_fraction);
        return {
          usedPercent,
          remainingPercent,
          windowMinutes,
          windowDurationMins: windowMinutes,
          resetsAt: typeof hit.reset_time === "string" && hit.reset_time.trim() ? hit.reset_time.trim() : null,
        };
      };
      const p = pickBucket((b) => b?.window === "5h" || /5h/i.test(String(b?.id || "")), 300);
      const s = pickBucket((b) => b?.window === "weekly" || /week/i.test(String(b?.id || "")), 10080);
      if (!p && !s) return null;
      return {
        name: typeof grp?.name === "string" && grp.name.trim() ? grp.name.trim() : "Antigravity",
        primary: p,
        secondary: s,
      };
    };
    const pools = groups.map(normalizeGroup).filter(Boolean);
    const activePool =
      (preferThirdParty
        ? pools.find((g) => /(?:claude|gpt|third|3p)/i.test(g.name))
        : pools.find((g) => /gemini/i.test(g.name))) || pools[0];
    if (activePool) {
      return {
        supported: true,
        source: "kernel",
        plan: activePool.name,
        primary: activePool.primary,
        secondary: activePool.secondary,
        ...(pools.length > 1 ? { pools } : {}),
        updatedAt: Date.now(),
      };
    }
  }

  // TSV 回退：兼容仅有 response 文本表格的 CLI 输出
  const tsvText = typeof parsed?.response === "string" ? parsed.response : stripAnsi(String(stdout || ""));
  const lines = tsvText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const rows = [];
  for (const line of lines) {
    const cols = line.split("\t").map((col) => col.trim());
    if (cols.length < 3) continue;
    const pctMatch = cols[2].match(/^(\d+(?:\.\d+)?)%$/);
    if (!pctMatch) continue;
    const remainingPercent = Math.max(0, Math.min(100, Math.round(Number(pctMatch[1]))));
    rows.push({
      group: cols[0],
      label: cols[1],
      remainingPercent,
      usedPercent: 100 - remainingPercent,
      resetsAt: cols[3] || null,
    });
  }
  if (rows.length > 0) {
    const groupNames = [...new Set(rows.map((r) => r.group))];
    const targetGroup =
      (preferThirdParty
        ? groupNames.find((name) => /(?:claude|gpt|third|3p)/i.test(name))
        : groupNames.find((name) => /gemini/i.test(name))) || groupNames[0];
    const groupRows = rows.filter((r) => r.group === targetGroup);
    const row5h = groupRows.find((r) => /five\s*hour|5h/i.test(r.label));
    const rowWeek = groupRows.find((r) => /week/i.test(r.label));
    if (row5h || rowWeek) {
      return {
        supported: true,
        source: "kernel",
        plan: targetGroup || "Antigravity",
        primary: row5h
          ? {
              usedPercent: row5h.usedPercent,
              remainingPercent: row5h.remainingPercent,
              windowMinutes: 300,
              windowDurationMins: 300,
              resetsAt: row5h.resetsAt,
            }
          : null,
        secondary: rowWeek
          ? {
              usedPercent: rowWeek.usedPercent,
              remainingPercent: rowWeek.remainingPercent,
              windowMinutes: 10080,
              windowDurationMins: 10080,
              resetsAt: rowWeek.resetsAt,
            }
          : null,
        updatedAt: Date.now(),
      };
    }
  }
  return null;
}

/**
 * 解析 OpenCode 官方 `opencode stats --json --days 1` 输出为脱敏本地用量快照。
 */
function parseOpencodeStatsOutput(stdout) {
  const parsed = parseFirstJsonObject(stdout);
  if (!parsed || typeof parsed !== "object") return null;
  const tokens = parsed.tokens && typeof parsed.tokens === "object" ? parsed.tokens : null;
  const hasStatsField = Boolean(tokens) || typeof parsed.sessions === "number" || typeof parsed.prompts === "number" || typeof parsed.cost === "number";
  if (!hasStatsField) return null;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const totalTokens = num(tokens?.input) + num(tokens?.output) + num(tokens?.reasoning);
  const prompts = num(parsed.prompts);
  const cost = typeof parsed.cost === "number" && Number.isFinite(parsed.cost) && parsed.cost > 0 ? parsed.cost : 0;
  const formattedTokens = totalTokens.toLocaleString("en-US");
  const remaining = prompts > 0
    ? `今日 ${formattedTokens} tokens（${prompts} 次）`
    : `今日 ${formattedTokens} tokens`;
  const unit = cost > 0 ? `$${cost.toFixed(cost < 0.01 ? 4 : 2)}` : undefined;
  return {
    supported: true,
    source: "kernel",
    plan: "OpenCode 今日统计",
    remaining,
    ...(unit ? { unit } : {}),
    updatedAt: Date.now(),
  };
}

/** 运行短时只读官方 CLI 子命令（如 `agy usage --json` / `opencode stats --json --days 1`）。 */
function runShortCliQuery(command, args, timeoutMs = QUOTA_QUERY_TIMEOUT_MS, extraEnv = null) {
  return new Promise((resolve, reject) => {
    const spec = buildSpawn(command, args);
    const child = spawn(spec.file, spec.args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (err, out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(out);
    };
    const timer = setTimeout(() => {
      terminate(child);
      finish(new Error("CLI 额度查询超时"));
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 256_000) stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 64_000) stderr += chunk;
    });
    child.on("error", (error) => finish(error));
    child.on("close", (code) => {
      if (code === 0) finish(null, stdout);
      else finish(new Error(stderrDetail(stderr) || `CLI exited with code ${code}`));
    });
  });
}

function isUnsupportedAppServerError(error) {
  const text = String(error?.message || error || "").toLowerCase();
  return (
    text.includes("unknown subcommand") ||
    text.includes("unrecognized subcommand") ||
    text.includes("invalid subcommand") ||
    (text.includes("unexpected argument") && text.includes("app-server")) ||
    (text.includes("invalid value") && text.includes("app-server")) ||
    (text.includes("unknown command") && text.includes("app-server"))
  );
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
  const rawReason = object.stop_reason ?? object.stopReason ?? object.finish_reason ?? object.subtype
    ?? (object.reason && typeof object.reason === "object" ? (object.reason.kind ?? object.reason.type) : object.reason);
  const stopReason = normalizeStopReason(rawReason);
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
  let stepUsage;
  let cost;
  let stepCost;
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
      const currentStepUsage = normalizeUsage(part.tokens ?? part.usage);
      if (currentStepUsage) stepUsage = accumulateUsage(stepUsage, currentStepUsage);
      const currentStepCost = normalizeCost(part.cost);
      if (currentStepCost) stepCost = accumulateCost(stepCost, currentStepCost);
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
      } else if (normalizedKind === "cancelled") {
        stopReason = "cancelled";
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
      if ((item.type === "agent_message" || item.type === "agentMessage") && typeof item.text === "string") {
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
        } else if (normalizedSubtype === "cancelled") {
          stopReason = "cancelled";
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
  const resolvedUsage = usage ?? stepUsage;
  const resolvedCost = cost ?? stepCost;
  const base = {
    sawJson: parsedJsonLines > 0 || whole.ok,
    stopReason: stopReason || "end_turn",
    truncated: Boolean(truncated),
    ...(resolvedUsage ? { usage: resolvedUsage } : {}),
    ...(resolvedCost ? { cost: resolvedCost } : {}),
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

function findAcpReasoningOption(configOptions) {
  if (!Array.isArray(configOptions)) return null;
  return configOptions.find((item) => item && (
    item.id === "reasoning_effort" ||
    item.id === "thought_level" ||
    (typeof item.id === "string" && /reason|effort|thought/i.test(item.id))
  )) || null;
}

function extractAcpConfigSummary(session) {
  const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
  const modelOption = configOptions.find((item) => item && item.id === "model") || null;
  const reasoningOption = findAcpReasoningOption(configOptions);
  const modelChoices = modelOption ? flattenModelChoices(modelOption) : [];
  const models = modelChoices.map((choice) => modelChoiceLabel(choice));
  const modelDetails = modelChoices.map((choice) => ({
    id: modelChoiceLabel(choice),
    value: choice.value,
    displayName: choice.name || modelChoiceLabel(choice),
    isDefault: choice.value === modelOption.currentValue,
  }));
  const reasoningChoices = reasoningOption ? flattenModelChoices(reasoningOption) : [];
  const reasoningOptions = reasoningChoices.map((choice) => choice.value);
  return {
    modelOption,
    reasoningOption,
    models,
    modelDetails,
    currentModel: typeof modelOption?.currentValue === "string" ? modelOption.currentValue : "",
    reasoningEffort: {
      supported: Boolean(reasoningOption),
      options: reasoningOptions,
      ...(typeof reasoningOption?.currentValue === "string" && reasoningOption.currentValue
        ? { default: reasoningOption.currentValue }
        : {}),
      note: reasoningOption
        ? "由内核 ACP 会话声明"
        : "内核 ACP 会话未声明思考强度选项",
    },
  };
}

function readConfirmedConfigValue(response, optionId) {
  if (!response || typeof response !== "object") return undefined;
  if (Array.isArray(response.configOptions)) {
    const found = response.configOptions.find((item) => item && item.id === optionId);
    if (found && typeof found.currentValue === "string") return found.currentValue;
  }
  if (typeof response.currentValue === "string") return response.currentValue;
  if (typeof response.value === "string") return response.value;
  return undefined;
}

function safeEmit(onEvent, event) {
  if (typeof onEvent !== "function") return;
  try {
    onEvent(event);
  } catch {
    /* 界面回调异常不能中断内核进程或导致重复收尾。 */
  }
}

function normalizeEnvEntries(extraEnv) {
  if (!extraEnv || typeof extraEnv !== "object") return [];
  return Object.keys(extraEnv)
    .sort()
    .map((key) => [key, extraEnv[key]]);
}

async function computePatchFingerprint(argv) {
  if (!Array.isArray(argv)) return "";
  const hashes = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== "--patch") continue;
    const patchPath = argv[i + 1];
    if (typeof patchPath !== "string" || !patchPath) continue;
    try {
      const content = await readFile(patchPath, "utf8");
      const digest = createHash("sha256").update(content).digest("hex").slice(0, 16);
      hashes.push(`${patchPath}:${digest}`);
    } catch {
      hashes.push(`${patchPath}:missing`);
    }
  }
  return hashes.join("|");
}

function resolveEffectiveModel(configModel, overrideModel) {
  if (typeof overrideModel === "string") {
    const trimmed = overrideModel.trim();
    if (trimmed && trimmed !== "auto") {
      return presets.normalizeModel(trimmed);
    }
  }
  return typeof configModel === "string" && configModel.trim() && configModel.trim() !== "auto"
    ? configModel.trim()
    : "";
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
        timer.unref?.();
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
    protocol: "acp",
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

/**
 * 长连接的 Codex app-server（codex app-server --listen stdio://）连接对象。
 * 每次 run 创建新的 ephemeral 只读线程（thread/start），避免内核历史与工作台提示词叠加。
 */
function createCodexAppServerConnection({ config, cwd, extraEnv, onGone, onRateLimits }) {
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
  let modelsPromise = null;
  let rateLimitsCache = null;
  let active = null;
  const pending = new Map();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

  function send(message) {
    if (!alive || !child.stdin.writable) return false;
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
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
    failAll(error || new Error("Codex app-server 连接已关闭。"));
    try {
      lines.close();
    } catch {
      /* 忽略。 */
    }
    terminate(child);
    onGone?.(connection);
  }

  function request(method, params, timeoutMs) {
    if (!alive) return Promise.reject(new Error("Codex app-server 连接已关闭。"));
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
              pending.get(id).rejectCall(new Error(`Codex app-server 请求超时（${method}）。`));
            } catch {
              /* 忽略。 */
            }
          }
        }, timeoutMs);
        timer.unref?.();
      }
      send({ id, method, params });
    });
  }

  function notify(method, params) {
    send({ method, params });
  }

  function handleServerRequest(message) {
    const method = message.method;
    if (
      method === "item/commandExecution/requestApproval" ||
      method === "commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval" ||
      method === "fileChange/requestApproval"
    ) {
      send({ id: message.id, result: { decision: "decline" } });
      return;
    }
    if (
      method === "item/permissions/requestApproval" ||
      method === "permissions/requestApproval"
    ) {
      send({ id: message.id, result: { permissions: {}, scope: "turn" } });
      return;
    }
    if (method === "applyPatchApproval" || method === "execCommandApproval") {
      send({ id: message.id, result: { decision: "abort" } });
      return;
    }
    if (method === "item/tool/requestUserInput") {
      send({ id: message.id, result: { answers: {} } });
      return;
    }
    if (method === "mcpServer/elicitation/request") {
      send({ id: message.id, result: { action: "decline" } });
      return;
    }
    send({ id: message.id, error: { code: -32601, message: "Unsupported client method" } });
  }

  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parsed = tryJson(trimmed);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") return;
    const message = parsed.value;

    if (message.method && message.id != null) {
      handleServerRequest(message);
      return;
    }

    if (message.method) {
      const params = message.params && typeof message.params === "object" ? message.params : {};
      if (message.method === "account/rateLimits/updated") {
        const normalized = normalizeCodexRateLimits(params, rateLimitsCache);
        if (normalized) {
          rateLimitsCache = normalized;
          onRateLimits?.(normalized);
        }
        return;
      }
      // 严禁转发私有推理文本（item/reasoning/textDelta），仅允许 summaryTextDelta。
      if (message.method === "item/reasoning/textDelta") {
        return;
      }
      try {
        active?.onNotification?.(message.method, params);
      } catch {
        /* 忽略监听器异常。 */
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
            `Codex app-server 请求失败（${message.error.code ?? "?"}）：${detail}${stderrHint ? `（${stderrHint}）` : ""}`,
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
    dispose(new Error(`无法启动 Codex app-server：${error.code || error.message}`));
  });
  child.once("close", (code, closeSignal) => {
    if (!alive) return;
    alive = false;
    const detail = stderrDetail(stderr);
    failAll(new Error(
      `Codex app-server 已退出（${code ?? closeSignal ?? "中止"}）。${detail ? ` ${detail}` : "请检查登录状态和命令参数。"}`,
    ));
    onGone?.(connection);
  });

  function parseModelList(data) {
    if (!Array.isArray(data)) return [];
    const out = [];
    for (const entry of data) {
      if (!entry || typeof entry !== "object") continue;
      const id = typeof entry.id === "string" && entry.id
        ? entry.id
        : typeof entry.model === "string" && entry.model
          ? entry.model
          : "";
      if (!id) continue;
      const efforts = Array.isArray(entry.supportedReasoningEfforts)
        ? entry.supportedReasoningEfforts
            .map((item) => {
              if (typeof item === "string") return item;
              if (item && typeof item === "object" && typeof item.reasoningEffort === "string") return item.reasoningEffort;
              return "";
            })
            .filter(Boolean)
        : [];
      out.push({
        id,
        model: typeof entry.model === "string" && entry.model ? entry.model : id,
        displayName: typeof entry.displayName === "string" && entry.displayName ? entry.displayName : id,
        isDefault: Boolean(entry.isDefault),
        defaultReasoningEffort: typeof entry.defaultReasoningEffort === "string" && entry.defaultReasoningEffort
          ? entry.defaultReasoningEffort
          : null,
        supportedReasoningEfforts: [...new Set(efforts)],
      });
    }
    return out;
  }

  const connection = {
    protocol: "app-server",
    get alive() {
      return alive;
    },
    get pid() {
      return child.pid;
    },
    get rateLimits() {
      return rateLimitsCache;
    },
    initialize() {
      if (!initialized) {
        initialized = request("initialize", {
          clientInfo: CLIENT_INFO,
          capabilities: {},
        }, 30_000)
          .then((result) => {
            notify("initialized", {});
            return result;
          })
          .catch((error) => {
            initialized = null;
            throw error;
          });
      }
      return initialized;
    },
    listModels() {
      if (!modelsPromise) {
        modelsPromise = (async () => {
          const all = [];
          let cursor = null;
          for (let page = 0; page < 5; page += 1) {
            const params = cursor ? { includeHidden: false, cursor } : { includeHidden: false };
            const response = await request("model/list", params, 20_000);
            all.push(...parseModelList(response?.data));
            cursor = typeof response?.nextCursor === "string" && response.nextCursor ? response.nextCursor : null;
            if (!cursor) break;
          }
          return all;
        })().catch((error) => {
          modelsPromise = null;
          throw error;
        });
      }
      return modelsPromise;
    },
    async readRateLimits() {
      const response = await request("account/rateLimits/read", null, 20_000);
      const normalized = normalizeCodexRateLimits(response, rateLimitsCache);
      if (normalized) {
        rateLimitsCache = normalized;
        onRateLimits?.(normalized);
      }
      return normalized;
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
  /** key → [{ connection, timer }] 空闲长连接池（ACP 与 Codex app-server 共用）。 */
  const acpPool = new Map();
  /** 活跃运行中的子进程 PID（独立于空闲池统计）。 */
  const activeConnections = new Set();
  /** preset::mode → 动态发现的能力、模型列表、思考强度选项、额度。 */
  const capabilityCache = new Map();
  /** preset::mode::model → 模型级思考强度详情。 */
  const modelReasoningCache = new Map();
  let codexQuotaCache = null;
  /** preset::command::model → { quota, fetchedAt, ok } CLI 官方额度/用量短时缓存。 */
  const cliQuotaCache = new Map();
  const cliQuotaInFlight = new Map();
  let configVersion = 0;
  let activePreset = null;
  let activeMode = null;
  let lastTiming = null;
  const recentLatencies = [];

  function modeCacheKey(preset, mode) {
    return `${preset || "custom"}::${mode || "cli"}`;
  }

  function modelCacheKey(preset, mode, model) {
    return `${preset || "custom"}::${mode || "cli"}::${model || "default"}`;
  }

  function recordLatency(entry) {
    lastTiming = entry.timing;
    recentLatencies.push({
      preset: entry.preset,
      mode: entry.mode,
      model: entry.model || "",
      durationMs: entry.timing.durationMs,
      firstEventMs: entry.timing.firstEventAt !== null ? entry.timing.firstEventAt - entry.timing.startedAt : null,
      firstTextMs: entry.timing.firstTextAt !== null ? entry.timing.firstTextAt - entry.timing.startedAt : null,
      spawnMs: entry.timing.spawnMs ?? null,
      initMs: entry.timing.initMs ?? null,
      sessionNewMs: entry.timing.sessionNewMs ?? null,
      submitMs: entry.timing.submitMs ?? null,
      streamed: Boolean(entry.streamed),
      stopReason: entry.stopReason || "end_turn",
      completedAt: entry.timing.completedAt,
    });
    if (recentLatencies.length > RECENT_LATENCY_LIMIT) {
      recentLatencies.splice(0, recentLatencies.length - RECENT_LATENCY_LIMIT);
    }
  }

  function getCachedCapabilities(preset, mode, model) {
    const baseStatic = presets.staticCapabilities(preset || "custom", mode);
    const entry = capabilityCache.get(modeCacheKey(preset, mode));
    const modelReasoning = model ? modelReasoningCache.get(modelCacheKey(preset, mode, model)) : undefined;
    const reasoningEffort = modelReasoning
      ?? entry?.reasoningEffort
      ?? {
        supported: baseStatic.supportsReasoningEffort,
        options: [],
        note: baseStatic.supportsReasoningEffort ? "尚未探测模型列表" : "内核未提供",
      };
    const capabilities = entry?.capabilities
      ? {
          ...baseStatic,
          ...entry.capabilities,
          ...(reasoningEffort.supported ? { supportsReasoningEffort: true } : {}),
        }
      : {
          ...baseStatic,
          ...(reasoningEffort.supported ? { supportsReasoningEffort: true } : {}),
        };
    return {
      capabilities,
      ...(entry?.models ? { models: entry.models } : {}),
      ...(entry?.modelDetails ? { modelDetails: entry.modelDetails } : {}),
      reasoningEffort,
      ...(preset === "codex" && mode === "app-server" && (entry?.quota || codexQuotaCache)
        ? { quota: entry?.quota || codexQuotaCache }
        : {}),
    };
  }

  function updateCapabilityCache(preset, mode, model, patch) {
    const key = modeCacheKey(preset, mode);
    const prev = capabilityCache.get(key) || {};
    const baseStatic = presets.staticCapabilities(preset || "custom", mode);
    const nextReasoning = patch.reasoningEffort ?? prev.reasoningEffort;
    const nextCaps = {
      ...baseStatic,
      ...(prev.capabilities || {}),
      ...(patch.capabilities || {}),
      ...(nextReasoning ? { supportsReasoningEffort: Boolean(nextReasoning.supported) } : {}),
      source: "kernel",
    };
    capabilityCache.set(key, {
      ...prev,
      ...patch,
      ...(nextReasoning ? { reasoningEffort: nextReasoning } : {}),
      capabilities: nextCaps,
      updatedAt: Date.now(),
    });
    if (patch.reasoningEffort) {
      modelReasoningCache.set(modelCacheKey(preset, mode, model), patch.reasoningEffort);
    }
    if (preset === "codex" && patch.quota) {
      codexQuotaCache = patch.quota;
    }
  }

  function disposePool() {
    for (const entries of acpPool.values()) {
      for (const entry of entries) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.connection.dispose();
      }
    }
    acpPool.clear();
  }

  async function poolKey(config, extraEnv) {
    const patchFingerprint = await computePatchFingerprint(config.argv);
    return JSON.stringify([
      config.mode || "cli",
      config.command,
      config.argv,
      normalizeEnvEntries(extraEnv),
      config.preset || "",
      patchFingerprint,
    ]);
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

  function removeConnectionFromPool(key, conn) {
    const entries = acpPool.get(key);
    if (!entries) return;
    const index = entries.findIndex((entry) => entry.connection === conn);
    if (index >= 0) {
      if (entries[index].timer) clearTimeout(entries[index].timer);
      entries.splice(index, 1);
      if (!entries.length) acpPool.delete(key);
    }
  }

  const current = () =>
    readFile(settings, "utf8")
      .then((text) => JSON.parse(text))
      .catch(() => null);

  async function buildCandidateConfig(options, targetDataHome) {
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
    const modePreference = options.mode ? "explicit" : "auto";
    if (preset === "custom") {
      const mode = options.mode;
      if (mode !== "cli" && mode !== "acp") throw new Error("请选择命令行或 ACP。");
      let command = typeof options.command === "string" && options.command.trim() ? options.command.trim() : null;
      if (!command && options.allowChoose !== false) command = await choose();
      if (!command) return { cancelled: true };
      if (!/\.(exe|cmd|bat)$/i.test(command)) throw new Error("请选择本地 Agent 的 EXE、CMD 或 BAT 程序。");
      if (!(await fileExists(command))) throw new Error(`找不到本机 Agent 程序：${command}`);
      const argv = options.args;
      if (
        !Array.isArray(argv) ||
        argv.length > 30 ||
        argv.some((arg) => typeof arg !== "string" || arg.length > 500 || arg.includes("\0"))
      ) {
        throw new Error("参数应为 JSON 字符串数组，每一项对应一个命令行参数。");
      }
      return {
        config: { command, argv: [...argv], mode, preset: "custom", label: presets.LABELS.custom, model, modePreference },
        files: [],
      };
    }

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
      dataHome: targetDataHome,
      env: process.env,
    });
    return {
      config: { ...built.config, modePreference },
      files: built.files,
    };
  }

  async function configure(input) {
    const options = input && typeof input === "object" ? input : {};
    const previous = await current();
    await mkdir(dataHome, { recursive: true });
    const built = await buildCandidateConfig(options, dataHome);
    if (built.cancelled) return { configured: false };
    const config = built.config;
    if (config.preset === "custom") {
      if (!(await notifyConfirm(config.command, config.argv))) return { configured: false };
    } else {
      for (const file of built.files) await writeFile(file.path, file.content, "utf8");
    }

    const temporary = `${settings}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, JSON.stringify(config, null, 2), "utf8");
    await rename(temporary, settings);
    // 配置/模型改变后旧连接与旧内核额度缓存不再可信：释放空闲长连接并清理跨内核额度缓存。
    configVersion += 1;
    disposePool();
    if (previous?.preset !== config.preset || config.preset !== "codex") {
      codexQuotaCache = null;
    }
    cliQuotaCache.clear();
    cliQuotaInFlight.clear();
    const cached = getCachedCapabilities(config.preset, config.mode, config.model);
    return {
      configured: true,
      mode: config.mode,
      preset: config.preset,
      label: config.label,
      command: config.command,
      model: config.model || "",
      capabilities: cached.capabilities,
      reasoningEffort: cached.reasoningEffort,
      ...(cached.models ? { models: cached.models } : {}),
      ...(cached.modelDetails ? { modelDetails: cached.modelDetails } : {}),
      ...(cached.quota ? { quota: cached.quota } : {}),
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
    const cached = getCachedCapabilities(config.preset, config.mode, config.model);
    const presetModels = Array.isArray(presets.MODELS?.[config.preset]) ? presets.MODELS[config.preset] : [];
    const mergedModels = [...new Set([
      ...(Array.isArray(cached.models) ? cached.models : []),
      ...(typeof config.model === "string" && config.model.trim() ? [config.model.trim()] : []),
      ...presetModels,
    ])];
    const reasoningOptions = Array.isArray(cached.reasoningEffort?.options) ? cached.reasoningEffort.options : [];
    const reasoningDefault = cached.reasoningEffort?.default;
    return {
      configured: true,
      mode: config.mode,
      preset: config.preset,
      label,
      command: config.command,
      model: typeof config.model === "string" ? config.model : "",
      available: await fileExists(config.command),
      capabilities: cached.capabilities,
      reasoningEffort: cached.reasoningEffort,
      ...(reasoningOptions.length > 0 ? { reasoningOptions } : {}),
      ...(reasoningDefault ? { reasoningDefault } : {}),
      ...(mergedModels.length > 0 ? { models: mergedModels } : {}),
      ...(cached.modelDetails ? { modelDetails: cached.modelDetails } : {}),
      ...(cached.quota ? { quota: cached.quota } : {}),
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
    const ephemeral = Boolean(options.ephemeralConfig);
    const config = ephemeral ? options.ephemeralConfig : await current();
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

    const effectiveModel = resolveEffectiveModel(config.model, options.model);
    let mode = config.mode === "acp" ? "acp" : config.mode === "app-server" ? "app-server" : "cli";
    let argv = Array.isArray(config.argv) ? config.argv.filter((arg) => typeof arg === "string") : [];
    let extraEnv = config.env && typeof config.env === "object" ? { ...config.env } : {};
    let tempPatchDir = null;

    try {
      // 如果调用方通过 runOptions.model 临时覆盖模型，CLI 模式下按需重建 argv（DSH 补丁写入临时目录）。
      if (
        mode === "cli" &&
        effectiveModel &&
        effectiveModel !== (config.model || "") &&
        presets.PRIORITY.includes(config.preset)
      ) {
        if (config.preset === "dsh") {
          tempPatchDir = await mkdtemp(join(tmpdir(), "yanzhou-dsh-override-"));
        }
        const rebuilt = await presets.buildPresetConfig(config.preset, {
          mode: "cli",
          model: effectiveModel,
          command: config.command,
          dataHome: tempPatchDir || dataHome,
          env: process.env,
        });
        for (const file of rebuilt.files) await writeFile(file.path, file.content, "utf8");
        argv = rebuilt.config.argv;
        extraEnv = { ...extraEnv, ...(rebuilt.config.env || {}) };
      }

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
          model: effectiveModel,
          dataHome,
          env: process.env,
        });
        await mkdir(dataHome, { recursive: true });
        for (const file of built.files) await writeFile(file.path, file.content, "utf8");
        mode = "acp";
        argv = built.config.argv;
        extraEnv = { ...extraEnv, ...(built.config.env || {}) };
      }

      if (effectiveModel) {
        argv = argv.map((arg) => arg.replaceAll("{model}", effectiveModel));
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
      const runConfig = { ...config, argv, mode, model: effectiveModel };
      const key = await poolKey(runConfig, extraEnv);
      const prevPreset = activePreset;
      const prevMode = activeMode;
      activePreset = runConfig.preset || "custom";
      activeMode = mode;

      try {
        if (mode === "app-server" && runConfig.preset === "codex") {
          try {
            const result = await runCodexAppServerDetailed({
              config: runConfig,
              prompt,
              signal,
              timeoutMs,
              maxOutputBytes,
              emit,
              reasoningEffort,
              startedAt,
              workArea,
              extraEnv,
              poolKey: key,
              ephemeral,
            });
            recordLatency(result);
            return result;
          } catch (error) {
            const allowFallback = Boolean(options.allowFallback || config.modePreference === "auto");
            if (allowFallback && isUnsupportedAppServerError(error) && !(signal?.aborted)) {
              const fallbackBuilt = await presets.buildPresetConfig("codex", {
                mode: "cli",
                model: effectiveModel,
                command: config.command,
                dataHome,
                env: process.env,
              });
              activeMode = "cli";
              const fallbackResult = await runCliDetailed({
                config: fallbackBuilt.config,
                prompt,
                signal,
                timeoutMs,
                maxOutputBytes,
                emit,
                reasoningEffort,
                startedAt,
                workArea,
                extraEnv: { ...extraEnv, ...(fallbackBuilt.config.env || {}) },
                promptInArg: false,
                childSet,
              });
              recordLatency(fallbackResult);
              return fallbackResult;
            }
            throw error;
          }
        }
        if (mode === "acp") {
          const result = await runAcpDetailed({
            config: runConfig,
            prompt,
            signal,
            timeoutMs,
            maxOutputBytes,
            emit,
            reasoningEffort,
            startedAt,
            workArea,
            extraEnv,
            poolKey: key,
            ephemeral,
          });
          recordLatency(result);
          return result;
        }
        const result = await runCliDetailed({
          config: runConfig,
          prompt,
          signal,
          timeoutMs,
          maxOutputBytes,
          emit,
          reasoningEffort,
          startedAt,
          workArea,
          extraEnv,
          promptInArg,
          childSet,
        });
        recordLatency(result);
        return result;
      } finally {
        activePreset = prevPreset;
        activeMode = prevMode;
      }
    } finally {
      if (tempPatchDir) {
        await rm(tempPatchDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async function runCliDetailed(ctx) {
    const { config, prompt, signal, timeoutMs, maxOutputBytes, emit, reasoningEffort, startedAt, workArea, extraEnv, promptInArg, childSet } = ctx;
    const spawnStarted = Date.now();
    const spawnSpec = buildSpawn(config.command, config.argv);
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: workArea,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...extraEnv },
      windowsVerbatimArguments: Boolean(spawnSpec.windowsVerbatimArguments),
    });
    const spawnMs = Date.now() - spawnStarted;
    emit({ type: "phase", phase: "initializing_kernel", label: "内核进程已启动" });

    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      let volume = 0;
      const stdoutChunks = [];
      let stdoutChars = 0;
      let stderr = "";
      let lineBuffer = "";
      let streamedText = false;
      let firstEventAt = null;
      let firstTextAt = null;
      let submitMs = 0;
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
        activeConnections.delete(child);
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
          if (firstEventAt === null) firstEventAt = Date.now();
          emit({ type: "phase", phase: "waiting_model", label: "等待模型" });
          return;
        }
        if (event.type === "text" && event.part && typeof event.part === "object" && event.part.type === "text" && typeof event.part.text === "string" && preset !== "dsh") {
          const now = Date.now();
          if (firstTextAt === null) firstTextAt = now;
          if (firstEventAt === null) firstEventAt = now;
          streamedText = true;
          emit({ type: "text_delta", text: event.part.text });
          return;
        }
        if (event.type === "item.completed" && event.item && (event.item.type === "agent_message" || event.item.type === "agentMessage") && typeof event.item.text === "string") {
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
      activeConnections.add(child);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        volume += Buffer.byteLength(chunk, "utf8");
        if (volume > maxOutputBytes) {
          finish(new Error("本机 Agent 输出过大。"));
          return;
        }
        if (stdoutChars < MAX_OUTPUT_CHARS) {
          const remaining = MAX_OUTPUT_CHARS - stdoutChars;
          if (chunk.length <= remaining) {
            stdoutChunks.push(chunk);
            stdoutChars += chunk.length;
          } else {
            stdoutChunks.push(chunk.slice(0, remaining));
            stdoutChars = MAX_OUTPUT_CHARS;
          }
        }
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
        const stdout = stdoutChunks.join("");
        let result;
        try {
          result = extractCliResult(stdout);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        const resolvedStopReason = result.stopReason || "end_turn";
        if (resolvedStopReason !== "cancelled" && (!result.content || !result.content.trim())) {
          finish(new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。"));
          return;
        }
        const completedAt = Date.now();
        const reasoningInfo = {
          ...(reasoningEffort ? { requested: reasoningEffort } : {}),
          supported: false,
          options: [],
        };
        const capabilities = presets.staticCapabilities(preset || "custom", "cli");
        emit({ type: "phase", phase: "completed", label: resolvedStopReason === "cancelled" ? "内核已取消" : "内核输出完成" });
        finish(null, {
          ...result,
          content: result.content.trim(),
          stopReason: resolvedStopReason,
          truncated: Boolean(result.truncated || resolvedStopReason === "max_tokens"),
          streamed: streamedText,
          kernel: preset || "custom",
          mode: "cli",
          model: config.model || "",
          capabilities,
          reasoning: reasoningInfo,
          timing: {
            startedAt,
            spawnMs,
            initMs: null,
            sessionNewMs: null,
            submitMs,
            firstEventAt,
            firstTextAt,
            completedAt,
            durationMs: completedAt - startedAt,
          },
        });
      });

      emit({ type: "phase", phase: "waiting_model", label: "等待模型" });
      const submitStart = Date.now();
      try {
        if (promptInArg) child.stdin.end();
        else child.stdin.end(prompt);
        submitMs = Date.now() - submitStart;
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async function runAcpDetailed(ctx) {
    const { config, prompt, signal, timeoutMs, maxOutputBytes, emit, reasoningEffort, startedAt, workArea, extraEnv, poolKey: key, ephemeral } = ctx;
    const preset = config.preset || "custom";
    const pooled = ephemeral ? null : acquireIdleConnection(key);
    const createdNew = pooled === null;
    const spawnStarted = Date.now();
    const connection = pooled ?? createAcpConnection({
      config,
      cwd: workArea,
      extraEnv,
      onGone: (conn) => removeConnectionFromPool(key, conn),
    });
    const spawnMs = createdNew ? Date.now() - spawnStarted : 0;
    activeConnections.add(connection);
    emit({ type: "phase", phase: "initializing_kernel", label: createdNew ? "正在启动内核进程" : "复用已预热内核连接" });

    return new Promise((resolve, reject) => {
      let done = false;
      let idleTimer = null;
      let totalTimer = null;
      let pendingCancelGrace = null;
      let volume = 0;
      let acpText = "";
      let acpSessionId = null;
      let stopReason;
      let truncated = false;
      let sawDelta = false;
      let firstEventAt = null;
      let firstTextAt = null;
      let initMs = 0;
      let sessionNewMs = 0;
      let submitMs = 0;
      let reasoningInfo = null;
      let selectedModel = config.model || "";
      const maxTotalMs = Math.max(timeoutMs * 2, timeoutMs);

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
        if (!acpSessionId) {
          // 会话尚未创建，立即中止并销毁连接，不等待 1.5s 礼貌窗口。
          finish(new Error(CANCEL_MESSAGE), true);
          return;
        }
        try {
          connection.notify("session/cancel", { sessionId: acpSessionId });
        } catch {
          /* 忽略。 */
        }
        // 给内核一个短暂的礼貌取消窗口；未返回则销毁连接（下次自动重建）。
        pendingCancelGrace = setTimeout(() => finish(new Error(CANCEL_MESSAGE), true), ACP_CANCEL_GRACE_MS);
        pendingCancelGrace.unref?.();
      };

      if (signal) signal.addEventListener("abort", onAbort, { once: true });

      const armIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => finish(new Error(`本机 Agent 空闲超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）。检查登录、权限或额度后再试。`), true),
          timeoutMs,
        );
        idleTimer.unref?.();
      };
      armIdleTimer();
      totalTimer = setTimeout(
        () => finish(new Error(`本机 Agent 总超时（${Math.max(1, Math.round(maxTotalMs / 1000))} 秒）。检查登录、权限或额度后再试。`), true),
        maxTotalMs,
      );
      totalTimer.unref?.();

      function handleUpdate(update) {
        armIdleTimer();
        if (firstEventAt === null) firstEventAt = Date.now();
        const kind = update?.sessionUpdate;
        if (kind === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
          const text = update.content.text;
          const chunkBytes = Buffer.byteLength(text, "utf8");
          if (volume + chunkBytes > maxOutputBytes || acpText.length + text.length > MAX_OUTPUT_CHARS) {
            finish(new Error("本机 Agent 输出过大。"), true);
            return;
          }
          volume += chunkBytes;
          acpText += text;
          if (firstTextAt === null) firstTextAt = Date.now();
          sawDelta = true;
          emit({ type: "text_delta", text });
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

      function buildTiming() {
        const completedAt = Date.now();
        return {
          startedAt,
          spawnMs,
          initMs,
          sessionNewMs,
          submitMs,
          firstEventAt,
          firstTextAt,
          completedAt,
          durationMs: completedAt - startedAt,
        };
      }

      function finish(error, disposeConnection = false, output = null) {
        if (done) return;
        done = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (totalTimer) clearTimeout(totalTimer);
        if (pendingCancelGrace) clearTimeout(pendingCancelGrace);
        if (signal) signal.removeEventListener("abort", onAbort);
        activeConnections.delete(connection);
        try {
          connection.setActive(null);
        } catch {
          /* 忽略。 */
        }
        if (disposeConnection || ephemeral) connection.dispose();
        else releaseConnection(key, connection);
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve(output ?? {
          content: acpText.trim(),
          stopReason: stopReason || "end_turn",
          truncated,
          streamed: sawDelta,
          kernel: preset,
          mode: "acp",
          model: selectedModel,
          capabilities: getCachedCapabilities(preset, "acp", selectedModel).capabilities,
          ...(reasoningInfo ? { reasoning: reasoningInfo } : {}),
          timing: buildTiming(),
        });
      }

      async function applyConfigOption(option, configId, wanted) {
        if (!option) return { supported: false, options: [] };
        const choices = flattenModelChoices(option);
        const values = choices.map((choice) => choice.value);
        if (configId === "model") {
          const match = findModelChoice(choices, wanted);
          if (!match) {
            const available = choices.map((choice) => modelChoiceLabel(choice)).join("、") || "（无）";
            throw new Error(`本机 Agent 不支持模型“${wanted}”。可用模型：${available}`);
          }
          if (match.value === option.currentValue) {
            return { supported: true, applied: match.value, options: values };
          }
          const response = await connection.request("session/set_config_option", {
            sessionId: acpSessionId,
            configId: option.id,
            value: match.value,
          });
          const confirmed = readConfirmedConfigValue(response, option.id);
          if (confirmed !== undefined && confirmed !== match.value) {
            return { supported: true, applied: confirmed, options: values, error: "not_applied" };
          }
          return {
            supported: true,
            applied: confirmed,
            options: values,
            ...(confirmed === undefined ? { error: "unconfirmed" } : {}),
          };
        }
        // 思考强度：只有会话真实声明该选项并且值在可选列表中才发送，绝不猜测参数。
        const target = choices.find((choice) =>
          choice.value.toLowerCase() === wanted
          || choice.name.toLowerCase() === wanted
          || modelChoiceLabel(choice).toLowerCase() === wanted);
        if (!target) {
          return { supported: true, applied: undefined, options: values, error: "unsupported_value" };
        }
        if (target.value === option.currentValue) {
          return { supported: true, applied: target.value, options: values };
        }
        const response = await connection.request("session/set_config_option", {
          sessionId: acpSessionId,
          configId: option.id,
          value: target.value,
        });
        const confirmed = readConfirmedConfigValue(response, option.id);
        if (confirmed !== undefined && confirmed !== target.value) {
          return { supported: true, applied: confirmed, options: values, error: "not_applied" };
        }
        return {
          supported: true,
          applied: confirmed,
          options: values,
          ...(confirmed === undefined ? { error: "unconfirmed" } : {}),
        };
      }

      (async () => {
        try {
          const initStarted = Date.now();
          await connection.initialize();
          initMs = createdNew ? Date.now() - initStarted : 0;
          if (signal?.aborted) throw new Error(CANCEL_MESSAGE);
          emit({ type: "phase", phase: "session_ready", label: "协议就绪，创建会话" });
          const sessionStarted = Date.now();
          const session = await connection.request("session/new", { cwd: workArea, mcpServers: [] });
          sessionNewMs = Date.now() - sessionStarted;
          if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
            throw new Error("本机 Agent 未返回 ACP 会话 ID。");
          }
          acpSessionId = session.sessionId;
          useConnection(connection);

          // B-01 修复：无论是否请求了思考强度，都读取并缓存 session.configOptions。
          const summary = extractAcpConfigSummary(session);
          if (summary.currentModel && !selectedModel) selectedModel = summary.currentModel;
          updateCapabilityCache(preset, "acp", selectedModel, {
            models: summary.models.length > 0 ? summary.models : undefined,
            modelDetails: summary.modelDetails.length > 0 ? summary.modelDetails : undefined,
            reasoningEffort: summary.reasoningEffort,
            capabilities: {
              supportsStreaming: true,
              supportsSessionReuse: true,
              supportsCancellation: true,
              supportsModelSelection: Boolean(summary.modelOption),
              supportsReasoningEffort: Boolean(summary.reasoningOption),
              streamingMode: "delta",
              sessionReuseMode: "process",
            },
          });

          if (selectedModel && summary.modelOption) {
            const appliedModel = await applyConfigOption(summary.modelOption, "model", selectedModel);
            if (appliedModel.applied) {
              selectedModel = modelChoiceLabel({ value: appliedModel.applied, name: appliedModel.applied, group: "" });
            }
          }

          if (reasoningEffort && reasoningEffort !== "auto" && reasoningEffort !== "default") {
            const appliedReasoning = await applyConfigOption(summary.reasoningOption, "reasoning_effort", reasoningEffort);
            reasoningInfo = {
              requested: reasoningEffort,
              ...appliedReasoning,
            };
          } else {
            reasoningInfo = {
              ...(reasoningEffort ? { requested: reasoningEffort } : {}),
              supported: summary.reasoningEffort.supported,
              ...(summary.reasoningEffort.default ? { applied: summary.reasoningEffort.default } : {}),
              options: summary.reasoningEffort.options,
            };
          }

          if (signal?.aborted) throw new Error(CANCEL_MESSAGE);
          emit({ type: "phase", phase: "waiting_model", label: "请求已发送，等待模型" });
          const submitStarted = Date.now();
          const promptPromise = connection.request("session/prompt", {
            sessionId: acpSessionId,
            prompt: [{ type: "text", text: prompt }],
          });
          submitMs = Date.now() - submitStarted;
          const result = await promptPromise;
          const rawStop = result?.stopReason;
          stopReason = normalizeStopReason(rawStop) || "end_turn";
          const usage = normalizeUsage(result?.usage);
          const capabilities = getCachedCapabilities(preset, "acp", selectedModel).capabilities;

          if (stopReason === "cancelled") {
            emit({ type: "phase", phase: "completed", label: "内核已取消" });
            finish(null, false, {
              content: acpText.trim(),
              stopReason: "cancelled",
              truncated: false,
              ...(usage ? { usage } : {}),
              kernelSessionId: acpSessionId,
              kernel: preset,
              mode: "acp",
              model: selectedModel,
              capabilities,
              streamed: sawDelta,
              reasoning: reasoningInfo,
              timing: buildTiming(),
            });
            return;
          }
          if (stopReason === "max_tokens") {
            truncated = true;
          } else if (rawStop && stopReason !== "end_turn") {
            throw new Error(`本机 Agent 提前结束（${rawStop}）。`);
          }
          if (!acpText.trim()) {
            throw new Error("本机 Agent 未返回正文。请检查它的输出模式和登录状态。");
          }
          emit({ type: "phase", phase: "completed", label: "内核输出完成" });
          finish(null, false, {
            content: acpText.trim(),
            stopReason,
            truncated,
            ...(usage ? { usage } : {}),
            kernelSessionId: acpSessionId,
            kernel: preset,
            mode: "acp",
            model: selectedModel,
            capabilities,
            streamed: sawDelta,
            reasoning: reasoningInfo,
            timing: buildTiming(),
          });
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)), true);
        }
      })();
    });
  }

  async function runCodexAppServerDetailed(ctx) {
    const { config, prompt, signal, timeoutMs, maxOutputBytes, emit, reasoningEffort, startedAt, workArea, extraEnv, poolKey: key, ephemeral } = ctx;
    const pooled = ephemeral ? null : acquireIdleConnection(key);
    const createdNew = pooled === null;
    const spawnStarted = Date.now();
    const connection = pooled ?? createCodexAppServerConnection({
      config,
      cwd: workArea,
      extraEnv,
      onGone: (conn) => removeConnectionFromPool(key, conn),
      onRateLimits: (quota) => {
        codexQuotaCache = quota;
        updateCapabilityCache("codex", "app-server", config.model || "", { quota });
      },
    });
    const spawnMs = createdNew ? Date.now() - spawnStarted : 0;
    activeConnections.add(connection);
    emit({ type: "phase", phase: "initializing_kernel", label: createdNew ? "正在启动 Codex app-server" : "复用 Codex app-server 长连接" });

    return new Promise((resolve, reject) => {
      let done = false;
      let idleTimer = null;
      let totalTimer = null;
      let pendingCancelGrace = null;
      let volume = 0;
      let deltaText = "";
      const completedMessages = [];
      let sawDelta = false;
      let threadId = null;
      let turnId = null;
      let latestUsage;
      let contextWindow;
      let firstEventAt = null;
      let firstTextAt = null;
      let initMs = 0;
      let sessionNewMs = 0;
      let submitMs = 0;
      let reasoningInfo = null;
      let selectedModel = config.model || "";
      let resolveTurn = null;
      let rejectTurn = null;
      const maxTotalMs = Math.max(timeoutMs * 2, timeoutMs);

      function buildTiming() {
        const completedAt = Date.now();
        return {
          startedAt,
          spawnMs,
          initMs,
          sessionNewMs,
          submitMs,
          firstEventAt,
          firstTextAt,
          completedAt,
          durationMs: completedAt - startedAt,
        };
      }

      const armIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => finish(new Error(`Codex app-server 空闲超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）。`), true),
          timeoutMs,
        );
        idleTimer.unref?.();
      };
      armIdleTimer();
      totalTimer = setTimeout(
        () => finish(new Error(`Codex app-server 总超时（${Math.max(1, Math.round(maxTotalMs / 1000))} 秒）。`), true),
        maxTotalMs,
      );
      totalTimer.unref?.();

      const onAbort = () => {
        if (!threadId || !turnId) {
          finish(new Error(CANCEL_MESSAGE), true);
          return;
        }
        try {
          connection.request("turn/interrupt", { threadId, turnId }, 5_000).catch(() => {});
        } catch {
          /* 忽略。 */
        }
        pendingCancelGrace = setTimeout(() => finish(new Error(CANCEL_MESSAGE), true), ACP_CANCEL_GRACE_MS);
        pendingCancelGrace.unref?.();
      };

      if (signal) signal.addEventListener("abort", onAbort, { once: true });

      function handleNotification(method, params) {
        if (threadId && params.threadId && params.threadId !== threadId) return;
        if (turnId && params.turnId && params.turnId !== turnId) return;
        armIdleTimer();

        if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
          const text = params.delta;
          const chunkBytes = Buffer.byteLength(text, "utf8");
          if (volume + chunkBytes > maxOutputBytes || deltaText.length + text.length > MAX_OUTPUT_CHARS) {
            finish(new Error("本机 Agent 输出过大。"), true);
            return;
          }
          const now = Date.now();
          if (firstEventAt === null) firstEventAt = now;
          if (firstTextAt === null) firstTextAt = now;
          volume += chunkBytes;
          deltaText += text;
          sawDelta = true;
          emit({ type: "text_delta", text });
          return;
        }
        if (method === "item/reasoning/summaryTextDelta" && typeof params.delta === "string") {
          if (firstEventAt === null) firstEventAt = Date.now();
          emit({ type: "thinking_delta", text: params.delta });
          return;
        }
        if (method === "item/completed" && params.item && typeof params.item === "object") {
          const item = params.item;
          if ((item.type === "agentMessage" || item.type === "agent_message") && typeof item.text === "string") {
            if (firstEventAt === null) firstEventAt = Date.now();
            completedMessages.push({
              text: item.text,
              phase: typeof item.phase === "string" ? item.phase : "",
            });
          }
          return;
        }
        if (method === "thread/tokenUsage/updated" && params.tokenUsage && typeof params.tokenUsage === "object") {
          const usagePayload = params.tokenUsage.total || params.tokenUsage.last;
          const parsedUsage = normalizeUsage(usagePayload);
          if (parsedUsage) latestUsage = parsedUsage;
          if (typeof params.tokenUsage.modelContextWindow === "number" && Number.isFinite(params.tokenUsage.modelContextWindow)) {
            contextWindow = params.tokenUsage.modelContextWindow;
          }
          return;
        }
        if (method === "turn/started") {
          if (firstEventAt === null) firstEventAt = Date.now();
          emit({ type: "phase", phase: "generating", label: "Codex 正在生成" });
          return;
        }
        if (method === "turn/completed" && params.turn && typeof params.turn === "object") {
          resolveTurn?.(params.turn);
        }
      }

      function finish(error, disposeConnection = false, output = null) {
        if (done) return;
        done = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (totalTimer) clearTimeout(totalTimer);
        if (pendingCancelGrace) clearTimeout(pendingCancelGrace);
        if (signal) signal.removeEventListener("abort", onAbort);
        activeConnections.delete(connection);
        try {
          connection.setActive(null);
        } catch {
          /* 忽略。 */
        }
        if (disposeConnection || ephemeral) connection.dispose();
        else releaseConnection(key, connection);
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve(output);
      }

      connection.setActive({
        onNotification: handleNotification,
        onGone: (error) => {
          const err = error instanceof Error ? error : new Error(String(error));
          if (rejectTurn) rejectTurn(err);
          finish(err, true);
        },
      });

      (async () => {
        try {
          const initStarted = Date.now();
          await connection.initialize();
          initMs = createdNew ? Date.now() - initStarted : 0;
          if (signal?.aborted) throw new Error(CANCEL_MESSAGE);

          const models = await connection.listModels().catch(() => []);
          const quota = await connection.readRateLimits().catch(() => connection.rateLimits);
          const matchedModel = selectedModel
            ? models.find((m) => m.id === selectedModel || m.model === selectedModel || m.id.toLowerCase() === selectedModel.toLowerCase())
            : models.find((m) => m.isDefault) || models[0];
          if (!selectedModel && matchedModel?.id) selectedModel = matchedModel.id;
          const supportedEfforts = matchedModel?.supportedReasoningEfforts ?? [];
          const defaultEffort = matchedModel?.defaultReasoningEffort ?? undefined;

          updateCapabilityCache("codex", "app-server", selectedModel, {
            models: models.length > 0 ? models.map((m) => m.id) : undefined,
            modelDetails: models.length > 0 ? models : undefined,
            reasoningEffort: {
              supported: supportedEfforts.length > 0,
              options: supportedEfforts,
              ...(defaultEffort ? { default: defaultEffort } : {}),
              note: supportedEfforts.length > 0
                ? "由 Codex app-server model/list 声明"
                : "模型未声明可选思考强度",
            },
            ...(quota ? { quota } : {}),
            capabilities: {
              supportsStreaming: true,
              supportsUsage: true,
              supportsQuota: true,
              supportsReasoningEffort: supportedEfforts.length > 0,
              supportsSessionReuse: true,
              supportsCancellation: true,
              supportsModelSelection: models.length > 0,
              supportsContextUsage: true,
              streamingMode: "delta",
              sessionReuseMode: "process",
            },
          });

          let appliedEffortParam;
          if (reasoningEffort && reasoningEffort !== "auto" && reasoningEffort !== "default") {
            const match = supportedEfforts.find((item) => item.toLowerCase() === reasoningEffort);
            if (match) {
              appliedEffortParam = match;
              reasoningInfo = {
                requested: reasoningEffort,
                supported: true,
                applied: match,
                options: supportedEfforts,
              };
            } else {
              reasoningInfo = {
                requested: reasoningEffort,
                supported: supportedEfforts.length > 0,
                applied: undefined,
                options: supportedEfforts,
                error: supportedEfforts.length > 0 ? "unsupported_value" : "unsupported",
              };
            }
          } else {
            reasoningInfo = {
              ...(reasoningEffort ? { requested: reasoningEffort } : {}),
              supported: supportedEfforts.length > 0,
              ...(defaultEffort ? { applied: defaultEffort } : {}),
              options: supportedEfforts,
            };
          }

          if (signal?.aborted) throw new Error(CANCEL_MESSAGE);
          emit({ type: "phase", phase: "session_ready", label: "创建 Codex 临时会话" });
          const threadStarted = Date.now();
          const threadRes = await connection.request("thread/start", {
            cwd: workArea,
            ephemeral: true,
            sandbox: "read-only",
            approvalPolicy: "never",
            ...(selectedModel ? { model: selectedModel } : {}),
          }, 30_000);
          sessionNewMs = Date.now() - threadStarted;
          threadId = threadRes?.thread?.id;
          if (typeof threadId !== "string" || !threadId) {
            throw new Error("Codex app-server 未返回 thread.id。");
          }

          const turnDone = new Promise((res, rej) => {
            resolveTurn = res;
            rejectTurn = rej;
          });

          if (signal?.aborted) throw new Error(CANCEL_MESSAGE);
          emit({ type: "phase", phase: "waiting_model", label: "请求已发送，等待 Codex" });
          const submitStarted = Date.now();
          const turnRes = await connection.request("turn/start", {
            threadId,
            input: [{ type: "text", text: prompt }],
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(appliedEffortParam ? { effort: appliedEffortParam } : {}),
          }, 30_000);
          submitMs = Date.now() - submitStarted;
          turnId = turnRes?.turn?.id ?? null;

          const turn = await turnDone;
          const status = typeof turn?.status === "string" ? turn.status : "completed";
          let content = deltaText;
          if (!sawDelta && completedMessages.length > 0) {
            const finals = completedMessages.filter((message) => message.phase === "final_answer");
            content = (finals.length > 0 ? finals[finals.length - 1] : completedMessages[completedMessages.length - 1]).text;
          }
          content = content.trim();
          const latestQuota = connection.rateLimits || codexQuotaCache;
          const capabilities = getCachedCapabilities("codex", "app-server", selectedModel).capabilities;

          if (status === "interrupted") {
            emit({ type: "phase", phase: "completed", label: "Codex 已取消" });
            finish(null, false, {
              content,
              stopReason: "cancelled",
              truncated: false,
              ...(latestUsage ? { usage: latestUsage } : {}),
              ...(contextWindow ? { contextWindow } : {}),
              ...(latestQuota ? { quota: latestQuota } : {}),
              kernelSessionId: threadId,
              kernel: "codex",
              mode: "app-server",
              model: selectedModel,
              capabilities,
              streamed: sawDelta,
              reasoning: reasoningInfo,
              timing: buildTiming(),
            });
            return;
          }
          if (status === "failed") {
            const errMsg = errorDetailOf(turn?.error) || "未知错误";
            const errInfo = String(turn?.error?.codexErrorInfo || "").toLowerCase();
            if (errInfo.includes("max_tokens") || errInfo.includes("output_limit")) {
              emit({ type: "phase", phase: "completed", label: "Codex 输出达到上限" });
              finish(null, false, {
                content,
                stopReason: "max_tokens",
                truncated: true,
                ...(latestUsage ? { usage: latestUsage } : {}),
                ...(contextWindow ? { contextWindow } : {}),
                ...(latestQuota ? { quota: latestQuota } : {}),
                kernelSessionId: threadId,
                kernel: "codex",
                mode: "app-server",
                model: selectedModel,
                capabilities,
                streamed: sawDelta,
                reasoning: reasoningInfo,
                timing: buildTiming(),
              });
              return;
            }
            throw new Error(`Codex app-server 运行失败：${errMsg}`);
          }
          if (!content) {
            throw new Error("Codex app-server 未返回正文。请检查登录状态和模型选择。");
          }
          emit({ type: "phase", phase: "completed", label: "Codex 输出完成" });
          finish(null, false, {
            content,
            stopReason: "end_turn",
            truncated: false,
            ...(latestUsage ? { usage: latestUsage } : {}),
            ...(contextWindow ? { contextWindow } : {}),
            ...(latestQuota ? { quota: latestQuota } : {}),
            kernelSessionId: threadId,
            kernel: "codex",
            mode: "app-server",
            model: selectedModel,
            capabilities,
            streamed: sawDelta,
            reasoning: reasoningInfo,
            timing: buildTiming(),
          });
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)), true);
        }
      })();
    });
  }

  function run(prompt, runOptions) {
    return runDetailed(prompt, runOptions).then((result) => {
      if (result?.stopReason === "cancelled") throw new Error(CANCEL_MESSAGE);
      return result.content;
    });
  }

  async function probeCapabilities(input) {
    const options = input && typeof input === "object" ? input : {};
    let tempDir = null;
    try {
      let config;
      let isEphemeral = false;
      if (options.preset) {
        tempDir = await mkdtemp(join(tmpdir(), "yanzhou-local-agent-probe-"));
        const built = await buildCandidateConfig({ ...options, allowChoose: false }, tempDir);
        if (built.cancelled) return { ok: false, error: "未选择可用的本机 Agent 内核。" };
        for (const file of built.files) await writeFile(file.path, file.content, "utf8");
        config = built.config;
        isEphemeral = true;
      } else {
        config = await current();
      }
      if (!config || typeof config.command !== "string" || !config.command) {
        return { ok: false, error: "请先配置本机 Agent 内核。" };
      }
      if (!(await fileExists(config.command))) {
        return { ok: false, error: `找不到本机 Agent 程序：${config.command}` };
      }
      const preset = config.preset || "custom";
      const mode = config.mode === "acp" ? "acp" : config.mode === "app-server" ? "app-server" : "cli";
      const effectiveModel = resolveEffectiveModel(config.model, options.model);
      if (mode === "cli") {
        const cached = getCachedCapabilities(preset, mode, effectiveModel);
        return {
          ok: true,
          preset,
          mode,
          model: effectiveModel,
          capabilities: presets.staticCapabilities(preset, mode),
          reasoningEffort: cached.reasoningEffort,
          ...(cached.models ? { models: cached.models } : {}),
        };
      }
      await mkdir(workArea, { recursive: true });
      const extraEnv = config.env && typeof config.env === "object" ? { ...config.env } : {};
      const key = await poolKey({ ...config, mode }, extraEnv);
      const pooled = isEphemeral ? null : acquireIdleConnection(key);
      const createdNew = pooled === null;
      const conn = pooled ?? (mode === "app-server"
        ? createCodexAppServerConnection({
            config: { ...config, mode },
            cwd: workArea,
            extraEnv,
            onGone: (c) => removeConnectionFromPool(key, c),
            onRateLimits: (quota) => {
              codexQuotaCache = quota;
              updateCapabilityCache("codex", "app-server", effectiveModel, { quota });
            },
          })
        : createAcpConnection({
            config: { ...config, mode },
            cwd: workArea,
            extraEnv,
            onGone: (c) => removeConnectionFromPool(key, c),
          }));

      activeConnections.add(conn);
      let ok = false;
      try {
        await conn.initialize();
        if (mode === "app-server") {
          const models = await conn.listModels().catch(() => []);
          const quota = await conn.readRateLimits().catch(() => conn.rateLimits);
          const matchedModel = effectiveModel
            ? models.find((m) => m.id === effectiveModel || m.model === effectiveModel || m.id.toLowerCase() === effectiveModel.toLowerCase())
            : models.find((m) => m.isDefault) || models[0];
          const targetModel = effectiveModel || matchedModel?.id || "";
          const supportedEfforts = matchedModel?.supportedReasoningEfforts ?? [];
          const defaultEffort = matchedModel?.defaultReasoningEffort ?? undefined;
          updateCapabilityCache("codex", "app-server", targetModel, {
            models: models.length > 0 ? models.map((m) => m.id) : undefined,
            modelDetails: models.length > 0 ? models : undefined,
            reasoningEffort: {
              supported: supportedEfforts.length > 0,
              options: supportedEfforts,
              ...(defaultEffort ? { default: defaultEffort } : {}),
              note: supportedEfforts.length > 0 ? "由 Codex app-server model/list 声明" : "模型未声明可选思考强度",
            },
            ...(quota ? { quota } : {}),
            capabilities: {
              supportsStreaming: true,
              supportsUsage: true,
              supportsQuota: true,
              supportsReasoningEffort: supportedEfforts.length > 0,
              supportsSessionReuse: true,
              supportsCancellation: true,
              supportsModelSelection: models.length > 0,
              supportsContextUsage: true,
              streamingMode: "delta",
              sessionReuseMode: "process",
            },
          });
          ok = true;
          const cached = getCachedCapabilities("codex", "app-server", targetModel);
          return {
            ok: true,
            preset: "codex",
            mode: "app-server",
            model: targetModel,
            capabilities: cached.capabilities,
            models: cached.models || [],
            modelDetails: cached.modelDetails || [],
            reasoningEffort: cached.reasoningEffort,
            ...(cached.quota ? { quota: cached.quota } : {}),
            reusedConnection: !createdNew,
          };
        }
        const session = await conn.request("session/new", { cwd: workArea, mcpServers: [] }, 30_000);
        if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
          throw new Error("本机 Agent 未返回 ACP 会话 ID。");
        }
        const summary = extractAcpConfigSummary(session);
        const targetModel = effectiveModel || summary.currentModel || "";
        updateCapabilityCache(preset, "acp", targetModel, {
          models: summary.models.length > 0 ? summary.models : undefined,
          modelDetails: summary.modelDetails.length > 0 ? summary.modelDetails : undefined,
          reasoningEffort: summary.reasoningEffort,
          capabilities: {
            supportsStreaming: true,
            supportsSessionReuse: true,
            supportsCancellation: true,
            supportsModelSelection: Boolean(summary.modelOption),
            supportsReasoningEffort: Boolean(summary.reasoningOption),
            streamingMode: "delta",
            sessionReuseMode: "process",
          },
        });
        ok = true;
        const cached = getCachedCapabilities(preset, "acp", targetModel);
        return {
          ok: true,
          preset,
          mode: "acp",
          model: targetModel,
          capabilities: cached.capabilities,
          models: cached.models || [],
          modelDetails: cached.modelDetails || [],
          reasoningEffort: cached.reasoningEffort,
          reusedConnection: !createdNew,
        };
      } finally {
        activeConnections.delete(conn);
        if (!ok || isEphemeral) conn.dispose();
        else releaseConnection(key, conn);
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function test(input) {
    let tempDir = null;
    try {
      const options = input && typeof input === "object" ? input : {};
      let config;
      let isEphemeral = false;
      if (options.preset) {
        // 绝不覆写 local-agent.json 或销毁现有连接池：使用临时目录构建候选配置。
        tempDir = await mkdtemp(join(tmpdir(), "yanzhou-local-agent-test-"));
        const built = await buildCandidateConfig({ ...options, allowChoose: false }, tempDir);
        if (built.cancelled) return { ok: false, error: "未选择可用的本机 Agent 内核。" };
        for (const file of built.files) await writeFile(file.path, file.content, "utf8");
        config = built.config;
        isEphemeral = true;
      } else {
        config = await current();
      }
      if (!config) return { ok: false, error: "请先配置本机 Agent 内核。" };
      const timeoutMs =
        Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
          ? Math.max(1000, Math.floor(options.timeoutMs))
          : PROBE_TIMEOUT_MS;
      const prompt = typeof options.prompt === "string" && options.prompt.trim() ? options.prompt : PROBE_PROMPT;
      const started = Date.now();
      const result = await runDetailed(prompt, {
        timeoutMs,
        signal: options.signal,
        model: options.model,
        reasoningEffort: options.reasoningEffort,
        ...(isEphemeral ? { ephemeralConfig: config } : {}),
        allowFallback: !options.mode && config.preset === "codex",
      });
      return {
        ok: true,
        text: result.content.slice(0, 500),
        ms: Date.now() - started,
        preset: result.kernel || config.preset,
        mode: result.mode || config.mode,
        label: config.label,
        model: result.model || config.model || "",
        stopReason: result.stopReason,
        truncated: result.truncated,
        ...(result.capabilities ? { capabilities: result.capabilities } : {}),
        ...(result.reasoning ? { reasoning: result.reasoning } : {}),
        ...(result.quota ? { quota: result.quota } : {}),
        ...(result.timing ? { timing: result.timing } : {}),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function discover() {
    const kernels = await presets.discoverKernels(process.env);
    return {
      kernels: kernels.map((kernel) => {
        const cacheEntry = capabilityCache.get(modeCacheKey(kernel.id, kernel.recommendedMode));
        if (!cacheEntry) return kernel;
        return {
          ...kernel,
          capabilities: cacheEntry.capabilities,
          ...(cacheEntry.models ? { models: cacheEntry.models } : {}),
          ...(cacheEntry.modelDetails ? { modelDetails: cacheEntry.modelDetails } : {}),
          ...(cacheEntry.reasoningEffort ? { reasoningEffort: cacheEntry.reasoningEffort } : {}),
          ...(kernel.id === "codex" && (cacheEntry.quota || codexQuotaCache)
            ? { quota: cacheEntry.quota || codexQuotaCache }
            : {}),
        };
      }),
    };
  }

  async function getQuota(options) {
    const refresh = Boolean(options && typeof options === "object" && options.refresh);
    const config = await current();
    if (!config || typeof config.preset !== "string" || !config.preset) {
      return { supported: false, source: "static", updatedAt: null };
    }

    if (config.preset === "codex") {
      if (codexQuotaCache) return codexQuotaCache;
      return { supported: false, source: "static", updatedAt: null };
    }

    if (config.preset === "antigravity" || config.preset === "opencode") {
      const command = typeof config.command === "string" ? config.command.trim() : "";
      const model = typeof config.model === "string" ? config.model.trim() : "";
      if (!command || !(await fileExists(command))) {
        return { supported: false, source: "static", reason: "内核程序不可用", updatedAt: null };
      }
      const cacheKey = `${config.preset}::${command}::${model}`;
      const cached = cliQuotaCache.get(cacheKey);
      const ttl = cached?.ok ? QUOTA_QUERY_TTL_MS : QUOTA_QUERY_ERROR_TTL_MS;
      if (!refresh && cached && Date.now() - cached.fetchedAt < ttl) {
        return cached.quota;
      }
      if (!refresh && cliQuotaInFlight.has(cacheKey)) {
        return cliQuotaInFlight.get(cacheKey);
      }
      const extraEnv = config.env && typeof config.env === "object" ? config.env : null;
      const promise = (async () => {
        try {
          if (config.preset === "antigravity") {
            const stdout = await runShortCliQuery(command, ["usage", "--json"], QUOTA_QUERY_TIMEOUT_MS, extraEnv);
            const parsed = parseAntigravityUsageOutput(stdout, model);
            const quota = parsed || { supported: false, source: "kernel", reason: "内核未返回额度数据", updatedAt: Date.now() };
            cliQuotaCache.set(cacheKey, { quota, fetchedAt: Date.now(), ok: Boolean(parsed) });
            return quota;
          }
          const stdout = await runShortCliQuery(command, ["stats", "--json", "--days", "1"], QUOTA_QUERY_TIMEOUT_MS, extraEnv);
          const parsed = parseOpencodeStatsOutput(stdout);
          const quota = parsed || { supported: false, source: "kernel", reason: "内核未返回统计数据", updatedAt: Date.now() };
          cliQuotaCache.set(cacheKey, { quota, fetchedAt: Date.now(), ok: Boolean(parsed) });
          return quota;
        } catch {
          const quota = {
            supported: false,
            source: "kernel",
            reason: config.preset === "antigravity" ? "额度查询暂不可用" : "用量统计暂不可用",
            updatedAt: Date.now(),
          };
          cliQuotaCache.set(cacheKey, { quota, fetchedAt: Date.now(), ok: false });
          return quota;
        } finally {
          cliQuotaInFlight.delete(cacheKey);
        }
      })();
      cliQuotaInFlight.set(cacheKey, promise);
      return promise;
    }

    return { supported: false, source: "static", updatedAt: null };
  }

  function getPoolSize() {
    return [...acpPool.values()].reduce((sum, entries) => sum + entries.length, 0);
  }

  function getDiagnostics() {
    const pidSet = new Set();
    for (const entries of acpPool.values()) {
      for (const entry of entries) {
        if (entry.connection?.alive && typeof entry.connection.pid === "number") {
          pidSet.add(entry.connection.pid);
        }
      }
    }
    for (const item of activeConnections) {
      if (typeof item?.pid === "number") pidSet.add(item.pid);
    }
    return {
      poolSize: getPoolSize(),
      activeChildren: activeConnections.size,
      pids: [...pidSet],
      activePreset,
      activeMode,
      lastTiming,
      recentLatencies: recentLatencies.slice(),
    };
  }

  return {
    discover,
    configure,
    status,
    run,
    runDetailed,
    test,
    probe: test,
    probeCapabilities,
    getQuota,
    getDiagnostics,
    dispose: disposePool,
    getPoolSize,
  };
}

module.exports = {
  createLocalAgent,
  extractCliText,
  extractCliResult,
  normalizeCodexRateLimits,
  parseAntigravityUsageOutput,
  parseOpencodeStatsOutput,
};
