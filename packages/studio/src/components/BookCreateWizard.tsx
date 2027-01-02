import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Loader2,
  Lock,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Unlock,
  Upload,
  Wand2,
  Zap,
} from "lucide-react";
import { fetchJson, invalidateApiPaths, postApi, putApi, useApi } from "../hooks/use-api";
import { useSSESubscription, type SSEMessage } from "../hooks/use-sse";
import { notify, useUiFeedbackStore } from "../store/ui-feedback";
import { tr } from "../lib/app-language";
import { cn } from "../lib/utils";
import {
  PRESET_GENRE_TAGS,
  SETTING_CARD_META,
  clearWizardDraft,
  composeEnrichedBlurb,
  createDefaultWizardDraft,
  getStep1MissingReason,
  loadWizardDraft,
  mergeGeneratedSettings,
  parseSuggestedTitles,
  reorderChapterIntents,
  resolveEffectiveGenre,
  resolveEffectiveTitle,
  saveWizardDraft,
  type BookWizardDraft,
  type SettingCardKey,
  type WizardStep,
} from "../lib/book-create-wizard";
import {
  normalizeProjectLanguage,
  platformOptionsForLanguage,
} from "../pages/book-create-form-store";
import {
  buildBookCreateAgentRequest,
  ensureBookCreateSessionId,
  waitForBookReady,
} from "../pages/BookCreate";

interface WizardNav {
  toDashboard: () => void;
  toBook: (id: string) => void;
  toBookCreate?: () => void;
  toChapter?: (bookId: string, chapterNumber: number) => void;
  toImport?: (tab?: "chapters" | "canon" | "fanfic" | "spinoff" | "imitation") => void;
}

const STEPS: ReadonlyArray<{ readonly step: WizardStep; readonly labelZh: string; readonly labelEn: string }> = [
  { step: 1, labelZh: "立意", labelEn: "Premise" },
  { step: 2, labelZh: "设定", labelEn: "Settings" },
  { step: 3, labelZh: "大纲", labelEn: "Outline" },
  { step: 4, labelZh: "开写", labelEn: "Write Ch.1" },
];

const CREATION_STAGE_LABELS = [
  "提交作品配置",
  "生成基础设定与角色卡",
  "写入设定文件与卷纲",
  "准备作品工作台",
];

function parseSettingDraftFromResponse(raw: string): Partial<Record<SettingCardKey, string>> {
  const out: Partial<Record<SettingCardKey, string>> = {};
  const patterns: ReadonlyArray<readonly [SettingCardKey, RegExp]> = [
    ["protagonist", /(?:【主角】|##\s*主角|主角[：:])\s*([\s\S]*?)(?=(?:【配角】|【世界规则】|【核心冲突】|##\s|$))/i],
    ["supporting", /(?:【配角】|##\s*配角|配角[：:])\s*([\s\S]*?)(?=(?:【主角】|【世界规则】|【核心冲突】|##\s|$))/i],
    ["worldRules", /(?:【世界规则】|##\s*世界规则|世界观[：:]|世界规则[：:])\s*([\s\S]*?)(?=(?:【主角】|【配角】|【核心冲突】|##\s|$))/i],
    ["coreConflict", /(?:【核心冲突】|##\s*核心冲突|核心冲突[：:])\s*([\s\S]*?)(?=(?:【主角】|【配角】|【世界规则】|##\s|$))/i],
  ];
  for (const [key, regex] of patterns) {
    const m = regex.exec(raw);
    if (m?.[1]?.trim()) {
      out[key] = m[1].trim();
    }
  }
  return out;
}

export function BookCreateWizard({
  nav,
  active = true,
}: {
  readonly nav: WizardNav;
  readonly active?: boolean;
}) {
  const { data: project } = useApi<{ language?: string }>("/project");
  const language = normalizeProjectLanguage(project?.language);
  const platformOptions = useMemo(() => platformOptionsForLanguage(language), [language]);

  const [draft, setDraft] = useState<BookWizardDraft>(() => loadWizardDraft(language));
  const [specsOpen, setSpecsOpen] = useState(false);
  const [fanficOpen, setFanficOpen] = useState(() => loadWizardDraft(language).fanficEnabled);
  const [suggestingTitles, setSuggestingTitles] = useState(false);
  const [generatingSettings, setGeneratingSettings] = useState(false);
  const [rewritingKey, setRewritingKey] = useState<SettingCardKey | null>(null);
  const [generatingOutline, setGeneratingOutline] = useState(false);
  const [creatingBook, setCreatingBook] = useState(false);
  const [creationStageIdx, setCreationStageIdx] = useState(0);
  const [creatingElapsedMs, setCreatingElapsedMs] = useState(0);
  const [creatingStartedAt, setCreatingStartedAt] = useState<number | null>(null);
  const [savingStep3, setSavingStep3] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const activeRef = useRef(active);
  activeRef.current = active;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // 自动保存向导草稿（可返回，离开后继续）
  useEffect(() => {
    saveWizardDraft(draft);
  }, [draft]);

  // 创建耗时计时器
  useEffect(() => {
    if (!creatingBook || !creatingStartedAt) return undefined;
    const timer = window.setInterval(() => {
      setCreatingElapsedMs(Date.now() - creatingStartedAt);
    }, 500);
    return () => window.clearInterval(timer);
  }, [creatingBook, creatingStartedAt]);

  // 订阅后台建书 SSE 阶段进展
  useSSESubscription(useCallback((message: SSEMessage) => {
    if (!creatingBook) return;
    if (message.event === "log") {
      const msg = String((message.data as { message?: string } | null)?.message ?? "");
      if (msg.includes("生成基础设定")) setCreationStageIdx(1);
      else if (msg.includes("写入基础设定") || msg.includes("初始化控制文档")) setCreationStageIdx(2);
      else if (msg.includes("初始快照")) setCreationStageIdx(3);
    }
  }, [creatingBook]), { url: "/api/v1/events", enabled: true });

  const updateDraft = useCallback((updater: (prev: BookWizardDraft) => BookWizardDraft) => {
    setDraft((prev) => updater(prev));
  }, []);

  const goToStep = useCallback((step: WizardStep) => {
    useUiFeedbackStore.getState().clear();
    setDraft((prev) => ({ ...prev, step }));
  }, []);

  const missingReason = getStep1MissingReason(draft);

  // 调用现有共享会话生成 3 个书名建议
  const handleSuggestTitles = async () => {
    if (!draft.brief.trim() || suggestingTitles) return;
    setSuggestingTitles(true);
    try {
      const sessionId = await ensureBookCreateSessionId();
      const prompt = `请根据以下故事简介，直接给出 3 个有辨识度、适合网文连载的中文作品名，每行一个，只输出书名不要解释：\n题材：${resolveEffectiveGenre(draft)}\n简介：${draft.brief.trim()}`;
      const res = await postApi<{ response?: string }>("/agent", buildBookCreateAgentRequest(prompt, sessionId));
      const titles = parseSuggestedTitles(res.response ?? "", draft.brief);
      updateDraft((prev) => ({ ...prev, titleSuggestions: titles }));
    } catch {
      const fallback = parseSuggestedTitles("", draft.brief);
      updateDraft((prev) => ({ ...prev, titleSuggestions: fallback }));
    } finally {
      setSuggestingTitles(false);
    }
  };

  // 切换到对话创建（共享同一份草稿）
  const handleSwitchToChatCreate = async () => {
    saveWizardDraft(draft);
    try {
      const sessionId = await ensureBookCreateSessionId();
      if (draft.brief.trim()) {
        const syncNote = `当前向导草稿：作品名「${draft.title.trim() || "待定"}」，题材「${resolveEffectiveGenre(draft)}」，简介：${draft.brief.trim()}`;
        void postApi("/agent", buildBookCreateAgentRequest(syncNote, sessionId)).catch(() => undefined);
      }
    } catch {
      // ignore sync error
    }
    nav.toBookCreate?.();
  };

  // 第 2 步：逐项生成未锁定设定（借助现有共享会话；锁定项绝不被重写）
  const handleGenerateSettingsDraft = async () => {
    if (!draft.brief.trim() || generatingSettings) return;
    setGeneratingSettings(true);
    updateDraft((prev) => ({ ...prev, failedStep: null, lastError: null }));
    try {
      const sessionId = await ensureBookCreateSessionId();
      const lockedLines = SETTING_CARD_META
        .filter((m) => draft.settings[m.key].locked && draft.settings[m.key].value.trim())
        .map((m) => `【${m.labelZh}（已锁定，必须严格保持一致）】${draft.settings[m.key].value.trim()}`)
        .join("\n");

      const prompt = [
        "请根据以下立意生成作品核心设定草案，严格按以下 4 个标题分段输出（每段 80-150 字，简洁有力）：",
        "【主角】...",
        "【配角】...",
        "【世界规则】...",
        "【核心冲突】...",
        "",
        `作品名：${resolveEffectiveTitle(draft)}`,
        `题材：${resolveEffectiveGenre(draft)}`,
        `故事简介：${draft.brief.trim()}`,
        lockedLines ? `\n已锁定设定：\n${lockedLines}` : "",
      ].join("\n");

      const res = await postApi<{ response?: string; session?: { creationDraft?: Record<string, string> } }>(
        "/agent",
        buildBookCreateAgentRequest(prompt, sessionId),
      );
      const parsed = parseSettingDraftFromResponse(res.response ?? "");
      const cd = res.session?.creationDraft;
      const structured: Partial<Record<SettingCardKey, string>> = {
        protagonist: parsed.protagonist || cd?.protagonist,
        supporting: parsed.supporting || cd?.supportingCast,
        worldRules: parsed.worldRules || cd?.worldPremise,
        coreConflict: parsed.coreConflict || cd?.conflictCore,
      };
      updateDraft((prev) => ({
        ...prev,
        settings: mergeGeneratedSettings(prev.settings, structured),
      }));
      notify({
        kind: "success",
        title: tr("设定项已生成（已跳过锁定项）", "Settings drafted (locked items preserved)"),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateDraft((prev) => ({ ...prev, failedStep: 2, lastError: msg }));
      notify({ kind: "error", title: tr("生成设定失败", "Failed to draft settings"), detail: msg });
    } finally {
      setGeneratingSettings(false);
    }
  };

  // 第 2 步：单独重写某一项设定（锁定项禁止重写）
  const handleRewriteSingleSetting = async (key: SettingCardKey) => {
    if (draft.settings[key].locked || rewritingKey) return;
    const meta = SETTING_CARD_META.find((m) => m.key === key)!;
    setRewritingKey(key);
    try {
      const sessionId = await ensureBookCreateSessionId();
      const contextLines = SETTING_CARD_META
        .filter((m) => m.key !== key && draft.settings[m.key].value.trim())
        .map((m) => `【${m.labelZh}${draft.settings[m.key].locked ? "·已锁定" : ""}】${draft.settings[m.key].value.trim()}`)
        .join("\n");

      const prompt = [
        `请只重写「${meta.labelZh}」这一项（80-150 字），给出更有戏剧张力的新方案，只输出该项正文，不要包含标题或其他项：`,
        `简介：${draft.brief.trim()}`,
        contextLines,
        draft.settings[key].value.trim() ? `旧版${meta.labelZh}（请换一个更出色的方向）：${draft.settings[key].value.trim()}` : "",
      ].filter(Boolean).join("\n");

      const res = await postApi<{ response?: string }>("/agent", buildBookCreateAgentRequest(prompt, sessionId));
      const clean = (res.response ?? "").replace(/^【[^】]+】\s*/, "").trim();
      if (clean) {
        updateDraft((prev) => {
          if (prev.settings[key].locked) return prev;
          return {
            ...prev,
            settings: {
              ...prev.settings,
              [key]: { ...prev.settings[key], value: clean, visible: true },
            },
          };
        });
      }
    } catch (err) {
      notify({
        kind: "error",
        title: tr(`重写「${meta.labelZh}」失败`, `Failed to rewrite ${meta.labelEn}`),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRewritingKey(null);
    }
  };

  // 第 3 步：生成卷纲与前 3 章本章意图草案
  const handleGenerateOutlineDraft = async () => {
    if (generatingOutline) return;
    setGeneratingOutline(true);
    updateDraft((prev) => ({ ...prev, failedStep: null, lastError: null }));
    try {
      const sessionId = await ensureBookCreateSessionId();
      const prompt = [
        "请基于以下作品立意与设定，输出：",
        "【卷纲】第一卷主线推进、阶段目标与高潮反转（约 200 字）",
        "【第1章】一句话本章意图",
        "【第2章】一句话本章意图",
        "【第3章】一句话本章意图",
        "",
        composeEnrichedBlurb(draft),
      ].join("\n");
      const res = await postApi<{ response?: string }>("/agent", buildBookCreateAgentRequest(prompt, sessionId));
      const raw = res.response ?? "";
      const volMatch = /【卷纲】\s*([\s\S]*?)(?=【第\s*1\s*章】|$)/.exec(raw);
      const ch1Match = /【第\s*1\s*章】\s*([\s\S]*?)(?=【第\s*2\s*章】|$)/.exec(raw);
      const ch2Match = /【第\s*2\s*章】\s*([\s\S]*?)(?=【第\s*3\s*章】|$)/.exec(raw);
      const ch3Match = /【第\s*3\s*章】\s*([\s\S]*?)$/.exec(raw);

      updateDraft((prev) => ({
        ...prev,
        volumeOutline: volMatch?.[1]?.trim() || prev.volumeOutline || raw.slice(0, 400).trim(),
        chapterIntents: [
          { ...prev.chapterIntents[0]!, intent: ch1Match?.[1]?.trim() || prev.chapterIntents[0]!.intent || "开篇亮相主角处境，抛出第一枚反常钩子。" },
          { ...prev.chapterIntents[1]!, intent: ch2Match?.[1]?.trim() || prev.chapterIntents[1]!.intent || "初次试探冲突升级，引入关键配角与规则限制。" },
          { ...prev.chapterIntents[2]!, intent: ch3Match?.[1]?.trim() || prev.chapterIntents[2]!.intent || "完成第一个小高潮反击，推开卷一真正棋局。" },
        ],
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateDraft((prev) => ({ ...prev, failedStep: 3, lastError: msg }));
      notify({ kind: "error", title: tr("生成大纲草案失败", "Outline generation failed"), detail: msg });
    } finally {
      setGeneratingOutline(false);
    }
  };

  // 提交真实后端建书（支持：在任意步点“后面全部自动生成”，或在 Step 3 落盘后进入 Step 4）
  const commitBookCreation = async (targetStepAfterCreate: WizardStep | "auto-finish") => {
    if (creatingBook) return null;
    const current = draftRef.current;
    if (current.createdBookId) {
      return current.createdBookId;
    }

    const effectiveTitle = resolveEffectiveTitle(current);
    const effectiveGenre = resolveEffectiveGenre(current);
    const targetChapters = Math.max(1, Number.parseInt(current.targetChapters, 10) || 200);
    const chapterWordCount = Math.max(1000, Number.parseInt(current.chapterWordCount, 10) || 3000);
    const enrichedBlurb = composeEnrichedBlurb(current);

    setCreatingBook(true);
    setCreationStageIdx(0);
    const started = Date.now();
    setCreatingStartedAt(started);
    setCreatingElapsedMs(0);
    updateDraft((prev) => ({
      ...prev,
      title: prev.title.trim() || effectiveTitle,
      failedStep: null,
      lastError: null,
    }));

    try {
      let createdId = "";
      if (current.fanficEnabled && current.fanficCanonText.trim()) {
        const res = await postApi<{ bookId?: string }>("/fanfic/init", {
          title: effectiveTitle,
          genre: effectiveGenre,
          platform: current.platform,
          language,
          targetChapters,
          chapterWordCount,
          blurb: enrichedBlurb,
          sourceMaterial: current.fanficCanonText.trim(),
        });
        createdId = res.bookId ?? "";
      } else {
        const res = await postApi<{ bookId?: string }>("/books/create", {
          title: effectiveTitle,
          genre: effectiveGenre,
          platform: current.platform,
          language,
          targetChapters,
          chapterWordCount,
          blurb: enrichedBlurb,
        });
        createdId = res.bookId ?? "";
      }

      if (!createdId) throw new Error(tr("服务端未返回作品 ID", "Server did not return bookId"));
      setCreationStageIdx(1);
      await waitForBookReady(createdId);
      setCreationStageIdx(3);
      invalidateApiPaths(["/books", `/books/${encodeURIComponent(createdId)}`]);

      // 写入已填好的前 3 章本章意图到 chapter workspace brief
      for (let i = 0; i < current.chapterIntents.length; i += 1) {
        const intent = current.chapterIntents[i]?.intent.trim();
        if (intent) {
          await putApi(`/books/${encodeURIComponent(createdId)}/chapters/${i + 1}/workspace/brief`, {
            brief: intent,
          }).catch(() => undefined);
        }
      }

      // 回读后端生成的 volume_map.md 填充第 3 步卷纲（若用户尚未手写）
      let loadedVolumeMap = current.volumeOutline;
      if (!loadedVolumeMap.trim()) {
        const volRes = await fetchJson<{ content?: string }>(
          `/books/${encodeURIComponent(createdId)}/truth/outline/volume_map.md`,
        ).catch(() => null);
        if (volRes?.content) loadedVolumeMap = volRes.content;
      }

      const nextStep: WizardStep = targetStepAfterCreate === "auto-finish" ? 4 : targetStepAfterCreate;
      updateDraft((prev) => ({
        ...prev,
        createdBookId: createdId,
        volumeOutline: loadedVolumeMap || prev.volumeOutline,
        step: nextStep,
        failedStep: null,
        lastError: null,
      }));

      // 后台切页后也会弹可点击通知，点通知回到原处
      notify({
        kind: "success",
        title: tr(`作品《${effectiveTitle}》已就绪`, `Work "${effectiveTitle}" is ready`),
        detail: tr("点击可回到开写步骤或直接进入第一章。", "Click to jump back to start Chapter 1."),
        action: {
          label: tr("回到开写", "Open Step 4"),
          onClick: () => {
            window.location.hash = "#/book/new/form";
          },
        },
      });
      return createdId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateDraft((prev) => ({
        ...prev,
        failedStep: prev.step,
        lastError: msg,
      }));
      notify({
        kind: "error",
        title: tr("创建作品出现错误（已保留所有已填内容）", "Work creation failed (inputs preserved)"),
        detail: msg,
      });
      return null;
    } finally {
      setCreatingBook(false);
    }
  };

  // 第 3 步保存卷纲 + 前 3 章意图并进入第 4 步
  const handleSaveOutlineAndProceed = async () => {
    setSavingStep3(true);
    try {
      let bookId = draft.createdBookId;
      if (!bookId) {
        bookId = await commitBookCreation(4);
        if (!bookId) return;
      } else {
        if (draft.volumeOutline.trim()) {
          await putApi(`/books/${encodeURIComponent(bookId)}/truth/outline/volume_map.md`, {
            content: draft.volumeOutline,
          }).catch(() => undefined);
        }
        for (let i = 0; i < draft.chapterIntents.length; i += 1) {
          const intent = draft.chapterIntents[i]?.intent.trim();
          if (intent) {
            await putApi(`/books/${encodeURIComponent(bookId)}/chapters/${i + 1}/workspace/brief`, {
              brief: intent,
            }).catch(() => undefined);
          }
        }
        updateDraft((prev) => ({ ...prev, step: 4 }));
      }
    } finally {
      setSavingStep3(false);
    }
  };

  // 第 4 步：点“写第一章”进入第一章写作工作台
  const handleStartChapterOne = async () => {
    let bookId = draft.createdBookId;
    if (!bookId) {
      bookId = await commitBookCreation(4);
      if (!bookId) return;
    }
    const ch1Intent = draft.chapterIntents[0]?.intent.trim() ?? "";
    if (ch1Intent) {
      await putApi(`/books/${encodeURIComponent(bookId)}/chapters/1/workspace/brief`, {
        brief: ch1Intent,
      }).catch(() => undefined);
    }
    clearWizardDraft();
    if (nav.toChapter) {
      nav.toChapter(bookId, 1);
    } else {
      nav.toBook(bookId);
    }
  };

  const handleResetWizard = () => {
    clearWizardDraft();
    setDraft(createDefaultWizardDraft(language));
  };

  const toggleGenreTag = (tag: string) => {
    updateDraft((prev) => {
      const exists = prev.genreTags.includes(tag);
      return {
        ...prev,
        genreTags: exists ? prev.genreTags.filter((t) => t !== tag) : [...prev.genreTags, tag],
      };
    });
  };

  return (
    <div className="mx-auto w-full max-w-[840px] space-y-4" data-testid="book-create-wizard">
      {/* Compact Single-Row Header (no duplicate model dropdown; status bar owns global engine selector) */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-[20px] font-semibold text-foreground">{tr("新建作品", "New Work")}</h1>
          <span className="text-xs text-muted-foreground">
            {tr("草稿自动保存，随时可返回或切换页面", "Draft auto-saved")}
          </span>
        </div>
        {draft.step < 4 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {nav.toBookCreate && (
              <button
                type="button"
                onClick={() => void handleSwitchToChatCreate()}
                data-testid="switch-to-chat-create"
                className="yz-btn yz-btn-ghost h-7 px-2.5 text-xs"
              >
                <MessageSquare size={12} aria-hidden="true" />
                {tr("改用对话创建", "Create via chat")}
              </button>
            )}
            <button
              type="button"
              onClick={handleResetWizard}
              title={tr("清空向导草稿重新开始", "Reset draft")}
              className="yz-btn yz-btn-ghost h-7 px-2 text-xs"
            >
              <RotateCcw size={12} aria-hidden="true" />
              {tr("重置", "Reset")}
            </button>
          </div>
        )}
      </header>

      {/* Balanced Connected 4-Step Progress Bar */}
      <nav
        aria-label={tr("新建作品步骤", "New work steps")}
        className="flex items-center rounded-[4px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2"
      >
        {STEPS.map((item, idx) => {
          const isCurrent = draft.step === item.step;
          const isDone = draft.step > item.step || (item.step <= 3 && Boolean(draft.createdBookId));
          const canJump = item.step === 1 || !missingReason;
          return (
            <div key={item.step} className="flex flex-1 items-center">
              <button
                type="button"
                disabled={!canJump}
                onClick={() => goToStep(item.step)}
                data-testid={`wizard-step-${item.step}`}
                className={cn(
                  "flex flex-1 items-center justify-center gap-2 rounded-[4px] px-2.5 py-1.5 text-xs transition-colors",
                  isCurrent
                    ? "bg-selected font-semibold text-accent-foreground"
                    : isDone
                      ? "text-[var(--color-complete)] hover:bg-secondary/60"
                      : "text-muted-foreground hover:bg-secondary/50",
                  !canJump && "opacity-45 cursor-not-allowed",
                )}
              >
                <span
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-[4px] text-[11px] font-semibold tabular-nums",
                    isCurrent
                      ? "bg-primary text-primary-foreground"
                      : isDone
                        ? "bg-[var(--color-status-success-surface)] text-[var(--color-complete)]"
                        : "bg-well text-muted-foreground",
                  )}
                >
                  {isDone && !isCurrent ? <Check size={12} /> : item.step}
                </span>
                <span className="truncate">{tr(item.labelZh, item.labelEn)}</span>
              </button>
              {idx < STEPS.length - 1 && (
                <div
                  aria-hidden="true"
                  className={cn(
                    "mx-1.5 h-px w-5 shrink-0 sm:w-8",
                    isDone ? "bg-[var(--color-complete)]/45" : "bg-[var(--color-border-subtle)]",
                  )}
                />
              )}
            </div>
          );
        })}
      </nav>

      {/* Non-blocking Background Creation Progress Banner */}
      {creatingBook && (
        <div
          role="status"
          data-testid="wizard-creating-progress"
          className="rounded-[4px] border border-[var(--color-ai-unconfirmed-border)] bg-[var(--color-ai-unconfirmed-surface)] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-foreground">
              <Loader2 size={14} className="animate-spin text-primary" />
              {tr("正在后台创建作品架构（可自由切换页面，完成后通知你）…", "Creating work architecture in background…")}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {Math.floor(creatingElapsedMs / 1000)}s
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {CREATION_STAGE_LABELS.map((label, idx) => (
              <div
                key={label}
                className={cn(
                  "flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[11px]",
                  idx < creationStageIdx
                    ? "bg-[var(--color-status-success-surface)] text-[var(--color-complete)] font-medium"
                    : idx === creationStageIdx
                      ? "bg-[var(--color-surface-raised)] text-primary font-semibold ring-1 ring-primary/30"
                      : "bg-[var(--color-surface-raised)]/50 text-muted-foreground",
                )}
              >
                {idx < creationStageIdx ? <Check size={11} /> : idx === creationStageIdx ? <Loader2 size={11} className="animate-spin" /> : <span className="size-1.5 rounded-full bg-current opacity-40" />}
                <span className="truncate">{label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Failure Resume Banner (never clears existing inputs) */}
      {draft.lastError && !creatingBook && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-danger-text/30 bg-[var(--color-status-danger-surface)] px-3.5 py-2.5 text-xs text-danger-text">
          <span className="break-anywhere">
            {tr(`第 ${draft.failedStep ?? draft.step} 步遇到错误：`, `Step ${draft.failedStep ?? draft.step} failed: `)}
            {draft.lastError}
            {tr("（你填写的所有内容均已保留，可直接重试）", " (All inputs preserved.)")}
          </span>
          <button
            type="button"
            onClick={() => {
              if (draft.failedStep === 2) void handleGenerateSettingsDraft();
              else if (draft.failedStep === 3) void handleGenerateOutlineDraft();
              else void commitBookCreation(4);
            }}
            className="yz-btn yz-btn-outline h-7 text-xs"
          >
            <RefreshCw size={12} />
            {tr("从失败步骤继续", "Retry this step")}
          </button>
        </div>
      )}

      {/* Main Step Card */}
      <div className="paper-sheet p-5 sm:p-7 space-y-5">
        {/* STEP 1: 立意 */}
        {draft.step === 1 && (
          <>
            <div className="space-y-2">
              <label htmlFor="wizard-brief" className="flex items-center justify-between text-sm font-semibold text-foreground">
                <span>
                  {tr("故事简介", "Story Premise")}
                  <span className="ml-1 text-danger-text">*</span>
                </span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  {tr("唯一必填项 · 写清核心脑洞、主角处境或你想写的感觉", "Only required field")}
                </span>
              </label>
              <textarea
                id="wizard-brief"
                rows={4}
                value={draft.brief}
                onChange={(e) => updateDraft((prev) => ({ ...prev, brief: e.target.value }))}
                placeholder={tr("例：近未来雾港城，落魄账房在退潮时捞起一本记着明天死讯的旧账本，他想靠它翻身，却发现下一页写着自己的名字。", "Describe your core premise, protagonist, and hook…")}
                data-testid="wizard-brief-input"
                className="yz-textarea text-[14px] leading-6"
              />
            </div>

            {/* 书名（可留空，提供 3 个建议） */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="wizard-title" className="text-xs font-semibold text-foreground">
                  {tr("作品名（可留空）", "Work Title (optional)")}
                </label>
                <button
                  type="button"
                  disabled={!draft.brief.trim() || suggestingTitles}
                  onClick={() => void handleSuggestTitles()}
                  data-testid="suggest-titles-btn"
                  className="yz-btn yz-btn-ai h-7 px-2.5 text-xs"
                >
                  {suggestingTitles ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                  {tr("给 3 个书名建议", "Suggest 3 titles")}
                </button>
              </div>
              <input
                id="wizard-title"
                type="text"
                value={draft.title}
                onChange={(e) => updateDraft((prev) => ({ ...prev, title: e.target.value }))}
                placeholder={tr("可先空着，点上方获取建议，或创建时自动暂定", "Leave blank or pick a suggestion")}
                data-testid="wizard-title-input"
                className="yz-input"
              />
              {draft.titleSuggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-[11px] text-muted-foreground">{tr("点选建议：", "Suggestions:")}</span>
                  {draft.titleSuggestions.map((sug) => (
                    <button
                      key={sug}
                      type="button"
                      onClick={() => updateDraft((prev) => ({ ...prev, title: sug }))}
                      className={cn(
                        "rounded-[4px] border px-2.5 py-1 text-xs transition-colors",
                        draft.title === sug
                          ? "border-primary bg-selected font-medium text-accent-foreground"
                          : "border-[var(--color-border-subtle)] bg-rail/60 text-foreground hover:bg-secondary",
                      )}
                    >
                      《{sug}》
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 题材：标签 + 自定义 */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <span>{tr("题材标签", "Genre Tags")}</span>
                <span className="text-[11px] font-normal text-muted-foreground">{tr("（可多选）", "(multi-select)")}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_GENRE_TAGS.map((tag) => {
                  const selected = draft.genreTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleGenreTag(tag)}
                      aria-pressed={selected}
                      className={cn(
                        "rounded-[4px] border px-2.5 py-1 text-xs transition-colors",
                        selected
                          ? "border-primary bg-selected font-medium text-accent-foreground"
                          : "border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] text-foreground hover:bg-secondary/70",
                      )}
                    >
                      {tag}
                    </button>
                  );
                })}
                <input
                  type="text"
                  value={draft.customGenre}
                  onChange={(e) => updateDraft((prev) => ({ ...prev, customGenre: e.target.value }))}
                  placeholder={tr("+ 自定义题材…", "+ Custom genre…")}
                  className="yz-input h-7 w-[140px] border-dashed px-2 text-xs"
                />
              </div>
            </div>

            {/* 附加选项：同人导入 & 写作规格统一为同款折叠行 */}
            <div className="space-y-2">
              <div className="rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/35">
                <button
                  type="button"
                  onClick={() => {
                    const next = !fanficOpen;
                    setFanficOpen(next);
                    if (next && !draft.fanficEnabled) {
                      updateDraft((prev) => ({ ...prev, fanficEnabled: true }));
                    }
                  }}
                  aria-expanded={fanficOpen}
                  className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-foreground hover:bg-secondary/40"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {fanficOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <Upload size={12} className="text-ink-accent" aria-hidden="true" />
                    {tr("导入原作设定（写同人作品）", "Import original canon (Fanfiction)")}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {draft.fanficEnabled && draft.fanficCanonText.trim()
                      ? tr(`已填 ${draft.fanficCanonText.trim().length} 字`, `${draft.fanficCanonText.trim().length} chars`)
                      : tr("可选", "Optional")}
                  </span>
                </button>
                {fanficOpen && (
                  <div className="space-y-2 border-t border-[var(--color-border-subtle)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-xs text-foreground">
                        <input
                          type="checkbox"
                          checked={draft.fanficEnabled}
                          onChange={(e) => updateDraft((prev) => ({ ...prev, fanficEnabled: e.target.checked }))}
                        />
                        {tr("启用同人原作设定", "Enable fanfiction canon")}
                      </label>
                      {nav.toImport && (
                        <button
                          type="button"
                          onClick={() => nav.toImport?.("fanfic")}
                          className="text-[11px] text-ink-accent hover:underline"
                        >
                          {tr("打开完整同人导入工具 →", "Full canon importer →")}
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={3}
                      value={draft.fanficCanonText}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, fanficEnabled: true, fanficCanonText: e.target.value }))}
                      placeholder={tr("粘贴原作背景、角色设定、时间线或关键名场面…", "Paste original canon text, characters, and rules…")}
                      className="yz-textarea text-xs"
                    />
                  </div>
                )}
              </div>

              {/* 写作规格（折叠收起，保留现有默认值） */}
              <div className="rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/35">
              <button
                type="button"
                onClick={() => setSpecsOpen((v) => !v)}
                aria-expanded={specsOpen}
                className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-foreground hover:bg-secondary/40"
              >
                <span className="inline-flex items-center gap-1.5">
                  {specsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {tr("写作规格", "Writing Specs")}
                </span>
                <span className="tabular-nums text-[11px] text-muted-foreground">
                  {platformOptions.find((p) => p.value === draft.platform)?.label ?? draft.platform} · {draft.targetChapters} 章 · {draft.chapterWordCount} 字/章
                </span>
              </button>
              {specsOpen && (
                <div className="grid gap-3 border-t border-[var(--color-border-subtle)] p-3 sm:grid-cols-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-muted-foreground">{tr("目标平台", "Platform")}</span>
                    <select
                      value={draft.platform}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, platform: e.target.value }))}
                      className="yz-input h-8 text-xs"
                    >
                      {platformOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-muted-foreground">{tr("目标章数", "Target chapters")}</span>
                    <input
                      type="number"
                      min={1}
                      value={draft.targetChapters}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, targetChapters: e.target.value }))}
                      className="yz-input h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-muted-foreground">{tr("每章字数", "Words per chapter")}</span>
                    <input
                      type="number"
                      min={1000}
                      step={500}
                      value={draft.chapterWordCount}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, chapterWordCount: e.target.value }))}
                      className="yz-input h-8 text-xs tabular-nums"
                    />
                  </label>
                </div>
              )}
            </div>
            </div>

            {/* Footer actions: 唯一实心主按钮 + 置灰原因提示 + 一键全部自动生成 */}
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border-subtle)] pt-4">
              <button
                type="button"
                disabled={Boolean(missingReason) || creatingBook}
                onClick={() => void commitBookCreation("auto-finish")}
                data-testid="wizard-auto-all-btn"
                title={tr("跳过后续手动步骤，直接自动生成设定、大纲并进入第一章", "Skip remaining steps and auto-generate everything")}
                className="yz-btn yz-btn-outline h-8 text-xs"
              >
                <Zap size={12} aria-hidden="true" />
                {tr("后面全部自动生成", "Auto-generate all remaining")}
              </button>

              <div className="flex items-center gap-3">
                {missingReason && (
                  <span className="text-xs text-[var(--color-status-warning-text)]" data-testid="wizard-missing-hint">
                    {missingReason}
                  </span>
                )}
                <button
                  type="button"
                  disabled={Boolean(missingReason) || creatingBook}
                  onClick={() => goToStep(2)}
                  data-testid="wizard-next-step2"
                  className="yz-btn yz-btn-primary h-8 px-4 text-xs"
                >
                  {tr("下一步：设定", "Next: Settings")}
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              </div>
            </footer>
          </>
        )}

        {/* STEP 2: 设定（逐项修改、单独重写、锁定；卡片即编辑面，自适应撑高无裁切） */}
        {draft.step === 2 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-foreground">{tr("核心设定卡片", "Core Settings")}</h2>
                <p className="text-xs text-muted-foreground">
                  {tr("每项可直接修改、单独重写或锁定；锁定的设定项不会被 AI 重写覆盖。", "Edit, rewrite individually, or lock any card so AI never overwrites it.")}
                </p>
              </div>
              <button
                type="button"
                disabled={generatingSettings || creatingBook}
                onClick={() => void handleGenerateSettingsDraft()}
                data-testid="wizard-draft-settings-btn"
                className="yz-btn yz-btn-ai h-8 text-xs"
              >
                {generatingSettings ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
                {tr("AI 补全未锁定项", "AI fill unlocked items")}
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {SETTING_CARD_META.map((meta) => {
                const state = draft.settings[meta.key];
                const isRewriting = rewritingKey === meta.key;
                return (
                  <section
                    key={meta.key}
                    data-testid={`setting-card-${meta.key}`}
                    className={cn(
                      "rounded-[4px] border p-3.5 space-y-2 transition-colors focus-within:border-[var(--color-border-focus)]",
                      state.locked
                        ? "border-[var(--color-border-subtle)] border-l-[3px] border-l-[var(--color-complete)] bg-[var(--color-status-success-surface)]/35"
                        : "border-[var(--color-border-subtle)] bg-rail/30 hover:border-[var(--color-border-default)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        {tr(meta.labelZh, meta.labelEn)}
                      </span>
                      <div className="flex items-center gap-1">
                        {!state.locked && (
                          <button
                            type="button"
                            disabled={isRewriting || generatingSettings}
                            onClick={() => void handleRewriteSingleSetting(meta.key)}
                            title={tr("单独重写此项", "Rewrite this card")}
                            className="yz-btn yz-btn-ghost h-6 px-1.5 text-[11px]"
                          >
                            {isRewriting ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                            {tr("重写", "Rewrite")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => updateDraft((prev) => ({
                            ...prev,
                            settings: {
                              ...prev.settings,
                              [meta.key]: { ...prev.settings[meta.key], locked: !prev.settings[meta.key].locked },
                            },
                          }))}
                          aria-pressed={state.locked}
                          data-testid={`lock-setting-${meta.key}`}
                          className={cn(
                            "yz-btn h-6 px-1.5 text-[11px]",
                            state.locked
                              ? "bg-[var(--color-status-success-surface)] text-[var(--color-complete)]"
                              : "yz-btn-ghost",
                          )}
                        >
                          {state.locked ? <Lock size={11} /> : <Unlock size={11} />}
                          {state.locked ? tr("已锁定", "Locked") : tr("锁定", "Lock")}
                        </button>
                      </div>
                    </div>
                    {/* 无内框自适应高度编辑域：绝不裁切文字，消除框套框 */}
                    <div className="grid min-h-[84px]">
                      <div
                        aria-hidden="true"
                        className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words text-[13px] leading-6"
                      >
                        {`${state.value || meta.placeholderZh}\n`}
                      </div>
                      <textarea
                        rows={3}
                        value={state.value}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDraft((prev) => ({
                            ...prev,
                            settings: {
                              ...prev.settings,
                              [meta.key]: { ...prev.settings[meta.key], value: val },
                            },
                          }));
                        }}
                        placeholder={meta.placeholderZh}
                        className="yz-card-textarea col-start-1 row-start-1 w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[13px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/80"
                      />
                    </div>
                  </section>
                );
              })}
            </div>

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-4">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => goToStep(1)} className="yz-btn yz-btn-outline h-8 text-xs">
                  <ArrowLeft size={12} />
                  {tr("上一步", "Back")}
                </button>
                <button
                  type="button"
                  disabled={creatingBook || generatingSettings || Boolean(rewritingKey)}
                  onClick={() => void commitBookCreation("auto-finish")}
                  className="yz-btn yz-btn-outline h-8 text-xs"
                >
                  <Zap size={12} />
                  {tr("后面全部自动生成", "Auto-generate rest")}
                </button>
              </div>
              <button
                type="button"
                disabled={creatingBook || generatingSettings || Boolean(rewritingKey)}
                onClick={() => goToStep(3)}
                data-testid="wizard-next-step3"
                className="yz-btn yz-btn-primary h-8 px-4 text-xs"
              >
                {tr("下一步：大纲", "Next: Outline")}
                <ArrowRight size={13} />
              </button>
            </footer>
          </>
        )}

        {/* STEP 3: 大纲（卷纲 + 前三章意图，可修改、拖动排序、多行自适应） */}
        {draft.step === 3 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-foreground">{tr("卷纲与前三章意图", "Volume Outline & First 3 Chapters")}</h2>
                <p className="text-xs text-muted-foreground">
                  {tr("可直接编辑卷纲与前三章推进顺序，支持拖动或点箭头调整顺序。", "Edit volume outline and drag to reorder the first 3 chapter intents.")}
                </p>
              </div>
              <button
                type="button"
                disabled={generatingOutline || creatingBook}
                onClick={() => void handleGenerateOutlineDraft()}
                data-testid="wizard-draft-outline-btn"
                className="yz-btn yz-btn-ai h-8 text-xs"
              >
                {generatingOutline ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                {draft.volumeOutline.trim()
                  ? tr("AI 重新生成大纲", "AI regenerate outline")
                  : tr("AI 生成卷纲与前三章", "AI draft outline")}
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wizard-volume-outline" className="text-xs font-semibold text-foreground">
                {tr("第一卷卷纲", "Volume 1 Outline")}
              </label>
              <div className="grid min-h-[84px] rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/30 px-3 py-2.5 focus-within:border-[var(--color-border-focus)]">
                <div aria-hidden="true" className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words text-[13px] leading-6">
                  {`${draft.volumeOutline || "placeholder"}\n`}
                </div>
                <textarea
                  id="wizard-volume-outline"
                  rows={3}
                  value={draft.volumeOutline}
                  onChange={(e) => updateDraft((prev) => ({ ...prev, volumeOutline: e.target.value }))}
                  placeholder={tr("写清第一卷的起承转合、核心目标与卷末反转（可留空由系统在创建时自动生成）…", "Volume 1 arc and climax…")}
                  className="yz-card-textarea col-start-1 row-start-1 w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[13px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/80"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground">{tr("前三章意图", "First 3 Chapter Intents")}</span>
                <span className="text-[11px] text-muted-foreground">{tr("可拖动左侧手柄或点箭头调序", "Drag handle or arrows to reorder")}</span>
              </div>
              <div className="space-y-2">
                {draft.chapterIntents.map((item, idx) => (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={() => setDragIndex(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIndex !== null && dragIndex !== idx) {
                        updateDraft((prev) => ({
                          ...prev,
                          chapterIntents: reorderChapterIntents(prev.chapterIntents, dragIndex, idx),
                        }));
                      }
                      setDragIndex(null);
                    }}
                    onDragEnd={() => setDragIndex(null)}
                    data-testid={`chapter-intent-card-${idx}`}
                    className={cn(
                      "flex items-start gap-2 rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/30 px-3 py-2.5 transition-colors focus-within:border-[var(--color-border-focus)]",
                      dragIndex === idx && "opacity-60 border-primary",
                    )}
                  >
                    <div className="mt-1 flex shrink-0 cursor-grab items-center text-muted-foreground/75 hover:text-foreground" title={tr("拖动排序", "Drag to reorder")}>
                      <GripVertical size={14} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-foreground">
                          {tr(`第 ${idx + 1} 章`, `Chapter ${idx + 1}`)}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => updateDraft((prev) => ({ ...prev, chapterIntents: reorderChapterIntents(prev.chapterIntents, idx, idx - 1) }))}
                            aria-label={tr("上移", "Move up")}
                            className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary disabled:opacity-30"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === draft.chapterIntents.length - 1}
                            onClick={() => updateDraft((prev) => ({ ...prev, chapterIntents: reorderChapterIntents(prev.chapterIntents, idx, idx + 1) }))}
                            aria-label={tr("下移", "Move down")}
                            className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary disabled:opacity-30"
                          >
                            <ArrowDown size={12} />
                          </button>
                        </div>
                      </div>
                      {/* 自适应多行编辑域，避免单行横向截断 */}
                      <div className="grid">
                        <div aria-hidden="true" className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words text-[13px] leading-5">
                          {`${item.intent || "placeholder"}\n`}
                        </div>
                        <textarea
                          rows={1}
                          value={item.intent}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateDraft((prev) => ({
                              ...prev,
                              chapterIntents: prev.chapterIntents.map((c, i) => (i === idx ? { ...c, intent: val } : c)),
                            }));
                          }}
                          placeholder={tr(`一句话描述第 ${idx + 1} 章的核心事件与钩子…`, `One sentence goal for Chapter ${idx + 1}…`)}
                          className="yz-card-textarea col-start-1 row-start-1 w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[13px] leading-5 text-foreground outline-none placeholder:text-muted-foreground/80"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-4">
              <button type="button" onClick={() => goToStep(2)} className="yz-btn yz-btn-outline h-8 text-xs">
                <ArrowLeft size={12} />
                {tr("上一步", "Back")}
              </button>
              <button
                type="button"
                disabled={creatingBook || savingStep3}
                onClick={() => void handleSaveOutlineAndProceed()}
                data-testid="wizard-next-step4"
                className="yz-btn yz-btn-primary h-8 px-4 text-xs"
              >
                {(creatingBook || savingStep3) && <Loader2 size={12} className="animate-spin" />}
                {draft.createdBookId ? tr("下一步：开写", "Next: Start writing") : tr("生成作品并进入开写", "Create work & open Step 4")}
                <ArrowRight size={13} />
              </button>
            </footer>
          </>
        )}

        {/* STEP 4: 开写 */}
        {draft.step === 4 && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-[4px] border border-[var(--color-complete)]/30 bg-[var(--color-status-success-surface)]/45 p-4">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-[var(--color-complete)]" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-semibold text-foreground">
                  {tr(`《${resolveEffectiveTitle(draft)}》已准备就绪`, `"${resolveEffectiveTitle(draft)}" is ready`)}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {tr("第 1 章意图已预填，确认或微调后点击「写第一章」即可开始撰写。", "Chapter 1 intent is pre-filled. Review or tweak below, then start writing.")}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="wizard-ch1-intent" className="text-xs font-semibold text-foreground">
                {tr("第 1 章写作意图（可微调）", "Chapter 1 Intent (editable)")}
              </label>
              <div className="grid min-h-[84px] rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/30 px-3.5 py-2.5 focus-within:border-[var(--color-border-focus)]">
                <div aria-hidden="true" className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words text-[13px] leading-6">
                  {`${draft.chapterIntents[0]?.intent || "placeholder"}\n`}
                </div>
                <textarea
                  id="wizard-ch1-intent"
                  rows={3}
                  value={draft.chapterIntents[0]?.intent ?? ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateDraft((prev) => ({
                      ...prev,
                      chapterIntents: prev.chapterIntents.map((c, i) => (i === 0 ? { ...c, intent: val } : c)),
                    }));
                  }}
                  placeholder={tr("例如：主角陈默在退潮的旧港发现一本标注明日日期的账本…", "Chapter 1 goal…")}
                  className="yz-card-textarea col-start-1 row-start-1 w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[13px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/80"
                />
              </div>
            </div>

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-4">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => goToStep(3)} className="yz-btn yz-btn-outline h-8 text-xs">
                  <ArrowLeft size={12} />
                  {tr("返回调整大纲", "Back to outline")}
                </button>
                {draft.createdBookId && (
                  <button type="button" onClick={() => nav.toBook(draft.createdBookId!)} className="yz-btn yz-btn-ghost h-8 text-xs">
                    <BookOpen size={12} />
                    {tr("进入创作对话", "Open work chat")}
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={creatingBook}
                onClick={() => void handleStartChapterOne()}
                data-testid="wizard-write-ch1-btn"
                className="yz-btn yz-btn-primary h-9 px-5 text-xs"
              >
                {creatingBook ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {tr("写第一章", "Write Chapter 1")}
              </button>
            </footer>
          </div>
        )}
      </div>
    </div>
  );
}
