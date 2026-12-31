import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import {
  REDUCED_MOTION_STORAGE_KEY,
  parseMotionPreference,
  resolveReducedMotion,
  type MotionPreference,
} from "../lib/reduced-motion";

export const MOTION_CHANGE_EVENT = "yanzhou:motion-change";

function safeReadStored(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(REDUCED_MOTION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getMotionPreference(): MotionPreference {
  return parseMotionPreference(safeReadStored());
}

function getSystemReduced(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function applyHtmlMotionAttribute(reduced: boolean) {
  if (typeof document === "undefined") return;
  if (reduced) {
    document.documentElement.setAttribute("data-motion", "reduced");
  } else {
    document.documentElement.removeAttribute("data-motion");
  }
}

export function setMotionPreference(next: MotionPreference): void {
  try {
    if (next === "reduced") {
      window.localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(REDUCED_MOTION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures and keep session state.
  }
  const reduced = resolveReducedMotion(next, getSystemReduced());
  applyHtmlMotionAttribute(reduced);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(MOTION_CHANGE_EVENT, { detail: { preference: next } }));
  }
}

/** 返回系统与应用内合并后的减少动态状态，并自动同步 <html data-motion="reduced">。 */
export function useReducedMotion(): { reducedMotion: boolean; manualReduced: boolean; toggleReduced: () => void; setReduced: (on: boolean) => void } {
  const [preference, setPreference] = useState<MotionPreference>(() => getMotionPreference());
  const [systemReduced, setSystemReduced] = useState<boolean>(() => getSystemReduced());
  const reducedMotion = resolveReducedMotion(preference, systemReduced);

  useLayoutEffect(() => {
    applyHtmlMotionAttribute(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    } catch {
      mql = null;
    }
    const onMqlChange = () => setSystemReduced(getSystemReduced());
    mql?.addEventListener?.("change", onMqlChange);

    const onCustomChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ preference?: MotionPreference }>).detail;
      setPreference(detail?.preference ?? getMotionPreference());
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === REDUCED_MOTION_STORAGE_KEY || ev.key === null) {
        setPreference(parseMotionPreference(ev.newValue));
      }
    };
    window.addEventListener(MOTION_CHANGE_EVENT, onCustomChange);
    window.addEventListener("storage", onStorage);
    return () => {
      mql?.removeEventListener?.("change", onMqlChange);
      window.removeEventListener(MOTION_CHANGE_EVENT, onCustomChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setReduced = useCallback((on: boolean) => {
    setMotionPreference(on ? "reduced" : "system");
    setPreference(on ? "reduced" : "system");
  }, []);

  const toggleReduced = useCallback(() => {
    const next: MotionPreference = getMotionPreference() === "reduced" ? "system" : "reduced";
    setMotionPreference(next);
    setPreference(next);
  }, []);

  return { reducedMotion, manualReduced: preference === "reduced", toggleReduced, setReduced };
}
