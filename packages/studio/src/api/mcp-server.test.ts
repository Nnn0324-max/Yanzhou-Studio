import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAgent } from "./local-agent.js";
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  registerMcpRoutes,
} from "./mcp-server.js";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

function createMockLocalAgent(): LocalAgent {
  const state = {
    preset: "codex",
    mode: "app-server",
    model: "gpt-5-codex",
  };
  return {
    configure: vi.fn(async (input) => {
      if (typeof input.preset === "string") state.preset = input.preset;
      if (typeof input.mode === "string") state.mode = input.mode;
      if (typeof input.model === "string") state.model = input.model;
      return { configured: true, preset: state.preset, mode: state.mode, model: state.model };
    }),
    status: vi.fn(async () => ({
      configured: true,
      available: true,
      preset: state.preset,
      label: "Codex CLI",
      mode: state.mode,
      model: state.model,
      version: "1.2.3",
      reasoningOptions: ["low", "medium", "high"],
      reasoningDefault: "medium",
      models: [{ id: "gpt-5-codex", name: "GPT-5 Codex" }],
      capabilities: {
        supportsStreaming: true,
        supportsUsage: true,
        supportsQuota: true,
        supportsReasoningEffort: true,
      },
      quota: {
        supported: true,
        source: "kernel",
        plan: "pro",
        remaining: 80,
        limit: 100,
        accountId: "secret-account-id",
        email: "user@example.com",
        token: "secret-token",
      } as unknown as NonNullable<Awaited<ReturnType<LocalAgent["status"]>>["quota"]>,
    })),
    discover: vi.fn(async () => ({
      kernels: [
        {
          id: "codex",
          label: "Codex",
          available: true,
          modes: ["app-server", "cli"],
          recommendedMode: "app-server",
        },
        {
          id: "claude",
          label: "Claude Code",
          available: false,
          modes: ["cli"],
        },
      ],
    })),
    getQuota: vi.fn(async () => ({
      supported: true,
      source: "kernel",
      plan: "pro",
      remaining: 75,
      limit: 100,
      accountId: "acct-should-not-leak",
      email: "hidden@example.com",
      token: "tok-should-not-leak",
      apiKey: "key-should-not-leak",
      windows: [
        {
          label: "5h",
          used: 25,
          limit: 100,
          remaining: 75,
          accountId: "nested-secret-account",
        },
      ],
    } as unknown as Awaited<ReturnType<NonNullable<LocalAgent["getQuota"]>>>)),
    run: vi.fn(async (prompt: string) => `Echo: ${prompt}`),
    runDetailed: vi.fn(async (prompt: string, options) => ({
      content: `Result for: ${prompt}`,
      model: options?.model ?? state.model,
      kernel: state.preset,
      stopReason: "end_turn",
      usage: { promptTokens: 12, completionTokens: 24, totalTokens: 36, source: "kernel" as const },
      reasoning: {
        requested: options?.reasoningEffort ?? "medium",
        supported: true,
        applied: options?.reasoningEffort ?? "medium",
        options: ["low", "medium", "high"],
      },
    })),
  };
}

interface RpcBody {
  jsonrpc: "2.0";
  id?: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

async function callRpc(app: Hono, payload: unknown): Promise<{ status: number; body: RpcBody | null }> {
  const res = await app.request("/api/v1/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  if (res.status === 202) {
    return { status: 202, body: null };
  }
  const body = (await res.json()) as RpcBody;
  return { status: res.status, body };
}

async function callTool(app: Hono, name: string, args: Record<string, unknown> = {}) {
  const { body } = await callRpc(app, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  expect(body?.error).toBeUndefined();
  const result = body?.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  return {
    isError: Boolean(result.isError),
    data: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
  };
}

describe("Yanzhou Studio MCP server", () => {
  let root: string;
  let app: Hono;
  let localAgent: LocalAgent;
  let onConfigured: ReturnType<typeof vi.fn>;
  let onBookMutated: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yanzhou-mcp-test-"));
    const bookDir = join(root, "books", "demo-book");
    await mkdir(join(bookDir, "chapters"), { recursive: true });
    await mkdir(join(bookDir, "story", "outline"), { recursive: true });
    await mkdir(join(root, ".inkos", "tasks"), { recursive: true });

    await writeFile(
      join(bookDir, "book.json"),
      JSON.stringify({ id: "demo-book", title: "测试长篇", genre: "fantasy", status: "writing" }, null, 2),
      "utf-8",
    );
    await writeFile(join(bookDir, "chapters", "0001_开篇.md"), "# 第一章 开篇\n\n夜色沉沉。", "utf-8");
    await writeFile(
      join(bookDir, "chapters", "index.json"),
      JSON.stringify([{ number: 1, title: "开篇", status: "ready-for-review", wordCount: 12 }], null, 2),
      "utf-8",
    );
    await writeFile(join(bookDir, "story", "current_focus.md"), "聚焦主角入城。", "utf-8");
    await writeFile(join(bookDir, "story", "current_state.md"), "主角身受轻伤。", "utf-8");
    await writeFile(join(bookDir, "story", "pending_hooks.md"), "- 古玉来历未明", "utf-8");
    await writeFile(join(bookDir, "story", "outline", "volume_map.md"), "第一卷：风起云涌", "utf-8");
    await writeFile(
      join(root, ".inkos", "tasks", "session-1.json"),
      JSON.stringify({
        version: 1,
        sessionId: "session-1",
        requestedIntent: "write_chapter",
        bookId: "demo-book",
        bookTitle: "测试长篇",
        updatedAt: 1700000000000,
        execution: {
          id: "task-1",
          tool: "write_next",
          label: "续写下一章",
          status: "completed",
          startedAt: 1699999990000,
          completedAt: 1700000000000,
        },
      }, null, 2),
      "utf-8",
    );

    localAgent = createMockLocalAgent();
    onConfigured = vi.fn();
    onBookMutated = vi.fn();
    app = new Hono();
    registerMcpRoutes(app, {
      root,
      localAgent,
      onLocalAgentConfigured: onConfigured,
      onBookMutated,
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("exposes GET /api/v1/mcp/info with metadata, capabilities, and client configs", async () => {
    const res = await app.request("/api/v1/mcp/info");
    expect(res.status).toBe(200);
    const info = await res.json() as Record<string, unknown>;
    expect(info.name).toBe(MCP_SERVER_NAME);
    expect(info.version).toBe(MCP_SERVER_VERSION);
    expect(info.endpointPath).toBe("/api/v1/mcp");
    expect(info.localAgentAvailable).toBe(true);
    expect(info.tools).toHaveLength(14);
    expect(info.resources).toHaveLength(3);
    expect(info.resourceTemplates).toHaveLength(3);
    expect(info.prompts).toHaveLength(3);
    const configs = info.clientConfigs as Record<string, unknown>;
    expect(Object.keys(configs).sort()).toEqual(["antigravity", "claudeDesktop", "cursor", "opencode"]);
  });

  it("supports initialize, notifications/initialized (202), ping, and tools/list", async () => {
    const initNew = await callRpc(app, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(initNew.status).toBe(200);
    expect(initNew.body?.result).toMatchObject({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "yanzhou-studio-mcp", version: "1.7.0" },
      capabilities: { tools: {}, resources: {}, prompts: {} },
    });

    const initOld = await callRpc(app, {
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    expect((initOld.body?.result as { protocolVersion: string }).protocolVersion).toBe("2024-11-05");

    const notified = await callRpc(app, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notified.status).toBe(202);
    expect(notified.body).toBeNull();

    const ping = await callRpc(app, { jsonrpc: "2.0", id: 3, method: "ping" });
    expect(ping.body?.result).toEqual({});

    const tools = await callRpc(app, { jsonrpc: "2.0", id: 4, method: "tools/list" });
    expect((tools.body?.result as { tools: unknown[] }).tools).toHaveLength(14);
  });

  it("lists books, reads book detail, reads chapter with SHA-256, and enforces save conflict protection", async () => {
    const books = await callTool(app, "yanzhou_list_books");
    expect(books.isError).toBe(false);
    expect(books.data.count).toBe(1);
    expect((books.data.books as Array<{ id: string; chapterCount: number }>)[0]).toMatchObject({
      id: "demo-book",
      chapterCount: 1,
    });

    const detail = await callTool(app, "yanzhou_get_book", { bookId: "demo-book" });
    expect(detail.isError).toBe(false);
    expect((detail.data.book as { title: string }).title).toBe("测试长篇");
    expect(detail.data.chapters).toHaveLength(1);

    const ch = await callTool(app, "yanzhou_read_chapter", { bookId: "demo-book", chapterNumber: 1 });
    expect(ch.isError).toBe(false);
    const initialHash = ch.data.sha256 as string;
    expect(initialHash).toBe(sha256(ch.data.content as string));

    // Conflict rejection
    const conflict = await callTool(app, "yanzhou_save_chapter", {
      bookId: "demo-book",
      chapterNumber: 1,
      content: "new content",
      expectedHash: "deadbeef",
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.data.code).toBe("CHAPTER_CONFLICT");

    // Matching hash succeeds
    const updatedContent = "# 第一章 开篇\n\n风雪夜归人。";
    const saved = await callTool(app, "yanzhou_save_chapter", {
      bookId: "demo-book",
      chapterNumber: 1,
      content: updatedContent,
      expectedHash: initialHash,
    });
    expect(saved.isError).toBe(false);
    expect(saved.data.sha256).toBe(sha256(updatedContent));
    expect(onBookMutated).toHaveBeenCalledWith("demo-book");

    const diskContent = await readFile(join(root, "books", "demo-book", "chapters", "0001_开篇.md"), "utf-8");
    expect(diskContent).toBe(updatedContent);
  });

  it("handles truth files and strictly blocks path traversal and unsafe bookId", async () => {
    const listed = await callTool(app, "yanzhou_list_truth_files", { bookId: "demo-book" });
    expect(listed.isError).toBe(false);
    expect((listed.data.files as Array<{ path: string }>).map((f) => f.path)).toContain("outline/volume_map.md");

    const readOk = await callTool(app, "yanzhou_read_truth_file", {
      bookId: "demo-book",
      fileName: "outline/volume_map.md",
    });
    expect(readOk.isError).toBe(false);
    expect(readOk.data.content).toBe("第一卷：风起云涌");

    const saved = await callTool(app, "yanzhou_save_truth_file", {
      bookId: "demo-book",
      fileName: "notes/clues.md",
      content: "线索一：铜镜裂纹",
    });
    expect(saved.isError).toBe(false);
    expect(await readFile(join(root, "books", "demo-book", "story", "notes", "clues.md"), "utf-8")).toBe("线索一：铜镜裂纹");

    for (const badPath of ["../book.json", "../../inkos.json", "outline/../../book.json", "/etc/passwd", "C:\\Windows\\win.ini"]) {
      const badRead = await callTool(app, "yanzhou_read_truth_file", { bookId: "demo-book", fileName: badPath });
      expect(badRead.isError).toBe(true);
      const badWrite = await callTool(app, "yanzhou_save_truth_file", { bookId: "demo-book", fileName: badPath, content: "x" });
      expect(badWrite.isError).toBe(true);
    }

    const badBook = await callTool(app, "yanzhou_get_book", { bookId: "../escape" });
    expect(badBook.isError).toBe(true);
    expect(badBook.data.code).toBe("INVALID_BOOK_ID");
  });

  it("lists and fetches persisted studio tasks", async () => {
    const listed = await callTool(app, "yanzhou_list_tasks");
    expect(listed.isError).toBe(false);
    expect(listed.data.total).toBe(1);

    const task = await callTool(app, "yanzhou_get_task", { taskId: "task-1" });
    expect(task.isError).toBe(false);
    expect((task.data.execution as { label: string }).label).toBe("续写下一章");

    const missing = await callTool(app, "yanzhou_get_task", { taskId: "no-such-task" });
    expect(missing.isError).toBe(true);
    expect(missing.data.code).toBe("TASK_NOT_FOUND");
  });

  it("supports local-agent discover, status, configure, sanitized quota, and run", async () => {
    const discovered = await callTool(app, "yanzhou_local_agent_discover", { refresh: true });
    expect(discovered.isError).toBe(false);
    expect(discovered.data.count).toBe(2);

    const status = await callTool(app, "yanzhou_local_agent_status");
    expect(status.isError).toBe(false);
    expect(status.data.preset).toBe("codex");
    expect(JSON.stringify(status.data)).not.toContain("secret-account-id");
    expect(JSON.stringify(status.data)).not.toContain("user@example.com");
    expect(JSON.stringify(status.data)).not.toContain("secret-token");

    const configured = await callTool(app, "yanzhou_local_agent_configure", {
      preset: "opencode",
      mode: "cli",
      model: "claude-sonnet",
    });
    expect(configured.isError).toBe(false);
    expect(onConfigured).toHaveBeenCalledTimes(1);
    expect((configured.data.status as { preset: string; model: string }).preset).toBe("opencode");
    expect((configured.data.status as { model: string }).model).toBe("claude-sonnet");

    const quota = await callTool(app, "yanzhou_local_agent_quota", { refresh: true });
    expect(quota.isError).toBe(false);
    expect(quota.data.remaining).toBe(75);
    const quotaRaw = JSON.stringify(quota.data);
    expect(quotaRaw).not.toContain("acct-should-not-leak");
    expect(quotaRaw).not.toContain("hidden@example.com");
    expect(quotaRaw).not.toContain("tok-should-not-leak");
    expect(quotaRaw).not.toContain("key-should-not-leak");
    expect(quotaRaw).not.toContain("nested-secret-account");

    const ran = await callTool(app, "yanzhou_local_agent_run", {
      prompt: "写一段雨夜开场",
      reasoningEffort: "high",
      timeoutMs: 5000,
    });
    expect(ran.isError).toBe(false);
    expect(ran.data).toMatchObject({
      content: "Result for: 写一段雨夜开场",
      kernel: "opencode",
      mode: "cli",
      stopReason: "end_turn",
    });
    expect((ran.data.usage as { totalTokens: number }).totalTokens).toBe(36);
  });

  it("reads static and templated resources and resolves all prompts", async () => {
    const resList = await callRpc(app, { jsonrpc: "2.0", id: 10, method: "resources/list" });
    expect((resList.body?.result as { resources: unknown[] }).resources).toHaveLength(3);

    const tplList = await callRpc(app, { jsonrpc: "2.0", id: 11, method: "resources/templates/list" });
    expect((tplList.body?.result as { resourceTemplates: unknown[] }).resourceTemplates).toHaveLength(3);

    const booksRes = await callRpc(app, {
      jsonrpc: "2.0",
      id: 12,
      method: "resources/read",
      params: { uri: "yanzhou://books" },
    });
    expect(booksRes.body?.error).toBeUndefined();

    const chapterRes = await callRpc(app, {
      jsonrpc: "2.0",
      id: 13,
      method: "resources/read",
      params: { uri: "yanzhou://books/demo-book/chapters/1" },
    });
    const chapterText = (chapterRes.body?.result as { contents: Array<{ text: string }> }).contents[0]!.text;
    expect(chapterText).toContain("夜色沉沉");

    const truthRes = await callRpc(app, {
      jsonrpc: "2.0",
      id: 14,
      method: "resources/read",
      params: { uri: "yanzhou://books/demo-book/truth/outline/volume_map.md" },
    });
    const truthText = (truthRes.body?.result as { contents: Array<{ text: string }> }).contents[0]!.text;
    expect(truthText).toBe("第一卷：风起云涌");

    const missingRes = await callRpc(app, {
      jsonrpc: "2.0",
      id: 15,
      method: "resources/read",
      params: { uri: "yanzhou://books/demo-book/chapters/999" },
    });
    expect(missingRes.body?.error?.code).toBe(-32002);

    const promptsList = await callRpc(app, { jsonrpc: "2.0", id: 16, method: "prompts/list" });
    expect((promptsList.body?.result as { prompts: unknown[] }).prompts).toHaveLength(3);

    const polish = await callRpc(app, {
      jsonrpc: "2.0",
      id: 17,
      method: "prompts/get",
      params: { name: "polish-chapter", arguments: { bookId: "demo-book", chapterNumber: 1, style: "冷峻" } },
    });
    expect((polish.body?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text).toContain("冷峻");

    const cont = await callRpc(app, {
      jsonrpc: "2.0",
      id: 18,
      method: "prompts/get",
      params: { name: "continue-chapter", arguments: { bookId: "demo-book", instruction: "引入神秘来客" } },
    });
    expect((cont.body?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text).toContain("引入神秘来客");

    const check = await callRpc(app, {
      jsonrpc: "2.0",
      id: 19,
      method: "prompts/get",
      params: { name: "check-consistency", arguments: { bookId: "demo-book", chapterNumber: 1 } },
    });
    expect((check.body?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text).toContain("古玉来历未明");

    const badPrompt = await callRpc(app, {
      jsonrpc: "2.0",
      id: 20,
      method: "prompts/get",
      params: { name: "polish-chapter", arguments: { bookId: "demo-book" } },
    });
    expect(badPrompt.body?.error?.code).toBe(-32602);
  });

  it("returns proper JSON-RPC error codes for parse errors, invalid requests, unknown methods, and unknown tools", async () => {
    const parseErr = await callRpc(app, "{not valid json");
    expect(parseErr.body?.error?.code).toBe(-32700);

    const invalidReq = await callRpc(app, { foo: "bar" });
    expect(invalidReq.body?.error?.code).toBe(-32600);

    const methodNotFound = await callRpc(app, { jsonrpc: "2.0", id: 1, method: "nope/method" });
    expect(methodNotFound.body?.error?.code).toBe(-32601);

    const unknownTool = await callRpc(app, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "no_such_tool", arguments: {} },
    });
    expect(unknownTool.body?.error?.code).toBe(-32601);
  });
});
