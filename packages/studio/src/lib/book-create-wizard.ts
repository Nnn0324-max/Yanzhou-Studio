/**
 * Stage 3: 四步新建作品向导纯状态与持久化逻辑。
 * 支持：立意 → 设定（逐项编辑/单独重写/锁定）→ 大纲（卷纲 + 前 3 章意图拖动排序）→ 开写。
 */

export type WizardStep = 1 | 2 | 3 | 4;

export type SettingCardKey = "protagonist" | "supporting" | "worldRules" | "coreConflict";

export interface SettingItemState {
  readonly key: SettingCardKey;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly placeholderZh: string;
  readonly value: string;
  readonly locked: boolean;
  readonly visible: boolean;
}

export interface ChapterIntentItem {
  readonly id: string;
  readonly title: string;
  readonly intent: string;
}

export interface BookWizardDraft {
  readonly version: 1;
  readonly step: WizardStep;
  readonly brief: string;
  readonly title: string;
  readonly titleSuggestions: ReadonlyArray<string>;
  readonly genreTags: ReadonlyArray<string>;
  readonly customGenre: string;
  readonly platform: string;
  readonly targetChapters: string;
  readonly chapterWordCount: string;
  readonly fanficEnabled: boolean;
  readonly fanficCanonText: string;
  readonly settings: Readonly<Record<SettingCardKey, { readonly value: string; readonly locked: boolean; readonly visible: boolean }>>;
  readonly volumeOutline: string;
  readonly chapterIntents: ReadonlyArray<ChapterIntentItem>;
  readonly createdBookId: string | null;
  readonly failedStep: WizardStep | null;
  readonly lastError: string | null;
  readonly updatedAt: number;
}

export const PRESET_GENRE_TAGS: ReadonlyArray<string> = [
  "都市悬疑",
  "东方玄幻",
  "近未来科幻",
  "历史权谋",
  "古风言情",
  "日常治愈",
  "仙侠修真",
  "轻小说",
  "无限流",
];

export const SETTING_CARD_META: ReadonlyArray<{
  readonly key: SettingCardKey;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly placeholderZh: string;
}> = [
  {
    key: "protagonist",
    labelZh: "主角设定",
    labelEn: "Protagonist",
    placeholderZh: "姓名、身份、性格底色、核心执念与软肋…",
  },
  {
    key: "supporting",
    labelZh: "关键配角",
    labelEn: "Supporting Cast",
    placeholderZh: "2-3 位核心盟友或对手，写清他们与主角的利益/情感牵扯…",
  },
  {
    key: "worldRules",
    labelZh: "世界规则",
    labelEn: "World Rules",
    placeholderZh: "时代背景、核心运行法则、不可违背的硬约束与代价…",
  },
  {
    key: "coreConflict",
    labelZh: "核心冲突",
    labelEn: "Core Conflict",
    placeholderZh: "贯穿全书的主矛盾、第一卷引爆点以及主角不得不行动的理由…",
  },
];

const WIZARD_STORAGE_KEY = "yanzhou:book-wizard-draft.v1";

export function createDefaultWizardDraft(language: "zh" | "en" = "zh"): BookWizardDraft {
  return {
    version: 1,
    step: 1,
    brief: "",
    title: "",
    titleSuggestions: [],
    genreTags: [],
    customGenre: "",
    platform: language === "en" ? "royal-road" : "tomato",
    targetChapters: "200",
    chapterWordCount: language === "en" ? "2000" : "3000",
    fanficEnabled: false,
    fanficCanonText: "",
    settings: {
      protagonist: { value: "", locked: false, visible: true },
      supporting: { value: "", locked: false, visible: true },
      worldRules: { value: "", locked: false, visible: true },
      coreConflict: { value: "", locked: false, visible: true },
    },
    volumeOutline: "",
    chapterIntents: [
      { id: "ch-1", title: "第一章", intent: "" },
      { id: "ch-2", title: "第二章", intent: "" },
      { id: "ch-3", title: "第三章", intent: "" },
    ],
    createdBookId: null,
    failedStep: null,
    lastError: null,
    updatedAt: Date.now(),
  };
}

export function loadWizardDraft(language: "zh" | "en" = "zh"): BookWizardDraft {
  try {
    if (typeof window === "undefined") return createDefaultWizardDraft(language);
    const raw = window.localStorage.getItem(WIZARD_STORAGE_KEY);
    if (!raw) return createDefaultWizardDraft(language);
    const parsed = JSON.parse(raw) as Partial<BookWizardDraft>;
    if (parsed.version !== 1) return createDefaultWizardDraft(language);
    const base = createDefaultWizardDraft(language);
    return {
      ...base,
      ...parsed,
      settings: {
        protagonist: { ...base.settings.protagonist, ...(parsed.settings?.protagonist ?? {}) },
        supporting: { ...base.settings.supporting, ...(parsed.settings?.supporting ?? {}) },
        worldRules: { ...base.settings.worldRules, ...(parsed.settings?.worldRules ?? {}) },
        coreConflict: { ...base.settings.coreConflict, ...(parsed.settings?.coreConflict ?? {}) },
      },
      chapterIntents:
        Array.isArray(parsed.chapterIntents) && parsed.chapterIntents.length > 0
          ? parsed.chapterIntents
          : base.chapterIntents,
    };
  } catch {
    return createDefaultWizardDraft(language);
  }
}

export function saveWizardDraft(draft: BookWizardDraft): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(WIZARD_STORAGE_KEY, JSON.stringify({ ...draft, updatedAt: Date.now() }));
  } catch {
    // ignore storage errors
  }
}

export function clearWizardDraft(): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.removeItem(WIZARD_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function resolveEffectiveGenre(draft: BookWizardDraft): string {
  const tags = draft.genreTags.map((t) => t.trim()).filter(Boolean);
  const custom = draft.customGenre.trim();
  const combined = custom && !tags.includes(custom) ? [...tags, custom] : tags;
  return combined.join(" / ") || "原创小说";
}

export function resolveEffectiveTitle(draft: BookWizardDraft): string {
  if (draft.title.trim()) return draft.title.trim();
  if (draft.titleSuggestions[0]?.trim()) return draft.titleSuggestions[0].trim();
  // 从故事简介提炼一个干净简短的临时作品名
  const cleanBrief = draft.brief
    .replace(/[《》「」"'，。！？、：\n\r]/g, " ")
    .trim()
    .split(/\s+/)[0] ?? "";
  if (cleanBrief.length >= 2) {
    return cleanBrief.slice(0, 10);
  }
  return `未命名作品-${new Date().toISOString().slice(5, 10)}`;
}

/**
 * 步骤 1 校验：只有“故事简介”必填；若置灰则返回清晰缺少项文案。
 */
export function getStep1MissingReason(draft: BookWizardDraft): string | null {
  if (!draft.brief.trim()) {
    return "还缺：故事简介";
  }
  const chapters = Number.parseInt(draft.targetChapters, 10);
  if (!Number.isFinite(chapters) || chapters < 1) {
    return "写作规格中目标章数需 ≥ 1";
  }
  const words = Number.parseInt(draft.chapterWordCount, 10);
  if (!Number.isFinite(words) || words < 1000) {
    return "写作规格中每章字数需 ≥ 1000";
  }
  return null;
}

/**
 * 合并 AI 生成的设定项，严格尊重锁定状态（locked === true 的项绝不覆盖）。
 */
export function mergeGeneratedSettings(
  current: BookWizardDraft["settings"],
  generated: Partial<Record<SettingCardKey, string>>,
): BookWizardDraft["settings"] {
  const next = { ...current };
  for (const key of ["protagonist", "supporting", "worldRules", "coreConflict"] as const) {
    const incoming = generated[key]?.trim();
    if (!incoming) continue;
    if (next[key].locked) continue; // 硬规则：锁定项不会被重写
    next[key] = {
      ...next[key],
      value: incoming,
      visible: true,
    };
  }
  return next;
}

/**
 * 拖动排序前 3 章本章意图。
 */
export function reorderChapterIntents(
  list: ReadonlyArray<ChapterIntentItem>,
  fromIndex: number,
  toIndex: number,
): ReadonlyArray<ChapterIntentItem> {
  if (
    fromIndex === toIndex
    || fromIndex < 0
    || toIndex < 0
    || fromIndex >= list.length
    || toIndex >= list.length
  ) {
    return list;
  }
  const copy = [...list];
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved!);
  return copy.map((item, idx) => ({
    ...item,
    title: `第${idx + 1}章`,
  }));
}

/**
 * 构造发送给后端 /books/create 的完整聚合简介（把用户编辑和锁定的设定融入 blurb）。
 */
export function composeEnrichedBlurb(draft: BookWizardDraft): string {
  const parts: string[] = [draft.brief.trim()];
  if (draft.settings.protagonist.value.trim()) {
    parts.push(`【主角】${draft.settings.protagonist.value.trim()}`);
  }
  if (draft.settings.supporting.value.trim()) {
    parts.push(`【配角】${draft.settings.supporting.value.trim()}`);
  }
  if (draft.settings.worldRules.value.trim()) {
    parts.push(`【世界规则】${draft.settings.worldRules.value.trim()}`);
  }
  if (draft.settings.coreConflict.value.trim()) {
    parts.push(`【核心冲突】${draft.settings.coreConflict.value.trim()}`);
  }
  if (draft.volumeOutline.trim()) {
    parts.push(`【卷纲方向】${draft.volumeOutline.trim()}`);
  }
  if (draft.fanficEnabled && draft.fanficCanonText.trim()) {
    parts.push(`【原作设定参考】\n${draft.fanficCanonText.trim().slice(0, 3000)}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

/**
 * 从纯文本响应中提取 3 个书名建议（容错解析编号、书名号、换行）。
 */
export function parseSuggestedTitles(raw: string, fallbackBrief: string): string[] {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*[\d一二三]+[.)、:：\s-]+/, "")
        .replace(/^[-*•]\s*/, "")
        .replace(/[《》「」"'`]/g, "")
        .trim(),
    )
    .filter((line) => line.length >= 2 && line.length <= 24);

  const unique: string[] = [];
  for (const t of lines) {
    if (!unique.includes(t)) unique.push(t);
    if (unique.length >= 3) break;
  }

  if (unique.length < 3) {
    const seed = fallbackBrief.replace(/[，。！？、\s]/g, "").slice(0, 4) || "夜潮";
    const fallbacks = [`${seed}纪事`, `${seed}无声`, `渡口与${seed}`];
    for (const fb of fallbacks) {
      if (!unique.includes(fb)) unique.push(fb);
      if (unique.length >= 3) break;
    }
  }
  return unique.slice(0, 3);
}
