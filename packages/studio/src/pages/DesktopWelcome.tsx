import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, FlaskConical, PenLine, Settings2 } from "lucide-react";
import { fetchJson, postApi, putApi, useApi } from "../hooks/use-api";

interface Book { id: string; title: string; chaptersWritten: number; }
interface BookDetail { config?: { targetChapters?: number }; chapters?: { number: number; title: string; status: string }[]; }
interface Job { action: string; bookId: string; status: "running" | "done" | "error"; requests: number; limit: number; error?: string; }

const field = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm";
const primary = "inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50";
const secondary = "inline-flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm hover:bg-muted disabled:opacity-50";

export function DesktopWelcome({ onAdvanced, onServices, onBook, onChapter }: {
  onAdvanced: () => void;
  onServices: () => void;
  onBook: (id: string) => void;
  onChapter: (id: string, chapter: number) => void;
}) {
  const [title, setTitle] = useState("");
  const [idea, setIdea] = useState("");
  const [genre, setGenre] = useState("other");
  const [target, setTarget] = useState(3);
  const [words, setWords] = useState(2000);
  const [limit, setLimit] = useState(75);
  const [rateIn, setRateIn] = useState(0);
  const [rateOut, setRateOut] = useState(0);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("deepseek-v4-flash");
  const [engine, setEngine] = useState("api");
  const [agentMode, setAgentMode] = useState("cli");
  const [agentPreset, setAgentPreset] = useState("codex");
  const [agentArgs, setAgentArgs] = useState("[]");
  const [agentModel, setAgentModel] = useState("");
  const [showSetup, setShowSetup] = useState(false);
  const [bookId, setBookId] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState("");
  const { data: library, refetch: refreshBooks } = useApi<{ books: Book[] }>("/books");
  const { data: detail, refetch: refreshDetail } = useApi<BookDetail>(bookId ? `/books/${encodeURIComponent(bookId)}` : "");
  const { data: demo, refetch: refreshPlan } = useApi<{ demo: boolean; agent: boolean; plan?: string; review?: string }>(bookId ? `/desktop/guided/${encodeURIComponent(bookId)}` : "");
  const { data: agent, refetch: refreshAgent } = useApi<{ configured: boolean; mode?: string; preset?: string }>("/desktop/agent");
  const { data: services, refetch: refreshServices } = useApi<{ services?: { id?: string; service?: string; connected?: boolean }[] }>("/services");
  const readyModel = services?.services?.some((service) => service.connected);
  const busy = pending || job?.status === "running";
  const chapters = detail?.chapters ?? [];
  const last = chapters.at(-1);
  const selected = library?.books.find((book) => book.id === bookId);
  const estimated = (limit * (16_000 * rateIn + 4_000 * rateOut) / 1_000_000).toFixed(2);

  useEffect(() => {
    let mounted = true;
    let timer: number | undefined;
    const check = async () => {
      try {
        const status = await fetchJson<{ job: Job | null }>("/desktop/guided");
        if (!mounted) return;
        setJob(status.job);
        if (status.job && status.job.status !== "running") {
          void refreshBooks();
          if (status.job.status === "done") setBookId((current) => current || status.job!.bookId);
        }
      } catch { /* Retry while this view is open. */ }
      if (mounted && job?.status === "running") timer = window.setTimeout(check, 900);
    };
    void check();
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [job?.status, refreshBooks]);

  useEffect(() => {
    if (job && job.status !== "running" && job.bookId === bookId) {
      void refreshDetail();
      void refreshPlan();
    }
  }, [bookId, job?.action, job?.bookId, job?.status, refreshDetail, refreshPlan]);

  async function run(action: string, practice = false) {
    setPending(true);
    setNote("");
    try {
      const result = await postApi<{ job: Job }>("/desktop/guided", { action, demo: practice, title, idea, genre, target, words, bookId, limit, engine });
      if (action === "create") setBookId(result.job.bookId);
      setJob(result.job);
    } catch (error) {
      setNote(String(error));
    } finally {
      setPending(false);
    }
  }

  async function configureAgent() {
    setPending(true);
    setNote("");
    try {
      const config = await putApi<{ configured: boolean }>("/desktop/agent", { mode: agentMode, preset: agentPreset, args: JSON.parse(agentArgs), model: agentModel });
      if (config.configured) {
        setEngine("agent");
        setNote("本机 Agent 已选定。首次使用前请通过它的官方客户端登录。");
        await refreshAgent();
      }
    } catch (error) { setNote(String(error)); }
    finally { setPending(false); }
  }

  async function setup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    setPending(true);
    setNote("");
    try {
      if (submitter?.value === "test") {
        const result = await postApi<{ modelCount: number }>("/services/deepseek/test", { apiKey: apiKey.trim() });
        setNote(`连接成功，服务返回 ${result.modelCount} 个可用模型。`);
        return;
      }
      await putApi("/services/deepseek/secret", { apiKey: apiKey.trim() });
      await putApi("/project/default-model", { service: "deepseek", defaultModel: model.trim() });
      setApiKey("");
      setNote("已保存 DeepSeek 配置。现在可以创建正式作品。");
      setShowSetup(false);
      await refreshServices();
    } catch (error) {
      setNote(String(error));
    } finally {
      setPending(false);
    }
  }

  return <main className="mx-auto max-w-6xl px-6 py-9 lg:px-12">
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
      <div className="flex items-center gap-3">
        <span className="rounded-xl bg-primary/10 p-3 text-primary"><BookOpen size={24} /></span>
        <div><h1 className="text-2xl font-bold tracking-tight">砚舟小说工作台</h1><p className="text-sm text-muted-foreground">基于 InkOS · Windows 社区版</p></div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={secondary} onClick={() => setShowSetup(!showSetup)}><Settings2 size={16} />模型设置</button>
        <button className={secondary} onClick={onAdvanced}>高级工作台</button>
      </div>
    </div>
    {showSetup && <form onSubmit={setup} className="mt-6 grid gap-3 rounded-xl border border-border bg-card p-5">
      <h2 className="text-lg font-semibold">配置 DeepSeek</h2>
      <p className="text-sm text-muted-foreground">使用你自己的 API Key。连接测试会联网，生成与审阅可能产生费用，实际账单以服务商为准。</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">API Key<input className={field} type="password" value={apiKey} autoComplete="off" onChange={(e) => setApiKey(e.target.value)} required /></label>
        <label className="grid gap-1 text-sm">模型名称<input className={field} value={model} onChange={(e) => setModel(e.target.value)} required /></label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={primary} type="submit" value="save" disabled={busy}>保存配置</button>
        <button className={secondary} type="submit" value="test" disabled={busy}>测试连接</button>
        <button className={secondary} type="button" onClick={onServices}>Kimi、通义、豆包、MiniMax 与自定义</button>
      </div>
    </form>}
    {showSetup && <details className="mt-4 rounded-xl border border-border bg-card p-5">
      <summary className="cursor-pointer font-semibold">本机 Agent · 高级设置</summary>
      <p className="my-3 text-sm text-muted-foreground">使用本机已安装、登录的 Agent。所提交的创意和章节会交给它处理，远程模型可能收到作品文本。额度与收费以 Agent 服务为准。</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1 text-sm">内核<select className={field} value={agentPreset} onChange={(e) => { setAgentPreset(e.target.value); if (e.target.value === "codex") setAgentMode("cli"); }}><option value="codex">Codex</option><option value="antigravity">Antigravity</option><option value="custom">自定义本机程序</option></select></label>
        <label className="grid gap-1 text-sm">接入方式<select className={field} value={agentMode} onChange={(e) => setAgentMode(e.target.value)}><option value="cli">命令行</option><option value="acp" disabled={agentPreset === "codex"}>ACP（标准输入输出）</option></select></label>
        {agentPreset !== "custom" && agentMode === "cli" && <label className="grid gap-1 text-sm">模型（可选）<input className={field} value={agentModel} onChange={(e) => setAgentModel(e.target.value)} placeholder="沿用官方客户端默认模型" /></label>}
        {agentPreset === "custom" && <label className="grid gap-1 text-sm">启动参数（JSON 数组）<input className={field} value={agentArgs} onChange={(e) => setAgentArgs(e.target.value)} /></label>}
      </div>
      <button className={`${secondary} mt-3`} type="button" disabled={busy} onClick={() => void configureAgent()}>{agent?.configured ? "更换本机 Agent" : "选择本机 Agent"}</button>
    </details>}
    <div className="mt-7 grid gap-5 lg:grid-cols-[1.15fr_1fr]">
      <form className="grid content-start gap-4 rounded-xl border border-border bg-card p-5" onSubmit={(e) => { e.preventDefault(); void run("create"); }}>
        <div><h2 className="text-lg font-bold">从一个创意开始</h2><p className="mt-1 text-sm text-muted-foreground">交给 AI 规划和起草。每次生成一章，读过后可修订或通过。</p></div>
        <label className="grid gap-1 text-sm">书名<input className={field} placeholder="例如，退潮收信人" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} required /></label>
        <label className="grid gap-1 text-sm">故事创意<textarea className={`${field} min-h-24`} placeholder="主角是谁，遇到了什么事？" value={idea} onChange={(e) => setIdea(e.target.value)} maxLength={4000} required /></label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm">题材<select className={field} value={genre} onChange={(e) => setGenre(e.target.value)}><option value="other">不限</option><option value="urban">都市</option><option value="sci-fi">科幻</option><option value="xianxia">仙侠</option><option value="xuanhuan">玄幻</option><option value="horror">悬疑惊悚</option><option value="cozy">日常治愈</option></select></label>
          <label className="grid gap-1 text-sm">章节目标<input className={field} type="number" min="1" max="1000" value={target} onChange={(e) => setTarget(e.target.valueAsNumber)} required /></label>
          <label className="grid gap-1 text-sm">每章目标字数<input className={field} type="number" min="1000" max="12000" value={words} onChange={(e) => setWords(e.target.valueAsNumber)} required /></label>
        </div>
        {agent?.configured && <label className="grid gap-1 text-sm">创作引擎<select className={field} value={engine} onChange={(e) => setEngine(e.target.value)}><option value="api">InkOS 模型服务</option><option value="agent">本机 Agent</option></select></label>}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={busy}><PenLine size={16} />生成小说规划</button>
          <button className={secondary} type="button" disabled={busy} onClick={() => void run("create", true)}><FlaskConical size={16} />免密钥演练</button>
        </div>
        <p className="text-xs text-muted-foreground">演练使用内置模拟剧情，费用为 ¥0。{readyModel ? "工作台已有模型配置。" : "正式创作前请配置可用的模型。"}</p>
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-sm font-medium">费用估算与请求上限</summary>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <label className="grid gap-1 text-xs">每次操作最多请求数<input className={field} type="number" min="1" max="500" value={limit} onChange={(e) => setLimit(e.target.valueAsNumber)} /></label>
            <label className="grid gap-1 text-xs">输入价格（元/百万 token）<input className={field} type="number" min="0" step="0.01" value={rateIn} onChange={(e) => setRateIn(e.target.valueAsNumber)} /></label>
            <label className="grid gap-1 text-xs">输出价格（元/百万 token）<input className={field} type="number" min="0" step="0.01" value={rateOut} onChange={(e) => setRateOut(e.target.valueAsNumber)} /></label>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{rateIn > 0 || rateOut > 0 ? `按每次请求 1.6 万输入与 4000 输出 token 估算约 ¥${estimated}。` : "填入服务商公布的单价即可估算。"}实际花费会随上下文与输出变化。请求上限仅适用于此新手流程，金额硬上限请在服务商控制台设置。</p>
        </details>
      </form>
      <section className="min-w-0 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-bold">继续创作</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {library?.books.map((book) => <button key={book.id} className={`${secondary} ${book.id === bookId ? "bg-primary/10 text-primary" : ""}`} onClick={() => setBookId(book.id)}>{book.title}</button>)}
          {!library?.books.length && <p className="text-sm text-muted-foreground">这里会显示已保存的作品。</p>}
        </div>
        {selected && <div className="mt-4 grid gap-3 border-t border-border pt-4">
          <div><h3 className="font-semibold">{selected.title}</h3><p className="text-sm text-muted-foreground">{chapters.length} 章已保存{demo?.demo ? " · 模拟演练" : demo?.agent ? " · 本机 Agent" : ""}</p></div>
          {demo?.plan && <details className="rounded-lg bg-muted p-3 text-sm"><summary className="cursor-pointer font-medium">查看小说规划</summary><p className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap">{demo.plan}</p></details>}
          <div className="flex flex-wrap gap-2">
            <button className={primary} disabled={busy} onClick={() => void run("write")}>生成下一章并审阅</button>
            <button className={secondary} disabled={busy || !last} onClick={() => void run("revise")}>修订最新章</button>
            <button className={secondary} onClick={() => onBook(bookId)}>作品设置与规划</button>
          </div>
          {demo?.demo && last && <p className="rounded-lg bg-muted p-3 text-sm">模拟审阅通过。线索与退潮收信规则一致。可在结尾加入人物动作，强化悬念。</p>}
          {demo?.review && <details className="rounded-lg bg-muted p-3 text-sm"><summary className="cursor-pointer font-medium">查看本机 Agent 审阅意见</summary><p className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap">{demo.review}</p></details>}
          {chapters.map((chapter) => <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2" key={chapter.number}>
            <button type="button" className="text-left text-sm font-medium hover:underline" onClick={() => onChapter(bookId, chapter.number)}>第 {chapter.number} 章 · {chapter.title}</button>
            <button className={secondary} disabled={busy || chapter.status === "approved"} onClick={async () => {
              try { await postApi(`/books/${encodeURIComponent(bookId)}/chapters/${chapter.number}/approve`, {}); await refreshDetail(); }
              catch (error) { setNote(String(error)); }
            }}>{chapter.status === "approved" ? "已通过" : "通过审阅"}</button>
          </div>)}
          {last && <div className="flex flex-wrap gap-2">
            <a className={secondary} href={`/api/v1/books/${encodeURIComponent(bookId)}/export?format=txt`} download>导出 TXT</a>
            <a className={secondary} href={`/api/v1/books/${encodeURIComponent(bookId)}/export?format=docx`} download>导出 Word</a>
          </div>}
        </div>}
      </section>
    </div>
    {(note || job) && <div role="status" className="mt-5 rounded-lg border border-border bg-muted p-3 text-sm">
      {note || (job?.status === "running" ? "AI 正在处理。完成后会自动保存。" : job?.status === "error" ? job.error : `操作完成，已保存。模型请求 ${job?.requests ?? 0} 次。`)}
    </div>}
  </main>;
}
