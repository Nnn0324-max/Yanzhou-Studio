import type { ActionPayload, PipelineConfig, PlayMode, RequestedIntent } from "@actalk/inkos-core";
import {
  PipelineRunner,
  confirmedCapabilityBinding,
  createInteractiveFilmCreationTool,
  createScriptCreationTool,
  createShortFictionRunTool,
  createStoryboardCreationTool,
  createTranslationCreateTool,
  executeExplicitCapabilityTool,
  loadAvailableAgentSkills,
  createBuiltInWorkProfileRegistry,
  resolveProfileSkillActivations,
} from "@yanzhou/production-core";
import type { StudioTaskSnapshot } from "./task-store.js";
import { isSafeBookId } from "./safety.js";

const STAGES: Partial<Record<RequestedIntent, ReadonlyArray<readonly [string, string, RegExp]>>> = {
  short_run: [
    ["大纲", "Outline", /short fiction outline|resuming from existing outline/i],
    ["正文", "Manuscript", /full short fiction draft|missing short fiction chapters/i],
    ["审阅", "Review", /reviewing completed short fiction/i],
    ["简介与封面方案", "Synopsis and cover brief", /generating synopsis/i],
  ],
  script_create: [
    ["创作规格", "Script brief", /writing script creation spec/i],
    ["生成剧本", "Write script", /writing script draft/i],
  ],
  storyboard_create: [
    ["分镜规格", "Storyboard brief", /writing storyboard creation spec/i],
    ["镜头与图像提示", "Write shots and prompts", /writing storyboard and image prompts/i],
  ],
  interactive_film_create: [
    ["互动影游规格", "Interactive film brief", /writing interactive-film creation spec/i],
    ["分支与剧本", "Write branches and scripts", /writing story tree/i],
    ["验证剧情图", "Validate story graph", /validating interactive-film story graph/i],
  ],
};

export function productionStages(intent: RequestedIntent, lang: "zh" | "en"): string[] | undefined {
  return STAGES[intent]?.map((stage) => stage[lang === "en" ? 1 : 0]);
}

export function observeProductionStage(intent: RequestedIntent, execution: { stages?: StudioTaskSnapshot["execution"]["stages"] }, message: string): void {
  const index = STAGES[intent]?.findIndex((stage) => stage[2].test(message));
  if (index === undefined || index < 0 || !execution.stages || execution.stages[index]?.status === "completed") return;
  const now = Date.now();
  execution.stages = execution.stages.map((stage, position) => {
    if (position < index) return { ...stage, status: "completed", completedAt: stage.completedAt ?? now };
    if (position === index) return { ...stage, status: "active", startedAt: stage.startedAt ?? now };
    return stage;
  });
}

const FILES: Partial<Record<RequestedIntent, ReadonlyArray<readonly [string, string, string, string]>>> = {
  short_run: [
    ["final/full.md", "短篇正文", "Manuscript", "other"],
    ["outline/v001.md", "短篇大纲", "Outline", "outline"],
    ["final/sales-package.md", "销售文案", "Sales package", "other"],
  ],
  script_create: [
    ["script.md", "剧本", "Script", "other"], ["script-spec.md", "创作规格", "Script brief", "outline"],
  ],
  storyboard_create: [
    ["storyboard.md", "分镜", "Storyboard", "other"], ["image-prompts.md", "图像提示", "Image prompts", "other"],
    ["storyboard-spec.md", "创作规格", "Storyboard brief", "outline"],
  ],
  interactive_film_create: [
    ["script.md", "互动剧本", "Interactive script", "other"], ["story-tree.md", "剧情分支", "Story tree", "outline"],
    ["storyboard.md", "分镜", "Storyboard", "other"], ["image-prompts.md", "图像提示", "Image prompts", "other"],
    ["interactive-spec.md", "创作规格", "Production brief", "outline"],
  ],
};

export function productionArtifactPaths(task: StudioTaskSnapshot) {
  const details = task.execution.details as Record<string, unknown> | undefined;
  const workId = taskWorkId(task.requestedIntent, task.execution.request?.actionPayload);
  const files = workId && isSafeBookId(workId) ? FILES[task.requestedIntent] ?? [] : [];
  const result = files.map(([name, zh, en, kind]) => ({ path: `works/${workId}/source/${name}`, zh, en, kind }));
  for (const [key, zh, en] of [
    ["scriptPath", "剧本", "Script"], ["storyboardPath", "分镜", "Storyboard"],
    ["storyTreePath", "剧情分支", "Story tree"], ["finalMarkdownPath", "短篇正文", "Manuscript"],
    ["salesPackagePath", "销售文案", "Sales package"], ["imagePromptsPath", "图像提示", "Image prompts"],
  ]) {
    const path = details?.[key];
    if (typeof path !== "string" || !/^(dramas|storyboards|interactive-films|shorts|works)\//.test(path)
      || !path.endsWith(".md") || path.includes("\\") || path.split("/").includes("..")
      || result.some((artifact) => artifact.path === path)) continue;
    result.push({ path, zh, en, kind: "other" });
  }
  return result;
}

const WORK_IDS = {
  short_run: ["shortRun", "storyId"],
  script_create: ["scriptCreate", "projectId"],
  storyboard_create: ["storyboardCreate", "projectId"],
  interactive_film_create: ["interactiveFilmCreate", "projectId"],
} as const;

function workIdFields(intent: RequestedIntent) {
  return WORK_IDS[intent as keyof typeof WORK_IDS];
}

export function kernelWorkId(intent: RequestedIntent, payload: ActionPayload | undefined, taskId: string): ActionPayload | undefined {
  const fields = workIdFields(intent);
  if (!fields) return payload;
  const [key, idKey] = fields;
  const input = payload?.[key] as Record<string, unknown> | undefined;
  if (input?.[idKey]) return payload;
  return { ...payload, [key]: { ...input, [idKey]: taskId } } as ActionPayload;
}

export function taskWorkId(intent: RequestedIntent, payload: unknown): string | undefined {
  const fields = workIdFields(intent);
  if (!fields || !payload || typeof payload !== "object") return undefined;
  const [key, idKey] = fields;
  const action = (payload as Record<string, unknown>)[key];
  if (!action || typeof action !== "object") return undefined;
  const id = (action as Record<string, unknown>)[idKey];
  return typeof id === "string" ? id : undefined;
}

type KernelIntent = keyof typeof WORK_IDS | "translation_create";

function supportedKernelIntent(intent: RequestedIntent): intent is KernelIntent {
  return Boolean(workIdFields(intent)) || intent === "translation_create";
}

export function kernelAction(input: {
  readonly pipelineConfig: PipelineConfig;
  readonly root: string;
  readonly requestedIntent: RequestedIntent;
  readonly actionPayload?: ActionPayload;
  readonly sessionId: string;
  readonly instruction: string;
  readonly params: Record<string, unknown>;
  readonly taskId: string;
  readonly signal: AbortSignal;
  readonly playMode?: PlayMode;
  readonly language?: "zh" | "en";
  readonly requestedSkills?: ReadonlyArray<string>;
  readonly disabledSkills?: ReadonlyArray<string>;
}) {
  const intent = input.requestedIntent;
  if (!supportedKernelIntent(intent)) return undefined;
  const binding = confirmedCapabilityBinding(intent);
  if (!binding) return undefined;
  return async (onUpdate: (partial: unknown) => void) => {
    const root = input.root;
    const config = input.pipelineConfig;
    const pipeline = new PipelineRunner({
      client: config.client,
      model: config.model,
      projectRoot: root,
      defaultLLMConfig: config.defaultLLMConfig,
      modelOverrides: config.modelOverrides,
      onStreamProgress: config.onStreamProgress,
      onContextCompression: config.onContextCompression,
    });
    const profile = createBuiltInWorkProfileRegistry(root).require(binding.profileId);
    const disabled = new Set(input.disabledSkills ?? []);
    const available = (await loadAvailableAgentSkills({ projectRoot: root })).skills
      .filter((skill) => !disabled.has(skill.id));
    const builtIn = resolveProfileSkillActivations(available, profile);
    const selected = new Set(input.requestedSkills ?? []);
    const defaultSkills = [...builtIn, ...available
      .filter((skill) => selected.has(skill.id) && !builtIn.some((active) => active.skill.id === skill.id))
      .map((skill) => ({ skill, resources: [] }))];
    const payload = input.actionPayload;
    const options = { language: input.language, defaultSkills };
    const tool = (() => {
      switch (intent) {
        case "short_run": return createShortFictionRunTool(pipeline, root, options);
        case "script_create": return createScriptCreationTool(pipeline, root, options);
        case "storyboard_create": return createStoryboardCreationTool(pipeline, root, options);
        case "interactive_film_create": return createInteractiveFilmCreationTool(pipeline, root, options);
        case "translation_create": return createTranslationCreateTool(root);
      }
    })();
    if (!tool) throw new Error(`Unknown InkOS 2.0 action: ${intent}`);
    const parameters = intent === "short_run"
      ? { minChapterLength: null, maxChapterLength: null, openingHookChars: null, ...input.params,
        ...(payload?.shortRun?.title ? { title: payload.shortRun.title } : {}) }
      : Object.fromEntries(Object.entries(input.params).filter(([, value]) => value !== undefined));
    const result = await executeExplicitCapabilityTool({
      projectRoot: root, tool, binding, parameters,
      conversationId: input.sessionId, authorRequest: input.instruction,
      episodeId: `episode-${input.taskId}`, signal: input.signal, onUpdate,
    });
    const details = (result.data ?? {}) as Record<string, unknown>;
    const stages = details.stageResults as Record<string, { status?: string }> | undefined;
    const incomplete = Object.entries(stages ?? {}).filter(([, stage]) => stage.status === "failed");
    return {
      content: [{ type: "text", text: result.content ?? result.summary }],
      details,
      isError: incomplete.length > 0,
    };
  };
}
