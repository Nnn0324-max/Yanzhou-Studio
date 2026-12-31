import { Mail } from "lucide-react";
import { tr } from "../lib/app-language";

/** 反馈与支持邮箱（前台唯一对外反馈入口）。 */
export const FEEDBACK_EMAIL = "contact@fossradar.com";
export const FEEDBACK_SUBJECT = "砚舟小说工作台 · 反馈与支持";
export const FEEDBACK_MAILTO = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(FEEDBACK_SUBJECT)}`;

/** 顶部栏入口：反馈与支持（mailto）。 */
export function FeedbackHeaderLink() {
  return (
    <a
      href={FEEDBACK_MAILTO}
      data-testid="feedback-header-link"
      title={`${tr("反馈与支持", "Feedback & Support")} ${FEEDBACK_EMAIL}`}
      aria-label={`${tr("反馈与支持", "Feedback & Support")} (${FEEDBACK_EMAIL})`}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
    >
      <Mail size={15} aria-hidden="true" />
      <span className="hidden xl:inline">{tr("反馈与支持", "Feedback & Support")}</span>
      <span className="sr-only xl:hidden">{tr("反馈与支持", "Feedback & Support")}</span>
    </a>
  );
}

/** 侧边栏“问题反馈”入口（mailto），同时展示反馈邮箱。 */
export function FeedbackSidebarItem() {
  return (
    <a
      href={FEEDBACK_MAILTO}
      data-testid="feedback-sidebar-link"
      title={`${tr("问题反馈", "Feedback")} ${FEEDBACK_EMAIL}`}
      className="group flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
    >
      <Mail size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block leading-4">{tr("问题反馈", "Feedback")}</span>
        <span className="block truncate text-xs leading-4 text-muted-foreground">{FEEDBACK_EMAIL}</span>
      </span>
    </a>
  );
}

/** 仪表盘页脚：反馈与支持 + 反馈邮箱。 */
export function FeedbackFooter() {
  return (
    <footer
      data-testid="feedback-footer"
      className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border-subtle)] pt-4 text-xs text-muted-foreground"
    >
      <span className="text-xs text-foreground/70">砚舟小说工作台</span>
      <a
        href={FEEDBACK_MAILTO}
        data-testid="feedback-footer-link"
        className="inline-flex items-center gap-2 whitespace-nowrap text-muted-foreground transition-colors hover:text-ink-accent"
      >
        <Mail size={13} aria-hidden="true" />
        <span>{tr("反馈与支持", "Feedback & Support")}</span>
        <span>{FEEDBACK_EMAIL}</span>
      </a>
    </footer>
  );
}
