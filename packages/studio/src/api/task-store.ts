import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RequestedIntent } from "@actalk/inkos-core";

export type StudioTaskExecutionStatus = "running" | "processing" | "completed" | "error" | "cancelled";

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
  readonly actionSource?: string;
  readonly requestedIntent?: string;
  readonly actionPayload?: unknown;
  readonly requestedSkills?: ReadonlyArray<string>;
  readonly disabledSkills?: ReadonlyArray<string>;
  readonly language?: "zh" | "en";
  readonly instruction?: string;
}

export interface StudioTaskArtifact {
  readonly kind: "outline" | "characters" | "world" | "volume" | "chapter" | "diff" | "other";
  readonly title: string;
  readonly chapterNumber?: number;
  readonly state: "generating" | "candidate" | "saved";
  readonly chars?: number;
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
const writeQueues = new Map<string, Promise<void>>();

export function isActiveStudioTaskStatus(status: StudioTaskExecutionStatus): boolean {
  return status === "running" || status === "processing";
}

function taskFileName(sessionId: string): string {
  return `${encodeURIComponent(sessionId)}.json`;
}

export function studioTaskSnapshotPath(projectRoot: string, sessionId: string): string {
  return join(projectRoot, TASKS_DIR, taskFileName(sessionId));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isExecutionStatus(value: unknown): value is StudioTaskExecutionStatus {
  return value === "running" || value === "processing" || value === "completed" || value === "error" || value === "cancelled";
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
  const path = studioTaskSnapshotPath(projectRoot, snapshot.sessionId);
  const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
  const previous = writeQueues.get(path) ?? Promise.resolve();
  // 注意：快照写入保持串行（同一 path 的并发写按调用顺序落盘），避免旧状态覆盖新状态；
  // 运行中的任务结束前，调用方会 await onTaskChange，因此不在这里吞掉写入错误。
  const next = previous.catch(() => undefined).then(async () => {
    const { existsSync } = await import("node:fs");
    // 项目根目录已被移除（例如测试清理或用户删除工作区）时不再重建目录。
    if (!existsSync(projectRoot)) return;
    try {
      await mkdir(join(projectRoot, TASKS_DIR), { recursive: true });
      await writeFile(path, serialized, "utf-8");
    } catch {
      // 快照持久化失败不应让任务执行崩溃；内存中的任务状态仍有效。
    }
  });
  writeQueues.set(path, next);
  try {
    await next;
  } finally {
    if (writeQueues.get(path) === next) writeQueues.delete(path);
  }
}

export async function loadStudioTaskSnapshot(
  projectRoot: string,
  sessionId: string,
): Promise<StudioTaskSnapshot | null> {
  const path = studioTaskSnapshotPath(projectRoot, sessionId);
  await writeQueues.get(path)?.catch(() => undefined);
  try {
    return parseStudioTaskSnapshot(JSON.parse(await readFile(path, "utf-8")));
  } catch {
    return null;
  }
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
  await Promise.all(files.map(async (file) => {
    try {
      const parsed = parseStudioTaskSnapshot(JSON.parse(await readFile(join(dir, file), "utf-8")));
      if (parsed) snapshots.push(parsed);
      else errors.push({ file, error: "任务快照格式无效或版本不受支持" });
    } catch (error) {
      errors.push({ file, error: error instanceof Error ? error.message : String(error) });
    }
  }));
  snapshots.sort((a, b) => b.updatedAt - a.updatedAt);
  return { snapshots, errors };
}

export async function findStudioTaskSnapshot(
  projectRoot: string,
  taskId: string,
): Promise<StudioTaskSnapshot | null> {
  const { snapshots } = await listStudioTaskSnapshots(projectRoot);
  return snapshots.find((snapshot) => snapshot.execution.id === taskId || snapshot.sessionId === taskId) ?? null;
}

export async function deleteStudioTaskSnapshot(projectRoot: string, sessionId: string): Promise<void> {
  const path = studioTaskSnapshotPath(projectRoot, sessionId);
  await writeQueues.get(path)?.catch(() => undefined);
  await unlink(path).catch(() => undefined);
}
