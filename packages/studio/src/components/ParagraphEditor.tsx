import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Lock,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import type { ParagraphBlock, ParagraphSuggestion } from "../lib/paragraph-blocks";
import { tr } from "../lib/app-language";
import { cn } from "../lib/utils";

export interface ParagraphSelectionInfo {
  readonly paragraphId: string;
  readonly paragraphIndex: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface ParagraphRowProps {
  readonly block: ParagraphBlock;
  readonly index: number;
  readonly fontClass: string;
  readonly isActive: boolean;
  readonly suggestions: ReadonlyArray<ParagraphSuggestion>;
  readonly onChangeText: (paragraphId: string, nextText: string) => void;
  readonly onFocusParagraph: (paragraphId: string, index: number, caretOffset: number) => void;
  readonly onSelectText: (info: ParagraphSelectionInfo | null) => void;
  readonly onSplitParagraph: (paragraphId: string, beforeText: string, afterText: string) => void;
  readonly onRemoveEmptyParagraph: (paragraphId: string, index: number) => void;
  readonly onAcceptSuggestion: (suggestion: ParagraphSuggestion, forceOverwriteUserEdit?: boolean) => void;
  readonly onIgnoreSuggestion: (suggestionId: string) => void;
  readonly onUndoRequest: () => void;
  readonly onRedoRequest: () => void;
  readonly registerTextareaRef: (paragraphId: string, el: HTMLTextAreaElement | null) => void;
}

/**
 * 单段编辑器（React.memo 隔离）：
 * 1. 已完成段直接可编辑；正在生成的末段只读并显示闪烁光标；
 * 2. 内部处理中文 IME compositionStart/compositionEnd，组词期间锁定本地值，绝不被外部流式刷新打断；
 * 3. 使用 CSS Grid 影子层自动撑高，避免 2 万字文档反复触发 scrollHeight 重排；
 * 4. 只有本段 props 变化时才重渲染，流式追加末段时前文所有段零重渲染、光标/选区零抖动。
 */
const ParagraphRow = memo(function ParagraphRow({
  block,
  index,
  fontClass,
  isActive,
  suggestions,
  onChangeText,
  onFocusParagraph,
  onSelectText,
  onSplitParagraph,
  onRemoveEmptyParagraph,
  onAcceptSuggestion,
  onIgnoreSuggestion,
  onUndoRequest,
  onRedoRequest,
  registerTextareaRef,
}: ParagraphRowProps) {
  const [localDraft, setLocalDraft] = useState<string | null>(null);
  const composingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      textareaRef.current = el;
      registerTextareaRef(block.id, el);
    },
    [block.id, registerTextareaRef],
  );

  // 非组词态时与外部状态对齐（例如 Ctrl+Z 撤销或接受建议）
  useEffect(() => {
    if (!composingRef.current && localDraft !== null && localDraft === block.text) {
      setLocalDraft(null);
    }
  }, [block.text, localDraft]);

  const displayValue = localDraft !== null ? localDraft : block.text;
  const pendingSuggestions = suggestions.filter((s) => s.status === "pending");

  const reportSelection = () => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    onFocusParagraph(block.id, index, end);
    if (end > start) {
      const selected = el.value.slice(start, end);
      if (selected.trim()) {
        onSelectText({
          paragraphId: block.id,
          paragraphIndex: index,
          start,
          end,
          text: selected,
        });
        return;
      }
    }
    onSelectText(null);
  };

  // 正在流式生成的末尾段落：只读 + 闪烁光标
  if (block.streaming) {
    return (
      <div
        data-paragraph-id={block.id}
        data-paragraph-state="streaming"
        className="group relative rounded-[4px] px-3 py-2 yz-ai-unconfirmed transition-colors"
      >
        <div className="mb-1 flex items-center justify-between text-[11px] text-ink-accent">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Sparkles size={11} className="animate-pulse" aria-hidden="true" />
            {tr("正在生成此段（只读）", "Streaming paragraph (read-only)")}
          </span>
          {block.model && <span className="font-mono text-[10px] opacity-80">{block.model}</span>}
        </div>
        <p
          className={cn(
            "whitespace-pre-wrap break-words text-[17px] leading-[1.9] text-foreground select-text",
            fontClass,
          )}
        >
          {block.text}
          <span className="yz-stream-cursor" aria-hidden="true" />
        </p>
      </div>
    );
  }

  return (
    <div
      data-paragraph-id={block.id}
      data-paragraph-state={block.editedByUser ? "user-edited" : block.source}
      className={cn(
        "group relative rounded-[4px] px-3 py-1.5 transition-colors",
        block.source === "ai-unconfirmed" && !block.editedByUser && "yz-ai-unconfirmed",
        block.editedByUser && "yz-user-edited bg-transparent",
        isActive && "ring-1 ring-[var(--color-border-focus)]/35",
      )}
    >
      {/* 轻量段落状态标识（不喧宾夺主） */}
      {(block.editedByUser || block.source === "ai-unconfirmed") && (
        <div className="mb-0.5 flex items-center justify-between text-[10px] select-none">
          <span
            className={cn(
              "inline-flex items-center gap-1 font-medium",
              block.editedByUser
                ? "text-[var(--color-complete)]"
                : "text-ink-accent/80",
            )}
          >
            {block.editedByUser ? (
              <>
                <Lock size={9} aria-hidden="true" />
                {tr("已手动修改 · 自动步骤不覆盖", "Edited · protected")}
              </>
            ) : (
              <>
                {tr("AI 未确认稿", "AI draft")}
                {block.model ? ` · ${block.model}` : ""}
              </>
            )}
          </span>
          <span className="tabular-nums text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
            {tr(`第 ${index + 1} 段 · ${displayValue.trim().length} 字`, `P${index + 1} · ${displayValue.trim().length}`)}
          </span>
        </div>
      )}

      {/* Grid 影子层自动撑高，零 scrollHeight 抖动，完全保留原生 textarea 光标与中文 IME */}
      <div className="grid">
        <div
          aria-hidden="true"
          className={cn(
            "invisible col-start-1 row-start-1 whitespace-pre-wrap break-words py-0.5 text-[17px] leading-[1.9]",
            fontClass,
          )}
        >
          {`${displayValue || " "}\n`}
        </div>
        <textarea
          ref={setRef}
          value={displayValue}
          rows={1}
          spellCheck={false}
          aria-label={tr(`第 ${index + 1} 段正文`, `Paragraph ${index + 1}`)}
          data-testid={`paragraph-input-${index}`}
          onCompositionStart={() => {
            composingRef.current = true;
            setLocalDraft(block.text);
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const finalValue = e.currentTarget.value;
            setLocalDraft(null);
            if (finalValue !== block.text) {
              onChangeText(block.id, finalValue);
            }
          }}
          onChange={(e) => {
            const val = e.target.value;
            if (composingRef.current) {
              setLocalDraft(val);
              return;
            }
            setLocalDraft(null);
            onChangeText(block.id, val);
          }}
          onFocus={reportSelection}
          onSelect={reportSelection}
          onMouseUp={reportSelection}
          onKeyUp={reportSelection}
          onKeyDown={(e) => {
            // 中文输入法组词期间绝不拦截任何快捷键
            if (e.nativeEvent.isComposing || composingRef.current || e.keyCode === 229) {
              return;
            }
            // Ctrl+Z / Ctrl+Shift+Z 走独立用户撤销栈（只撤销用户改动，不撤销 AI 流式追加）
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z") {
              e.preventDefault();
              if (e.shiftKey) onRedoRequest();
              else onUndoRequest();
              return;
            }
            // Enter 按光标拆分为新段落（Shift+Enter 保留段内换行）
            if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              const el = e.currentTarget;
              const pos = el.selectionStart ?? el.value.length;
              const before = el.value.slice(0, pos);
              const after = el.value.slice(el.selectionEnd ?? pos);
              onSplitParagraph(block.id, before, after);
              return;
            }
            // 空段首按 Backspace 删除空段
            if (e.key === "Backspace" && e.currentTarget.value === "") {
              e.preventDefault();
              onRemoveEmptyParagraph(block.id, index);
            }
          }}
          className={cn(
            "col-start-1 row-start-1 w-full resize-none overflow-hidden border-0 bg-transparent py-0.5 text-[17px] leading-[1.9] text-foreground outline-none focus:ring-0",
            fontClass,
          )}
        />
      </div>

      {/* 逐段审稿 / 修订建议（原文与建议对照，接受或忽略，绝不整章覆盖） */}
      {pendingSuggestions.length > 0 && (
        <div className="mt-2 space-y-2">
          {pendingSuggestions.map((sug) => (
            <div
              key={sug.id}
              data-testid={`paragraph-suggestion-${sug.id}`}
              className="rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-surface-overlay)] p-3 text-xs shadow-[var(--shadow-sm)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
                <div className="flex items-center gap-1.5">
                  <AlertCircle
                    size={13}
                    className={sug.severity === "critical" ? "text-danger-text" : "text-[var(--color-status-warning-text)]"}
                    aria-hidden="true"
                  />
                  <span className="font-semibold text-foreground">{sug.category}</span>
                  <span className="text-muted-foreground">· {sug.reason}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAcceptSuggestion(sug, block.editedByUser)}
                    data-action="accept-suggestion"
                    className="yz-btn yz-btn-secondary h-6 px-2 text-xs text-[var(--color-complete)]"
                  >
                    <Check size={12} aria-hidden="true" />
                    {block.editedByUser
                      ? tr("你已改过此段 · 仍采纳", "Edited · Apply anyway")
                      : tr("接受建议", "Accept")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onIgnoreSuggestion(sug.id)}
                    data-action="ignore-suggestion"
                    className="yz-btn yz-btn-ghost h-6 px-2 text-xs"
                  >
                    <X size={12} aria-hidden="true" />
                    {tr("忽略", "Ignore")}
                  </button>
                </div>
              </div>

              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="rounded-[4px] bg-[var(--color-status-danger-surface)]/75 p-2">
                  <div className="mb-1 text-[10px] font-semibold text-danger-text">{tr("原文", "Original")}</div>
                  <p className={cn("whitespace-pre-wrap break-words text-[14px] leading-6 text-foreground/85", fontClass)}>
                    {block.text}
                  </p>
                </div>
                <div className="rounded-[4px] bg-[var(--color-status-success-surface)]/80 p-2">
                  <div className="mb-1 text-[10px] font-semibold text-[var(--color-complete)]">{tr("修改建议", "Suggested")}</div>
                  <p className={cn("whitespace-pre-wrap break-words text-[14px] leading-6 text-foreground", fontClass)}>
                    {sug.suggestedText}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export interface ParagraphEditorProps {
  readonly blocks: ReadonlyArray<ParagraphBlock>;
  readonly fontClass: string;
  readonly activeParagraphId: string | null;
  readonly suggestions: ReadonlyArray<ParagraphSuggestion>;
  readonly isStreaming: boolean;
  readonly onChangeParagraph: (paragraphId: string, nextText: string) => void;
  readonly onFocusParagraph: (paragraphId: string, index: number, caretOffset: number) => void;
  readonly onSelectText: (info: ParagraphSelectionInfo | null) => void;
  readonly onSplitParagraph: (paragraphId: string, beforeText: string, afterText: string) => void;
  readonly onRemoveEmptyParagraph: (paragraphId: string, index: number) => void;
  readonly onAppendEmptyParagraph: () => void;
  readonly onAcceptSuggestion: (suggestion: ParagraphSuggestion, forceOverwriteUserEdit?: boolean) => void;
  readonly onIgnoreSuggestion: (suggestionId: string) => void;
  readonly onUndoRequest: () => void;
  readonly onRedoRequest: () => void;
  readonly registerTextareaRef: (paragraphId: string, el: HTMLTextAreaElement | null) => void;
}

export function ParagraphEditor({
  blocks,
  fontClass,
  activeParagraphId,
  suggestions,
  isStreaming,
  onChangeParagraph,
  onFocusParagraph,
  onSelectText,
  onSplitParagraph,
  onRemoveEmptyParagraph,
  onAppendEmptyParagraph,
  onAcceptSuggestion,
  onIgnoreSuggestion,
  onUndoRequest,
  onRedoRequest,
  registerTextareaRef,
}: ParagraphEditorProps) {
  // 按 paragraphId 分组建议，避免传给未关联段落破坏 memo
  const suggestionsByParagraph = new Map<string, ParagraphSuggestion[]>();
  for (const s of suggestions) {
    if (s.status !== "pending") continue;
    const list = suggestionsByParagraph.get(s.paragraphId);
    if (list) list.push(s);
    else suggestionsByParagraph.set(s.paragraphId, [s]);
  }
  const emptySuggestions: ReadonlyArray<ParagraphSuggestion> = [];

  if (blocks.length === 0) {
    return (
      <div className="py-10 text-center space-y-3">
        <p className="text-sm text-muted-foreground">
          {isStreaming
            ? tr("AI 正在构思开篇，第一段生成后即可直接编辑…", "AI is composing the opening…")
            : tr("本章尚无正文。点击上方「写本章 / 续写」，或直接新增段落开始写作。", "No text yet. Generate this chapter or add a paragraph to start writing.")}
        </p>
        {!isStreaming && (
          <button
            type="button"
            onClick={onAppendEmptyParagraph}
            className="yz-btn yz-btn-outline h-8 text-xs"
          >
            <Plus size={13} aria-hidden="true" />
            {tr("手动开始写第一段", "Write first paragraph")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="paragraph-editor">
      {blocks.map((block, index) => (
        <ParagraphRow
          key={block.id}
          block={block}
          index={index}
          fontClass={fontClass}
          isActive={block.id === activeParagraphId}
          suggestions={suggestionsByParagraph.get(block.id) ?? emptySuggestions}
          onChangeText={onChangeParagraph}
          onFocusParagraph={onFocusParagraph}
          onSelectText={onSelectText}
          onSplitParagraph={onSplitParagraph}
          onRemoveEmptyParagraph={onRemoveEmptyParagraph}
          onAcceptSuggestion={onAcceptSuggestion}
          onIgnoreSuggestion={onIgnoreSuggestion}
          onUndoRequest={onUndoRequest}
          onRedoRequest={onRedoRequest}
          registerTextareaRef={registerTextareaRef}
        />
      ))}

      {!isStreaming && (
        <div className="pt-2">
          <button
            type="button"
            onClick={onAppendEmptyParagraph}
            data-action="append-paragraph"
            className="inline-flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground"
          >
            <Plus size={13} aria-hidden="true" />
            {tr("新增段落", "Add paragraph")}
          </button>
        </div>
      )}
    </div>
  );
}
