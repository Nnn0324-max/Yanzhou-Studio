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
        <div className="w-full max-w-xl rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle size={18} className="mt-0.5 text-danger-text shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-1.5">
              <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
              <p className="text-xs text-muted-foreground leading-relaxed break-words">{detail}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="yz-btn yz-btn-primary"
            >
              <RotateCcw size={14} aria-hidden="true" />
              {tr("重试", "Retry")}
            </button>
            <button
              type="button"
              onClick={this.handleGoHome}
              className="yz-btn yz-btn-outline"
            >
              <Home size={14} aria-hidden="true" />
              {tr("返回书架", "Back to shelf")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
