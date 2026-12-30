import { describe, expect, it } from "vitest";
import type { TaskSnapshotView } from "../store/task-center";
import {
  PAGE_SIZE,
  deriveActiveTaskBookIds,
  filterBooks,
  getTaskBookId,
  nextVisibleBookCount,
} from "./dashboard-state";

const BOOKS = [
  { id: "a", title: "旧作兼容", genre: "都市悬疑", status: "active", chaptersWritten: 1 },
  { id: "b", title: "Harbor Lights", genre: "Romance", status: "paused", chaptersWritten: 12 },
  { id: "c", title: "深海来信", genre: "科幻", status: "active", chaptersWritten: 3 },
];

describe("filterBooks", () => {
  it("returns the original list for an empty or whitespace-only query", () => {
    expect(filterBooks(BOOKS, "")).toBe(BOOKS);
    expect(filterBooks(BOOKS, "   ")).toBe(BOOKS);
  });

  it("matches title and genre case-insensitively", () => {
    expect(filterBooks(BOOKS, "harbor").map((book) => book.id)).toEqual(["b"]);
    expect(filterBooks(BOOKS, "悬疑").map((book) => book.id)).toEqual(["a"]);
    expect(filterBooks(BOOKS, "  ROMANCE ").map((book) => book.id)).toEqual(["b"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterBooks(BOOKS, "不存在")).toEqual([]);
  });
});

describe("nextVisibleBookCount", () => {
  it("adds one page and clamps to the total", () => {
    expect(PAGE_SIZE).toBe(24);
    expect(nextVisibleBookCount(24, 60)).toBe(48);
    expect(nextVisibleBookCount(48, 60)).toBe(60);
    expect(nextVisibleBookCount(0, 5)).toBe(5);
  });

  it("never exceeds the total or goes below zero", () => {
    expect(nextVisibleBookCount(10, 3)).toBe(3);
    expect(nextVisibleBookCount(-5, 10)).toBe(10);
    expect(nextVisibleBookCount(-5, 100)).toBe(24);
  });
});

function task(
  status: TaskSnapshotView["execution"]["status"],
  extra: Partial<TaskSnapshotView> & { requestBookId?: string } = {},
): Pick<TaskSnapshotView, "bookId" | "execution"> {
  const { requestBookId, ...rest } = extra;
  return {
    ...(rest.bookId !== undefined ? { bookId: rest.bookId } : {}),
    execution: {
      id: "task-1",
      tool: "write_next",
      label: "写下一章",
      status,
      startedAt: 1,
      ...(requestBookId ? { request: { sessionId: "s", bookId: requestBookId } } : {}),
    },
  };
}

describe("deriveActiveTaskBookIds", () => {
  it("includes running and processing tasks only", () => {
    const ids = deriveActiveTaskBookIds([
      task("running", { bookId: "a" }),
      task("processing", { bookId: "b" }),
      task("completed", { bookId: "c" }),
      task("error", { bookId: "d" }),
      task("cancelled", { bookId: "e" }),
    ]);
    expect([...ids].sort()).toEqual(["a", "b"]);
  });

  it("falls back to the request and checkpoint book ids", () => {
    const ids = deriveActiveTaskBookIds([
      task("running", { requestBookId: "from-request" }),
      {
        execution: {
          id: "task-2",
          tool: "write_next",
          label: "写下一章",
          status: "running",
          startedAt: 1,
          checkpoint: { at: 2, label: "进度", bookId: "from-checkpoint" },
        },
      },
    ]);
    expect([...ids].sort()).toEqual(["from-checkpoint", "from-request"]);
  });

  it("deduplicates multiple active tasks for the same book", () => {
    const ids = deriveActiveTaskBookIds([
      task("running", { bookId: "a" }),
      task("processing", { bookId: "a" }),
    ]);
    expect(ids.size).toBe(1);
    expect(ids.has("a")).toBe(true);
  });

  it("ignores active tasks without any book id", () => {
    expect(getTaskBookId(task("running"))).toBeNull();
    expect(deriveActiveTaskBookIds([task("running")]).size).toBe(0);
  });
});
