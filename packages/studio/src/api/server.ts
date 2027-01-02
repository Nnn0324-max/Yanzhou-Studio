import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
import { gzipSync } from "node:zlib";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  StateManager,
  PipelineRunner,
  createLLMClient,
  createLogger,
  createInteractionToolsFromDeps,
  computeAnalytics,
  loadProjectConfig,
  loadProjectSession,
  processProjectInteractionRequest,
  resolveSessionActiveBook,
  listBookSessions,
  loadBookSession,
  appendManualSessionMessages,
  createAndPersistBookSession,
  renameBookSession,
  deleteBookSession,
  migrateBookSession,
  SessionAlreadyMigratedError,
  abortAgentSession,
  runAgentSession,
  resolveServicePreset,
  resolveServiceProviderFamily,
  resolveServiceModelsBaseUrl,
  guessServiceFromBaseUrl,
  resolveServiceModel,
  loadSecrets,
  saveSecrets,
  listModelsForService,
  isApiKeyOptionalForEndpoint,
  getAllEndpoints,
  probeModelsFromUpstream,
  fetchWithProxy,
  chatCompletion,
  runWorkerAgent,
  registerLocalAgentRunner,
  LOCAL_AGENT_SERVICE,
  LOCAL_AGENT_DEFAULT_MODEL,
  LOCAL_AGENT_BASE_URL,
  type LocalAgentRunner,
  buildExportArtifact,
  writeExportArtifact,
  evaluateBookQuality,
  ConsolidatorAgent,
  DetectionConfigSchema,
  ResearchSearchConfigSchema,
  GLOBAL_ENV_PATH,
  COVER_PROVIDER_PRESETS,
  createPlayDB,
  PlayStore,
  buildPlayEntityImagePrompt,
  buildPlaySceneImagePrompt,
  generatePlayImage,
  readPlayImageManifest,
  readPlayImageSettings,
  writePlayImageSettings,
  type PlayImageSettings,
  Scheduler,
  coverSecretKey,
  normalizeCoverBaseUrl,
  resolveCoverProviderPreset,
  SessionKindSchema,
  normalizeActionSource as normalizeCoreActionSource,
  normalizeActionPayload as normalizeCoreActionPayload,
  normalizePlayMode as normalizeCorePlayMode,
  normalizeRequestedIntent as normalizeCoreRequestedIntent,
  normalizeSkillIdList as normalizeCoreSkillIdList,
  inferLanguage,
  ingestMaterial,
  createSkillRegistry,
  loadAvailableAgentSkills,
  activatedSkillIds,
  mergeActivatedSkillGuidance,
  resolveProductionSkillActivations,
  parseAgentSkillDocument,
  getBuiltinPrompt,
  listBuiltinPromptPacks,
  listBuiltinPrompts,
  loadPromptPackPrompt,
  promptOverridePath,
  toPosixPath,
  type ActionPayload,
  type ActionSource,
  type AgentSkill,
  type BuiltinPrompt,
  createGenerateCoverTool,
  createInteractiveFilmCreationTool,
  createPlayStartTool,
  createScriptCreationTool,
  createStoryboardCreationTool,
  createTranslationCreateTool,
  createFanficBookTool,
  createContinuationImportTool,
  createSpinoffBookTool,
  createImitationBookTool,
  createSubAgentTool,
  createDraftStructureTool,
  createConnectChoiceTool,
  createRemoveNodeTool,
  createLLMTranslationModel,
  deleteLatestChapter,
  executeEditTransaction,
  listChapterVersions,
  readChapterPlanDocument,
  readChapterUserBrief,
  readChapterVersion,
  saveChapterUserBrief,
  createTranslationProjectFromFile,
  loadTranslationChapter,
  loadTranslationManifest,
  runTranslationProject,
  writeTranslationExport,
  filmLLMDepsFromClient,
  applyGraphDelta,
  loadStoryGraph,
  reviewStoryGraph,
  exportInk,
  buildPlayableHtml,
  analyzeEmotionalArcs,
  analyzePathDistribution,
  generateNodeImage,
  defaultNodeImageDeps,
  type NodeImageDeps,
  type ResolvedModel,
  type PipelineConfig,
  type PlayMode,
  type ProjectConfig,
  type LogSink,
  type LogEntry,
  type RequestedIntent,
  type SessionKind,
  type AgentSessionAttachment,
} from "@actalk/inkos-core";
import {
  applyGraphDelta as applyV2GraphDelta,
  loadStoryGraph as loadV2StoryGraph,
  listWorkManifests,
  createTranslationProjectFromFile as createV2Translation,
  loadTranslationManifest as loadV2Translation,
  loadTranslationChapter as loadV2TranslationChapter,
  writeTranslationExport as exportV2Translation,
  createLLMTranslationModel as createV2TranslationModel,
  runTranslationProject as runV2Translation,
} from "@yanzhou/production-core";
import { kernelAction, kernelWorkId, productionStages, observeProductionStage, taskWorkId, productionArtifactPaths } from "./production-kernel.js";
import { isConfirmedProductionAction } from "../shared/confirmed-production.js";
import { isLikelyFailedToolResult, summarizeToolResult } from "../shared/tool-result.js";
import { access, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isSafeBookId } from "./safety.js";
import { ApiError } from "./errors.js";
import { buildStudioBookConfig } from "./book-create.js";
import {
  LOCAL_AGENT_LABEL,
  LOCAL_AGENT_SERVICE_ID,
  isLocalAgentServiceId,
  type LocalAgent,
  type LocalAgentCapabilities,
  type LocalAgentDiagnostics,
  type LocalAgentKernelCapability,
  type LocalAgentKernelInfo,
  type LocalAgentModelInfo,
  type LocalAgentStatus,
} from "./local-agent.js";
import { registerMcpRoutes } from "./mcp-server.js";
import {
  deleteStudioTaskSnapshot,
  findStudioTaskSnapshot,
  getPendingTaskWritesCount,
  isActiveStudioTaskStatus,
  listStudioTaskSnapshots,
  loadStudioTaskSnapshot,
  saveStudioTaskSnapshot,
  type StudioTaskArtifact,
  type StudioTaskProgress,
  type StudioTaskExecution,
  type StudioTaskRequest,
  type StudioTaskSnapshot,
} from "./task-store.js";
import {
  createStudioLogStore,
  parseLogQuery,
  type LogLevel,
  type LogInput,
  type StructuredLogEntry,
} from "./log-store.js";
import { BookSummaryCache } from "./book-summary-cache.js";

// -- Studio server language (read per request from the project config's `language`) --

type StudioLanguage = "zh" | "en";

function normalizeStudioLanguage(value: unknown): StudioLanguage {
  return value === "en" ? "en" : "zh";
}

function pick(lang: StudioLanguage, zh: string, en: string): string {
  return lang === "en" ? en : zh;
}

// -- Pipeline stage definitions per agent type --

interface BilingualLabel {
  readonly zh: string;
  readonly en: string;
}

const PIPELINE_STAGES: Record<string, ReadonlyArray<BilingualLabel>> = {
  writer: [
    { zh: "准备章节输入", en: "Prepare chapter input" },
    { zh: "撰写章节草稿", en: "Write chapter draft" },
    { zh: "落盘最终章节", en: "Save final chapter" },
    { zh: "生成最终真相文件", en: "Generate final truth files" },
    { zh: "校验真相文件变更", en: "Validate truth file changes" },
    { zh: "同步记忆索引", en: "Sync memory index" },
    { zh: "更新章节索引与快照", en: "Update chapter index and snapshot" },
  ],
  architect: [
    { zh: "生成基础设定", en: "Generate foundation" },
    { zh: "保存书籍配置", en: "Save book config" },
    { zh: "写入基础设定文件", en: "Write foundation files" },
    { zh: "初始化控制文档", en: "Initialize control documents" },
    { zh: "创建初始快照", en: "Create initial snapshot" },
  ],
  reviser: [
    { zh: "加载修订上下文", en: "Load revision context" },
    { zh: "修订章节", en: "Revise chapter" },
    { zh: "落盘修订结果", en: "Save revision result" },
    { zh: "更新索引与快照", en: "Update index and snapshot" },
  ],
  auditor: [{ zh: "审计章节", en: "Audit chapter" }],
};

function pipelineStages(agent: string, lang: StudioLanguage = "zh"): string[] | undefined {
  return PIPELINE_STAGES[agent]?.map((stage) => pick(lang, stage.zh, stage.en));
}

function attachmentDisposition(fileName: string): string {
  const safeAscii = fileName.replace(/[^A-Za-z0-9._-]+/g, "_") || "download";
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

const AGENT_LABELS: Record<string, BilingualLabel> = {
  architect: { zh: "建书", en: "Book setup" },
  writer: { zh: "写作", en: "Writing" },
  auditor: { zh: "审计", en: "Audit" },
  reviser: { zh: "修订", en: "Revision" },
  exporter: { zh: "导出", en: "Export" },
};
const TOOL_LABELS: Record<string, BilingualLabel> = {
  read: { zh: "读取文件", en: "Read file" },
  edit: { zh: "编辑文件", en: "Edit file" },
  grep: { zh: "搜索", en: "Search" },
  ls: { zh: "列目录", en: "List directory" },
  propose_action: { zh: "确认动作", en: "Confirm action" },
  short_fiction_run: { zh: "短篇生产", en: "Short fiction" },
  script_create: { zh: "剧本创作", en: "Script creation" },
  storyboard_create: { zh: "分镜创作", en: "Storyboard creation" },
  interactive_film_create: { zh: "互动影游", en: "Interactive film" },
  translation_create: { zh: "翻译项目", en: "Translation" },
  fanfic_create: { zh: "同人创作", en: "Fanfiction" },
  continuation_import: { zh: "导入续写", en: "Continuation import" },
  spinoff_create: { zh: "番外创作", en: "Side story" },
  imitation_create: { zh: "仿写创作", en: "Style imitation" },
  generate_cover: { zh: "生成封面", en: "Cover generation" },
  play_edit: { zh: "编辑互动世界", en: "Edit interactive world" },
  play_start: { zh: "启动互动世界", en: "Start interactive world" },
  play_revise: { zh: "重做互动回合", en: "Redo interactive turn" },
  play_step: { zh: "推进互动世界", en: "Advance interactive world" },
  create_narrative_forecast: { zh: "剧情多线推演", en: "Narrative forecast" },
  get_narrative_forecast: { zh: "核验剧情推演", en: "Recheck forecast" },
  select_narrative_branch: { zh: "采用候选分支", en: "Select candidate branch" },
};

function resolveToolLabel(tool: string, agent?: string, lang: StudioLanguage = "zh"): string {
  if (tool === "sub_agent" && agent) {
    const label = AGENT_LABELS[agent];
    return label ? pick(lang, label.zh, label.en) : agent;
  }
  const label = TOOL_LABELS[tool];
  return label ? pick(lang, label.zh, label.en) : tool;
}

function formatTaskElapsed(ms: number, lang: StudioLanguage): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return pick(lang, `${seconds} 秒`, `${seconds}s`);
  return pick(lang, `${minutes} 分 ${seconds} 秒`, `${minutes}m ${seconds}s`);
}

/**
 * 把正在后台运行的生产任务状态渲染成一段系统提示词附录，注入聊天 agent 的上下文。
 * 没有这段信息时，用户在任务运行期间问"在写吗"，agent 会答"没有任务在运行"。
 */
function buildRunningTaskContextBlock(task: StudioTaskSnapshot, lang: StudioLanguage): string {
  const exec = task.execution;
  const elapsed = formatTaskElapsed(Date.now() - exec.startedAt, lang);
  const status = exec.status === "processing"
    ? pick(lang, "处理中", "processing")
    : pick(lang, "运行中", "running");
  const logsTail = (exec.logs ?? []).slice(-3);
  const logsBlock = logsTail.length > 0
    ? `\n${pick(lang, "- 最近日志：", "- Recent logs:")}\n${logsTail.map((line) => `  - ${line}`).join("\n")}`
    : "";
  return pick(
    lang,
    [
      "## 后台任务状态",
      "本会话有一个正在后台运行的生产任务：",
      `- 任务：${exec.label}（${exec.tool}）`,
      `- 状态：${status}`,
      `- 已运行：${elapsed}${logsBlock}`,
      "该任务在后台独立运行，本轮对话不会打断它。用户询问任务进展时，基于以上信息如实回答。不要再次发起同类生产任务，也不要声称没有任务在运行。生产类工具已临时不可用，任务结束后恢复。",
    ].join("\n"),
    [
      "## Background task status",
      "A production task is currently running in the background of this session:",
      `- Task: ${exec.label} (${exec.tool})`,
      `- Status: ${status}`,
      `- Elapsed: ${elapsed}${logsBlock}`,
      "The task runs independently in the background; this chat turn does not interrupt it. When the user asks about its progress, answer truthfully from the information above. Do not start another production task of the same kind, and do not claim that no task is running. Production tools are temporarily unavailable and will be restored when the task finishes.",
    ].join("\n"),
  );
}

function compareServiceListItems(
  left: { readonly service: string },
  right: { readonly service: string },
): number {
  const priority = ["kkaiapi", "openrouter", "newapi", "siliconcloud"];
  const leftPriority = priority.indexOf(left.service);
  const rightPriority = priority.indexOf(right.service);
  if (leftPriority !== -1 || rightPriority !== -1) {
    return (leftPriority === -1 ? 999 : leftPriority) - (rightPriority === -1 ? 999 : rightPriority);
  }
  return 0;
}

async function buildTarArchive(sourceDir: string, packageRootName: string): Promise<Buffer> {
  const files = await listArchiveFiles(sourceDir);
  const chunks: Buffer[] = [];
  for (const file of files) {
    const payload = await readFile(join(sourceDir, file));
    const archiveName = normalizeArchivePath(join(packageRootName, file));
    chunks.push(createTarHeader(archiveName, payload.byteLength));
    chunks.push(payload);
    const padding = (512 - (payload.byteLength % 512)) % 512;
    if (padding > 0) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

async function listArchiveFiles(dir: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === ".DS_Store") continue;
    const relativePath = prefix ? join(prefix, entry.name) : entry.name;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listArchiveFiles(fullPath, relativePath));
    } else if (entry.isFile()) {
      files.push(normalizeArchivePath(relativePath));
    } else {
      const info = await stat(fullPath).catch(() => null);
      if (info?.isFile()) files.push(normalizeArchivePath(relativePath));
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

function normalizeArchivePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/g, "");
}

function createTarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512, 0);
  writeTarString(header, 0, 100, name);
  writeTarOctal(header, 100, 8, 0o644);
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, size);
  writeTarOctal(header, 136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header[156] = "0".charCodeAt(0);
  writeTarString(header, 257, 6, "ustar");
  writeTarString(header, 263, 2, "00");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeTarOctal(header, 148, 8, checksum);
  return header;
}

function writeTarString(header: Buffer, offset: number, length: number, value: string): void {
  const encoded = Buffer.from(value);
  if (encoded.byteLength > length) {
    throw new Error(`Archive path is too long for tar header: ${value}`);
  }
  encoded.copy(header, offset);
}

function writeTarOctal(header: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0").slice(-(length - 1));
  header.write(text, offset, length - 1, "ascii");
  header[offset + length - 1] = 0;
}

function isHeaderSafeApiKey(value: string): boolean {
  if (!value) return true;
  return /^[\x21-\x7E]+$/.test(value);
}

const NON_TEXT_MODEL_ID_PARTS = [
  "image",
  "embedding",
  "embed",
  "rerank",
  "tts",
  "speech",
  "audio",
  "moderation",
] as const;

const SERVICE_MODELS_PROBE_TIMEOUT_MS = 4_000;
const SERVICE_CHAT_PROBE_TIMEOUT_MS = 8_000;
// Hard ceiling for the whole /doctor connectivity probe (models + chat fallback
// loop) so the diagnostics page never spins on a slow/rate-limited upstream.
const DOCTOR_LLM_PROBE_BUDGET_MS = 9_000;
const MAX_DISCOVERED_MODELS_TO_PING = 2;
const MAX_GENERIC_FALLBACK_MODELS_TO_PING = 2;

function isTextChatModelId(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return false;
  return !NON_TEXT_MODEL_ID_PARTS.some((part) => normalized.includes(part));
}

function filterTextChatModels<T extends { readonly id: string }>(models: ReadonlyArray<T>): T[] {
  return models.filter((model) => isTextChatModelId(model.id));
}

function normalizeApiBookId(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_BOOK_ID", `${fieldName} must be a string`);
  }
  const bookId = value.trim();
  if (!bookId) {
    throw new ApiError(400, "INVALID_BOOK_ID", `${fieldName} cannot be blank`);
  }
  if (!isSafeBookId(bookId)) {
    throw new ApiError(400, "INVALID_BOOK_ID", `Invalid ${fieldName}: "${bookId}"`);
  }
  return bookId;
}

function nonTextModelMessage(modelId: string, lang: StudioLanguage = "zh"): string {
  return pick(
    lang,
    `模型 ${modelId} 不适合文本聊天/写作。请在模型选择器中改用文本模型，例如 gemini-2.5-flash、gemini-2.5-pro 或对应服务的 chat 模型。`,
    `Model ${modelId} is not suitable for text chat/writing. Pick a text model in the model selector, e.g. gemini-2.5-flash, gemini-2.5-pro, or the service's chat model.`,
  );
}

function extractToolError(result: unknown): string {
  return summarizeToolResult(result, 500);
}

function resolveProjectImageFile(root: string, rawPath: string): { readonly resolved: string; readonly contentType: string } {
  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath).replace(/^\/+/u, "");
  } catch {
    throw new ApiError(400, "INVALID_PROJECT_FILE_PATH", "Invalid project file path");
  }

  if (
    !relPath
    || relPath.includes("\0")
    || isAbsolute(relPath)
    || relPath.split(/[\\/]+/u).includes("..")
  ) {
    throw new ApiError(400, "INVALID_PROJECT_FILE_PATH", "Invalid project file path");
  }
  if (!relPath.startsWith("shorts/") && !relPath.startsWith("covers/") && !relPath.startsWith("interactive-films/")) {
    throw new ApiError(400, "INVALID_PROJECT_FILE_PATH", "Only generated shorts/, covers/, interactive-films/ images can be previewed");
  }

  const ext = relPath.split(".").pop()?.toLowerCase() ?? "";
  const contentTypes: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
  };
  const contentType = contentTypes[ext];
  if (!contentType) {
    throw new ApiError(415, "UNSUPPORTED_PROJECT_FILE_TYPE", "Unsupported project file type");
  }

  const resolved = resolve(root, relPath);
  const rel = relative(root, resolved);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new ApiError(400, "INVALID_PROJECT_FILE_PATH", "Invalid project file path");
  }
  return { resolved, contentType };
}

function normalizeProjectGeneratedPath(root: string, rawPath: string, code: string): { readonly relPath: string; readonly resolved: string } {
  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath).replace(/^\/+/u, "");
  } catch {
    throw new ApiError(400, code, "Invalid project artifact path");
  }

  if (
    !relPath
    || relPath.includes("\0")
    || isAbsolute(relPath)
    || relPath.split(/[\\/]+/u).includes("..")
  ) {
    throw new ApiError(400, code, "Invalid project artifact path");
  }

  const allowedRoots = ["dramas/", "storyboards/", "interactive-films/", "shorts/", "covers/"];
  const workArtifact = /^works\/([^/]+)\/source\//u.exec(relPath);
  if (!(workArtifact && isSafeBookId(workArtifact[1]!)) && !allowedRoots.some((prefix) => relPath.startsWith(prefix))) {
    throw new ApiError(400, code, "Only generated writing artifacts can be opened");
  }

  const resolved = resolve(root, relPath);
  const rel = relative(root, resolved);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new ApiError(400, code, "Invalid project artifact path");
  }

  return { relPath, resolved };
}

function resolveProjectTextArtifactFile(root: string, rawPath: string): { readonly relPath: string; readonly resolved: string; readonly contentType: string } {
  const file = normalizeProjectGeneratedPath(root, rawPath, "INVALID_PROJECT_ARTIFACT_PATH");
  const ext = file.relPath.split(".").pop()?.toLowerCase() ?? "";
  const contentTypes: Record<string, string> = {
    md: "text/markdown; charset=utf-8",
    markdown: "text/markdown; charset=utf-8",
    txt: "text/plain; charset=utf-8",
    json: "application/json; charset=utf-8",
  };
  const contentType = contentTypes[ext];
  if (!contentType) {
    throw new ApiError(415, "UNSUPPORTED_PROJECT_ARTIFACT_TYPE", "Unsupported project artifact type");
  }
  return { ...file, contentType };
}

function hasSuccessfulSubAgentExec(
  execs: ReadonlyArray<CollectedToolExec>,
  agent: string,
): boolean {
  return execs.some((exec) =>
    exec.tool === "sub_agent"
    && exec.agent === agent
    && exec.status === "completed"
    && !isLikelyFailedToolResult(exec)
  );
}

function hasSuccessfulToolExec(
  execs: ReadonlyArray<CollectedToolExec>,
  tool: string,
): boolean {
  return execs.some((exec) =>
    exec.tool === tool
    && exec.status === "completed"
    && !isLikelyFailedToolResult(exec)
  );
}

function hasSuccessfulToolResult(execs: ReadonlyArray<CollectedToolExec>): boolean {
  return execs.some((exec) => exec.status === "completed" && !isLikelyFailedToolResult(exec));
}

function normalizeStudioSessionKind(value: unknown, fallback: SessionKind): SessionKind {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = SessionKindSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, "INVALID_SESSION_KIND", `Invalid sessionKind: ${String(value)}`);
  }
  return parsed.data;
}

function normalizeStudioActionSource(value: unknown): ActionSource {
  try {
    return normalizeCoreActionSource(value);
  } catch {
    throw new ApiError(400, "INVALID_ACTION_SOURCE", `Invalid actionSource: ${String(value)}`);
  }
}

function normalizeStudioRequestedIntent(value: unknown): RequestedIntent | undefined {
  try {
    return normalizeCoreRequestedIntent(value);
  } catch {
    throw new ApiError(400, "INVALID_REQUESTED_INTENT", `Invalid requestedIntent: ${String(value)}`);
  }
}

function normalizeStudioActionPayload(value: unknown): ActionPayload | undefined {
  try {
    return normalizeCoreActionPayload(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, "INVALID_ACTION_PAYLOAD", `Invalid actionPayload: ${message}`);
  }
}

function normalizeStudioSkillIdList(value: unknown, field: string): string[] {
  try {
    return normalizeCoreSkillIdList(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ApiError(400, "INVALID_SKILL_ID", `Invalid ${field}: ${message}`);
  }
}

function normalizeStudioSkillId(value: unknown, field = "skillId"): string {
  const [id] = normalizeStudioSkillIdList([value], field);
  if (!id) throw new ApiError(400, "INVALID_SKILL_ID", `Invalid ${field}: empty`);
  return id;
}

type StudioAgentAttachmentPayload = {
  readonly id?: string;
  readonly filename?: string;
  readonly mediaType?: string;
  readonly size?: number;
  readonly dataUrl?: string;
};

const MAX_AGENT_ATTACHMENTS = 8;
const MAX_AGENT_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const MAX_AGENT_ATTACHMENT_TEXT_CHARS = 120_000;
const MAX_TRANSLATION_UPLOAD_BYTES = 80 * 1024 * 1024;
const MAX_CANON_UPLOAD_BYTES = 18 * 1024 * 1024;
const MAX_SKILL_IMPORT_FILES = 128;
const MAX_SKILL_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_IMPORT_TOTAL_BYTES = 8 * 1024 * 1024;

function safeUploadFileName(value: string): string {
  const trimmed = value.trim().replace(/[/\\\0]/g, "_").replace(/\s+/g, " ");
  const safe = trimmed.replace(/[^\p{L}\p{N}._ -]+/gu, "_").slice(0, 120).trim();
  return safe || "upload";
}

function isTextAttachment(filename: string, mimeType: string): boolean {
  const lower = filename.toLowerCase();
  return mimeType.startsWith("text/")
    || [
      ".txt",
      ".md",
      ".markdown",
      ".json",
      ".csv",
      ".tsv",
      ".yaml",
      ".yml",
      ".log",
    ].some((suffix) => lower.endsWith(suffix));
}

function parseDataUrl(dataUrl: string): { mimeType: string; buffer: Buffer } {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(dataUrl);
  if (!match) {
    throw new ApiError(400, "INVALID_ATTACHMENT_DATA_URL", "Attachment must be a base64 data URL");
  }
  const mimeType = match[1]?.trim() || "application/octet-stream";
  return { mimeType, buffer: Buffer.from(match[2] ?? "", "base64") };
}

async function normalizeAgentAttachments(
  root: string,
  sessionId: string,
  value: unknown,
): Promise<AgentSessionAttachment[]> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ApiError(400, "INVALID_ATTACHMENTS", "attachments must be an array");
  }
  if (value.length > MAX_AGENT_ATTACHMENTS) {
    throw new ApiError(413, "TOO_MANY_ATTACHMENTS", `At most ${MAX_AGENT_ATTACHMENTS} files can be attached to one message`);
  }

  const uploadDir = join(root, ".inkos", "uploads", safeUploadFileName(sessionId));
  const out: AgentSessionAttachment[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError(400, "INVALID_ATTACHMENT", "Each attachment must be an object");
    }
    const payload = raw as StudioAgentAttachmentPayload;
    const filename = safeUploadFileName(payload.filename || `upload-${index + 1}`);
    if (!payload.dataUrl) {
      throw new ApiError(400, "INVALID_ATTACHMENT", `Attachment ${filename} is missing dataUrl`);
    }
    const parsed = parseDataUrl(payload.dataUrl);
    const mimeType = payload.mediaType?.trim() || parsed.mimeType;
    if (parsed.buffer.byteLength > MAX_AGENT_ATTACHMENT_BYTES) {
      throw new ApiError(413, "ATTACHMENT_TOO_LARGE", `${filename} exceeds ${MAX_AGENT_ATTACHMENT_BYTES} bytes`);
    }
    const storedName = `${Date.now()}-${index + 1}-${filename}`;
    const storedPath = join(uploadDir, storedName);
    const relPath = toPosixPath(relative(root, storedPath));

    if (mimeType.startsWith("image/")) {
      await mkdir(uploadDir, { recursive: true });
      await writeFile(storedPath, parsed.buffer);
      out.push({
        id: payload.id || `${Date.now()}-${index}`,
        filename,
        mimeType,
        size: parsed.buffer.byteLength,
        storedPath: relPath,
        image: {
          data: parsed.buffer.toString("base64"),
          mimeType,
        },
      });
      continue;
    }

    if (isTextAttachment(filename, mimeType)) {
      const text = parsed.buffer.toString("utf-8");
      if (text.length > MAX_AGENT_ATTACHMENT_TEXT_CHARS) {
        throw new ApiError(413, "ATTACHMENT_TEXT_TOO_LARGE", `${filename} is too large to inject without semantic compaction`);
      }
      await mkdir(uploadDir, { recursive: true });
      await writeFile(storedPath, parsed.buffer);
      out.push({
        id: payload.id || `${Date.now()}-${index}`,
        filename,
        mimeType,
        size: parsed.buffer.byteLength,
        storedPath: relPath,
        text,
      });
      continue;
    }

    await mkdir(uploadDir, { recursive: true });
    await writeFile(storedPath, parsed.buffer);
    out.push({
      id: payload.id || `${Date.now()}-${index}`,
      filename,
      mimeType,
      size: parsed.buffer.byteLength,
      storedPath: relPath,
    });
  }
  return out;
}

async function storeTranslationUpload(
  root: string,
  payload: { readonly filename?: string; readonly dataUrl?: string },
): Promise<{ readonly storedPath: string; readonly size: number; readonly mimeType: string }> {
  return storeProjectUpload(root, payload, {
    scope: "translation",
    fallbackName: "translation-source",
    maxBytes: MAX_TRANSLATION_UPLOAD_BYTES,
    errorCode: "INVALID_TRANSLATION_UPLOAD",
  });
}

async function storeProjectUpload(
  root: string,
  payload: { readonly filename?: string; readonly dataUrl?: string },
  options: {
    readonly scope: string;
    readonly fallbackName: string;
    readonly maxBytes: number;
    readonly errorCode: string;
  },
): Promise<{ readonly storedPath: string; readonly size: number; readonly mimeType: string }> {
  const filename = safeUploadFileName(payload.filename || options.fallbackName);
  if (!payload.dataUrl) {
    throw new ApiError(400, options.errorCode, "Upload is missing dataUrl");
  }
  const parsed = parseDataUrl(payload.dataUrl);
  if (parsed.buffer.byteLength > options.maxBytes) {
    throw new ApiError(413, `${options.errorCode}_TOO_LARGE`, `${filename} exceeds ${options.maxBytes} bytes`);
  }
  const uploadDir = join(root, ".inkos", "uploads", safeUploadFileName(options.scope));
  await mkdir(uploadDir, { recursive: true });
  const storedName = `${Date.now()}-${filename}`;
  const storedPath = join(uploadDir, storedName);
  await writeFile(storedPath, parsed.buffer);
  return {
    storedPath: toPosixPath(relative(root, storedPath)),
    size: parsed.buffer.byteLength,
    mimeType: parsed.mimeType,
  };
}

function projectSkillsDir(root: string): string {
  return join(root, ".agents", "skills");
}

function projectSkillDir(root: string, id: string): string {
  return join(projectSkillsDir(root), id);
}

function projectSkillPath(root: string, id: string): string {
  return join(projectSkillDir(root, id), "SKILL.md");
}

function toStudioSkill(skill: AgentSkill, root: string, projectSkillIds: ReadonlySet<string>) {
  const projectPath = projectSkillPath(root, skill.id);
  const isProjectFile = projectSkillIds.has(skill.id);
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    body: skill.body,
    source: isProjectFile ? "project" : skill.source,
    editable: isProjectFile,
    path: isProjectFile ? relative(root, projectPath) : undefined,
  };
}

interface StudioSkillImportFile {
  readonly path: string;
  readonly buffer: Buffer;
}

function normalizeSkillImportPath(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_SKILL_IMPORT_PATH", "Skill import file path must be a string");
  }
  const normalized = value.trim().replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (
    !normalized
    || normalized.startsWith("/")
    || /^[a-zA-Z]:\//.test(normalized)
    || normalized.includes("\0")
  ) {
    throw new ApiError(400, "INVALID_SKILL_IMPORT_PATH", `Unsafe skill import path: ${value}`);
  }
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new ApiError(400, "INVALID_SKILL_IMPORT_PATH", `Unsafe skill import path: ${value}`);
  }
  return parts.join("/");
}

function normalizeSkillImportFiles(value: unknown): {
  readonly files: ReadonlyArray<StudioSkillImportFile>;
  readonly manifestPath: string;
} {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ApiError(400, "INVALID_SKILL_IMPORT", "Skill import requires at least one file");
  }
  if (value.length > MAX_SKILL_IMPORT_FILES) {
    throw new ApiError(413, "SKILL_IMPORT_TOO_MANY_FILES", `A skill may contain at most ${MAX_SKILL_IMPORT_FILES} files`);
  }

  const files: StudioSkillImportFile[] = [];
  const seenPathKeys = new Set<string>();
  let totalBytes = 0;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ApiError(400, "INVALID_SKILL_IMPORT", "Each skill import entry must be an object");
    }
    const record = item as Record<string, unknown>;
    const path = normalizeSkillImportPath(record.path);
    const pathKey = path.toLowerCase();
    if (seenPathKeys.has(pathKey)) {
      throw new ApiError(400, "INVALID_SKILL_IMPORT", `Duplicate skill import path: ${path}`);
    }
    if (typeof record.dataUrl !== "string") {
      throw new ApiError(400, "INVALID_SKILL_IMPORT", `Missing dataUrl for ${path}`);
    }
    const { buffer } = parseDataUrl(record.dataUrl);
    if (buffer.byteLength > MAX_SKILL_IMPORT_FILE_BYTES) {
      throw new ApiError(413, "SKILL_IMPORT_FILE_TOO_LARGE", `${path} exceeds ${MAX_SKILL_IMPORT_FILE_BYTES} bytes`);
    }
    totalBytes += buffer.byteLength;
    if (totalBytes > MAX_SKILL_IMPORT_TOTAL_BYTES) {
      throw new ApiError(413, "SKILL_IMPORT_TOO_LARGE", `Skill folder exceeds ${MAX_SKILL_IMPORT_TOTAL_BYTES} bytes`);
    }
    seenPathKeys.add(pathKey);
    files.push({ path, buffer });
  }

  const manifests = files.filter((file) => file.path === "SKILL.md" || file.path.endsWith("/SKILL.md"));
  if (manifests.length !== 1) {
    throw new ApiError(400, "INVALID_SKILL_IMPORT", "Skill import must contain exactly one SKILL.md");
  }
  const manifestPath = manifests[0]!.path;
  const folder = manifestPath === "SKILL.md"
    ? ""
    : manifestPath.slice(0, -"/SKILL.md".length);
  for (const file of files) {
    if (folder && !file.path.startsWith(`${folder}/`)) {
      throw new ApiError(400, "INVALID_SKILL_IMPORT_PATH", "All imported files must be inside the SKILL.md folder");
    }
  }
  return { files, manifestPath };
}

async function importStudioSkillFolder(
  root: string,
  payload: unknown,
): Promise<AgentSkill> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ApiError(400, "INVALID_SKILL_IMPORT", "Skill import payload must be an object");
  }
  const record = payload as Record<string, unknown>;
  const { files, manifestPath } = normalizeSkillImportFiles(record.files);
  const manifest = files.find((file) => file.path === manifestPath)!;
  let parsed: AgentSkill;
  try {
    parsed = parseAgentSkillDocument(manifest.buffer.toString("utf-8"), {
      skillPath: join(root, manifestPath),
      source: "project",
    });
  } catch (error) {
    throw new ApiError(
      400,
      "INVALID_SKILL_MANIFEST",
      error instanceof Error ? error.message : String(error),
    );
  }

  const targetDir = projectSkillDir(root, parsed.id);
  try {
    await access(targetDir);
    throw new ApiError(409, "SKILL_EXISTS", `Project skill already exists: ${parsed.id}`);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await mkdir(projectSkillsDir(root), { recursive: true });
  const stagingDir = join(projectSkillsDir(root), `.import-${randomUUID()}`);
  const folder = manifestPath === "SKILL.md"
    ? ""
    : manifestPath.slice(0, -"/SKILL.md".length);
  try {
    await mkdir(stagingDir, { recursive: true });
    for (const file of files) {
      const relativePath = folder ? file.path.slice(folder.length + 1) : file.path;
      const destination = join(stagingDir, relativePath);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, file.buffer);
    }
    await rename(stagingDir, targetDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  return { ...parsed, source: "project", baseDir: targetDir };
}

async function loadStudioSkills(root: string) {
  const configured = await loadAvailableAgentSkills({ projectRoot: root });
  const projectSkillIds = await listProjectSkillIds(root);
  const registry = createSkillRegistry({ skills: configured.skills });
  return {
    skills: registry.listSkills().map((skill) => toStudioSkill(skill, root, projectSkillIds)),
    diagnostics: configured.diagnostics,
  };
}

async function toStudioPromptPackPrompt(root: string, prompt: BuiltinPrompt) {
  const loaded = await loadPromptPackPrompt({ promptId: prompt.id, projectRoot: root });
  const overridePath = promptOverridePath(root, prompt.id);
  return {
    id: prompt.id,
    packId: prompt.packId,
    title: prompt.title,
    defaultContent: prompt.content,
    content: loaded.content,
    source: loaded.source,
    overridden: loaded.source === "project",
    // Windows 上 relative() 产生反斜杠，这个 path 会被前端展示/断言为 posix 相对路径
    path: loaded.source === "project" ? toPosixPath(relative(root, overridePath)) : undefined,
  };
}

function normalizeStudioPromptId(value: unknown): string {
  const promptId = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!promptId || !getBuiltinPrompt(promptId)) {
    throw new ApiError(404, "PROMPT_PACK_PROMPT_NOT_FOUND", `Prompt pack prompt not found: ${String(value)}`);
  }
  return promptId;
}

async function listProjectSkillIds(root: string): Promise<Set<string>> {
  try {
    const entries = await readdir(projectSkillsDir(root), { withFileTypes: true });
    const ids = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const id = normalizeStudioSkillId(entry.name, "skillId");
      try {
        const info = await stat(projectSkillPath(root, id));
        if (info.isFile()) ids.add(id);
      } catch {
        // Ignore incomplete project skill directories.
      }
    }
    return ids;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw error;
  }
}

function normalizeStudioPlayMode(value: unknown): PlayMode | undefined {
  try {
    return normalizeCorePlayMode(value);
  } catch {
    throw new ApiError(400, "INVALID_PLAY_MODE", `Invalid playMode: ${String(value)}`);
  }
}

function validateAgentActionExecution(args: {
  readonly instruction: string;
  readonly agentBookId: string | null | undefined;
  readonly requestedIntent?: RequestedIntent;
  readonly collectedToolExecs: ReadonlyArray<CollectedToolExec>;
  readonly language?: StudioLanguage;
}): string | undefined {
  const lang = args.language ?? "zh";
  const failedExec = args.collectedToolExecs.find(isLikelyFailedToolResult);
  if (failedExec) {
    const detail = failedExec.error ?? failedExec.result ?? pick(lang, "未知错误", "unknown error");
    return pick(
      lang,
      `${failedExec.label} 执行失败：${detail}`,
      `${failedExec.label} failed: ${detail}`,
    );
  }

  if (
    args.agentBookId
    && args.requestedIntent === "write_next"
    && !hasSuccessfulSubAgentExec(args.collectedToolExecs, "writer")
  ) {
    return pick(
      lang,
      "模型声称已完成下一章，但没有实际调用写作工具。请重试；如果仍失败，请检查模型是否支持工具调用。",
      "The model claimed the next chapter is done, but it never called the writing tool. Retry; if it keeps failing, check whether the model supports tool calls.",
    );
  }

  if (
    !args.agentBookId
    && args.requestedIntent === "create_book"
    && !hasSuccessfulSubAgentExec(args.collectedToolExecs, "architect")
  ) {
    return pick(
      lang,
      "已确认建书，但模型没有实际调用建书工具。请重试；如果仍失败，请检查模型是否支持工具调用。",
      "Book creation was confirmed, but the model never called the book setup tool. Retry; if it keeps failing, check whether the model supports tool calls.",
    );
  }

  if (args.requestedIntent === "short_run" && !hasSuccessfulToolExec(args.collectedToolExecs, "short_fiction_run")) {
    return pick(
      lang,
      "已确认生成短篇，但模型没有实际调用短篇生产工具。请重试；如果仍失败，请检查模型是否支持工具调用。",
      "Short fiction was confirmed, but the model never called the short fiction tool. Retry; if it keeps failing, check whether the model supports tool calls.",
    );
  }

  if (args.requestedIntent === "play_start" && !hasSuccessfulToolExec(args.collectedToolExecs, "play_start")) {
    return pick(
      lang,
      "已确认启动互动世界，但模型没有实际调用互动世界工具。请重试；如果仍失败，请检查模型是否支持工具调用。",
      "Starting the interactive world was confirmed, but the model never called the interactive world tool. Retry; if it keeps failing, check whether the model supports tool calls.",
    );
  }

  if (args.requestedIntent === "generate_cover" && !hasSuccessfulToolExec(args.collectedToolExecs, "generate_cover")) {
    return pick(
      lang,
      "已确认生成封面，但模型没有实际调用封面工具。请重试；如果仍失败，请检查模型是否支持工具调用。",
      "Cover generation was confirmed, but the model never called the cover tool. Retry; if it keeps failing, check whether the model supports tool calls.",
    );
  }

  return undefined;
}

type AgentFailureKind = "busy" | "llm" | "internal" | "unknown";

function classifyAgentFailure(message: string): AgentFailureKind {
  const text = message.trim();
  if (!text) return "unknown";
  if (/BookWriteLockError|locked by an active (?:InkOS|Yanzhou) write|BOOK_BUSY/i.test(text)) {
    return "busy";
  }
  if (
    /API\s*返回|上游|upstream|Bad Gateway|temporarily unavailable|rate limit|quota|API Key|unauthorized|forbidden|无法连接到 API|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|LLM returned empty response|Provider finish_reason|reasoning_content/i.test(text)
  ) {
    return "llm";
  }
  if (
    /PlannerParseError|Architect output missing|required sections|missing YAML frontmatter|frontmatter delimiters|parseMemo|Book creation artifact is incomplete|Short-hit draft is incomplete|工具执行失败|执行失败|sub_agent|tool execution|RUNTIME_STATE_DELTA|JSON parse|解析失败/i.test(text)
  ) {
    return "internal";
  }
  return "unknown";
}

function formatAgentFailure(
  message: string,
  lang: StudioLanguage = "zh",
): { readonly code: string; readonly message: string; readonly status: 409 | 500 | 502 } {
  const kind = classifyAgentFailure(message);
  if (kind === "busy") {
    return { code: "BOOK_BUSY", message, status: 409 };
  }
  if (kind === "llm") {
    return { code: "AGENT_LLM_ERROR", message, status: 502 };
  }
  if (kind === "internal") {
    return {
      code: "AGENT_INTERNAL_ERROR",
      message: pick(lang, `砚舟内部流程错误：${message}`, `Yanzhou internal pipeline error: ${message}`),
      status: 500,
    };
  }
  return { code: "AGENT_ERROR", message, status: 500 };
}

function formatAgentActionFailure(
  message: string,
  lang: StudioLanguage,
): { readonly code: string; readonly message: string; readonly status: 409 | 502 } {
  const failure = formatAgentFailure(message, lang);
  return failure.code === "BOOK_BUSY"
    ? { code: failure.code, message: failure.message, status: 409 }
    : { code: "AGENT_ACTION_FAILED", message, status: 502 };
}

interface CollectedToolExec {
  id: string;
  tool: string;
  agent?: string;
  label: string;
  status: "running" | "cancelling" | "completed" | "error" | "cancelled";
  args?: Record<string, unknown>;
  result?: string;
  details?: unknown;
  error?: string;
  stages?: Array<{ label: string; status: "pending" | "active" | "completed"; startedAt?: number; completedAt?: number }>;
  logs?: string[];
  startedAt: number;
  completedAt?: number;
  phase?: string;
  progress?: StudioTaskProgress;
  model?: string;
  service?: string;
  kernel?: string;
  reasoningEffort?: string;
  usage?: { readonly promptTokens?: number; readonly completionTokens?: number; readonly totalTokens?: number; readonly source: "actual" | "estimated" };
  truncated?: boolean;
  stopReason?: string;
  saveStatus?: "pending" | "saving" | "saved" | "failed";
  checkpoint?: { readonly at: number; readonly label: string; readonly bookId?: string; readonly chaptersWritten?: number };
  request?: StudioTaskRequest;
  artifacts?: ReadonlyArray<StudioTaskArtifact>;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function normalizeTaskUsage(raw: unknown): CollectedToolExec["usage"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const promptTokens = typeof rec.promptTokens === "number" && Number.isFinite(rec.promptTokens) ? rec.promptTokens : undefined;
  const completionTokens = typeof rec.completionTokens === "number" && Number.isFinite(rec.completionTokens) ? rec.completionTokens : undefined;
  const totalTokens = typeof rec.totalTokens === "number" && Number.isFinite(rec.totalTokens) ? rec.totalTokens : undefined;
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) return undefined;
  const source: "actual" | "estimated" = rec.source === "estimated" ? "estimated" : "actual";
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    source,
  };
}

class ConfirmedActionExecutionError extends Error {
  readonly exec: CollectedToolExec;

  constructor(message: string, exec: CollectedToolExec, cause?: unknown) {
    super(message);
    this.name = "ConfirmedActionExecutionError";
    this.exec = exec;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

function suppressManualTextForTool(exec: CollectedToolExec): boolean {
  return exec.tool === "play_start"
    || exec.tool === "play_step"
    || exec.tool === "play_revise"
    || exec.tool === "script_create"
    || exec.tool === "storyboard_create"
    || exec.tool === "interactive_film_create";
}

function hasSuccessfulToolOwnedResponse(execs: ReadonlyArray<CollectedToolExec>): boolean {
  return execs.some((exec) =>
    exec.status === "completed"
    && !isLikelyFailedToolResult(exec)
    && suppressManualTextForTool(exec)
  );
}

function manualToolAssistantMessage(
  responseText: string,
  exec: CollectedToolExec,
  provider: string,
  model: string,
): any {
  return {
    role: "assistant",
    content: [{ type: "text", text: suppressManualTextForTool(exec) ? "" : responseText }],
    api: "anthropic-messages",
    provider,
    model,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
}

function manualToolAppendOptions(sessionKind: SessionKind, exec: CollectedToolExec): {
  readonly sessionKind: SessionKind;
  readonly legacyDisplay: { readonly toolExecutions: readonly CollectedToolExec[] };
} {
  return {
    sessionKind,
    legacyDisplay: { toolExecutions: [exec] },
  };
}

function requirePayloadText(value: string | undefined, message: string): string {
  const text = value?.trim();
  if (!text) {
    throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", message);
  }
  return text;
}

function toolResultText(result: unknown, lang: StudioLanguage = "zh"): string {
  const text = extractToolError(result).trim();
  return text || pick(lang, "已完成。", "Done.");
}

async function executeConfirmedProductionAction(args: {
  readonly pipeline: PipelineRunner;
  readonly pipelineConfig: PipelineConfig;
  readonly root: string;
  readonly sessionId: string;
  readonly bookId: string | null;
  readonly streamSessionId: string;
  readonly instruction: string;
  readonly requestedIntent: RequestedIntent;
  readonly actionPayload?: ActionPayload;
  readonly requestedSkills?: ReadonlyArray<string>;
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly playMode?: PlayMode;
  readonly language?: StudioLanguage;
  readonly taskId: string;
  readonly sourceRequestId?: string;
  readonly signal: AbortSignal;
  readonly broadcast: (event: string, data: unknown) => void;
  readonly onPreviewText?: (text: string) => void;
  readonly onTaskChange: (exec: CollectedToolExec) => Promise<void>;
}): Promise<CollectedToolExec> {
  const lang = args.language ?? "zh";
  const id = args.taskId;
  const actionPayload = args.actionPayload;
  const configuredSkills = await loadAvailableAgentSkills({ projectRoot: args.root });
  const skillResolution = createSkillRegistry({ skills: configuredSkills.skills }).resolveSkills({
    requestedSkills: args.requestedSkills,
    disabledSkills: args.disabledSkills,
  });
  const requestedSkillActivations = skillResolution.usedSkills.map((skill) => ({ skill, resources: [] }));
  const productionSkills = (
    capability: Parameters<typeof resolveProductionSkillActivations>[1],
  ) => mergeActivatedSkillGuidance(
    resolveProductionSkillActivations(skillResolution.availableSkills, capability),
    requestedSkillActivations,
  );
  let tool: ReturnType<typeof createSubAgentTool>
    | ReturnType<typeof createGenerateCoverTool>
    | ReturnType<typeof createScriptCreationTool>
    | ReturnType<typeof createStoryboardCreationTool>
    | ReturnType<typeof createInteractiveFilmCreationTool>
    | ReturnType<typeof createTranslationCreateTool>
    | ReturnType<typeof createFanficBookTool>
    | ReturnType<typeof createContinuationImportTool>
    | ReturnType<typeof createSpinoffBookTool>
    | ReturnType<typeof createImitationBookTool>
    | ReturnType<typeof createPlayStartTool>
    | ReturnType<typeof createDraftStructureTool>
    | ReturnType<typeof createConnectChoiceTool>
    | ReturnType<typeof createRemoveNodeTool>
    | undefined;
  let params: Record<string, unknown>;
  let agent: string | undefined;

  if (args.requestedIntent === "create_book") {
    const payload = actionPayload?.createBook;
    const title = requirePayloadText(payload?.title, pick(lang, "确认建书缺少书名，请重新生成确认卡。", "The book creation confirmation is missing a title. Regenerate the confirmation card."));
    tool = createSubAgentTool(args.pipeline, null, args.root, {
      actionPayload,
      workerSkills: (worker) => worker === "architect" ? productionSkills("longWriting") : [],
    });
    agent = "architect";
    params = {
      agent,
      instruction: args.instruction,
      title,
      ...(payload?.genre ? { genre: payload.genre } : {}),
      ...(payload?.platform ? { platform: payload.platform } : {}),
      ...(payload?.language ? { language: payload.language } : {}),
      ...(payload?.targetChapters ? { targetChapters: payload.targetChapters } : {}),
      ...(payload?.chapterWordCount ? { chapterWordCount: payload.chapterWordCount } : {}),
    };
  } else if (args.requestedIntent === "short_run") {
    const payload = actionPayload?.shortRun;
    const direction = payload?.direction?.trim() || args.instruction.trim();
    if (!direction) throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", pick(lang, "确认短篇缺少方向，请重新生成确认卡。", "The short fiction confirmation is missing a direction. Regenerate the confirmation card."));
    params = {
      direction,
      ...(payload?.title ? { title: payload.title } : {}),
      ...(payload?.reference ? { reference: payload.reference } : {}),
      ...(payload?.storyId ? { storyId: payload.storyId } : {}),
      ...(payload?.chapters ? { chapters: payload.chapters } : {}),
      ...(payload?.charsPerChapter ? { charsPerChapter: payload.charsPerChapter } : {}),
      ...(payload?.cover !== undefined ? { cover: payload.cover } : {}),
    };
  } else if (args.requestedIntent === "write_next") {
    if (!args.bookId) {
      throw new ApiError(400, "BOOK_ID_REQUIRED", pick(lang, "写下一章需要先打开一本书。", "Writing the next chapter requires an active book."));
    }
    const chapterCount = actionPayload?.writeNext?.chapterCount ?? 1;
    tool = createSubAgentTool(args.pipeline, args.bookId, args.root, {
      language: lang,
      workerSkills: (worker) => worker === "writer" ? productionSkills("longWriting") : [],
    });
    agent = "writer";
    params = {
      agent: "writer",
      bookId: args.bookId,
      instruction: args.instruction,
      chapterCount,
    };
  } else if (args.requestedIntent === "generate_cover") {
    const payload = actionPayload?.generateCover;
    const title = requirePayloadText(payload?.title, pick(lang, "确认生成封面缺少标题，请重新生成确认卡。", "The cover generation confirmation is missing a title. Regenerate the confirmation card."));
    tool = createGenerateCoverTool(args.root, { actionPayload });
    params = {
      title,
      ...(payload?.intro ? { intro: payload.intro } : {}),
      ...(payload?.sellingPoints ? { sellingPoints: payload.sellingPoints } : {}),
      ...(payload?.coverPrompt ? { coverPrompt: payload.coverPrompt } : {}),
      ...(payload?.outputDir ? { outputDir: payload.outputDir } : {}),
    };
  } else if (args.requestedIntent === "script_create") {
    const payload = actionPayload?.scriptCreate;
    const title = requirePayloadText(payload?.title, pick(lang, "确认创建剧本缺少标题，请重新生成确认卡。", "The script creation confirmation is missing a title. Regenerate the confirmation card."));
    tool = createScriptCreationTool(args.pipeline, args.root, {
      actionPayload,
      language: lang,
      defaultSkills: productionSkills("script"),
    });
    params = {
      title,
      instruction: args.instruction,
      ...(payload?.sourceKind ? { sourceKind: payload.sourceKind } : {}),
      ...(payload?.targetFormat ? { targetFormat: payload.targetFormat } : {}),
      ...(payload?.sourceText ? { sourceText: payload.sourceText } : {}),
      ...(payload?.sourcePath ? { sourcePath: payload.sourcePath } : {}),
      ...(payload?.requirements ? { requirements: payload.requirements } : {}),
      ...(payload?.episodeCount ? { episodeCount: payload.episodeCount } : {}),
      ...(payload?.episodeDuration ? { episodeDuration: payload.episodeDuration } : {}),
      ...(payload?.projectId ? { projectId: payload.projectId } : {}),
      ...(payload?.outDir ? { outDir: payload.outDir } : {}),
    };
  } else if (args.requestedIntent === "storyboard_create") {
    const payload = actionPayload?.storyboardCreate;
    const title = requirePayloadText(payload?.title, pick(lang, "确认创建分镜缺少标题，请重新生成确认卡。", "The storyboard creation confirmation is missing a title. Regenerate the confirmation card."));
    tool = createStoryboardCreationTool(args.pipeline, args.root, {
      actionPayload,
      language: lang,
      defaultSkills: productionSkills("storyboard"),
    });
    params = {
      title,
      instruction: args.instruction,
      ...(payload?.sourceKind ? { sourceKind: payload.sourceKind } : {}),
      ...(payload?.sourceText ? { sourceText: payload.sourceText } : {}),
      ...(payload?.sourcePath ? { sourcePath: payload.sourcePath } : {}),
      ...(payload?.requirements ? { requirements: payload.requirements } : {}),
      ...(payload?.visualStyle ? { visualStyle: payload.visualStyle } : {}),
      ...(payload?.aspectRatio ? { aspectRatio: payload.aspectRatio } : {}),
      ...(payload?.granularity ? { granularity: payload.granularity } : {}),
      ...(payload?.maxShots ? { maxShots: payload.maxShots } : {}),
      ...(payload?.projectId ? { projectId: payload.projectId } : {}),
      ...(payload?.outDir ? { outDir: payload.outDir } : {}),
    };
  } else if (args.requestedIntent === "interactive_film_create") {
    const payload = actionPayload?.interactiveFilmCreate;
    const title = requirePayloadText(payload?.title, pick(lang, "确认创建互动影游缺少标题，请重新生成确认卡。", "The interactive film confirmation is missing a title. Regenerate the confirmation card."));
    tool = createInteractiveFilmCreationTool(args.pipeline, args.root, {
      actionPayload,
      language: lang,
      defaultSkills: productionSkills("interactiveFilm"),
    });
    params = {
      title,
      instruction: args.instruction,
      ...(payload?.sourceKind ? { sourceKind: payload.sourceKind } : {}),
      ...(payload?.sourceText ? { sourceText: payload.sourceText } : {}),
      ...(payload?.sourcePath ? { sourcePath: payload.sourcePath } : {}),
      ...(payload?.requirements ? { requirements: payload.requirements } : {}),
      ...(payload?.targetAudience ? { targetAudience: payload.targetAudience } : {}),
      ...(payload?.episodeCount ? { episodeCount: payload.episodeCount } : {}),
      ...(payload?.episodeDuration ? { episodeDuration: payload.episodeDuration } : {}),
      ...(payload?.budget ? { budget: payload.budget } : {}),
      ...(payload?.referenceMode ? { referenceMode: payload.referenceMode } : {}),
      ...(payload?.projectId ? { projectId: payload.projectId } : {}),
      ...(payload?.outDir ? { outDir: payload.outDir } : {}),
    };
  } else if (args.requestedIntent === "translation_create") {
    const payload = actionPayload?.translationCreate;
    const filePath = requirePayloadText(payload?.filePath, pick(lang, "确认创建翻译项目缺少文件路径，请重新生成确认卡。", "The translation confirmation is missing a file path. Regenerate the confirmation card."));
    const sourceLanguage = requirePayloadText(payload?.sourceLanguage, pick(lang, "确认创建翻译项目缺少源语言，请重新生成确认卡。", "The translation confirmation is missing a source language. Regenerate the confirmation card."));
    const targetLanguage = requirePayloadText(payload?.targetLanguage, pick(lang, "确认创建翻译项目缺少目标语言，请重新生成确认卡。", "The translation confirmation is missing a target language. Regenerate the confirmation card."));
    tool = createTranslationCreateTool(args.root, { actionPayload });
    params = {
      filePath,
      sourceLanguage,
      targetLanguage,
      ...(payload?.title ? { title: payload.title } : {}),
      ...(payload?.segmentMaxChars ? { segmentMaxChars: payload.segmentMaxChars } : {}),
    };
  } else if (args.requestedIntent === "fanfic_init") {
    const payload = actionPayload?.fanficCreate;
    const title = requirePayloadText(payload?.title, pick(lang, "确认创建同人缺少书名，请补充后重新确认。", "The fanfiction confirmation is missing a title."));
    if (!payload?.sourceText?.trim() && !payload?.sourcePath?.trim()) {
      throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", pick(lang, "创建同人需要原作资料或上传文件。", "Fanfiction creation requires source material or an uploaded file."));
    }
    tool = createFanficBookTool(args.pipeline, args.root, {
      defaultSkills: productionSkills("longWriting"),
    });
    params = {
      title,
      ...(payload.sourceText ? { sourceText: payload.sourceText } : {}),
      ...(payload.sourcePath ? { sourcePath: payload.sourcePath } : {}),
      ...(payload.sourceName ? { sourceName: payload.sourceName } : {}),
      mode: payload.mode ?? "canon",
      ...(payload.genre ? { genre: payload.genre } : {}),
      ...(payload.platform ? { platform: payload.platform } : {}),
      language: payload.language ?? lang,
      ...(payload.targetChapters ? { targetChapters: payload.targetChapters } : {}),
      ...(payload.chapterWordCount ? { chapterWordCount: payload.chapterWordCount } : {}),
    };
  } else if (args.requestedIntent === "continuation_import") {
    const payload = actionPayload?.continuationImport;
    const sourcePath = requirePayloadText(payload?.sourcePath, pick(lang, "导入续写需要上传文件或章节目录。", "Continuation import requires an uploaded file or chapter directory."));
    const targetBookId = payload?.bookId ?? args.bookId ?? undefined;
    if (!targetBookId && !payload?.title?.trim()) {
      throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", pick(lang, "导入续写需要选择已有书籍或填写新书名。", "Continuation import requires an existing book or a new title."));
    }
    tool = createContinuationImportTool(args.pipeline, args.bookId, args.root, {
      defaultSkills: productionSkills("longWriting"),
    });
    params = {
      ...(targetBookId ? { bookId: targetBookId } : {}),
      ...(payload?.title ? { title: payload.title } : {}),
      sourcePath,
      ...(payload?.splitPattern ? { splitPattern: payload.splitPattern } : {}),
      ...(payload?.resumeFrom ? { resumeFrom: payload.resumeFrom } : {}),
      ...(payload?.genre ? { genre: payload.genre } : {}),
      ...(payload?.platform ? { platform: payload.platform } : {}),
      language: payload?.language ?? lang,
      ...(payload?.targetChapters ? { targetChapters: payload.targetChapters } : {}),
      ...(payload?.chapterWordCount ? { chapterWordCount: payload.chapterWordCount } : {}),
    };
  } else if (args.requestedIntent === "spinoff_create") {
    const payload = actionPayload?.spinoffCreate;
    const title = requirePayloadText(payload?.title, pick(lang, "确认创建番外缺少书名。", "The side-story confirmation is missing a title."));
    const parentBookId = requirePayloadText(payload?.parentBookId ?? args.bookId ?? undefined, pick(lang, "创建番外需要指定正传书籍。", "Side-story creation requires a parent book."));
    tool = createSpinoffBookTool(args.pipeline, args.root, {
      defaultSkills: productionSkills("longWriting"),
    });
    params = {
      title,
      parentBookId,
      ...(payload?.direction ? { direction: payload.direction } : {}),
      ...(payload?.genre ? { genre: payload.genre } : {}),
      ...(payload?.platform ? { platform: payload.platform } : {}),
      ...(payload?.language ? { language: payload.language } : {}),
      ...(payload?.targetChapters ? { targetChapters: payload.targetChapters } : {}),
      ...(payload?.chapterWordCount ? { chapterWordCount: payload.chapterWordCount } : {}),
    };
  } else if (args.requestedIntent === "style_imitation") {
    const payload = actionPayload?.imitationCreate;
    const title = requirePayloadText(payload?.title, pick(lang, "确认创建仿写缺少书名。", "The imitation confirmation is missing a title."));
    const storyIdea = requirePayloadText(payload?.storyIdea, pick(lang, "仿写需要一个原创故事方向。", "Style imitation requires an original story idea."));
    if (!payload?.referenceText?.trim() && !payload?.referencePath?.trim()) {
      throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", pick(lang, "仿写需要参考文本或上传文件。", "Style imitation requires reference text or an uploaded file."));
    }
    tool = createImitationBookTool(args.pipeline, args.root, {
      defaultSkills: productionSkills("longWriting"),
    });
    params = {
      title,
      storyIdea,
      ...(payload.referenceText ? { referenceText: payload.referenceText } : {}),
      ...(payload.referencePath ? { referencePath: payload.referencePath } : {}),
      ...(payload.sourceName ? { sourceName: payload.sourceName } : {}),
      ...(payload.genre ? { genre: payload.genre } : {}),
      ...(payload.platform ? { platform: payload.platform } : {}),
      language: payload.language ?? lang,
      ...(payload.targetChapters ? { targetChapters: payload.targetChapters } : {}),
      ...(payload.chapterWordCount ? { chapterWordCount: payload.chapterWordCount } : {}),
    };
  } else if (args.requestedIntent === "play_start") {
    const payload = actionPayload?.playStart;
    const title = requirePayloadText(payload?.title, pick(lang, "确认启动互动世界缺少标题，请重新生成确认卡。", "The interactive world start confirmation is missing a title. Regenerate the confirmation card."));
    const fallbackScene = [payload?.premise, args.instruction].filter((part): part is string => typeof part === "string" && part.trim().length > 0).join("\n\n");
    const initialScene = payload?.initialScene?.trim() || fallbackScene.trim();
    const confirmedActionPayload: ActionPayload | undefined = actionPayload
      ? {
        ...actionPayload,
        playStart: {
          ...payload,
          title,
          ...(initialScene ? { initialScene } : {}),
        },
      }
      : undefined;
    tool = createPlayStartTool(args.pipeline, args.root, args.sessionId, args.playMode, {
      actionPayload: confirmedActionPayload,
      defaultSkills: productionSkills("play"),
    });
    params = {
      title,
      ...(payload?.premise ? { premise: payload.premise } : {}),
      ...(payload?.worldContract ? { worldContract: payload.worldContract } : {}),
      ...(payload?.visualContract ? { visualContract: payload.visualContract } : {}),
      ...(payload?.mode ? { mode: payload.mode } : {}),
      ...(initialScene ? { initialScene } : {}),
      ...(payload?.suggestedActions ? { suggestedActions: payload.suggestedActions } : {}),
    };
  } else if (args.requestedIntent === "draft_structure") {
    const payload = actionPayload?.draftStructure;
    const projectId = payload?.projectId ?? args.bookId;
    if (!projectId) throw new ApiError(400, "INVALID_ID", "interactive-film action requires a project id (bookId)");
    const agentCtx = args.pipeline.createAgentContext("film-authoring", projectId);
    const deps = filmLLMDepsFromClient(agentCtx.client, agentCtx.model, {
      activatedSkills: () => productionSkills("interactiveFilm"),
    });
    tool = createDraftStructureTool(args.root, projectId, deps, lang);
    params = {
      instruction: payload?.instruction?.trim() || args.instruction,
    };
  } else if (args.requestedIntent === "connect_choice") {
    const payload = actionPayload?.connectChoice;
    if (!payload?.node) {
      throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", pick(lang, "确认连接选择缺少节点数据，请重新生成确认卡。", "The connect-choice confirmation is missing node data. Regenerate the confirmation card."));
    }
    const projectId = payload?.projectId ?? args.bookId;
    if (!projectId) throw new ApiError(400, "INVALID_ID", "interactive-film action requires a project id (bookId)");
    tool = createConnectChoiceTool(args.root, projectId);
    params = {
      node: payload.node,
    };
  } else if (args.requestedIntent === "remove_node") {
    const payload = actionPayload?.removeNode;
    if (!payload?.nodeId) {
      throw new ApiError(400, "CONFIRMED_ACTION_PAYLOAD_INCOMPLETE", pick(lang, "确认删除节点缺少 nodeId，请重新生成确认卡。", "The remove-node confirmation is missing a nodeId. Regenerate the confirmation card."));
    }
    const projectId = payload?.projectId ?? args.bookId;
    if (!projectId) throw new ApiError(400, "INVALID_ID", "interactive-film action requires a project id (bookId)");
    tool = createRemoveNodeTool(args.root, projectId);
    params = {
      nodeId: payload.nodeId,
    };
  } else {
    throw new ApiError(400, "UNSUPPORTED_CONFIRMED_ACTION", `Unsupported confirmed action: ${args.requestedIntent}`);
  }

  const nowStart = Date.now();
  const toolName = tool?.name ?? "short_fiction_run";
  const stageLabels = productionStages(args.requestedIntent, lang) ?? (agent ? pipelineStages(agent, lang) : undefined);
  const exec: CollectedToolExec = {
    id,
    tool: toolName,
    agent,
    label: resolveToolLabel(toolName, agent, lang),
    status: "running",
    args: params,
    stages: stageLabels?.map((label, idx) => ({
      label,
      status: idx === 0 ? "active" as const : "pending" as const,
      ...(idx === 0 ? { startedAt: nowStart } : {}),
    })),
    startedAt: nowStart,
  };

  await args.onTaskChange(exec);

  // background: true 标明这是后台生产任务的工具启动（聊天轮工具不带）。
  // free-text 命中写章启发式时前端在发送时无法预知这轮会按任务执行，
  // 收到这个标记后把该轮从聊天轮重分类为任务轮。
  args.broadcast("tool:start", {
    sessionId: args.streamSessionId,
    id,
    tool: toolName,
    args: params,
    stages: exec.stages?.map(stage => stage.label),
    background: true,
    ...(args.sourceRequestId ? { sourceRequestId: args.sourceRequestId } : {}),
  });

  try {
    const update = (partialResult: unknown) => {
      const progress = toolResultText(partialResult, lang);
      if (progress) {
        observeProductionStage(args.requestedIntent, exec, progress);
        exec.logs = [...(exec.logs ?? []), progress].slice(-80);
        if (!productionStages(args.requestedIntent, lang)) args.onPreviewText?.(progress);
      }
      void args.onTaskChange(exec).catch(() => undefined);
    };
    const kernel = kernelAction({ ...args, params });
    if (!kernel && !tool) throw new Error(`No production tool for ${args.requestedIntent}`);
    const result = kernel ? await kernel(update) : await tool!.execute(
      id,
      params as never,
      args.signal,
      update,
    );
    if (args.signal.aborted) {
      throw new Error("Task aborted");
    }
    const rawResult = result as {
      isError?: boolean;
      details?: Record<string, unknown>;
    } | null | undefined;
    const details = rawResult?.details && typeof rawResult.details === "object" ? rawResult.details : undefined;
    const normalizedUsage = normalizeTaskUsage(details?.usage ?? details?.tokenUsage);
    if (normalizedUsage) exec.usage = normalizedUsage;
    if (details?.truncated === true) exec.truncated = true;
    if (typeof details?.stopReason === "string" && details.stopReason) exec.stopReason = details.stopReason;
    if (typeof details?.kernel === "string" && details.kernel) exec.kernel = details.kernel;
    const appliedReasoning = typeof details?.appliedReasoningEffort === "string"
      ? details.appliedReasoningEffort
      : (typeof details?.reasoningEffort === "string" ? details.reasoningEffort : undefined);
    if (appliedReasoning) exec.reasoningEffort = appliedReasoning;
    // 工具可以在结果里带 isError=true 表示"执行完成但结果需要人工处理"
    //（如写章完成但审稿未通过）：任务卡按错误态展示，请求仍按成功返回结果文本。
    const resultIsError = Boolean(rawResult?.isError);
    const finishedAt = Date.now();
    exec.status = resultIsError ? "error" : "completed";
    exec.completedAt = finishedAt;
    exec.result = toolResultText(result, lang);
    exec.details = details;
    exec.phase = undefined;
    exec.saveStatus = resultIsError ? "pending" : "saved";
    if (resultIsError) exec.error = exec.result;
    if (!resultIsError) exec.stages = exec.stages?.map((stage) => ({
      ...stage,
      status: "completed" as const,
      startedAt: stage.startedAt ?? exec.startedAt,
      completedAt: stage.completedAt ?? finishedAt,
    }));
    await args.onTaskChange(exec);
    args.broadcast("tool:end", {
      sessionId: args.streamSessionId,
      id,
      tool: toolName,
      result,
      details: exec.details,
      isError: resultIsError,
    });
    return exec;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cancelled = args.signal.aborted;
    const finalMessage = cancelled
      ? pick(lang, "任务已停止。已经写入的章节与状态文件会保留，可从检查点重新执行。", "Task stopped. Chapters and state files already written are kept; you can resume from the checkpoint.")
      : message;
    const result = { content: [{ type: "text", text: finalMessage }] };
    exec.status = cancelled ? "cancelled" : "error";
    exec.completedAt = Date.now();
    exec.error = finalMessage;
    exec.phase = undefined;
    await args.onTaskChange(exec);
    args.broadcast("tool:end", {
      sessionId: args.streamSessionId,
      id,
      tool: toolName,
      result,
      isError: true,
    });
    throw new ConfirmedActionExecutionError(finalMessage, exec, error);
  }
}

interface StudioBookListSummary {
  readonly id: string;
  readonly title: string;
  readonly genre: string;
  readonly status: string;
  readonly chaptersWritten: number;
  readonly [key: string]: unknown;
}

// --- Event bus types ---

type EventHandler = (event: string, data: unknown, seq?: number) => void;
/** 本机 Agent 调用的异步上下文：把内核阶段事件关联回会话/任务（并发调用互不串扰）。 */
const localAgentPhaseContext = new AsyncLocalStorage<{ readonly sessionId?: string; readonly taskId?: string; readonly bookId?: string }>();

interface ServiceConfigEntry {
  service: string;
  name?: string;
  baseUrl?: string;
  models?: string[];
  temperature?: number;
  apiFormat?: "chat" | "responses";
  stream?: boolean;
}

type LLMConfigSource = "env" | "studio";

interface EnvConfigSummary {
  detected: boolean;
  provider: string | null;
  service?: string | null;
  baseUrl: string | null;
  model: string | null;
  hasApiKey: boolean;
}

interface EnvConfigValues extends EnvConfigSummary {
  apiKey: string | null;
}

interface EnvConfigStatus {
  project: EnvConfigSummary;
  global: EnvConfigSummary;
  effectiveSource: "project" | "global" | null;
  runtimeUsesEnv: false;
}

interface ServiceProbeResult {
  ok: boolean;
  models: Array<{ id: string; name: string }>;
  selectedModel?: string;
  apiFormat?: "chat" | "responses";
  stream?: boolean;
  baseUrl?: string;
  modelsSource?: "api" | "fallback";
  error?: string;
}

const BOOK_MUTATION_EVENTS = new Set([
  "book:created",
  "book:updated",
  "book:deleted",
  "write:complete",
  "chapter:deleted",
  "chapter:restored",
  "draft:complete",
  "import:complete",
  "fanfic:complete",
  "fanfic:refresh:complete",
  "rewrite:complete",
  "revise:complete",
  "foundation:revised",
  "repair-state:complete",
  "resync:complete",
  "style:complete",
]);

function deriveBookIdFromTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}

async function completeBookExists(bookDir: string): Promise<boolean> {
  try {
    await access(join(bookDir, "book.json"));
    await access(join(bookDir, "story", "story_bible.md"));
    return true;
  } catch {
    return false;
  }
}

function resolveArchitectBookIdFromArgs(args?: Record<string, unknown>): string | null {
  if (!args || args.agent !== "architect" || args.revise === true) return null;
  if (typeof args.bookId === "string" && args.bookId.trim()) return args.bookId.trim();
  if (typeof args.title === "string" && args.title.trim()) {
    return deriveBookIdFromTitle(args.title) || null;
  }
  return null;
}

function resolveCreatedBookIdFromToolExecs(execs: ReadonlyArray<CollectedToolExec>): string | null {
  for (let i = execs.length - 1; i >= 0; i -= 1) {
    const exec = execs[i];
    if (exec.status !== "completed") continue;

    const details = exec.details as { kind?: unknown; bookId?: unknown } | undefined;
    if (details?.kind === "book_created" && typeof details.bookId === "string" && details.bookId.trim()) {
      return details.bookId.trim();
    }
  }
  return null;
}

function resolveCreatedBookIdFromDetails(details: Readonly<Record<string, unknown>> | undefined): string | null {
  if (details?.kind === "book_created" && typeof details.bookId === "string" && details.bookId.trim()) {
    return details.bookId.trim();
  }
  return null;
}

async function loadStudioBookListSummary(
  state: StateManager,
  bookId: string,
): Promise<StudioBookListSummary> {
  const book = await state.loadBookConfig(bookId);
  const readOnlyFn = (state as { getNextChapterNumberReadOnly?: (id: string) => Promise<number> }).getNextChapterNumberReadOnly;
  const nextChapter = typeof readOnlyFn === "function"
    ? await readOnlyFn.call(state, bookId)
    : await state.getNextChapterNumber(bookId);
  return { ...book, chaptersWritten: nextChapter - 1 };
}

function isCustomServiceId(serviceId: string): boolean {
  return serviceId === "custom" || serviceId.startsWith("custom:");
}

function serviceConfigKey(entry: ServiceConfigEntry): string {
  return entry.service === "custom" ? `custom:${entry.name ?? "Custom"}` : entry.service;
}

function normalizeServiceModelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const model = item.trim();
    const key = model.toLowerCase();
    if (!model || seen.has(key) || !isTextChatModelId(model)) continue;
    seen.add(key);
    models.push(model);
  }
  return models;
}

function mergeServiceModelIds(...groups: ReadonlyArray<readonly string[] | undefined>): string[] {
  return normalizeServiceModelIds(groups.flatMap((group) => group ?? []));
}

function normalizeServiceEntry(serviceId: string, value: Record<string, unknown>): ServiceConfigEntry {
  if (serviceId.startsWith("custom:")) {
    return {
      service: "custom",
      name: decodeURIComponent(serviceId.slice("custom:".length)),
      ...(typeof value.baseUrl === "string" && value.baseUrl.length > 0 ? { baseUrl: value.baseUrl } : {}),
      ...(Array.isArray(value.models) ? { models: normalizeServiceModelIds(value.models) } : {}),
      ...(typeof value.temperature === "number" ? { temperature: value.temperature } : {}),
      ...(value.apiFormat === "chat" || value.apiFormat === "responses" ? { apiFormat: value.apiFormat } : {}),
      ...(typeof value.stream === "boolean" ? { stream: value.stream } : {}),
    };
  }

  if (serviceId === "custom") {
    return {
      service: "custom",
      ...(typeof value.name === "string" && value.name.length > 0 ? { name: value.name } : {}),
      ...(typeof value.baseUrl === "string" && value.baseUrl.length > 0 ? { baseUrl: value.baseUrl } : {}),
      ...(Array.isArray(value.models) ? { models: normalizeServiceModelIds(value.models) } : {}),
      ...(typeof value.temperature === "number" ? { temperature: value.temperature } : {}),
      ...(value.apiFormat === "chat" || value.apiFormat === "responses" ? { apiFormat: value.apiFormat } : {}),
      ...(typeof value.stream === "boolean" ? { stream: value.stream } : {}),
    };
  }

  return {
    service: serviceId,
    ...(Array.isArray(value.models) ? { models: normalizeServiceModelIds(value.models) } : {}),
    ...(typeof value.temperature === "number" ? { temperature: value.temperature } : {}),
    ...(value.apiFormat === "chat" || value.apiFormat === "responses" ? { apiFormat: value.apiFormat } : {}),
    ...(typeof value.stream === "boolean" ? { stream: value.stream } : {}),
  };
}

function normalizeConfigSource(value: unknown): LLMConfigSource {
  return value === "studio" ? "studio" : "env";
}

function normalizeServiceConfig(raw: unknown): ServiceConfigEntry[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
      .map((entry) => ({
        service: typeof entry.service === "string" && entry.service.length > 0 ? entry.service : "custom",
        ...(typeof entry.name === "string" && entry.name.length > 0 ? { name: entry.name } : {}),
        ...(typeof entry.baseUrl === "string" && entry.baseUrl.length > 0 ? { baseUrl: entry.baseUrl } : {}),
        ...(Array.isArray(entry.models) ? { models: normalizeServiceModelIds(entry.models) } : {}),
        ...(typeof entry.temperature === "number" ? { temperature: entry.temperature } : {}),
        ...(entry.apiFormat === "chat" || entry.apiFormat === "responses" ? { apiFormat: entry.apiFormat } : {}),
        ...(typeof entry.stream === "boolean" ? { stream: entry.stream } : {}),
      }));
  }

  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>)
      .filter(([, value]) => value && typeof value === "object")
      .map(([serviceId, value]) => normalizeServiceEntry(serviceId, value as Record<string, unknown>));
  }

  return [];
}

function mergeServiceConfig(existing: ServiceConfigEntry[], updates: ServiceConfigEntry[]): ServiceConfigEntry[] {
  const merged = new Map(existing.map((entry) => [serviceConfigKey(entry), entry]));
  for (const update of updates) {
    const key = serviceConfigKey(update);
    const previous = merged.get(key);
    merged.set(key, {
      ...previous,
      ...update,
      ...(update.models === undefined && previous?.models ? { models: previous.models } : {}),
    });
  }
  return [...merged.values()];
}

function normalizeCoverConfig(raw: unknown): { service: string; model: string; baseUrl?: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const service = typeof record.service === "string" ? record.service : "";
  const preset = resolveCoverProviderPreset(service);
  if (!preset) return undefined;
  const requestedModel = typeof record.model === "string" ? record.model.trim() : "";
  const model = requestedModel && preset.models.includes(requestedModel)
    ? requestedModel
    : preset.defaultModel;
  const baseUrl = normalizeCoverBaseUrl(record.baseUrl);
  return {
    service: preset.service,
    model,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function syncTopLevelLlmMirror(llm: Record<string, unknown>): void {
  const selectedService = typeof llm.service === "string" ? llm.service : undefined;
  if (!selectedService) return;

  if (isLocalAgentServiceId(selectedService)) {
    const defaultModel = typeof llm.defaultModel === "string" && llm.defaultModel.trim()
      ? llm.defaultModel.trim()
      : LOCAL_AGENT_DEFAULT_MODEL;
    const services = normalizeServiceConfig(llm.services);
    if (!services.some((entry) => serviceConfigKey(entry) === selectedService)) {
      llm.services = [...services, {
        service: LOCAL_AGENT_SERVICE_ID,
        models: [defaultModel],
        apiFormat: "chat",
        stream: false,
      }];
    }
    llm.provider = "custom";
    llm.baseUrl = LOCAL_AGENT_BASE_URL;
    llm.defaultModel = defaultModel;
    llm.model = defaultModel;
    llm.apiFormat = "chat";
    llm.stream = false;
    return;
  }

  const services = normalizeServiceConfig(llm.services);
  const selectedEntry = services.find((entry) => serviceConfigKey(entry) === selectedService)
    ?? (!isCustomServiceId(selectedService) ? { service: selectedService } : undefined);
  if (!selectedEntry) return;

  const preset = resolveServicePreset(selectedEntry.service);
  llm.provider = resolveServiceProviderFamily(selectedEntry.service) ?? "openai";
  llm.baseUrl = selectedEntry.baseUrl ?? preset?.baseUrl ?? "";

  const defaultModel = typeof llm.defaultModel === "string" ? llm.defaultModel.trim() : "";
  if (defaultModel) llm.model = defaultModel;
  if (selectedEntry.temperature !== undefined) llm.temperature = selectedEntry.temperature;
  if (selectedEntry.apiFormat !== undefined) llm.apiFormat = selectedEntry.apiFormat;
  if (selectedEntry.stream !== undefined) llm.stream = selectedEntry.stream;
}

async function loadRawConfig(root: string): Promise<Record<string, unknown>> {
  const configPath = join(root, "inkos.json");
  const raw = await readFile(configPath, "utf-8");
  return JSON.parse(raw) as Record<string, unknown>;
}

async function saveRawConfig(root: string, config: Record<string, unknown>): Promise<void> {
  await writeFile(join(root, "inkos.json"), JSON.stringify(config, null, 2), "utf-8");
}

type ChapterReviewMode = "auto" | "manual";

function normalizeChapterReviewMode(mode: unknown): ChapterReviewMode {
  return mode === "manual" ? "manual" : "auto";
}

function readProjectChapterReviewMode(config: Record<string, unknown>): ChapterReviewMode {
  const writing = config.writing && typeof config.writing === "object" && !Array.isArray(config.writing)
    ? config.writing as Record<string, unknown>
    : {};
  return normalizeChapterReviewMode(writing.reviewMode);
}

function readBookChapterReviewMode(rawBook: Record<string, unknown>): ChapterReviewMode | undefined {
  const writing = rawBook.writing && typeof rawBook.writing === "object" && !Array.isArray(rawBook.writing)
    ? rawBook.writing as Record<string, unknown>
    : undefined;
  if (!writing || writing.reviewMode !== "manual" && writing.reviewMode !== "auto") return undefined;
  return writing.reviewMode;
}

async function loadRawBookConfig(root: string, bookId: string): Promise<Record<string, unknown>> {
  const raw = await readFile(join(root, "books", bookId, "book.json"), "utf-8");
  return JSON.parse(raw) as Record<string, unknown>;
}

async function resolveBookChapterReviewMode(root: string, bookId: string | undefined, projectMode: ChapterReviewMode): Promise<ChapterReviewMode> {
  if (!bookId || !isSafeBookId(bookId)) return projectMode;
  try {
    const rawBook = await loadRawBookConfig(root, bookId);
    return readBookChapterReviewMode(rawBook) ?? projectMode;
  } catch {
    return projectMode;
  }
}

type RevisionGateSetting = "strict" | "lenient" | "always";

function normalizeRevisionGate(gate: unknown): RevisionGateSetting {
  return gate === "lenient" || gate === "always" ? gate : "strict";
}

function readProjectRevisionGate(config: Record<string, unknown>): RevisionGateSetting {
  const writing = config.writing && typeof config.writing === "object" && !Array.isArray(config.writing)
    ? config.writing as Record<string, unknown>
    : {};
  return normalizeRevisionGate(writing.revisionGate);
}

function readBookRevisionGate(rawBook: Record<string, unknown>): RevisionGateSetting | undefined {
  const writing = rawBook.writing && typeof rawBook.writing === "object" && !Array.isArray(rawBook.writing)
    ? rawBook.writing as Record<string, unknown>
    : undefined;
  if (!writing || writing.revisionGate !== "strict" && writing.revisionGate !== "lenient" && writing.revisionGate !== "always") return undefined;
  return writing.revisionGate;
}

async function resolveBookRevisionGate(root: string, bookId: string | undefined, projectGate: RevisionGateSetting): Promise<RevisionGateSetting> {
  if (!bookId || !isSafeBookId(bookId)) return projectGate;
  try {
    const rawBook = await loadRawBookConfig(root, bookId);
    return readBookRevisionGate(rawBook) ?? projectGate;
  } catch {
    return projectGate;
  }
}

function unquoteEnvValue(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith("\"") && trimmed.endsWith("\"")) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function toEnvConfigSummary(values: EnvConfigValues): EnvConfigSummary {
  return {
    detected: values.detected,
    provider: values.provider,
    service: values.service ?? null,
    baseUrl: values.baseUrl,
    model: values.model,
    hasApiKey: values.hasApiKey,
  };
}

async function readEnvConfigValues(path: string): Promise<EnvConfigValues> {
  try {
    const raw = await readFile(path, "utf-8");
    const values = new Map<string, string>();

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match) continue;
      const [, key, value] = match;
      values.set(key, unquoteEnvValue(value));
    }

    const provider = values.get("INKOS_LLM_PROVIDER") ?? null;
    const service = values.get("INKOS_LLM_SERVICE") ?? null;
    const baseUrl = values.get("INKOS_LLM_BASE_URL") ?? null;
    const model = values.get("INKOS_LLM_MODEL") ?? null;
    const apiKey = values.get("INKOS_LLM_API_KEY") ?? "";
    const detected = Boolean(provider || service || baseUrl || model || apiKey);

    return {
      detected,
      provider,
      service,
      baseUrl,
      model,
      hasApiKey: apiKey.length > 0,
      apiKey: apiKey.length > 0 ? apiKey : null,
    };
  } catch {
    return {
      detected: false,
      provider: null,
      service: null,
      baseUrl: null,
      model: null,
      hasApiKey: false,
      apiKey: null,
    };
  }
}

async function readEnvConfigStatus(root: string): Promise<EnvConfigStatus> {
  const project = await readEnvConfigValues(join(root, ".env"));
  const global = await readEnvConfigValues(GLOBAL_ENV_PATH);
  return {
    project: toEnvConfigSummary(project),
    global: toEnvConfigSummary(global),
    effectiveSource: project.detected ? "project" : global.detected ? "global" : null,
    runtimeUsesEnv: false,
  };
}

async function readEffectiveEnvConfigValues(root: string): Promise<{ source: "project" | "global"; values: EnvConfigValues } | null> {
  const project = await readEnvConfigValues(join(root, ".env"));
  if (project.detected) return { source: "project", values: project };
  const global = await readEnvConfigValues(GLOBAL_ENV_PATH);
  if (global.detected) return { source: "global", values: global };
  return null;
}

async function resolveConfiguredServiceBaseUrl(root: string, serviceId: string, inlineBaseUrl?: string): Promise<string | undefined> {
  if (inlineBaseUrl?.trim()) return inlineBaseUrl.trim();

  if (!isCustomServiceId(serviceId)) {
    return resolveServicePreset(serviceId)?.baseUrl;
  }

  try {
    const config = await loadRawConfig(root);
    const services = normalizeServiceConfig((config.llm as Record<string, unknown> | undefined)?.services);
    const matched = services.find((entry) => serviceConfigKey(entry) === serviceId);
    return matched?.baseUrl;
  } catch {
    return undefined;
  }
}

async function resolveConfiguredServiceEntry(root: string, serviceId: string): Promise<ServiceConfigEntry | undefined> {
  try {
    const config = await loadRawConfig(root);
    const services = normalizeServiceConfig((config.llm as Record<string, unknown> | undefined)?.services);
    return services.find((entry) => serviceConfigKey(entry) === serviceId);
  } catch {
    return undefined;
  }
}

function buildProbePlans(
  preferredApiFormat: "chat" | "responses" | undefined,
  preferredStream: boolean | undefined,
): Array<{ apiFormat: "chat" | "responses"; stream: boolean }> {
  const candidates: Array<{ apiFormat: "chat" | "responses"; stream: boolean }> = [];
  const seen = new Set<string>();
  const push = (apiFormat: "chat" | "responses", stream: boolean) => {
    const key = `${apiFormat}:${stream ? "1" : "0"}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ apiFormat, stream });
  };

  if (preferredApiFormat) {
    push(preferredApiFormat, preferredStream ?? false);
    if (preferredStream) push(preferredApiFormat, false);
    return candidates;
  }

  push("chat", false);
  push("responses", false);
  return candidates;
}

function buildModelCandidates(args: {
  preferredModel?: string;
  configModel?: string;
  envModel?: string | null;
  discoveredModels: Array<{ id: string; name: string }>;
  includeGenericFallbacks?: boolean;
}): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const push = (value: string | null | undefined) => {
    if (!value || value.trim().length === 0) return;
    const id = value.trim();
    if (seen.has(id)) return;
    seen.add(id);
    candidates.push(id);
  };

  push(args.preferredModel);
  push(args.configModel);
  push(args.envModel ?? undefined);
  for (const model of args.discoveredModels.slice(0, MAX_DISCOVERED_MODELS_TO_PING)) push(model.id);
  if (args.includeGenericFallbacks === false) return candidates;
  for (const fallback of [
    "gpt-5.4",
    "gpt-4o",
    "claude-sonnet-4-6",
    "MiniMax-M2.7",
    "kimi-k2.5",
  ].slice(0, MAX_GENERIC_FALLBACK_MODELS_TO_PING)) {
    push(fallback);
  }
  return candidates;
}

function yamlScalar(value: unknown): string {
  return JSON.stringify(String(value ?? ""));
}

function radarTimestampForFilename(value: string | undefined): string {
  const date = value ? new Date(value) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return safeDate.toISOString().replace(/[:.]/g, "-");
}

async function saveRadarScan(root: string, result: unknown): Promise<string> {
  const radarDir = join(root, "radar");
  await mkdir(radarDir, { recursive: true });
  const timestamp = typeof result === "object" && result !== null && "timestamp" in result
    ? String((result as { timestamp?: unknown }).timestamp ?? "")
    : "";
  const fileName = `scan-${radarTimestampForFilename(timestamp)}.json`;
  const filePath = join(radarDir, fileName);
  await writeFile(filePath, JSON.stringify(result, null, 2), "utf-8");
  return filePath;
}

async function loadRadarHistory(root: string): Promise<Array<{
  readonly file: string;
  readonly timestamp: string;
  readonly marketSummary: string;
  readonly summaryPreview: string;
  readonly result: unknown;
}>> {
  const radarDir = join(root, "radar");
  let files: string[] = [];
  try {
    files = await readdir(radarDir);
  } catch {
    return [];
  }

  const scans = await Promise.all(
    files
      .filter((file) => /^scan-.+\.json$/.test(file))
      .map(async (file) => {
        try {
          const raw = await readFile(join(radarDir, file), "utf-8");
          const result = JSON.parse(raw) as { timestamp?: unknown; marketSummary?: unknown };
          const timestamp = typeof result.timestamp === "string"
            ? result.timestamp
            : file.replace(/^scan-/, "").replace(/\.json$/, "");
          const marketSummary = typeof result.marketSummary === "string" ? result.marketSummary : "";
          return {
            file,
            timestamp,
            marketSummary,
            summaryPreview: marketSummary.slice(0, 100),
            result,
          };
        } catch {
          return null;
        }
      }),
  );

  return scans
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.file.localeCompare(a.file));
}

function fallbackTextModelsForEndpoint(
  endpoint: ReturnType<typeof getAllEndpoints>[number] | undefined,
  preset: ReturnType<typeof resolveServicePreset> | undefined,
): Array<{ id: string; name: string }> {
  const endpointModels = endpoint?.models
    .filter((model) => model.enabled !== false)
    .filter((model) => isTextChatModelId(model.id))
    .map((model) => ({ id: model.id, name: model.id }))
    ?? [];
  if (endpointModels.length > 0) return endpointModels;
  return preset?.knownModels?.map((id) => ({ id, name: id })) ?? [];
}

function shouldTrustStaticModelsWhenLiveListUnavailable(endpoint: ReturnType<typeof getAllEndpoints>[number] | undefined): boolean {
  return endpoint?.group === "aggregator";
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string, lang: StudioLanguage = "zh"): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(pick(lang, `${label} 超时（${timeoutMs}ms）`, `${label} timed out (${timeoutMs}ms)`))),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function formatServiceProbeError(args: {
  readonly service: string;
  readonly label?: string;
  readonly baseUrl: string;
  readonly model?: string;
  readonly apiFormat?: "chat" | "responses";
  readonly stream?: boolean;
  readonly error: string;
  readonly language?: StudioLanguage;
}): string {
  const lang = args.language ?? "zh";
  const rawDetail = args.error
    .replace(/\n\s*\(baseUrl:[\s\S]*?\)$/m, "")
    .trim();
  const upstreamDetail = rawDetail.includes("上游详情：")
    ? rawDetail
    : "";
  const protocol = args.apiFormat === "responses" ? "Responses" : "Chat / Completions";
  const streamSuffix = typeof args.stream === "boolean"
    ? pick(lang, `，${args.stream ? "流式" : "非流式"}`, `, ${args.stream ? "streaming" : "non-streaming"}`)
    : "";
  const context = [
    pick(lang, `服务商：${args.label ?? args.service}`, `Service: ${args.label ?? args.service}`),
    pick(lang, `测试模型：${args.model ?? "未确定"}`, `Test model: ${args.model ?? "undetermined"}`),
    pick(lang, `协议：${protocol}${streamSuffix}`, `Protocol: ${protocol}${streamSuffix}`),
    pick(lang, `Base URL：${args.baseUrl}`, `Base URL: ${args.baseUrl}`),
  ].join("\n");
  const upstreamPrefix = (detail: string): string =>
    pick(lang, `\n上游返回：${detail}`, `\nUpstream response: ${detail}`);

  if (args.service === "google") {
    return [
      pick(lang, "Google Gemini 测试连接失败。", "Google Gemini connection test failed."),
      context,
      "",
      pick(lang, "请优先检查：", "Check these first:"),
      pick(
        lang,
        "1. API Key 是否来自 Google AI Studio 的 Gemini API key，而不是 OAuth、Vertex AI 或其它 Google 服务凭据。",
        "1. The API Key is a Gemini API key from Google AI Studio, not an OAuth, Vertex AI, or other Google service credential.",
      ),
      pick(
        lang,
        "2. 该 key 所属项目是否已启用 Gemini API，并且没有被限制到其它 API、来源或服务。",
        "2. The key's project has the Gemini API enabled and is not restricted to other APIs, origins, or services.",
      ),
      pick(
        lang,
        "3. 当前地区/账号是否允许访问 Gemini API。",
        "3. Your region/account is allowed to access the Gemini API.",
      ),
      pick(
        lang,
        "4. 如果 key 曾经泄露，请在 AI Studio 重新生成后再保存。",
        "4. If the key was ever leaked, regenerate it in AI Studio before saving.",
      ),
      upstreamDetail ? upstreamPrefix(upstreamDetail) : "",
    ].filter(Boolean).join("\n");
  }

  if (args.service === "moonshot" || args.service === "kimiCodingPlan" || args.service === "kimicode") {
    return [
      pick(lang, `${args.label ?? args.service} 测试连接失败。`, `${args.label ?? args.service} connection test failed.`),
      context,
      "",
      pick(
        lang,
        "请优先检查模型是否可用，以及 kimi-k2.x 这类模型是否需要 temperature=1。",
        "Check first whether the model is available, and whether models like kimi-k2.x require temperature=1.",
      ),
      rawDetail ? upstreamPrefix(rawDetail) : "",
    ].filter(Boolean).join("\n");
  }

  return [
    pick(lang, `${args.label ?? args.service} 测试连接失败。`, `${args.label ?? args.service} connection test failed.`),
    context,
    "",
    pick(
      lang,
      "请检查 API Key、模型可用性、账号额度，以及协议类型是否匹配该服务商。",
      "Check the API Key, model availability, account quota, and whether the protocol type matches this service.",
    ),
    rawDetail ? upstreamPrefix(rawDetail) : "",
  ].filter(Boolean).join("\n");
}

async function fetchModelsFromServiceBaseUrl(
  serviceId: string,
  baseUrl: string,
  apiKey: string,
  proxyUrl?: string,
  lang: StudioLanguage = "zh",
): Promise<{ models: Array<{ id: string; name: string }>; error?: string; authFailed?: boolean }> {
  const endpoint = isCustomServiceId(serviceId)
    ? undefined
    : getAllEndpoints().find((ep) => ep.id === serviceId);
  const modelsBaseUrl = isCustomServiceId(serviceId)
    ? baseUrl
    : endpoint?.modelsBaseUrl ?? (endpoint ? baseUrl : resolveServiceModelsBaseUrl(serviceId) ?? baseUrl);
  const modelsUrl = modelsBaseUrl.replace(/\/$/, "") + "/models";
  try {
    const res = await fetchWithProxy(modelsUrl, {
      headers: buildBearerAuthHeaders(apiKey, lang),
      signal: AbortSignal.timeout(SERVICE_MODELS_PROBE_TIMEOUT_MS),
    }, proxyUrl);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        models: [],
        error: pick(
          lang,
          `服务商返回 ${res.status}: ${body.slice(0, 200)}`,
          `Service returned ${res.status}: ${body.slice(0, 200)}`,
        ),
        authFailed: res.status === 401 || res.status === 403,
      };
    }
    const json = await res.json() as { data?: Array<{ id: string }> };
    return {
      models: (json.data ?? []).map((m) => ({ id: m.id, name: m.id })),
    };
  } catch (error) {
    return {
      models: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function buildBearerAuthHeaders(apiKey: string | undefined, lang: StudioLanguage = "zh"): Record<string, string> {
  const trimmed = apiKey?.trim() ?? "";
  if (!trimmed) return {};
  if (!/^[\x20-\x7e]+$/.test(trimmed)) {
    throw new Error(pick(
      lang,
      "API Key 只能包含英文、数字和常见 ASCII 符号，请检查是否误粘贴了中文说明。",
      "API Key may only contain ASCII letters, digits, and common symbols. Check whether you pasted explanatory text by mistake.",
    ));
  }
  return { Authorization: `Bearer ${trimmed}` };
}

async function probeServiceCapabilities(args: {
  root: string;
  service: string;
  apiKey: string;
  baseUrl: string;
  preferredApiFormat?: "chat" | "responses";
  preferredStream?: boolean;
  preferredModel?: string;
  proxyUrl?: string;
  language?: StudioLanguage;
}): Promise<ServiceProbeResult> {
  const lang = args.language ?? "zh";
  const rawConfig = await loadRawConfig(args.root).catch(() => ({} as Record<string, unknown>));
  const llm = (rawConfig.llm as Record<string, unknown> | undefined) ?? {};
  const envConfig = await readEnvConfigStatus(args.root);
  const envModel = envConfig.effectiveSource === "project"
    ? envConfig.project.model
    : envConfig.effectiveSource === "global"
      ? envConfig.global.model
      : null;

  const baseService = isCustomServiceId(args.service) ? "custom" : args.service;
  const modelsResponse = await fetchModelsFromServiceBaseUrl(baseService, args.baseUrl, args.apiKey, args.proxyUrl, lang);
  if (modelsResponse.authFailed) {
    return {
      ok: false,
      models: [],
      error: modelsResponse.error ?? pick(
        lang,
        "API Key 无效或无权访问模型列表。",
        "API Key is invalid or has no access to the model list.",
      ),
    };
  }
  const discoveredModels = modelsResponse.models;
  const endpoint = getAllEndpoints().find((ep) => ep.id === baseService);
  const preset = resolveServicePreset(baseService);
  const discoveredFirstModel =
    discoveredModels.find((model) => isTextChatModelId(model.id))?.id
    ?? discoveredModels[0]?.id;
  if (discoveredModels.length > 0) {
    if (!discoveredFirstModel || !isTextChatModelId(discoveredFirstModel)) {
      return {
        ok: false,
        models: discoveredModels,
        error: pick(
          lang,
          "模型列表可访问，但没有发现可用于文本对话的模型。",
          "The model list is reachable, but no model usable for text chat was found.",
        ),
      };
    }
    return {
      ok: true,
      models: discoveredModels,
      selectedModel: discoveredFirstModel,
      apiFormat: args.preferredApiFormat ?? "chat",
      stream: args.preferredStream ?? false,
      baseUrl: args.baseUrl,
      modelsSource: "api",
    };
  }
  if (shouldTrustStaticModelsWhenLiveListUnavailable(endpoint)) {
    const models = fallbackTextModelsForEndpoint(endpoint, preset);
    const selectedModel =
      endpoint?.checkModel && models.some((model) => model.id === endpoint.checkModel)
        ? endpoint.checkModel
        : models[0]?.id;
    if (selectedModel) {
      return {
        ok: true,
        models,
        selectedModel,
        apiFormat: args.preferredApiFormat ?? "chat",
        stream: args.preferredStream ?? false,
        baseUrl: args.baseUrl,
        modelsSource: "fallback",
      };
    }
  }
  // Prefer live /models results; if unavailable, probe with the service's own check model before global defaults.
  const serviceFirstModel =
    endpoint?.checkModel
    ?? preset?.knownModels?.[0]
    ?? endpoint?.models.find((model) => model.enabled !== false)?.id;
  const useDynamicLocalModels = baseService === "ollama" || baseService === "lmstudio";
  const useEndpointCheckModel = !useDynamicLocalModels
    && !isCustomServiceId(args.service)
    && discoveredModels.length === 0
    && Boolean(endpoint?.checkModel);
  const configService = typeof llm.service === "string" ? llm.service : undefined;
  const configModel = !useEndpointCheckModel && configService === args.service
    ? typeof llm.defaultModel === "string"
      ? llm.defaultModel
      : typeof llm.model === "string"
        ? llm.model
        : undefined
    : undefined;
  const useCustomFallbacks = false;
  const modelCandidates = buildModelCandidates({
    preferredModel: args.preferredModel ?? serviceFirstModel,
    configModel,
    envModel: useCustomFallbacks ? envModel : undefined,
    discoveredModels: useEndpointCheckModel ? [] : discoveredModels,
    includeGenericFallbacks: useCustomFallbacks,
  });

  if (modelCandidates.length === 0) {
    return {
      ok: false,
      models: [],
      error: pick(
        lang,
        "无法自动确定模型，请先填写可用模型或提供支持 /models 的服务端点。",
        "Could not determine a model automatically. Fill in an available model first, or provide a service endpoint that supports /models.",
      ),
    };
  }

  let lastError = modelsResponse.error ?? pick(lang, "自动探测失败", "Automatic probing failed");

  for (const model of modelCandidates) {
    for (const plan of buildProbePlans(args.preferredApiFormat, args.preferredStream)) {
      const client = createLLMClient({
        provider: resolveServiceProviderFamily(baseService) ?? "openai",
        service: baseService,
        configSource: "studio",
        baseUrl: args.baseUrl,
        apiKey: args.apiKey.trim(),
        model,
        temperature: 0.7,
        maxTokens: 16,
        thinkingBudget: 0,
        proxyUrl: args.proxyUrl,
        apiFormat: plan.apiFormat,
        stream: plan.stream,
      } as ProjectConfig["llm"]);

      try {
        await withTimeout(
          // A connectivity probe wants a fast pass/fail — never the transient
          // retry+backoff, which would multiply the time when the upstream is
          // rate-limiting (and make the diagnostics page hang).
          chatCompletion(client, model, [{ role: "user", content: "Reply with OK only." }], { maxTokens: 16, retry: false }),
          SERVICE_CHAT_PROBE_TIMEOUT_MS,
          "service connection test",
          lang,
        );
        const models = discoveredModels.length > 0
          ? discoveredModels
          : fallbackTextModelsForEndpoint(endpoint, preset);
        return {
          ok: true,
          models: models.length > 0 ? models : [{ id: model, name: model }],
          selectedModel: model,
          apiFormat: plan.apiFormat,
          stream: plan.stream,
          baseUrl: args.baseUrl,
          modelsSource: discoveredModels.length > 0 ? "api" : "fallback",
        };
      } catch (error) {
        lastError = formatServiceProbeError({
          service: baseService,
          label: endpoint?.label ?? preset?.label,
          baseUrl: args.baseUrl,
          model,
          apiFormat: plan.apiFormat,
          stream: plan.stream,
          error: error instanceof Error ? error.message : String(error),
          language: lang,
        });
      }
    }
  }

  return {
    ok: false,
    models: discoveredModels,
    error: lastError,
  };
}

// --- Local agent model service helpers ---

function localAgentModelEntries(
  status: LocalAgentStatus | null | undefined,
  extraModels?: ReadonlyArray<LocalAgentModelInfo | string>,
): Array<{ id: string; name: string }> {
  const models: Array<{ id: string; name: string }> = [
    { id: LOCAL_AGENT_DEFAULT_MODEL, name: "自动（当前本机内核）" },
  ];
  const seen = new Set<string>([LOCAL_AGENT_DEFAULT_MODEL]);
  const pushModel = (raw: LocalAgentModelInfo | string | undefined) => {
    if (!raw) return;
    const id = (typeof raw === "string" ? raw : raw.id)?.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const label = typeof raw === "string"
      ? id
      : (raw.displayName?.trim() || raw.name?.trim() || id);
    models.push({ id, name: label });
  };
  if (typeof status?.model === "string" && status.model.trim() && status.model.trim() !== "auto") {
    pushModel(status.model.trim());
  }
  if (Array.isArray(status?.models)) {
    for (const item of status.models) pushModel(item);
  }
  if (Array.isArray(extraModels)) {
    for (const item of extraModels) pushModel(item);
  }
  const preset = status?.preset?.trim();
  if (models.length === 1 && preset && preset !== "auto" && preset !== "custom" && !seen.has(preset)) {
    models.push({ id: preset, name: `${status?.label ?? preset}（本机）` });
  }
  return models;
}

function inferApiModelReasoningCapability(model: string): {
  readonly supported: boolean;
  readonly options: ReadonlyArray<string>;
  readonly default?: string;
  readonly note: string;
} {
  const id = model.trim().toLowerCase();
  if (!id) {
    return { supported: false, options: [], note: "当前模型通道未提供思考强度参数" };
  }
  if (/(?:^|[/:_-])(?:gpt-5|o1|o3|o4|codex)/i.test(id)) {
    return {
      supported: true,
      options: ["minimal", "low", "medium", "high", "xhigh"],
      default: "medium",
      note: "支持调节推理深度（reasoning_effort）",
    };
  }
  if (/(?:reasoner|deepseek-r1|claude-3[.-]7|claude-(?:opus|sonnet)-(?:4|5)|gemini-(?:2\.5|3|4)|qwq|qwen3|thinking)/i.test(id)) {
    return {
      supported: true,
      options: ["low", "medium", "high"],
      default: "medium",
      note: "支持调节思考强度",
    };
  }
  return { supported: false, options: [], note: "当前模型通道未提供思考强度参数" };
}

const LOCAL_AGENT_PRESET_IDS = new Set(["dsh", "opencode", "codex", "antigravity", "claude", "gemini", "custom"]);

function isLocalAgentReady(status: LocalAgentStatus | null | undefined): boolean {
  return Boolean(status?.configured && status?.available !== false);
}

async function localAgentStatusSafe(localAgent?: LocalAgent): Promise<LocalAgentStatus> {
  if (!localAgent) return { configured: false, available: false };
  try {
    return await localAgent.status();
  } catch {
    return { configured: false, available: false };
  }
}

async function localAgentDiscoverSafe(localAgent?: LocalAgent, refresh = false): Promise<LocalAgentKernelInfo[]> {
  if (!localAgent?.discover) return [];
  try {
    const discovered = await localAgent.discover(refresh ? { refresh: true } : undefined);
    return Array.isArray(discovered?.kernels) ? [...discovered.kernels] : [];
  } catch {
    return [];
  }
}

async function probeLocalAgent(localAgent?: LocalAgent, candidate?: Record<string, unknown>): Promise<{ ok: boolean; text?: string; error?: string; timing?: unknown; capabilities?: unknown; quota?: unknown }> {
  if (!localAgent) {
    return { ok: false, error: "本机 Agent 仅在 Windows 桌面版可用。" };
  }
  try {
    if (localAgent.test) return await localAgent.test(candidate);
    const status = await localAgent.status();
    if (!status.configured) return { ok: false, error: "请先选择并启用本机 Agent 内核。" };
    const text = await localAgent.run("只回复：OK");
    return { ok: true, text };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function activateLocalAgentService(root: string): Promise<void> {
  const raw = await loadRawConfig(root);
  raw.llm = raw.llm && typeof raw.llm === "object" && !Array.isArray(raw.llm) ? raw.llm : {};
  const llm = raw.llm as Record<string, unknown>;
  const existing = normalizeServiceConfig(llm.services);
  llm.services = mergeServiceConfig(existing, [{
    service: LOCAL_AGENT_SERVICE_ID,
    models: [LOCAL_AGENT_DEFAULT_MODEL],
    apiFormat: "chat",
    stream: false,
  }]);
  llm.service = LOCAL_AGENT_SERVICE_ID;
  llm.defaultModel = LOCAL_AGENT_DEFAULT_MODEL;
  llm.configSource = "studio";
  syncTopLevelLlmMirror(llm);
  await saveRawConfig(root, raw);
}

function localAgentServiceProbeResult(
  ok: boolean,
  status: LocalAgentStatus,
  error?: string,
  text?: string,
): Record<string, unknown> {
  const models = localAgentModelEntries(status);
  if (!ok) {
    return {
      ok: false,
      error: error ?? "本机 Agent 测试失败。",
      probe: { ok: false, models: 0, error: error ?? "本机 Agent 测试失败。" },
      chat: null,
    };
  }
  return {
    ok: true,
    modelCount: models.length,
    models,
    selectedModel: LOCAL_AGENT_DEFAULT_MODEL,
    detected: {
      apiFormat: "chat",
      stream: false,
      baseUrl: LOCAL_AGENT_BASE_URL,
      modelsSource: "fallback",
    },
    ...(text ? { sample: text.slice(0, 200) } : {}),
    probe: { ok: true, models: models.length },
    chat: null,
  };
}

function registerLocalAgentRoutes(
  app: Hono,
  localAgent: LocalAgent | undefined,
  root: string,
  onConfigured?: () => void,
): void {
  if (!localAgent) return;

  app.get("/api/v1/local-agent", async (c) => {
    const refresh = c.req.query("refresh") === "1";
    const [status, kernels, raw] = await Promise.all([
      localAgentStatusSafe(localAgent),
      localAgentDiscoverSafe(localAgent, refresh),
      loadRawConfig(root).catch(() => ({} as Record<string, unknown>)),
    ]);
    const llm = (raw.llm as Record<string, unknown> | undefined) ?? {};
    return c.json({
      service: LOCAL_AGENT_SERVICE_ID,
      label: LOCAL_AGENT_LABEL,
      active: llm.service === LOCAL_AGENT_SERVICE_ID,
      status,
      kernels,
    });
  });

  app.put("/api/v1/local-agent", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const prevStatus = await localAgentStatusSafe(localAgent);
    try {
      const result = await localAgent.configure(body) as { configured?: boolean } | undefined;
      if (!result?.configured) return c.json({ ...(result ?? {}), configured: false, activated: false });
      const activate = body.activate !== false;
      if (activate) {
        try {
          await activateLocalAgentService(root);
        } catch (activateError) {
          // 激活失败时回滚本机 Agent 配置，避免内存与 inkos.json 状态分叉。
          if (prevStatus.configured) {
            await localAgent.configure({
              preset: prevStatus.preset,
              mode: prevStatus.mode,
              model: prevStatus.model,
              command: prevStatus.command,
            }).catch(() => undefined);
          }
          throw activateError;
        }
      }
      onConfigured?.();
      const status = await localAgentStatusSafe(localAgent);
      return c.json({ ...result, configured: true, activated: activate, status });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error), configured: false }, 400);
    }
  });

  app.post("/api/v1/local-agent/activate", async (c) => {
    await activateLocalAgentService(root);
    return c.json({ ok: true, service: LOCAL_AGENT_SERVICE_ID, status: await localAgentStatusSafe(localAgent) });
  });

  app.post("/api/v1/local-agent/test", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    // 非破坏性探测：不再调用 localAgent.configure()，避免测试候选内核覆盖当前已启用配置。
    const candidate = { ...body };
    delete candidate.activate;
    const hasCandidate = Object.keys(candidate).length > 0;
    const probe = await probeLocalAgent(localAgent, hasCandidate ? candidate : undefined);
    return c.json(probe, probe.ok ? 200 : 400);
  });

  app.get("/api/v1/desktop/agent", async (c) => {
    const status = await localAgentStatusSafe(localAgent);
    return c.json({ ...status, kernels: await localAgentDiscoverSafe(localAgent) });
  });

  app.put("/api/v1/desktop/agent", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    try {
      return c.json(await localAgent.configure(body));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });
}

// --- Server factory ---

export function createStudioServer(initialConfig: ProjectConfig, root: string, overrides: { readonly nodeImageGenerator?: NodeImageDeps; readonly desktop?: boolean; readonly localAgent?: LocalAgent } = {}) {
  const app = new Hono();
  const state = new StateManager(root);
  let cachedConfig = initialConfig;
  const serverStartedAt = Date.now();
  const subscribers = new Set<EventHandler>();
  const bookCreateStatus = new Map<string, { status: "creating" | "error"; error?: string }>();
  const modelListCache = new Map<string, { models: Array<{ id: string; name: string }>; at: number }>();
  const bookSummaryInvalidationHooks = new Set<(bookId?: string) => void>();
  let sseEventSeq = 0;
  let apiTotalRequests = 0;
  let apiInFlight = 0;
  let activeChatTurns = 0;
  const apiRecentErrors: Array<{ readonly at: number; readonly method: string; readonly path: string; readonly status: number; readonly code?: string }> = [];
  const activeBookOperations = new Map<string, string>();
  const livePreviewBuffers = new Map<string, {
    text: string;
    updatedAt: number;
    lastBroadcastAt: number;
    timer?: ReturnType<typeof setTimeout>;
    title?: string;
    chapterNumber?: number;
  }>();
  const MAX_LIVE_PREVIEW_CHARS = 64 * 1024;
  const MAX_LIVE_PREVIEW_TASKS = 50;
  const MAX_DELETED_SESSION_IDS = 2000;
  const MAX_LAST_TASK_BROADCAST_ENTRIES = 500;
  let disposed = false;

  const broadcast = (event: string, data: unknown): void => {
    sseEventSeq += 1;
    const seq = sseEventSeq;
    for (const handler of [...subscribers]) {
      try {
        (handler as (ev: string, payload: unknown, id?: number) => void)(event, data, seq);
      } catch {
        // 单个订阅者异常不影响其他连接。
      }
    }
    // 书架摘要缓存跟随作品写入事件失效：任何会新增/删除章节或作品的广播
    // 都让摘要在下一次读取时重新核对磁盘，而不是依赖前端猜。
    if (BOOK_MUTATION_EVENTS.has(event)) {
      const bookId = data && typeof data === "object" && typeof (data as { bookId?: unknown }).bookId === "string"
        ? (data as { bookId: string }).bookId
        : undefined;
      for (const hook of bookSummaryInvalidationHooks) {
        try {
          hook(bookId);
        } catch {
          /* 缓存失效失败不影响事件分发。 */
        }
      }
    }
  };

  const emitTaskPreview = (taskId: string, force = false): void => {
    const entry = livePreviewBuffers.get(taskId);
    if (!entry) return;
    const now = Date.now();
    const doEmit = () => {
      entry.lastBroadcastAt = Date.now();
      entry.timer = undefined;
      broadcast("task:preview", {
        taskId,
        text: entry.text,
        chars: entry.text.length,
        updatedAt: entry.updatedAt,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.chapterNumber ? { chapterNumber: entry.chapterNumber } : {}),
      });
    };
    if (force || now - entry.lastBroadcastAt >= 150) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
      }
      doEmit();
      return;
    }
    if (!entry.timer) {
      const delay = Math.max(16, 150 - (now - entry.lastBroadcastAt));
      entry.timer = setTimeout(doEmit, delay);
      entry.timer.unref?.();
    }
  };

  const appendLivePreview = (taskId: string, delta: string, meta?: { readonly title?: string; readonly chapterNumber?: number }): void => {
    if (!delta) return;
    let entry = livePreviewBuffers.get(taskId);
    if (!entry) {
      if (livePreviewBuffers.size >= MAX_LIVE_PREVIEW_TASKS) {
        const oldestKey = livePreviewBuffers.keys().next().value;
        if (oldestKey) {
          const evicted = livePreviewBuffers.get(oldestKey);
          if (evicted?.timer) clearTimeout(evicted.timer);
          livePreviewBuffers.delete(oldestKey);
        }
      }
      entry = { text: "", updatedAt: Date.now(), lastBroadcastAt: 0 };
      livePreviewBuffers.set(taskId, entry);
    }
    entry.text = (entry.text + delta).slice(-MAX_LIVE_PREVIEW_CHARS);
    entry.updatedAt = Date.now();
    if (meta?.title) entry.title = meta.title;
    if (meta?.chapterNumber) entry.chapterNumber = meta.chapterNumber;
    emitTaskPreview(taskId, false);
  };

  const schedulePreviewCleanup = (taskId: string): void => {
    const entry = livePreviewBuffers.get(taskId);
    if (!entry) return;
    emitTaskPreview(taskId, true);
    const timer = setTimeout(() => {
      const current = livePreviewBuffers.get(taskId);
      if (current?.timer) clearTimeout(current.timer);
      livePreviewBuffers.delete(taskId);
    }, 30 * 60 * 1000);
    timer.unref?.();
  };

  const readBookChaptersWrittenSafe = async (bookId: string | undefined): Promise<number | undefined> => {
    if (!bookId || !isSafeBookId(bookId)) return undefined;
    try {
      const readOnlyFn = (state as { getNextChapterNumberReadOnly?: (id: string) => Promise<number> }).getNextChapterNumberReadOnly;
      if (typeof readOnlyFn === "function") {
        return Math.max(0, (await readOnlyFn.call(state, bookId)) - 1);
      }
      const files = await readdir(join(state.bookDir(bookId), "chapters"));
      const nums = new Set<number>();
      for (const file of files) {
        const match = file.match(/^(\d+)[_-]?(.*?)\.md$/);
        if (!match) continue;
        const n = Number.parseInt(match[1]!, 10);
        if (Number.isInteger(n) && n > 0) nums.add(n);
      }
      let contiguous = 0;
      while (nums.has(contiguous + 1)) contiguous += 1;
      return contiguous;
    } catch {
      return undefined;
    }
  };

  // 统一日志：所有模块共用同一份环形缓冲 + NDJSON 历史，/logs 与 SSE 读同一来源。
  const logStore = createStudioLogStore({ root });
  const logStoreReady = logStore.init();
  logStoreReady.catch(() => undefined);
  const recordLog = (input: LogInput): StructuredLogEntry => {
    const entry = logStore.append(input);
    // SSE 同时保留旧字段 tag / executionId，兼容已有工具卡与日志消费者；
    // 新字段 module / taskId / seq 供结构化日志页使用。
    broadcast("log", {
      ...entry,
      tag: entry.module,
      ...(entry.taskId ? { executionId: entry.taskId } : {}),
    });
    return entry;
  };
  // 书架只读摘要缓存，跟随作品写入广播失效。
  const bookSummaryCache = new BookSummaryCache(root);
  bookSummaryInvalidationHooks.add((bookId) => bookSummaryCache.invalidate(bookId));
  recordLog({ level: "info", module: "server", source: "startup", message: `Studio 服务已初始化（运行模式：${overrides.desktop ? "桌面" : "独立"}）` });
  // 后台任务在项目目录被清理（测试/关闭应用）后可能产生拒绝，兜底避免未处理拒绝噪声。
  const ignoreRejection = (): void => undefined;
  const localAgentRunner: LocalAgentRunner | null = overrides.localAgent
    ? async ({ prompt, signal, model, maxTokens, reasoningEffort, sessionKey, onEvent }) => {
        const agent = overrides.localAgent!;
        const ctx = localAgentPhaseContext.getStore();
        const emit = (event: { readonly type: string; readonly text?: string; readonly phase?: string; readonly label?: string }) => {
          if (event.type === "text_delta" && event.text && ctx?.taskId) {
            appendLivePreview(ctx.taskId, event.text);
          }
          if (event.type === "phase") {
            const label = event.label ?? event.phase ?? "处理中";
            broadcast("agent:phase", {
              ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
              ...(ctx?.taskId ? { executionId: ctx.taskId } : {}),
              phase: event.phase,
              label,
              at: Date.now(),
            });
            recordLog({
              level: "info",
              module: "agent",
              source: "agent",
              ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
              ...(ctx?.taskId ? { taskId: ctx.taskId } : {}),
              ...(ctx?.bookId ? { bookId: ctx.bookId } : {}),
              phase: event.phase ?? "phase",
              message: label,
            });
          }
          onEvent?.(event as never);
        };
        try {
          const requestedModel = typeof model === "string" ? model.trim() : "";
          const effectiveModel = requestedModel && requestedModel !== LOCAL_AGENT_DEFAULT_MODEL && !LOCAL_AGENT_PRESET_IDS.has(requestedModel)
            ? requestedModel
            : undefined;
          if (typeof agent.runDetailed === "function") {
            const { timing, ...rest } = await agent.runDetailed(prompt, {
              signal,
              ...(effectiveModel ? { model: effectiveModel } : {}),
              maxTokens,
              reasoningEffort,
              sessionKey,
              onEvent: emit,
            });
            return {
              ...rest,
              ...(timing
                ? {
                    timing: {
                      startedAt: timing.startedAt,
                      firstEventAt: timing.firstEventAt ?? null,
                      firstTextAt: timing.firstTextAt ?? null,
                      completedAt: timing.completedAt,
                      durationMs: timing.durationMs,
                    },
                  }
                : {}),
            };
          }
          // 兼容旧桌面端（v1.2.x）：只有 run(prompt,{signal})。
          const content = await agent.run(prompt, {
            signal,
            ...(effectiveModel ? { model: effectiveModel } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
          });
          return { content };
        } catch (error) {
          recordLog({
            level: "error",
            module: "agent",
            source: "agent",
            ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
            ...(ctx?.taskId ? { taskId: ctx.taskId } : {}),
            ...(ctx?.bookId ? { bookId: ctx.bookId } : {}),
            phase: "failed",
            code: "LOCAL_AGENT_FAILED",
            message: `本机 Agent 调用失败：${error instanceof Error ? error.message : String(error)}`,
          });
          throw error;
        }
      }
    : null;
  registerLocalAgentRunner(localAgentRunner);
  const activeConfirmedTasks = new Map<string, AbortController>();
  // 由“写下一章 / 草稿 / 修订 / 重写”等书级操作创建的 tracked task 控制器，
  // 与对话确认任务共用同一套任务快照与创作现场。
  const activeOperationTasks = new Map<string, AbortController>();
  const lastTaskBroadcastAt = new Map<string, number>();
  const taskMetaById = new Map<string, Partial<StudioTaskExecution>>();
  const isTaskLive = (taskId: string): boolean => activeConfirmedTasks.has(taskId) || activeOperationTasks.has(taskId);
  // 确认式生产任务的单任务名额（sessionId → taskId）。原来的检查是"await 读快照
  // → 之后才 set controller"的 check-then-act：两个并发确认请求都能通过检查，
  // 双任务同时启动、快照互相覆盖。这里在任何 await 之前同步占位，占位失败的
  // 请求直接 409；任务结束（成功/失败）后在 finally 释放。
  const reservedProductionSessions = new Map<string, string>();
  // 已删除会话的 sessionId（FIFO 有界集合）：删除会话时中止其生产任务，任务随后的
  // 错误持久化不能把快照文件重新写回来。同名会话重新创建时移除标记。
  const deletedSessionIds = new Set<string>();
  const markSessionDeleted = (sessionId: string): void => {
    if (deletedSessionIds.has(sessionId)) return;
    if (deletedSessionIds.size >= MAX_DELETED_SESSION_IDS) {
      const oldest = deletedSessionIds.values().next().value;
      if (oldest) deletedSessionIds.delete(oldest);
    }
    deletedSessionIds.add(sessionId);
  };

  // 已删除会话不再追加 transcript 消息：appendManualSessionMessages 底层的
  // appendTranscriptEvents 是 mkdir + appendFile，会把已删除会话的 sessions
  // 目录条目和 transcript 文件重建出来（任务成功/失败的收尾追加正好落在删除
  // 之后）。所有手动追加统一走这个守卫。
  const appendSessionMessagesUnlessDeleted: typeof appendManualSessionMessages = async (
    projectRoot,
    sessionId,
    messages,
    input,
    options,
  ) => {
    if (deletedSessionIds.has(sessionId)) return;
    await appendManualSessionMessages(projectRoot, sessionId, messages, input, options);
  };

  const broadcastTaskUpdate = (snapshot: StudioTaskSnapshot, force = false): void => {
    const now = Date.now();
    const taskId = snapshot.execution.id;
    const last = lastTaskBroadcastAt.get(taskId) ?? 0;
    const terminal = !isActiveStudioTaskStatus(snapshot.execution.status);
    if (!force && !terminal && now - last < 350) return;
    if (terminal) {
      lastTaskBroadcastAt.delete(taskId);
    } else {
      if (lastTaskBroadcastAt.size >= MAX_LAST_TASK_BROADCAST_ENTRIES) {
        const oldest = lastTaskBroadcastAt.keys().next().value;
        if (oldest) lastTaskBroadcastAt.delete(oldest);
      }
      lastTaskBroadcastAt.set(taskId, now);
    }
    broadcast("task:update", snapshot);
  };

  const persistConfirmedTask = async (
    sessionId: string,
    requestedIntent: RequestedIntent,
    exec: CollectedToolExec,
    sourceRequestId?: string,
    extra?: { readonly bookId?: string; readonly bookTitle?: string; readonly executionMeta?: Partial<StudioTaskExecution> },
  ): Promise<void> => {
    if (deletedSessionIds.has(sessionId)) return;
    const meta = { ...(taskMetaById.get(exec.id) ?? {}), ...(extra?.executionMeta ?? {}) };
    const snapshot: StudioTaskSnapshot = {
      version: 1,
      sessionId,
      ...(sourceRequestId ? { sourceRequestId } : {}),
      requestedIntent,
      ...(extra?.bookId ? { bookId: extra.bookId } : {}),
      ...(extra?.bookTitle ? { bookTitle: extra.bookTitle } : {}),
      updatedAt: Date.now(),
      execution: {
        ...meta,
        ...exec,
        ...(meta.request && !exec.request ? { request: meta.request } : {}),
        ...(meta.model && !exec.model ? { model: meta.model } : {}),
        ...(meta.service && !exec.service ? { service: meta.service } : {}),
        ...(meta.reasoningEffort && !exec.reasoningEffort ? { reasoningEffort: meta.reasoningEffort } : {}),
        ...(exec.stages ? { stages: exec.stages.map((stage) => ({ ...stage })) } : {}),
        ...(exec.logs ? { logs: [...exec.logs] } : {}),
      },
    };
    await saveStudioTaskSnapshot(root, snapshot);
    broadcastTaskUpdate(snapshot);
  };

  const reconcileTaskSnapshot = async (task: StudioTaskSnapshot): Promise<StudioTaskSnapshot> => {
    if (!isActiveStudioTaskStatus(task.execution.status) || isTaskLive(task.execution.id)) return task;
    // running 快照但本进程没有对应的 AbortController，只可能是任务运行期间
    // server 进程退出过（正常流程里 controller 先于首次持久化进入 Map、晚于
    // 终态持久化删除）。任务本体已随旧进程消失，这里把快照改写为终态并保存，
    // 否则前端每次刷新都会恢复出一个永远运行中的任务卡，停止按钮也无法终结它。
    const lang = await currentProjectLanguage();
    const completedAt = Date.now();
    const reconciled: StudioTaskSnapshot = {
      ...task,
      updatedAt: completedAt,
      execution: {
        ...task.execution,
        status: "error",
        code: "TASK_INTERRUPTED",
        error: pick(
          lang,
          "任务已中断：砚舟工作台服务在任务运行期间重启，任务未能继续。已生成的成果仍保留在作品中，可从检查点重新执行。",
          "Task interrupted: the Yanzhou workbench server restarted while this task was running. Generated output remains in the work; resume from the checkpoint if needed.",
        ),
        completedAt,
        checkpoint: task.execution.checkpoint ?? {
          at: completedAt,
          label: pick(lang, "服务重启前的最后状态", "Last state before the service restarted"),
          ...(task.bookId ? { bookId: task.bookId } : {}),
        },
      },
    };
    await saveStudioTaskSnapshot(root, reconciled);
    recordLog({
      level: "warn",
      module: "task",
      source: "task",
      taskId: task.execution.id,
      sessionId: task.sessionId,
      ...(task.bookId ? { bookId: task.bookId } : {}),
      code: "TASK_INTERRUPTED",
      message: "发现服务重启前未完成的任务，已标记为中断并保留检查点。",
    });
    return reconciled;
  };

  const loadReconciledTaskSnapshot = async (sessionId: string): Promise<StudioTaskSnapshot | null> => {
    const task = await loadStudioTaskSnapshot(root, sessionId);
    if (!task) return null;
    return reconcileTaskSnapshot(task);
  };

  // 判断"该会话是否真有生产任务在跑"的唯一入口：
  // 对账后的快照是 running/processing，且本进程还持有对应的 AbortController。
  const findActiveRunningTask = async (sessionId: string): Promise<StudioTaskSnapshot | null> => {
    const task = await loadReconciledTaskSnapshot(sessionId);
    if (!task) return null;
    const running = task.execution.status === "running" || task.execution.status === "processing";
    return running && isTaskLive(task.execution.id) ? task : null;
  };

  // 找该会话正在运行的任务控制器：优先查内存（预留表 sessionId → taskId →
  // controller），磁盘快照只作回退。controller 注册与首次快照持久化之间有多个
  // await 间隙，窗口内删除/中止只靠磁盘快照会漏掉刚启动的任务。
  const findRunningTaskController = async (sessionId: string): Promise<AbortController | undefined> => {
    const reservedTaskId = reservedProductionSessions.get(sessionId);
    const reserved = reservedTaskId ? activeConfirmedTasks.get(reservedTaskId) : undefined;
    if (reserved) return reserved;
    const task = await loadReconciledTaskSnapshot(sessionId);
    if (!task) return undefined;
    return activeConfirmedTasks.get(task.execution.id) ?? activeOperationTasks.get(task.execution.id);
  };

  if (!overrides.desktop) app.use("/*", cors());

  // Structured error handler — ApiError returns typed JSON, others return 500
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("LLM API key not set") || message.includes("INKOS_LLM_API_KEY not set")) {
      return c.json({ error: { code: "LLM_CONFIG_ERROR", message } }, 400);
    }
    console.error("[studio] Unexpected server error", error);
    return c.json(
      { error: { code: "INTERNAL_ERROR", message: "Unexpected server error." } },
      500,
    );
  });

  // BookId validation middleware — blocks path traversal on all book routes
  app.use("/api/v1/books/:id/*", async (c, next) => {
    const bookId = c.req.param("id");
    if (!isSafeBookId(bookId)) {
      throw new ApiError(400, "INVALID_BOOK_ID", `Invalid book ID: "${bookId}"`);
    }
    await next();
  });
  app.use("/api/v1/books/:id", async (c, next) => {
    const bookId = c.req.param("id");
    if (!isSafeBookId(bookId)) {
      throw new ApiError(400, "INVALID_BOOK_ID", `Invalid book ID: "${bookId}"`);
    }
    await next();
  });

  // API 请求日志与诊断指标：2xx GET 记 debug（避免刷屏），写操作记 info，4xx 记 warn，5xx 记 error。
  // SSE 长连接与日志/诊断轮询自身不记日志，防止自我放大。
  app.use("/api/v1/*", async (c, next) => {
    const requestPath = c.req.path;
    const isTelemetry = requestPath === "/api/v1/events" || requestPath === "/api/v1/logs" || requestPath === "/api/v1/diagnostics";
    if (!isTelemetry) {
      apiTotalRequests += 1;
      apiInFlight += 1;
    }
    const started = Date.now();
    try {
      await next();
    } finally {
      if (!isTelemetry) apiInFlight = Math.max(0, apiInFlight - 1);
    }
    if (isTelemetry) return;
    const status = c.res.status;
    if (status >= 400) {
      apiRecentErrors.push({
        at: Date.now(),
        method: c.req.method,
        path: requestPath,
        status,
        code: `HTTP_${status}`,
      });
      if (apiRecentErrors.length > 50) apiRecentErrors.splice(0, apiRecentErrors.length - 50);
    }
    const level: LogLevel = status >= 500 ? "error" : status >= 400 ? "warn" : c.req.method === "GET" ? "debug" : "info";
    recordLog({
      level,
      module: "api",
      source: "api",
      message: `${c.req.method} ${requestPath} → ${status}`,
      durationMs: Date.now() - started,
      ...(status >= 400 ? { code: `HTTP_${status}` } : {}),
    });
  });

  // Logger sink：写入统一日志存储（同时经 recordLog 广播给 SSE 日志页）。
  const sseSink: LogSink = {
    write(entry: LogEntry): void {
      recordLog({ level: entry.level, module: entry.tag, source: "pipeline", message: entry.message });
    },
  };

  // Logger sink that prints to server terminal
  const consoleSink: LogSink = {
    write(entry: LogEntry): void {
      const prefix = `[${entry.tag}]`;
      if (entry.level === "warn") console.warn(prefix, entry.message);
      else if (entry.level === "error") console.error(prefix, entry.message);
      else console.log(prefix, entry.message);
    },
  };

  async function loadCurrentProjectConfig(
    options?: { readonly requireApiKey?: boolean },
  ): Promise<ProjectConfig> {
    const freshConfig = await loadProjectConfig(root, { ...options, consumer: "studio" });
    cachedConfig = freshConfig;
    return freshConfig;
  }

  // Read the project language fresh from inkos.json on every call, so a language
  // switch takes effect on the next request instead of being frozen at startup.
  // A missing/corrupt inkos.json means "no project language configured" -> zh.
  async function currentProjectLanguage(): Promise<StudioLanguage> {
    const raw = await loadRawConfig(root).catch(() => ({} as Record<string, unknown>));
    return normalizeStudioLanguage(raw.language);
  }

  async function buildPipelineConfig(
    overrides?: Partial<Pick<PipelineConfig, "externalContext" | "client" | "model" | "revisionGate">> & {
      readonly currentConfig?: ProjectConfig;
      readonly sessionIdForSSE?: string;
      // 确认式生产任务的 execution id。给任务构建 pipeline 时传入，该 pipeline
      // 广播的 log / llm:progress / context:compression 事件都会带上 executionId，
      // 前端据此把事件精确附加到任务卡；同会话聊天轮构建的 pipeline 不传，
      // 事件维持只带 sessionId，走"最近一张运行中卡"的回退。
      readonly executionIdForSSE?: string;
      readonly bookIdForSettings?: string;
      readonly onStreamProgressExtra?: (progress: { readonly status?: string; readonly elapsedMs?: number; readonly totalChars?: number; readonly chineseChars?: number }) => void;
    },
  ): Promise<PipelineConfig> {
    const currentConfig = overrides?.currentConfig ?? await loadCurrentProjectConfig();
    const projectReviewMode = readProjectChapterReviewMode(currentConfig as unknown as Record<string, unknown>);
    const chapterReviewMode = await resolveBookChapterReviewMode(root, overrides?.bookIdForSettings, projectReviewMode);
    const projectRevisionGate = readProjectRevisionGate(currentConfig as unknown as Record<string, unknown>);
    const revisionGate = await resolveBookRevisionGate(root, overrides?.bookIdForSettings, projectRevisionGate);
    const sseExecutionTag = overrides?.executionIdForSSE
      ? { executionId: overrides.executionIdForSSE }
      : {};
    const scopedSseSink: LogSink = overrides?.sessionIdForSSE
      ? {
          write(entry) {
            recordLog({
              sessionId: overrides.sessionIdForSSE,
              ...(overrides.executionIdForSSE ? { taskId: overrides.executionIdForSSE } : {}),
              source: "pipeline",
              level: entry.level,
              module: entry.tag,
              message: entry.message,
            });
          },
        }
      : sseSink;
    const logger = createLogger({ tag: "studio", sinks: [scopedSseSink, consoleSink] });
    return {
      client: overrides?.client ?? createLLMClient(currentConfig.llm),
      model: overrides?.model ?? currentConfig.llm.model,
      projectRoot: root,
      defaultLLMConfig: currentConfig.llm,
      foundationReviewRetries: currentConfig.foundation?.reviewRetries ?? 2,
      writingReviewRetries: currentConfig.writing?.reviewRetries ?? 1,
      chapterReviewMode,
      revisionGate: overrides?.revisionGate ?? revisionGate,
      modelOverrides: currentConfig.modelOverrides,
      notifyChannels: currentConfig.notify,
      logger,
      onContextCompression: (event) => {
        broadcast("context:compression", {
          ...(overrides?.sessionIdForSSE ? { sessionId: overrides.sessionIdForSSE } : {}),
          ...sseExecutionTag,
          ...event,
        });
      },
      onStreamProgress: (progress) => {
        broadcast("llm:progress", {
          ...(overrides?.sessionIdForSSE ? { sessionId: overrides.sessionIdForSSE } : {}),
          ...sseExecutionTag,
          status: progress.status,
          elapsedMs: progress.elapsedMs,
          totalChars: progress.totalChars,
          chineseChars: progress.chineseChars,
        });
        overrides?.onStreamProgressExtra?.(progress);
      },
      externalContext: overrides?.externalContext,
    };
  }

  // --- Books ---

  const localAgentProbeCache = new Map<string, { readonly result: Record<string, unknown> | null; readonly at: number }>();
  const localAgentProbeInFlight = new Map<string, Promise<Record<string, unknown> | null>>();
  registerLocalAgentRoutes(app, overrides.localAgent, root, () => {
    localAgentProbeCache.clear();
    localAgentProbeInFlight.clear();
  });
  registerMcpRoutes(app, {
    root,
    localAgent: overrides.localAgent,
    onLocalAgentConfigured: () => {
      localAgentProbeCache.clear();
      localAgentProbeInFlight.clear();
    },
    onBookMutated: (bookId) => {
      bookSummaryCache.invalidate(bookId);
    },
    logger: (entry) => {
      recordLog({
        level: entry.level,
        module: "mcp",
        source: "agent",
        message: entry.message,
      });
    },
  });

  const sanitizeQuota = (raw: unknown): Record<string, unknown> => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { supported: false, reason: "内核未提供" };
    }
    const rec = { ...(raw as Record<string, unknown>) };
    // Never leak account identifiers or secrets in quota payloads.
    delete rec.accountId;
    delete rec.email;
    delete rec.token;
    delete rec.apiKey;
    return rec;
  };

  app.get("/api/v1/diagnostics", async (c) => {
    const mem = process.memoryUsage();
    const logStats = logStore.stats();
    const snapshotsResult = await listStudioTaskSnapshots(root).catch(() => ({ snapshots: [] as ReadonlyArray<StudioTaskSnapshot>, errors: [] }));
    let agentStatus: LocalAgentStatus | null = null;
    let agentDiag: LocalAgentDiagnostics | null = null;
    if (overrides.localAgent) {
      agentStatus = await localAgentStatusSafe(overrides.localAgent);
      if (typeof overrides.localAgent.getDiagnostics === "function") {
        try {
          agentDiag = await overrides.localAgent.getDiagnostics();
        } catch {
          agentDiag = null;
        }
      }
    }
    return c.json({
      ok: !disposed,
      instanceId: logStore.instanceId,
      uptimeMs: Math.max(0, Date.now() - serverStartedAt),
      timestamp: Date.now(),
      tasks: {
        active: activeConfirmedTasks.size + activeOperationTasks.size,
        confirmed: activeConfirmedTasks.size,
        operations: activeOperationTasks.size,
        totalSnapshots: snapshotsResult.snapshots.length,
      },
      agent: {
        configured: Boolean(agentStatus?.configured),
        preset: agentStatus?.preset ?? null,
        mode: agentStatus?.mode ?? null,
        poolSize: agentDiag?.poolSize ?? 0,
        activeChildren: agentDiag?.activeChildren ?? 0,
        pids: agentDiag?.pids ?? [],
        lastTiming: agentDiag?.lastTiming ?? agentStatus?.lastTiming ?? null,
        recentLatencies: agentDiag?.recentLatencies ?? [],
      },
      sse: {
        subscribers: subscribers.size,
        eventSeq: sseEventSeq,
      },
      api: {
        totalRequests: apiTotalRequests,
        recentErrors: apiRecentErrors.slice(),
        inFlight: apiInFlight,
        queueLengths: {
          logPending: logStats.pending,
          taskWrites: getPendingTaskWritesCount(),
        },
      },
      logs: {
        ringSize: logStats.entries,
        writeErrors: logStats.writeErrors,
        persisted: logStats.persisted,
      },
      memory: {
        rssMb: Math.round((mem.rss / (1024 * 1024)) * 100) / 100,
        heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 100) / 100,
        heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 100) / 100,
      },
    });
  });

  const probeLocalAgentCapabilitiesOnce = async (
    status: LocalAgentStatus,
    modelHint: string,
    forceRefresh: boolean,
  ): Promise<Record<string, unknown> | null> => {
    if (!overrides.localAgent?.probeCapabilities) return null;
    if (!status.configured || status.available === false) return null;
    if (!forceRefresh && status.mode !== "app-server" && status.mode !== "acp") return null;
    const key = `${status.preset ?? ""}::${status.mode ?? ""}::${modelHint || status.model || ""}`;
    const cached = localAgentProbeCache.get(key);
    if (!forceRefresh && cached && Date.now() - cached.at < 5 * 60_000) {
      return cached.result;
    }
    if (!forceRefresh && localAgentProbeInFlight.has(key)) {
      return localAgentProbeInFlight.get(key)!;
    }
    const promise = (async () => {
      try {
        const probePromise = Promise.resolve(overrides.localAgent!.probeCapabilities!({
          preset: status.preset,
          mode: status.mode,
          model: modelHint || status.model,
        })) as Promise<Record<string, unknown> | null>;
        const timeoutPromise = new Promise<null>((resolve) => {
          const t = setTimeout(() => resolve(null), 6_000);
          t.unref?.();
        });
        const res = await Promise.race([probePromise, timeoutPromise]);
        const normalized = res && typeof res === "object" ? res : null;
        localAgentProbeCache.set(key, { result: normalized, at: Date.now() });
        return normalized;
      } catch {
        localAgentProbeCache.set(key, { result: null, at: Date.now() });
        return null;
      } finally {
        localAgentProbeInFlight.delete(key);
      }
    })();
    localAgentProbeInFlight.set(key, promise);
    return promise;
  };

  app.get("/api/v1/model-status", async (c) => {
    try {
      const refresh = c.req.query("refresh") === "1";
      const raw = await loadRawConfig(root).catch(() => ({} as Record<string, unknown>));
      const llm = (raw.llm as Record<string, unknown> | undefined) ?? {};
      const service = c.req.query("service") || (typeof llm.service === "string" ? llm.service : "") || (typeof llm.provider === "string" ? llm.provider : "");
      const model = c.req.query("model") || (typeof llm.defaultModel === "string" ? llm.defaultModel : "") || (typeof llm.model === "string" ? llm.model : "");
      const isLocal = service === LOCAL_AGENT_SERVICE_ID;
      if (!isLocal) {
        const services = normalizeServiceConfig(llm.services);
        const entry = services.find((item) => serviceConfigKey(item) === service);
        const streamEnabled = entry?.stream ?? (typeof llm.stream === "boolean" ? llm.stream : false);
        const reasoningCap = inferApiModelReasoningCapability(model);
        return c.json({
          service,
          model,
          isLocalAgent: false,
          kernel: null,
          activeMode: streamEnabled ? "stream" : "non-stream",
          reasoningOptions: reasoningCap.options,
          reasoningDefault: reasoningCap.default ?? null,
          capabilities: {
            streaming: streamEnabled ? "delta" : "final",
            supportsReasoningEffort: reasoningCap.supported,
            reasoningEffort: reasoningCap,
            usage: "kernel",
            quota: "not_provided",
          },
          quota: { supported: false, reason: "服务商未提供" },
          checkedAt: Date.now(),
        });
      }
      const status = await localAgentStatusSafe(overrides.localAgent);
      // 轻量轮询不重复触发 discover（Windows 下会启动 reg.exe）；仅 refresh=1 时重新扫描。
      const kernels = refresh ? await localAgentDiscoverSafe(overrides.localAgent, true) : [];
      const kernel = kernels.find((item) => item.id === status.preset) ?? null;
      const existingReasoningOptions = status.reasoningOptions ?? status.reasoningEffort?.options ?? [];
      const needsAutoProbe = existingReasoningOptions.length === 0
        && (status.mode === "app-server" || status.mode === "acp");
      const probedRaw = (refresh || needsAutoProbe)
        ? await probeLocalAgentCapabilitiesOnce(status, model && model !== "auto" ? model : "", refresh)
        : null;
      const probedNestedCaps = (probedRaw?.capabilities && typeof probedRaw.capabilities === "object"
        ? probedRaw.capabilities
        : undefined) as LocalAgentCapabilities | undefined;
      const probedReasoning = (probedRaw?.reasoningEffort && typeof probedRaw.reasoningEffort === "object"
        ? probedRaw.reasoningEffort
        : probedNestedCaps?.reasoningEffort) as LocalAgentKernelCapability | undefined;
      const probedModels = Array.isArray(probedRaw?.models)
        ? (probedRaw.models as ReadonlyArray<LocalAgentModelInfo | string>)
        : undefined;
      const effectiveCaps = probedNestedCaps ?? status.capabilities;

      let rawQuota: unknown = probedRaw?.quota ?? status.quota;
      if (!rawQuota && typeof overrides.localAgent?.getQuota === "function") {
        try {
          rawQuota = await Promise.resolve(overrides.localAgent.getQuota(refresh ? { refresh: true } : undefined));
        } catch {
          rawQuota = undefined;
        }
      }

      const reasoningOptions = (probedReasoning?.options?.length ? probedReasoning.options : undefined)
        ?? (status.reasoningOptions?.length ? status.reasoningOptions : undefined)
        ?? (status.reasoningEffort?.options?.length ? status.reasoningEffort.options : undefined)
        ?? (effectiveCaps?.reasoningEffort?.options?.length ? effectiveCaps.reasoningEffort.options : undefined)
        ?? kernel?.reasoningOptions
        ?? kernel?.reasoningEffort?.options
        ?? [];
      const reasoningDefault = probedReasoning?.default
        ?? status.reasoningDefault
        ?? status.reasoningEffort?.default
        ?? effectiveCaps?.reasoningEffort?.default
        ?? kernel?.reasoningDefault;
      const supportsReasoning = Boolean(
        reasoningOptions.length > 0
        || probedReasoning?.supported
        || status.reasoningEffort?.supported
        || effectiveCaps?.supportsReasoningEffort,
      );
      const reasoningEffortObj: LocalAgentKernelCapability = {
        supported: supportsReasoning,
        options: reasoningOptions,
        ...(reasoningDefault ? { default: reasoningDefault } : {}),
        ...(probedReasoning?.note ?? status.reasoningEffort?.note
          ? { note: probedReasoning?.note ?? status.reasoningEffort?.note }
          : { note: supportsReasoning ? undefined : "内核未提供" }),
      };
      const models = probedModels?.length
        ? probedModels
        : (status.models?.length ? status.models : (kernel?.models ?? []));
      return c.json({
        service,
        model: model || status.model || "auto",
        isLocalAgent: true,
        activeMode: status.mode ?? null,
        reasoningOptions,
        reasoningDefault: reasoningDefault ?? null,
        models,
        lastTiming: status.lastTiming ?? null,
        kernel: {
          id: status.preset,
          label: status.label,
          mode: status.mode,
          version: status.version ?? kernel?.version,
          available: status.available,
          configured: status.configured,
          model: status.model,
        },
        capabilities: {
          streaming: effectiveCaps?.streaming ?? effectiveCaps?.streamingMode ?? kernel?.streaming ?? "unknown",
          supportsReasoningEffort: supportsReasoning,
          reasoningEffort: reasoningEffortObj,
          usage: effectiveCaps?.usage ?? (effectiveCaps?.supportsUsage ? "kernel" : undefined) ?? kernel?.usage ?? "unknown",
          quota: effectiveCaps?.quota ?? (effectiveCaps?.supportsQuota ? "kernel" : undefined) ?? kernel?.quota ?? "not_provided",
        },
        quota: sanitizeQuota(rawQuota),
        checkedAt: Date.now(),
      });
    } catch (error) {
      return c.json({ error: { code: "MODEL_STATUS_FAILED", message: error instanceof Error ? error.message : String(error) } }, 500);
    }
  });
  if (overrides.desktop) {
    app.get("/api/v1/desktop/activity", (c) => c.json({
      busy: activeConfirmedTasks.size > 0
        || activeOperationTasks.size > 0
        || activeChatTurns > 0
        || Boolean(schedulerInstance?.isRunning),
    }));
  }

  // --- 创作现场：统一任务查询 / 停止 / 重试 / 实时产物预览 ---

  const resolveTaskBookId = (task: StudioTaskSnapshot): string | undefined => {
    if (task.execution.tool === "translation_run") return undefined;
    if (task.bookId && isSafeBookId(task.bookId)) return task.bookId;
    const requestBookId = task.execution.request?.bookId;
    if (requestBookId && isSafeBookId(requestBookId)) return requestBookId;
    const argBookId = typeof task.execution.args?.bookId === "string" ? task.execution.args.bookId : undefined;
    if (argBookId && isSafeBookId(argBookId)) return argBookId;
    const details = task.execution.details as { readonly bookId?: unknown } | undefined;
    if (typeof details?.bookId === "string" && isSafeBookId(details.bookId)) return details.bookId;
    return undefined;
  };

  const taskBookTitleFromRequest = (task: StudioTaskSnapshot): string | undefined => {
    if (task.bookTitle) return task.bookTitle;
    const payload = task.execution.request?.actionPayload as Record<string, unknown> | undefined;
    for (const value of Object.values(payload ?? {})) {
      if (value && typeof value === "object" && "title" in value && typeof value.title === "string" && value.title.trim()) {
        return value.title.trim();
      }
    }
    const title = task.execution.args?.title;
    return typeof title === "string" ? title : undefined;
  };

  const readBoundedText = async (filePath: string, maxChars: number): Promise<{ readonly content: string; readonly chars: number; readonly truncated: boolean; readonly mtimeMs: number } | null> => {
    try {
      const [raw, info] = await Promise.all([readFile(filePath, "utf8"), stat(filePath)]);
      const chars = raw.length;
      let content = raw;
      if (chars > maxChars) {
        const headChars = Math.max(200, Math.floor(maxChars * 0.25));
        const tailChars = Math.max(200, maxChars - headChars - 20);
        content = `${raw.slice(0, headChars)}\n\n…（中间已省略）…\n\n${raw.slice(-tailChars)}`;
      }
      return {
        content,
        chars,
        truncated: chars > maxChars,
        mtimeMs: info.mtimeMs,
      };
    } catch {
      return null;
    }
  };

  const listRoleMarkdownFiles = async (rolesDir: string): Promise<Array<{ readonly label: string; readonly path: string }>> => {
    const out: Array<{ readonly label: string; readonly path: string }> = [];
    const subdirs = ["主要角色", "次要角色", "major", "minor"];
    for (const sub of subdirs) {
      const dir = join(rolesDir, sub);
      const entries = await readdir(dir).catch(() => [] as string[]);
      for (const name of entries) {
        if (!name.endsWith(".md")) continue;
        out.push({ label: name.replace(/\.md$/i, "").replace(/[_-]+/g, " "), path: join(dir, name) });
      }
    }
    const flatEntries = await readdir(rolesDir, { withFileTypes: true }).catch(() => []);
    for (const entry of flatEntries) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        out.push({ label: entry.name.replace(/\.md$/i, "").replace(/[_-]+/g, " "), path: join(rolesDir, entry.name) });
      }
    }
    return out.slice(0, 12);
  };

  const deriveTaskPhase = (task: StudioTaskSnapshot, lang: StudioLanguage): string => {
    const execution = task.execution;
    if (execution.status === "cancelling") return pick(lang, "正在停止", "Stopping");
    if (execution.status === "completed") return pick(lang, "已完成", "Completed");
    if (execution.status === "cancelled") return pick(lang, "已取消", "Cancelled");
    if (execution.status === "error") return pick(lang, "执行失败", "Failed");
    if (execution.phase) return execution.phase;
    const stages = execution.stages ?? [];
    const completed = stages.filter((stage) => stage.status === "completed").length;
    const nextPending = stages.find((stage) => stage.status !== "completed");
    if (nextPending) return `${nextPending.label}（${completed + 1}/${stages.length}）`;
    return pick(lang, "正在准备上下文", "Preparing context");
  };

  const buildTaskPreview = async (task: StudioTaskSnapshot) => {
    const lang = await currentProjectLanguage();
    const execution = task.execution;
    const running = isActiveStudioTaskStatus(execution.status) && isTaskLive(execution.id);
    const bookId = resolveTaskBookId(task);
    const artifacts: Array<Record<string, unknown>> = [];
    let bookTitle = taskBookTitleFromRequest(task) ?? null;
    let chaptersWritten = 0;
    let chaptersTotal: number | undefined;
    const generatedAt = Date.now();

    if (bookId) {
      const bookDir = state.bookDir(bookId);
      try {
        const book = await state.loadBookConfig(bookId);
        bookTitle = book.title ?? bookTitle;
        chaptersTotal = typeof book.targetChapters === "number" ? book.targetChapters : undefined;
      } catch {
        // 建书任务尚未落盘时没有 book.json，属于正常的生成中状态。
      }

      const { isNewLayoutBook } = await import("@actalk/inkos-core");
      const newLayout = await isNewLayoutBook(bookDir).catch(() => false);
      const storyFrame = await readBoundedText(join(bookDir, "story", "outline", "story_frame.md"), 8000);
      const volumeMap = await readBoundedText(join(bookDir, "story", "outline", "volume_map.md"), 8000);
      const legacyOutline = !volumeMap ? await readBoundedText(join(bookDir, "story", "volume_outline.md"), 8000) : null;

      if (!newLayout) {
        const world = await readBoundedText(join(bookDir, "story", "story_bible.md"), 6000);
        if (world) {
          const title = pick(lang, "世界观设定", "World bible");
          artifacts.push({
            id: `world:${title}`,
            kind: "world",
            title,
            state: "saved",
            content: world.content,
            chars: world.chars,
            truncated: world.truncated,
            updatedAt: world.mtimeMs,
          });
        }
      }
      if (storyFrame) {
        const title = pick(lang, "故事框架", "Story frame");
        artifacts.push({
          id: `outline:${title}`,
          kind: "outline",
          title,
          state: "saved",
          content: storyFrame.content,
          chars: storyFrame.chars,
          truncated: storyFrame.truncated,
          updatedAt: storyFrame.mtimeMs,
        });
      }
      const outlineMap = volumeMap ?? legacyOutline;
      if (outlineMap) {
        const title = pick(lang, "分卷大纲", "Volume map");
        artifacts.push({
          id: `outline:${title}`,
          kind: "outline",
          title,
          state: "saved",
          content: outlineMap.content,
          chars: outlineMap.chars,
          truncated: outlineMap.truncated,
          updatedAt: outlineMap.mtimeMs,
        });
      }

      const roleFiles = await listRoleMarkdownFiles(join(bookDir, "story", "roles"));
      for (const roleFile of roleFiles) {
        const role = await readBoundedText(roleFile.path, 1800);
        if (!role) continue;
        artifacts.push({
          id: `character:${roleFile.label}`,
          kind: "character",
          title: roleFile.label,
          state: "saved",
          content: role.content,
          chars: role.chars,
          truncated: role.truncated,
          updatedAt: role.mtimeMs,
        });
      }

      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir).catch(() => [] as string[]);
      const chapterFiles = files
        .map((name) => ({ name, match: name.match(/^(\d+)[_-]?(.*?)\.md$/) }))
        .filter((item): item is { name: string; match: RegExpMatchArray } => Boolean(item.match))
        .map((item) => ({ name: item.name, number: Number.parseInt(item.match[1]!, 10) }))
        .filter((item) => Number.isInteger(item.number) && item.number > 0)
        .sort((a, b) => a.number - b.number);
      const contiguousNums = new Set(chapterFiles.map((item) => item.number));
      let contiguous = 0;
      while (contiguousNums.has(contiguous + 1)) contiguous += 1;
      chaptersWritten = contiguous > 0 ? contiguous : chapterFiles.length;
      for (const chapterFile of chapterFiles.slice(-2)) {
        const body = await readBoundedText(join(chaptersDir, chapterFile.name), 9000);
        if (!body) continue;
        const heading = body.content.match(/^#\s+(.+)$/m)?.[1]?.trim();
        artifacts.push({
          id: `chapter:${chapterFile.number}`,
          kind: "chapter",
          title: heading || pick(lang, `第 ${chapterFile.number} 章`, `Chapter ${chapterFile.number}`),
          chapterNumber: chapterFile.number,
          state: "saved",
          content: body.content,
          chars: body.chars,
          truncated: body.truncated,
          updatedAt: body.mtimeMs,
        });
      }
    }

    for (const artifact of productionArtifactPaths(task)) {
      const file = join(root, artifact.path);
      const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]).catch(() => []);
      if (!realRoot || !realFile) continue;
      const fromRoot = relative(realRoot, realFile);
      if (fromRoot.startsWith("..") || isAbsolute(fromRoot)) continue;
      const data = await readBoundedText(file, 24000);
      if (!data) continue;
      artifacts.push({
        id: artifact.path,
        kind: artifact.kind,
        title: pick(lang, artifact.zh, artifact.en),
        state: execution.status === "completed" ? "saved" : "candidate",
        content: data.content,
        chars: data.chars,
        truncated: data.truncated,
        updatedAt: data.mtimeMs,
      });
    }
    const details = execution.details as Record<string, unknown> | undefined;
    if (task.requestedIntent === "play_start" && typeof details?.sceneText === "string") {
      artifacts.push({ id: "play:opening", kind: "other", title: pick(lang, "互动开场", "Opening scene"),
        state: "saved", content: details.sceneText, updatedAt: task.updatedAt });
    }
    const translationId = execution.args?.translationId;
    if (execution.tool === "translation_run" && typeof translationId === "string" && isSafeBookId(translationId)) {
      const v2 = await isV2Translation(translationId);
      const manifest = await (v2 ? loadV2Translation : loadTranslationManifest)(root, translationId).catch(() => null);
      const reader = v2 ? loadV2TranslationChapter : loadTranslationChapter;
      for (const chapter of (manifest?.chapters ?? []).slice(-16)) {
        const text = await reader(root, chapter.translatedPath).catch(() => null);
        const content = text?.segments.map((segment) => segment.target?.trim()).filter(Boolean).join("\n\n");
        if (!content) continue;
        artifacts.push({ id: `translation:${chapter.number}`, kind: "other", title: text?.title ?? chapter.title,
          state: "saved", content: content.slice(0, 24000), chars: content.length, truncated: content.length > 24000,
          updatedAt: task.updatedAt });
      }
    }

    // 保留任务快照中已记录的 diff / 候选产物。
    for (const savedArtifact of execution.artifacts ?? []) {
      const normalizedKind = savedArtifact.kind === "characters" ? "character" : savedArtifact.kind;
      const artifactId = savedArtifact.id ?? `${normalizedKind}:${savedArtifact.chapterNumber ?? savedArtifact.title}`;
      if (artifacts.some((existing) => existing.id === artifactId)) continue;
      artifacts.unshift({
        ...savedArtifact,
        id: artifactId,
        kind: normalizedKind,
      });
    }

    // 生成中的候选状态：优先返回真实流式预览缓冲文本，绝不伪造百分比。
    const liveBuffer = livePreviewBuffers.get(execution.id);
    if (running || (liveBuffer && liveBuffer.text.length > 0 && execution.status !== "completed")) {
      const title = liveBuffer?.title ?? execution.phase ?? pick(lang, "正在生成候选稿", "Generating candidate");
      artifacts.unshift({
        id: `other:${liveBuffer?.chapterNumber ?? "live"}`,
        kind: "other",
        title,
        state: running ? "generating" : "candidate",
        content: liveBuffer?.text ?? "",
        chars: liveBuffer ? liveBuffer.text.length : (execution.progress?.totalChars ?? 0),
        updatedAt: liveBuffer?.updatedAt ?? execution.progress?.updatedAt ?? execution.startedAt,
        ...(liveBuffer?.chapterNumber ? { chapterNumber: liveBuffer.chapterNumber } : {}),
      });
    }

    return {
      taskId: execution.id,
      sessionId: task.sessionId,
      bookId,
      bookTitle,
      requestedIntent: task.requestedIntent,
      status: execution.status,
      phase: deriveTaskPhase(task, lang),
      running,
      live: isTaskLive(execution.id),
      stages: execution.stages ?? [],
      progress: execution.progress ?? null,
      checkpoint: execution.checkpoint ?? (artifacts.some((artifact) => artifact.state === "candidate")
        && taskWorkId(task.requestedIntent, execution.request?.actionPayload)
        ? { label: pick(lang, "已保存阶段产物", "Stage artifacts saved"), at: task.updatedAt }
        : null),
      saveStatus: execution.saveStatus ?? (running ? "saving" : execution.status === "completed" ? "saved" : "pending"),
      chaptersWritten,
      ...(chaptersTotal ? { chaptersTotal } : {}),
      artifacts,
      updatedAt: task.updatedAt,
      generatedAt,
    };
  };

  app.get("/api/v1/tasks", async (c) => {
    try {
      const { snapshots, errors } = await listStudioTaskSnapshots(root);
      const lang = await currentProjectLanguage();
      // 对账所有仍处于活跃态的快照（不仅限于前 80 条），避免更早的遗留 running 任务永远卡死。
      const activeIndices = snapshots
        .map((snapshot, idx) => (isActiveStudioTaskStatus(snapshot.execution.status) && !isTaskLive(snapshot.execution.id) ? idx : -1))
        .filter((idx) => idx >= 0);
      const reconciledAll = [...snapshots];
      if (activeIndices.length > 0) {
        const updates = await Promise.all(activeIndices.map((idx) => reconcileTaskSnapshot(snapshots[idx]!)));
        activeIndices.forEach((snapshotIdx, i) => {
          reconciledAll[snapshotIdx] = updates[i]!;
        });
      }
      const summaries = await bookSummaryCache.listBooks().catch(() => ({ books: [] as ReadonlyArray<{ id: string; title: string }> }));
      const titles = new Map(summaries.books.map((book) => [book.id, book.title]));
      const tasks = reconciledAll.slice(0, 80).map((task) => {
        const bookId = resolveTaskBookId(task);
        const bookTitle = taskBookTitleFromRequest(task) ?? (bookId ? titles.get(bookId) : undefined);
        return {
          ...task,
          ...(bookId ? { bookId } : {}),
          ...(bookTitle ? { bookTitle } : {}),
          phase: deriveTaskPhase(task, lang),
          live: isTaskLive(task.execution.id),
        };
      });
      return c.json({
        tasks,
        total: reconciledAll.length,
        ...(errors.length > 0 ? { errors } : {}),
        serverTime: Date.now(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_LIST_FAILED", message: `读取任务列表失败：${message}` } }, 500);
    }
  });

  app.post("/api/v1/tasks/clear-finished", async (c) => {
    try {
      const { snapshots } = await listStudioTaskSnapshots(root);
      let cleared = 0;
      for (const snapshot of snapshots) {
        const task = await reconcileTaskSnapshot(snapshot);
        if (isActiveStudioTaskStatus(task.execution.status) && isTaskLive(task.execution.id)) {
          continue;
        }
        await deleteStudioTaskSnapshot(root, task.execution.id);
        cleared += 1;
      }
      broadcast("task:update", { cleared, at: Date.now() });
      return c.json({ ok: true, cleared });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_CLEAR_FAILED", message: `清理历史任务失败：${message}` } }, 500);
    }
  });

  app.delete("/api/v1/tasks/:id", async (c) => {
    const id = c.req.param("id");
    try {
      const found = await findStudioTaskSnapshot(root, id);
      if (!found) return c.json({ error: { code: "TASK_NOT_FOUND", message: "任务不存在或已删除。" } }, 404);
      const task = await reconcileTaskSnapshot(found);
      if (isActiveStudioTaskStatus(task.execution.status) && isTaskLive(task.execution.id)) {
        return c.json({ error: { code: "TASK_RUNNING", message: "任务仍在运行中，请先停止后再删除。" } }, 409);
      }
      await deleteStudioTaskSnapshot(root, task.execution.id);
      broadcast("task:update", { taskId: task.execution.id, deleted: true, at: Date.now() });
      return c.json({ ok: true, deleted: true, taskId: task.execution.id });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_DELETE_FAILED", message: `删除任务失败：${message}` } }, 500);
    }
  });

  app.get("/api/v1/tasks/:id", async (c) => {
    const id = c.req.param("id");
    try {
      const found = await findStudioTaskSnapshot(root, id);
      if (!found) return c.json({ error: { code: "TASK_NOT_FOUND", message: "任务不存在或快照已损坏。" } }, 404);
      const task = await reconcileTaskSnapshot(found);
      const lang = await currentProjectLanguage();
      return c.json({ task: { ...task, phase: deriveTaskPhase(task, lang), live: isTaskLive(task.execution.id) } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_READ_FAILED", message: `读取任务失败：${message}` } }, 500);
    }
  });

  app.get("/api/v1/tasks/:id/preview", async (c) => {
    const id = c.req.param("id");
    try {
      const found = await findStudioTaskSnapshot(root, id);
      if (!found) return c.json({ error: { code: "TASK_NOT_FOUND", message: "任务不存在或快照已损坏。" } }, 404);
      const task = await reconcileTaskSnapshot(found);
      return c.json(await buildTaskPreview(task));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_PREVIEW_FAILED", message: `读取实时产物失败：${message}` } }, 500);
    }
  });

  app.post("/api/v1/tasks/:id/stop", async (c) => {
    const id = c.req.param("id");
    try {
      const found = await findStudioTaskSnapshot(root, id);
      if (!found) return c.json({ error: { code: "TASK_NOT_FOUND", message: "任务不存在或快照已损坏。" } }, 404);
      const task = await reconcileTaskSnapshot(found);
      const controller = activeConfirmedTasks.get(task.execution.id) ?? activeOperationTasks.get(task.execution.id);
      const bookId = resolveTaskBookId(task);
      if (!controller) {
        recordLog({
          level: "info",
          module: "task",
          source: "task",
          taskId: task.execution.id,
          sessionId: task.sessionId,
          ...(bookId ? { bookId } : {}),
          message: "任务当前未在本进程运行，未执行停止。",
        });
        return c.json({ ok: false, stopped: false, message: "任务当前未在运行，可能已经结束。" }, 409);
      }
      // 仅中止目标任务控制器，绝不调用 abortAgentSession 误杀同会话里的无关聊天轮。
      const cancellingSnapshot: StudioTaskSnapshot = {
        ...task,
        updatedAt: Date.now(),
        execution: {
          ...task.execution,
          status: "cancelling",
          phase: "正在停止",
        },
      };
      await saveStudioTaskSnapshot(root, cancellingSnapshot);
      broadcastTaskUpdate(cancellingSnapshot, true);
      controller.abort();
      recordLog({
        level: "info",
        module: "task",
        source: "task",
        taskId: task.execution.id,
        sessionId: task.sessionId,
        ...(bookId ? { bookId } : {}),
        message: "已请求停止任务。",
      });
      return c.json({ ok: true, stopped: true, status: "cancelling" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_STOP_FAILED", message: `停止任务失败：${message}` } }, 500);
    }
  });

  app.post("/api/v1/tasks/:id/retry", async (c) => {
    const id = c.req.param("id");
    try {
      const bodyInput = await c.req.json<{ mode?: unknown }>().catch(() => ({} as { mode?: unknown }));
      const retryMode: "retry" | "resume" = bodyInput.mode === "resume" ? "resume" : "retry";
      const found = await findStudioTaskSnapshot(root, id);
      if (!found) return c.json({ error: { code: "TASK_NOT_FOUND", message: "任务不存在或快照已损坏。" } }, 404);
      const task = await reconcileTaskSnapshot(found);
      if (isActiveStudioTaskStatus(task.execution.status) && isTaskLive(task.execution.id)) {
        return c.json({ error: { code: "TASK_ALREADY_RUNNING", message: "任务仍在运行，请先停止后再重试。" } }, 409);
      }
      const request = task.execution.request;
      const bookId = resolveTaskBookId(task);
      const tool = task.execution.tool;
      if (task.execution.status === "completed") {
        return c.json({ error: { code: "TASK_ALREADY_COMPLETED", message: "任务已完成。" } }, 409);
      }

      // 同步检查书级占用锁：在返回 202 前直接拦截并发操作并返回 409。
      if (bookId && activeBookOperations.has(bookId)) {
        return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${bookId}" 已有任务在运行，请等待完成或先停止。` } }, 409);
      }

      const operationRoutes: Record<string, { path: string; payload: string }> = {
        fanfic_init: { path: "/fanfic/init", payload: "fanficCreate" },
        spinoff_create: { path: "/spinoff/init", payload: "spinoffCreate" },
        imitation_create: { path: "/imitation/init", payload: "imitationCreate" },
      };
      const operation = task.sessionId.startsWith("op:") ? operationRoutes[tool] : undefined;
      const translationId = task.execution.args?.translationId;
      if (operation || (tool === "translation_run" && typeof translationId === "string")) {
        const path = operation?.path ?? `/translations/${encodeURIComponent(String(translationId))}/run`;
        const parameters = request?.actionPayload as Record<string, unknown> | undefined;
        const response = await app.request(`http://localhost/api/v1${path}`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(operation ? parameters?.[operation.payload] : { ...parameters, background: true }),
        });
        if (!response.ok) return response;
        const submitted = await response.json() as { taskId?: string; bookId?: string };
        return c.json({ accepted: true, retryMode, taskId: submitted.taskId, bookId: submitted.bookId }, 202);
      }

      // 书级操作（写下一章/草稿/修订/重写）按原参数重放对应接口。
      if (tool === "write_next" || tool === "draft" || tool === "revise" || tool === "rewrite") {
        if (!bookId) return c.json({ error: { code: "TASK_NOT_RETRYABLE", message: "缺少作品 ID，无法重试该任务。" } }, 409);
        if (retryMode === "resume" && (tool === "write_next" || tool === "draft")) {
          const prevChapters = task.execution.checkpoint?.chaptersWritten;
          const currentChapters = await readBookChaptersWrittenSafe(bookId);
          if (typeof prevChapters === "number" && typeof currentChapters === "number" && currentChapters > prevChapters) {
            return c.json({
              ok: true,
              skipped: true,
              mode: "resume",
              bookId,
              chaptersWritten: currentChapters,
              message: "检查点后已有新章节写入，已跳过重复执行。",
            }, 200);
          }
        }
        const payload = (request?.actionPayload ?? {}) as Record<string, unknown>;
        let target = "";
        let body: Record<string, unknown> = {};
        if (tool === "write_next") {
          target = `/api/v1/books/${encodeURIComponent(bookId)}/write-next`;
          body = { ...(payload.writeNext as Record<string, unknown> | undefined) };
        } else if (tool === "draft") {
          target = `/api/v1/books/${encodeURIComponent(bookId)}/draft`;
          body = { ...(payload.draft as Record<string, unknown> | undefined) };
        } else {
          const chapter = Number((payload as { chapterNumber?: unknown }).chapterNumber ?? task.execution.args?.chapter);
          if (!Number.isInteger(chapter) || chapter < 1) {
            return c.json({ error: { code: "TASK_NOT_RETRYABLE", message: "缺少章节编号，无法重试该任务。" } }, 409);
          }
          target = `/api/v1/books/${encodeURIComponent(bookId)}/${tool}/${chapter}`;
          body = { ...((payload[tool] as Record<string, unknown> | undefined) ?? {}) };
        }
        const replay = Promise.resolve(app.request(`http://localhost${target}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }));
        void replay.then(async (response) => {
          if (!response.ok) {
            const text = await response.text().catch(() => "");
            recordLog({ level: "error", module: "task", source: "task", taskId: task.execution.id, bookId, code: "TASK_RETRY_REJECTED", message: `重试请求被拒绝（${response.status}）：${text.slice(0, 200)}` });
            broadcast("task:retry:error", { taskId: task.execution.id, sessionId: task.sessionId, bookId, error: text.slice(0, 300) });
          }
        }).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          recordLog({ level: "error", module: "task", source: "task", taskId: task.execution.id, bookId, code: "TASK_RETRY_FAILED", message: `重试请求失败：${message}` });
          broadcast("task:retry:error", { taskId: task.execution.id, sessionId: task.sessionId, bookId, error: message });
        });
        recordLog({ level: "info", module: "task", source: "task", taskId: task.execution.id, bookId, phase: retryMode === "resume" ? "继续执行" : "重试", message: `从检查点重新执行 ${tool}。` });
        return c.json({ accepted: true, mode: "operation", retryMode, bookId }, 202);
      }

      // 对话确认式生产任务：使用原会话与原参数重新调用 /agent。
      if (!request?.instruction || !request.requestedIntent || task.sessionId.startsWith("op:")) {
        return c.json({ error: { code: "TASK_NOT_RETRYABLE", message: "该任务缺少可重放的请求参数，无法自动重试；请返回对话重新发起。" } }, 409);
      }
      if (reservedProductionSessions.has(task.sessionId)) {
        return c.json({ error: { code: "TASK_ALREADY_RUNNING", message: "该会话已有生产任务在运行，请等待完成或先停止。" } }, 409);
      }
      let actionPayload = request.actionPayload;
      if (retryMode === "resume" && request.requestedIntent === "write_next" && bookId) {
        const writeNext = (actionPayload as { writeNext?: { chapterCount?: number } } | undefined)?.writeNext;
        const requestedCount = typeof writeNext?.chapterCount === "number" ? writeNext.chapterCount : 1;
        const baselineChapters = task.execution.checkpoint?.chaptersWritten;
        const currentChapters = await readBookChaptersWrittenSafe(bookId);
        if (typeof baselineChapters === "number" && typeof currentChapters === "number") {
          const writtenSince = Math.max(0, currentChapters - baselineChapters);
          const remaining = requestedCount - writtenSince;
          if (remaining <= 0) {
            return c.json({ ok: true, skipped: true, mode: "resume", bookId, chaptersWritten: currentChapters, message: "目标章节已全部写入，无需重复执行。" }, 200);
          }
          if (writtenSince > 0) {
            actionPayload = {
              ...(actionPayload as Record<string, unknown>),
              writeNext: { ...writeNext, chapterCount: remaining },
            };
          }
        }
      }
      const payload = {
        instruction: request.instruction,
        background: true,
        activeBookId: request.bookId,
        sessionId: task.sessionId,
        sessionKind: request.sessionKind,
        actionSource: request.actionSource ?? "button",
        requestedIntent: request.requestedIntent,
        actionPayload,
        requestedSkills: request.requestedSkills,
        playMode: request.playMode,
        disabledSkills: request.disabledSkills,
        ...(request.model ? { model: request.model } : {}),
        ...(request.service ? { service: request.service } : {}),
        ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
        clientRequestId: randomUUID(),
      };
      const replay = Promise.resolve(app.request("http://localhost/api/v1/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      const response = await replay;
      if (!response.ok) return response;
      const queued = await response.json() as { taskId?: string };
      recordLog({ level: "info", module: "task", source: "task", taskId: task.execution.id, sessionId: task.sessionId,
        code: "TASK_RETRY_ACCEPTED", message: "已提交创作任务。" });
      return c.json({ accepted: true, mode: "agent", retryMode, sessionId: task.sessionId, taskId: queued.taskId }, 202);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "TASK_RETRY_FAILED", message: `重试任务失败：${message}` } }, 500);
    }
  });

  // 书级异步操作（写下一章 / 草稿 / 修订 / 重写 / 建书）跟踪为同一套任务快照，
  // 让“创作现场”可以查看进度、停止、重试并从检查点恢复。
  const runTrackedOperation = async (spec: {
    readonly id: string;
    readonly sessionId: string;
    readonly tool: string;
    readonly agent?: string;
    readonly label: string;
    readonly requestedIntent: RequestedIntent;
    readonly bookId: string;
    readonly bookTitle?: string;
    readonly instruction?: string;
    readonly actionPayload?: unknown;
    readonly args?: Record<string, unknown>;
    readonly stages?: ReadonlyArray<{ label: string; status: "pending" | "active" | "completed"; startedAt?: number; completedAt?: number }>;
    readonly model?: string;
    readonly service?: string;
    readonly reasoningEffort?: string;
    readonly onProgressSink?: (sink: (progress: Omit<StudioTaskProgress, "updatedAt"> & { status?: string }) => void) => void;
    readonly onReady?: () => void;
    readonly run: (signal: AbortSignal) => Promise<string | {
      readonly text?: string;
      readonly checkpointLabel?: string;
      readonly chaptersWritten?: number;
      readonly usage?: CollectedToolExec["usage"];
      readonly truncated?: boolean;
      readonly stopReason?: string;
      readonly reasoningEffort?: string;
      readonly artifacts?: ReadonlyArray<StudioTaskArtifact>;
    }>;
  }): Promise<{ readonly status: "completed" | "error" | "cancelled"; readonly resultText?: string; readonly error?: string }> => {
    if (activeBookOperations.has(spec.bookId)) {
      return { status: "error", error: `作品 "${spec.bookId}" 已有任务正在执行，请稍后再试。` };
    }
    const controller = new AbortController();
    activeOperationTasks.set(spec.id, controller);
    activeBookOperations.set(spec.bookId, spec.id);
    const startTime = Date.now();
    const initialStages = spec.stages?.map((stage, idx) => ({
      ...stage,
      status: idx === 0 && stage.status === "pending" ? "active" as const : stage.status,
      ...(idx === 0 ? { startedAt: stage.startedAt ?? startTime } : {}),
    }));
    const exec: CollectedToolExec = {
      id: spec.id,
      tool: spec.tool,
      ...(spec.agent ? { agent: spec.agent } : {}),
      label: spec.label,
      status: "running",
      ...(spec.args ? { args: spec.args } : {}),
      ...(initialStages ? { stages: initialStages } : {}),
      startedAt: startTime,
      logs: [`${spec.label}已开始`],
      request: {
        sessionId: spec.sessionId,
        bookId: spec.bookId,
        actionSource: "quick-action",
        requestedIntent: spec.requestedIntent,
        ...(spec.actionPayload ? { actionPayload: spec.actionPayload } : {}),
        ...(spec.instruction ? { instruction: spec.instruction.slice(0, 12000) } : {}),
        ...(spec.model ? { model: spec.model } : {}),
        ...(spec.service ? { service: spec.service } : {}),
        ...(spec.reasoningEffort ? { reasoningEffort: spec.reasoningEffort } : {}),
      },
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.service ? { service: spec.service } : {}),
      ...(spec.reasoningEffort ? { reasoningEffort: spec.reasoningEffort } : {}),
      saveStatus: "saving",
    };
    let lastPersistAt = 0;
    let progressPersistTimer: ReturnType<typeof setTimeout> | null = null;
    const snapshotFor = (): StudioTaskSnapshot => ({
      version: 1,
      sessionId: spec.sessionId,
      requestedIntent: spec.requestedIntent,
      bookId: spec.bookId,
      ...(spec.bookTitle ? { bookTitle: spec.bookTitle } : {}),
      updatedAt: Date.now(),
      execution: {
        ...exec,
        ...(exec.stages ? { stages: exec.stages.map((stage) => ({ ...stage })) } : {}),
        ...(exec.logs ? { logs: [...exec.logs] } : {}),
        ...(exec.artifacts ? { artifacts: [...exec.artifacts] } : {}),
      },
    });
    const persist = async (force = false): Promise<void> => {
      const snapshot = snapshotFor();
      await saveStudioTaskSnapshot(root, snapshot);
      broadcastTaskUpdate(snapshot, force);
    };
    spec.onProgressSink?.((progress) => {
      exec.progress = {
        totalChars: progress.totalChars ?? 0,
        elapsedMs: progress.elapsedMs ?? Date.now() - startTime,
        completedUnits: progress.completedUnits,
        totalUnits: progress.totalUnits,
        unit: progress.unit,
        updatedAt: Date.now(),
      };
      const nextPhase = progress.status === "streaming"
        ? "正在生成正文"
        : (progress.status === "thinking" ? "等待模型" : exec.phase);
      if (nextPhase && nextPhase !== exec.phase) {
        exec.phase = nextPhase;
        exec.logs = [...(exec.logs ?? []), nextPhase].slice(-80);
      }
      const now = Date.now();
      if (now - lastPersistAt > 900 && !progressPersistTimer) {
        lastPersistAt = now;
        progressPersistTimer = setTimeout(() => {
          progressPersistTimer = null;
          void persist().catch(() => undefined);
        }, 50);
      }
    });
    recordLog({
      level: "info",
      module: "task",
      source: "task",
      taskId: spec.id,
      sessionId: spec.sessionId,
      bookId: spec.bookId,
      phase: "开始",
      message: `${spec.label}已开始。`,
    });
    try {
      const initialWrite = persist(true);
      if (spec.onReady) {
        await initialWrite;
        spec.onReady();
      } else {
        void initialWrite.catch(ignoreRejection);
      }
      const output = await localAgentPhaseContext.run(
        { sessionId: spec.sessionId, taskId: spec.id, bookId: spec.bookId },
        () => spec.run(controller.signal),
      );
      if (controller.signal.aborted) {
        throw new Error("Task aborted");
      }
      const text = typeof output === "string" ? output : output.text ?? "";
      const finishedAt = Date.now();
      exec.status = "completed";
      exec.completedAt = finishedAt;
      exec.result = text || "已完成。";
      exec.saveStatus = "saved";
      exec.phase = "已完成";
      exec.logs = [...(exec.logs ?? []), exec.result].slice(-80);
      exec.stages = exec.stages?.map((stage) => ({
        ...stage,
        status: "completed" as const,
        startedAt: stage.startedAt ?? exec.startedAt,
        completedAt: stage.completedAt ?? finishedAt,
      }));
      if (typeof output === "object") {
        if (output.usage) exec.usage = output.usage;
        if (output.truncated !== undefined) exec.truncated = output.truncated;
        if (output.stopReason) exec.stopReason = output.stopReason;
        if (output.reasoningEffort) exec.reasoningEffort = output.reasoningEffort;
        if (output.artifacts) exec.artifacts = output.artifacts;
      }
      const chaptersWritten = (typeof output === "object" && typeof output.chaptersWritten === "number")
        ? output.chaptersWritten
        : await readBookChaptersWrittenSafe(spec.bookId);
      exec.checkpoint = {
        at: finishedAt,
        label: (typeof output === "object" && output.checkpointLabel) || "已写入磁盘",
        bookId: spec.bookId,
        ...(typeof chaptersWritten === "number" ? { chaptersWritten } : {}),
      };
      await persist(true);
      recordLog({
        level: "info",
        module: "task",
        source: "task",
        taskId: spec.id,
        sessionId: spec.sessionId,
        bookId: spec.bookId,
        phase: "完成",
        durationMs: exec.completedAt - exec.startedAt,
        message: `${spec.label}已完成。`,
      });
      return { status: "completed", resultText: exec.result };
    } catch (error) {
      const cancelled = controller.signal.aborted;
      const finishedAt = Date.now();
      exec.status = cancelled ? "cancelled" : "error";
      exec.completedAt = finishedAt;
      exec.error = cancelled
        ? "任务已停止，已经写入的章节与状态文件保留在作品中，可从检查点重新执行。"
        : (error instanceof Error ? error.message : String(error));
      exec.phase = cancelled ? "已取消" : "执行失败";
      exec.logs = [...(exec.logs ?? []), exec.error].slice(-80);
      if (!cancelled) exec.saveStatus = "failed";
      const chaptersWritten = await readBookChaptersWrittenSafe(spec.bookId);
      exec.checkpoint = {
        at: finishedAt,
        label: cancelled ? "已停止时的最后状态" : "失败前的最后状态",
        bookId: spec.bookId,
        ...(typeof chaptersWritten === "number" ? { chaptersWritten } : {}),
      };
      await persist(true).catch(() => undefined);
      recordLog({
        level: cancelled ? "info" : "error",
        module: "task",
        source: "task",
        taskId: spec.id,
        sessionId: spec.sessionId,
        bookId: spec.bookId,
        phase: cancelled ? "取消" : "失败",
        durationMs: exec.completedAt - exec.startedAt,
        ...(cancelled ? {} : { code: "OPERATION_FAILED" }),
        message: `${spec.label}${cancelled ? "已停止" : "失败"}：${exec.error}`,
      });
      return { status: exec.status, error: exec.error };
    } finally {
      if (progressPersistTimer) clearTimeout(progressPersistTimer);
      activeOperationTasks.delete(spec.id);
      if (activeBookOperations.get(spec.bookId) === spec.id) {
        activeBookOperations.delete(spec.bookId);
      }
      schedulePreviewCleanup(spec.id);
    }
  };

  // 桌面版章节编辑草稿（自动保存 / 恢复 / 丢弃）。兼容旧纯文本草稿和新 JSON 元数据草稿。
  app.all("/api/v1/desktop/drafts/:id/:num", async (c) => {
    const { id, num } = c.req.param();
    if (!isSafeBookId(id) || !/^[1-9][0-9]{0,5}$/.test(num)) return c.json({ error: "章节编号无效。" }, 400);
    const draft = join(root, ".inkos", "desktop-drafts", id, `${num}.md`);
    const metaFile = `${draft}.meta.json`;
    if (c.req.method === "GET") {
      try {
        const content = await readFile(draft, "utf8");
        let meta: { baseSha256?: string | null; savedAt?: number | null } = {};
        try {
          const parsed = JSON.parse(await readFile(metaFile, "utf8")) as { baseSha256?: unknown; savedAt?: unknown };
          meta = {
            baseSha256: typeof parsed.baseSha256 === "string" ? parsed.baseSha256 : null,
            savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : null,
          };
        } catch (metaErr) {
          if ((metaErr as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
            meta = { baseSha256: null, savedAt: null };
          }
        }
        return c.json({
          content,
          baseSha256: meta.baseSha256 ?? null,
          savedAt: meta.savedAt ?? null,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
          return c.json({ content: null, baseSha256: null, savedAt: null });
        }
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
      }
    }
    if (c.req.method === "DELETE") {
      await Promise.all([
        rm(draft, { force: true }),
        rm(metaFile, { force: true }),
      ]);
      return c.json({ ok: true });
    }
    if (c.req.method === "PUT") {
      const body = await c.req.json<{ content?: unknown; baseSha256?: unknown }>().catch(() => ({} as { content?: unknown; baseSha256?: unknown }));
      const { content } = body;
      if (typeof content !== "string" || Buffer.byteLength(content) > 2_000_000) {
        return c.json({ error: "草稿内容无效或过大。" }, 400);
      }
      const savedAt = Date.now();
      const baseSha256 = typeof body.baseSha256 === "string" && body.baseSha256.trim()
        ? body.baseSha256.trim()
        : sha256Hex(content);
      const temporary = `${draft}.${randomUUID()}.tmp`;
      const metaTemporary = `${metaFile}.${randomUUID()}.tmp`;
      let draftMoved = false;
      let metaMoved = false;
      try {
        await mkdir(join(draft, ".."), { recursive: true });
        await writeFile(temporary, content, "utf8");
        await rename(temporary, draft);
        draftMoved = true;
        await writeFile(metaTemporary, JSON.stringify({ baseSha256, savedAt }), "utf8");
        await rename(metaTemporary, metaFile);
        metaMoved = true;
      } finally {
        if (!draftMoved) await rm(temporary, { force: true }).catch(() => undefined);
        if (!metaMoved) await rm(metaTemporary, { force: true }).catch(() => undefined);
      }
      return c.json({ ok: true, savedAt, baseSha256 });
    }
    return c.notFound();
  });

  app.get("/api/v1/books", async (c) => {
    const force = c.req.query("refresh") === "1" || c.req.query("force") === "1";
    try {
      const result = await bookSummaryCache.listBooks({ force });
      return c.json({
        books: result.books,
        ...(result.errors.length > 0 ? { errors: result.errors } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      recordLog({ level: "error", module: "books", source: "book", message: `读取书架失败：${message}`, code: "SHELF_READ_FAILED" });
      return c.json({ error: { code: "SHELF_READ_FAILED", message: `读取书架失败：${message}` } }, 500);
    }
  });

  app.get("/api/v1/books/:id", async (c) => {
    const id = c.req.param("id");
    try {
      const book = await state.loadBookConfig(id);
      const chapters = await state.loadChapterIndex(id);
      const readOnlyFn = (state as { getNextChapterNumberReadOnly?: (bookId: string) => Promise<number> }).getNextChapterNumberReadOnly;
      const nextChapter = typeof readOnlyFn === "function"
        ? await readOnlyFn.call(state, id)
        : await state.getNextChapterNumber(id);
      return c.json({ book, chapters, nextChapter });
    } catch {
      return c.json({ error: `Book "${id}" not found` }, 404);
    }
  });

  // --- Genres ---

  app.get("/api/v1/genres", async (c) => {
    const { listAvailableGenres, readGenreProfile } = await import("@actalk/inkos-core");
    const rawGenres = await listAvailableGenres(root);
    const genres = await Promise.all(
      rawGenres.map(async (g) => {
        try {
          const { profile } = await readGenreProfile(root, g.id);
          return { ...g, language: profile.language ?? "zh" };
        } catch {
          return { ...g, language: "zh" };
        }
      }),
    );
    return c.json({ genres });
  });

  // --- Book Create ---

  app.post("/api/v1/books/create", async (c) => {
    const body = await c.req.json<{
      title: string;
      genre: string;
      language?: string;
      platform?: string;
      chapterWordCount?: number;
      targetChapters?: number;
      blurb?: string;
    }>().catch(() => null);
    if (!body || typeof body.title !== "string" || !body.title.trim()) {
      return c.json({ error: "title is required" }, 400);
    }

    const now = new Date().toISOString();
    const bookConfig = buildStudioBookConfig(body, now);
    const bookId = bookConfig.id;
    const bookDir = state.bookDir(bookId);

    if (!bookId || !isSafeBookId(bookId)) {
      return c.json({ error: "Could not derive a valid book id from title" }, 400);
    }
    if (await completeBookExists(bookDir)) {
      return c.json({ error: `Book "${bookId}" already exists` }, 409);
    }
    if (bookCreateStatus.get(bookId)?.status === "creating" || activeBookOperations.has(bookId)) {
      return c.json({ error: `Book "${bookId}" is already being created` }, 409);
    }

    broadcast("book:creating", { bookId, title: body.title });
    bookCreateStatus.set(bookId, { status: "creating" });

    const lang = await currentProjectLanguage();
    const taskId = `create-${bookId}-${randomUUID().slice(0, 8)}`;
    const opSessionId = `op:${taskId}`;
    const pipeline = new PipelineRunner(await buildPipelineConfig({
      bookIdForSettings: bookId,
      sessionIdForSSE: opSessionId,
      executionIdForSSE: taskId,
    }));
    const tools = createInteractionToolsFromDeps(pipeline, state);
    void runTrackedOperation({
      id: taskId,
      sessionId: opSessionId,
      tool: "create_book",
      agent: "architect",
      label: `创建作品《${body.title}》`,
      requestedIntent: "create_book",
      bookId,
      bookTitle: body.title,
      instruction: `创建作品《${body.title}》`,
      actionPayload: { createBook: body },
      args: { agent: "architect", title: body.title, genre: body.genre },
      stages: (pipelineStages("architect", lang) ?? []).map((label) => ({ label, status: "pending" as const })),
      run: async (signal) => {
        try {
          const result = await pipeline.runWithAgentContext({ signal }, () => processProjectInteractionRequest({
            projectRoot: root,
            request: {
              intent: "create_book",
              title: body.title,
              genre: body.genre,
              language: body.language === "en" ? "en" : body.language === "zh" ? "zh" : undefined,
              platform: body.platform,
              chapterWordCount: body.chapterWordCount,
              targetChapters: body.targetChapters,
              blurb: body.blurb,
            },
            tools,
          })) as {
            readonly session: { readonly activeBookId?: string };
            readonly details?: Readonly<Record<string, unknown>>;
          };
          if (signal.aborted) throw new Error("Task aborted");
          const createdBookId = resolveCreatedBookIdFromDetails(result.details);
          if (!createdBookId) {
            throw new Error("Book creation did not produce a completed book artifact.");
          }
          if (!await completeBookExists(join(root, "books", createdBookId))) {
            throw new Error("Book creation artifact is incomplete on disk.");
          }
          const book = await loadStudioBookListSummary(state, createdBookId).catch(() => undefined);
          bookCreateStatus.delete(createdBookId);
          bookCreateStatus.delete(bookId);
          broadcast("book:created", { bookId: createdBookId, ...(book ? { book } : {}) });
          return { text: `作品《${body.title}》创建完成`, checkpointLabel: "书籍已创建并写入磁盘" };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          bookCreateStatus.set(bookId, { status: "error", error });
          throw err;
        }
      },
    }).then((outcome) => {
      if (outcome.status === "completed") return;
      const error = outcome.error ?? "建书失败";
      bookCreateStatus.set(bookId, { status: "error", error });
      broadcast("book:error", { bookId, error, ...(outcome.status === "cancelled" ? { cancelled: true } : {}) });
    }).catch(ignoreRejection);

    return c.json({ status: "creating", bookId, taskId });
  });

  app.get("/api/v1/books/:id/create-status", async (c) => {
    const id = c.req.param("id");
    const status = bookCreateStatus.get(id);
    if (status) {
      return c.json(status);
    }
    // No in-memory entry. On success the entry is deleted, and a long architect
    // run (or a server restart) can also drop it — so a bare 404 is ambiguous
    // ("done" vs "never existed"). Check disk: if the foundation is fully
    // written, the book really is ready; report that truthfully.
    const { isBookFoundationComplete } = await import("@actalk/inkos-core");
    if (await isBookFoundationComplete(state.bookDir(id))) {
      return c.json({ status: "ready" });
    }
    return c.json({ status: "missing" }, 404);
  });

  // --- Chapters ---

  app.get("/api/v1/books/:id/chapters/:num", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    const bookDir = state.bookDir(id);
    const chaptersDir = join(bookDir, "chapters");

    try {
      const files = await readdir(chaptersDir);
      const paddedNum = String(num).padStart(4, "0");
      const match = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
      if (!match) return c.json({ error: "Chapter not found" }, 404);
      const content = await readFile(join(chaptersDir, match), "utf-8");
      return c.json({ chapterNumber: num, filename: match, content });
    } catch {
      return c.json({ error: "Chapter not found" }, 404);
    }
  });

  app.get("/api/v1/books/:id/chapters/:num/workspace", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    if (!Number.isInteger(num) || num < 1) {
      return c.json({ error: "Invalid chapter number" }, 400);
    }
    try {
      const bookDir = state.bookDir(id);
      const [brief, plan, versions, index] = await Promise.all([
        readChapterUserBrief(bookDir, num),
        readChapterPlanDocument(bookDir, num),
        listChapterVersions(bookDir, num),
        state.loadChapterIndex(id),
      ]);
      const latestChapter = index.reduce((latest, chapter) => Math.max(latest, chapter.number), 0);
      return c.json({
        chapterNumber: num,
        brief,
        plan,
        versions,
        canDelete: num === latestChapter,
      });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  });

  app.put("/api/v1/books/:id/chapters/:num/workspace/brief", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    const body: { brief?: unknown } = await c.req.json<{ brief?: unknown }>().catch(() => ({}));
    if (!Number.isInteger(num) || num < 1 || typeof body.brief !== "string") {
      return c.json({ error: "A valid chapter number and brief string are required" }, 400);
    }
    try {
      await saveChapterUserBrief(state.bookDir(id), num, body.brief);
      return c.json({ ok: true, chapterNumber: num, brief: body.brief.trim() });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/chapters/:num/workspace/inspiration", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    const body: { brief?: unknown } = await c.req.json<{ brief?: unknown }>().catch(() => ({}));
    if (!Number.isInteger(num) || num < 1 || (body.brief !== undefined && typeof body.brief !== "string")) {
      return c.json({ error: "A valid chapter number and optional brief string are required" }, 400);
    }
    try {
      const bookDir = state.bookDir(id);
      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir);
      const paddedNum = String(num).padStart(4, "0");
      const chapterFile = files.find((file) => file.startsWith(paddedNum) && file.endsWith(".md"));
      if (!chapterFile) {
        return c.json({ error: "Chapter not found" }, 404);
      }
      const [chapter, persistedBrief, plan, book, pipelineConfig] = await Promise.all([
        readFile(join(chaptersDir, chapterFile), "utf-8"),
        readChapterUserBrief(bookDir, num),
        readChapterPlanDocument(bookDir, num),
        state.loadBookConfig(id),
        buildPipelineConfig({ bookIdForSettings: id }),
      ]);
      const language = book.language === "en" ? "en" : "zh";
      const requestedBrief = typeof body.brief === "string" ? body.brief.trim() : "";
      const response = await runWorkerAgent(
        pipelineConfig.client,
        pipelineConfig.model,
        [
          {
            role: "system",
            content: language === "en"
              ? [
                  "You are a fiction editor generating one optional inspiration card for a chapter rewrite.",
                  "Offer a concrete alternative beat, evidence/action detail, and ending turn that fit the supplied canon.",
                  "Do not rewrite the chapter, modify canon, or claim any file was changed.",
                  "Return only a short, readable Markdown card.",
                ].join("\n")
              : [
                  "你是小说编辑，只为本章重写生成一张可选的灵感卡。",
                  "给出一个符合现有设定的具体替代场面、证据或行动细节，以及章尾转折。",
                  "不要代写整章，不要改写既成事实，也不要声称已经修改文件。",
                  "只返回简短、可读的 Markdown 灵感卡。",
                ].join("\n"),
          },
          {
            role: "user",
            content: [
              language === "en" ? `Book: ${book.title}` : `书名：${book.title}`,
              language === "en" ? `Chapter: ${num}` : `章节：第${num}章`,
              requestedBrief || persistedBrief
                ? `${language === "en" ? "Current user brief" : "当前用户提示"}:\n${requestedBrief || persistedBrief}`
                : "",
              plan ? `${language === "en" ? "Generated chapter plan" : "系统章节计划"}:\n${plan}` : "",
              `${language === "en" ? "Current chapter" : "当前章节"}:\n${chapter}`,
            ].filter(Boolean).join("\n\n"),
          },
        ],
        { temperature: 0.9, maxTokens: 600, signal: c.req.raw.signal },
      );
      const card = response.content.trim();
      if (!card) {
        throw new Error("The model returned an empty inspiration card");
      }
      return c.json({ chapterNumber: num, card });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  });

  app.get("/api/v1/books/:id/chapters/:num/versions/:versionId", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    try {
      const content = await readChapterVersion(
        state.bookDir(id),
        num,
        c.req.param("versionId"),
      );
      return c.json({ chapterNumber: num, versionId: c.req.param("versionId"), content });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
  });

  app.post("/api/v1/books/:id/chapters/:num/versions/:versionId/restore", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    const releaseLock = await state.acquireBookLock(id);
    try {
      const fullText = await readChapterVersion(
        state.bookDir(id),
        num,
        c.req.param("versionId"),
      );
      const result = await executeEditTransaction(
        {
          bookDir: (bookId) => state.bookDir(bookId),
          loadChapterIndex: (bookId) => state.loadChapterIndex(bookId),
          saveChapterIndex: (bookId, index) => state.saveChapterIndex(bookId, index),
        },
        {
          kind: "chapter-replace",
          bookId: id,
          chapterNumber: num,
          fullText,
          versionSource: "restore",
        },
      );
      broadcast("chapter:restored", { bookId: id, chapterNumber: num });
      return c.json({ ok: true, chapterNumber: num, versionId: c.req.param("versionId"), result });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
    } finally {
      await releaseLock();
    }
  });

  app.delete("/api/v1/books/:id/chapters/:num", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    const releaseLock = await state.acquireBookLock(id);
    try {
      const result = await deleteLatestChapter(state, id, { chapterNumber: num });
      broadcast("chapter:deleted", { bookId: id, chapterNumber: result.deletedChapter });
      return c.json({ ok: true, ...result });
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    } finally {
      await releaseLock();
    }
  });

  // --- Chapter Save ---

  app.put("/api/v1/books/:id/chapters/:num", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    const body = await c.req.json<{ content?: unknown; expectedHash?: unknown }>().catch(() => ({} as { content?: unknown; expectedHash?: unknown }));
    const content = typeof body.content === "string" ? body.content : "";
    if (typeof body.content !== "string") {
      return c.json({ error: "content must be a string" }, 400);
    }
    const expectedHash = typeof body.expectedHash === "string" && body.expectedHash.trim()
      ? body.expectedHash.trim()
      : undefined;

    const started = Date.now();
    const releaseLock = await state.acquireBookLock(id);
    try {
      if (expectedHash) {
        const chaptersDir = join(state.bookDir(id), "chapters");
        const files = await readdir(chaptersDir).catch(() => [] as string[]);
        const paddedNum = String(num).padStart(4, "0");
        const match = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
        if (match) {
          const currentContent = await readFile(join(chaptersDir, match), "utf-8");
          const currentHash = sha256Hex(currentContent);
          if (currentHash !== expectedHash) {
            return c.json({
              error: "章节内容已在其他地方被修改，请刷新对比后再保存。",
              code: "CHAPTER_CONFLICT",
              currentHash,
              currentContent,
            }, 409);
          }
        }
      }
      const result = await executeEditTransaction(
        {
          bookDir: (bookId) => state.bookDir(bookId),
          loadChapterIndex: (bookId) => state.loadChapterIndex(bookId),
          saveChapterIndex: (bookId, index) => state.saveChapterIndex(bookId, index),
        },
        {
          kind: "chapter-replace",
          bookId: id,
          chapterNumber: num,
          fullText: content,
          versionSource: "manual",
        },
      );
      const contentHash = sha256Hex(content);
      bookSummaryCache.invalidate(id);
      recordLog({
        level: "info",
        module: "chapter",
        source: "book",
        bookId: id,
        phase: "保存",
        durationMs: Date.now() - started,
        message: `第 ${num} 章已保存（${content.length} 字符）`,
      });
      return c.json({ ok: true, chapterNumber: num, contentHash, result });
    } catch (e) {
      recordLog({
        level: "error",
        module: "chapter",
        source: "book",
        bookId: id,
        phase: "保存",
        durationMs: Date.now() - started,
        code: "CHAPTER_SAVE_FAILED",
        message: `第 ${num} 章保存失败：${e instanceof Error ? e.message : String(e)}`,
      });
      return c.json({ error: String(e) }, 500);
    } finally {
      await releaseLock();
    }
  });

  app.post("/api/v1/books/:id/chapters/:num/ai-rewrite", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    if (!isSafeBookId(id) || !Number.isInteger(num) || num <= 0) {
      return c.json({ error: "无效的作品或章节编号。" }, 400);
    }
    const body = await c.req.json<{
      selectedText?: unknown;
      mode?: unknown;
      instruction?: unknown;
      contextBefore?: unknown;
      contextAfter?: unknown;
    }>().catch(() => ({} as Record<string, unknown>));
    const selectedText = typeof body.selectedText === "string" ? body.selectedText.trim() : "";
    if (!selectedText) {
      return c.json({ error: "请先选中需要改写的段落文本。" }, 400);
    }
    const mode = typeof body.mode === "string" ? body.mode.trim().toLowerCase() : "polish";
    const customInstruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
    const contextBefore = typeof body.contextBefore === "string" ? body.contextBefore.slice(-600) : "";
    const contextAfter = typeof body.contextAfter === "string" ? body.contextAfter.slice(0, 600) : "";

    const modeDirectives: Record<string, string> = {
      polish: "润色文笔：保留原意与剧情信息，增强节奏感、画面感与中文小说文学质感，消除生硬与重复表达。",
      expand: "细腻扩写：保持人物性格与前后衔接，补充动作细节、感官描写或心理张力，使场景更丰满自然。",
      tighten: "精简节奏：删除冗词与拖沓叙述，保持关键信息与情绪张力，让句式更利落紧凑。",
      conflict: "强化冲突：拉高人物对抗、悬念或情绪张力，突出潜台词与戏剧转折，不偏离原有设定。",
    };
    const directive = customInstruction || modeDirectives[mode] || modeDirectives.polish!;

    try {
      const currentConfig = await loadProjectConfig(root, { consumer: "studio", requireApiKey: false });
      const client = createLLMClient(currentConfig.llm);
      const model = currentConfig.llm.model || currentConfig.llm.defaultModel || "auto";
      const systemPrompt = [
        "你是一位经验丰富的中文小说资深编辑。用户会提供章节中的一段选中文本及少量前后文。",
        "请严格按照修改要求直接改写【选中文本】本身。",
        "输出要求：只输出改写后的正文段落，不要包含解释、前缀、引号包裹或 Markdown 围栏。",
      ].join("\n");
      const userPrompt = [
        `修改要求：${directive}`,
        contextBefore ? `\n【上文衔接（仅供参考，勿重复输出）】\n${contextBefore}` : "",
        `\n【待改写文本】\n${selectedText}`,
        contextAfter ? `\n【下文衔接（仅供参考，勿重复输出）】\n${contextAfter}` : "",
      ].filter(Boolean).join("\n");

      const result = await chatCompletion(client, model, [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ], { temperature: 0.7, maxTokens: 2048 });
      const rewritten = result.content.trim();
      if (!rewritten) {
        return c.json({ error: "模型未返回有效的改写内容。" }, 502);
      }
      return c.json({ ok: true, rewritten, model });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  // --- Truth files ---

  // Flat-file whitelist — the pre-Phase-5 story root files plus dev's legacy
  // editor targets (author_intent / current_focus / volume_outline).
  //
  // Phase 5 cleanup #3 moved the authoritative YAML frontmatter + outline prose
  // into story/outline/ and character sheets into story/roles/. `story_bible.md`
  // and `book_rules.md` now exist only as compat pointer shims — we still allow
  // reading them so legacy books keep rendering, but the server-side writer
  // (write_truth_file) no longer accepts them as edit targets.
  const TRUTH_FLAT_FILES = [
    "author_intent.md", "current_focus.md",
    "story_bible.md", "book_rules.md", "volume_outline.md", "current_state.md",
    "particle_ledger.md", "pending_hooks.md", "chapter_summaries.md",
    "subplot_board.md", "emotional_arcs.md", "character_matrix.md",
    "style_guide.md", "parent_canon.md", "fanfic_canon.md",
  ];

  // Authoritative Phase 5 paths — prose outline + role sheets live under
  // dedicated subdirectories of story/. The full path (relative to story/) is
  // matched literally here. `节奏原则.md` / `rhythm_principles.md` is optional
  // after Phase 5 consolidation (rhythm lives in volume_map's closing paragraph);
  // the entries stay whitelisted for legacy books and manual overrides.
  const TRUTH_OUTLINE_FILES = [
    "outline/story_frame.md",
    "outline/volume_map.md",
    "outline/节奏原则.md",
    "outline/rhythm_principles.md",
  ];

  // Pointer shims that the runtime no longer treats as authoritative. The
  // GET handler tags them with `legacy: true` so the UI can surface that the
  // edits won't land where the user expects.
  const LEGACY_SHIM_FILES = new Set(["story_bible.md", "book_rules.md"]);
  const RUNTIME_DIAGNOSTIC_FILE_RE = /^runtime\/chapter-\d{4}\.(?:intent\.md|plan\.md|context\.json|rule-stack\.yaml|trace\.json)$/;

  /**
   * Validate a requested truth-file path:
   *   1. Must be one of the declared flat files, an outline/* allow-listed
   *      entry, a runtime chapter trace file, or a roles/**\/*.md file under
   *      主要角色/ | 次要角色/.
   *   2. Must resolve to a path inside bookDir/story/ (no `..`, no absolute
   *      paths, no traversal via the tier-name segment).
   */
  function resolveTruthFilePath(bookDir: string, file: string): string | null {
    // Reject absolute paths, traversal, null bytes outright.
    if (!file || file.includes("\0") || isAbsolute(file) || file.includes("..")) {
      return null;
    }

    // Phase hotfix 3: accept both Chinese and English locale role dirs so
    // English-layout books (roles/major, roles/minor) are reachable through
    // Studio. The runtime reader (utils/outline-paths.ts:75) already scans
    // both — Studio used to drop English books to read-only.
    const allowed =
      TRUTH_FLAT_FILES.includes(file)
      || TRUTH_OUTLINE_FILES.includes(file)
      || RUNTIME_DIAGNOSTIC_FILE_RE.test(file)
      || /^roles\/(主要角色|次要角色|major|minor)\/[^/]+\.md$/.test(file);

    if (!allowed) return null;

    const storyDir = resolve(bookDir, "story");
    const resolved = resolve(storyDir, file);
    const relativePath = relative(storyDir, resolved);
    if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) {
      return null;
    }
    return resolved;
  }

  async function fileExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  // Use `:file{.+}` wildcard so nested paths (outline/..., roles/.../...) match.
  app.get("/api/v1/books/:id/truth/:file{.+}", async (c) => {
    const file = c.req.param("file");
    const id = c.req.param("id");

    const bookDir = state.bookDir(id);
    const resolved = resolveTruthFilePath(bookDir, file);
    if (!resolved) {
      return c.json({ error: "Invalid truth file" }, 400);
    }

    // Phase 5: new-layout books keep the authoritative prose under outline/.
    // A legacy book may only have story_bible.md / book_rules.md on disk —
    // we still serve those for read-only display, but flag them so the UI
    // can warn users their edits won't reach the runtime.
    // Hotfix: only tag as legacy when the book actually HAS the new layout.
    // Pre-Phase-5 books use story_bible/book_rules as the authoritative source.
    const { isNewLayoutBook, tryParseBookRulesFrontmatter } = await import("@actalk/inkos-core");
    const legacy = LEGACY_SHIM_FILES.has(file) && await isNewLayoutBook(bookDir);

    try {
      const content = await readFile(resolved, "utf-8");
      // Files like outline/story_frame.md carry a YAML frontmatter block of
      // structured fields (protagonist / genreLock / prohibitions / ...). Parse
      // it here so the UI can render those as friendly cards instead of dumping
      // raw YAML at the reader. `content` stays raw so the editor round-trips it
      // unchanged; `body` is the prose with the frontmatter stripped.
      const parsed = tryParseBookRulesFrontmatter(content);
      const structured = parsed ? { frontmatter: parsed.rules, body: parsed.body } : {};
      const runtimeDiagnostic = RUNTIME_DIAGNOSTIC_FILE_RE.test(file);
      return c.json({
        file,
        content,
        ...structured,
        ...(legacy ? { legacy: true } : {}),
        ...(runtimeDiagnostic ? { readonly: true, readonlyReason: "runtime-diagnostic" } : {}),
      });
    } catch {
      const runtimeDiagnostic = RUNTIME_DIAGNOSTIC_FILE_RE.test(file);
      return c.json({
        file,
        content: null,
        ...(legacy ? { legacy: true } : {}),
        ...(runtimeDiagnostic ? { readonly: true, readonlyReason: "runtime-diagnostic" } : {}),
      });
    }
  });

  // --- Analytics ---

  app.get("/api/v1/books/:id/analytics", async (c) => {
    const id = c.req.param("id");
    try {
      const chapters = await state.loadChapterIndex(id);
      return c.json(computeAnalytics(id, chapters));
    } catch {
      return c.json({ error: `Book "${id}" not found` }, 404);
    }
  });

  // --- Actions ---

  app.post("/api/v1/books/:id/write-next", async (c) => {
    const id = c.req.param("id");
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const body = await c.req.json<{ wordCount?: number }>().catch(() => ({ wordCount: undefined }));

    broadcast("write:start", { bookId: id });
    const lang = await currentProjectLanguage();
    let bookTitle: string | undefined;
    let model: string | undefined;
    let service: string | undefined;
    try { bookTitle = (await state.loadBookConfig(id)).title; } catch { /* pipeline 会报告配置缺失 */ }
    try {
      const cfg = await loadCurrentProjectConfig();
      model = cfg.llm.model;
      service = (cfg.llm as unknown as { service?: string }).service ?? cfg.llm.provider;
    } catch { /* 使用默认元数据 */ }
    const taskId = `write-${id}-${randomUUID().slice(0, 8)}`;
    const opSessionId = `op:${taskId}`;
    let progressSink: ((progress: { status?: string; elapsedMs?: number; totalChars?: number }) => void) | null = null;
    const pipeline = new PipelineRunner(await buildPipelineConfig({
      bookIdForSettings: id,
      sessionIdForSSE: opSessionId,
      executionIdForSSE: taskId,
      onStreamProgressExtra: (progress) => progressSink?.(progress),
    }));
    const stages = (pipelineStages("writer", lang) ?? []).map((label) => ({ label, status: "pending" as const }));
    void runTrackedOperation({
      id: taskId,
      sessionId: opSessionId,
      tool: "write_next",
      agent: "writer",
      label: "写下一章",
      requestedIntent: "write_next",
      bookId: id,
      ...(bookTitle ? { bookTitle } : {}),
      instruction: `写下一章${body.wordCount ? `（约 ${body.wordCount} 字）` : ""}`,
      actionPayload: { writeNext: { chapterCount: 1, ...(body.wordCount ? { wordCount: body.wordCount } : {}) } },
      args: { agent: "writer", bookId: id, chapterCount: 1 },
      stages,
      ...(model ? { model } : {}),
      ...(service ? { service } : {}),
      onProgressSink: (sink) => { progressSink = sink; },
      run: async (signal) => {
        const result = await pipeline.runWithAgentContext({ signal }, () => pipeline.writeNextChapter(id, body.wordCount));
        if (signal.aborted) throw new Error("Task aborted");
        broadcast("write:complete", { bookId: id, chapterNumber: result.chapterNumber, status: result.status, title: result.title, wordCount: result.wordCount });
        const resultMeta = result as typeof result & { truncated?: boolean; stopReason?: string; reasoningEffort?: string; usage?: unknown; tokenUsage?: unknown };
        const usage = normalizeTaskUsage(resultMeta.usage ?? resultMeta.tokenUsage);
        return {
          text: `第 ${result.chapterNumber} 章已写入（${result.wordCount} 字）`,
          checkpointLabel: `第 ${result.chapterNumber} 章已写入磁盘`,
          chaptersWritten: result.chapterNumber,
          ...(usage ? { usage } : {}),
          ...(resultMeta.truncated !== undefined ? { truncated: resultMeta.truncated } : {}),
          ...(resultMeta.stopReason ? { stopReason: resultMeta.stopReason } : {}),
          ...(resultMeta.reasoningEffort ? { reasoningEffort: resultMeta.reasoningEffort } : {}),
        };
      },
    }).then((outcome) => {
      if (outcome.status === "error") broadcast("write:error", { bookId: id, error: outcome.error ?? "写下一章失败" });
      if (outcome.status === "cancelled") broadcast("write:error", { bookId: id, error: outcome.error ?? "已停止", cancelled: true });
    }).catch((e) => {
      broadcast("write:error", { bookId: id, error: e instanceof Error ? e.message : String(e) });
    }).catch(ignoreRejection);

    return c.json({ status: "writing", bookId: id, taskId });
  });

  app.post("/api/v1/books/:id/draft", async (c) => {
    const id = c.req.param("id");
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const body = await c.req.json<{ wordCount?: number; context?: string }>().catch(() => ({ wordCount: undefined, context: undefined }));

    broadcast("draft:start", { bookId: id });
    let bookTitle: string | undefined;
    let model: string | undefined;
    let service: string | undefined;
    try { bookTitle = (await state.loadBookConfig(id)).title; } catch { /* pipeline 会报告配置缺失 */ }
    try {
      const cfg = await loadCurrentProjectConfig();
      model = cfg.llm.model;
      service = (cfg.llm as unknown as { service?: string }).service ?? cfg.llm.provider;
    } catch { /* 使用默认元数据 */ }
    const taskId = `draft-${id}-${randomUUID().slice(0, 8)}`;
    const opSessionId = `op:${taskId}`;
    let progressSink: ((progress: { status?: string; elapsedMs?: number; totalChars?: number }) => void) | null = null;
    const pipeline = new PipelineRunner(await buildPipelineConfig({
      bookIdForSettings: id,
      sessionIdForSSE: opSessionId,
      executionIdForSSE: taskId,
      onStreamProgressExtra: (progress) => progressSink?.(progress),
    }));
    const stages = (pipelineStages("writer", await currentProjectLanguage()) ?? []).map((label) => ({ label, status: "pending" as const }));
    void runTrackedOperation({
      id: taskId,
      sessionId: opSessionId,
      tool: "draft",
      agent: "writer",
      label: "生成草稿",
      requestedIntent: "write_next",
      bookId: id,
      ...(bookTitle ? { bookTitle } : {}),
      instruction: "生成下一章草稿",
      actionPayload: { draft: { ...(body.wordCount ? { wordCount: body.wordCount } : {}), ...(body.context ? { context: body.context } : {}) } },
      args: { bookId: id },
      stages,
      ...(model ? { model } : {}),
      ...(service ? { service } : {}),
      onProgressSink: (sink) => { progressSink = sink; },
      run: async (signal) => {
        const result = await pipeline.runWithAgentContext({ signal }, () => pipeline.writeDraft(id, body.context, body.wordCount));
        if (signal.aborted) throw new Error("Task aborted");
        broadcast("draft:complete", { bookId: id, chapterNumber: result.chapterNumber, title: result.title, wordCount: result.wordCount });
        const resultMeta = result as typeof result & { truncated?: boolean; stopReason?: string; reasoningEffort?: string; usage?: unknown; tokenUsage?: unknown };
        const usage = normalizeTaskUsage(resultMeta.usage ?? resultMeta.tokenUsage);
        return {
          text: `草稿第 ${result.chapterNumber} 章已生成（${result.wordCount} 字）`,
          checkpointLabel: `草稿第 ${result.chapterNumber} 章已写入`,
          chaptersWritten: result.chapterNumber,
          ...(usage ? { usage } : {}),
          ...(resultMeta.truncated !== undefined ? { truncated: resultMeta.truncated } : {}),
          ...(resultMeta.stopReason ? { stopReason: resultMeta.stopReason } : {}),
          ...(resultMeta.reasoningEffort ? { reasoningEffort: resultMeta.reasoningEffort } : {}),
        };
      },
    }).then((outcome) => {
      if (outcome.status === "error") broadcast("draft:error", { bookId: id, error: outcome.error ?? "生成草稿失败" });
      if (outcome.status === "cancelled") broadcast("draft:error", { bookId: id, error: outcome.error ?? "已停止", cancelled: true });
    }).catch((e) => {
      broadcast("draft:error", { bookId: id, error: e instanceof Error ? e.message : String(e) });
    }).catch(ignoreRejection);

    return c.json({ status: "drafting", bookId: id, taskId });
  });

  app.get("/api/v1/books/:id/eval", async (c) => {
    const id = c.req.param("id");
    const chapters = c.req.query("chapters");
    try {
      return c.json(await evaluateBookQuality({ state, bookId: id, chapters }));
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/consolidate", async (c) => {
    const id = c.req.param("id");
    try {
      const pipelineConfig = await buildPipelineConfig();
      const consolidator = new ConsolidatorAgent({
        client: pipelineConfig.client,
        model: pipelineConfig.model,
        projectRoot: root,
      });
      const result = await consolidator.consolidate(state.bookDir(id));
      broadcast("consolidate:complete", { bookId: id, ...result });
      return c.json(result);
    } catch (e) {
      broadcast("consolidate:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/plan", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{ context?: string }>().catch(() => ({ context: undefined }));
    try {
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      return c.json(await pipeline.planChapter(id, body.context));
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/compose", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{ context?: string }>().catch(() => ({ context: undefined }));
    try {
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      return c.json(await pipeline.composeChapter(id, body.context));
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/repair-state/:chapter", async (c) => {
    const id = c.req.param("id");
    const chapterNum = parseInt(c.req.param("chapter"), 10);
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const opKey = `repair-${randomUUID()}`;
    activeBookOperations.set(id, opKey);
    try {
      const pipeline = new PipelineRunner(await buildPipelineConfig({ bookIdForSettings: id }));
      const result = await pipeline.repairChapterState(id, chapterNum);
      bookSummaryCache.invalidate(id);
      broadcast("repair-state:complete", { bookId: id, chapter: chapterNum });
      return c.json(result);
    } catch (e) {
      broadcast("repair-state:error", { bookId: id, chapter: chapterNum, error: String(e) });
      return c.json({ error: String(e) }, 500);
    } finally {
      if (activeBookOperations.get(id) === opKey) activeBookOperations.delete(id);
    }
  });

  app.post("/api/v1/books/:id/foundation/revise", async (c) => {
    const id = c.req.param("id");
    const { feedback } = await c.req.json<{ feedback?: string }>().catch(() => ({ feedback: undefined }));
    if (!feedback?.trim()) {
      return c.json({ error: "feedback is required" }, 400);
    }
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const opKey = `foundation-${randomUUID()}`;
    activeBookOperations.set(id, opKey);
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await state.acquireBookLock(id);
      const pipeline = new PipelineRunner(await buildPipelineConfig({ bookIdForSettings: id }));
      await pipeline.reviseFoundation(id, feedback.trim());
      bookSummaryCache.invalidate(id);
      broadcast("foundation:revised", { bookId: id });
      return c.json({ ok: true });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      broadcast("foundation:error", { bookId: id, error: message });
      const busy = /BookWriteLockError|BOOK_BUSY|is locked by an active/i.test(message);
      return c.json({ error: message }, busy ? 409 : 500);
    } finally {
      await releaseLock?.().catch(() => undefined);
      if (activeBookOperations.get(id) === opKey) activeBookOperations.delete(id);
    }
  });

  app.post("/api/v1/books/:id/chapters/:num/approve", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);

    try {
      const releaseLock = await state.acquireBookLock(id);
      try {
      const index = await state.loadChapterIndex(id);
      if (!index.some((ch) => ch.number === num)) {
        return c.json({ error: `Chapter ${num} not found` }, 404);
      }
      const updated = index.map((ch) =>
        ch.number === num ? { ...ch, status: "approved" as const } : ch,
      );
      await state.saveChapterIndex(id, updated);
      bookSummaryCache.invalidate(id);
      return c.json({ ok: true, chapterNumber: num, status: "approved" });
      } finally {
        await releaseLock();
      }
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // 批量通过章节：一次加锁、一次读写章节索引，避免 N 次请求与 N 轮刷新。
  app.post("/api/v1/books/:id/chapters/approve", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{ numbers?: unknown }>().catch(() => ({} as { numbers?: unknown }));
    const requested = Array.isArray(body.numbers)
      ? body.numbers.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0)
      : null;
    try {
      const releaseLock = await state.acquireBookLock(id);
      try {
        const index = await state.loadChapterIndex(id);
        const existing = new Map(index.map((ch) => [ch.number, ch]));
        const targets = requested ?? index.filter((ch) => ch.status === "ready-for-review").map((ch) => ch.number);
        const approved: number[] = [];
        const failed: Array<{ readonly number: number; readonly error: string }> = [];
        const targetSet = new Set<number>();
        for (const number of targets) {
          if (!existing.has(number)) {
            failed.push({ number, error: `Chapter ${number} not found` });
            continue;
          }
          targetSet.add(number);
          approved.push(number);
        }
        if (targetSet.size > 0) {
          const updated = index.map((ch) =>
            targetSet.has(ch.number) ? { ...ch, status: "approved" as const } : ch,
          );
          await state.saveChapterIndex(id, updated);
          bookSummaryCache.invalidate(id);
        }
        recordLog({
          level: "info",
          module: "chapter",
          source: "book",
          bookId: id,
          phase: "批量审核",
          message: `批量通过 ${approved.length} 章${failed.length > 0 ? `，${failed.length} 章失败` : ""}`,
        });
        return c.json({ ok: failed.length === 0, approved, failed });
      } finally {
        await releaseLock();
      }
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/chapters/:num/reject", async (c) => {
    const id = c.req.param("id");
    const num = parseInt(c.req.param("num"), 10);
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await state.acquireBookLock(id);
      const index = await state.loadChapterIndex(id);
      const target = index.find((ch) => ch.number === num);
      if (!target) {
        return c.json({ error: `Chapter ${num} not found` }, 404);
      }

      const rollbackTarget = num - 1;
      const discarded = await state.rollbackToChapter(id, rollbackTarget);
      bookSummaryCache.invalidate(id);
      broadcast("chapter:deleted", { bookId: id, chapterNumber: num, discarded, rolledBackTo: rollbackTarget });
      return c.json({
        ok: true,
        chapterNumber: num,
        status: "rejected",
        rolledBackTo: rollbackTarget,
        discarded,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const busy = /BookWriteLockError|BOOK_BUSY|is locked by an active/i.test(message);
      return c.json({ error: message }, busy ? 409 : 500);
    } finally {
      await releaseLock?.().catch(() => undefined);
    }
  });

  // --- SSE ---

  app.get("/api/v1/events", (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false;
      let resolveDone: (() => void) | null = null;
      const done = new Promise<void>((resolveWait) => {
        resolveDone = resolveWait;
      });
      const cleanup = () => {
        if (closed) return;
        closed = true;
        subscribers.delete(handler);
        clearInterval(keepAlive);
        resolveDone?.();
      };
      const sendSafe = async (payload: { event: string; data: string; id?: string }): Promise<void> => {
        if (closed) return;
        try {
          await stream.writeSSE(payload);
        } catch {
          cleanup();
        }
      };
      const handler: EventHandler = (event, data, seq?: number) => {
        if (closed) return;
        try {
          void sendSafe({
            event,
            data: JSON.stringify(data),
            ...(typeof seq === "number" ? { id: String(seq) } : {}),
          });
        } catch {
          cleanup();
        }
      };
      subscribers.add(handler);
      await sendSafe({ event: "ping", data: "" });
      const sessionId = c.req.query("sessionId");
      if (sessionId && !closed) {
        const task = await loadReconciledTaskSnapshot(sessionId).catch(() => null);
        if (task && !closed) await sendSafe({ event: "task:snapshot", data: JSON.stringify(task) });
      }

      // Keep alive
      const keepAlive = setInterval(() => {
        void sendSafe({ event: "ping", data: "" });
      }, 30000);
      keepAlive.unref?.();

      stream.onAbort(cleanup);

      // Block until aborted or write failure
      await done;
    });
  });

  // --- Model discovery ---

  app.get("/api/v1/services", async (c) => {
    const secrets = await loadSecrets(root);
    const endpoints = getAllEndpoints().filter((ep) => ep.id !== "custom");
    let configuredServices: ReturnType<typeof normalizeServiceConfig> = [];
    try {
      const config = await loadRawConfig(root);
      configuredServices = normalizeServiceConfig(
        (config.llm as Record<string, unknown> | undefined)?.services,
      );
    } catch { /* no config file */ }
    const configuredBankServices = new Set(
      configuredServices
        .filter((service) => service.service !== "custom")
        .map((service) => service.service),
    );

    // Fast: only check connection status from secrets, no external API calls.
    const services: Array<Record<string, unknown>> = endpoints.map((ep) => {
      const apiKeyOptional = isApiKeyOptionalForEndpoint({
        provider: resolveServiceProviderFamily(ep.id) ?? "openai",
        baseUrl: resolveServicePreset(ep.id)?.baseUrl ?? ep.baseUrl,
      });
      return {
        service: ep.id,
        label: ep.label,
        group: ep.group,
        apiKeyOptional,
        connected: Boolean(secrets.services[ep.id]?.apiKey)
          || (apiKeyOptional && configuredBankServices.has(ep.id)),
      };
    }).sort(compareServiceListItems);

    // Add custom services from inkos.json
    for (const svc of configuredServices) {
      if (svc.service === "custom") {
        const secretKey = `custom:${svc.name}`;
        const apiKeyOptional = isApiKeyOptionalForEndpoint({
          provider: "openai",
          baseUrl: svc.baseUrl,
        });
        services.push({
          service: secretKey,
          label: svc.name ?? "Custom",
          group: undefined,
          apiKeyOptional,
          connected: Boolean(secrets.services[secretKey]?.apiKey) || apiKeyOptional,
        });
      }
    }

    if (overrides.localAgent) {
      const agentStatus = await localAgentStatusSafe(overrides.localAgent);
      services.unshift({
        service: LOCAL_AGENT_SERVICE_ID,
        label: LOCAL_AGENT_LABEL,
        group: "local",
        apiKeyOptional: true,
        connected: isLocalAgentReady(agentStatus),
        localAgent: true,
        ...(agentStatus.preset ? { preset: agentStatus.preset } : {}),
        ...(agentStatus.label ? { agentLabel: agentStatus.label } : {}),
      });
    }

    return c.json({ services });
  });

  app.post("/api/v1/services/local-agent/test", async (c) => {
    if (!overrides.localAgent) {
      return c.json({ ok: false, error: "本机 Agent 仅在 Windows 桌面版可用。" }, 400);
    }
    const probe = await probeLocalAgent(overrides.localAgent);
    const status = await localAgentStatusSafe(overrides.localAgent);
    return c.json(localAgentServiceProbeResult(probe.ok, status, probe.error, probe.text), probe.ok ? 200 : 400);
  });

  app.get("/api/v1/services/local-agent/models", async (c) => {
    const status = await localAgentStatusSafe(overrides.localAgent);
    return c.json({ models: localAgentModelEntries(status) });
  });

  app.put("/api/v1/services/local-agent/secret", async (c) => c.json({ ok: true }));

  app.get("/api/v1/services/local-agent/secret", async (c) => c.json({ apiKey: "" }));

  app.get("/api/v1/services/config", async (c) => {
    const config = await loadRawConfig(root);
    const llm = (config.llm as Record<string, unknown> | undefined) ?? {};
    const services = normalizeServiceConfig(llm.services);
    const envConfig = await readEnvConfigStatus(root);
    return c.json({
      services,
      service: typeof llm.service === "string" ? llm.service : null,
      defaultModel: llm.defaultModel ?? null,
      configSource: "studio" satisfies LLMConfigSource,
      storedConfigSource: normalizeConfigSource(llm.configSource),
      envConfig,
    });
  });

  app.post("/api/v1/services/config/import-env", async (c) => {
    const env = await readEffectiveEnvConfigValues(root);
    if (!env || !env.values.apiKey) {
      return c.json({
        error: pick(
          await currentProjectLanguage(),
          "未检测到可导入的 LLM 环境变量配置，或缺少 INKOS_LLM_API_KEY。",
          "No importable LLM environment variable configuration was detected, or INKOS_LLM_API_KEY is missing.",
        ),
      }, 400);
    }

    const config = await loadRawConfig(root);
    config.llm = config.llm ?? {};
    const llm = config.llm as Record<string, unknown>;
    const existingServices = normalizeServiceConfig(llm.services);
    const explicitService = env.values.service?.trim();
    const guessedService = env.values.baseUrl ? guessServiceFromBaseUrl(env.values.baseUrl) : null;
    const service = explicitService || guessedService || "custom";

    const entry: ServiceConfigEntry = service === "custom"
      ? {
          service: "custom",
          name: "Env LLM",
          ...(env.values.baseUrl ? { baseUrl: env.values.baseUrl } : {}),
        }
      : { service };
    const serviceKey = serviceConfigKey(entry);

    llm.services = mergeServiceConfig(existingServices, [entry]);
    llm.service = serviceKey;
    llm.configSource = "studio";
    if (env.values.model) llm.defaultModel = env.values.model;
    syncTopLevelLlmMirror(llm);

    const secrets = await loadSecrets(root);
    secrets.services[serviceKey] = { apiKey: env.values.apiKey };
    await saveSecrets(root, secrets);
    await saveRawConfig(root, config);

    return c.json({
      ok: true,
      source: env.source,
      service: serviceKey,
      defaultModel: env.values.model ?? null,
    });
  });

  app.put("/api/v1/services/config", async (c) => {
    const body = await c.req.json<{ services?: unknown; defaultModel?: string; configSource?: LLMConfigSource; service?: string }>();
    const config = await loadRawConfig(root);
    config.llm = config.llm ?? {};
    const llm = config.llm as Record<string, unknown>;
    if (body.services !== undefined) {
      const existingServices = normalizeServiceConfig(llm.services);
      const incomingServices = normalizeServiceConfig(body.services);
      llm.services = mergeServiceConfig(existingServices, incomingServices);
    }
    if (body.defaultModel !== undefined) {
      llm.defaultModel = body.defaultModel;
    }
    if (body.configSource === "env") {
      return c.json({
        error: pick(
          await currentProjectLanguage(),
          "砚舟工作台运行时不支持切换到 env；env 只在 CLI/daemon/部署运行时作为覆盖层使用。",
          "The Yanzhou workbench runtime does not support switching to env; env only acts as an override layer in the CLI/daemon/deployment runtimes.",
        ),
      }, 400);
    }
    if (body.configSource !== undefined) {
      llm.configSource = normalizeConfigSource(body.configSource);
    }
    if (body.service !== undefined) {
      llm.service = body.service;
    }
    syncTopLevelLlmMirror(llm);
    await saveRawConfig(root, config);
    return c.json({ ok: true });
  });

  app.get("/api/v1/cover/config", async (c) => {
    const config = await loadRawConfig(root);
    const llm = (config.llm as Record<string, unknown> | undefined) ?? {};
    const cover = normalizeCoverConfig(llm.cover);
    const secrets = await loadSecrets(root);
    const keyFor = (service: string): boolean =>
      Boolean(secrets.services[coverSecretKey(service)]?.apiKey || secrets.services[service]?.apiKey);
    // "Configured" = a cover service is selected AND has a key, OR a cover
    // endpoint is provided via env (the CLI/power-user path). This is the gate
    // for the Play auto-illustration toggles.
    const envConfigured = Boolean(
      (process.env.INKOS_COVER_BASE_URL || process.env.INKOS_COVER_ENDPOINT)
      && (process.env.INKOS_COVER_API_KEY || keyFor("kkaiapi")),
    );
    const configured = Boolean(cover?.service && keyFor(cover.service)) || envConfigured;
    return c.json({
      service: cover?.service ?? null,
      model: cover?.model ?? null,
      baseUrl: cover?.baseUrl ?? null,
      configured,
      providers: COVER_PROVIDER_PRESETS.map((provider) => ({
        service: provider.service,
        label: provider.label,
        baseUrl: provider.baseUrl,
        defaultModel: provider.defaultModel,
        models: provider.models,
        connected: keyFor(provider.service),
      })),
    });
  });

  app.put("/api/v1/cover/config", async (c) => {
    const body = await c.req.json<{ service?: string; model?: string; baseUrl?: string }>();
    const preset = resolveCoverProviderPreset(body.service);
    if (!preset) {
      return c.json({ error: "Unsupported cover service" }, 400);
    }
    const model = typeof body.model === "string" && preset.models.includes(body.model)
      ? body.model
      : preset.defaultModel;
    const requestedBaseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
    const baseUrl = normalizeCoverBaseUrl(requestedBaseUrl);
    if (requestedBaseUrl && !baseUrl) {
      return c.json({
        error: pick(
          await currentProjectLanguage(),
          "封面 Base URL 必须是有效的 HTTP(S) 地址，且不能包含账号、查询参数或锚点。",
          "Cover Base URL must be a valid HTTP(S) URL without credentials, query parameters, or fragments.",
        ),
      }, 400);
    }

    const config = await loadRawConfig(root);
    config.llm = config.llm ?? {};
    const llm = config.llm as Record<string, unknown>;
    llm.cover = {
      service: preset.service,
      model,
      ...(baseUrl ? { baseUrl } : {}),
    };
    await saveRawConfig(root, config);
    return c.json({ ok: true, service: preset.service, model, baseUrl: baseUrl ?? null });
  });

  app.get("/api/v1/cover/secret/:service", async (c) => {
    const service = c.req.param("service");
    if (!resolveCoverProviderPreset(service)) {
      return c.json({ error: "Unsupported cover service" }, 400);
    }
    const secrets = await loadSecrets(root);
    return c.json({ apiKey: secrets.services[coverSecretKey(service)]?.apiKey ?? "" });
  });

  app.put("/api/v1/cover/secret/:service", async (c) => {
    const service = c.req.param("service");
    if (!resolveCoverProviderPreset(service)) {
      return c.json({ error: "Unsupported cover service" }, 400);
    }
    const body = await c.req.json<{ apiKey?: string }>();
    const trimmedKey = body.apiKey?.trim() ?? "";
    if (trimmedKey && !isHeaderSafeApiKey(trimmedKey)) {
      return c.json({
        error: pick(
          await currentProjectLanguage(),
          "API Key 包含不能放入 HTTP Authorization header 的字符，请只粘贴原始密钥。",
          "API Key contains characters that cannot go into an HTTP Authorization header. Paste only the raw key.",
        ),
      }, 400);
    }

    const secrets = await loadSecrets(root);
    const key = coverSecretKey(service);
    if (trimmedKey) {
      secrets.services[key] = { apiKey: trimmedKey };
    } else {
      delete secrets.services[key];
    }
    await saveSecrets(root, secrets);
    return c.json({ ok: true, service });
  });

  app.delete("/api/v1/services/:service", async (c) => {
    const service = c.req.param("service");
    const config = await loadRawConfig(root);
    const llm = (config.llm as Record<string, unknown> | undefined) ?? {};
    const existingServices = normalizeServiceConfig(llm.services);
    const nextServices = existingServices.filter((entry) => serviceConfigKey(entry) !== service);

    if (!config.llm) config.llm = {};
    const nextLlm = config.llm as Record<string, unknown>;
    nextLlm.services = nextServices;
    if (nextLlm.service === service) {
      delete nextLlm.service;
      delete nextLlm.defaultModel;
    }
    await saveRawConfig(root, config);

    const secrets = await loadSecrets(root);
    delete secrets.services[service];
    await saveSecrets(root, secrets);
    modelListCache.clear();
    return c.json({ ok: true, service });
  });

  app.post("/api/v1/services/:service/test", async (c) => {
    const service = c.req.param("service");
    if (isLocalAgentServiceId(service)) {
      const probe = await probeLocalAgent(overrides.localAgent);
      const status = await localAgentStatusSafe(overrides.localAgent);
      return c.json(localAgentServiceProbeResult(probe.ok, status, probe.error, probe.text), probe.ok ? 200 : 400);
    }
    const { apiKey, baseUrl, apiFormat, stream } = await c.req.json<{
      apiKey: string;
      baseUrl?: string;
      apiFormat?: "chat" | "responses";
      stream?: boolean;
    }>();

    const language = await currentProjectLanguage();
    const resolvedBaseUrl = await resolveConfiguredServiceBaseUrl(root, service, baseUrl);
    if (!resolvedBaseUrl) {
      return c.json({
        ok: false,
        error: pick(language, `未知服务商: ${service}`, `Unknown service: ${service}`),
      }, 400);
    }

    const baseService = isCustomServiceId(service) ? "custom" : service;
    const apiKeyOptional = isApiKeyOptionalForEndpoint({
      provider: resolveServiceProviderFamily(baseService) ?? "openai",
      baseUrl: resolvedBaseUrl,
    });
    if (!apiKey?.trim() && !apiKeyOptional) {
      return c.json({
        ok: false,
        error: pick(language, "API Key 不能为空", "API Key must not be empty"),
      }, 400);
    }

    const rawConfig = await loadRawConfig(root).catch(() => ({} as Record<string, unknown>));
    const llm = (rawConfig.llm as Record<string, unknown> | undefined) ?? {};
    const probe = await probeServiceCapabilities({
      root,
      service,
      apiKey: apiKey?.trim() ?? "",
      baseUrl: resolvedBaseUrl,
      preferredApiFormat: apiFormat,
      preferredStream: stream,
      proxyUrl: typeof llm.proxyUrl === "string" ? llm.proxyUrl : undefined,
      language,
    });

    // B12: 升级响应 shape 为 { probe, chat, ... }，同时保留老字段供 UI 过渡期兼容
    const connectionFailed = pick(language, "连接失败", "Connection failed");
    const probeStatus = {
      ok: probe.ok,
      models: probe.models?.length ?? 0,
      ...(probe.ok ? {} : { error: probe.error ?? connectionFailed }),
    };

    if (!probe.ok) {
      return c.json({
        ok: false,
        error: probe.error ?? connectionFailed,
        probe: probeStatus,
        chat: null,
      }, 400);
    }

    return c.json({
      ok: true,
      modelCount: probe.models.length,
      models: probe.models,
      selectedModel: probe.selectedModel,
      detected: {
        apiFormat: probe.apiFormat,
        stream: probe.stream,
        baseUrl: probe.baseUrl,
        modelsSource: probe.modelsSource,
      },
      // B12 新字段：两步验证状态
      probe: probeStatus,
      chat: null,  // probeServiceCapabilities 本身只做 probe，chat hello 在 Studio 的 follow-up 调用里单独触发
    });
  });

  app.put("/api/v1/services/:service/secret", async (c) => {
    const service = c.req.param("service");
    const { apiKey } = await c.req.json<{ apiKey: string }>();
    const secrets = await loadSecrets(root);
    const trimmedKey = apiKey?.trim() ?? "";
    if (trimmedKey) {
      if (!isHeaderSafeApiKey(trimmedKey)) {
        return c.json({
          ok: false,
          error: pick(
            await currentProjectLanguage(),
            "API Key 只能包含可放进 HTTP Authorization header 的非空白 ASCII 字符；请不要粘贴连接失败提示或诊断文本。",
            "API Key may only contain non-whitespace ASCII characters that fit in an HTTP Authorization header; do not paste connection failure hints or diagnostic text.",
          ),
        }, 400);
      }
      secrets.services[service] = { apiKey: trimmedKey };
    } else {
      delete secrets.services[service];
    }
    await saveSecrets(root, secrets);
    return c.json({ ok: true });
  });

  app.get("/api/v1/services/:service/secret", async (c) => {
    const service = c.req.param("service");
    const secrets = await loadSecrets(root);
    return c.json({
      apiKey: secrets.services[service]?.apiKey ?? "",
    });
  });

  app.get("/api/v1/services/models", async (c) => {
    const secrets = await loadSecrets(root);
    const config = await loadRawConfig(root).catch(() => ({} as Record<string, unknown>));
    const configuredServices = normalizeServiceConfig(
      (config.llm as Record<string, unknown> | undefined)?.services,
    );
    const configuredById = new Map(configuredServices.map((entry) => [serviceConfigKey(entry), entry]));
    const endpoints = getAllEndpoints()
      .filter((ep) => {
        if (ep.id === "custom") return false;
        const configured = configuredById.has(ep.id);
        const optional = isApiKeyOptionalForEndpoint({
          provider: resolveServiceProviderFamily(ep.id) ?? "openai",
          baseUrl: resolveServicePreset(ep.id)?.baseUrl ?? ep.baseUrl,
        });
        return Boolean(secrets.services[ep.id]?.apiKey) || (optional && configured);
      });

    const groups = endpoints.map((ep) => {
      const staticModels = ep.models
        .filter((m) => m.enabled !== false)
        .filter((m) => isTextChatModelId(m.id));
      const configuredModels = configuredById.get(ep.id)?.models ?? [];
      const models = mergeServiceModelIds(staticModels.map((model) => model.id), configuredModels)
        .map((id) => {
          const known = staticModels.find((model) => model.id.toLowerCase() === id.toLowerCase());
          return {
            id,
            name: id,
            ...(typeof known?.maxOutput === "number" ? { maxOutput: known.maxOutput } : {}),
            ...(known && known.contextWindowTokens > 0 ? { contextWindow: known.contextWindowTokens } : {}),
          };
        });
      return { service: ep.id, label: ep.label, models };
    });

    if (overrides.localAgent) {
      const agentStatus = await localAgentStatusSafe(overrides.localAgent);
      if (isLocalAgentReady(agentStatus)) {
        const probed = (!agentStatus.models?.length && (agentStatus.mode === "app-server" || agentStatus.mode === "acp"))
          ? await probeLocalAgentCapabilitiesOnce(agentStatus, "", false)
          : null;
        const extraModels = Array.isArray(probed?.models)
          ? (probed.models as ReadonlyArray<LocalAgentModelInfo | string>)
          : undefined;
        groups.unshift({
          service: LOCAL_AGENT_SERVICE_ID,
          label: agentStatus.label ? `${LOCAL_AGENT_LABEL} · ${agentStatus.label}` : LOCAL_AGENT_LABEL,
          models: localAgentModelEntries(agentStatus, extraModels),
        });
      }
    }

    return c.json({ groups });
  });

  app.get("/api/v1/services/models/custom", async (c) => {
    const secrets = await loadSecrets(root);
    let config: Record<string, unknown> = {};
    try {
      config = await loadRawConfig(root);
    } catch {
      // no config file
    }

    const customs = normalizeServiceConfig((config.llm as Record<string, unknown> | undefined)?.services)
      .filter((s) => s.service === "custom")
      .map((s) => ({
        id: `custom:${s.name ?? "Custom"}`,
        baseUrl: s.baseUrl ?? "",
        label: s.name ?? "Custom",
      }))
      .filter((s) => s.baseUrl && Boolean(secrets.services[s.id]?.apiKey));

    const groups = await Promise.all(customs.map(async (s) => ({
      service: s.id,
      label: s.label,
      models: filterTextChatModels(
        await probeModelsFromUpstream(s.baseUrl, secrets.services[s.id].apiKey, 10_000),
      ),
    })));

    return c.json({ groups });
  });

  app.get("/api/v1/services/:service/models", async (c) => {
    const service = c.req.param("service");
    if (isLocalAgentServiceId(service)) {
      const status = await localAgentStatusSafe(overrides.localAgent);
      return c.json({ models: localAgentModelEntries(status) });
    }
    const refresh = c.req.query("refresh") === "1";
    const secrets = await loadSecrets(root);
    // 安全要求：不再接受 URL 查询参数中的 apiKey，避免密钥进入访问日志或浏览器历史。
    const apiKey = secrets.services[service]?.apiKey || "";
    const configuredEntry = await resolveConfiguredServiceEntry(root, service);
    const configuredModels = configuredEntry?.models ?? [];

    const resolvedBaseUrl = await resolveConfiguredServiceBaseUrl(root, service);
    const baseService = isCustomServiceId(service) ? "custom" : service;
    const apiKeyOptional = isApiKeyOptionalForEndpoint({
      provider: resolveServiceProviderFamily(baseService) ?? "openai",
      baseUrl: resolvedBaseUrl,
    });

    // No key = no models, except local/self-hosted endpoints such as Ollama.
    if (!apiKey && !apiKeyOptional) {
      return c.json({ models: configuredModels.map((id) => ({ id, name: id })) });
    }

    // Cache by service + resolved baseUrl + apiKey fingerprint; valid for 10 min unless ?refresh=1
    const cacheKey = `${service}::${resolvedBaseUrl ?? ""}::${apiKey.slice(-8)}`;
    if (!refresh) {
      const cached = modelListCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
        const models = mergeServiceModelIds(cached.models.map((model) => model.id), configuredModels)
          .map((id) => cached.models.find((model) => model.id.toLowerCase() === id.toLowerCase()) ?? { id, name: id });
        return c.json({ models });
      }
    }

    // B13: 走 listModelsForService 走 live probe + bank 交叉，返回带元数据的 models
    const enriched = await listModelsForService(
      isCustomServiceId(service) ? "custom" : service,
      apiKey,
      isCustomServiceId(service) ? resolvedBaseUrl ?? undefined : undefined,
    );
    const liveModels = filterTextChatModels(enriched).map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.maxOutput !== undefined ? { maxOutput: m.maxOutput } : {}),
      ...(m.contextWindow > 0 ? { contextWindow: m.contextWindow } : {}),
    }));
    const models = mergeServiceModelIds(liveModels.map((model) => model.id), configuredModels)
      .map((id) => liveModels.find((model) => model.id.toLowerCase() === id.toLowerCase()) ?? { id, name: id });
    modelListCache.set(cacheKey, { models, at: Date.now() });
    return c.json({ models });
  });

  // --- Project info ---

  app.get("/api/v1/project", async (c) => {
    let currentConfig: ProjectConfig;
    let raw: Record<string, unknown>;
    try {
      currentConfig = await loadCurrentProjectConfig({ requireApiKey: false });
      // Check if language was explicitly set in inkos.json (not just the schema default)
      raw = JSON.parse(await readFile(join(root, "inkos.json"), "utf-8")) as Record<string, unknown>;
    } catch (error) {
      throw new ApiError(
        500,
        "PROJECT_CONFIG_INVALID",
        `Failed to load inkos.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const languageExplicit = "language" in raw && raw.language !== "";

    return c.json({
      name: currentConfig.name,
      language: currentConfig.language,
      languageExplicit,
      model: currentConfig.llm.model,
      provider: currentConfig.llm.provider,
      baseUrl: currentConfig.llm.baseUrl,
      stream: currentConfig.llm.stream,
      temperature: currentConfig.llm.temperature,
    });
  });

  app.get("/api/v1/skills", async (c) => {
    const result = await loadStudioSkills(root);
    return c.json(result);
  });

  app.get("/api/v1/prompt-packs", async (c) => {
    const prompts = await Promise.all(
      listBuiltinPrompts().map((prompt) => toStudioPromptPackPrompt(root, prompt)),
    );
    return c.json({
      packs: listBuiltinPromptPacks(),
      prompts,
    });
  });

  app.put("/api/v1/prompt-packs/:promptId", async (c) => {
    const promptId = normalizeStudioPromptId(c.req.param("promptId"));
    const payload = await c.req.json().catch(() => {
      throw new ApiError(400, "INVALID_PROMPT_PACK_PAYLOAD", "Prompt pack payload must be JSON");
    });
    const content = payload && typeof payload === "object" && "content" in payload
      ? (payload as { readonly content?: unknown }).content
      : undefined;
    if (typeof content !== "string") {
      throw new ApiError(400, "INVALID_PROMPT_PACK_PAYLOAD", "content must be a string");
    }

    const file = promptOverridePath(root, promptId);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, "utf-8");
    const prompt = listBuiltinPrompts().find((item) => item.id === promptId);
    return c.json({ prompt: await toStudioPromptPackPrompt(root, prompt!) });
  });

  app.delete("/api/v1/prompt-packs/:promptId", async (c) => {
    const promptId = normalizeStudioPromptId(c.req.param("promptId"));
    const file = promptOverridePath(root, promptId);
    await rm(file, { force: true });
    const prompt = listBuiltinPrompts().find((item) => item.id === promptId);
    return c.json({ prompt: await toStudioPromptPackPrompt(root, prompt!) });
  });

  app.post("/api/v1/skills/import", async (c) => {
    const payload = await c.req.json().catch(() => {
      throw new ApiError(400, "INVALID_SKILL_IMPORT", "Skill import payload must be JSON");
    });
    const skill = await importStudioSkillFolder(root, payload);
    return c.json({ skill: toStudioSkill(skill, root, new Set([skill.id])) });
  });

  app.delete("/api/v1/skills/:skillId", async (c) => {
    const id = normalizeStudioSkillId(c.req.param("skillId"), "skillId");
    try {
      await access(projectSkillPath(root, id));
    } catch {
      throw new ApiError(404, "SKILL_NOT_FOUND", `Project skill not found: ${id}`);
    }
    await rm(projectSkillDir(root, id), { recursive: true, force: true });
    return c.json({ ok: true });
  });

  app.get("/api/v1/project/files/:file{.+}", async (c) => {
    const file = resolveProjectImageFile(root, c.req.param("file"));

    try {
      const content = await readFile(file.resolved);
      return new Response(content, {
        headers: {
          "Content-Type": file.contentType,
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return c.notFound();
    }
  });

  app.get("/api/v1/project/artifacts/:file{.+}", async (c) => {
    const file = resolveProjectTextArtifactFile(root, c.req.param("file"));

    try {
      const content = await readFile(file.resolved, "utf-8");
      return c.json({
        path: file.relPath,
        content,
        contentType: file.contentType,
        size: Buffer.byteLength(content, "utf-8"),
      });
    } catch {
      return c.notFound();
    }
  });

  app.put("/api/v1/project/artifacts/:file{.+}", async (c) => {
    const file = resolveProjectTextArtifactFile(root, c.req.param("file"));
    const body = await c.req.json<unknown>().catch(() => null);
    const content = body && typeof body === "object" && "content" in body
      ? (body as { readonly content?: unknown }).content
      : undefined;
    if (typeof content !== "string") {
      throw new ApiError(400, "INVALID_PROJECT_ARTIFACT_BODY", "content must be a string");
    }

    await mkdir(dirname(file.resolved), { recursive: true });
    await writeFile(file.resolved, content, "utf-8");
    return c.json({
      ok: true,
      path: file.relPath,
      contentType: file.contentType,
      size: Buffer.byteLength(content, "utf-8"),
    });
  });

  // --- Config editing ---

  app.put("/api/v1/project", async (c) => {
    const updates = await c.req.json<Record<string, unknown>>();
    const configPath = join(root, "inkos.json");
    try {
      const raw = await readFile(configPath, "utf-8");
      const existing = JSON.parse(raw);
      // Merge LLM settings
      if (updates.temperature !== undefined) {
        existing.llm.temperature = updates.temperature;
      }
      if (updates.stream !== undefined) {
        existing.llm.stream = updates.stream;
      }
      if (updates.language === "zh" || updates.language === "en") {
        existing.language = updates.language;
      }
      const { writeFile: writeFileFs } = await import("node:fs/promises");
      await writeFileFs(configPath, JSON.stringify(existing, null, 2), "utf-8");
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  app.get("/api/v1/project/detection", async (c) => {
    const raw = JSON.parse(await readFile(join(root, "inkos.json"), "utf-8"));
    return c.json({ detection: raw.detection ?? null });
  });

  app.put("/api/v1/project/detection", async (c) => {
    const { detection } = await c.req.json<{ detection?: unknown }>();
    const configPath = join(root, "inkos.json");
    const raw = JSON.parse(await readFile(configPath, "utf-8"));
    if (detection === null) {
      delete raw.detection;
    } else {
      const parsed = DetectionConfigSchema.safeParse(detection);
      if (!parsed.success) {
        return c.json({ error: parsed.error.issues.map((issue) => issue.message).join("; ") }, 400);
      }
      raw.detection = parsed.data;
    }
    const { writeFile: writeFileFs } = await import("node:fs/promises");
    await writeFileFs(configPath, JSON.stringify(raw, null, 2), "utf-8");
    return c.json({ ok: true, detection: raw.detection ?? null });
  });

  // --- Truth files browser ---

  app.get("/api/v1/books/:id/truth", async (c) => {
    const id = c.req.param("id");
    const bookDir = state.bookDir(id);
    const storyDir = join(bookDir, "story");

    async function listDir(subdir: string): Promise<string[]> {
      try {
        const entries = await readdir(join(storyDir, subdir));
        return entries.filter((f) => f.endsWith(".md") || f.endsWith(".json") || f.endsWith(".yaml"));
      } catch {
        return [];
      }
    }

    // Hotfix: only tag shim files as legacy when the book has the new layout.
    const { isNewLayoutBook } = await import("@actalk/inkos-core");
    const newLayout = await isNewLayoutBook(bookDir);

    async function describe(relPath: string): Promise<{ readonly name: string; readonly size: number; readonly preview: string; readonly legacy?: true; readonly readonly?: true; readonly readonlyReason?: string } | null> {
      try {
        const content = await readFile(join(storyDir, relPath), "utf-8");
        const isShim = LEGACY_SHIM_FILES.has(relPath) && newLayout;
        const isRuntimeDiagnostic = RUNTIME_DIAGNOSTIC_FILE_RE.test(relPath);
        const entry: { readonly name: string; readonly size: number; readonly preview: string; readonly legacy?: true; readonly readonly?: true; readonly readonlyReason?: string } =
          isShim
            ? { name: relPath, size: content.length, preview: content.slice(0, 200), legacy: true }
            : isRuntimeDiagnostic
              ? { name: relPath, size: content.length, preview: content.slice(0, 200), readonly: true, readonlyReason: "runtime-diagnostic" }
              : { name: relPath, size: content.length, preview: content.slice(0, 200) };
        return entry;
      } catch {
        return null;
      }
    }

    try {
      // Flat story/ files (legacy + runtime logs)
      const flatFiles = (await listDir(".")).filter((f) => !f.startsWith("outline") && !f.startsWith("roles"));
      // Phase 5 outline/ files
      const outlineFiles = (await listDir("outline")).map((f) => `outline/${f}`);
      // Phase 5 roles/主要角色 + roles/次要角色, plus Phase hotfix 3
      // English-locale equivalents so en-language books are visible.
      const majorRolesZh = (await listDir("roles/主要角色")).map((f) => `roles/主要角色/${f}`);
      const minorRolesZh = (await listDir("roles/次要角色")).map((f) => `roles/次要角色/${f}`);
      const majorRolesEn = (await listDir("roles/major")).map((f) => `roles/major/${f}`);
      const minorRolesEn = (await listDir("roles/minor")).map((f) => `roles/minor/${f}`);
      const runtimeFiles = (await listDir("runtime"))
        .map((f) => `runtime/${f}`)
        .filter((f) => RUNTIME_DIAGNOSTIC_FILE_RE.test(f));

      const all = [
        ...flatFiles,
        ...outlineFiles,
        ...majorRolesZh,
        ...minorRolesZh,
        ...majorRolesEn,
        ...minorRolesEn,
        ...runtimeFiles,
      ];
      const described = await Promise.all(all.map(describe));
      const result = described.filter((x): x is NonNullable<typeof x> => x !== null);
      return c.json({ files: result });
    } catch {
      return c.json({ files: [] });
    }
  });

  // --- Daemon control ---

  let schedulerInstance: Scheduler | null = null;

  app.get("/api/v1/daemon", (c) => {
    return c.json({
      running: schedulerInstance?.isRunning ?? false,
    });
  });

  app.post("/api/v1/daemon/start", async (c) => {
    if (schedulerInstance?.isRunning) {
      return c.json({ error: "Daemon already running" }, 400);
    }
    try {
      const currentConfig = await loadCurrentProjectConfig();
      const scheduler = new Scheduler({
        ...(await buildPipelineConfig()),
        radarCron: currentConfig.daemon.schedule.radarCron,
        writeCron: currentConfig.daemon.schedule.writeCron,
        maxConcurrentBooks: currentConfig.daemon.maxConcurrentBooks,
        chaptersPerCycle: currentConfig.daemon.chaptersPerCycle,
        retryDelayMs: currentConfig.daemon.retryDelayMs,
        cooldownAfterChapterMs: currentConfig.daemon.cooldownAfterChapterMs,
        maxChaptersPerDay: currentConfig.daemon.maxChaptersPerDay,
        onChapterComplete: (bookId, chapter, status) => {
          broadcast("daemon:chapter", { bookId, chapter, status });
        },
        onError: (bookId, error) => {
          broadcast("daemon:error", { bookId, error: error.message });
        },
      });
      schedulerInstance = scheduler;
      broadcast("daemon:started", {});
      void scheduler.start().catch((e) => {
        const error = e instanceof Error ? e : new Error(String(e));
        if (schedulerInstance === scheduler) {
          scheduler.stop();
          schedulerInstance = null;
          broadcast("daemon:stopped", {});
        }
        broadcast("daemon:error", { bookId: "scheduler", error: error.message });
      });
      return c.json({ ok: true, running: true });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/daemon/stop", (c) => {
    if (!schedulerInstance?.isRunning) {
      return c.json({ error: "Daemon not running" }, 400);
    }
    schedulerInstance.stop();
    schedulerInstance = null;
    broadcast("daemon:stopped", {});
    return c.json({ ok: true, running: false });
  });

  // --- Logs ---

  app.get("/api/v1/logs", async (c) => {
    try {
      await logStoreReady;
      const query = parseLogQuery(new URL(c.req.url).searchParams);
      const result = logStore.query(query);
      return c.json({
        entries: result.entries,
        total: result.total,
        nextSeq: result.nextSeq,
        truncated: result.truncated,
        persisted: result.persisted,
        instanceId: result.instanceId,
        stats: {
          ring: logStore.stats().entries,
          writeErrors: logStore.stats().writeErrors,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 读取失败必须显式返回错误，不能用空列表掩盖。
      return c.json({ error: { code: "LOG_READ_FAILED", message: `读取日志失败：${message}` } }, 500);
    }
  });

  app.delete("/api/v1/logs", async (c) => {
    try {
      await logStoreReady.catch(() => undefined);
      await logStore.clear();
      return c.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: { code: "LOG_CLEAR_FAILED", message: `清空日志失败：${message}` } }, 500);
    }
  });

  // --- Agent chat ---

  app.get("/api/v1/interaction/session", async (c) => {
    const session = await loadProjectSession(root);
    const activeBookId = await resolveSessionActiveBook(root, session);
    return c.json({
      session: activeBookId && session.activeBookId !== activeBookId
        ? { ...session, activeBookId }
        : session,
      activeBookId,
    });
  });

  // Play worlds are created and advanced by the play_start / play_step agent
  // tools (worldId === sessionId). The HUD only needs to read a run's state,
  // so just the run-detail endpoint remains; the old save-slot list/create
  // endpoints were only used by the removed standalone play page.
  app.get("/api/v1/play/runs/:worldId/:runId", async (c) => {
    const worldId = normalizeApiBookId(c.req.param("worldId"), "worldId") ?? "default-world";
    const runId = normalizeApiBookId(c.req.param("runId"), "runId") ?? "default-run";
    const store = new PlayStore(root);
    const db = createPlayDB(store.runDir(worldId, runId));
    const [transcript, currentState, world] = await Promise.all([
      store.readTranscript(worldId, runId),
      store.loadCurrentState(worldId, runId).catch(() => null),
      store.loadWorld(worldId).catch(() => null),
    ]);
    const graph = db.snapshot();
    db.close?.();

    // Merge generated illustrations (decoupled sidecar) onto entities so the
    // HUD can render portraits/stills without touching the event-sourced graph.
    const runDir = store.runDir(worldId, runId);
    const [manifest, imageSettings] = await Promise.all([
      readPlayImageManifest(runDir),
      readPlayImageSettings(runDir),
    ]);
    const imageUrlFor = (file?: string): string | undefined =>
      file ? `/api/v1/play/runs/${encodeURIComponent(worldId)}/${encodeURIComponent(runId)}/images/${encodeURIComponent(file)}` : undefined;
    const sceneImageUrls = Object.fromEntries(
      Object.entries(manifest)
        .filter(([key, entry]) => key.startsWith("scene-turn-") && entry.status === "ready" && entry.file)
        .map(([key, entry]) => [key, imageUrlFor(entry.file)]),
    );
    const entitiesWithImages = (graph.entities ?? []).map((entity: { id: string }) => {
      const entry = manifest[entity.id];
      return entry?.status === "ready" && entry.file
        ? { ...entity, imageUrl: imageUrlFor(entry.file) }
        : entity;
    });

    // Illustration of the current moment, if one was generated for this turn.
    const sceneTurn = (currentState as { turn?: number } | null)?.turn ?? 0;
    const sceneEntry = manifest[`scene-turn-${sceneTurn}`];
    const sceneImageUrl = sceneEntry?.status === "ready" ? imageUrlFor(sceneEntry.file) : undefined;

    return c.json({
      worldId,
      runId,
      title: world?.title ?? null,
      transcript,
      currentState,
      graph: { ...graph, entities: entitiesWithImages },
      imageSettings,
      sceneImageUrls,
      ...(sceneImageUrl ? { sceneImageUrl } : {}),
    });
  });

  // --- Interactive-world illustration (Play auto-config images) ---

  app.put("/api/v1/play/runs/:worldId/:runId/image-settings", async (c) => {
    const worldId = normalizeApiBookId(c.req.param("worldId"), "worldId") ?? "default-world";
    const runId = normalizeApiBookId(c.req.param("runId"), "runId") ?? "default-run";
    const body = await c.req.json<Partial<PlayImageSettings>>().catch(() => ({} as Partial<PlayImageSettings>));
    const settings: PlayImageSettings = {
      actors: Boolean(body.actors),
      moments: Boolean(body.moments),
      inventory: Boolean(body.inventory),
    };
    const runDir = new PlayStore(root).runDir(worldId, runId);
    await writePlayImageSettings(runDir, settings);
    return c.json({ ok: true, imageSettings: settings });
  });

  app.post("/api/v1/play/runs/:worldId/:runId/generate-image", async (c) => {
    const worldId = normalizeApiBookId(c.req.param("worldId"), "worldId") ?? "default-world";
    const runId = normalizeApiBookId(c.req.param("runId"), "runId") ?? "default-run";
    type GenerateImageBody = {
      target: "entity" | "scene";
      entityId?: string;
      sceneText?: string;
      sceneKey?: string;
    };
    const body = await c.req.json<GenerateImageBody>().catch(() => ({ target: "entity" } as GenerateImageBody));

    const store = new PlayStore(root);
    const runDir = store.runDir(worldId, runId);
    const [world, currentState] = await Promise.all([
      store.loadWorld(worldId).catch(() => null),
      store.loadCurrentState(worldId, runId).catch(() => null),
    ]);
    const worldContext = world
      ? {
        premise: world.premise,
        worldContract: world.worldContract,
        visualContract: world.visualContract,
      }
      : undefined;

    let key: string;
    let prompt: string;
    if (body.target === "scene") {
      // The current moment defaults to the rendered scene projection so the UI
      // can offer a one-tap "illustrate this moment" without re-sending prose.
      const sceneText = (
        (body.sceneText ?? "").trim()
        || (await store.readProjection(worldId, runId, "projections/scene.md").catch(() => "")).trim()
      );
      if (!sceneText) return c.json({ error: "no current scene to illustrate" }, 400);
      key = body.sceneKey?.trim() || `scene-turn-${(currentState as { turn?: number } | null)?.turn ?? 0}`;
      prompt = buildPlaySceneImagePrompt(sceneText, worldContext);
    } else {
      const entityId = body.entityId?.trim();
      if (!entityId) return c.json({ error: "entityId is required for an entity image" }, 400);
      const db = createPlayDB(runDir);
      const graph = db.snapshot();
      db.close?.();
      const entity = (graph.entities ?? []).find((e: { id: string }) => e.id === entityId) as
        | { id: string; type: string; label: string; summary?: string }
        | undefined;
      if (!entity) return c.json({ error: `entity not found: ${entityId}` }, 404);
      key = entity.id;
      prompt = buildPlayEntityImagePrompt(entity, worldContext);
    }

    try {
      const entry = await generatePlayImage({ root, runDir, key, prompt });
      const url = entry.status === "ready" && entry.file
        ? `/api/v1/play/runs/${encodeURIComponent(worldId)}/${encodeURIComponent(runId)}/images/${encodeURIComponent(entry.file)}`
        : undefined;
      return c.json({ key, ok: entry.status === "ready", ...entry, ...(url ? { url } : {}) });
    } catch (e) {
      // Resolution failure = cover API not configured.
      return c.json({ error: e instanceof Error ? e.message : String(e), needsCoverConfig: true }, 400);
    }
  });

  app.get("/api/v1/play/runs/:worldId/:runId/images/:file", async (c) => {
    const worldId = normalizeApiBookId(c.req.param("worldId"), "worldId") ?? "default-world";
    const runId = normalizeApiBookId(c.req.param("runId"), "runId") ?? "default-run";
    const file = c.req.param("file");
    if (!file || file.includes("/") || file.includes("..") || file.includes("\0")) {
      return c.json({ error: "Invalid image file" }, 400);
    }
    const runDir = new PlayStore(root).runDir(worldId, runId);
    try {
      const { readFile: readFileFs } = await import("node:fs/promises");
      const content = await readFileFs(join(runDir, "images", file));
      const ext = file.split(".").pop()?.toLowerCase() ?? "";
      const contentType = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";
      return new Response(content, { headers: { "Content-Type": contentType } });
    } catch {
      return c.notFound();
    }
  });

  // -- Per-book session endpoints --

  app.get("/api/v1/sessions", async (c) => {
    const bookId = c.req.query("bookId");
    const sessions = await listBookSessions(root, bookId === undefined ? null : bookId === "null" ? null : bookId);
    return c.json({ sessions });
  });

  app.get("/api/v1/sessions/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    const session = await loadBookSession(root, sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const task = await loadReconciledTaskSnapshot(sessionId);
    return c.json({ session, ...(task ? { task } : {}) });
  });

  app.post("/api/v1/sessions", async (c) => {
    const body = await c.req.json<{ bookId?: string | null; sessionId?: string; sessionKind?: string; playMode?: string }>().catch(() => ({}));
    const bookId = normalizeApiBookId((body as { bookId?: unknown }).bookId, "bookId");
    const sessionKind = normalizeStudioSessionKind(
      (body as { sessionKind?: unknown }).sessionKind,
      bookId ? "book" : "chat",
    );
    const playMode = normalizeStudioPlayMode((body as { playMode?: unknown }).playMode);
    const sessionId = (body as { sessionId?: string }).sessionId;
    // sessionId 只允许 timestamp-random 格式；防止注入任意文件名
    const safeSessionId = sessionId && /^[0-9]+-[a-z0-9]+$/.test(sessionId) ? sessionId : undefined;
    const session = await createAndPersistBookSession(
      root,
      bookId,
      safeSessionId,
      sessionKind,
      ...(playMode ? [{ playMode }] as const : []),
    );
    // 客户端可以用同一个 sessionId 重新创建会话：移除删除标记，
    // 让新会话的生产任务可以正常持久化快照。
    deletedSessionIds.delete(session.sessionId);
    return c.json({ session });
  });

  app.put("/api/v1/sessions/:sessionId/play-mode", async (c) => {
    const body = await c.req.json<{ playMode?: string }>().catch(() => ({}));
    const playMode = normalizeStudioPlayMode((body as { playMode?: unknown }).playMode);
    if (!playMode) {
      throw new ApiError(400, "INVALID_PLAY_MODE", "playMode is required");
    }
    const existing = await loadBookSession(root, c.req.param("sessionId"));
    if (!existing) return c.json({ error: "Session not found" }, 404);
    const session = await createAndPersistBookSession(
      root,
      existing.bookId,
      existing.sessionId,
      existing.sessionKind,
      { playMode },
    );
    return c.json({ session });
  });

  app.put("/api/v1/sessions/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    const body = await c.req.json<{ title?: string }>().catch(() => ({}) as { title?: string });
    const title = body.title?.trim();
    if (!title) {
      throw new ApiError(400, "INVALID_SESSION_TITLE", "Session title is required");
    }

    const session = await renameBookSession(root, sessionId, title);
    if (!session) {
      return c.json({ error: "Session not found" }, 404);
    }
    return c.json({ session });
  });

  app.delete("/api/v1/sessions/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    // 先标记删除，再中止任务：任务被中止后的错误持久化会检查这个标记，
    // 不会把已删除会话的快照文件重建出来。
    markSessionDeleted(sessionId);
    const controller = await findRunningTaskController(sessionId);
    controller?.abort();
    await Promise.all([
      deleteBookSession(root, sessionId),
      deleteStudioTaskSnapshot(root, sessionId),
    ]);
    return c.json({ ok: true });
  });

  app.post("/api/v1/sessions/:sessionId/abort", async (c) => {
    const sessionId = c.req.param("sessionId");
    const chatOnly = c.req.query("scope") === "chat";
    const controller = chatOnly ? undefined : await findRunningTaskController(sessionId);
    controller?.abort();
    const taskAborted = Boolean(controller);
    const aborted = abortAgentSession(root, sessionId) || taskAborted;
    broadcast("agent:aborted", { sessionId, aborted, scope: chatOnly ? "chat" : "all" });
    return c.json({ ok: true, aborted });
  });

  app.post("/api/v1/agent", async (c) => {
    const rawBody = await c.req.json<{
      instruction?: unknown;
      activeBookId?: string;
      sessionId?: string;
      clientRequestId?: unknown;
      background?: boolean;
      sessionKind?: string;
      actionSource?: string;
      requestedIntent?: string;
      actionPayload?: unknown;
      requestedSkills?: unknown;
      disabledSkills?: unknown;
      attachments?: unknown;
      playMode?: string;
      model?: string;
      service?: string;
      reasoningEffort?: unknown;
    }>().catch(() => null);
    if (!rawBody || typeof rawBody !== "object") {
      return c.json({ error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } }, 400);
    }
    const {
      instruction: rawInstruction,
      activeBookId,
      sessionId: reqSessionId,
      clientRequestId: reqClientRequestId,
      sessionKind: reqSessionKind,
      actionSource: reqActionSource,
      requestedIntent: reqRequestedIntent,
      actionPayload: reqActionPayload,
      requestedSkills: reqRequestedSkills,
      disabledSkills: reqDisabledSkills,
      attachments: reqAttachments,
      playMode: reqPlayMode,
      model: reqModel,
      service: reqService,
      reasoningEffort: rawReasoningEffort,
    } = rawBody;
    const instruction = typeof rawInstruction === "string" ? rawInstruction : "";
    const sessionId = typeof reqSessionId === "string" ? reqSessionId.trim() : "";
    if (!instruction.trim()) {
      return c.json({ error: "No instruction provided" }, 400);
    }
    if (!sessionId || sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("..") || sessionId.includes("\0")) {
      throw new ApiError(400, "SESSION_ID_REQUIRED", "sessionId is required");
    }
    const reqReasoningEffort = rawReasoningEffort === undefined || rawReasoningEffort === null || rawReasoningEffort === ""
      ? undefined
      : (typeof rawReasoningEffort === "string" && /^[a-z0-9_-]{1,32}$/i.test(rawReasoningEffort.trim())
          ? rawReasoningEffort.trim().toLowerCase()
          : (() => { throw new ApiError(400, "INVALID_REASONING_EFFORT", "Invalid reasoningEffort"); })());
    const sourceRequestId = typeof reqClientRequestId === "string" && reqClientRequestId.trim()
      ? reqClientRequestId.trim().slice(0, 128)
      : undefined;
    const language = await currentProjectLanguage();
    if (reqModel && !isTextChatModelId(reqModel)) {
      const message = nonTextModelMessage(reqModel, language);
      return c.json({ error: message, response: message }, 400);
    }

    const actionSource = normalizeStudioActionSource(reqActionSource);
    const requestedIntent = normalizeStudioRequestedIntent(reqRequestedIntent);
    let actionPayload = normalizeStudioActionPayload(reqActionPayload);
    const requestedSkills = normalizeStudioSkillIdList(reqRequestedSkills, "requestedSkills");
    const disabledSkills = normalizeStudioSkillIdList(reqDisabledSkills, "disabledSkills");
    const playMode = normalizeStudioPlayMode(reqPlayMode);

    try {
      // 先校验会话、书籍与占用锁，再落盘附件并广播 agent:start / agent:phase。
      const config = await loadCurrentProjectConfig({ requireApiKey: false });
      const client = createLLMClient(config.llm);

      const loadedBookSession = await loadBookSession(root, sessionId);
      if (!loadedBookSession) {
        throw new ApiError(404, "SESSION_NOT_FOUND", `Session not found: ${sessionId}`);
      }
      let bookSession = loadedBookSession;
      const requestedActiveBookId = normalizeApiBookId(activeBookId, "activeBookId");
      const persistedBookId = normalizeApiBookId(bookSession.bookId, "session.bookId");
      if (
        requestedActiveBookId
        && persistedBookId
        && persistedBookId !== requestedActiveBookId
      ) {
        throw new ApiError(
          409,
          "SESSION_BOOK_MISMATCH",
          `Session ${bookSession.sessionId} is bound to ${persistedBookId}, not ${requestedActiveBookId}`,
        );
      }
      const agentBookId = requestedActiveBookId ?? persistedBookId;
      const sessionKind = normalizeStudioSessionKind(
        reqSessionKind,
        bookSession.sessionKind ?? (agentBookId ? "book" : "chat"),
      );
      const confirmedIntentPreview = requestedIntent && isConfirmedProductionAction(actionSource, requestedIntent)
        ? requestedIntent
        : undefined;
      if (confirmedIntentPreview && reservedProductionSessions.has(bookSession.sessionId)) {
        const busyMessage = pick(
          language,
          "当前会话已有一个生产任务在运行，请等它完成，或先用停止按钮结束它，再发起新任务。",
          "A production task is already running in this session. Wait for it to finish, or stop it first, then start a new task.",
        );
        return c.json({ error: { code: "PRODUCTION_TASK_ALREADY_RUNNING", message: busyMessage }, response: busyMessage }, 409);
      }
      let activeBookConfig: { readonly language?: string } | null = null;
      if (agentBookId && sessionKind !== "interactive-film-authoring") {
        try {
          activeBookConfig = await state.loadBookConfig(agentBookId);
        } catch {
          throw new ApiError(404, "BOOK_NOT_FOUND", `Book not found: ${agentBookId}`);
        }
      }
      const attachments = await normalizeAgentAttachments(root, sessionId, reqAttachments);
      if (bookSession.sessionKind !== sessionKind || (playMode && bookSession.playMode !== playMode)) {
        const updatedSession = await createAndPersistBookSession(
          root,
          bookSession.bookId,
          bookSession.sessionId,
          sessionKind,
          ...(playMode ? [{ playMode }] as const : []),
        );
        bookSession = updatedSession;
      }
      const requestScope = sourceRequestId ? { requestId: sourceRequestId } : {};
      broadcast("agent:start", { instruction, activeBookId, sessionId, actionSource, requestedIntent, requestedSkills, attachments: attachments.length, ...requestScope });
      broadcast("agent:phase", { sessionId, phase: "received", label: "已接收请求", at: Date.now(), ...requestScope });
      const configLanguage = config.language === "en" ? "en" : "zh";
      const bookLanguage = activeBookConfig?.language === "en" ? "en" : activeBookConfig?.language === "zh" ? "zh" : undefined;
      const requestedLanguage = actionPayload?.shortRun?.language ?? actionPayload?.createBook?.language;
      const surfaceLanguage = agentBookId
        ? (bookLanguage ?? configLanguage)
        : (requestedLanguage ?? inferLanguage(instruction));
      const streamSessionId = loadedBookSession.sessionId;
      const titleBeforeRun = bookSession.title;
      let sessionTitleBroadcasted = false;
      const refreshBookSessionFromTranscript = async (): Promise<void> => {
        // 会话已删除：磁盘上没有 transcript 可刷，也不该再广播它的标题。
        if (deletedSessionIds.has(bookSession.sessionId)) return;
        const refreshed = await loadBookSession(root, bookSession.sessionId);
        if (refreshed) {
          bookSession = refreshed;
        }
        if (!sessionTitleBroadcasted && titleBeforeRun === null && bookSession.title) {
          broadcast("session:title", { sessionId: bookSession.sessionId, title: bookSession.title });
          sessionTitleBroadcasted = true;
        }
      };

      // Resolve model — multi-service resolution
      let resolvedModel: ResolvedModel["model"] | undefined;
      let resolvedApiKey: string | undefined;

      if (reqService && reqModel) {
        // 1. Frontend explicitly selected a service+model — fail loudly if no key
        try {
          const configuredEntry = await resolveConfiguredServiceEntry(root, reqService);
          const resolved = await resolveServiceModel(
            reqService,
            reqModel,
            root,
            await resolveConfiguredServiceBaseUrl(root, reqService),
            configuredEntry?.apiFormat,
          );
          resolvedModel = resolved.model;
          resolvedApiKey = resolved.apiKey;
        } catch (e: any) {
          const msg = e?.message ?? String(e);
          if (/API key/i.test(msg)) {
            return c.json({
              error: pick(language, `请先为 ${reqService} 配置 API Key`, `Configure an API Key for ${reqService} first`),
              response: pick(
                language,
                `请先在模型配置中为 ${reqService} 填写 API Key，然后再试。`,
                `Fill in an API Key for ${reqService} in the model settings, then try again.`,
              ),
            }, 400);
          }
          throw e;
        }
      }

      if (!resolvedModel) {
        // 2. Try defaultModel from new config format
        const rawConfig = config.llm as unknown as Record<string, unknown>;
        const defaultModel = rawConfig.defaultModel as string | undefined;
        const servicesArr = normalizeServiceConfig(rawConfig.services);
        const firstService = servicesArr[0];
        if (firstService?.service && defaultModel && isTextChatModelId(defaultModel)) {
          try {
            const resolved = await resolveServiceModel(
              serviceConfigKey(firstService),
              defaultModel,
              root,
              firstService.baseUrl,
              firstService.apiFormat,
            );
            resolvedModel = resolved.model;
            resolvedApiKey = resolved.apiKey;
          } catch { /* fall through */ }
        }
      }

      if (!resolvedModel) {
        // 3. Try first connected service from secrets
        const secrets = await loadSecrets(root);
        for (const [svcName, svcData] of Object.entries(secrets.services)) {
          if (svcData?.apiKey) {
            try {
              const models = await listModelsForService(svcName, svcData.apiKey);
              const textModels = filterTextChatModels(models);
              if (textModels.length > 0) {
                const configuredEntry = await resolveConfiguredServiceEntry(root, svcName);
                const resolved = await resolveServiceModel(
                  svcName,
                  textModels[0].id,
                  root,
                  await resolveConfiguredServiceBaseUrl(root, svcName),
                  configuredEntry?.apiFormat,
                );
                resolvedModel = resolved.model;
                resolvedApiKey = resolved.apiKey;
                break;
              }
            } catch { /* try next */ }
          }
        }
      }

      if (!resolvedModel) {
        // 4. Legacy fallback: use createLLMClient
        resolvedModel = client._piModel
          ? client._piModel
          : { provider: config.llm.provider ?? "anthropic", modelId: config.llm.model } as any;
        resolvedApiKey = client._apiKey;
      }

      const model = resolvedModel!;
      const agentApiKey = resolvedApiKey;
      const configuredEntry = reqService ? await resolveConfiguredServiceEntry(root, reqService) : undefined;

      // Create pipeline with resolved model (so sub_agent tools use the frontend-selected model)
      // Don't spread config.llm — its baseUrl/provider belong to the old service.
      // Let createLLMClient resolve baseUrl from the service preset.
      const pipelineClient = (reqService && reqModel && resolvedModel)
        ? createLLMClient({
            ...config.llm,
            service: configuredEntry?.service ?? reqService,
            model: reqModel,
            apiKey: resolvedApiKey ?? "",
            ...(configuredEntry?.apiFormat ? { apiFormat: configuredEntry.apiFormat } : {}),
            ...(configuredEntry?.stream !== undefined ? { stream: configuredEntry.stream } : {}),
            baseUrl: configuredEntry?.baseUrl ?? "",
          } as any)
        : client;
      // Only a structured action request can start a production task. Free text
      // always stays in the Pi agent loop; the host never infers intent from prose.
      const confirmedIntent = requestedIntent && isConfirmedProductionAction(actionSource, requestedIntent)
        ? requestedIntent
        : undefined;
      // 任务的 execution id 在构建 pipeline 之前生成并传入 executionIdForSSE：
      // 该 pipeline 广播的进度事件（log / llm:progress / context:compression）
      // 由此带上任务 id。同会话并行聊天轮的 pipeline 是另一次请求单独构建的、
      // 不带这个 id，前端才能把任务日志与聊天轮工具日志分开归属。
      const confirmedTaskId = confirmedIntent ? `direct-${confirmedIntent}-${randomUUID()}` : undefined;
      if (confirmedIntent && confirmedTaskId) {
        actionPayload = kernelWorkId(confirmedIntent, actionPayload, confirmedTaskId);
      }
      const taskBookTitle = confirmedIntent === "create_book" && typeof actionPayload?.createBook?.title === "string"
        ? actionPayload.createBook.title.trim()
        : undefined;
      const taskBookIdHint = (confirmedIntent === "create_book" && taskBookTitle
        ? deriveBookIdFromTitle(taskBookTitle) || undefined
        : agentBookId ?? undefined);
      let liveTaskExec: CollectedToolExec | null = null;
      let liveTaskPersistAt = 0;
      if (confirmedIntent && confirmedTaskId) {
        // 任务快照记录可重放的请求信息（供“从检查点重新执行/重试”）与模型元数据。
        const initialMeta: Partial<StudioTaskExecution> = {
          request: {
            sessionId: bookSession.sessionId,
            ...(agentBookId ?? taskBookIdHint ? { bookId: (agentBookId ?? taskBookIdHint)! } : {}),
            sessionKind,
            actionSource,
            requestedIntent: confirmedIntent,
            ...(actionPayload ? { actionPayload } : {}),
            ...(requestedSkills ? { requestedSkills } : {}),
            ...(disabledSkills ? { disabledSkills } : {}),
            language: surfaceLanguage,
            instruction,
            ...(playMode ? { playMode } : {}),
            model: reqModel ?? config.llm.model,
            service: configuredEntry?.service ?? reqService ?? config.llm.service ?? config.llm.provider,
            ...(reqReasoningEffort ? { reasoningEffort: reqReasoningEffort } : {}),
          },
          model: reqModel ?? config.llm.model,
          service: configuredEntry?.service ?? reqService ?? config.llm.service ?? config.llm.provider,
          ...(reqReasoningEffort ? { reasoningEffort: reqReasoningEffort } : {}),
          saveStatus: "pending",
        };
        taskMetaById.set(confirmedTaskId, initialMeta);
      }
      const buildAgentMeta = (extra?: {
        readonly stopReason?: string;
        readonly truncated?: boolean;
        readonly usage?: { readonly promptTokens?: number; readonly completionTokens?: number; readonly totalTokens?: number; readonly source?: string };
        readonly reasoning?: { readonly requested?: string; readonly supported: boolean; readonly applied?: string; readonly options?: ReadonlyArray<string>; readonly error?: string };
        readonly timing?: unknown;
        readonly kernel?: string;
        readonly kernelSessionId?: string;
        readonly quota?: unknown;
        readonly contextWindow?: number;
      }) => ({
        model: reqModel ?? config.llm.model,
        service: configuredEntry?.service ?? reqService ?? config.llm.service ?? config.llm.provider,
        ...(reqReasoningEffort ? { requestedReasoningEffort: reqReasoningEffort } : {}),
        ...(extra?.stopReason ? { stopReason: extra.stopReason } : {}),
        ...(extra?.truncated ? { truncated: true } : {}),
        ...(extra?.usage ? { usage: extra.usage } : {}),
        ...(extra?.reasoning ? { reasoning: extra.reasoning } : {}),
        ...(extra?.timing ? { timing: extra.timing } : {}),
        ...(extra?.kernel ? { kernel: extra.kernel } : {}),
        ...(extra?.kernelSessionId ? { kernelSessionId: extra.kernelSessionId } : {}),
        ...(extra?.quota ? { quota: sanitizeQuota(extra.quota) } : {}),
        ...(typeof extra?.contextWindow === "number" ? { contextWindow: extra.contextWindow } : {}),
      });

      const pipelineConfig = await buildPipelineConfig({
        client: pipelineClient,
        model: reqModel ?? config.llm.model,
        currentConfig: config,
        sessionIdForSSE: bookSession.sessionId,
        bookIdForSettings: activeBookId ?? undefined,
        ...(confirmedTaskId ? { executionIdForSSE: confirmedTaskId } : {}),
        ...(confirmedTaskId ? {
          onStreamProgressExtra: (progress: { readonly status?: string; readonly elapsedMs?: number; readonly totalChars?: number }) => {
            if (!liveTaskExec || !confirmedIntent) return;
            liveTaskExec.progress = {
              totalChars: progress.totalChars ?? 0,
              elapsedMs: progress.elapsedMs ?? 0,
              updatedAt: Date.now(),
            };
            if (progress.status === "streaming") liveTaskExec.phase = "正在生成正文";
            else if (progress.status === "thinking") liveTaskExec.phase = "等待模型";
            const now = Date.now();
            if (now - liveTaskPersistAt > 900) {
              liveTaskPersistAt = now;
              void persistConfirmedTask(bookSession.sessionId, confirmedIntent, liveTaskExec, sourceRequestId, {
                ...(taskBookIdHint ? { bookId: taskBookIdHint } : {}),
                ...(taskBookTitle ? { bookTitle: taskBookTitle } : {}),
              }).catch(() => undefined);
            }
          },
        } : {}),
      });
      const pipeline = new PipelineRunner(pipelineConfig);

      if (confirmedIntent && confirmedTaskId) {
        const productionTaskBusyResponse = () => {
          const message = pick(
            surfaceLanguage,
            "当前会话已有一个生产任务在运行，请等它完成，或先用停止按钮结束它，再发起新任务。",
            "A production task is already running in this session. Wait for it to finish, or stop it first, then start a new task.",
          );
          return c.json({
            error: { code: "PRODUCTION_TASK_ALREADY_RUNNING", message },
            response: message,
          }, 409);
        };

        // task-store 每会话只有一个任务快照，不支持并发生产任务。
        // 名额必须在任何 await 之前同步预留：并发的第二个确认请求在这里 409，
        // 不会与第一个请求一起通过后面的快照检查（check-then-act 竞态）。
        // 预留键固定为此刻的 sessionId：后面 bookSession 可能因建书迁移被重新
        // 赋值，finally 释放的必须是当初预留的那个键。
        const reservedSessionId = bookSession.sessionId;
        if (reservedProductionSessions.has(reservedSessionId)) {
          return productionTaskBusyResponse();
        }
        reservedProductionSessions.set(reservedSessionId, confirmedTaskId);

        const taskId = confirmedTaskId;
        const taskController = new AbortController();
        activeConfirmedTasks.set(taskId, taskController);
        let accept: (response: Response) => void = () => undefined;
        const accepted = new Promise<Response>((resolveAccepted) => { accept = resolveAccepted; });
        const run = async () => {
        let pendingBookId: string | null = null;
        try {
          // 预留成功后再走快照检查：本进程的任务都会占预留名额，这里防的是
          // 旧进程遗留的运行中快照（loadReconciledTaskSnapshot 会把它对账成
          // 终态）等边界情况，保证不覆盖一个仍被认为在运行的任务。
          const runningTask = await findActiveRunningTask(bookSession.sessionId);
          if (runningTask) {
            return productionTaskBusyResponse();
          }

          pendingBookId = confirmedIntent === "create_book" && actionPayload?.createBook?.title
            ? deriveBookIdFromTitle(actionPayload.createBook.title)
            : null;
          if (pendingBookId) {
            bookCreateStatus.set(pendingBookId, { status: "creating" });
            broadcast("book:creating", {
              bookId: pendingBookId,
              title: actionPayload?.createBook?.title ?? pendingBookId,
              sessionId: streamSessionId,
            });
          }

          // 任务开始前先把用户指令作为 user 消息写进 transcript：任务运行期间
          // 刷新页面时，用户气泡能从 transcript 恢复；并行聊天随后写入的消息
          // 也会按真实时间排在指令之后。完成/失败路径只追加助手工具消息
          //（instruction 传空字符串），指令不会写第二遍。
          await appendSessionMessagesUnlessDeleted(root, bookSession.sessionId, [{
            role: "user",
            content: instruction,
            timestamp: Date.now(),
          }], instruction, { sessionKind });

          const exec = await localAgentPhaseContext.run({ sessionId: streamSessionId, taskId, bookId: agentBookId ?? taskBookIdHint }, () => executeConfirmedProductionAction({
            pipeline,
            pipelineConfig,
            root,
            sessionId: bookSession.sessionId,
            bookId: agentBookId,
            streamSessionId,
            instruction,
            requestedIntent: confirmedIntent,
            actionPayload,
            requestedSkills,
            disabledSkills,
            language: surfaceLanguage,
            taskId,
            sourceRequestId,
            signal: taskController.signal,
            broadcast,
            onPreviewText: (text) => appendLivePreview(taskId, `${text}\n`),
            onTaskChange: async (taskExec) => {
              liveTaskExec = taskExec;
              await persistConfirmedTask(
                bookSession.sessionId,
                confirmedIntent,
                taskExec,
                sourceRequestId,
                {
                  ...(taskBookIdHint ? { bookId: taskBookIdHint } : {}),
                  ...(taskBookTitle ? { bookTitle: taskBookTitle } : {}),
                },
              );
              if (rawBody.background === true) {
                accept(c.json({ accepted: true, taskId, sessionId: reservedSessionId }, 202));
              }
            },
            ...(playMode ? { playMode } : {}),
          }));

          if (taskController.signal.aborted) {
            throw new Error("Task aborted");
          }

          let createdBookId: string | null = null;
          if (exec.status === "completed") {
            createdBookId = resolveCreatedBookIdFromToolExecs([exec]);
            if (createdBookId) {
              if (!await completeBookExists(join(root, "books", createdBookId))) {
                const message = pick(surfaceLanguage, "创作工具返回了建书结果，但磁盘上的书籍工件不完整。", "The creation tool returned a book result, but the on-disk book artifact is incomplete.");
                bookCreateStatus.set(createdBookId, { status: "error", error: message });
                broadcast("book:error", { bookId: createdBookId, sessionId: bookSession.sessionId, error: message });
                throw new ApiError(500, "BOOK_CREATION_INCOMPLETE", message);
              }
              try {
                const migratedSession = await migrateBookSession(root, bookSession.sessionId, createdBookId);
                if (migratedSession) {
                  bookSession = migratedSession;
                }
              } catch (e) {
                if (!(e instanceof SessionAlreadyMigratedError)) {
                  throw e;
                }
              }
              const book = await loadStudioBookListSummary(state, createdBookId).catch(() => undefined);
              bookCreateStatus.delete(createdBookId);
              broadcast("book:created", {
                bookId: createdBookId,
                sessionId: bookSession.sessionId,
                ...(book ? { book } : {}),
              });
              const chaptersWritten = await readBookChaptersWrittenSafe(createdBookId);
              await persistConfirmedTask(bookSession.sessionId, confirmedIntent, {
                ...exec,
                checkpoint: {
                  at: Date.now(),
                  label: "书籍已创建并写入磁盘",
                  bookId: createdBookId,
                  ...(typeof chaptersWritten === "number" ? { chaptersWritten } : {}),
                },
                saveStatus: "saved",
              }, sourceRequestId, { bookId: createdBookId, bookTitle: book?.title ?? taskBookTitle }).catch(() => undefined);
            }
          }

          const responseText = exec.result ?? pick(surfaceLanguage, "已完成。", "Done.");
          const responseForUser = suppressManualTextForTool(exec) ? "" : responseText;
          // 指令已在任务开始时写入 transcript，这里只补助手工具消息。
          await appendSessionMessagesUnlessDeleted(root, bookSession.sessionId, [
            manualToolAssistantMessage(
              responseText,
              exec,
              configuredEntry?.service ?? reqService ?? config.llm.provider,
              reqModel ?? config.llm.model,
            ),
          ], "", manualToolAppendOptions(sessionKind, exec));
          await refreshBookSessionFromTranscript();
          broadcast("agent:complete", { instruction, activeBookId: createdBookId ?? agentBookId, sessionId: bookSession.sessionId, sessionKind });
          return c.json({
            response: responseForUser,
            details: { toolExecutions: [exec] },
            meta: buildAgentMeta({
              ...(exec.truncated ? { truncated: true } : {}),
              ...(exec.stopReason ? { stopReason: exec.stopReason } : {}),
              ...(exec.usage ? { usage: exec.usage } : {}),
              ...(exec.kernel ? { kernel: exec.kernel } : {}),
              ...(exec.reasoningEffort ? { reasoning: { requested: reqReasoningEffort, supported: true, applied: exec.reasoningEffort } } : {}),
            }),
            session: {
              sessionId: bookSession.sessionId,
              sessionKind,
              ...(createdBookId ?? agentBookId ? { activeBookId: createdBookId ?? agentBookId } : {}),
            },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (taskController.signal.aborted) {
            // 用户停止：保留已写成果，不把中断记成“失败”，也不写入失败助手消息。
            const cancelledExec = error instanceof ConfirmedActionExecutionError
              ? error.exec
              : liveTaskExec;
            if (cancelledExec) {
              await persistConfirmedTask(bookSession.sessionId, confirmedIntent, {
                ...cancelledExec,
                status: "cancelled",
                error: pick(surfaceLanguage, "任务已停止。已经写入的章节与状态文件会保留，可从检查点重新执行。", "Task stopped. Chapters and state files already written are kept; you can resume from the checkpoint."),
                completedAt: cancelledExec.completedAt ?? Date.now(),
              }, sourceRequestId, {
                ...(pendingBookId ?? taskBookIdHint ? { bookId: (pendingBookId ?? taskBookIdHint)! } : {}),
                ...(taskBookTitle ? { bookTitle: taskBookTitle } : {}),
              }).catch(() => undefined);
            }
            await refreshBookSessionFromTranscript().catch(() => undefined);
            broadcast("agent:aborted", { instruction, activeBookId: agentBookId, sessionId: bookSession.sessionId, sessionKind: "all" });
            return c.json({
              response: pick(surfaceLanguage, "任务已停止。已经写入的章节与状态文件会保留。", "Task stopped. Chapters and state files already written are kept."),
              cancelled: true,
              meta: buildAgentMeta(),
              details: cancelledExec ? { toolExecutions: [cancelledExec] } : undefined,
              session: {
                sessionId: bookSession.sessionId,
                sessionKind,
                ...(agentBookId ? { activeBookId: agentBookId } : {}),
              },
            }, 409);
          }
          const failure = formatAgentActionFailure(message, surfaceLanguage);
          if (pendingBookId) {
            bookCreateStatus.set(pendingBookId, { status: "error", error: message });
            broadcast("book:error", { bookId: pendingBookId, sessionId: streamSessionId, error: message });
          }
          if (error instanceof ApiError) {
            broadcast("agent:error", { instruction, activeBookId: agentBookId, sessionId: bookSession.sessionId, sessionKind, error: message });
            return c.json({
              error: { code: error.code, message: error.message },
              response: error.message,
            }, error.status as 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 502 | 503);
          }
          if (error instanceof ConfirmedActionExecutionError) {
            // 指令已在任务开始时写入 transcript，失败时同样只补助手工具消息。
            await appendSessionMessagesUnlessDeleted(root, bookSession.sessionId, [
              manualToolAssistantMessage(
                message,
                error.exec,
                configuredEntry?.service ?? reqService ?? config.llm.provider,
                reqModel ?? config.llm.model,
              ),
            ], "", manualToolAppendOptions(sessionKind, error.exec)).catch(() => undefined);
            await refreshBookSessionFromTranscript().catch(() => undefined);
          }
          broadcast("agent:error", { instruction, activeBookId: agentBookId, sessionId: bookSession.sessionId, sessionKind, error: message });
          return c.json({
            error: { code: failure.code, message: failure.message },
            response: failure.message,
          }, failure.status);
        } finally {
          activeConfirmedTasks.delete(taskId);
          reservedProductionSessions.delete(reservedSessionId);
          taskMetaById.delete(taskId);
          schedulePreviewCleanup(taskId);
        }
        };
        const completion = run();
        return rawBody.background === true ? await Promise.race([accepted, completion]) : await completion;
      }

      // The surface agent should speak the user's language, not just the project default.
      // Pre-commitment surfaces (chat / play / short / book-create, no book yet) infer it
      // from the instruction; committed book/edit sessions keep the configured language.
      // Without this, an English request on a zh-default project gets Chinese replies — and
      // a Chinese play world, because play_start then infers from the rewritten premise.
      // Run pi-agent session
      // 后台生产任务与聊天并行时，把任务状态注入 agent 的系统提示词，
      // 让模型知道任务仍在运行、能回答进度、且不会重复发起同类任务；
      // 同时传 suppressProductionTools 在 host 层剔除会修改书籍/产物的
      // 生产工具（提示词只是软约束）。
      const backgroundTask = await findActiveRunningTask(bookSession.sessionId);
      const collectedToolExecs: CollectedToolExec[] = [];
      broadcast("agent:phase", { sessionId: streamSessionId, phase: "preparing_context", label: "正在准备上下文与工具", at: Date.now(), ...requestScope });
      const turnStartedAt = Date.now();
      let firstDeltaAt: number | undefined;
      activeChatTurns += 1;
      let result: Awaited<ReturnType<typeof runAgentSession>>;
      try {
        result = await localAgentPhaseContext.run({ sessionId: streamSessionId, bookId: agentBookId ?? undefined }, () => runAgentSession(
          {
            model,
            apiKey: agentApiKey,
            pipeline,
            ...(backgroundTask
              ? {
                  backgroundTaskContext: buildRunningTaskContextBlock(backgroundTask, surfaceLanguage),
                  suppressProductionTools: true,
                }
              : {}),
            projectRoot: root,
            bookId: agentBookId,
            sessionKind,
            playMode,
            actionSource,
            requestedIntent,
            actionPayload,
            requestedSkills,
            disabledSkills,
            attachments,
            sessionId: bookSession.sessionId,
            language: surfaceLanguage,
            ...(reqReasoningEffort ? { reasoningEffort: reqReasoningEffort } : {}),
            onContextCompression: (event) => {
              broadcast("context:compression", {
                sessionId: streamSessionId,
                ...requestScope,
                ...event,
              });
            },
            onEvent: (event) => {
              if (event.type === "message_update") {
                const ame = event.assistantMessageEvent;
                if (ame.type === "text_delta") {
                  if (firstDeltaAt === undefined) firstDeltaAt = Date.now();
                  broadcast("draft:delta", { sessionId: streamSessionId, text: ame.delta, ...requestScope });
                } else if (ame.type === "thinking_delta") {
                  broadcast("thinking:delta", { sessionId: streamSessionId, text: (ame as any).delta, ...requestScope });
                } else if (ame.type === "thinking_start") {
                  broadcast("thinking:start", { sessionId: streamSessionId, ...requestScope });
                } else if (ame.type === "thinking_end") {
                  broadcast("thinking:end", { sessionId: streamSessionId, ...requestScope });
                }
              }
              if (event.type === "tool_execution_start") {
                const args = event.args as Record<string, unknown> | undefined;
                const agent = event.toolName === "sub_agent" ? (args?.agent as string | undefined) : undefined;
                const stages = agent ? (pipelineStages(agent, language) ?? []) : [];

                collectedToolExecs.push({
                  id: event.toolCallId,
                  tool: event.toolName,
                  agent,
                  label: resolveToolLabel(event.toolName, agent, language),
                  status: "running",
                  args,
                  stages: stages.length > 0
                    ? stages.map(l => ({ label: l, status: "pending" as const }))
                    : undefined,
                  startedAt: Date.now(),
                });

                if (!agentBookId && event.toolName === "sub_agent" && agent === "architect") {
                  const bookId = resolveArchitectBookIdFromArgs(args);
                  if (bookId) {
                    const title = typeof args?.title === "string" && args.title.trim()
                      ? args.title.trim()
                      : bookId;
                    bookCreateStatus.set(bookId, { status: "creating" });
                    broadcast("book:creating", { bookId, title, sessionId: streamSessionId });
                  }
                }

                broadcast("tool:start", {
                  sessionId: streamSessionId,
                  id: event.toolCallId,
                  tool: event.toolName,
                  args,
                  stages,
                });
              }
              if (event.type === "tool_execution_end") {
                const exec = collectedToolExecs.find(t => t.id === event.toolCallId);
                if (exec) {
                  exec.status = event.isError ? "error" : "completed";
                  exec.completedAt = Date.now();
                  exec.stages = exec.stages?.map(s => ({ ...s, status: "completed" as const }));
                  if (event.isError) exec.error = extractToolError(event.result);
                  else exec.result = summarizeToolResult(event.result);
                  exec.details = (event.result as { details?: unknown } | undefined)?.details;
                  if (
                    event.isError &&
                    !agentBookId &&
                    exec.tool === "sub_agent" &&
                    exec.agent === "architect"
                  ) {
                    const bookId = resolveArchitectBookIdFromArgs(exec.args);
                    if (bookId) {
                      const error = exec.error ?? "Book creation failed";
                      bookCreateStatus.set(bookId, { status: "error", error });
                      broadcast("book:error", { bookId, sessionId: streamSessionId, error });
                    }
                  }
                }
                broadcast("tool:end", {
                  sessionId: streamSessionId,
                  id: event.toolCallId,
                  tool: event.toolName,
                  result: event.result,
                  details: exec?.details,
                  isError: event.isError,
                });
              }
            },
          },
          instruction,
        ));
      } finally {
        activeChatTurns = Math.max(0, activeChatTurns - 1);
      }
      const turnCompletedAt = Date.now();
      const resultExtras = result as typeof result & {
        readonly timing?: unknown;
        readonly kernel?: string;
        readonly kernelSessionId?: string;
        readonly quota?: unknown;
        readonly contextWindow?: number;
      };
      const freeTextMeta = buildAgentMeta({
        stopReason: result.stopReason,
        truncated: result.truncated,
        usage: result.usage,
        reasoning: result.reasoning,
        timing: resultExtras.timing ?? {
          startedAt: turnStartedAt,
          ...(firstDeltaAt !== undefined ? { firstTextAt: firstDeltaAt } : {}),
          completedAt: turnCompletedAt,
          durationMs: turnCompletedAt - turnStartedAt,
        },
        kernel: resultExtras.kernel,
        kernelSessionId: resultExtras.kernelSessionId,
        quota: resultExtras.quota,
        contextWindow: resultExtras.contextWindow,
      });

      if (c.req.raw.signal.aborted || result.stopReason === "aborted") {
        await refreshBookSessionFromTranscript().catch(() => undefined);
        broadcast("agent:aborted", { instruction, activeBookId: agentBookId, sessionId: bookSession.sessionId, sessionKind: "chat", ...requestScope });
        return c.json({
          response: pick(surfaceLanguage, "已停止本轮回复。", "Stopped this response."),
          cancelled: true,
          meta: freeTextMeta,
          session: {
            sessionId: bookSession.sessionId,
            sessionKind,
            ...(agentBookId ? { activeBookId: agentBookId } : {}),
          },
        }, 409);
      }

      if (result.responseText) {
        const actionExecutionError = validateAgentActionExecution({
          instruction,
          agentBookId,
          requestedIntent,
          collectedToolExecs,
          language,
        });
        if (actionExecutionError) {
          return c.json({
            error: { code: "AGENT_ACTION_NOT_EXECUTED", message: actionExecutionError },
            response: actionExecutionError,
          }, 502);
        }
      }

      let broadcastedCreatedBookId: string | null = null;
      const finalizeCreatedBook = async (): Promise<string | null> => {
        if (agentBookId) return null;
        const createdBookId = resolveCreatedBookIdFromToolExecs(collectedToolExecs);
        if (!createdBookId) return null;
        if (broadcastedCreatedBookId === createdBookId) return createdBookId;
        if (!await completeBookExists(join(root, "books", createdBookId))) {
          const error = "Book creation artifact is incomplete on disk.";
          bookCreateStatus.set(createdBookId, { status: "error", error });
          broadcast("book:error", { bookId: createdBookId, sessionId: bookSession.sessionId, error });
          return null;
        }

        try {
          const migratedSession = await migrateBookSession(root, bookSession.sessionId, createdBookId);
          if (migratedSession) {
            bookSession = migratedSession;
          }
        } catch (e) {
          if (!(e instanceof SessionAlreadyMigratedError)) {
            throw e;
          }
        }

        const book = await loadStudioBookListSummary(state, createdBookId).catch(() => undefined);
        bookCreateStatus.delete(createdBookId);
        broadcast("book:created", {
          bookId: createdBookId,
          sessionId: bookSession.sessionId,
          ...(book ? { book } : {}),
        });
        broadcastedCreatedBookId = createdBookId;
        return createdBookId;
      };

      if (!result.responseText) {
        if (hasSuccessfulToolExec(collectedToolExecs, "propose_action")) {
          await refreshBookSessionFromTranscript();
          broadcast("agent:complete", { instruction, activeBookId, sessionId: bookSession.sessionId, sessionKind });
          return c.json({
            response: "",
            meta: freeTextMeta,
            session: {
              sessionId: bookSession.sessionId,
              sessionKind,
              ...(bookSession.bookId ? { activeBookId: bookSession.bookId } : {}),
            },
            details: { toolExecutions: collectedToolExecs },
          });
        }

        if (result.errorMessage) {
          if (resolveCreatedBookIdFromToolExecs(collectedToolExecs)) {
            await finalizeCreatedBook();
          }
          const failure = formatAgentFailure(result.errorMessage, language);
          return c.json({
            error: { code: failure.code, message: failure.message },
            response: failure.message,
          }, failure.status);
        }

        const actionExecutionError = validateAgentActionExecution({
          instruction,
          agentBookId,
          requestedIntent,
          collectedToolExecs,
          language,
        });
        if (actionExecutionError) {
          return c.json({
            error: { code: "AGENT_ACTION_NOT_EXECUTED", message: actionExecutionError },
            response: actionExecutionError,
          }, 502);
        }

        await refreshBookSessionFromTranscript();
        const createdBookId = await finalizeCreatedBook();
        if (requestedIntent || createdBookId || hasSuccessfulToolResult(collectedToolExecs)) {
          const responseSessionKind = bookSession.sessionKind ?? sessionKind;
          broadcast("agent:complete", { instruction, activeBookId, sessionId: bookSession.sessionId, sessionKind: responseSessionKind });
          return c.json({
            response: "",
            meta: freeTextMeta,
            session: {
              sessionId: bookSession.sessionId,
              sessionKind: responseSessionKind,
              ...(createdBookId ?? bookSession.bookId ? { activeBookId: createdBookId ?? bookSession.bookId } : {}),
            },
            details: { toolExecutions: collectedToolExecs },
          });
        }

        const emptyMessage = pick(
          language,
          "模型未返回文本内容。请检查协议类型（chat/responses）、流式开关或上游服务兼容性。",
          "The model returned no text content. Check the protocol type (chat/responses), the streaming switch, or upstream service compatibility.",
        );
        if (resolveCreatedBookIdFromToolExecs(collectedToolExecs)) {
          await finalizeCreatedBook();
        }
        return c.json({
          error: { code: "AGENT_EMPTY_RESPONSE", message: emptyMessage },
          response: emptyMessage,
        }, 502);
      }
      await refreshBookSessionFromTranscript();
      await finalizeCreatedBook();

      const responseSessionKind = bookSession.sessionKind ?? sessionKind;
      broadcast("agent:complete", { instruction, activeBookId, sessionId: bookSession.sessionId, sessionKind: responseSessionKind });

      return c.json({
        response: hasSuccessfulToolOwnedResponse(collectedToolExecs) ? "" : result.responseText,
        meta: freeTextMeta,
        session: {
          sessionId: bookSession.sessionId,
          sessionKind: responseSessionKind,
          ...(bookSession.bookId ? { activeBookId: bookSession.bookId } : {}),
        },
      });
    } catch (e) {
      if (e instanceof ApiError) {
        throw e;
      }
      if (e instanceof SessionAlreadyMigratedError) {
        const migratedMessage = e instanceof Error ? e.message : String(e);
        throw new ApiError(409, "SESSION_ALREADY_MIGRATED", migratedMessage);
      }
      const msg = e instanceof Error ? e.message : String(e);
      broadcast("agent:error", { instruction, activeBookId, sessionId, sessionKind: reqSessionKind, error: msg });

      // Agent busy — return 429 with user-friendly message
      if (/already processing|prompt.*queue/i.test(msg)) {
        return c.json({
          error: {
            code: "AGENT_BUSY",
            message: pick(language, "正在处理中，请等待当前操作完成", "Still processing. Wait for the current operation to finish"),
          },
          response: pick(
            language,
            "正在处理中，请等待当前操作完成后再发送。",
            "Still processing. Wait for the current operation to finish before sending again.",
          ),
        }, 429);
      }

      const failure = formatAgentFailure(msg, language);
      return c.json(
        { error: { code: failure.code, message: failure.message } },
        failure.status,
      );
    }
  });

  // --- Language setup ---

  app.post("/api/v1/project/language", async (c) => {
    const { language } = await c.req.json<{ language: "zh" | "en" }>();
    const configPath = join(root, "inkos.json");
    try {
      const raw = await readFile(configPath, "utf-8");
      const existing = JSON.parse(raw);
      existing.language = language;
      const { writeFile: writeFileFs } = await import("node:fs/promises");
      await writeFileFs(configPath, JSON.stringify(existing, null, 2), "utf-8");
      return c.json({ ok: true, language });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Audit ---

  app.post("/api/v1/books/:id/audit/:chapter", async (c) => {
    const id = c.req.param("id");
    const chapterNum = parseInt(c.req.param("chapter"), 10);
    const bookDir = state.bookDir(id);

    broadcast("audit:start", { bookId: id, chapter: chapterNum });
    try {
      const book = await state.loadBookConfig(id);
      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir);
      const paddedNum = String(chapterNum).padStart(4, "0");
      const match = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
      if (!match) return c.json({ error: "Chapter not found" }, 404);

      const content = await readFile(join(chaptersDir, match), "utf-8");
      const currentConfig = await loadCurrentProjectConfig();
      const { ContinuityAuditor } = await import("@actalk/inkos-core");
      const auditor = new ContinuityAuditor({
        client: createLLMClient(currentConfig.llm),
        model: currentConfig.llm.model,
        projectRoot: root,
        bookId: id,
      });
      const result = await auditor.auditChapter(bookDir, content, chapterNum, book.genre);
      broadcast("audit:complete", { bookId: id, chapter: chapterNum, passed: result.passed });
      return c.json(result);
    } catch (e) {
      broadcast("audit:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Revise ---

  app.post("/api/v1/books/:id/revise/:chapter", async (c) => {
    const id = c.req.param("id");
    const chapterNum = parseInt(c.req.param("chapter"), 10);
    const bookDir = state.bookDir(id);
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const body = await c.req
      .json<{ mode?: string; brief?: string }>()
      .catch(() => ({ mode: "spot-fix", brief: undefined }));

    broadcast("revise:start", { bookId: id, chapter: chapterNum });
    try {
      const book = await state.loadBookConfig(id);
      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir);
      const paddedNum = String(chapterNum).padStart(4, "0");
      const match = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
      if (!match) return c.json({ error: "Chapter not found" }, 404);
      const chapterFilePath = join(chaptersDir, match);
      const beforeContent = await readFile(chapterFilePath, "utf-8").catch(() => undefined);

      const normalizedMode = body.mode ?? "spot-fix";
      const lang = await currentProjectLanguage();
      let model: string | undefined;
      let service: string | undefined;
      try {
        const cfg = await loadCurrentProjectConfig();
        model = cfg.llm.model;
        service = (cfg.llm as unknown as { service?: string }).service ?? cfg.llm.provider;
      } catch { /* 使用默认元数据 */ }
      const taskId = `revise-${id}-${chapterNum}-${randomUUID().slice(0, 8)}`;
      const opSessionId = `op:${taskId}`;
      let progressSink: ((progress: { status?: string; elapsedMs?: number; totalChars?: number }) => void) | null = null;
      const pipeline = new PipelineRunner(await buildPipelineConfig({
        externalContext: body.brief,
        bookIdForSettings: id,
        sessionIdForSSE: opSessionId,
        executionIdForSSE: taskId,
        onStreamProgressExtra: (progress) => progressSink?.(progress),
      }));
      let result: Awaited<ReturnType<PipelineRunner["reviseDraft"]>> | undefined;
      const outcome = await runTrackedOperation({
        id: taskId,
        sessionId: opSessionId,
        tool: "revise",
        agent: "reviser",
        label: `修订第 ${chapterNum} 章`,
        requestedIntent: "edit_artifact",
        bookId: id,
        bookTitle: book.title,
        instruction: `修订第 ${chapterNum} 章（${normalizedMode}）`,
        actionPayload: { chapterNumber: chapterNum, revise: { mode: normalizedMode, ...(body.brief ? { brief: body.brief } : {}) } },
        args: { bookId: id, chapter: chapterNum, mode: normalizedMode },
        stages: (pipelineStages("reviser", lang) ?? []).map((label) => ({ label, status: "pending" as const })),
        ...(model ? { model } : {}),
        ...(service ? { service } : {}),
        onProgressSink: (sink) => { progressSink = sink; },
        run: async (signal) => {
          result = await pipeline.runWithAgentContext({ signal }, () => pipeline.reviseDraft(
            id,
            chapterNum,
            normalizedMode as "polish" | "rewrite" | "rework" | "spot-fix" | "anti-detect",
          ));
          if (signal.aborted) throw new Error("Task aborted");
          const afterContent = await readFile(chapterFilePath, "utf-8").catch(() => undefined);
          const diffArtifact: StudioTaskArtifact | undefined = beforeContent !== undefined && afterContent !== undefined
            ? {
                id: `diff:${chapterNum}`,
                kind: "diff",
                title: pick(lang, `第 ${chapterNum} 章修订对比`, `Chapter ${chapterNum} revision diff`),
                chapterNumber: chapterNum,
                state: "saved",
                beforeContent,
                afterContent,
                chars: afterContent.length,
                updatedAt: Date.now(),
              }
            : undefined;
          const resultMeta = result as typeof result & { truncated?: boolean; stopReason?: string; reasoningEffort?: string; usage?: unknown; tokenUsage?: unknown };
          const usage = normalizeTaskUsage(resultMeta.usage ?? resultMeta.tokenUsage);
          broadcast("revise:complete", { bookId: id, chapter: chapterNum });
          return {
            text: `第 ${chapterNum} 章修订完成`,
            checkpointLabel: `第 ${chapterNum} 章修订稿已保存`,
            ...(usage ? { usage } : {}),
            ...(resultMeta.truncated !== undefined ? { truncated: resultMeta.truncated } : {}),
            ...(resultMeta.stopReason ? { stopReason: resultMeta.stopReason } : {}),
            ...(resultMeta.reasoningEffort ? { reasoningEffort: resultMeta.reasoningEffort } : {}),
            ...(diffArtifact ? { artifacts: [diffArtifact] } : {}),
          };
        },
      });
      if (outcome.status !== "completed" || !result) {
        if (outcome.status !== "cancelled") broadcast("revise:error", { bookId: id, error: outcome.error ?? "修订失败" });
        return c.json({ error: outcome.error ?? "修订未完成", ...(outcome.status === "cancelled" ? { cancelled: true } : {}) }, outcome.status === "cancelled" ? 409 : 500);
      }
      return c.json(result);
    } catch (e) {
      broadcast("revise:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Export ---

  app.get("/api/v1/books/:id/export", async (c) => {
    const id = c.req.param("id");
    const format = (c.req.query("format") ?? "txt") as string;
    const approvedOnly = c.req.query("approvedOnly") === "true";
    if (format !== "txt" && format !== "md" && format !== "epub" && format !== "docx") return c.json({ error: "导出格式无效。" }, 400);

    try {
      const artifact = await buildExportArtifact(state, id, {
        format,
        approvedOnly,
      });
      const responseBody = typeof artifact.payload === "string"
        ? artifact.payload
        : new Uint8Array(artifact.payload);
      return new Response(responseBody, {
        headers: {
          "Content-Type": artifact.contentType,
          "Content-Disposition": `attachment; filename="manuscript.${format}"; filename*=UTF-8''${encodeURIComponent(artifact.fileName)}`,
        },
      });
    } catch {
      return c.json({ error: "Export failed" }, 500);
    }
  });

  // --- Export to file (save to project dir) ---

  app.post("/api/v1/books/:id/export-save", async (c) => {
    const id = c.req.param("id");
    const { format, approvedOnly } = await c.req.json<{ format?: string; approvedOnly?: boolean }>().catch(() => ({ format: "txt", approvedOnly: false }));
    const fmt = format ?? "txt";
    if (fmt !== "txt" && fmt !== "md" && fmt !== "epub" && fmt !== "docx") return c.json({ error: "导出格式无效。" }, 400);

    try {
      if (overrides.desktop || fmt === "docx") {
        const outputPath = join(state.bookDir(id), `${id}.${fmt}`);
        const result = await writeExportArtifact(state, id, { format: fmt, approvedOnly, outputPath });
        return c.json({ ok: true, path: result.outputPath, format: fmt, chapters: result.chaptersExported });
      }
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      const tools = createInteractionToolsFromDeps(pipeline, state);
      const bookDir = state.bookDir(id);
      const outputPath = join(bookDir, `${id}.${fmt === "epub" ? "epub" : fmt}`);
      const result = await processProjectInteractionRequest({
        projectRoot: root,
        request: {
          intent: "export_book",
          bookId: id,
          format: fmt as "txt" | "md" | "epub",
          approvedOnly,
          outputPath,
        },
        tools,
        activeBookId: id,
      });
      return c.json({
        ok: true,
        path: (result.details?.outputPath as string | undefined) ?? outputPath,
        format: fmt,
        chapters: (result.details?.chaptersExported as number | undefined) ?? 0,
      });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Genre detail + copy ---

  app.get("/api/v1/genres/:id", async (c) => {
    const genreId = c.req.param("id");
    try {
      const { readGenreProfile } = await import("@actalk/inkos-core");
      const { profile, body } = await readGenreProfile(root, genreId);
      return c.json({ profile, body });
    } catch (e) {
      return c.json({ error: String(e) }, 404);
    }
  });

  app.post("/api/v1/genres/:id/copy", async (c) => {
    const genreId = c.req.param("id");
    if (/[/\\\0]/.test(genreId) || genreId.includes("..")) {
      throw new ApiError(400, "INVALID_GENRE_ID", `Invalid genre ID: "${genreId}"`);
    }
    try {
      const { getBuiltinGenresDir } = await import("@actalk/inkos-core");
      const { mkdir: mkdirFs, copyFile } = await import("node:fs/promises");
      const builtinDir = getBuiltinGenresDir();
      const projectGenresDir = join(root, "genres");
      await mkdirFs(projectGenresDir, { recursive: true });
      await copyFile(join(builtinDir, `${genreId}.md`), join(projectGenresDir, `${genreId}.md`));
      return c.json({ ok: true, path: `genres/${genreId}.md` });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Model overrides ---

  app.get("/api/v1/project/model-overrides", async (c) => {
    const raw = JSON.parse(await readFile(join(root, "inkos.json"), "utf-8"));
    return c.json({ overrides: raw.modelOverrides ?? {} });
  });

  app.put("/api/v1/project/model-overrides", async (c) => {
    const { overrides } = await c.req.json<{ overrides: Record<string, unknown> }>();
    const configPath = join(root, "inkos.json");
    const raw = JSON.parse(await readFile(configPath, "utf-8"));
    raw.modelOverrides = overrides;
    const { writeFile: writeFileFs } = await import("node:fs/promises");
    await writeFileFs(configPath, JSON.stringify(raw, null, 2), "utf-8");
    return c.json({ ok: true });
  });

  // --- Global default model ---

  app.get("/api/v1/project/default-model", async (c) => {
    const raw = await loadRawConfig(root);
    const llm = raw.llm && typeof raw.llm === "object" && !Array.isArray(raw.llm)
      ? raw.llm as Record<string, unknown>
      : {};
    return c.json({
      service: typeof llm.service === "string" ? llm.service : null,
      defaultModel: typeof llm.defaultModel === "string" && llm.defaultModel.trim()
        ? llm.defaultModel
        : typeof llm.model === "string" && llm.model.trim()
          ? llm.model
          : null,
    });
  });

  app.put("/api/v1/project/default-model", async (c) => {
    const body = await c.req.json<{ defaultModel?: string; service?: string }>();
    const defaultModel = typeof body.defaultModel === "string" ? body.defaultModel.trim() : "";
    if (!defaultModel) return c.json({ error: "defaultModel is required" }, 400);
    const raw = await loadRawConfig(root);
    raw.llm = raw.llm && typeof raw.llm === "object" && !Array.isArray(raw.llm) ? raw.llm : {};
    const llm = raw.llm as Record<string, unknown>;
    llm.defaultModel = defaultModel;
    if (typeof body.service === "string" && body.service.trim()) {
      llm.service = body.service.trim();
    }
    syncTopLevelLlmMirror(llm);
    await saveRawConfig(root, raw);
    return c.json({
      ok: true,
      service: typeof llm.service === "string" ? llm.service : null,
      defaultModel,
    });
  });

  // --- Research search provider ---

  app.get("/api/v1/project/research-search", async (c) => {
    const raw = await loadRawConfig(root);
    return c.json({ researchSearch: ResearchSearchConfigSchema.parse(raw.researchSearch ?? {}) });
  });

  app.put("/api/v1/project/research-search", async (c) => {
    const body = await c.req.json<{ researchSearch?: unknown }>();
    const researchSearch = ResearchSearchConfigSchema.parse(body.researchSearch ?? {});
    const raw = await loadRawConfig(root);
    raw.researchSearch = researchSearch;
    await saveRawConfig(root, raw);
    return c.json({ ok: true, researchSearch });
  });

  // --- Chapter review mode (C4a: auto pipeline vs manual checkpoint) ---

  app.get("/api/v1/project/chapter-review-mode", async (c) => {
    const raw = await loadRawConfig(root);
    return c.json({ mode: readProjectChapterReviewMode(raw) });
  });

  app.put("/api/v1/project/chapter-review-mode", async (c) => {
    const { mode } = await c.req.json<{ mode?: string }>();
    const next = normalizeChapterReviewMode(mode);
    const raw = await loadRawConfig(root);
    raw.writing = { ...(raw.writing ?? {}), reviewMode: next };
    await saveRawConfig(root, raw);
    return c.json({ ok: true, mode: next });
  });

  app.get("/api/v1/books/:id/chapter-review-mode", async (c) => {
    const bookId = c.req.param("id");
    if (!isSafeBookId(bookId)) return c.json({ error: "Invalid book id" }, 400);
    try {
      const [projectConfig, rawBook] = await Promise.all([
        loadRawConfig(root),
        loadRawBookConfig(root, bookId),
      ]);
      const projectMode = readProjectChapterReviewMode(projectConfig);
      const bookMode = readBookChapterReviewMode(rawBook);
      return c.json({
        mode: bookMode ?? projectMode,
        bookMode: bookMode ?? null,
        projectMode,
      });
    } catch {
      return c.json({ error: `Book "${bookId}" not found` }, 404);
    }
  });

  app.put("/api/v1/books/:id/chapter-review-mode", async (c) => {
    const bookId = c.req.param("id");
    if (!isSafeBookId(bookId)) return c.json({ error: "Invalid book id" }, 400);
    const { mode } = await c.req.json<{ mode?: string }>().catch(() => ({ mode: undefined }));
    const rawBookPath = join(root, "books", bookId, "book.json");
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await state.acquireBookLock(bookId);
      const [projectConfig, rawBook] = await Promise.all([
        loadRawConfig(root),
        loadRawBookConfig(root, bookId),
      ]);
      const projectMode = readProjectChapterReviewMode(projectConfig);
      if (mode === "inherit") {
        const writing = rawBook.writing && typeof rawBook.writing === "object" && !Array.isArray(rawBook.writing)
          ? { ...(rawBook.writing as Record<string, unknown>) }
          : {};
        delete writing.reviewMode;
        rawBook.writing = Object.keys(writing).length > 0 ? writing : undefined;
      } else {
        rawBook.writing = {
          ...(rawBook.writing && typeof rawBook.writing === "object" && !Array.isArray(rawBook.writing) ? rawBook.writing as Record<string, unknown> : {}),
          reviewMode: normalizeChapterReviewMode(mode),
        };
      }
      await writeFile(rawBookPath, JSON.stringify(rawBook, null, 2), "utf-8");
      bookSummaryCache.invalidate(bookId);
      broadcast("book:updated", { bookId });
      const bookMode = readBookChapterReviewMode(rawBook);
      return c.json({
        ok: true,
        mode: bookMode ?? projectMode,
        bookMode: bookMode ?? null,
        projectMode,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/BookWriteLockError|BOOK_BUSY|is locked by an active/i.test(message)) {
        return c.json({ error: message }, 409);
      }
      return c.json({ error: `Book "${bookId}" not found` }, 404);
    } finally {
      await releaseLock?.().catch(() => undefined);
    }
  });

  // --- Notify channels ---

  app.get("/api/v1/project/notify", async (c) => {
    const raw = JSON.parse(await readFile(join(root, "inkos.json"), "utf-8"));
    return c.json({ channels: raw.notify ?? [] });
  });

  app.put("/api/v1/project/notify", async (c) => {
    const { channels } = await c.req.json<{ channels: unknown[] }>();
    const configPath = join(root, "inkos.json");
    const raw = JSON.parse(await readFile(configPath, "utf-8"));
    raw.notify = channels;
    const { writeFile: writeFileFs } = await import("node:fs/promises");
    await writeFileFs(configPath, JSON.stringify(raw, null, 2), "utf-8");
    return c.json({ ok: true });
  });

  // --- AIGC Detection ---

  app.post("/api/v1/books/:id/detect/:chapter", async (c) => {
    const id = c.req.param("id");
    const chapterNum = parseInt(c.req.param("chapter"), 10);
    const bookDir = state.bookDir(id);

    try {
      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir);
      const paddedNum = String(chapterNum).padStart(4, "0");
      const match = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
      if (!match) return c.json({ error: "Chapter not found" }, 404);

      const content = await readFile(join(chaptersDir, match), "utf-8");
      const { analyzeAITells } = await import("@actalk/inkos-core");
      const result = analyzeAITells(content);
      return c.json({ chapterNumber: chapterNum, ...result });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Truth file edit ---

  app.put("/api/v1/books/:id/truth/:file{.+}", async (c) => {
    const id = c.req.param("id");
    const file = c.req.param("file");
    const bookDir = state.bookDir(id);
    const resolved = resolveTruthFilePath(bookDir, file);
    if (!resolved) {
      return c.json({ error: "Invalid truth file" }, 400);
    }
    // Legacy pointer shims are read-only in new-layout books: writing
    // story_bible.md or book_rules.md does nothing at runtime (the pipeline
    // reads outline/ instead). For pre-Phase-5 books these ARE authoritative.
    if (LEGACY_SHIM_FILES.has(file)) {
      const { isNewLayoutBook } = await import("@actalk/inkos-core");
      if (await isNewLayoutBook(bookDir)) {
        return c.json(
          { error: "Legacy compat shim; edit outline/story_frame.md instead" },
          400,
        );
      }
    }
    if (RUNTIME_DIAGNOSTIC_FILE_RE.test(file)) {
      return c.json({ error: "Runtime diagnostic files are read-only" }, 400);
    }
    const { content } = await c.req.json<{ content: string }>();
    const { writeFile: writeFileFs, mkdir: mkdirFs } = await import("node:fs/promises");
    const { dirname: dirnameFs } = await import("node:path");
    await mkdirFs(dirnameFs(resolved), { recursive: true });
    await writeFileFs(resolved, content, "utf-8");
    return c.json({ ok: true });
  });

  // =============================================
  // NEW ENDPOINTS — CLI parity
  // =============================================

  // --- Book Delete ---

  app.delete("/api/v1/books/:id", async (c) => {
    const id = c.req.param("id");
    const bookDir = state.bookDir(id);
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      // 中止该书籍所有正在运行的操作与确认任务，再加锁删除目录与残留草稿/任务快照。
      const { snapshots } = await listStudioTaskSnapshots(root).catch(() => ({ snapshots: [] as ReadonlyArray<StudioTaskSnapshot>, errors: [] }));
      const matchingTasks = snapshots.filter((snap) => resolveTaskBookId(snap) === id);
      for (const snap of matchingTasks) {
        const controller = activeConfirmedTasks.get(snap.execution.id) ?? activeOperationTasks.get(snap.execution.id);
        controller?.abort();
      }
      const activeOpTaskId = activeBookOperations.get(id);
      if (activeOpTaskId) activeOperationTasks.get(activeOpTaskId)?.abort();

      releaseLock = await state.acquireBookLock(id);
      await rm(bookDir, { recursive: true, force: true });
      await rm(join(root, ".inkos", "desktop-drafts", id), { recursive: true, force: true }).catch(() => undefined);
      bookCreateStatus.delete(id);
      bookSummaryCache.invalidate(id);
      await Promise.all(matchingTasks.map((snap) => deleteStudioTaskSnapshot(root, snap.sessionId).catch(() => undefined)));
      broadcast("book:deleted", { bookId: id });
      return c.json({ ok: true, bookId: id });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const busy = /BookWriteLockError|BOOK_BUSY|is locked by an active/i.test(message);
      return c.json({ error: message }, busy ? 409 : 500);
    } finally {
      await releaseLock?.().catch(() => undefined);
    }
  });

  // --- Book Update ---

  app.put("/api/v1/books/:id", async (c) => {
    const id = c.req.param("id");
    const updates = await c.req.json<{
      chapterWordCount?: number;
      targetChapters?: number;
      status?: string;
      language?: string;
    }>().catch(() => ({} as { chapterWordCount?: number; targetChapters?: number; status?: string; language?: string }));
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await state.acquireBookLock(id);
      const book = await state.loadBookConfig(id);
      const updated = {
        ...book,
        ...(updates.chapterWordCount !== undefined ? { chapterWordCount: Number(updates.chapterWordCount) } : {}),
        ...(updates.targetChapters !== undefined ? { targetChapters: Number(updates.targetChapters) } : {}),
        ...(updates.status !== undefined ? { status: updates.status as typeof book.status } : {}),
        ...(updates.language !== undefined ? { language: updates.language as "zh" | "en" } : {}),
        updatedAt: new Date().toISOString(),
      };
      await state.saveBookConfig(id, updated);
      bookSummaryCache.invalidate(id);
      broadcast("book:updated", { bookId: id, book: updated });
      return c.json({ ok: true, book: updated });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const busy = /BookWriteLockError|BOOK_BUSY|is locked by an active/i.test(message);
      return c.json({ error: message }, busy ? 409 : 500);
    } finally {
      await releaseLock?.().catch(() => undefined);
    }
  });

  // --- Write Rewrite (specific chapter) ---

  app.post("/api/v1/books/:id/rewrite/:chapter", async (c) => {
    const id = c.req.param("id");
    const chapterNum = parseInt(c.req.param("chapter"), 10);
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const body: { brief?: string } = await c.req
      .json<{ brief?: string }>()
      .catch(() => ({}));

    broadcast("rewrite:start", { bookId: id, chapter: chapterNum });
    try {
      if (Object.prototype.hasOwnProperty.call(body, "brief")) {
        await saveChapterUserBrief(state.bookDir(id), chapterNum, body.brief ?? "");
      }
      const bookDir = state.bookDir(id);
      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir).catch(() => [] as string[]);
      const paddedNum = String(chapterNum).padStart(4, "0");
      const match = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
      const chapterFilePath = match ? join(chaptersDir, match) : undefined;
      const beforeContent = chapterFilePath ? await readFile(chapterFilePath, "utf-8").catch(() => undefined) : undefined;
      const book = await state.loadBookConfig(id).catch(() => null);
      const lang = await currentProjectLanguage();
      let model: string | undefined;
      let service: string | undefined;
      try {
        const cfg = await loadCurrentProjectConfig();
        model = cfg.llm.model;
        service = (cfg.llm as unknown as { service?: string }).service ?? cfg.llm.provider;
      } catch { /* 使用默认元数据 */ }
      const taskId = `rewrite-${id}-${chapterNum}-${randomUUID().slice(0, 8)}`;
      const opSessionId = `op:${taskId}`;
      let progressSink: ((progress: { status?: string; elapsedMs?: number; totalChars?: number }) => void) | null = null;
      const pipeline = new PipelineRunner(await buildPipelineConfig({
        externalContext: body.brief,
        revisionGate: "always",
        bookIdForSettings: id,
        sessionIdForSSE: opSessionId,
        executionIdForSSE: taskId,
        onStreamProgressExtra: (progress) => progressSink?.(progress),
      }));
      let result: Awaited<ReturnType<PipelineRunner["reviseDraft"]>> | undefined;
      const outcome = await runTrackedOperation({
        id: taskId,
        sessionId: opSessionId,
        tool: "rewrite",
        agent: "reviser",
        label: `重写第 ${chapterNum} 章`,
        requestedIntent: "edit_artifact",
        bookId: id,
        ...(book?.title ? { bookTitle: book.title } : {}),
        instruction: `重写第 ${chapterNum} 章`,
        actionPayload: { chapterNumber: chapterNum, rewrite: { ...(body.brief ? { brief: body.brief } : {}) } },
        args: { bookId: id, chapter: chapterNum },
        stages: (pipelineStages("reviser", lang) ?? []).map((label) => ({ label, status: "pending" as const })),
        ...(model ? { model } : {}),
        ...(service ? { service } : {}),
        onProgressSink: (sink) => { progressSink = sink; },
        run: async (signal) => {
          result = await pipeline.runWithAgentContext({ signal }, () => pipeline.reviseDraft(id, chapterNum, "rework"));
          if (signal.aborted) throw new Error("Task aborted");
          const afterContent = chapterFilePath ? await readFile(chapterFilePath, "utf-8").catch(() => undefined) : undefined;
          const diffArtifact: StudioTaskArtifact | undefined = beforeContent !== undefined && afterContent !== undefined
            ? {
                id: `diff:${chapterNum}`,
                kind: "diff",
                title: pick(lang, `第 ${chapterNum} 章重写对比`, `Chapter ${chapterNum} rewrite diff`),
                chapterNumber: chapterNum,
                state: "saved",
                beforeContent,
                afterContent,
                chars: afterContent.length,
                updatedAt: Date.now(),
              }
            : undefined;
          const resultMeta = result as typeof result & { truncated?: boolean; stopReason?: string; reasoningEffort?: string; usage?: unknown; tokenUsage?: unknown };
          const usage = normalizeTaskUsage(resultMeta.usage ?? resultMeta.tokenUsage);
          broadcast("rewrite:complete", {
            bookId: id,
            chapterNumber: result.chapterNumber,
            wordCount: result.wordCount,
            status: result.status,
          });
          return {
            text: `第 ${chapterNum} 章重写完成（${result.wordCount} 字）`,
            checkpointLabel: `第 ${chapterNum} 章重写稿已保存`,
            ...(usage ? { usage } : {}),
            ...(resultMeta.truncated !== undefined ? { truncated: resultMeta.truncated } : {}),
            ...(resultMeta.stopReason ? { stopReason: resultMeta.stopReason } : {}),
            ...(resultMeta.reasoningEffort ? { reasoningEffort: resultMeta.reasoningEffort } : {}),
            ...(diffArtifact ? { artifacts: [diffArtifact] } : {}),
          };
        },
      });
      if (outcome.status !== "completed" || !result) {
        if (outcome.status !== "cancelled") broadcast("rewrite:error", { bookId: id, error: outcome.error ?? "重写失败" });
        return c.json({ error: outcome.error ?? "重写未完成", ...(outcome.status === "cancelled" ? { cancelled: true } : {}) }, outcome.status === "cancelled" ? 409 : 500);
      }
      return c.json({ status: "complete", bookId: id, chapter: chapterNum, result });
    } catch (e) {
      broadcast("rewrite:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/books/:id/resync/:chapter", async (c) => {
    const id = c.req.param("id");
    const chapterNum = parseInt(c.req.param("chapter"), 10);
    const body: { brief?: string } = await c.req
      .json<{ brief?: string }>()
      .catch(() => ({}));
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }
    const opKey = `resync-${randomUUID()}`;
    activeBookOperations.set(id, opKey);
    try {
      const pipeline = new PipelineRunner(await buildPipelineConfig({
        externalContext: body.brief,
        bookIdForSettings: id,
      }));
      const result = await pipeline.resyncChapterArtifacts(id, chapterNum);
      bookSummaryCache.invalidate(id);
      broadcast("resync:complete", { bookId: id, chapter: chapterNum });
      return c.json(result);
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    } finally {
      if (activeBookOperations.get(id) === opKey) activeBookOperations.delete(id);
    }
  });

  // --- Detect All chapters ---

  app.post("/api/v1/books/:id/detect-all", async (c) => {
    const id = c.req.param("id");
    const bookDir = state.bookDir(id);

    try {
      const chaptersDir = join(bookDir, "chapters");
      const files = await readdir(chaptersDir);
      const mdFiles = files.filter((f) => f.endsWith(".md") && /^\d{4}/.test(f)).sort();
      const { analyzeAITells } = await import("@actalk/inkos-core");

      const results = await Promise.all(
        mdFiles.map(async (f) => {
          const num = parseInt(f.slice(0, 4), 10);
          const content = await readFile(join(chaptersDir, f), "utf-8");
          const result = analyzeAITells(content);
          return { chapterNumber: num, filename: f, ...result };
        }),
      );
      return c.json({ bookId: id, results });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Detect Stats ---

  app.get("/api/v1/books/:id/detect/stats", async (c) => {
    const id = c.req.param("id");
    try {
      const { loadDetectionHistory, analyzeDetectionInsights } = await import("@actalk/inkos-core");
      const bookDir = state.bookDir(id);
      const history = await loadDetectionHistory(bookDir);
      const insights = analyzeDetectionInsights(history);
      return c.json(insights);
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Genre Create ---

  app.post("/api/v1/genres/create", async (c) => {
    const body = await c.req.json<{
      id: string; name: string; language?: string;
      chapterTypes?: string[]; fatigueWords?: string[];
      numericalSystem?: boolean; powerScaling?: boolean; eraResearch?: boolean;
      pacingRule?: string; satisfactionTypes?: string[]; auditDimensions?: number[];
      body?: string;
    }>();

    if (!body.id || !body.name) {
      return c.json({ error: "id and name are required" }, 400);
    }
    if (/[/\\\0]/.test(body.id) || body.id.includes("..")) {
      throw new ApiError(400, "INVALID_GENRE_ID", `Invalid genre ID: "${body.id}"`);
    }

    const { writeFile: writeFileFs, mkdir: mkdirFs } = await import("node:fs/promises");
    const genresDir = join(root, "genres");
    await mkdirFs(genresDir, { recursive: true });

    const frontmatter = [
      "---",
      `name: ${yamlScalar(body.name)}`,
      `id: ${yamlScalar(body.id)}`,
      `language: ${yamlScalar(body.language ?? "zh")}`,
      `chapterTypes: ${JSON.stringify(body.chapterTypes ?? [])}`,
      `fatigueWords: ${JSON.stringify(body.fatigueWords ?? [])}`,
      `numericalSystem: ${body.numericalSystem ?? false}`,
      `powerScaling: ${body.powerScaling ?? false}`,
      `eraResearch: ${body.eraResearch ?? false}`,
      `pacingRule: ${yamlScalar(body.pacingRule ?? "")}`,
      `satisfactionTypes: ${JSON.stringify(body.satisfactionTypes ?? [])}`,
      `auditDimensions: ${JSON.stringify(body.auditDimensions ?? [])}`,
      "---",
      "",
      body.body ?? "",
    ].join("\n");

    await writeFileFs(join(genresDir, `${body.id}.md`), frontmatter, "utf-8");
    return c.json({ ok: true, id: body.id });
  });

  // --- Genre Edit ---

  app.put("/api/v1/genres/:id", async (c) => {
    const genreId = c.req.param("id");
    if (/[/\\\0]/.test(genreId) || genreId.includes("..")) {
      throw new ApiError(400, "INVALID_GENRE_ID", `Invalid genre ID: "${genreId}"`);
    }

    const body = await c.req.json<{ profile: Record<string, unknown>; body: string }>();
    const { writeFile: writeFileFs, mkdir: mkdirFs } = await import("node:fs/promises");
    const genresDir = join(root, "genres");
    await mkdirFs(genresDir, { recursive: true });

    const p = body.profile;
    const frontmatter = [
      "---",
      `name: ${yamlScalar(p.name ?? genreId)}`,
      `id: ${yamlScalar(p.id ?? genreId)}`,
      `language: ${yamlScalar(p.language ?? "zh")}`,
      `chapterTypes: ${JSON.stringify(p.chapterTypes ?? [])}`,
      `fatigueWords: ${JSON.stringify(p.fatigueWords ?? [])}`,
      `numericalSystem: ${p.numericalSystem ?? false}`,
      `powerScaling: ${p.powerScaling ?? false}`,
      `eraResearch: ${p.eraResearch ?? false}`,
      `pacingRule: ${yamlScalar(p.pacingRule ?? "")}`,
      `satisfactionTypes: ${JSON.stringify(p.satisfactionTypes ?? [])}`,
      `auditDimensions: ${JSON.stringify(p.auditDimensions ?? [])}`,
      "---",
      "",
      body.body ?? "",
    ].join("\n");

    await writeFileFs(join(genresDir, `${genreId}.md`), frontmatter, "utf-8");
    return c.json({ ok: true, id: genreId });
  });

  // --- Genre Delete (project-level only) ---

  app.delete("/api/v1/genres/:id", async (c) => {
    const genreId = c.req.param("id");
    if (/[/\\\0]/.test(genreId) || genreId.includes("..")) {
      throw new ApiError(400, "INVALID_GENRE_ID", `Invalid genre ID: "${genreId}"`);
    }

    const filePath = join(root, "genres", `${genreId}.md`);
    try {
      const { rm } = await import("node:fs/promises");
      await rm(filePath);
      return c.json({ ok: true, id: genreId });
    } catch (e) {
      return c.json({ error: `Genre "${genreId}" not found in project` }, 404);
    }
  });

  // --- Style Analyze ---

  app.post("/api/v1/style/analyze", async (c) => {
    const { text, sourceName } = await c.req.json<{ text: string; sourceName: string }>();
    if (!text?.trim()) return c.json({ error: "text is required" }, 400);

    try {
      const { analyzeStyle } = await import("@actalk/inkos-core");
      const profile = analyzeStyle(text, sourceName ?? "unknown");
      return c.json(profile);
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Style Import to Book ---

  app.post("/api/v1/books/:id/style/import", async (c) => {
    const id = c.req.param("id");
    const { text, sourceName } = await c.req.json<{ text: string; sourceName: string }>().catch(() => ({ text: "", sourceName: "unknown" }));
    if (!text?.trim()) return c.json({ error: "text is required" }, 400);
    if (activeBookOperations.has(id)) {
      return c.json({ error: { code: "BOOK_BUSY", message: `作品 "${id}" 已有任务在运行，请等待完成或先停止。` } }, 409);
    }

    broadcast("style:start", { bookId: id });
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      releaseLock = await state.acquireBookLock(id);
      const pipeline = new PipelineRunner(await buildPipelineConfig({ bookIdForSettings: id }));
      const result = await pipeline.generateStyleGuide(id, text, sourceName ?? "unknown");
      bookSummaryCache.invalidate(id);
      broadcast("style:complete", { bookId: id });
      return c.json({ ok: true, result });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      broadcast("style:error", { bookId: id, error: message });
      const busy = /BookWriteLockError|BOOK_BUSY|is locked by an active/i.test(message);
      return c.json({ error: message }, busy ? 409 : 500);
    } finally {
      await releaseLock?.().catch(() => undefined);
    }
  });

  // --- Import Chapters ---

  app.post("/api/v1/books/:id/import/chapters", async (c) => {
    const id = c.req.param("id");
    const { text, splitRegex } = await c.req.json<{ text: string; splitRegex?: string }>();
    if (!text?.trim()) return c.json({ error: "text is required" }, 400);

    broadcast("import:start", { bookId: id, type: "chapters" });
    try {
      const { splitChapters } = await import("@actalk/inkos-core");
      const chapters = [...splitChapters(text, splitRegex)];

      const pipeline = new PipelineRunner(await buildPipelineConfig());
      const result = await pipeline.importChapters({ bookId: id, chapters });
      broadcast("import:complete", { bookId: id, type: "chapters", count: result.importedCount });
      return c.json(result);
    } catch (e) {
      broadcast("import:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Import Canon ---

  app.post("/api/v1/books/:id/import/canon", async (c) => {
    const id = c.req.param("id");
    const { fromBookId } = await c.req.json<{ fromBookId: string }>();
    if (!fromBookId) return c.json({ error: "fromBookId is required" }, 400);

    broadcast("import:start", { bookId: id, type: "canon" });
    try {
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      await pipeline.importCanon(id, fromBookId);
      broadcast("import:complete", { bookId: id, type: "canon" });
      return c.json({ ok: true });
    } catch (e) {
      broadcast("import:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  app.post("/api/v1/import/canon/upload", async (c) => {
    const body: { filename?: string; dataUrl?: string } = await c.req.json().catch(() => ({}));
    const result = await storeProjectUpload(root, body, {
      scope: "canon",
      fallbackName: "canon-source",
      maxBytes: MAX_CANON_UPLOAD_BYTES,
      errorCode: "INVALID_CANON_UPLOAD",
    });
    return c.json(result);
  });

  app.post("/api/v1/books/:id/import/canon-file", async (c) => {
    const id = c.req.param("id");
    const body: { filePath?: string; filename?: string } = await c.req.json().catch(() => ({}));
    if (!body.filePath?.trim()) return c.json({ error: "filePath is required" }, 400);

    broadcast("import:start", { bookId: id, type: "canon-file" });
    try {
      await state.loadBookConfig(id);
      const material = await ingestMaterial(root, {
        sourceKind: "file",
        filePath: body.filePath,
        filename: body.filename,
        title: body.filename?.replace(/\.[^.]+$/u, ""),
        purpose: "reference",
      });
      const sourceText = await readFile(join(root, material.markdownPath), "utf-8");
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      await pipeline.importFanficCanon(id, sourceText, material.title, "canon");
      broadcast("import:complete", { bookId: id, type: "canon-file", materialId: material.id });
      return c.json({ ok: true, material });
    } catch (error) {
      broadcast("import:error", { bookId: id, type: "canon-file", error: String(error) });
      return c.json({ error: String(error) }, 500);
    }
  });

  // --- Fanfic Init ---

  app.post("/api/v1/fanfic/init", async (c) => {
    const body = await c.req.json<{
      title: string; sourceText: string; sourceName?: string;
      mode?: string; genre?: string; platform?: string;
      targetChapters?: number; chapterWordCount?: number; language?: string;
    }>();
    if (!body.title || !body.sourceText) {
      return c.json({ error: "title and sourceText are required" }, 400);
    }

    const now = new Date().toISOString();
    const bookId = deriveBookIdFromTitle(body.title);
    if (!bookId || !isSafeBookId(bookId)) {
      return c.json({ error: "Could not derive a valid book id from title" }, 400);
    }

    const bookConfig = {
      id: bookId,
      title: body.title,
      platform: (body.platform ?? "other") as "other",
      genre: (body.genre ?? "other") as "xuanhuan",
      status: "outlining" as const,
      targetChapters: body.targetChapters ?? 100,
      chapterWordCount: body.chapterWordCount ?? 3000,
      fanficMode: (body.mode ?? "canon") as "canon",
      ...(body.language ? { language: body.language as "zh" | "en" } : {}),
      createdAt: now,
      updatedAt: now,
    };

    broadcast("fanfic:start", { bookId, title: body.title });
    try {
      const taskId = `fanfic-${randomUUID()}`;
      const sessionId = `op:${taskId}`;
      const pipeline = new PipelineRunner(await buildPipelineConfig({ sessionIdForSSE: sessionId, executionIdForSSE: taskId }));
      const result = await runTrackedOperation({
        id: taskId, sessionId, tool: "fanfic_init", label: "同人创作", requestedIntent: "fanfic_init",
        bookId, bookTitle: body.title, instruction: body.title, actionPayload: { fanficCreate: body },
        run: async (signal) => {
          await pipeline.runWithAgentContext({ signal }, () => pipeline.initFanficBook(bookConfig, body.sourceText, body.sourceName ?? "source", (body.mode ?? "canon") as "canon"));
          return { text: `同人作品《${body.title}》已创建`, checkpointLabel: "作品已保存" };
        },
      });
      if (result.status !== "completed") throw new Error(result.error ?? "Fanfiction creation failed");
      broadcast("fanfic:complete", { bookId });
      return c.json({ ok: true, bookId });
    } catch (e) {
      broadcast("fanfic:error", { bookId, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Fanfic Show (read canon) ---

  app.get("/api/v1/books/:id/fanfic", async (c) => {
    const id = c.req.param("id");
    const bookDir = state.bookDir(id);
    try {
      const content = await readFile(join(bookDir, "story", "fanfic_canon.md"), "utf-8");
      return c.json({ bookId: id, content });
    } catch {
      return c.json({ bookId: id, content: null });
    }
  });

  // --- Fanfic Refresh ---

  app.post("/api/v1/books/:id/fanfic/refresh", async (c) => {
    const id = c.req.param("id");
    const { sourceText, sourceName } = await c.req.json<{ sourceText: string; sourceName?: string }>();
    if (!sourceText?.trim()) return c.json({ error: "sourceText is required" }, 400);

    broadcast("fanfic:refresh:start", { bookId: id });
    try {
      const book = await state.loadBookConfig(id);
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      await pipeline.importFanficCanon(id, sourceText, sourceName ?? "source", (book.fanficMode ?? "canon") as "canon");
      broadcast("fanfic:refresh:complete", { bookId: id });
      return c.json({ ok: true });
    } catch (e) {
      broadcast("fanfic:refresh:error", { bookId: id, error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Side-story (番外) init: companion book inheriting a parent's canon ---

  app.post("/api/v1/spinoff/init", async (c) => {
    const body = await c.req.json<{
      title: string; parentBookId: string; direction?: string;
      genre?: string; platform?: string;
      targetChapters?: number; chapterWordCount?: number; language?: string;
    }>();
    if (!body.title?.trim() || !body.parentBookId?.trim()) {
      return c.json({ error: "title and parentBookId are required" }, 400);
    }
    let parent;
    try {
      parent = await state.loadBookConfig(body.parentBookId);
    } catch {
      return c.json({ error: `Parent book "${body.parentBookId}" not found` }, 404);
    }
    const language = (body.language ?? parent.language) as "zh" | "en" | undefined;
    const now = new Date().toISOString();
    const bookConfig = buildStudioBookConfig({
      title: body.title,
      genre: body.genre ?? parent.genre ?? "other",
      platform: body.platform ?? parent.platform,
      targetChapters: body.targetChapters ?? parent.targetChapters,
      chapterWordCount: body.chapterWordCount ?? parent.chapterWordCount,
      ...(language ? { language } : {}),
    }, now);
    const bookId = bookConfig.id;
    if (!bookId || !isSafeBookId(bookId)) {
      return c.json({ error: "Could not derive a valid book id from title" }, 400);
    }
    if (await completeBookExists(state.bookDir(bookId))) {
      return c.json({ error: `Book "${bookId}" already exists` }, 409);
    }
    if (bookCreateStatus.get(bookId)?.status === "creating" || activeBookOperations.has(bookId)) {
      return c.json({ error: `Book "${bookId}" is already being created` }, 409);
    }
    broadcast("spinoff:start", { bookId, title: body.title, parentBookId: body.parentBookId });
    bookCreateStatus.set(bookId, { status: "creating" });
    const lang = await currentProjectLanguage();
    const taskId = `spinoff-${bookId}-${randomUUID().slice(0, 8)}`;
    const opSessionId = `op:${taskId}`;
    const pipeline = new PipelineRunner(await buildPipelineConfig({
      bookIdForSettings: bookId,
      sessionIdForSSE: opSessionId,
      executionIdForSSE: taskId,
    }));
    void runTrackedOperation({
      id: taskId,
      sessionId: opSessionId,
      tool: "spinoff_create",
      agent: "architect",
      label: `创建番外《${body.title}》`,
      requestedIntent: "spinoff_create",
      bookId,
      bookTitle: body.title,
      instruction: `基于《${parent.title}》创建番外《${body.title}》`,
      actionPayload: { spinoffCreate: body },
      args: { bookId, parentBookId: body.parentBookId },
      stages: (pipelineStages("architect", lang) ?? []).map((label) => ({ label, status: "pending" as const })),
      run: async (signal) => {
        await pipeline.runWithAgentContext({ signal }, () => pipeline.initSpinoffBook(bookConfig, body.parentBookId, body.direction));
        if (signal.aborted) throw new Error("Task aborted");
        const book = await loadStudioBookListSummary(state, bookId).catch(() => undefined);
        bookCreateStatus.delete(bookId);
        broadcast("spinoff:complete", { bookId });
        broadcast("book:created", { bookId, ...(book ? { book } : {}) });
        return { text: `番外《${body.title}》创建完成`, checkpointLabel: "番外书籍已写入磁盘" };
      },
    }).then((outcome) => {
      if (outcome.status === "completed") return;
      const error = outcome.error ?? "番外创建失败";
      bookCreateStatus.set(bookId, { status: "error", error });
      broadcast("spinoff:error", { bookId, error, ...(outcome.status === "cancelled" ? { cancelled: true } : {}) });
      broadcast("book:error", { bookId, error, ...(outcome.status === "cancelled" ? { cancelled: true } : {}) });
    }).catch(ignoreRejection);
    return c.json({ status: "creating", bookId, taskId });
  });

  // --- Imitation (仿写) init: original story imitating a reference work's style ---

  app.post("/api/v1/imitation/init", async (c) => {
    const body = await c.req.json<{
      title: string; referenceText: string; storyIdea: string; sourceName?: string;
      genre?: string; platform?: string;
      targetChapters?: number; chapterWordCount?: number; language?: string;
    }>();
    if (!body.title?.trim() || !body.referenceText?.trim() || !body.storyIdea?.trim()) {
      return c.json({ error: "title, referenceText and storyIdea are required" }, 400);
    }
    const now = new Date().toISOString();
    const bookConfig = buildStudioBookConfig({
      title: body.title,
      genre: body.genre ?? "other",
      platform: body.platform,
      targetChapters: body.targetChapters,
      chapterWordCount: body.chapterWordCount,
      ...(body.language ? { language: body.language as "zh" | "en" } : {}),
    }, now);
    const bookId = bookConfig.id;
    if (!bookId || !isSafeBookId(bookId)) {
      return c.json({ error: "Could not derive a valid book id from title" }, 400);
    }
    if (await completeBookExists(state.bookDir(bookId))) {
      return c.json({ error: `Book "${bookId}" already exists` }, 409);
    }
    if (bookCreateStatus.get(bookId)?.status === "creating" || activeBookOperations.has(bookId)) {
      return c.json({ error: `Book "${bookId}" is already being created` }, 409);
    }
    broadcast("imitation:start", { bookId, title: body.title });
    bookCreateStatus.set(bookId, { status: "creating" });
    const lang = await currentProjectLanguage();
    const taskId = `imitation-${bookId}-${randomUUID().slice(0, 8)}`;
    const opSessionId = `op:${taskId}`;
    const pipeline = new PipelineRunner(await buildPipelineConfig({
      bookIdForSettings: bookId,
      sessionIdForSSE: opSessionId,
      executionIdForSSE: taskId,
    }));
    void runTrackedOperation({
      id: taskId,
      sessionId: opSessionId,
      tool: "imitation_create",
      agent: "architect",
      label: `创建仿写《${body.title}》`,
      requestedIntent: "style_imitation",
      bookId,
      bookTitle: body.title,
      instruction: body.storyIdea,
      actionPayload: { imitationCreate: body },
      args: { bookId },
      stages: (pipelineStages("architect", lang) ?? []).map((label) => ({ label, status: "pending" as const })),
      run: async (signal) => {
        await pipeline.runWithAgentContext({ signal }, () => pipeline.initImitationBook(bookConfig, body.referenceText, body.storyIdea, body.sourceName));
        if (signal.aborted) throw new Error("Task aborted");
        const book = await loadStudioBookListSummary(state, bookId).catch(() => undefined);
        bookCreateStatus.delete(bookId);
        broadcast("imitation:complete", { bookId });
        broadcast("book:created", { bookId, ...(book ? { book } : {}) });
        return { text: `仿写《${body.title}》创建完成`, checkpointLabel: "仿写书籍已写入磁盘" };
      },
    }).then((outcome) => {
      if (outcome.status === "completed") return;
      const error = outcome.error ?? "仿写创建失败";
      bookCreateStatus.set(bookId, { status: "error", error });
      broadcast("imitation:error", { bookId, error, ...(outcome.status === "cancelled" ? { cancelled: true } : {}) });
      broadcast("book:error", { bookId, error, ...(outcome.status === "cancelled" ? { cancelled: true } : {}) });
    }).catch(ignoreRejection);
    return c.json({ status: "creating", bookId, taskId });
  });

  // --- Radar Scan ---

  app.post("/api/v1/radar/scan", async (c) => {
    broadcast("radar:start", {});
    try {
      const pipeline = new PipelineRunner(await buildPipelineConfig());
      const result = await pipeline.runRadar();
      await saveRadarScan(root, result);
      broadcast("radar:complete", { result });
      return c.json(result);
    } catch (e) {
      broadcast("radar:error", { error: String(e) });
      return c.json({ error: String(e) }, 500);
    }
  });

  app.get("/api/v1/radar/history", async (c) => {
    try {
      const items = await loadRadarHistory(root);
      return c.json({ items });
    } catch (e) {
      return c.json({ error: String(e) }, 500);
    }
  });

  // --- Doctor (environment health check) ---

  app.get("/api/v1/doctor", async (c) => {
    const { existsSync } = await import("node:fs");
    const { GLOBAL_ENV_PATH } = await import("@actalk/inkos-core");

    const checks = {
      inkosJson: existsSync(join(root, "inkos.json")),
      projectEnv: existsSync(join(root, ".env")),
      globalEnv: existsSync(GLOBAL_ENV_PATH),
      booksDir: existsSync(join(root, "books")),
      llmConnected: false,
      bookCount: 0,
    };

    try {
      const books = await state.listBooks();
      checks.bookCount = books.length;
    } catch { /* ignore */ }

    if (overrides.desktop) {
      const config = await loadCurrentProjectConfig({ requireApiKey: false }).catch(() => null);
      const llmConfigured = Boolean(config && (config.llm.apiKey || isLocalAgentServiceId(config.llm.service) || isApiKeyOptionalForEndpoint(config.llm)));
      return c.json({ ...checks, llmConfigured });
    }

    try {
      const currentConfig = await loadCurrentProjectConfig({ requireApiKey: false });
      const service = currentConfig.llm.service ?? currentConfig.llm.provider;
      // Hard overall budget so the diagnostics page never hangs on a slow /
      // rate-limited upstream — if we can't confirm connectivity quickly, report
      // it as not-connected rather than spinning.
      const probe = await withTimeout(
        probeServiceCapabilities({
          root,
          service,
          apiKey: currentConfig.llm.apiKey,
          baseUrl: currentConfig.llm.baseUrl,
          preferredApiFormat: currentConfig.llm.apiFormat,
          preferredStream: currentConfig.llm.stream,
          preferredModel: currentConfig.llm.model,
          proxyUrl: currentConfig.llm.proxyUrl,
          language: normalizeStudioLanguage(currentConfig.language),
        }),
        DOCTOR_LLM_PROBE_BUDGET_MS,
        "doctor llm probe",
      );
      checks.llmConnected = probe.ok;
    } catch { /* slow/unreachable upstream — leave llmConnected false */ }

    return c.json(checks);
  });

  const isV2Film = (id: string) => access(join(root, "works", id, "source", "story-graph.json")).then(() => true, () => false);
  const readFilmGraph = async (id: string): ReturnType<typeof loadStoryGraph> => {
    const graph = await loadV2StoryGraph(root, id);
    if (!graph) return loadStoryGraph(root, id);
    return {
      ...graph,
      characters: graph.characters.map((character) => {
        const role = character.role;
        return { ...character, role: role === "protagonist" || role === "antagonist" || role === "support" ? role : "other" };
      }),
      nodes: graph.nodes.map((node) => ({ ...node, choices: node.choices.map((choice) => {
        const weight = choice.weight;
        return { ...choice, weight: weight === "light" || weight === "heavy" || weight === "critical" ? weight : undefined };
      }) })),
      variables: graph.variables.flatMap((variable) => {
        const type = variable.type;
        return type === "item" || type === "flag" || type === "relationship" || type === "counter"
          ? [{ ...variable, type }] : [];
      }),
      endings: graph.endings.map((ending) => {
        const type = ending.type;
        return { ...ending, type: type === "good" || type === "bad" || type === "secret" ? type : "neutral" };
      }),
    };
  };
  const isV2Translation = (id: string) => access(join(root, "works", id, "source", "manifest.json")).then(() => true, () => false);

  app.get("/api/v1/interactive-films", async (c) => {
    const filmsDir = join(root, "interactive-films");
    let entries: string[] = [];
    try {
      const dirents = await readdir(filmsDir, { withFileTypes: true });
      entries = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const works = await listWorkManifests(root);
    for (const work of works) if (work.profileId === "interactive-film") entries.push(work.id);
    const films: Array<{ projectId: string; title: string }> = [];
    for (const projectId of new Set(entries)) {
      if (!isSafeBookId(projectId)) continue;
      try {
        const graph = await readFilmGraph(projectId);
        if (graph) films.push({ projectId, title: graph.title || projectId });
      } catch { /* skip dirs without valid story-graph */ }
    }
    films.sort((a, b) => a.title.localeCompare(b.title, "zh"));
    return c.json({ films });
  });

  app.get("/api/v1/translations", async (c) => {
    const translationsDir = join(root, "translations");
    let entries: string[] = [];
    try {
      const dirents = await readdir(translationsDir, { withFileTypes: true });
      entries = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const works = await listWorkManifests(root);
    for (const work of works) if (work.profileId === "translation") entries.push(work.id);
    const translations: Array<{ projectId: string; title: string; sourceLanguage: string; targetLanguage: string; chapters: number }> = [];
    for (const projectId of new Set(entries)) {
      if (!isSafeBookId(projectId)) continue;
      try {
        const readManifest = await isV2Translation(projectId) ? loadV2Translation : loadTranslationManifest;
        const manifest = await readManifest(root, projectId);
        translations.push({
          projectId,
          title: manifest.title,
          sourceLanguage: manifest.sourceLanguage,
          targetLanguage: manifest.targetLanguage,
          chapters: manifest.chapters.length,
        });
      } catch {
        // Skip dirs without a valid translation manifest.
      }
    }
    translations.sort((a, b) => b.projectId.localeCompare(a.projectId));
    return c.json({ translations });
  });

  app.post("/api/v1/translations/upload", async (c) => {
    const body: { filename?: string; dataUrl?: string } = await c.req.json().catch(() => ({}));
    const result = await storeTranslationUpload(root, body);
    return c.json(result);
  });

  app.post("/api/v1/translations/create", async (c) => {
    const body: {
      filePath?: string;
      sourceLanguage?: string;
      targetLanguage?: string;
      title?: string;
      segmentMaxChars?: number;
    } = await c.req.json().catch(() => ({}));
    if (!body.filePath?.trim()) {
      return c.json({ error: { code: "MISSING_FILE_PATH", message: "filePath is required" } }, 400);
    }
    if (!body.sourceLanguage?.trim() || !body.targetLanguage?.trim()) {
      return c.json({ error: { code: "MISSING_LANGUAGES", message: "sourceLanguage and targetLanguage are required" } }, 400);
    }
    const result = await createV2Translation(root, {
      filePath: body.filePath,
      sourceLanguage: body.sourceLanguage,
      targetLanguage: body.targetLanguage,
      title: body.title,
      segmentMaxChars: body.segmentMaxChars,
    });
    return c.json({
      ...result,
      projectId: result.manifest.id,
      title: result.manifest.title,
    });
  });

  app.get("/api/v1/translations/:id", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid translation id: ${id}` } }, 400);
    }
    try {
      const v2 = await isV2Translation(id);
      const manifest = await (v2 ? loadV2Translation : loadTranslationManifest)(root, id);
      const readChapter = v2 ? loadV2TranslationChapter : loadTranslationChapter;
      const reportPath = v2 ? join(root, "works", id, "source", "review-report.md") : join(root, "translations", id, "review-report.md");
      const report = await readFile(reportPath, "utf-8").catch(() => "");
      const chapters = await Promise.all(manifest.chapters.map(async (chapter) => {
        const source = await readChapter(root, chapter.sourcePath);
        const translated = await readChapter(root, chapter.translatedPath).catch(() => ({
          ...source,
          segments: [],
        }));
        const targets = new Map(translated.segments.map((segment) => [segment.index, segment]));
        return {
          number: chapter.number,
          title: chapter.title,
          status: "status" in chapter ? chapter.status : chapter.reviewSummary ? "reviewed"
            : chapter.translatedSegments === chapter.segmentCount ? "translated" : "pending",
          segments: source.segments.map((segment) => ({
            index: segment.index,
            source: segment.source,
            target: targets.get(segment.index)?.target ?? "",
            notes: targets.get(segment.index)?.notes ?? "",
          })),
        };
      }));
      return c.json({ manifest, report, chapters });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return c.json({ error: { code: "NOT_FOUND", message: `translation project not found for ${id}` } }, 404);
      }
      throw error;
    }
  });

  app.post("/api/v1/translations/:id/run", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid translation id: ${id}` } }, 400);
    }
    const body: { batchSize?: number; maxTokens?: number; background?: boolean } = await c.req.json().catch(() => ({}));
    try {
      const currentConfig = await loadCurrentProjectConfig();
      const v2 = await isV2Translation(id);
      const configuredSkills = await loadAvailableAgentSkills({ projectRoot: root });
      const activatedSkills = resolveProductionSkillActivations(configuredSkills.skills, "translation");
      const run = (signal: AbortSignal, onProgress?: Parameters<typeof runV2Translation>[2]["onProgress"]) => {
        const config = { client: createLLMClient(currentConfig.llm), model: currentConfig.llm.model,
          maxTokens: body.maxTokens, activatedSkills, signal };
        const parameters = { batchSize: body.batchSize, onProgress };
        return v2 ? runV2Translation(root, id, { ...parameters, model: createV2TranslationModel(config) })
          : runTranslationProject(root, id, { ...parameters, model: createLLMTranslationModel(config) });
      };
      if (body.background === true) {
        const manifest = await (v2 ? loadV2Translation : loadTranslationManifest)(root, id);
        if (activeBookOperations.has(`translation:${id}`)) {
          return c.json({ error: { code: "TASK_ALREADY_RUNNING", message: "该翻译任务正在执行。" } }, 409);
        }
        const taskId = `translation-${randomUUID()}`;
        let reportProgress: Parameters<typeof runV2Translation>[2]["onProgress"];
        let acknowledge: () => void = () => undefined;
        const started = new Promise<Response>((resolveResponse) => {
          acknowledge = () => resolveResponse(c.json({ accepted: true, taskId }, 202));
        });
        const completion = runTrackedOperation({
          id: taskId, sessionId: `op:${taskId}`, bookId: `translation:${id}`, tool: "translation_run",
          requestedIntent: "translation_create", label: "翻译与审校", bookTitle: manifest.title,
          actionPayload: { batchSize: body.batchSize, maxTokens: body.maxTokens },
          args: { translationId: id, title: manifest.title },
          model: currentConfig.llm.model, service: currentConfig.llm.service,
          onReady: acknowledge,
          onProgressSink: (sink) => { reportProgress = sink; },
          run: async (signal) => {
            const result = await run(signal, reportProgress);
            return { text: `本轮翻译 ${result.translatedSegments} 段，审校 ${result.reviewedChapters} 章。`,
              checkpointLabel: "译文已保存" };
          },
        }).then((result) => c.json({ error: { code: "TRANSLATION_RUN_FAILED", message: result.error ?? "翻译任务无法启动。" } }, 500));
        return await Promise.race([started, completion]);
      }
      const result = await run(c.req.raw.signal);
      return c.json({ ...result, skillIds: activatedSkillIds(activatedSkills) });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const isUpstream = /API|LLM|provider|upstream|temporarily unavailable|rate limit|quota|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|503|502|504/i.test(message);
      throw new ApiError(
        isUpstream ? 502 : 500,
        "TRANSLATION_RUN_FAILED",
        message || "Translation run failed.",
      );
    }
  });

  app.post("/api/v1/translations/:id/export", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid translation id: ${id}` } }, 400);
    }
    const body: { format?: "txt" | "md" | "epub"; outputPath?: string } = await c.req.json().catch(() => ({}));
    const result = await (await isV2Translation(id) ? exportV2Translation : writeTranslationExport)(root, id, {
      format: body.format ?? "md",
      outputPath: body.outputPath,
    });
    return c.json(result);
  });

  app.post("/api/v1/projects/:id/story-graph/delta", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    }
    const { delta } = await c.req.json<{ delta: unknown }>();
    const applyDelta = await isV2Film(id) ? applyV2GraphDelta : applyGraphDelta;
    const { graph, rev } = await applyDelta({ projectRoot: root, projectId: id, delta: delta as never });
    return c.json({ rev, graph });
  });

  app.get("/api/v1/projects/:id/story-graph", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    }
    const graphPath = await isV2Film(id)
      ? join(root, "works", id, "source", "story-graph.json") : join(root, "interactive-films", id, "story-graph.json");
    try {
      const raw = await readFile(graphPath, "utf-8");
      return c.json(JSON.parse(raw));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return c.json({ error: { code: "NOT_FOUND", message: `story graph not found for ${id}` } }, 404);
      }
      throw error;
    }
  });

  app.get("/api/v1/projects/:id/export", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    }
    const projectDir = await isV2Film(id) ? join(root, "works", id, "source") : join(root, "interactive-films", id);
    try {
      await access(projectDir);
      const archive = gzipSync(await buildTarArchive(projectDir, id));
      return new Response(new Uint8Array(archive), {
        headers: {
          "Content-Type": "application/gzip",
          "Content-Disposition": `attachment; filename="${encodeURIComponent(id)}.tar.gz"`,
        },
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return c.json({ error: { code: "NOT_FOUND", message: `interactive film project not found for ${id}` } }, 404);
      }
      throw error;
    }
  });

  app.get("/api/v1/projects/:id/story-graph/validation", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    }
    const graph = await readFilmGraph(id);
    if (!graph) {
      return c.json({ error: { code: "NOT_FOUND", message: `story graph not found for ${id}` } }, 404);
    }
    return c.json(reviewStoryGraph(graph));
  });

  app.get("/api/v1/projects/:id/story-graph/analysis", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    const graph = await readFilmGraph(id);
    if (!graph) return c.json({ error: { code: "NOT_FOUND", message: `story graph not found for ${id}` } }, 404);
    return c.json({ report: reviewStoryGraph(graph), arcs: analyzeEmotionalArcs(graph), distribution: analyzePathDistribution(graph) });
  });

  app.get("/api/v1/projects/:id/export/json", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    const graph = await loadV2StoryGraph(root, id) ?? await loadStoryGraph(root, id);
    if (!graph) return c.json({ error: { code: "NOT_FOUND", message: `story graph not found for ${id}` } }, 404);
    return new Response(JSON.stringify(graph, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": attachmentDisposition(`${id}.story-graph.json`),
      },
    });
  });

  app.get("/api/v1/projects/:id/export/ink", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    const graph = await readFilmGraph(id);
    if (!graph) return c.json({ error: { code: "NOT_FOUND", message: `story graph not found for ${id}` } }, 404);
    return new Response(exportInk(graph), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": attachmentDisposition(`${id}.ink`),
      },
    });
  });

  app.get("/api/v1/projects/:id/export/html", async (c) => {
    const id = c.req.param("id");
    if (!isSafeBookId(id)) return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    const graph = await readFilmGraph(id);
    if (!graph) return c.json({ error: { code: "NOT_FOUND", message: `story graph not found for ${id}` } }, 404);
    const assetDataUris: Record<string, string> = {};
    for (const node of graph.nodes) {
      const ref = node.imageSlot?.assetRef;
      if (!ref || assetDataUris[ref]) continue;
      try {
        const file = resolveProjectImageFile(root, ref);
        const buf = await readFile(file.resolved);
        assetDataUris[ref] = `data:${file.contentType};base64,${buf.toString("base64")}`;
      } catch (err) {
        console.warn(`[studio] export/html: skipping assetRef "${ref}" —`, err);
      }
    }
    return new Response(buildPlayableHtml(graph, { assetDataUris }), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": attachmentDisposition(`${id}.html`),
      },
    });
  });

  app.post("/api/v1/projects/:id/nodes/:nodeId/image", async (c) => {
    const id = c.req.param("id");
    const nodeId = c.req.param("nodeId");
    if (!isSafeBookId(id)) {
      return c.json({ error: { code: "INVALID_ID", message: `invalid project id: ${id}` } }, 400);
    }
    const graph = await readFilmGraph(id);
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return c.json({ error: { code: "NODE_NOT_FOUND", message: `node ${nodeId} not found` } }, 404);
    }
    const deps = overrides.nodeImageGenerator ?? (await defaultNodeImageDeps(root));
    const { assetRef, delta } = await generateNodeImage({ projectRoot: root, projectId: id, node, deps });
    const { rev } = await applyGraphDelta({ projectRoot: root, projectId: id, delta });
    return c.json({ assetRef, rev });
  });

  const flushLogs = async (): Promise<void> => {
    await logStore.flush();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    try {
      schedulerInstance?.stop();
    } catch {
      /* 忽略停止异常 */
    }
    schedulerInstance = null;
    for (const controller of activeConfirmedTasks.values()) controller.abort();
    for (const controller of activeOperationTasks.values()) controller.abort();
    activeConfirmedTasks.clear();
    activeOperationTasks.clear();
    activeBookOperations.clear();
    reservedProductionSessions.clear();
    taskMetaById.clear();
    lastTaskBroadcastAt.clear();
    for (const entry of livePreviewBuffers.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    livePreviewBuffers.clear();
    subscribers.clear();
    bookSummaryInvalidationHooks.clear();
    bookCreateStatus.clear();
    modelListCache.clear();
  };

  return Object.assign(app, { dispose, flushLogs });
}

// --- Standalone runner ---

export async function startStudioServer(
  root: string,
  port = 4567,
  options?: { readonly staticDir?: string },
): Promise<void> {
  const config = await loadProjectConfig(root, { consumer: "studio", requireApiKey: false });

  const app = createStudioServer(config, root);

  // Serve frontend static files — single process for API + frontend
  if (options?.staticDir) {
    const { readFile: readFileFs } = await import("node:fs/promises");
    const { join: joinPath, resolve: resolvePath, relative: relativePath, isAbsolute: isAbsPath } = await import("node:path");
    const { existsSync } = await import("node:fs");
    const staticRoot = resolvePath(options.staticDir);

    // Serve static assets (js, css, etc.) with strict canonical path containment.
    app.get("/assets/*", async (c) => {
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(c.req.path);
      } catch {
        return c.json({ error: "Invalid asset path" }, 400);
      }
      if (!decodedPath || decodedPath.includes("\0")) return c.notFound();
      const filePath = resolvePath(staticRoot, `.${decodedPath}`);
      const rel = relativePath(staticRoot, filePath);
      if (!rel || rel.startsWith("..") || isAbsPath(rel)) {
        return c.notFound();
      }
      try {
        const content = await readFileFs(filePath);
        const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
        const contentTypes: Record<string, string> = {
          js: "application/javascript",
          css: "text/css",
          svg: "image/svg+xml",
          png: "image/png",
          ico: "image/x-icon",
          json: "application/json",
          woff2: "font/woff2",
          woff: "font/woff",
        };
        return new Response(content, {
          headers: {
            "Content-Type": contentTypes[ext] ?? "application/octet-stream",
            "X-Content-Type-Options": "nosniff",
          },
        });
      } catch {
        return c.notFound();
      }
    });

    // SPA fallback — serve index.html for all non-API routes
    const indexPath = joinPath(options.staticDir!, "index.html");
    if (existsSync(indexPath)) {
      const indexHtml = await readFileFs(indexPath, "utf-8");
      app.get("*", (c) => {
        if (c.req.path.startsWith("/api/v1/")) return c.notFound();
        return c.html(indexHtml);
      });
    }
  }

  console.log(`砚舟小说工作台服务已启动：http://localhost:${port}`);
  serve({ fetch: app.fetch, port });
}
