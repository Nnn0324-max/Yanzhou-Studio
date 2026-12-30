import { useState, useEffect, lazy, Suspense, useMemo, useRef, useCallback, type ReactNode } from "react";
import { useHashRoute } from "./hooks/use-hash-route";
import type { HashRoute } from "./hooks/use-hash-route";
import { Sidebar } from "./components/Sidebar";
import { ErrorBoundary } from "./components/ErrorBoundary";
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
import { useSSE, useSSEStatus, type SSEMessage } from "./hooks/use-sse";
import { useSessionEvents } from "./hooks/use-session-events";
import { useTheme } from "./hooks/use-theme";
import { useI18n, type TFunction } from "./hooks/use-i18n";
import { setAppLanguage, tr } from "./lib/app-language";
import { postApi, putApi, useApi } from "./hooks/use-api";
import { notify } from "./store/ui-feedback";
import { Sun, Moon, House, Activity } from "lucide-react";
import { FeedbackHeaderLink } from "./components/FeedbackLink";
import { useTaskCenterStore } from "./store/task-center";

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

function HeaderTaskChip({
  onCreationPage,
  onOpenCreation,
}: {
  readonly onCreationPage: boolean;
  readonly onOpenCreation: () => void;
}) {
  const activeCount = useTaskCenterStore(
    (state) => state.tasks.filter((task) => task.execution.status === "running" || task.execution.status === "processing").length,
  );
  const running = activeCount > 0;
  if (onCreationPage && !running) {
    return null;
  }
  return (
    <button
      type="button"
      onClick={onOpenCreation}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 lg:px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
        running ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15" : "border-border/50 bg-card/60 text-muted-foreground hover:text-foreground"
      }`}
      data-testid="header-task-chip"
      title={tr("打开创作现场", "Open Creation Studio")}
    >
      <Activity size={14} className={running ? "animate-pulse" : ""} />
      <span>{running ? tr(`${activeCount} 个任务进行中`, `${activeCount} running`) : tr("创作现场", "Studio")}</span>
    </button>
  );
}

function resolveHeaderLabel(
  route: HashRoute,
  t: TFunction,
  bookTitleMap: ReadonlyMap<string, string>,
): string {
  switch (route.page) {
    case "dashboard": return "砚舟小说工作台";
    case "creation": return tr("创作现场", "Creation Studio");
    case "chat": return t("nav.history");
    case "book-create":
    case "book-create-form":
      return t("bread.newBook");
    case "book":
      return bookTitleMap.get(route.bookId) ?? route.bookId;
    case "book-settings":
      return `${bookTitleMap.get(route.bookId) ?? route.bookId} · ${t("book.settings")}`;
    case "chapter":
      return `${bookTitleMap.get(route.bookId) ?? route.bookId} · ${t("bread.chapter").replace("{n}", String(route.chapterNumber))}`;
    case "analytics":
      return `${bookTitleMap.get(route.bookId) ?? route.bookId} · ${t("book.analytics")}`;
    case "truth":
      return `${bookTitleMap.get(route.bookId) ?? route.bookId} · ${t("book.truthFiles")}`;
    case "services": return t("nav.config");
    case "service-detail": return route.serviceId;
    case "project-settings": return t("nav.projectSettings");
    case "daemon": return t("nav.daemon");
    case "logs": return t("nav.logs");
    case "diagnostics": return tr("性能诊断", "Diagnostics");
    case "genres": return t("create.genre");
    case "style": return t("nav.style");
    case "translation": return t("nav.translation");
    case "import": return t("nav.import");
    case "radar": return t("nav.radar");
    case "doctor": return t("nav.doctor");
    case "play": return t("nav.createPlay");
    case "film": return t("bread.film");
    case "flow": return tr("剧情流程图", "Story Flow");
    case "film-author": return t("nav.createInteractiveFilm");
    case "film-studio": return t("nav.createInteractiveFilm");
  }
}

export function App() {
  const { route, setRoute } = useHashRoute();
  // 根壳层仅订阅连接状态/重连计数，彻底避免高频 log/delta SSE 引发整棵 App 重渲染。
  const sseStatus = useSSEStatus();
  const { theme, setTheme } = useTheme();
  const { t, lang: currentLang } = useI18n();
  const { data: project, error: projectError, refetch: refetchProject } = useApi<{ language: string; languageExplicit: boolean }>("/project");
  const { data: booksSummary } = useApi<{ books: ReadonlyArray<{ readonly id: string; readonly title: string }> }>("/books");
  const [showLanguageSelector, setShowLanguageSelector] = useState(false);
  const [ready, setReady] = useState(false);
  const [langSwitching, setLangSwitching] = useState(false);
  const langSwitchingRef = useRef(false);
  const [residents, setResidents] = useState<ReadonlyArray<ResidentPage>>(() => [
    { key: pageKeyOf(route), route },
  ]);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const pageScrollRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const previousResidentKeysRef = useRef<Set<string>>(new Set([pageKeyOf(route)]));
  const previousActiveKeyRef = useRef<string | null>(null);

  const isDark = theme === "dark";

  useEffect(() => {
    setAppLanguage(currentLang);
  }, [currentLang]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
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

  // 全局 SSE 生命周期监听（直接订阅共享事件总线，不经过 App state）。
  useSessionEvents();

  const nav = useMemo(() => ({
    toDashboard: () => setRoute({ page: "dashboard" }),
    toCreation: (bookId?: string) => setRoute({ page: "creation", ...(bookId ? { bookId } : {}) }),
    toChat: () => setRoute({ page: "chat" }),
    toBook: (bookId: string) => setRoute({ page: "book", bookId }),
    toBookSettings: (bookId: string) => setRoute({ page: "book-settings", bookId }),
    toBookCreate: () => setRoute({ page: "book-create" }),
    toBookCreateForm: () => setRoute({ page: "book-create-form" }),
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

  const bookTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const book of booksSummary?.books ?? []) {
      map.set(book.id, book.title);
    }
    return map;
  }, [booksSummary]);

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
  activeRouteRef.current = route;

  const setPageScrollRef = useCallback((key: string, element: HTMLDivElement | null) => {
    if (element) pageScrollRefs.current.set(key, element);
    else pageScrollRefs.current.delete(key);
  }, []);

  // 常驻页面管理：新页面加入常驻；超过上限时按最近最少使用回收非固定页面（纯 updater，无副作用）。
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

  // 清理已回收页面的滚动位置缓存（在 effect 中执行，兼容 React StrictMode）。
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

  // 切回目标页时恢复此前记录的滚动位置（display:none 切换后在下一帧确保容器可滚动）。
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

  // 应用启动后拉取一次任务列表，侧栏/顶栏任务徽标即可常驻显示。
  useEffect(() => {
    void useTaskCenterStore.getState().refresh();
  }, []);

  const handleSwitchLanguage = useCallback(async (nextLang: "zh" | "en") => {
    if (langSwitchingRef.current || currentLang === nextLang) return;
    langSwitchingRef.current = true;
    setLangSwitching(true);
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
      setLangSwitching(false);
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
    if (pageRoute.page === "dashboard") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <Dashboard nav={nav} sse={sseStatus} theme={theme} t={t} active={isActive} />
        </div>
      );
    }
    if (isBookCreateChatRoute(pageRoute)) {
      return (
        <div className="absolute inset-0 flex min-w-0">
          <ChatPage mode="book-create" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} />
        </div>
      );
    }
    if (pageRoute.page === "book-create-form") {
      return (
        <div className="mx-auto w-full max-w-5xl px-5 py-8 md:px-10 lg:py-14 fade-in">
          <BookCreate nav={nav} theme={theme} t={t} active={isActive} />
        </div>
      );
    }
    if (pageRoute.page === "chat") {
      return (
        <div className="absolute inset-0 flex min-w-0">
          <ChatPage mode="project-chat" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} />
        </div>
      );
    }
    if (pageRoute.page === "book") {
      return (
        <div className="absolute inset-0 flex min-w-0">
          <ChatPage
            activeBookId={pageRoute.bookId}
            mode="book"
            nav={nav}
            theme={theme}
            t={t}
            sse={sseStatus}
            active={isActive}
          />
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
    }
    if (pageRoute.page === "book-settings") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <BookDetail bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} />
        </div>
      );
    }
    if (pageRoute.page === "chapter") {
      return (
        <div className="mx-auto w-full max-w-[1400px] px-4 py-8 sm:px-6 lg:px-10 lg:py-14 2xl:px-12 fade-in">
          <ChapterReader bookId={pageRoute.bookId} chapterNumber={pageRoute.chapterNumber} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "analytics") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <Analytics bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "services") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <ServiceListPage nav={nav} />
        </div>
      );
    }
    if (pageRoute.page === "project-settings") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <ProjectSettings nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "service-detail") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <ServiceDetailPage serviceId={pageRoute.serviceId} nav={nav} />
        </div>
      );
    }
    if (pageRoute.page === "truth") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <TruthFiles bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "daemon") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <WithSSEMessages active={isActive}>
            {(daemonSse) => (
              <DaemonControl nav={nav} theme={theme} t={t} sse={daemonSse} />
            )}
          </WithSSEMessages>
        </div>
      );
    }
    if (pageRoute.page === "logs") {
      return (
        <div className="max-w-6xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <LogViewer
            nav={nav}
            theme={theme}
            t={t}
            sse={sseStatus}
            active={isActive}
            {...(pageRoute.taskId ? { taskId: pageRoute.taskId } : {})}
          />
        </div>
      );
    }
    if (pageRoute.page === "diagnostics") {
      return <DiagnosticsPage nav={nav} active={isActive} />;
    }
    if (pageRoute.page === "genres") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <GenreManager nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "style") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <StyleManager nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "translation") {
      return (
        <div className="max-w-6xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <TranslationManager nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "import") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <ImportManager nav={nav} theme={theme} t={t} initialTab={pageRoute.tab} />
        </div>
      );
    }
    if (pageRoute.page === "radar") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <RadarView nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "doctor") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <DoctorView nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "play") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <StoryPlayer projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "film") {
      return (
        <div className="max-w-4xl mx-auto px-5 py-8 md:px-10 lg:py-14 fade-in">
          <StoryGraphTree projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "film-author") {
      return (
        <div className="absolute inset-0 flex min-w-0">
          <ChatPage
            activeBookId={pageRoute.projectId}
            mode="interactive-film-authoring"
            nav={nav}
            theme={theme}
            t={t}
            sse={sseStatus}
            active={isActive}
          />
        </div>
      );
    }
    if (pageRoute.page === "film-studio") {
      return (
        <Suspense fallback={<div className="p-6 text-sm">{tr("加载创作向导…", "Loading creation wizard…")}</div>}>
          <WithSSEMessages active={isActive}>
            {(filmSse) => (
              <FilmWizard projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} sse={filmSse} />
            )}
          </WithSSEMessages>
        </Suspense>
      );
    }
    if (pageRoute.page === "flow") {
      return (
        <Suspense fallback={<div className="p-6 text-sm">{tr("加载流程图…", "Loading flow view…")}</div>}>
          <FlowView projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} />
        </Suspense>
      );
    }
    if (pageRoute.page === "creation") {
      return (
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
      );
    }
    return null;
  };

  const startupGate = deriveStartupGate({ ready, projectError });
  const headerLabel = resolveHeaderLabel(route, t, bookTitleMap);
  const isDashboard = route.page === "dashboard";

  if (startupGate === "error") {
    return (
      <ErrorBoundary scope="app">
        <div className="min-h-screen bg-background flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-destructive/30 bg-destructive/5 p-6 space-y-4">
            <div>
              <h1 className="text-lg font-semibold text-destructive">无法加载项目配置 / Failed to load project config</h1>
              <p className="mt-2 text-sm text-muted-foreground break-all">{projectError}</p>
            </div>
            {/* 项目配置没加载出来，语言未知，所以这屏中英双语并排展示。 */}
            <p className="text-sm text-muted-foreground">
              请检查项目根目录下的 inkos.json 是否存在且为合法 JSON，然后重试。
              <br />
              Check that inkos.json in the project root exists and is valid JSON, then retry.
            </p>
            <button
              type="button"
              onClick={() => void refetchProject({ force: true })}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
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
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-12 h-12 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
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

  return (
    <ErrorBoundary scope="app">
      <div className="h-screen bg-background text-foreground flex overflow-hidden font-sans relative z-[1]">
        {/* Left Sidebar */}
        <Sidebar nav={nav} activePage={activePage} t={t} />

        {/* Center Content */}
        <div className="flex-1 flex flex-col min-w-0 bg-background/30">
          {/* Header Strip — responsive down to 960×640 without horizontal overflow */}
          <header className="h-14 shrink-0 flex items-center justify-between gap-2 px-4 lg:px-8 border-b border-border/40 min-w-0">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <button
                type="button"
                onClick={nav.toDashboard}
                title={headerLabel}
                className="inline-flex min-w-0 max-w-full items-center gap-1.5 lg:gap-2 rounded-lg border border-border/50 bg-card/70 px-2.5 lg:px-3.5 py-1.5 text-[14px] lg:text-[16px] font-semibold text-foreground hover:bg-secondary/50 transition-colors"
              >
                <House size={16} className="shrink-0" />
                <span className="shrink-0 hidden sm:inline">{t("bread.home")}</span>
                <span className="text-muted-foreground/70 shrink-0 hidden sm:inline">/</span>
                <span className={`truncate ${isDashboard ? "font-serif" : ""}`}>{headerLabel}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 lg:gap-3 shrink-0">
              <HeaderTaskChip
                onCreationPage={route.page === "creation"}
                onOpenCreation={() => nav.toCreation()}
              />
              <div className="hidden md:flex shrink-0">
                <FeedbackHeaderLink />
              </div>
              <div className="flex gap-0.5 bg-muted/50 rounded-lg p-0.5 shrink-0">
                <button
                  type="button"
                  disabled={langSwitching}
                  onClick={() => void handleSwitchLanguage("zh")}
                  className={`px-2 py-1 text-[13px] lg:text-[15px] font-medium rounded-md disabled:opacity-50 ${currentLang === "zh" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  中
                </button>
                <button
                  type="button"
                  disabled={langSwitching}
                  onClick={() => void handleSwitchLanguage("en")}
                  className={`px-2 py-1 text-[13px] lg:text-[15px] font-medium rounded-md disabled:opacity-50 ${currentLang === "en" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  EN
                </button>
              </div>

              <button
                type="button"
                onClick={() => setTheme(isDark ? "light" : "dark")}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-colors shrink-0"
                aria-label={isDark ? tr("切换到浅色主题", "Switch to light theme") : tr("切换到深色主题", "Switch to dark theme")}
              >
                {isDark ? <Sun size={18} /> : <Moon size={18} />}
              </button>
            </div>
          </header>

          {/* Main Content Area：每个常驻页面拥有独立滚动容器，隐藏页面 display:none 跳过布局与绘制。 */}
          <main className="flex-1 relative overflow-hidden">
            {residents.map((resident) => {
              const isActive = resident.key === activeKey;
              const pageRoute = isActive ? route : resident.route;
              const currentResident = isActive ? { key: resident.key, route: pageRoute } : resident;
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
                  className={`absolute inset-0 overflow-y-auto overflow-x-hidden ${isActive ? "page-enter" : "page-hidden"}`}
                >
                  <ErrorBoundary scope="page" resetKey={resident.key}>
                    {renderPage(currentResident, isActive)}
                  </ErrorBoundary>
                </div>
              );
            })}
          </main>
        </div>
        <ToastHost />
      </div>
    </ErrorBoundary>
  );
}
