import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RequestedIntent } from "@actalk/inkos-core";

export type StudioTaskExecutionStatus = "running" | "processing" | "cancelling" | "completed" | "error" | "cancelled";

export interface StudioTaskUsage {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  /** actual = 内核回传的真实用量；estimated = 工作台按文本估算。 */
  readonly source: "actual" | "estimated";
}

export interface StudioTaskProgress {
  readonly totalChars?: number;
  readonly elapsedMs?: number;
  readonly completedUnits?: number;
  readonly totalUnits?: number;
  readonly unit?: "segments";
  readonly updatedAt: number;
}

export interface StudioTaskCheckpoint {
  readonly at: number;
  readonly label: string;
  readonly bookId?: string;
  readonly chaptersWritten?: number;
}

export interface StudioTaskRequest {
  readonly sessionId: string;
  readonly bookId?: string;
  readonly sessionKind?: string;
  readonly playMode?: "guided" | "open";
  readonly actionSource?: string;
  readonly requestedIntent?: string;
  readonly actionPayload?: unknown;
  readonly requestedSkills?: ReadonlyArray<string>;
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly language?: "zh" | "en";
  readonly instruction?: string;
  readonly model?: string;
  readonly service?: string;
  readonly reasoningEffort?: string;
}

export interface StudioTaskArtifact {
  readonly id?: string;
  readonly kind: "outline" | "characters" | "character" | "world" | "volume" | "chapter" | "diff" | "other";
  readonly title: string;
  readonly chapterNumber?: number;
  readonly state: "generating" | "candidate" | "saved";
  readonly content?: string;
  readonly beforeContent?: string;
  readonly afterContent?: string;
  readonly chars?: number;
  readonly truncated?: boolean;
  readonly updatedAt: number;
}

export interface StudioTaskExecution {
  readonly id: string;
  readonly tool: string;
  readonly agent?: string;
  readonly label: string;
  readonly status: StudioTaskExecutionStatus;
  readonly args?: Record<string, unknown>;
  readonly result?: string;
  readonly details?: unknown;
  readonly error?: string;
  readonly code?: string;
  readonly stages?: ReadonlyArray<{
    readonly label: string;
    readonly status: "pending" | "active" | "completed";
    readonly startedAt?: number;
    readonly completedAt?: number;
    readonly progress?: StudioTaskProgress;
  }>;
  readonly logs?: ReadonlyArray<string>;
  readonly startedAt: number;
  readonly completedAt?: number;
  readonly phase?: string;
  readonly progress?: StudioTaskProgress;
  readonly model?: string;
  readonly service?: string;
  readonly kernel?: string;
  readonly reasoningEffort?: string;
  readonly usage?: StudioTaskUsage;
  readonly truncated?: boolean;
  readonly stopReason?: string;
  readonly saveStatus?: "pending" | "saving" | "saved" | "failed";
  readonly checkpoint?: StudioTaskCheckpoint;
  readonly request?: StudioTaskRequest;
  readonly artifacts?: ReadonlyArray<StudioTaskArtifact>;
}

export interface StudioTaskSnapshot {
  readonly version: 1;
  readonly sessionId: string;
  readonly sourceRequestId?: string;
  readonly requestedIntent: RequestedIntent;
  readonly bookId?: string;
  readonly bookTitle?: string;
  readonly execution: StudioTaskExecution;
  readonly updatedAt: number;
}

const TASKS_DIR = ".inkos/tasks";
const MAX_TERMINAL_SNAPSHOTS = 200;
const LIST_READ_CONCURRENCY = 16;
const SAFE_SHORT_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

const writeQueues = new Map<string, Promise<void>>();
// 按 projectRoot 维护 taskId -> fileName 索引，避免每次 findStudioTaskSnapshot 全量扫描目录。
const taskFileIndexByRoot = new Map<string, Map<string, string>>();
const pruneInFlightByRoot = new Set<string>();
const lastPruneAtByRoot = new Map<string, number>();

export function getPendingTaskWritesCount(): number {
  return writeQueues.size;
}

function getTaskFileIndex(projectRoot: string): Map<string, string> {
  let index = taskFileIndexByRoot.get(projectRoot);
  if (!index) {
    index = new Map<string, string>();
    taskFileIndexByRoot.set(projectRoot, index);
  }
  return index;
}

export function isActiveStudioTaskStatus(status: StudioTaskExecutionStatus): boolean {
  return status === "running" || status === "processing" || status === "cancelling";
}

function taskFileName(sessionId: string): string {
  if (SAFE_SHORT_ID_RE.test(sessionId) && !sessionId.endsWith(".") && !WINDOWS_RESERVED_RE.test(sessionId)) {
    return `${sessionId}.json`;
  }
  const digest = createHash("sha256").update(sessionId).digest("hex").slice(0, 24);
  const rawPrefix = sessionId.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
  const prefix = rawPrefix && !WINDOWS_RESERVED_RE.test(rawPrefix) ? rawPrefix : "task";
  return `${prefix}-${digest}.json`;
}

function legacyTaskFileName(sessionId: string): string {
  return `${encodeURIComponent(sessionId)}.json`;
}

export function studioTaskSnapshotPath(projectRoot: string, sessionId: string): string {
  return join(projectRoot, TASKS_DIR, taskFileName(sessionId));
}

async function atomicWriteSnapshot(projectRoot: string, filePath: string, serialized: string): Promise<void> {
  if (!existsSync(projectRoot)) return;
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(tempPath, serialized, "utf-8");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!existsSync(projectRoot)) return;
      try {
        await rename(tempPath, filePath);
        renamed = true;
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === "ENOENT" && !existsSync(projectRoot)) return;
        const retryable = code === "EBUSY" || code === "EPERM" || code === "EACCES";
        if (!retryable || attempt === 4) throw error;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20 * (attempt + 1)));
      }
    }
  } finally {
    if (!renamed) {
      await unlink(tempPath).catch(() => undefined);
    }
  }
}

async function mapWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, limit), items.length);
  const runners = Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

async function pruneTerminalSnapshots(projectRoot: string): Promise<void> {
  const now = Date.now();
  if (pruneInFlightByRoot.has(projectRoot)) return;
  const lastAt = lastPruneAtByRoot.get(projectRoot) ?? 0;
  if (now - lastAt < 30_000) return;
  pruneInFlightByRoot.add(projectRoot);
  lastPruneAtByRoot.set(projectRoot, now);
  try {
    const dir = join(projectRoot, TASKS_DIR);
    let files: string[];
    try {
      files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
    } catch {
      return;
    }
    if (files.length <= MAX_TERMINAL_SNAPSHOTS) return;
    const entries: Array<{ file: string; snapshot: StudioTaskSnapshot }> = [];
    await mapWithConcurrency(files, LIST_READ_CONCURRENCY, async (file) => {
      try {
        const parsed = parseStudioTaskSnapshot(JSON.parse(await readFile(join(dir, file), "utf-8")));
        if (parsed) entries.push({ file, snapshot: parsed });
      } catch {
        // 损坏文件不自动删除，保留供诊断。
      }
    });
    const terminal = entries
      .filter((item) => !isActiveStudioTaskStatus(item.snapshot.execution.status))
      .sort((a, b) => b.snapshot.updatedAt - a.snapshot.updatedAt);
    if (terminal.length <= MAX_TERMINAL_SNAPSHOTS) return;
    const index = getTaskFileIndex(projectRoot);
    for (const stale of terminal.slice(MAX_TERMINAL_SNAPSHOTS)) {
      const fullPath = join(dir, stale.file);
      if (writeQueues.has(fullPath)) continue;
      await unlink(fullPath).catch(() => undefined);
      index.delete(stale.snapshot.execution.id);
      index.delete(stale.snapshot.sessionId);
    }
  } catch (error) {
    console.warn(`[studio:task-store] Failed to prune terminal snapshots: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    pruneInFlightByRoot.delete(projectRoot);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isExecutionStatus(value: unknown): value is StudioTaskExecutionStatus {
  return value === "running" || value === "processing" || value === "cancelling" || value === "completed" || value === "error" || value === "cancelled";
}

function parseStudioTaskSnapshot(value: unknown): StudioTaskSnapshot | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (typeof value.sessionId !== "string" || typeof value.requestedIntent !== "string") return null;
  if (value.sourceRequestId !== undefined && typeof value.sourceRequestId !== "string") return null;
  if (typeof value.updatedAt !== "number") return null;
  if (!isRecord(value.execution)) return null;

  const execution = value.execution;
  if (
    typeof execution.id !== "string"
    || typeof execution.tool !== "string"
    || typeof execution.label !== "string"
    || !isExecutionStatus(execution.status)
    || typeof execution.startedAt !== "number"
  ) return null;
  if (execution.logs !== undefined && (!Array.isArray(execution.logs) || execution.logs.some((log) => typeof log !== "string"))) {
    return null;
  }

  return value as unknown as StudioTaskSnapshot;
}

export async function saveStudioTaskSnapshot(
  projectRoot: string,
  snapshot: StudioTaskSnapshot,
): Promise<void> {
  const fileName = taskFileName(snapshot.sessionId);
  const path = join(projectRoot, TASKS_DIR, fileName);
  const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
  const index = getTaskFileIndex(projectRoot);
  index.set(snapshot.execution.id, fileName);
  index.set(snapshot.sessionId, fileName);
  const previous = writeQueues.get(path) ?? Promise.resolve();
  // 注意：快照写入保持串行（同一 path 的并发写按调用顺序落盘），避免旧状态覆盖新状态。
  const next = previous.catch(() => undefined).then(async () => {
    // 项目根目录已被移除（例如测试清理或用户删除工作区）时不再重建目录。
    if (!existsSync(projectRoot)) return;
    try {
      await mkdir(join(projectRoot, TASKS_DIR), { recursive: true });
      if (!existsSync(projectRoot)) return;
      await atomicWriteSnapshot(projectRoot, path, serialized);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" && !existsSync(projectRoot)) return;
      console.warn(
        `[studio:task-store] Failed to persist task snapshot "${snapshot.execution.id}" (${path}): ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  });
  writeQueues.set(path, next);
  try {
    await next;
  } finally {
    if (writeQueues.get(path) === next) writeQueues.delete(path);
  }
  if (!isActiveStudioTaskStatus(snapshot.execution.status)) {
    void pruneTerminalSnapshots(projectRoot);
  }
}

export async function loadStudioTaskSnapshot(
  projectRoot: string,
  sessionId: string,
): Promise<StudioTaskSnapshot | null> {
  const dir = join(projectRoot, TASKS_DIR);
  const primaryName = taskFileName(sessionId);
  const legacyName = legacyTaskFileName(sessionId);
  const candidates = primaryName === legacyName ? [primaryName] : [primaryName, legacyName];
  for (const name of candidates) {
    const path = join(dir, name);
    await writeQueues.get(path)?.catch(() => undefined);
    try {
      const parsed = parseStudioTaskSnapshot(JSON.parse(await readFile(path, "utf-8")));
      if (parsed) {
        const index = getTaskFileIndex(projectRoot);
        index.set(parsed.execution.id, name);
        index.set(parsed.sessionId, name);
        return parsed;
      }
      return null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") continue;
      return null;
    }
  }
  return null;
}

export async function listStudioTaskSnapshots(
  projectRoot: string,
): Promise<{ readonly snapshots: ReadonlyArray<StudioTaskSnapshot>; readonly errors: ReadonlyArray<{ readonly file: string; readonly error: string }> }> {
  const dir = join(projectRoot, TASKS_DIR);
  let files: string[];
  try {
    files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { snapshots: [], errors: [] };
    throw error;
  }
  const snapshots: StudioTaskSnapshot[] = [];
  const errors: Array<{ readonly file: string; readonly error: string }> = [];
  const index = getTaskFileIndex(projectRoot);
  await mapWithConcurrency(files, LIST_READ_CONCURRENCY, async (file) => {
    try {
      const parsed = parseStudioTaskSnapshot(JSON.parse(await readFile(join(dir, file), "utf-8")));
      if (parsed) {
        snapshots.push(parsed);
        index.set(parsed.execution.id, file);
        index.set(parsed.sessionId, file);
      } else {
        errors.push({ file, error: "任务快照格式无效或版本不受支持" });
      }
    } catch (error) {
      errors.push({ file, error: error instanceof Error ? error.message : String(error) });
    }
  });
  snapshots.sort((a, b) => b.updatedAt - a.updatedAt);
  return { snapshots, errors };
}

export async function findStudioTaskSnapshot(
  projectRoot: string,
  taskId: string,
): Promise<StudioTaskSnapshot | null> {
  const index = getTaskFileIndex(projectRoot);
  const indexedFile = index.get(taskId);
  if (indexedFile) {
    const path = join(projectRoot, TASKS_DIR, indexedFile);
    await writeQueues.get(path)?.catch(() => undefined);
    try {
      const parsed = parseStudioTaskSnapshot(JSON.parse(await readFile(path, "utf-8")));
      if (parsed && (parsed.execution.id === taskId || parsed.sessionId === taskId)) {
        return parsed;
      }
      index.delete(taskId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        index.delete(taskId);
      }
    }
  }
  const direct = await loadStudioTaskSnapshot(projectRoot, taskId);
  if (direct && (direct.execution.id === taskId || direct.sessionId === taskId)) {
    return direct;
  }
  const { snapshots } = await listStudioTaskSnapshots(projectRoot);
  return snapshots.find((snapshot) => snapshot.execution.id === taskId || snapshot.sessionId === taskId) ?? null;
}

export async function deleteStudioTaskSnapshot(projectRoot: string, sessionId: string): Promise<void> {
  const dir = join(projectRoot, TASKS_DIR);
  const primaryName = taskFileName(sessionId);
  const legacyName = legacyTaskFileName(sessionId);
  const names = primaryName === legacyName ? [primaryName] : [primaryName, legacyName];
  const index = getTaskFileIndex(projectRoot);
  index.delete(sessionId);
  for (const [key, value] of [...index.entries()]) {
    if (names.includes(value)) index.delete(key);
  }
  for (const name of names) {
    const path = join(dir, name);
    await writeQueues.get(path)?.catch(() => undefined);
    await unlink(path).catch(() => undefined);
  }
}
