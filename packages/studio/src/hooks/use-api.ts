import { useState, useEffect, useCallback, useRef } from "react";
import { localizeKnownRuntimeMessage } from "../lib/error-copy";

const BASE = "/api/v1";
const API_INVALIDATE_EVENT = "inkos:api-invalidate";
const DEFAULT_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 120;

interface ApiInvalidateDetail {
  readonly paths: ReadonlyArray<string>;
}

interface CacheEntry<T = unknown> {
  readonly data: T;
  readonly at: number;
  readonly stale: boolean;
}

interface InflightEntry {
  promise: Promise<unknown>;
  readonly controller: AbortController;
  subscribers: number;
}

interface RefetchOptions {
  /** Skip the cached value and always perform a network request. */
  readonly force?: boolean;
  /** Do not show the loading state (background revalidation). */
  readonly background?: boolean;
}

const apiCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, InflightEntry>();
let pendingInvalidations = new Set<string>();
let invalidationScheduled = false;

export function buildApiUrl(path: string): string | null {
  const normalized = String(path ?? "").trim();
  if (!normalized) return null;
  if (normalized.startsWith(`${BASE}/`) || normalized === BASE) {
    return normalized;
  }
  return normalized.startsWith("/") ? `${BASE}${normalized}` : `${BASE}/${normalized}`;
}

function bookInvalidationPaths(bookId: string, extra: ReadonlyArray<string> = []): string[] {
  return ["/api/v1/books", `/api/v1/books/${bookId}`, ...extra];
}

export function deriveInvalidationPaths(path: string): ReadonlyArray<string> {
  const normalized = buildApiUrl(path);
  if (!normalized) return [];

  if (
    normalized === "/api/v1/books/create" ||
    normalized === "/api/v1/fanfic/init" ||
    normalized === "/api/v1/spinoff/init" ||
    normalized === "/api/v1/imitation/init"
  ) {
    return ["/api/v1/books"];
  }

  if (normalized === "/api/v1/project") {
    return ["/api/v1/project"];
  }

  if (normalized.startsWith("/api/v1/project/")) {
    return ["/api/v1/project", normalized];
  }

  const bookAction = normalized.match(/^\/api\/v1\/books\/([^/]+)\/(write-next|draft)$/);
  if (bookAction) {
    return bookInvalidationPaths(bookAction[1]);
  }

  const chapterAction = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapters\/\d+\/(approve|reject)$/);
  if (chapterAction) {
    return bookInvalidationPaths(chapterAction[1]);
  }

  // 章节保存、删除、版本恢复、审核、修订、重写、检测与一致性修复后，
  // 书架摘要、作品详情与当前章节缓存都必须失效，否则保活页面会显示旧内容。
  const chapterMutation = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapters\/\d+(?:\/versions\/[^/]+(?:\/restore)?)?$/);
  if (chapterMutation) {
    return bookInvalidationPaths(chapterMutation[1], [normalized]);
  }

  const bookScopedAction = normalized.match(
    /^\/api\/v1\/books\/([^/]+)\/(?:audit|revise|rewrite|resync|detect|detect-all|consolidate|plan|compose|eval|repair-state|foundation\/revise|style\/import|import\/chapters|import\/canon|import\/canon-file|truth\/.+|chapters\/\d+\/workspace(?:\/brief|\/inspiration)?)(?:\/.*)?$/,
  );
  if (bookScopedAction) {
    return bookInvalidationPaths(bookScopedAction[1]);
  }

  const bookRoot = normalized.match(/^\/api\/v1\/books\/([^/]+)$/);
  if (bookRoot) {
    return bookInvalidationPaths(bookRoot[1]);
  }

  if (/^\/api\/v1\/daemon\/(start|stop)$/.test(normalized)) {
    return ["/api/v1/daemon"];
  }

  if (/^\/api\/v1\/tasks(?:\/|$)/.test(normalized)) {
    return ["/api/v1/tasks"];
  }

  if (/^\/api\/v1\/local-agent(?:\/|$)/.test(normalized)) {
    return ["/api/v1/local-agent", "/api/v1/services", "/api/v1/services/config", "/api/v1/project/default-model"];
  }

  if (/^\/api\/v1\/services(?:\/|$)/.test(normalized)) {
    return ["/api/v1/services", "/api/v1/services/config", "/api/v1/local-agent"];
  }

  if (/^\/api\/v1\/logs(?:\/|$)/.test(normalized)) {
    return ["/api/v1/logs"];
  }

  return [];
}

export function invalidateApiPaths(paths: ReadonlyArray<string>): void {
  if (!paths.length || typeof window === "undefined") {
    return;
  }
  for (const path of paths) pendingInvalidations.add(path);
  // 同一轮事件循环里的多次失效（如批量审核 20 章）合并成一次广播，
  // 避免每个章节各触发一轮书架+详情重载。
  if (invalidationScheduled) return;
  invalidationScheduled = true;
  const flush = () => {
    invalidationScheduled = false;
    const batch = [...pendingInvalidations];
    pendingInvalidations = new Set();
    if (batch.length === 0) return;
    window.dispatchEvent(new CustomEvent<ApiInvalidateDetail>(API_INVALIDATE_EVENT, {
      detail: { paths: batch },
    }));
  };
  if (typeof queueMicrotask === "function") queueMicrotask(flush);
  else Promise.resolve().then(flush);
}

/** 测试与紧急刷新用：立即广播待处理的失效路径。 */
export function flushPendingInvalidations(): void {
  if (!invalidationScheduled || typeof window === "undefined") return;
  invalidationScheduled = false;
  const batch = [...pendingInvalidations];
  pendingInvalidations = new Set();
  if (batch.length === 0) return;
  window.dispatchEvent(new CustomEvent<ApiInvalidateDetail>(API_INVALIDATE_EVENT, {
    detail: { paths: batch },
  }));
}

async function readErrorMessage(res: Response): Promise<string> {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const json = await res.json() as { error?: unknown };
      if (typeof json.error === "string" && json.error.trim()) {
        return localizeKnownRuntimeMessage(json.error);
      }
      if (
        json.error &&
        typeof json.error === "object" &&
        "message" in json.error &&
        typeof (json.error as { message?: unknown }).message === "string" &&
        (json.error as { message: string }).message.trim()
      ) {
        return localizeKnownRuntimeMessage((json.error as { message: string }).message);
      }
    } catch {
      // fall through
    }
  }
  return localizeKnownRuntimeMessage(`${res.status} ${res.statusText}`.trim());
}

export async function fetchJson<T>(
  path: string,
  init: RequestInit = {},
  deps?: { readonly fetchImpl?: typeof fetch },
): Promise<T> {
  const url = buildApiUrl(path);
  if (!url) {
    throw new Error("API path is required");
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const res = await fetchImpl(url, init);

  if (!res.ok) {
    throw new Error(await readErrorMessage(res));
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    const text = await res.text();
    if (!text.trim()) {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }

  return await res.json() as T;
}

// ── Query cache ──────────────────────────────────────────────────────────────

function isFresh(entry: CacheEntry): boolean {
  return !entry.stale && Date.now() - entry.at < DEFAULT_CACHE_TTL_MS;
}

function readCache<T>(url: string): CacheEntry<T> | null {
  const entry = apiCache.get(url) as CacheEntry<T> | undefined;
  if (!entry) return null;
  // LRU: 命中后移到末尾。
  apiCache.delete(url);
  apiCache.set(url, entry as CacheEntry);
  return entry;
}

function writeCache<T>(url: string, data: T): void {
  apiCache.delete(url);
  apiCache.set(url, { data, at: Date.now(), stale: false });
  while (apiCache.size > MAX_CACHE_ENTRIES) {
    const oldest = apiCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    apiCache.delete(oldest);
  }
}

function markStale(url: string): void {
  const entry = apiCache.get(url);
  if (entry) apiCache.set(url, { ...entry, stale: true });
}

export function getCachedApiData<T>(path: string): T | null {
  const url = buildApiUrl(path);
  if (!url) return null;
  const entry = apiCache.get(url) as CacheEntry<T> | undefined;
  return entry ? entry.data : null;
}

export function setCachedApiData<T>(path: string, data: T): void {
  const url = buildApiUrl(path);
  if (!url) return;
  writeCache(url, data);
}

export function clearApiCache(): void {
  apiCache.clear();
}

export function getApiCacheSize(): number {
  return apiCache.size;
}

/**
 * 请求去重：同一 URL 的并发 GET 共享一个网络请求；每个调用者得到独立的
 * AbortSignal，只有最后一个订阅者取消时才真正中止底层请求。
 */
function requestSharedJson<T>(url: string, externalSignal?: AbortSignal): Promise<T> {
  const existing = inflightRequests.get(url);
  if (existing) {
    existing.subscribers += 1;
    if (externalSignal) {
      externalSignal.addEventListener("abort", () => {
        existing.subscribers -= 1;
        if (existing.subscribers <= 0) existing.controller.abort();
      }, { once: true });
    }
    return existing.promise as Promise<T>;
  }

  const controller = new AbortController();
  const entry: InflightEntry = { controller, subscribers: 1, promise: Promise.resolve() };
  if (externalSignal) {
    externalSignal.addEventListener("abort", () => {
      entry.subscribers -= 1;
      if (entry.subscribers <= 0) controller.abort();
    }, { once: true });
  }
  const promise = fetchJson<T>(url, { signal: controller.signal })
    .finally(() => {
      if (inflightRequests.get(url)?.promise === promise) inflightRequests.delete(url);
    });
  entry.promise = promise;
  inflightRequests.set(url, entry);
  return promise;
}

export function useApi<T>(path: string) {
  const initialUrl = buildApiUrl(path);
  const initialEntry = initialUrl ? readCache<T>(initialUrl) : null;
  const [data, setData] = useState<T | null>(initialEntry?.data ?? null);
  const [loading, setLoading] = useState(!initialEntry);
  const [error, setError] = useState<string | null>(null);

  // 请求序号：只有同一路径最近一次请求的结果可以写入状态，防止过期响应覆盖新数据。
  const requestSeqRef = useRef(0);
  const pathRef = useRef(path);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const runFetch = useCallback(async (targetPath: string, options?: RefetchOptions) => {
    const url = buildApiUrl(targetPath);
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    if (!url) {
      if (mountedRef.current) {
        setData(null);
        setError(null);
        setLoading(false);
      }
      return;
    }

    if (!options?.force) {
      const cached = readCache<T>(url);
      if (cached && isFresh(cached)) {
        if (mountedRef.current && seq === requestSeqRef.current) {
          setData(cached.data);
          setError(null);
          setLoading(false);
        }
        return;
      }
    }

    const controller = new AbortController();
    abortRef.current = controller;
    // 已有内容时保留列表/表单可见，不用整页 loading 替换。
    if (mountedRef.current && seq === requestSeqRef.current) {
      const hasCached = readCache<T>(url) !== null;
      if (!hasCached && !options?.background) setLoading(true);
      setError(null);
    }

    try {
      const json = await requestSharedJson<T>(url, controller.signal);
      writeCache(url, json);
      if (!mountedRef.current || seq !== requestSeqRef.current || pathRef.current !== targetPath) return;
      setData(json);
      setError(null);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (!mountedRef.current || seq !== requestSeqRef.current || pathRef.current !== targetPath) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current && pathRef.current === targetPath) {
        setLoading(false);
      }
    }
  }, []);

  const refetch = useCallback(
    (options?: RefetchOptions) => runFetch(path, options),
    [path, runFetch],
  );

  useEffect(() => {
    mountedRef.current = true;
    pathRef.current = path;
    const url = buildApiUrl(path);
    const cached = url ? readCache<T>(url) : null;
    if (url && cached) {
      setData(cached.data);
      setError(null);
      setLoading(false);
    } else {
      setData(null);
      setError(null);
      setLoading(true);
    }
    // 有缓存时仍然后台校验一次（stale-while-revalidate），但不再显示整页 loading。
    const isCachedFresh = cached ? isFresh(cached) : false;
    if (!isCachedFresh) void runFetch(path, { background: Boolean(cached) });
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [path, runFetch]);

  useEffect(() => {
    const url = buildApiUrl(path);
    if (!url || typeof window === "undefined") return;

    const handleInvalidate = (event: Event) => {
      const detail = (event as CustomEvent<ApiInvalidateDetail>).detail;
      if (!detail?.paths.includes(url)) return;
      markStale(url);
      void runFetch(path, { force: true, background: true });
    };

    window.addEventListener(API_INVALIDATE_EVENT, handleInvalidate);
    return () => {
      window.removeEventListener(API_INVALIDATE_EVENT, handleInvalidate);
    };
  }, [path, runFetch]);

  const mutate = useCallback((updater: T | null | ((current: T | null) => T | null)) => {
    const url = buildApiUrl(pathRef.current);
    setData((current) => {
      const next = typeof updater === "function"
        ? (updater as (value: T | null) => T | null)(current)
        : updater;
      if (url && next !== null) writeCache(url, next);
      return next;
    });
  }, []);

  return { data, loading, error, refetch, mutate };
}

export async function postApi<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetchJson<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  invalidateApiPaths(deriveInvalidationPaths(path));
  return result;
}

export async function putApi<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetchJson<T>(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  invalidateApiPaths(deriveInvalidationPaths(path));
  return result;
}
