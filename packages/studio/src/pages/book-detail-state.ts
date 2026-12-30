export type BookStatus = "active" | "paused" | "outlining" | "completed" | "dropped";

export const BOOK_SSE_REFRESH_DEBOUNCE_MS = 80;
export const CHAPTERS_PAGE_SIZE = 50;

export interface BookSettingsSnapshot {
  readonly chapterWordCount: number;
  readonly targetChapters?: number;
  readonly status: string;
}

/**
 * Form draft for the book settings panel. `null` means "follow the persisted
 * value": the input mirrors the latest server data without keeping a stale
 * local override around.
 */
export interface BookSettingsDraft {
  readonly wordCount: string | null;
  readonly targetChapters: string | null;
  readonly status: BookStatus | null;
}

export const EMPTY_BOOK_SETTINGS_DRAFT: BookSettingsDraft = {
  wordCount: null,
  targetChapters: null,
  status: null,
};

const BOOK_STATUSES: ReadonlyArray<string> = ["active", "paused", "outlining", "completed", "dropped"];

export function normalizeBookStatus(status: string): BookStatus {
  return BOOK_STATUSES.includes(status) ? (status as BookStatus) : "active";
}

/** Only strictly positive, safe JavaScript integers are accepted. */
export function parsePositiveInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

export interface BookSettingsView {
  readonly wordCountValue: string;
  readonly targetChaptersValue: string;
  readonly statusValue: BookStatus;
  readonly wordCountInvalid: boolean;
  readonly targetChaptersInvalid: boolean;
  readonly dirty: boolean;
  readonly canSave: boolean;
  readonly body: Record<string, unknown>;
}

/**
 * Derives the controlled input values, validation state and the minimal PUT
 * body from the persisted book and the local draft. Only fields the user
 * actually changed compared to the persisted data are validated/sent, so a
 * legacy book without `targetChapters` (displayed as 0) can still save a word
 * count or status change.
 */
export function describeBookSettings(
  book: BookSettingsSnapshot,
  draft: BookSettingsDraft,
): BookSettingsView {
  const savedWordCount = String(book.chapterWordCount ?? "");
  const savedTargetChapters = String(book.targetChapters ?? 0);
  const savedStatus = normalizeBookStatus(book.status);

  const wordCountValue = draft.wordCount ?? savedWordCount;
  const targetChaptersValue = draft.targetChapters ?? savedTargetChapters;
  const statusValue = draft.status ?? savedStatus;

  const wordCountDirty = draft.wordCount !== null && draft.wordCount.trim() !== savedWordCount;
  const targetChaptersDirty =
    draft.targetChapters !== null && draft.targetChapters.trim() !== savedTargetChapters;
  const statusDirty = draft.status !== null && draft.status !== savedStatus;

  const parsedWordCount = parsePositiveInteger(wordCountValue);
  const parsedTargetChapters = parsePositiveInteger(targetChaptersValue);
  const wordCountInvalid = wordCountDirty && parsedWordCount === null;
  const targetChaptersInvalid = targetChaptersDirty && parsedTargetChapters === null;

  const body: Record<string, unknown> = {};
  if (wordCountDirty && parsedWordCount !== null) body.chapterWordCount = parsedWordCount;
  if (targetChaptersDirty && parsedTargetChapters !== null) body.targetChapters = parsedTargetChapters;
  if (statusDirty) body.status = statusValue;

  const dirty = wordCountDirty || targetChaptersDirty || statusDirty;

  return {
    wordCountValue,
    targetChaptersValue,
    statusValue,
    wordCountInvalid,
    targetChaptersInvalid,
    dirty,
    canSave: dirty && !wordCountInvalid && !targetChaptersInvalid,
    body,
  };
}

export interface BatchApproveResult {
  readonly ok?: boolean;
  readonly approved: ReadonlyArray<number>;
  readonly failed: ReadonlyArray<{ readonly number: number; readonly error?: string }>;
}

export interface FeedbackMessage {
  readonly kind: "success" | "error";
  readonly title: string;
  readonly detail?: string;
}

/** Builds user-facing feedback for the batch approve endpoint response. */
export function describeBatchApproveResult(result: BatchApproveResult): FeedbackMessage {
  const approvedCount = result.approved.length;
  const failed = result.failed;
  if (failed.length === 0) {
    return {
      kind: "success",
      title: `已通过 ${approvedCount} 章`,
    };
  }
  const reasons = failed
    .map((item) => `第 ${item.number} 章：${item.error?.trim() || "未知原因"}`)
    .join("；");
  return {
    kind: "error",
    title:
      approvedCount > 0
        ? `已通过 ${approvedCount} 章，${failed.length} 章失败`
        : `${failed.length} 章通过失败`,
    detail: reasons,
  };
}

/** Filters chapter list by chapter number or title substring. */
export function filterChapters<T extends { readonly number: number; readonly title: string }>(
  chapters: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const needle = query.trim().toLowerCase();
  if (!needle) return chapters;
  return chapters.filter(
    (ch) =>
      String(ch.number).includes(needle)
      || (ch.title ?? "").toLowerCase().includes(needle),
  );
}

/** Slices a chapter list to one page and returns clamped pagination bounds. */
export function paginateChapters<T>(
  chapters: ReadonlyArray<T>,
  page: number,
  pageSize: number = CHAPTERS_PAGE_SIZE,
): {
  readonly items: ReadonlyArray<T>;
  readonly page: number;
  readonly totalPages: number;
  readonly startIndex: number;
  readonly endIndex: number;
} {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(chapters.length / safeSize));
  const safePage = Math.min(totalPages, Math.max(1, Math.floor(page) || 1));
  const startIndex = (safePage - 1) * safeSize;
  const endIndex = Math.min(chapters.length, startIndex + safeSize);
  return {
    items: chapters.slice(startIndex, endIndex),
    page: safePage,
    totalPages,
    startIndex,
    endIndex,
  };
}
