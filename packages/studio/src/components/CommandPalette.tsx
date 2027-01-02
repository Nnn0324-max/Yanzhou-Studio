import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { BookOpen, Cpu, Moon, Sparkles, Sun, Waves } from "lucide-react";
import { useModelSwitcherStore } from "../store/model-switcher";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "./ui/command";
import { useApi } from "../hooks/use-api";
import { tr } from "../lib/app-language";
import {
  CREATION_MODES,
  UTILITY_NAV_ITEMS,
  creationModeLabel,
  runCreationMode,
  type WorkbenchNav,
} from "../constants/workbench-nav";

interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly nav: WorkbenchNav;
  readonly isDark: boolean;
  readonly onToggleTheme: () => void;
  readonly reducedMotion: boolean;
  readonly onToggleMotion: () => void;
  readonly currentLang: string;
  readonly onSwitchLanguage: (lang: "zh" | "en") => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  return (
    <CommandDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={tr("快速跳转", "Quick jump")}
      description={tr("搜索作品、创作方式或功能页面", "Search books, creation modes, or pages")}
      showCloseButton={false}
    >
      {props.open ? <CommandPaletteBody {...props} /> : null}
    </CommandDialog>
  );
}

function CommandPaletteBody({
  onOpenChange,
  nav,
  isDark,
  onToggleTheme,
  reducedMotion,
  onToggleMotion,
  currentLang,
  onSwitchLanguage,
}: CommandPaletteProps) {
  const { data } = useApi<{ books: ReadonlyArray<{ readonly id: string; readonly title: string; readonly genre?: string }> }>("/books");
  const books = data?.books ?? [];
  const [query, setQuery] = useState("");

  const nextLang: "zh" | "en" = currentLang === "zh" ? "en" : "zh";
  const close = () => onOpenChange(false);

  const modeItems = useMemo(() => CREATION_MODES, []);

  const trapTabInsidePalette = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      if (e.key === "Enter") e.stopPropagation();
      return;
    }
    if (e.key !== "Tab") return;
    const popup = e.currentTarget.closest('[role="dialog"]') ?? e.currentTarget;
    const focusables = Array.from(
      popup.querySelectorAll<HTMLElement>('input, textarea, select, button:not([disabled]), a[href], [tabindex]'),
    ).filter((el) => el.tabIndex >= 0 && el.getAttribute("aria-hidden") !== "true");
    e.preventDefault();
    if (focusables.length === 0) return;
    const currentIdx = focusables.indexOf(document.activeElement as HTMLElement);
    const nextIdx = e.shiftKey
      ? (currentIdx <= 0 ? focusables.length - 1 : currentIdx - 1)
      : (currentIdx < 0 || currentIdx === focusables.length - 1 ? 0 : currentIdx + 1);
    focusables[nextIdx]!.focus();
  };

  return (
    <Command label={tr("快速跳转", "Quick jump")} className="yz-no-motion" onKeyDown={trapTabInsidePalette}>
      <CommandInput
        autoFocus
        value={query}
        onValueChange={setQuery}
        placeholder={tr("搜索作品、功能或创作方式…", "Search books, actions, or creation modes…")}
        aria-label={tr("搜索命令", "Search commands")}
      />
      <CommandList aria-label={tr("命令列表", "Command list")}>
        <CommandEmpty>{tr("没有匹配的命令或作品", "No matching command or book")}</CommandEmpty>

        <CommandGroup heading={tr("操作", "Actions")}>
          <CommandItem
            value="model switch 切换引擎 切换模型 engine opencode codex dsh"
            onSelect={() => { close(); useModelSwitcherStore.getState().setOpen(true); }}
          >
            <Cpu />
            <span>{tr("切换引擎与模型 (Ctrl+Shift+M)", "Switch engine & model (Ctrl+Shift+M)")}</span>
          </CommandItem>
          <CommandItem
            value={`theme ${isDark ? "浅色" : "深色"} theme ${tr("切换主题", "Toggle theme")}`}
            onSelect={() => { onToggleTheme(); close(); }}
          >
            {isDark ? <Sun /> : <Moon />}
            <span>{isDark ? tr("切换到浅色主题", "Switch to light theme") : tr("切换到深色主题", "Switch to dark theme")}</span>
          </CommandItem>
          <CommandItem
            value={`motion reduce animation ${tr("减少动态效果", "Reduce motion")}`}
            onSelect={() => { onToggleMotion(); close(); }}
          >
            <Waves />
            <span>{reducedMotion ? tr("关闭减少动态效果", "Enable full motion") : tr("开启减少动态效果", "Enable reduced motion")}</span>
          </CommandItem>
          <CommandItem
            value={`language ${nextLang === "zh" ? "中文" : "English"} 语言`}
            onSelect={() => { onSwitchLanguage(nextLang); close(); }}
          >
            <Sparkles />
            <span>{nextLang === "zh" ? "切换为简体中文" : "Switch to English"}</span>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading={tr("创作方式", "Create")}>
          {modeItems.map((item) => {
            const Icon = item.icon;
            return (
              <CommandItem
                key={item.id}
                value={`${item.labelZh} ${item.labelEn} ${item.keywords} ${item.id}`}
                onSelect={() => { runCreationMode(item.id, nav); close(); }}
              >
                <Icon />
                <span>{creationModeLabel(item)}</span>
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading={tr("页面导航", "Navigate")}>
          {UTILITY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <CommandItem
                key={item.id}
                value={`${item.labelZh} ${item.labelEn} ${item.keywords} ${item.id}`}
                onSelect={() => { item.run(nav); close(); }}
              >
                <Icon />
                <span>{tr(item.labelZh, item.labelEn)}</span>
              </CommandItem>
            );
          })}
        </CommandGroup>

        {books.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading={tr("我的作品", "Books")}>
              {books.slice(0, 60).map((book) => (
                <CommandItem
                  key={book.id}
                  value={`${book.title} ${book.id} ${book.genre ?? ""} book 作品`}
                  onSelect={() => { nav.toBook(book.id); close(); }}
                >
                  <BookOpen />
                  <span className="truncate">{book.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
      <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] px-3.5 py-2 text-xs text-muted-foreground">
        <span>↑↓ {tr("选择", "Navigate")}</span>
        <span>Enter {tr("打开", "Open")}</span>
        <span>Esc {tr("关闭", "Close")}</span>
      </div>
    </Command>
  );
}
