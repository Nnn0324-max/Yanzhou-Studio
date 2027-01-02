import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useSSESubscription, type SSEMessage } from "../hooks/use-sse";
import { applyBookCollectionEvent, shouldRefetchBookCollections, shouldRefetchDaemonStatus } from "../hooks/use-book-activity";
import type { TFunction } from "../hooks/use-i18n";
import { tr } from "../lib/app-language";
import { setProjectChatSessionId } from "../pages/chat-page-state";
import { useChatStore } from "../store/chat";
import { useTaskCenterStore } from "../store/task-center";
import { notify } from "../store/ui-feedback";
import { ConfirmDialog } from "./ConfirmDialog";
import { FEEDBACK_MAILTO } from "./FeedbackLink";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  CREATION_MODES,
  creationModeLabel,
  openNewBookCreate,
  runCreationMode,
  type WorkbenchNav,
} from "../constants/workbench-nav";
import { cn } from "../lib/utils";
import {
  Settings,
  Terminal,
  Plus,
  MessageSquare,
  Gamepad2,
  ScrollText,
  BookPlus,
  FileInput,
  TrendingUp,
  Stethoscope,
  Gauge,
  Zap,
  BookOpen,
  ChevronRight,
  ChevronDown,
  Loader2,
  MoreHorizontal,
  Pencil,
  Trash2,
  Clapperboard,
  Rows3,
  Film,
  Languages,
  Activity,
  Library,
  Boxes,
  Mail,
  List,
  PenTool,
  FileText,
} from "lucide-react";

const SESSION_KIND_ICONS: Record<string, typeof MessageSquare> = {
  play: Gamepad2,
  short: ScrollText,
  script: Clapperboard,
  storyboard: Rows3,
  "interactive-film": Film,
  "book-create": BookPlus,
};

function SessionKindIcon({ kind, className }: { readonly kind?: string; readonly className?: string }) {
  const Icon = (kind && SESSION_KIND_ICONS[kind]) || MessageSquare;
  return <Icon size={13} className={className} aria-hidden="true" />;
}

interface BookSummary {
  readonly id: string;
  readonly title: string;
  readonly genre: string;
  readonly status: string;
  readonly chaptersWritten: number;
  readonly language?: string;
  readonly fanficMode?: string;
}

interface SidebarProps {
  readonly nav: WorkbenchNav;
  readonly activePage: string;
  readonly collapsed?: boolean;
  readonly t: TFunction;
}

const EXPANDED_BOOKS_STORAGE_KEY = "yanzhou:ui:expanded-books";

const ROW_BASE = "flex w-full min-w-0 h-9 items-center gap-2 rounded-md px-2.5 text-[13.5px] leading-5 text-left select-none transition-colors";
const ROW_IDLE = "text-[var(--color-text-secondary)] hover:bg-secondary hover:text-foreground";
const ROW_ACTIVE = "bg-selected text-accent-foreground font-medium hover:bg-selected hover:text-accent-foreground";

function navRowClass(active: boolean, extra?: string) {
  return cn(ROW_BASE, active ? ROW_ACTIVE : ROW_IDLE, extra);
}

function SidebarInner({ nav, activePage, collapsed = false, t }: SidebarProps) {
  const { data, refetch: refetchBooks, mutate: mutateBooks } = useApi<{ books: ReadonlyArray<BookSummary> }>("/books");
  const { data: filmsData, refetch: refetchFilms } = useApi<{ films: ReadonlyArray<{ projectId: string; title: string }> }>("/interactive-films");
  const { data: daemon, refetch: refetchDaemon } = useApi<{ running: boolean }>("/daemon");
  const sessions = useChatStore((s) => s.sessions);
  const sessionIdsByBook = useChatStore((s) => s.sessionIdsByBook);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const bookDataVersion = useChatStore((s) => s.bookDataVersion);
  const loadSessionList = useChatStore((s) => s.loadSessionList);
  const loadSessionDetail = useChatStore((s) => s.loadSessionDetail);
  const activateSession = useChatStore((s) => s.activateSession);
  const createDraftSession = useChatStore((s) => s.createDraftSession);
  const renameSession = useChatStore((s) => s.renameSession);
  const deleteSession = useChatStore((s) => s.deleteSession);
  const setInput = useChatStore((s) => s.setInput);
  const [renameTarget, setRenameTarget] = useState<{ sessionId: string; currentTitle: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ sessionId: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [expandedBooks, setExpandedBooks] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem(EXPANDED_BOOKS_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((item): item is string => typeof item === "string"));
      }
      return new Set();
    } catch {
      return new Set();
    }
  });
  const [projectChatExpanded, setProjectChatExpanded] = useState(true);
  const [myBooksExpanded, setMyBooksExpanded] = useState(true);
  const [filmsExpanded, setFilmsExpanded] = useState(true);

  const expandedBooksRef = useRef(expandedBooks);
  expandedBooksRef.current = expandedBooks;
  useEffect(() => {
    try {
      window.localStorage.setItem(EXPANDED_BOOKS_STORAGE_KEY, JSON.stringify([...expandedBooks]));
    } catch {
      // Ignore storage failures.
    }
  }, [expandedBooks]);
  const projectChatExpandedRef = useRef(projectChatExpanded);
  projectChatExpandedRef.current = projectChatExpanded;
  const renamingRef = useRef(false);
  const deletingRef = useRef(false);

  const books = data?.books ?? [];
  const films = filmsData?.films ?? [];
  const projectChatKey = "__null__";
  const projectChatSessions = useMemo(
    () =>
      (sessionIdsByBook[projectChatKey] ?? [])
        .map((sessionId) => sessions[sessionId])
        .filter((session): session is NonNullable<(typeof sessions)[string]> => {
          if (!session) return false;
          return Boolean(session.title)
            || session.messages.length > 0
            || session.isDraft
            || session.sessionId === activeSessionId;
        }),
    [activeSessionId, sessionIdsByBook, sessions],
  );

  const handleLifecycleEvent = useCallback((recent: SSEMessage) => {
    if (shouldRefetchBookCollections(recent)) {
      let appliedIncrementally = false;
      mutateBooks((current) => {
        const updatedBooks = applyBookCollectionEvent(current?.books ?? [], recent);
        if (!updatedBooks) return current;
        appliedIncrementally = true;
        return { books: updatedBooks };
      });
      if (!appliedIncrementally) {
        void refetchBooks({ force: true, background: true });
      }
    }
    if (shouldRefetchDaemonStatus(recent)) {
      void refetchDaemon({ force: true, background: true });
    }
  }, [mutateBooks, refetchBooks, refetchDaemon]);

  useSSESubscription(handleLifecycleEvent, { lifecycleOnly: true });

  const activeTaskCount = useTaskCenterStore(
    (s) => s.tasks.filter((task) => task.execution.status === "running" || task.execution.status === "processing").length,
  );

  useEffect(() => {
    for (const bookId of expandedBooksRef.current) {
      void loadSessionList(bookId);
    }
    if (projectChatExpandedRef.current) {
      void loadSessionList(null);
    }
  }, [bookDataVersion, loadSessionList]);

  useEffect(() => {
    void refetchFilms({ force: true, background: true });
  }, [bookDataVersion, refetchFilms]);

  useEffect(() => {
    if (activePage === "chat") {
      setProjectChatExpanded(true);
      void loadSessionList(null);
    }
  }, [activePage, loadSessionList]);

  const toggleBook = (bookId: string) => {
    const isCurrentlyExpanded = expandedBooksRef.current.has(bookId);
    setExpandedBooks((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
    if (!isCurrentlyExpanded && sessionIdsByBook[bookId] === undefined) {
      void loadSessionList(bookId);
    }
  };

  const openBook = (bookId: string) => {
    setInput("");
    setExpandedBooks((prev) => {
      const next = new Set(prev);
      next.add(bookId);
      return next;
    });
    if (sessionIdsByBook[bookId] === undefined) {
      void loadSessionList(bookId);
    }
    nav.toBook(bookId);
  };

  const sessionsByBook = useMemo(
    () =>
      Object.fromEntries(
        books.map((book) => [
          book.id,
          (sessionIdsByBook[book.id] ?? [])
            .map((sessionId) => sessions[sessionId])
            .filter(Boolean),
        ]),
      ) as Record<string, Array<(typeof sessions)[string]>>,
    [books, sessionIdsByBook, sessions],
  );

  const openSession = (bookId: string, sessionId: string) => {
    setInput("");
    activateSession(sessionId);
    nav.toBook(bookId);
    void loadSessionDetail(sessionId);
  };

  const handleCreateSession = (bookId: string) => {
    setExpandedBooks((prev) => new Set(prev).add(bookId));
    setInput("");
    createDraftSession(bookId, "book");
    nav.toBook(bookId);
  };

  const openProjectChatSession = (sessionId: string) => {
    setInput("");
    activateSession(sessionId);
    setProjectChatSessionId(sessionId);
    nav.toChat();
    void loadSessionDetail(sessionId);
  };

  const handleCreateProjectChatSession = () => {
    setProjectChatExpanded(true);
    const sessionId = createDraftSession(null, "chat");
    setProjectChatSessionId(sessionId);
    setInput("");
    nav.toChat();
  };

  const handleRenameConfirm = async () => {
    if (!renameTarget || renamingRef.current) return;
    const nextTitle = renameValue.trim();
    if (!nextTitle) return;
    renamingRef.current = true;
    setRenaming(true);
    try {
      await renameSession(renameTarget.sessionId, nextTitle);
      setRenameTarget(null);
      setRenameValue("");
    } catch (error) {
      notify({
        kind: "error",
        title: tr("重命名会话失败", "Failed to rename session"),
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      renamingRef.current = false;
      setRenaming(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await deleteSession(deleteTarget.sessionId);
      setDeleteTarget(null);
    } catch (error) {
      notify({
        kind: "error",
        title: tr("删除会话失败", "Failed to delete session"),
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  const onChatModeStarted = useCallback(() => {
    setProjectChatExpanded(true);
  }, []);

  const dialogs = (
    <>
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open && !renamingRef.current) {
            setRenameTarget(null);
            setRenameValue("");
          }
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-[380px]">
          <DialogHeader>
            <DialogTitle>{tr("重命名会话", "Rename Session")}</DialogTitle>
          </DialogHeader>
          <label htmlFor="session-rename-input" className="sr-only">{tr("输入新标题", "Enter a new title")}</label>
          <input
            id="session-rename-input"
            autoFocus
            value={renameValue}
            disabled={renaming}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void handleRenameConfirm();
              }
            }}
            placeholder={tr("输入新标题", "Enter a new title")}
            className="yz-input"
          />
          <DialogFooter>
            <button
              type="button"
              disabled={renaming}
              onClick={() => {
                setRenameTarget(null);
                setRenameValue("");
              }}
              className="yz-btn yz-btn-outline"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="button"
              onClick={() => void handleRenameConfirm()}
              disabled={!renameValue.trim() || renaming}
              className="yz-btn yz-btn-primary"
            >
              {renaming ? tr("保存中…", "Saving…") : tr("保存", "Save")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={tr("删除会话", "Delete Session")}
        message={tr(
          `确认删除“${deleteTarget?.title ?? ""}”吗？该操作只删除这条会话，不影响书籍内容。`,
          `Delete "${deleteTarget?.title ?? ""}"? This only removes the session; the book content is not affected.`,
        )}
        confirmLabel={deleting ? tr("删除中…", "Deleting…") : tr("删除", "Delete")}
        cancelLabel={tr("取消", "Cancel")}
        variant="danger"
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => {
          if (!deletingRef.current) setDeleteTarget(null);
        }}
      />
    </>
  );

  const renderSessionRow = (session: (typeof projectChatSessions)[number], mode: "book" | "project", bookId?: string) => {
    const isActiveSession = mode === "project"
      ? activePage === "chat" && activeSessionId === session.sessionId
      : activePage === `book:${bookId}` && activeSessionId === session.sessionId;
    const label = getSessionLabel(session);
    return (
      <div
        key={session.sessionId}
        className={cn(
          "group/session relative flex min-w-0 items-center rounded-md",
          mode === "book" && "before:pointer-events-none before:absolute before:-left-2.5 before:top-1/2 before:h-px before:w-2 before:bg-[var(--color-border-default)]",
          isActiveSession ? "bg-selected" : "hover:bg-secondary/70",
        )}
      >
        <button
          type="button"
          onClick={() => (mode === "project" ? openProjectChatSession(session.sessionId) : openSession(bookId!, session.sessionId))}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 pl-2 pr-1 text-left text-xs leading-5 transition-colors",
            isActiveSession ? "text-accent-foreground font-medium" : "text-[var(--color-text-secondary)] hover:text-foreground",
          )}
          title={label}
        >
          {mode === "project" ? (
            <SessionKindIcon kind={session.sessionKind} className="shrink-0 text-muted-foreground" />
          ) : (
            <MessageSquare size={11} className={cn("shrink-0", isActiveSession ? "text-ink-accent" : "text-muted-foreground/70")} aria-hidden="true" />
          )}
          <span className="truncate flex-1 min-w-0">{label}</span>
          {session.isStreaming ? (
            <Loader2 size={12} className="shrink-0 animate-spin text-ink-accent" aria-label={tr("生成中", "Streaming")} />
          ) : (
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/80">{formatRelativeTime(session.sessionId)}</span>
          )}
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={tr(`更多操作：${label}`, `More actions for ${label}`)}
            className="mr-0.5 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-secondary hover:text-foreground focus-visible:opacity-100 group-hover/session:opacity-100 group-focus-within/session:opacity-100 data-[popup-open]:opacity-100"
          >
            <MoreHorizontal size={13} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" className="w-36">
            <DropdownMenuItem
              onClick={() => {
                setRenameTarget({ sessionId: session.sessionId, currentTitle: label });
                setRenameValue(session.title ?? "");
              }}
            >
              <Pencil size={14} />
              <span>{tr("改名", "Rename")}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setDeleteTarget({ sessionId: session.sessionId, title: label })}
            >
              <Trash2 size={14} />
              <span>{tr("删除", "Delete")}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  const toolboxMenuContent = (
    <DropdownMenuContent side={collapsed ? "right" : "top"} align="start" className="w-64 max-h-[min(70vh,520px)]">
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <BookPlus size={14} />
          <span>{tr("更多创作方式", "More creation modes")}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-48">
          {CREATION_MODES.map((item) => {
            const Icon = item.icon;
            return (
              <DropdownMenuItem key={item.id} onClick={() => runCreationMode(item.id, nav, onChatModeStarted)}>
                <Icon />
                <span>{creationModeLabel(item)}</span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuSubContent>
      </DropdownMenuSub>

      <DropdownMenuGroup>
        <DropdownMenuLabel>{tr("导入与文本", "Import & Text")}</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => nav.toImport()}>{tr("导入作品", "Import works")}</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><FileInput size={14} /><span>{tr("按类型导入", "Import by type")}</span></DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-40">
            <DropdownMenuItem onClick={() => nav.toImport("chapters")}>{tr("续写创作", "Continuation")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => nav.toImport("canon")}>{tr("母本设定导入", "Canon import")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => nav.toImport("fanfic")}>{tr("同人创作", "Fanfiction")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => nav.toImport("spinoff")}>{tr("番外创作", "Spinoff")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => nav.toImport("imitation")}>{tr("仿写创作", "Imitation")}</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onClick={() => nav.toTranslation()}>
          <Languages size={14} />
          <span>{t("nav.translation")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => nav.toGenres()}>
          <Boxes size={14} />
          <span>{t("create.genre")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => nav.toStyle()}>
          <PenTool size={14} />
          <span>{t("nav.style")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => nav.toRadar()}>
          <TrendingUp size={14} />
          <span>{t("nav.radar")}</span>
        </DropdownMenuItem>
      </DropdownMenuGroup>

      <DropdownMenuSeparator />

      <DropdownMenuGroup>
        <DropdownMenuLabel>{tr("运行与维护", "Runtime & Maintenance")}</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => nav.toDaemon()}>
          <Zap size={14} />
          <span className="flex-1">{t("nav.daemon")}</span>
          <span className={cn("text-xs tabular-nums", daemon?.running ? "text-[var(--color-status-success-text)]" : "text-muted-foreground")}>
            {daemon?.running ? t("nav.running") : tr("已停止", "Stopped")}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => nav.toLogs()}>
          <Terminal size={14} />
          <span>{t("nav.logs")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => nav.toDiagnostics()}>
          <Gauge size={14} />
          <span>{tr("性能诊断", "Diagnostics")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => nav.toDoctor()}>
          <Stethoscope size={14} />
          <span>{t("nav.doctor")}</span>
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  );

  if (collapsed) {
    const iconBtn = (active: boolean) =>
      cn(
        "flex size-10 items-center justify-center rounded-md transition-colors",
        active ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
      );
    return (
      <aside
        aria-label={tr("主导航", "Primary navigation")}
        className="flex h-full w-[64px] shrink-0 flex-col items-center border-r border-[var(--color-border-subtle)] bg-rail py-2 select-none"
      >
        <nav aria-label={tr("主要功能", "Main functions")} className="flex flex-col items-center gap-1">
          <button type="button" onClick={nav.toDashboard} className={iconBtn(activePage === "dashboard")} aria-label={tr("作品库", "Library")} title={tr("作品库", "Library")} aria-current={activePage === "dashboard" ? "page" : undefined} data-action="nav-library">
            <Library size={17} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => nav.toCreation()} className={iconBtn(activePage === "creation")} aria-label={activeTaskCount > 0 ? tr(`创作现场（${activeTaskCount} 个任务运行中）`, `Creation Studio (${activeTaskCount} running)`) : tr("创作现场", "Creation Studio")} title={tr("创作现场", "Creation Studio")} aria-current={activePage === "creation" ? "page" : undefined} data-action="nav-creation">
            <Activity size={17} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => nav.toChat()} className={iconBtn(activePage === "chat")} aria-label={tr("对话记录", "Chat")} title={t("nav.history")} aria-current={activePage === "chat" ? "page" : undefined} data-action="nav-chat">
            <MessageSquare size={17} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => openNewBookCreate(nav)} className={iconBtn(activePage === "book-create")} aria-label={tr("新建作品", "New book")} title={tr("新建作品", "New book")} data-action="nav-new-book">
            <BookPlus size={17} aria-hidden="true" />
          </button>
          <button type="button" onClick={nav.toServices} className={iconBtn(activePage === "services")} aria-label={t("nav.config")} title={t("nav.config")} aria-current={activePage === "services" ? "page" : undefined} data-action="nav-models">
            <Settings size={17} aria-hidden="true" />
          </button>
        </nav>

        <div className="mt-auto flex flex-col items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              className={iconBtn(false)}
              aria-label={tr("工具箱", "Toolbox")}
              title={tr("工具箱", "Toolbox")}
              data-action="open-toolbox"
            >
              <Boxes size={17} aria-hidden="true" />
            </DropdownMenuTrigger>
            {toolboxMenuContent}
          </DropdownMenu>
          <button type="button" onClick={nav.toProjectSettings} className={iconBtn(activePage === "project-settings")} aria-label={t("nav.projectSettings")} title={t("nav.projectSettings")} aria-current={activePage === "project-settings" ? "page" : undefined} data-action="nav-settings">
            <Settings size={17} aria-hidden="true" />
          </button>
          <button type="button" onClick={nav.toDoctor} className={iconBtn(activePage === "doctor")} aria-label={t("nav.doctor")} title={t("nav.doctor")}>
            <Stethoscope size={17} aria-hidden="true" />
          </button>
          <a href={FEEDBACK_MAILTO} className={iconBtn(false)} aria-label={tr("问题反馈", "Feedback")} title={tr("问题反馈", "Feedback")}>
            <Mail size={16} aria-hidden="true" />
            <span className="sr-only">{tr("问题反馈", "Feedback")}</span>
          </a>
        </div>
        {dialogs}
      </aside>
    );
  }

  return (
    <aside
      className="flex h-full w-[248px] shrink-0 flex-col border-r border-[var(--color-border-subtle)] bg-rail overflow-hidden select-none"
    >
      {/* Primary task navigation (always visible above the fold) */}
      <nav aria-label={tr("主导航", "Primary navigation")} className="shrink-0 space-y-0.5 px-2 pt-2 pb-2 border-b border-[var(--color-border-subtle)]">
        <button
          type="button"
          onClick={nav.toDashboard}
          className={navRowClass(activePage === "dashboard")}
          aria-current={activePage === "dashboard" ? "page" : undefined}
          data-action="nav-library"
        >
          <Library size={15} className="shrink-0" aria-hidden="true" />
          <span className="flex-1 truncate">{tr("作品库", "Library")}</span>
        </button>

        <button
          type="button"
          onClick={() => nav.toCreation()}
          className={navRowClass(activePage === "creation")}
          aria-current={activePage === "creation" ? "page" : undefined}
          data-action="nav-creation"
        >
          <Activity size={15} className="shrink-0" aria-hidden="true" />
          <span className="flex-1 truncate">{tr("创作现场", "Creation Studio")}</span>
          {activeTaskCount > 0 && (
            <span className="shrink-0 rounded-[4px] bg-selected px-1.5 text-xs font-medium tabular-nums text-ink-accent" aria-label={tr(`${activeTaskCount} 个任务运行中`, `${activeTaskCount} running`)}>
              {activeTaskCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => nav.toChat()}
          className={navRowClass(activePage === "chat")}
          aria-current={activePage === "chat" ? "page" : undefined}
          data-action="nav-chat"
        >
          <MessageSquare size={15} className="shrink-0" aria-hidden="true" />
          <span className="flex-1 truncate">{tr("对话记录", "Chat")}</span>
        </button>

        <div className="flex items-center gap-1 pt-0.5">
          <button
            type="button"
            onClick={() => openNewBookCreate(nav)}
            className="yz-btn yz-btn-primary h-8 flex-1 min-w-0 justify-start px-2.5"
            data-action="nav-new-book"
          >
            <Plus size={15} aria-hidden="true" />
            <span className="truncate">{tr("新建作品", "New Book")}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger
              className="yz-btn yz-btn-outline h-8 w-8 shrink-0 px-0"
              aria-label={tr("更多创作方式", "More creation modes")}
              title={tr("更多创作方式", "More creation modes")}
              data-action="open-create-menu"
            >
              <ChevronDown size={14} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="bottom" align="start" className="w-52">
              {CREATION_MODES.map((item) => {
                const Icon = item.icon;
                return (
                  <DropdownMenuItem key={item.id} onClick={() => runCreationMode(item.id, nav, onChatModeStarted)}>
                    <Icon />
                    <span>{creationModeLabel(item)}</span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <button
          type="button"
          onClick={nav.toServices}
          className={cn(navRowClass(activePage === "services"), "mt-1")}
          aria-current={activePage === "services" ? "page" : undefined}
          data-action="nav-models"
        >
          <Settings size={15} className="shrink-0" aria-hidden="true" />
          <span className="flex-1 truncate">{t("nav.config")}</span>
        </button>
      </nav>

      {/* Middle scrollable project tree */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 py-2.5 space-y-3">
        {/* Books */}
        <section aria-label={tr("我的作品", "My Books")}>
          <div className="flex items-center gap-1 px-1 py-0.5">
            <button
              type="button"
              onClick={() => setMyBooksExpanded((v) => !v)}
              aria-expanded={myBooksExpanded}
              className="flex flex-1 min-w-0 items-center gap-1 rounded py-0.5 text-left text-[11px] font-semibold tracking-wide text-muted-foreground hover:text-foreground transition-colors"
            >
              <ChevronRight size={12} className={cn("shrink-0 transition-transform duration-100", myBooksExpanded && "rotate-90")} aria-hidden="true" />
              <span className="truncate">{tr("我的作品", "My Books")}</span>
              {books.length > 0 && (
                <span className="ml-0.5 rounded bg-secondary px-1 text-[10px] font-normal tabular-nums text-muted-foreground">{books.length}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => openNewBookCreate(nav)}
              aria-label={tr("新建长篇作品", "New novel")}
              title={tr("新建长篇作品", "New novel")}
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>

          {myBooksExpanded && (
            <div className="mt-1 space-y-1">
              {books.map((book) => {
                const bookSessions = sessionsByBook[book.id] ?? [];
                const isActiveBookChat = activePage === `book:${book.id}`;
                const isActiveBookChapters = activePage === `book-settings:${book.id}` || activePage.startsWith(`chapter:${book.id}:`);
                const isActiveBookTruth = activePage === `truth:${book.id}`;
                const isInBookSubtree = isActiveBookChat || isActiveBookChapters || isActiveBookTruth || activePage === `analytics:${book.id}`;
                const isExpanded = expandedBooks.has(book.id);
                return (
                  <div key={book.id} className="min-w-0">
                    <div
                      className={cn(
                        "group/book flex min-w-0 items-center rounded-md pr-1 transition-colors",
                        isInBookSubtree ? "bg-selected/75" : "hover:bg-secondary/70",
                      )}
                    >
                      <button
                        type="button"
                        aria-label={isExpanded ? tr(`折叠 ${book.title}`, `Collapse ${book.title}`) : tr(`展开 ${book.title}`, `Expand ${book.title}`)}
                        aria-expanded={isExpanded}
                        onClick={() => toggleBook(book.id)}
                        className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <ChevronRight size={12} className={cn("transition-transform duration-100", isExpanded && "rotate-90")} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openBook(book.id)}
                        title={book.title}
                        className={cn(
                          "flex min-w-0 flex-1 items-center gap-1.5 rounded py-1.5 pr-1 text-left text-[13px] leading-5 transition-colors",
                          isInBookSubtree ? "text-accent-foreground font-semibold" : "text-foreground font-medium",
                        )}
                      >
                        <BookOpen size={13} className={cn("shrink-0", isInBookSubtree ? "text-ink-accent" : "text-muted-foreground")} aria-hidden="true" />
                        <span className="truncate flex-1 min-w-0">{book.title}</span>
                        {book.chaptersWritten > 0 && (
                          <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground group-hover/book:hidden">
                            {tr(`${book.chaptersWritten}章`, `${book.chaptersWritten}ch`)}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleCreateSession(book.id);
                        }}
                        aria-label={tr(`为《${book.title}》新建会话`, `New session for ${book.title}`)}
                        title={tr("新建本书对话", "New book session")}
                        className="hidden size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground group-hover/book:flex focus-visible:flex"
                      >
                        <Plus size={12} aria-hidden="true" />
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="mt-1 ml-[11px] space-y-1 border-l border-[var(--color-border-default)] pl-2.5 pb-0.5">
                        {/* Book structural sub-links */}
                        <div className="relative flex items-center gap-1 before:pointer-events-none before:absolute before:-left-2.5 before:top-1/2 before:h-px before:w-2 before:bg-[var(--color-border-default)]">
                          <button
                            type="button"
                            onClick={() => nav.toBookSettings(book.id)}
                            className={cn(
                              "flex min-w-0 flex-1 items-center gap-1 rounded px-2 py-1 text-left text-[11px] transition-colors",
                              isActiveBookChapters
                                ? "bg-selected font-medium text-accent-foreground"
                                : "bg-secondary/50 text-muted-foreground hover:bg-secondary hover:text-foreground",
                            )}
                          >
                            <List size={11} className="shrink-0" aria-hidden="true" />
                            <span className="truncate">{tr("章节目录", "Chapters")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => nav.toTruth(book.id)}
                            className={cn(
                              "flex shrink-0 items-center gap-1 rounded px-2 py-1 text-left text-[11px] transition-colors",
                              isActiveBookTruth
                                ? "bg-selected font-medium text-accent-foreground"
                                : "bg-secondary/50 text-muted-foreground hover:bg-secondary hover:text-foreground",
                            )}
                          >
                            <FileText size={11} className="shrink-0" aria-hidden="true" />
                            <span>{tr("设定", "Lore")}</span>
                          </button>
                        </div>

                        {/* Book chat sessions */}
                        {bookSessions.length > 0 && (
                          <div className="space-y-0.5">
                            {bookSessions.map((session) => renderSessionRow(session, "book", book.id))}
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleCreateSession(book.id)}
                          className="relative flex w-full min-w-0 items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-muted-foreground/85 hover:bg-secondary hover:text-foreground transition-colors before:pointer-events-none before:absolute before:-left-2.5 before:top-1/2 before:h-px before:w-2 before:bg-[var(--color-border-default)]"
                        >
                          <Plus size={11} aria-hidden="true" />
                          <span>{tr("新建本书会话", "New session")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              {books.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("dash.noBooks")}</p>
              )}
            </div>
          )}
        </section>

        {/* Interactive films — kept expanded by default so film-projects-section and film-project-* are visible immediately */}
        <section data-testid="film-projects-section" aria-label={t("nav.createInteractiveFilm")} className="border-t border-[var(--color-border-subtle)] pt-2.5">
          <div className="flex items-center gap-1 px-1 py-0.5">
            <button
              type="button"
              onClick={() => setFilmsExpanded((v) => !v)}
              aria-expanded={filmsExpanded}
              className="flex flex-1 min-w-0 items-center gap-1 rounded py-0.5 text-left text-[11px] font-semibold tracking-wide text-muted-foreground hover:text-foreground transition-colors"
            >
              <ChevronRight size={12} className={cn("shrink-0 transition-transform duration-100", filmsExpanded && "rotate-90")} aria-hidden="true" />
              <span className="truncate">{t("nav.createInteractiveFilm")}</span>
              {films.length > 0 && (
                <span className="ml-0.5 rounded bg-secondary px-1 text-[10px] font-normal tabular-nums text-muted-foreground">{films.length}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => runCreationMode("interactive-film", nav, onChatModeStarted)}
              aria-label={tr("新建互动影游", "New interactive film")}
              title={tr("新建互动影游", "New interactive film")}
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>
          {filmsExpanded && (
            <div className="mt-1 space-y-0.5">
              {films.map((film) => {
                const isActiveFilm = activePage === `film-studio:${film.projectId}` || activePage === `film:${film.projectId}` || activePage === `flow:${film.projectId}`;
                return (
                  <button
                    key={film.projectId}
                    type="button"
                    data-testid={`film-project-${film.projectId}`}
                    onClick={() => nav.toFilmStudio(film.projectId)}
                    title={film.title}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors",
                      isActiveFilm ? "bg-selected font-medium text-accent-foreground" : "text-foreground/90 hover:bg-secondary hover:text-foreground",
                    )}
                  >
                    <Film size={13} className={cn("shrink-0", isActiveFilm ? "text-ink-accent" : "text-muted-foreground")} aria-hidden="true" />
                    <span className="truncate">{film.title}</span>
                  </button>
                );
              })}
              {films.length === 0 && (
                <p className="px-2 py-1 text-xs text-muted-foreground">{tr("还没有互动影游项目", "No interactive film projects yet")}</p>
              )}
            </div>
          )}
        </section>

        {/* Independent project chat sessions (separated clearly from per-book sessions) */}
        <section aria-label={t("nav.history")} className="border-t border-[var(--color-border-subtle)] pt-2.5">
          <div className="flex items-center gap-1 px-1 py-0.5">
            <button
              type="button"
              onClick={() => setProjectChatExpanded((v) => !v)}
              aria-expanded={projectChatExpanded}
              className="flex flex-1 min-w-0 items-center gap-1 rounded py-0.5 text-left text-[11px] font-semibold tracking-wide text-muted-foreground hover:text-foreground transition-colors"
            >
              <ChevronRight size={12} className={cn("shrink-0 transition-transform duration-100", projectChatExpanded && "rotate-90")} aria-hidden="true" />
              <span className="truncate">{tr("自由对话", "General chats")}</span>
              {projectChatSessions.length > 0 && (
                <span className="ml-0.5 rounded bg-secondary px-1 text-[10px] font-normal tabular-nums text-muted-foreground">{projectChatSessions.length}</span>
              )}
            </button>
            <button
              type="button"
              onClick={handleCreateProjectChatSession}
              aria-label={tr("新建会话", "New session")}
              title={tr("新建会话", "New session")}
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>
          {projectChatExpanded && (
            <div className="mt-1 space-y-0.5">
              {projectChatSessions.map((session) => renderSessionRow(session, "project"))}
              {projectChatSessions.length === 0 && (
                <button
                  type="button"
                  onClick={handleCreateProjectChatSession}
                  className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{tr("新建会话", "New session")}</span>
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Bottom pinned utilities: never pushed below the fold */}
      <div className="shrink-0 space-y-0.5 border-t border-[var(--color-border-subtle)] p-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            className={navRowClass(false)}
            aria-label={tr("工具箱", "Toolbox")}
            data-action="open-toolbox"
          >
            <Boxes size={15} className="shrink-0" aria-hidden="true" />
            <span className="flex-1 truncate text-left">{tr("工具箱", "Toolbox")}</span>
            <ChevronRight size={13} className="shrink-0 text-muted-foreground -rotate-90" aria-hidden="true" />
          </DropdownMenuTrigger>
          {toolboxMenuContent}
        </DropdownMenu>

        <button
          type="button"
          onClick={nav.toProjectSettings}
          className={navRowClass(activePage === "project-settings")}
          aria-current={activePage === "project-settings" ? "page" : undefined}
          data-action="nav-settings"
        >
          <Settings size={15} className="shrink-0" aria-hidden="true" />
          <span className="flex-1 truncate">{t("nav.projectSettings")}</span>
        </button>

        <div className="flex items-center gap-1 pt-0.5">
          <button
            type="button"
            onClick={nav.toDoctor}
            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
          >
            <Stethoscope size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t("nav.doctor")}</span>
          </button>
          <a
            href={FEEDBACK_MAILTO}
            aria-label={tr("问题反馈", "Feedback")}
            title={tr("问题反馈", "Feedback")}
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors"
          >
            <Mail size={14} aria-hidden="true" />
            <span className="sr-only">{tr("问题反馈", "Feedback")}</span>
          </a>
        </div>
      </div>

      {dialogs}
    </aside>
  );
}

export const Sidebar = memo(SidebarInner);

function getSessionLabel(session: { sessionId: string; title: string | null; messages: ReadonlyArray<{ role: string; content: string }> }): string {
  if (session.title) return session.title;
  const firstUserMsg = session.messages.find((m) => m.role === "user")?.content?.trim();
  if (firstUserMsg) {
    const oneLine = firstUserMsg.replace(/\s+/g, " ");
    return oneLine.length > 20 ? `${oneLine.slice(0, 20)}…` : oneLine;
  }
  return tr("新会话", "New session");
}

function formatRelativeTime(sessionId: string): string {
  const rawTs = Number(sessionId.split("-")[0]);
  if (!Number.isFinite(rawTs)) return "";
  const diff = Date.now() - rawTs;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return tr("刚刚", "just now");
  if (minutes < 60) return tr(`${minutes} 分钟`, `${minutes}m`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr(`${hours} 小时`, `${hours}h`);
  const days = Math.floor(hours / 24);
  if (days < 30) return tr(`${days} 天`, `${days}d`);
  const months = Math.floor(days / 30);
  return tr(`${months} 个月`, `${months}mo`);
}
