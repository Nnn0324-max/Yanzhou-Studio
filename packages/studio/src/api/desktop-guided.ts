import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { executeEditTransaction, isNewLayoutBook, withGuidedBudget, type PipelineRunner, type StateManager } from "@actalk/inkos-core";
import type { Hono } from "hono";
import { buildStudioBookConfig } from "./book-create.js";
import { isSafeBookId } from "./safety.js";

type Action = "create" | "write" | "revise";
export interface LocalAgent {
  configure(input: { mode?: unknown; preset?: unknown; args?: unknown; model?: unknown }): Promise<unknown>;
  status(): Promise<unknown>;
  run(prompt: string): Promise<string>;
}
interface Job {
  action: Action;
  bookId: string;
  status: "running" | "done" | "error";
  requests: number;
  limit: number;
  error?: string;
}

const demoPlan = "一座海港只在退潮时收到未来来信。邮差找到一封给自己的信，必须在下一次涨潮前决定是否打开。";

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

async function saveJob(file: string, job: Job): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(job), "utf8");
  await rename(temp, file);
}

function numberInRange(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`请输入 ${min} 到 ${max} 之间的整数。`);
  }
  return value;
}

export function registerDesktopGuided(
  app: Hono,
  state: StateManager,
  root: string,
  makePipeline: (bookId: string) => Promise<PipelineRunner>,
  onUpdate: (bookId: string) => void,
  localAgent?: LocalAgent,
): void {
  const jobFile = join(root, ".desktop", "guided-job.json");
  let active: Job | null = null;

  if (localAgent) {
    app.get("/api/v1/desktop/agent", async (c) => c.json(await localAgent.status()));
    app.put("/api/v1/desktop/agent", async (c) => {
      if (active) return c.json({ error: "请等待创作任务完成后再更换内核。" }, 409);
      try { return c.json(await localAgent.configure(await c.req.json())); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 400); }
    });
  }

  app.all("/api/v1/desktop/drafts/:id/:num", async (c) => {
    const { id, num } = c.req.param();
    if (!isSafeBookId(id) || !/^[1-9][0-9]{0,5}$/.test(num)) return c.json({ error: "章节编号无效。" }, 400);
    const draft = join(root, ".inkos", "desktop-drafts", id, `${num}.md`);
    if (c.req.method === "GET") {
      const content = await readFile(draft, "utf8").catch(() => null);
      return c.json({ content });
    }
    if (c.req.method === "DELETE") {
      await rm(draft, { force: true });
      return c.json({ ok: true });
    }
    if (c.req.method === "PUT") {
      const { content } = await c.req.json<{ content?: unknown }>();
      if (typeof content !== "string" || Buffer.byteLength(content) > 2_000_000) return c.json({ error: "草稿内容无效或过大。" }, 400);
      const temporary = `${draft}.${randomUUID()}.tmp`;
      await mkdir(join(draft, ".."), { recursive: true });
      await writeFile(temporary, content, "utf8");
      await rename(temporary, draft);
      return c.json({ ok: true });
    }
    return c.notFound();
  });

  app.get("/api/v1/desktop/guided", async (c) => {
    if (active) return c.json({ job: active });
    const job = await readFile(jobFile, "utf8").then((raw) => JSON.parse(raw) as Job).catch(() => null);
    if (job?.status === "running") {
      job.status = "error";
      job.error = "上次运行在关闭时中断。先查看已经保存的章节，再选择继续。";
    }
    return c.json({ job });
  });

  app.get("/api/v1/desktop/guided/:id", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) return c.json({ error: "作品编号无效。" }, 400);
    const demo = await exists(join(state.bookDir(id), ".desktop-demo"));
    const agent = await exists(join(state.bookDir(id), ".desktop-agent"));
    const story = join(state.bookDir(id), "story");
    const planFile = await isNewLayoutBook(state.bookDir(id)) ? join(story, "outline", "story_frame.md") : join(story, "story_bible.md");
    const plan = await readFile(planFile, "utf8").catch(() => null);
    const review = agent ? await readFile(join(story, "agent_review.md"), "utf8").catch(() => null) : null;
    return c.json({ demo, agent, review, plan });
  });

  app.post("/api/v1/desktop/guided", async (c) => {
    if (active) return c.json({ error: "已有创作任务在运行。" }, 409);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    try {
      const action = body.action;
      if (action !== "create" && action !== "write" && action !== "revise") throw new Error("请选择创作操作。");
      const limit = numberInRange(body.limit, 1, 500);
      const now = new Date().toISOString();
      const idea = typeof body.idea === "string" ? body.idea.trim().slice(0, 4000) : "";
      const demo = body.demo === true;
      const useAgent = !demo && body.engine === "agent";
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 80) : "";
      if (action === "create" && !demo && (!title || !idea)) throw new Error("请填写书名和故事创意。");
      const book = action === "create" ? buildStudioBookConfig({
        title: demo ? `演练·${title || "退潮收信人"}` : title,
        genre: typeof body.genre === "string" && /^[a-z-]+$/.test(body.genre) ? body.genre : "other",
        language: "zh",
        chapterWordCount: numberInRange(body.words, 1000, 12000),
        targetChapters: numberInRange(body.target, 1, 1000),
      }, now) : null;
      const id = book?.id ?? body.bookId;
      if (!isSafeBookId(id) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)) throw new Error("书名不能用于创建作品目录，请换一个书名。");
      if (active) return c.json({ error: "已有创作任务在运行。" }, 409);
      const job: Job = { action, bookId: id, status: "running", requests: 0, limit };
      const budget = { used: 0, limit };
      active = job;

      void (async () => {
        try {
          await saveJob(jobFile, job);
          await withGuidedBudget(budget, async () => {
            const agentText = async (prompt: string) => {
              if (!localAgent) throw new Error("本机 Agent 不可用。");
              if (budget.used >= budget.limit) throw new Error("已达到本次 Agent 调用上限。请调整上限后继续。");
              budget.used += 1;
              return localAgent.run(`${prompt}\n\n只返回所要求的中文文本。不要运行命令、使用工具或修改文件。`);
            };
            const dir = state.bookDir(id);
            const story = join(dir, "story");
            if (book) {
              if (await exists(dir)) throw new Error("同名作品已存在，请打开已有作品或换个书名。");
              if (demo || useAgent) {
                const plan = demo ? `# 演练剧情规划\n\n${demoPlan}\n\n第一章：发现来信。\n第二章：查找寄件人。\n第三章：作出选择。\n` : await agentText(`为小说《${book.title}》制定剧情与章节规划。题材：${book.genre}。章节目标：${book.targetChapters}。每章约 ${book.chapterWordCount} 字。创意：${idea}`);
                const stage = join(state.booksDir, `.tmp-demo-${randomUUID()}`);
                await mkdir(join(stage, "story"), { recursive: true });
                await writeFile(join(stage, demo ? ".desktop-demo" : ".desktop-agent"), "1");
                await writeFile(join(stage, "story", "story_bible.md"), plan, "utf8");
                await writeFile(join(stage, "story", "book_rules.md"), demo ? "# 演练规则\n\n退潮揭示来信，涨潮封存线索。\n" : `# 创作要求\n\n${idea}\n`, "utf8");
                await state.saveBookConfigAt(stage, book);
                await state.saveChapterIndexAt(stage, []);
                await rename(stage, dir);
                return;
              }
              await (await makePipeline(id)).initBook(book, { externalContext: idea });
              return;
            }

            const stored = await state.loadBookConfig(id);
            const index = await state.loadChapterIndex(id);
            const last = index.at(-1);
            if (action === "write" && (last?.number ?? 0) >= stored.targetChapters) throw new Error("已达到章节目标。可到作品设置调整目标。");
            if (action === "revise" && !last) throw new Error("请先生成章节。");
            if (await exists(join(dir, ".desktop-agent"))) {
              const plan = await readFile(join(story, "story_bible.md"), "utf8");
              const prefix = `小说《${stored.title}》。规划：\n${plan.slice(0, 6000)}\n`;
              const release = await state.acquireBookLock(id);
              try {
                const chaptersDir = join(dir, "chapters");
                const lastFile = last ? join(chaptersDir, `${String(last.number).padStart(4, "0")}_agent.md`) : undefined;
                const previous = lastFile ? await readFile(lastFile, "utf8") : "";
                if (action === "write") {
                  if (budget.limit < 2) throw new Error("生成和审阅需要 2 次 Agent 调用。请提高上限。");
                  const number = (last?.number ?? 0) + 1;
                  const title = `第 ${number} 章`;
                  const chapter = await agentText(`${prefix}\n请撰写${title}，目标 ${stored.chapterWordCount} 字。上一章结尾：\n${previous.slice(-4000)}\n返回小说正文，第一行为 Markdown 章节标题。`);
                  await writeFile(join(chaptersDir, `${String(number).padStart(4, "0")}_agent.md`), chapter, { flag: "wx", encoding: "utf8" });
                  await state.saveChapterIndex(id, [...index, { number, title, status: "ready-for-review", wordCount: chapter.length, createdAt: now, updatedAt: now, auditIssues: [], lengthWarnings: [] }]);
                  await rm(join(story, "agent_review.md"), { force: true });
                  const audit = await agentText(`${prefix}\n审阅${title}，指出连贯性问题和可执行修改意见。\n${chapter.slice(0, 12000)}`);
                  await writeFile(join(story, "agent_review.md"), audit, "utf8");
                } else if (last) {
                  const review = await readFile(join(story, "agent_review.md"), "utf8").catch(() => "");
                  const rewritten = await agentText(`${prefix}\n根据审阅意见润色原章节，维持剧情连贯并返回完整章节。\n意见：${review.slice(0, 1800)}\n原章：\n${previous.slice(0, 14000)}`);
                  await executeEditTransaction(state, { kind: "chapter-replace", bookId: id, chapterNumber: last.number, fullText: rewritten, versionSource: "manual" });
                }
              } finally {
                await release();
              }
              return;
            }
            if (!await exists(join(dir, ".desktop-demo"))) {
              const pipeline = await makePipeline(id);
              if (action === "write") await pipeline.writeNextChapter(id);
              else await pipeline.reviseDraft(id, last!.number, "polish");
              return;
            }

            const release = await state.acquireBookLock(id);
            try {
              if (action === "write") {
                const num = (last?.number ?? 0) + 1;
                const title = ["潮线之外", "无邮戳的地址", "日出前的回信"][num - 1] ?? `潮声 ${num}`;
                const prose = ["退潮铃敲响时，林枝在六码线外发现了一只干燥的信封。寄信人栏写着她的名字，日期却是明天。她抬头望向灯塔，第一次注意到灯光在倒着数。", "林枝循着无邮戳的地址走到废弃灯塔。楼梯拐角有一枚还带着温度的铜制钥匙，刻痕正好能拼成信封背面的数字。", "天色亮起来时，林枝没有打开未来的信。她写下自己的决定，把回信投进空邮筒。潮水没收了最后一道脚印。"];
                await writeFile(join(dir, "chapters", `${String(num).padStart(4, "0")}_demo.md`), `# 第${num}章 ${title}\n\n${prose[(num - 1) % prose.length]}\n`, "utf8");
                await state.saveChapterIndex(id, [...index, { number: num, title, status: "ready-for-review", wordCount: prose[(num - 1) % prose.length]!.length, createdAt: now, updatedAt: now, auditIssues: [], lengthWarnings: [] }]);
                await writeFile(join(story, "demo_review.md"), "# 模拟审阅\n\n线索与退潮收信规则一致。可在结尾加入人物动作，强化悬念。\n", "utf8");
              } else if (last) {
                const file = join(dir, "chapters", `${String(last.number).padStart(4, "0")}_demo.md`);
                const content = await readFile(file, "utf8");
                await executeEditTransaction(state, {
                  kind: "chapter-replace", bookId: id, chapterNumber: last.number,
                  fullText: `${content.trimEnd()}\n\n她把信折好，才发现掌心留了一道浅浅的墨痕。\n`, versionSource: "manual",
                });
              }
            } finally {
              await release();
            }
          });
          job.status = "done";
          onUpdate(id);
        } catch (error) {
          job.status = "error";
          job.error = error instanceof Error ? error.message : String(error);
        } finally {
          job.requests = budget.used;
          await saveJob(jobFile, job).catch((error) => console.error("无法保存创作任务状态", error));
          active = null;
        }
      })();
      return c.json({ job }, 202);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });
}
