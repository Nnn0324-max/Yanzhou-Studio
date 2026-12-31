import { useState, useEffect, useCallback, useMemo, useRef } from "react";

import { isDirectCreationMode, type DirectCreationMode } from "../shared/creation-form-modes";

export type HashRoute =
  | { page: "production-form"; mode: DirectCreationMode }
  | { page: "dashboard" }
  | { page: "chat" }
  | { page: "book"; bookId: string }
  | { page: "book-settings"; bookId: string }
  | { page: "book-create" }
  | { page: "book-create-form" }
  | { page: "services" }
  | { page: "project-settings" }
  | { page: "service-detail"; serviceId: string }
  | { page: "chapter"; bookId: string; chapterNumber: number }
  | { page: "analytics"; bookId: string }
  | { page: "truth"; bookId: string }
  | { page: "daemon" }
  | { page: "logs"; taskId?: string }
  | { page: "diagnostics" }
  | { page: "genres" }
  | { page: "style" }
  | { page: "translation" }
  | { page: "import"; tab?: "chapters" | "canon" | "fanfic" | "spinoff" | "imitation" }
  | { page: "radar" }
  | { page: "doctor" }
  | { page: "play"; projectId: string }
  | { page: "film"; projectId: string }
  | { page: "flow"; projectId: string }
  | { page: "film-author"; projectId: string }
  | { page: "film-studio"; projectId: string }
  | { page: "creation"; bookId?: string };

/** decodeURIComponent 对非法 % 序列会抛 URIError；路由解析必须回退而不是白屏。 */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 解码路由段并拒绝空串、斜杠与空字节，防止路径穿透或歧义路由。 */
function safeDecodeSegment(value: string): string | null {
  const decoded = safeDecode(value);
  if (!decoded || decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) {
    return null;
  }
  return decoded;
}

/** 解码书籍 ID 并屏蔽保留字 "new"，避免 /book/new/* 被误当成真实作品。 */
function safeDecodeBookId(value: string): string | null {
  const decoded = safeDecodeSegment(value);
  if (!decoded || decoded === "new") return null;
  return decoded;
}

function routesEqual(a: HashRoute, b: HashRoute): boolean {
  if (a.page !== b.page) return false;
  switch (a.page) {
    case "book":
    case "book-settings":
    case "analytics":
    case "truth":
      return a.bookId === (b as typeof a).bookId;
    case "chapter":
      return a.bookId === (b as typeof a).bookId && a.chapterNumber === (b as typeof a).chapterNumber;
    case "service-detail":
      return a.serviceId === (b as typeof a).serviceId;
    case "logs":
      return (a.taskId ?? undefined) === ((b as typeof a).taskId ?? undefined);
    case "import":
      return (a.tab ?? undefined) === ((b as typeof a).tab ?? undefined);
    case "production-form":
      return a.mode === (b as typeof a).mode;
    case "creation":
      return (a.bookId ?? undefined) === ((b as typeof a).bookId ?? undefined);
    case "play":
    case "film":
    case "flow":
    case "film-author":
    case "film-studio":
      return a.projectId === (b as typeof a).projectId;
    default:
      return true;
  }
}

function parseHash(hash: string): HashRoute {
  const raw = hash.replace(/^#\/?/, "");
  const queryIndex = raw.indexOf("?");
  const rawPath = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const queryString = queryIndex >= 0 ? raw.slice(queryIndex + 1) : "";
  const path = rawPath.replace(/\/+$/, "");

  if (!path) return { page: "dashboard" };
  if (path === "chat") return { page: "chat" };
  if (path === "creation") return { page: "creation" };
  if (path === "config" || path === "services") return { page: "services" };
  if (path === "settings") return { page: "project-settings" };
  if (path === "daemon") return { page: "daemon" };
  if (path === "diagnostics") return { page: "diagnostics" };
  if (path === "logs") {
    const taskId = queryString ? new URLSearchParams(queryString).get("taskId")?.trim() || undefined : undefined;
    return taskId ? { page: "logs", taskId } : { page: "logs" };
  }
  if (path === "genres") return { page: "genres" };
  if (path === "style") return { page: "style" };
  if (path === "radar") return { page: "radar" };
  if (path === "doctor") return { page: "doctor" };
  if (path === "import") return { page: "import" };
  if (path === "translation") return { page: "translation" };

  const formMode = /^create\/([^/]+)$/.exec(path)?.[1];
  if (formMode && isDirectCreationMode(formMode)) return { page: "production-form", mode: formMode };

  const importMatch = path.match(/^import\/(chapters|canon|fanfic|spinoff|imitation)$/);
  if (importMatch) return { page: "import", tab: importMatch[1] as "chapters" | "canon" | "fanfic" | "spinoff" | "imitation" };

  if (path === "book/new/form") return { page: "book-create-form" };
  if (path === "book/new") return { page: "book-create" };

  const creationMatch = path.match(/^creation\/([^/]+)$/);
  if (creationMatch) {
    const bookId = safeDecodeSegment(creationMatch[1]!);
    if (bookId) return { page: "creation", bookId };
    return { page: "creation" };
  }

  const serviceMatch = path.match(/^services\/([^/]+)$/);
  if (serviceMatch) {
    const serviceId = safeDecodeSegment(serviceMatch[1]!);
    if (serviceId) return { page: "service-detail", serviceId };
    return { page: "services" };
  }

  const chapterMatch = path.match(/^book\/([^/]+)\/chapter\/(\d+)$/);
  if (chapterMatch) {
    const bookId = safeDecodeBookId(chapterMatch[1]!);
    const chapterNumber = Number.parseInt(chapterMatch[2]!, 10);
    if (bookId && Number.isSafeInteger(chapterNumber) && chapterNumber > 0) {
      return { page: "chapter", bookId, chapterNumber };
    }
    return { page: "dashboard" };
  }

  const bookSettingsMatch = path.match(/^book\/([^/]+)\/settings$/);
  if (bookSettingsMatch) {
    const bookId = safeDecodeBookId(bookSettingsMatch[1]!);
    if (bookId) return { page: "book-settings", bookId };
    return { page: "dashboard" };
  }

  const analyticsMatch = path.match(/^book\/([^/]+)\/analytics$/);
  if (analyticsMatch) {
    const bookId = safeDecodeBookId(analyticsMatch[1]!);
    if (bookId) return { page: "analytics", bookId };
    return { page: "dashboard" };
  }

  const truthMatch = path.match(/^book\/([^/]+)\/truth$/);
  if (truthMatch) {
    const bookId = safeDecodeBookId(truthMatch[1]!);
    if (bookId) return { page: "truth", bookId };
    return { page: "dashboard" };
  }

  const bookMatch = path.match(/^book\/([^/]+)$/);
  if (bookMatch) {
    const bookId = safeDecodeBookId(bookMatch[1]!);
    if (bookId) return { page: "book", bookId };
    return { page: "dashboard" };
  }

  const playMatch = path.match(/^play\/([^/]+)$/);
  if (playMatch) {
    const projectId = safeDecodeSegment(playMatch[1]!);
    if (projectId) return { page: "play", projectId };
    return { page: "dashboard" };
  }

  const filmMatch = path.match(/^film\/([^/]+)$/);
  if (filmMatch) {
    const projectId = safeDecodeSegment(filmMatch[1]!);
    if (projectId) return { page: "film", projectId };
    return { page: "dashboard" };
  }

  const flowMatch = path.match(/^flow\/([^/]+)$/);
  if (flowMatch) {
    const projectId = safeDecodeSegment(flowMatch[1]!);
    if (projectId) return { page: "flow", projectId };
    return { page: "dashboard" };
  }

  const filmAuthorMatch = path.match(/^film-author\/([^/]+)$/);
  if (filmAuthorMatch) {
    const projectId = safeDecodeSegment(filmAuthorMatch[1]!);
    if (projectId) return { page: "film-author", projectId };
    return { page: "dashboard" };
  }

  const studioFilmMatch = path.match(/^studio\/film\/([^/]+)$/);
  if (studioFilmMatch) {
    const projectId = safeDecodeSegment(studioFilmMatch[1]!);
    if (projectId) return { page: "film-studio", projectId };
    return { page: "dashboard" };
  }

  return { page: "dashboard" };
}

function routeToHash(route: HashRoute): string {
  switch (route.page) {
    case "dashboard": return "#/";
    case "chat": return "#/chat";
    case "creation": return route.bookId ? `#/creation/${encodeURIComponent(route.bookId)}` : "#/creation";
    case "book": return `#/book/${encodeURIComponent(route.bookId)}`;
    case "book-settings": return `#/book/${encodeURIComponent(route.bookId)}/settings`;
    case "chapter": return `#/book/${encodeURIComponent(route.bookId)}/chapter/${route.chapterNumber}`;
    case "analytics": return `#/book/${encodeURIComponent(route.bookId)}/analytics`;
    case "truth": return `#/book/${encodeURIComponent(route.bookId)}/truth`;
    case "book-create": return "#/book/new";
    case "book-create-form": return "#/book/new/form";
    case "production-form": return `#/create/${route.mode}`;
    case "services": return "#/services";
    case "project-settings": return "#/settings";
    case "translation": return "#/translation";
    case "daemon": return "#/daemon";
    case "diagnostics": return "#/diagnostics";
    case "logs": return route.taskId ? `#/logs?taskId=${encodeURIComponent(route.taskId)}` : "#/logs";
    case "genres": return "#/genres";
    case "style": return "#/style";
    case "radar": return "#/radar";
    case "doctor": return "#/doctor";
    case "import": return route.tab ? `#/import/${route.tab}` : "#/import";
    case "service-detail": return `#/services/${encodeURIComponent(route.serviceId)}`;
    case "play": return `#/play/${encodeURIComponent(route.projectId)}`;
    case "film": return `#/film/${encodeURIComponent(route.projectId)}`;
    case "flow": return `#/flow/${encodeURIComponent(route.projectId)}`;
    case "film-author": return `#/film-author/${encodeURIComponent(route.projectId)}`;
    case "film-studio": return `#/studio/film/${encodeURIComponent(route.projectId)}`;
    default: return "";
  }
}

export { parseHash, routeToHash }; // for testing

export function useHashRoute() {
  const [route, setRouteState] = useState<HashRoute>(() => parseHash(window.location.hash));
  const lastWrittenHashRef = useRef<string | null>(null);

  useEffect(() => {
    const onHashChange = () => {
      const currentHash = window.location.hash;
      // setRoute 已经同步更新过 React state，跳过紧随其后的同值 hashchange，避免双渲染。
      if (lastWrittenHashRef.current !== null && currentHash === lastWrittenHashRef.current) {
        lastWrittenHashRef.current = null;
        return;
      }
      lastWrittenHashRef.current = null;
      const next = parseHash(currentHash);
      setRouteState((prev) => (routesEqual(prev, next) ? prev : next));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const setRoute = useCallback((newRoute: HashRoute) => {
    // 先同步 React state：无论目标页面是否写 URL，保证页面立刻切换。
    // 再写 hash（所有页面都有稳定 hash，刷新/后退不再丢页）。
    setRouteState((prev) => (routesEqual(prev, newRoute) ? prev : newRoute));
    const hash = routeToHash(newRoute);
    if (hash && window.location.hash !== hash) {
      lastWrittenHashRef.current = hash;
      window.location.hash = hash;
    }
  }, []);

  const nav = useMemo(() => ({
    toServices: () => setRoute({ page: "services" }),
    toServiceDetail: (id: string) => setRoute({ page: "service-detail", serviceId: id }),
    toLogs: (taskId?: string) => setRoute(taskId ? { page: "logs", taskId } : { page: "logs" }),
    toDiagnostics: () => setRoute({ page: "diagnostics" }),
  }), [setRoute]);

  return { route, setRoute, nav };
}
