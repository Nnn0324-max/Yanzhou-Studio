/**
 * 段落分块编辑器核心纯逻辑（Stage 1）：
 * - 每段固定 ID；流式文字只追加到末尾，绝不覆盖用户改过的段落；
 * - 已生成完的段落立刻可编辑，正在生成的末段只读并标记 streaming；
 * - 独立用户撤销栈（Ctrl+Z 只撤销用户操作，不撤销 AI 流式追加）；
 * - 逐段审稿建议模型（原文/建议对照，逐段接受或忽略，保护用户改动段）；
 * - 2 万字章节零卡顿的增量合并算法。
 */

export type ParagraphSource = "saved" | "ai-unconfirmed" | "user-edited";

export interface ParagraphBlock {
  readonly id: string;
  readonly text: string;
  readonly source: ParagraphSource;
  readonly editedByUser: boolean;
  readonly streaming?: boolean;
  readonly model?: string;
  readonly originalAiText?: string;
  readonly updatedAt?: number;
}

export interface ParsedChapterDocument {
  readonly title: string;
  readonly titlePrefix: string;
  readonly paragraphs: ReadonlyArray<ParagraphBlock>;
}

export interface ParagraphSuggestion {
  readonly id: string;
  readonly paragraphId: string;
  readonly paragraphIndex: number;
  readonly severity: "critical" | "warning" | "info";
  readonly category: string;
  readonly reason: string;
  readonly originalText: string;
  readonly suggestedText: string;
  readonly status: "pending" | "accepted" | "ignored";
  readonly blockedByUserEdit?: boolean;
}

export interface UserEditSnapshot {
  readonly blocks: ReadonlyArray<ParagraphBlock>;
  readonly timestamp: number;
  readonly label?: string;
}

export interface ChapterLocalDraft {
  readonly version: 1;
  readonly bookId: string;
  readonly chapterNumber: number;
  readonly title: string;
  readonly titlePrefix: string;
  readonly blocks: ReadonlyArray<ParagraphBlock>;
  readonly baseSha256?: string | null;
  readonly savedAt: number;
  readonly model?: string;
  readonly unfinalized?: boolean;
}

let blockSeq = 0;

export function createParagraphId(prefix = "p"): string {
  blockSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${blockSeq.toString(36)}`;
}

/**
 * 将章节 Markdown 正文解析为标题 + 稳定 ID 段落数组。
 * 若传入 previousBlocks，尽量按索引/内容复用已有 ID 并保留用户的 editedByUser 标记。
 */
export function parseChapterToBlocks(
  rawContent: string,
  options?: {
    readonly defaultTitle?: string;
    readonly previousBlocks?: ReadonlyArray<ParagraphBlock>;
    readonly source?: ParagraphSource;
    readonly model?: string;
  },
): ParsedChapterDocument {
  const normalized = rawContent.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let title = options?.defaultTitle ?? "";
  let titlePrefix = "";
  let bodyStartLine = 0;

  if (lines.length > 0 && /^#\s+/.test(lines[0]!)) {
    const headingLine = lines[0]!;
    titlePrefix = "# ";
    title = headingLine.replace(/^#\s+/, "").trim();
    bodyStartLine = 1;
    while (bodyStartLine < lines.length && lines[bodyStartLine]!.trim() === "") {
      bodyStartLine += 1;
    }
  }

  const body = lines.slice(bodyStartLine).join("\n").trim();
  const rawParagraphs = body
    ? body.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 0)
    : [];

  const prev = options?.previousBlocks ?? [];
  const defaultSource = options?.source ?? "saved";

  const paragraphs: ParagraphBlock[] = rawParagraphs.map((text, index) => {
    const existing = prev[index];
    if (existing) {
      // 保留用户的修改保护与稳定 ID
      if (existing.editedByUser) {
        return {
          ...existing,
          streaming: false,
        };
      }
      return {
        ...existing,
        text,
        streaming: false,
      };
    }
    return {
      id: createParagraphId(),
      text,
      source: defaultSource,
      editedByUser: false,
      streaming: false,
      ...(options?.model ? { model: options.model } : {}),
    };
  });

  return { title, titlePrefix, paragraphs };
}

/**
 * 将标题与段落块序列化为章节 Markdown 全文。
 */
export function serializeBlocksToMarkdown(
  title: string,
  blocks: ReadonlyArray<ParagraphBlock>,
  titlePrefix = "# ",
): string {
  const body = blocks
    .map((block) => block.text.trimEnd())
    .filter((text) => text.trim().length > 0)
    .join("\n\n");
  const cleanTitle = title.trim();
  if (!cleanTitle) return body;
  const heading = `${titlePrefix || "# "}${cleanTitle}`;
  return body ? `${heading}\n\n${body}\n` : `${heading}\n`;
}

/**
 * 流式增量合并（核心不变量）：
 * 1. 只按 `\n\n` 切分流式文本，已完成段落（0..n-2）立即变为可编辑（streaming: false）；
 * 2. 末尾正在生成的段落（n-1）保持 streaming: true（只读 + 显示光标）；
 * 3. 已存在且 `editedByUser === true` 的段落 **绝对不被覆盖**，保持对象引用不变；
 * 4. 文本未变化的已完成段落也保持原对象引用不变（配合 React.memo 保证 2 万字不卡、不丢光标与 IME）。
 */
export function mergeStreamIntoBlocks(
  currentBlocks: ReadonlyArray<ParagraphBlock>,
  streamedBodyText: string,
  options?: {
    readonly streamStartIndex?: number;
    readonly isStreaming?: boolean;
    readonly model?: string;
  },
): {
  readonly blocks: ReadonlyArray<ParagraphBlock>;
  readonly extractedTitle?: string;
  readonly changed: boolean;
} {
  const startIndex = Math.max(0, options?.streamStartIndex ?? 0);
  const isStreaming = options?.isStreaming ?? true;
  const normalized = streamedBodyText.replace(/\r\n/g, "\n");

  let extractedTitle: string | undefined;
  let body = normalized;

  // 若流式开头包含 Markdown 一级标题，仅在 startIndex === 0 时抽离标题
  if (startIndex === 0) {
    const headingMatch = /^#\s+([^\n]+)(?:\n+|$)/.exec(normalized);
    if (headingMatch) {
      extractedTitle = headingMatch[1]!.trim();
      body = normalized.slice(headingMatch[0].length);
    }
  }

  const trimmedStart = body.replace(/^\n+/, "");
  if (!trimmedStart) {
    return { blocks: currentBlocks, extractedTitle, changed: false };
  }

  const endsWithParaBreak = /\n{2,}$/.test(trimmedStart);
  const rawParts = trimmedStart.split(/\n{2,}/).filter((part, idx, arr) => {
    if (idx === arr.length - 1 && part.trim() === "") return false;
    return part.length > 0;
  });

  if (rawParts.length === 0) {
    return { blocks: currentBlocks, extractedTitle, changed: false };
  }

  const prefixBlocks = currentBlocks.slice(0, startIndex);
  const nextTail: ParagraphBlock[] = [];
  let changed = false;

  for (let i = 0; i < rawParts.length; i += 1) {
    const rawText = rawParts[i]!;
    const absoluteIndex = startIndex + i;
    const existing = currentBlocks[absoluteIndex];
    const isLast = i === rawParts.length - 1;
    const paragraphStreaming = isStreaming && isLast && !endsWithParaBreak;

    if (existing) {
      // 硬规则：用户改过的段落任何自动步骤都不能覆盖
      if (existing.editedByUser) {
        if (existing.streaming) {
          nextTail.push({ ...existing, streaming: false });
          changed = true;
        } else {
          nextTail.push(existing);
        }
        continue;
      }

      if (existing.text === rawText && Boolean(existing.streaming) === paragraphStreaming) {
        nextTail.push(existing);
      } else {
        nextTail.push({
          ...existing,
          text: rawText,
          streaming: paragraphStreaming,
          source: existing.source === "saved" ? "saved" : "ai-unconfirmed",
          originalAiText: rawText,
          ...(options?.model ? { model: options.model } : {}),
          updatedAt: Date.now(),
        });
        changed = true;
      }
    } else {
      nextTail.push({
        id: createParagraphId("ai"),
        text: rawText,
        source: "ai-unconfirmed",
        editedByUser: false,
        streaming: paragraphStreaming,
        originalAiText: rawText,
        ...(options?.model ? { model: options.model } : {}),
        updatedAt: Date.now(),
      });
      changed = true;
    }
  }

  // 保留流式区间之后原本就由用户手写/保留的段落（例如从中间光标续写时保护后文）
  const afterStreamIndex = startIndex + rawParts.length;
  const trailingUserBlocks = currentBlocks
    .slice(afterStreamIndex)
    .filter((b) => b.editedByUser || b.source === "saved");

  if (trailingUserBlocks.length > 0) {
    nextTail.push(...trailingUserBlocks);
  }

  const nextBlocks = [...prefixBlocks, ...nextTail];
  if (!changed && nextBlocks.length === currentBlocks.length) {
    return { blocks: currentBlocks, extractedTitle, changed: false };
  }
  return { blocks: nextBlocks, extractedTitle, changed: true };
}

/**
 * 过滤掉后端 draft 流水线在 planner 阶段通过 task:preview 推送的内部备忘录（`# 第 N 章 memo` / `## 本章目标` / `## 输出要求` 等），
 * 只在真正正文开始流出后返回纯净章节正文。
 */
export function extractChapterProseFromPreview(raw: string): {
  readonly isPlannerPhase: boolean;
  readonly prose: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n").trimStart();
  if (!normalized) return { isPlannerPhase: false, prose: "" };

  const hasPlannerMemo =
    /^#\s*第\s*\d+\s*章\s*memo\b/i.test(normalized) ||
    /^##\s*(?:本章目标|关联线索|场景与篇幅预算|不要做|输出要求)/m.test(normalized);

  if (!hasPlannerMemo) {
    return { isPlannerPhase: false, prose: normalized };
  }

  // 情形 1：writer 以真实章节标题 `# 第 N 章 ...`（非 memo）开篇
  const chapterHeadingMatch = /\n(#\s*第\s*\d+\s*章(?!\s*memo\b)[^\n]*[\s\S]*)$/i.exec(normalized);
  if (chapterHeadingMatch?.[1]) {
    return { isPlannerPhase: false, prose: chapterHeadingMatch[1].trim() };
  }

  // 情形 2：writer 直接输出正文段落（紧跟在 memo 的 `## 输出要求` / `## 不要做` 等列表之后，兼容单换行与双换行）
  const lines = normalized.split("\n");
  let lastMemoHeadingLine = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (/^#{1,3}\s*(?:第\s*\d+\s*章\s*memo|本章目标|关联线索|场景与篇幅预算|日常|不要做|输出要求|伏笔|节奏|角色)/i.test(trimmed)) {
      lastMemoHeadingLine = i;
    }
  }

  if (lastMemoHeadingLine < 0) {
    return { isPlannerPhase: true, prose: "" };
  }

  // 从最后一个 memo 标题之后逐行跳过空行、列表要点与 markdown 自检表格，遇到第一行叙述正文即视为正文开始
  let proseStartLine = -1;
  for (let i = lastMemoHeadingLine + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    const isListOrMeta =
      /^#{1,6}\s/.test(trimmed) ||
      /^[-*•—]\s/.test(trimmed) ||
      /^\d+[.、)]\s/.test(trimmed) ||
      /^场景\s*\d+/.test(trimmed) ||
      /^\|.*\|$/.test(trimmed) ||
      /^\|?[-:|\s]+[-:]+[-:|\s]*\|?$/.test(trimmed);
    if (!isListOrMeta) {
      proseStartLine = i;
      break;
    }
  }

  if (proseStartLine < 0) {
    return { isPlannerPhase: true, prose: "" };
  }

  const prose = lines.slice(proseStartLine).join("\n").trim();
  return prose ? { isPlannerPhase: false, prose } : { isPlannerPhase: true, prose: "" };
}

/**
 * 结束流式状态（完成或停止）：把所有段落的 streaming 设为 false，保留所有已生成内容。
 */
export function finalizeStreamingBlocks(
  blocks: ReadonlyArray<ParagraphBlock>,
): ReadonlyArray<ParagraphBlock> {
  let changed = false;
  const next = blocks.map((block) => {
    if (!block.streaming) return block;
    changed = true;
    return { ...block, streaming: false };
  });
  return changed ? next : blocks;
}

/**
 * 用户编辑某一段：只更新目标段引用，标记 editedByUser = true，其余段落引用不变。
 */
export function updateParagraphByUser(
  blocks: ReadonlyArray<ParagraphBlock>,
  paragraphId: string,
  newText: string,
): ReadonlyArray<ParagraphBlock> {
  let changed = false;
  const next = blocks.map((block) => {
    if (block.id !== paragraphId) return block;
    if (block.text === newText && block.editedByUser) return block;
    changed = true;
    return {
      ...block,
      text: newText,
      source: "user-edited" as const,
      editedByUser: true,
      streaming: false,
      updatedAt: Date.now(),
    };
  });
  return changed ? next : blocks;
}

/**
 * 在指定段落后插入新空段（回车分段或手动加段）。
 */
export function insertParagraphAfter(
  blocks: ReadonlyArray<ParagraphBlock>,
  afterParagraphId: string | null,
  initialText = "",
): { readonly blocks: ReadonlyArray<ParagraphBlock>; readonly newParagraphId: string } {
  const newBlock: ParagraphBlock = {
    id: createParagraphId("u"),
    text: initialText,
    source: "user-edited",
    editedByUser: true,
    streaming: false,
    updatedAt: Date.now(),
  };
  if (!afterParagraphId) {
    return { blocks: [...blocks, newBlock], newParagraphId: newBlock.id };
  }
  const idx = blocks.findIndex((b) => b.id === afterParagraphId);
  if (idx < 0) {
    return { blocks: [...blocks, newBlock], newParagraphId: newBlock.id };
  }
  const next = [...blocks.slice(0, idx + 1), newBlock, ...blocks.slice(idx + 1)];
  return { blocks: next, newParagraphId: newBlock.id };
}

/**
 * 删除指定空段（Backspace 合并或删除空块）。
 */
export function removeParagraphBlock(
  blocks: ReadonlyArray<ParagraphBlock>,
  paragraphId: string,
): ReadonlyArray<ParagraphBlock> {
  if (blocks.length <= 1) return blocks;
  return blocks.filter((b) => b.id !== paragraphId);
}

/**
 * 确认所有 AI 未确认稿为已定稿（清除浅蓝未确认底色，保留所有文字）。
 */
export function confirmAllBlocksAsSaved(
  blocks: ReadonlyArray<ParagraphBlock>,
): ReadonlyArray<ParagraphBlock> {
  return blocks.map((b) => ({
    ...b,
    source: "saved" as const,
    streaming: false,
  }));
}

/**
 * 检测用户是否在流式生成期间修改了前文段落（存在已修改段且其后仍有未确认 AI 段落）。
 */
export function findEarlierEditedParagraphIndex(
  blocks: ReadonlyArray<ParagraphBlock>,
): number {
  let lastAiIndex = -1;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]!.source === "ai-unconfirmed") {
      lastAiIndex = i;
      break;
    }
  }
  if (lastAiIndex <= 0) return -1;
  for (let i = 0; i < lastAiIndex; i += 1) {
    if (blocks[i]!.editedByUser) return i;
  }
  return -1;
}

/**
 * 接受单条逐段审稿建议：只替换对应段落（若用户已锁/改过除非显式确认才替换），不影响其他段。
 */
export function applyParagraphSuggestion(
  blocks: ReadonlyArray<ParagraphBlock>,
  suggestion: ParagraphSuggestion,
  allowOverwriteUserEdit = false,
): ReadonlyArray<ParagraphBlock> {
  return blocks.map((block) => {
    if (block.id !== suggestion.paragraphId) return block;
    if (block.editedByUser && !allowOverwriteUserEdit) return block;
    return {
      ...block,
      text: suggestion.suggestedText,
      source: "user-edited",
      editedByUser: true,
      updatedAt: Date.now(),
    };
  });
}

/**
 * 统计正文字数与汉字数（排除标题行）。
 */
export function countBlocksMetrics(blocks: ReadonlyArray<ParagraphBlock>): {
  readonly totalChars: number;
  readonly cjkChars: number;
  readonly paragraphCount: number;
  readonly editedCount: number;
  readonly unconfirmedCount: number;
} {
  let totalChars = 0;
  let cjkChars = 0;
  let editedCount = 0;
  let unconfirmedCount = 0;
  for (const block of blocks) {
    const trimmed = block.text.trim();
    if (!trimmed) continue;
    totalChars += trimmed.length;
    const matches = trimmed.match(/[\u4e00-\u9fff]/g);
    if (matches) cjkChars += matches.length;
    if (block.editedByUser) editedCount += 1;
    if (block.source === "ai-unconfirmed") unconfirmedCount += 1;
  }
  return {
    totalChars,
    cjkChars,
    paragraphCount: blocks.length,
    editedCount,
    unconfirmedCount,
  };
}

/**
 * 用户独立撤销/重做栈：
 * 只记录用户的手动编辑操作；AI 流式追加不会进入撤销栈，因此 Ctrl+Z 只撤销用户的改动。
 */
export class UserEditHistory {
  private undoStack: Array<{ readonly paragraphId: string; readonly beforeText: string; readonly afterText: string; readonly timestamp: number }> = [];
  private redoStack: Array<{ readonly paragraphId: string; readonly beforeText: string; readonly afterText: string; readonly timestamp: number }> = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 120) {
    this.maxEntries = maxEntries;
  }

  record(paragraphId: string, beforeText: string, afterText: string): void {
    if (beforeText === afterText) return;
    const now = Date.now();
    const top = this.undoStack[this.undoStack.length - 1];
    // 同一段 800ms 内的连续打字合并为一步撤销，体验更自然
    if (top && top.paragraphId === paragraphId && now - top.timestamp < 800) {
      this.undoStack[this.undoStack.length - 1] = {
        paragraphId,
        beforeText: top.beforeText,
        afterText,
        timestamp: now,
      };
    } else {
      this.undoStack.push({ paragraphId, beforeText, afterText, timestamp: now });
      if (this.undoStack.length > this.maxEntries) {
        this.undoStack.shift();
      }
    }
    this.redoStack = [];
  }

  undo(blocks: ReadonlyArray<ParagraphBlock>): {
    readonly blocks: ReadonlyArray<ParagraphBlock>;
    readonly paragraphId: string | null;
  } {
    const entry = this.undoStack.pop();
    if (!entry) return { blocks, paragraphId: null };
    this.redoStack.push(entry);
    const next = blocks.map((b) =>
      b.id === entry.paragraphId
        ? { ...b, text: entry.beforeText, updatedAt: Date.now() }
        : b,
    );
    return { blocks: next, paragraphId: entry.paragraphId };
  }

  redo(blocks: ReadonlyArray<ParagraphBlock>): {
    readonly blocks: ReadonlyArray<ParagraphBlock>;
    readonly paragraphId: string | null;
  } {
    const entry = this.redoStack.pop();
    if (!entry) return { blocks, paragraphId: null };
    this.undoStack.push(entry);
    const next = blocks.map((b) =>
      b.id === entry.paragraphId
        ? { ...b, text: entry.afterText, editedByUser: true, source: "user-edited" as const, updatedAt: Date.now() }
        : b,
    );
    return { blocks: next, paragraphId: entry.paragraphId };
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

// ── Local draft persistence (browser + desktop fallback) ─────────────────────

const LOCAL_DRAFT_PREFIX = "yanzhou:chapter-blocks-draft.v1:";

export function localChapterDraftKey(bookId: string, chapterNumber: number): string {
  return `${LOCAL_DRAFT_PREFIX}${bookId}:${chapterNumber}`;
}

export function saveLocalChapterDraft(draft: ChapterLocalDraft): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      localChapterDraftKey(draft.bookId, draft.chapterNumber),
      JSON.stringify(draft),
    );
  } catch {
    // Ignore quota errors
  }
}

export function loadLocalChapterDraft(bookId: string, chapterNumber: number): ChapterLocalDraft | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(localChapterDraftKey(bookId, chapterNumber));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChapterLocalDraft>;
    if (parsed.version !== 1 || !Array.isArray(parsed.blocks)) return null;
    return parsed as ChapterLocalDraft;
  } catch {
    return null;
  }
}

export function clearLocalChapterDraft(bookId: string, chapterNumber: number): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.removeItem(localChapterDraftKey(bookId, chapterNumber));
  } catch {
    // Ignore
  }
}
