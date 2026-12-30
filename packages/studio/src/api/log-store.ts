import { appendFile, mkdir, readFile, rename, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Studio 统一结构化日志。
 *
 * 写入方：Studio 服务端、API 请求、Pipeline（通过 logger sink）、后台任务、
 * 本机 Agent 调用、作品读写、SSE/启动异常。读取方：/api/v1/logs 与日志页面。
 * 内存环形缓冲提供最新记录，NDJSON 文件提供重启后的历史；两者共用同一序号。
 * 只保存诊断所需的必要字段：不记录请求正文、Prompt、作品正文、密钥或登录凭据。
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogSource =
  | "studio"
  | "api"
  | "pipeline"
  | "agent"
  | "task"
  | "book"
  | "sse"
  | "desktop"
  | "startup"
  | "updater";

export interface StructuredLogEntry {
  readonly seq: number;
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly module: string;
  readonly source: LogSource;
  readonly message: string;
  readonly bookId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly phase?: string;
  readonly durationMs?: number;
  readonly code?: string;
}

export interface LogInput {
  readonly level?: LogLevel;
  readonly module?: string;
  readonly source?: LogSource;
  readonly message: string;
  readonly bookId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly phase?: string;
  readonly durationMs?: number;
  readonly code?: string;
  readonly timestamp?: string;
}

export interface LogQuery {
  readonly limit?: number;
  readonly level?: LogLevel | ReadonlyArray<LogLevel>;
  readonly minLevel?: LogLevel;
  readonly module?: string;
  readonly bookId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly code?: string;
  readonly q?: string;
  readonly since?: number;
  readonly until?: number;
  readonly beforeSeq?: number;
  readonly afterSeq?: number;
}

export interface LogQueryResult {
  readonly entries: ReadonlyArray<StructuredLogEntry>;
  readonly total: number;
  readonly nextSeq: number;
  readonly truncated: boolean;
  readonly persisted: boolean;
}

export interface StudioLogStore {
  init(): Promise<void>;
  append(input: LogInput): StructuredLogEntry;
  query(filter?: LogQuery): LogQueryResult;
  clear(): Promise<void>;
  subscribe(listener: (entry: StructuredLogEntry) => void): () => void;
  /** 仅用于诊断/测试。 */
  stats(): { readonly entries: number; readonly seq: number; readonly filePath: string; readonly writeErrors: number };
  flush(): Promise<void>;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_MESSAGE_CHARS = 2000;
const DEFAULT_MAX_ENTRIES = 3000;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_ROTATED_FILES = 3;
const LOG_DIR = join(".inkos", "logs");
const LOG_FILE = "studio.ndjson";

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[已隐藏私钥]"],
  [/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[已隐藏]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [已隐藏]"],
  [/\b((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|secret|authorization|x-yanzhou-session|x-api-key)\s*["']?\s*[:=]\s*["']?)([^\s"',;}]{4,})/gi, "$1[已隐藏]"],
  [/([?&](?:token|key|api_key|apikey|access_token|secret|password)=)[^&\s#]+/gi, "$1[已隐藏]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[邮箱已隐藏]"],
];

export function redactLogText(value: unknown, limit = MAX_MESSAGE_CHARS): string {
  let text = typeof value === "string" ? value : String(value ?? "");
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (text.length > limit) text = `${text.slice(0, limit)}…`;
  return text;
}

function normalizeLevel(value: unknown): LogLevel {
  if (value === "debug" || value === "info" || value === "warn" || value === "error") return value;
  if (value === "warning") return "warn";
  return "info";
}

function normalizeModule(value: unknown): string {
  if (typeof value !== "string") return "studio";
  const cleaned = value.trim().replace(/[^\w./:-]/g, "").slice(0, 60);
  return cleaned || "studio";
}

function isStructuredEntry(value: unknown): value is StructuredLogEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<StructuredLogEntry>;
  return typeof entry.seq === "number" && typeof entry.timestamp === "string" && typeof entry.message === "string"
    && typeof entry.level === "string" && typeof entry.module === "string";
}

function matchesLevel(entryLevel: LogLevel, filter: LogQuery): boolean {
  if (filter.level) {
    const levels = Array.isArray(filter.level) ? filter.level : [filter.level];
    if (!levels.includes(entryLevel)) return false;
  }
  if (filter.minLevel && LEVEL_WEIGHT[entryLevel] < LEVEL_WEIGHT[filter.minLevel]) return false;
  return true;
}

export function createStudioLogStore(options: {
  readonly root: string;
  readonly maxEntries?: number;
  readonly maxFileBytes?: number;
  readonly maxRotatedFiles?: number;
}): StudioLogStore {
  const maxEntries = Math.max(100, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const maxFileBytes = Math.max(64 * 1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
  const maxRotatedFiles = Math.max(0, options.maxRotatedFiles ?? DEFAULT_MAX_ROTATED_FILES);
  const logDir = join(options.root, LOG_DIR);
  const filePath = join(logDir, LOG_FILE);
  const ring: StructuredLogEntry[] = [];
  const listeners = new Set<(entry: StructuredLogEntry) => void>();
  let seq = 0;
  let initialized: Promise<void> | null = null;
  let writeQueue: Promise<void> = Promise.resolve();
  let writeErrors = 0;
  let persisted = false;
  let fileBytes = 0;

  async function rotateIfNeeded(incomingBytes: number): Promise<void> {
    try {
      const info = await stat(filePath);
      fileBytes = info.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        fileBytes = 0;
        return;
      }
      throw error;
    }
    if (fileBytes + incomingBytes <= maxFileBytes) return;
    // 轮转：studio.ndjson → .1 → .2 → …，最多保留 maxRotatedFiles 份。
    for (let index = maxRotatedFiles; index >= 1; index -= 1) {
      const from = index === 1 ? filePath : `${filePath}.${index - 1}`;
      const to = `${filePath}.${index}`;
      await rename(from, to).catch((error: NodeJS.ErrnoException) => {
        if (error?.code !== "ENOENT") throw error;
      });
    }
    if (maxRotatedFiles === 0) await truncate(filePath, 0);
    fileBytes = 0;
  }

  function enqueueWrite(entry: StructuredLogEntry): void {
    const line = `${JSON.stringify(entry)}\n`;
    writeQueue = writeQueue.catch(() => undefined).then(async () => {
      try {
        await mkdir(logDir, { recursive: true });
        await rotateIfNeeded(Buffer.byteLength(line, "utf8"));
        await appendFile(filePath, line, "utf8");
        persisted = true;
      } catch {
        writeErrors += 1;
        persisted = false;
      }
    });
  }

  function append(input: LogInput): StructuredLogEntry {
    const level = normalizeLevel(input.level);
    const entry: StructuredLogEntry = {
      seq: ++seq,
      timestamp: typeof input.timestamp === "string" && input.timestamp ? input.timestamp : new Date().toISOString(),
      level,
      module: normalizeModule(input.module),
      source: input.source ?? "studio",
      message: redactLogText(input.message),
      ...(input.bookId ? { bookId: String(input.bookId).slice(0, 80) } : {}),
      ...(input.taskId ? { taskId: String(input.taskId).slice(0, 120) } : {}),
      ...(input.sessionId ? { sessionId: String(input.sessionId).slice(0, 120) } : {}),
      ...(input.phase ? { phase: String(input.phase).slice(0, 60) } : {}),
      ...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
        ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
        : {}),
      ...(input.code ? { code: String(input.code).slice(0, 80) } : {}),
    };
    ring.push(entry);
    if (ring.length > maxEntries) ring.splice(0, ring.length - maxEntries);
    // 写盘按 80ms 合并批量追加：日志风暴（进度/API 调试）不会放大成逐条 appendFile，
    // 也避免测试与短生命周期进程退出时留下未完成的文件句柄。
    pendingLines.push(entry);
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        flushPending();
      }, 80);
      flushTimer.unref?.();
    }
    for (const listener of listeners) {
      try {
        listener(entry);
      } catch {
        // 监听器失败不影响日志写入。
      }
    }
    return entry;
  }

  async function hydrate(): Promise<void> {
    await mkdir(logDir, { recursive: true }).catch(() => undefined);
    let content: string;
    try {
      content = await readFile(filePath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        persisted = false;
        return;
      }
      throw error;
    }
    persisted = true;
    fileBytes = Buffer.byteLength(content, "utf8");
    const lines = content.split("\n").filter((line) => line.trim());
    const restored: StructuredLogEntry[] = [];
    for (const line of lines) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (isStructuredEntry(parsed)) restored.push(parsed);
      } catch {
        // 损坏的历史行直接跳过；不伪造记录。
      }
    }
    // 只保留最近的 maxEntries 条用于页面查询；更早记录仍在文件中。
    const kept = restored.slice(-maxEntries);
    ring.length = 0;
    ring.push(...kept);
    seq = kept.reduce((max, entry) => Math.max(max, entry.seq), 0);
  }

  const pendingLines: StructuredLogEntry[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  function flushPending(): void {
    if (pendingLines.length === 0) return;
    const batch = pendingLines.splice(0, pendingLines.length);
    const text = batch.map((entry) => `${JSON.stringify(entry)}\n`).join("");
    writeQueue = writeQueue.catch(() => undefined).then(async () => {
      try {
        await mkdir(logDir, { recursive: true });
        await rotateIfNeeded(Buffer.byteLength(text, "utf8"));
        await appendFile(filePath, text, "utf8");
        persisted = true;
      } catch {
        writeErrors += 1;
        persisted = false;
      }
    });
  }

  function init(): Promise<void> {
    if (!initialized) {
      initialized = hydrate().catch((error) => {
        // 读取失败不静默：把错误状态留给 query() 抛出，并重置以便重试。
        initialized = null;
        throw error;
      });
    }
    return initialized;
  }

  function query(filter: LogQuery = {}): LogQueryResult {
    const limit = Math.min(1000, Math.max(1, Math.floor(filter.limit ?? 200)));
    const fresh = ring.slice();
    const cutoff = fresh.length > 0 ? fresh[fresh.length - 1]!.seq : 0;
    let matched = fresh.filter((entry) => {
      if (!matchesLevel(entry.level, filter)) return false;
      if (filter.module && entry.module !== filter.module) return false;
      if (filter.bookId && entry.bookId !== filter.bookId) return false;
      if (filter.taskId && entry.taskId !== filter.taskId) return false;
      if (filter.sessionId && entry.sessionId !== filter.sessionId) return false;
      if (filter.code && entry.code !== filter.code) return false;
      if (typeof filter.since === "number" && Date.parse(entry.timestamp) < filter.since) return false;
      if (typeof filter.until === "number" && Date.parse(entry.timestamp) > filter.until) return false;
      if (typeof filter.beforeSeq === "number" && entry.seq >= filter.beforeSeq) return false;
      if (typeof filter.afterSeq === "number" && entry.seq <= filter.afterSeq) return false;
      if (filter.q) {
        const needle = filter.q.toLowerCase();
        const haystack = `${entry.message} ${entry.module} ${entry.phase ?? ""} ${entry.taskId ?? ""} ${entry.sessionId ?? ""} ${entry.bookId ?? ""} ${entry.code ?? ""}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
    const total = matched.length;
    if (matched.length > limit) matched = matched.slice(-limit);
    return {
      entries: matched,
      total,
      nextSeq: cutoff,
      truncated: total > matched.length,
      persisted,
    };
  }

  async function clear(): Promise<void> {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingLines.length = 0;
    await writeQueue.catch(() => undefined);
    ring.length = 0;
    writeQueue = writeQueue.catch(() => undefined).then(async () => {
      await mkdir(logDir, { recursive: true });
      await writeFile(filePath, "", "utf8");
      fileBytes = 0;
      persisted = false;
    });
    await writeQueue;
  }

  function subscribe(listener: (entry: StructuredLogEntry) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function flush(): Promise<void> {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushPending();
    await writeQueue.catch(() => undefined);
  }

  return {
    init,
    append,
    query,
    clear,
    subscribe,
    stats: () => ({ entries: ring.length, seq, filePath, writeErrors }),
    flush,
  };
}

/** 解析 /logs 查询参数（保持 HTTP 层简单、可测试）。 */
export function parseLogQuery(searchParams: URLSearchParams): LogQuery {
  const parseNumber = (key: string): number | undefined => {
    const raw = searchParams.get(key);
    if (!raw) return undefined;
    if (key === "since" || key === "until") {
      const numeric = Number(raw);
      if (Number.isFinite(numeric)) return numeric;
      const parsed = Date.parse(raw);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  };
  const levels = (searchParams.get("level") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  const level = levels.length === 0 ? undefined : levels.length === 1 ? levels[0] as LogLevel : levels as LogLevel[];
  return {
    limit: parseNumber("limit"),
    level,
    minLevel: (searchParams.get("minLevel") as LogLevel | null) ?? undefined,
    module: searchParams.get("module") || undefined,
    bookId: searchParams.get("bookId") || undefined,
    taskId: searchParams.get("taskId") || undefined,
    sessionId: searchParams.get("sessionId") || undefined,
    code: searchParams.get("code") || undefined,
    q: searchParams.get("q") || undefined,
    since: parseNumber("since"),
    until: parseNumber("until"),
    beforeSeq: parseNumber("beforeSeq"),
    afterSeq: parseNumber("afterSeq"),
  };
}
