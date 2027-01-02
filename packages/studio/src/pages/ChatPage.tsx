import { useCallback, useRef, useEffect, useMemo, useState } from "react";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import type { SSEMessage } from "../hooks/use-sse";
import { fetchJson, invalidateApiPaths, postApi, useApi } from "../hooks/use-api";
import type { ChatAttachmentPayload } from "../store/chat/types";
import { chatSelectors, useChatStore } from "../store/chat";
import type { ChatSessionKind } from "../store/chat";
import { useServiceStore } from "../store/service";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../components/ui/dropdown-menu";
import {
  Reasoning,
  ReasoningTrigger,
  ReasoningContent,
} from "../components/ai-elements/reasoning";
import { ChatMessage } from "../components/chat/ChatMessage";
import { QuickActions } from "../components/chat/QuickActions";
import { ToolExecutionSteps, type ProposedActionDetails } from "../components/chat/ToolExecutionSteps";
import {
  buildNarrativeForecastRecheckInstruction,
  buildNarrativeForecastSelectionInstruction,
} from "../components/chat/NarrativeForecastPreview";
import { ProjectArtifactDrawer } from "../components/chat/ProjectArtifactDrawer";
import { PlayHud } from "../components/chat/PlayHud";
import { PlayChoicePanel } from "../components/chat/PlayChoicePanel";
import { latestPlayChoiceSet } from "../components/chat/play-choices";
import {
  BotMessageSquare,
  ArrowUp,
  ChevronDown,
  Check,
  FolderUp,
  X,
  Paperclip,
  Gamepad2,
  Palette,
  RotateCcw,
  Square,
  Plus,
  Loader2,
} from "lucide-react";
import { Shimmer } from "../components/ai-elements/shimmer";
import { ModelStatusBar, formatKernelDisplay, type ModelStatusPayload } from "../components/ModelStatusBar";
import { ModelQuickTrigger } from "../components/ModelQuickSwitcher";
import { useReasoningEffortStore, REASONING_EFFORT_LABELS } from "../hooks/use-reasoning-effort";
import { notify } from "../store/ui-feedback";
import {
  Message,
  MessageContent,
} from "../components/ai-elements/message";
import {
  type ChatPageModelPreference,
  filterModelGroups,
  getChatScrollBehavior,
  getBookCreateSessionId,
  getProjectChatSessionId,
  pickProjectChatSessionId,
  pickModelSelection,
  setBookCreateSessionId,
  setProjectChatSessionId,
  isChatScrollNearBottom,
  shouldShowPlayChoicePanel,
} from "./chat-page-state";
import {
  serializeSkillFolder,
  selectedSkillIdsForSend,
  toggleSelectedSkillIds,
  type StudioSkill,
} from "./skill-ui-state";

// -- Types --

interface Nav {
  toDashboard: () => void;
  toBook: (id: string) => void;
  toServices: () => void;
  toFilm: (projectId: string) => void;
  toFilmStudio: (projectId: string) => void;
  toBookCreateForm?: () => void;
  toCreation?: () => void;
}

const CHAT_MODEL_STORAGE_KEY = "yanzhou:ui:chat-model-selection.v1";

function readStoredChatModelSelection(): ChatPageModelPreference | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(CHAT_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { model?: unknown; service?: unknown };
    if (typeof parsed.service === "string" && parsed.service.trim() && typeof parsed.model === "string" && parsed.model.trim()) {
      return { service: parsed.service.trim(), model: parsed.model.trim() };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeStoredChatModelSelection(model: string, service: string): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(CHAT_MODEL_STORAGE_KEY, JSON.stringify({ model, service }));
  } catch {
    // ignore storage errors
  }
}

interface LocalAgentQuickInfo {
  readonly status?: { readonly preset?: string; readonly label?: string; readonly mode?: string };
  readonly kernels?: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly available: boolean;
    readonly recommendedMode?: string;
  }>;
}

const BOOK_CREATE_STARTERS = [
  {
    key: "mystery",
    titleZh: "都市悬疑",
    titleEn: "Urban mystery",
    descZh: "海港邮差在退潮时收到未来来信",
    descEn: "A harbor postman receives letters from tomorrow",
    promptZh: "我想写一部都市悬疑小说：主角是一名海港邮差，在退潮时收到一封来自未来的信，信里预告了一起事故。目标 10 章，每章 2000 字。",
    promptEn: "Write an urban mystery: a harbor postman receives a letter from tomorrow that predicts an accident. Target 10 chapters, 2000 words each.",
  },
  {
    key: "scifi",
    titleZh: "近未来科幻",
    titleEn: "Near-future sci-fi",
    descZh: "记忆像邮件一样被寄送",
    descEn: "Memories delivered like mail",
    promptZh: "我想写一部近未来科幻小说：记忆可以像邮件一样寄送，主角是一名负责投递记忆的邮差，却发现一封寄给自己的空白信。目标 10 章，每章 2000 字。",
    promptEn: "Write a near-future sci-fi: memories can be mailed, and a memory courier finds a blank letter addressed to himself. Target 10 chapters, 2000 words each.",
  },
  {
    key: "cozy",
    titleZh: "日常治愈",
    titleEn: "Cozy slice of life",
    descZh: "海边旧邮局重新开张",
    descEn: "An old seaside post office reopens",
    promptZh: "我想写一部日常治愈小说：海边旧邮局重新开张，主角替不会写信的人代笔，慢慢解开街坊们的心结。目标 10 章，每章 2000 字。",
    promptEn: "Write a cozy slice-of-life: an old seaside post office reopens, and the protagonist writes letters for neighbors and slowly untangles their knots. Target 10 chapters, 2000 words each.",
  },
] as const;

export interface ChatPageProps {
  readonly activeBookId?: string;
  readonly mode?: "book" | "book-create" | "project-chat" | "interactive-film-authoring";
  readonly nav: Nav;
  readonly theme: Theme;
  readonly t: TFunction;
  readonly sse: { messages: ReadonlyArray<SSEMessage>; connected: boolean };
  /** 页面保持常驻时，只有当前可见的实例负责恢复其会话焦点。 */
  readonly active?: boolean;
}

interface ServiceConfigPayload {
  readonly service?: string | null;
  readonly defaultModel?: string | null;
}

interface PlayImageSettings {
  readonly actors: boolean;
  readonly moments: boolean;
  readonly inventory: boolean;
}

interface PlayRunImagePayload {
  readonly imageSettings?: PlayImageSettings;
}

interface CoverConfigResponse {
  readonly service?: string | null;
  readonly configured?: boolean;
  readonly providers?: ReadonlyArray<{ readonly service: string; readonly connected?: boolean }>;
}

const MAX_CHAT_ATTACHMENTS = 8;
const MAX_CHAT_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const MAX_CHAT_TOTAL_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const CHAT_ATTACHMENT_ACCEPT = [
  "image/*",
  "text/plain",
  "text/markdown",
  "application/json",
  "text/csv",
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml",
  ".log",
  ".pdf",
].join(",");

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.readAsDataURL(file);
  });
}

function newAttachmentId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

async function serializeChatAttachments(files: ReadonlyArray<File>): Promise<ChatAttachmentPayload[]> {
  return Promise.all(files.map(async (file) => ({
    id: newAttachmentId(),
    filename: file.name,
    mediaType: file.type || "application/octet-stream",
    size: file.size,
    dataUrl: await fileToDataUrl(file),
  })));
}

function formatFileSize(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${size} B`;
}

interface SkillsResponse {
  readonly skills: ReadonlyArray<StudioSkill>;
  readonly diagnostics?: ReadonlyArray<{ readonly path?: string; readonly message?: string }>;
}

type ScrollFrameId = number | ReturnType<typeof setTimeout>;

function requestScrollFrame(callback: () => void): ScrollFrameId {
  if (typeof globalThis.requestAnimationFrame === "function") {
    return globalThis.requestAnimationFrame(callback);
  }
  return globalThis.setTimeout(callback, 16);
}

function cancelScrollFrame(id: ScrollFrameId): void {
  if (typeof id === "number" && typeof globalThis.cancelAnimationFrame === "function") {
    globalThis.cancelAnimationFrame(id);
    return;
  }
  globalThis.clearTimeout(id);
}

function SkillPickerPanel({
  isZh,
  skills,
  diagnostics,
  selectedSkillIds,
  loading,
  error,
  saving,
  createError,
  onToggleSkill,
  onImport,
}: {
  readonly isZh: boolean;
  readonly skills: ReadonlyArray<StudioSkill>;
  readonly diagnostics?: ReadonlyArray<{ readonly path?: string; readonly message?: string }>;
  readonly selectedSkillIds: ReadonlyArray<string>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly saving: boolean;
  readonly createError: string | null;
  readonly onToggleSkill: (skillId: string) => void;
  readonly onImport: (files: FileList) => void;
}) {
  const selected = new Set(selectedSkillIds);
  const folderInputRef = useRef<HTMLInputElement>(null);

  return (
    <div role="group" aria-label={isZh ? "选择 Agent Skill" : "Select Agent Skills"} className="absolute bottom-[calc(100%+8px)] left-0 z-40 w-full overflow-hidden rounded-lg border border-[var(--color-border-default)] bg-popover shadow-[var(--shadow-popover)]">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--color-border-subtle)] px-3 py-2">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-foreground">{isZh ? "选择 Agent Skill" : "Select Agent Skills"}</div>
          <p className="text-xs leading-5 text-muted-foreground">
            {isZh ? "Agent 可按意图自主调用；勾选可强制随下一条消息启用。" : "The agent chooses by intent; selecting forces it for the next message."}
          </p>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" onClick={() => folderInputRef.current?.click()} disabled={saving} className="yz-btn yz-btn-outline h-7 text-xs">
            <FolderUp size={13} aria-hidden="true" />
            {isZh ? "导入" : "Import"}
          </button>
          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="hidden"
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(event) => {
              if (event.currentTarget.files?.length) onImport(event.currentTarget.files);
              event.currentTarget.value = "";
            }}
          />
        </div>
      </div>
      <div className="max-h-[340px] overflow-y-auto p-2">
        {createError ? <div role="alert" className="yz-notice yz-notice-danger mb-2">{createError}</div> : null}
        {diagnostics?.length ? (
          <div className="yz-notice yz-notice-warning mb-2">
            <div className="font-semibold">{isZh ? "部分外部 Skill 未加载" : "Some external skills were not loaded"}</div>
            {diagnostics.slice(0, 4).map((item, index) => (
              <div key={`${item.path ?? "skill"}-${index}`} className="mt-0.5 break-all">
                {item.path ? `${item.path}: ` : ""}{item.message ?? (isZh ? "格式无效" : "Invalid format")}
              </div>
            ))}
          </div>
        ) : null}
        {loading ? (
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">{isZh ? "加载 Skill..." : "Loading skills..."}</div>
        ) : error ? (
          <div role="alert" className="yz-notice yz-notice-danger">{error}</div>
        ) : skills.length === 0 ? (
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">{isZh ? "还没有可用 Skill。" : "No skills available yet."}</div>
        ) : (
          <div className="space-y-1">
            {skills.map((skill) => {
              const checked = selected.has(skill.id);
              return (
                <button
                  key={skill.id}
                  type="button"
                  aria-pressed={checked}
                  onClick={() => onToggleSkill(skill.id)}
                  className={`flex w-full min-w-0 items-start gap-2.5 rounded-md border px-2.5 py-2 text-left transition-colors ${checked ? "border-[var(--color-border-default)] bg-selected" : "border-transparent hover:bg-secondary"}`}
                >
                  <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[3px] border ${checked ? "border-[var(--color-action-primary)] bg-primary text-primary-foreground" : "border-input bg-transparent text-transparent"}`}>
                    <Check size={11} strokeWidth={3} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-foreground">{skill.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{skill.source ?? "skill"}</span>
                    </span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">@{skill.id}</span>
                    {skill.description ? <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted-foreground">{skill.description}</span> : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatPage({ activeBookId, mode = activeBookId ? "book" : "book-create", nav, theme, t, sse, active = true }: ChatPageProps) {
  // -- Store selectors --
  const rawMessages = useChatStore(chatSelectors.activeMessages);
  const frozenMessagesRef = useRef(rawMessages);
  if (active) frozenMessagesRef.current = rawMessages;
  const messages = active ? rawMessages : frozenMessagesRef.current;
  const activeSession = useChatStore(chatSelectors.activeSession);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const storeInput = useChatStore((s) => s.input);
  const loading = useChatStore(chatSelectors.isActiveSessionStreaming);
  const chatStreaming = useChatStore(chatSelectors.isActiveSessionChatStreaming);
  const lastFailedSend = useChatStore(chatSelectors.activeSessionLastFailedSend);
  const selectedModel = useChatStore((s) => s.selectedModel);
  const selectedService = useChatStore((s) => s.selectedService);
  // -- Store actions --
  const setStoreInput = useChatStore((s) => s.setInput);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const retryLastSend = useChatStore((s) => s.retryLastSend);
  const abortSession = useChatStore((s) => s.abortSession);
  const setSelectedModel = useChatStore((s) => s.setSelectedModel);
  const loadSessionList = useChatStore((s) => s.loadSessionList);
  const createSession = useChatStore((s) => s.createSession);
  const markProposalResolved = useChatStore((s) => s.markProposalResolved);
  const clearProposalResolution = useChatStore((s) => s.clearProposalResolution);
  const loadSessionDetail = useChatStore((s) => s.loadSessionDetail);
  const focusSession = useChatStore((s) => s.focusSession);
  const setSessionPlayMode = useChatStore((s) => s.setSessionPlayMode);
  const reasoningEffort = useReasoningEffortStore((s) => s.value);
  const setReasoningEffort = useReasoningEffortStore((s) => s.setValue);
  const requestReasoningEffort = reasoningEffort && reasoningEffort !== "auto" ? reasoningEffort : undefined;

  // CP-01: 按会话/页面键隔离草稿输入，避免切换书籍时未发送文本串到另一本书。
  const draftKey = activeSessionId ?? (activeBookId ? `book:${activeBookId}` : mode);
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({});
  const input = draftsByKey[draftKey] ?? "";
  const setInput = useCallback((value: string) => {
    setDraftsByKey((prev) => (prev[draftKey] === value ? prev : { ...prev, [draftKey]: value }));
    setStoreInput(value);
  }, [draftKey, setStoreInput]);

  // 同步外部清空 store input（例如 sendMessage 触发清空）时清理当前会话草稿。
  const prevStoreInputRef = useRef(storeInput);
  useEffect(() => {
    if (prevStoreInputRef.current !== storeInput && storeInput === "" && active) {
      setDraftsByKey((prev) => (prev[draftKey] ? { ...prev, [draftKey]: "" } : prev));
    }
    prevStoreInputRef.current = storeInput;
  }, [storeInput, draftKey, active]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<ScrollFrameId | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoScrollPinnedRef = useRef(true);
  const serializingRef = useRef(false);

  const isZh = t("nav.connected") === "\u5DF2\u8FDE\u63A5";
  const hasBook = Boolean(activeBookId);
  const currentSessionKind: ChatSessionKind = activeSession?.sessionKind
    ?? (mode === "interactive-film-authoring" ? "interactive-film-authoring"
      : mode === "book-create" ? "book-create"
      : activeBookId ? "book" : "chat");
  const playMode = activeSession?.playMode;
  // A play session must pick its playstyle (点着玩 / 自由玩) before chatting.
  const needsPlayModeChoice = currentSessionKind === "play" && !playMode;
  // Even in 点着玩 the world is shaped by free typing first; the choice panel
  // only replaces the input once play has actually started (a play tool
  // produced choices).
  const playChoiceSet = useMemo(
    () => (currentSessionKind === "play" && playMode === "guided" ? latestPlayChoiceSet(messages) : null),
    [currentSessionKind, playMode, messages],
  );
  const [consumedPlayChoiceKey, setConsumedPlayChoiceKey] = useState<string | null>(null);
  const playChoices = playChoiceSet?.choices ?? [];
  const showChoicePanel = shouldShowPlayChoicePanel({
    playMode,
    choiceSetKey: playChoiceSet?.key ?? null,
    consumedChoiceKey: consumedPlayChoiceKey,
    choiceCount: playChoices.length,
  });
  // World panel (holdings / state / relations) defaults collapsed; the scene
  // image and choices live in the chat center now, opened on demand.
  const [worldPanelOpen, setWorldPanelOpen] = useState(false);
  const [playImageError, setPlayImageError] = useState<string | null>(null);
  const [playImageMenuOpen, setPlayImageMenuOpen] = useState(false);
  const [playImageSettings, setPlayImageSettings] = useState<PlayImageSettings>({ actors: false, moments: false, inventory: false });
  const [playImageCoverReady, setPlayImageCoverReady] = useState(false);
  const [skillPanelOpen, setSkillPanelOpen] = useState(false);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [skillSaving, setSkillSaving] = useState(false);
  const [skillCreateError, setSkillCreateError] = useState<string | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const { data: skillsData, loading: skillsLoading, error: skillsError, refetch: refetchSkills } = useApi<SkillsResponse>("/skills");
  const worldPanelInsetClass = currentSessionKind === "play" && worldPanelOpen ? "lg:pr-[380px]" : "";
  const availableSkills = skillsData?.skills ?? [];
  const selectedSkills = useMemo(
    () => selectedSkillIds
      .map((id) => availableSkills.find((skill) => skill.id === id))
      .filter((skill): skill is StudioSkill => Boolean(skill)),
    [availableSkills, selectedSkillIds],
  );

  // Derived: is the assistant currently streaming/thinking/executing tools?
  const isStreaming = useMemo(() => {
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return false;
    return last.thinkingStreaming === true
      || !last.content
      || (last.toolExecutions?.some(t => t.status === "running" || t.status === "processing") ?? false);
  }, [messages]);

  // -- Model picker: read raw state, derive with useMemo (stable refs) --
  const services = useServiceStore((s) => s.services);
  const servicesLoading = useServiceStore((s) => s.servicesLoading);
  const bankModelsLoading = useServiceStore((s) => s.bankModelsLoading);
  const customModelsLoading = useServiceStore((s) => s.customModelsLoading);
  const modelsByService = useServiceStore((s) => s.modelsByService);
  const fetchServices = useServiceStore((s) => s.fetchServices);
  const fetchBankModels = useServiceStore((s) => s.fetchBankModels);
  const fetchCustomModels = useServiceStore((s) => s.fetchCustomModels);
  const { data: serviceConfigData, error: serviceConfigError, loading: serviceConfigLoading } = useApi<ServiceConfigPayload>("/services/config");
  const serviceConfigLoaded = !serviceConfigLoading || Boolean(serviceConfigData) || Boolean(serviceConfigError);
  const configuredModelSelection = useMemo<ChatPageModelPreference | null>(() => {
    if (!serviceConfigData) return null;
    return {
      service: serviceConfigData.service ?? null,
      model: serviceConfigData.defaultModel ?? null,
    };
  }, [serviceConfigData]);

  useEffect(() => { void fetchServices(); }, [fetchServices]);
  useEffect(() => {
    void fetchBankModels();
    void fetchCustomModels();
  }, [fetchBankModels, fetchCustomModels]);

  const modelPickerStatus = useMemo(() => {
    if (servicesLoading || services.length === 0) return "loading" as const;
    const connected = services.filter((s) => s.connected);
    if (connected.length === 0) return "no-models" as const;
    if (bankModelsLoading) return "loading" as const;
    if (connected.some((s) => (modelsByService[s.service]?.length ?? 0) > 0)) return "ready" as const;
    const hasConnectedBank = connected.some((s) => !s.service.startsWith("custom"));
    const hasConnectedCustom = connected.some((s) => s.service.startsWith("custom"));
    if (!hasConnectedBank && hasConnectedCustom && customModelsLoading) return "loading" as const;
    return "no-models" as const;
  }, [services, servicesLoading, bankModelsLoading, customModelsLoading, modelsByService]);

  const modelStatusUrl = useMemo(() => {
    if (!selectedService) return "";
    const params = new URLSearchParams();
    params.set("service", selectedService);
    if (selectedModel && selectedModel !== "auto") params.set("model", selectedModel);
    return `/model-status?${params.toString()}`;
  }, [selectedService, selectedModel]);

  const { data: activeModelStatus, refetch: refetchModelStatus } = useApi<ModelStatusPayload>(modelStatusUrl);
  const { data: localAgentQuickInfo, refetch: refetchLocalAgentInfo } = useApi<LocalAgentQuickInfo>(
    services.some((s) => s.service === "local-agent") ? "/local-agent" : "",
  );
  const [switchingKernelId, setSwitchingKernelId] = useState<string | null>(null);
  const localAgentModelStatus = selectedService === "local-agent" ? activeModelStatus : null;
  const availableSwitchableKernels = useMemo(() => {
    const activePreset = localAgentQuickInfo?.status?.preset ?? localAgentModelStatus?.kernel?.id;
    return (localAgentQuickInfo?.kernels ?? []).filter((k) => k.available && k.id !== "custom" && k.id !== activePreset);
  }, [localAgentQuickInfo, localAgentModelStatus?.kernel?.id]);

  const handleSelectModel = useCallback((model: string, service: string) => {
    setSelectedModel(model, service);
    writeStoredChatModelSelection(model, service);
  }, [setSelectedModel]);

  const handleSwitchLocalKernel = useCallback(async (kernelId: string, mode?: string) => {
    if (switchingKernelId) return;
    setSwitchingKernelId(kernelId);
    try {
      await fetchJson("/local-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset: kernelId, ...(mode ? { mode } : {}), activate: true }),
      });
      invalidateApiPaths([
        "/api/v1/services",
        "/api/v1/services/config",
        "/api/v1/services/models",
        "/api/v1/local-agent",
        "/api/v1/model-status",
      ]);
      const svc = useServiceStore.getState();
      await Promise.all([
        svc.refreshServices(),
        svc.fetchBankModels(),
        refetchLocalAgentInfo({ force: true }),
      ]);
      handleSelectModel("auto", "local-agent");
      void refetchModelStatus({ force: true });
      notify({ kind: "success", title: isZh ? `已切换本机内核至 ${kernelId}` : `Switched local kernel to ${kernelId}` });
    } catch (error) {
      notify({
        kind: "error",
        title: isZh ? "切换本机内核失败" : "Failed to switch local kernel",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSwitchingKernelId(null);
    }
  }, [handleSelectModel, isZh, refetchLocalAgentInfo, refetchModelStatus, switchingKernelId]);

  const groupedModels = useMemo(() => {
    const base = services
      .filter((s) => s.connected && (modelsByService[s.service]?.length ?? 0) > 0)
      .map((s) => {
        if (s.service !== "local-agent") {
          return { service: s.service, label: s.label, models: modelsByService[s.service]! };
        }
        const merged: Array<{ id: string; name?: string }> = [...(modelsByService[s.service] ?? [])];
        const seen = new Set(merged.map((m) => m.id));
        const liveModels = localAgentModelStatus?.models ?? [];
        for (const raw of liveModels) {
          const id = (typeof raw === "string" ? raw : (raw as { id?: string })?.id)?.trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const name = typeof raw === "string" ? id : ((raw as { displayName?: string; name?: string })?.displayName || (raw as { name?: string })?.name || id);
          merged.push({ id, name });
        }
        if (selectedService === "local-agent" && selectedModel && selectedModel !== "auto" && !seen.has(selectedModel)) {
          merged.push({ id: selectedModel, name: selectedModel });
        }
        const kernelLabel = localAgentModelStatus?.kernel?.label?.trim();
        return {
          service: s.service,
          label: kernelLabel ? `${s.label} · ${kernelLabel}` : s.label,
          models: merged,
        };
      });
    return base;
  }, [services, modelsByService, localAgentModelStatus, selectedService, selectedModel]);

  const composerReasoningOptions = useMemo(() => {
    const raw = activeModelStatus?.reasoningOptions
      ?? activeModelStatus?.capabilities?.reasoningEffort?.options
      ?? [];
    const filtered = raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    const supported = Boolean(
      filtered.length > 0
      || activeModelStatus?.capabilities?.supportsReasoningEffort
      || activeModelStatus?.capabilities?.reasoningEffort?.supported,
    );
    if (!supported) return { supported: false, options: [] as string[], defaultValue: undefined as string | undefined };
    const options: string[] = ["auto"];
    for (const opt of filtered.length > 0 ? filtered : ["low", "medium", "high"]) {
      if (!options.includes(opt)) options.push(opt);
    }
    const defaultValue = activeModelStatus?.reasoningDefault
      ?? activeModelStatus?.capabilities?.reasoningEffort?.default
      ?? undefined;
    return { supported: true, options, defaultValue };
  }, [activeModelStatus]);

  useEffect(() => {
    if (!activeModelStatus || reasoningEffort === "auto") return;
    if (composerReasoningOptions.supported && composerReasoningOptions.options.length > 1 && !composerReasoningOptions.options.includes(reasoningEffort)) {
      setReasoningEffort("auto");
    }
  }, [activeModelStatus, composerReasoningOptions, reasoningEffort, setReasoningEffort]);

  const selectedModelLabel = useMemo(() => {
    if (!selectedModel) return isZh ? "选择模型" : "Select model";
    if (selectedService === "local-agent") {
      const kLabel = formatKernelDisplay(
        localAgentModelStatus?.kernel?.id,
        localAgentModelStatus?.kernel?.label,
        localAgentModelStatus?.activeMode ?? localAgentModelStatus?.kernel?.mode,
        "local-agent",
      );
      if (selectedModel === "auto") return kLabel;
      return `${kLabel} · ${selectedModel}`;
    }
    const group = groupedModels.find((item) => item.service === selectedService);
    const model = group?.models.find((item) => item.id === selectedModel);
    const modelLabel = model?.name ?? selectedModel;
    return group ? `${group.label} · ${modelLabel}` : modelLabel;
  }, [groupedModels, selectedModel, selectedService, localAgentModelStatus, isZh]);

  // Auto-select from locally remembered choice first, then saved service config, then first available model.
  useEffect(() => {
    if (!serviceConfigLoaded) return;
    const storedPref = readStoredChatModelSelection();
    const nextSelection = pickModelSelection(
      groupedModels,
      selectedModel,
      selectedService,
      storedPref ?? configuredModelSelection,
    );
    if (nextSelection) {
      setSelectedModel(nextSelection.model, nextSelection.service);
    }
  }, [configuredModelSelection, groupedModels, selectedModel, selectedService, serviceConfigLoaded, setSelectedModel]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  // Auto-scroll only while active and the reader is already near the bottom. Streaming
  // updates use instant scroll to avoid piling up smooth-scroll animations.
  useEffect(() => {
    if (!active) return undefined;
    const el = scrollRef.current;
    if (!el) return undefined;
    if (!autoScrollPinnedRef.current) return undefined;

    if (scrollFrameRef.current !== null) {
      cancelScrollFrame(scrollFrameRef.current);
    }

    scrollFrameRef.current = requestScrollFrame(() => {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: getChatScrollBehavior(loading || isStreaming),
      });
      scrollFrameRef.current = null;
    });

    return () => {
      if (scrollFrameRef.current !== null) {
        cancelScrollFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    };
  }, [active, messages, loading, isStreaming]);

  useEffect(() => {
    autoScrollPinnedRef.current = true;
  }, [activeSessionId]);

  // Entering a book loads its latest session; book-create mode persists its orphan session in localStorage.
  useEffect(() => {
    // 保活页面被隐藏时不抢占会话焦点；重新显示时再恢复本页对应会话。
    if (!active) return undefined;
    let cancelled = false;

    void (async () => {
      if (!activeBookId && mode === "project-chat") {
        const state = useChatStore.getState();
        const currentSession = state.activeSessionId ? state.sessions[state.activeSessionId] : null;
        if (currentSession?.bookId === null && currentSession.isDraft) {
          return;
        }
      }

      if (activeBookId) {
        await loadSessionList(activeBookId);
        if (cancelled) return;

        const state = useChatStore.getState();
        const currentSession = state.activeSessionId ? state.sessions[state.activeSessionId] : null;
        if (currentSession?.bookId === activeBookId) {
          await loadSessionDetail(currentSession.sessionId);
          return;
        }
        const ids = state.sessionIdsByBook[activeBookId] ?? [];
        if (ids.length > 0) {
          const remembered = state.lastSessionIdByBook?.[activeBookId];
          const targetId = remembered && ids.includes(remembered) ? remembered : ids[0]!;
          focusSession(targetId);
          await loadSessionDetail(targetId);
          return;
        }

        await createSession(activeBookId, mode === "interactive-film-authoring" ? "interactive-film-authoring" : "book");
        return;
      }

      const existingId = mode === "project-chat"
        ? getProjectChatSessionId()
        : getBookCreateSessionId();
      if (existingId) {
        await loadSessionDetail(existingId);
        if (cancelled) return;

        const state = useChatStore.getState();
        const session = state.sessions[existingId];
        if (session && session.bookId === null && (mode !== "project-chat" || session.messages.length > 0)) {
          focusSession(existingId);
          return;
        }
      }

      if (mode === "project-chat") {
        const projectSessions = await loadSessionList(null);
        if (cancelled) return;

        const reusableSessionId = pickProjectChatSessionId(projectSessions);
        if (reusableSessionId) {
          focusSession(reusableSessionId);
          await loadSessionDetail(reusableSessionId);
          if (!cancelled) setProjectChatSessionId(reusableSessionId);
          return;
        }
      }

      const newSessionId = await createSession(null, mode === "book-create" ? "book-create" : "chat");
      if (!cancelled) {
        if (mode === "project-chat") {
          setProjectChatSessionId(newSessionId);
        } else {
          setBookCreateSessionId(newSessionId);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active, activeBookId, createSession, focusSession, loadSessionDetail, loadSessionList, mode]);

  const addAttachedFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files);
    const accepted: File[] = [];
    const errors: string[] = [];
    let totalBytes = attachedFiles.reduce((sum, f) => sum + f.size, 0);
    let count = attachedFiles.length;
    for (const file of incoming) {
      if (count >= MAX_CHAT_ATTACHMENTS) {
        errors.push(isZh ? `最多只能添加 ${MAX_CHAT_ATTACHMENTS} 个附件` : `Maximum ${MAX_CHAT_ATTACHMENTS} attachments`);
        break;
      }
      if (file.size > MAX_CHAT_ATTACHMENT_BYTES) {
        errors.push(`${file.name} > ${formatFileSize(MAX_CHAT_ATTACHMENT_BYTES)}`);
        continue;
      }
      if (totalBytes + file.size > MAX_CHAT_TOTAL_ATTACHMENT_BYTES) {
        errors.push(isZh
          ? `附件总大小超过 ${formatFileSize(MAX_CHAT_TOTAL_ATTACHMENT_BYTES)}`
          : `Total attachment size exceeds ${formatFileSize(MAX_CHAT_TOTAL_ATTACHMENT_BYTES)}`);
        continue;
      }
      totalBytes += file.size;
      count += 1;
      accepted.push(file);
    }
    if (accepted.length > 0) {
      setAttachedFiles((prev) => [...prev, ...accepted].slice(0, MAX_CHAT_ATTACHMENTS));
    }
    setAttachmentError(errors.length > 0
      ? (isZh ? `部分文件未添加：${errors.join("、")}` : `Some files were skipped: ${errors.join(", ")}`)
      : null);
  };

  const onSend = async (text: string) => {
    if (!activeSessionId || serializingRef.current) return;
    const hasPendingMessage = Boolean(text.trim()) || attachedFiles.length > 0;
    if (!hasPendingMessage) {
      if (chatStreaming) await abortSession(activeSessionId, "chat");
      else if (loading) await abortSession(activeSessionId, "all");
      return;
    }
    const filesSnapshot = attachedFiles;
    const skillsSnapshot = selectedSkillIds;
    const requestedSkills = selectedSkillIdsForSend(skillsSnapshot);
    const draftSnapshot = text;
    autoScrollPinnedRef.current = true;
    serializingRef.current = true;
    let attachments: ChatAttachmentPayload[];
    try {
      attachments = await serializeChatAttachments(filesSnapshot);
    } catch (error) {
      serializingRef.current = false;
      setAttachmentError(error instanceof Error ? error.message : String(error));
      return;
    }
    serializingRef.current = false;
    // 在发送被接受时立即清空附件与 Skill，避免重复附带到下一条消息。
    setAttachedFiles([]);
    setAttachmentError(null);
    if (requestedSkills?.length) {
      setSelectedSkillIds([]);
      setSkillPanelOpen(false);
    }
    setDraftsByKey((prev) => ({ ...prev, [draftKey]: "" }));
    try {
      if (chatStreaming) {
        await abortSession(activeSessionId, "chat");
      }
      await sendMessage(activeSessionId, draftSnapshot, {
        activeBookId,
        sessionKind: currentSessionKind,
        actionSource: "free-text",
        requestedSkills,
        attachments,
        ...(requestReasoningEffort ? { reasoningEffort: requestReasoningEffort } : {}),
      });
    } catch (error) {
      // 发送前失败时恢复附件与 Skill，避免丢失用户准备的内容。
      setAttachedFiles(filesSnapshot);
      if (requestedSkills?.length) setSelectedSkillIds(skillsSnapshot);
      setDraftsByKey((prev) => ({ ...prev, [draftKey]: draftSnapshot }));
      setAttachmentError(error instanceof Error ? error.message : String(error));
    }
  };

  const importProjectSkill = async (files: FileList) => {
    setSkillSaving(true);
    setSkillCreateError(null);
    try {
      const serialized = await serializeSkillFolder(files);
      const response = await postApi<{ skill: StudioSkill }>("/skills/import", { files: serialized });
      await refetchSkills();
      setSelectedSkillIds((prev) => prev.includes(response.skill.id) ? prev : [...prev, response.skill.id]);
    } catch (error) {
      setSkillCreateError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillSaving(false);
    }
  };

  const handleQuickAction = (command: string, requestedIntent?: "write_next") => {
    if (!activeSessionId) return;
    autoScrollPinnedRef.current = true;
    void sendMessage(activeSessionId, command, {
      activeBookId,
      sessionKind: currentSessionKind,
      actionSource: "quick-action",
      requestedIntent,
      ...(requestReasoningEffort ? { reasoningEffort: requestReasoningEffort } : {}),
    });
  };

  const handleProposedAction = useCallback(async (details: ProposedActionDetails) => {
    if (!selectedModel) {
      if (activeSessionId) {
        await sendMessage(activeSessionId, details.instruction ?? "", {
          activeBookId,
          sessionKind: details.targetSessionKind,
          actionSource: "button",
          requestedIntent: details.action,
          actionPayload: details.actionPayload,
        });
      } else {
        notify({ kind: "error", title: isZh ? "请先选择一个模型" : "Select a model first" });
      }
      return;
    }
    // Lock the proposal card so the production action can't be re-fired.
    markProposalResolved(details.execId, "confirmed");
    const targetPlayMode = details.targetSessionKind === "play"
      ? details.actionPayload?.playStart?.mode ?? activeSession?.playMode ?? (details.action === "play_start" ? "open" : undefined)
      : undefined;
    try {
      let targetSessionId = activeSessionId;
      if (!details.sameSession || !targetSessionId) {
        targetSessionId = await createSession(null, details.targetSessionKind, targetPlayMode);
      }
      autoScrollPinnedRef.current = true;
      const sendPromise = sendMessage(targetSessionId, details.instruction ?? "", {
        ...(details.sameSession && activeBookId ? { activeBookId } : {}),
        sessionKind: details.targetSessionKind,
        playMode: targetPlayMode,
        actionSource: "button",
        requestedIntent: details.action,
        actionPayload: details.actionPayload,
        requestedSkills: details.requestedSkills,
        ...(requestReasoningEffort ? { reasoningEffort: requestReasoningEffort } : {}),
      });
      void sendPromise.then(() => {
        const failed = useChatStore.getState().sessions[targetSessionId!]?.lastError;
        if (failed && details.action !== "play_start") {
          clearProposalResolution(details.execId);
          notify({ kind: "error", title: isZh ? "任务启动失败" : "Task failed to start", detail: failed });
        }
      }).catch((error: unknown) => {
        clearProposalResolution(details.execId);
        notify({
          kind: "error",
          title: isZh ? "任务启动失败" : "Task failed to start",
          detail: error instanceof Error ? error.message : String(error),
        });
      });
      // 会话已就绪并已发起生产请求后，再跳转到创作现场；避免失败时把用户晾在空页面。
      if (details.action !== "play_start") {
        if (nav.toCreation) nav.toCreation();
        else window.location.hash = "#/creation";
      }
    } catch (error) {
      clearProposalResolution(details.execId);
      notify({
        kind: "error",
        title: isZh ? "无法启动任务" : "Unable to start task",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }, [
    activeBookId,
    activeSession?.playMode,
    activeSessionId,
    clearProposalResolution,
    createSession,
    isZh,
    markProposalResolved,
    nav,
    requestReasoningEffort,
    selectedModel,
    sendMessage,
  ]);

  const handleRejectProposedAction = useCallback(async (details: ProposedActionDetails) => {
    markProposalResolved(details.execId, "rejected");
    if (!activeSessionId) return;
    autoScrollPinnedRef.current = true;
    const rejectionText = isZh
      ? `取消这次操作：${details.title ?? details.instruction}`
      : `Cancel this action: ${details.title ?? details.instruction}`;
    await sendMessage(activeSessionId, rejectionText, {
      activeBookId,
      sessionKind: currentSessionKind,
      actionSource: "button",
    });
  }, [activeBookId, activeSessionId, currentSessionKind, isZh, markProposalResolved, sendMessage]);

  const handleSelectNarrativeBranch = useCallback(async (forecastId: string, branchId: string) => {
    if (!activeSessionId || !activeBookId) return;
    autoScrollPinnedRef.current = true;
    await sendMessage(
      activeSessionId,
      buildNarrativeForecastSelectionInstruction(forecastId, branchId, isZh ? "zh" : "en"),
      {
        activeBookId,
        sessionKind: "book",
        actionSource: "button",
      },
    );
  }, [activeBookId, activeSessionId, isZh, sendMessage]);

  const handleRecheckNarrativeForecast = useCallback(async (forecastId: string) => {
    if (!activeSessionId || !activeBookId) return;
    autoScrollPinnedRef.current = true;
    await sendMessage(
      activeSessionId,
      buildNarrativeForecastRecheckInstruction(forecastId, isZh ? "zh" : "en"),
      {
        activeBookId,
        sessionKind: "book",
        actionSource: "button",
      },
    );
  }, [activeBookId, activeSessionId, isZh, sendMessage]);

  useEffect(() => { setPlayImageError(null); }, [activeSessionId]);

  useEffect(() => {
    if (!activeSessionId || currentSessionKind !== "play") return;
    let cancelled = false;
    void fetchJson<PlayRunImagePayload>(`/play/runs/${encodeURIComponent(activeSessionId)}/main`)
      .then((payload) => {
        if (!cancelled && payload.imageSettings) setPlayImageSettings(payload.imageSettings);
      })
      .catch(() => {
        // No persisted play world yet.
      });
    void fetchJson<CoverConfigResponse>("/cover/config")
      .then((cfg) => {
        if (cancelled) return;
        const selected = cfg.service ?? null;
        setPlayImageCoverReady(
          cfg.configured ?? (!!selected && (cfg.providers ?? []).some((p) => p.service === selected && p.connected)),
        );
      })
      .catch(() => {
        if (!cancelled) setPlayImageCoverReady(false);
      });
    return () => { cancelled = true; };
  }, [activeSessionId, currentSessionKind]);

  const togglePlayImageSetting = async (key: keyof PlayImageSettings) => {
    if (!activeSessionId || currentSessionKind !== "play" || !playImageCoverReady) return;
    const next = { ...playImageSettings, [key]: !playImageSettings[key] };
    setPlayImageSettings(next);
    setPlayImageError(null);
    try {
      await fetchJson(`/play/runs/${encodeURIComponent(activeSessionId)}/main/image-settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
    } catch (error) {
      setPlayImageSettings(playImageSettings);
      setPlayImageError(error instanceof Error ? error.message : String(error));
    }
  };

  const emptyGuidance = (() => {
    if (currentSessionKind === "short") {
      return isZh
        ? "说一个短篇方向、标题灵感、人物压力或核心冲突，我会走砚舟短篇生成正文、简介和封面。"
        : "Describe a short-fiction direction, title hook, pressure, or core conflict to run Yanzhou Short.";
    }
    if (currentSessionKind === "play") {
      return isZh
        ? "说一个可玩的世界、角色处境或开场动作，我会启动互动世界；之后你可以自由行动或点建议动作。"
        : "Describe a playable world, character situation, or opening action to start an interactive world.";
    }
    return isZh
      ? "\u544A\u8BC9\u6211\u4F60\u60F3\u5199\u4EC0\u4E48\u2014\u2014\u9898\u6750\u3001\u4E16\u754C\u89C2\u3001\u4E3B\u89D2\u3001\u6838\u5FC3\u51B2\u7A81"
      : "Tell me what you want to write \u2014 genre, world, protagonist, core conflict";
  })();

  return (
    <div className="flex h-full min-h-0 flex-1 min-w-0 flex-col relative bg-background">
      {mode === "book-create" && (
        <div data-testid="book-create-modebar" className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4">
          <span className="text-xs font-medium text-muted-foreground">{isZh ? "对话创建" : "Chat creation"}</span>
          {nav.toBookCreateForm && (
            <button
              type="button"
              data-testid="book-create-form-link"
              onClick={nav.toBookCreateForm}
              className="yz-btn yz-btn-outline h-6 shrink-0 text-xs"
            >
              {isZh ? "用表单精确创建" : "Use structured form"}
            </button>
          )}
        </div>
      )}

      {/* Message scroll area */}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const target = event.currentTarget;
          autoScrollPinnedRef.current = isChatScrollNearBottom({
            scrollTop: target.scrollTop,
            clientHeight: target.clientHeight,
            scrollHeight: target.scrollHeight,
          });
        }}
        className={`chat-message-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4 ${worldPanelInsetClass}`}
      >
        {needsPlayModeChoice ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-4 text-center select-none">
            <p className="max-w-md text-[13px] leading-6 text-muted-foreground">
              {isZh ? "选个玩法，进去再聊你想玩的世界。" : "Pick a playstyle, then describe the world you want in chat."}
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => { if (activeSessionId) setSessionPlayMode(activeSessionId, "guided"); }}
                className="min-w-[148px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] px-4 py-3 text-left transition-colors hover:bg-secondary"
              >
                <div className="text-[13px] font-semibold text-foreground">{isZh ? "点着玩" : "Choices"}</div>
                <div className="mt-1 text-xs leading-5 text-muted-foreground">{isZh ? "GM 给选项，点着推进" : "Pick from offered actions"}</div>
              </button>
              <button
                type="button"
                onClick={() => { if (activeSessionId) setSessionPlayMode(activeSessionId, "open"); }}
                className="min-w-[148px] rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] px-4 py-3 text-left transition-colors hover:bg-secondary"
              >
                <div className="text-[13px] font-semibold text-foreground">{isZh ? "自由玩" : "Free"}</div>
                <div className="mt-1 text-xs leading-5 text-muted-foreground">{isZh ? "自己打字，想干嘛干嘛" : "Type anything you want"}</div>
              </button>
            </div>
          </div>
        ) : messages.length === 0 && !loading ? (
          mode === "book-create" ? (
            <div className="flex h-full items-center justify-center px-6 py-8">
              <div className="w-full max-w-[760px] text-center">
                <h2 className="text-[26px] font-semibold tracking-[-0.02em] leading-[1.25] text-foreground">{isZh ? "从一个想法开始" : "Start with an idea"}</h2>
                <p className="mx-auto mt-3 max-w-xl text-[14px] leading-6 text-muted-foreground">
                  {isZh
                    ? "告诉我题材、主角和核心冲突。我会先整理成一张确认卡，由你确认后再开始创作。"
                    : "Tell me the genre, protagonist and core conflict. I will prepare a confirmation card before any writing starts."}
                </p>
                <div data-testid="book-create-starters" className="mt-7 grid w-full gap-3.5 text-left sm:grid-cols-3">
                  {BOOK_CREATE_STARTERS.map((starter) => (
                    <button
                      key={starter.key}
                      type="button"
                      onClick={() => setInput(isZh ? starter.promptZh : starter.promptEn)}
                      className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-4 text-left shadow-[var(--shadow-sm)] transition-all hover:border-[var(--color-border-strong)] hover:bg-secondary/50"
                    >
                      <div className="text-[14px] font-semibold text-foreground">{isZh ? starter.titleZh : starter.titleEn}</div>
                      <div className="mt-1.5 text-xs leading-5 text-muted-foreground">{isZh ? starter.descZh : starter.descEn}</div>
                    </button>
                  ))}
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>{isZh ? "点击灵感仅填入输入框，修改后再发送" : "Cards only fill the input; edit before sending"}</span>
                  {nav.toBookCreateForm && (
                    <button
                      type="button"
                      data-testid="book-create-form-link-empty"
                      onClick={nav.toBookCreateForm}
                      className="font-medium text-ink-accent hover:underline underline-offset-4"
                    >
                      {isZh ? "改用表单精确创建" : "Use structured form"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center select-none">
              <p className="max-w-lg text-[14px] leading-7 text-muted-foreground">{emptyGuidance}</p>
            </div>
          )
        ) : (
          <div className="mx-auto w-full max-w-[980px] space-y-5">
            {messages.map((msg, i) => (
              <div key={`${msg.timestamp}-${i}`}>
                {msg.role === "user" ? (
                  <ChatMessage role="user" content={msg.content} timestamp={msg.timestamp} theme={theme} />
                ) : msg.parts && msg.parts.length > 0 ? (
                  <>
                    {(() => {
                      type RenderItem =
                        | { kind: "thinking"; pi: number; part: Extract<typeof msg.parts[0], { type: "thinking" }> }
                        | { kind: "text"; pi: number; part: Extract<typeof msg.parts[0], { type: "text" }> }
                        | { kind: "tools"; parts: Array<Extract<typeof msg.parts[0], { type: "tool" }>>; startIdx: number };

                      const items: RenderItem[] = [];
                      for (let pi = 0; pi < msg.parts!.length; pi++) {
                        const part = msg.parts![pi];
                        if (part.type === "thinking") {
                          items.push({ kind: "thinking", pi, part });
                        } else if (part.type === "text") {
                          items.push({ kind: "text", pi, part });
                        } else if (part.type === "tool") {
                          const last = items[items.length - 1];
                          if (last?.kind === "tools") {
                            last.parts.push(part);
                          } else {
                            items.push({ kind: "tools", parts: [part], startIdx: pi });
                          }
                        }
                      }

                      return items.map((item) => {
                        if (item.kind === "thinking") {
                          return (
                            <div key={`t-${item.pi}`} className="mb-2">
                              <Reasoning defaultOpen={false} isStreaming={item.part.streaming}>
                                <ReasoningTrigger />
                                <ReasoningContent>{item.part.content}</ReasoningContent>
                              </Reasoning>
                            </div>
                          );
                        }
                        if (item.kind === "tools") {
                          return (
                            <ToolExecutionSteps
                              key={`x-${item.startIdx}`}
                              executions={item.parts.map(p => p.execution)}
                              onProposedAction={handleProposedAction}
                              onRejectProposedAction={handleRejectProposedAction}
                              onOpenFilmStudio={nav.toFilmStudio}
                              onSelectNarrativeBranch={handleSelectNarrativeBranch}
                              onRecheckNarrativeForecast={handleRecheckNarrativeForecast}
                            />
                          );
                        }
                        if (item.kind === "text" && item.part.content) {
                          return (
                            <ChatMessage
                              key={`c-${item.pi}`}
                              role="assistant"
                              content={item.part.content}
                              timestamp={msg.timestamp}
                              theme={theme}
                            />
                          );
                        }
                        return null;
                      });
                    })()}
                  </>
                ) : (
                  <ChatMessage
                    role={msg.role}
                    content={msg.content}
                    timestamp={msg.timestamp}
                    theme={theme}
                  />
                )}
              </div>
            ))}

            {loading && !isStreaming && (
              <div className="flex items-center gap-2 py-1 text-[13px] text-muted-foreground" role="status">
                <Loader2 size={14} className="animate-spin text-ink-accent" aria-hidden="true" />
                <span>{isZh ? "正在思考…" : "Thinking…"}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quick actions (only when a book is active) */}
      {hasBook && !showChoicePanel && (
        <div className={`shrink-0 ${worldPanelInsetClass}`}>
          <div className="mx-auto w-full max-w-[960px] px-4">
            <QuickActions
              onAction={handleQuickAction}
              disabled={loading || !activeSessionId}
              isZh={isZh}
            />
          </div>
        </div>
      )}

      {currentSessionKind === "play" && !needsPlayModeChoice && showChoicePanel && (
        <div className={`shrink-0 ${worldPanelInsetClass}`}>
          <PlayChoicePanel
            choices={playChoices}
            disabled={loading || !activeSessionId}
            isZh={isZh}
            onChoose={(action) => {
              if (!activeSessionId || !playChoiceSet) return;
              setConsumedPlayChoiceKey(playChoiceSet.key);
              autoScrollPinnedRef.current = true;
              void sendMessage(activeSessionId, action, { activeBookId, sessionKind: "play", actionSource: "button" });
            }}
          />
        </div>
      )}

      {lastFailedSend && !chatStreaming && activeSessionId ? (
        <div className={`shrink-0 ${worldPanelInsetClass}`}>
          <div className="mx-auto w-full max-w-[960px] px-4 pb-2">
            <button
              type="button"
              onClick={() => {
                autoScrollPinnedRef.current = true;
                void retryLastSend(activeSessionId);
              }}
              className="yz-btn yz-btn-outline h-7 text-xs"
            >
              <RotateCcw size={13} aria-hidden="true" />
              {isZh ? "重试上一条消息" : "Retry last message"}
            </button>
          </div>
        </div>
      ) : null}

      {needsPlayModeChoice ? null : (
        <div className={`shrink-0 border-t border-[var(--color-border-subtle)] bg-background px-5 pb-4 pt-3 ${worldPanelInsetClass}`}>
          <div className="mx-auto w-full max-w-[980px] space-y-2">
            <div className="relative rounded-2xl border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] shadow-[0_4px_20px_-6px_rgb(10_24_36/0.08)] transition-all focus-within:border-[var(--color-border-focus)] focus-within:ring-1 focus-within:ring-[var(--color-border-focus)]">
              {skillPanelOpen ? (
                <SkillPickerPanel
                  isZh={isZh}
                  skills={availableSkills}
                  diagnostics={skillsData?.diagnostics}
                  selectedSkillIds={selectedSkillIds}
                  loading={skillsLoading}
                  error={skillsError}
                  saving={skillSaving}
                  createError={skillCreateError}
                  onToggleSkill={(skillId) => setSelectedSkillIds((prev) => toggleSelectedSkillIds(prev, skillId))}
                  onImport={(files) => void importProjectSkill(files)}
                />
              ) : null}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={CHAT_ATTACHMENT_ACCEPT}
                className="hidden"
                onChange={(event) => {
                  if (event.currentTarget.files) addAttachedFiles(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
              />

              {selectedSkills.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-b border-[var(--color-border-subtle)] px-3 py-1.5">
                  {selectedSkills.map((skill) => (
                    <span
                      key={skill.id}
                      className="inline-flex items-center gap-1 rounded-[4px] bg-selected px-1.5 py-0.5 text-xs text-accent-foreground"
                    >
                      <span>{skill.name}</span>
                      <button
                        type="button"
                        onClick={() => setSelectedSkillIds((prev) => prev.filter((id) => id !== skill.id))}
                        className="rounded p-0.5 hover:bg-background/40"
                        aria-label={isZh ? `移除 ${skill.name}` : `Remove ${skill.name}`}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {(attachedFiles.length > 0 || attachmentError) && (
                <div className="border-b border-[var(--color-border-subtle)] px-3 py-1.5">
                  {attachedFiles.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {attachedFiles.map((file) => (
                        <span
                          key={`${file.name}-${file.size}-${file.lastModified}`}
                          className="inline-flex max-w-[220px] items-center gap-1.5 rounded-[4px] border border-[var(--color-border-subtle)] bg-secondary px-2 py-0.5 text-xs text-muted-foreground"
                          title={`${file.name} ${file.type || "application/octet-stream"} ${formatFileSize(file.size)}`}
                        >
                          <Paperclip size={12} aria-hidden="true" />
                          <span className="truncate">{file.name}</span>
                          <button
                            type="button"
                            onClick={() => setAttachedFiles((prev) => prev.filter((item) => item !== file))}
                            className="rounded p-0.5 hover:text-foreground"
                            aria-label={isZh ? `移除 ${file.name}` : `Remove ${file.name}`}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {attachmentError ? (
                    <div role="alert" className="mt-1 text-xs leading-5 text-danger-text">{attachmentError}</div>
                  ) : null}
                </div>
              )}

              {/* Full-width spacious composer textarea */}
              <div className="px-3.5 pt-2.5 pb-1">
                <textarea
                  ref={textareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void onSend(input); }
                  }}
                  placeholder={isZh
                    ? (mode === "book-create" ? "描述你想写的故事：题材、主角、核心冲突…" : "输入指令...")
                    : (mode === "book-create" ? "Describe your story: genre, protagonist, core conflict..." : "Enter command...")}
                  disabled={!activeSessionId}
                  rows={3}
                  className="chat-composer-input max-h-[260px] min-h-[78px] w-full resize-none overflow-y-auto bg-transparent text-[14px] leading-6 text-foreground placeholder:text-muted-foreground disabled:opacity-50 focus:outline-none"
                />
              </div>

              {/* Single unified compact composer toolbar */}
              <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setSkillPanelOpen((value) => !value)}
                  disabled={loading || !activeSessionId}
                  aria-expanded={skillPanelOpen}
                  className={`flex size-7 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${skillPanelOpen || selectedSkillIds.length > 0 ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
                  title={isZh ? "添加 Skill" : "Add skill"}
                  aria-label={isZh ? "添加 Skill" : "Add skill"}
                >
                  <Plus size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!activeSessionId}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40"
                  title={isZh ? "上传图片或资料" : "Attach files"}
                  aria-label={isZh ? "上传图片或资料" : "Attach files"}
                >
                  <Paperclip size={14} aria-hidden="true" />
                </button>

                <span className="mx-0.5 h-3.5 w-px bg-[var(--color-border-subtle)]" aria-hidden="true" />

                <ModelQuickTrigger compact />

                {modelPickerStatus === "loading" ? (
                  <span className="text-xs text-muted-foreground">{isZh ? "加载模型..." : "Loading models..."}</span>
                ) : modelPickerStatus === "ready" ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      data-testid="chat-model-picker"
                      className="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-[var(--color-border-subtle)] bg-background px-2 text-xs text-muted-foreground transition-colors hover:border-[var(--color-border-default)] hover:bg-secondary hover:text-foreground"
                    >
                      <span className="max-w-[240px] truncate font-medium text-foreground" title={selectedModelLabel}>
                        {selectedModelLabel}
                      </span>
                      <ChevronDown size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <ModelPickerContent
                      groupedModels={groupedModels}
                      selectedModel={selectedModel}
                      selectedService={selectedService}
                      allowCustomLocalModel={groupedModels.some((g) => g.service === "local-agent")}
                      switchableKernels={availableSwitchableKernels}
                      switchingKernelId={switchingKernelId}
                      onSwitchKernel={(id, mode) => void handleSwitchLocalKernel(id, mode)}
                      onSelect={handleSelectModel}
                      onManage={() => nav.toServices()}
                    />
                  </DropdownMenu>
                ) : (
                  <button
                    type="button"
                    onClick={() => nav.toServices()}
                    className="h-7 rounded-md px-2 text-xs font-medium text-ink-accent transition-colors hover:bg-selected"
                  >
                    {isZh ? "配置模型" : "Set up models"}
                  </button>
                )}

                {composerReasoningOptions.supported ? (
                  <label className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--color-border-subtle)] bg-background px-2 text-xs text-muted-foreground transition-colors hover:border-[var(--color-border-default)]">
                    <span className="shrink-0">{isZh ? "思考" : "Effort"}</span>
                    <select
                      data-testid="reasoning-effort-select"
                      aria-label={isZh ? "思考强度" : "Reasoning effort"}
                      value={composerReasoningOptions.options.includes(reasoningEffort) ? reasoningEffort : "auto"}
                      onChange={(event) => setReasoningEffort(event.target.value)}
                      className="max-w-[132px] cursor-pointer bg-transparent text-xs font-medium text-foreground focus:outline-none"
                    >
                      {composerReasoningOptions.options.map((opt) => (
                        <option key={opt} value={opt} className="bg-popover text-foreground">
                          {opt === "auto"
                            ? (composerReasoningOptions.defaultValue && composerReasoningOptions.defaultValue !== "auto"
                              ? (isZh ? `自动（${REASONING_EFFORT_LABELS[composerReasoningOptions.defaultValue]?.zh ?? composerReasoningOptions.defaultValue}）` : `Auto (${composerReasoningOptions.defaultValue})`)
                              : (isZh ? "自动" : "Auto"))
                            : (isZh ? (REASONING_EFFORT_LABELS[opt]?.zh ?? opt) : (REASONING_EFFORT_LABELS[opt]?.en ?? opt))}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : selectedService === "local-agent" ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (modelStatusUrl) {
                        void fetchJson<ModelStatusPayload>(`${modelStatusUrl}&refresh=1`).then(() => refetchModelStatus({ force: true })).catch(() => undefined);
                      }
                    }}
                    title={isZh ? "当前内核未声明思考强度选项，点击重新探测" : "Kernel has not reported reasoning effort options; click to re-probe"}
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <span>{isZh ? "思考：内核默认" : "Effort: default"}</span>
                  </button>
                ) : null}

                <div className="ml-auto flex items-center gap-1.5">
                  {currentSessionKind === "play" && (
                    <>
                      <button
                        type="button"
                        onClick={() => setWorldPanelOpen((v) => !v)}
                        aria-pressed={worldPanelOpen}
                        className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${worldPanelOpen ? "bg-selected text-accent-foreground font-medium" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
                        title={isZh ? "查看世界：持有 / 状态 / 关系" : "View world: holdings / state / relations"}
                      >
                        <Gamepad2 size={14} aria-hidden="true" />
                        <span>{isZh ? "查看世界" : "View World"}</span>
                      </button>

                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setPlayImageMenuOpen((value) => !value)}
                          disabled={loading || !activeSessionId}
                          title={isZh ? "自动配图" : "Auto illustration"}
                          aria-label={isZh ? "自动配图" : "Auto illustration"}
                          aria-expanded={playImageMenuOpen}
                          className={`flex size-7 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${playImageMenuOpen || playImageSettings.actors || playImageSettings.moments || playImageSettings.inventory ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
                        >
                          <Palette size={14} aria-hidden="true" />
                        </button>
                        {playImageMenuOpen ? (
                          <div className="absolute bottom-full right-0 z-30 mb-2 w-48 rounded-lg border border-[var(--color-border-default)] bg-popover p-2 shadow-[var(--shadow-popover)]">
                            <div className="px-1.5 pb-1 text-xs font-medium text-muted-foreground">
                              {isZh ? "自动配图" : "Auto illustration"}
                            </div>
                            {(["actors", "moments", "inventory"] as const).map((key) => (
                              <label
                                key={key}
                                className={`flex items-center gap-2 rounded px-1.5 py-1.5 text-xs ${playImageCoverReady ? "cursor-pointer text-foreground hover:bg-secondary" : "cursor-not-allowed text-muted-foreground/50"}`}
                                title={playImageCoverReady ? undefined : (isZh ? "先在「模型配置」里配好生图 API 才能开启" : "Configure an image API in Model Settings first")}
                              >
                                <input
                                  type="checkbox"
                                  disabled={!playImageCoverReady}
                                  checked={playImageCoverReady && playImageSettings[key]}
                                  onChange={() => void togglePlayImageSetting(key)}
                                />
                                {key === "actors"
                                  ? (isZh ? "为角色配图" : "Characters")
                                  : key === "moments"
                                    ? (isZh ? "为时刻配图" : "Moments")
                                    : (isZh ? "为背包配图" : "Inventory")}
                              </label>
                            ))}
                            {!playImageCoverReady ? (
                              <p className="mt-1 px-1.5 text-xs text-muted-foreground">
                                {isZh ? "未检测到生图 API。" : "No image API configured."}
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void onSend(input)}
                    disabled={(!input.trim() && attachedFiles.length === 0 && !loading) || !activeSessionId}
                    data-action={loading && !input.trim() && attachedFiles.length === 0 ? "chat-stop" : "chat-send"}
                    aria-label={
                      loading && !input.trim() && attachedFiles.length === 0
                        ? (isZh ? "停止生成" : "Stop generating")
                        : (isZh ? "发送消息" : "Send message")
                    }
                    title={
                      loading && !input.trim() && attachedFiles.length === 0
                        ? chatStreaming
                          ? (isZh ? "停止当前回复" : "Stop current reply")
                          : (isZh ? "停止后台任务" : "Stop background task")
                        : (isZh ? "发送消息" : "Send message")
                    }
                    className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-40"
                  >
                    {loading && !input.trim() && attachedFiles.length === 0
                      ? <Square size={12} fill="currentColor" aria-hidden="true" />
                      : <ArrowUp size={15} strokeWidth={2.2} aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </div>

            <ModelStatusBar
              sessionId={activeSessionId}
              service={selectedService}
              model={selectedModel}
              sseConnected={sse.connected}
              showReasoningSelector={false}
              className="px-1"
            />

            {playImageError ? (
              <p role="alert" className="text-right text-xs text-danger-text">
                {isZh ? `配图失败：${playImageError}` : `Image failed: ${playImageError}`}
              </p>
            ) : null}
          </div>
        </div>
      )}

      {currentSessionKind === "play" && activeSessionId && (
        <PlayHud
          sessionId={activeSessionId}
          isStreaming={loading}
          isZh={isZh}
          open={worldPanelOpen}
          onClose={() => setWorldPanelOpen(false)}
          imageSettings={playImageSettings}
          sessionTitle={activeSession?.title ?? null}
        />
      )}
      <ProjectArtifactDrawer />
    </div>
  );
}

function ModelPickerContent({
  groupedModels,
  selectedModel,
  selectedService,
  allowCustomLocalModel = false,
  switchableKernels = [],
  switchingKernelId = null,
  onSwitchKernel,
  onSelect,
  onManage,
}: {
  groupedModels: ReadonlyArray<{ service: string; label: string; models: ReadonlyArray<{ id: string; name?: string }> }>;
  selectedModel: string | null;
  selectedService: string | null;
  allowCustomLocalModel?: boolean;
  switchableKernels?: ReadonlyArray<{ readonly id: string; readonly label: string; readonly recommendedMode?: string }>;
  switchingKernelId?: string | null;
  onSwitchKernel?: (kernelId: string, mode?: string) => void;
  onSelect: (model: string, service: string) => void;
  onManage: () => void;
}) {
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => filterModelGroups(groupedModels, search), [groupedModels, search]);
  const trimmedSearch = search.trim();
  const hasExactMatch = trimmedSearch
    ? groupedModels.some((g) => g.models.some((m) => m.id.toLowerCase() === trimmedSearch.toLowerCase()))
    : true;

  return (
    <DropdownMenuContent side="top" align="start" className="flex max-h-96 w-80 flex-col p-1.5">
      <div className="border-b border-[var(--color-border-subtle)] px-2 py-1.5">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={allowCustomLocalModel ? "搜索或输入模型 ID..." : "搜索模型..."}
          aria-label="搜索模型"
          className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") return;
            e.stopPropagation();
            if (e.key === "Enter" && allowCustomLocalModel && trimmedSearch && !hasExactMatch) {
              e.preventDefault();
              onSelect(trimmedSearch, "local-agent");
              setSearch("");
            }
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {filtered.map((group) => (
          <div key={group.service}>
            <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
              {group.label}
            </div>
            {group.models.map((m) => {
              const isSelected = selectedModel === m.id && selectedService === group.service;
              return (
                <DropdownMenuItem
                  key={`${group.service}:${m.id}`}
                  onClick={() => onSelect(m.id, group.service)}
                >
                  <span className="flex flex-1 items-center justify-between gap-2">
                    <span className="truncate text-[13px]">{m.name ?? m.id}</span>
                    {isSelected && <Check size={13} className="shrink-0 text-ink-accent" aria-hidden="true" />}
                  </span>
                </DropdownMenuItem>
              );
            })}
          </div>
        ))}
        {!trimmedSearch && switchableKernels.length > 0 && onSwitchKernel && (
          <div className="mt-1 border-t border-[var(--color-border-subtle)] pt-1">
            <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
              快速切换其他本机内核
            </div>
            {switchableKernels.map((kernel) => (
              <DropdownMenuItem
                key={`switch-kernel:${kernel.id}`}
                disabled={switchingKernelId !== null}
                onClick={() => onSwitchKernel(kernel.id, kernel.recommendedMode)}
              >
                <span className="flex flex-1 items-center justify-between gap-2 text-xs">
                  <span className="truncate">{kernel.label}</span>
                  <span className="shrink-0 text-[11px] text-ink-accent">
                    {switchingKernelId === kernel.id ? "切换中…" : "切换"}
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
          </div>
        )}
        {allowCustomLocalModel && trimmedSearch && !hasExactMatch && (
          <div className="border-t border-[var(--color-border-subtle)] pt-1">
            <DropdownMenuItem
              onClick={() => {
                onSelect(trimmedSearch, "local-agent");
                setSearch("");
              }}
            >
              <span className="truncate text-xs text-ink-accent">使用本机内核模型：{trimmedSearch}</span>
            </DropdownMenuItem>
          </div>
        )}
        {filtered.length === 0 && !(allowCustomLocalModel && trimmedSearch) && (
          <div className="px-3 py-4 text-center text-xs text-muted-foreground">
            无匹配模型
          </div>
        )}
      </div>
      <div className="border-t border-[var(--color-border-subtle)]">
        <DropdownMenuItem onClick={onManage} className="text-accent-foreground">
          管理服务商与本机内核
        </DropdownMenuItem>
      </div>
    </DropdownMenuContent>
  );
}
