import { useState, useEffect, useCallback, useRef } from "react";
import type { Theme } from "../../hooks/use-theme";
import type { TFunction } from "../../hooks/use-i18n";
import type { SSEMessage } from "../../hooks/use-sse";
import { useChatStore } from "../../store/chat";
import { fetchJson, putApi } from "../../hooks/use-api";
import { notify } from "../../store/ui-feedback";
import { PanelRightClose, PanelRightOpen, ArrowLeft, Loader2, Pencil, Save, X } from "lucide-react";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { ProgressSection } from "../sidebar/ProgressSection";
import { FoundationSection } from "../sidebar/FoundationSection";
import { SummarySection } from "../sidebar/SummarySection";
import { ChaptersSection } from "../sidebar/ChaptersSection";
import { CharacterSection } from "../sidebar/CharacterSection";
import { FrontmatterCards } from "../sidebar/FrontmatterCards";
import { PendingHooksView } from "../sidebar/PendingHooksView";
import { MARKDOWN_GRID_COMPONENTS } from "../markdown-grid-table";
import {
  FOUNDATION_FILE_LABELS,
  frontmatterToCards,
  hasTableRows,
  presentCurrentState,
  relabelOkrJargon,
  roleFromPath,
  stripStructuralMarkers,
  type TruthFrontmatter,
} from "../../lib/truth-display";

export interface BookSidebarProps {
  readonly bookId: string;
  readonly theme: Theme;
  readonly t: TFunction;
  readonly sse: { messages: ReadonlyArray<SSEMessage>; connected: boolean };
  readonly active?: boolean;
}

const streamdownPlugins = { cjk };

// Friendly header label for an opened truth file: character files show the
// character's name, foundation files their friendly label, everything else its
// path as a last resort.
function artifactLabel(file: string): string {
  return roleFromPath(file)?.name ?? FOUNDATION_FILE_LABELS[file] ?? file;
}

// Read-mode body for an opened file. A few files need reader-friendly handling
// instead of raw markdown: pending_hooks.md (a wide tracking table) renders as
// cards, current_state.md hides its engineering seed note, and files with YAML
// frontmatter (story_frame.md) render structured cards above clean prose.
function renderTruthBody(
  file: string | null,
  content: string,
  frontmatter: TruthFrontmatter | null,
  body: string | null,
) {
  if (file === "pending_hooks.md") {
    return <PendingHooksView content={content} />;
  }
  if (file === "current_state.md") {
    const { isEmpty, body: stateBody } = presentCurrentState(content);
    return isEmpty ? (
      <p className="text-[14px] leading-6 text-muted-foreground/60 italic">
        还没有运行状态。开始写作后，每写完一章这里会自动记录最新的故事进展。
      </p>
    ) : (
      <Streamdown components={MARKDOWN_GRID_COMPONENTS} plugins={streamdownPlugins} mode="static">{stateBody}</Streamdown>
    );
  }
  if (file === "emotional_arcs.md" && !hasTableRows(content)) {
    return (
      <p className="text-[14px] leading-6 text-muted-foreground/60 italic">
        还没有情感弧线记录。开始写作后，这里会记录角色在各章的情绪变化。
      </p>
    );
  }
  return (
    <>
      <FrontmatterCards cards={frontmatterToCards(frontmatter)} />
      <Streamdown components={MARKDOWN_GRID_COMPONENTS} plugins={streamdownPlugins} mode="static">
        {relabelOkrJargon(stripStructuralMarkers(body ?? content))}
      </Streamdown>
    </>
  );
}

function ArtifactView({ bookId }: { readonly bookId: string }) {
  const artifactFile = useChatStore((s) => s.artifactFile);
  const artifactChapter = useChatStore((s) => s.artifactChapter);
  const closeArtifact = useChatStore((s) => s.closeArtifact);
  const [content, setContent] = useState<string | null>(null);
  const [frontmatter, setFrontmatter] = useState<TruthFrontmatter | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState("");
  const [saving, setSaving] = useState(false);

  const isChapter = artifactChapter !== null;
  const label = isChapter
    ? `第 ${artifactChapter} 章`
    : artifactFile ? artifactLabel(artifactFile) : "";

  useEffect(() => {
    setEditing(false);
    setLoading(true);
    setFrontmatter(null);
    setBody(null);
    const encodedBook = encodeURIComponent(bookId);
    if (isChapter) {
      fetchJson<{ content: string }>(`/books/${encodedBook}/chapters/${artifactChapter}`)
        .then((data) => setContent(data.content ?? ""))
        .catch(() => setContent(null))
        .finally(() => setLoading(false));
    } else if (artifactFile) {
      const encodedFile = artifactFile.split("/").map(encodeURIComponent).join("/");
      fetchJson<{ content: string | null; frontmatter?: TruthFrontmatter; body?: string }>(
        `/books/${encodedBook}/truth/${encodedFile}`,
      )
        .then((data) => {
          setContent(data.content ?? "");
          setFrontmatter(data.frontmatter ?? null);
          setBody(data.body ?? null);
        })
        .catch(() => setContent(null))
        .finally(() => setLoading(false));
    }
  }, [bookId, artifactFile, artifactChapter, isChapter]);

  const handleEdit = useCallback(() => {
    setEditContent(content ?? "");
    setEditing(true);
  }, [content]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const encodedBook = encodeURIComponent(bookId);
      if (isChapter) {
        await putApi(`/books/${encodedBook}/chapters/${artifactChapter}`, { content: editContent });
      } else if (artifactFile) {
        const encodedFile = artifactFile.split("/").map(encodeURIComponent).join("/");
        await putApi(`/books/${encodedBook}/truth/${encodedFile}`, { content: editContent });
      }
      setContent(editContent);
      setEditing(false);
      notify({ kind: "success", title: "已保存修改" });
    } catch (error) {
      notify({ kind: "error", title: "保存失败", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  }, [bookId, artifactFile, artifactChapter, isChapter, editContent]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--color-border-subtle)] shrink-0 bg-rail/50">
        <button
          type="button"
          aria-label="返回列表"
          onClick={closeArtifact}
          className="flex h-7 w-7 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ArrowLeft size={14} />
        </button>
        <span className="text-[15px] leading-6 font-medium truncate flex-1">{label}</span>
        {!loading && content !== null && !editing && (
          <button
            type="button"
            aria-label="修改当前文件内容"
            onClick={handleEdit}
            className="flex h-7 w-7 items-center justify-center rounded-[4px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <Pencil size={12} />
          </button>
        )}
        {editing && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="写入文件更改"
              onClick={handleSave}
              disabled={saving}
              className="flex h-7 w-7 items-center justify-center rounded-[4px] text-accent-foreground hover:bg-selected"
            >
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            </button>
            <button
              type="button"
              aria-label="取消修改"
              onClick={() => setEditing(false)}
              className="flex h-7 w-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 size={16} className="text-muted-foreground animate-spin" />
          </div>
        ) : content === null ? (
          <p className="text-[14px] leading-6 text-muted-foreground/50 italic px-4 py-3">文件不存在</p>
        ) : editing ? (
          <textarea
            value={editContent}
            onChange={(e) => setEditContent(e.target.value)}
            className="h-full min-h-[300px] w-full resize-none border-0 bg-transparent px-3 py-2.5 font-mono text-[13px] leading-6 text-foreground focus-visible:outline-offset-[-2px]"
          />
        ) : (
          <div className="px-4 py-3 text-[15px] leading-7">
            {renderTruthBody(isChapter ? null : artifactFile, content, frontmatter, body)}
          </div>
        )}
      </div>
    </div>
  );
}

function PanelView({ bookId, theme: _theme, t, sse, active = true }: BookSidebarProps) {
  const isZh = t("nav.connected") === "\u5DF2\u8FDE\u63A5";

  // Show writing indicator only during pipeline operations (write/audit/revise)
  const [activeOp, setActiveOp] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const latest = sse.messages;
    if (latest.length === 0) return;
    const last = latest[latest.length - 1];
    if (last.event === "write:start") setActiveOp("write");
    else if (last.event === "tool:start") {
      const data = last.data as { tool?: string; args?: { agent?: string } } | null;
      if (data?.tool === "sub_agent") {
        const agent = data.args?.agent;
        if (agent === "writer") setActiveOp("write");
        else if (agent === "auditor") setActiveOp("audit");
        else if (agent === "reviser") setActiveOp("revise");
      }
    } else if (last.event === "write:complete" || last.event === "tool:end") {
      setActiveOp(null);
    }
  }, [active, sse.messages]);

  const OP_LABELS: Record<string, string> = {
    write: isZh ? "正在写作中..." : "Writing...",
    audit: isZh ? "正在审计中..." : "Auditing...",
    revise: isZh ? "正在修订中..." : "Revising...",
  };

  return (
    <div className="flex flex-col gap-2 p-3">
      {activeOp && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-primary/5 border border-primary/10">
          <Loader2 size={12} className="text-primary animate-spin shrink-0" />
          <span className="text-[14px] leading-5 text-primary font-medium">
            {OP_LABELS[activeOp] ?? activeOp}
          </span>
        </div>
      )}
      <ProgressSection sse={sse} />
      <ChaptersSection bookId={bookId} isZh={isZh} />
      <CharacterSection bookId={bookId} />
      <FoundationSection bookId={bookId} />
      <SummarySection bookId={bookId} />
    </div>
  );
}

const SIDEBAR_RATIO = 0.24;
const SIDEBAR_MIN = 260;
const SIDEBAR_MAX = 560;
const BOOK_SIDEBAR_STORAGE_KEY = "yanzhou:ui:book-sidebar-open";

function defaultSidebarWidth(): number {
  return Math.min(340, Math.max(SIDEBAR_MIN, Math.round(window.innerWidth * SIDEBAR_RATIO)));
}

function initialDesktopSidebarOpen(): boolean {
  try {
    const saved = window.localStorage.getItem(BOOK_SIDEBAR_STORAGE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
  } catch {
    // Ignore storage errors.
  }
  // Keep chat spacious by default on standard laptops; auto-open only on wide monitors.
  return typeof window !== "undefined" ? window.innerWidth >= 1440 : false;
}

export function BookSidebar({ bookId, theme, t, sse, active = true }: BookSidebarProps) {
  const sidebarView = useChatStore((s) => s.sidebarView);
  const [width, setWidth] = useState(defaultSidebarWidth);
  const [desktopOpen, setDesktopOpen] = useState(initialDesktopSidebarOpen);
  const dragging = useRef(false);

  // Auto-open when the user explicitly opens a chapter or truth artifact in the sidebar.
  useEffect(() => {
    if (sidebarView === "artifact") setDesktopOpen(true);
  }, [sidebarView]);

  const toggleDesktopOpen = useCallback((next: boolean) => {
    setDesktopOpen(next);
    try {
      window.localStorage.setItem(BOOK_SIDEBAR_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      const delta = startX - ev.clientX;
      setWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startW + delta)));
    };
    const onUp = () => {
      dragging.current = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [width]);

  const onHandleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const delta = e.key === "ArrowLeft" ? 16 : -16;
    setWidth((prev) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, prev + delta)));
  }, []);

  if (!desktopOpen) {
    return (
      <div className="hidden shrink-0 flex-col items-center border-l border-[var(--color-border-subtle)] bg-rail/30 py-2 px-1 lg:flex">
        <button
          type="button"
          onClick={() => toggleDesktopOpen(true)}
          aria-label="展开书籍资料侧栏"
          title="展开书籍资料"
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <PanelRightOpen size={15} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="书籍信息侧栏"
      className="relative hidden shrink-0 flex-col overflow-y-auto border-l border-[var(--color-border-default)] bg-[var(--color-surface-raised)] lg:flex"
      style={{ width }}
    >
      {/* Resize handle */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整侧栏宽度"
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        title="拖拽或使用左右方向键调整侧栏宽度"
        onMouseDown={onMouseDown}
        onKeyDown={onHandleKeyDown}
        className="absolute left-0 top-0 z-10 h-full w-1.5 cursor-col-resize transition-colors hover:bg-[var(--color-action-primary)]/30 focus-visible:bg-[var(--color-action-primary)]/40"
      />
      {sidebarView === "artifact" ? (
        <ArtifactView bookId={bookId} />
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] px-3 py-1.5">
            <span className="text-xs font-medium text-muted-foreground">书籍资料</span>
            <button
              type="button"
              onClick={() => toggleDesktopOpen(false)}
              aria-label="收起书籍资料侧栏"
              title="收起资料栏，留出更多对话空间"
              className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <PanelRightClose size={14} aria-hidden="true" />
            </button>
          </div>
          <PanelView bookId={bookId} theme={theme} t={t} sse={sse} active={active} />
        </>
      )}
    </aside>
  );
}

export function BookSidebarToggle({ bookId, theme, t, sse, active = true }: BookSidebarProps) {
  const [open, setOpen] = useState(false);
  const sidebarView = useChatStore((s) => s.sidebarView);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        type="button"
        aria-label="打开书籍信息面板"
        aria-expanded={open}
        className="yz-btn yz-btn-outline fixed right-3 top-[72px] z-20 h-8 w-8 px-0 lg:hidden"
      >
        <PanelRightOpen size={14} />
      </button>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-0 bg-black/40" />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="书籍信息"
            className="absolute right-0 top-0 h-full w-[420px] max-w-[85vw] overflow-y-auto border-l border-[var(--color-border-default)] bg-[var(--color-surface-raised)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border-subtle)]">
              <span className="text-[15px] leading-6 font-medium text-muted-foreground">书籍信息</span>
              <button type="button" aria-label="收起书籍信息面板" onClick={() => setOpen(false)} className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground">
                <PanelRightClose size={14} />
              </button>
            </div>
            {sidebarView === "artifact" ? (
              <ArtifactView bookId={bookId} />
            ) : (
              <PanelView bookId={bookId} theme={theme} t={t} sse={sse} active={active} />
            )}
          </aside>
        </div>
      )}
    </>
  );
}
