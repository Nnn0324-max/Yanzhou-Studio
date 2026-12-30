import { describe, expect, it } from "vitest";
import {
  EMPTY_BOOK_SETTINGS_DRAFT,
  describeBatchApproveResult,
  describeBookSettings,
  normalizeBookStatus,
  parsePositiveInteger,
  type BookSettingsDraft,
  type BookSettingsSnapshot,
} from "./book-detail-state";

const BOOK: BookSettingsSnapshot = {
  chapterWordCount: 3000,
  targetChapters: 120,
  status: "active",
};

function draft(patch: Partial<BookSettingsDraft>): BookSettingsDraft {
  return { ...EMPTY_BOOK_SETTINGS_DRAFT, ...patch };
}

describe("parsePositiveInteger", () => {
  it("accepts positive integers with optional surrounding whitespace", () => {
    expect(parsePositiveInteger("3000")).toBe(3000);
    expect(parsePositiveInteger("  42 ")).toBe(42);
  });

  it("rejects empty, zero, negative, decimal and non-numeric input", () => {
    for (const raw of ["", "   ", "0", "-5", "1.5", "abc", "1e3", "0x10"]) {
      expect(parsePositiveInteger(raw)).toBeNull();
    }
  });
});

describe("describeBookSettings", () => {
  it("mirrors persisted values and is not saveable when untouched", () => {
    const view = describeBookSettings(BOOK, EMPTY_BOOK_SETTINGS_DRAFT);
    expect(view.wordCountValue).toBe("3000");
    expect(view.targetChaptersValue).toBe("120");
    expect(view.statusValue).toBe("active");
    expect(view.dirty).toBe(false);
    expect(view.canSave).toBe(false);
    expect(view.body).toEqual({});
  });

  it("follows updated server data while the draft is clean", () => {
    const updated = { ...BOOK, chapterWordCount: 4200, targetChapters: 200, status: "paused" };
    const view = describeBookSettings(updated, EMPTY_BOOK_SETTINGS_DRAFT);
    expect(view.wordCountValue).toBe("4200");
    expect(view.targetChaptersValue).toBe("200");
    expect(view.statusValue).toBe("paused");
  });

  it("sends only the fields the user actually changed", () => {
    const view = describeBookSettings(BOOK, draft({ wordCount: "3500" }));
    expect(view.dirty).toBe(true);
    expect(view.canSave).toBe(true);
    expect(view.body).toEqual({ chapterWordCount: 3500 });
  });

  it("does not send a numeric field once it matches the persisted value again", () => {
    const view = describeBookSettings(BOOK, draft({ wordCount: "3000" }));
    expect(view.dirty).toBe(false);
    expect(view.canSave).toBe(false);
    expect(view.body).toEqual({});
  });

  it("treats a cleared field as empty instead of 0 and blocks saving", () => {
    const view = describeBookSettings(BOOK, draft({ targetChapters: "" }));
    expect(view.targetChaptersValue).toBe("");
    expect(view.targetChaptersInvalid).toBe(true);
    expect(view.canSave).toBe(false);
    expect(view.body).toEqual({});
  });

  it("rejects zero, negative and fractional values with an invalid flag", () => {
    for (const raw of ["0", "-10", "2.5"]) {
      const view = describeBookSettings(BOOK, draft({ wordCount: raw }));
      expect(view.wordCountInvalid).toBe(true);
      expect(view.canSave).toBe(false);
    }
  });

  it("allows saving a status-only change on a legacy book without targetChapters", () => {
    const legacy: BookSettingsSnapshot = { chapterWordCount: 2500, status: "active" };
    const view = describeBookSettings(legacy, draft({ status: "paused" }));
    expect(view.targetChaptersValue).toBe("0");
    expect(view.targetChaptersInvalid).toBe(false);
    expect(view.canSave).toBe(true);
    expect(view.body).toEqual({ status: "paused" });
  });

  it("drops stale overrides after save by resetting the draft to the updated data", () => {
    const saved = describeBookSettings(BOOK, draft({ wordCount: "3600", status: "paused" }));
    expect(saved.body).toEqual({ chapterWordCount: 3600, status: "paused" });
    const updated = { ...BOOK, chapterWordCount: 3600, status: "paused" };
    const afterReset = describeBookSettings(updated, EMPTY_BOOK_SETTINGS_DRAFT);
    expect(afterReset.wordCountValue).toBe("3600");
    expect(afterReset.statusValue).toBe("paused");
    expect(afterReset.dirty).toBe(false);
  });
});

describe("normalizeBookStatus", () => {
  it("falls back to active for unknown values", () => {
    expect(normalizeBookStatus("paused")).toBe("paused");
    expect(normalizeBookStatus("weird")).toBe("active");
  });
});

describe("describeBatchApproveResult", () => {
  it("reports complete success with the approved count", () => {
    expect(describeBatchApproveResult({ ok: true, approved: [1, 2, 3], failed: [] })).toEqual({
      kind: "success",
      title: "已通过 3 章",
    });
  });

  it("lists every failed chapter with its reason on partial failure", () => {
    const feedback = describeBatchApproveResult({
      ok: false,
      approved: [1],
      failed: [
        { number: 2, error: "Chapter 2 not found" },
        { number: 3, error: "" },
      ],
    });
    expect(feedback.kind).toBe("error");
    expect(feedback.title).toBe("已通过 1 章，2 章失败");
    expect(feedback.detail).toContain("第 2 章：Chapter 2 not found");
    expect(feedback.detail).toContain("第 3 章：未知原因");
  });
});
