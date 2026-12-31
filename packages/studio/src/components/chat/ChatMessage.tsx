import { memo } from "react";
import type { Theme } from "../../hooks/use-theme";
import { Message, MessageResponse } from "../ai-elements/message";
import { XCircle } from "lucide-react";

export interface ChatMessageProps {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly timestamp: number;
  readonly theme: Theme;
}

export const ChatMessage = memo(function ChatMessage({
  role,
  content,
}: ChatMessageProps) {
  const isUser = role === "user";
  const isError = content.startsWith("✗");

  return (
    <Message from={role} data-message-role={role} className="max-w-full">
      {isUser ? (
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-[var(--color-action-secondary)] px-3.5 py-2 text-[14px] leading-6 text-foreground">
          {content}
        </div>
      ) : isError ? (
        <div role="alert" className="flex w-full items-start gap-2 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-status-danger-surface)] px-3 py-2 text-[13px] leading-6 text-danger-text">
          <XCircle size={14} className="mt-1 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{content.replace(/^✗\s*/, "")}</span>
        </div>
      ) : (
        <div className="w-full min-w-0 text-foreground">
          <MessageResponse>{content}</MessageResponse>
        </div>
      )}
    </Message>
  );
});

ChatMessage.displayName = "ChatMessage";
