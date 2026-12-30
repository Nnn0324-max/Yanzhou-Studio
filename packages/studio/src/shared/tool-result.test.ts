import { describe, expect, it } from "vitest";
import { isLikelyFailedToolResult, summarizeToolResult } from "./tool-result";

describe("summarizeToolResult", () => {
  it("reads Pi text content blocks", () => {
    expect(summarizeToolResult({ content: [{ type: "text", text: "This operation was aborted" }] }))
      .toBe("This operation was aborted");
  });

  it("falls back to JSON for structured results", () => {
    expect(summarizeToolResult({ status: "cancelled", resumeCursor: "2" }))
      .toBe('{"status":"cancelled","resumeCursor":"2"}');
  });

  it("respects the caller's display limit", () => {
    expect(summarizeToolResult("abcdef", 3)).toBe("abc");
  });
});

describe("isLikelyFailedToolResult", () => {
  it("does not treat a successful confirmation card containing 失败 as a tool failure", () => {
    expect(isLikelyFailedToolResult({
      status: "completed",
      tool: "propose_action",
      result: "确认创建《潮汐邮局》\n主角第一次调查失败，但她在退潮前找到了新的线索。\n\nInstruction: 创建都市悬疑小说",
      details: { kind: "proposed_action", action: "create_book" },
    })).toBe(false);
  });

  it("still detects explicit tool errors without scanning creative prose", () => {
    expect(isLikelyFailedToolResult({
      status: "error",
      tool: "sub_agent",
      error: "architect upstream failed",
    })).toBe(true);
    expect(isLikelyFailedToolResult({
      status: "completed",
      tool: "write_truth_file",
      result: "write_truth_file failed: EACCES",
    })).toBe(true);
  });
});
