import { describe, expect, it } from "vitest";
import {
  EMPTY_LOG_FILTERS,
  HISTORY_LIMIT,
  MAX_HISTORY_ENTRIES,
  MAX_RENDERED_ENTRIES,
  buildExportFilename,
  buildLogsQuery,
  classifyLogListState,
  collectLogModules,
  collectLogTaskIds,
  countLogLevels,
  extractNewLogs,
  filterLogEntries,
  formatDurationMs,
  formatFullLogTime,
  formatLogLine,
  formatLogTime,
  hasActiveLogFilters,
  isLevelEnabled,
  isLogEntry,
  latestLogSeq,
  matchesLogFilters,
  mergeLogEntries,
  normalizeLogLevels,
  parseLocalDateTimeInput,
  parseLogEntry,
  parseLogsResponse,
  presetSince,
  serializeLogEntries,
  shortLogRef,
  toLocalDateTimeInput,
  toggleLogLevel,
} from "./log-viewer-state";
import type { LogEntry, LogFilters, LogLevel, LogSSEMessageLike } from "./log-viewer-state";

/** 用本地时间构造 ISO 时间戳，保证断言与运行机器的时区无关。 */
function localIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millisecond: number,
): string {
  return new Date(year, month - 1, day, hour, minute, second, millisecond).toISOString();
}

function makeEntry(overrides: Partial<LogEntry> & { readonly seq: number }): LogEntry {
  return {
    timestamp: localIso(2026, 12, 30, 18, 0, 0, 0),
    level: "info",
    module: "api",
    source: "api",
    message: `message-${overrides.seq}`,
    ...overrides,
  };
}

function sseLog(data: unknown, seq = 0): LogSSEMessageLike {
  return { event: "log", data, ...(seq ? { seq } : {}) };
}

describe("mergeLogEntries", () => {
  it("merges, sorts by seq ascending and dedupes by seq", () => {
    const existing = [makeEntry({ seq: 3 }), makeEntry({ seq: 1 })];
    const incoming = [makeEntry({ seq: 5 }), makeEntry({ seq: 2 }), makeEntry({ seq: 3 })];
    const merged = mergeLogEntries(existing, incoming);
    expect(merged.map((entry) => entry.seq)).toEqual([1, 2, 3, 5]);
  });

  it("lets incoming entries win when the same seq appears twice", () => {
    const stale = makeEntry({ seq: 2, message: "old" });
    const fresh = makeEntry({ seq: 2, message: "new" });
    expect(mergeLogEntries([stale], [fresh])[0]?.message).toBe("new");
  });

  it("drops duplicates inside a single input as well", () => {
    const merged = mergeLogEntries([makeEntry({ seq: 1 }), makeEntry({ seq: 1, message: "second" })], []);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.message).toBe("second");
  });

  it("keeps only the newest entries when over the limit", () => {
    const existing = [makeEntry({ seq: 1 }), makeEntry({ seq: 2 }), makeEntry({ seq: 3 })];
    const incoming = [makeEntry({ seq: 4 }), makeEntry({ seq: 5 })];
    expect(mergeLogEntries(existing, incoming, 3).map((entry) => entry.seq)).toEqual([3, 4, 5]);
    expect(MAX_RENDERED_ENTRIES).toBe(500);
  });

  it("returns an empty list for empty inputs", () => {
    expect(mergeLogEntries([], [])).toEqual([]);
  });
});

describe("SSE log extraction", () => {
  it("finds the latest log seq in the buffer, ignoring other events and bad payloads", () => {
    const messages: LogSSEMessageLike[] = [
      sseLog(makeEntry({ seq: 4 })),
      { event: "task:update", data: makeEntry({ seq: 99 }) },
      { event: "log", data: { seq: "bad" } },
      sseLog(makeEntry({ seq: 7 })),
      { event: "log", data: null },
    ];
    expect(latestLogSeq(messages)).toBe(7);
    expect(latestLogSeq([])).toBe(0);
    expect(latestLogSeq([{ event: "ping", data: null }])).toBe(0);
  });

  it("only returns log entries with seq greater than the cursor, deduped and sorted", () => {
    const messages: LogSSEMessageLike[] = [
      sseLog(makeEntry({ seq: 5 })),
      sseLog(makeEntry({ seq: 9 })),
      { event: "ping", data: makeEntry({ seq: 20 }) },
      sseLog(makeEntry({ seq: 7, message: "first" })),
      sseLog(makeEntry({ seq: 7, message: "second" })),
      sseLog(makeEntry({ seq: 3 })),
      { event: "book:created", data: makeEntry({ seq: 30 }) },
    ];
    const result = extractNewLogs(messages, 5);
    expect(result.entries.map((entry) => entry.seq)).toEqual([7, 9]);
    expect(result.entries[0]?.message).toBe("second");
    expect(result.nextCursor).toBe(9);
  });

  it("never moves the cursor backwards", () => {
    const result = extractNewLogs([sseLog(makeEntry({ seq: 2 }))], 10);
    expect(result.entries).toEqual([]);
    expect(result.nextCursor).toBe(10);
  });

  it("keeps the cursor unchanged when there is nothing new", () => {
    expect(extractNewLogs([], 0)).toEqual({ entries: [], nextCursor: 0 });
    expect(extractNewLogs([{ event: "ping", data: null }], 6)).toEqual({ entries: [], nextCursor: 6 });
  });
});

describe("log entry validation", () => {
  it("accepts a full structured entry and preserves its optional fields", () => {
    const entry = makeEntry({
      seq: 12,
      level: "error",
      module: "agent",
      taskId: "task-1",
      bookId: "book-1",
      sessionId: "sess-1",
      phase: "draft",
      durationMs: 42,
      code: "E_FAIL",
    });
    expect(parseLogEntry(entry)).toEqual(entry);
    expect(isLogEntry(entry)).toBe(true);
  });

  it("rejects malformed payloads instead of inventing defaults", () => {
    expect(parseLogEntry(null)).toBeNull();
    expect(parseLogEntry("text")).toBeNull();
    expect(parseLogEntry({ seq: 1 })).toBeNull();
    expect(parseLogEntry({ ...makeEntry({ seq: 1 }), seq: Number.NaN })).toBeNull();
    expect(parseLogEntry({ ...makeEntry({ seq: 1 }), level: "fatal" })).toBeNull();
    expect(parseLogEntry({ seq: 1, timestamp: "x", level: "info", module: "m" })).toBeNull();
  });

  it("fills a missing source with an empty string", () => {
    const { source: _source, ...withoutSource } = makeEntry({ seq: 2 });
    expect(parseLogEntry(withoutSource)?.source).toBe("");
  });
});

describe("parseLogsResponse", () => {
  it("normalizes a valid response including stats", () => {
    const entries = [makeEntry({ seq: 1 }), makeEntry({ seq: 2 })];
    const parsed = parseLogsResponse({
      entries,
      total: 5,
      nextSeq: 8,
      truncated: true,
      persisted: true,
      stats: { ring: 3, writeErrors: 1 },
    });
    expect(parsed.entries).toEqual(entries);
    expect(parsed.total).toBe(5);
    expect(parsed.nextSeq).toBe(8);
    expect(parsed.truncated).toBe(true);
    expect(parsed.persisted).toBe(true);
    expect(parsed.stats).toEqual({ ring: 3, writeErrors: 1 });
  });

  it("throws on a malformed response so failures never render as an empty list", () => {
    expect(() => parseLogsResponse(null)).toThrow();
    expect(() => parseLogsResponse("oops")).toThrow();
    expect(() => parseLogsResponse({})).toThrow();
    expect(() => parseLogsResponse({ entries: "not-an-array" })).toThrow();
    expect(() => parseLogsResponse([])).toThrow();
  });

  it("skips invalid entries and derives missing counters", () => {
    const parsed = parseLogsResponse({
      entries: [makeEntry({ seq: 2 }), { bogus: true }, makeEntry({ seq: 5 })],
    });
    expect(parsed.entries.map((entry) => entry.seq)).toEqual([2, 5]);
    expect(parsed.total).toBe(2);
    expect(parsed.nextSeq).toBe(5);
    expect(parsed.truncated).toBe(false);
    expect(parsed.persisted).toBe(false);
    expect(parsed.stats).toBeUndefined();
  });
});

describe("level multi-select", () => {
  it("normalizes duplicates/order and treats all-or-none as 'all levels'", () => {
    expect(normalizeLogLevels([])).toEqual([]);
    expect(normalizeLogLevels(["debug", "error", "debug"])).toEqual(["error", "debug"]);
    expect(normalizeLogLevels(["error", "warn", "info", "debug"])).toEqual([]);
  });

  it("toggles a level from the default all-selected state into a subset", () => {
    expect(toggleLogLevel([], "debug")).toEqual(["error", "warn", "info"]);
    expect(toggleLogLevel([], "info")).toEqual(["error", "warn", "debug"]);
  });

  it("re-selects a level and returns to 'all' once all four are active", () => {
    expect(toggleLogLevel(["error", "warn", "info"], "debug")).toEqual([]);
    expect(toggleLogLevel(["error"], "warn")).toEqual(["error", "warn"]);
  });

  it("deselecting the last active level falls back to 'all' instead of matching nothing", () => {
    expect(toggleLogLevel(["error"], "error")).toEqual([]);
    expect(toggleLogLevel(["warn", "debug"], "warn")).toEqual(["debug"]);
  });

  it("isLevelEnabled treats empty levels as no restriction", () => {
    expect(isLevelEnabled([], "debug")).toBe(true);
    expect(isLevelEnabled(["error"], "debug")).toBe(false);
    expect(isLevelEnabled(["error", "warn", "info", "debug"], "debug")).toBe(true);
  });
});

describe("hasActiveLogFilters", () => {
  it("is false for defaults and whitespace-only input", () => {
    expect(hasActiveLogFilters(EMPTY_LOG_FILTERS)).toBe(false);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, q: "   ", module: " ", taskId: "\t" })).toBe(false);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, levels: ["error", "warn", "info", "debug"] })).toBe(false);
  });

  it("detects every real filter", () => {
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, q: "timeout" })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, levels: ["error"] })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, module: "api" })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, taskId: "task-1" })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, since: 0 })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, until: 0 })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, bookId: "book-1" })).toBe(true);
    expect(hasActiveLogFilters({ ...EMPTY_LOG_FILTERS, sessionId: "sess-1" })).toBe(true);
  });
});

describe("matchesLogFilters / filterLogEntries", () => {
  const entry = makeEntry({
    seq: 7,
    timestamp: localIso(2026, 12, 30, 18, 5, 3, 0),
    level: "error",
    module: "api",
    message: "Request Timeout while writing",
    phase: "writing",
    taskId: "task-abc",
    sessionId: "sess-xyz",
    bookId: "book-9",
    code: "E_TIMEOUT",
  });

  it("matches everything when no filter is set", () => {
    expect(matchesLogFilters(entry, EMPTY_LOG_FILTERS)).toBe(true);
  });

  it("filters by level subset, with empty levels meaning all", () => {
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, levels: ["error", "warn"] })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, levels: ["info", "debug"] })).toBe(false);
    expect(matchesLogFilters({ ...entry, level: "info" as LogLevel }, { ...EMPTY_LOG_FILTERS, levels: [] })).toBe(true);
  });

  it("filters by exact module and taskId after trimming", () => {
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, module: " api " })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, module: "ap" })).toBe(false);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, taskId: " task-abc " })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, taskId: "task" })).toBe(false);
  });

  it("searches message and metadata case-insensitively", () => {
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "timeout" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "E_TIMEOUT" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "writing" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "task-ABC" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "sess-xyz" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "book-9" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, q: "nope" })).toBe(false);
  });

  it("filters by inclusive since/until boundaries", () => {
    const at = Date.parse(entry.timestamp);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, since: at })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, since: at + 1 })).toBe(false);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, until: at })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, until: at - 1 })).toBe(false);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, since: at - 1000, until: at + 1000 })).toBe(true);
  });

  it("filters by optional bookId/sessionId", () => {
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, bookId: "book-9" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, bookId: "book-1" })).toBe(false);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, sessionId: "sess-xyz" })).toBe(true);
    expect(matchesLogFilters(entry, { ...EMPTY_LOG_FILTERS, sessionId: "sess" })).toBe(false);
  });

  it("combines filters with AND semantics and keeps ascending order", () => {
    const entries = [
      makeEntry({ seq: 1, level: "error", module: "api", message: "timeout", taskId: "t1" }),
      makeEntry({ seq: 2, level: "error", module: "agent", message: "timeout", taskId: "t1" }),
      makeEntry({ seq: 3, level: "info", module: "api", message: "timeout", taskId: "t1" }),
      makeEntry({ seq: 4, level: "error", module: "api", message: "ok", taskId: "t2" }),
    ];
    const filters: LogFilters = { ...EMPTY_LOG_FILTERS, levels: ["error"], module: "api", taskId: "t1", q: "timeout" };
    expect(filterLogEntries(entries, filters).map((item) => item.seq)).toEqual([1]);
  });
});

describe("buildLogsQuery", () => {
  it("uses limit=200 by default and omits empty filters", () => {
    expect(buildLogsQuery(EMPTY_LOG_FILTERS)).toBe(`limit=${HISTORY_LIMIT}`);
    expect(HISTORY_LIMIT).toBe(200);
  });

  it("serializes all supported filters with canonical level order", () => {
    const filters: LogFilters = {
      ...EMPTY_LOG_FILTERS,
      q: "  Timeout  ",
      levels: ["debug", "error"],
      module: " api ",
      taskId: " task 1 ",
      bookId: "book-1",
      sessionId: "sess-1",
      since: 1_700_000_000_000.9,
      until: 1_700_000_600_000,
    };
    const params = new URLSearchParams(buildLogsQuery(filters, { limit: 500, beforeSeq: 120, afterSeq: 9 }));
    expect(params.get("limit")).toBe("500");
    expect(params.get("level")).toBe("error,debug");
    expect(params.get("module")).toBe("api");
    expect(params.get("taskId")).toBe("task 1");
    expect(params.get("bookId")).toBe("book-1");
    expect(params.get("sessionId")).toBe("sess-1");
    expect(params.get("q")).toBe("Timeout");
    expect(params.get("since")).toBe("1700000000000");
    expect(params.get("until")).toBe("1700000600000");
    expect(params.get("beforeSeq")).toBe("120");
    expect(params.get("afterSeq")).toBe("9");
  });

  it("omits level when all four levels are selected", () => {
    const qs = buildLogsQuery({ ...EMPTY_LOG_FILTERS, levels: ["error", "warn", "info", "debug"] });
    expect(new URLSearchParams(qs).get("level")).toBeNull();
    expect(qs).toBe("limit=200");
  });

  it("builds an empty-filter query again after filters are cleared", () => {
    const active = buildLogsQuery({ ...EMPTY_LOG_FILTERS, q: "x", levels: ["error"], module: "api" });
    expect(active).not.toBe("limit=200");
    expect(buildLogsQuery(EMPTY_LOG_FILTERS)).toBe("limit=200");
  });

  it("clamps limit into 1..1000", () => {
    expect(new URLSearchParams(buildLogsQuery(EMPTY_LOG_FILTERS, { limit: 0 })).get("limit")).toBe("1");
    expect(new URLSearchParams(buildLogsQuery(EMPTY_LOG_FILTERS, { limit: 5000 })).get("limit")).toBe("1000");
    expect(new URLSearchParams(buildLogsQuery(EMPTY_LOG_FILTERS, { limit: 200.7 })).get("limit")).toBe("200");
    expect(new URLSearchParams(buildLogsQuery(EMPTY_LOG_FILTERS, { limit: Number.NaN })).get("limit")).toBe("200");
  });

  it("uses beforeSeq for 'load earlier' pagination on top of the active filters", () => {
    const qs = buildLogsQuery(
      { ...EMPTY_LOG_FILTERS, levels: ["warn"], taskId: "task-9", since: 1234 },
      { limit: 200, beforeSeq: 300 },
    );
    const params = new URLSearchParams(qs);
    expect(params.get("beforeSeq")).toBe("300");
    expect(params.get("level")).toBe("warn");
    expect(params.get("taskId")).toBe("task-9");
    expect(params.get("since")).toBe("1234");
    expect(params.get("afterSeq")).toBeNull();
  });

  it("skips non-finite since/until values", () => {
    const qs = buildLogsQuery({ ...EMPTY_LOG_FILTERS, since: Number.NaN, until: Number.POSITIVE_INFINITY });
    expect(new URLSearchParams(qs).get("since")).toBeNull();
    expect(new URLSearchParams(qs).get("until")).toBeNull();
  });
});

describe("time helpers", () => {
  it("round-trips a local datetime through datetime-local formatting", () => {
    const ms = new Date(2026, 11, 30, 18, 25, 3, 0).getTime();
    const input = toLocalDateTimeInput(ms);
    expect(input).toBe("2026-12-30T18:25:03");
    expect(parseLocalDateTimeInput(input)).toBe(ms);
  });

  it("parses minute-precision datetime-local values with zero seconds", () => {
    expect(parseLocalDateTimeInput("2026-12-30T18:25")).toBe(new Date(2026, 11, 30, 18, 25, 0, 0).getTime());
  });

  it("rejects malformed or impossible dates", () => {
    expect(parseLocalDateTimeInput("")).toBeNull();
    expect(parseLocalDateTimeInput("not-a-date")).toBeNull();
    expect(parseLocalDateTimeInput("2026-12-30 18:25")).toBeNull();
    expect(parseLocalDateTimeInput("2026-13-01T00:00")).toBeNull();
    expect(parseLocalDateTimeInput("2026-02-31T10:00")).toBeNull();
    expect(parseLocalDateTimeInput("2026-12-30T24:00")).toBeNull();
    expect(toLocalDateTimeInput(Number.NaN)).toBe("");
  });

  it("computes quick-range since values", () => {
    const now = 10_000_000;
    expect(presetSince("5m", now)).toBe(now - 300_000);
    expect(presetSince("1h", now)).toBe(now - 3_600_000);
    expect(presetSince("all", now)).toBeNull();
  });
});

describe("display formatting", () => {
  const now = new Date(2026, 11, 30, 20, 0, 0, 0);

  it("shows HH:mm:ss.SSS for today, adds date for other days and years", () => {
    expect(formatLogTime(localIso(2026, 12, 30, 18, 5, 3, 7), now)).toBe("18:05:03.007");
    expect(formatLogTime(localIso(2026, 12, 29, 23, 59, 59, 999), now)).toBe("12-29 23:59:59.999");
    expect(formatLogTime(localIso(2025, 1, 2, 3, 4, 5, 6), now)).toBe("2025-01-02 03:04:05.006");
  });

  it("keeps the raw timestamp when it cannot be parsed", () => {
    expect(formatLogTime("garbage", now)).toBe("garbage");
    expect(formatFullLogTime("garbage")).toBe("garbage");
    expect(formatFullLogTime(localIso(2026, 12, 30, 18, 5, 3, 7))).toBe("2026-12-30 18:05:03.007");
  });

  it("formats durations by magnitude", () => {
    expect(formatDurationMs(0)).toBe("0ms");
    expect(formatDurationMs(12)).toBe("12ms");
    expect(formatDurationMs(999)).toBe("999ms");
    expect(formatDurationMs(1500)).toBe("1.50s");
    expect(formatDurationMs(15_000)).toBe("15.0s");
    expect(formatDurationMs(60_000)).toBe("1m 0s");
    expect(formatDurationMs(125_000)).toBe("2m 5s");
    expect(formatDurationMs(-1)).toBe("—");
    expect(formatDurationMs(Number.NaN)).toBe("—");
  });

  it("shortens only long references", () => {
    expect(shortLogRef("task-1")).toBe("task-1");
    expect(shortLogRef("abcdefghijklmnopqrstuvwxyz")).toBe("abcdefghijkl…tuvwxyz");
    expect(shortLogRef("a".repeat(21)).length).toBe(20);
  });
});

describe("serialization and export", () => {
  const entry = makeEntry({
    seq: 42,
    timestamp: localIso(2026, 12, 30, 18, 5, 3, 7),
    level: "warn",
    module: "api",
    message: "请求超时",
    phase: "draft",
    bookId: "book-1",
    taskId: "task-1",
    sessionId: "sess-1",
    durationMs: 123,
    code: "ETIMEDOUT",
  });

  it("renders one readable text line with every diagnostic field", () => {
    expect(formatLogLine(entry)).toBe(
      "2026-12-30 18:05:03.007 WARN  #42 [api] (phase=draft bookId=book-1 taskId=task-1 sessionId=sess-1 code=ETIMEDOUT durationMs=123) 请求超时",
    );
  });

  it("omits the metadata group when there is none", () => {
    const plain = makeEntry({ seq: 1, message: "hello" });
    expect(formatLogLine(plain)).toBe(`${formatFullLogTime(plain.timestamp)} INFO  #1 [api] hello`);
  });

  it("serializes JSON that round-trips to the visible entries", () => {
    const json = serializeLogEntries([entry, makeEntry({ seq: 43 })], "json");
    expect(json.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(json) as LogEntry[];
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual(entry);
  });

  it("serializes newline-delimited TXT and handles an empty list", () => {
    const txt = serializeLogEntries([entry, makeEntry({ seq: 43 })], "txt");
    const lines = txt.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(formatLogLine(entry));
    expect(serializeLogEntries([], "txt")).toBe("");
    expect(serializeLogEntries([], "json")).toBe("[]\n");
  });

  it("builds a timestamped export filename in local time", () => {
    const at = new Date(2026, 0, 2, 3, 4, 5, 0);
    expect(buildExportFilename("json", at)).toBe("studio-logs-20260102-030405.json");
    expect(buildExportFilename("txt", at)).toBe("studio-logs-20260102-030405.txt");
  });
});

describe("module/task/level collection", () => {
  const entries = [
    makeEntry({ seq: 1, module: "api", level: "error", taskId: "t2" }),
    makeEntry({ seq: 2, module: "agent", level: "info", taskId: "t1" }),
    makeEntry({ seq: 3, module: "api", level: "error" }),
    makeEntry({ seq: 4, module: "", level: "debug", taskId: "t1" }),
  ];

  it("collects unique modules sorted alphabetically, skipping blanks", () => {
    expect(collectLogModules(entries)).toEqual(["agent", "api"]);
  });

  it("collects unique task ids sorted alphabetically", () => {
    expect(collectLogTaskIds(entries)).toEqual(["t1", "t2"]);
    expect(collectLogTaskIds([makeEntry({ seq: 1 })])).toEqual([]);
  });

  it("counts entries per level", () => {
    expect(countLogLevels(entries)).toEqual({ error: 2, warn: 0, info: 1, debug: 1 });
  });
});

describe("classifyLogListState", () => {
  it("shows loading during the first fetch", () => {
    expect(classifyLogListState({ loading: true, hasLoaded: false, error: null, visibleCount: 0, hasActiveFilters: false })).toBe("loading");
  });

  it("shows error even when the list would otherwise be empty", () => {
    expect(classifyLogListState({ loading: false, hasLoaded: false, error: "读取日志失败：boom", visibleCount: 0, hasActiveFilters: false })).toBe("error");
    expect(classifyLogListState({ loading: true, hasLoaded: true, error: "读取日志失败：boom", visibleCount: 3, hasActiveFilters: false })).toBe("error");
  });

  it("distinguishes the first-run empty state from the filtered-empty state", () => {
    expect(classifyLogListState({ loading: false, hasLoaded: true, error: null, visibleCount: 0, hasActiveFilters: false })).toBe("empty");
    expect(classifyLogListState({ loading: false, hasLoaded: true, error: null, visibleCount: 0, hasActiveFilters: true })).toBe("filtered-empty");
  });

  it("never reports empty while a refetch is still running", () => {
    expect(classifyLogListState({ loading: true, hasLoaded: true, error: null, visibleCount: 0, hasActiveFilters: false })).toBe("loading");
    expect(classifyLogListState({ loading: true, hasLoaded: true, error: null, visibleCount: 0, hasActiveFilters: true })).toBe("loading");
  });

  it("keeps showing the list during a background refresh with entries on screen", () => {
    expect(classifyLogListState({ loading: true, hasLoaded: true, error: null, visibleCount: 2, hasActiveFilters: true })).toBe("list");
    expect(classifyLogListState({ loading: false, hasLoaded: true, error: null, visibleCount: 2, hasActiveFilters: false })).toBe("list");
  });
});

describe("history cap constants", () => {
  it("keeps the 500-entry live window and allows paging up to 2000 entries", () => {
    expect(MAX_RENDERED_ENTRIES).toBe(500);
    expect(MAX_HISTORY_ENTRIES).toBe(2000);
    expect(MAX_HISTORY_ENTRIES).toBeGreaterThan(MAX_RENDERED_ENTRIES);
  });
});
