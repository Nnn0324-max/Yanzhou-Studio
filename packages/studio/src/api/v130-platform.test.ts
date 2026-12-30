import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStudioLogStore, parseLogQuery, redactLogText } from "./log-store.js";
import { BookSummaryCache } from "./book-summary-cache.js";
import { createStudioServer } from "./server.js";
import type { ProjectConfig } from "@actalk/inkos-core";

const projectConfig = {
  name: "v130-test",
  version: "0.1.0",
  language: "zh",
  llm: {
    provider: "openai",
    service: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "",
    model: "deepseek-chat",
    temperature: 0.7,
    thinkingBudget: 0,
    apiFormat: "chat",
    stream: false,
    configSource: "studio",
    services: [{ service: "deepseek", models: ["deepseek-chat"] }],
  },
  daemon: {
    schedule: { radarCron: "0 */6 * * *", writeCron: "*/15 * * * *" },
    maxConcurrentBooks: 1,
    chaptersPerCycle: 1,
    retryDelayMs: 30000,
    cooldownAfterChapterMs: 0,
    maxChaptersPerDay: 50,
  },
  modelOverrides: {},
  notify: [],
} as unknown as ProjectConfig;

describe("studio log store", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yanzhou-log-store-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("redacts credentials, emails and long secrets before persisting", () => {
    const text = redactLogText("api_key=sk-abcdefghijklmnopqrstuvwxyz123456 Authorization: Bearer abcdefghijklmnop user@example.com");
    expect(text).not.toContain("sk-abcdefghijklmnop");
    expect(text).not.toContain("abcdefghijklmnop");
    expect(text).not.toContain("user@example.com");
    expect(text).toContain("[已隐藏]");
  });

  it("keeps one shared ring + NDJSON source with seq cursor and filters", async () => {
    const store = createStudioLogStore({ root, maxEntries: 50 });
    await store.init();
    store.append({ level: "info", module: "agent", message: "first", sessionId: "s1" });
    store.append({ level: "warn", module: "task", message: "second", taskId: "t1", bookId: "b1", durationMs: 12, code: "W1" });
    store.append({ level: "error", module: "api", message: "third failed", taskId: "t2" });
    await store.flush();
    expect(store.query({ level: "warn" }).entries.map((e) => e.message)).toEqual(["second"]);
    expect(store.query({ taskId: "t2" }).entries.map((e) => e.code)).toEqual([undefined]);
    expect(store.query({ q: "failed" }).entries).toHaveLength(1);
    expect(store.query({ module: "agent", afterSeq: 0 }).entries[0]!.seq).toBe(1);
    const after = store.query({ afterSeq: 1 });
    expect(after.entries.map((e) => e.seq)).toEqual([2, 3]);
    expect(after.nextSeq).toBe(3);
    const all = store.query({ limit: 2 });
    expect(all.entries.map((e) => e.message)).toEqual(["second", "third failed"]);
    expect(all.truncated).toBe(true);

    // 新实例从同一 NDJSON 恢复历史，序号延续。
    const reopened = createStudioLogStore({ root, maxEntries: 50 });
    await reopened.init();
    expect(reopened.query({}).entries.map((e) => e.seq)).toEqual([1, 2, 3]);
    reopened.append({ level: "info", module: "agent", message: "fourth" });
    expect(reopened.query({}).entries.at(-1)!.seq).toBe(4);
  });

  it("rotates the NDJSON file when it exceeds the size cap", async () => {
    const store = createStudioLogStore({ root, maxFileBytes: 64 * 1024, maxRotatedFiles: 2 });
    await store.init();
    for (let i = 0; i < 400; i += 1) {
      store.append({ level: "info", module: "api", message: `GET /api/v1/books → 200 ${"x".repeat(120)}` });
      if (i % 50 === 0) await store.flush();
    }
    await store.flush();
    const logDir = join(root, ".inkos", "logs");
    const { readdir } = await import("node:fs/promises");
    const files = await readdir(logDir);
    expect(files).toContain("studio.ndjson");
    expect(files.some((name) => name.startsWith("studio.ndjson."))).toBe(true);
    expect(files.length).toBeLessThanOrEqual(3);
  });

  it("parseLogQuery understands levels, time range and cursor", () => {
    const query = parseLogQuery(new URLSearchParams("limit=50&level=warn,error&module=api&taskId=t1&q=retry&since=2026-01-01T00:00:00.000Z&afterSeq=7"));
    expect(query.limit).toBe(50);
    expect(query.level).toEqual(["warn", "error"]);
    expect(query.module).toBe("api");
    expect(query.taskId).toBe("t1");
    expect(query.q).toBe("retry");
    expect(typeof query.since).toBe("number");
    expect(query.afterSeq).toBe(7);
  });
});

describe("book summary cache", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yanzhou-book-summary-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeBook(id: string, title: string, chapters: number, raw?: string) {
    const dir = join(root, "books", id);
    await mkdir(join(dir, "chapters"), { recursive: true });
    await writeFile(join(dir, "book.json"), raw ?? JSON.stringify({ id, title, genre: "urban", status: "active" }), "utf8");
    for (let n = 1; n <= chapters; n += 1) {
      await writeFile(join(dir, "chapters", `${String(n).padStart(4, "0")}_c.md`), `# ${n}\n\n正文`, "utf8");
    }
  }

  it("isolates a corrupt book and still lists the rest", async () => {
    await writeBook("good-a", "好书甲", 2);
    await writeBook("good-b", "好书乙", 1);
    await writeBook("broken", "坏书", 0, "{not-json");
    await writeBook("empty", "空配置", 0, "   ");
    const cache = new BookSummaryCache(root);
    const result = await cache.listBooks({ force: true });
    expect(result.books.map((b) => b.id).sort()).toEqual(["good-a", "good-b"]);
    expect(result.books.find((b) => b.id === "good-a")!.chaptersWritten).toBe(2);
    expect(result.errors.map((e) => e.id).sort()).toEqual(["broken", "empty"]);
    expect(result.errors.find((e) => e.id === "broken")!.error).toContain("JSON");
  });

  it("reuses unchanged summaries and invalidates when chapter files change", async () => {
    await writeBook("book-a", "作品甲", 2);
    const cache = new BookSummaryCache(root);
    const first = await cache.listBooks({ force: true });
    expect(first.stats.read).toBe(1);
    expect(first.stats.fromCache).toBe(0);
    const second = await cache.listBooks({ force: true });
    expect(second.stats.read).toBe(0);
    expect(second.stats.fromCache).toBe(1);
    await writeBook("book-a", "作品甲", 3);
    const third = await cache.listBooks({ force: true });
    expect(third.books[0]!.chaptersWritten).toBe(3);
    expect(third.stats.read).toBe(1);
  });

  it("does not create story/state files while reading the shelf", async () => {
    await writeBook("book-a", "作品甲", 1);
    const cache = new BookSummaryCache(root);
    await cache.listBooks({ force: true });
    const { existsSync } = await import("node:fs");
    expect(existsSync(join(root, "books", "book-a", "story", "state"))).toBe(false);
  });
});

describe("v1.3.0 server endpoints", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yanzhou-v130-server-"));
    await writeFile(join(root, "inkos.json"), JSON.stringify(projectConfig, null, 2), "utf8");
    await mkdir(join(root, "books", "b1", "chapters"), { recursive: true });
    await writeFile(join(root, "books", "b1", "book.json"), JSON.stringify({ id: "b1", title: "测试书", genre: "urban", status: "active", targetChapters: 10, chapterWordCount: 1000 }), "utf8");
    await writeFile(join(root, "books", "b1", "chapters", "0001_one.md"), "# 第一章\n\n正文内容", "utf8");
    await writeFile(join(root, "books", "b1", "chapters", "index.json"), JSON.stringify([
      { number: 1, title: "第一章", status: "ready-for-review", wordCount: 10, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", auditIssues: [], lengthWarnings: [] },
      { number: 2, title: "第二章", status: "ready-for-review", wordCount: 10, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", auditIssues: [], lengthWarnings: [] },
    ]), "utf8");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("serves unified logs with filters and explicit read errors, and DELETE clears", async () => {
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const initial = await app.request("/api/v1/logs");
    expect(initial.status).toBe(200);
    const initialBody = await initial.json() as { entries: Array<{ module: string; message: string; seq: number }> };
    expect(initialBody.entries.length).toBeGreaterThanOrEqual(1);
    expect(initialBody.entries[0]).toMatchObject({ module: "server" });

    const books = await app.request("/api/v1/books");
    expect(books.status).toBe(200);
    const filtered = await app.request("/api/v1/logs?module=api&q=/books");
    const filteredBody = await filtered.json() as { entries: Array<{ module: string; message: string }> };
    expect(filteredBody.entries.some((e) => e.module === "api" && e.message.includes("GET /api/v1/books"))).toBe(true);

    const cleared = await app.request("/api/v1/logs", { method: "DELETE" });
    expect(cleared.status).toBe(200);
    const afterClear = await app.request("/api/v1/logs");
    expect((await afterClear.json() as { entries: unknown[] }).entries).toEqual([]);
  });

  it("returns partial shelf with errors when one book is corrupt", async () => {
    await mkdir(join(root, "books", "bad-book"), { recursive: true });
    await writeFile(join(root, "books", "bad-book", "book.json"), "{oops", "utf8");
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const response = await app.request("/api/v1/books?refresh=1");
    expect(response.status).toBe(200);
    const body = await response.json() as { books: Array<{ id: string }>; errors?: Array<{ id: string; error: string }> };
    expect(body.books.map((b) => b.id)).toEqual(["b1"]);
    expect(body.errors?.[0]).toMatchObject({ id: "bad-book" });
  });

  it("batch-approves chapters once and returns 404 for missing single chapter", async () => {
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const missing = await app.request("/api/v1/books/b1/chapters/999/approve", { method: "POST" });
    expect(missing.status).toBe(404);
    const batch = await app.request("/api/v1/books/b1/chapters/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ numbers: [1, 2, 999] }),
    });
    expect(batch.status).toBe(200);
    const body = await batch.json() as { ok: boolean; approved: number[]; failed: Array<{ number: number }> };
    expect(body.approved).toEqual([1, 2]);
    expect(body.failed.map((f) => f.number)).toEqual([999]);
    const index = JSON.parse(await readFile(join(root, "books", "b1", "chapters", "index.json"), "utf8")) as Array<{ number: number; status: string }>;
    expect(index.every((c) => c.status === "approved")).toBe(true);
  });

  it("serves model status with honest unsupported quota and capabilities", async () => {
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const response = await app.request("/api/v1/model-status?service=deepseek&model=deepseek-chat");
    expect(response.status).toBe(200);
    const body = await response.json() as { isLocalAgent: boolean; quota: { supported: boolean; reason: string }; capabilities: { reasoningEffort: { supported: boolean } } };
    expect(body.isLocalAgent).toBe(false);
    expect(body.quota).toMatchObject({ supported: false, reason: "服务商未提供" });
    expect(body.capabilities.reasoningEffort.supported).toBe(false);
  });

  it("lists, previews, stops and retries persisted tasks", async () => {
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const { saveStudioTaskSnapshot } = await import("./task-store.js");
    await saveStudioTaskSnapshot(root, {
      version: 1,
      sessionId: "session-1",
      requestedIntent: "write_next",
      bookId: "b1",
      bookTitle: "测试书",
      updatedAt: 20,
      execution: {
        id: "task-run-1",
        tool: "write_next",
        label: "写下一章",
        status: "running",
        startedAt: 10,
        request: { sessionId: "session-1", bookId: "b1", actionSource: "quick-action", requestedIntent: "write_next", instruction: "写下一章" },
      },
    });
    // 没有本进程控制器：启动时对账为中断并保留检查点（程序重启恢复）。
    const list = await app.request("/api/v1/tasks");
    expect(list.status).toBe(200);
    const listBody = await list.json() as { tasks: Array<{ execution: { id: string; status: string; error?: string; checkpoint?: { label: string } }; bookTitle?: string }> };
    expect(listBody.tasks[0]).toMatchObject({ bookTitle: "测试书", execution: { id: "task-run-1", status: "error" } });
    expect(listBody.tasks[0]!.execution.error).toContain("中断");
    expect(listBody.tasks[0]!.execution.checkpoint?.label).toBeTruthy();

    const preview = await app.request("/api/v1/tasks/task-run-1/preview");
    expect(preview.status).toBe(200);
    const previewBody = await preview.json() as { bookTitle: string; chaptersWritten: number; artifacts: Array<{ kind: string; state: string }> };
    expect(previewBody.bookTitle).toBe("测试书");
    expect(previewBody.chaptersWritten).toBe(1);
    expect(previewBody.artifacts.some((a) => a.kind === "chapter" && a.state === "saved")).toBe(true);

    const stop = await app.request("/api/v1/tasks/task-run-1/stop", { method: "POST" });
    expect(stop.status).toBe(409);

    const retry = await app.request("/api/v1/tasks/task-run-1/retry", { method: "POST" });
    expect(retry.status).toBe(202);
  });
});
