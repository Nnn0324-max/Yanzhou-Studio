import { useState, useEffect, lazy, Suspense, useMemo, useRef } from "react";
import { useHashRoute } from "./hooks/use-hash-route";
import type { HashRoute } from "./hooks/use-hash-route";
import { Sidebar } from "./components/Sidebar";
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
import { useSSE } from "./hooks/use-sse";
import { useSessionEvents } from "./hooks/use-session-events";
import { useTheme } from "./hooks/use-theme";
import { useI18n } from "./hooks/use-i18n";
import { setAppLanguage, tr } from "./lib/app-language";
import { postApi, putApi, useApi } from "./hooks/use-api";
import { Sun, Moon } from "lucide-react";
import { House } from "lucide-react";
import { FeedbackHeaderLink } from "./components/FeedbackLink";
import { useTaskCenterStore } from "./store/task-center";
import { Activity } from "lucide-react";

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

/** 常驻不回收的页面（工作台骨架、创作现场、日志、创建表单等）。 */
const PINNED_PAGE_KEYS = new Set([
  "dashboard",
  "creation",
  "logs",
  "book-create",
  "book-create-form",
  "services",
  "project-settings",
  "daemon",
]);
const MAX_RESIDENT_PAGES = 12;

interface ResidentPage {
  readonly key: string;
  readonly route: HashRoute;
}

function HeaderTaskChip() {
  const activeCount = useTaskCenterStore((state) => state.tasks.filter((task) => task.execution.status === "running" || task.execution.status === "processing").length);
  const running = activeCount > 0;
  return (
    <button
      type="button"
      onClick={() => { window.location.hash = "#/creation"; }}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
        running ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15" : "border-border/50 bg-card/60 text-muted-foreground hover:text-foreground"
      }`}
      data-testid="header-task-chip"
      title="打开创作现场"
    >
      {running ? <Activity size={14} className="animate-pulse" /> : <Activity size={14} />}
      {running ? `${activeCount} 个任务进行中` : "创作现场"}
    </button>
  );
}

export function App() {
  const { route, setRoute } = useHashRoute();
  const sse = useSSE();
  const { theme, setTheme } = useTheme();
  const { t, lang: currentLang } = useI18n();
  const { data: project, error: projectError, refetch: refetchProject } = useApi<{ language: string; languageExplicit: boolean }>("/project");
  const [showLanguageSelector, setShowLanguageSelector] = useState(false);
  const [ready, setReady] = useState(false);
  const [residents, setResidents] = useState<ReadonlyArray<ResidentPage>>([]);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const pageScrollRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const previousActiveKeyRef = useRef<string | null>(null);

  const isDark = theme === "dark";

  // 全局语言同步：app-language 是模块级单例，供用不了 hook 的代码（lib 纯函数、
  // store slice）读取。这里在渲染期同步赋值，让子组件在同一次渲染里调用 tr() 时
  // 就读到正确语言（只用 effect 的话，本次渲染里的 tr() 会读到旧语言）。
  setAppLanguage(currentLang);
  useEffect(() => {
    setAppLanguage(currentLang);
  }, [currentLang]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
  }, [isDark]);

  useEffect(() => {
    if (project) {
      if (!project.languageExplicit) {
        setShowLanguageSelector(true);
      }
      setReady(true);
    }
  }, [project]);

  useSessionEvents(sse, route, setRoute);

  const nav = {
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
    toLogs: () => setRoute({ page: "logs" }),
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
  };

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

  // 常驻页面管理：新页面加入常驻；超过上限时按最近最少使用回收非固定页面。
  useEffect(() => {
    setResidents((previous) => {
      const existingIndex = previous.findIndex((item) => item.key === activeKey);
      let next: ResidentPage[];
      if (existingIndex >= 0) {
        const existing = previous[existingIndex]!;
        const updated = { ...existing, route };
        next = [...previous.slice(0, existingIndex), ...previous.slice(existingIndex + 1), updated];
      } else {
        next = [...previous, { key: activeKey, route }];
      }
      while (next.length > MAX_RESIDENT_PAGES) {
        const evictIndex = next.findIndex((item) => !PINNED_PAGE_KEYS.has(item.key) && item.key !== activeKey);
        if (evictIndex < 0) break;
        const [evicted] = next.splice(evictIndex, 1);
        scrollPositionsRef.current.delete(evicted!.key);
        pageScrollRefs.current.delete(evicted!.key);
      }
      return next;
    });
    // route 对象每次导航都是新引用；只在 pageKey 变化时登记，避免同键重复排序渲染。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  // 切页时保存旧页滚动位置并恢复目标页位置；焦点保留在可交互元素，不强制抢焦点。
  useEffect(() => {
    const previousKey = previousActiveKeyRef.current;
    if (previousKey && previousKey !== activeKey) {
      const previousElement = pageScrollRefs.current.get(previousKey);
      if (previousElement) scrollPositionsRef.current.set(previousKey, previousElement.scrollTop);
      pageScrollRefs.current.get(activeKey)?.scrollTo({ top: scrollPositionsRef.current.get(activeKey) ?? 0, behavior: "auto" });
    }
    previousActiveKeyRef.current = activeKey;
  }, [activeKey]);

  // 全局 SSE 驱动的任务中心：任务事件到达时更新列表（useSessionEvents 已处理），
  // 应用启动后拉取一次任务列表，侧栏/顶栏任务徽标即可常驻显示。
  useEffect(() => {
    void useTaskCenterStore.getState().refresh();
  }, []);

  const renderPage = (resident: ResidentPage, isActive: boolean) => {
    const pageRoute = resident.route;
    if (route.page === "dashboard" && pageRoute.page === "dashboard") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <Dashboard nav={nav} sse={sse} theme={theme} t={t} />
        </div>
      );
    }
    if (isBookCreateChatRoute(pageRoute)) {
      return (
        <div className="absolute inset-0 flex min-w-0">
          <ChatPage mode="book-create" nav={nav} theme={theme} t={t} sse={sse} active={isActive} />
        </div>
      );
    }
    if (pageRoute.page === "book-create-form") {
      return (
        <div className="mx-auto w-full max-w-5xl px-6 py-12 md:px-12 lg:py-16 fade-in">
          <BookCreate nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "chat") {
      return (
        <div className="absolute inset-0 flex min-w-0">
          <ChatPage mode="project-chat" nav={nav} theme={theme} t={t} sse={sse} active={isActive} />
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
            sse={sse}
            active={isActive}
          />
          <BookSidebar bookId={pageRoute.bookId} theme={theme} t={t} sse={sse} />
          <BookSidebarToggle bookId={pageRoute.bookId} theme={theme} t={t} sse={sse} />
        </div>
      );
    }
    if (pageRoute.page === "book-settings") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <BookDetail bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} sse={sse} />
        </div>
      );
    }
    if (pageRoute.page === "chapter") {
      return (
        <div className="mx-auto w-full max-w-[1400px] px-4 py-12 sm:px-6 lg:px-10 lg:py-16 2xl:px-12 fade-in">
          <ChapterReader bookId={pageRoute.bookId} chapterNumber={pageRoute.chapterNumber} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "analytics") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <Analytics bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "services") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <ServiceListPage nav={nav} />
        </div>
      );
    }
    if (pageRoute.page === "project-settings") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <ProjectSettings nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "service-detail") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <ServiceDetailPage serviceId={pageRoute.serviceId} nav={nav} />
        </div>
      );
    }
    if (pageRoute.page === "truth") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <TruthFiles bookId={pageRoute.bookId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "daemon") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <DaemonControl nav={nav} theme={theme} t={t} sse={sse} />
        </div>
      );
    }
    if (pageRoute.page === "logs") {
      return (
        <div className="max-w-6xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <LogViewer nav={nav} theme={theme} t={t} sse={sse} />
        </div>
      );
    }
    if (pageRoute.page === "genres") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <GenreManager nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "style") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <StyleManager nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "translation") {
      return (
        <div className="max-w-6xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <TranslationManager nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "import") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <ImportManager nav={nav} theme={theme} t={t} initialTab={pageRoute.tab} />
        </div>
      );
    }
    if (pageRoute.page === "radar") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <RadarView nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "doctor") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <DoctorView nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "play") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
          <StoryPlayer projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} />
        </div>
      );
    }
    if (pageRoute.page === "film") {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 md:px-12 lg:py-16 fade-in">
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
            sse={sse}
            active={isActive}
          />
        </div>
      );
    }
    if (pageRoute.page === "film-studio") {
      return (
        <Suspense fallback={<div className="p-6 text-sm">{tr("加载创作向导…", "Loading creation wizard…")}</div>}>
          <FilmWizard projectId={pageRoute.projectId} nav={nav} theme={theme} t={t} sse={sse} />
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
        <LiveStudio nav={nav} sse={sse} />
      );
    }
    return null;
  };

  const startupGate = deriveStartupGate({ ready, projectError });

  if (startupGate === "error") {
    return (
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
            onClick={() => refetchProject({ force: true })}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            重试 / Retry
          </button>
        </div>
      </div>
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
      <LanguageSelector
        onSelect={async (lang) => {
          await postApi("/project/language", { language: lang });
          setShowLanguageSelector(false);
          refetchProject();
        }}
      />
    );
  }

  return (
    <div className="h-screen bg-background text-foreground flex overflow-hidden font-sans">
      {/* Left Sidebar */}
      <Sidebar nav={nav} activePage={activePage} sse={sse} t={t} />

      {/* Center Content */}
      <div className="flex-1 flex flex-col min-w-0 bg-background/30">
        {/* Header Strip */}
        <header className="h-14 shrink-0 flex items-center justify-between px-8 border-b border-border/40">
          <div className="flex items-center gap-2">
            <button
              onClick={nav.toDashboard}
              className="inline-flex items-center gap-2 rounded-lg border border-border/50 bg-card/70 px-3.5 py-2 text-[17px] font-semibold text-foreground hover:bg-secondary/50 transition-colors"
            >
              <House size={18} />
              <span>{t("bread.home")}</span>
              <span className="text-muted-foreground/70">/</span>
              <span className="font-serif">砚舟小说工作台</span>
            </button>
          </div>

          <div className="flex items-center gap-3">
            <HeaderTaskChip />
            <FeedbackHeaderLink />
            <div className="flex gap-0.5 bg-muted/50 rounded-lg p-0.5">
              <button
                onClick={async () => {
                  await putApi("/project", { language: "zh" });
                }}
                className={`px-2.5 py-1 text-[16px] font-medium rounded-md ${currentLang === "zh" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
              >
                中
              </button>
              <button
                onClick={async () => {
                  await putApi("/project", { language: "en" });
                }}
                className={`px-2.5 py-1 text-[16px] font-medium rounded-md ${currentLang === "en" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
              >
                EN
              </button>
            </div>

            <button
              onClick={() => setTheme(isDark ? "light" : "dark")}
              className="text-muted-foreground hover:text-foreground transition-colors"
              aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
            >
              {isDark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          </div>
        </header>

        {/* Main Content Area：每个常驻页面拥有独立滚动容器，隐藏页面保留状态但不接收交互。 */}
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
                ref={(element) => {
                  pageScrollRefs.current.set(resident.key, element);
                }}
                onScroll={(event) => {
                  scrollPositionsRef.current.set(resident.key, (event.currentTarget as HTMLDivElement).scrollTop);
                }}
                className={`absolute inset-0 overflow-y-auto overflow-x-hidden ${isActive ? "page-enter" : "page-hidden"}`}
                style={{ zIndex: isActive ? 1 : 0 }}
              >
                {renderPage(currentResident, isActive)}
              </div>
            );
          })}
        </main>
      </div>
      <ToastHost />
    </div>
  );
}
