/**
 * 每本作品的上次阅读章节、滚动位置、右侧 AI 栏宽度及历史版本所用模型记录。
 * 全部持久化在 localStorage，向后兼容、异常安全。
 */

const READING_MEMORY_KEY = "yanzhou:reading-memory.v1";
const VERSION_MODELS_KEY = "yanzhou:version-models.v1";
const AI_RAIL_PREF_KEY = "yanzhou:ai-rail-pref.v1";

export interface BookReadingMemory {
  readonly lastChapterNumber: number;
  readonly scrollByChapter: Readonly<Record<string, number>>;
  readonly updatedAt: number;
}

export interface VersionModelRecord {
  readonly engineLabel: string;
  readonly model: string;
  readonly service?: string;
  readonly savedAt: number;
  readonly label?: string;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === "undefined") return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function getBookReadingMemory(bookId: string): BookReadingMemory | null {
  const all = readJson<Record<string, BookReadingMemory>>(READING_MEMORY_KEY, {});
  return all[bookId] ?? null;
}

export function recordBookChapterVisit(bookId: string, chapterNumber: number): void {
  if (!bookId || !Number.isInteger(chapterNumber) || chapterNumber < 1) return;
  const all = readJson<Record<string, BookReadingMemory>>(READING_MEMORY_KEY, {});
  const prev = all[bookId];
  all[bookId] = {
    lastChapterNumber: chapterNumber,
    scrollByChapter: prev?.scrollByChapter ?? {},
    updatedAt: Date.now(),
  };
  writeJson(READING_MEMORY_KEY, all);
}

export function recordChapterScrollPosition(bookId: string, chapterNumber: number, scrollTop: number): void {
  if (!bookId || !Number.isInteger(chapterNumber) || chapterNumber < 1) return;
  const all = readJson<Record<string, BookReadingMemory>>(READING_MEMORY_KEY, {});
  const prev = all[bookId];
  all[bookId] = {
    lastChapterNumber: prev?.lastChapterNumber ?? chapterNumber,
    scrollByChapter: {
      ...(prev?.scrollByChapter ?? {}),
      [String(chapterNumber)]: Math.max(0, Math.round(scrollTop)),
    },
    updatedAt: Date.now(),
  };
  writeJson(READING_MEMORY_KEY, all);
}

export function getChapterScrollPosition(bookId: string, chapterNumber: number): number {
  const mem = getBookReadingMemory(bookId);
  const val = mem?.scrollByChapter?.[String(chapterNumber)];
  return typeof val === "number" && Number.isFinite(val) ? Math.max(0, val) : 0;
}

// ── Version Model Records ───────────────────────────────────────────────────

function versionKey(bookId: string, chapterNumber: number): string {
  return `${bookId}:${chapterNumber}`;
}

export function recordChapterModelUsage(
  bookId: string,
  chapterNumber: number,
  record: VersionModelRecord,
): void {
  const all = readJson<Record<string, VersionModelRecord[]>>(VERSION_MODELS_KEY, {});
  const key = versionKey(bookId, chapterNumber);
  const list = Array.isArray(all[key]) ? all[key]! : [];
  all[key] = [record, ...list].slice(0, 30);
  writeJson(VERSION_MODELS_KEY, all);
}

export function getChapterModelHistory(bookId: string, chapterNumber: number): ReadonlyArray<VersionModelRecord> {
  const all = readJson<Record<string, VersionModelRecord[]>>(VERSION_MODELS_KEY, {});
  const list = all[versionKey(bookId, chapterNumber)];
  return Array.isArray(list) ? list : [];
}

export function getLatestChapterModel(bookId: string, chapterNumber: number): VersionModelRecord | null {
  return getChapterModelHistory(bookId, chapterNumber)[0] ?? null;
}

// ── AI Right Rail Preferences ───────────────────────────────────────────────

export interface AiRailPref {
  readonly open: boolean;
  readonly width: number;
}

export function loadAiRailPref(): AiRailPref {
  const saved = readJson<Partial<AiRailPref>>(AI_RAIL_PREF_KEY, {});
  const width = typeof saved.width === "number" && saved.width >= 260 && saved.width <= 600 ? saved.width : 340;
  const open = typeof saved.open === "boolean" ? saved.open : true;
  return { open, width };
}

export function saveAiRailPref(pref: AiRailPref): void {
  writeJson(AI_RAIL_PREF_KEY, pref);
}
