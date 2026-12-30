import { create } from "zustand";

const STORAGE_KEY = "inkos.reasoning-effort.v1";
export const REASONING_EFFORT_LABELS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  auto: { zh: "自动", en: "Auto" },
  minimal: { zh: "极低", en: "Minimal" },
  low: { zh: "低", en: "Low" },
  medium: { zh: "中", en: "Medium" },
  high: { zh: "高", en: "High" },
  xhigh: { zh: "极高", en: "Extra high" },
  max: { zh: "最大", en: "Max" },
};

const VALID_EFFORTS = new Set<string>(Object.keys(REASONING_EFFORT_LABELS));

function normalizeEffort(raw: string | null | undefined): string {
  const candidate = typeof raw === "string" ? raw.trim() : "";
  return VALID_EFFORTS.has(candidate) ? candidate : "auto";
}

function readStored(): string {
  try {
    if (typeof window === "undefined") return "auto";
    return normalizeEffort(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return "auto";
  }
}

interface ReasoningEffortState {
  readonly value: string;
  setValue(value: string): void;
}

export const useReasoningEffortStore = create<ReasoningEffortState>()((set) => ({
  value: readStored(),
  setValue: (rawValue) => {
    const value = normalizeEffort(rawValue);
    try {
      if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      /* 存储不可用时仅保留内存设置。 */
    }
    set({ value });
  },
}));

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    useReasoningEffortStore.setState({ value: normalizeEffort(event.newValue) });
  });
}
