import { tr } from "../lib/app-language";

/**
 * 日志页的纯函数状态层：类型、去重合并、筛选、查询串构造、时间与文本格式化。
 * 不依赖 React / DOM，便于单测（log-viewer-state.test.ts）。
 */

export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** 单次历史请求条数（与服务端默认值一致）。 */
export const HISTORY_LIMIT = 200;
/** 实时 + 默认窗口的渲染上限。 */
export const MAX_RENDERED_ENTRIES = 500;
/** “加载更早”后可扩展到本地上限；达到后不再继续翻页。 */
export const MAX_HISTORY_ENTRIES = 2000;
/** 单次默认 DOM 渲染条数上限；超过时提供“显示更早行”按钮保证流畅滚动。 */
export const MAX_INITIAL_VISIBLE_ROWS = 300;
/** 关键词 / 任务 ID 等筛选输入的防抖时长。 */
export const QUERY_DEBOUNCE_MS = 250;

export interface LogEntry {
  readonly seq: number;
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly module: string;
  readonly source: string;
  readonly message: string;
  readonly bookId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly phase?: string;
  readonly durationMs?: number;
  readonly code?: string;
}

export interface LogsStats {
  readonly ring: number;
  readonly writeErrors: number;
}

export interface LogsResponse {
  readonly entries: ReadonlyArray<LogEntry>;
  readonly total: number;
  readonly nextSeq: number;
  readonly truncated: boolean;
  readonly persisted: boolean;
  readonly instanceId?: string;
  readonly stats?: LogsStats;
}

export interface LogFilters {
  readonly q: string;
  /** 空数组 = 全部等级；四个全选也归一化为空数组。 */
  readonly levels: ReadonlyArray<LogLevel>;
  readonly module: string;
  readonly taskId: string;
  readonly since: number | null;
  readonly until: number | null;
  readonly bookId?: string;
  readonly sessionId?: string;
}

export const EMPTY_LOG_FILTERS: LogFilters = {
  q: "",
  levels: [],
  module: "",
  taskId: "",
  since: null,
  until: null,
};

export interface LogQueryOptions {
  readonly limit?: number;
  readonly beforeSeq?: number;
  readonly afterSeq?: number;
}

/** 与 hooks/use-sse 的 SSEMessage 结构兼容（只取所需字段）。 */
export interface LogSSEMessageLike {
  readonly event: string;
  readonly data: unknown;
}

export type TimePreset = "all" | "5m" | "1h";

export type LogListStateKind = "loading" | "error" | "empty" | "filtered-empty" | "list";

// ── 校验与解析 ───────────────────────────────────────────────────────────────

export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && (LOG_LEVELS as ReadonlyArray<string>).includes(value);
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * 把未知值解析为一条结构化日志；缺少 seq/timestamp/level/module/message 即拒绝。
 * SSE payload 与 GET /logs 的 entries 都经过这里，避免坏数据破坏排序与去重。
 */
export function parseLogEntry(value: unknown): LogEntry | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const { seq, timestamp, level, module, message } = record;
  if (typeof seq !== "number" || !Number.isFinite(seq)) return null;
  if (typeof timestamp !== "string" || typeof module !== "string" || typeof message !== "string") return null;
  if (!isLogLevel(level)) return null;
  const source = typeof record.source === "string" ? record.source : "";
  const durationMs = record.durationMs;
  const bookId = optionalString(record, "bookId");
  const taskId = optionalString(record, "taskId");
  const sessionId = optionalString(record, "sessionId");
  const phase = optionalString(record, "phase");
  const code = optionalString(record, "code");
  return {
    seq,
    timestamp,
    level,
    module,
    source,
    message,
    ...(bookId ? { bookId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(phase ? { phase } : {}),
    ...(typeof durationMs === "number" && Number.isFinite(durationMs) ? { durationMs } : {}),
    ...(code ? { code } : {}),
  };
}

export function isLogEntry(value: unknown): value is LogEntry {
  return parseLogEntry(value) !== null;
}

/**
 * 解析 GET /logs 响应。响应形状不对时抛错——调用方必须显示失败，而不是当成空列表。
 */
export function parseLogsResponse(value: unknown): LogsResponse {
  if (!value || typeof value !== "object") {
    throw new Error(tr("读取日志失败：服务端返回了无法解析的数据", "Failed to load logs: the server returned an unreadable response"));
  }
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.entries)) {
    throw new Error(tr("读取日志失败：服务端响应缺少 entries 列表", "Failed to load logs: the response has no entries list"));
  }
  const entries: LogEntry[] = [];
  for (const raw of record.entries) {
    const entry = parseLogEntry(raw);
    if (entry) entries.push(entry);
  }
  const numeric = (field: unknown, fallback: number): number => (
    typeof field === "number" && Number.isFinite(field) ? field : fallback
  );
  const maxSeq = entries.reduce((max, entry) => Math.max(max, entry.seq), 0);
  const statsRecord = record.stats && typeof record.stats === "object"
    ? record.stats as Record<string, unknown>
    : null;
  const instanceId = optionalString(record, "instanceId");
  return {
    entries,
    total: numeric(record.total, entries.length),
    nextSeq: numeric(record.nextSeq, maxSeq),
    truncated: record.truncated === true,
    persisted: record.persisted === true,
    ...(instanceId ? { instanceId } : {}),
    ...(statsRecord
      ? {
          stats: {
            ring: numeric(statsRecord.ring, entries.length),
            writeErrors: numeric(statsRecord.writeErrors, 0),
          },
        }
      : {}),
  };
}

// ── SSE 增量与合并去重 ───────────────────────────────────────────────────────

/** 当前 SSE 缓冲中最新的日志 seq；没有日志事件时为 0。 */
export function latestLogSeq(messages: ReadonlyArray<LogSSEMessageLike>): number {
  let latest = 0;
  for (const message of messages) {
    if (message.event !== "log") continue;
    const entry = parseLogEntry(message.data);
    if (entry && entry.seq > latest) latest = entry.seq;
  }
  return latest;
}

/**
 * 从 SSE 缓冲中取出行 seq 大于 cursor 的日志事件，按 seq 去重并升序返回。
 * nextCursor 只会前进，不会因为缓冲裁剪回退。
 */
export function extractNewLogs(
  messages: ReadonlyArray<LogSSEMessageLike>,
  cursor: number,
): { readonly entries: ReadonlyArray<LogEntry>; readonly nextCursor: number } {
  const bySeq = new Map<number, LogEntry>();
  let nextCursor = cursor;
  for (const message of messages) {
    if (message.event !== "log") continue;
    const entry = parseLogEntry(message.data);
    if (!entry || entry.seq <= cursor) continue;
    bySeq.set(entry.seq, entry);
    if (entry.seq > nextCursor) nextCursor = entry.seq;
  }
  const entries = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return { entries, nextCursor };
}

/**
 * 合并两份日志：按 seq 去重（incoming 覆盖同 seq 的 existing），按 seq 升序，
 * 超过 limit 时只保留最新的 limit 条。
 */
export function mergeLogEntries(
  existing: ReadonlyArray<LogEntry>,
  incoming: ReadonlyArray<LogEntry>,
  limit: number = MAX_RENDERED_ENTRIES,
): LogEntry[] {
  const bySeq = new Map<number, LogEntry>();
  for (const entry of existing) bySeq.set(entry.seq, entry);
  for (const entry of incoming) bySeq.set(entry.seq, entry);
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const safeLimit = Math.max(1, Math.floor(limit));
  return merged.length > safeLimit ? merged.slice(merged.length - safeLimit) : merged;
}

// ── 筛选 ─────────────────────────────────────────────────────────────────────

export function normalizeLogLevels(levels: ReadonlyArray<LogLevel>): LogLevel[] {
  const selected = new Set<LogLevel>(levels.filter(isLogLevel));
  const ordered = LOG_LEVELS.filter((level) => selected.has(level));
  // 全选与全不选都等价于“全部等级”，统一为空数组，查询串里省略 level。
  return ordered.length === 0 || ordered.length === LOG_LEVELS.length ? [] : ordered;
}

export function isLevelEnabled(levels: ReadonlyArray<LogLevel>, level: LogLevel): boolean {
  const normalized = normalizeLogLevels(levels);
  return normalized.length === 0 || normalized.includes(level);
}

/** 等级多选切换：空数组代表全部；不会产生“一个都没选”的无效状态。 */
export function toggleLogLevel(
  current: ReadonlyArray<LogLevel>,
  level: LogLevel,
): LogLevel[] {
  const active: ReadonlyArray<LogLevel> = normalizeLogLevels(current).length === 0
    ? LOG_LEVELS
    : normalizeLogLevels(current);
  const next = active.includes(level)
    ? active.filter((item) => item !== level)
    : LOG_LEVELS.filter((item) => active.includes(item) || item === level);
  return normalizeLogLevels(next);
}

export function hasActiveLogFilters(filters: LogFilters): boolean {
  return filters.q.trim() !== ""
    || filters.module.trim() !== ""
    || filters.taskId.trim() !== ""
    || Boolean(filters.bookId?.trim())
    || Boolean(filters.sessionId?.trim())
    || normalizeLogLevels(filters.levels).length > 0
    || filters.since !== null
    || filters.until !== null;
}

/** 与服务端 log-store.query 的匹配规则保持一致，保证本地实时日志与历史日志筛选结果一致。 */
export function matchesLogFilters(entry: LogEntry, filters: LogFilters): boolean {
  if (!isLevelEnabled(filters.levels, entry.level)) return false;
  const module = filters.module.trim();
  if (module && entry.module !== module) return false;
  const taskId = filters.taskId.trim();
  if (taskId && entry.taskId !== taskId) return false;
  const bookId = filters.bookId?.trim();
  if (bookId && entry.bookId !== bookId) return false;
  const sessionId = filters.sessionId?.trim();
  if (sessionId && entry.sessionId !== sessionId) return false;
  if (filters.since !== null && Date.parse(entry.timestamp) < filters.since) return false;
  if (filters.until !== null && Date.parse(entry.timestamp) > filters.until) return false;
  const q = filters.q.trim().toLowerCase();
  if (q) {
    // 顺序与 server.ts 的 haystack 保持一致。
    const haystack = `${entry.message} ${entry.module} ${entry.phase ?? ""} ${entry.taskId ?? ""} ${entry.sessionId ?? ""} ${entry.bookId ?? ""} ${entry.code ?? ""}`.toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

export function filterLogEntries(
  entries: ReadonlyArray<LogEntry>,
  filters: LogFilters,
): LogEntry[] {
  return entries.filter((entry) => matchesLogFilters(entry, filters));
}

export function collectLogModules(entries: ReadonlyArray<LogEntry>): string[] {
  const modules = new Set<string>();
  for (const entry of entries) {
    const module = entry.module.trim();
    if (module) modules.add(module);
  }
  return [...modules].sort((a, b) => a.localeCompare(b));
}

export function collectLogTaskIds(entries: ReadonlyArray<LogEntry>): string[] {
  const ids = new Set<string>();
  for (const entry of entries) {
    const taskId = entry.taskId?.trim();
    if (taskId) ids.add(taskId);
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}

export function countLogLevels(entries: ReadonlyArray<LogEntry>): Record<LogLevel, number> {
  const counts: Record<LogLevel, number> = { error: 0, warn: 0, info: 0, debug: 0 };
  for (const entry of entries) counts[entry.level] += 1;
  return counts;
}

// ── 查询串与时间范围 ─────────────────────────────────────────────────────────

/** 构造 GET /api/v1/logs 的查询串（不带前导 ?）。 */
export function buildLogsQuery(filters: LogFilters, options: LogQueryOptions = {}): string {
  const params = new URLSearchParams();
  const requestedLimit = options.limit ?? HISTORY_LIMIT;
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(1000, Math.max(1, Math.floor(requestedLimit)))
    : HISTORY_LIMIT;
  params.set("limit", String(limit));

  const levels = normalizeLogLevels(filters.levels);
  if (levels.length > 0) params.set("level", levels.join(","));

  const module = filters.module.trim();
  if (module) params.set("module", module);
  const taskId = filters.taskId.trim();
  if (taskId) params.set("taskId", taskId);
  const bookId = filters.bookId?.trim();
  if (bookId) params.set("bookId", bookId);
  const sessionId = filters.sessionId?.trim();
  if (sessionId) params.set("sessionId", sessionId);
  const q = filters.q.trim();
  if (q) params.set("q", q);

  if (filters.since !== null && Number.isFinite(filters.since)) {
    params.set("since", String(Math.floor(filters.since)));
  }
  if (filters.until !== null && Number.isFinite(filters.until)) {
    params.set("until", String(Math.floor(filters.until)));
  }
  if (options.beforeSeq !== undefined && Number.isFinite(options.beforeSeq)) {
    params.set("beforeSeq", String(Math.floor(options.beforeSeq)));
  }
  if (options.afterSeq !== undefined && Number.isFinite(options.afterSeq)) {
    params.set("afterSeq", String(Math.floor(options.afterSeq)));
  }
  return params.toString();
}

/** 快捷时间范围对应的 since 起点（毫秒）；“全部”返回 null。 */
export function presetSince(preset: TimePreset, now: number = Date.now()): number | null {
  if (preset === "5m") return now - 5 * 60_000;
  if (preset === "1h") return now - 60 * 60_000;
  return null;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad3(value: number): string {
  return String(value).padStart(3, "0");
}

/** 把本地时间毫秒格式化为 datetime-local 输入框可用的 `YYYY-MM-DDTHH:mm:ss`。 */
export function toLocalDateTimeInput(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** 解析 datetime-local 输入值为本地时间毫秒；非法日期返回 null（不做静默修正）。 */
export function parseLocalDateTimeInput(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const millisecond = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, second, millisecond);
  // 拒绝 2 月 31 日这类会被 Date 自动进位的输入。
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
    || date.getHours() !== hour
    || date.getMinutes() !== minute
    || date.getSeconds() !== second
  ) {
    return null;
  }
  return date.getTime();
}

// ── 展示格式化 ───────────────────────────────────────────────────────────────

function isValidDate(date: Date): boolean {
  return !Number.isNaN(date.getTime());
}

/** 行内时间：当天显示 `HH:mm:ss.SSS`，跨天补充 `MM-DD`，跨年补充完整日期。 */
export function formatLogTime(timestamp: string, now: Date = new Date()): string {
  const date = new Date(timestamp);
  if (!isValidDate(date)) return timestamp || "—";
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
    return time;
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}

/** 完整本地时间 `YYYY-MM-DD HH:mm:ss.SSS`，用于 title 与文本导出。 */
export function formatFullLogTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (!isValidDate(date)) return timestamp || "—";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}

/** 耗时：<1s 显示 ms，<60s 显示秒，否则显示分秒。 */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

/** 长 ID 的短摘要（完整值通过 title 悬浮展示）。 */
export function shortLogRef(value: string, maxLength: number = 20): string {
  if (value.length <= maxLength) return value;
  const head = Math.max(4, Math.ceil((maxLength - 1) * 0.6));
  const tail = Math.max(3, maxLength - 1 - head);
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** 单条日志的文本行（.txt 导出 / 剪贴板）。 */
export function formatLogLine(entry: LogEntry): string {
  const meta: string[] = [];
  if (entry.phase) meta.push(`phase=${entry.phase}`);
  if (entry.bookId) meta.push(`bookId=${entry.bookId}`);
  if (entry.taskId) meta.push(`taskId=${entry.taskId}`);
  if (entry.sessionId) meta.push(`sessionId=${entry.sessionId}`);
  if (entry.code) meta.push(`code=${entry.code}`);
  if (entry.durationMs !== undefined) meta.push(`durationMs=${entry.durationMs}`);
  const head = `${formatFullLogTime(entry.timestamp)} ${entry.level.toUpperCase().padEnd(5)} #${entry.seq} [${entry.module}]`;
  const tail = [meta.length > 0 ? `(${meta.join(" ")})` : "", entry.message].filter(Boolean).join(" ");
  return `${head} ${tail}`;
}

/** 序列化当前可见日志：JSON 为标准日志数组，TXT 为逐行文本。 */
export function serializeLogEntries(
  entries: ReadonlyArray<LogEntry>,
  format: "json" | "txt",
): string {
  if (format === "json") return `${JSON.stringify(entries, null, 2)}\n`;
  if (entries.length === 0) return "";
  return `${entries.map(formatLogLine).join("\n")}\n`;
}

/** 导出文件名：studio-logs-YYYYMMDD-HHmmss.<ext>（本地时间）。 */
export function buildExportFilename(format: "json" | "txt", now: Date = new Date()): string {
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `studio-logs-${stamp}.${format}`;
}

/**
 * 列表展示状态：只有请求成功、没有报错、不在加载且确实无数据时才显示空态；
 * 无筛选条件显示“暂无日志”，有筛选条件显示“没有符合筛选条件的日志”。
 */
export function classifyLogListState(input: {
  readonly loading: boolean;
  readonly hasLoaded: boolean;
  readonly error: string | null;
  readonly visibleCount: number;
  readonly hasActiveFilters: boolean;
}): LogListStateKind {
  if (input.error) return "error";
  if (input.loading && (!input.hasLoaded || input.visibleCount === 0)) return "loading";
  if (input.visibleCount > 0) return "list";
  return input.hasActiveFilters ? "filtered-empty" : "empty";
}
