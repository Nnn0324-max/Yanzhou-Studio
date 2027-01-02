import { useState, useEffect, useLayoutEffect, lazy, Suspense, useMemo, useRef, useCallback, type ReactNode } from "react";
import { useHashRoute } from "./hooks/use-hash-route";
import type { HashRoute } from "./hooks/use-hash-route";
import { Sidebar } from "./components/Sidebar";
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
import { ModelSwitcherModal } from "./components/ModelQuickSwitcher";
import { WorkbenchStatusBar } from "./components/WorkbenchStatusBar";
import { useModelSwitcherStore } from "./store/model-switcher";
import { InkosLogo } from "./components/InkosLogo";
import { useSSE, useSSEStatus, type SSEMessage } from "./hooks/use-sse";
import { useSessionEvents } from "./hooks/use-session-events";
import { useTheme } from "./hooks/use-theme";
import { useReducedMotion } from "./hooks/use-reduced-motion";
import { useI18n, type TFunction } from "./hooks/use-i18n";
import { setAppLanguage, tr } from "./lib/app-language";
import { postApi, putApi, useApi } from "./hooks/use-api";
import { notify } from "./store/ui-feedback";
import { Sun, Moon, Activity, PanelLeft, Search, Waves, ChevronDown } from "lucide-react";
import { FeedbackHeaderLink } from "./components/FeedbackLink";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { useTaskCenterStore } from "./store/task-center";
import { cn } from "./lib/utils";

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
const SIDEBAR_COLLAPSED_KEY = "yanzhou:ui:sidebar-collapsed";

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
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors",
        running
          ? "bg-selected text-accent-foreground hover:bg-selected/80"
          : "text-muted-foreground hover:bg-secondary hover:text-foreground",
      )}
      data-testid="header-task-chip"
      title={tr("打开创作现场", "Open Creation Studio")}
    >
      <Activity size={14} className="shrink-0" aria-hidden="true" />
      <span className="tabular-nums">{running ? tr(`${activeCount} 个任务进行中`, `${activeCount} running`) : tr("创作现场", "Studio")}</span>
    </button>
  );
}

function resolveHeaderLabel(
  route: HashRoute,
  t: TFunction,
  bookTitleMap: ReadonlyMap<string, string>,
): string {
  switch (route.page) {
    case "dashboard": return tr("作品库", "Library");
    case "creation": return tr("创作现场", "Creation Studio");
    case "chat": return t("nav.history");
    case "book-create":
    case "book-create-form":
      return t("bread.newBook");
    case "production-form": return tr("创作表单", "Creation form");
    case "book":
      return bookTitleMap.get(route.bookId) ?? route.bookId;
    case "book-settings":
      return t("book.settings");
    case "chapter":
      return `${bookTitleMap.get(route.bookId) ?? route.bookId} · ${t("bread.chapter").replace("{n}", String(route.chapterNumber))}`;
    case "analytics":
      return t("book.analytics");
    case "truth":
      return t("book.truthFiles");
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

function BookContextBar({
  route,
  bookId,
  bookTitle,
  books,
}: {
  readonly route: HashRoute;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly books: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const encoded = encodeURIComponent(bookId);
  const items = [
    { key: "chat", label: tr("创作对话", "Writing chat"), href: `#/book/${encoded}`, active: route.page === "book" },
    { key: "chapters", label: tr("章节与审稿", "Chapters & review"), href: `#/book/${encoded}/settings`, active: route.page === "book-settings" || route.page === "chapter" },
    { key: "truth", label: tr("设定文件", "Truth files"), href: `#/book/${encoded}/truth`, active: route.page === "truth" },
    { key: "analytics", label: tr("数据分析", "Analytics"), href: `#/book/${encoded}/analytics`, active: route.page === "analytics" },
  ];

  return (
    <div className="flex h-10 shrink-0 min-w-0 items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] bg-background px-4 sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger
            className="flex h-7 min-w-0 max-w-[260px] items-center gap-1 rounded-md px-1.5 text-[13px] font-semibold text-foreground hover:bg-secondary transition-colors"
            aria-label={tr("切换作品", "Switch book")}
            title={bookTitle}
          >
            <span className="truncate">{bookTitle}</span>
            <ChevronDown size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-56">
            {books.map((b) => (
              <DropdownMenuItem key={b.id} onClick={() => { window.location.hash = `#/book/${encodeURIComponent(b.id)}`; }}>
                <span className="truncate">{b.title}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <nav aria-label={tr("作品内导航", "Book navigation")} className="flex h-full min-w-0 items-center gap-4 overflow-x-auto">
          {items.map((item) => (
            <a
              key={item.key}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              className={cn(
                "yz-tabs-underline inline-flex h-full shrink-0 items-center text-[13px] font-medium text-muted-foreground hover:text-foreground",
                item.active && "text-accent-foreground font-semibold",
              )}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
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
  const isDashboard = route.page === "dashboard";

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
  const setPageScrollRef = useCallback((key: string, element: HTMLDivElement | null) => {
    if (element) pageScrollRefs.current.set(key, element);
    else pageScrollRefs.current.delete(key);
  }, []);
  activeRouteRef.current = route;

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage failures.
      }
      return next;
    });
  }, []);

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
    const fill = "flex h-full min-h-0 w-full min-w-0 overflow-hidden";
    const flowPad = "mx-auto w-full max-w-[1260px] px-5 py-5 md:px-8 md:py-7 lg:px-10";

    switch (pageRoute.page) {
      case "dashboard":
        return <div className={flowPad}><Dashboard nav={nav} sse={sseStatus} theme={theme} t={t} active={isActive} /></div>;
      case "book-create":
        return <div className={fill}><ChatPage mode="book-create" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "production-form":
        return <div className={flowPad}><ProductionForm key={pageRoute.mode} mode={pageRoute.mode} nav={nav} /></div>;
      case "book-create-form":
        return <div className={flowPad}><BookCreate nav={nav} theme={theme} t={t} active={isActive} /></div>;
      case "chat":
        return <div className={fill}><ChatPage mode="project-chat" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "book":
        return (
          <div className={fill}>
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
        return <div className={flowPad}><BookDetail bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "chapter":
        return <div className={fill}><ChapterReader bookId={pageRoute.bookId} chapterNumber={pageRoute.chapterNumber} nav={nav} theme={theme} t={t} active={isActive} /></div>;
      case "analytics":
        return <div className={flowPad}><Analytics bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} /></div>;
      case "services":
        return <div className="mx-auto w-full max-w-[1260px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><ServiceListPage nav={nav} /></div>;
      case "project-settings":
        return <div className={flowPad}><ProjectSettings nav={nav} theme={theme} t={t} /></div>;
      case "service-detail":
        return <div className="mx-auto w-full max-w-[1200px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><ServiceDetailPage serviceId={pageRoute.serviceId} nav={nav} /></div>;
      case "truth":
        return <div className={flowPad}><TruthFiles bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} /></div>;
      case "daemon":
        return (
          <div className={flowPad}>
            <WithSSEMessages active={isActive}>
              {(daemonSse) => <DaemonControl nav={nav} theme={theme} t={t} sse={daemonSse} />}
            </WithSSEMessages>
          </div>
        );
      case "logs":
        return <div className="mx-auto w-full max-w-[1480px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><LogViewer nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} {...(pageRoute.taskId ? { taskId: pageRoute.taskId } : {})} /></div>;
      case "diagnostics":
        return <div className={flowPad}><DiagnosticsPage nav={nav} active={isActive} /></div>;
      case "genres":
        return <div className={flowPad}><GenreManager nav={nav} theme={theme} t={t} /></div>;
      case "style":
        return <div className={flowPad}><StyleManager nav={nav} theme={theme} t={t} /></div>;
      case "translation":
        return <div className="mx-auto w-full max-w-[1400px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><TranslationManager nav={nav} theme={theme} t={t} /></div>;
      case "import":
        return <div className={flowPad}><ImportManager nav={nav} theme={theme} t={t} initialTab={pageRoute.tab} /></div>;
      case "radar":
        return <div className={flowPad}><RadarView nav={nav} theme={theme} t={t} /></div>;
      case "doctor":
        return <div className="mx-auto w-full max-w-[1100px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><DoctorView nav={nav} theme={theme} t={t} /></div>;
      case "play":
        return <div className="mx-auto w-full max-w-[980px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><StoryPlayer projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} /></div>;
      case "film":
        return <div className="mx-auto w-full max-w-[1240px] px-5 py-5 md:px-8 md:py-7 lg:px-10"><StoryGraphTree projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} /></div>;
      case "film-author":
        return <div className={fill}><ChatPage activeBookId={pageRoute.projectId} mode="interactive-film-authoring" nav={nav} theme={theme} t={t} sse={sseStatus} active={isActive} /></div>;
      case "film-studio":
        return (
          <div className="flex h-full min-h-[480px] w-full flex-col overflow-hidden">
            <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">{tr("加载创作向导…", "Loading creation wizard…")}</div>}>
              <WithSSEMessages active={isActive}>
                {(filmSse) => <FilmWizard projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} sse={filmSse} />}
              </WithSSEMessages>
            </Suspense>
          </div>
        );
      case "flow":
        return (
          <div className="h-full min-h-[480px] w-full overflow-hidden">
            <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">{tr("加载流程图…", "Loading flow view…")}</div>}>
              <FlowView projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} />
            </Suspense>
          </div>
        );
      case "creation":
        return (
          <div className="h-full min-h-0 w-full overflow-hidden">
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
  const headerLabel = resolveHeaderLabel(route, t, bookTitleMap);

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

  const showBookContextBar =
    route.page === "book" ||
    route.page === "book-settings" ||
    route.page === "chapter" ||
    route.page === "truth" ||
    route.page === "analytics";
  const contextBookId = "bookId" in route ? route.bookId : undefined;
  const activeBookTitle = contextBookId ? (bookTitleMap.get(contextBookId) ?? contextBookId) : "";

  return (
    <ErrorBoundary scope="app">
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground font-sans">
        {/* Top Bar (52px) */}
        <header className="flex h-[52px] shrink-0 min-w-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 lg:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? tr("展开导航栏", "Expand sidebar") : tr("收起导航栏", "Collapse sidebar")}
              title={sidebarCollapsed ? tr("展开导航栏", "Expand sidebar") : tr("收起导航栏", "Collapse sidebar")}
              aria-pressed={sidebarCollapsed}
              data-action="toggle-sidebar"
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={nav.toDashboard}
              title={tr("返回作品库", "Back to library")}
              className="flex h-8 shrink-0 items-center gap-2 rounded-md px-1.5 text-left transition-colors hover:bg-secondary/70"
            >
              <InkosLogo className="h-5 w-5 shrink-0 text-ink-accent" />
              <span className="whitespace-nowrap text-[15px] font-semibold tracking-[-0.01em] text-foreground">砚舟小说工作台</span>
            </button>

            <span aria-hidden="true" className="mx-1 hidden h-4 w-px shrink-0 bg-[var(--color-border-default)] sm:block" />
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={headerLabel}>
              {isDashboard ? tr("作品库", "Library") : headerLabel}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label={tr("打开快速跳转", "Open quick jump")}
              title={`${tr("快速跳转", "Quick jump")} (Ctrl+K)`}
              data-action="open-command-palette"
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <Search size={14} aria-hidden="true" />
              <span className="hidden lg:inline">{tr("快速跳转", "Quick jump")}</span>
            </button>

            <HeaderTaskChip onCreationPage={route.page === "creation"} onOpenCreation={() => nav.toCreation()} />

            <FeedbackHeaderLink />

            <button
              type="button"
              onClick={toggleReduced}
              aria-pressed={reducedMotion}
              aria-label={tr("减少动态效果", "Reduce motion")}
              title={tr("减少动态效果", "Reduce motion")}
              data-action="toggle-motion"
              className={cn(
                "flex size-8 shrink-0 items-center justify-center rounded-md transition-colors",
                reducedMotion ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              <Waves size={15} aria-hidden="true" />
            </button>

            <div className="flex shrink-0 items-center rounded-md border border-[var(--color-border-subtle)] p-0.5" role="group" aria-label={tr("界面语言", "Interface language")}>
              <button
                type="button"
                disabled={langSwitching}
                onClick={() => void handleSwitchLanguage("zh")}
                aria-pressed={currentLang === "zh"}
                className={cn(
                  "h-6 rounded-[4px] px-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  currentLang === "zh" ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                中
              </button>
              <button
                type="button"
                disabled={langSwitching}
                onClick={() => void handleSwitchLanguage("en")}
                aria-pressed={currentLang === "en"}
                className={cn(
                  "h-6 rounded-[4px] px-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                  currentLang === "en" ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                EN
              </button>
            </div>

            <button
              type="button"
              onClick={() => setTheme(isDark ? "light" : "dark")}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              aria-label={isDark ? tr("切换到浅色主题", "Switch to light theme") : tr("切换到深色主题", "Switch to dark theme")}
              title={isDark ? tr("切换到浅色主题", "Switch to light theme") : tr("切换到深色主题", "Switch to dark theme")}
              data-action="toggle-theme"
            >
              {isDark ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
            </button>
          </div>
        </header>

        {/* Body: Sidebar + Workbench */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <Sidebar nav={nav} activePage={activePage} collapsed={sidebarCollapsed} t={t} />

          <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
            {showBookContextBar && contextBookId ? (
              <BookContextBar
                route={route}
                bookId={contextBookId}
                bookTitle={activeBookTitle}
                books={booksSummary?.books ?? []}
              />
            ) : null}

            <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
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
        </div>

        <WorkbenchStatusBar sseConnected={sseStatus.connected} onOpenCreation={() => nav.toCreation()} />

        <ModelSwitcherModal onNavigateServices={nav.toServices} />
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
