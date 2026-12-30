import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ChevronUp,
  Copy,
  FileJson,
  FileText,
  FilterX,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import type { SSEMessage } from "../hooks/use-sse";
import { useColors } from "../hooks/use-colors";
import { fetchJson } from "../hooks/use-api";
import { tr } from "../lib/app-language";
import {
  EMPTY_LOG_FILTERS,
  HISTORY_LIMIT,
  LOG_LEVELS,
  MAX_HISTORY_ENTRIES,
  MAX_INITIAL_VISIBLE_ROWS,
  MAX_RENDERED_ENTRIES,
  QUERY_DEBOUNCE_MS,
  buildExportFilename,
  buildLogsQuery,
  classifyLogListState,
  countLogLevels,
  extractNewLogs,
  filterLogEntries,
  formatDurationMs,
  formatFullLogTime,
  formatLogTime,
  hasActiveLogFilters,
  isLevelEnabled,
  latestLogSeq,
  mergeLogEntries,
  parseLocalDateTimeInput,
  parseLogsResponse,
  presetSince,
  serializeLogEntries,
  shortLogRef,
  toLocalDateTimeInput,
  toggleLogLevel,
} from "./log-viewer-state";
import type {
  LogEntry,
  LogFilters,
  LogLevel,
  LogsStats,
  TimePreset,
} from "./log-viewer-state";

interface Nav {
  toDashboard: () => void;
}

type TimePresetState = TimePreset | "custom";
type NoticeKind = "success" | "error" | "info";
type LiveState = "connected" | "disconnected" | "unknown" | "unavailable";

const LEVEL_BADGE_CLASS: Record<LogLevel, string> = {
  error: "border-destructive/40 bg-destructive/15 text-destructive",
  warn: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-400",
  info: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  debug: "border-border bg-muted text-muted-foreground",
};

const LEVEL_ROW_CLASS: Record<LogLevel, string> = {
  error: "border-l-destructive/70 bg-destructive/[0.04] hover:bg-destructive/[0.07]",
  warn: "border-l-amber-500/70 hover:bg-amber-500/[0.05]",
  info: "border-l-sky-500/40 hover:bg-muted/40",
  debug: "border-l-transparent hover:bg-muted/30",
};

const LEVEL_DOT_CLASS: Record<LogLevel, string> = {
  error: "bg-destructive",
  warn: "bg-amber-500",
  info: "bg-sky-500",
  debug: "bg-muted-foreground/50",
};

const LEVEL_CHIP_ACTIVE_CLASS: Record<LogLevel, string> = {
  error: "border-destructive/50 bg-destructive/15 text-destructive",
  warn: "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-400",
  info: "border-sky-500/50 bg-sky-500/15 text-sky-700 dark:text-sky-400",
  debug: "border-border bg-muted text-foreground/80",
};

const NOTICE_CLASS: Record<NoticeKind, string> = {
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  error: "border-destructive/50 bg-destructive/10 text-destructive",
  info: "border-primary/30 bg-primary/8 text-primary",
};

/** 简易防抖：初始值立即生效，之后输入变化延迟 delayMs 才更新。 */
function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** 固定宽度时间显示 + 紧凑结构化行；所有字段来自真实 LogEntry。 */
const LogRow = memo(function LogRow({
  entry,
  onCopyTaskId,
}: {
  readonly entry: LogEntry;
  readonly onCopyTaskId?: (taskId: string) => void;
}) {
  const fullTime = formatFullLogTime(entry.timestamp);
  return (
    <div
      className={`flex items-start gap-2 border-l-2 px-3 py-1.5 font-mono text-xs leading-5 transition-colors ${LEVEL_ROW_CLASS[entry.level]}`}
      data-seq={entry.seq}
      data-level={entry.level}
    >
      <span
        className="min-w-[84px] shrink-0 whitespace-nowrap text-right tabular-nums text-muted-foreground"
        title={fullTime}
      >
        {formatLogTime(entry.timestamp)}
      </span>
      <span
        className={`mt-px inline-flex w-[46px] shrink-0 items-center justify-center rounded-sm border px-1 py-0.5 text-[10px] font-semibold uppercase leading-none tracking-wide ${LEVEL_BADGE_CLASS[entry.level]}`}
      >
        {entry.level}
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="shrink-0 text-primary/80">[{entry.module}]</span>
          {entry.phase && (
            <span
              className="shrink-0 rounded bg-violet-500/10 px-1 text-[10px] leading-4 text-violet-600 dark:text-violet-400"
              title={tr("阶段 phase", "Phase")}
            >
              {entry.phase}
            </span>
          )}
          {entry.code && (
            <span
              className="shrink-0 rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground"
              title={tr("错误码 / 状态码", "Code")}
            >
              code={entry.code}
            </span>
          )}
          {entry.durationMs !== undefined && (
            <span
              className="shrink-0 text-[10px] leading-4 tabular-nums text-sky-600 dark:text-sky-400"
              title={`durationMs: ${entry.durationMs}`}
            >
              {formatDurationMs(entry.durationMs)}
            </span>
          )}
        </div>
        <div className="whitespace-pre-wrap break-words text-xs leading-5 text-foreground/90">{entry.message}</div>
        {(entry.bookId || entry.taskId || entry.sessionId) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] leading-4 text-muted-foreground">
            {entry.bookId && (
              <span className="max-w-[240px] truncate" title={`bookId: ${entry.bookId}`}>
                <span className="text-muted-foreground/60">book</span> {shortLogRef(entry.bookId)}
              </span>
            )}
            {entry.taskId && (
              <span className="inline-flex max-w-[300px] items-center gap-1" title={`taskId: ${entry.taskId}`}>
                <span className="truncate">
                  <span className="text-muted-foreground/60">task</span> {shortLogRef(entry.taskId)}
                </span>
                {onCopyTaskId && (
                  <button
                    type="button"
                    onClick={() => onCopyTaskId(entry.taskId!)}
                    aria-label={tr("复制 taskId", "Copy taskId")}
                    title={tr(`复制完整 taskId：${entry.taskId}`, `Copy full taskId: ${entry.taskId}`)}
                    className="shrink-0 rounded p-0.5 text-muted-foreground/60 hover:bg-muted hover:text-foreground"
                  >
                    <Copy className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            )}
            {entry.sessionId && (
              <span className="max-w-[260px] truncate" title={`sessionId: ${entry.sessionId}`}>
                <span className="text-muted-foreground/60">session</span> {shortLogRef(entry.sessionId)}
              </span>
            )}
          </div>
        )}
      </div>
      <span
        className="hidden shrink-0 pt-px text-[10px] tabular-nums text-muted-foreground/50 sm:inline"
        title={tr("日志序号", "Sequence")}
      >
        #{entry.seq}
      </span>
    </div>
  );
});

function LogListSkeleton() {
  return (
    <div className="space-y-2.5 p-4" aria-busy="true" aria-label={tr("正在加载日志", "Loading logs")}>
      {Array.from({ length: 10 }).map((_, index) => (
        <div key={index} className="flex animate-pulse items-center gap-3">
          <div className="h-3 w-[84px] shrink-0 rounded bg-muted" />
          <div className="h-4 w-[42px] shrink-0 rounded bg-muted/80" />
          <div
            className="h-3 flex-1 rounded bg-muted/60"
            style={{ maxWidth: `${72 - (index % 4) * 12}%` }}
          />
        </div>
      ))}
    </div>
  );
}

export function LogViewer({ nav, theme, t, sse, taskId, active = true }: {
  nav: Nav;
  theme: Theme;
  t: TFunction;
  taskId?: string;
  active?: boolean;
  sse?: {
    messages: ReadonlyArray<SSEMessage>;
    connected?: boolean;
    reconnectCount?: number;
  };
}) {
  const c = useColors(theme);
  const taskListId = useId();
  const debounceMs = QUERY_DEBOUNCE_MS;

  // ── 筛选原始输入（立即回显）与生效筛选（防抖后用于查询/本地过滤）────────────
  const [qInput, setQInput] = useState("");
  const [levelSel, setLevelSel] = useState<ReadonlyArray<LogLevel>>([]);
  const [moduleSel, setModuleSel] = useState("");
  const [taskInput, setTaskInput] = useState(taskId ?? "");
  const [sinceInput, setSinceInput] = useState("");
  const [untilInput, setUntilInput] = useState("");
  const [timePreset, setTimePreset] = useState<TimePresetState>("all");
  const [visibleRowLimit, setVisibleRowLimit] = useState(MAX_INITIAL_VISIBLE_ROWS);

  // 从创作现场跳转（#/logs?taskId=...）时同步预填任务筛选。
  const prevTaskIdPropRef = useRef(taskId);
  useEffect(() => {
    if (taskId && taskId !== prevTaskIdPropRef.current) {
      setTaskInput(taskId);
    }
    prevTaskIdPropRef.current = taskId;
  }, [taskId]);

  const rawSince = useMemo(() => parseLocalDateTimeInput(sinceInput), [sinceInput]);
  const rawUntil = useMemo(() => parseLocalDateTimeInput(untilInput), [untilInput]);
  const invalidRange = rawSince !== null && rawUntil !== null && rawSince > rawUntil;

  const rawFilters: LogFilters = useMemo(() => ({
    ...EMPTY_LOG_FILTERS,
    q: qInput,
    levels: levelSel,
    module: moduleSel,
    taskId: taskInput,
    since: rawSince,
    until: rawUntil,
  }), [qInput, levelSel, moduleSel, taskInput, rawSince, rawUntil]);

  const filters = useDebouncedValue(rawFilters, debounceMs);
  const queryString = useMemo(() => buildLogsQuery(filters, { limit: HISTORY_LIMIT }), [filters]);

  const filtersDirty = hasActiveLogFilters(rawFilters);
  const filtersApplied = hasActiveLogFilters(filters);

  // ── 数据状态 ────────────────────────────────────────────────────────────────
  const [entries, setEntries] = useState<ReadonlyArray<LogEntry>>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [loadEarlierError, setLoadEarlierError] = useState<string | null>(null);
  const [serverStats, setServerStats] = useState<LogsStats | null>(null);
  const [persisted, setPersisted] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [knownModules, setKnownModules] = useState<ReadonlyArray<string>>([]);
  const [knownTaskIds, setKnownTaskIds] = useState<ReadonlyArray<string>>([]);

  // ── 滚动跟随 / 提示 / 清空确认 ───────────────────────────────────────────────
  const [autoScroll, setAutoScroll] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const [unread, setUnread] = useState(0);
  const [notice, setNotice] = useState<{ readonly kind: NoticeKind; readonly text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const loadEarlierAbortRef = useRef<AbortController | null>(null);
  const dataEpochRef = useRef(0);
  const capRef = useRef(MAX_RENDERED_ENTRIES);
  const cursorRef = useRef<number | null>(null);
  const serverInstanceIdRef = useRef<string | undefined>(undefined);
  const pendingLogsRef = useRef<LogEntry[]>([]);
  const flushLogsTimerRef = useRef<number | null>(null);
  const prevConnectedRef = useRef<boolean | undefined>(sse?.connected);
  const prevReconnectCountRef = useRef<number>(sse?.reconnectCount ?? 0);
  const dirtyWhileHiddenRef = useRef(false);
  const atBottomRef = useRef(true);
  const autoScrollRef = useRef(autoScroll);
  const appliedFiltersRef = useRef<LogFilters>(filters);
  const queryStringRef = useRef(queryString);
  const noticeTimerRef = useRef<number | null>(null);

  autoScrollRef.current = autoScroll;
  appliedFiltersRef.current = filters;
  queryStringRef.current = queryString;

  const showNotice = useCallback((kind: NoticeKind, text: string) => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    setNotice({ kind, text });
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, kind === "error" ? 6000 : 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (flushLogsTimerRef.current !== null) window.clearTimeout(flushLogsTimerRef.current);
      loadEarlierAbortRef.current?.abort();
    };
  }, []);

  const handleCopyTaskId = useCallback((id: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      showNotice("error", tr("剪贴板不可用，无法复制 taskId", "Clipboard unavailable"));
      return;
    }
    void navigator.clipboard.writeText(id)
      .then(() => showNotice("success", tr(`已复制 taskId：${id}`, `Copied taskId: ${id}`)))
      .catch(() => showNotice("error", tr("复制 taskId 失败", "Failed to copy taskId")));
  }, [showNotice]);

  // ── 历史加载：筛选变化 / 手动刷新时 GET /logs?… ──────────────────────────────
  useEffect(() => {
    if (invalidRange) {
      abortRef.current?.abort();
      loadEarlierAbortRef.current?.abort();
      setLoading(false);
      return undefined;
    }
    if (!active) {
      dirtyWhileHiddenRef.current = true;
      return undefined;
    }
    let cancelled = false;
    const requestId = ++requestIdRef.current;
    dataEpochRef.current += 1;
    abortRef.current?.abort();
    loadEarlierAbortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    capRef.current = MAX_RENDERED_ENTRIES;
    setVisibleRowLimit(MAX_INITIAL_VISIBLE_ROWS);
    atBottomRef.current = true;
    setAtBottom(true);
    setUnread(0);
    setLoading(true);
    setLoadEarlierError(null);
    setErrorMessage(null);

    fetchJson<unknown>(`/logs?${queryString}`, { signal: controller.signal })
      .then((raw) => {
        if (cancelled || requestId !== requestIdRef.current) return;
        const response = parseLogsResponse(raw);
        const instanceChanged = Boolean(
          response.instanceId
          && serverInstanceIdRef.current
          && response.instanceId !== serverInstanceIdRef.current,
        );
        if (response.instanceId) serverInstanceIdRef.current = response.instanceId;
        if (instanceChanged) {
          cursorRef.current = response.nextSeq;
          setEntries(response.entries.slice(-MAX_RENDERED_ENTRIES));
        } else {
          if (cursorRef.current === null || response.nextSeq > cursorRef.current) {
            cursorRef.current = response.nextSeq;
          }
          setEntries((prev) => {
            // 快照之后才通过 SSE 到达的日志要保留；与快照重叠的按 seq 去重。
            const newer = prev.filter((entry) => entry.seq > response.nextSeq);
            return mergeLogEntries(response.entries, newer, MAX_RENDERED_ENTRIES);
          });
        }
        setTotal(response.total);
        setHasEarlier(response.truncated);
        setServerStats(response.stats ?? null);
        setPersisted(response.persisted);
        setHasLoaded(true);
        setLoading(false);
        setErrorMessage(null);
        dirtyWhileHiddenRef.current = false;
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted || requestId !== requestIdRef.current) return;
        setLoading(false);
        setErrorMessage(error instanceof Error ? error.message : String(error));
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [queryString, reloadToken, invalidRange, active]);

  // ── 页面从隐藏切回可见时做一次增量补齐 ────────────────────────────────────────
  useEffect(() => {
    if (!active) return;
    if (dirtyWhileHiddenRef.current) {
      dirtyWhileHiddenRef.current = false;
      setReloadToken((token) => token + 1);
    }
  }, [active]);

  // ── SSE 断开重连后增量补抓缺失日志（afterSeq）─────────────────────────────────
  const sseConnected = sse?.connected;
  const sseReconnectCount = sse?.reconnectCount ?? 0;
  useEffect(() => {
    const flippedOnline = prevConnectedRef.current === false && sseConnected === true;
    const bumpedReconnect = sseReconnectCount > prevReconnectCountRef.current;
    prevConnectedRef.current = sseConnected;
    prevReconnectCountRef.current = sseReconnectCount;
    if (!flippedOnline && !bumpedReconnect) return;
    if (!active || invalidRange) {
      dirtyWhileHiddenRef.current = true;
      return;
    }
    const afterSeq = cursorRef.current;
    if (afterSeq === null || afterSeq <= 0) {
      setReloadToken((token) => token + 1);
      return;
    }
    const startedEpoch = dataEpochRef.current;
    const qs = buildLogsQuery(appliedFiltersRef.current, { limit: HISTORY_LIMIT, afterSeq });
    void fetchJson<unknown>(`/logs?${qs}`)
      .then((raw) => {
        if (dataEpochRef.current !== startedEpoch) return;
        const response = parseLogsResponse(raw);
        if (
          response.instanceId
          && serverInstanceIdRef.current
          && response.instanceId !== serverInstanceIdRef.current
        ) {
          serverInstanceIdRef.current = response.instanceId;
          cursorRef.current = 0;
          setReloadToken((token) => token + 1);
          return;
        }
        if (response.instanceId) serverInstanceIdRef.current = response.instanceId;
        if (response.entries.length > 0) {
          const cap = capRef.current;
          setEntries((prev) => mergeLogEntries(prev, response.entries, cap));
          const maxSeq = response.entries[response.entries.length - 1]!.seq;
          if (cursorRef.current === null || maxSeq > cursorRef.current) cursorRef.current = maxSeq;
        }
      })
      .catch(() => {
        // 补抓失败不破坏现有列表；用户可手动刷新。
      });
  }, [sseConnected, sseReconnectCount, active, invalidRange]);

  // ── SSE 实时日志：100ms 批量追加 + 服务重启序号回退重置游标 ───────────────────
  const flushPendingLogs = useCallback(() => {
    flushLogsTimerRef.current = null;
    if (pendingLogsRef.current.length === 0) return;
    const batch = pendingLogsRef.current;
    pendingLogsRef.current = [];
    const cap = capRef.current;
    setEntries((prev) => mergeLogEntries(prev, batch, cap));
    if (!(autoScrollRef.current && atBottomRef.current)) {
      const matching = filterLogEntries(batch, appliedFiltersRef.current).length;
      if (matching > 0) setUnread((count) => count + matching);
    }
  }, []);

  const sseMessages = sse?.messages;
  useEffect(() => {
    const messages = sseMessages ?? [];
    if (cursorRef.current === null) {
      cursorRef.current = latestLogSeq(messages);
      return;
    }
    if (messages.length === 0) return;
    if (!active) {
      dirtyWhileHiddenRef.current = true;
      return;
    }
    // 服务重启后新日志 seq 从 1 开始（明显低于已有 cursorRef）：自动重置游标并刷新历史。
    const latestInBuffer = latestLogSeq(messages);
    if (latestInBuffer > 0 && latestInBuffer < cursorRef.current && messages.length > 0) {
      const firstNewLog = messages.find((m) => m.event === "log");
      if (firstNewLog && latestInBuffer < Math.max(1, cursorRef.current - 5)) {
        cursorRef.current = 0;
        pendingLogsRef.current = [];
        setReloadToken((token) => token + 1);
        return;
      }
    }
    const { entries: fresh, nextCursor } = extractNewLogs(messages, cursorRef.current);
    if (nextCursor > cursorRef.current) cursorRef.current = nextCursor;
    if (fresh.length === 0) return;

    pendingLogsRef.current.push(...fresh);
    if (flushLogsTimerRef.current === null) {
      flushLogsTimerRef.current = window.setTimeout(flushPendingLogs, 100);
    }
  }, [sseMessages, active, flushPendingLogs]);

  // 当前加载窗口里出现过的模块 / 任务 ID 累积成下拉选项，避免筛选后选项消失。
  useEffect(() => {
    if (entries.length === 0) return;
    setKnownModules((prev) => {
      const next = new Set(prev);
      for (const entry of entries) {
        const module = entry.module.trim();
        if (module) next.add(module);
      }
      if (next.size === prev.length) return prev;
      return [...next].sort((a, b) => a.localeCompare(b));
    });
    setKnownTaskIds((prev) => {
      const next = new Set(prev);
      for (const entry of entries) {
        const taskId = entry.taskId?.trim();
        if (taskId) next.add(taskId);
      }
      if (next.size === prev.length) return prev;
      return [...next].sort((a, b) => a.localeCompare(b));
    });
  }, [entries]);

  // ── 派生数据 ────────────────────────────────────────────────────────────────
  const visibleEntries = useMemo(() => filterLogEntries(entries, filters), [entries, filters]);
  const hiddenRowCount = Math.max(0, visibleEntries.length - visibleRowLimit);
  const renderedEntries = useMemo(
    () => (hiddenRowCount > 0 ? visibleEntries.slice(hiddenRowCount) : visibleEntries),
    [visibleEntries, hiddenRowCount],
  );
  const levelCounts = useMemo(() => countLogLevels(entries), [entries]);
  const moduleOptions = useMemo(() => {
    const current = moduleSel.trim();
    if (current && !knownModules.includes(current)) {
      return [...knownModules, current].sort((a, b) => a.localeCompare(b));
    }
    return knownModules;
  }, [knownModules, moduleSel]);

  const stateKind = classifyLogListState({
    loading,
    hasLoaded,
    error: errorMessage,
    visibleCount: visibleEntries.length,
    hasActiveFilters: filtersApplied,
  });
  const shownTotal = Math.max(total, visibleEntries.length);
  const canUseEntries = visibleEntries.length > 0;

  const liveState: LiveState = !sse
    ? "unavailable"
    : sse.connected === true
      ? "connected"
      : sse.connected === false
        ? "disconnected"
        : "unknown";

  const liveDotClass = liveState === "connected"
    ? "bg-emerald-500 animate-pulse"
    : liveState === "disconnected"
      ? "bg-destructive"
      : "bg-muted-foreground/40";
  const livePillClass = liveState === "connected"
    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
    : liveState === "disconnected"
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : "border-border bg-muted/50 text-muted-foreground";
  const liveLabel = liveState === "connected"
    ? tr("实时已连接", "Live connected")
    : liveState === "disconnected"
      ? tr("实时已断开", "Live disconnected")
      : liveState === "unknown"
        ? tr("实时状态未知", "Live status unknown")
        : tr("实时未接入", "Live not connected");
  const liveTitle = liveState === "connected"
    ? tr("SSE 实时日志已连接，新日志会自动追加", "SSE live logs are connected; new entries append automatically.")
    : liveState === "disconnected"
      ? tr("SSE 实时连接已断开，历史日志仍可查看和刷新", "The SSE live connection is down; history can still be viewed and refreshed.")
      : tr("当前页面没有收到 SSE 连接状态，仅能查看历史日志", "No SSE connection status was provided to this page; only history is available.");

  let followLabel: string;
  if (!autoScroll) followLabel = tr("自动滚动已关闭", "Auto-scroll off");
  else if (!atBottom) followLabel = tr("已暂停跟随", "Follow paused");
  else followLabel = tr("跟随最新", "Following latest");

  // ── 滚动控制 ────────────────────────────────────────────────────────────────
  const handleScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const bottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 24;
    if (bottom !== atBottomRef.current) {
      atBottomRef.current = bottom;
      setAtBottom(bottom);
    }
    if (bottom) setUnread(0);
  };

  const jumpToLatest = () => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
    setUnread(0);
  };

  const toggleAutoScroll = () => {
    const next = !autoScroll;
    setAutoScroll(next);
    if (next) {
      const node = scrollRef.current;
      if (node) node.scrollTop = node.scrollHeight;
      atBottomRef.current = true;
      setAtBottom(true);
      setUnread(0);
    }
  };

  useEffect(() => {
    if (!active || !autoScroll || !atBottomRef.current) return;
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [active, renderedEntries, autoScroll, stateKind]);

  // ── 筛选手势 ────────────────────────────────────────────────────────────────
  const applyTimePreset = (preset: TimePreset) => {
    if (preset === "all") {
      setSinceInput("");
      setUntilInput("");
      setTimePreset("all");
      return;
    }
    const since = presetSince(preset, Date.now());
    setSinceInput(since === null ? "" : toLocalDateTimeInput(since));
    setUntilInput("");
    setTimePreset(preset);
  };

  const handleSinceChange = (value: string) => {
    setSinceInput(value);
    setTimePreset(value === "" && untilInput === "" ? "all" : "custom");
  };

  const handleUntilChange = (value: string) => {
    setUntilInput(value);
    setTimePreset(sinceInput === "" && value === "" ? "all" : "custom");
  };

  const clearFilters = () => {
    setQInput("");
    setLevelSel([]);
    setModuleSel("");
    setTaskInput("");
    setSinceInput("");
    setUntilInput("");
    setTimePreset("all");
  };

  const allTimeActive = sinceInput === "" && untilInput === "";
  const preset5mActive = timePreset === "5m" && !allTimeActive;
  const preset1hActive = timePreset === "1h" && !allTimeActive;

  // ── 操作：刷新 / 复制 / 导出 / 清空 / 加载更早 ───────────────────────────────
  const refreshHistory = () => setReloadToken((token) => token + 1);

  const handleCopy = async () => {
    if (!canUseEntries) return;
    const text = serializeLogEntries(visibleEntries, "txt");
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(text);
      showNotice("success", tr(`已复制 ${visibleEntries.length} 条可见日志到剪贴板`, `Copied ${visibleEntries.length} visible log entries to the clipboard`));
    } catch {
      showNotice("error", tr("复制失败：浏览器未授予剪贴板权限，请检查站点权限后重试", "Copy failed: the browser did not grant clipboard permission. Check site permissions and try again."));
    }
  };

  const handleExport = (format: "json" | "txt") => {
    if (!canUseEntries) return;
    try {
      const content = serializeLogEntries(visibleEntries, format);
      const blob = new Blob([content], {
        type: format === "json" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = buildExportFilename(format);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showNotice("success", tr(`已导出 ${visibleEntries.length} 条可见日志（${format.toUpperCase()}）`, `Exported ${visibleEntries.length} visible log entries (${format.toUpperCase()})`));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showNotice("error", tr(`导出失败：${message}`, `Export failed: ${message}`));
    }
  };

  const openClearDialog = () => {
    setClearError(null);
    setConfirmClear(true);
  };

  const handleClear = async () => {
    setClearing(true);
    setClearError(null);
    try {
      const result = await fetchJson<{ ok?: boolean }>("/logs", { method: "DELETE" });
      if (result?.ok !== true) {
        throw new Error(tr("服务端未确认清空成功", "The server did not confirm the clear operation"));
      }
      dataEpochRef.current += 1;
      requestIdRef.current += 1;
      abortRef.current?.abort();
      loadEarlierAbortRef.current?.abort();
      pendingLogsRef.current = [];
      if (flushLogsTimerRef.current !== null) {
        window.clearTimeout(flushLogsTimerRef.current);
        flushLogsTimerRef.current = null;
      }
      cursorRef.current = 0;
      setLoading(false);
      setLoadingEarlier(false);
      setEntries([]);
      setTotal(0);
      setHasEarlier(false);
      setHasLoaded(true);
      setErrorMessage(null);
      setLoadEarlierError(null);
      setPersisted(false);
      setServerStats((prev) => (prev ? { ...prev, ring: 0 } : prev));
      setKnownModules([]);
      setKnownTaskIds([]);
      setUnread(0);
      setConfirmClear(false);
      setClearError(null);
      showNotice("success", tr("日志已清空", "Logs cleared"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 失败时保留本地列表，错误显示在确认弹窗与提示条中。
      setClearError(message);
      showNotice("error", tr(`清空日志失败：${message}`, `Failed to clear logs: ${message}`));
    } finally {
      setClearing(false);
    }
  };

  const handleLoadEarlier = async () => {
    if (loading || loadingEarlier || !hasEarlier) return;
    if (entries.length >= MAX_HISTORY_ENTRIES) return;
    if (visibleEntries.length === 0) return;

    const beforeSeq = visibleEntries[0]!.seq;
    const startedQuery = queryString;
    const startedFilters = filters;
    const startedEpoch = dataEpochRef.current;
    const anchorNode = scrollRef.current;
    const anchor = anchorNode && !atBottomRef.current
      ? { height: anchorNode.scrollHeight, top: anchorNode.scrollTop }
      : null;

    setLoadingEarlier(true);
    setLoadEarlierError(null);
    loadEarlierAbortRef.current?.abort();
    const controller = new AbortController();
    loadEarlierAbortRef.current = controller;
    try {
      const qs = buildLogsQuery(startedFilters, { limit: HISTORY_LIMIT, beforeSeq });
      const raw = await fetchJson<unknown>(`/logs?${qs}`, { signal: controller.signal });
      if (controller.signal.aborted || dataEpochRef.current !== startedEpoch || queryStringRef.current !== startedQuery) return;
      const response = parseLogsResponse(raw);
      capRef.current = MAX_HISTORY_ENTRIES;
      setEntries((prev) => mergeLogEntries(prev, response.entries, MAX_HISTORY_ENTRIES));
      setVisibleRowLimit((prev) => Math.max(prev, Math.min(MAX_HISTORY_ENTRIES, prev + response.entries.length)));
      setHasEarlier(response.entries.length > 0 && response.truncated);
      setServerStats((prev) => response.stats ?? prev);
      setPersisted(response.persisted);
      if (anchor) {
        // 追加更早记录时保持视口锚定，避免用户正在看的内容突然跳动。
        window.requestAnimationFrame(() => {
          const node = scrollRef.current;
          if (!node) return;
          node.scrollTop = anchor.top + (node.scrollHeight - anchor.height);
        });
      }
    } catch (error) {
      if (controller.signal.aborted || dataEpochRef.current !== startedEpoch || queryStringRef.current !== startedQuery) return;
      setLoadEarlierError(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadEarlierAbortRef.current === controller) loadEarlierAbortRef.current = null;
      setLoadingEarlier(false);
    }
  };

  // ── 清空确认弹窗：Esc 关闭 ──────────────────────────────────────────────────
  useEffect(() => {
    if (!confirmClear) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !clearing) {
        setConfirmClear(false);
        setClearError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmClear, clearing]);

  // ── 样式片段 ────────────────────────────────────────────────────────────────
  const inputClass = `h-8 rounded-md px-2.5 text-xs outline-none placeholder:text-muted-foreground/60 ${c.input}`;
  const actionButtonClass = `inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${c.btnSecondary}`;
  const presetButtonClass = (active: boolean) => `h-7 rounded-md border px-2 text-[11px] transition-colors ${
    active
      ? "border-primary/50 bg-primary/10 text-primary"
      : "border-border/60 text-muted-foreground hover:border-border hover:text-foreground"
  }`;

  return (
    <div className="space-y-5">
      {/* 面包屑 */}
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <button type="button" onClick={nav.toDashboard} className={c.link}>{t("bread.home")}</button>
        <span className="text-border">/</span>
        <span className="text-foreground">{t("logs.title")}</span>
      </div>

      {/* 标题 + 实时状态 + 顶部操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-serif text-3xl">{t("logs.title")}</h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${livePillClass}`}
              title={liveTitle}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${liveDotClass}`} />
              {liveLabel}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {tr("查看服务端结构化诊断日志，支持服务端筛选、实时追加、复制与导出。", "Inspect structured server diagnostics with server-side filters, live append, copy and export.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={refreshHistory}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${c.btnSecondary}`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {t("common.refresh")}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!canUseEntries}
            title={tr("复制当前筛选后可见的日志（TXT）", "Copy the currently visible (filtered) logs as TXT")}
            className={actionButtonClass}
          >
            <Copy className="h-3.5 w-3.5" />
            {tr("复制可见", "Copy visible")}
          </button>
          <button
            type="button"
            onClick={() => handleExport("json")}
            disabled={!canUseEntries}
            title={tr("把当前可见日志导出为 JSON 文件", "Export the currently visible logs as a JSON file")}
            className={actionButtonClass}
          >
            <FileJson className="h-3.5 w-3.5" />
            {tr("导出 JSON", "Export JSON")}
          </button>
          <button
            type="button"
            onClick={() => handleExport("txt")}
            disabled={!canUseEntries}
            title={tr("把当前可见日志导出为 TXT 文件", "Export the currently visible logs as a TXT file")}
            className={actionButtonClass}
          >
            <FileText className="h-3.5 w-3.5" />
            {tr("导出 TXT", "Export TXT")}
          </button>
          <button
            type="button"
            onClick={openClearDialog}
            disabled={clearing}
            title={tr("清空服务端全部日志（需二次确认）", "Clear all server-side logs (requires confirmation)")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50 ${c.btnDanger}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {tr("清空", "Clear")}
          </button>
        </div>
      </div>

      {/* 实时连接断开提示（与“暂停跟随”是两种不同状态） */}
      {liveState === "disconnected" && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
        >
          <WifiOff className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            {tr("实时连接已断开，历史记录仍可查看/刷新。", "Live connection lost. History can still be viewed or refreshed.")}
          </span>
          <button
            type="button"
            onClick={refreshHistory}
            className="shrink-0 underline underline-offset-2 hover:opacity-80"
          >
            {t("common.refresh")}
          </button>
        </div>
      )}

      {/* 操作结果提示（复制 / 导出 / 清空） */}
      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${NOTICE_CLASS[notice.kind]}`}
        >
          {notice.kind === "error"
            ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            : <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <span className="min-w-0 flex-1 break-words">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label={tr("关闭提示", "Dismiss")}
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 日志文件写入失败提示（来自后端 stats.writeErrors） */}
      {serverStats && serverStats.writeErrors > 0 && (
        <div role="alert" className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${c.error}`}>
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {tr(
              `日志文件写入失败 ${serverStats.writeErrors} 次，重启后的历史记录可能不完整；当前会话仍可查看实时日志。`,
              `Writing the log file failed ${serverStats.writeErrors} time(s); history may be incomplete after a restart. Live logs remain available in this session.`,
            )}
          </span>
        </div>
      )}

      {/* 筛选区 */}
      <div className={`space-y-3 rounded-lg border ${c.cardStatic} bg-card/70 p-3`}>
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/70" />
            <input
              type="text"
              value={qInput}
              onChange={(event) => setQInput(event.target.value)}
              placeholder={tr("搜索消息、模块、任务、错误码…", "Search message, module, task, code…")}
              aria-label={tr("搜索日志", "Search logs")}
              spellCheck={false}
              className={`${inputClass} w-full pl-8 pr-8`}
            />
            {qInput && (
              <button
                type="button"
                onClick={() => setQInput("")}
                aria-label={tr("清除关键词", "Clear keyword")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <select
            value={moduleSel}
            onChange={(event) => setModuleSel(event.target.value)}
            aria-label={tr("按模块筛选", "Filter by module")}
            className={`${inputClass} w-full md:w-44`}
          >
            <option value="">{tr("全部模块", "All modules")}</option>
            {moduleOptions.map((module) => (
              <option key={module} value={module}>{module}</option>
            ))}
          </select>
          <input
            type="text"
            list={taskListId}
            value={taskInput}
            onChange={(event) => setTaskInput(event.target.value)}
            placeholder={tr("按 taskId 筛选", "Filter by taskId")}
            aria-label={tr("按任务 ID 筛选", "Filter by task ID")}
            spellCheck={false}
            className={`${inputClass} w-full md:w-48`}
          />
          <datalist id={taskListId}>
            {knownTaskIds.map((taskId) => (
              <option key={taskId} value={taskId} />
            ))}
          </datalist>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">{tr("等级", "Level")}</span>
            {LOG_LEVELS.map((level) => {
              const active = isLevelEnabled(levelSel, level);
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLevelSel((prev) => toggleLogLevel(prev, level))}
                  title={tr(`切换 ${level} 级别日志`, `Toggle ${level} logs`)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium uppercase tracking-wide transition-colors ${
                    active
                      ? LEVEL_CHIP_ACTIVE_CLASS[level]
                      : "border-border/60 bg-transparent text-muted-foreground/70 hover:border-border hover:text-foreground"
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${active ? LEVEL_DOT_CLASS[level] : "bg-muted-foreground/30"}`} />
                  {level}
                  <span className="tabular-nums opacity-60">{levelCounts[level]}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">{tr("时间", "Time")}</span>
            <button type="button" onClick={() => applyTimePreset("all")} aria-pressed={allTimeActive} className={presetButtonClass(allTimeActive)}>
              {tr("全部", "All")}
            </button>
            <button type="button" onClick={() => applyTimePreset("5m")} aria-pressed={preset5mActive} className={presetButtonClass(preset5mActive)}>
              {tr("最近 5 分钟", "Last 5 min")}
            </button>
            <button type="button" onClick={() => applyTimePreset("1h")} aria-pressed={preset1hActive} className={presetButtonClass(preset1hActive)}>
              {tr("最近 1 小时", "Last hour")}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="datetime-local"
              step={1}
              value={sinceInput}
              onChange={(event) => handleSinceChange(event.target.value)}
              aria-label={tr("开始时间（本地时间）", "From (local time)")}
              title={tr("开始时间（本地时间）", "From (local time)")}
              style={{ colorScheme: theme === "dark" ? "dark" : "light" }}
              className={`${inputClass} w-[184px]`}
            />
            <span className="text-xs text-muted-foreground">→</span>
            <input
              type="datetime-local"
              step={1}
              value={untilInput}
              onChange={(event) => handleUntilChange(event.target.value)}
              aria-label={tr("结束时间（本地时间）", "To (local time)")}
              title={tr("结束时间（本地时间）", "To (local time)")}
              style={{ colorScheme: theme === "dark" ? "dark" : "light" }}
              className={`${inputClass} w-[184px]`}
            />
          </div>

          {filtersDirty && (
            <button
              type="button"
              onClick={clearFilters}
              title={tr("恢复默认筛选条件", "Reset all filters to their defaults")}
              className={`ml-auto inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] ${c.btnSecondary}`}
            >
              <FilterX className="h-3.5 w-3.5" />
              {tr("清空筛选", "Clear filters")}
            </button>
          )}
        </div>

        {invalidRange && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            {tr("开始时间晚于结束时间，请调整时间范围。", "The start time is later than the end time. Adjust the range.")}
          </p>
        )}
      </div>

      {/* 日志面板 */}
      <div className={`overflow-hidden rounded-lg border ${c.cardStatic} bg-card`}>
        {/* 面板工具栏：统计 + 跟随状态 + 自动滚动开关 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-3 py-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground/80">
              <Terminal className="h-3.5 w-3.5" />
              {tr("日志流", "Log stream")}
            </span>
            {hasLoaded && !errorMessage && (
              <span>
                {tr(
                  `匹配 ${shownTotal} 条 · 显示 ${visibleEntries.length} 条`,
                  `Matched ${shownTotal} · showing ${visibleEntries.length}`,
                )}
              </span>
            )}
            {hasLoaded && !errorMessage && (
              persisted ? (
                <span title={tr("日志已写入本地文件", "Logs are persisted to disk")}>{tr("已落盘", "Persisted")}</span>
              ) : (
                <span
                  className="text-amber-600 dark:text-amber-400"
                  title={tr("日志尚未写入本地文件，可能没有写入权限或写入失败", "Logs are not on disk yet — the file may be unwritable or the last write failed")}
                >
                  {tr("未落盘", "Not on disk")}
                </span>
              )
            )}
            {loading && hasLoaded && (
              <span className="inline-flex items-center gap-1 text-primary">
                <Loader2 className="h-3 w-3 animate-spin" />
                {tr("正在刷新…", "Refreshing…")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 text-[11px] ${
                autoScroll && atBottom ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${autoScroll && atBottom ? "bg-emerald-500" : "bg-amber-500"}`} />
              {followLabel}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={autoScroll}
              onClick={toggleAutoScroll}
              title={tr("开启后自动滚动到最新日志；向上滚动会临时暂停跟随", "When on, the view follows the newest log; scrolling up temporarily pauses following")}
              className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 py-1 text-[11px] text-foreground/80 transition-colors hover:bg-muted/60"
            >
              <span
                className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${autoScroll ? "bg-primary" : "bg-muted-foreground/30"}`}
              >
                <span
                  className={`inline-block h-2.5 w-2.5 transform rounded-full bg-background transition-transform ${autoScroll ? "translate-x-3" : "translate-x-0.5"}`}
                />
              </span>
              {tr("自动滚动", "Auto-scroll")}
            </button>
          </div>
        </div>

        {/* 滚动列表区 */}
        <div className="relative">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            tabIndex={0}
            role="region"
            aria-label={tr("日志列表", "Log entries")}
            aria-busy={loading || loadingEarlier}
            className="h-[min(560px,65vh)] min-h-[320px] overflow-y-auto overscroll-contain focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/40"
          >
            {stateKind === "loading" && <LogListSkeleton />}

            {stateKind === "error" && (
              <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                  <AlertTriangle className="h-5 w-5" />
                </span>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">{tr("读取日志失败", "Failed to load logs")}</p>
                  <p className="max-w-md break-words text-xs leading-relaxed text-muted-foreground">{errorMessage}</p>
                </div>
                <button
                  type="button"
                  onClick={refreshHistory}
                  disabled={loading}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs disabled:opacity-60 ${c.btnSecondary}`}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                  {tr("重试", "Retry")}
                </button>
              </div>
            )}

            {stateKind === "empty" && (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Terminal className="h-5 w-5" />
                </span>
                <p className="text-sm font-medium text-foreground/80">{t("logs.empty")}</p>
                <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                  {tr(
                    "已成功读取日志，但服务端缓冲中还没有记录。运行任务或触发一次接口请求后再刷新。",
                    "Logs were read successfully, but the server buffer is empty. Run a task or trigger an API request, then refresh.",
                  )}
                </p>
              </div>
            )}

            {stateKind === "filtered-empty" && (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <FilterX className="h-5 w-5" />
                </span>
                <p className="text-sm font-medium text-foreground/80">
                  {tr("没有符合筛选条件的日志", "No logs match the current filters")}
                </p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${c.btnSecondary}`}
                >
                  <FilterX className="h-3.5 w-3.5" />
                  {tr("清空筛选", "Clear filters")}
                </button>
              </div>
            )}

            {stateKind === "list" && (
              <div className="divide-y divide-border/40">
                {hiddenRowCount > 0 && (
                  <div className="flex items-center justify-center bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
                    <button
                      type="button"
                      onClick={() => setVisibleRowLimit((prev) => prev + 300)}
                      className="rounded-md border border-border/70 bg-background px-2.5 py-1 text-foreground/80 hover:bg-muted/60"
                    >
                      {tr(
                        `显示更早 300 条（当前渲染最新 ${renderedEntries.length} / ${visibleEntries.length} 条）`,
                        `Show 300 more rows (showing latest ${renderedEntries.length} / ${visibleEntries.length})`,
                      )}
                    </button>
                  </div>
                )}
                {renderedEntries.map((entry) => (
                  <LogRow key={entry.seq} entry={entry} onCopyTaskId={handleCopyTaskId} />
                ))}
              </div>
            )}
          </div>

          {/* 已有内容时后台刷新：轻量遮罩，不替换列表 */}
          {stateKind === "list" && loading && (
            <div className="pointer-events-none absolute inset-0 z-[5] flex items-start justify-center bg-card/40 pt-3">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[11px] text-muted-foreground shadow-sm">
                <Loader2 className="h-3 w-3 animate-spin" />
                {tr("正在刷新…", "Refreshing…")}
              </span>
            </div>
          )}

          {/* 回到最新（暂停跟随或自动滚动关闭时出现） */}
          {stateKind === "list" && (!atBottom || unread > 0) && (
            <button
              type="button"
              onClick={jumpToLatest}
              className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-primary/30 bg-card px-3 py-1.5 text-[11px] font-medium text-primary shadow-md transition-colors hover:bg-primary/10"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              {tr("回到最新", "Jump to latest")}
              {unread > 0 && (
                <span className="rounded-full bg-primary px-1.5 py-px text-[10px] tabular-nums text-primary-foreground">
                  {unread}
                </span>
              )}
            </button>
          )}
        </div>

        {/* 加载更早 + 本地上限说明 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {stateKind === "list" && (
              <>
                <button
                  type="button"
                  onClick={() => void handleLoadEarlier()}
                  disabled={loading || loadingEarlier || !hasEarlier || entries.length >= MAX_HISTORY_ENTRIES}
                  title={tr("使用 beforeSeq 向服务端加载更早的一页日志", "Load an older page from the server using beforeSeq")}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/70 bg-background/60 px-2 text-[11px] text-foreground/80 transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {loadingEarlier
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <ChevronUp className="h-3.5 w-3.5" />}
                  {loadingEarlier ? tr("加载中…", "Loading…") : tr("加载更早", "Load earlier")}
                </button>
                {!hasEarlier && <span>{tr("没有更早的日志了", "No earlier logs")}</span>}
                {entries.length >= MAX_HISTORY_ENTRIES && (
                  <span className="text-amber-600 dark:text-amber-400">
                    {tr(`已达到本地显示上限 ${MAX_HISTORY_ENTRIES} 条`, `Local display limit of ${MAX_HISTORY_ENTRIES} entries reached`)}
                  </span>
                )}
              </>
            )}
            {loadEarlierError && (
              <span role="alert" className="text-destructive">
                {tr(`加载更早日志失败：${loadEarlierError}`, `Failed to load earlier logs: ${loadEarlierError}`)}
              </span>
            )}
          </div>
          <span
            className="truncate"
            title={tr(
              `实时与默认窗口最多渲染 ${MAX_RENDERED_ENTRIES} 条，加载更早可扩展到 ${MAX_HISTORY_ENTRIES} 条；服务端环形缓冲最多保留 3000 条。`,
              `The live/default window renders at most ${MAX_RENDERED_ENTRIES} entries; loading earlier can extend it to ${MAX_HISTORY_ENTRIES}. The server ring buffer keeps up to 3000 entries.`,
            )}
          >
            {tr(
              `默认显示最近 ${MAX_RENDERED_ENTRIES} 条；服务端环形缓冲最多 3000 条`,
              `Latest ${MAX_RENDERED_ENTRIES} entries by default; server ring keeps up to 3000`,
            )}
          </span>
        </div>
      </div>

      {/* 轮转说明（依据 log-store.ts 默认值） */}
      <p className="text-xs text-muted-foreground">
        {tr("日志按 2MB 轮转，最多保留 3 份历史文件。", "Logs rotate at 2MB and keep up to 3 historical files.")}
      </p>

      {/* 清空二次确认弹窗 */}
      {confirmClear && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="log-clear-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget && !clearing) {
              setConfirmClear(false);
              setClearError(null);
            }
          }}
        >
          <div className="w-full max-w-sm rounded-lg border border-border bg-card p-5 shadow-xl">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <AlertTriangle className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 id="log-clear-title" className="text-sm font-semibold">
                  {tr("清空全部日志？", "Clear all logs?")}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {tr(
                    "将清空服务端内存缓冲并清空日志文件内容。正在运行的流程不受影响，但已记录的日志无法恢复；此操作不可撤销。",
                    "This clears the server memory buffer and the log file. Running workflows are not affected, but recorded logs cannot be recovered. This cannot be undone.",
                  )}
                </p>
              </div>
            </div>
            {clearError && (
              <div role="alert" className={`mt-3 break-words rounded-md border px-3 py-2 text-xs ${c.error}`}>
                {clearError}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={clearing}
                onClick={() => {
                  setConfirmClear(false);
                  setClearError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs disabled:opacity-50 ${c.btnSecondary}`}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClear()}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs disabled:opacity-50 ${c.btnDanger}`}
              >
                {clearing
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <Trash2 className="h-3.5 w-3.5" />}
                {clearing ? tr("清空中…", "Clearing…") : tr("确认清空", "Clear logs")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
