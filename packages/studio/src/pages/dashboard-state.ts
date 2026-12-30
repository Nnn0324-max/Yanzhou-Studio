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

const GENRE_LABELS_ZH: Readonly<Record<string, string>> = {
  urban: "都市",
  "urban-fantasy": "都市奇幻",
  "urban-suspense": "都市悬疑",
  xuanhuan: "玄幻",
  xianxia: "仙侠",
  wuxia: "武侠",
  fantasy: "奇幻",
  scifi: "科幻",
  "sci-fi": "科幻",
  cyberpunk: "赛博朋克",
  mystery: "悬疑",
  suspense: "悬疑",
  thriller: "惊悚",
  horror: "恐怖",
  romance: "言情",
  historical: "历史",
  history: "历史",
  military: "军事",
  litrpg: "游戏异界",
  game: "游戏",
  sports: "体育",
  apocalypse: "末世",
  fanfic: "同人",
  comedy: "轻喜剧",
  "slice-of-life": "日常",
  drama: "剧情",
  noir: "黑色悬疑",
  other: "其他",
};

/** 将英文题材枚举本地化为中文标签；英文模式或自定义中文题材保持原样。 */
export function localizeGenre(genre: string, lang: "zh" | "en"): string {
  const trimmed = genre.trim();
  if (!trimmed || lang === "en") return trimmed;
  const normalized = trimmed.toLowerCase().replace(/[_\s]+/g, "-");
  return GENRE_LABELS_ZH[normalized] ?? trimmed;
}

/** Case-insensitive title/genre filter for the library search box (matches raw or localized genre). */
export function filterBooks<T extends Pick<DashboardBookSummary, "title" | "genre">>(
  books: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const needle = query.trim().toLowerCase();
  if (!needle) return books;
  return books.filter((book) => {
    const zhGenre = localizeGenre(book.genre, "zh").toLowerCase();
    return (
      book.title.toLowerCase().includes(needle)
      || book.genre.toLowerCase().includes(needle)
      || zhGenre.includes(needle)
    );
  });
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
