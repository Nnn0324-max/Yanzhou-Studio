import { create } from "zustand";
import { fetchJson, postApi, putApi } from "../hooks/use-api";
import type { LocalAgentKernelInfo, LocalAgentModelInfo, LocalAgentStatus } from "../api/local-agent";

export type EngineAvailability = "available" | "not_logged_in" | "unavailable" | "error";

export interface SwitchableModelOption {
  readonly key: string; // `${kind}:${engineId}:${modelId}`
  readonly kind: "local-agent" | "api";
  readonly engineId: string; // kernel preset id or API service id
  readonly engineLabel: string;
  readonly modelId: string;
  readonly modelLabel: string;
  readonly mode?: string;
  readonly status: EngineAvailability;
  readonly statusNote?: string;
  readonly supportsStreaming: boolean;
  readonly streamingMode: "delta" | "message" | "final" | "unknown";
  readonly isFreeHint?: boolean;
}

export interface RecentModelEntry {
  readonly key: string;
  readonly usedAt: number;
}

interface ServiceItemResponse {
  readonly service: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly connected?: boolean;
  readonly configured?: boolean;
  readonly hasSecret?: boolean;
  readonly status?: string;
  readonly error?: string;
  readonly models?: ReadonlyArray<string | { readonly id: string; readonly name?: string }>;
  readonly defaultModel?: string;
}

interface LocalAgentEndpointResponse {
  readonly status?: LocalAgentStatus;
  readonly kernels?: ReadonlyArray<LocalAgentKernelInfo>;
  readonly error?: string;
}

interface ModelStatusEndpointResponse {
  readonly service?: string;
  readonly model?: string;
  readonly isLocalAgent?: boolean;
  readonly activeMode?: string;
  readonly kernel?: {
    readonly id?: string;
    readonly label?: string;
    readonly mode?: string;
    readonly model?: string;
    readonly available?: boolean;
  } | null;
  readonly capabilities?: {
    readonly supportsStreaming?: boolean;
    readonly streamingMode?: string;
    readonly streaming?: string;
  };
}

const RECENT_MODELS_KEY = "yanzhou:recent-models.v1";

function loadRecentModels(): RecentModelEntry[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(RECENT_MODELS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecentModels(entries: ReadonlyArray<RecentModelEntry>): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(entries.slice(0, 12)));
  } catch {
    // ignore
  }
}

function normalizeModelEntries(
  raw: ReadonlyArray<LocalAgentModelInfo | string> | undefined,
): Array<{ id: string; label: string }> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Array<{ id: string; label: string }> = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: id });
    } else if (item && typeof item === "object" && typeof item.id === "string") {
      const id = item.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: item.displayName || item.name || id });
    }
  }
  return out;
}

function resolveStreamingMode(
  raw?: string,
  supportsStreaming?: boolean,
): "delta" | "message" | "final" | "unknown" {
  if (raw === "delta" || raw === "message" || raw === "final") return raw;
  if (supportsStreaming === true) return "delta";
  if (supportsStreaming === false) return "final";
  return "unknown";
}

function deriveKernelAvailability(kernel: LocalAgentKernelInfo): EngineAvailability {
  if (kernel.available) return "available";
  const note = kernel.note ?? "";
  if (/登录|login|auth|未认证|凭据/i.test(note)) return "not_logged_in";
  if (/错|fail|error|异常/i.test(note)) return "error";
  return "unavailable";
}

export interface ModelSwitcherState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly switching: boolean;
  readonly error: string | null;
  readonly options: ReadonlyArray<SwitchableModelOption>;
  readonly activeKey: string | null;
  readonly activeEngineLabel: string;
  readonly activeModelLabel: string;
  readonly activeService: string;
  readonly activeModel: string;
  readonly activeStreamingMode: "delta" | "message" | "final" | "unknown";
  readonly activeSupportsStreaming: boolean;
  readonly recent: ReadonlyArray<RecentModelEntry>;
  readonly roleOverrides: Readonly<Record<string, string>>;
  readonly lastRefreshedAt: number | null;
  setOpen(open: boolean): void;
  toggleOpen(): void;
  refresh(force?: boolean): Promise<void>;
  selectOption(option: SwitchableModelOption): Promise<void>;
  saveRoleOverrides(overrides: Record<string, string>): Promise<void>;
}

let inflightRefresh: Promise<void> | null = null;

export const useModelSwitcherStore = create<ModelSwitcherState>()((set, get) => ({
  open: false,
  loading: false,
  switching: false,
  error: null,
  options: [],
  activeKey: null,
  activeEngineLabel: "检测中…",
  activeModelLabel: "",
  activeService: "",
  activeModel: "",
  activeStreamingMode: "unknown",
  activeSupportsStreaming: false,
  recent: loadRecentModels(),
  roleOverrides: {},
  lastRefreshedAt: null,

  setOpen: (open) => {
    set({ open });
    if (open) {
      void get().refresh(false);
    }
  },

  toggleOpen: () => {
    const next = !get().open;
    set({ open: next });
    if (next) {
      void get().refresh(false);
    }
  },

  refresh: async (force = false) => {
    const last = get().lastRefreshedAt;
    if (!force && last && Date.now() - last < 8000 && get().options.length > 0) {
      return;
    }
    if (inflightRefresh) return inflightRefresh;
    set({ loading: true, error: null });

    inflightRefresh = (async () => {
      try {
        const [localAgentRes, servicesRes, modelStatusRes, overridesRes] = await Promise.all([
          fetchJson<LocalAgentEndpointResponse>("/local-agent").catch(() => null),
          fetchJson<{ services?: ReadonlyArray<ServiceItemResponse> } | ReadonlyArray<ServiceItemResponse>>("/services").catch(() => null),
          fetchJson<ModelStatusEndpointResponse>("/model-status").catch(() => null),
          fetchJson<{ overrides?: Record<string, unknown> }>("/project/model-overrides").catch(() => null),
        ]);

        const options: SwitchableModelOption[] = [];

        // 1. 本机 Agent 内核（完全读取后端实时检测结果，不写死可用性）
        const kernels = localAgentRes?.kernels ?? [];
        const localStatus = localAgentRes?.status;

        for (const kernel of kernels) {
          if (kernel.id === "custom" && !kernel.available && !localStatus?.command) continue;
          const availability = deriveKernelAvailability(kernel);
          const streamRaw = kernel.capabilities?.streamingMode ?? kernel.capabilities?.streaming ?? kernel.streaming;
          const supportsStreaming = kernel.capabilities?.supportsStreaming ?? (streamRaw === "delta");
          const streamingMode = resolveStreamingMode(streamRaw, supportsStreaming);
          const mode = (localStatus?.preset === kernel.id ? localStatus.mode : undefined) ?? kernel.recommendedMode ?? kernel.modes?.[0];

          // 合并内核发现的模型与当前已选模型
          const discoveredModels = normalizeModelEntries(kernel.models);
          if (localStatus?.preset === kernel.id && localStatus.models?.length) {
            for (const m of normalizeModelEntries(localStatus.models)) {
              if (!discoveredModels.some((x) => x.id === m.id)) {
                discoveredModels.push(m);
              }
            }
          }
          if (localStatus?.preset === kernel.id && localStatus.model && localStatus.model !== "auto") {
            if (!discoveredModels.some((x) => x.id === localStatus.model)) {
              discoveredModels.unshift({ id: localStatus.model, label: localStatus.model });
            }
          }

          // 总是提供一个内核默认选项（自动/内核默认模型），便于快速切换
          options.push({
            key: `local-agent:${kernel.id}:auto`,
            kind: "local-agent",
            engineId: kernel.id,
            engineLabel: kernel.label || kernel.id,
            modelId: "auto",
            modelLabel: "内核默认模型",
            mode,
            status: availability,
            statusNote: kernel.note,
            supportsStreaming,
            streamingMode,
          });

          for (const model of discoveredModels) {
            const isFree = /free|免费|big-pickle|minimax-m2\.5-free|nemotron|gpt-5-nano|trinity/i.test(model.id);
            options.push({
              key: `local-agent:${kernel.id}:${model.id}`,
              kind: "local-agent",
              engineId: kernel.id,
              engineLabel: kernel.label || kernel.id,
              modelId: model.id,
              modelLabel: model.label,
              mode,
              status: availability,
              statusNote: kernel.note,
              supportsStreaming,
              streamingMode,
              isFreeHint: isFree,
            });
          }
        }

        // 2. 已连接的 API 服务商
        const rawServices: ReadonlyArray<ServiceItemResponse> = Array.isArray(servicesRes)
          ? servicesRes
          : (servicesRes && !Array.isArray(servicesRes) && Array.isArray((servicesRes as { services?: ReadonlyArray<ServiceItemResponse> }).services)
            ? (servicesRes as { services: ReadonlyArray<ServiceItemResponse> }).services
            : []);

        const connectedApiServices = rawServices.filter((svc) => {
          if (!svc || svc.service === "local-agent") return false;
          return Boolean(svc.connected || svc.configured || svc.hasSecret);
        });

        // 并行获取已连接服务商的模型列表（容错，不阻断）
        const apiModelsList = await Promise.all(
          connectedApiServices.map(async (svc) => {
            if (svc.models && svc.models.length > 0) {
              return { service: svc, models: normalizeModelEntries(svc.models as ReadonlyArray<LocalAgentModelInfo | string>) };
            }
            const res = await fetchJson<{ models?: ReadonlyArray<string | { id: string; name?: string }> }>(
              `/services/${encodeURIComponent(svc.service)}/models`,
            ).catch(() => null);
            const models = normalizeModelEntries(res?.models as ReadonlyArray<LocalAgentModelInfo | string> | undefined);
            if (svc.defaultModel && !models.some((m) => m.id === svc.defaultModel)) {
              models.unshift({ id: svc.defaultModel, label: svc.defaultModel });
            }
            return { service: svc, models };
          }),
        );

        for (const { service: svc, models } of apiModelsList) {
          const engineLabel = svc.displayName || svc.name || svc.service;
          const availability: EngineAvailability = svc.error
            ? "error"
            : (svc.connected || svc.configured || svc.hasSecret)
              ? "available"
              : "not_logged_in";
          const list = models.length > 0 ? models : (svc.defaultModel ? [{ id: svc.defaultModel, label: svc.defaultModel }] : []);
          for (const model of list) {
            options.push({
              key: `api:${svc.service}:${model.id}`,
              kind: "api",
              engineId: svc.service,
              engineLabel,
              modelId: model.id,
              modelLabel: model.label,
              status: availability,
              statusNote: svc.error,
              supportsStreaming: true,
              streamingMode: "delta",
            });
          }
        }

        // 3. 解析当前激活项
        const isLocal = Boolean(modelStatusRes?.isLocalAgent || modelStatusRes?.service === "local-agent");
        const activeService = modelStatusRes?.service || (isLocal ? "local-agent" : "");
        const activePreset = modelStatusRes?.kernel?.id || localStatus?.preset || "";
        const activeModel = isLocal
          ? (modelStatusRes?.kernel?.model || localStatus?.model || modelStatusRes?.model || "auto")
          : (modelStatusRes?.model || "");
        const activeKey = isLocal
          ? `local-agent:${activePreset}:${activeModel || "auto"}`
          : (activeService && activeModel ? `api:${activeService}:${activeModel}` : null);

        const matchedActive = options.find((o) => o.key === activeKey);
        const activeEngineLabel = matchedActive?.engineLabel
          || (isLocal ? (modelStatusRes?.kernel?.label || localStatus?.label || activePreset || "本机内核") : (activeService || "未配置"));
        const activeModelLabel = matchedActive?.modelLabel
          || (activeModel && activeModel !== "auto" ? activeModel : "默认模型");

        const activeStreamingMode = matchedActive?.streamingMode
          ?? resolveStreamingMode(
            modelStatusRes?.capabilities?.streamingMode ?? modelStatusRes?.capabilities?.streaming,
            modelStatusRes?.capabilities?.supportsStreaming,
          );
        const activeSupportsStreaming = matchedActive?.supportsStreaming
          ?? (activeStreamingMode === "delta");

        // 4. 分角色路由（高级）
        const roleOverrides: Record<string, string> = {};
        if (overridesRes?.overrides && typeof overridesRes.overrides === "object") {
          for (const [role, val] of Object.entries(overridesRes.overrides)) {
            if (typeof val === "string") roleOverrides[role] = val;
            else if (val && typeof val === "object" && typeof (val as { model?: unknown }).model === "string") {
              roleOverrides[role] = (val as { model: string }).model;
            }
          }
        }

        set({
          loading: false,
          options,
          activeKey,
          activeEngineLabel,
          activeModelLabel,
          activeService,
          activeModel,
          activeStreamingMode,
          activeSupportsStreaming,
          roleOverrides,
          lastRefreshedAt: Date.now(),
        });
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        inflightRefresh = null;
      }
    })();

    return inflightRefresh;
  },

  selectOption: async (option) => {
    // 切换只影响下一次生成，绝不中断当前任务
    set({ switching: true, error: null });
    try {
      if (option.kind === "local-agent") {
        await putApi("/local-agent", {
          preset: option.engineId,
          ...(option.mode ? { mode: option.mode } : {}),
          model: option.modelId === "auto" ? "" : option.modelId,
        });
        await postApi("/local-agent/activate", {});
      } else {
        await putApi("/project/default-model", {
          service: option.engineId,
          defaultModel: option.modelId,
        });
      }

      const nextRecent: RecentModelEntry[] = [
        { key: option.key, usedAt: Date.now() },
        ...get().recent.filter((r) => r.key !== option.key),
      ].slice(0, 12);
      saveRecentModels(nextRecent);

      set({
        switching: false,
        activeKey: option.key,
        activeEngineLabel: option.engineLabel,
        activeModelLabel: option.modelLabel,
        activeService: option.kind === "local-agent" ? "local-agent" : option.engineId,
        activeModel: option.modelId,
        activeStreamingMode: option.streamingMode,
        activeSupportsStreaming: option.supportsStreaming,
        recent: nextRecent,
      });
    } catch (err) {
      set({
        switching: false,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  },

  saveRoleOverrides: async (overrides) => {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(overrides)) {
      const trimmed = v.trim();
      if (trimmed) cleaned[k] = trimmed;
    }
    await putApi("/project/model-overrides", { overrides: cleaned });
    set({ roleOverrides: cleaned });
  },
}));
