import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadProjectConfig } from "@actalk/inkos-core";
import { expect, it } from "vitest";
import { createStudioServer } from "./server.js";
import type { LocalAgent } from "./local-agent.js";
import type { StudioTaskSnapshot } from "./task-store.js";

it.each(["model", "save"] as const)("tracks a script and recovers a %s failure after restart", async (failure) => {
  const root = await mkdtemp(join(tmpdir(), "yz-production-"));
  let app: ReturnType<typeof createStudioServer> | undefined;
  let unblock: () => void = () => undefined;
  try {
    const model = "mock-writer";
    await writeFile(join(root, "inkos.json"), JSON.stringify({
      name: "Production fixture", version: "0.1.0", language: "en",
      llm: { provider: "openai", service: "local-agent", model, defaultModel: model,
        services: [{ service: "local-agent", models: [model] }] },
    }));
    await mkdir(join(root, "books"));
    const config = await loadProjectConfig(root, { consumer: "studio", requireApiKey: false });
    expect(config.llm.service).toBe("local-agent");
    let calls = 0;
    const first = new Promise<void>((resolve) => { unblock = resolve; });
    const startApp = () => createStudioServer(config, root, { desktop: true, localAgent: {
      configure: async () => { throw new Error("The fixture must never configure an installed agent"); },
      status: async () => ({ configured: true, available: true, mode: "acp", preset: "custom" }),
      run: async () => {
        calls += 1;
        if (calls === 1) {
          await first;
          if (failure === "model") throw new Error("Fixture interrupted the first generation");
        }
        return "# The Lighthouse\n\n## Characters\n\n- Mara, a keeper\n\n## Script\n\nMara opens the shutters and sees a boat.";
      },
    } as LocalAgent });
    app = startApp();
    const post = (url: string, body: unknown) => app!.request(`/api/v1${url}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const { session } = await (await post("/sessions", { sessionKind: "script" })).json();
    const request = { sessionId: session.sessionId, sessionKind: "script", background: true, actionSource: "button",
      requestedIntent: "script_create", instruction: "Write an original story about a lighthouse keeper.",
      actionPayload: { scriptCreate: { title: "The Lighthouse", targetFormat: "general_script" } } };
    const response = await post("/agent", request);
    expect(response.status, await response.clone().text()).toBe(202);
    const { taskId } = await response.json();
    type Task = StudioTaskSnapshot & { live: boolean };
    const poll = async (test: (tasks: Task[]) => boolean) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const { tasks } = await (await app!.request("/api/v1/tasks")).json() as { tasks: Task[] };
        if (test(tasks)) return tasks;
        await delay(50);
      }
      throw new Error("Task state did not arrive");
    };
    await poll((tasks) => tasks.some((task) => task.execution.id === taskId && task.live));
    await poll((tasks) => tasks.some((task) => task.execution.id === taskId && task.execution.stages?.[0]?.status === "completed"));
    const preview = await (await app.request(`/api/v1/tasks/${taskId}/preview`)).json();
    expect(preview.artifacts.some((item: any) => item.title === "Script brief" && item.content.includes("The Lighthouse"))).toBe(true);
    expect((await post("/agent", request)).status).toBe(409);
    const scriptPath = join(root, "works", taskId, "source", "script.md");
    const manifestPath = join(root, "works", taskId, "work.json");
    const manifest = await readFile(manifestPath);
    if (failure === "save") await writeFile(manifestPath, "{");
    unblock();
    await poll((tasks) => tasks.some((task) => task.execution.id === taskId && task.execution.status === "error"));
    if (failure === "save") await writeFile(manifestPath, manifest);
    app.dispose();
    app = startApp();
    const retry = await post(`/tasks/${taskId}/retry`, { mode: "resume" });
    expect(retry.status, await retry.clone().text()).toBe(202);
    const tasks = await poll((items) => items.some((task) => task.execution.id !== taskId && task.execution.status === "completed"));
    const completed = tasks.find((task) => task.execution.status === "completed")!;
    const finalPreview = await (await app.request(`/api/v1/tasks/${completed.execution.id}/preview`)).json();
    expect(finalPreview.artifacts.some((item: any) => item.state === "saved" && item.content.includes("Mara opens"))).toBe(true);
    expect(await readFile(scriptPath, "utf-8")).toContain("Mara opens");
    expect(calls).toBe(failure === "save" ? 1 : 2);
  } finally {
    unblock();
    app?.dispose();
    await delay(100);
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
}, 20_000);
