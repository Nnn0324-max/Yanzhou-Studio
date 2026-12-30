import { create } from "zustand";
import { fetchJson } from "../hooks/use-api";

export interface TaskStageView {
  readonly label: string;
  readonly status: "pending" | "active" | "completed";
  readonly progress?: { readonly totalChars?: number; readonly elapsedMs?: number; readonly updatedAt: number };
}

export interface TaskExecutionView {
  readonly id: string;
  readonly tool: string;
  readonly agent?: string;
  readonly label: string;
  readonly status: "running" | "processing" | "completed" | "error" | "cancelled";
  readonly args?: Record<string, unknown>;
  readonly result?: string;
  readonly details?: unknown;
  readonly error?: string;
  readonly code?: string;
  readonly stages?: ReadonlyArray<TaskStageView>;
  readonly logs?: ReadonlyArray<string>;
  readonly startedAt: number;
  readonly completedAt?: number;
  readonly phase?: string;
  readonly progress?: { readonly totalChars?: number; readonly elapsedMs?: number; readonly updatedAt: number };
  readonly model?: string;
  readonly service?: string;
  readonly kernel?: string;
  readonly reasoningEffort?: string;
  readonly usage?: { readonly promptTokens?: number; readonly completionTokens?: number; readonly totalTokens?: number; readonly source?: string };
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
  readonly kind: string;
  readonly title: string;
  readonly chapterNumber?: number;
  readonly state: "generating" | "candidate" | "saved";
  readonly content?: string;
  readonly chars?: number;
  readonly truncated?: boolean;
  readonly updatedAt: number;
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
  readonly progress: { readonly totalChars?: number; readonly elapsedMs?: number; readonly updatedAt: number } | null;
  readonly checkpoint: { readonly at: number; readonly label: string; readonly bookId?: string } | null;
  readonly saveStatus: string;
  readonly chaptersWritten: number;
  readonly chaptersTotal?: number;
  readonly artifacts: ReadonlyArray<TaskArtifactView>;
  readonly updatedAt: number;
  readonly generatedAt: number;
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
  clearPreview(): void;
  setActionError(message: string | null): void;
}

let refreshInFlight: Promise<void> | null = null;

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
    const selectedTaskId = state.selectedTaskId ?? snapshot.execution.id;
    return { tasks, selectedTaskId };
  }),
  select: (taskId) => {
    set({ selectedTaskId: taskId, actionError: null });
    if (taskId) void get().loadPreview(taskId);
  },
  loadPreview: async (taskId) => {
    set({ previewLoading: true, previewError: null });
    try {
      const preview = await fetchJson<TaskPreviewView>(`/tasks/${encodeURIComponent(taskId)}/preview`);
      if (get().selectedTaskId !== taskId) return;
      set({ preview, previewLoading: false });
    } catch (error) {
      if (get().selectedTaskId !== taskId) return;
      set({ previewLoading: false, previewError: error instanceof Error ? error.message : String(error) });
    }
  },
  clearPreview: () => set({ preview: null, previewError: null }),
  setActionError: (message) => set({ actionError: message }),
}));
