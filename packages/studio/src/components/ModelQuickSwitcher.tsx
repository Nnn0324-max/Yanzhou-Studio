import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Cpu,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  Sliders,
  Sparkles,
  Wifi,
  WifiOff,
  AlertTriangle,
  X,
  Zap,
} from "lucide-react";
import {
  useModelSwitcherStore,
  type EngineAvailability,
  type SwitchableModelOption,
} from "../store/model-switcher";
import { notify } from "../store/ui-feedback";
import { tr } from "../lib/app-language";
import { cn } from "../lib/utils";

function statusMeta(status: EngineAvailability): {
  readonly label: string;
  readonly className: string;
} {
  switch (status) {
    case "available":
      return {
        label: tr("可用", "Ready"),
        className: "bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)]",
      };
    case "not_logged_in":
      return {
        label: tr("未登录", "Sign in"),
        className: "bg-[var(--color-status-warning-surface)] text-[var(--color-status-warning-text)]",
      };
    case "error":
      return {
        label: tr("出错", "Error"),
        className: "bg-[var(--color-status-danger-surface)] text-[var(--color-status-danger-text)]",
      };
    default:
      return {
        label: tr("未就绪", "Unavailable"),
        className: "bg-well text-muted-foreground",
      };
  }
}

const ROLE_ROUTING_FIELDS = [
  { key: "writer", labelZh: "写作模型（正文生成）", labelEn: "Writing (drafting)", placeholder: "留空沿用当前默认模型" },
  { key: "auditor", labelZh: "审稿模型（连续性与质量审查）", labelEn: "Review (audit)", placeholder: "留空沿用当前默认模型" },
  { key: "reviser", labelZh: "修订模型（逐段建议与改写）", labelEn: "Revision (reviser)", placeholder: "留空沿用当前默认模型" },
  { key: "chat", labelZh: "对话模型（右侧 AI 栏与讨论）", labelEn: "Chat (assistant)", placeholder: "留空沿用当前默认模型" },
] as const;

/**
 * 常驻“引擎 · 模型”快捷按钮，放在写作页、AI 输入框旁与底部状态条。
 * 点击或按 Ctrl+Shift+M 打开统一切换面板。
 */
export function ModelQuickTrigger({
  compact = false,
  className = "",
  onAfterSwitch,
}: {
  readonly compact?: boolean;
  readonly className?: string;
  readonly onAfterSwitch?: (option: SwitchableModelOption) => void;
}) {
  const activeEngineLabel = useModelSwitcherStore((s) => s.activeEngineLabel);
  const activeModelLabel = useModelSwitcherStore((s) => s.activeModelLabel);
  const activeSupportsStreaming = useModelSwitcherStore((s) => s.activeSupportsStreaming);
  const switching = useModelSwitcherStore((s) => s.switching);
  const refresh = useModelSwitcherStore((s) => s.refresh);
  const setOpen = useModelSwitcherStore((s) => s.setOpen);
  const lastRefreshedAt = useModelSwitcherStore((s) => s.lastRefreshedAt);

  useEffect(() => {
    if (!lastRefreshedAt) {
      void refresh(false);
    }
  }, [lastRefreshedAt, refresh]);

  // 透传外部回调（可选）
  void onAfterSwitch;

  const displayText = activeModelLabel && activeModelLabel !== "内核默认模型" && activeModelLabel !== "默认模型"
    ? `${activeEngineLabel} · ${activeModelLabel}`
    : `${activeEngineLabel} · ${activeModelLabel || tr("默认", "Default")}`;

  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      data-testid="model-quick-trigger"
      title={`${displayText}（${tr("快捷键", "Shortcut")} Ctrl+Shift+M）`}
      className={cn(
        "inline-flex min-w-0 max-w-[260px] items-center gap-1.5 rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] text-foreground transition-colors hover:border-[var(--color-border-strong)] hover:bg-secondary/70",
        compact ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-xs",
        className,
      )}
    >
      {switching ? (
        <Loader2 size={12} className="shrink-0 animate-spin text-primary" aria-hidden="true" />
      ) : (
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            activeSupportsStreaming ? "bg-[var(--color-complete)]" : "bg-[var(--color-status-warning-text)]",
          )}
          title={activeSupportsStreaming ? tr("支持实时流式", "Supports streaming") : tr("整段返回（非流式）", "Batch output")}
        />
      )}
      <span className="truncate font-medium">{displayText}</span>
      <ChevronDown size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

/**
 * 全局模型切换浮层（Ctrl+Shift+M 呼出）。
 * 读取实时检测结果，支持搜索、最近使用置顶、状态与流式标签、高级分角色模型路由。
 */
export function ModelSwitcherModal({
  onSelectCallback,
  onNavigateServices,
}: {
  readonly onSelectCallback?: (option: SwitchableModelOption) => void;
  readonly onNavigateServices?: () => void;
}) {
  const open = useModelSwitcherStore((s) => s.open);
  const setOpen = useModelSwitcherStore((s) => s.setOpen);
  const loading = useModelSwitcherStore((s) => s.loading);
  const switching = useModelSwitcherStore((s) => s.switching);
  const error = useModelSwitcherStore((s) => s.error);
  const options = useModelSwitcherStore((s) => s.options);
  const activeKey = useModelSwitcherStore((s) => s.activeKey);
  const recent = useModelSwitcherStore((s) => s.recent);
  const roleOverrides = useModelSwitcherStore((s) => s.roleOverrides);
  const refresh = useModelSwitcherStore((s) => s.refresh);
  const selectOption = useModelSwitcherStore((s) => s.selectOption);
  const saveRoleOverrides = useModelSwitcherStore((s) => s.saveRoleOverrides);

  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"models" | "advanced">("models");
  const [draftOverrides, setDraftOverrides] = useState<Record<string, string>>({});
  const [savingOverrides, setSavingOverrides] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setDraftOverrides({ ...roleOverrides });
      window.setTimeout(() => searchInputRef.current?.focus(), 20);
    }
  }, [open, roleOverrides]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, setOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const hay = [
        opt.engineLabel,
        opt.engineId,
        opt.modelLabel,
        opt.modelId,
        opt.mode ?? "",
        opt.supportsStreaming ? "流式 stream delta" : "整段 batch final",
        opt.isFreeHint ? "免费 free" : "",
      ].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  const recentOptions = useMemo(() => {
    if (query.trim()) return [];
    const byKey = new Map(options.map((o) => [o.key, o]));
    return recent
      .map((r) => byKey.get(r.key))
      .filter((o): o is SwitchableModelOption => Boolean(o))
      .slice(0, 4);
  }, [options, recent, query]);

  const localOptions = useMemo(
    () => filtered.filter((o) => o.kind === "local-agent"),
    [filtered],
  );
  const apiOptions = useMemo(
    () => filtered.filter((o) => o.kind === "api"),
    [filtered],
  );

  if (!open) return null;

  const handleChoose = async (opt: SwitchableModelOption) => {
    if (switching) return;
    try {
      await selectOption(opt);
      notify({
        kind: "success",
        title: tr(`已切换模型：${opt.engineLabel} · ${opt.modelLabel}`, `Switched to ${opt.engineLabel} · ${opt.modelLabel}`),
        detail: tr("将在下一次生成生效，正在运行的任务不受影响。", "Takes effect on the next generation; running tasks continue unaffected."),
      });
      onSelectCallback?.(opt);
      setOpen(false);
    } catch (err) {
      notify({
        kind: "error",
        title: tr("切换模型失败", "Failed to switch model"),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveAdvanced = async () => {
    setSavingOverrides(true);
    try {
      await saveRoleOverrides(draftOverrides);
      notify({
        kind: "success",
        title: tr("分角色模型路由已保存", "Role model routing saved"),
        detail: tr("写作、审稿、修订与对话将分别按设定路由。", "Writing, review, revision, and chat routes updated."),
      });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("保存失败", "Failed to save"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingOverrides(false);
    }
  };

  const renderRow = (opt: SwitchableModelOption, sectionPrefix: string) => {
    const isActive = opt.key === activeKey;
    const badge = statusMeta(opt.status);
    const disabled = opt.status === "unavailable" || switching;

    return (
      <button
        key={`${sectionPrefix}:${opt.key}`}
        type="button"
        disabled={disabled}
        onClick={() => void handleChoose(opt)}
        data-testid={`model-option-${opt.engineId}-${opt.modelId}`}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-[4px] px-2.5 py-2 text-left text-xs transition-colors",
          isActive
            ? "bg-selected text-foreground ring-1 ring-inset ring-primary/35"
            : "hover:bg-secondary/75 text-foreground",
          disabled && "opacity-55 cursor-not-allowed hover:bg-transparent",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-medium truncate">{opt.engineLabel}</span>
            <span className="text-muted-foreground">·</span>
            <span className="truncate font-mono text-[12px] text-foreground">{opt.modelLabel}</span>
            {opt.isFreeHint && (
              <span className="rounded-[4px] bg-[var(--color-status-success-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-status-success-text)]">
                {tr("免费", "Free")}
              </span>
            )}
          </div>
          {opt.statusNote && opt.status !== "available" && (
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{opt.statusNote}</p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10px] font-medium",
              opt.supportsStreaming
                ? "bg-[var(--color-status-info-surface)] text-[var(--color-status-info-text)]"
                : "bg-well text-muted-foreground",
            )}
            title={opt.supportsStreaming ? tr("支持实时逐字流式输出", "Live streaming") : tr("不支持流式，完成后整段出现", "Non-streaming batch")}
          >
            {opt.supportsStreaming ? <Zap size={10} aria-hidden="true" /> : <WifiOff size={10} aria-hidden="true" />}
            {opt.supportsStreaming ? tr("流式", "Stream") : tr("整段", "Batch")}
          </span>
          <span className={cn("rounded-[4px] px-1.5 py-0.5 text-[10px] font-medium", badge.className)}>
            {badge.label}
          </span>
          {isActive && <Check size={14} className="text-primary" aria-hidden="true" />}
        </div>
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/35 pt-[10vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label={tr("切换引擎与模型", "Switch engine and model")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-[600px] overflow-hidden rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-surface-overlay)] shadow-[var(--shadow-dialog)]">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-4 py-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setTab("models")}
              className={cn(
                "inline-flex items-center gap-1.5 pb-0.5 text-xs font-semibold transition-colors border-b-2",
                tab === "models"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Cpu size={13} aria-hidden="true" />
              {tr("切换引擎与模型", "Engines & Models")}
            </button>
            <button
              type="button"
              onClick={() => setTab("advanced")}
              data-testid="model-switcher-advanced-tab"
              className={cn(
                "inline-flex items-center gap-1.5 pb-0.5 text-xs font-semibold transition-colors border-b-2",
                tab === "advanced"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Sliders size={13} aria-hidden="true" />
              {tr("高级（分角色路由）", "Advanced (Role routing)")}
            </button>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void refresh(true)}
              disabled={loading}
              title={tr("重新检测本机引擎与服务商", "Re-detect engines and providers")}
              className="inline-flex size-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={tr("关闭", "Close")}
              className="inline-flex size-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        {tab === "models" ? (
          <>
            {/* Search bar */}
            <div className="border-b border-[var(--color-border-subtle)] px-3 py-2">
              <div className="relative flex items-center">
                <Search size={14} className="pointer-events-none absolute left-2.5 text-muted-foreground" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={tr("搜索引擎、模型名、流式或免费模型…", "Search engine, model, streaming…")}
                  data-testid="model-switcher-search"
                  className="yz-input h-8 pl-8 pr-3 text-xs"
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{tr("切换仅作用于下一次生成，不会打断当前任务。", "Switching applies to the next generation without interrupting active tasks.")}</span>
                <kbd className="rounded-[4px] border border-[var(--color-border-subtle)] bg-well px-1.5 py-0.5 font-mono text-[10px]">Ctrl+Shift+M</kbd>
              </div>
            </div>

            {error && (
              <div className="mx-3 mt-2 flex items-center gap-2 rounded-[4px] bg-[var(--color-status-danger-surface)] px-3 py-2 text-xs text-danger-text">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {/* List */}
            <div className="max-h-[55vh] overflow-y-auto p-2 space-y-3">
              {loading && options.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                  <Loader2 size={14} className="animate-spin" />
                  {tr("正在读取引擎与模型检测结果…", "Loading detected engines and models…")}
                </div>
              ) : (
                <>
                  {recentOptions.length > 0 && (
                    <section>
                      <div className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-medium text-muted-foreground">
                        <Clock size={11} aria-hidden="true" />
                        {tr("最近使用", "Recent")}
                      </div>
                      <div className="space-y-0.5">
                        {recentOptions.map((opt) => renderRow(opt, "recent"))}
                      </div>
                    </section>
                  )}

                  {localOptions.length > 0 && (
                    <section>
                      <div className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-medium text-muted-foreground">
                        <Sparkles size={11} aria-hidden="true" />
                        {tr("本机 Agent 内核", "Local Agent Kernels")}
                      </div>
                      <div className="space-y-0.5">
                        {localOptions.map((opt) => renderRow(opt, "local"))}
                      </div>
                    </section>
                  )}

                  {apiOptions.length > 0 && (
                    <section>
                      <div className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-medium text-muted-foreground">
                        <Wifi size={11} aria-hidden="true" />
                        {tr("已连接的 API 服务商", "Connected API Providers")}
                      </div>
                      <div className="space-y-0.5">
                        {apiOptions.map((opt) => renderRow(opt, "api"))}
                      </div>
                    </section>
                  )}

                  {localOptions.length === 0 && apiOptions.length === 0 && (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      {tr("没有匹配的引擎或模型。", "No matching engines or models.")}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] bg-rail/60 px-3 py-2 text-[11px] text-muted-foreground">
              <span>{tr(`共 ${options.length} 个检测项`, `${options.length} detected options`)}</span>
              {onNavigateServices && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onNavigateServices();
                  }}
                  className="text-ink-accent hover:underline"
                >
                  {tr("管理 API 服务商与登录态 →", "Manage providers & credentials →")}
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="p-4 space-y-3">
            <p className="text-xs leading-5 text-muted-foreground">
              {tr(
                "沿用项目现有模型路由（modelOverrides）：可为写作、审稿、修订、对话分别指定模型 ID，留空则统一使用上方默认模型。",
                "Uses existing project model routing (modelOverrides) to assign separate models per role.",
              )}
            </p>
            <div className="space-y-2.5">
              {ROLE_ROUTING_FIELDS.map((field) => (
                <label key={field.key} className="block space-y-1">
                  <span className="text-xs font-medium text-foreground">
                    {tr(field.labelZh, field.labelEn)}
                  </span>
                  <input
                    type="text"
                    value={draftOverrides[field.key] ?? ""}
                    onChange={(e) => setDraftOverrides((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                    className="yz-input h-8 font-mono text-xs"
                  />
                </label>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTab("models")}
                className="yz-btn yz-btn-outline h-8 text-xs"
              >
                {tr("返回列表", "Back")}
              </button>
              <button
                type="button"
                disabled={savingOverrides}
                onClick={() => void handleSaveAdvanced()}
                className="yz-btn yz-btn-primary h-8 text-xs"
              >
                {savingOverrides && <Loader2 size={12} className="animate-spin" />}
                {tr("保存分角色路由", "Save routing")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
