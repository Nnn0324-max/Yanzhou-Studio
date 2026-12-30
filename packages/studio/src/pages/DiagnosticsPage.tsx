import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ChevronLeft,
  Cpu,
  Gauge,
  HardDrive,
  Radio,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Terminal,
  Timer,
} from "lucide-react";
import { fetchJson } from "../hooks/use-api";
import { getSSESnapshot } from "../hooks/use-sse";
import { tr } from "../lib/app-language";
import { useTaskCenterStore } from "../store/task-center";

const POLL_INTERVAL_MS = 3000;

interface DiagnosticsPayload {
  readonly timestamp?: number;
  readonly uptimeMs?: number;
  readonly tasks?: {
    readonly confirmed?: number;
    readonly operations?: number;
    readonly total?: number;
    readonly totalSnapshots?: number;
    readonly active?: number;
    readonly writesPending?: number;
    readonly taskWrites?: number;
  };
  readonly agent?: {
    readonly configured?: boolean;
    readonly preset?: string | null;
    readonly mode?: string | null;
    readonly poolSize?: number | null;
    readonly activeChildren?: number | null;
    readonly pids?: ReadonlyArray<number>;
    readonly lastTiming?: {
      readonly startedAt?: number | null;
      readonly spawnMs?: number | null;
      readonly initMs?: number | null;
      readonly sessionNewMs?: number | null;
      readonly submitMs?: number | null;
      readonly firstEventAt?: number | null;
      readonly firstTextAt?: number | null;
      readonly durationMs?: number | null;
    } | null;
    readonly recentLatencies?: ReadonlyArray<number>;
  };
  readonly localAgent?: {
    readonly kernel?: string | null;
    readonly mode?: string | null;
    readonly poolSize?: number | null;
    readonly activeProcesses?: number | null;
    readonly pids?: ReadonlyArray<number>;
    readonly processes?: ReadonlyArray<{ readonly pid?: number; readonly kernel?: string; readonly mode?: string; readonly busy?: boolean }>;
    readonly lastTimings?: {
      readonly spawnMs?: number | null;
      readonly initMs?: number | null;
      readonly sessionNewMs?: number | null;
      readonly submitMs?: number | null;
      readonly firstEventMs?: number | null;
      readonly firstEvent?: number | null;
      readonly firstTextMs?: number | null;
      readonly firstText?: number | null;
      readonly durationMs?: number | null;
    } | null;
  };
  readonly api?: {
    readonly requestsTotal?: number;
    readonly totalRequests?: number;
    readonly inFlight?: number;
    readonly inflight?: number;
    readonly logPending?: number;
    readonly taskWrites?: number;
    readonly queueLengths?: {
      readonly logPending?: number;
      readonly taskWrites?: number;
    };
    readonly queues?: {
      readonly logPending?: number;
      readonly taskWrites?: number;
    };
    readonly recentErrors?: ReadonlyArray<{ readonly at?: number; readonly method?: string; readonly path?: string; readonly status?: number; readonly code?: string }>;
  };
  readonly sse?: {
    readonly subscribers?: number;
    readonly eventSeq?: number;
    readonly latestSeq?: number;
    readonly seq?: number;
  };
  readonly logs?: {
    readonly ringSize?: number;
    readonly writeErrors?: number;
    readonly persisted?: boolean;
    readonly dropped?: number;
  };
  readonly memory?: {
    readonly rssMb?: number;
    readonly heapUsedMb?: number;
    readonly heapTotalMb?: number;
  };
  readonly process?: {
    readonly rss?: number;
    readonly rssBytes?: number;
    readonly heapUsed?: number;
    readonly heapUsedBytes?: number;
    readonly heapTotal?: number;
    readonly heapTotalBytes?: number;
    readonly external?: number;
  };
  readonly recentErrors?: ReadonlyArray<string | { readonly timestamp?: number; readonly scope?: string; readonly message?: string }>;
}

interface DiagnosticsNav {
  readonly toDashboard: () => void;
  readonly toLogs?: (taskId?: string) => void;
  readonly toCreation?: () => void;
}

function formatMs(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${Math.round(value).toLocaleString()} ms`;
}

function formatBytes(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value < 1024) return `${value} B`;
  const mb = value / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${(value / 1024).toFixed(1)} KB`;
}

function formatNumber(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString();
}

function formatTime(ts: number | null | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
  return new Date(ts).toLocaleTimeString();
}

export function DiagnosticsPage({
  nav,
  active = true,
}: {
  readonly nav: DiagnosticsNav;
  readonly active?: boolean;
}) {
  const [data, setData] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;

  const clientTasks = useTaskCenterStore((state) => state.tasks);
  const clientActiveTasks = clientTasks.filter(
    (task) => task.execution.status === "running" || task.execution.status === "processing",
  ).length;
  const clientSse = getSSESnapshot();

  const loadDiagnostics = useCallback(async (manual = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    if (manual) setRefreshing(true);
    try {
      const payload = await fetchJson<DiagnosticsPayload>("/diagnostics");
      if (!mountedRef.current) return;
      setData(payload ?? {});
      setError(null);
      setLastUpdatedAt(Date.now());
    } catch (cause) {
      if (!mountedRef.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 仅当页面激活且标签页可见时每 3 秒轮询一次，后台常驻时完全暂停。
  useEffect(() => {
    if (!active) return undefined;
    void loadDiagnostics(false);
    const tick = () => {
      if (!activeRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadDiagnostics(false);
    };
    const timer = window.setInterval(tick, POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        tick();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, loadDiagnostics]);

  const tasks = data?.tasks;
  const serverAgent = data?.agent;
  const agent = data?.localAgent;
  const rawTiming = serverAgent?.lastTiming;
  const timings = agent?.lastTimings ?? (rawTiming ? {
    spawnMs: rawTiming.spawnMs,
    initMs: rawTiming.initMs,
    sessionNewMs: rawTiming.sessionNewMs,
    submitMs: rawTiming.submitMs,
    firstEventMs: rawTiming.firstEventAt != null && rawTiming.startedAt != null ? rawTiming.firstEventAt - rawTiming.startedAt : null,
    firstTextMs: rawTiming.firstTextAt != null && rawTiming.startedAt != null ? rawTiming.firstTextAt - rawTiming.startedAt : null,
    durationMs: rawTiming.durationMs,
  } : undefined);
  const api = data?.api;
  const logs = data?.logs;
  const proc = data?.process;
  const memMb = data?.memory;
  const recentErrors: ReadonlyArray<string | { readonly timestamp?: number; readonly scope?: string; readonly message?: string }> =
    Array.isArray(data?.recentErrors) && data.recentErrors.length > 0
      ? data.recentErrors
      : (Array.isArray(api?.recentErrors)
        ? api.recentErrors.map((e) => ({
            timestamp: e.at,
            scope: e.code ?? `HTTP_${e.status ?? "?"}`,
            message: `${e.method ?? ""} ${e.path ?? ""} → ${e.status ?? ""}`.trim(),
          }))
        : []);

  const pids: ReadonlyArray<number> = Array.isArray(serverAgent?.pids) && serverAgent.pids.length > 0
    ? serverAgent.pids
    : Array.isArray(agent?.pids) && agent.pids.length > 0
      ? agent.pids
      : (Array.isArray(agent?.processes)
        ? agent.processes.map((item) => item.pid).filter((pid): pid is number => typeof pid === "number")
        : []);

  const apiRequestsTotal = api?.requestsTotal ?? api?.totalRequests;
  const apiInFlight = api?.inFlight ?? api?.inflight;
  const logPending = api?.queueLengths?.logPending ?? api?.queues?.logPending ?? api?.logPending;
  const taskWrites = api?.queueLengths?.taskWrites ?? api?.queues?.taskWrites ?? api?.taskWrites ?? tasks?.taskWrites ?? tasks?.writesPending;
  const rss = proc?.rss ?? proc?.rssBytes ?? (typeof memMb?.rssMb === "number" ? memMb.rssMb * 1024 * 1024 : undefined);
  const heapUsed = proc?.heapUsed ?? proc?.heapUsedBytes ?? (typeof memMb?.heapUsedMb === "number" ? memMb.heapUsedMb * 1024 * 1024 : undefined);
  const heapTotal = proc?.heapTotal ?? proc?.heapTotalBytes ?? (typeof memMb?.heapTotalMb === "number" ? memMb.heapTotalMb * 1024 * 1024 : undefined);

  return (
    <div className="max-w-5xl mx-auto px-5 py-8 md:px-10 md:py-12 space-y-6 fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
          <button
            type="button"
            onClick={nav.toDashboard}
            className="inline-flex items-center gap-1 hover:text-primary transition-colors"
          >
            <ChevronLeft size={14} />
            {tr("首页", "Home")}
          </button>
          <span className="text-border">/</span>
          <span className="text-foreground">{tr("性能诊断", "Diagnostics")}</span>
        </nav>

        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {active
              ? tr(`每 3 秒自动刷新 · 上次 ${formatTime(lastUpdatedAt)}`, `Polling every 3s · Last ${formatTime(lastUpdatedAt)}`)
              : tr("后台已暂停轮询", "Polling paused")}
          </span>
          <button
            type="button"
            onClick={() => void loadDiagnostics(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-secondary/60 disabled:opacity-50"
          >
            <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
            {tr("立即刷新", "Refresh")}
          </button>
        </div>
      </div>

      <div className="space-y-2 border-b border-border/40 pb-5">
        <div className="flex items-center gap-2.5">
          <Gauge size={24} className="text-primary shrink-0" />
          <h1 className="font-serif text-3xl md:text-4xl font-medium">
            {tr("运行与性能诊断", "Runtime Diagnostics")}
          </h1>
        </div>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {tr(
            "实时展示后端进程、本机 Agent 子进程、请求阶段耗时、队列与 SSE 指标。",
            "Live view of backend memory, local-agent workers, phase timings, queues, and SSE telemetry.",
          )}
        </p>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200">
        <ShieldCheck size={15} className="shrink-0 mt-0.5" />
        <span>
          {tr(
            "隐私说明：本页仅采集脱敏后的计数、耗时、进程 PID 与错误摘要，绝不展示 API Key、登录凭据或作品正文。",
            "Privacy note: This page shows only redacted counters, timings, worker PIDs, and error summaries — never API keys, credentials, or story prose.",
          )}
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold">
                {tr("无法读取 /api/v1/diagnostics", "Unable to read /api/v1/diagnostics")}
              </div>
              <div className="mt-0.5 break-words opacity-90">{error}</div>
            </div>
          </div>
          <span className="shrink-0 text-[11px] opacity-80">
            {tr("下方客户端 SSE 指标仍为实时值", "Client SSE metrics remain live")}
          </span>
        </div>
      )}

      {loading && !data ? (
        <div className="flex flex-col items-center justify-center py-20 space-y-3 text-muted-foreground">
          <div className="w-7 h-7 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
          <span className="text-xs">{tr("正在采样运行指标…", "Sampling runtime metrics…")}</span>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {/* Active Tasks */}
          <MetricCard
            icon={<Activity size={16} />}
            title={tr("活跃任务", "Active Tasks")}
            action={nav.toCreation ? (
              <button type="button" onClick={nav.toCreation} className="text-xs text-primary hover:underline">
                {tr("创作现场", "Studio")}
              </button>
            ) : undefined}
          >
            <MetricRow label={tr("已确认 / 进行中", "Confirmed / Active")} value={formatNumber(tasks?.confirmed ?? tasks?.active ?? clientActiveTasks)} />
            <MetricRow label={tr("操作数 (operations)", "Operations")} value={formatNumber(tasks?.operations)} />
            <MetricRow label={tr("任务快照总数", "Total snapshots")} value={formatNumber(tasks?.totalSnapshots ?? tasks?.total ?? clientTasks.length)} />
            <MetricRow label={tr("前端任务中心运行中", "Client active tasks")} value={formatNumber(clientActiveTasks)} />
          </MetricCard>

          {/* Local Agent */}
          <MetricCard
            icon={<Cpu size={16} />}
            title={tr("本机 Agent 内核与进程", "Local Agent Kernel & Pool")}
          >
            <MetricRow label={tr("当前内核", "Kernel")} value={serverAgent?.preset ?? agent?.kernel ?? (serverAgent?.configured ? "custom" : tr("未配置", "Not configured"))} mono />
            <MetricRow label={tr("运行模式", "Mode")} value={serverAgent?.mode ?? agent?.mode ?? "—"} mono />
            <MetricRow label={tr("空闲连接池", "Idle pool size")} value={formatNumber(serverAgent?.poolSize ?? agent?.poolSize)} />
            <MetricRow label={tr("活跃子进程数", "Active child processes")} value={formatNumber(serverAgent?.activeChildren ?? agent?.activeProcesses ?? agent?.processes?.length)} />
            <MetricRow
              label={tr("子进程 PID", "Worker PIDs")}
              value={pids.length > 0 ? pids.join(", ") : "—"}
              mono
            />
          </MetricCard>

          {/* Last Request Phase Timings */}
          <MetricCard
            icon={<Timer size={16} />}
            title={tr("最近请求阶段耗时", "Last Request Phase Timings")}
            className="md:col-span-2"
          >
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
              <TimingCell label={tr("启动耗时", "Spawn")} value={formatMs(timings?.spawnMs)} />
              <TimingCell label={tr("初始化", "Init")} value={formatMs(timings?.initMs)} />
              <TimingCell label={tr("建会话", "Session")} value={formatMs(timings?.sessionNewMs)} />
              <TimingCell label={tr("提交请求", "Submit")} value={formatMs(timings?.submitMs)} />
              <TimingCell label={tr("首事件", "First event")} value={formatMs(timings?.firstEvent ?? timings?.firstEventMs)} />
              <TimingCell label={tr("首段正文", "First text")} value={formatMs(timings?.firstText ?? timings?.firstTextMs)} />
              <TimingCell label={tr("总耗时", "Total")} value={formatMs(timings?.durationMs)} highlight />
            </div>
          </MetricCard>

          {/* API & Queues */}
          <MetricCard
            icon={<Terminal size={16} />}
            title={tr("API 请求与写入队列", "API Requests & Queues")}
          >
            <MetricRow label={tr("累计请求数", "Requests total")} value={formatNumber(apiRequestsTotal)} />
            <MetricRow label={tr("进行中请求", "In-flight requests")} value={formatNumber(apiInFlight)} />
            <MetricRow label={tr("日志待写队列", "Log pending queue")} value={formatNumber(logPending)} />
            <MetricRow label={tr("任务待写队列", "Task writes queue")} value={formatNumber(taskWrites)} />
          </MetricCard>

          {/* SSE */}
          <MetricCard
            icon={<Radio size={16} />}
            title={tr("SSE 事件总线", "SSE Event Stream")}
          >
            <MetricRow
              label={tr("服务端订阅者", "Server subscribers")}
              value={formatNumber(data?.sse?.subscribers)}
            />
            <MetricRow
              label={tr("服务端事件序号", "Server event seq")}
              value={formatNumber(data?.sse?.eventSeq ?? data?.sse?.latestSeq ?? data?.sse?.seq)}
              mono
            />
            <MetricRow
              label={tr("客户端连接 / 重连", "Client connected / reconnects")}
              value={`${clientSse.connected ? tr("已连接", "Connected") : tr("未连接", "Disconnected")} / ${clientSse.reconnectCount}`}
            />
            <MetricRow
              label={tr("客户端订阅数 / seq", "Client subscribers / seq")}
              value={`${clientSse.subscriberCount} / ${clientSse.latestSeq} (oldest ${clientSse.oldestSeq})`}
              mono
            />
          </MetricCard>

          {/* Logs */}
          <MetricCard
            icon={<ScrollText size={16} />}
            title={tr("日志缓冲与落盘", "Log Ring & Persistence")}
            action={nav.toLogs ? (
              <button type="button" onClick={() => nav.toLogs?.()} className="text-xs text-primary hover:underline">
                {tr("打开日志", "Open Logs")}
              </button>
            ) : undefined}
          >
            <MetricRow label={tr("环形缓冲大小", "Log ring size")} value={formatNumber(logs?.ringSize)} />
            <MetricRow label={tr("落盘写入错误", "Write errors")} value={formatNumber(logs?.writeErrors)} warn={(logs?.writeErrors ?? 0) > 0} />
            <MetricRow label={tr("丢弃条目", "Dropped entries")} value={formatNumber(logs?.dropped)} />
          </MetricCard>

          {/* Process Memory */}
          <MetricCard
            icon={<HardDrive size={16} />}
            title={tr("进程内存占用", "Process Memory")}
          >
            <MetricRow label="RSS" value={formatBytes(rss)} mono />
            <MetricRow label="JS Heap Used" value={formatBytes(heapUsed)} mono />
            <MetricRow label="JS Heap Total" value={formatBytes(heapTotal)} mono />
          </MetricCard>

          {/* Recent Errors */}
          <MetricCard
            icon={<AlertCircle size={16} />}
            title={tr(`最近错误（脱敏，${recentErrors.length}）`, `Recent Errors (redacted, ${recentErrors.length})`)}
            className="md:col-span-2"
          >
            {recentErrors.length === 0 ? (
              <div className="text-xs text-muted-foreground py-2">
                {tr("暂无记录到的运行错误。", "No recent runtime errors recorded.")}
              </div>
            ) : (
              <ul className="divide-y divide-border/40 text-xs font-mono">
                {recentErrors.slice(0, 20).map((entry, idx) => {
                  const text = typeof entry === "string"
                    ? entry
                    : `[${entry.scope ?? "runtime"}] ${entry.message ?? ""}`;
                  const ts = typeof entry === "object" && entry ? formatTime(entry.timestamp) : null;
                  return (
                    <li key={`${idx}-${ts ?? ""}-${text.slice(0, 24)}`} className="py-2 flex items-start gap-3">
                      {ts && <span className="shrink-0 text-muted-foreground/70">{ts}</span>}
                      <span className="text-destructive break-words min-w-0 flex-1">{text}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </MetricCard>
        </div>
      )}
    </div>
  );
}

function MetricCard({
  icon,
  title,
  action,
  className = "",
  children,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly action?: React.ReactNode;
  readonly className?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className={`rounded-2xl border border-border/60 bg-card p-5 shadow-sm space-y-3 ${className}`}>
      <div className="flex items-center justify-between gap-2 border-b border-border/40 pb-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground min-w-0">
          <span className="text-primary shrink-0">{icon}</span>
          <span className="truncate">{title}</span>
        </div>
        {action}
      </div>
      <div className="space-y-1.5">{children}</div>
    </section>
  );
}

function MetricRow({
  label,
  value,
  mono = false,
  warn = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
  readonly warn?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 text-xs">
      <span className="text-muted-foreground truncate">{label}</span>
      <span
        className={`text-right tabular-nums break-all ${mono ? "font-mono" : "font-medium"} ${
          warn ? "text-destructive" : "text-foreground"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function TimingCell({
  label,
  value,
  highlight = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border px-3 py-2.5 ${
        highlight
          ? "border-primary/30 bg-primary/5"
          : "border-border/50 bg-secondary/30"
      }`}
    >
      <div className="text-[11px] font-mono text-muted-foreground truncate">{label}</div>
      <div className={`mt-1 text-sm font-mono font-semibold tabular-nums ${highlight ? "text-primary" : "text-foreground"}`}>
        {value}
      </div>
    </div>
  );
}
