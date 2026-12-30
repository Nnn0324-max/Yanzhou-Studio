import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { tr } from "../lib/app-language";

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallbackTitle?: string;
  readonly scope?: "app" | "page";
  /** 当该键变化（如路由切页）时自动重置错误边界。 */
  readonly resetKey?: string;
  readonly onReset?: () => void;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[ErrorBoundary]", this.props.scope ?? "page", error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && this.props.resetKey !== prevProps.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  private handleGoHome = (): void => {
    this.setState({ hasError: false, error: null });
    if (typeof window !== "undefined") {
      window.location.hash = "#/";
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isApp = this.props.scope === "app";
    const title = this.props.fallbackTitle ?? (
      isApp
        ? tr("工作台遇到了意外错误", "Workbench encountered an unexpected error")
        : tr("此页面渲染失败", "This page failed to render")
    );
    const detail = this.state.error?.message?.trim()
      || tr("未知渲染异常，请尝试刷新或返回首页。", "Unknown rendering error. Retry or return home.");

    return (
      <div
        role="alert"
        className={isApp
          ? "min-h-screen bg-background text-foreground flex items-center justify-center p-6"
          : "max-w-xl mx-auto my-16 px-6"}
      >
        <div className="w-full rounded-2xl border border-destructive/30 bg-card p-6 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-destructive/10 p-2 text-destructive shrink-0">
              <AlertTriangle size={20} />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="font-serif text-xl font-medium text-foreground">{title}</h2>
              <p className="text-xs text-muted-foreground leading-relaxed break-words">{detail}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <RotateCcw size={14} />
              {tr("重试", "Retry")}
            </button>
            <button
              type="button"
              onClick={this.handleGoHome}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-4 py-2 text-xs font-medium text-foreground hover:bg-secondary"
            >
              <Home size={14} />
              {tr("返回书架", "Back to shelf")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
