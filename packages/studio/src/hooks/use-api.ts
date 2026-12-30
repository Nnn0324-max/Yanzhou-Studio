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
  aborted: boolean;
}

interface RefetchOptions {
  /** Skip the cached value and always perform a network request. */
  readonly force?: boolean;
  /** Do not show the loading state (background revalidation). */
  readonly background?: boolean;
}

const apiCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, InflightEntry>();
const urlEpochs = new Map<string, number>();
let globalCacheEpoch = 0;
let pendingInvalidations = new Set<string>();
let invalidationScheduled = false;

export function encodeApiSegment(segment: string): string {
  return encodeURIComponent(segment);
}

export function buildApiUrl(path: string): string | null {
  const normalized = String(path ?? "").trim();
  if (!normalized) return null;
  if (normalized.startsWith(`${BASE}/`) || normalized === BASE) {
    return normalized;
  }
  return normalized.startsWith("/") ? `${BASE}${normalized}` : `${BASE}/${normalized}`;
}

function stripQuery(url: string): string {
  const qIndex = url.indexOf("?");
  return qIndex >= 0 ? url.slice(0, qIndex) : url;
}

function getCacheEpoch(url: string): number {
  const base = stripQuery(url);
  return globalCacheEpoch + (urlEpochs.get(base) ?? 0);
}

function bumpUrlEpoch(url: string): void {
  const base = stripQuery(url);
  urlEpochs.set(base, (urlEpochs.get(base) ?? 0) + 1);
  if (urlEpochs.size > MAX_CACHE_ENTRIES * 4) {
    // Keep memory bounded while preserving global monotonicity via globalCacheEpoch.
    urlEpochs.clear();
    globalCacheEpoch += 1;
  }
}

function matchesInvalidatedPath(candidateUrl: string, invalidatedPaths: ReadonlyArray<string>): boolean {
  const candidateBase = stripQuery(candidateUrl);
  for (const target of invalidatedPaths) {
    const targetBase = stripQuery(target);
    if (candidateBase === targetBase || candidateUrl === target) {
      return true;
    }
  }
  return false;
}

function bookInvalidationPaths(bookId: string, extra: ReadonlyArray<string> = []): string[] {
  return ["/api/v1/books", `/api/v1/books/${bookId}`, ...extra];
}

export function deriveInvalidationPaths(path: string): ReadonlyArray<string> {
  const normalizedFull = buildApiUrl(path);
  if (!normalizedFull) return [];
  const normalized = stripQuery(normalizedFull);

  if (
    normalized === "/api/v1/books/create" ||
    normalized === "/api/v1/fanfic/init" ||
    normalized === "/api/v1/spinoff/init" ||
    normalized === "/api/v1/imitation/init"
  ) {
    return ["/api/v1/books"];
  }

  if (normalized === "/api/v1/fanfic/refresh") {
    return ["/api/v1/books"];
  }

  if (normalized === "/api/v1/project") {
    return ["/api/v1/project"];
  }

  if (normalized.startsWith("/api/v1/project/")) {
    return ["/api/v1/project", normalized];
  }

  const bookAction = normalized.match(/^\/api\/v1\/books\/([^/]+)\/(write-next|draft|fanfic\/refresh)$/);
  if (bookAction) {
    return bookInvalidationPaths(bookAction[1]!);
  }

  const reviewMode = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapter-review-mode$/);
  if (reviewMode) {
    return bookInvalidationPaths(reviewMode[1]!, [normalized]);
  }

  const batchApprove = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapters\/approve$/);
  if (batchApprove) {
    return bookInvalidationPaths(batchApprove[1]!);
  }

  const chapterAction = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapters\/\d+\/(approve|reject)$/);
  if (chapterAction) {
    // Keep exact contract for existing unit tests; per-chapter cache invalidation
    // for approve/reject is also added in deriveMutationInvalidationPaths below.
    return bookInvalidationPaths(chapterAction[1]!);
  }

  // 章节级写操作（重写/修订/同步/状态修复/审计）同时失效书籍详情与对应章节缓存。
  const perChapterOp = normalized.match(/^\/api\/v1\/books\/([^/]+)\/(rewrite|revise|resync|repair-state|audit)\/(\d+)$/);
  if (perChapterOp) {
    const [, bookId, , chapterNum] = perChapterOp;
    return bookInvalidationPaths(bookId!, [`/api/v1/books/${bookId}/chapters/${chapterNum}`]);
  }

  // 章节保存、删除、版本恢复、审核、修订、重写、检测与一致性修复后，
  // 书架摘要、作品详情与当前章节缓存都必须失效，否则保活页面会显示旧内容。
  const chapterMutation = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapters\/(\d+)(?:\/versions\/[^/]+(?:\/restore)?)?$/);
  if (chapterMutation) {
    const [, bookId, chapterNum] = chapterMutation;
    return bookInvalidationPaths(bookId!, [normalized, `/api/v1/books/${bookId}/chapters/${chapterNum}`]);
  }

  const bookScopedAction = normalized.match(
    /^\/api\/v1\/books\/([^/]+)\/(?:audit|revise|rewrite|resync|detect|detect-all|consolidate|plan|compose|eval|repair-state|foundation\/revise|style\/import|import\/chapters|import\/canon|import\/canon-file|truth\/.+|chapters\/\d+\/workspace(?:\/brief|\/inspiration)?)(?:\/.*)?$/,
  );
  if (bookScopedAction) {
    return bookInvalidationPaths(bookScopedAction[1]!);
  }

  const bookRoot = normalized.match(/^\/api\/v1\/books\/([^/]+)$/);
  if (bookRoot) {
    return bookInvalidationPaths(bookRoot[1]!);
  }

  if (/^\/api\/v1\/daemon\/(start|stop)$/.test(normalized)) {
    return ["/api/v1/daemon"];
  }

  if (/^\/api\/v1\/tasks(?:\/|$)/.test(normalized)) {
    return ["/api/v1/tasks"];
  }

  if (/^\/api\/v1\/local-agent(?:\/|$)/.test(normalized)) {
    return [
      "/api/v1/local-agent",
      "/api/v1/services",
      "/api/v1/services/config",
      "/api/v1/services/models",
      "/api/v1/services/models/custom",
      "/api/v1/project/default-model",
      "/api/v1/model-status",
    ];
  }

  if (/^\/api\/v1\/services(?:\/|$)/.test(normalized)) {
    return [
      "/api/v1/services",
      "/api/v1/services/config",
      "/api/v1/services/models",
      "/api/v1/services/models/custom",
      "/api/v1/local-agent",
      "/api/v1/model-status",
    ];
  }

  if (/^\/api\/v1\/logs(?:\/|$)/.test(normalized)) {
    return ["/api/v1/logs"];
  }

  return [];
}

function deriveMutationInvalidationPaths(path: string): ReadonlyArray<string> {
  const basePaths = deriveInvalidationPaths(path);
  const normalizedFull = buildApiUrl(path);
  if (!normalizedFull) return basePaths;
  const normalized = stripQuery(normalizedFull);
  const chapterAction = normalized.match(/^\/api\/v1\/books\/([^/]+)\/chapters\/(\d+)\/(approve|reject)$/);
  if (chapterAction) {
    return [...basePaths, `/api/v1/books/${chapterAction[1]}/chapters/${chapterAction[2]}`];
  }
  return basePaths;
}

function markMatchingEntriesStale(batch: ReadonlyArray<string>): void {
  for (const target of batch) {
    bumpUrlEpoch(target);
  }
  for (const [key, entry] of apiCache.entries()) {
    if (matchesInvalidatedPath(key, batch)) {
      apiCache.set(key, { ...entry, stale: true });
    }
  }
}

function deleteMatchingEntries(path: string): void {
  const url = buildApiUrl(path);
  if (!url) return;
  const base = stripQuery(url);
  bumpUrlEpoch(base);
  for (const key of [...apiCache.keys()]) {
    if (stripQuery(key) === base) {
      apiCache.delete(key);
    }
  }
}

function dispatchInvalidationBatch(batch: ReadonlyArray<string>): void {
  if (batch.length === 0) return;
  // 无论是否有组件挂载，都先在共享缓存里标记失效并递增 epoch，防止过期响应回写。
  markMatchingEntriesStale(batch);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<ApiInvalidateDetail>(API_INVALIDATE_EVENT, {
      detail: { paths: batch },
    }));
  }
}

export function invalidateApiPaths(paths: ReadonlyArray<string>): void {
  if (!paths.length) return;
  for (const path of paths) pendingInvalidations.add(path);
  if (typeof window === "undefined") {
    const batch = [...pendingInvalidations];
    pendingInvalidations = new Set();
    markMatchingEntriesStale(batch);
    return;
  }
  // 同一轮事件循环里的多次失效（如批量审核 20 章）合并成一次广播，
  // 避免每个章节各触发一轮书架+详情重载。
  if (invalidationScheduled) return;
  invalidationScheduled = true;
  const flush = () => {
    invalidationScheduled = false;
    const batch = [...pendingInvalidations];
    pendingInvalidations = new Set();
    dispatchInvalidationBatch(batch);
  };
  if (typeof queueMicrotask === "function") queueMicrotask(flush);
  else Promise.resolve().then(flush);
}

/** 测试与紧急刷新用：立即广播待处理的失效路径。 */
export function flushPendingInvalidations(): void {
  if (!invalidationScheduled) return;
  invalidationScheduled = false;
  const batch = [...pendingInvalidations];
  pendingInvalidations = new Set();
  dispatchInvalidationBatch(batch);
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

function peekCache<T>(url: string): CacheEntry<T> | null {
  return (apiCache.get(url) as CacheEntry<T> | undefined) ?? null;
}

function readCache<T>(url: string): CacheEntry<T> | null {
  const entry = apiCache.get(url) as CacheEntry<T> | undefined;
  if (!entry) return null;
  // LRU: 命中后移到末尾（仅在 effect/async 中调用，不在 render 中调用）。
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

export function getCachedApiData<T>(path: string): T | null {
  const url = buildApiUrl(path);
  if (!url) return null;
  const entry = apiCache.get(url) as CacheEntry<T> | undefined;
  return entry ? entry.data : null;
}

export function setCachedApiData<T>(path: string, data: T): void {
  const url = buildApiUrl(path);
  if (!url) return;
  bumpUrlEpoch(url);
  writeCache(url, data);
}

export function clearApiCache(): void {
  globalCacheEpoch += 1;
  urlEpochs.clear();
  apiCache.clear();
}

export function getApiCacheSize(): number {
  return apiCache.size;
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    try {
      return new DOMException("The operation was aborted.", "AbortError") as unknown as Error;
    } catch {
      // fall through
    }
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/**
 * 请求去重：同一 URL 的并发 GET 共享一个网络请求；每个调用者得到独立的
 * AbortSignal，只有最后一个订阅者取消时才真正中止底层请求，并在中止瞬间
 * 从 inflightRequests 移除，避免后来者复用已中止的 Promise。
 */
function requestSharedJson<T>(url: string, externalSignal?: AbortSignal): Promise<T> {
  if (externalSignal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const existing = inflightRequests.get(url);
  if (existing && !existing.aborted) {
    existing.subscribers += 1;
    let detached = false;
    const onAbort = () => {
      if (detached) return;
      detached = true;
      existing.subscribers -= 1;
      if (existing.subscribers <= 0) {
        existing.aborted = true;
        if (inflightRequests.get(url) === existing) inflightRequests.delete(url);
        existing.controller.abort();
      }
    };
    if (externalSignal) {
      externalSignal.addEventListener("abort", onAbort, { once: true });
    }
    return existing.promise.finally(() => {
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
    }) as Promise<T>;
  }

  const controller = new AbortController();
  const entry: InflightEntry = { controller, subscribers: 1, aborted: false, promise: Promise.resolve() };
  let detached = false;
  const onAbort = () => {
    if (detached) return;
    detached = true;
    entry.subscribers -= 1;
    if (entry.subscribers <= 0) {
      entry.aborted = true;
      if (inflightRequests.get(url) === entry) inflightRequests.delete(url);
      controller.abort();
    }
  };
  if (externalSignal) {
    externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  const promise = fetchJson<T>(url, { signal: controller.signal })
    .finally(() => {
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
      if (inflightRequests.get(url) === entry) inflightRequests.delete(url);
    });
  entry.promise = promise;
  inflightRequests.set(url, entry);
  return promise;
}

export function useApi<T>(path: string) {
  const initialUrl = buildApiUrl(path);
  const initialEntry = initialUrl ? peekCache<T>(initialUrl) : null;
  const [data, setData] = useState<T | null>(initialEntry?.data ?? null);
  const [loading, setLoading] = useState(Boolean(initialUrl) && !initialEntry);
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
      const hasCached = peekCache<T>(url) !== null;
      if (!hasCached && !options?.background) setLoading(true);
      setError(null);
    }

    const startedEpoch = getCacheEpoch(url);

    try {
      const json = await requestSharedJson<T>(url, controller.signal);
      if (controller.signal.aborted) return;
      // 仅当请求发起后该 URL 未被失效/本地 mutate 覆盖时才写入缓存。
      if (getCacheEpoch(url) === startedEpoch) {
        writeCache(url, json);
      }
      if (!mountedRef.current || seq !== requestSeqRef.current || pathRef.current !== targetPath) return;
      if (getCacheEpoch(url) !== startedEpoch) return;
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
    if (!url) {
      setData(null);
      setError(null);
      setLoading(false);
      return () => {
        mountedRef.current = false;
        requestSeqRef.current += 1;
        abortRef.current?.abort();
      };
    }
    if (cached) {
      setData(cached.data);
      setError(null);
      setLoading(false);
    } else {
      setData(null);
      setError(null);
      setLoading(true);
    }
    // 有缓存且已过期时后台校验一次（stale-while-revalidate），不再显示整页 loading。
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
      if (!detail?.paths || !matchesInvalidatedPath(url, detail.paths)) return;
      void runFetch(path, { force: true, background: true });
    };

    window.addEventListener(API_INVALIDATE_EVENT, handleInvalidate);
    return () => {
      window.removeEventListener(API_INVALIDATE_EVENT, handleInvalidate);
    };
  }, [path, runFetch]);

  const mutate = useCallback((updater: T | null | ((current: T | null) => T | null)) => {
    const url = buildApiUrl(pathRef.current);
    requestSeqRef.current += 1;
    if (url) bumpUrlEpoch(url);
    setData((current) => {
      const next = typeof updater === "function"
        ? (updater as (value: T | null) => T | null)(current)
        : updater;
      if (url) {
        if (next !== null) writeCache(url, next);
        else apiCache.delete(url);
      }
      return next;
    });
  }, []);

  return { data, loading, error, refetch, mutate };
}

export async function postApi<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetchJson<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  invalidateApiPaths(deriveMutationInvalidationPaths(path));
  return result;
}

export async function putApi<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetchJson<T>(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  invalidateApiPaths(deriveMutationInvalidationPaths(path));
  return result;
}

export async function deleteApi<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetchJson<T>(path, {
    method: "DELETE",
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  deleteMatchingEntries(path);
  invalidateApiPaths(deriveMutationInvalidationPaths(path));
  return result;
}
