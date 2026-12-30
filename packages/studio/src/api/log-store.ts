import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, stat, truncate, unlink, writeFile } from "node:fs/promises";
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
  readonly instanceId: string;
}

export interface StudioLogStore {
  readonly instanceId: string;
  init(): Promise<void>;
  append(input: LogInput): StructuredLogEntry;
  query(filter?: LogQuery): LogQueryResult;
  clear(): Promise<void>;
  subscribe(listener: (entry: StructuredLogEntry) => void): () => void;
  /** 仅用于诊断/测试。 */
  stats(): {
    readonly instanceId: string;
    readonly entries: number;
    readonly seq: number;
    readonly filePath: string;
    readonly writeErrors: number;
    readonly pending: number;
    readonly persisted: boolean;
  };
  flush(): Promise<void>;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_MESSAGE_CHARS = 2000;
const DEFAULT_MAX_ENTRIES = 3000;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_ROTATED_FILES = 3;
const LOG_DIR = join(".inkos", "logs");
const LOG_FILE = "studio.ndjson";
const SEQ_META_FILE = "studio.meta.json";
const MAX_PENDING_RETRY_LINES = 500;
const MAX_FLUSH_RETRIES = 3;
const VALID_LOG_LEVELS = new Set<LogLevel>(["debug", "info", "warn", "error"]);

const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[已隐藏私钥]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[已隐藏JWT]"],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, "AIza[已隐藏]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[已隐藏Token]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[已隐藏AK]"],
  [/\bhf_[A-Za-z0-9]{20,}\b/g, "hf_[已隐藏]"],
  [/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-[已隐藏]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [已隐藏]"],
  [/\b((?:set-cookie|cookie|x-auth-token|x-access-token|x-goog-api-key|anthropic-api-key|client_secret|private_key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|secret|authorization|x-yanzhou-session|x-api-key)\s*["']?\s*[:=]\s*["']?)([^\s"',;}]{4,})/gi, "$1[已隐藏]"],
  [/([?&](?:token|key|api_key|apikey|access_token|secret|password|client_secret)=)[^&\s#]+/gi, "$1[已隐藏]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[邮箱已隐藏]"],
];

function sanitizeMetaValue(value: unknown, limit: number): string {
  return redactLogText(value, limit).replace(/[\u0000-\u001f\u007f]/g, "");
}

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
  const instanceId = randomUUID();
  const logDir = join(options.root, LOG_DIR);
  const filePath = join(logDir, LOG_FILE);
  const metaPath = join(logDir, SEQ_META_FILE);
  const ring: StructuredLogEntry[] = [];
  const preHydrateBuffer: StructuredLogEntry[] = [];
  const listeners = new Set<(entry: StructuredLogEntry) => void>();
  let seq = 0;
  let hydrated = false;
  let initialized: Promise<void> | null = null;
  let writeQueue: Promise<void> = Promise.resolve();
  let writeErrors = 0;
  let persisted = false;
  let fileBytes = 0;
  let lastPersistedSeq = 0;
  const pendingLines: Array<{ readonly entry: StructuredLogEntry; retries: number }> = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  async function persistLastSeq(targetSeq: number): Promise<void> {
    if (targetSeq <= lastPersistedSeq) return;
    lastPersistedSeq = targetSeq;
    const tmp = `${metaPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ lastSeq: targetSeq }), "utf8");
      await renameWithRetry(tmp, metaPath);
    } catch {
      await unlink(tmp).catch(() => undefined);
    }
  }

  async function renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rename(from, to);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === "ENOENT") return;
        const retryable = code === "EBUSY" || code === "EPERM" || code === "EACCES";
        if (!retryable || attempt === 4) throw error;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 25 * (attempt + 1)));
      }
    }
  }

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
      await renameWithRetry(from, to);
    }
    if (maxRotatedFiles === 0) await truncate(filePath, 0);
    fileBytes = 0;
  }

  function scheduleFlush(): void {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPending();
    }, 80);
    flushTimer.unref?.();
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
      ...(input.bookId ? { bookId: sanitizeMetaValue(input.bookId, 80) } : {}),
      ...(input.taskId ? { taskId: sanitizeMetaValue(input.taskId, 120) } : {}),
      ...(input.sessionId ? { sessionId: sanitizeMetaValue(input.sessionId, 120) } : {}),
      ...(input.phase ? { phase: sanitizeMetaValue(input.phase, 60) } : {}),
      ...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
        ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
        : {}),
      ...(input.code ? { code: sanitizeMetaValue(input.code, 80) } : {}),
    };
    ring.push(entry);
    if (ring.length > maxEntries) ring.splice(0, ring.length - maxEntries);
    if (!hydrated) {
      // 水合完成前先暂存启动日志，避免 hydrate() 用磁盘历史覆盖或产生重复 seq。
      preHydrateBuffer.push(entry);
    } else {
      pendingLines.push({ entry, retries: 0 });
      scheduleFlush();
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

  async function scanTailMaxSeq(targetPath: string): Promise<number> {
    try {
      const content = await readFile(targetPath, "utf8");
      const lines = content.split("\n");
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]?.trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as Partial<StructuredLogEntry>;
          if (typeof parsed.seq === "number" && Number.isFinite(parsed.seq)) return parsed.seq;
        } catch {
          // 跳过损坏尾行继续向前找。
        }
      }
    } catch {
      // 文件不存在或不可读时返回 0。
    }
    return 0;
  }

  async function hydrate(): Promise<void> {
    await mkdir(logDir, { recursive: true }).catch(() => undefined);
    let metaSeq = 0;
    try {
      const metaRaw = await readFile(metaPath, "utf8");
      const meta = JSON.parse(metaRaw) as { lastSeq?: unknown };
      if (typeof meta.lastSeq === "number" && Number.isFinite(meta.lastSeq) && meta.lastSeq > 0) {
        metaSeq = meta.lastSeq;
        lastPersistedSeq = metaSeq;
      }
    } catch {
      // 无元文件时从日志内容恢复序号。
    }
    let content = "";
    try {
      content = await readFile(filePath, "utf8");
      persisted = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        persisted = false;
      } else {
        throw error;
      }
    }
    fileBytes = content ? Buffer.byteLength(content, "utf8") : 0;
    const restored: StructuredLogEntry[] = [];
    if (content) {
      for (const line of content.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isStructuredEntry(parsed)) restored.push(parsed);
        } catch {
          // 损坏的历史行直接跳过；不伪造记录。
        }
      }
    }
    const kept = restored.slice(-maxEntries);
    let maxSeq = Math.max(metaSeq, kept.reduce((max, entry) => Math.max(max, entry.seq), 0));
    if (maxSeq === 0 && maxRotatedFiles > 0) {
      maxSeq = await scanTailMaxSeq(`${filePath}.1`);
    }
    // 把水合前产生的启动日志按新序号接在历史日志之后，避免丢失或重复 seq。
    const buffered = preHydrateBuffer.splice(0, preHydrateBuffer.length);
    const resequenced = buffered.map((item) => ({
      ...item,
      seq: ++maxSeq,
    }));
    const merged = [...kept, ...resequenced];
    ring.length = 0;
    ring.push(...merged.slice(-maxEntries));
    seq = maxSeq;
    hydrated = true;
    if (resequenced.length > 0) {
      for (const entry of resequenced) {
        pendingLines.push({ entry, retries: 0 });
      }
      scheduleFlush();
    }
  }

  function flushPending(): void {
    if (!hydrated || pendingLines.length === 0) return;
    const batch = pendingLines.splice(0, pendingLines.length);
    const text = batch.map((item) => `${JSON.stringify(item.entry)}\n`).join("");
    const batchMaxSeq = batch.reduce((max, item) => Math.max(max, item.entry.seq), seq);
    writeQueue = writeQueue.catch(() => undefined).then(async () => {
      try {
        await mkdir(logDir, { recursive: true });
        await rotateIfNeeded(Buffer.byteLength(text, "utf8"));
        await appendFile(filePath, text, "utf8");
        fileBytes += Buffer.byteLength(text, "utf8");
        await persistLastSeq(batchMaxSeq);
        persisted = true;
      } catch {
        writeErrors += 1;
        persisted = false;
        // 写盘失败时按有界上限回队列重试，而不是静默丢弃。
        const retryable = batch
          .map((item) => ({ entry: item.entry, retries: item.retries + 1 }))
          .filter((item) => item.retries <= MAX_FLUSH_RETRIES);
        if (retryable.length > 0) {
          const room = Math.max(0, MAX_PENDING_RETRY_LINES - pendingLines.length);
          if (room > 0) pendingLines.unshift(...retryable.slice(-room));
        }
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
    const cutoff = fresh.length > 0 ? fresh[fresh.length - 1]!.seq : seq;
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
      instanceId,
    };
  }

  async function clear(): Promise<void> {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingLines.length = 0;
    preHydrateBuffer.length = 0;
    await writeQueue.catch(() => undefined);
    ring.length = 0;
    writeQueue = writeQueue.catch(() => undefined).then(async () => {
      await mkdir(logDir, { recursive: true });
      await writeFile(filePath, "", "utf8");
      for (let index = 1; index <= maxRotatedFiles; index += 1) {
        await unlink(`${filePath}.${index}`).catch((error: NodeJS.ErrnoException) => {
          if (error?.code !== "ENOENT") throw error;
        });
      }
      await persistLastSeq(seq);
      fileBytes = 0;
      persisted = true;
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
    if (!hydrated && initialized) {
      await initialized.catch(() => undefined);
    }
    flushPending();
    await writeQueue.catch(() => undefined);
  }

  return {
    instanceId,
    init,
    append,
    query,
    clear,
    subscribe,
    stats: () => ({
      instanceId,
      entries: ring.length,
      seq,
      filePath,
      writeErrors,
      pending: pendingLines.length + preHydrateBuffer.length,
      persisted,
    }),
    flush,
  };
}

function normalizeQueryLevel(raw: string): LogLevel | undefined {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "warning") return "warn";
  return VALID_LOG_LEVELS.has(lowered as LogLevel) ? lowered as LogLevel : undefined;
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
  const levels = (searchParams.get("level") ?? "")
    .split(",")
    .map((item) => normalizeQueryLevel(item))
    .filter((item): item is LogLevel => Boolean(item));
  const level = levels.length === 0 ? undefined : levels.length === 1 ? levels[0] : levels;
  const rawMinLevel = searchParams.get("minLevel");
  const minLevel = rawMinLevel ? normalizeQueryLevel(rawMinLevel) : undefined;
  return {
    limit: parseNumber("limit"),
    level,
    minLevel,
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
