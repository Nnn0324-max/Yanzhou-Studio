import { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  GitFork,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  NarrativeForecastSchema,
  type ForecastBranch,
  type ForecastRisk,
  type NarrativeForecast,
} from "@actalk/inkos-core/forecast/schema";
import type { ToolExecution } from "../../store/chat/types";
import { tr } from "../../lib/app-language";

export type NarrativeForecastPreviewDetails =
  | {
      readonly kind: "forecast";
      readonly forecast: NarrativeForecast;
      readonly stale: boolean;
    }
  | {
      readonly kind: "selected";
      readonly branchId: string;
      readonly planPath: string;
      readonly stale: boolean;
    };

export interface NarrativeForecastPreviewProps {
  readonly exec: ToolExecution;
  readonly onSelectBranch?: (forecastId: string, branchId: string) => void | Promise<void>;
  readonly onRecheck?: (forecastId: string) => void | Promise<void>;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function getNarrativeForecastPreviewDetails(exec: ToolExecution): NarrativeForecastPreviewDetails | null {
  if (!["create_narrative_forecast", "get_narrative_forecast", "select_narrative_branch"].includes(exec.tool)) {
    return null;
  }
  const details = recordOf(exec.details);
  if (!details) return null;

  if (details.kind === "narrative_forecast_created" || details.kind === "narrative_forecast") {
    const parsed = NarrativeForecastSchema.safeParse(details.forecast);
    if (!parsed.success) return null;
    return {
      kind: "forecast",
      forecast: parsed.data,
      stale: details.stale === true || parsed.data.status === "stale",
    };
  }

  if (details.kind === "narrative_branch_selected") {
    const branchId = nonEmptyString(details.branchId);
    const planPath = nonEmptyString(details.planPath);
    if (!branchId || !planPath) return null;
    return { kind: "selected", branchId, planPath, stale: details.stale === true };
  }

  return null;
}

export function buildNarrativeForecastSelectionInstruction(
  forecastId: string,
  branchId: string,
  language: "zh" | "en",
): string {
  return language === "zh"
    ? `请调用 select_narrative_branch，选择推演 ${forecastId} 的 ${branchId}。只保存候选计划，不修改正文、大纲或正史状态。`
    : `Call select_narrative_branch for ${branchId} in forecast ${forecastId}. Save only the candidate plan; do not modify prose, outlines, or canonical state.`;
}

export function buildNarrativeForecastRecheckInstruction(
  forecastId: string,
  language: "zh" | "en",
): string {
  return language === "zh"
    ? `请调用 get_narrative_forecast，重新核验推演 ${forecastId} 是否已经过期。`
    : `Call get_narrative_forecast for forecast ${forecastId} and report whether it is stale.`;
}

const RISK_LABELS: Record<ForecastRisk["kind"], readonly [string, string]> = {
  continuity: ["连续性", "Continuity"],
  causality: ["因果", "Causality"],
  character: ["人物", "Character"],
};

function label(zh: boolean, values: readonly [string, string]): string {
  return zh ? values[0] : values[1];
}

function RiskPills({ risks, zh }: { risks: readonly ForecastRisk[]; zh: boolean }) {
  if (risks.length === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-[3px] bg-[var(--color-status-success-surface)] px-1.5 py-0.5 text-xs text-[var(--color-status-success-text)]">
        <ShieldCheck size={11} />
        {zh ? "未发现硬风险" : "No hard risks"}
      </span>
    );
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {risks.map((risk, index) => (
        <span
          key={`${risk.kind}-${index}`}
          title={risk.description}
          className="inline-flex items-center rounded-[3px] bg-[var(--color-status-warning-surface)] px-1.5 py-0.5 text-xs text-[var(--color-status-warning-text)]"
        >
          {label(zh, RISK_LABELS[risk.kind])}
        </span>
      ))}
    </div>
  );
}

function ChangeList({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted-foreground">{title}</div>
      <ul className="space-y-1 text-xs leading-5 text-muted-foreground">
        {items.map((item, index) => <li key={index}>· {item}</li>)}
      </ul>
    </div>
  );
}

function BranchCard({
  branch,
  forecastId,
  stale,
  zh,
  pending,
  onSelect,
}: {
  readonly branch: ForecastBranch;
  readonly forecastId: string;
  readonly stale: boolean;
  readonly zh: boolean;
  readonly pending: boolean;
  readonly onSelect?: (branchId: string) => void;
}) {
  return (
    <article className="flex min-w-0 flex-col rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-3">
      
      

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono text-xs text-muted-foreground">{branch.branchId}</div>
          <h4 className="mt-0.5 text-[14px] font-semibold leading-5 text-foreground">{branch.title}</h4>
        </div>
        <div className="shrink-0 rounded-[4px] border border-[var(--color-border-subtle)] bg-rail px-2 py-1 text-right">
          <div className="text-[14px] font-semibold leading-none tabular-nums text-accent-foreground">{branch.intentAlignment.score}</div>
          <div className="mt-1 text-[10px] text-muted-foreground">{zh ? "意图" : "intent"}</div>
        </div>
      </div>

      <p className="mt-3 text-xs leading-5 text-muted-foreground">{branch.premise}</p>

      <ol className="mt-2.5 space-y-1.5 border-l border-[var(--color-border-default)] pl-2.5">
        {branch.beats.map((beat) => (
          <li key={`${branch.branchId}-${beat.chapter}`} className="text-xs leading-5 text-foreground">
            <span className="font-medium text-accent-foreground">{zh ? `第 ${beat.chapter} 章` : `Ch. ${beat.chapter}`}</span>
            <span className="ml-1.5">{beat.summary}</span>
          </li>
        ))}
      </ol>

      <div className="mt-3"><RiskPills risks={branch.risks} zh={zh} /></div>

      <details className="group mt-3 border-t border-border/40 pt-2.5">
        <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRight size={13} className="transition-transform group-open:rotate-90" />
          {zh ? "人物决定、变化与不确定性" : "Decisions, changes, uncertainties"}
        </summary>
        <div className="mt-3 space-y-3">
          <ChangeList
            title={zh ? "人物决定" : "Character decisions"}
            items={branch.characterDecisions.map((item) => `${item.character}：${item.decision}`)}
          />
          <ChangeList title={zh ? "人物变化" : "Character changes"} items={branch.projectedChanges.characters} />
          <ChangeList title={zh ? "关系变化" : "Relationship changes"} items={branch.projectedChanges.relationships} />
          <ChangeList title={zh ? "世界变化" : "World changes"} items={branch.projectedChanges.world} />
          <ChangeList title={zh ? "伏笔变化" : "Hook changes"} items={branch.projectedChanges.hooks} />
          <ChangeList title={zh ? "不确定性" : "Uncertainties"} items={branch.uncertainties} />
          <p className="rounded-[4px] bg-rail px-2 py-1.5 text-xs leading-5 text-muted-foreground">
            {branch.intentAlignment.rationale}
          </p>
        </div>
      </details>

      <button
        type="button"
        data-forecast-id={forecastId}
        data-branch-id={branch.branchId}
        disabled={stale || pending || !onSelect}
        onClick={() => onSelect?.(branch.branchId)}
        className="yz-btn yz-btn-outline mt-3 w-full"
      >
        {pending ? <RefreshCw size={13} className="animate-spin" /> : <Check size={13} />}
        {stale
          ? (zh ? "过期推演不可采用" : "Stale forecast")
          : (zh ? "采用此分支" : "Use this branch")}
      </button>
    </article>
  );
}

export function NarrativeForecastPreview({ exec, onSelectBranch, onRecheck }: NarrativeForecastPreviewProps) {
  const details = getNarrativeForecastPreviewDetails(exec);
  const [pendingBranch, setPendingBranch] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  if (!details) return null;

  if (details.kind === "selected") {
    return (
      <div className="mx-2 mb-2 mt-1 rounded-md border border-[var(--color-border-default)] bg-[var(--color-status-success-surface)]/35 px-3 py-2.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-accent-foreground">
          <Check size={15} />
          {tr("候选分支已保存", "Candidate branch saved")}
        </div>
        <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
          {tr(
            `${details.branchId} 已写入候选计划；正文、大纲和正史状态没有修改。`,
            `${details.branchId} was written to the candidate plan; prose, outline, and canon were not modified.`,
          )}
        </p>
        {details.stale && (
          <p className="mt-2 text-xs text-[var(--color-status-warning-text)]">
            {tr("该推演基于旧正史，请核验后再继续写作。", "This forecast is stale; verify it before writing.")}
          </p>
        )}
      </div>
    );
  }

  const { forecast, stale } = details;
  const zh = forecast.language === "zh";
  const selectBranch = async (branchId: string) => {
    if (!onSelectBranch || stale) return;
    setPendingBranch(branchId);
    try {
      await onSelectBranch(forecast.forecastId, branchId);
    } finally {
      setPendingBranch(null);
    }
  };
  const recheck = async () => {
    if (!onRecheck) return;
    setRechecking(true);
    try {
      await onRecheck(forecast.forecastId);
    } finally {
      setRechecking(false);
    }
  };

  return (
    <section className="mx-2 mb-2 mt-1 overflow-hidden rounded-lg border border-[var(--color-border-default)] bg-rail/50">
      <header className="border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-foreground">
                <GitFork size={16} className="text-primary" />
                {zh ? "剧情多线推演" : "Narrative forecast"}
              </span>
              <span className="rounded-[3px] bg-selected px-1.5 py-0.5 text-xs font-medium text-accent-foreground">
                {zh ? "非正史规划" : "NON-CANONICAL"}
              </span>
              {stale && (
                <span className="inline-flex items-center gap-1 rounded-[3px] bg-[var(--color-status-warning-surface)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-status-warning-text)]">
                  <AlertTriangle size={11} />
                  {zh ? "正史已变化" : "Canon changed"}
                </span>
              )}
            </div>
            <p className="mt-1.5 max-w-2xl text-[13px] leading-5 text-foreground">{forecast.divergence}</p>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span>{zh ? `基于第 ${forecast.baseChapter} 章` : `After chapter ${forecast.baseChapter}`}</span>
              <span>{zh ? `${forecast.branches.length} 条候选分支` : `${forecast.branches.length} branches`}</span>
              <span>{zh ? `推演未来约 ${forecast.horizon} 章` : `~${forecast.horizon} chapters ahead`}</span>
            </div>
          </div>
          {onRecheck && (
            <button
              type="button"
              onClick={() => { void recheck(); }}
              disabled={rechecking}
              className="yz-btn yz-btn-outline shrink-0"
            >
              <RefreshCw size={12} className={rechecking ? "animate-spin" : ""} />
              {zh ? "重新核验" : "Recheck"}
            </button>
          )}
        </div>
        {stale && (
          <div className="mt-2.5 flex items-start gap-2 rounded-[4px] bg-[var(--color-status-warning-surface)] px-2.5 py-1.5 text-xs leading-5 text-[var(--color-status-warning-text)]">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{zh ? "正史输入已在生成后变化。请重新推演，不要继续采用旧分支。" : "Canonical inputs changed after generation. Regenerate before selecting a branch."}</span>
          </div>
        )}
      </header>

      <div className="px-3 pb-3 pt-3">
        <div className="grid auto-cols-[minmax(17rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {forecast.branches.map((branch) => (
            <BranchCard
              key={branch.branchId}
              branch={branch}
              forecastId={forecast.forecastId}
              stale={stale}
              zh={zh}
              pending={pendingBranch === branch.branchId}
              onSelect={onSelectBranch ? (branchId) => { void selectBranch(branchId); } : undefined}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
