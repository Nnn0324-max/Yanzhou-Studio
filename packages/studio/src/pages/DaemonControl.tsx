import { useApi, postApi } from "../hooks/use-api";
import { useEffect, useState } from "react";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import type { SSEMessage } from "../hooks/use-sse";
import { shouldRefetchDaemonStatus } from "../hooks/use-book-activity";
import { StatusBadge } from "../components/primitives";

interface Nav {
  toDashboard: () => void;
}

export function DaemonControl({ nav: _nav, theme: _theme, t, sse }: { nav: Nav; theme: Theme; t: TFunction; sse: { messages: ReadonlyArray<SSEMessage> } }) {
  const { data, refetch } = useApi<{ running: boolean }>("/daemon");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const recent = sse.messages.at(-1);
    if (!shouldRefetchDaemonStatus(recent)) return;
    void refetch();
  }, [refetch, sse.messages]);

  const daemonEvents = sse.messages
    .filter((m) => m.event.startsWith("daemon:") || m.event === "log")
    .slice(-20);

  const handleStart = async () => {
    setLoading(true);
    try {
      await postApi("/daemon/start");
      refetch();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed");
    } finally {
      setLoading(false);
    }
  };

  const handleStop = async () => {
    setLoading(true);
    try {
      await postApi("/daemon/stop");
      refetch();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed");
    } finally {
      setLoading(false);
    }
  };

  const isRunning = data?.running ?? false;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-[20px] font-semibold leading-[1.3] text-foreground">{t("daemon.title")}</h1>
          <StatusBadge tone={isRunning ? "success" : "neutral"}>
            {isRunning ? t("daemon.running") : t("daemon.stopped")}
          </StatusBadge>
        </div>
        {isRunning ? (
          <button type="button" onClick={handleStop} disabled={loading} className="yz-btn yz-btn-outline text-danger-text">
            {loading ? t("daemon.stopping") : t("daemon.stop")}
          </button>
        ) : (
          <button type="button" onClick={handleStart} disabled={loading} className="yz-btn yz-btn-primary">
            {loading ? t("daemon.starting") : t("daemon.start")}
          </button>
        )}
      </div>

      <section className="overflow-hidden rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)]" aria-label={t("daemon.eventLog")}>
        <div className="border-b border-[var(--color-border-subtle)] px-3 py-2 text-xs font-medium text-foreground">
          {t("daemon.eventLog")}
        </div>
        <div className="max-h-[500px] overflow-y-auto bg-well p-3 font-mono text-xs leading-6">
          {daemonEvents.length > 0 ? (
            <div className="space-y-1">
              {daemonEvents.map((msg, i) => {
                const d = msg.data as Record<string, unknown>;
                return (
                  <div key={i} className="flex min-w-0 gap-2.5 break-words">
                    <span className="shrink-0 text-ink-accent">{msg.event}</span>
                    <span className="min-w-0 break-anywhere text-muted-foreground">{String(d.message ?? d.bookId ?? JSON.stringify(d))}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-6 text-xs text-muted-foreground">
              {isRunning ? t("daemon.waitingEvents") : t("daemon.startHint")}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
