import type { SSEMessage } from "./use-sse";
import { useNewSSEMessages } from "./use-sse";
import type { HashRoute } from "./use-hash-route";
import { useChatStore } from "../store/chat";
import { bookKey, mergeSessionIds, updateSession } from "../store/chat/slices/message/runtime";
import { clearBookCreateSessionId, getBookCreateSessionId } from "../pages/chat-page-state";
import { useTaskCenterStore, type TaskSnapshotView } from "../store/task-center";
import { notify } from "../store/ui-feedback";
import { invalidateApiPaths } from "./use-api";

/**
 * 监听全局 SSE 事件中与 session / 任务有关的事件：
 * - session:title — AI 自动生成标题后推送，更新侧边栏显示
 * - book:created  — 新建书籍成功后推送，把 session 从 null 迁移到新书籍；不再强制跳转，
 *                   只发出可点击提示，避免打断用户正在进行的编辑。
 * - book:error / task:update / task:retry:error — 更新任务中心与提示。
 */
export function useSessionEvents(
  sse: { messages: ReadonlyArray<SSEMessage> },
  _route?: HashRoute,
  _setRoute?: (route: HashRoute) => void,
): void {
  useNewSSEMessages(sse.messages, (recent) => {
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
      invalidateApiPaths(["/api/v1/books"]);
      void useTaskCenterStore.getState().refresh();
      notify({
        kind: "success",
        title: `作品《${title}》已创建`,
        detail: "生成过程在后台继续，可进入「创作现场」查看实时作品，或自由切换其他页面。",
        action: { label: "进入创作现场", href: "#/creation" },
      });
      return;
    }

    if (recent.event === "book:error") {
      const data = recent.data as { bookId?: string; error?: string } | null;
      if (!data?.error) return;
      notify({
        kind: "error",
        title: "作品创建未完成",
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
        title: "重新执行任务失败",
        detail: data?.error ?? "服务端拒绝了重试请求。",
      });
    }
  });
}
