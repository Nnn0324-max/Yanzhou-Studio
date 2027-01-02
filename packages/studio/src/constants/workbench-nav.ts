import type { LucideIcon } from "lucide-react";
import {
  BookPlus,
  ScrollText,
  Clapperboard,
  Rows3,
  Film,
  Feather,
  BookCopy,
  Wand2,
  FileInput,
  Languages,
  GitBranch,
  Gamepad2,
  Library,
  Activity,
  MessageSquare,
  Settings,
  Boxes,
  PenTool,
  Gauge,
  Terminal,
  Zap,
  Stethoscope,
  TrendingUp,
  FolderInput,
} from "lucide-react";
import { useChatStore } from "../store/chat";
import type { ChatSessionKind } from "../store/chat";
import { setProjectChatSessionId } from "../pages/chat-page-state";
import { tr } from "../lib/app-language";
import { isDirectCreationMode, type DirectCreationMode } from "../shared/creation-form-modes";

/** 完整工作台导航回调集合（App.tsx 统一提供）。 */
export interface WorkbenchNav {
  readonly toDashboard: () => void;
  readonly toCreation: (bookId?: string) => void;
  readonly toChat: () => void;
  readonly toBook: (bookId: string) => void;
  readonly toBookSettings: (bookId: string) => void;
  readonly toBookCreate: () => void;
  readonly toBookCreateForm: () => void;
  readonly toProductionForm: (mode: DirectCreationMode) => void;
  readonly toChapter: (bookId: string, chapterNumber: number) => void;
  readonly toAnalytics: (bookId: string) => void;
  readonly toServices: () => void;
  readonly toProjectSettings: () => void;
  readonly toServiceDetail: (id: string) => void;
  readonly toTruth: (bookId: string) => void;
  readonly toDaemon: () => void;
  readonly toLogs: (taskId?: string) => void;
  readonly toDiagnostics: () => void;
  readonly toGenres: () => void;
  readonly toStyle: () => void;
  readonly toTranslation: () => void;
  readonly toImport: (tab?: "chapters" | "canon" | "fanfic" | "spinoff" | "imitation") => void;
  readonly toRadar: () => void;
  readonly toDoctor: () => void;
  readonly toPlay: (projectId: string) => void;
  readonly toFilm: (projectId: string) => void;
  readonly toFlow: (projectId: string) => void;
  readonly toFilmAuthor: (projectId: string) => void;
  readonly toFilmStudio: (projectId: string) => void;
}

export type CreationModeId =
  | "novel"
  | "short"
  | "script"
  | "storyboard"
  | "interactive-film"
  | "fanfic"
  | "spinoff"
  | "imitation"
  | "continuation"
  | "translation"
  | "branching"
  | "open-world";

export interface CreationModeItem {
  readonly id: CreationModeId;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly icon: LucideIcon;
  readonly keywords: string;
}

/** 原侧栏 12 个创作方式，顺序与原 Sidebar 一致。 */
export const CREATION_MODES: ReadonlyArray<CreationModeItem> = [
  { id: "novel", labelZh: "长篇小说", labelEn: "Long-form novel", icon: BookPlus, keywords: "changpian novel book" },
  { id: "short", labelZh: "短篇小说", labelEn: "Short fiction", icon: ScrollText, keywords: "duanpian short story" },
  { id: "script", labelZh: "剧本创作", labelEn: "Script", icon: Clapperboard, keywords: "juben screenplay script" },
  { id: "storyboard", labelZh: "分镜创作", labelEn: "Storyboard", icon: Rows3, keywords: "fenjing storyboard" },
  { id: "interactive-film", labelZh: "互动影游", labelEn: "Interactive film", icon: Film, keywords: "hudong yingyou film interactive" },
  { id: "fanfic", labelZh: "同人创作", labelEn: "Fanfiction", icon: Feather, keywords: "tongren fanfic" },
  { id: "spinoff", labelZh: "番外创作", labelEn: "Spinoff", icon: BookCopy, keywords: "fanwai spinoff" },
  { id: "imitation", labelZh: "仿写创作", labelEn: "Imitation", icon: Wand2, keywords: "fangxie imitation" },
  { id: "continuation", labelZh: "续写创作", labelEn: "Continuation", icon: FileInput, keywords: "xuxie continue import chapters" },
  { id: "translation", labelZh: "翻译译介", labelEn: "Translation", icon: Languages, keywords: "fanyi translate translation" },
  { id: "branching", labelZh: "分支互动", labelEn: "Branching play", icon: GitBranch, keywords: "fenzhi branching guided play" },
  { id: "open-world", labelZh: "开放世界", labelEn: "Open world", icon: Gamepad2, keywords: "kaifang open world play" },
];

export function creationModeLabel(item: CreationModeItem): string {
  return tr(item.labelZh, item.labelEn);
}

/** 与原 Sidebar 的 handleOpenBookCreate 完全等价。 */
export function openNewBookCreate(nav: Pick<WorkbenchNav, "toBookCreate">): void {
  useChatStore.getState().setInput("");
  nav.toBookCreate();
}

/** 与原 Sidebar 的 launchProjectMode 完全等价（额外兼容展开会话列表由调用方侧栏 state 处理）。 */
export function launchProjectChatMode(
  kind: ChatSessionKind,
  playMode?: "guided" | "open",
): string {
  const store = useChatStore.getState();
  const sessionId = store.createDraftSession(null, kind, playMode);
  setProjectChatSessionId(sessionId);
  store.setInput("");
  return sessionId;
}

/** 执行 12 种创作方式之一；与原 Sidebar 各回调一一对应。 */
export function runCreationMode(
  modeId: CreationModeId,
  nav: WorkbenchNav,
  onProjectChatStarted?: () => void,
  viaChat = false,
): void {
  if (!viaChat && isDirectCreationMode(modeId)) {
    nav.toProductionForm(modeId);
    return;
  }
  switch (modeId) {
    case "novel":
      openNewBookCreate(nav);
      return;
    case "short":
      launchProjectChatMode("short");
      onProjectChatStarted?.();
      nav.toChat();
      return;
    case "script":
      launchProjectChatMode("script");
      onProjectChatStarted?.();
      nav.toChat();
      return;
    case "storyboard":
      launchProjectChatMode("storyboard");
      onProjectChatStarted?.();
      nav.toChat();
      return;
    case "interactive-film":
      launchProjectChatMode("interactive-film");
      onProjectChatStarted?.();
      nav.toChat();
      return;
    case "fanfic":
      nav.toImport("fanfic");
      return;
    case "spinoff":
      nav.toImport("spinoff");
      return;
    case "imitation":
      nav.toImport("imitation");
      return;
    case "continuation":
      nav.toImport("chapters");
      return;
    case "translation":
      nav.toTranslation();
      return;
    case "branching":
      launchProjectChatMode("play", "guided");
      onProjectChatStarted?.();
      nav.toChat();
      return;
    case "open-world":
      launchProjectChatMode("play", "open");
      onProjectChatStarted?.();
      nav.toChat();
      return;
  }
}

export interface UtilityNavItem {
  readonly id: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly icon: LucideIcon;
  readonly keywords: string;
  readonly run: (nav: WorkbenchNav) => void;
}

export const UTILITY_NAV_ITEMS: ReadonlyArray<UtilityNavItem> = [
  { id: "library", labelZh: "作品库", labelEn: "Library", icon: Library, keywords: "shujia shelf books dashboard home", run: (n) => n.toDashboard() },
  { id: "creation", labelZh: "创作现场", labelEn: "Creation Studio", icon: Activity, keywords: "renwu tasks studio live", run: (n) => n.toCreation() },
  { id: "chat", labelZh: "对话记录", labelEn: "Project chat", icon: MessageSquare, keywords: "lishi chat sessions history", run: (n) => n.toChat() },
  { id: "services", labelZh: "模型配置", labelEn: "Model Config", icon: Settings, keywords: "fuwushang providers api key models", run: (n) => n.toServices() },
  { id: "project-settings", labelZh: "项目设置", labelEn: "Project Settings", icon: Settings, keywords: "settings preferences skills prompts", run: (n) => n.toProjectSettings() },
  { id: "book-create-form", labelZh: "新建作品向导", labelEn: "New work wizard", icon: FolderInput, keywords: "biaodan form wizard new book work", run: (n) => n.toBookCreateForm() },
  { id: "import", labelZh: "作品导入", labelEn: "Import works", icon: FolderInput, keywords: "daoru import chapters canon", run: (n) => n.toImport() },
  { id: "translation", labelZh: "翻译管理", labelEn: "Translations", icon: Languages, keywords: "fanyi translation", run: (n) => n.toTranslation() },
  { id: "genres", labelZh: "题材管理", labelEn: "Genres", icon: Boxes, keywords: "ticai genre", run: (n) => n.toGenres() },
  { id: "style", labelZh: "文风分析", labelEn: "Style analysis", icon: PenTool, keywords: "wenfeng style", run: (n) => n.toStyle() },
  { id: "radar", labelZh: "趋势雷达", labelEn: "Trend radar", icon: TrendingUp, keywords: "qushi radar market", run: (n) => n.toRadar() },
  { id: "daemon", labelZh: "守护进程", labelEn: "Daemon", icon: Zap, keywords: "shouhu daemon background", run: (n) => n.toDaemon() },
  { id: "logs", labelZh: "系统日志", labelEn: "Logs", icon: Terminal, keywords: "rizhi logs", run: (n) => n.toLogs() },
  { id: "diagnostics", labelZh: "性能诊断", labelEn: "Diagnostics", icon: Gauge, keywords: "xingneng diagnostics perf", run: (n) => n.toDiagnostics() },
  { id: "doctor", labelZh: "故障自检", labelEn: "Doctor", icon: Stethoscope, keywords: "zijian doctor check health", run: (n) => n.toDoctor() },
];
