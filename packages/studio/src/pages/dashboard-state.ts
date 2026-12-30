import type { TaskSnapshotView } from "../store/task-center";

export const PAGE_SIZE = 24;
export const DASHBOARD_SSE_REFRESH_DEBOUNCE_MS = 80;

export interface DashboardBookSummary {
  readonly id: string;
  readonly title: string;
  readonly genre: string;
  readonly status: string;
  readonly chaptersWritten: number;
  readonly language?: string;
  readonly fanficMode?: string;
}

export interface LibraryLoadError {
  readonly id: string;
  readonly error: string;
}

/** Case-insensitive title/genre filter for the library search box. */
export function filterBooks<T extends Pick<DashboardBookSummary, "title" | "genre">>(
  books: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const needle = query.trim().toLowerCase();
  if (!needle) return books;
  return books.filter(
    (book) =>
      book.title.toLowerCase().includes(needle) ||
      book.genre.toLowerCase().includes(needle),
  );
}

export function nextVisibleBookCount(
  current: number,
  total: number,
  pageSize: number = PAGE_SIZE,
): number {
  const safeCurrent = Math.max(0, Number.isFinite(current) ? Math.floor(current) : 0);
  const safeTotal = Math.max(0, Number.isFinite(total) ? Math.floor(total) : 0);
  const safePage = Math.max(1, Number.isFinite(pageSize) ? Math.floor(pageSize) : PAGE_SIZE);
  return Math.min(safeCurrent + safePage, safeTotal);
}

export function isActiveTaskStatus(status: string): boolean {
  return status === "running" || status === "processing";
}

export function getTaskBookId(task: Pick<TaskSnapshotView, "bookId" | "execution">): string | null {
  const candidates = [
    task.bookId,
    task.execution.request?.bookId,
    task.execution.checkpoint?.bookId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return null;
}

/** Book ids that currently have a running/processing task in the task center. */
export function deriveActiveTaskBookIds(
  tasks: ReadonlyArray<Pick<TaskSnapshotView, "bookId" | "execution">>,
): ReadonlySet<string> {
  const active = new Set<string>();
  for (const task of tasks) {
    if (!isActiveTaskStatus(task.execution.status)) continue;
    const bookId = getTaskBookId(task);
    if (bookId) active.add(bookId);
  }
  return active;
}
