import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  useModelSwitcherStore,
  type EngineAvailability,
  type SwitchableModelOption,
} from "../store/model-switcher";
import { SegmentedPill } from "./SegmentedPill";
import { notify, useUiFeedbackStore } from "../store/ui-feedback";
import { tr } from "../lib/app-language";
import { cn } from "../lib/utils";

export function formatShortModelName(modelLabel: string): string {
  const cleaned = modelLabel.trim();
  if (!cleaned || cleaned === "内核默认模型" || cleaned === "默认模型") return tr("默认模型", "Default");
  const stripped = cleaned.replace(/^(opencode|deepseek-account|openai|anthropic|google|openrouter)\//i, "");
  return stripped || cleaned;
}

function formatCompactEngineLabel(engineLabel: string): string {
  return engineLabel.replace(/\s*[（(][^）)]+[）)]\s*/g, "").trim();
}

function abnormalStatusMeta(status: EngineAvailability): {
  readonly label: string;
  readonly className: string;
} | null {
  switch (status) {
    case "available":
      return null; // 正常可用项不重复打标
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
        className: "bg-[var(--soft)] text-[var(--sub)]",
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
 * 浮岛风格模型触发胶囊：
 * - variant="dock"：用于写作页底部墨岛（白字暗底胶囊）
 * - variant="glass"：用于非写作页左下角唯一浮岛胶囊
 */
export function ModelQuickTrigger({
  compact = false,
  variant = "glass",
  className = "",
  onAfterSwitch,
}: {
  readonly compact?: boolean;
  readonly variant?: "dock" | "glass";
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

  void onAfterSwitch;

  const shortEngine = formatCompactEngineLabel(activeEngineLabel);
  const shortModel = formatShortModelName(activeModelLabel);
  const isFreeModel = /-free$/i.test(shortModel) || /free|免费/i.test(activeModelLabel);
  const dockText = shortModel.replace(/-free$/i, "");
  const glassText = `${shortEngine} · ${shortModel}`;

  if (variant === "dock") {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="model-quick-trigger"
        title={`${activeEngineLabel} · ${activeModelLabel || tr("默认", "Default")}（Ctrl+Shift+M）`}
        className={cn(
          "inline-flex h-8 max-w-[196px] items-center gap-1.5 rounded-full px-3 text-[13px] text-white/95 transition-colors hover:bg-white/12",
          className,
        )}
      >
        {switching ? (
          <Loader2 size={12} className="shrink-0 animate-spin text-white" aria-hidden="true" />
        ) : (
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              activeSupportsStreaming ? "bg-[#7ce0c6]" : "bg-[#f4c77b]",
            )}
          />
        )}
        <span className="truncate font-medium">{dockText}</span>
        {isFreeModel && (
          <span
            className="shrink-0 rounded-full bg-[#7ce0c6]/22 px-1.5 py-px text-[10px] font-semibold leading-tight text-[#7ce0c6]"
            title={tr("免费模型", "Free model")}
          >
            {tr("免", "Free")}
          </span>
        )}
        <ChevronDown size={13} className="shrink-0 text-white/70" aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      data-testid="model-quick-trigger"
      title={`${activeEngineLabel} · ${activeModelLabel || tr("默认", "Default")}（Ctrl+Shift+M）`}
      className={cn(
        "yz-island yz-island-pill inline-flex min-w-0 max-w-[260px] items-center gap-2 text-[var(--ink)] transition-colors hover:brightness-[1.03]",
        compact ? "h-8 px-3 text-xs" : "h-9 px-3.5 text-[13px]",
        className,
      )}
    >
      {switching ? (
        <Loader2 size={12} className="shrink-0 animate-spin text-[var(--blue)]" aria-hidden="true" />
      ) : (
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            activeSupportsStreaming ? "bg-[var(--color-complete)]" : "bg-[var(--color-status-warning-text)]",
          )}
        />
      )}
      <span className="truncate font-medium">{glassText}</span>
      <ChevronDown size={13} className="shrink-0 text-[var(--sub)]" aria-hidden="true" />
    </button>
  );
}

/**
 * 浮岛模型切换弹层（Ctrl+Shift+M 呼出，从触发位置展开 250ms cubic-bezier(.2,.8,.2,1)）：
 * - 不在每行重复「可用」「流式」，只标异常项与不支持流式项
 * - 支持搜索、最近使用置顶、按引擎分组、高级分角色路由
 */
export function ModelSwitcherModal({
  anchor = "dock",
  onSelectCallback,
  onNavigateServices,
}: {
  readonly anchor?: "dock" | "bottom-left";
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
  const [showAll, setShowAll] = useState(false);
  const [draftOverrides, setDraftOverrides] = useState<Record<string, string>>({});
  const [savingOverrides, setSavingOverrides] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      // 打开模型弹层时先收起残留提示胶囊，避免压在浮层后方
      useUiFeedbackStore.getState().clear();
      setQuery("");
      setShowAll(false);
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

  const localGroups = useMemo(() => {
    const groups = new Map<string, SwitchableModelOption[]>();
    for (const opt of filtered) {
      if (opt.kind !== "local-agent") continue;
      const groupName = formatCompactEngineLabel(opt.engineLabel);
      const bucket = groups.get(groupName) ?? [];
      bucket.push(opt);
      groups.set(groupName, bucket);
    }
    return [...groups.entries()];
  }, [filtered]);

  const apiGroups = useMemo(() => {
    const groups = new Map<string, SwitchableModelOption[]>();
    for (const opt of filtered) {
      if (opt.kind !== "api") continue;
      const groupName = formatCompactEngineLabel(opt.engineLabel);
      const bucket = groups.get(groupName) ?? [];
      bucket.push(opt);
      groups.set(groupName, bucket);
    }
    return [...groups.entries()];
  }, [filtered]);

  // 常用快速列表（默认从墨岛/左下角弹出时精简展示最常用 6 个，避免整屏沉重感；搜索或点「展开全部」立即可看全部）
  const quickPickOptions = useMemo(() => {
    const picked: SwitchableModelOption[] = [];
    const seen = new Set<string>();
    const add = (opt: SwitchableModelOption | undefined) => {
      if (!opt || seen.has(opt.key)) return;
      seen.add(opt.key);
      picked.push(opt);
    };
    add(options.find((o) => o.key === activeKey));
    for (const r of recentOptions) add(r);
    for (const opt of options) {
      if (picked.length >= 6) break;
      if (opt.status === "available" && opt.modelId !== "auto") add(opt);
    }
    for (const opt of options) {
      if (picked.length >= 6) break;
      add(opt);
    }
    return picked.slice(0, 6);
  }, [activeKey, options, recentOptions]);

  const isExpandedList = showAll || Boolean(query.trim()) || options.length <= 6;

  if (!open) return null;

  const handleChoose = async (opt: SwitchableModelOption) => {
    if (switching) return;
    try {
      await selectOption(opt);
      notify({
        kind: "success",
        title: tr(`已切换至 ${formatShortModelName(opt.modelLabel)}`, `Switched to ${formatShortModelName(opt.modelLabel)}`),
        detail: tr("将在下一次生成生效，当前任务不受影响", "Applies on next generation"),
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
        title: tr("分角色模型路由已保存", "Role routing saved"),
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

  const renderRow = (opt: SwitchableModelOption, sectionPrefix: string, showEnginePrefix = false) => {
    const isActive = opt.key === activeKey;
    const abnormal = abnormalStatusMeta(opt.status);
    const disabled = opt.status === "unavailable" || switching;
    const shortName = formatShortModelName(opt.modelLabel);
    const isDefaultOpt = !opt.modelId || opt.modelId === "auto" || opt.modelLabel === "内核默认模型" || opt.modelLabel === "默认模型";

    return (
      <button
        key={`${sectionPrefix}:${opt.key}`}
        type="button"
        disabled={disabled}
        onClick={() => void handleChoose(opt)}
        data-testid={`model-option-${opt.engineId}-${opt.modelId}`}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-full px-3.5 py-1.5 text-left text-[13px] transition-colors",
          isActive
            ? "bg-[var(--tint)] text-[var(--ink)] font-medium"
            : "hover:bg-[var(--soft)] text-[var(--ink)]",
          disabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {showEnginePrefix && (
              <span className="shrink-0 text-xs text-[var(--sub)]">
                {formatCompactEngineLabel(opt.engineLabel)} ·
              </span>
            )}
            <span
              className={cn(
                "truncate",
                isDefaultOpt ? "font-sans text-[13px] font-medium text-[var(--ink)]" : "font-mono text-[12.5px]",
              )}
            >
              {shortName}
            </span>
            {isDefaultOpt && (
              <span className="shrink-0 rounded-full bg-[var(--soft)] px-2 py-0.5 text-[10px] text-[var(--sub)]">
                {tr("跟随引擎默认", "Engine default")}
              </span>
            )}
            {opt.isFreeHint && (
              <span className="shrink-0 rounded-full bg-[var(--color-status-success-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-status-success-text)]">
                {tr("免费", "Free")}
              </span>
            )}
          </div>
          {opt.statusNote && opt.status !== "available" && (
            <p className="mt-0.5 truncate text-[11px] text-[var(--sub)]">{opt.statusNote}</p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* 只标不支持流式与异常状态，不每行重复“可用”“流式” */}
          {!opt.supportsStreaming && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-[var(--soft)] px-2 py-0.5 text-[10px] text-[var(--sub)]"
              title={tr("不支持流式，完成后整段出现", "Non-streaming batch")}
            >
              <WifiOff size={10} aria-hidden="true" />
              {tr("不支持流式", "Batch")}
            </span>
          )}
          {abnormal && (
            <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-medium", abnormal.className)}>
              {abnormal.label}
            </span>
          )}
          <span className="flex w-4 shrink-0 items-center justify-center">
            {isActive && <Check size={14} className="text-[var(--blue)]" aria-hidden="true" />}
          </span>
        </div>
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[100]"
      role="dialog"
      aria-modal="true"
      aria-label={tr("切换引擎与模型", "Switch engine and model")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className={cn(
          "yz-island-popover yz-unfold-up fixed w-[min(436px,calc(100vw-32px))] overflow-hidden p-3.5 space-y-2.5",
          anchor === "dock"
            ? "bottom-[82px] left-1/2 -translate-x-1/2"
            : "bottom-[72px] left-[136px]",
        )}
      >
        {/* Header with Segmented Pill */}
        <div className="flex items-center justify-between gap-2">
          <SegmentedPill
            variant="soft"
            size="sm"
            value={tab}
            onChange={setTab}
            ariaLabel={tr("模型设置视图", "Model view")}
            options={[
              { id: "models", label: tr("引擎与模型", "Models") },
              { id: "advanced", label: tr("高级路由", "Advanced") },
            ]}
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refresh(true)}
              disabled={loading}
              title={tr("重新检测本地引擎与服务商", "Re-detect engines")}
              className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs text-[var(--sub)] hover:bg-[var(--soft)] hover:text-[var(--ink)]"
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              {tr("刷新", "Refresh")}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={tr("关闭", "Close")}
              className="inline-flex size-8 items-center justify-center rounded-full text-[var(--sub)] hover:bg-[var(--soft)] hover:text-[var(--ink)]"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        {tab === "models" ? (
          <>
            {/* Search Pill */}
            <div className="space-y-1.5">
              <div className="relative flex items-center rounded-full bg-[var(--soft)] px-3.5 focus-within:ring-2 focus-within:ring-[var(--blue)]/35">
                <Search size={14} className="shrink-0 text-[var(--sub)]" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={tr("搜索引擎、模型名或免费模型…", "Search engine or model…")}
                  data-testid="model-switcher-search"
                  className="yz-cmd-input h-9 w-full border-0 bg-transparent pl-2.5 text-[13px] text-[var(--ink)] outline-none placeholder:text-[var(--sub)]"
                />
              </div>
              <p className="px-2 text-[11px] text-[var(--sub)]">
                {tr("切换仅作用于下一次生成，不会打断当前任务。", "Applies to next generation without interrupting active tasks.")}
              </p>
            </div>

            {error && (
              <div className="flex items-center gap-2 rounded-[16px] bg-[var(--color-status-danger-surface)] px-3.5 py-2 text-xs text-danger-text">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {/* Scrollable List: 默认展示常用 6 个，点「展开全部」或搜索即看完整分组列表 */}
            <div className="relative">
              <div className="yz-model-scroll max-h-[320px] overflow-y-auto pr-1 pb-2 space-y-2">
                {loading && options.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--sub)]">
                    <Loader2 size={14} className="animate-spin" />
                    {tr("正在读取检测结果…", "Loading detected models…")}
                  </div>
                ) : !isExpandedList ? (
                  <section className="space-y-1">
                    <div className="flex items-center gap-1.5 px-3 text-[11px] font-medium text-[var(--sub)]">
                      <Sparkles size={11} aria-hidden="true" />
                      {tr("常用模型", "Quick pick")}
                    </div>
                    <div className="space-y-0.5">
                      {quickPickOptions.map((opt) => renderRow(opt, "quick", true))}
                    </div>
                  </section>
                ) : (
                  <>
                    {recentOptions.length > 0 && (
                      <section className="space-y-1">
                        <div className="flex items-center gap-1.5 px-3 text-[11px] font-medium text-[var(--sub)]">
                          <Clock size={11} aria-hidden="true" />
                          {tr("最近使用", "Recent")}
                        </div>
                        <div className="space-y-0.5">
                          {recentOptions.map((opt) => renderRow(opt, "recent", true))}
                        </div>
                      </section>
                    )}

                    {localGroups.length > 0 && (
                      <section className="space-y-1.5">
                        <div className="flex items-center gap-1.5 px-3 text-[11px] font-medium text-[var(--sub)]">
                          <Sparkles size={11} aria-hidden="true" />
                          {tr("本地已连接引擎", "Local Engines")}
                        </div>
                        {localGroups.map(([engineName, items]) => (
                          <div key={engineName} className="space-y-0.5">
                            <div className="px-3 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--sub)]">
                              {engineName}
                            </div>
                            {items.map((opt) => renderRow(opt, `local-${engineName}`, false))}
                          </div>
                        ))}
                      </section>
                    )}

                    {apiGroups.length > 0 && (
                      <section className="space-y-1.5">
                        <div className="flex items-center gap-1.5 px-3 text-[11px] font-medium text-[var(--sub)]">
                          <Wifi size={11} aria-hidden="true" />
                          {tr("API 服务商", "API Providers")}
                        </div>
                        {apiGroups.map(([providerName, items]) => (
                          <div key={providerName} className="space-y-0.5">
                            <div className="px-3 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--sub)]">
                              {providerName}
                            </div>
                            {items.map((opt) => renderRow(opt, `api-${providerName}`, false))}
                          </div>
                        ))}
                      </section>
                    )}

                    {localGroups.length === 0 && apiGroups.length === 0 && (
                      <div className="py-6 text-center text-xs text-[var(--sub)]">
                        {tr("没有匹配的引擎或模型。", "No matching models.")}
                      </div>
                    )}
                  </>
                )}
              </div>
              {isExpandedList && filtered.length > 7 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-[var(--color-surface-overlay)] to-transparent"
                />
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between pt-1 px-1 text-[11px] text-[var(--sub)]">
              {!isExpandedList ? (
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="font-medium text-[var(--ink)] hover:text-[var(--blue)]"
                >
                  {tr(`展开全部 ${options.length} 个模型 ⌄`, `Show all ${options.length} models ⌄`)}
                </button>
              ) : (
                <span>
                  {tr(`共 ${options.length} 个模型 · 均支持实时流式`, `${options.length} models · streaming`)}
                </span>
              )}
              {onNavigateServices && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onNavigateServices();
                  }}
                  className="font-medium text-[var(--blue)] hover:underline"
                >
                  {tr("管理服务商 →", "Manage providers →")}
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="space-y-3 pt-1">
            <p className="text-xs leading-5 text-[var(--sub)]">
              {tr("沿用现有模型路由（modelOverrides）：可为写作、审稿、修订、对话分别指定模型，留空则沿用默认模型。", "Assign separate models per role; leave blank to use default.")}
            </p>
            <div className="space-y-2.5">
              {ROLE_ROUTING_FIELDS.map((field) => (
                <label key={field.key} className="block space-y-1">
                  <span className="px-1 text-xs font-medium text-[var(--ink)]">
                    {tr(field.labelZh, field.labelEn)}
                  </span>
                  <input
                    type="text"
                    value={draftOverrides[field.key] ?? ""}
                    onChange={(e) => setDraftOverrides((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                    className="h-9 w-full rounded-full border-0 bg-[var(--soft)] px-4 font-mono text-xs text-[var(--ink)] outline-none focus:ring-2 focus:ring-[var(--blue)]/35 placeholder:text-[var(--sub)]"
                  />
                </label>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTab("models")}
                className="yz-btn yz-btn-secondary h-8 text-xs"
              >
                {tr("返回", "Back")}
              </button>
              <button
                type="button"
                disabled={savingOverrides}
                onClick={() => void handleSaveAdvanced()}
                className="yz-btn yz-btn-primary h-8 text-xs"
              >
                {savingOverrides && <Loader2 size={12} className="animate-spin" />}
                {tr("保存路由", "Save")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
