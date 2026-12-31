import { useState } from "react";
import { InkosLogo } from "../components/InkosLogo";

export function LanguageSelector({ onSelect }: { onSelect: (lang: "zh" | "en") => void }) {
  const [selected, setSelected] = useState<"zh" | "en" | null>(null);

  const handleSelect = (lang: "zh" | "en") => {
    setSelected(lang);
    setTimeout(() => onSelect(lang), 150);
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-6 py-10">
      <div className="w-full max-w-xl space-y-8">
        <div className="space-y-2 border-b border-[var(--color-border-default)] pb-5 text-center">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center text-ink-accent">
            <InkosLogo className="h-8 w-8" />
          </div>
          <div className="text-[24px] font-semibold tracking-tight text-foreground">砚舟小说工作台</div>
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Yanzhou Novel Workbench</div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => handleSelect("zh")}
            aria-pressed={selected === "zh"}
            className={`rounded-lg border p-5 text-left transition-colors ${
              selected === "zh"
                ? "border-[var(--color-action-primary)] bg-selected"
                : "border-[var(--color-border-default)] bg-[var(--color-surface-raised)] hover:bg-secondary/60"
            }`}
          >
            <div className="text-[17px] font-semibold text-foreground">中文创作</div>
            <div className="mt-2 text-xs leading-5 text-muted-foreground">
              玄幻 · 仙侠 · 都市 · 恐怖 · 通用
            </div>
            <div className="mt-4 border-t border-[var(--color-border-subtle)] pt-2.5 text-xs text-muted-foreground">
              番茄小说 · 起点中文网 · 飞卢
            </div>
          </button>

          <button
            type="button"
            onClick={() => handleSelect("en")}
            aria-pressed={selected === "en"}
            className={`rounded-lg border p-5 text-left transition-colors ${
              selected === "en"
                ? "border-[var(--color-action-primary)] bg-selected"
                : "border-[var(--color-border-default)] bg-[var(--color-surface-raised)] hover:bg-secondary/60"
            }`}
          >
            <div className="text-[17px] font-semibold text-foreground">English Writing</div>
            <div className="mt-2 text-xs leading-5 text-muted-foreground">
              LitRPG · Progression · Romantasy · Sci-Fi · Isekai
            </div>
            <div className="mt-4 border-t border-[var(--color-border-subtle)] pt-2.5 text-xs text-muted-foreground">
              Royal Road · Kindle Unlimited · Scribble Hub
            </div>
          </button>
        </div>

        <div className="text-center text-xs text-muted-foreground">
          可在设置中更改 · Can be changed in Settings
        </div>
      </div>
    </div>
  );
}
