import { useEffect, useMemo, useRef, useState } from "react";
import type { BookCreationDraft } from "@actalk/inkos-core";
import { BookPlus, CheckCircle2, Circle, ExternalLink, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { fetchJson, invalidateApiPaths, postApi, useApi } from "../hooks/use-api";
import { subscribeSSE } from "../hooks/use-sse";
import { claimBookCreatedToast } from "../hooks/use-book-activity";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { useColors } from "../hooks/use-colors";
import { notify } from "../store/ui-feedback";
import {
  clearBookCreateSessionId,
  getBookCreateSessionId,
  setBookCreateSessionId,
} from "./chat-page-state";
import {
  applyDraftToFormFields,
  applyLanguageDefaultsToForm,
  areBookCreateFormsEqual,
  areCreationDraftsEqual,
  clearBookCreateFormDraft,
  createEmptyBookCreateForm,
  defaultBookCreateForm,
  isBookCreateRouteHash,
  loadBookCreateFormDraft,
  loadBookCreateInput,
  normalizeProjectLanguage,
  platformOptionsForLanguage,
  saveBookCreateFormDraft,
  saveBookCreateInput,
} from "./book-create-form-store";
import type {
  BookCreateFormField,
  BookCreateFormState,
  PersistedBookCreateFormDraft,
} from "./book-create-form-store";

export {
  createEmptyBookCreateForm,
  defaultBookCreateForm,
  defaultChapterWordsForLanguage,
  pickValidValue,
  platformOptionsForLanguage,
} from "./book-create-form-store";
export type {
  BookCreateFormField,
  BookCreateFormState,
  PersistedBookCreateFormDraft,
  PlatformOption,
} from "./book-create-form-store";

interface Nav {
  toDashboard: () => void;
  toBook: (id: string) => void;
  toBookCreate?: () => void;
}

export interface BookCreatePayload {
  readonly title: string;
  readonly genre: string;
  readonly platform: string;
  readonly language: "zh" | "en";
  readonly targetChapters: number;
  readonly chapterWordCount: number;
  readonly blurb: string;
}

export interface DraftSummaryRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export interface DraftSummaryStage {
  readonly key: string;
  readonly label: string;
  readonly status: "complete" | "partial" | "missing";
  readonly rows: ReadonlyArray<DraftSummaryRow>;
  readonly missing: ReadonlyArray<string>;
}

interface InteractionSessionResponse {
  readonly session?: {
    readonly activeBookId?: string;
    readonly creationDraft?: BookCreationDraft;
  };
  readonly activeBookId?: string;
}

interface AgentResponse {
  readonly response?: string;
  readonly error?: string;
  readonly session?: {
    readonly sessionId?: string;
    readonly activeBookId?: string;
    readonly creationDraft?: BookCreationDraft;
  };
}

interface SessionResponse {
  readonly session?: {
    readonly sessionId?: string;
    readonly bookId?: string | null;
  };
}

interface PlatformCopy {
  readonly idleTitle: string;
  readonly idleBody: string;
  readonly formHeading: string;
  readonly formHint: string;
  readonly titleLabel: string;
  readonly titlePlaceholder: string;
  readonly genreLabel: string;
  readonly genrePlaceholder: string;
  readonly platformLabel: string;
  readonly targetChaptersLabel: string;
  readonly chapterWordCountLabel: string;
  readonly briefLabel: string;
  readonly briefPlaceholder: string;
  readonly createBook: string;
  readonly creatingBook: string;
  readonly creationStatus: string;
  readonly creationSteps: ReadonlyArray<string>;
  readonly assistantHeading: string;
  readonly assistantHint: string;
  readonly applyDraft: string;
  readonly promptLabel: string;
  readonly promptPlaceholder: string;
  readonly promptPlaceholderFollowup: string;
  readonly submit: string;
  readonly submitting: string;
  readonly create: string;
  readonly creating: string;
  readonly discard: string;
  readonly draftHeading: string;
  readonly missingHeading: string;
  readonly missingHint: string;
  readonly syncedHint: string;
  readonly helperTitle: string;
  readonly helperBody: string;
  readonly draftApplied: string;
  readonly draftSkipped: string;
  readonly completedHint: string;
  readonly openBook: string;
  readonly completedToastDetail: string;
  readonly completedToastAction: string;
}

const PAGE_COPY: Record<"zh" | "en", PlatformCopy> = {
  zh: {
    idleTitle: "从一句模糊想法开始",
    idleBody: "先填清楚书名、题材和故事核心，系统会生成基础设定并进入新书工作台。",
    formHeading: "书籍基础信息",
    formHint: "这些字段会直接进入建书流程。简介写得越具体，后续基础设定越稳定。",
    titleLabel: "书名",
    titlePlaceholder: "例如：夜港账本",
    genreLabel: "题材 / 类型",
    genrePlaceholder: "例如：都市悬疑、玄幻、科幻、女频情感",
    platformLabel: "目标平台",
    targetChaptersLabel: "目标章数",
    chapterWordCountLabel: "每章字数",
    briefLabel: "故事简介 / 核心设定",
    briefPlaceholder: "写清世界观、主角、目标、核心冲突和第一阶段方向。例如：近未来港口城，主角是水货账房，想洗白却被旧账拖回港口旧案。",
    createBook: "创建书籍",
    creatingBook: "正在创建…",
    creationStatus: "正在创建书籍，完成后会在这里提示你，不会自动跳转页面。",
    creationSteps: ["提交书籍配置", "生成基础设定", "准备工作台"],
    assistantHeading: "需要先让 AI 帮你补设定？",
    assistantHint: "这块是辅助草案，不是必须步骤。已有草案可以一键套用到左侧表单。",
    applyDraft: "套用草案",
    promptLabel: "继续打磨这本书",
    promptPlaceholder: "例如：我想写个港风商战悬疑，主角先做灰产再洗白。",
    promptPlaceholderFollowup: "例如：世界观改成近未来港口城；女主不要太早出场；卷一先查账再砸场。",
    submit: "更新草案",
    submitting: "正在提交…",
    create: "按当前草案建书",
    creating: "正在创建…",
    discard: "丢弃草案",
    draftHeading: "当前基础设定草案",
    missingHeading: "还缺这些关键信息",
    missingHint: "这些字段未必都要一次填满，但缺得太多时不要急着建书。",
    syncedHint: "这份草案和 TUI / 砚舟对话共享。",
    helperTitle: "建议这样推进",
    helperBody: "先定世界观和主角，再定核心冲突、简介和卷一方向。想看当前草案时，可以在 TUI 里用 /draft。",
    draftApplied: "已把草案套用到表单里尚未手动修改的字段；你手动改过的字段保持不变。",
    draftSkipped: "表单字段都已手动修改，未用草案覆盖。",
    completedHint: "已创建，可打开作品，或前往「创作现场」查看生成过程。",
    openBook: "打开作品",
    completedToastDetail: "可打开作品或前往「创作现场」查看生成过程。",
    completedToastAction: "打开作品",
  },
  en: {
    idleTitle: "Start from a rough idea",
    idleBody: "Fill in the title, genre, and story core first. Yanzhou will generate the foundation and open the new workspace.",
    formHeading: "Book basics",
    formHint: "These fields go straight into creation. A concrete brief gives the foundation generator better material.",
    titleLabel: "Title",
    titlePlaceholder: "Example: Ledger of the Night Port",
    genreLabel: "Genre",
    genrePlaceholder: "Example: mystery, urban fantasy, sci-fi, romance",
    platformLabel: "Target platform",
    targetChaptersLabel: "Target chapters",
    chapterWordCountLabel: "Words per chapter",
    briefLabel: "Story brief / core premise",
    briefPlaceholder: "Include the world, protagonist, goal, core conflict, and first arc direction.",
    createBook: "Create book",
    creatingBook: "Creating…",
    creationStatus: "Creating the book. You will be notified here when it is ready; the page will not navigate away automatically.",
    creationSteps: ["Submitting config", "Generating foundation", "Preparing workspace"],
    assistantHeading: "Want AI to shape the idea first?",
    assistantHint: "This draft area is optional. If a draft looks useful, apply it to the form.",
    applyDraft: "Apply draft",
    promptLabel: "Refine this book",
    promptPlaceholder: "Example: I want a harbor-noir business thriller about a fixer trying to go legit.",
    promptPlaceholderFollowup: "Example: move the world to a near-future port city; delay the heroine; make volume one about chasing ledgers first.",
    submit: "Update draft",
    submitting: "Submitting…",
    create: "Create book from draft",
    creating: "Creating…",
    discard: "Discard draft",
    draftHeading: "Current foundation draft",
    missingHeading: "Still missing",
    missingHint: "You do not need every field immediately, but do not create the book while the foundation is still vague.",
    syncedHint: "This draft is shared with TUI and Yanzhou Chat.",
    helperTitle: "Recommended flow",
    helperBody: "Lock the world and protagonist first, then settle the conflict, blurb, and volume-one direction. In TUI, use /draft to inspect the same draft.",
    draftApplied: "Draft applied to fields you have not edited; fields you changed manually were kept.",
    draftSkipped: "Every form field has been edited manually, so the draft did not overwrite anything.",
    completedHint: "Created. Open the book, or go to Creation to follow the generation progress.",
    openBook: "Open book",
    completedToastDetail: "Open the book or go to Creation to follow the generation process.",
    completedToastAction: "Open book",
  },
};

function parsePositiveInteger(value: string, min = 1): number | null {
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= min ? parsed : null;
}

const MIN_TARGET_CHAPTERS = 1;
const MIN_CHAPTER_WORD_COUNT = 1000;

export function isBookCreateFormReady(form: BookCreateFormState): boolean {
  return Boolean(
    form.title.trim()
      && form.genre.trim()
      && form.brief.trim()
      && parsePositiveInteger(form.targetChapters, MIN_TARGET_CHAPTERS)
      && parsePositiveInteger(form.chapterWordCount, MIN_CHAPTER_WORD_COUNT),
  );
}

export function buildBookCreatePayload(
  form: BookCreateFormState,
  language: "zh" | "en",
): BookCreatePayload {
  const targetChapters = parsePositiveInteger(form.targetChapters, MIN_TARGET_CHAPTERS);
  const chapterWordCount = parsePositiveInteger(form.chapterWordCount, MIN_CHAPTER_WORD_COUNT);
  if (!targetChapters || !chapterWordCount || !isBookCreateFormReady(form)) {
    throw new Error(
      language === "zh"
        ? `请先补齐建书表单（目标章数 ≥ ${MIN_TARGET_CHAPTERS}，每章字数 ≥ ${MIN_CHAPTER_WORD_COUNT}）。`
        : `Complete the form first (target chapters ≥ ${MIN_TARGET_CHAPTERS}, words per chapter ≥ ${MIN_CHAPTER_WORD_COUNT}).`,
    );
  }
  return {
    title: form.title.trim(),
    genre: form.genre.trim(),
    platform: form.platform,
    language,
    targetChapters,
    chapterWordCount,
    blurb: form.brief.trim(),
  };
}

export function resolveDraftInstruction(input: string, _hasDraft: boolean): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed;
}

export function canCreateFromDraft(draft?: BookCreationDraft): boolean {
  if (!draft) {
    return false;
  }
  return Boolean(
    draft.title?.trim()
      && draft.genre?.trim()
      && draft.platform?.trim()
      && draft.worldPremise?.trim()
      && draft.protagonist?.trim()
      && draft.conflictCore?.trim(),
  );
}

const DRAFT_STAGE_LABELS: Record<"zh" | "en", Record<string, string>> = {
  zh: {
    basic: "基础信息",
    world: "世界观与规则",
    characters: "主角与角色",
    conflict: "冲突与回报",
    structure: "结构与写作约束",
    title: "书名",
    genre: "题材",
    platform: "平台",
    language: "语言",
    targetChapters: "目标章数",
    chapterWordCount: "每章字数",
    worldPremise: "世界观",
    settingNotes: "设定补充",
    protagonist: "主角",
    supportingCast: "配角",
    conflictCore: "核心冲突",
    blurb: "简介",
    authorIntent: "作者意图",
    volumeOutline: "卷纲方向",
    currentFocus: "当前重点",
    constraints: "写作约束",
  },
  en: {
    basic: "Basics",
    world: "World & Rules",
    characters: "Protagonist & Cast",
    conflict: "Conflict & Payoff",
    structure: "Structure & Constraints",
    title: "Title",
    genre: "Genre",
    platform: "Platform",
    language: "Language",
    targetChapters: "Target Chapters",
    chapterWordCount: "Words per Chapter",
    worldPremise: "World",
    settingNotes: "Setting Notes",
    protagonist: "Protagonist",
    supportingCast: "Supporting Cast",
    conflictCore: "Core Conflict",
    blurb: "Blurb",
    authorIntent: "Author Intent",
    volumeOutline: "Volume Direction",
    currentFocus: "Current Focus",
    constraints: "Constraints",
  },
};

const DRAFT_STAGE_FIELDS: ReadonlyArray<{
  readonly key: string;
  readonly fields: ReadonlyArray<keyof BookCreationDraft>;
}> = [
  { key: "basic", fields: ["title", "genre", "platform", "targetChapters", "chapterWordCount", "language"] },
  { key: "world", fields: ["worldPremise", "settingNotes"] },
  { key: "characters", fields: ["protagonist", "supportingCast"] },
  { key: "conflict", fields: ["conflictCore", "blurb", "authorIntent"] },
  { key: "structure", fields: ["volumeOutline", "currentFocus", "constraints"] },
];

function draftValueAsText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

export function buildCreationDraftStages(
  draft: BookCreationDraft,
  language: "zh" | "en",
): ReadonlyArray<DraftSummaryStage> {
  const labels = DRAFT_STAGE_LABELS[language];
  const missingSet = new Set(draft.missingFields ?? []);

  return DRAFT_STAGE_FIELDS.map((stage) => {
    const rows: DraftSummaryRow[] = [];
    for (const field of stage.fields) {
      const value = draftValueAsText(draft[field]);
      if (value) {
        rows.push({ key: String(field), label: labels[field] ?? String(field), value });
      }
    }
    const missing = stage.fields
      .filter((field) => missingSet.has(field))
      .map((field) => labels[field] ?? String(field));
    const status = rows.length === 0
      ? "missing"
      : missing.length > 0
        ? "partial"
        : "complete";

    return {
      key: stage.key,
      label: labels[stage.key] ?? stage.key,
      status,
      rows,
      missing,
    };
  });
}

export function buildCreationDraftSummary(
  draft: BookCreationDraft,
  language: "zh" | "en",
): ReadonlyArray<DraftSummaryRow> {
  const rows = language === "en"
    ? [
        draft.title ? { key: "title", label: "Title", value: draft.title } : undefined,
        draft.worldPremise ? { key: "worldPremise", label: "World", value: draft.worldPremise } : undefined,
        draft.protagonist ? { key: "protagonist", label: "Protagonist", value: draft.protagonist } : undefined,
        draft.conflictCore ? { key: "conflictCore", label: "Core Conflict", value: draft.conflictCore } : undefined,
        draft.volumeOutline ? { key: "volumeOutline", label: "Volume Direction", value: draft.volumeOutline } : undefined,
        draft.blurb ? { key: "blurb", label: "Blurb", value: draft.blurb } : undefined,
        draft.nextQuestion ? { key: "nextQuestion", label: "Next", value: draft.nextQuestion } : undefined,
      ]
    : [
        draft.title ? { key: "title", label: "书名", value: draft.title } : undefined,
        draft.worldPremise ? { key: "worldPremise", label: "世界观", value: draft.worldPremise } : undefined,
        draft.protagonist ? { key: "protagonist", label: "主角", value: draft.protagonist } : undefined,
        draft.conflictCore ? { key: "conflictCore", label: "核心冲突", value: draft.conflictCore } : undefined,
        draft.volumeOutline ? { key: "volumeOutline", label: "卷纲方向", value: draft.volumeOutline } : undefined,
        draft.blurb ? { key: "blurb", label: "简介", value: draft.blurb } : undefined,
        draft.nextQuestion ? { key: "nextQuestion", label: "下一步", value: draft.nextQuestion } : undefined,
      ];

  return rows.filter((row): row is DraftSummaryRow => Boolean(row));
}

export type BookReadySseEventType = "book:creating" | "book:created" | "book:error";

export interface BookReadySseEvent {
  readonly event: BookReadySseEventType;
  readonly bookId?: string;
  readonly error?: string;
}

export interface WaitForBookReadyOptions {
  readonly fetchBook?: (bookId: string) => Promise<unknown>;
  readonly fetchStatus?: (bookId: string) => Promise<{ status: string; error?: string }>;
  readonly maxAttempts?: number;
  readonly delayMs?: number;
  readonly waitImpl?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly subscribe?: (listener: (event: BookReadySseEvent) => void) => () => void;
  readonly signal?: AbortSignal;
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly backoffFactor?: number;
  readonly jitterRatio?: number;
  readonly timeoutMs?: number;
  readonly maxConsecutiveFailures?: number;
}

export const DEFAULT_BOOK_READY_INITIAL_DELAY_MS = 1000;
export const DEFAULT_BOOK_READY_MAX_DELAY_MS = 10000;
export const DEFAULT_BOOK_READY_BACKOFF_FACTOR = 1.6;
export const DEFAULT_BOOK_READY_JITTER_RATIO = 0.2;
export const DEFAULT_BOOK_READY_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_BOOK_READY_MAX_CONSECUTIVE_FAILURES = 10;

interface BookCreateSessionOptions {
  readonly fetchSession?: (sessionId: string) => Promise<SessionResponse>;
  readonly createSession?: () => Promise<SessionResponse>;
  readonly getStoredSessionId?: () => string | null;
  readonly setStoredSessionId?: (sessionId: string) => void;
  readonly clearStoredSessionId?: () => void;
}

let pendingDefaultBookCreateSessionId: Promise<string> | null = null;

function readSessionId(response: SessionResponse): string | null {
  const sessionId = response.session?.sessionId?.trim();
  return sessionId || null;
}

export function buildBookCreateAgentRequest(
  instruction: string,
  sessionId: string,
): {
  instruction: string;
  sessionId: string;
  sessionKind: "book-create";
  actionSource: "free-text" | "slash";
  requestedIntent?: "create_book";
} {
  const trimmedSessionId = sessionId.trim();
  if (!trimmedSessionId) {
    throw new Error("Book create session is not ready.");
  }
  const trimmedInstruction = instruction.trim();
  return {
    instruction,
    sessionId: trimmedSessionId,
    sessionKind: "book-create",
    actionSource: trimmedInstruction.startsWith("/") ? "slash" : "free-text",
    ...(trimmedInstruction === "/create" ? { requestedIntent: "create_book" as const } : {}),
  };
}

export async function ensureBookCreateSessionId(
  options: BookCreateSessionOptions = {},
): Promise<string> {
  const usesDefaultDeps = Object.keys(options).length === 0;
  if (usesDefaultDeps && pendingDefaultBookCreateSessionId) {
    return pendingDefaultBookCreateSessionId;
  }

  const fetchSession = options.fetchSession
    ?? ((sessionId: string) => fetchJson<SessionResponse>(`/sessions/${encodeURIComponent(sessionId)}`));
  const createSession = options.createSession
    ?? (() => fetchJson<SessionResponse>("/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookId: null, sessionKind: "book-create" }),
    }));
  const getStoredSessionId = options.getStoredSessionId ?? getBookCreateSessionId;
  const setStoredSessionId = options.setStoredSessionId ?? setBookCreateSessionId;
  const clearStoredSessionId = options.clearStoredSessionId ?? clearBookCreateSessionId;

  const resolveSessionId = async (): Promise<string> => {
    const storedSessionId = getStoredSessionId()?.trim();
    if (storedSessionId) {
      try {
        const existing = await fetchSession(storedSessionId);
        if (existing.session?.bookId === null) {
          return storedSessionId;
        }
      } catch {
        // Stale localStorage entry; fall through and create a fresh orphan session.
      }
      clearStoredSessionId();
    }

    const createdSessionId = readSessionId(await createSession());
    if (!createdSessionId) {
      throw new Error("Failed to create book session");
    }
    setStoredSessionId(createdSessionId);
    return createdSessionId;
  };

  if (!usesDefaultDeps) {
    return resolveSessionId();
  }

  pendingDefaultBookCreateSessionId = resolveSessionId().finally(() => {
    pendingDefaultBookCreateSessionId = null;
  });
  return pendingDefaultBookCreateSessionId;
}

export function createBookReadyAbortError(bookId?: string): Error {
  const message = bookId
    ? `Waiting for book "${bookId}" was cancelled.`
    : "Waiting for book was cancelled.";
  if (typeof DOMException === "function") {
    try {
      return new DOMException(message, "AbortError") as unknown as Error;
    } catch {
      // fall through
    }
  }
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function isBookReadyAbortError(error: unknown): boolean {
  return Boolean(
    error
      && typeof error === "object"
      && (error as { name?: unknown }).name === "AbortError",
  );
}

function throwIfBookReadyAborted(signal: AbortSignal | undefined, bookId: string): void {
  if (signal?.aborted) {
    throw createBookReadyAbortError(bookId);
  }
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function isBookNotFoundError(error: unknown): boolean {
  if (!error) return false;
  const name = typeof error === "object" ? (error as { name?: unknown }).name : undefined;
  if (name === "NotFoundError") return true;
  const message = errorMessageOf(error);
  return /\b404\b/.test(message) || /not\s*found/i.test(message);
}

/** 复用应用级共享 SSE 事件总线，不再为建书等待另开重复 EventSource。 */
function subscribeBookReadyEvents(listener: (event: BookReadySseEvent) => void): () => void {
  return subscribeSSE((message) => {
    if (
      message.event !== "book:creating"
      && message.event !== "book:created"
      && message.event !== "book:error"
    ) {
      return;
    }
    if (!message.data || typeof message.data !== "object") return;
    const payload = message.data as { bookId?: unknown; error?: unknown };
    listener({
      event: message.event,
      bookId: typeof payload.bookId === "string" ? payload.bookId : undefined,
      error: typeof payload.error === "string" ? payload.error : undefined,
    });
  });
}

function computeBookReadyDelay(
  attemptIndex: number,
  initialDelayMs: number,
  maxDelayMs: number,
  backoffFactor: number,
  jitterRatio: number,
  random: () => number,
): number {
  const base = Math.min(maxDelayMs, initialDelayMs * Math.pow(backoffFactor, attemptIndex));
  const sample = Math.min(1, Math.max(0, random()));
  const jitterFactor = 1 + (sample * 2 - 1) * jitterRatio;
  return Math.max(0, Math.round(base * jitterFactor));
}

export async function waitForBookReady(
  bookId: string,
  options: WaitForBookReadyOptions = {},
): Promise<unknown> {
  const fetchBook = options.fetchBook ?? ((id: string) => fetchJson(`/books/${encodeURIComponent(id)}`));
  const fetchStatus = options.fetchStatus ?? ((id: string) => fetchJson<{ status: string; error?: string }>(
    `/books/${encodeURIComponent(id)}/create-status`,
  ));
  const customWaitImpl = options.waitImpl;
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  const subscribe = options.subscribe ?? subscribeBookReadyEvents;
  const signal = options.signal;

  const initialDelayMs = options.initialDelayMs ?? options.delayMs ?? DEFAULT_BOOK_READY_INITIAL_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_BOOK_READY_MAX_DELAY_MS;
  const backoffFactor = options.backoffFactor ?? DEFAULT_BOOK_READY_BACKOFF_FACTOR;
  const jitterRatio = options.jitterRatio ?? DEFAULT_BOOK_READY_JITTER_RATIO;
  const timeoutMs = options.timeoutMs ?? DEFAULT_BOOK_READY_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts;
  const maxConsecutiveFailures = options.maxConsecutiveFailures ?? DEFAULT_BOOK_READY_MAX_CONSECUTIVE_FAILURES;

  throwIfBookReadyAborted(signal, bookId);

  let pendingSseEvent: BookReadySseEvent | null = null;
  let sseTriggered = false;
  let wakeWait: (() => void) | null = null;

  const unsubscribeSse = subscribe((event) => {
    if (event.bookId !== bookId) return;
    if (event.event === "book:creating") return;
    pendingSseEvent = event;
    sseTriggered = true;
    wakeWait?.();
  });
  const takePendingSseEvent = (): BookReadySseEvent | null => {
    const event = pendingSseEvent as BookReadySseEvent | null;
    pendingSseEvent = null;
    return event;
  };

  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let attempt = 0;
  let consecutiveFailures = 0;
  let lastError: unknown;
  let lastAttemptStatus: string | undefined;

  try {
    for (;;) {
      throwIfBookReadyAborted(signal, bookId);
      if (maxAttempts !== undefined && attempt >= maxAttempts) break;
      if (attempt > 0 && now() >= deadline) break;

      const incomingEvent = takePendingSseEvent();
      sseTriggered = false;
      attempt += 1;
      lastAttemptStatus = undefined;

      let statusResult: { status?: string; error?: string } | null = null;
      let statusError: unknown;
      try {
        statusResult = await fetchStatus(bookId);
      } catch (cause) {
        statusError = cause;
      }
      throwIfBookReadyAborted(signal, bookId);

      if (statusResult) {
        lastAttemptStatus = statusResult.status;
        if (statusResult.status === "error") {
          throw new Error(
            statusResult.error?.trim() || `Book "${bookId}" failed to create`,
          );
        }
        if (statusResult.status === "ready") {
          return undefined;
        }
      }

      let bookError: unknown;
      try {
        const book = await fetchBook(bookId);
        throwIfBookReadyAborted(signal, bookId);
        return book;
      } catch (cause) {
        if (isBookReadyAbortError(cause) && signal?.aborted) {
          throw createBookReadyAbortError(bookId);
        }
        throwIfBookReadyAborted(signal, bookId);
        bookError = cause;
        lastError = cause;
      }

      if (statusResult) {
        consecutiveFailures = 0;
      } else if (isBookNotFoundError(statusError) || isBookNotFoundError(bookError)) {
        consecutiveFailures = 0;
      } else {
        consecutiveFailures += 1;
        if (consecutiveFailures >= maxConsecutiveFailures) {
          const failure = bookError ?? statusError;
          throw failure instanceof Error
            ? failure
            : new Error(errorMessageOf(failure) || `Book "${bookId}" was not ready`);
        }
      }

      if (incomingEvent?.event === "book:error" && incomingEvent.error?.trim()) {
        throw new Error(incomingEvent.error.trim());
      }

      if (maxAttempts !== undefined && attempt >= maxAttempts) break;
      if (now() >= deadline) break;
      throwIfBookReadyAborted(signal, bookId);

      if (sseTriggered) {
        continue;
      }

      const delayMs = computeBookReadyDelay(
        attempt - 1,
        initialDelayMs,
        maxDelayMs,
        backoffFactor,
        jitterRatio,
        random,
      );
      const remainingMs = Math.max(0, deadline - now());
      const waitMs = Math.min(delayMs, remainingMs);
      if (waitMs <= 0) continue;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        const cleanupTimer = () => {
          if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
          }
        };
        const cleanupAbort = () => signal?.removeEventListener("abort", onAbort);
        const finish = () => {
          if (settled) return;
          settled = true;
          wakeWait = null;
          cleanupTimer();
          cleanupAbort();
          resolve();
        };
        const onAbort = () => {
          if (settled) return;
          settled = true;
          wakeWait = null;
          cleanupTimer();
          cleanupAbort();
          reject(createBookReadyAbortError(bookId));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        wakeWait = finish;
        if (customWaitImpl) {
          Promise.resolve()
            .then(() => customWaitImpl(waitMs))
            .then(finish, (cause) => {
              if (settled) return;
              settled = true;
              wakeWait = null;
              cleanupTimer();
              cleanupAbort();
              reject(cause);
            });
        } else {
          timerId = setTimeout(finish, waitMs);
        }
      });
    }
  } finally {
    unsubscribeSse();
  }

  if (lastAttemptStatus === "creating") {
    throw new Error(`Book "${bookId}" is still being created. Wait a moment and refresh.`);
  }
  throw lastError instanceof Error ? lastError : new Error(`Book "${bookId}" was not ready`);
}

export type CreationTaskKind = "form" | "draft-submit" | "draft-create" | "discard";
export type CreationTaskPhase = "submitting" | "creating";

export interface CreationTaskResult {
  readonly kind: "created" | "draft" | "discarded" | "error";
  readonly title: string;
  readonly bookId?: string;
  readonly response?: string | null;
  readonly draft?: BookCreationDraft;
  readonly error?: string;
  readonly submittedForm?: BookCreateFormState;
  readonly submittedInput?: string;
}

export interface ActiveCreationTask {
  readonly id: number;
  readonly kind: CreationTaskKind;
  readonly title: string;
  phase: CreationTaskPhase;
  bookId: string | null;
  resultApplied: boolean;
  promise: Promise<CreationTaskResult>;
  readonly startedAt: number;
}

let activeCreationTask: ActiveCreationTask | null = null;
let nextCreationTaskId = 1;
const activeCreationTaskListeners = new Set<() => void>();

function emitActiveCreationTaskChange(): void {
  for (const listener of [...activeCreationTaskListeners]) {
    try {
      listener();
    } catch {
      // A broken listener must never break the creation task.
    }
  }
}

export function getActiveCreationTask(): ActiveCreationTask | null {
  return activeCreationTask;
}

export function subscribeActiveCreationTask(listener: () => void): () => void {
  activeCreationTaskListeners.add(listener);
  return () => {
    activeCreationTaskListeners.delete(listener);
  };
}

export function resetActiveCreationTaskForTests(): void {
  activeCreationTask = null;
  emitActiveCreationTaskChange();
}

export function setCreationTaskPhase(
  task: ActiveCreationTask,
  phase: CreationTaskPhase,
  bookId?: string | null,
): void {
  let changed = false;
  if (task.phase !== phase) {
    task.phase = phase;
    changed = true;
  }
  if (bookId !== undefined && task.bookId !== bookId) {
    task.bookId = bookId;
    changed = true;
  }
  if (changed && activeCreationTask === task) {
    emitActiveCreationTaskChange();
  }
}

export function notifyBookCreated(title: string, bookId: string, language: "zh" | "en"): void {
  if (!claimBookCreatedToast(bookId)) return;
  const displayTitle = title.trim() || bookId;
  if (language === "en") {
    notify({
      kind: "success",
      title: `Book "${displayTitle}" created`,
      detail: "Open the book or visit Creation Studio (#/creation) to follow progress.",
      action: { label: "Open book", href: `#/book/${encodeURIComponent(bookId)}` },
    });
    return;
  }
  notify({
    kind: "success",
    title: `作品《${displayTitle}》已创建`,
    detail: "可打开作品，或前往「创作现场」查看生成进度。",
    action: { label: "打开作品", href: `#/book/${encodeURIComponent(bookId)}` },
  });
}

function startCreationTask(
  kind: CreationTaskKind,
  title: string,
  initialPhase: CreationTaskPhase,
  failureTitle: string,
  work: (task: ActiveCreationTask) => Promise<Omit<CreationTaskResult, "title">>,
): ActiveCreationTask {
  const task: ActiveCreationTask = {
    id: nextCreationTaskId++,
    kind,
    title,
    phase: initialPhase,
    bookId: null,
    resultApplied: false,
    promise: Promise.resolve({ kind: "error", title }),
    startedAt: Date.now(),
  };
  activeCreationTask = task;
  task.promise = (async (): Promise<CreationTaskResult> => {
    try {
      const result = await work(task);
      return { ...result, title };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      notify({
        kind: "error",
        title: failureTitle,
        detail: message,
      });
      return { kind: "error", title, error: message };
    } finally {
      if (activeCreationTask === task) {
        activeCreationTask = null;
        emitActiveCreationTaskChange();
      }
    }
  })();
  emitActiveCreationTaskChange();
  return task;
}

function clearPersistedFormIfUnchanged(submittedForm: BookCreateFormState): void {
  const persisted = loadBookCreateFormDraft();
  if (persisted && areBookCreateFormsEqual(persisted.form, submittedForm)) {
    clearBookCreateFormDraft();
  }
}

function currentLocationHash(): string {
  return typeof window === "undefined" ? "" : window.location.hash;
}

export function BookCreate({
  nav,
  theme,
  t,
  active = true,
}: {
  nav: Nav;
  theme: Theme;
  t: TFunction;
  active?: boolean;
}) {
  const c = useColors(theme);
  const { data: project, loading: projectLoading } = useApi<{ language: string }>("/project");
  const { data: defaultModelInfo, loading: defaultModelLoading } = useApi<{ service: string | null; defaultModel: string | null }>("/project/default-model");
  const usingLocalAgent = defaultModelInfo?.service === "local-agent";
  const projectLang: "zh" | "en" = normalizeProjectLanguage(project?.language);
  const resolvedProjectLanguage: "zh" | "en" | null = project
    ? projectLang
    : (projectLoading ? null : "zh");
  const copy = PAGE_COPY[projectLang];
  const platformChoices = platformOptionsForLanguage(projectLang);

  const [persistedDraft] = useState<PersistedBookCreateFormDraft | null>(() => loadBookCreateFormDraft());
  const [draft, setDraft] = useState<BookCreationDraft | undefined>();
  const [form, setForm] = useState<BookCreateFormState>(() => persistedDraft?.form ?? createEmptyBookCreateForm());
  const [input, setInputState] = useState(() => loadBookCreateInput());
  const [loadingDraft, setLoadingDraft] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [bookCreateSessionId, setBookCreateSessionIdState] = useState<string | null>(null);
  const [taskUi, setTaskUi] = useState<{
    readonly kind: CreationTaskKind;
    readonly phase: CreationTaskPhase;
    readonly bookId: string | null;
  } | null>(() => {
    const task = activeCreationTask;
    return task ? { kind: task.kind, phase: task.phase, bookId: task.bookId } : null;
  });
  const [completedBook, setCompletedBook] = useState<{ readonly bookId: string; readonly title: string } | null>(null);
  const [routeHash, setRouteHash] = useState(() => currentLocationHash());

  const mountedRef = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  const draftRequestSeqRef = useRef(0);
  const draftAbortRef = useRef<AbortController | null>(null);
  const dirtyFieldsRef = useRef<Set<BookCreateFormField>>(
    new Set<BookCreateFormField>(persistedDraft?.dirtyFields ?? []),
  );
  const defaultLanguageRef = useRef<"zh" | "en">(persistedDraft?.defaultLanguage ?? "zh");
  const formRef = useRef(form);
  formRef.current = form;
  const inputRef = useRef(input);
  inputRef.current = input;
  const draftRef = useRef<BookCreationDraft | undefined>(draft);
  draftRef.current = draft;

  const summaryStages = useMemo(
    () => (draft ? buildCreationDraftStages(draft, projectLang) : []),
    [draft, projectLang],
  );
  const targetChaptersValid = parsePositiveInteger(form.targetChapters, MIN_TARGET_CHAPTERS) !== null;
  const chapterWordCountValid = parsePositiveInteger(form.chapterWordCount, MIN_CHAPTER_WORD_COUNT) !== null;
  const canSubmitForm = isBookCreateFormReady(form);
  const busy = taskUi !== null;
  const submitting = Boolean(taskUi && taskUi.phase === "submitting");
  const creating = Boolean(taskUi && taskUi.phase === "creating");
  const showCompletedBar = Boolean(completedBook && isBookCreateRouteHash(routeHash));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      draftAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const sync = () => {
      const task = activeCreationTask;
      setTaskUi(task ? { kind: task.kind, phase: task.phase, bookId: task.bookId } : null);
    };
    sync();
    return subscribeActiveCreationTask(sync);
  }, []);

  // 仅当页面激活时监听 hashchange，并在重新激活时同步一次当前 hash。
  useEffect(() => {
    if (!active || typeof window === "undefined") return undefined;
    setRouteHash(currentLocationHash());
    const handleHashChange = () => setRouteHash(currentLocationHash());
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, [active]);

  useEffect(() => {
    if (!resolvedProjectLanguage) return;
    const previousLanguage = defaultLanguageRef.current;
    defaultLanguageRef.current = resolvedProjectLanguage;
    const next = applyLanguageDefaultsToForm(formRef.current, {
      language: resolvedProjectLanguage,
      previousLanguage,
      dirtyFields: dirtyFieldsRef.current,
    });
    if (next !== formRef.current) {
      formRef.current = next;
      setForm(next);
    }
    saveBookCreateFormDraft(next, dirtyFieldsRef.current, resolvedProjectLanguage);
  }, [resolvedProjectLanguage]);

  const commitForm = (next: BookCreateFormState) => {
    formRef.current = next;
    setForm(next);
    saveBookCreateFormDraft(next, dirtyFieldsRef.current, defaultLanguageRef.current);
  };

  const updateForm = (patch: Partial<BookCreateFormState>) => {
    for (const key of Object.keys(patch) as BookCreateFormField[]) {
      dirtyFieldsRef.current.add(key);
    }
    commitForm({ ...formRef.current, ...patch });
  };

  const setInput = (value: string) => {
    inputRef.current = value;
    setInputState(value);
    saveBookCreateInput(value);
  };

  const applyDraftToForm = () => {
    const currentDraft = draftRef.current;
    if (!currentDraft) return;
    const next = applyDraftToFormFields(formRef.current, currentDraft, {
      language: resolvedProjectLanguage ?? defaultLanguageRef.current,
      dirtyFields: dirtyFieldsRef.current,
    });
    if (next !== formRef.current) {
      commitForm(next);
      setStatus(copy.draftApplied);
      return;
    }
    setStatus(copy.draftSkipped);
  };

  const applyDraftState = (nextDraft: BookCreationDraft | undefined) => {
    if (areCreationDraftsEqual(draftRef.current, nextDraft)) return;
    draftRef.current = nextDraft;
    setDraft(nextDraft);
  };

  const refreshDraft = async (): Promise<BookCreationDraft | undefined> => {
    const seq = ++draftRequestSeqRef.current;
    draftAbortRef.current?.abort();
    const controller = new AbortController();
    draftAbortRef.current = controller;
    try {
      const data = await fetchJson<InteractionSessionResponse>("/interaction/session", { signal: controller.signal });
      if (controller.signal.aborted || seq !== draftRequestSeqRef.current) return undefined;
      const nextDraft = data.session?.creationDraft;
      if (mountedRef.current) {
        applyDraftState(nextDraft);
      }
      return nextDraft;
    } catch (cause) {
      if (controller.signal.aborted || seq !== draftRequestSeqRef.current) return undefined;
      throw cause;
    }
  };

  // 本机 Agent 模式跳过创建孤儿 book-create session，避免无谓的后端写盘。
  useEffect(() => {
    if (defaultModelLoading) return undefined;
    let cancelled = false;
    setLoadingDraft(true);
    const work: Promise<string | null> = usingLocalAgent
      ? Promise.resolve(null)
      : ensureBookCreateSessionId();
    void Promise.all([
      work,
      usingLocalAgent ? Promise.resolve(undefined) : refreshDraft().catch(() => undefined),
    ])
      .then(([sessionId]) => {
        if (!cancelled && sessionId) {
          setBookCreateSessionIdState(sessionId);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDraft(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [defaultModelLoading, usingLocalAgent]);

  // 仅当页面激活且非本机 Agent 模式时监听窗口聚焦刷新共享草案。
  useEffect(() => {
    if (!active || usingLocalAgent) return undefined;
    const refresh = () => {
      if (!activeRef.current || activeCreationTask) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshDraft().catch(() => undefined);
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refresh();
      }
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [active, usingLocalAgent]);

  const runAgentInstruction = async (instruction: string): Promise<AgentResponse> => {
    const sessionId = bookCreateSessionId ?? await ensureBookCreateSessionId();
    if (!bookCreateSessionId && mountedRef.current) {
      setBookCreateSessionIdState(sessionId);
    }
    return postApi<AgentResponse>("/agent", buildBookCreateAgentRequest(instruction, sessionId));
  };

  const applyTaskResult = (result: CreationTaskResult) => {
    if (result.kind === "error") {
      setError(result.error ?? (projectLang === "zh" ? "创建流程失败。" : "The creation flow failed."));
      setStatus(null);
      return;
    }
    if (result.kind === "created" && result.bookId) {
      setError(null);
      setStatus(result.response ?? null);
      setCompletedBook({ bookId: result.bookId, title: result.title });
      applyDraftState(undefined);
      invalidateApiPaths(["/api/v1/books", `/api/v1/books/${encodeURIComponent(result.bookId)}`]);
      if (result.submittedInput !== undefined && inputRef.current === result.submittedInput) {
        setInput("");
      }
      if (
        result.submittedForm
        && (
          areBookCreateFormsEqual(formRef.current, result.submittedForm)
          || loadBookCreateFormDraft() === null
        )
      ) {
        dirtyFieldsRef.current = new Set<BookCreateFormField>();
        commitForm(defaultBookCreateForm(resolvedProjectLanguage ?? defaultLanguageRef.current));
      }
      return;
    }
    if (result.kind === "draft") {
      setError(null);
      setStatus(result.response ?? null);
      applyDraftState(result.draft);
      if (result.submittedInput !== undefined && inputRef.current === result.submittedInput) {
        setInput("");
      }
      return;
    }
    if (result.kind === "discarded") {
      setError(null);
      setStatus(result.response ?? null);
      applyDraftState(undefined);
    }
  };

  const applyTaskResultRef = useRef(applyTaskResult);
  applyTaskResultRef.current = applyTaskResult;
  const activeObserverCancelRef = useRef<(() => void) | null>(null);

  const observeTask = (task: ActiveCreationTask) => {
    activeObserverCancelRef.current?.();
    let cancelled = false;
    activeObserverCancelRef.current = () => {
      cancelled = true;
    };
    void task.promise.then((result) => {
      if (cancelled || !mountedRef.current || task.resultApplied) return;
      task.resultApplied = true;
      applyTaskResultRef.current(result);
    });
  };

  useEffect(() => {
    const task = activeCreationTask;
    if (!task) return undefined;
    let cancelled = false;
    void task.promise.then((result) => {
      if (cancelled || !mountedRef.current || task.resultApplied) return;
      task.resultApplied = true;
      applyTaskResultRef.current(result);
    });
    return () => {
      cancelled = true;
      activeObserverCancelRef.current?.();
      activeObserverCancelRef.current = null;
    };
  }, []);

  const handleDraftSubmit = () => {
    if (activeCreationTask) return;
    const instruction = resolveDraftInstruction(inputRef.current, Boolean(draftRef.current));
    if (!instruction) return;
    const language = projectLang;
    const title = draftRef.current?.title?.trim()
      || formRef.current.title.trim()
      || (language === "zh" ? "新作品" : "New book");
    setError(null);
    const task = startCreationTask(
      "draft-submit",
      title,
      "submitting",
      language === "zh" ? `「${title}」草案处理失败` : `Could not process the draft for "${title}"`,
      async (currentTask) => {
        const data = await runAgentInstruction(instruction);
        const createdBookId = data.session?.activeBookId;
        if (createdBookId) {
          setCreationTaskPhase(currentTask, "creating", createdBookId);
          await waitForBookReady(createdBookId);
          notifyBookCreated(title, createdBookId, language);
          return {
            kind: "created",
            bookId: createdBookId,
            response: data.response ?? null,
            submittedInput: instruction,
          };
        }
        return {
          kind: "draft",
          response: data.response ?? null,
          draft: data.session?.creationDraft,
          submittedInput: instruction,
        };
      },
    );
    observeTask(task);
  };

  const handleFormCreate = () => {
    if (!canSubmitForm || activeCreationTask) return;
    const submittedForm = formRef.current;
    const language = projectLang;
    let payload: BookCreatePayload;
    try {
      payload = buildBookCreatePayload(submittedForm, language);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    const title = submittedForm.title.trim() || payload.title;
    setError(null);
    setCompletedBook(null);
    setStatus(copy.creationStatus);
    const task = startCreationTask(
      "form",
      title,
      "submitting",
      language === "zh" ? `作品《${title}》创建失败` : `Failed to create "${title}"`,
      async (currentTask) => {
        const data = await postApi<{ status?: string; bookId?: string }>("/books/create", payload);
        if (!data.bookId) {
          throw new Error(language === "zh" ? "创建请求没有返回书籍 ID。" : "Create request did not return a book id.");
        }
        setCreationTaskPhase(currentTask, "creating", data.bookId);
        await waitForBookReady(data.bookId);
        clearPersistedFormIfUnchanged(submittedForm);
        notifyBookCreated(title, data.bookId, language);
        return {
          kind: "created",
          bookId: data.bookId,
          submittedForm,
        };
      },
    );
    observeTask(task);
  };

  const handleCreate = () => {
    const currentDraft = draftRef.current;
    if (!canCreateFromDraft(currentDraft) || activeCreationTask) return;
    const language = projectLang;
    const title = currentDraft?.title?.trim()
      || formRef.current.title.trim()
      || (language === "zh" ? "新作品" : "New book");
    setError(null);
    const task = startCreationTask(
      "draft-create",
      title,
      "submitting",
      language === "zh" ? `作品《${title}》创建失败` : `Failed to create "${title}"`,
      async (currentTask) => {
        const data = await runAgentInstruction("/create");
        const bookId = data.session?.activeBookId;
        if (!bookId) {
          throw new Error(language === "zh" ? "创建完成后没有返回书籍 ID。" : "Create succeeded but no book id was returned.");
        }
        setCreationTaskPhase(currentTask, "creating", bookId);
        await waitForBookReady(bookId);
        notifyBookCreated(title, bookId, language);
        return { kind: "created", bookId, response: data.response ?? null };
      },
    );
    observeTask(task);
  };

  const handleDiscard = () => {
    if (!draftRef.current || activeCreationTask) return;
    const language = projectLang;
    setError(null);
    const task = startCreationTask(
      "discard",
      draftRef.current.title?.trim() || (language === "zh" ? "草案" : "Draft"),
      "submitting",
      language === "zh" ? "丢弃草案失败" : "Could not discard the draft",
      async () => {
        const data = await runAgentInstruction("/discard");
        return { kind: "discarded", response: data.response ?? null };
      },
    );
    observeTask(task);
  };

  // 真实阶段进度状态：严禁同时全部显示完成勾。
  const stepStates: ReadonlyArray<"pending" | "active" | "done"> = showCompletedBar
    ? ["done", "done", "done"]
    : creating
      ? ["done", "active", "pending"]
      : submitting
        ? ["active", "pending", "pending"]
        : ["pending", "pending", "pending"];

  return (
    <div className="max-w-5xl mx-auto space-y-8">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <button type="button" onClick={nav.toDashboard} className={c.link}>{t("bread.books")}</button>
        <span className="text-border">/</span>
        <span>{t("bread.newBook")}</span>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-3">
          <h1 className="font-serif text-3xl lg:text-4xl">{t("create.title")}</h1>
          <p className="text-sm text-muted-foreground leading-7 max-w-2xl">{copy.idleBody}</p>
        </div>
        {nav.toBookCreate && (
          <button
            type="button"
            data-testid="book-create-chat-link"
            onClick={nav.toBookCreate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-card/60 px-3.5 py-2 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
          >
            {projectLang === "zh" ? "改用对话创建" : "Switch to chat creation"}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className={`border ${c.error} rounded-md px-4 py-3 text-sm`}>
          {error}
        </div>
      )}

      {status && (
        <div className="border border-primary/20 bg-primary/5 rounded-md px-4 py-3 text-sm text-primary">
          {status}
        </div>
      )}

      {showCompletedBar && completedBook && (
        <div
          data-testid="book-create-completed"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-primary/30 bg-primary/5 px-4 py-3 text-sm text-primary"
        >
          <span>
            {projectLang === "zh"
              ? `作品《${completedBook.title}》已创建。${copy.completedHint}`
              : `Book "${completedBook.title}" has been created. ${copy.completedHint}`}
          </span>
          <a
            href={`#/book/${encodeURIComponent(completedBook.bookId)}`}
            className="inline-flex items-center gap-1.5 rounded-md border border-primary/30 bg-card/70 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
          >
            <ExternalLink size={14} />
            {copy.openBook}
          </a>
        </div>
      )}

      <div className={usingLocalAgent ? "grid gap-6" : "grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(300px,0.75fr)]"}>
        <section className="rounded-lg border border-border/60 bg-card/80 p-5 space-y-5">
          <div className="space-y-1">
            <div className="text-[11px] uppercase text-muted-foreground font-bold">
              {copy.formHeading}
            </div>
            <p className="text-xs text-muted-foreground leading-6">{copy.formHint}</p>
          </div>
          {usingLocalAgent && (
            <div data-testid="book-create-local-agent-note" className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs leading-6 text-primary">
              {projectLang === "zh"
                ? "当前使用本机 Agent：填写信息后点击「创建书籍」，将由本机内核完成规划与基础设定。首次生成可能需要几分钟；期间可以切换到其他页面，完成后会提示你打开作品。"
                : "Local agent is active: fill in the form and choose Create book. The local kernel will plan the book and generate its foundation; the first run may take a few minutes. You can switch to other pages while waiting, and you will be notified when it is ready."}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">{copy.titleLabel}</span>
              <input
                value={form.title}
                onChange={(event) => updateForm({ title: event.target.value })}
                className={`w-full ${c.input} rounded-md px-3 py-2.5 focus:outline-none text-sm`}
                placeholder={copy.titlePlaceholder}
              />
            </label>
            <label className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">{copy.genreLabel}</span>
              <input
                value={form.genre}
                onChange={(event) => updateForm({ genre: event.target.value })}
                className={`w-full ${c.input} rounded-md px-3 py-2.5 focus:outline-none text-sm`}
                placeholder={copy.genrePlaceholder}
              />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <label className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">{copy.platformLabel}</span>
              <select
                value={form.platform}
                onChange={(event) => updateForm({ platform: event.target.value })}
                className={`w-full ${c.input} rounded-md px-3 py-2.5 focus:outline-none text-sm bg-background`}
              >
                {platformChoices.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">{copy.targetChaptersLabel}</span>
              <input
                type="number"
                min={MIN_TARGET_CHAPTERS}
                step={1}
                value={form.targetChapters}
                aria-invalid={Boolean(form.targetChapters.trim() && !targetChaptersValid)}
                onChange={(event) => updateForm({ targetChapters: event.target.value })}
                className={`w-full ${c.input} rounded-md px-3 py-2.5 focus:outline-none text-sm ${
                  form.targetChapters.trim() && !targetChaptersValid ? "border-destructive/60" : ""
                }`}
              />
              {form.targetChapters.trim() && !targetChaptersValid && (
                <span className="block text-[11px] text-destructive">
                  {projectLang === "zh" ? `请输入 ≥ ${MIN_TARGET_CHAPTERS} 的整数` : `Enter an integer ≥ ${MIN_TARGET_CHAPTERS}`}
                </span>
              )}
            </label>
            <label className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">{copy.chapterWordCountLabel}</span>
              <input
                type="number"
                min={MIN_CHAPTER_WORD_COUNT}
                step={100}
                value={form.chapterWordCount}
                aria-invalid={Boolean(form.chapterWordCount.trim() && !chapterWordCountValid)}
                onChange={(event) => updateForm({ chapterWordCount: event.target.value })}
                className={`w-full ${c.input} rounded-md px-3 py-2.5 focus:outline-none text-sm ${
                  form.chapterWordCount.trim() && !chapterWordCountValid ? "border-destructive/60" : ""
                }`}
              />
              {form.chapterWordCount.trim() && !chapterWordCountValid && (
                <span className="block text-[11px] text-destructive">
                  {projectLang === "zh" ? `请输入 ≥ ${MIN_CHAPTER_WORD_COUNT} 的整数` : `Enter an integer ≥ ${MIN_CHAPTER_WORD_COUNT}`}
                </span>
              )}
            </label>
          </div>

          <label className="space-y-2 block">
            <span className="text-xs font-medium text-muted-foreground">{copy.briefLabel}</span>
            <textarea
              value={form.brief}
              onChange={(event) => updateForm({ brief: event.target.value })}
              rows={9}
              className={`w-full ${c.input} rounded-md px-3 py-3 focus:outline-none text-sm leading-7 resize-y`}
              placeholder={copy.briefPlaceholder}
            />
          </label>

          {(submitting || creating) && (
            <div className="grid gap-2 sm:grid-cols-3" role="status">
              {copy.creationSteps.map((step, index) => {
                const state = stepStates[index] ?? "pending";
                return (
                  <div
                    key={step}
                    className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
                      state === "done"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : state === "active"
                          ? "border-primary/30 bg-primary/10 text-primary font-medium"
                          : "border-border/50 bg-secondary/30 text-muted-foreground"
                    }`}
                  >
                    {state === "done" ? (
                      <CheckCircle2 size={14} className="shrink-0" />
                    ) : state === "active" ? (
                      <Loader2 size={14} className="shrink-0 animate-spin" />
                    ) : (
                      <Circle size={14} className="shrink-0 opacity-60" />
                    )}
                    <span>{step}</span>
                  </div>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={handleFormCreate}
            disabled={!canSubmitForm || busy}
            className={`inline-flex items-center gap-2 px-5 py-3 ${c.btnPrimary} rounded-md disabled:opacity-50 font-medium text-sm`}
          >
            <BookPlus size={16} />
            {submitting ? copy.submitting : creating ? copy.creatingBook : copy.createBook}
          </button>
        </section>

        {!usingLocalAgent && (
          <aside className="space-y-4">
            <section className="rounded-lg border border-border/60 bg-card/80 p-5 space-y-4">
              <div className="space-y-1">
                <div className="text-[11px] uppercase text-muted-foreground font-bold">
                  {copy.assistantHeading}
                </div>
                <p className="text-xs text-muted-foreground leading-6">{copy.assistantHint}</p>
              </div>

              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                rows={7}
                className={`w-full ${c.input} rounded-md px-3 py-3 focus:outline-none text-sm leading-7 resize-y`}
                placeholder={draft ? copy.promptPlaceholderFollowup : copy.promptPlaceholder}
              />

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleDraftSubmit}
                  disabled={busy || !input.trim()}
                  className={`inline-flex items-center gap-2 px-3 py-2 ${c.btnPrimary} rounded-md disabled:opacity-50 font-medium text-xs`}
                >
                  <Sparkles size={14} />
                  {submitting ? copy.submitting : copy.submit}
                </button>
                <button
                  type="button"
                  onClick={handleDiscard}
                  disabled={!draft || busy}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-md border border-border text-muted-foreground hover:text-foreground hover:border-foreground/20 disabled:opacity-50 font-medium text-xs"
                >
                  <RotateCcw size={14} />
                  {copy.discard}
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-border/60 bg-card/80 p-5 space-y-4">
              <div className="space-y-1">
                <div className="text-[11px] uppercase text-muted-foreground font-bold">
                  {copy.draftHeading}
                </div>
                <p className="text-xs text-muted-foreground leading-6">{copy.syncedHint}</p>
              </div>

              {loadingDraft ? (
                <div className="text-sm text-muted-foreground">{projectLang === "zh" ? "读取草案中…" : "Loading draft…"}</div>
              ) : draft ? (
                <div className="space-y-4">
                  {summaryStages.some((stage) => stage.rows.length > 0) ? (
                    <div className="space-y-3">
                      {summaryStages.map((stage) => (
                        <div key={stage.key} className="rounded-md border border-border/50 bg-background/70 px-3 py-2.5">
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-[10px] uppercase text-muted-foreground font-semibold">{stage.label}</div>
                            <span className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground">
                              {stage.status === "complete"
                                ? (projectLang === "zh" ? "已补齐" : "Ready")
                                : stage.status === "partial"
                                  ? (projectLang === "zh" ? "待补充" : "Partial")
                                  : (projectLang === "zh" ? "未开始" : "Missing")}
                            </span>
                          </div>
                          {stage.rows.length > 0 ? (
                            <div className="mt-2 space-y-2">
                              {stage.rows.map((row) => (
                                <div key={row.key}>
                                  <div className="text-[10px] uppercase text-muted-foreground">{row.label}</div>
                                  <div className="mt-0.5 text-sm leading-6 whitespace-pre-wrap">{row.value}</div>
                                </div>
                              ))}
                            </div>
                          ) : null}
                          {stage.missing.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {stage.missing.map((field) => (
                                <span key={field} className="rounded-md bg-secondary/60 px-2 py-0.5 text-[10px] text-muted-foreground">
                                  {field}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {draft.missingFields.length > 0 ? (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-foreground">{copy.missingHeading}</div>
                      <div className="flex flex-wrap gap-2">
                        {draft.missingFields.map((field) => (
                          <span
                            key={field}
                            className="rounded-md border border-border/70 bg-secondary/50 px-2 py-1 text-xs text-muted-foreground"
                          >
                            {field}
                          </span>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground leading-6">{copy.missingHint}</p>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={applyDraftToForm}
                      className="px-3 py-2 rounded-md border border-border bg-secondary text-secondary-foreground font-medium text-xs"
                    >
                      {copy.applyDraft}
                    </button>
                    <button
                      type="button"
                      onClick={handleCreate}
                      disabled={!canCreateFromDraft(draft) || busy}
                      className="px-3 py-2 rounded-md border border-border text-muted-foreground hover:text-foreground hover:border-foreground/20 disabled:opacity-50 font-medium text-xs"
                    >
                      {submitting ? copy.submitting : creating ? copy.creating : copy.create}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-border/70 bg-background/50 px-4 py-5">
                  <div className="font-medium">{copy.idleTitle}</div>
                  <p className="mt-2 text-sm text-muted-foreground leading-7">
                    {copy.helperBody}
                  </p>
                </div>
              )}
            </section>
          </aside>
        )}
      </div>
    </div>
  );
}
