import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("DoctorView copy", () => {
  const source = readFileSync(new URL("./DoctorView.tsx", import.meta.url), "utf8");

  it("does not advertise the removed keyless onboarding demo", () => {
    expect(source).not.toContain("免密钥演练");
    expect(source).not.toContain("新手");
    expect(source).toContain("请在“模型配置”中添加模型服务");
  });
});
