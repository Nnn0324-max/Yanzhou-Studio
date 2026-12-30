import { describe, expect, it, beforeEach } from "vitest";
import { applyStreamTextDeltas, attachSessionStreamListeners } from "./stream-events";
import { useRunStatusStore } from "../../../run-status";
import type { MessagePart } from "../../types";
import { useChatStore } from "../../store";

// 只验证 stream-events 对思考/工具/阶段事件的处理，不触碰真实网络。
class FakeEventSource {
  listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  close() { this.closed = true; }
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent);
    }
  }
}

function resetStore() {
  useChatStore.setState({
    sessions: {},
    sessionIdsByBook: {},
    activeSessionId: null,
    input: "",
    selectedModel: "mock-model",
    selectedService: "mock-service",
    resolvedProposals: {},
  });
  return useChatStore;
}

describe("v1.3.0 stream event regressions", () => {
  beforeEach(() => {
    useRunStatusStore.setState({ runs: {} });
    resetStore();
  });

  it("does not drop thinking deltas that arrive after text or tool parts", () => {
    const parts: MessagePart[] = [
      { type: "thinking", content: "先想", streaming: true },
      { type: "text", content: "正文" },
    ];
    const next = applyStreamTextDeltas(parts, [{ kind: "thinking", text: "，再想" }]);
    expect(next[0]).toMatchObject({ type: "thinking", content: "先想，再想" });
    expect(next[1]).toMatchObject({ type: "text", content: "正文" });
    const onlyText: MessagePart[] = [{ type: "text", content: "正文" }];
    const created = applyStreamTextDeltas(onlyText, [{ kind: "thinking", text: "补一段思考" }]);
    expect(created.some((part) => part.type === "thinking" && part.content === "补一段思考")).toBe(true);
  });

  it("closes the last thinking part on thinking:end even when text follows", async () => {
    const store = resetStore();
    const sessionId = "s-1";
    const draftId = store.getState().createDraftSession(null, "chat");
    store.setState((state) => ({
      sessions: {
        ...state.sessions,
        [sessionId]: { ...state.sessions[draftId]!, sessionId, isStreaming: true, isChatStreaming: true },
      },
      activeSessionId: sessionId,
    }));
    const es = new FakeEventSource();
    attachSessionStreamListeners({
      sessionId,
      streamTs: 111,
      streamEs: es as unknown as EventSource,
      set: store.setState as never,
      get: store.getState as never,
    });
    es.emit("thinking:start", { sessionId });
    es.emit("thinking:delta", { sessionId, text: "思考内容" });
    es.emit("draft:delta", { sessionId, text: "正文内容" });
    es.emit("thinking:end", { sessionId });
    await new Promise((done) => setTimeout(done, 90));
    const runtime = store.getState().sessions[sessionId]!;
    const last = runtime.messages[runtime.messages.length - 1]!;
    const thinking = (last.parts ?? []).find((part) => part.type === "thinking");
    expect(thinking).toMatchObject({ type: "thinking", streaming: false });
    expect(last.thinkingStreaming).not.toBe(true);
  });

  it("tracks real run phases and completion metadata from server events", async () => {
    const store = resetStore();
    const sessionId = "s-2";
    const draftId = store.getState().createDraftSession(null, "chat");
    store.setState((state) => ({
      sessions: {
        ...state.sessions,
        [sessionId]: { ...state.sessions[draftId]!, sessionId, isStreaming: true, isChatStreaming: true },
      },
      activeSessionId: sessionId,
    }));
    useRunStatusStore.getState().setPhase(sessionId, "submitting", { reset: true });
    const es = new FakeEventSource();
    attachSessionStreamListeners({
      sessionId,
      streamTs: 222,
      streamEs: es as unknown as EventSource,
      set: store.setState as never,
      get: store.getState as never,
    });
    es.emit("agent:phase", { sessionId, phase: "received", label: "已接收请求" });
    expect(useRunStatusStore.getState().runs[sessionId]?.phase).toBe("received");
    es.emit("agent:phase", { sessionId, phase: "initializing_kernel", label: "正在启动内核进程" });
    expect(useRunStatusStore.getState().runs[sessionId]).toMatchObject({ phase: "initializing_kernel", label: "正在启动内核进程" });
    es.emit("agent:phase", { sessionId, phase: "waiting_model", label: "等待模型" });
    expect(useRunStatusStore.getState().runs[sessionId]?.phase).toBe("waiting_model");
    es.emit("draft:delta", { sessionId, text: "第一段" });
    await new Promise((done) => setTimeout(done, 80));
    expect(useRunStatusStore.getState().runs[sessionId]?.phase).toBe("generating");
    expect(typeof useRunStatusStore.getState().runs[sessionId]?.meta?.firstTextAt).toBe("number");
    // 聊天轮结束（HTTP 响应收尾）后 isChatStreaming=false，此时 agent:complete 才会关闭流并落终态。
    store.setState((state) => ({
      sessions: { ...state.sessions, [sessionId]: { ...state.sessions[sessionId]!, isChatStreaming: false } },
    }));
    es.emit("agent:complete", { sessionId });
    expect(useRunStatusStore.getState().runs[sessionId]?.phase).toBe("completed");
    expect(useRunStatusStore.getState().runs[sessionId]?.meta?.completedAt).toBeTypeOf("number");
  });

  it("ignores background task phase events when the chat round is not streaming", () => {
    const store = resetStore();
    const sessionId = "s-3";
    const draftId = store.getState().createDraftSession(null, "chat");
    store.setState((state) => ({
      sessions: {
        ...state.sessions,
        [sessionId]: { ...state.sessions[draftId]!, sessionId, isStreaming: true, isChatStreaming: false },
      },
      activeSessionId: sessionId,
    }));
    useRunStatusStore.getState().setPhase(sessionId, "completed");
    const es = new FakeEventSource();
    attachSessionStreamListeners({
      sessionId,
      streamTs: 333,
      streamEs: es as unknown as EventSource,
      set: store.setState as never,
      get: store.getState as never,
    });
    es.emit("agent:phase", { sessionId, executionId: "direct-task-1", phase: "generating", label: "后台任务生成中" });
    expect(useRunStatusStore.getState().runs[sessionId]?.phase).toBe("completed");
  });
});
