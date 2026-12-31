import { useApi } from "../hooks/use-api";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { tr } from "../lib/app-language";
import { CheckCircle2, XCircle, Loader2 } from "lucide-react";

interface DoctorChecks {
  readonly inkosJson: boolean;
  readonly projectEnv: boolean;
  readonly globalEnv: boolean;
  readonly booksDir: boolean;
  readonly llmConnected: boolean;
  readonly llmConfigured?: boolean;
  readonly bookCount: number;
}

interface Nav { toDashboard: () => void }

function CheckRow({ label, ok, detail }: { label: string; ok: boolean; detail?: string }) {
  return (
    <div role="listitem" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-b border-[var(--color-border-subtle)] py-2.5 last:border-b-0 sm:grid-cols-[minmax(140px,220px)_minmax(0,1fr)_auto] sm:items-center">
      <span className="flex items-center gap-2 text-[13px] font-medium text-foreground">
        {ok ? (
          <CheckCircle2 size={15} className="shrink-0 text-[var(--color-status-success-text)]" aria-hidden="true" />
        ) : (
          <XCircle size={15} className="shrink-0 text-danger-text" aria-hidden="true" />
        )}
        <span>{label}</span>
      </span>
      <span className="col-span-2 text-xs leading-5 text-muted-foreground break-anywhere sm:col-span-1">
        {detail ?? ""}
      </span>
      <span className={`text-xs font-medium ${ok ? "text-[var(--color-status-success-text)]" : "text-danger-text"}`}>
        {ok ? tr("通过", "OK") : tr("未通过", "Issue")}
      </span>
    </div>
  );
}

export function DoctorView({ nav: _nav, theme: _theme, t }: { nav: Nav; theme: Theme; t: TFunction }) {
  const { data, refetch } = useApi<DoctorChecks>("/doctor");

  const legacyAllOk = data && data.llmConfigured === undefined
    ? Boolean(data.inkosJson && (data.projectEnv || data.globalEnv) && data.llmConnected)
    : true;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[20px] font-semibold leading-[1.3] text-foreground">{t("doctor.title")}</h1>
        <button type="button" onClick={() => refetch()} className="yz-btn yz-btn-outline">
          {t("doctor.recheck")}
        </button>
      </div>

      {!data ? (
        <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground" role="status">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          <span>{t("common.loading")}</span>
        </div>
      ) : (
        <section aria-label={t("doctor.title")} className="rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] px-3.5 py-1.5">
          <div role="list">
            <CheckRow label={t("doctor.inkosJson")} ok={data.inkosJson} />
            {data.llmConfigured === undefined && <CheckRow label={t("doctor.projectEnv")} ok={data.projectEnv} />}
            {data.llmConfigured === undefined && <CheckRow label={t("doctor.globalEnv")} ok={data.globalEnv} />}
            <CheckRow label={t("doctor.booksDir")} ok={data.booksDir} detail={`${data.bookCount}`} />
            {data.llmConfigured === undefined
              ? <CheckRow label={t("doctor.llmApi")} ok={data.llmConnected} detail={data.llmConnected ? t("doctor.connected") : t("doctor.failed")} />
              : <CheckRow
                  label={tr("模型配置", "Model config")}
                  ok={data.llmConfigured}
                  detail={data.llmConfigured
                    ? tr("已配置，可在模型设置测试连接", "Configured — test the connection in Model Config")
                    : tr("未配置，请在“模型配置”中添加模型服务", "Not configured — add a model service in Model Config")}
                />}
          </div>
        </section>
      )}

      {data && (
        <div className={`rounded-md px-3 py-2 text-xs font-medium ${(data.llmConfigured === undefined ? legacyAllOk : data.llmConfigured) ? "bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)]" : "bg-[var(--color-status-warning-surface)] text-[var(--color-status-warning-text)]"}`} role="status">
          {data.llmConfigured === undefined
            ? (legacyAllOk ? t("doctor.allPassed") : t("doctor.someFailed"))
            : (data.inkosJson && data.booksDir && data.llmConfigured ? t("doctor.allPassed") : t("doctor.someFailed"))}
        </div>
      )}
    </div>
  );
}
