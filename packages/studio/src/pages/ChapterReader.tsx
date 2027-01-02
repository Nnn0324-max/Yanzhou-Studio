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
import { tr } from "../lib/app-language";
import { ChapterWorkspacePanel } from "../components/ChapterWorkspacePanel";
import { notify } from "../store/ui-feedback";
import { SkeletonRows } from "../components/primitives";
import { cn } from "../lib/utils";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Eye,
  List,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Save,
  Sparkles,
  X,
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
  toChapter?: (bookId: string, chapterNumber: number) => void;
}

const DRAFT_DEBOUNCE_MS = 600;
const MAX_KEEPALIVE_BYTES = 60 * 1024;

type RewriteMode = "polish" | "expand" | "tighten" | "conflict";

const REWRITE_MODES: ReadonlyArray<{ readonly id: RewriteMode; readonly label: string; readonly labelEn: string }> = [
  { id: "polish", label: "润色文笔", labelEn: "Polish" },
  { id: "expand", label: "细腻扩写", labelEn: "Expand" },
  { id: "tighten", label: "精简节奏", labelEn: "Tighten" },
  { id: "conflict", label: "强化冲突", labelEn: "Conflict" },
];

function formatSavedTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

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

export function ChapterReader({ bookId, chapterNumber, nav, theme: _theme, t, active = true }: {
  bookId: string;
  chapterNumber: number;
  nav: Nav;
  theme: Theme;
  t: TFunction;
  active?: boolean;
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
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [selection, setSelection] = useState<{ start: number; end: number; text: string } | null>(null);
  const [rewriteInstruction, setRewriteInstruction] = useState("");
  const [rewritingMode, setRewritingMode] = useState<RewriteMode | null>(null);
  const [rewriteError, setRewriteError] = useState<string | null>(null);
  const [rewriteResult, setRewriteResult] = useState<{
    rewritten: string;
    model?: string;
    start: number;
    end: number;
    originalText: string;
    mode: RewriteMode;
  } | null>(null);
  const [readingFont, setReadingFont] = useState<"sans" | "serif">(() => {
    try {
      return window.localStorage.getItem("yanzhou:ui:reading-font") === "serif" ? "serif" : "sans";
    } catch {
      return "sans";
    }
  });

  const switchReadingFont = useCallback((next: "sans" | "serif") => {
    setReadingFont(next);
    try {
      window.localStorage.setItem("yanzhou:ui:reading-font", next);
    } catch {
      // Ignore storage failures.
    }
  }, []);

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
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setSelection(null);
    setRewriteResult(null);
    setRewriteError(null);
    setRewriteInstruction("");
    setRewritingMode(null);
    setLastSavedAt(null);
  }, [bookId, chapterNumber]);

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
          const savedAt = Date.now();
          await fetchJson(draftUrl, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              content,
              ...(baseSha256 ? { baseSha256 } : {}),
              savedAt,
            }),
          });
          if (mountedRef.current && editSessionRef.current === session && editingRef.current) {
            setLastSavedAt(savedAt);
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
    if (restored?.savedAt && Number.isFinite(restored.savedAt)) {
      setLastSavedAt(restored.savedAt);
    }
    setSelection(null);
    setRewriteResult(null);
    setRewriteError(null);
    setRewriteInstruction("");
    setRewritingMode(null);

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
    setSelection(null);
    setRewriteResult(null);
    setRewriteError(null);
    setRewriteInstruction("");
    setRewritingMode(null);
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
      setLastSavedAt(Date.now());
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
        setSelection(null);
        setRewriteResult(null);
        setRewriteError(null);
        setRewriteInstruction("");
        setRewritingMode(null);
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

  const handleEditorSelectionChange = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end > start) {
      const selected = el.value.slice(start, end);
      if (selected.replace(/\s+/g, "").length >= 4) {
        setSelection({ start, end, text: selected });
        return;
      }
    }
    if (!rewritingMode) {
      setSelection(null);
    }
  }, [rewritingMode]);

  const handleAiRewrite = async (mode: RewriteMode) => {
    if (!selection || rewritingMode) return;
    const snapshot = { ...selection };
    const currentText = editContentRef.current;
    const contextBefore = currentText.slice(Math.max(0, snapshot.start - 300), snapshot.start);
    const contextAfter = currentText.slice(snapshot.end, Math.min(currentText.length, snapshot.end + 300));
    setRewritingMode(mode);
    setRewriteError(null);
    setRewriteResult(null);
    try {
      const result = await postApi<{ rewritten: string; model?: string }>(
        `/books/${encodedBookId}/chapters/${chapterNumber}/ai-rewrite`,
        {
          selectedText: snapshot.text,
          mode,
          ...(rewriteInstruction.trim() ? { instruction: rewriteInstruction.trim() } : {}),
          contextBefore,
          contextAfter,
        },
      );
      if (!mountedRef.current) return;
      if (!result?.rewritten?.trim()) {
        throw new Error(tr("模型未返回有效的改写内容", "Model returned empty rewrite result"));
      }
      setRewriteResult({
        rewritten: result.rewritten,
        model: result.model,
        start: snapshot.start,
        end: snapshot.end,
        originalText: snapshot.text,
        mode,
      });
    } catch (e) {
      if (!mountedRef.current) return;
      const message = e instanceof Error ? e.message : tr("AI 改写请求失败", "AI rewrite failed");
      setRewriteError(message);
      notify({ kind: "error", title: tr("划词改写失败", "AI rewrite failed"), detail: message });
    } finally {
      if (mountedRef.current) setRewritingMode(null);
    }
  };

  const handleApplyRewrite = () => {
    if (!rewriteResult) return;
    const current = editContentRef.current;
    let nextContent: string;
    if (current.slice(rewriteResult.start, rewriteResult.end) === rewriteResult.originalText) {
      nextContent = `${current.slice(0, rewriteResult.start)}${rewriteResult.rewritten}${current.slice(rewriteResult.end)}`;
    } else {
      const fallbackIdx = current.indexOf(rewriteResult.originalText);
      if (fallbackIdx < 0) {
        setRewriteError(tr("选中段落已变更，无法自动替换，请重新选中后再试。", "Selected text changed and cannot be auto-replaced. Please re-select."));
        return;
      }
      nextContent = `${current.slice(0, fallbackIdx)}${rewriteResult.rewritten}${current.slice(fallbackIdx + rewriteResult.originalText.length)}`;
    }
    editContentRef.current = nextContent;
    revisionRef.current += 1;
    setEditContent(nextContent);
    scheduleDraftSave();
    setRewriteResult(null);
    setRewriteError(null);
    setSelection(null);
    notify({ kind: "success", title: tr("已替换选中段落", "Selection replaced") });
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleDiscardRewrite = () => {
    setRewriteResult(null);
    setRewriteError(null);
  };

  const onChapterChanged = useCallback(() => {
    void refetch({ force: true });
  }, [refetch]);

  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && focusMode && !e.defaultPrevented && !document.querySelector('[role="dialog"]')) {
        e.preventDefault();
        setFocusMode(false);
        return;
      }
      if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!saving) void handleSave(false);
        return;
      }
      if (editing || !nav.toChapter) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (e.key === "[" && chapterNumber > 1) {
        e.preventDefault();
        nav.toChapter?.(bookId, chapterNumber - 1);
      } else if (e.key === "]") {
        e.preventDefault();
        nav.toChapter?.(bookId, chapterNumber + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, editing, saving, focusMode, bookId, chapterNumber, nav, handleSave]);

  const activeManuscriptText = editing ? editContent : parsed.body;
  const displayedCharCount = activeManuscriptText.length;
  const cjkCharCount = useMemo(
    () => (activeManuscriptText.match(/[\u4e00-\u9fff]/g) ?? []).length,
    [activeManuscriptText],
  );
  const estimatedReadMinutes = Math.max(1, Math.ceil(displayedCharCount / 450));

  if (loading && !data) {
    return (
      <div role="status" className="pt-2">
        <span className="sr-only">{t("reader.openingManuscript")}</span>
        <SkeletonRows count={6} />
      </div>
    );
  }

  if (error) return <div role="alert" className="yz-notice yz-notice-danger">Error: {error}</div>;
  if (!data) return null;

  const fontClass = readingFont === "serif" ? "reading-font-serif" : "reading-font-sans";
  const showInlineAiBar = editing && (Boolean(selection) || Boolean(rewritingMode) || Boolean(rewriteResult) || Boolean(rewriteError));

  return (
    <div
      className={cn(
        focusMode
          ? "fixed inset-0 z-40 flex flex-col overflow-hidden bg-background"
          : "w-full space-y-3",
      )}
      data-focus-mode={focusMode ? "true" : undefined}
    >
      {/* Focus mode floating top bar */}
      {focusMode ? (
        <div className="shrink-0 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-2.5 sm:px-6">
          <div className="mx-auto flex max-w-[78ch] flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {tr(`第 ${chapterNumber} 章`, `Ch. ${chapterNumber}`)}
              </span>
              <span className="truncate text-[14px] font-semibold text-foreground">{parsed.title}</span>
              <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">
                {displayedCharCount.toLocaleString()} {t("reader.characters")} · {tr(`约 ${estimatedReadMinutes} 分钟`, `${estimatedReadMinutes} min`)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <div className="mr-1 inline-flex items-center rounded-md border border-[var(--color-border-subtle)] p-0.5" role="group" aria-label={tr("正文字体", "Reading font")}>
                <button
                  type="button"
                  onClick={() => switchReadingFont("sans")}
                  aria-pressed={readingFont === "sans"}
                  className={cn("h-6 rounded-[4px] px-1.5 text-xs transition-colors", readingFont === "sans" ? "bg-selected text-accent-foreground font-medium" : "text-muted-foreground hover:text-foreground")}
                >
                  {tr("黑体", "Sans")}
                </button>
                <button
                  type="button"
                  onClick={() => switchReadingFont("serif")}
                  aria-pressed={readingFont === "serif"}
                  className={cn("h-6 rounded-[4px] px-1.5 text-xs transition-colors", readingFont === "serif" ? "bg-selected text-accent-foreground font-medium" : "text-muted-foreground hover:text-foreground")}
                >
                  {tr("宋体", "Serif")}
                </button>
              </div>
              {editing ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleSave(false)}
                    disabled={saving}
                    data-testid="chapter-save"
                    data-action="chapter-save"
                    className="yz-btn yz-btn-primary h-7"
                  >
                    <Save size={13} aria-hidden="true" />
                    {saving ? t("book.saving") : t("book.save")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCancelEdit()}
                    disabled={saving}
                    title={tr("退出编辑并恢复为已保存正文", "Exit editing and restore saved text")}
                    className="yz-btn yz-btn-outline h-7"
                  >
                    <Eye size={13} aria-hidden="true" />
                    {t("reader.preview")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStartEdit()}
                  data-action="chapter-edit"
                  className="yz-btn yz-btn-secondary h-7"
                >
                  <Pencil size={13} aria-hidden="true" />
                  {t("reader.edit")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setFocusMode(false)}
                aria-label={tr("退出专注模式", "Exit focus mode")}
                title={tr("退出专注模式 (Esc)", "Exit focus mode (Esc)")}
                data-action="chapter-focus-toggle"
                className="yz-btn yz-btn-outline h-7 px-2 text-xs"
              >
                <Minimize2 size={13} aria-hidden="true" />
                <span>{tr("退出专注", "Exit")}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Compact reader/editor toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => nav.toChapter?.(bookId, chapterNumber - 1)}
                disabled={chapterNumber <= 1 || !nav.toChapter}
                className="yz-btn yz-btn-outline h-7 px-2 text-xs"
                aria-label={tr("上一章", "Previous chapter")}
                title={tr("上一章 ([ 快捷键)", "Previous chapter ([ shortcut)")}
              >
                <ChevronLeft size={13} aria-hidden="true" />
                <span className="hidden sm:inline">{tr("上一章", "Prev")}</span>
              </button>
              <span className="px-1.5 text-xs tabular-nums text-muted-foreground">
                {tr(`第 ${chapterNumber} 章`, `Chapter ${chapterNumber}`)}
              </span>
              <button
                type="button"
                onClick={() => nav.toChapter?.(bookId, chapterNumber + 1)}
                disabled={!nav.toChapter}
                className="yz-btn yz-btn-outline h-7 px-2 text-xs"
                aria-label={tr("下一章", "Next chapter")}
                title={tr("下一章 (] 快捷键)", "Next chapter (] shortcut)")}
              >
                <span className="hidden sm:inline">{tr("下一章", "Next")}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => nav.toBook(bookId)}
                className="yz-btn yz-btn-ghost h-7 px-2 text-xs"
              >
                <List size={13} aria-hidden="true" />
                <span className="hidden md:inline">{t("reader.backToList")}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <div className="mr-1 inline-flex items-center rounded-md border border-[var(--color-border-subtle)] p-0.5" role="group" aria-label={tr("正文字体", "Reading font")}>
                <button
                  type="button"
                  onClick={() => switchReadingFont("sans")}
                  aria-pressed={readingFont === "sans"}
                  className={cn("h-6 rounded-[4px] px-1.5 text-xs transition-colors", readingFont === "sans" ? "bg-selected text-accent-foreground font-medium" : "text-muted-foreground hover:text-foreground")}
                >
                  {tr("黑体", "Sans")}
                </button>
                <button
                  type="button"
                  onClick={() => switchReadingFont("serif")}
                  aria-pressed={readingFont === "serif"}
                  className={cn("h-6 rounded-[4px] px-1.5 text-xs transition-colors", readingFont === "serif" ? "bg-selected text-accent-foreground font-medium" : "text-muted-foreground hover:text-foreground")}
                >
                  {tr("宋体", "Serif")}
                </button>
              </div>

              <button
                type="button"
                onClick={() => setFocusMode(true)}
                aria-label={tr("进入专注模式", "Enter focus mode")}
                title={tr("进入专注模式", "Enter focus mode")}
                data-action="chapter-focus-toggle"
                className="yz-btn yz-btn-outline h-7 px-2 text-xs"
              >
                <Maximize2 size={13} aria-hidden="true" />
                <span className="hidden sm:inline">{tr("专注", "Focus")}</span>
              </button>

              {editing ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleSave(false)}
                    disabled={saving}
                    data-testid="chapter-save"
                    data-action="chapter-save"
                    className="yz-btn yz-btn-primary h-7"
                  >
                    <Save size={13} aria-hidden="true" />
                    {saving ? t("book.saving") : t("book.save")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCancelEdit()}
                    disabled={saving}
                    title={tr("退出编辑并恢复为已保存正文", "Exit editing and restore saved text")}
                    className="yz-btn yz-btn-outline h-7"
                  >
                    <Eye size={13} aria-hidden="true" />
                    {t("reader.preview")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStartEdit()}
                  data-action="chapter-edit"
                  className="yz-btn yz-btn-secondary h-7"
                >
                  <Pencil size={13} aria-hidden="true" />
                  {t("reader.edit")}
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleApprove()}
                className="yz-btn yz-btn-outline h-7 text-[var(--color-status-success-text)]"
              >
                {t("reader.approve")}
              </button>
              <button
                type="button"
                onClick={() => void handleReject()}
                className="yz-btn yz-btn-outline h-7 text-danger-text"
              >
                {t("reader.reject")}
              </button>
            </div>
          </div>

          {/* Collapsible chapter workspace (brief, inspiration, versions, delete) */}
          <details className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)]">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-muted-foreground select-none hover:text-foreground">
              <span>{t("reader.workspace")}</span>
              <span className="inline-flex items-center gap-1 font-normal">
                {tr("简报 / 灵感 / 版本 / 删章", "Brief / Inspiration / Versions")}
                <ChevronDown size={13} aria-hidden="true" />
              </span>
            </summary>
            <div className="border-t border-[var(--color-border-subtle)] p-3">
              <ChapterWorkspacePanel
                key={`${chapterNumber}-${workspaceRevision}`}
                bookId={bookId}
                chapterNumber={chapterNumber}
                t={t}
                onChapterChanged={onChapterChanged}
                onChapterDeleted={() => nav.toBook(bookId)}
              />
            </div>
          </details>
        </>
      )}

      {/* Manuscript sheet — keeps .paper-sheet container contract */}
      <div className={cn(focusMode && "flex-1 min-h-0 overflow-y-auto px-4 py-6 sm:px-8 sm:py-10")}>
        <div className={cn("paper-sheet overflow-hidden", focusMode && "mx-auto max-w-[78ch] shadow-[var(--shadow-sm)]")}>
          <div className={cn("mx-auto", focusMode ? "max-w-[78ch] px-6 py-8 sm:px-12 sm:py-12" : "max-w-[48rem] px-5 py-6 sm:px-10 sm:py-8")}>
            <header className="mb-5 border-b border-[var(--color-border-subtle)] pb-4">
              <h1 className={cn("break-words font-semibold leading-[1.35] text-foreground", focusMode ? "text-[26px]" : "text-[22px]")}>
                {parsed.title}
              </h1>
              {/* Manuscript live stats bar */}
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
                <span>
                  {displayedCharCount.toLocaleString()} {t("reader.characters")}
                  {cjkCharCount > 0 && cjkCharCount !== displayedCharCount && (
                    <span className="ml-1 opacity-80">({tr(`汉字 ${cjkCharCount.toLocaleString()}`, `${cjkCharCount.toLocaleString()} CJK`)})</span>
                  )}
                </span>
                <span>{tr(`约 ${estimatedReadMinutes} 分钟`, `${estimatedReadMinutes} min read`)}</span>
                {editing && (
                  <span className={cn(
                    draftStatus.includes("失败") || draftStatus.includes("超过") || draftStatus.includes("冲突")
                      ? "text-danger-text"
                      : "text-muted-foreground",
                  )}>
                    {saving
                      ? tr("正在保存章节…", "Saving chapter…")
                      : lastSavedAt
                        ? tr(`上次保存 ${formatSavedTime(lastSavedAt)}`, `Saved ${formatSavedTime(lastSavedAt)}`)
                        : draftStatus || (desktop ? tr("自动保存已就绪", "Autosave ready") : tr("编辑中", "Editing"))}
                  </span>
                )}
                {!editing && lastSavedAt && (
                  <span>{tr(`上次保存 ${formatSavedTime(lastSavedAt)}`, `Saved ${formatSavedTime(lastSavedAt)}`)}</span>
                )}
              </div>
            </header>

          {editing && (draftConflict || saveConflict) && (
            <div
              role="alert"
              className="yz-notice yz-notice-warning mb-4 space-y-2"
            >
              <div>
                <div className="font-semibold">
                  {saveConflict ? "保存冲突：章节内容已被外部修改" : "草稿冲突：本地草稿基于较旧的章节版本"}
                </div>
                <p className="mt-0.5 leading-5">
                  {saveConflict ?? "为避免误覆盖最新正文，请选择保留草稿继续编辑、加载最新版本，或查看差异。"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {draftConflict && (
                  <>
                    <button type="button" onClick={() => setDraftConflict(null)} className="yz-btn yz-btn-outline h-7 text-xs">
                      保留草稿继续编辑
                    </button>
                    <button type="button" onClick={() => void handleLoadLatestOverDraft()} className="yz-btn yz-btn-outline h-7 text-xs">
                      加载最新版本
                    </button>
                    <button type="button" onClick={() => setShowConflictDiff((v) => !v)} className="yz-btn yz-btn-outline h-7 text-xs" aria-expanded={showConflictDiff}>
                      {showConflictDiff ? "隐藏差异" : "查看差异"}
                    </button>
                  </>
                )}
                {saveConflict && (
                  <>
                    <button type="button" onClick={() => void handleSave(true)} className="yz-btn yz-btn-danger h-7 text-xs">
                      仍要覆盖保存
                    </button>
                    <button type="button" onClick={() => { setSaveConflict(null); void refetch({ force: true }); }} className="yz-btn yz-btn-outline h-7 text-xs">
                      刷新最新章节
                    </button>
                  </>
                )}
              </div>
              {showConflictDiff && conflictDiffLines.length > 0 && (
                <pre className="mt-2 max-h-56 overflow-auto rounded-md border border-[var(--color-border-subtle)] bg-well p-2.5 font-mono text-xs leading-5">
                  {conflictDiffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className={
                        line.kind === "del"
                          ? "bg-[var(--color-status-danger-surface)] text-danger-text"
                          : line.kind === "add"
                            ? "bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)]"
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

          {desktop && editing && (
            <div
              role="status"
              className={`mb-2 min-h-5 text-xs ${draftStatus.includes("失败") || draftStatus.includes("超过") || draftStatus.includes("冲突") ? "text-danger-text" : "text-muted-foreground"}`}
            >
              {saving ? "正在保存章节…（仍可继续输入，保存期间的新输入不会丢失）" : draftStatus}
            </div>
          )}

          {editing ? (
            <div className="space-y-2">
              {showInlineAiBar && (
                <div className="rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] p-2.5 shadow-[var(--shadow-sm)] space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-accent mr-1">
                      <Sparkles size={13} aria-hidden="true" />
                      {tr("划词改写", "AI Rewrite")}
                    </span>
                    {selection && (
                      <span className="text-[11px] tabular-nums text-muted-foreground mr-1">
                        {tr(`已选 ${selection.text.length} 字`, `${selection.text.length} chars`)}
                      </span>
                    )}
                    {REWRITE_MODES.map((item) => {
                      const activeMode = rewritingMode === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={!selection || rewritingMode !== null}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void handleAiRewrite(item.id)}
                          data-action={`chapter-ai-rewrite-${item.id}`}
                          className={cn(
                            "yz-btn h-6 px-2 text-xs",
                            activeMode ? "bg-selected text-accent-foreground" : "yz-btn-secondary",
                          )}
                        >
                          {activeMode && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}
                          {tr(item.label, item.labelEn)}
                        </button>
                      );
                    })}
                    <input
                      type="text"
                      value={rewriteInstruction}
                      onChange={(e) => setRewriteInstruction(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === "Enter" && selection && !rewritingMode) {
                          e.preventDefault();
                          void handleAiRewrite("polish");
                        }
                      }}
                      placeholder={tr("补充指令（可选）", "Instruction (optional)")}
                      aria-label={tr("改写补充指令", "Rewrite instruction")}
                      className="yz-input h-6 min-w-[140px] flex-1 px-2 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSelection(null);
                        setRewriteResult(null);
                        setRewriteError(null);
                      }}
                      aria-label={tr("收起改写条", "Close rewrite bar")}
                      className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>

                  {rewriteError && (
                    <div role="alert" className="yz-notice yz-notice-danger py-1.5 text-xs">
                      {rewriteError}
                    </div>
                  )}

                  {rewriteResult && (
                    <div className="space-y-2 rounded-md border border-[var(--color-border-subtle)] bg-well/60 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-foreground">
                          {tr("改写预览", "Rewrite preview")}
                          {rewriteResult.model && (
                            <span className="ml-2 font-normal text-[11px] text-muted-foreground">{rewriteResult.model}</span>
                          )}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleApplyRewrite}
                            data-action="chapter-ai-rewrite-apply"
                            className="yz-btn yz-btn-primary h-6 px-2.5 text-xs"
                          >
                            <Check size={12} aria-hidden="true" />
                            {tr("替换选中段落", "Replace selection")}
                          </button>
                          <button
                            type="button"
                            onClick={handleDiscardRewrite}
                            data-action="chapter-ai-rewrite-discard"
                            className="yz-btn yz-btn-outline h-6 px-2 text-xs"
                          >
                            {tr("放弃", "Discard")}
                          </button>
                        </div>
                      </div>
                      <p className={cn("whitespace-pre-wrap break-words text-[15px] leading-[1.8] text-foreground", fontClass)}>
                        {rewriteResult.rewritten}
                      </p>
                    </div>
                  )}
                </div>
              )}

              <textarea
                ref={textareaRef}
                value={editContent}
                onChange={(e) => {
                  const value = e.target.value;
                  editContentRef.current = value;
                  revisionRef.current += 1;
                  setEditContent(value);
                  scheduleDraftSave();
                }}
                onSelect={handleEditorSelectionChange}
                onMouseUp={handleEditorSelectionChange}
                onKeyUp={handleEditorSelectionChange}
                aria-label={tr(`第 ${chapterNumber} 章正文编辑`, `Chapter ${chapterNumber} editor`)}
                className={cn(
                  "yz-editor-textarea w-full resize-y rounded-md border border-[var(--color-border-subtle)] bg-transparent p-4 text-[17px] leading-[1.85] text-foreground",
                  focusMode ? "min-h-[70vh]" : "min-h-[62vh]",
                  fontClass,
                )}
                autoFocus
                spellCheck={false}
              />
            </div>
          ) : (
            <article className={cn("max-w-none", fontClass)}>
              {parsed.paragraphs.map((para, i) => (
                <p key={i} className="mb-5 text-[17px] leading-[1.85] text-foreground break-words">
                  {para}
                </p>
              ))}
            </article>
          )}

          <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-4 text-xs text-muted-foreground">
            {chapterNumber > 1 ? (
              <button
                type="button"
                onClick={() => nav.toChapter?.(bookId, chapterNumber - 1)}
                disabled={!nav.toChapter}
                className="yz-btn yz-btn-ghost h-7 text-xs"
              >
                <ChevronLeft size={13} aria-hidden="true" />
                {tr("上一章", "Previous chapter")}
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => nav.toBook(bookId)}
              className="text-xs text-ink-accent hover:underline underline-offset-4"
            >
              {t("reader.chapterList")}
            </button>
            <button
              type="button"
              onClick={() => nav.toChapter?.(bookId, chapterNumber + 1)}
              disabled={!nav.toChapter}
              className="yz-btn yz-btn-ghost h-7 text-xs"
            >
              {tr("下一章", "Next chapter")}
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </footer>
        </div>
        </div>
      </div>
    </div>
  );
}
