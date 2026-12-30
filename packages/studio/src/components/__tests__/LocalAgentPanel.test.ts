import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LocalAgentPanelView,
  LocalAgentUnavailableNotice,
  buildCustomProgramPayload,
  buildLocalAgentEnablePayload,
  resolveKernelMode,
  type LocalAgentInfo,
  type LocalAgentKernel,
  type LocalAgentPanelViewProps,
} from "../LocalAgentPanel";

const dsh: LocalAgentKernel = {
  id: "dsh",
  label: "DeepSeek Harness（DSH）",
  available: true,
  command: "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
  modes: ["acp", "cli"],
  recommendedMode: "acp",
  supportsModel: true,
  models: ["deepseek-account/deepseek-flash", "deepseek-account/deepseek-v4-pro"],
  note: "复用 DSH 桌面端已登录的 DeepSeek 账号。",
  recommended: true,
};

const codex: LocalAgentKernel = {
  id: "codex",
  label: "Codex",
  available: true,
  command: "C:\\Users\\demo\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
  modes: ["cli"],
  recommendedMode: "cli",
  note: "复用 Codex 已登录账号。",
};

const claude: LocalAgentKernel = {
  id: "claude",
  label: "Claude Code",
  available: false,
  modes: ["cli"],
  recommendedMode: "cli",
  note: "未检测到 Claude Code CLI（claude.exe）。",
};

const custom: LocalAgentKernel = {
  id: "custom",
  label: "自定义程序",
  available: true,
  modes: ["cli", "acp"],
  recommendedMode: "cli",
  supportsModel: false,
  note: "自行选择任意支持命令行或 ACP 的本机程序。",
};

const activeInfo: LocalAgentInfo = {
  service: "local-agent",
  label: "本机 Agent 内核",
  active: true,
  status: {
    configured: true,
    mode: "acp",
    preset: "dsh",
    label: "DeepSeek Harness（DSH）",
    command: "C:\\Program Files\\DeepSeek Harness\\DeepSeek Harness.exe",
    model: "",
    available: true,
  },
  kernels: [dsh, codex, claude, custom],
};

function renderView(overrides: Partial<LocalAgentPanelViewProps> = {}): string {
  const props: LocalAgentPanelViewProps = {
    info: activeInfo,
    busy: null,
    message: null,
    customMode: "cli",
    selectedModels: {},
    onRefresh: () => undefined,
    onActivate: () => undefined,
    onTest: () => undefined,
    onChooseCustom: () => undefined,
    onEnableKernel: () => undefined,
    onCustomModeChange: () => undefined,
    onModelChange: () => undefined,
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(LocalAgentPanelView, props));
}

describe("resolveKernelMode", () => {
  it("prefers a supported recommendedMode", () => {
    expect(resolveKernelMode({ modes: ["acp", "cli"], recommendedMode: "acp" })).toBe("acp");
    expect(resolveKernelMode({ modes: ["cli"], recommendedMode: "cli" })).toBe("cli");
  });

  it("falls back to cli, then acp, then cli when nothing is declared", () => {
    expect(resolveKernelMode({ modes: ["cli", "acp"] })).toBe("cli");
    expect(resolveKernelMode({ modes: ["acp"] })).toBe("acp");
    expect(resolveKernelMode({})).toBe("cli");
    expect(resolveKernelMode({ modes: ["cli"], recommendedMode: "acp" })).toBe("cli");
  });
});

describe("local-agent request payloads", () => {
  it("enables a kernel with its recommended mode and activates it by default", () => {
    expect(buildLocalAgentEnablePayload(dsh)).toEqual({
      preset: "dsh",
      mode: "acp",
      activate: true,
    });
    expect(buildLocalAgentEnablePayload(codex)).toEqual({
      preset: "codex",
      mode: "cli",
      activate: true,
    });
  });

  it("includes an explicitly selected model and drops an empty one", () => {
    expect(buildLocalAgentEnablePayload(codex, " gpt-5-codex ")).toEqual({
      preset: "codex",
      mode: "cli",
      activate: true,
      model: "gpt-5-codex",
    });
    expect(buildLocalAgentEnablePayload(codex, "   ")).not.toHaveProperty("model");
  });

  it("asks the desktop app to pick a custom program without a command path", () => {
    expect(buildCustomProgramPayload("cli")).toEqual({
      preset: "custom",
      mode: "cli",
      args: [],
      activate: true,
    });
    expect(buildCustomProgramPayload("acp")).toEqual({
      preset: "custom",
      mode: "acp",
      args: [],
      activate: true,
    });
  });
});

describe("LocalAgentPanelView", () => {
  it("shows the active default model, feedback actions, kernels and privacy notes", () => {
    const html = renderView();
    expect(html).toContain('data-testid="local-agent-panel"');
    expect(html).toContain("当前默认模型：本机 Agent 内核（无需 API Key）");
    expect(html).toContain("无需 API Key");
    expect(html).toContain("测试连接");
    expect(html).toContain("选择本机程序...");
    expect(html).toContain("DeepSeek Harness（DSH）");
    expect(html).not.toContain("data-testid=\"local-agent-activate\"");
    expect(html).toContain("凭据保留在本机");
    expect(html).toContain("费用与额度");
    expect(html).toContain("模型提供方");
  });

  it("renders an enable button per available kernel and shows the current one as enabled", () => {
    const html = renderView();
    expect(html).toContain('data-testid="local-agent-enable-dsh"');
    expect(html).toContain('data-testid="local-agent-enable-codex"');
    expect(html).not.toContain('data-testid="local-agent-enable-claude"');
    expect(html).not.toContain('data-testid="local-agent-enable-custom"');
    expect(html).toContain('data-testid="local-agent-model-dsh"');
    expect(html).toContain("deepseek-account/deepseek-flash");
    expect(html).toContain("已启用");
    expect(html).toContain(">启用</button>");
    expect(html).toContain("未检测到");
  });

  it("offers to activate the kernel when it is configured but not the current default", () => {
    const html = renderView({
      info: {
        ...activeInfo,
        active: false,
        status: { configured: true, preset: "codex", label: "Codex", mode: "cli", available: true },
      },
    });
    expect(html).toContain("当前默认模型：未使用本机 Agent 内核");
    expect(html).toContain('data-testid="local-agent-activate"');
    expect(html).toContain("设为默认模型");
    expect(html).not.toContain('data-testid="local-agent-active-badge"');
  });

  it("disables testing and activation until a kernel is configured", () => {
    const html = renderView({
      info: {
        ...activeInfo,
        active: false,
        status: { configured: false, available: false },
      },
    });
    expect(html).toContain("未配置");
    expect(html).toMatch(/data-testid="local-agent-test"[^>]*disabled/);
    expect(html).toMatch(/data-testid="local-agent-activate"[^>]*disabled/);
  });

  it("renders action results and errors in the message area", () => {
    const okHtml = renderView({ message: { kind: "ok", text: "连接成功：OK" } });
    expect(okHtml).toContain('data-testid="local-agent-message"');
    expect(okHtml).toContain("连接成功：OK");
    const errorHtml = renderView({ message: { kind: "error", text: "未检测到可用的内核" } });
    expect(errorHtml).toContain("未检测到可用的内核");
  });

  it("shows the empty-kernel hint and desktop-only notice", () => {
    const html = renderView({ info: { ...activeInfo, kernels: [] } });
    expect(html).toContain("尚未检测到本机 Agent 内核");
    const notice = renderToStaticMarkup(React.createElement(LocalAgentUnavailableNotice));
    expect(notice).toContain('data-testid="local-agent-unavailable"');
    expect(notice).toContain("仅在 Windows 桌面版可用");
  });
});
