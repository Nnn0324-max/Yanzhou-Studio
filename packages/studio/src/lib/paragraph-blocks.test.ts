import { describe, expect, it } from "vitest";
import {
  UserEditHistory,
  applyParagraphSuggestion,
  confirmAllBlocksAsSaved,
  countBlocksMetrics,
  extractChapterProseFromPreview,
  findEarlierEditedParagraphIndex,
  finalizeStreamingBlocks,
  insertParagraphAfter,
  mergeStreamIntoBlocks,
  parseChapterToBlocks,
  serializeBlocksToMarkdown,
  updateParagraphByUser,
} from "./paragraph-blocks";

describe("paragraph-blocks (Stage 1 core invariants)", () => {
  it("parses heading and paragraphs with stable IDs", () => {
    const doc = parseChapterToBlocks("# 第1章 雾港\n\n第一段正文。\n\n第二段正文。");
    expect(doc.title).toBe("第1章 雾港");
    expect(doc.paragraphs).toHaveLength(2);
    expect(doc.paragraphs[0]!.text).toBe("第一段正文。");
    expect(doc.paragraphs[1]!.text).toBe("第二段正文。");
    expect(doc.paragraphs[0]!.id).not.toBe(doc.paragraphs[1]!.id);
  });

  it("streams completed paragraphs as editable while keeping only the tail read-only", () => {
    const step1 = mergeStreamIntoBlocks([], "# 第1章 夜潮\n\n海风卷着盐味灌进巷口。\n\n陈默正数着账本");
    expect(step1.extractedTitle).toBe("第1章 夜潮");
    expect(step1.blocks).toHaveLength(2);
    expect(step1.blocks[0]!.streaming).toBe(false);
    expect(step1.blocks[1]!.streaming).toBe(true);
    expect(step1.blocks[0]!.source).toBe("ai-unconfirmed");

    // 保留已完成段的稳定 ID 和对象引用
    const p0Ref = step1.blocks[0]!;
    const step2 = mergeStreamIntoBlocks(step1.blocks, "# 第1章 夜潮\n\n海风卷着盐味灌进巷口。\n\n陈默正数着账本，门铃突然响了。");
    expect(step2.blocks[0]).toBe(p0Ref);
    expect(step2.blocks[1]!.id).toBe(step1.blocks[1]!.id);
    expect(step2.blocks[1]!.text).toContain("门铃突然响了");
  });

  it("NEVER overwrites a paragraph edited by the user during live streaming", () => {
    const step1 = mergeStreamIntoBlocks([], "第一段原稿。\n\n第二段正在写");
    const edited = updateParagraphByUser(step1.blocks, step1.blocks[0]!.id, "第一段被作者亲手改写！");
    expect(edited[0]!.editedByUser).toBe(true);
    expect(edited[0]!.source).toBe("user-edited");

    // 即使后端流式快照还带着旧的第一段文本，也绝不覆盖用户改过的第一段
    const step2 = mergeStreamIntoBlocks(edited, "第一段原稿。\n\n第二段正在写完。\n\n第三段新来");
    expect(step2.blocks[0]!.text).toBe("第一段被作者亲手改写！");
    expect(step2.blocks[0]!.editedByUser).toBe(true);
    expect(step2.blocks).toHaveLength(3);
    expect(step2.blocks[2]!.streaming).toBe(true);

    // 检测到用户修改了前文且后方有未确认 AI 段落 → 可提示“按修改重写后文”
    expect(findEarlierEditedParagraphIndex(step2.blocks)).toBe(0);
  });

  it("preserves all generated paragraphs on stop/finalize", () => {
    const streaming = mergeStreamIntoBlocks([], "第一段。\n\n第二段半截");
    const stopped = finalizeStreamingBlocks(streaming.blocks);
    expect(stopped).toHaveLength(2);
    expect(stopped.every((b) => !b.streaming)).toBe(true);
    expect(stopped[1]!.text).toBe("第二段半截");
  });

  it("UserEditHistory undoes ONLY user edits and ignores AI streaming appends", () => {
    const history = new UserEditHistory();
    const s1 = mergeStreamIntoBlocks([], "AI 第一段。\n\nAI 第二段");
    const p0Id = s1.blocks[0]!.id;

    // 用户编辑第一段
    const before = s1.blocks[0]!.text;
    const after = "作者改过的第一段。";
    history.record(p0Id, before, after);
    let blocks = updateParagraphByUser(s1.blocks, p0Id, after);

    // AI 继续流式追加第三段（不进入 UserEditHistory）
    blocks = mergeStreamIntoBlocks(blocks, "AI 第一段。\n\nAI 第二段完毕。\n\nAI 第三段追加").blocks;
    expect(blocks).toHaveLength(3);

    // Ctrl+Z 只撤销用户的编辑，AI 第三段原封不动
    const undone = history.undo(blocks);
    expect(undone.paragraphId).toBe(p0Id);
    expect(undone.blocks[0]!.text).toBe("AI 第一段。");
    expect(undone.blocks).toHaveLength(3);
    expect(undone.blocks[2]!.text).toBe("AI 第三段追加");
  });

  it("protects user-edited paragraphs against automatic suggestions unless explicitly allowed", () => {
    const doc = parseChapterToBlocks("原段一。\n\n原段二。");
    const edited = updateParagraphByUser(doc.paragraphs, doc.paragraphs[0]!.id, "用户亲改段一。");
    const suggestion = {
      id: "s1",
      paragraphId: edited[0]!.id,
      paragraphIndex: 0,
      severity: "warning" as const,
      category: "文笔",
      reason: "节奏可更紧凑",
      originalText: "原段一。",
      suggestedText: "AI 建议段一。",
      status: "pending" as const,
    };

    const blocked = applyParagraphSuggestion(edited, suggestion, false);
    expect(blocked[0]!.text).toBe("用户亲改段一。");

    const forced = applyParagraphSuggestion(edited, suggestion, true);
    expect(forced[0]!.text).toBe("AI 建议段一。");
  });

  it("handles 20,000-character chapters smoothly in under 50ms per streaming merge", () => {
    const para = "夜雨打在旧港码头的铁皮顶棚上，发出连绵不绝的闷响，陈默合上账本，指节微凉，盯着窗外那盏忽明忽暗的航标灯。".repeat(3);
    const full20k = Array.from({ length: 140 }, (_, i) => `第${i + 1}段：${para}`).join("\n\n");
    expect(full20k.length).toBeGreaterThan(20_000);

    const initial = mergeStreamIntoBlocks([], full20k);
    expect(initial.blocks.length).toBe(140);

    const t0 = performance.now();
    const updated = mergeStreamIntoBlocks(initial.blocks, `${full20k}新增一截流式文字`);
    const elapsed = performance.now() - t0;

    expect(updated.changed).toBe(true);
    // 前 139 段引用完全复用，零重渲染
    expect(updated.blocks[0]).toBe(initial.blocks[0]);
    expect(updated.blocks[138]).toBe(initial.blocks[138]);
    expect(elapsed).toBeLessThan(50);

    const metrics = countBlocksMetrics(updated.blocks);
    expect(metrics.totalChars).toBeGreaterThan(20_000);
    const serialized = serializeBlocksToMarkdown("测试章", confirmAllBlocksAsSaved(updated.blocks));
    expect(serialized.startsWith("# 测试章\n\n")).toBe(true);
  });

  it("supports inserting a user paragraph after a specific block", () => {
    const doc = parseChapterToBlocks("段一。\n\n段二。");
    const { blocks, newParagraphId } = insertParagraphAfter(doc.paragraphs, doc.paragraphs[0]!.id, "插入段");
    expect(blocks).toHaveLength(3);
    expect(blocks[1]!.id).toBe(newParagraphId);
    expect(blocks[1]!.editedByUser).toBe(true);
  });

  it("filters out planner memo previews and extracts only real chapter prose", () => {
    const memoOnly = "# 第 1 章 memo\n\n## 本章目标\n- 雨夜捡账本\n\n## 输出要求\n- 约 1000 字";
    const r1 = extractChapterProseFromPreview(memoOnly);
    expect(r1.isPlannerPhase).toBe(true);
    expect(r1.prose).toBe("");

    const memoPlusProse = `${memoOnly}\n\n陈默把湿透的账本夹在腋下，踩着积水朝三号栈桥走。\n\n雨点砸在蓝皮封面上。`;
    const r2 = extractChapterProseFromPreview(memoPlusProse);
    expect(r2.isPlannerPhase).toBe(false);
    expect(r2.prose.startsWith("陈默把湿透的账本")).toBe(true);
    expect(r2.prose).not.toContain("## 本章目标");

    const plainProse = "# 第一章 退潮账本\n\n雨夜退潮时，码头响起一声闷雷。";
    const r3 = extractChapterProseFromPreview(plainProse);
    expect(r3.isPlannerPhase).toBe(false);
    expect(r3.prose).toBe(plainProse);
  });
});
