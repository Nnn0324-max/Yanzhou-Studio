import { useEffect, useRef, useState } from "react";
import {
  BookMarked,
  BookOpen,
  BookPlus,
  Boxes,
  Cpu,
  Download,
  Feather,
  FileInput,
  FolderOpen,
  Gauge,
  Info,
  Languages,
  Mail,
  MessageCircle,
  Moon,
  MoreHorizontal,
  PenTool,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Sun,
  Terminal,
  TrendingUp,
  WifiOff,
  Zap,
} from "lucide-react";
import { CREATION_MODES, creationModeLabel, runCreationMode, type WorkbenchNav } from "../constants/workbench-nav";
import { FEEDBACK_MAILTO } from "./FeedbackLink";
import { useTaskCenterStore } from "../store/task-center";
import { getDesktopBridge, type YanzhouDesktopMeta } from "../lib/desktop-bridge";
import { tr } from "../lib/app-language";
import { cn } from "../lib/utils";

interface FloatingNavRailProps {
  readonly nav: WorkbenchNav;
  readonly activePage: string;
  readonly isDark: boolean;
  readonly onToggleTheme: () => void;
  readonly currentLang: "zh" | "en";
  readonly onSwitchLanguage: (lang: "zh" | "en") => void;
  readonly reducedMotion: boolean;
  readonly onToggleMotion: () => void;
  readonly onOpenPalette: () => void;
  readonly sseConnected: boolean;
  readonly onWritingClick: () => void;
}

/**
 * 左侧浮岛导航轨（76px，圆角 38px 玻璃胶囊）：
 * - 上段：书架 / 写作 / 对话
 * - 下段：模型（Cpu 图标）/ 设置（SlidersHorizontal 图标）/ 更多（展开完整工具箱、快捷跳转、主题、语言、反馈）
 * - 仅离线时显示网络异常红点
 */
export function FloatingNavRail({
  nav,
  activePage,
  isDark,
  onToggleTheme,
  currentLang,
  onSwitchLanguage,
  reducedMotion,
  onToggleMotion,
  onOpenPalette,
  sseConnected,
  onWritingClick,
}: FloatingNavRailProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const desktopBridge = getDesktopBridge();
  const [desktopMeta, setDesktopMeta] = useState<YanzhouDesktopMeta | null>(null);

  useEffect(() => {
    if (!desktopBridge) return;
    void desktopBridge.getMeta().then(setDesktopMeta).catch(() => undefined);
  }, [desktopBridge]);

  const activeTaskCount = useTaskCenterStore(
    (s) => s.tasks.filter((t) => t.execution.status === "running" || t.execution.status === "processing").length,
  );

  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  const isBookshelfActive = activePage === "dashboard" || activePage === "book-create-form";
  const isWritingActive =
    activePage.startsWith("book:") ||
    activePage.startsWith("chapter:") ||
    activePage.startsWith("book-settings:") ||
    activePage.startsWith("truth:") ||
    activePage.startsWith("analytics:") ||
    activePage === "creation" ||
    activePage === "book-create";
  const isChatActive = activePage === "chat";
  const isModelsActive = activePage === "services";
  const isSettingsActive = activePage === "project-settings";

  const railBtnClass = (active: boolean) =>
    cn(
      "relative flex size-[58px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-full text-[11px] leading-tight transition-colors select-none",
      active
        ? "yz-active-pill font-medium"
        : "text-[var(--sub)] hover:bg-[var(--soft)] hover:text-[var(--ink)]",
    );

  const menuItemClass =
    "flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--soft)]";

  return (
    <nav
      aria-label={tr("主导航", "Primary navigation")}
      data-testid="floating-nav-rail"
      className="yz-island yz-island-rail relative z-30 flex h-full w-[72px] xl:w-[76px] shrink-0 flex-col items-center py-3 px-2 select-none"
    >
      {/* Top Primary Stack */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={nav.toDashboard}
          aria-current={isBookshelfActive ? "page" : undefined}
          title={tr("书架（作品库）", "Bookshelf")}
          data-action="nav-library"
          className={railBtnClass(isBookshelfActive)}
        >
          <BookMarked size={17} aria-hidden="true" />
          <span>{tr("书架", "Shelf")}</span>
        </button>

        <button
          type="button"
          onClick={onWritingClick}
          aria-current={isWritingActive ? "page" : undefined}
          title={tr("写作工作台", "Writing Workbench")}
          data-action="nav-writing"
          className={railBtnClass(isWritingActive)}
        >
          <Feather size={17} aria-hidden="true" />
          <span>{tr("写作", "Write")}</span>
          {activeTaskCount > 0 && (
            <span
              className="absolute right-2 top-2 size-2 rounded-full bg-[var(--blue)] ring-2 ring-[var(--paper)]"
              title={tr(`${activeTaskCount} 个任务运行中`, `${activeTaskCount} running`)}
            />
          )}
        </button>

        <button
          type="button"
          onClick={() => nav.toChat()}
          aria-current={isChatActive ? "page" : undefined}
          title={tr("全局自由对话（跨作品灵感与记录，区别于单本书内的「构思」）", "Global freeform chat (across all works)")}
          data-action="nav-chat"
          className={railBtnClass(isChatActive)}
        >
          <MessageCircle size={17} aria-hidden="true" />
          <span>{tr("对话", "Chat")}</span>
        </button>
      </div>

      {/* Bottom Utility Stack — distinct icons + 2-char labels */}
      <div className="mt-auto flex flex-col items-center gap-1" ref={moreRef}>
        {!sseConnected && (
          <div
            role="status"
            title={tr("实时连接中断，正在重连", "Offline, reconnecting")}
            data-testid="offline-network-badge"
            className="mb-1 flex items-center gap-1 rounded-full bg-[var(--color-status-danger-surface)] px-2 py-1 text-[10px] font-medium text-danger-text"
          >
            <WifiOff size={11} aria-hidden="true" />
            <span>{tr("离线", "Off")}</span>
          </div>
        )}

        <button
          type="button"
          onClick={nav.toServices}
          aria-current={isModelsActive ? "page" : undefined}
          title={tr("模型与服务商配置", "Models & Providers")}
          data-action="nav-models"
          className={railBtnClass(isModelsActive)}
        >
          <Cpu size={17} aria-hidden="true" />
          <span>{tr("模型", "Model")}</span>
        </button>

        <button
          type="button"
          onClick={nav.toProjectSettings}
          aria-current={isSettingsActive ? "page" : undefined}
          title={tr("工作台设置", "Workspace Settings")}
          data-action="nav-settings"
          className={railBtnClass(isSettingsActive)}
        >
          <SlidersHorizontal size={17} aria-hidden="true" />
          <span>{tr("设置", "Prefs")}</span>
        </button>

        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          title={tr("更多工具、快速跳转、主题与语言", "More tools, jump, theme & language")}
          data-action="nav-more"
          className={railBtnClass(moreOpen)}
        >
          <MoreHorizontal size={17} aria-hidden="true" />
          <span>{tr("更多", "More")}</span>
        </button>

        {/* Origin-unfolding Glass "更多" Popover */}
        {moreOpen && (
          <div
            role="menu"
            data-testid="nav-more-popover"
            className="yz-island-popover yz-unfold-right absolute bottom-0 left-[calc(100%+12px)] z-50 w-[256px] max-h-[82vh] overflow-y-auto p-2.5 space-y-2"
          >
            {/* Quick Actions */}
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenPalette();
                }}
                data-action="open-command-palette"
                className={menuItemClass}
              >
                <Search size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span className="flex-1">{tr("快速跳转", "Quick jump")}</span>
                <span className="font-mono text-[11px] text-[var(--sub)]">Ctrl+K</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  nav.toBookCreateForm();
                }}
                data-action="nav-new-book"
                className={menuItemClass}
              >
                <BookPlus size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span className="flex-1">{tr("新建作品", "New Work")}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  nav.toCreation();
                }}
                data-action="nav-creation"
                className={menuItemClass}
              >
                <Sparkles size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span className="flex-1">{tr("创作现场", "Creation Studio")}</span>
                {activeTaskCount > 0 && (
                  <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--blue)]">
                    {activeTaskCount}
                  </span>
                )}
              </button>
            </div>

            {/* Appearance & Language */}
            <div className="rounded-[16px] bg-[var(--soft)] p-1.5 space-y-0.5">
              <button
                type="button"
                onClick={onToggleTheme}
                data-action="toggle-theme"
                className={menuItemClass}
              >
                {isDark ? <Sun size={14} className="text-[var(--sub)]" aria-hidden="true" /> : <Moon size={14} className="text-[var(--sub)]" aria-hidden="true" />}
                <span className="flex-1">{isDark ? tr("切换浅色水墨", "Switch to Light") : tr("切换深色夜墨", "Switch to Dark")}</span>
              </button>

              <button
                type="button"
                onClick={() => onSwitchLanguage(currentLang === "zh" ? "en" : "zh")}
                data-action="toggle-language"
                className={menuItemClass}
              >
                <Languages size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span className="flex-1">{tr("界面语言", "Language")}</span>
                <span className="rounded-full bg-[var(--paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink)]">
                  {currentLang === "zh" ? "中文" : "EN"}
                </span>
              </button>

              <button
                type="button"
                onClick={onToggleMotion}
                data-action="toggle-motion"
                aria-pressed={reducedMotion}
                className={menuItemClass}
              >
                <Boxes size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span className="flex-1">{tr("减少动态与透明", "Reduce motion")}</span>
                <span className="text-[11px] text-[var(--sub)]">{reducedMotion ? tr("开", "On") : tr("关", "Off")}</span>
              </button>
            </div>

            {/* More Creation Modes & Tools */}
            <div className="space-y-0.5">
              <div className="px-3 py-1 text-[11px] font-medium text-[var(--sub)]">{tr("创作工具", "Studio Tools")}</div>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toImport(); }} className={menuItemClass}>
                <FileInput size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("导入作品与同人", "Import works")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toGenres(); }} className={menuItemClass}>
                <Boxes size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("题材模板", "Genres")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toStyle(); }} className={menuItemClass}>
                <PenTool size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("文风管理", "Style")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toTranslation(); }} className={menuItemClass}>
                <Languages size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("作品翻译", "Translation")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toRadar(); }} className={menuItemClass}>
                <TrendingUp size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("榜单雷达", "Radar")}</span>
              </button>
              {CREATION_MODES.slice(1, 4).map((mode) => {
                const Icon = mode.icon;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      runCreationMode(mode.id, nav);
                    }}
                    className={menuItemClass}
                  >
                    <Icon size={14} className="text-[var(--sub)]" aria-hidden="true" />
                    <span>{creationModeLabel(mode)}</span>
                  </button>
                );
              })}
            </div>

            {/* Maintenance & Feedback */}
            <div className="space-y-0.5 pt-0.5">
              <div className="px-3 py-1 text-[11px] font-medium text-[var(--sub)]">{tr("系统与反馈", "System & Feedback")}</div>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toDaemon(); }} className={menuItemClass}>
                <Zap size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("守护进程", "Daemon")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toLogs(); }} className={menuItemClass}>
                <Terminal size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("运行日志", "Logs")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toDiagnostics(); }} className={menuItemClass}>
                <Gauge size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("性能诊断", "Diagnostics")}</span>
              </button>
              <button type="button" onClick={() => { setMoreOpen(false); nav.toDoctor(); }} className={menuItemClass}>
                <Stethoscope size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("环境诊断", "Doctor")}</span>
              </button>
              <a
                href={FEEDBACK_MAILTO}
                onClick={() => setMoreOpen(false)}
                className={menuItemClass}
              >
                <Mail size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("问题反馈", "Feedback")}</span>
              </a>
            </div>

            {/* 原桌面顶部菜单项（仅在无边框 Electron 桌面版显示，不丢失任何桌面功能） */}
            {desktopBridge && (
              <div className="space-y-0.5 pt-0.5">
                <div className="px-3 py-1 text-[11px] font-medium text-[var(--sub)]">{tr("桌面与备份", "Desktop & Backup")}</div>
                <button type="button" onClick={() => { setMoreOpen(false); void desktopBridge.openWorkspace(); }} className={menuItemClass}>
                  <FolderOpen size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  <span>{tr("打开作品文件夹", "Open library folder")}</span>
                </button>
                <button type="button" onClick={() => { setMoreOpen(false); void desktopBridge.backup(); }} className={menuItemClass}>
                  <Download size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  <span>{tr("备份作品", "Backup library")}</span>
                </button>
                <button type="button" onClick={() => { setMoreOpen(false); void desktopBridge.restore(); }} className={menuItemClass}>
                  <RotateCcw size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  <span>{tr("从备份恢复", "Restore backup")}</span>
                </button>
                <button type="button" onClick={() => { setMoreOpen(false); void desktopBridge.openGuide(); }} className={menuItemClass}>
                  <BookOpen size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  <span>{tr("中文快速上手", "Quick start guide")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    void desktopBridge.openUpdater(desktopMeta?.autoUpdate ? "check" : "info");
                  }}
                  className={menuItemClass}
                >
                  <RefreshCw size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  <span>{desktopMeta?.autoUpdate ? tr("检查更新…", "Check for updates…") : tr("版本与升级", "Version & upgrades")}</span>
                </button>
                <button type="button" onClick={() => { setMoreOpen(false); void desktopBridge.showAbout(); }} className={menuItemClass}>
                  <Info size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  <span>{tr("关于与许可证", "About & license")}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </nav>
  );
}
