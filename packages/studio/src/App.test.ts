import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveActiveBookId, deriveStartupGate, isBookCreateChatRoute } from "./App";

describe("deriveActiveBookId", () => {
  it("returns the current book across book-centered routes", () => {
    expect(deriveActiveBookId({ page: "book", bookId: "alpha" })).toBe("alpha");
    expect(deriveActiveBookId({ page: "chapter", bookId: "beta", chapterNumber: 3 })).toBe("beta");
    expect(deriveActiveBookId({ page: "truth", bookId: "gamma" })).toBe("gamma");
    expect(deriveActiveBookId({ page: "analytics", bookId: "delta" })).toBe("delta");
    expect(deriveActiveBookId({ page: "book-settings", bookId: "epsilon" })).toBe("epsilon");
  });

  it("returns undefined for non-book routes", () => {
    expect(deriveActiveBookId({ page: "dashboard" })).toBeUndefined();
    expect(deriveActiveBookId({ page: "services" })).toBeUndefined();
    expect(deriveActiveBookId({ page: "style" })).toBeUndefined();
  });
});

describe("isBookCreateChatRoute", () => {
  it("routes new-book creation through chat instead of the standalone form page", () => {
    expect(isBookCreateChatRoute({ page: "book-create" })).toBe(true);
    expect(isBookCreateChatRoute({ page: "book", bookId: "alpha" })).toBe(false);
  });
});

describe("deriveStartupGate", () => {
  it("shows startup errors instead of spinning forever before the project is ready", () => {
    expect(deriveStartupGate({ ready: false, projectError: null })).toBe("loading");
    expect(deriveStartupGate({ ready: false, projectError: "bad inkos.json" })).toBe("error");
    expect(deriveStartupGate({ ready: true, projectError: "later refetch failed" })).toBe("ready");
  });
});

describe("1.2.0 workbench shell", () => {
  const appSource = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

  it("removes the onboarding entry and page so desktop starts on the workbench", () => {
    expect(appSource).not.toContain("DesktopWelcome");
    expect(appSource).not.toContain("showGuided");
    expect(appSource).not.toContain("新手创作");
    expect(existsSync(new URL("./pages/DesktopWelcome.tsx", import.meta.url))).toBe(false);
  });

  it("keeps the hash router and language selector after removing onboarding", () => {
    expect(appSource).toContain("useHashRoute");
    expect(appSource).toContain("LanguageSelector");
    expect(appSource).toContain('case "dashboard"');
  });

  it("brands the shell as 砚舟小说工作台 and exposes the feedback entry", () => {
    const railSource = readFileSync(new URL("./components/FloatingNavRail.tsx", import.meta.url), "utf8");
    expect(appSource).toContain("砚舟小说工作台");
    expect(appSource).not.toContain("InkOS Studio");
    expect(railSource).toContain("FEEDBACK_MAILTO");
  });
});
