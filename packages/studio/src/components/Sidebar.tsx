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
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  Settings,
  Terminal,
  Plus,
  MessageSquare,
  Gamepad2,
  ScrollText,
  BookPlus,
  BookCopy,
  Boxes,
  Feather,
  Wand2,
  FileInput,
  TrendingUp,
  Stethoscope,
  Gauge,
  Zap,
  FolderOpen,
  ChevronRight,
  Loader2,
  MoreHorizontal,
  Pencil,
  Trash2,
  GitBranch,
  Clapperboard,
  Rows3,
  Film,
  Languages,
  Activity,
} from "lucide-react";
import { InkosLogo } from "./InkosLogo";
import { FeedbackSidebarItem } from "./FeedbackLink";

// 历史记录里的会话混装多种类型（chat / short / play / book-create），用图标区分。
function SessionKindIcon({ kind, className }: { readonly kind?: string; readonly className?: string }) {
  const Icon =
    kind === "play" ? Gamepad2
    : kind === "short" ? ScrollText
    : kind === "script" ? Clapperboard
    : kind === "storyboard" ? Rows3
    : kind === "interactive-film" ? Film
    : kind === "book-create" ? BookPlus
    : MessageSquare;
  return <Icon size={13} className={className} />;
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

interface Nav {
  toDashboard: () => void;
  toCreation: () => void;
  toChat: () => void;
  toBook: (id: string) => void;
  toBookCreate: () => void;
  toServices: () => void;
  toProjectSettings: () => void;
  toDaemon: () => void;
  toLogs: (taskId?: string) => void;
  toDiagnostics?: () => void;
  toGenres: () => void;
  toStyle: () => void;
  toTranslation: () => void;
  toImport: (tab?: "chapters" | "canon" | "fanfic" | "spinoff" | "imitation") => void;
  toRadar: () => void;
  toDoctor: () => void;
  toFilmStudio: (id: string) => void;
}

function SidebarInner({ nav, activePage, t }: {
  nav: Nav;
  activePage: string;
  sse?: { messages: ReadonlyArray<SSEMessage> };
  t: TFunction;
}) {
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
  const [expandedBooks, setExpandedBooks] = useState<Set<string>>(new Set());
  const [projectChatExpanded, setProjectChatExpanded] = useState(true);
  const [myBooksExpanded, setMyBooksExpanded] = useState(true);
  const [filmsExpanded, setFilmsExpanded] = useState(true);

  const expandedBooksRef = useRef(expandedBooks);
  expandedBooksRef.current = expandedBooks;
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

  // 仅在 bookDataVersion（外部数据变更信号）变化时刷新已展开书/会话列表；
  // 展开/折叠本身不会重新触发该 effect（使用 ref 读取当前展开态）。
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
    // 副作用移出 state updater，且首次展开才拉取。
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

  const handleOpenBookCreate = () => {
    setInput("");
    nav.toBookCreate();
  };

  const launchProjectMode = (kind: "short" | "play" | "script" | "storyboard" | "interactive-film", playMode?: "guided" | "open") => {
    setProjectChatExpanded(true);
    const sessionId = createDraftSession(null, kind, playMode);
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

  return (
    <aside className="w-[228px] lg:w-[276px] shrink-0 border-r border-border bg-background/85 flex flex-col h-full overflow-hidden select-none">
      {/* Logo Area */}
      <div className="px-4 py-5 lg:px-6 lg:py-7 shrink-0">
        <button
          onClick={nav.toDashboard}
          className="group flex items-center gap-2.5 lg:gap-3 hover:opacity-80 transition-opacity duration-200"
        >
          <InkosLogo className="w-9 h-9 lg:w-11 lg:h-11 shrink-0 group-hover:scale-105 transition-transform" />
          <div className="flex flex-col text-left">
            <span className="font-serif text-[23px] lg:text-[27px] leading-none italic font-medium">砚舟</span>
            <span className="text-[11px] lg:text-[13px] tracking-[0.16em] text-muted-foreground font-bold mt-1">小说工作台</span>
          </div>
        </button>
      </div>

      {/* Main Navigation */}
      <div className="flex-1 overflow-y-auto px-3 lg:px-4 py-2 space-y-5 lg:space-y-6">
        {/* 创作现场：全局一级入口，常驻显示后台任务数 */}
        <div>
          <SidebarItem
            icon={<Activity size={17} />}
            label={tr("创作现场", "Creation Studio")}
            active={activePage === "creation"}
            onClick={nav.toCreation}
            {...(activeTaskCount > 0 ? { badge: `${activeTaskCount} 运行中`, badgeColor: "bg-primary/15 text-primary" } : {})}
          />
        </div>

        {/* Create Section — always visible, two columns with ample room so 4-char labels never ellipsis. */}
        <div>
          <div className="px-2.5 lg:px-3 mb-2">
            <span className="text-[13px] lg:text-[15px] leading-6 uppercase tracking-[0.08em] text-muted-foreground font-bold">
              {t("nav.createSection")}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <CreateItem icon={<BookPlus size={15} />} label={t("nav.createNovel")} active={activePage === "book-create"} onClick={handleOpenBookCreate} />
            <CreateItem icon={<ScrollText size={15} />} label={t("nav.createShort")} onClick={() => launchProjectMode("short")} />
            <CreateItem icon={<Clapperboard size={15} />} label={t("nav.createScript")} onClick={() => launchProjectMode("script")} />
            <CreateItem icon={<Rows3 size={15} />} label={t("nav.createStoryboard")} onClick={() => launchProjectMode("storyboard")} />
            <CreateItem icon={<Film size={15} />} label={t("nav.createInteractiveFilm")} onClick={() => launchProjectMode("interactive-film")} />
            <CreateItem icon={<Feather size={15} />} label={t("nav.createFanfic")} onClick={() => nav.toImport("fanfic")} />
            <CreateItem icon={<BookCopy size={15} />} label={t("nav.createSpinoff")} onClick={() => nav.toImport("spinoff")} />
            <CreateItem icon={<Wand2 size={15} />} label={t("nav.createImitation")} onClick={() => nav.toImport("imitation")} />
            <CreateItem icon={<FileInput size={15} />} label={t("nav.createContinuation")} onClick={() => nav.toImport("chapters")} />
            <CreateItem icon={<Languages size={15} />} label={t("nav.createTranslation")} active={activePage === "translation"} onClick={nav.toTranslation} />
            <CreateItem icon={<GitBranch size={15} />} label={t("nav.createBranching")} onClick={() => launchProjectMode("play", "guided")} />
            <CreateItem icon={<Gamepad2 size={15} />} label={t("nav.createFree")} onClick={() => launchProjectMode("play", "open")} />
          </div>
        </div>

        {/* My Bookshelf Section */}
        <div>
          <SectionHeader label={t("nav.myBooks")} expanded={myBooksExpanded} onToggle={() => setMyBooksExpanded((v) => !v)} />
          <Collapse open={myBooksExpanded}>
            <div className="space-y-0.5 pt-1">
              {books.map((book) => {
                const bookSessions = sessionsByBook[book.id] ?? [];
                const isActiveBook = activePage === `book:${book.id}`;
                const isExpanded = expandedBooks.has(book.id);
                return (
                  <div key={book.id}>
                    <div className="group/book flex items-center">
                      <button
                        type="button"
                        aria-label={isExpanded ? tr(`折叠 ${book.title}`, `Collapse ${book.title}`) : tr(`展开 ${book.title}`, `Expand ${book.title}`)}
                        onClick={() => toggleBook(book.id)}
                        className="flex h-8 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 hover:bg-secondary/30 hover:text-foreground transition-colors"
                      >
                        <ChevronRight
                          size={12}
                          className={`transition-transform ${isExpanded ? "rotate-90" : ""}`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => openBook(book.id)}
                        className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 rounded-md text-[14px] lg:text-[15px] leading-6 transition-colors ${
                          isActiveBook ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-secondary/30"
                        }`}
                      >
                        <FolderOpen size={14} className="shrink-0 text-muted-foreground/60" />
                        <span className="truncate flex-1 text-left">{book.title}</span>
                      </button>
                    </div>

                    <Collapse open={isExpanded}>
                      <div className="mt-0.5">
                        {bookSessions.map((session) => {
                          const isActiveSession = isActiveBook && activeSessionId === session.sessionId;
                          const label = getSessionLabel(session);
                          return (
                            <div
                              key={session.sessionId}
                              className={`group/session flex items-center rounded-md ${isActiveSession ? "bg-secondary/50" : "hover:bg-secondary/30"}`}
                            >
                              <button
                                type="button"
                                onClick={() => openSession(book.id, session.sessionId)}
                                className="flex min-w-0 flex-1 items-center gap-2 pl-8 lg:pl-9 pr-2 py-1.5 text-left text-[13px] lg:text-[14px] leading-5 transition-colors"
                              >
                                <span className={`truncate flex-1 ${isActiveSession ? "text-foreground" : "text-muted-foreground group-hover/session:text-foreground"}`}>
                                  {label}
                                </span>
                                {session.isStreaming ? (
                                  <Loader2 size={12} className="shrink-0 animate-spin text-primary" />
                                ) : (
                                  <span className="shrink-0 text-[11px] text-muted-foreground/50">
                                    {formatRelativeTime(session.sessionId)}
                                  </span>
                                )}
                              </button>

                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  aria-label={tr(`更多操作：${label}`, `More actions for ${label}`)}
                                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-0 group-hover/session:opacity-100 group-focus-within/session:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 text-muted-foreground hover:text-foreground transition-opacity"
                                >
                                  <MoreHorizontal size={14} />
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
                        })}
                        <button
                          type="button"
                          onClick={() => void handleCreateSession(book.id)}
                          className="w-full flex items-center gap-2 pl-8 lg:pl-9 pr-2 py-1.5 text-[13px] text-muted-foreground/60 hover:text-foreground transition-colors"
                        >
                          <Plus size={12} />
                          <span>{tr("新建会话", "New session")}</span>
                        </button>
                      </div>
                    </Collapse>
                  </div>
                );
              })}

              {books.length === 0 && (
                <div className="px-3 py-6 text-xs text-muted-foreground/60 italic text-center">
                  {t("dash.noBooks")}
                </div>
              )}
            </div>
          </Collapse>
        </div>

        {/* 互动影游 Section */}
        <div data-testid="film-projects-section">
          <SectionHeader label={t("nav.createInteractiveFilm")} expanded={filmsExpanded} onToggle={() => setFilmsExpanded((v) => !v)} />
          <Collapse open={filmsExpanded}>
            <div className="space-y-0.5 pt-1">
              {films.map((film) => (
                <button
                  key={film.projectId}
                  type="button"
                  data-testid={`film-project-${film.projectId}`}
                  onClick={() => nav.toFilmStudio(film.projectId)}
                  className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-left hover:bg-secondary/30 transition-colors"
                >
                  <Film size={14} className="shrink-0 text-muted-foreground" />
                  <span className="truncate text-[14px] lg:text-[15px] text-foreground">{film.title}</span>
                </button>
              ))}
              {films.length === 0 && (
                <div className="px-3 py-6 text-xs text-muted-foreground/60 italic text-center">
                  {tr("还没有互动影游项目", "No interactive film projects yet")}
                </div>
              )}
            </div>
          </Collapse>
        </div>

        {/* Sessions Section */}
        <div>
          <SectionHeader
            label={t("nav.history")}
            expanded={projectChatExpanded}
            onToggle={() => {
              const next = !projectChatExpanded;
              setProjectChatExpanded(next);
              if (next && sessionIdsByBook[projectChatKey] === undefined) {
                void loadSessionList(null);
              }
            }}
          />
          <div className="space-y-1">
            <div>
              <Collapse open={projectChatExpanded}>
                <div className="pt-1">
                  {projectChatSessions.map((session) => {
                    const isActiveSession = activePage === "chat" && activeSessionId === session.sessionId;
                    const label = getSessionLabel(session);
                    return (
                      <div
                        key={session.sessionId}
                        className={`group/session flex items-center rounded-md ${isActiveSession ? "bg-secondary/50" : "hover:bg-secondary/30"}`}
                      >
                        <button
                          type="button"
                          onClick={() => openProjectChatSession(session.sessionId)}
                          className="flex min-w-0 flex-1 items-center gap-2 pl-2 pr-2 py-1.5 text-left text-[13px] lg:text-[14px] leading-5 transition-colors"
                        >
                          <SessionKindIcon
                            kind={session.sessionKind}
                            className={`shrink-0 ${isActiveSession ? "text-foreground" : "text-muted-foreground/60 group-hover/session:text-foreground"}`}
                          />
                          <span className={`truncate flex-1 ${isActiveSession ? "text-foreground" : "text-muted-foreground group-hover/session:text-foreground"}`}>
                            {label}
                          </span>
                          {session.isStreaming ? (
                            <Loader2 size={12} className="shrink-0 animate-spin text-primary" />
                          ) : (
                            <span className="shrink-0 text-[11px] text-muted-foreground/50">
                              {formatRelativeTime(session.sessionId)}
                            </span>
                          )}
                        </button>

                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={tr(`更多操作：${label}`, `More actions for ${label}`)}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-0 group-hover/session:opacity-100 group-focus-within/session:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 text-muted-foreground hover:text-foreground transition-opacity"
                          >
                            <MoreHorizontal size={14} />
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
                  })}
                  <button
                    type="button"
                    onClick={handleCreateProjectChatSession}
                    className="w-full flex items-center gap-2 pl-2 pr-2 py-1.5 text-[13px] text-muted-foreground/60 hover:text-foreground transition-colors"
                  >
                    <Plus size={12} />
                    <span>{tr("新建会话", "New session")}</span>
                  </button>
                </div>
              </Collapse>
            </div>
          </div>
        </div>

        {/* System Section */}
        <div>
          <div className="px-3 mb-2">
            <span className="text-[11px] uppercase tracking-widest text-muted-foreground font-bold">
              {t("nav.system")}
            </span>
          </div>
          <div className="space-y-1">
            <SidebarItem
              label={t("create.genre")}
              icon={<Boxes size={16} />}
              active={activePage === "genres"}
              onClick={nav.toGenres}
            />
            <SidebarItem
              label={t("nav.config")}
              icon={<Settings size={16} />}
              active={activePage === "services"}
              onClick={nav.toServices}
            />
            <SidebarItem
              label={t("nav.projectSettings")}
              icon={<Settings size={16} />}
              active={activePage === "project-settings"}
              onClick={nav.toProjectSettings}
            />
            <SidebarItem
              label={t("nav.daemon")}
              icon={<Zap size={16} />}
              active={activePage === "daemon"}
              onClick={nav.toDaemon}
              badge={daemon?.running ? t("nav.running") : undefined}
              badgeColor={daemon?.running ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground"}
            />
            <SidebarItem
              label={t("nav.logs")}
              icon={<Terminal size={16} />}
              active={activePage === "logs"}
              onClick={() => nav.toLogs()}
            />
            {nav.toDiagnostics && (
              <SidebarItem
                label={tr("性能诊断", "Diagnostics")}
                icon={<Gauge size={16} />}
                active={activePage === "diagnostics"}
                onClick={nav.toDiagnostics}
              />
            )}
          </div>
        </div>

        {/* Tools Section */}
        <div>
          <div className="px-3 mb-2">
            <span className="text-[11px] uppercase tracking-widest text-muted-foreground font-bold">
              {t("nav.tools")}
            </span>
          </div>
          <div className="space-y-1">
            <SidebarItem
              label={t("nav.translation")}
              icon={<Languages size={16} />}
              active={activePage === "translation"}
              onClick={nav.toTranslation}
            />
            <SidebarItem
              label={t("nav.style")}
              icon={<Wand2 size={16} />}
              active={activePage === "style"}
              onClick={nav.toStyle}
            />
            <SidebarItem
              label={t("nav.import")}
              icon={<FileInput size={16} />}
              active={activePage === "import"}
              onClick={() => nav.toImport()}
            />
            <SidebarItem
              label={t("nav.radar")}
              icon={<TrendingUp size={16} />}
              active={activePage === "radar"}
              onClick={nav.toRadar}
            />
            <SidebarItem
              label={t("nav.doctor")}
              icon={<Stethoscope size={16} />}
              active={activePage === "doctor"}
              onClick={nav.toDoctor}
            />
          </div>
        </div>

        {/* Help & Support Section */}
        <div>
          <div className="px-3 mb-2">
            <span className="text-[11px] uppercase tracking-widest text-muted-foreground font-bold">
              {t("nav.support")}
            </span>
          </div>
          <div className="space-y-1">
            <FeedbackSidebarItem />
          </div>
        </div>
      </div>

      {/* Footer / Status Area — only show when agent is online */}
      {daemon?.running && (
        <div className="p-3 lg:p-4 border-t border-border bg-secondary/40 shrink-0">
          <div className="flex items-center gap-3 px-3 py-2 rounded-lg bg-card border border-border shadow-sm">
            <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-[11px] font-semibold text-foreground/80 uppercase tracking-wider">
              {t("nav.agentOnline")}
            </span>
          </div>
        </div>
      )}

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open && !renamingRef.current) {
            setRenameTarget(null);
            setRenameValue("");
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="sm:max-w-[360px] p-4 gap-3"
        >
          <DialogHeader className="space-y-0 gap-0">
            <DialogTitle className="font-sans text-sm font-medium">{tr("重命名会话", "Rename Session")}</DialogTitle>
          </DialogHeader>
          <input
            id="session-rename-input"
            autoFocus
            value={renameValue}
            disabled={renaming}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleRenameConfirm();
              }
            }}
            placeholder={tr("输入新标题", "Enter a new title")}
            className="w-full rounded-md border border-border/60 bg-background px-3 py-1.5 text-sm outline-none focus:border-border disabled:opacity-50"
          />
          <DialogFooter className="gap-1 sm:gap-1">
            <button
              type="button"
              disabled={renaming}
              onClick={() => {
                setRenameTarget(null);
                setRenameValue("");
              }}
              className="px-3 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="button"
              onClick={() => void handleRenameConfirm()}
              disabled={!renameValue.trim() || renaming}
              className="px-3 py-1 text-xs font-medium rounded-md bg-foreground text-background hover:opacity-90 transition-opacity disabled:opacity-30"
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

function Collapse({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
      <div className="overflow-hidden">{children}</div>
    </div>
  );
}

function SectionHeader({ label, expanded, onToggle }: {
  label: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="group flex w-full items-center gap-1.5 px-2.5 lg:px-3 py-1.5 text-left"
    >
      <span className="flex-1 text-[13px] lg:text-[15px] leading-6 uppercase tracking-[0.08em] text-muted-foreground font-bold group-hover:text-foreground transition-colors">
        {label}
      </span>
      <ChevronRight
        size={15}
        className={`text-muted-foreground/50 transition-transform duration-200 ${expanded ? "rotate-90" : ""}`}
      />
    </button>
  );
}

function CreateItem({ icon, label, active, onClick }: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={`flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-2 text-left text-[12px] lg:text-[13.5px] leading-5 transition-colors ${
        active
          ? "border border-border bg-secondary text-foreground font-medium shadow-sm"
          : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
      }`}
    >
      <span className={`shrink-0 ${active ? "text-primary" : ""}`}>{icon}</span>
      <span className="whitespace-nowrap truncate">{label}</span>
    </button>
  );
}

function SidebarItem({ label, icon, active, onClick, badge, badgeColor }: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
  badge?: string;
  badgeColor?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full group flex items-center gap-2.5 lg:gap-3 px-2.5 lg:px-3 py-2 rounded-lg text-[13px] lg:text-sm transition-colors duration-150 ${
        active
          ? "bg-secondary text-foreground font-medium shadow-sm border border-border"
          : "text-foreground font-medium hover:text-foreground hover:bg-secondary/50"
      }`}
    >
      <span className={`shrink-0 transition-colors ${active ? "text-primary" : "text-muted-foreground group-hover:text-foreground"}`}>
        {icon}
      </span>
      <span className="flex-1 min-w-0 truncate text-left">{label}</span>
      {badge && (
        <span className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-tight whitespace-nowrap ${badgeColor}`}>
          {badge}
        </span>
      )}
    </button>
  );
}
