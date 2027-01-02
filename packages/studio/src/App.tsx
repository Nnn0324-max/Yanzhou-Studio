import { useState, useEffect, useLayoutEffect, lazy, Suspense, useMemo, useRef, useCallback, type ReactNode } from "react";
import { useHashRoute } from "./hooks/use-hash-route";
import type { HashRoute } from "./hooks/use-hash-route";
import { FloatingNavRail } from "./components/FloatingNavRail";
import { SegmentedPill } from "./components/SegmentedPill";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ProductionForm } from "./pages/ProductionForm";
import { Dashboard } from "./pages/Dashboard";
import { BookCreate } from "./pages/BookCreate";
import { ChatPage } from "./pages/ChatPage";
import { BookDetail } from "./pages/BookDetail";
import { ChapterReader } from "./pages/ChapterReader";
import { Analytics } from "./pages/Analytics";
import { ServiceListPage } from "./pages/ServiceListPage";
import { ServiceDetailPage } from "./pages/ServiceDetailPage";
import { ProjectSettings } from "./pages/ProjectSettings";
import { TruthFiles } from "./pages/TruthFiles";
import { DaemonControl } from "./pages/DaemonControl";
import { LogViewer } from "./pages/LogViewer";
import { DiagnosticsPage } from "./pages/DiagnosticsPage";
import { GenreManager } from "./pages/GenreManager";
import { StyleManager } from "./pages/StyleManager";
import { TranslationManager } from "./pages/TranslationManager";
import { ImportManager } from "./pages/ImportManager";
import { RadarView } from "./pages/RadarView";
import { DoctorView } from "./pages/DoctorView";
import { StoryPlayer } from "./pages/StoryPlayer";
import { StoryGraphTree } from "./pages/StoryGraphTree";
const FlowView = lazy(() => import("./pages/FlowView"));
const FilmWizard = lazy(() => import("./pages/FilmWizard"));
import { LanguageSelector } from "./pages/LanguageSelector";
import { BookSidebar, BookSidebarToggle } from "./components/chat/BookSidebar";
import { LiveStudio } from "./pages/LiveStudio";
import { ToastHost } from "./components/ToastHost";
import { CommandPalette } from "./components/CommandPalette";
import { ModelQuickTrigger, ModelSwitcherModal } from "./components/ModelQuickSwitcher";
import { useModelSwitcherStore } from "./store/model-switcher";
import { InkosLogo } from "./components/InkosLogo";
import { useSSE, useSSEStatus, type SSEMessage } from "./hooks/use-sse";
import { useSessionEvents } from "./hooks/use-session-events";
import { useTheme } from "./hooks/use-theme";
import { useReducedMotion } from "./hooks/use-reduced-motion";
import { useI18n } from "./hooks/use-i18n";
import { setAppLanguage, tr } from "./lib/app-language";
import { postApi, putApi, useApi } from "./hooks/use-api";
import { notify } from "./store/ui-feedback";
import { useTaskCenterStore } from "./store/task-center";
import { getBookReadingMemory } from "./lib/reading-memory";
import { getDesktopBridge } from "./lib/desktop-bridge";
import { Minus, Square, Copy, X as CloseIcon } from "lucide-react";

export type { HashRoute as Route } from "./hooks/use-hash-route";

export function deriveActiveBookId(route: HashRoute): string | undefined {
  if ("bookId" in route) return route.bookId;
  return undefined;
}

export function isBookCreateChatRoute(route: HashRoute): boolean {
  return route.page === "book-create";
}

export function deriveStartupGate(input: {
  readonly ready: boolean;
  readonly projectError: string | null;
}): "ready" | "loading" | "error" {
  if (input.ready) return "ready";
  return input.projectError ? "error" : "loading";
}

/** 每个路由对应一个常驻页面槽位：同槽位复用组件实例（状态、滚动、选区不丢）。 */
export function pageKeyOf(route: HashRoute): string {
  switch (route.page) {
    case "dashboard":
    case "chat":
    case "book-create":
    case "book-create-form":
    case "services":
    case "project-settings":
    case "daemon":
    case "logs":
    case "diagnostics":
    case "genres":
    case "style":
    case "translation":
    case "radar":
    case "doctor":
    case "creation":
      return route.page;
    case "book": return `book:${route.bookId}`;
    case "production-form": return `production-form:${route.mode}`;
    case "book-settings": return `book-settings:${route.bookId}`;
    case "chapter": return `chapter:${route.bookId}:${route.chapterNumber}`;
    case "analytics": return `analytics:${route.bookId}`;
    case "truth": return `truth:${route.bookId}`;
    case "service-detail": return `service-detail:${route.serviceId}`;
    case "import": return `import:${route.tab ?? ""}`;
    case "play": return `play:${route.projectId}`;
    case "film": return `film:${route.projectId}`;
    case "flow": return `flow:${route.projectId}`;
    case "film-author": return `film-author:${route.projectId}`;
    case "film-studio": return `film-studio:${route.projectId}`;
  }
}

/** 仅固定核心 5 页，其余页面（模型配置、设置、守护进程、诊断等）参与 LRU 回收。 */
const PINNED_PAGE_KEYS = new Set([
  "dashboard",
  "creation",
  "logs",
  "book-create",
  "book-create-form",
]);
const MAX_RESIDENT_PAGES = 12;

interface ResidentPage {
  readonly key: string;
  readonly route: HashRoute;
}

/** 局部 SSE 订阅桥：仅为尚未迁到事件总线的常驻页提供 messages，避免触发 App 根级重渲染。 */
function WithSSEMessages({
  active,
  children,
}: {
  readonly active: boolean;
  readonly children: (sse: { messages: ReadonlyArray<SSEMessage>; connected: boolean }) => ReactNode;
}) {
  const sse = useSSE("/api/v1/events", { enabled: active });
  return <>{children(sse)}</>;
}

/** 作品顶部居中胶囊分段控件：正文 / 对话 / 设定 / 分析（带滑动高亮块） */
function BookFloatingTabs({
  route,
  bookId,
}: {
  readonly route: HashRoute;
  readonly bookId: string;
}) {
  const encoded = encodeURIComponent(bookId);
  const currentTab: "prose" | "chat" | "truth" | "analytics" =
    route.page === "book"
      ? "chat"
      : route.page === "truth"
        ? "truth"
        : route.page === "analytics"
          ? "analytics"
          : "prose";

  const handleTabChange = (next: "prose" | "chat" | "truth" | "analytics") => {
    if (next === "prose") {
      const mem = getBookReadingMemory(bookId);
      const ch = mem?.lastChapterNumber ?? 1;
      window.location.hash = `#/book/${encoded}/chapter/${ch}`;
    } else if (next === "chat") {
      window.location.hash = `#/book/${encoded}`;
    } else if (next === "truth") {
      window.location.hash = `#/book/${encoded}/truth`;
    } else {
      window.location.hash = `#/book/${encoded}/analytics`;
    }
  };

  return (
    <div className="flex shrink-0 justify-center">
      <SegmentedPill
        variant="island"
        size="md"
        value={currentTab}
        onChange={handleTabChange}
        ariaLabel={tr("作品视图切换", "Work view tabs")}
        options={[
          { id: "prose", label: tr("正文", "Prose") },
          { id: "chat", label: tr("构思", "Plot") },
          { id: "truth", label: tr("设定", "Lore") },
          { id: "analytics", label: tr("分析", "Stats") },
        ]}
      />
    </div>
  );
}

export function App() {
  const { route, setRoute } = useHashRoute();
  const sseStatus = useSSEStatus();
  const { theme, setTheme } = useTheme();
  const { reducedMotion, toggleReduced } = useReducedMotion();
  const { t, lang: currentLang } = useI18n();
  const { data: project, error: projectError, refetch: refetchProject } = useApi<{ language: string; languageExplicit: boolean }>("/project");
  const { data: booksSummary } = useApi<{ books: ReadonlyArray<{ readonly id: string; readonly title: string }> }>("/books");
  const [showLanguageSelector, setShowLanguageSelector] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const langSwitchingRef = useRef(false);
  const [residents, setResidents] = useState<ReadonlyArray<ResidentPage>>(() => [
    { key: pageKeyOf(route), route },
  ]);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const pageScrollRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const previousResidentKeysRef = useRef<Set<string>>(new Set([pageKeyOf(route)]));
  const previousActiveKeyRef = useRef<string | null>(null);

  const isDark = theme === "dark";
  const desktopBridge = getDesktopBridge();
  const [desktopMaximized, setDesktopMaximized] = useState(false);

  useEffect(() => {
    if (!desktopBridge) return undefined;
    void desktopBridge.isMaximized().then(setDesktopMaximized).catch(() => undefined);
    return desktopBridge.onMaximizedChange(setDesktopMaximized);
  }, [desktopBridge]);

  useEffect(() => {
    setAppLanguage(currentLang);
  }, [currentLang]);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
  }, [isDark]);

  useEffect(() => {
    if (project) {
      if (project.language === "en" || project.language === "zh") {
        setAppLanguage(project.language);
      }
      if (!project.languageExplicit) {
        setShowLanguageSelector(true);
      }
      setReady(true);
    }
  }, [project]);

  useSessionEvents();

  const nav = useMemo(() => ({
    toDashboard: () => setRoute({ page: "dashboard" }),
    toCreation: (bookId?: string) => setRoute({ page: "creation", ...(bookId ? { bookId } : {}) }),
    toChat: () => setRoute({ page: "chat" }),
    toBook: (bookId: string) => setRoute({ page: "book", bookId }),
    toBookSettings: (bookId: string) => setRoute({ page: "book-settings", bookId }),
    toBookCreate: () => setRoute({ page: "book-create" }),
    toBookCreateForm: () => setRoute({ page: "book-create-form" }),
    toProductionForm: (mode: import("./shared/creation-form-modes").DirectCreationMode) => setRoute({ page: "production-form", mode }),
    toChapter: (bookId: string, chapterNumber: number) =>
      setRoute({ page: "chapter", bookId, chapterNumber }),
    toAnalytics: (bookId: string) => setRoute({ page: "analytics", bookId }),
    toServices: () => setRoute({ page: "services" }),
    toProjectSettings: () => setRoute({ page: "project-settings" }),
    toServiceDetail: (id: string) => setRoute({ page: "service-detail", serviceId: id }),
    toTruth: (bookId: string) => setRoute({ page: "truth", bookId }),
    toDaemon: () => setRoute({ page: "daemon" }),
    toLogs: (taskId?: string) => setRoute(taskId ? { page: "logs", taskId } : { page: "logs" }),
    toDiagnostics: () => setRoute({ page: "diagnostics" }),
    toGenres: () => setRoute({ page: "genres" }),
    toStyle: () => setRoute({ page: "style" }),
    toTranslation: () => setRoute({ page: "translation" }),
    toImport: (tab?: "chapters" | "canon" | "fanfic" | "spinoff" | "imitation") => setRoute({ page: "import", ...(tab ? { tab } : {}) }),
    toRadar: () => setRoute({ page: "radar" }),
    toDoctor: () => setRoute({ page: "doctor" }),
    toPlay: (projectId: string) => setRoute({ page: "play", projectId }),
    toFilm: (projectId: string) => setRoute({ page: "film", projectId }),
    toFlow: (projectId: string) => setRoute({ page: "flow", projectId }),
    toFilmAuthor: (projectId: string) => setRoute({ page: "film-author", projectId }),
    toFilmStudio: (projectId: string) => setRoute({ page: "film-studio", projectId }),
  }), [setRoute]);

  const activeBookId = deriveActiveBookId(route);
  const activePage =
    route.page === "creation"
      ? "creation"
      : activeBookId
        ? `book:${activeBookId}`
        : route.page === "service-detail"
          ? "services"
          : route.page;
  const activeKey = pageKeyOf(route);
  const activeRouteRef = useRef(route);
  const setPageScrollRef = useCallback((key: string, element: HTMLDivElement | null) => {
    if (element) pageScrollRefs.current.set(key, element);
    else pageScrollRefs.current.delete(key);
  }, []);
  activeRouteRef.current = route;

  // 键盘发起时标记 kbd-nav 以禁用切页动画；指针按下时移除。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        if (!e.repeat) useModelSwitcherStore.getState().toggleOpen();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ".") {
        const activeTask = useTaskCenterStore
          .getState()
          .tasks.find((task) => ["running", "processing", "cancelling"].includes(task.execution.status));
        if (activeTask && !e.repeat) {
          e.preventDefault();
          void fetch(`/api/v1/tasks/${encodeURIComponent(activeTask.execution.id)}/stop`, { method: "POST" }).catch(() => undefined);
          notify({
            kind: "info",
            title: tr("已请求停止当前任务", "Stop requested"),
            detail: tr("已生成的内容已保留。", "Generated content preserved."),
          });
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "p")) {
        e.preventDefault();
        if (!e.repeat) setPaletteOpen((v) => !v);
        return;
      }
      if (
        e.key === "Tab" || e.key === "Enter" || e.key === "Escape" || e.key === " " ||
        e.key.startsWith("Arrow")
      ) {
        document.documentElement.classList.add("kbd-nav");
      }
    };
    const onPointerDown = () => {
      document.documentElement.classList.remove("kbd-nav");
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  useEffect(() => {
    const currentRoute = activeRouteRef.current;
    setResidents((previous) => {
      const existingIndex = previous.findIndex((item) => item.key === activeKey);
      let next: ResidentPage[];
      if (existingIndex >= 0) {
        const existing = previous[existingIndex]!;
        const updated = { ...existing, route: currentRoute };
        next = [...previous.slice(0, existingIndex), ...previous.slice(existingIndex + 1), updated];
      } else {
        next = [...previous, { key: activeKey, route: currentRoute }];
      }
      while (next.length > MAX_RESIDENT_PAGES) {
        const evictIndex = next.findIndex((item) => !PINNED_PAGE_KEYS.has(item.key) && item.key !== activeKey);
        if (evictIndex < 0) break;
        next.splice(evictIndex, 1);
      }
      return next;
    });
  }, [activeKey]);

  useEffect(() => {
    const currentKeys = new Set(residents.map((item) => item.key));
    for (const prevKey of previousResidentKeysRef.current) {
      if (!currentKeys.has(prevKey)) {
        scrollPositionsRef.current.delete(prevKey);
        pageScrollRefs.current.delete(prevKey);
      }
    }
    previousResidentKeysRef.current = currentKeys;
  }, [residents]);

  useEffect(() => {
    const previousKey = previousActiveKeyRef.current;
    if (previousKey && previousKey !== activeKey) {
      const targetTop = scrollPositionsRef.current.get(activeKey) ?? 0;
      const restore = () => {
        const el = pageScrollRefs.current.get(activeKey);
        if (el) el.scrollTop = targetTop;
      };
      restore();
      const rafId = typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(restore)
        : null;
      previousActiveKeyRef.current = activeKey;
      return () => {
        if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(rafId);
        }
      };
    }
    previousActiveKeyRef.current = activeKey;
    return undefined;
  }, [activeKey]);

  useEffect(() => {
    void useTaskCenterStore.getState().refresh();
  }, []);

  const handleSwitchLanguage = useCallback(async (nextLang: "zh" | "en") => {
    if (langSwitchingRef.current || currentLang === nextLang) return;
    langSwitchingRef.current = true;
    try {
      await putApi("/project", { language: nextLang });
      setAppLanguage(nextLang);
      await refetchProject({ force: true });
    } catch (error) {
      notify({
        kind: "error",
        title: tr("切换语言失败", "Failed to switch language"),
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      langSwitchingRef.current = false;
    }
  }, [currentLang, refetchProject]);

  const handleInitialLanguageSelect = useCallback(async (lang: string) => {
    try {
      await postApi("/project/language", { language: lang });
      if (lang === "en" || lang === "zh") {
        setAppLanguage(lang);
      }
      setShowLanguageSelector(false);
      await refetchProject({ force: true });
    } catch (error) {
      notify({
        kind: "error",
        title: tr("保存语言设置失败", "Failed to save language preference"),
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }, [refetchProject]);

  const renderPage = (resident: ResidentPage, isActive: boolean) => {
    const pageRoute = resident.route;
    const fill = "flex h-full min-h-0 w-full min-w-0";
    const glassFill = "yz-island flex h-full min-h-0 w-full min-w-0 overflow-hidden";
    const flowPad = "mx-auto w-full max-w-[1200px]";
    const glassFlow = "mx-auto w-full max-w-[1160px] yz-island p-6 sm:p-8";

    switch (pageRoute.page) {
      case "dashboard":
        return <div className="min-h-full w-full"><Dashboard nav={nav} sse={sseStatus} theme={theme} t={t} active={isActive} /></div>;
      case "book-create":
        return <div className={glassFill}><ChatPage mode="book-create" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "production-form":
        return <div className={glassFlow}><ProductionForm key={pageRoute.mode} mode={pageRoute.mode} nav={nav} /></div>;
      case "book-create-form":
        return <div className={flowPad}><BookCreate nav={nav} theme={theme} t={t} active={isActive} /></div>;
      case "chat":
        return <div className={glassFill}><ChatPage mode="project-chat" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "book":
        return (
          <div className={glassFill}>
            <ChatPage activeBookId={pageRoute.bookId} mode="book" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} />
            <WithSSEMessages active={isActive}>
              {(bookSse) => (
                <>
                  <BookSidebar bookId={pageRoute.bookId} theme={theme} t={t} sse={bookSse} active={isActive} />
                  <BookSidebarToggle bookId={pageRoute.bookId} theme={theme} t={t} sse={bookSse} active={isActive} />
                </>
              )}
            </WithSSEMessages>
          </div>
        );
      case "book-settings":
        return <div className={glassFlow}><BookDetail bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "chapter":
        return <div className={fill}><ChapterReader bookId={pageRoute.bookId} chapterNumber={pageRoute.chapterNumber} nav={nav} theme={theme} t={t} active={isActive} /></div>;
      case "analytics":
        return <div className={glassFlow}><Analytics bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} /></div>;
      case "services":
        return <div className={glassFlow}><ServiceListPage nav={nav} /></div>;
      case "project-settings":
        return <div className={glassFlow}><ProjectSettings nav={nav} theme={theme} t={t} /></div>;
      case "service-detail":
        return <div className={glassFlow}><ServiceDetailPage serviceId={pageRoute.serviceId} nav={nav} /></div>;
      case "truth":
        return <div className={glassFlow}><TruthFiles bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} /></div>;
      case "daemon":
        return (
          <div className={glassFlow}>
            <WithSSEMessages active={isActive}>
              {(daemonSse) => <DaemonControl nav={nav} theme={theme} t={t} sse={daemonSse} />}
            </WithSSEMessages>
          </div>
        );
      case "logs":
        return <div className={glassFlow}><LogViewer nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} {...(pageRoute.taskId ? { taskId: pageRoute.taskId } : {})} /></div>;
      case "diagnostics":
        return <div className={glassFlow}><DiagnosticsPage nav={nav} active={isActive} /></div>;
      case "genres":
        return <div className={glassFlow}><GenreManager nav={nav} theme={theme} t={t} /></div>;
      case "style":
        return <div className={glassFlow}><StyleManager nav={nav} theme={theme} t={t} /></div>;
      case "translation":
        return <div className={glassFlow}><TranslationManager nav={nav} theme={theme} t={t} /></div>;
      case "import":
        return <div className={glassFlow}><ImportManager nav={nav} theme={theme} t={t} initialTab={pageRoute.tab} /></div>;
      case "radar":
        return <div className={glassFlow}><RadarView nav={nav} theme={theme} t={t} /></div>;
      case "doctor":
        return <div className={glassFlow}><DoctorView nav={nav} theme={theme} t={t} /></div>;
      case "play":
        return <div className={glassFlow}><StoryPlayer projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} /></div>;
      case "film":
        return <div className={glassFlow}><StoryGraphTree projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} /></div>;
      case "film-author":
        return <div className={glassFill}><ChatPage activeBookId={pageRoute.projectId} mode="interactive-film-authoring" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "film-studio":
        return (
          <div className="yz-island flex h-full min-h-[480px] w-full flex-col overflow-hidden">
            <Suspense fallback={<div className="p-6 text-sm text-[var(--sub)]">{tr("加载创作向导…", "Loading creation wizard…")}</div>}>
              <WithSSEMessages active={isActive}>
                {(filmSse) => <FilmWizard projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} sse={filmSse} />}
              </WithSSEMessages>
            </Suspense>
          </div>
        );
      case "flow":
        return (
          <div className="yz-island h-full min-h-[480px] w-full overflow-hidden">
            <Suspense fallback={<div className="p-6 text-sm text-[var(--sub)]">{tr("加载流程图…", "Loading flow view…")}</div>}>
              <FlowView projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} />
            </Suspense>
          </div>
        );
      case "creation":
        return (
          <div className="yz-island h-full min-h-0 w-full overflow-hidden">
            <WithSSEMessages active={isActive}>
              {(creationSse) => (
                <LiveStudio
                  nav={nav}
                  sse={creationSse}
                  active={isActive}
                  {...(pageRoute.bookId ? { bookId: pageRoute.bookId } : {})}
                />
              )}
            </WithSSEMessages>
          </div>
        );
      default:
        return null;
    }
  };

  const startupGate = deriveStartupGate({ ready, projectError });

  if (startupGate === "error") {
    return (
      <ErrorBoundary scope="app">
        <div className="min-h-screen bg-background flex items-center justify-center p-6">
          <div role="alert" className="max-w-lg w-full rounded-lg border border-[var(--color-border-default)] bg-card p-6 space-y-4">
            <h1 className="text-[15px] font-semibold text-danger-text">无法加载项目配置 / Failed to load project config</h1>
            <p className="text-xs text-foreground break-all">{projectError}</p>
            <p className="text-xs text-muted-foreground leading-5">
              请检查项目根目录下的 inkos.json 是否存在且为合法 JSON，然后重试。
              <br />
              Check that inkos.json in the project root exists and is valid JSON, then retry.
            </p>
            <button
              type="button"
              onClick={() => void refetchProject({ force: true })}
              className="yz-btn yz-btn-primary"
            >
              重试 / Retry
            </button>
          </div>
        </div>
      </ErrorBoundary>
    );
  }

  if (startupGate === "loading") {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3" role="status">
        <InkosLogo className="h-7 w-7 text-ink-accent" />
        <span className="text-xs text-muted-foreground">{tr("正在加载项目配置…", "Loading project configuration…")}</span>
      </div>
    );
  }

  if (showLanguageSelector) {
    return (
      <ErrorBoundary scope="app">
        <LanguageSelector onSelect={handleInitialLanguageSelect} />
        <ToastHost />
      </ErrorBoundary>
    );
  }

  const showBookFloatingTabs =
    route.page === "book" ||
    route.page === "book-settings" ||
    route.page === "truth" ||
    route.page === "analytics";
  const contextBookId = "bookId" in route ? route.bookId : undefined;
  const isChapterRoute = route.page === "chapter";

  const handleWritingNavClick = () => {
    if (contextBookId) {
      const mem = getBookReadingMemory(contextBookId);
      nav.toChapter(contextBookId, mem?.lastChapterNumber ?? 1);
      return;
    }
    const firstBook = booksSummary?.books?.[0];
    if (firstBook) {
      const mem = getBookReadingMemory(firstBook.id);
      nav.toChapter(firstBook.id, mem?.lastChapterNumber ?? 1);
      return;
    }
    nav.toBookCreateForm();
  };

  return (
    <ErrorBoundary scope="app">
      {/* 水上浮岛画布：14px 外边距 + 14px 岛距，无顶栏、无底栏、无分区分割线，中间容器不裁剪投影 */}
      <div
        aria-label="砚舟小说工作台"
        className="yz-water-stage relative flex h-screen w-screen gap-[14px] overflow-hidden p-[14px] text-[var(--ink)] font-sans"
      >
        {/* Electron 无边框窗口顶部隐形拖曳条 + 右上极轻窗口三键（仅桌面壳内显示） */}
        {desktopBridge && (
          <>
            <div aria-hidden="true" className="yz-window-drag fixed inset-x-0 top-0 z-40 h-[14px]" />
            <div className="yz-window-nodrag fixed top-[10px] right-[14px] z-50 inline-flex items-center gap-1 rounded-full bg-[var(--glass)] px-1.5 py-1 border border-[var(--edge)] backdrop-blur-md">
              <button
                type="button"
                aria-label={tr("最小化", "Minimize")}
                title={tr("最小化", "Minimize")}
                onClick={() => void desktopBridge.minimize()}
                className="inline-flex size-6 items-center justify-center rounded-full text-[var(--sub)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--ink)]"
              >
                <Minus size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={desktopMaximized ? tr("还原窗口", "Restore") : tr("最大化", "Maximize")}
                title={desktopMaximized ? tr("还原窗口", "Restore") : tr("最大化", "Maximize")}
                onClick={() => void desktopBridge.toggleMaximize()}
                className="inline-flex size-6 items-center justify-center rounded-full text-[var(--sub)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--ink)]"
              >
                {desktopMaximized ? <Copy size={11} aria-hidden="true" /> : <Square size={11} aria-hidden="true" />}
              </button>
              <button
                type="button"
                aria-label={tr("关闭窗口", "Close")}
                title={tr("关闭窗口", "Close")}
                onClick={() => void desktopBridge.close()}
                className="inline-flex size-6 items-center justify-center rounded-full text-[var(--sub)] transition-colors hover:bg-[#c45750] hover:text-white"
              >
                <CloseIcon size={12} aria-hidden="true" />
              </button>
            </div>
          </>
        )}

        <FloatingNavRail
          nav={nav}
          activePage={activePage}
          isDark={isDark}
          onToggleTheme={() => setTheme(isDark ? "light" : "dark")}
          currentLang={currentLang}
          onSwitchLanguage={(lang) => { void handleSwitchLanguage(lang); }}
          reducedMotion={reducedMotion}
          onToggleMotion={toggleReduced}
          onOpenPalette={() => setPaletteOpen(true)}
          sseConnected={sseStatus.connected}
          onWritingClick={handleWritingNavClick}
        />

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {/* 非章节页的作品视图（构思/设定/分析/目录）在顶部居中展示胶囊分段控件；章节页内部自己将其置于居中主列顶部 */}
          {showBookFloatingTabs && contextBookId && (
            <BookFloatingTabs route={route} bookId={contextBookId} />
          )}

          <main className="relative min-h-0 min-w-0 flex-1">
            {residents.map((resident) => {
              const isActive = resident.key === activeKey;
              const pageRoute = isActive ? route : resident.route;
              const currentResident = isActive ? { key: resident.key, route: pageRoute } : resident;
              const isChapterSlot = currentResident.route.page === "chapter";
              return (
                <div
                  key={resident.key}
                  data-page-key={resident.key}
                  data-route-active={isActive ? "true" : "false"}
                  aria-hidden={isActive ? undefined : true}
                  inert={isActive ? undefined : true}
                  ref={(element) => setPageScrollRef(resident.key, element)}
                  onScroll={(event) => {
                    if (isActive) {
                      scrollPositionsRef.current.set(resident.key, (event.currentTarget as HTMLDivElement).scrollTop);
                    }
                  }}
                  className={
                    isChapterSlot
                      ? `absolute inset-0 ${isActive ? "page-enter" : "page-hidden"}`
                      : `absolute -inset-[14px] overflow-y-auto overflow-x-hidden p-[14px] ${isActive ? "page-enter" : "page-hidden"}`
                  }
                >
                  <ErrorBoundary scope="page" resetKey={resident.key}>
                    {renderPage(currentResident, isActive)}
                  </ErrorBoundary>
                </div>
              );
            })}
          </main>

          {/* 非写作页：左下角唯一模型切换浮岛胶囊，左缘精准对齐书架标题与首张封面 */}
          {!isChapterRoute && (
            <div className="pointer-events-none fixed bottom-[28px] left-[136px] z-30">
              <div className="pointer-events-auto">
                <ModelQuickTrigger compact />
              </div>
            </div>
          )}
        </div>

        <ModelSwitcherModal anchor={isChapterRoute ? "dock" : "bottom-left"} onNavigateServices={nav.toServices} />
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          nav={nav}
          isDark={isDark}
          onToggleTheme={() => setTheme(isDark ? "light" : "dark")}
          reducedMotion={reducedMotion}
          onToggleMotion={toggleReduced}
          currentLang={currentLang}
          onSwitchLanguage={(lang) => { void handleSwitchLanguage(lang); }}
        />
        <ToastHost />
      </div>
    </ErrorBoundary>
  );
}
