import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOCAL_AGENT_SERVICE_ID } from "../components/LocalAgentPanel";

describe("local-agent service routing", () => {
  const detailSource = readFileSync(new URL("./ServiceDetailPage.tsx", import.meta.url), "utf8");
  const listSource = readFileSync(new URL("./ServiceListPage.tsx", import.meta.url), "utf8");

  it("routes ServiceDetailPage local-agent to the dedicated panel, not the API-key form", () => {
    expect(LOCAL_AGENT_SERVICE_ID).toBe("local-agent");
    expect(detailSource).toContain("serviceId === LOCAL_AGENT_SERVICE_ID");
    expect(detailSource).toContain("<LocalAgentPanel");
    expect(detailSource).toContain("hideWhenUnavailable={false}");
    expect(detailSource).toContain("variant=\"detailed\"");
  });

  it("renders LocalAgentPanel on the providers page before the search box", () => {
    const panelIndex = listSource.indexOf("<LocalAgentPanel");
    const searchIndex = listSource.indexOf('placeholder={tr("搜索服务商"');
    expect(panelIndex).toBeGreaterThan(-1);
    expect(searchIndex).toBeGreaterThan(panelIndex);
    const configSourceIndex = listSource.indexOf("<ServiceConfigSourceCard");
    expect(panelIndex).toBeGreaterThan(configSourceIndex);
  });
});
