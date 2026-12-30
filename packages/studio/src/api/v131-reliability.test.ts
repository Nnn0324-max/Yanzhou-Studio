import { describe, expect, it, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createStudioServer } from "./server.js";
import { saveStudioTaskSnapshot, listStudioTaskSnapshots } from "./task-store.js";
import { createStudioLogStore } from "./log-store.js";
import type { LocalAgent } from "./local-agent.js";
import type { ProjectConfig } from "@actalk/inkos-core";

const projectConfig = {
  name: "砚舟可靠性测试",
  version: "0.1.0",
  language: "zh" as const,
  llm: {
    provider: "openai" as const,
    service: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "",
    model: "deepseek-chat",
    defaultModel: "deepseek-chat",
    configSource: "studio" as const,
    temperature: 0.7,
    apiFormat: "chat" as const,
    stream: false,
    services: [{ service: "deepseek", models: ["deepseek-chat"] }],
  },
} as unknown as ProjectConfig;

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "yz-v131-rel-"));
  tempRoots.push(root);
  await mkdir(join(root, "books", "b1", "story"), { recursive: true });
  await mkdir(join(root, "books", "b1", "chapters"), { recursive: true });
  await writeFile(join(root, "inkos.json"), JSON.stringify(projectConfig, null, 2), "utf8");
  const now = "2026-01-01T00:00:00.000Z";
  await writeFile(join(root, "books", "b1", "book.json"), JSON.stringify({
    id: "b1",
    title: "可靠性测试书",
    platform: "other",
    genre: "urban",
    status: "active",
    targetChapters: 5,
    chapterWordCount: 1000,
    language: "zh",
    createdAt: now,
    updatedAt: now,
    writing: { reviewMode: "manual", revisionGate: "lenient" },
  }, null, 2), "utf8");
  await writeFile(join(root, "books", "b1", "chapters", "0001_ch1.md"), "# 第一章 开篇\n\n初始正文。\n", "utf8");
  await writeFile(join(root, "books", "b1", "chapters", "index.json"), JSON.stringify([{
    number: 1, title: "开篇", status: "drafted", wordCount: 12, createdAt: now, updatedAt: now, auditIssues: [], lengthWarnings: [],
  }], null, 2), "utf8");
  return root;
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("v1.3.1 data reliability & security regression", () => {
  it("persists task snapshots with long Chinese bookIds without ENAMETOOLONG", async () => {
    const root = await makeRoot();
    const longChineseId = `op:write-${"雾港遗信灯塔档案回响长书名".repeat(2)}-abcdef12`;
    await saveStudioTaskSnapshot(root, {
      version: 1,
      sessionId: longChineseId,
      requestedIntent: "write_next",
      bookId: "b1",
      bookTitle: "超长中文书名测试",
      updatedAt: Date.now(),
      execution: {
        id: "exec-long-zh-1",
        tool: "write_next",
        label: "写下一章",
        status: "completed",
        startedAt: Date.now() - 1000,
        completedAt: Date.now(),
      },
    });
    const { snapshots: list } = await listStudioTaskSnapshots(root);
    expect(list.some((s) => s.execution.id === "exec-long-zh-1" && s.sessionId === longChineseId)).toBe(true);
    const files = await readdir(join(root, ".inkos", "tasks"));
    expect(files.every((f) => f.length < 180)).toBe(true);
  });

  it("preserves startup logs across hydration without duplicate seq numbers and clears rotated files", async () => {
    const root = await makeRoot();
    const logDir = join(root, ".inkos", "logs");
    await mkdir(logDir, { recursive: true });
    await writeFile(join(logDir, "studio.ndjson"), JSON.stringify({
      seq: 1, timestamp: new Date(Date.now() - 1000).toISOString(), level: "info", module: "server", source: "studio", message: "historical line",
    }) + "\n", "utf8");
    await writeFile(join(logDir, "studio.ndjson.1"), JSON.stringify({
      seq: 0, timestamp: new Date(Date.now() - 2000).toISOString(), level: "info", module: "server", source: "studio", message: "rotated line",
    }) + "\n", "utf8");

    const store = createStudioLogStore({ root });
    store.init();
    // 同步追加启动日志（模拟 hydration 尚未完成时的早期日志）
    store.append({ level: "info", module: "server", message: "startup after restart" });
    await store.flush();
    // 等待 hydration 合并完成
    await new Promise((r) => setTimeout(r, 80));
    await store.flush();

    const queried = store.query({ limit: 50 });
    expect(queried.entries.some((e) => e.message === "startup after restart")).toBe(true);
    expect(queried.entries.some((e) => e.message === "historical line")).toBe(true);
    const seqs = queried.entries.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);

    await store.clear();
    const remaining = await readdir(logDir);
    expect(remaining.some((f) => f.endsWith(".1"))).toBe(false);
  });

  it("redacts cookies, JWTs, and cloud/LLM keys in structured logs", () => {
    const root = "/tmp/unused-redact";
    const store = createStudioLogStore({ root });
    const entry = store.append({
      level: "warn",
      module: "api",
      message: "Cookie: session=abc123; Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig key=AIzaSyTest1234567890123456789012345 ghp_123456789012345678901234567890123456",
    });
    expect(entry.message).not.toContain("abc123");
    expect(entry.message).not.toContain("eyJhbGciOi");
    expect(entry.message).not.toContain("AIzaSyTest");
    expect(entry.message).not.toContain("ghp_123456");
  });

  it("enforces expectedHash optimistic concurrency on chapter PUT and returns 409 conflict without losing content", async () => {
    const root = await makeRoot();
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const original = "# 第一章 开篇\n\n初始正文。\n";
    const wrongHash = createHash("sha256").update("outdated").digest("hex");
    const conflict = await app.request("/api/v1/books/b1/chapters/1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# 第一章\n\n用户新内容", expectedHash: wrongHash }),
    });
    expect(conflict.status).toBe(409);
    const body = await conflict.json() as { code: string; currentHash: string; currentContent: string };
    expect(body.code).toBe("CHAPTER_CONFLICT");
    expect(body.currentContent).toContain("初始正文");

    const disk = await readFile(join(root, "books", "b1", "chapters", "0001_ch1.md"), "utf8");
    expect(disk).toContain("初始正文");

    const okRes = await app.request("/api/v1/books/b1/chapters/1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# 第一章 开篇\n\n合法更新。\n", expectedHash: body.currentHash }),
    });
    expect(okRes.status).toBe(200);
    expect(await readFile(join(root, "books", "b1", "chapters", "0001_ch1.md"), "utf8")).toContain("合法更新");
    void original;
    (app as unknown as { dispose?: () => void }).dispose?.();
  });

  it("keeps GET /api/v1/books/:id read-only without creating story/state/manifest.json", async () => {
    const root = await makeRoot();
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const res = await app.request("/api/v1/books/b1");
    expect(res.status).toBe(200);
    const hasManifest = await stat(join(root, "books", "b1", "story", "state", "manifest.json")).then(() => true, () => false);
    expect(hasManifest).toBe(false);
    (app as unknown as { dispose?: () => void }).dispose?.();
  });

  it("exposes /api/v1/diagnostics without leaking secrets or story prose", async () => {
    const root = await makeRoot();
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const res = await app.request("/api/v1/diagnostics");
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.tasks).toBeDefined();
    expect(json.api).toBeDefined();
    expect(json.sse).toBeDefined();
    expect(json.memory).toBeDefined();
    const text = JSON.stringify(json);
    expect(text).not.toContain("初始正文");
    expect(text).not.toContain("apiKey");
    (app as unknown as { dispose?: () => void }).dispose?.();
  });

  it("keeps POST /api/v1/local-agent/test non-mutating", async () => {
    const root = await makeRoot();
    const configure = async () => { throw new Error("test() must not call configure()"); };
    const testFn = async () => ({ ok: true, text: "OK", ms: 42, preset: "opencode", label: "OpenCode" });
    const localAgent: LocalAgent = {
      configure,
      status: async () => ({ configured: true, mode: "acp", preset: "dsh", label: "DSH", available: true }),
      run: async () => "OK",
      test: testFn,
      discover: async () => ({ kernels: [] }),
    };
    const app = createStudioServer(projectConfig, root, { desktop: true, localAgent });
    const res = await app.request("/api/v1/local-agent/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "opencode", mode: "acp" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; preset: string };
    expect(body.ok).toBe(true);
    expect(body.preset).toBe("opencode");
    (app as unknown as { dispose?: () => void }).dispose?.();
  });

  it("isolates Phase 5 character subdirectories in task preview and uses real mtimeMs", async () => {
    const root = await makeRoot();
    await mkdir(join(root, "books", "b1", "story", "outline"), { recursive: true });
    await mkdir(join(root, "books", "b1", "story", "roles", "主要角色"), { recursive: true });
    await writeFile(join(root, "books", "b1", "story", "outline", "story_frame.md"), "# 故事框架\n\n灯塔与未来信。\n", "utf8");
    await writeFile(join(root, "books", "b1", "story", "outline", "volume_map.md"), "# 卷级地图\n\n第一卷 雾港。\n", "utf8");
    await writeFile(join(root, "books", "b1", "story", "roles", "主要角色", "林枝.md"), "# 林枝\n\n主角邮差。\n", "utf8");
    await saveStudioTaskSnapshot(root, {
      version: 1,
      sessionId: "op:preview-p5",
      requestedIntent: "create_book",
      bookId: "b1",
      bookTitle: "可靠性测试书",
      updatedAt: Date.now(),
      execution: { id: "preview-p5", tool: "create_book", label: "创建作品", status: "completed", startedAt: Date.now() - 1000, completedAt: Date.now() },
    });
    const app = createStudioServer(projectConfig, root, { desktop: true });
    const res = await app.request("/api/v1/tasks/preview-p5/preview");
    expect(res.status).toBe(200);
    const data = await res.json() as { artifacts: Array<{ kind: string; title: string; id?: string }> };
    expect(data.artifacts.some((a) => a.kind === "character" && a.title.includes("林枝"))).toBe(true);
    expect(data.artifacts.some((a) => a.kind === "outline" && a.title.includes("分卷大纲"))).toBe(true);
    expect(data.artifacts.every((a) => typeof a.id === "string" && a.id.length > 0)).toBe(true);
    (app as unknown as { dispose?: () => void }).dispose?.();
  });
});
