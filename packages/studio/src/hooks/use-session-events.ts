import { useCallback } from "react";
import type { SSEMessage } from "./use-sse";
import { EMPTY_SSE_MESSAGES, useNewSSEMessages, useSSESubscription } from "./use-sse";
import { useChatStore } from "../store/chat";
import { bookKey, mergeSessionIds, updateSession } from "../store/chat/slices/message/runtime";
import { clearBookCreateSessionId, getBookCreateSessionId } from "../pages/chat-page-state";
import { useTaskCenterStore, type TaskSnapshotView } from "../store/task-center";
import { notify } from "../store/ui-feedback";
import { tr } from "../lib/app-language";
import { claimBookCreatedToast } from "./use-book-activity";
import { invalidateApiPaths } from "./use-api";

/**
 * 监听全局 SSE 生命周期事件中与 session / 任务有关的事件：
 * - session:title — AI 自动生成标题后推送，更新侧边栏显示
 * - book:created  — 新建书籍成功后推送，把 session 从 null 迁移到新书籍；去重后发出可点击提示。
 * - book:error / task:update / task:retry:error — 更新任务中心与提示。
 */
export function useSessionEvents(sse?: { messages: ReadonlyArray<SSEMessage> }): void {
  const handleMessage = useCallback((recent: SSEMessage) => {
    if (recent.event === "session:title") {
      const data = recent.data as { sessionId?: string; title?: string } | null;
      if (!data?.sessionId || !data.title) return;
      const { sessionId, title } = data;
      useChatStore.setState((state) => {
        const session = state.sessions[sessionId];
        if (!session) return {};
        return {
          sessions: updateSession(state.sessions, sessionId, () => ({ title })),
        };
      });
      return;
    }

    if (recent.event === "book:created") {
      const data = recent.data as { sessionId?: string; bookId?: string; book?: { title?: string } } | null;
      if (!data?.bookId) return;
      const { sessionId, bookId } = data;
      const title = data.book?.title ?? bookId;

      if (sessionId) {
        useChatStore.setState((state) => {
          const session = state.sessions[sessionId];
          if (!session) return {};
          const previousKey = bookKey(session.bookId);
          const nextKey = bookKey(bookId);
          return {
            sessions: updateSession(state.sessions, sessionId, () => ({ bookId })),
            sessionIdsByBook: {
              ...state.sessionIdsByBook,
              [previousKey]: (state.sessionIdsByBook[previousKey] ?? []).filter((id) => id !== sessionId),
              [nextKey]: mergeSessionIds(state.sessionIdsByBook[nextKey], [sessionId]),
            },
          };
        });
        if (getBookCreateSessionId() === sessionId) clearBookCreateSessionId();
      }
      invalidateApiPaths(["/api/v1/books", `/api/v1/books/${encodeURIComponent(bookId)}`]);
      void useTaskCenterStore.getState().refresh();
      if (claimBookCreatedToast(bookId)) {
        notify({
          kind: "success",
          title: tr(`作品《${title}》已创建`, `Book "${title}" created`),
          detail: tr(
            "生成过程在后台继续，可打开作品或前往「创作现场」查看实时进度。",
            "Generation continues in the background. Open the book or visit Creation Studio to follow progress.",
          ),
          action: {
            label: tr("打开作品", "Open book"),
            href: `#/book/${encodeURIComponent(bookId)}`,
          },
        });
      }
      return;
    }

    if (recent.event === "book:deleted") {
      const data = recent.data as { bookId?: string } | null;
      if (data?.bookId) {
        invalidateApiPaths(["/api/v1/books", `/api/v1/books/${encodeURIComponent(data.bookId)}`]);
      } else {
        invalidateApiPaths(["/api/v1/books"]);
      }
      return;
    }

    if (recent.event === "book:error") {
      const data = recent.data as { bookId?: string; error?: string } | null;
      if (!data?.error) return;
      notify({
        kind: "error",
        title: tr("作品创建未完成", "Book creation failed"),
        detail: data.error,
      });
      return;
    }

    if (recent.event === "task:update") {
      const data = recent.data as TaskSnapshotView | null;
      if (!data?.execution?.id) return;
      useTaskCenterStore.getState().upsert(data);
      return;
    }

    if (recent.event === "task:retry:error") {
      const data = recent.data as { error?: string } | null;
      notify({
        kind: "error",
        title: tr("重新执行任务失败", "Failed to retry task"),
        detail: data?.error ?? tr("服务端拒绝了重试请求。", "The server rejected the retry request."),
      });
    }
  }, []);

  // 默认直接订阅共享生命周期通道，避免 App 根组件因 SSE 事件风暴重渲染。
  useSSESubscription(handleMessage, { lifecycleOnly: true, enabled: !sse });
  useNewSSEMessages(sse?.messages ?? EMPTY_SSE_MESSAGES, handleMessage);
}
