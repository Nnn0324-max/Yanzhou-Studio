import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deriveInvalidationPaths,
  fetchJson,
  invalidateApiPaths,
  postApi,
  useApi,
} from "../hooks/use-api";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { ChapterWorkspacePanel } from "../components/ChapterWorkspacePanel";
import { notify } from "../store/ui-feedback";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  Hash,
  List,
  Pencil,
  RotateCcw,
  Save,
  Type,
  XCircle,
} from "lucide-react";

interface ChapterData {
  readonly chapterNumber: number;
  readonly filename: string;
  readonly content: string;
  readonly sha256?: string;
}

interface DraftPayload {
  readonly content: string | null;
  readonly baseSha256?: string | null;
  readonly savedAt?: number | null;
}

interface Nav {
  toBook: (id: string) => void;
  toDashboard: () => void;
}

const DRAFT_DEBOUNCE_MS = 600;
const MAX_KEEPALIVE_BYTES = 60 * 1024;

async function computeSha256Hex(text: string): Promise<string | undefined> {
  try {
    if (!globalThis.crypto?.subtle) return undefined;
    const encoded = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return undefined;
  }
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function buildCompactDiffLines(baseText: string, draftText: string): ReadonlyArray<{ kind: "same" | "del" | "add"; text: string }> {
  const a = baseText.split("\n");
  const b = draftText.split("\n");
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const out: Array<{ kind: "same" | "del" | "add"; text: string }> = [];
  if (prefix > 0) out.push({ kind: "same", text: a[prefix - 1]! });
  for (const line of a.slice(prefix, a.length - suffix).slice(0, 40)) out.push({ kind: "del", text: line });
  for (const line of b.slice(prefix, b.length - suffix).slice(0, 40)) out.push({ kind: "add", text: line });
  if (suffix > 0) out.push({ kind: "same", text: a[a.length - suffix]! });
  return out;
}

export function ChapterReader({ bookId, chapterNumber, nav, theme: _theme, t }: {
  bookId: string;
  chapterNumber: number;
  nav: Nav;
  theme: Theme;
  t: TFunction;
}) {
  const encodedBookId = encodeURIComponent(bookId);
  const chapterApiPath = `/books/${encodedBookId}/chapters/${chapterNumber}`;
  const { data, loading, error, refetch } = useApi<ChapterData>(chapterApiPath);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const [draftConflict, setDraftConflict] = useState<{ latestContent: string; draftContent: string; draftBaseSha?: string } | null>(null);
  const [showConflictDiff, setShowConflictDiff] = useState(false);
  const [saveConflict, setSaveConflict] = useState<string | null>(null);

  const desktop = typeof document !== "undefined" && document.documentElement.dataset.desktop === "true";
  const draftUrl = `/desktop/drafts/${encodedBookId}/${chapterNumber}`;
  const [draftStatus, setDraftStatus] = useState("");

  // 草稿保存采用“按序队列 + 操作类型去重 + 修订号”：
  // - 编辑态期间冻结 originalContentRef，防止后台 refetch 悄悄覆盖基准导致误删草稿；
  // - 记录 lastQueuedOpRef（区分 PUT 与 DELETE），确保保存期间继续输入后再撤销回保存内容时一定会发 DELETE；
  // - 携带 baseSha256 / expectedHash 识别外部变更冲突，绝不悄悄覆盖。
  const draftQueueRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<number | null>(null);
  const editContentRef = useRef("");
  const originalContentRef = useRef("");
  const baseHashRef = useRef<string | undefined>(undefined);
  const lastQueuedOpRef = useRef<{ content: string; op: "PUT" | "DELETE" } | null>(null);
  const revisionRef = useRef(0);
  const editingRef = useRef(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const editSessionRef = useRef(0);

  useEffect(() => {
    // 编辑中冻结基准原文与基准哈希，避免后台刷新破坏草稿对比和冲突检测。
    if (editingRef.current) return;
    originalContentRef.current = data?.content ?? "";
    baseHashRef.current = data?.sha256;
  }, [data?.content, data?.sha256]);

  const setDraftStatusSafe = useCallback((message: string) => {
    if (mountedRef.current) setDraftStatus(message);
  }, []);

  const enqueueDraftOp = useCallback((content: string): Promise<void> => {
    if (!desktop) return Promise.resolve();
    const original = originalContentRef.current;
    const op: "PUT" | "DELETE" = content === original ? "DELETE" : "PUT";
    if (
      lastQueuedOpRef.current
      && lastQueuedOpRef.current.op === op
      && lastQueuedOpRef.current.content === content
    ) {
      return draftQueueRef.current;
    }
    lastQueuedOpRef.current = { content, op };
    const session = editSessionRef.current;
    const baseSha256 = baseHashRef.current;
    draftQueueRef.current = draftQueueRef.current.catch(() => undefined).then(async () => {
      try {
        if (op === "DELETE") {
          await fetchJson(draftUrl, { method: "DELETE" });
          if (mountedRef.current && editSessionRef.current === session && editingRef.current) {
            setDraftStatusSafe(content === editContentRef.current ? "已恢复为原文，草稿已清除" : "草稿已自动保存");
          }
        } else {
          await fetchJson(draftUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              content,
              ...(baseSha256 ? { baseSha256 } : {}),
              savedAt: Date.now(),
            }),
          });
          if (mountedRef.current && editSessionRef.current === session && editingRef.current) {
            setDraftStatusSafe("草稿已自动保存");
          }
        }
      } catch {
        if (lastQueuedOpRef.current?.content === content && lastQueuedOpRef.current?.op === op) {
          lastQueuedOpRef.current = null;
        }
        if (mountedRef.current) setDraftStatusSafe("草稿保存失败，请稍后重试或手动保存章节");
      }
    });
    return draftQueueRef.current;
  }, [desktop, draftUrl, setDraftStatusSafe]);

  const scheduleDraftSave = () => {
    if (!desktop) return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void enqueueDraftOp(editContentRef.current);
    }, DRAFT_DEBOUNCE_MS);
  };

  // 卸载与 pagehide：立即冲刷最后一次输入，同时保护 keepalive 64KiB 上限。
  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => {
      if (!desktop || !editingRef.current) return;
      const latest = editContentRef.current;
      if (latest === originalContentRef.current) {
        void fetch(`/api/v1${draftUrl}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
        return;
      }
      const payload = JSON.stringify({
        content: latest,
        ...(baseHashRef.current ? { baseSha256: baseHashRef.current } : {}),
        savedAt: Date.now(),
      });
      if (utf8ByteLength(payload) > MAX_KEEPALIVE_BYTES) {
        setDraftStatusSafe("正文超过 60KB，关闭前自动兜底可能无法完整发送，请手动保存章节");
        return;
      }
      void fetch(`/api/v1${draftUrl}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", onPageHide);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (editingRef.current && desktop) {
        void enqueueDraftOp(editContentRef.current);
      }
    };
  }, [draftUrl, desktop, enqueueDraftOp, setDraftStatusSafe]);

  const handleStartEdit = async () => {
    if (!data) return;
    editSessionRef.current += 1;
    const session = editSessionRef.current;
    const latestContent = data.content;
    const latestHash = data.sha256 ?? (await computeSha256Hex(latestContent));
    if (session !== editSessionRef.current) return;

    originalContentRef.current = latestContent;
    baseHashRef.current = latestHash;
    setSaveConflict(null);
    setDraftConflict(null);
    setShowConflictDiff(false);

    let restored: DraftPayload | null = null;
    if (desktop) {
      restored = await fetchJson<DraftPayload>(draftUrl).catch(() => null);
      if (session !== editSessionRef.current) return;
    }

    const restoredText = restored?.content ?? null;
    const hasConflict = Boolean(
      restoredText !== null
      && restored?.baseSha256
      && latestHash
      && restored.baseSha256 !== latestHash
      && restoredText !== latestContent,
    );

    const nextContent = restoredText ?? latestContent;
    editContentRef.current = nextContent;
    lastQueuedOpRef.current = restoredText !== null ? { content: restoredText, op: "PUT" } : null;
    revisionRef.current = 0;
    editingRef.current = true;
    setEditContent(nextContent);
    if (hasConflict && restoredText !== null) {
      setDraftConflict({
        latestContent,
        draftContent: restoredText,
        draftBaseSha: restored?.baseSha256 ?? undefined,
      });
      setDraftStatusSafe("已恢复上次编辑草稿（检测到原文已变更）");
    } else {
      setDraftStatusSafe(restoredText != null ? "已恢复上次编辑草稿" : "");
    }
    setEditing(true);
  };

  const handleCancelEdit = async () => {
    if (savingRef.current) return;
    editSessionRef.current += 1;
    editingRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setEditing(false);
    setEditContent("");
    setDraftConflict(null);
    setShowConflictDiff(false);
    setSaveConflict(null);
    editContentRef.current = "";
    if (desktop) {
      await draftQueueRef.current;
      lastQueuedOpRef.current = null;
      await fetchJson(draftUrl, { method: "DELETE" }).catch(() => undefined);
    }
    setDraftStatusSafe("");
  };

  const handleSave = async (forceOverwrite = false) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveConflict(null);
    const contentToSave = editContentRef.current;
    const revisionAtSave = revisionRef.current;
    const session = editSessionRef.current;
    try {
      if (desktop) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        await enqueueDraftOp(contentToSave);
      } else {
        await draftQueueRef.current;
      }

      const bodyPayload: Record<string, unknown> = { content: contentToSave };
      if (!forceOverwrite && baseHashRef.current) {
        bodyPayload.expectedHash = baseHashRef.current;
      }

      const res = await fetch(`/api/v1${chapterApiPath}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      if (!res.ok) {
        let errorMessage = `${res.status} ${res.statusText}`.trim();
        let errorCode = "";
        try {
          const json = await res.json() as { error?: string | { code?: string; message?: string }; code?: string };
          if (typeof json.error === "string") errorMessage = json.error;
          else if (json.error && typeof json.error === "object") {
            errorMessage = json.error.message ?? errorMessage;
            errorCode = json.error.code ?? "";
          }
          if (!errorCode && typeof json.code === "string") errorCode = json.code;
        } catch {
          // ignore
        }
        if (res.status === 409 && (errorCode === "CHAPTER_CONFLICT" || /conflict|冲突|修改/i.test(errorMessage))) {
          setSaveConflict(errorMessage);
          setDraftStatusSafe("保存冲突：原文已被外部修改，你的编辑内容仍保留在草稿中");
          notify({ kind: "error", title: "章节存在版本冲突", detail: "请先查看最新内容后再决定是否覆盖保存。" });
          return;
        }
        throw new Error(errorMessage);
      }

      const savedPayload = await res.json().catch(() => ({})) as { sha256?: string };
      invalidateApiPaths(deriveInvalidationPaths(chapterApiPath));

      if (session !== editSessionRef.current) return;
      originalContentRef.current = contentToSave;
      baseHashRef.current = savedPayload.sha256 ?? (await computeSha256Hex(contentToSave));
      setDraftConflict(null);
      setShowConflictDiff(false);

      const hasNewerInput = revisionRef.current !== revisionAtSave;
      const latestAfterSave = editContentRef.current;
      if (!hasNewerInput || latestAfterSave === contentToSave) {
        editingRef.current = false;
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (desktop) {
          await draftQueueRef.current;
          lastQueuedOpRef.current = { content: contentToSave, op: "DELETE" };
          await fetchJson(draftUrl, { method: "DELETE" }).catch(() => undefined);
        }
        setEditing(false);
        setEditContent("");
        editContentRef.current = "";
        setDraftStatusSafe("");
        notify({ kind: "success", title: `第 ${chapterNumber} 章已保存`, detail: "章节已写入作品文件。" });
      } else {
        // 保存期间用户输入了新内容且未撤回：保持编辑态并排队保存新草稿。
        void enqueueDraftOp(latestAfterSave);
        setDraftStatusSafe("已保存到作品；保存期间的新输入已保留为草稿");
        notify({ kind: "success", title: "已保存，保存期间的新输入已保留", detail: "草稿会自动继续保存，可再次点击保存写入最新内容。" });
      }
      await refetch({ force: true });
      setWorkspaceRevision((revision) => revision + 1);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Save failed";
      if (desktop) {
        const latest = editContentRef.current;
        lastQueuedOpRef.current = null;
        void enqueueDraftOp(latest);
        setDraftStatusSafe("正式保存失败，最新内容仍保留在草稿中");
      }
      notify({ kind: "error", title: "章节保存失败", detail: message });
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleLoadLatestOverDraft = async () => {
    const latest = draftConflict?.latestContent ?? data?.content ?? "";
    originalContentRef.current = latest;
    baseHashRef.current = data?.sha256 ?? (await computeSha256Hex(latest));
    editContentRef.current = latest;
    revisionRef.current += 1;
    setEditContent(latest);
    setDraftConflict(null);
    setShowConflictDiff(false);
    setSaveConflict(null);
    if (desktop) {
      lastQueuedOpRef.current = null;
      await enqueueDraftOp(latest);
    }
    setDraftStatusSafe("已加载最新原文，草稿已清除");
  };

  // CR-06: 仅移除标题所在行索引，避免误删与标题同名的正文行。
  const parsed = useMemo(() => {
    const raw = data?.content ?? "";
    const lines = raw.split("\n");
    const titleIndex = lines.findIndex((line) => line.startsWith("# "));
    const title = titleIndex >= 0
      ? lines[titleIndex]!.replace(/^#\s*/, "")
      : `Chapter ${chapterNumber}`;
    const body = (titleIndex >= 0 ? lines.filter((_, idx) => idx !== titleIndex) : lines)
      .join("\n")
      .trim();
    const paragraphs = body.split(/\n\n+/).filter(Boolean);
    return { title, body, paragraphs };
  }, [data?.content, chapterNumber]);

  const conflictDiffLines = useMemo(
    () => (draftConflict && showConflictDiff ? buildCompactDiffLines(draftConflict.latestContent, draftConflict.draftContent) : []),
    [draftConflict, showConflictDiff],
  );

  const handleApprove = async () => {
    try {
      await postApi(`${chapterApiPath}/approve`);
      notify({ kind: "success", title: `第 ${chapterNumber} 章已通过审核` });
      nav.toBook(bookId);
    } catch (e) {
      notify({ kind: "error", title: "审核通过失败", detail: e instanceof Error ? e.message : "Approve failed" });
    }
  };

  const handleReject = async () => {
    try {
      await postApi(`${chapterApiPath}/reject`);
      notify({ kind: "success", title: `第 ${chapterNumber} 章已退回` });
      nav.toBook(bookId);
    } catch (e) {
      notify({ kind: "error", title: "退回章节失败", detail: e instanceof Error ? e.message : "Reject failed" });
    }
  };

  const onChapterChanged = useCallback(() => {
    void refetch({ force: true });
  }, [refetch]);

  if (loading && !data) return (
    <div className="flex flex-col items-center justify-center py-32 space-y-4">
      <div className="w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
      <span className="text-sm text-muted-foreground">{t("reader.openingManuscript")}</span>
    </div>
  );

  if (error) return <div className="text-destructive p-8 bg-destructive/5 rounded-xl border border-destructive/20">Error: {error}</div>;
  if (!data) return null;

  const displayedCharCount = editing ? editContent.length : parsed.body.length;

  return (
    <div className="w-full space-y-10 fade-in">
      {/* Navigation & Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
        <nav className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
          <button
            onClick={nav.toDashboard}
            className="hover:text-primary transition-colors flex items-center gap-1"
          >
            {t("bread.books")}
          </button>
          <span className="text-border">/</span>
          <button
            onClick={() => nav.toBook(bookId)}
            className="hover:text-primary transition-colors truncate max-w-[120px]"
          >
            {bookId}
          </button>
          <span className="text-border">/</span>
          <span className="text-foreground flex items-center gap-1">
            <Hash size={12} />
            {chapterNumber}
          </span>
        </nav>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => nav.toBook(bookId)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary text-muted-foreground rounded-xl hover:text-foreground hover:bg-secondary/80 transition-all border border-border/50"
          >
            <List size={14} />
            {t("reader.backToList")}
          </button>

          {/* Edit / Preview toggle */}
          {editing ? (
            <>
              <button
                onClick={() => void handleSave(false)}
                disabled={saving}
                data-testid="chapter-save"
                className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-primary text-primary-foreground rounded-xl hover:scale-105 active:scale-95 transition-all shadow-sm disabled:opacity-50"
              >
                {saving ? <div className="w-3.5 h-3.5 border-2 border-primary-foreground/20 border-t-primary-foreground rounded-full animate-spin" /> : <Save size={14} />}
                {saving ? t("book.saving") : t("book.save")}
              </button>
              <button
                onClick={() => void handleCancelEdit()}
                disabled={saving}
                className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary text-muted-foreground rounded-xl hover:text-foreground transition-all border border-border/50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Eye size={14} />
                {t("reader.preview")}
              </button>
            </>
          ) : (
            <button
              onClick={() => void handleStartEdit()}
              className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary text-muted-foreground rounded-xl hover:text-primary hover:bg-primary/10 transition-all border border-border/50"
            >
              <Pencil size={14} />
              {t("reader.edit")}
            </button>
          )}

          <button
            onClick={() => void handleApprove()}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-emerald-500/10 text-emerald-600 rounded-xl hover:bg-emerald-500 hover:text-white transition-all border border-emerald-500/20 shadow-sm"
          >
            <CheckCircle2 size={14} />
            {t("reader.approve")}
          </button>
          <button
            onClick={() => void handleReject()}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-destructive/10 text-destructive rounded-xl hover:bg-destructive hover:text-white transition-all border border-destructive/20 shadow-sm"
          >
            <XCircle size={14} />
            {t("reader.reject")}
          </button>
        </div>
      </div>

      <ChapterWorkspacePanel
        key={`${chapterNumber}-${workspaceRevision}`}
        bookId={bookId}
        chapterNumber={chapterNumber}
        t={t}
        onChapterChanged={onChapterChanged}
        onChapterDeleted={() => nav.toBook(bookId)}
      />

      {/* Manuscript Sheet */}
      <div className="paper-sheet rounded-2xl p-8 md:p-16 lg:p-24 shadow-2xl shadow-primary/5 min-h-[80vh] relative overflow-hidden">
        <div className="absolute top-0 left-8 w-px h-full bg-primary/5 hidden md:block" />
        <div className="absolute top-0 right-8 w-px h-full bg-primary/5 hidden md:block" />

        <header className="mb-16 text-center">
          <div className="flex items-center justify-center gap-2 text-muted-foreground/30 mb-8 select-none">
            <div className="h-px w-12 bg-border/40" />
            <BookOpen size={20} />
            <div className="h-px w-12 bg-border/40" />
          </div>
          <h1 className="text-4xl md:text-5xl font-serif font-medium italic text-foreground tracking-tight leading-tight">
            {parsed.title}
          </h1>
          <div className="mt-8 flex items-center justify-center gap-4 text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground/60">
            <span>{t("reader.manuscriptPage")}</span>
            <span className="text-border">·</span>
            <span>{chapterNumber.toString().padStart(2, "0")}</span>
          </div>
        </header>

        {/* Draft / save conflict banner */}
        {editing && (draftConflict || saveConflict) && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-300 space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  {saveConflict ? "保存冲突：章节内容已被外部修改" : "草稿冲突：本地草稿基于较旧的章节版本"}
                </div>
                <p className="mt-0.5 leading-5 opacity-90">
                  {saveConflict ?? "为避免误覆盖最新正文，请选择保留草稿继续编辑、加载最新版本，或查看差异。"}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-6">
              {draftConflict && (
                <>
                  <button
                    type="button"
                    onClick={() => setDraftConflict(null)}
                    className="rounded-lg border border-amber-500/40 bg-background/80 px-2.5 py-1 font-medium hover:bg-background"
                  >
                    保留草稿继续编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLoadLatestOverDraft()}
                    className="rounded-lg border border-amber-500/40 bg-background/80 px-2.5 py-1 font-medium hover:bg-background"
                  >
                    加载最新版本
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowConflictDiff((v) => !v)}
                    className="rounded-lg border border-amber-500/40 bg-background/80 px-2.5 py-1 font-medium hover:bg-background"
                  >
                    {showConflictDiff ? "隐藏差异" : "查看差异"}
                  </button>
                </>
              )}
              {saveConflict && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleSave(true)}
                    className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium text-destructive hover:bg-destructive/20"
                  >
                    仍要覆盖保存
                  </button>
                  <button
                    type="button"
                    onClick={() => { setSaveConflict(null); void refetch({ force: true }); }}
                    className="rounded-lg border border-amber-500/40 bg-background/80 px-2.5 py-1 font-medium hover:bg-background"
                  >
                    刷新最新章节
                  </button>
                </>
              )}
            </div>
            {showConflictDiff && conflictDiffLines.length > 0 && (
              <pre className="mt-2 max-h-56 overflow-auto rounded-lg border border-border/50 bg-background p-2.5 font-mono text-[11px] leading-5">
                {conflictDiffLines.map((line, idx) => (
                  <div
                    key={idx}
                    className={
                      line.kind === "del"
                        ? "bg-destructive/10 text-destructive"
                        : line.kind === "add"
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : "text-muted-foreground"
                    }
                  >
                    {line.kind === "del" ? "- " : line.kind === "add" ? "+ " : "  "}
                    {line.text}
                  </div>
                ))}
              </pre>
            )}
          </div>
        )}

        {desktop && editing && (draftStatus || saving) && (
          <div role="status" className={`pb-2 text-xs ${draftStatus.includes("失败") || draftStatus.includes("超过") ? "text-destructive" : "text-muted-foreground"}`}>
            {saving ? "正在保存章节…（仍可继续输入，保存期间的新输入不会丢失）" : draftStatus}
          </div>
        )}
        {editing ? (
          <textarea
            value={editContent}
            onChange={(e) => {
              const value = e.target.value;
              editContentRef.current = value;
              revisionRef.current += 1;
              setEditContent(value);
              scheduleDraftSave();
            }}
            className="w-full min-h-[60vh] bg-transparent font-serif text-lg leading-[1.8] text-foreground/90 focus:outline-none resize-none border border-border/30 rounded-lg p-6 focus:border-primary/40 focus:ring-2 focus:ring-primary/10 transition-all"
            autoFocus
            spellCheck={false}
          />
        ) : (
          <article className="prose prose-zinc dark:prose-invert max-w-none">
            {parsed.paragraphs.map((para, i) => (
              <p key={i} className="font-serif text-lg md:text-xl leading-[1.8] text-foreground/90 mb-8 first-letter:text-2xl first-letter:font-bold first-letter:text-primary/40">
                {para}
              </p>
            ))}
          </article>
        )}

        <footer className="mt-24 pt-12 border-t border-border/20 flex flex-col items-center gap-6 text-center">
          <div className="flex items-center gap-4 text-xs font-medium text-muted-foreground">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/50">
              <Type size={14} className="text-primary/60" />
              <span>{displayedCharCount.toLocaleString()} {t("reader.characters")}</span>
            </div>
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/50">
              <Clock size={14} className="text-primary/60" />
              <span>{Math.ceil(displayedCharCount / 500)} {t("reader.minRead")}</span>
            </div>
          </div>
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground/40 font-bold">{t("reader.endOfChapter")}</p>
        </footer>
      </div>

      {/* Footer Navigation */}
      <div className="flex justify-between items-center py-8">
        {chapterNumber > 1 ? (
          <button
            onClick={() => nav.toBook(bookId)}
            className="flex items-center gap-2 text-sm font-bold text-muted-foreground hover:text-primary transition-all group"
          >
            <RotateCcw size={16} className="group-hover:-rotate-45 transition-transform" />
            {t("reader.chapterList")}
          </button>
        ) : (
          <div />
        )}
      </div>
    </div>
  );
}
