import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * 书架只读摘要缓存。
 *
 * 旧实现每次 GET /books 都对每本书 loadBookConfig + getNextChapterNumber，
 * 后者会校验连续落盘章节并调用 bootstrapStructuredStateFromMarkdown（建目录、
 * 写状态文件）。书架是只读页面，不应该产生写操作。这里：
 *  - 只读取 book.json 与 chapters 目录文件名，不触碰 story/state；
 *  - 以 book.json 与 chapters 目录的 mtime/size 作为指纹，仅在变化时重新解析；
 *  - 单本损坏只影响它自己，错误随响应返回，其他作品照常显示；
 *  - 磁盘 I/O 限制并发，避免 50+ 本书时瞬时打满文件句柄；
 *  - 1 秒快照合并同一时刻的重复请求（刷新、多组件同时订阅）。
 */

export interface StudioBookSummaryRecord {
  readonly id: string;
  readonly title: string;
  readonly genre: string;
  readonly status: string;
  readonly chaptersWritten: number;
  readonly language?: string;
  readonly fanficMode?: string;
  readonly updatedAt?: string;
}

export interface BookSummaryError {
  readonly id: string;
  readonly error: string;
}

export interface BookListResult {
  readonly books: ReadonlyArray<StudioBookSummaryRecord>;
  readonly errors: ReadonlyArray<BookSummaryError>;
  readonly stats: {
    readonly total: number;
    readonly fromCache: number;
    readonly read: number;
    readonly durationMs: number;
  };
}

interface CacheEntry {
  readonly fingerprint: string;
  readonly summary: StudioBookSummaryRecord;
}

const CHAPTER_FILE_RE = /^(\d+)_.*\.md$/;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_SNAPSHOT_TTL_MS = 1000;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function countContiguousChapters(files: ReadonlyArray<string>): number {
  const numbers = new Set<number>();
  for (const file of files) {
    const match = file.match(CHAPTER_FILE_RE);
    if (!match) continue;
    const value = Number.parseInt(match[1]!, 10);
    if (Number.isInteger(value) && value > 0) numbers.add(value);
  }
  let contiguous = 0;
  while (numbers.has(contiguous + 1)) contiguous += 1;
  return contiguous;
}

function parseSummary(id: string, raw: string): StudioBookSummaryRecord {
  if (!raw.trim()) throw new Error("book.json 内容为空");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("book.json 不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("book.json 结构无效");
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.title !== "string" || !record.title.trim()) {
    throw new Error("book.json 缺少书名");
  }
  return {
    id,
    title: record.title.trim(),
    genre: typeof record.genre === "string" ? record.genre : "",
    status: typeof record.status === "string" ? record.status : "active",
    chaptersWritten: 0,
    ...(typeof record.language === "string" ? { language: record.language } : {}),
    ...(typeof record.fanficMode === "string" ? { fanficMode: record.fanficMode } : {}),
    ...(typeof record.updatedAt === "string" ? { updatedAt: record.updatedAt } : {}),
  };
}

async function fingerprintOf(booksDir: string, id: string): Promise<string | null> {
  const bookDir = join(booksDir, id);
  let configStat;
  try {
    configStat = await stat(join(bookDir, "book.json"));
  } catch {
    return null;
  }
  if (!configStat.isFile()) return null;
  let chaptersStamp = "none";
  try {
    const chaptersStat = await stat(join(bookDir, "chapters"));
    chaptersStamp = `${chaptersStat.mtimeMs}:${chaptersStat.ctimeMs}:${chaptersStat.ino}:${chaptersStat.size}`;
  } catch {
    // 没有 chapters 目录：仍可作为空章节作品显示。
  }
  return `${configStat.mtimeMs}:${configStat.ctimeMs}:${configStat.ino}:${configStat.size}:${chaptersStamp}`;
}

async function runWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

export class BookSummaryCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly booksDir: string;
  private readonly concurrency: number;
  private readonly snapshotTtlMs: number;
  private snapshot: { at: number; promise: Promise<BookListResult> } | null = null;
  private generation = 0;

  constructor(projectRoot: string, options: { readonly concurrency?: number; readonly snapshotTtlMs?: number } = {}) {
    this.booksDir = join(projectRoot, "books");
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    this.snapshotTtlMs = options.snapshotTtlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
  }

  /** 作品有写入/删除时调用，丢弃受影响的缓存与快照。 */
  invalidate(bookId?: string): void {
    this.generation += 1;
    this.snapshot = null;
    if (bookId) this.entries.delete(bookId);
    else this.entries.clear();
  }

  /** 只清理摘要缓存但保留 1 秒快照合并（测试用）。 */
  forgetAll(): void {
    this.invalidate();
  }

  async listBooks(options: { readonly force?: boolean } = {}): Promise<BookListResult> {
    const now = Date.now();
    if (!options.force && this.snapshot && now - this.snapshot.at < this.snapshotTtlMs) {
      return this.snapshot.promise;
    }
    const generation = this.generation;
    const promise = this.computeList(generation);
    this.snapshot = { at: now, promise };
    promise.catch(() => {
      if (this.snapshot?.promise === promise) this.snapshot = null;
    });
    return promise;
  }

  private async computeList(generation: number): Promise<BookListResult> {
    const started = Date.now();
    let dirents;
    try {
      dirents = await readdir(this.booksDir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        if (generation === this.generation) this.entries.clear();
        return { books: [], errors: [], stats: { total: 0, fromCache: 0, read: 0, durationMs: Date.now() - started } };
      }
      throw error;
    }
    const ids = dirents
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
      .map((entry) => entry.name)
      .sort();
    let fromCache = 0;
    let read = 0;
    const outcomes = await runWithConcurrency(ids, this.concurrency, async (id): Promise<
      { readonly ok: true; readonly summary: StudioBookSummaryRecord } | { readonly ok: false; readonly error: BookSummaryError }
    > => {
      const cached = this.entries.get(id);
      try {
        const fingerprint = await fingerprintOf(this.booksDir, id);
        if (fingerprint === null) {
          if (generation === this.generation) this.entries.delete(id);
          return { ok: false, error: { id, error: "无法读取 book.json。" } };
        }
        if (cached && cached.fingerprint === fingerprint) {
          fromCache += 1;
          return { ok: true, summary: cached.summary };
        }
        const raw = await readFile(join(this.booksDir, id, "book.json"), "utf8");
        const summary = parseSummary(id, raw);
        let chapters: string[] = [];
        try {
          chapters = await readdir(join(this.booksDir, id, "chapters"));
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== "ENOENT") throw error;
        }
        const withChapters: StudioBookSummaryRecord = { ...summary, chaptersWritten: countContiguousChapters(chapters) };
        read += 1;
        if (generation === this.generation) this.entries.set(id, { fingerprint, summary: withChapters });
        return { ok: true, summary: withChapters };
      } catch (error) {
        if (generation === this.generation) this.entries.delete(id);
        return { ok: false, error: { id, error: errorMessage(error) } };
      }
    });

    const books: StudioBookSummaryRecord[] = [];
    const errors: BookSummaryError[] = [];
    for (const outcome of outcomes) {
      if (outcome.ok) books.push(outcome.summary);
      else errors.push(outcome.error);
    }
    // 清理已不存在的作品，防止缓存无限增长。
    const idSet = new Set(ids);
    if (generation === this.generation) {
      for (const key of [...this.entries.keys()]) {
        if (!idSet.has(key)) this.entries.delete(key);
      }
    }
    return { books, errors, stats: { total: ids.length, fromCache, read, durationMs: Date.now() - started } };
  }
}
