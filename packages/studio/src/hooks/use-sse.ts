import { useEffect, useRef, useCallback, useState } from "react";

export interface SSEMessage {
  readonly event: string;
  readonly data: unknown;
  readonly timestamp: number;
  /** Monotonic sequence for cursor-based consumers; survives ring-buffer trimming. */
  readonly seq: number;
}

export const STUDIO_SSE_EVENTS = [
  "book:creating",
  "book:created",
  "book:deleted",
  "book:error",
  "write:start",
  "write:complete",
  "write:error",
  "draft:start",
  "draft:complete",
  "draft:error",
  "daemon:chapter",
  "daemon:started",
  "daemon:stopped",
  "daemon:error",
  "agent:start",
  "agent:phase",
  "agent:complete",
  "agent:error",
  "agent:aborted",
  "task:update",
  "task:preview",
  "task:retry:error",
  "session:title",
  "chapter:deleted",
  "chapter:restored",
  "tool:start",
  "tool:end",
  "thinking:start",
  "thinking:delta",
  "thinking:end",
  "audit:start",
  "audit:complete",
  "audit:error",
  "revise:start",
  "revise:complete",
  "revise:error",
  "rewrite:start",
  "rewrite:complete",
  "rewrite:error",
  "style:start",
  "style:complete",
  "style:error",
  "import:start",
  "import:complete",
  "import:error",
  "fanfic:start",
  "fanfic:complete",
  "fanfic:error",
  "fanfic:refresh:start",
  "fanfic:refresh:complete",
  "fanfic:refresh:error",
  "spinoff:start",
  "spinoff:complete",
  "spinoff:error",
  "imitation:start",
  "imitation:complete",
  "imitation:error",
  "consolidate:complete",
  "consolidate:error",
  "context:compression",
  "foundation:revised",
  "foundation:error",
  "repair-state:complete",
  "repair-state:error",
  "draft:delta",
  "radar:start",
  "radar:complete",
  "radar:error",
  "log",
  "llm:progress",
  "ping",
] as const;

const DEFAULT_SSE_URL = "/api/v1/events";
const MAX_RETAINED_MESSAGES = 150;
const MAX_LIFECYCLE_MESSAGES = 200;
const HIGH_FREQ_BATCH_MS = 80;

const HIGH_FREQ_EVENTS = new Set<string>([
  "log",
  "draft:delta",
  "llm:progress",
  "thinking:delta",
  "ping",
]);

export const EMPTY_SSE_MESSAGES: ReadonlyArray<SSEMessage> = Object.freeze([]);

export interface SSESnapshot {
  readonly connected: boolean;
  readonly reconnectCount: number;
  readonly latestSeq: number;
  readonly oldestSeq: number;
  readonly subscriberCount: number;
  readonly messages: ReadonlyArray<SSEMessage>;
  readonly lifecycleMessages: ReadonlyArray<SSEMessage>;
}

export interface SSEStatus {
  readonly connected: boolean;
  readonly reconnectCount: number;
  readonly latestSeq: number;
  readonly subscriberCount: number;
  readonly messages: ReadonlyArray<SSEMessage>;
  readonly clear: () => void;
}

type MessageListener = (message: SSEMessage) => void;
type StoreChangeListener = () => void;

interface SSEChannel {
  readonly url: string;
  es: EventSource | null;
  connected: boolean;
  hasOpenedOnce: boolean;
  reconnectCount: number;
  seq: number;
  messages: ReadonlyArray<SSEMessage>;
  lifecycleMessages: ReadonlyArray<SSEMessage>;
  readonly messageListeners: Set<MessageListener>;
  readonly lifecycleListeners: Set<MessageListener>;
  readonly statusListeners: Set<StoreChangeListener>;
  readonly allListeners: Set<StoreChangeListener>;
  readonly lifecycleChangeListeners: Set<StoreChangeListener>;
  refCount: number;
  batchTimer: number | null;
  batchRaf: number | null;
  pendingNotifyAll: boolean;
}

const channels = new Map<string, SSEChannel>();

function getOrCreateChannel(url: string): SSEChannel {
  let channel = channels.get(url);
  if (!channel) {
    channel = {
      url,
      es: null,
      connected: false,
      hasOpenedOnce: false,
      reconnectCount: 0,
      seq: 0,
      messages: [],
      lifecycleMessages: [],
      messageListeners: new Set(),
      lifecycleListeners: new Set(),
      statusListeners: new Set(),
      allListeners: new Set(),
      lifecycleChangeListeners: new Set(),
      refCount: 0,
      batchTimer: null,
      batchRaf: null,
      pendingNotifyAll: false,
    };
    channels.set(url, channel);
  }
  return channel;
}

function getSubscriberCount(channel: SSEChannel): number {
  return (
    channel.refCount
    + channel.messageListeners.size
    + channel.lifecycleListeners.size
    + channel.statusListeners.size
    + channel.allListeners.size
    + channel.lifecycleChangeListeners.size
  );
}

function emitSet(listeners: Set<StoreChangeListener>): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Isolate listener errors so one broken subscriber never breaks others.
    }
  }
}

function emitMessageSet(listeners: Set<MessageListener>, message: SSEMessage): void {
  for (const listener of [...listeners]) {
    try {
      listener(message);
    } catch {
      // Isolate listener errors so one broken subscriber never breaks others.
    }
  }
}

function cancelScheduledBatch(channel: SSEChannel): void {
  if (channel.batchTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(channel.batchTimer);
    channel.batchTimer = null;
  }
  if (channel.batchRaf !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(channel.batchRaf);
    channel.batchRaf = null;
  }
}

function flushAllBatch(channel: SSEChannel): void {
  cancelScheduledBatch(channel);
  if (!channel.pendingNotifyAll) return;
  channel.pendingNotifyAll = false;
  emitSet(channel.allListeners);
}

function scheduleAllNotify(channel: SSEChannel): void {
  channel.pendingNotifyAll = true;
  if (channel.batchTimer !== null || channel.batchRaf !== null) return;
  if (typeof window === "undefined") {
    flushAllBatch(channel);
    return;
  }
  const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
  if (!hidden && typeof window.requestAnimationFrame === "function") {
    channel.batchRaf = window.requestAnimationFrame(() => {
      channel.batchRaf = null;
      if (channel.batchTimer !== null) {
        window.clearTimeout(channel.batchTimer);
        channel.batchTimer = null;
      }
      if (!channel.pendingNotifyAll) return;
      channel.pendingNotifyAll = false;
      emitSet(channel.allListeners);
    });
    // Cap latency in throttled frames.
    channel.batchTimer = window.setTimeout(() => {
      channel.batchTimer = null;
      if (channel.batchRaf !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(channel.batchRaf);
        channel.batchRaf = null;
      }
      if (!channel.pendingNotifyAll) return;
      channel.pendingNotifyAll = false;
      emitSet(channel.allListeners);
    }, HIGH_FREQ_BATCH_MS);
  } else {
    channel.batchTimer = window.setTimeout(() => {
      channel.batchTimer = null;
      if (!channel.pendingNotifyAll) return;
      channel.pendingNotifyAll = false;
      emitSet(channel.allListeners);
    }, HIGH_FREQ_BATCH_MS);
  }
}

function ensureChannelOpen(channel: SSEChannel): void {
  if (channel.es) return;
  if (typeof window === "undefined" || typeof EventSource === "undefined") return;

  let es: EventSource;
  try {
    es = new EventSource(channel.url);
  } catch {
    return;
  }
  channel.es = es;

  es.onopen = () => {
    const isReconnect = channel.hasOpenedOnce;
    channel.hasOpenedOnce = true;
    channel.connected = true;
    if (isReconnect) {
      channel.reconnectCount += 1;
    }
    emitSet(channel.statusListeners);
    emitSet(channel.allListeners);
    emitSet(channel.lifecycleChangeListeners);
  };

  es.onerror = () => {
    if (!channel.connected) return;
    channel.connected = false;
    emitSet(channel.statusListeners);
    emitSet(channel.allListeners);
    emitSet(channel.lifecycleChangeListeners);
  };

  const handleEvent = (e: MessageEvent) => {
    let data: unknown = null;
    try {
      data = e.data ? JSON.parse(e.data) : null;
    } catch {
      return;
    }
    channel.seq += 1;
    const message: SSEMessage = {
      event: e.type,
      data,
      timestamp: Date.now(),
      seq: channel.seq,
    };

    const nextMessages = channel.messages.length >= MAX_RETAINED_MESSAGES
      ? [...channel.messages.slice(-(MAX_RETAINED_MESSAGES - 1)), message]
      : [...channel.messages, message];
    channel.messages = nextMessages;

    const isHighFreq = HIGH_FREQ_EVENTS.has(message.event);
    emitMessageSet(channel.messageListeners, message);

    if (!isHighFreq) {
      const nextLifecycle = channel.lifecycleMessages.length >= MAX_LIFECYCLE_MESSAGES
        ? [...channel.lifecycleMessages.slice(-(MAX_LIFECYCLE_MESSAGES - 1)), message]
        : [...channel.lifecycleMessages, message];
      channel.lifecycleMessages = nextLifecycle;
      emitMessageSet(channel.lifecycleListeners, message);
      emitSet(channel.lifecycleChangeListeners);
      // Flush immediately for lifecycle events so UI reacts without waiting 80ms.
      channel.pendingNotifyAll = true;
      flushAllBatch(channel);
    } else {
      scheduleAllNotify(channel);
    }
  };

  for (const event of STUDIO_SSE_EVENTS) {
    es.addEventListener(event, handleEvent);
  }
}

function maybeCloseChannel(channel: SSEChannel): void {
  if (getSubscriberCount(channel) > 0) return;
  cancelScheduledBatch(channel);
  channel.pendingNotifyAll = false;
  if (channel.es) {
    try {
      channel.es.close();
    } catch {
      // ignore close errors
    }
    channel.es = null;
  }
  channel.connected = false;
  channel.hasOpenedOnce = false;
}

export function clearSSEMessages(url = DEFAULT_SSE_URL): void {
  const channel = channels.get(url);
  if (!channel) return;
  channel.messages = [];
  channel.lifecycleMessages = [];
  emitSet(channel.allListeners);
  emitSet(channel.lifecycleChangeListeners);
}

export function getSSESnapshot(url = DEFAULT_SSE_URL): SSESnapshot {
  const channel = channels.get(url);
  if (!channel) {
    return {
      connected: false,
      reconnectCount: 0,
      latestSeq: 0,
      oldestSeq: 0,
      subscriberCount: 0,
      messages: EMPTY_SSE_MESSAGES,
      lifecycleMessages: EMPTY_SSE_MESSAGES,
    };
  }
  return {
    connected: channel.connected,
    reconnectCount: channel.reconnectCount,
    latestSeq: channel.seq,
    oldestSeq: channel.messages[0]?.seq ?? 0,
    subscriberCount: getSubscriberCount(channel),
    messages: channel.messages,
    lifecycleMessages: channel.lifecycleMessages,
  };
}

/** Direct push subscription to every parsed SSE message without forcing React parent re-renders. */
export function subscribeSSE(listener: MessageListener, url = DEFAULT_SSE_URL): () => void {
  const channel = getOrCreateChannel(url);
  channel.messageListeners.add(listener);
  ensureChannelOpen(channel);
  return () => {
    channel.messageListeners.delete(listener);
    maybeCloseChannel(channel);
  };
}

/** Direct push subscription to lifecycle events only (excludes log/draft:delta/llm:progress/thinking:delta/ping). */
export function subscribeSSELifecycle(listener: MessageListener, url = DEFAULT_SSE_URL): () => void {
  const channel = getOrCreateChannel(url);
  channel.lifecycleListeners.add(listener);
  ensureChannelOpen(channel);
  return () => {
    channel.lifecycleListeners.delete(listener);
    maybeCloseChannel(channel);
  };
}

/** 测试用：关闭并清空全部共享 SSE 通道。 */
export function resetSSEStoreForTests(): void {
  for (const channel of channels.values()) {
    cancelScheduledBatch(channel);
    if (channel.es) {
      try {
        channel.es.close();
      } catch {
        // ignore
      }
      channel.es = null;
    }
  }
  channels.clear();
}

export function collectNewSSEMessages(
  messages: ReadonlyArray<SSEMessage>,
  cursor: number | null,
): {
  readonly fresh: ReadonlyArray<SSEMessage>;
  readonly nextCursor: number | null;
  readonly gapDetected: boolean;
} {
  if (messages.length === 0) return { fresh: [], nextCursor: cursor, gapDetected: false };
  const oldest = messages[0]!.seq;
  const latest = messages[messages.length - 1]!.seq;
  if (cursor === null) return { fresh: [], nextCursor: latest, gapDetected: false };
  if (latest <= cursor) return { fresh: [], nextCursor: cursor, gapDetected: false };
  const gapDetected = oldest > cursor + 1;
  return {
    fresh: messages.filter((message) => message.seq > cursor),
    nextCursor: latest,
    gapDetected,
  };
}

export function useNewSSEMessages(
  messages: ReadonlyArray<SSEMessage>,
  handler: (message: SSEMessage) => void,
): void {
  const cursorRef = useRef<number | null>(null);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    // 首次渲染时若缓冲为空，游标从 0 开始：应用启动后的第一条事件不能被
    // 当成“历史积压”丢掉。缓冲非空说明是后挂载的消费者，跳过已有历史。
    if (cursorRef.current === null) {
      cursorRef.current = messages.length > 0 ? messages[messages.length - 1]!.seq : 0;
    }
    const { fresh } = collectNewSSEMessages(messages, cursorRef.current);
    for (const message of fresh) {
      // 逐条推进游标并隔离异常，避免单条坏事件阻塞后续消息或陷入重复重试。
      cursorRef.current = message.seq;
      try {
        handlerRef.current(message);
      } catch (error) {
        if (typeof console !== "undefined") {
          console.error("[useNewSSEMessages] handler error:", error);
        }
      }
    }
  }, [messages]);
}

/** Direct push subscription hook that never re-renders the caller on incoming SSE events. */
export function useSSESubscription(
  handler: (message: SSEMessage) => void,
  options?: { readonly url?: string; readonly lifecycleOnly?: boolean; readonly enabled?: boolean },
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const url = options?.url ?? DEFAULT_SSE_URL;
  const lifecycleOnly = options?.lifecycleOnly ?? false;
  const enabled = options?.enabled ?? true;

  useEffect(() => {
    if (!enabled) return undefined;
    const listener = (message: SSEMessage) => {
      handlerRef.current(message);
    };
    return lifecycleOnly
      ? subscribeSSELifecycle(listener, url)
      : subscribeSSE(listener, url);
  }, [enabled, lifecycleOnly, url]);
}

/**
 * Lightweight hook for the root shell: keeps the shared EventSource alive and
 * only re-renders on connection status or reconnectCount changes.
 */
export function useSSEStatus(url = DEFAULT_SSE_URL): SSEStatus {
  const [, setTick] = useState(0);

  useEffect(() => {
    const channel = getOrCreateChannel(url);
    const onChange = () => setTick((t) => t + 1);
    channel.statusListeners.add(onChange);
    ensureChannelOpen(channel);
    onChange();
    return () => {
      channel.statusListeners.delete(onChange);
      maybeCloseChannel(channel);
    };
  }, [url]);

  const clear = useCallback(() => clearSSEMessages(url), [url]);
  const snapshot = getSSESnapshot(url);

  return {
    connected: snapshot.connected,
    reconnectCount: snapshot.reconnectCount,
    latestSeq: snapshot.latestSeq,
    subscriberCount: snapshot.subscriberCount,
    messages: EMPTY_SSE_MESSAGES,
    clear,
  };
}

/** Subscribes only to lifecycle SSE events (never evicted or re-rendered by log/delta storms). */
export function useSSELifecycleEvents(url = DEFAULT_SSE_URL, enabled = true) {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const channel = getOrCreateChannel(url);
    const onChange = () => setTick((t) => t + 1);
    channel.lifecycleChangeListeners.add(onChange);
    ensureChannelOpen(channel);
    onChange();
    return () => {
      channel.lifecycleChangeListeners.delete(onChange);
      maybeCloseChannel(channel);
    };
  }, [enabled, url]);

  const snapshot = getSSESnapshot(url);
  return {
    messages: snapshot.lifecycleMessages,
    connected: snapshot.connected,
    reconnectCount: snapshot.reconnectCount,
    latestSeq: snapshot.latestSeq,
  };
}

export function useSSE(url = DEFAULT_SSE_URL, options?: { readonly includeMessages?: boolean; readonly enabled?: boolean }) {
  const includeMessages = options?.includeMessages ?? true;
  const enabled = options?.enabled ?? true;
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const channel = getOrCreateChannel(url);
    const onChange = () => setTick((t) => t + 1);
    const targetSet = includeMessages ? channel.allListeners : channel.statusListeners;
    targetSet.add(onChange);
    ensureChannelOpen(channel);
    onChange();
    return () => {
      targetSet.delete(onChange);
      maybeCloseChannel(channel);
    };
  }, [enabled, includeMessages, url]);

  const clear = useCallback(() => clearSSEMessages(url), [url]);
  const snapshot = getSSESnapshot(url);

  return {
    messages: includeMessages ? snapshot.messages : EMPTY_SSE_MESSAGES,
    lifecycleMessages: snapshot.lifecycleMessages,
    connected: snapshot.connected,
    reconnectCount: snapshot.reconnectCount,
    latestSeq: snapshot.latestSeq,
    oldestSeq: snapshot.oldestSeq,
    subscriberCount: snapshot.subscriberCount,
    clear,
  };
}
