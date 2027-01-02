import { describe, expect, it } from "vitest";
import {
  composeEnrichedBlurb,
  createDefaultWizardDraft,
  getStep1MissingReason,
  mergeGeneratedSettings,
  parseSuggestedTitles,
  reorderChapterIntents,
  resolveEffectiveGenre,
  resolveEffectiveTitle,
} from "./book-create-wizard";

describe("book-create-wizard (Stage 3)", () => {
  it("requires only story brief in Step 1 and explains what is missing", () => {
    const draft = createDefaultWizardDraft("zh");
    expect(getStep1MissingReason(draft)).toBe("还缺：故事简介");

    const ready = { ...draft, brief: "雨夜海港邮差收到来自明天的信。" };
    expect(getStep1MissingReason(ready)).toBeNull();
    expect(resolveEffectiveTitle(ready).length).toBeGreaterThan(0);
  });

  it("never overwrites locked setting items during regeneration", () => {
    const draft = createDefaultWizardDraft("zh");
    const lockedState = {
      ...draft.settings,
      protagonist: { value: "陈默，沉默的旧港账房", locked: true, visible: true },
      worldRules: { value: "旧规则", locked: false, visible: true },
    };

    const merged = mergeGeneratedSettings(lockedState, {
      protagonist: "AI 试图覆盖的新主角",
      worldRules: "AI 生成的新世界规则",
      coreConflict: "AI 生成的核心冲突",
    });

    expect(merged.protagonist.value).toBe("陈默，沉默的旧港账房");
    expect(merged.protagonist.locked).toBe(true);
    expect(merged.worldRules.value).toBe("AI 生成的新世界规则");
    expect(merged.coreConflict.value).toBe("AI 生成的核心冲突");
  });

  it("reorders the first 3 chapter intents cleanly via drag/drop", () => {
    const draft = createDefaultWizardDraft("zh");
    const filled = draft.chapterIntents.map((item, idx) => ({
      ...item,
      intent: `意图-${idx + 1}`,
    }));
    const reordered = reorderChapterIntents(filled, 2, 0);
    expect(reordered[0]!.intent).toBe("意图-3");
    expect(reordered[0]!.title).toBe("第1章");
    expect(reordered[1]!.intent).toBe("意图-1");
    expect(reordered[1]!.title).toBe("第2章");
    expect(reordered[2]!.intent).toBe("意图-2");
    expect(reordered[2]!.title).toBe("第3章");
  });

  it("combines genre tags + custom genre and parses 3 title suggestions", () => {
    const draft = {
      ...createDefaultWizardDraft("zh"),
      genreTags: ["都市悬疑", "近未来科幻"],
      customGenre: "港风商战",
      brief: "海港账房追查旧账",
    };
    expect(resolveEffectiveGenre(draft)).toBe("都市悬疑 / 近未来科幻 / 港风商战");

    const titles = parseSuggestedTitles("1. 《夜港账本》\n2. 《退潮之信》\n3. 《雾灯下的交易》", draft.brief);
    expect(titles).toEqual(["夜港账本", "退潮之信", "雾灯下的交易"]);

    const blurb = composeEnrichedBlurb(draft);
    expect(blurb).toContain("海港账房追查旧账");
  });
});
