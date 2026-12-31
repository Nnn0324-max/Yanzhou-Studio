import { create } from "zustand";
import { fetchJson } from "../hooks/use-api";

export interface TaskStageView {
  readonly label: string;
  readonly status: "pending" | "active" | "completed" | "error" | "cancelled";
  readonly progress?: { readonly totalChars?: number; readonly elapsedMs?: number; readonly completedUnits?: number; readonly totalUnits?: number; readonly unit?: "segments"; readonly updatedAt: number };
}

export interface TaskExecutionView {
  readonly id: string;
  readonly tool: string;
  readonly agent?: string;
  readonly label: string;
  readonly status: "running" | "processing" | "cancelling" | "completed" | "error" | "cancelled";
  readonly args?: Record<string, unknown>;
  readonly result?: string;
  readonly details?: unknown;
  readonly error?: string;
  readonly code?: string;
  readonly stages?: ReadonlyArray<TaskStageView>;
  readonly logs?: ReadonlyArray<string>;
  readonly startedAt: number;
  readonly completedAt?: number;
  readonly lastActivityAt?: number;
  readonly phase?: string;
  readonly progress?: { readonly totalChars?: number; readonly elapsedMs?: number; readonly completedUnits?: number; readonly totalUnits?: number; readonly unit?: "segments"; readonly updatedAt: number };
  readonly model?: string;
  readonly service?: string;
  readonly kernel?: string;
  readonly kernelLabel?: string;
  readonly kernelMode?: string;
  readonly reasoningEffort?: string;
  readonly reasoning?: {
    readonly requested?: string;
    readonly supported?: boolean;
    readonly applied?: string;
    readonly options?: ReadonlyArray<string>;
    readonly error?: string;
  };
  readonly usage?: { readonly promptTokens?: number; readonly completionTokens?: number; readonly totalTokens?: number; readonly source?: string };
  readonly contextWindow?: number;
  readonly truncated?: boolean;
  readonly saveStatus?: "pending" | "saving" | "saved" | "failed";
  readonly checkpoint?: { readonly at: number; readonly label: string; readonly bookId?: string; readonly chaptersWritten?: number };
  readonly request?: {
    readonly sessionId: string;
    readonly bookId?: string;
    readonly sessionKind?: string;
    readonly actionSource?: string;
    readonly requestedIntent?: string;
    readonly instruction?: string;
  };
}

export interface TaskSnapshotView {
  readonly version: 1;
  readonly sessionId: string;
  readonly requestedIntent: string;
  readonly bookId?: string;
  readonly bookTitle?: string;
  readonly execution: TaskExecutionView;
  readonly updatedAt: number;
  readonly phase?: string;
  readonly live?: boolean;
}

export interface TaskArtifactView {
  readonly id?: string;
  readonly kind: string;
  readonly title: string;
  readonly chapterNumber?: number;
  readonly state: "generating" | "candidate" | "saved";
  readonly content?: string;
  readonly beforeContent?: string;
  readonly afterContent?: string;
  readonly chars?: number;
  readonly truncated?: boolean;
  readonly updatedAt: number;
  readonly mtimeMs?: number;
}

export interface TaskPreviewView {
  readonly taskId: string;
  readonly sessionId: string;
  readonly bookId?: string;
  readonly bookTitle?: string | null;
  readonly requestedIntent: string;
  readonly status: string;
  readonly phase: string;
  readonly running: boolean;
  readonly live: boolean;
  readonly stages: ReadonlyArray<TaskStageView>;
  readonly progress: { readonly totalChars?: number; readonly elapsedMs?: number; readonly completedUnits?: number; readonly totalUnits?: number; readonly unit?: "segments"; readonly updatedAt: number } | null;
  readonly checkpoint: { readonly at: number; readonly label: string; readonly bookId?: string } | null;
  readonly saveStatus: string;
  readonly chaptersWritten: number;
  readonly chaptersTotal?: number;
  readonly artifacts: ReadonlyArray<TaskArtifactView>;
  readonly updatedAt: number;
  readonly generatedAt: number;
  readonly lastActivityAt?: number;
  readonly kernelLabel?: string;
  readonly kernelMode?: string;
  readonly error?: string;
}

export function getTaskArtifactId(artifact: Pick<TaskArtifactView, "id" | "kind" | "chapterNumber" | "title">): string {
  if (artifact.id && artifact.id.trim()) return artifact.id;
  return `${artifact.kind}:${artifact.chapterNumber ?? artifact.title}`;
}

interface TaskCenterState {
  readonly tasks: ReadonlyArray<TaskSnapshotView>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly loadedAt: number | null;
  readonly selectedTaskId: string | null;
  readonly preview: TaskPreviewView | null;
  readonly previewLoading: boolean;
  readonly previewError: string | null;
  readonly actionError: string | null;
  refresh(): Promise<void>;
  upsert(snapshot: TaskSnapshotView): void;
  select(taskId: string | null): void;
  loadPreview(taskId: string): Promise<void>;
  patchPreviewArtifact(patch: {
    readonly taskId: string;
    readonly artifactId?: string;
    readonly kind?: string;
    readonly title?: string;
    readonly chapterNumber?: number;
    readonly state?: "generating" | "candidate" | "saved";
    readonly delta?: string;
    readonly content?: string;
    readonly beforeContent?: string;
    readonly afterContent?: string;
    readonly phase?: string;
    readonly chars?: number;
    readonly updatedAt?: number;
  }): void;
  clearPreview(): void;
  setActionError(message: string | null): void;
}

let refreshInFlight: Promise<void> | null = null;
let previewAbortController: AbortController | null = null;
let previewRequestSeq = 0;

export const useTaskCenterStore = create<TaskCenterState>()((set, get) => ({
  tasks: [],
  loading: false,
  error: null,
  loadedAt: null,
  selectedTaskId: null,
  preview: null,
  previewLoading: false,
  previewError: null,
  actionError: null,
  refresh: async () => {
    if (refreshInFlight) return refreshInFlight;
    set({ loading: get().tasks.length === 0, error: null });
    refreshInFlight = (async () => {
      try {
        const data = await fetchJson<{ tasks: ReadonlyArray<TaskSnapshotView>; error?: { message?: string } }>("/tasks");
        set((state) => {
          const selected = state.selectedTaskId;
          const stillExists = selected && data.tasks.some((task) => task.execution.id === selected);
          return {
            tasks: data.tasks,
            loading: false,
            error: null,
            loadedAt: Date.now(),
            selectedTaskId: stillExists ? selected : (data.tasks[0]?.execution.id ?? null),
          };
        });
        const selected = get().selectedTaskId;
        if (selected) void get().loadPreview(selected);
      } catch (error) {
        set({ loading: false, error: error instanceof Error ? error.message : String(error) });
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  },
  upsert: (snapshot) => set((state) => {
    const index = state.tasks.findIndex((task) => task.execution.id === snapshot.execution.id);
    let tasks: TaskSnapshotView[];
    if (index >= 0) {
      tasks = [...state.tasks];
      tasks[index] = { ...tasks[index]!, ...snapshot };
    } else {
      tasks = [snapshot, ...state.tasks];
    }
    tasks.sort((a, b) => b.updatedAt - a.updatedAt);
    if (tasks.length > 80) tasks = tasks.slice(0, 80);
    const formerSelection = state.tasks.find((task) => task.execution.id === state.selectedTaskId);
    const hasActiveSelection = formerSelection && ["running", "processing", "cancelling"].includes(formerSelection.execution.status);
    const newlyRunning = index < 0 && snapshot.execution.status === "running";
    const selectedTaskId = (!state.selectedTaskId || (newlyRunning && !hasActiveSelection))
      ? snapshot.execution.id : state.selectedTaskId;
    return { tasks, selectedTaskId };
  }),
  select: (taskId) => {
    const prev = get().selectedTaskId;
    if (prev !== taskId) {
      previewAbortController?.abort();
      previewAbortController = null;
      previewRequestSeq += 1;
      set({ selectedTaskId: taskId, actionError: null, preview: null, previewError: null, previewLoading: Boolean(taskId) });
    } else {
      set({ selectedTaskId: taskId, actionError: null });
    }
    if (taskId) void get().loadPreview(taskId);
  },
  loadPreview: async (taskId) => {
    previewAbortController?.abort();
    const controller = new AbortController();
    previewAbortController = controller;
    const seq = ++previewRequestSeq;
    set({ previewLoading: true, previewError: null });
    try {
      const preview = await fetchJson<TaskPreviewView>(
        `/tasks/${encodeURIComponent(taskId)}/preview`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || seq !== previewRequestSeq || get().selectedTaskId !== taskId) return;
      set({ preview, previewLoading: false, previewError: null });
    } catch (error) {
      if (controller.signal.aborted || seq !== previewRequestSeq || get().selectedTaskId !== taskId) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      set({ previewLoading: false, previewError: error instanceof Error ? error.message : String(error) });
    } finally {
      if (previewAbortController === controller) previewAbortController = null;
    }
  },
  patchPreviewArtifact: (patch) => set((state) => {
    const current = state.preview;
    if (!current || current.taskId !== patch.taskId) return {};
    const now = patch.updatedAt ?? Date.now();
    const kind = patch.kind ?? "chapter";
    const title = patch.title ?? (patch.chapterNumber !== undefined ? `第 ${patch.chapterNumber} 章` : "实时生成稿");
    const targetId = patch.artifactId ?? `${kind}:${patch.chapterNumber ?? title}`;
    const artifacts = [...current.artifacts];
    const index = artifacts.findIndex((item) => getTaskArtifactId(item) === targetId);
    if (index >= 0) {
      const prev = artifacts[index]!;
      const nextContent = patch.content !== undefined
        ? patch.content
        : patch.delta
          ? `${prev.content ?? ""}${patch.delta}`
          : prev.content;
      artifacts[index] = {
        ...prev,
        ...(patch.state ? { state: patch.state } : {}),
        ...(nextContent !== undefined ? { content: nextContent } : {}),
        ...(patch.beforeContent !== undefined ? { beforeContent: patch.beforeContent } : {}),
        ...(patch.afterContent !== undefined ? { afterContent: patch.afterContent } : {}),
        chars: patch.chars ?? (nextContent !== undefined ? nextContent.length : prev.chars),
        updatedAt: now,
      };
    } else {
      const nextContent = patch.content ?? patch.delta ?? "";
      artifacts.push({
        id: targetId,
        kind,
        title,
        ...(patch.chapterNumber !== undefined ? { chapterNumber: patch.chapterNumber } : {}),
        state: patch.state ?? "generating",
        content: nextContent,
        ...(patch.beforeContent !== undefined ? { beforeContent: patch.beforeContent } : {}),
        ...(patch.afterContent !== undefined ? { afterContent: patch.afterContent } : {}),
        chars: patch.chars ?? nextContent.length,
        updatedAt: now,
      });
    }
    return {
      preview: {
        ...current,
        ...(patch.phase ? { phase: patch.phase } : {}),
        artifacts,
        updatedAt: now,
        lastActivityAt: now,
      },
    };
  }),
  clearPreview: () => {
    previewAbortController?.abort();
    previewAbortController = null;
    previewRequestSeq += 1;
    set({ preview: null, previewError: null, previewLoading: false });
  },
  setActionError: (message) => set({ actionError: message }),
}));
