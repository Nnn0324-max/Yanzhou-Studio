import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

const THEME_STORAGE_KEY = "inkos:studio:theme";

interface ThemeStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getTimeBasedThemeForHour(hour: number): Theme {
  return hour >= 6 && hour < 18 ? "light" : "dark";
}

function getThemeStorage(): ThemeStorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredTheme(storage: Pick<ThemeStorageLike, "getItem"> | null | undefined): Theme | null {
  const storedTheme = storage?.getItem(THEME_STORAGE_KEY);
  return storedTheme === "light" || storedTheme === "dark" ? storedTheme : null;
}

export function resolveThemePreference(params: {
  readonly hour: number;
  readonly storedTheme: Theme | null;
}): Theme {
  return params.storedTheme ?? getTimeBasedThemeForHour(params.hour);
}

export function useTheme() {
  const [hasManualTheme, setHasManualTheme] = useState<boolean>(
    () => readStoredTheme(getThemeStorage()) !== null,
  );
  const [theme, setThemeState] = useState<Theme>(() =>
    resolveThemePreference({
      hour: new Date().getHours(),
      storedTheme: readStoredTheme(getThemeStorage()),
    }),
  );

  // 仅在未手动指定主题时才启动 60s 定时器跟随昼夜切换。
  useEffect(() => {
    if (hasManualTheme) return undefined;
    const timer = setInterval(() => {
      const storedTheme = readStoredTheme(getThemeStorage());
      if (storedTheme !== null) {
        setHasManualTheme(true);
        setThemeState(storedTheme);
        return;
      }
      setThemeState(resolveThemePreference({
        hour: new Date().getHours(),
        storedTheme: null,
      }));
    }, 60_000);

    return () => clearInterval(timer);
  }, [hasManualTheme]);

  const setTheme = useCallback((nextTheme: Theme) => {
    const storage = getThemeStorage();
    try {
      storage?.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // Ignore storage failures and keep the in-memory preference for this session.
    }
    setHasManualTheme(true);
    setThemeState(nextTheme);
  }, []);

  return { theme, setTheme };
}
