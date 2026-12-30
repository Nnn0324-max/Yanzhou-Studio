import { create } from "zustand";

const STORAGE_KEY = "inkos.reasoning-effort.v1";
export const REASONING_EFFORT_LABELS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = {
  auto: { zh: "自动", en: "Auto" },
  minimal: { zh: "极低", en: "Minimal" },
  low: { zh: "低", en: "Low" },
  medium: { zh: "中", en: "Medium" },
  high: { zh: "高", en: "High" },
  xhigh: { zh: "极高", en: "Extra high" },
  max: { zh: "极高", en: "Max" },
};

function readStored(): string {
  try {
    if (typeof window === "undefined") return "auto";
    return window.localStorage.getItem(STORAGE_KEY) || "auto";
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
  setValue: (value) => {
    try {
      if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      /* 存储不可用时仅保留内存设置。 */
    }
    set({ value });
  },
}));
