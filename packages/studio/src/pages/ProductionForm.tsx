import { useState, type FormEvent } from "react";
import { CREATION_MODES, creationModeLabel, runCreationMode, type WorkbenchNav } from "../constants/workbench-nav";
import { postApi } from "../hooks/use-api";
import { tr } from "../lib/app-language";
import { useTaskCenterStore } from "../store/task-center";

import type { DirectCreationMode } from "../shared/creation-form-modes";

interface Fields {
  readonly title: string;
  readonly instruction: string;
  readonly source: string;
  readonly format: string;
  readonly units: string;
  readonly style: string;
}

function submission(mode: DirectCreationMode, fields: Fields) {
  const title = fields.title.trim();
  const source = fields.source.trim();
  const units = fields.units ? Number(fields.units) : undefined;
  const visualStyle = fields.style.trim() || undefined;
  const storySource = { sourceKind: source ? "source_text" : "original", ...(source ? { sourceText: source } : {}) };
  switch (mode) {
    case "short": return { sessionKind: mode, requestedIntent: "short_run",
      actionPayload: { shortRun: { title, reference: source || undefined, chapters: units, cover: false } } };
    case "script": return { sessionKind: mode, requestedIntent: "script_create",
      actionPayload: { scriptCreate: { title, ...storySource, episodeCount: units, targetFormat: fields.format } } };
    case "storyboard": return { sessionKind: mode, requestedIntent: "storyboard_create",
      actionPayload: { storyboardCreate: { title, ...storySource, maxShots: units, visualStyle } } };
    case "interactive-film": return { sessionKind: mode, requestedIntent: "interactive_film_create",
      actionPayload: { interactiveFilmCreate: { title, ...storySource, episodeCount: units } } };
    case "branching":
    case "open-world": {
      const playMode = mode === "branching" ? "guided" : "open";
      return { sessionKind: "play", playMode, requestedIntent: "play_start",
        actionPayload: { playStart: { title, premise: fields.instruction.trim(), initialScene: source || undefined, mode: playMode } } };
    }
  }
}

export function ProductionForm({ mode, nav }: { mode: DirectCreationMode; nav: WorkbenchNav }) {
  const [fields, setFields] = useState<Fields>({ title: "", instruction: "", source: "", format: "general_script", units: "", style: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entry = CREATION_MODES.find((candidate) => candidate.id === mode)!;
  const play = mode === "branching" || mode === "open-world";
  const update = (name: keyof Fields, value: string) => setFields((previous) => ({ ...previous, [name]: value }));

  async function start(event: FormEvent) {
    event.preventDefault();
    if (busy || !fields.title.trim() || !fields.instruction.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const data = submission(mode, fields);
      const { session } = await postApi<{ session: { sessionId: string } }>("/sessions", {
        sessionKind: data.sessionKind,
        ...(data.playMode ? { playMode: data.playMode } : {}),
      });
      const result = await postApi<{ taskId: string }>("/agent", {
        ...data, sessionId: session.sessionId, instruction: fields.instruction.trim(),
        actionSource: "button", background: true,
      });
      const center = useTaskCenterStore.getState();
      center.select(result.taskId);
      void center.refresh();
      nav.toCreation();
      setFields({ title: "", instruction: "", source: "", format: "general_script", units: "", style: "" });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto w-full max-w-2xl space-y-5" data-testid="production-form">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">{creationModeLabel(entry)}</h1>
        <button type="button" className="yz-btn yz-btn-outline" onClick={() => runCreationMode(mode, nav, undefined, true)}>
          {tr("用对话创建", "Create in chat")}
        </button>
      </div>
      <form onSubmit={(event) => void start(event)} className="space-y-4">
        <label className="block space-y-1 text-sm">
          <span>{tr("作品标题", "Title")}</span>
          <input className="yz-input w-full" required maxLength={120} value={fields.title} onChange={(event) => update("title", event.target.value)} />
        </label>
        <label className="block space-y-1 text-sm">
          <span>{tr("创作要求", "Creative brief")}</span>
          <textarea className="yz-input min-h-28 w-full py-2" required maxLength={12000} value={fields.instruction} onChange={(event) => update("instruction", event.target.value)} />
        </label>
        <label className="block space-y-1 text-sm">
          <span>{play ? tr("指定开场（可选）", "Opening scene (optional)") : tr("原文或参考素材（可选）", "Source material (optional)")}</span>
          <textarea className="yz-input min-h-20 w-full py-2" maxLength={60000} value={fields.source} onChange={(event) => update("source", event.target.value)} />
        </label>
        {!play && <div className="flex flex-wrap gap-4">
          <label className="block space-y-1 text-sm">
            <span>{mode === "short" ? tr("章数（可选，12–18）", "Chapters (optional, 12–18)")
              : mode === "storyboard" ? tr("镜头数上限（可选）", "Shot limit (optional)") : tr("集数（可选）", "Episodes (optional)")}</span>
            <input className="yz-input block w-32" type="number" min={mode === "short" ? 12 : 1}
              max={mode === "short" ? 18 : 200} value={fields.units} onChange={(event) => update("units", event.target.value)} />
          </label>
          {mode === "script" && <label className="block space-y-1 text-sm">
            <span>{tr("剧本格式", "Script format")}</span>
            <select className="yz-input block" value={fields.format} onChange={(event) => update("format", event.target.value)}>
              <option value="general_script">{tr("通用剧本", "General script")}</option>
              <option value="screenplay">{tr("影视剧本", "Screenplay")}</option>
              <option value="vertical_short_drama">{tr("竖屏短剧", "Vertical short drama")}</option>
              <option value="audio_drama">{tr("广播剧", "Audio drama")}</option>
              <option value="interactive_script">{tr("互动剧本", "Interactive script")}</option>
            </select>
          </label>}
          {mode === "storyboard" && <label className="block space-y-1 text-sm">
            <span>{tr("视觉风格（可选）", "Visual style (optional)")}</span>
            <input className="yz-input block" value={fields.style} onChange={(event) => update("style", event.target.value)} />
          </label>}
        </div>}
        {error && <p role="alert" className="yz-notice yz-notice-danger">{error}</p>}
        <button className="yz-btn yz-btn-primary" type="submit" disabled={busy || !fields.title.trim() || !fields.instruction.trim()}>
          {busy ? tr("正在提交…", "Submitting…") : tr("开始创作", "Start creating")}
        </button>
      </form>
    </section>
  );
}
