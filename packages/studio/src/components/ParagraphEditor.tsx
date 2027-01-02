import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  readonly inAiGroup: boolean;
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
 * - 已完成段立刻可编辑，正在生成的末段只读 + 闪烁光标；
 * - 内部处理中文 IME compositionStart/compositionEnd，组词期间绝不被外部流式刷新打断；
 * - 使用 CSS Grid 影子层自动撑高，零 scrollHeight 抖动，首行两字缩进（宋体 17px/2.15）；
 * - 无左侧色条、无嵌套边框，连续 AI 未确认段落由外层合并为一块圆角淡色块。
 */
const ParagraphRow = memo(function ParagraphRow({
  block,
  index,
  fontClass,
  isActive,
  inAiGroup,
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
        className="group relative py-1"
      >
        <p
          className={cn(
            "whitespace-pre-wrap break-words indent-[2em] text-[17px] leading-[2.15] text-[var(--ink)] select-text",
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
        "group relative transition-colors",
        !inAiGroup && "py-0.5",
        inAiGroup && "py-0.5",
        isActive && !inAiGroup && "rounded-[14px]",
      )}
    >
      {/* 极轻的右上角态标：仅在手改段 hover/聚焦时轻显，保持纸面纯粹无噪 */}
      {block.editedByUser && (
        <span
          title={tr("已手动修改，自动步骤不会覆盖", "Edited by you — protected from overwrite")}
          className={cn(
            "pointer-events-none absolute -top-2 right-0 inline-flex items-center gap-1 rounded-full bg-[var(--color-status-success-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-complete)] select-none transition-opacity",
            isActive ? "opacity-90" : "opacity-0 group-hover:opacity-90",
          )}
        >
          <Lock size={9} aria-hidden="true" />
          {tr("已修改", "Edited")}
        </span>
      )}

      {/* Grid 影子层自动撑高，原地无框编辑，保留原生光标与中文 IME */}
      <div className="grid">
        <div
          aria-hidden="true"
          className={cn(
            "invisible col-start-1 row-start-1 whitespace-pre-wrap break-words indent-[2em] text-[17px] leading-[2.15]",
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
            if (e.nativeEvent.isComposing || composingRef.current || e.keyCode === 229) {
              return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z") {
              e.preventDefault();
              if (e.shiftKey) onRedoRequest();
              else onUndoRequest();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              const el = e.currentTarget;
              const pos = el.selectionStart ?? el.value.length;
              const before = el.value.slice(0, pos);
              const after = el.value.slice(el.selectionEnd ?? pos);
              onSplitParagraph(block.id, before, after);
              return;
            }
            if (e.key === "Backspace" && e.currentTarget.value === "") {
              e.preventDefault();
              onRemoveEmptyParagraph(block.id, index);
            }
          }}
          className={cn(
            "yz-para-textarea col-start-1 row-start-1 w-full resize-none overflow-hidden border-0 bg-transparent indent-[2em] text-[17px] leading-[2.15] text-[var(--ink)] outline-none focus:ring-0",
            fontClass,
          )}
        />
      </div>

      {/* 逐段审稿 / 修订建议（圆角淡色卡片，接受或忽略，绝不整章覆盖） */}
      {pendingSuggestions.length > 0 && (
        <div className="mt-3 space-y-2">
          {pendingSuggestions.map((sug) => (
            <div
              key={sug.id}
              data-testid={`paragraph-suggestion-${sug.id}`}
              className="rounded-[20px] bg-[var(--soft)] p-4 text-xs space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <AlertCircle
                    size={13}
                    className={sug.severity === "critical" ? "text-danger-text" : "text-[var(--color-status-warning-text)]"}
                    aria-hidden="true"
                  />
                  <span className="font-semibold text-[var(--ink)]">{sug.category}</span>
                  <span className="text-[var(--sub)]">· {sug.reason}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAcceptSuggestion(sug, block.editedByUser)}
                    data-action="accept-suggestion"
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--color-status-success-surface)] px-3 text-xs font-medium text-[var(--color-complete)] transition-colors hover:brightness-95"
                  >
                    <Check size={12} aria-hidden="true" />
                    {block.editedByUser
                      ? tr("你已改过 · 仍采纳", "Edited · Apply")
                      : tr("接受建议", "Accept")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onIgnoreSuggestion(sug.id)}
                    data-action="ignore-suggestion"
                    className="inline-flex h-7 items-center gap-1 rounded-full px-3 text-xs text-[var(--sub)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--ink)]"
                  >
                    <X size={12} aria-hidden="true" />
                    {tr("忽略", "Ignore")}
                  </button>
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="rounded-[14px] bg-[var(--color-status-danger-surface)] p-3">
                  <div className="mb-1 text-[11px] font-semibold text-danger-text">{tr("原文", "Original")}</div>
                  <p className={cn("whitespace-pre-wrap break-words text-[14px] leading-6 text-[var(--ink)]/85", fontClass)}>
                    {block.text}
                  </p>
                </div>
                <div className="rounded-[14px] bg-[var(--color-status-success-surface)] p-3">
                  <div className="mb-1 text-[11px] font-semibold text-[var(--color-complete)]">{tr("修改建议", "Suggested")}</div>
                  <p className={cn("whitespace-pre-wrap break-words text-[14px] leading-6 text-[var(--ink)]", fontClass)}>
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

interface ParagraphRenderGroup {
  readonly kind: "ai-unconfirmed" | "plain";
  readonly key: string;
  readonly items: ReadonlyArray<{ readonly block: ParagraphBlock; readonly index: number }>;
}

/**
 * 将连续的 AI 未确认段落（含正在流式生成的末段）合并为同一块圆角淡色块，
 * 不使用左侧色条，保持稿纸视觉连贯柔和。
 */
function groupParagraphBlocks(blocks: ReadonlyArray<ParagraphBlock>): ReadonlyArray<ParagraphRenderGroup> {
  const groups: ParagraphRenderGroup[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!;
    const isAiTint = (block.source === "ai-unconfirmed" && !block.editedByUser) || block.streaming;
    const kind: ParagraphRenderGroup["kind"] = isAiTint ? "ai-unconfirmed" : "plain";
    const last = groups[groups.length - 1];
    if (last && last.kind === kind && kind === "ai-unconfirmed") {
      (last.items as Array<{ block: ParagraphBlock; index: number }>).push({ block, index: i });
    } else {
      groups.push({
        kind,
        key: `${kind}-${block.id}`,
        items: [{ block, index: i }],
      });
    }
  }
  return groups;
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
  const suggestionsByParagraph = useMemo(() => {
    const map = new Map<string, ParagraphSuggestion[]>();
    for (const s of suggestions) {
      if (s.status !== "pending") continue;
      const list = map.get(s.paragraphId);
      if (list) list.push(s);
      else map.set(s.paragraphId, [s]);
    }
    return map;
  }, [suggestions]);
  const emptySuggestions: ReadonlyArray<ParagraphSuggestion> = useMemo(() => [], []);

  const groups = useMemo(() => groupParagraphBlocks(blocks), [blocks]);

  if (blocks.length === 0) {
    return (
      <div className="py-14 text-center space-y-4">
        <p className="text-[14px] text-[var(--sub)]">
          {isStreaming
            ? tr("AI 正在构思开篇，第一段生成后即可直接编辑…", "AI is composing the opening…")
            : tr("本章尚无正文。点击下方墨岛「写本章」，或直接新增段落开写。", "No prose yet. Click Write in the Ink Dock below, or start typing.")}
        </p>
        {!isStreaming && (
          <button
            type="button"
            onClick={onAppendEmptyParagraph}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--soft)] px-4 text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--tint)]"
          >
            <Plus size={14} aria-hidden="true" />
            {tr("手动开始写第一段", "Write first paragraph")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="paragraph-editor">
      {groups.map((group) => {
        if (group.kind === "ai-unconfirmed") {
          const hasStreaming = group.items.some((x) => x.block.streaming);
          return (
            <div
              key={group.key}
              data-testid="ai-unconfirmed-group"
              className="yz-ai-group relative space-y-2.5"
            >
              <div className="flex items-center justify-between text-[10.5px] select-none pointer-events-none">
                {hasStreaming ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--blue)]">
                    <Sparkles size={11} className="animate-pulse" aria-hidden="true" />
                    {tr("AI 正在流式续写…", "Streaming live…")}
                  </span>
                ) : (
                  <span />
                )}
                {!hasStreaming && (
                  <span className="text-[var(--sub)]/75">
                    {tr("AI 续写 · 点击可改", "AI draft · click to edit")}
                  </span>
                )}
              </div>
              {group.items.map(({ block, index }) => (
                <ParagraphRow
                  key={block.id}
                  block={block}
                  index={index}
                  fontClass={fontClass}
                  isActive={block.id === activeParagraphId}
                  inAiGroup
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
            </div>
          );
        }

        const item = group.items[0]!;
        return (
          <ParagraphRow
            key={item.block.id}
            block={item.block}
            index={item.index}
            fontClass={fontClass}
            isActive={item.block.id === activeParagraphId}
            inAiGroup={false}
            suggestions={suggestionsByParagraph.get(item.block.id) ?? emptySuggestions}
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
        );
      })}

      {isStreaming ? (
        !blocks.some((b) => b.streaming) && (
          <div
            data-testid="writing-insertion-indicator"
            className="flex items-center gap-2 pt-2 indent-[2em] text-xs text-[var(--sub)] select-none"
          >
            <span className="yz-ink-breathe inline-block size-2 rounded-full bg-[var(--blue)]" aria-hidden="true" />
            <span>{tr("正在落笔，新段将从此处涌出…", "Composing next paragraph here…")}</span>
          </div>
        )
      ) : (
        <div className="pt-3">
          <button
            type="button"
            onClick={onAppendEmptyParagraph}
            data-action="append-paragraph"
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs text-[var(--sub)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--ink)]"
          >
            <Plus size={13} aria-hidden="true" />
            {tr("新增段落", "Add paragraph")}
          </button>
        </div>
      )}
    </div>
  );
}
