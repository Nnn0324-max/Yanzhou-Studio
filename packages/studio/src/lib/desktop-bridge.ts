export interface YanzhouDesktopMeta {
  readonly edition: string;
  readonly versionLabel: string;
  readonly autoUpdate: boolean;
}

export interface YanzhouDesktopBridge {
  readonly isDesktop: true;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (handler: (maximized: boolean) => void) => () => void;
  getMeta: () => Promise<YanzhouDesktopMeta>;
  openWorkspace: () => Promise<void>;
  backup: () => Promise<void>;
  restore: () => Promise<void>;
  openGuide: () => Promise<void>;
  openUpdater: (mode?: "check" | "key" | "info") => Promise<void>;
  showAbout: () => Promise<void>;
}

declare global {
  interface Window {
    yanzhouDesktop?: YanzhouDesktopBridge;
  }
}

export function getDesktopBridge(): YanzhouDesktopBridge | null {
  if (typeof window === "undefined") return null;
  return window.yanzhouDesktop?.isDesktop ? window.yanzhouDesktop : null;
}
