import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCompletion, createLLMClient, loadProjectConfig } from "@actalk/inkos-core";
import { createStudioServer } from "./server.js";
import type { LocalAgent } from "./local-agent.js";

const projectConfig = {
  name: "local-agent-test",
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
};

describe("local-agent model service", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "yanzhou-local-agent-"));
    await writeFile(join(root, "inkos.json"), JSON.stringify(projectConfig, null, 2), "utf8");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("registers, activates and probes the local agent as a model service", async () => {
    const run = vi.fn(async (prompt: string) => `OK:${prompt.slice(0, 8)}`);
    const localAgent: LocalAgent = {
      configure: vi.fn(async (input) => ({ configured: true, preset: input.preset, mode: input.mode })),
      status: vi.fn(async () => ({
        configured: true,
        mode: "acp",
        preset: "dsh",
        label: "DeepSeek Harness（DSH）",
        available: true,
      })),
      discover: vi.fn(async () => ({
        kernels: [{
          id: "dsh",
          label: "DeepSeek Harness（DSH）",
          available: true,
          command: "C:\\DSH\\DeepSeek Harness.exe",
          modes: ["acp", "cli"],
          recommendedMode: "acp",
          supportsModel: true,
          recommended: true,
        }],
      })),
      run,
      test: vi.fn(async () => ({ ok: true, text: "OK" })),
    };
    const app = createStudioServer(projectConfig as never, root, { desktop: true, localAgent });

    const services = await app.request("/api/v1/services");
    expect(services.status).toBe(200);
    const servicesBody = await services.json() as { services: Array<Record<string, unknown>> };
    expect(servicesBody.services[0]).toMatchObject({
      service: "local-agent",
      label: "本机 Agent 内核",
      connected: true,
      apiKeyOptional: true,
    });

    const info = await app.request("/api/v1/local-agent");
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({
      service: "local-agent",
      active: false,
      status: { configured: true, preset: "dsh" },
      kernels: [{ id: "dsh", recommendedMode: "acp" }],
    });

    const configured = await app.request("/api/v1/local-agent", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "dsh", mode: "acp" }),
    });
    expect(configured.status).toBe(200);
    expect(await configured.json()).toMatchObject({ configured: true, activated: true });

    const raw = JSON.parse(await readFile(join(root, "inkos.json"), "utf8")) as {
      llm: { service: string; provider: string; baseUrl: string; model: string; defaultModel: string; services: Array<Record<string, unknown>> };
    };
    expect(raw.llm.service).toBe("local-agent");
    expect(raw.llm.provider).toBe("custom");
    expect(raw.llm.model).toBe("auto");
    expect(raw.llm.defaultModel).toBe("auto");
    expect(raw.llm.baseUrl).toBe("http://127.0.0.1:9/v1");
    expect(raw.llm.services.some((entry) => entry.service === "local-agent")).toBe(true);

    const project = await app.request("/api/v1/project");
    expect(await project.json()).toMatchObject({ provider: "custom", model: "auto" });

    const models = await app.request("/api/v1/services/models");
    const modelsBody = await models.json() as { groups: Array<{ service: string; models: Array<{ id: string }> }> };
    expect(modelsBody.groups[0]).toMatchObject({ service: "local-agent" });
    expect(modelsBody.groups[0]?.models[0]?.id).toBe("auto");

    const probe = await app.request("/api/v1/local-agent/test", { method: "POST" });
    expect(probe.status).toBe(200);
    expect(await probe.json()).toMatchObject({ ok: true, text: "OK" });

    const serviceProbe = await app.request("/api/v1/services/local-agent/test", { method: "POST" });
    expect(serviceProbe.status).toBe(200);
    expect(await serviceProbe.json()).toMatchObject({
      ok: true,
      selectedModel: "auto",
      models: expect.arrayContaining([expect.objectContaining({ id: "auto" })]),
    });

    const loaded = await loadProjectConfig(root, { consumer: "studio", requireApiKey: false });
    expect(loaded.llm.service).toBe("local-agent");
    const result = await chatCompletion(createLLMClient(loaded.llm), "auto", [
      { role: "user", content: "写一句测试正文。" },
    ]);
    expect(result.content).toContain("OK:");
    expect(run).toHaveBeenCalledWith(expect.stringContaining("写一句测试正文。"), expect.anything());
  });

  it("persists and clears desktop chapter edit drafts", async () => {
    const app = createStudioServer(projectConfig as never, root, { desktop: true });
    const missing = await app.request("/api/v1/desktop/drafts/legacy-harbor/2");
    expect(await missing.json()).toMatchObject({ content: null });

    const saved = await app.request("/api/v1/desktop/drafts/legacy-harbor/2", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# 第二章\n\n草稿内容。" }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true });

    const loaded = await app.request("/api/v1/desktop/drafts/legacy-harbor/2");
    expect(await loaded.json()).toMatchObject({ content: "# 第二章\n\n草稿内容。" });

    const cleared = await app.request("/api/v1/desktop/drafts/legacy-harbor/2", { method: "DELETE" });
    expect(await cleared.json()).toMatchObject({ ok: true });
    const afterClear = await app.request("/api/v1/desktop/drafts/legacy-harbor/2");
    expect(await afterClear.json()).toMatchObject({ content: null });
  });

  it("lets a local agent propose a new book through chat even when the card text contains 失败", async () => {
    let calls = 0;
    const localAgent: LocalAgent = {
      configure: vi.fn(async () => ({ configured: true })),
      status: vi.fn(async () => ({
        configured: true,
        mode: "acp",
        preset: "dsh",
        label: "DeepSeek Harness（DSH）",
        available: true,
      })),
      discover: vi.fn(async () => ({ kernels: [] })),
      run: vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return JSON.stringify({
            tool: "propose_action",
            arguments: {
              action: "create_book",
              title: "潮汐邮局",
              summary: "确认创建《潮汐邮局》。主角第一次调查失败，但仍决定追查未来来信。",
              instruction: "创建都市悬疑小说《潮汐邮局》，目标 1 章，每章 1000 字。",
              createBook: {
                title: "潮汐邮局",
                genre: "urban",
                platform: "other",
                targetChapters: 1,
                chapterWordCount: 1000,
                language: "zh",
              },
            },
          });
        }
        return "确认卡已经准备好，请确认后开始创作。";
      }),
      test: vi.fn(async () => ({ ok: true, text: "OK" })),
    };
    const app = createStudioServer(projectConfig as never, root, { desktop: true, localAgent });
    const activated = await app.request("/api/v1/local-agent", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "dsh", mode: "acp" }),
    });
    expect(activated.status).toBe(200);
    const sessionRes = await app.request("/api/v1/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookId: null, sessionKind: "book-create" }),
    });
    const sessionBody = await sessionRes.json() as { session?: { sessionId?: string } };
    const sessionId = sessionBody.session?.sessionId;
    expect(sessionId).toBeTruthy();

    const agentRes = await app.request("/api/v1/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instruction: "请帮我创建《潮汐邮局》，都市悬疑，目标 1 章，每章 1000 字。",
        sessionId,
        sessionKind: "book-create",
        actionSource: "free-text",
      }),
    });
    const body = await agentRes.json() as {
      error?: { code?: string; message?: string };
      response?: string;
      details?: { toolExecutions?: Array<{ tool?: string; status?: string; details?: Record<string, unknown> }> };
    };
    expect(body.error?.code).not.toBe("AGENT_ACTION_NOT_EXECUTED");
    expect(agentRes.status).toBe(200);
    const proposal = body.details?.toolExecutions?.find((exec) => exec.tool === "propose_action");
    expect(proposal?.status).toBe("completed");
    expect(proposal?.details).toMatchObject({
      kind: "proposed_action",
      action: "create_book",
      targetSessionKind: "book-create",
      actionPayload: {
        createBook: {
          title: "潮汐邮局",
          targetChapters: 1,
          chapterWordCount: 1000,
        },
      },
    });
    expect(calls).toBeGreaterThanOrEqual(1);
  });
});
