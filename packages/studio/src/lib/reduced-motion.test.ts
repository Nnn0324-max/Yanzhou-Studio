import { describe, expect, it } from "vitest";
import { parseMotionPreference, resolveReducedMotion } from "./reduced-motion";

describe("reduced motion preference", () => {
  it("parses stored flags safely", () => {
    expect(parseMotionPreference("1")).toBe("reduced");
    expect(parseMotionPreference("reduced")).toBe("reduced");
    expect(parseMotionPreference("0")).toBe("system");
    expect(parseMotionPreference(null)).toBe("system");
    expect(parseMotionPreference("garbage")).toBe("system");
  });

  it("combines explicit preference with OS media setting without disabling OS reduction", () => {
    expect(resolveReducedMotion("system", true)).toBe(true);
    expect(resolveReducedMotion("system", false)).toBe(false);
    expect(resolveReducedMotion("reduced", false)).toBe(true);
    expect(resolveReducedMotion("reduced", true)).toBe(true);
  });
});
