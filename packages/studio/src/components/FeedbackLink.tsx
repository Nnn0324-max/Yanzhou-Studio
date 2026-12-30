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
      title={`${tr("反馈与支持", "Feedback & Support")} · ${FEEDBACK_EMAIL}`}
      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card/70 px-3 py-2 text-[15px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
    >
      <Mail size={16} />
      <span>{tr("反馈与支持", "Feedback & Support")}</span>
    </a>
  );
}

/** 侧边栏“帮助与支持”入口：问题反馈（mailto），同时展示反馈邮箱。 */
export function FeedbackSidebarItem() {
  return (
    <a
      href={FEEDBACK_MAILTO}
      data-testid="feedback-sidebar-link"
      title={`${tr("问题反馈", "Feedback")} · ${FEEDBACK_EMAIL}`}
      className="w-full group flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-all duration-200 text-foreground font-medium hover:text-foreground hover:bg-secondary/50"
    >
      <span className="transition-colors text-muted-foreground group-hover:text-foreground">
        <Mail size={16} />
      </span>
      <span className="flex-1 min-w-0 text-left">
        <span className="block">{tr("问题反馈", "Feedback")}</span>
        <span className="block truncate text-[11px] font-normal text-muted-foreground/70">{FEEDBACK_EMAIL}</span>
      </span>
    </a>
  );
}

/** 仪表盘页脚：反馈与支持 + 反馈邮箱。 */
export function FeedbackFooter() {
  return (
    <footer
      data-testid="feedback-footer"
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border/40 pt-6 text-xs text-muted-foreground"
    >
      <span className="font-serif text-sm italic text-foreground/70">砚舟小说工作台</span>
      <a
        href={FEEDBACK_MAILTO}
        data-testid="feedback-footer-link"
        className="inline-flex items-center gap-1.5 whitespace-nowrap transition-colors hover:text-primary"
      >
        <Mail size={13} />
        <span>{tr("反馈与支持", "Feedback & Support")}</span>
        <span className="text-muted-foreground/70">· {FEEDBACK_EMAIL}</span>
      </a>
    </footer>
  );
}
