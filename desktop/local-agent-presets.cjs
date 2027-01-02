"use strict";

/**
 * 砚舟小说工作台 1.3.1 本机 Agent 内核预设。
 *
 * 只负责：定位本机已安装/已登录的 Agent 内核、描述其能力、生成调用参数与
 * 需要落盘的配置（DSH 的 --patch 覆盖文件）。进程启动、超时、输出解析都在
 * local-agent.cjs。
 *
 * 本文件中的参数均来自本机真实安装的 CLI/文档核对（2026-12）：
 *  - DSH 0.4.0-rc.2：dsh --profile acp --patch <yml>（ACP JSON-RPC）；
 *    dsh --profile headless --patch <yml> --json --approval-policy never -（stdin）。
 *    安装包的 CLI 入口为 resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js，
 *    需用 ELECTRON_RUN_AS_NODE=1 通过 DeepSeek Harness.exe 运行。
 *  - OpenCode 2.7.0：opencode acp；opencode run --format json --standalone [--model p/m]（stdin）。
 *  - Codex 0.179.0：codex app-server --listen stdio://（长连接 JSON-RPC，推荐）；
 *    codex exec ... --json -（stdin，-m/--model，兼容回退）。
 *  - Antigravity agy 1.6.1：agy acp --sandbox --disable-telemetry；
 *    agy --sandbox --mode plan --no-server --output-format json --print=<prompt>（提示词必须贴在 --print= 上）。
 *  - Claude Code：claude -p --output-format json [--model]（stdin，官方 headless 文档）。
 *  - Gemini CLI：gemini --output-format json [--model]（stdin，官方 headless 文档）。
 */

const { execFile } = require("node:child_process");
const { statSync } = require("node:fs");
const { dirname, join } = require("node:path");

/** auto 选择顺序，也是 UI 展示顺序。 */
const PRIORITY = ["dsh", "opencode", "codex", "antigravity", "claude", "gemini"];

const LABELS = {
  dsh: "DeepSeek Harness（DSH）",
  opencode: "OpenCode",
  codex: "Codex",
  antigravity: "Antigravity（agy）",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  custom: "自定义程序",
};

const MODES = {
  dsh: ["acp", "cli"],
  opencode: ["acp", "cli"],
  codex: ["app-server", "cli"],
  antigravity: ["acp", "cli"],
  claude: ["cli"],
  gemini: ["cli"],
  custom: ["cli", "acp"],
};

const RECOMMENDED_MODE = {
  dsh: "acp",
  opencode: "acp",
  codex: "app-server",
  antigravity: "acp",
  claude: "cli",
  gemini: "cli",
  custom: "cli",
};

/** 实测/官方列出的常见模型；仅作 UI 候选提示，留空表示使用内核默认模型。 */
const MODELS = {
  dsh: ["deepseek-account/deepseek-flash", "deepseek-account/deepseek-v4-pro"],
  codex: ["gpt-5.4", "gpt-5.3-codex", "gpt-5.2-codex", "o3", "o4-mini"],
  antigravity: [
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ],
  claude: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
  gemini: ["gemini-2.5-pro", "gemini-2.5-flash"],
};

const NOTES = {
  dsh: "复用 DSH 桌面端已登录的 DeepSeek 账号；ACP 会话内可选模型，大提示词走 JSON-RPC。",
  opencode: "复用 OpenCode 已登录账号；模型在 ACP 会话中动态发现。",
  codex: "复用 Codex 已登录账号（ChatGPT）；默认走 app-server 长连接（流式增量、思考强度、额度查询），兼容只读 CLI 回退。",
  antigravity: "复用 Antigravity（agy）登录；ACP 或 --print 模式。",
  claude: "复用 Claude Code 本机登录；-p 打印模式，提示词走 stdin。",
  gemini: "复用 Gemini CLI 本机登录；无界面模式，提示词走 stdin。",
  custom: "自行选择任意支持命令行或 ACP 的本机程序；参数可用 {prompt}、{model} 占位符。",
};

const UNAVAILABLE_NOTES = {
  dsh: "未检测到 DeepSeek Harness 桌面端（0.4.x）。",
  opencode: "未检测到 OpenCode CLI（opencode-cli.exe / opencode.exe）。",
  codex: "未检测到 Codex CLI（codex.exe）。",
  antigravity: "未检测到 Antigravity CLI（agy.exe）。",
  claude: "未检测到 Claude Code CLI（claude.exe）。",
  gemini: "未检测到 Gemini CLI（gemini / gemini.cmd）；仅安装 Gemini 桌面应用不算。",
};

const REGISTRY_TTL_MS = 60_000;
const registryCache = new Map();

function isFile(candidate) {
  if (!candidate || typeof candidate !== "string") return false;
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Windows 环境变量名大小写不敏感（PATH / Path）。 */
function envValue(env, name) {
  if (!env || typeof env !== "object") return "";
  if (typeof env[name] === "string") return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower && typeof env[key] === "string") return env[key];
  }
  return "";
}

function pathDirs(env) {
  const raw = envValue(env, "PATH");
  if (!raw) return [];
  return raw
    .split(process.platform === "win32" ? ";" : ":")
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/** 按 PATH 顺序、每个目录内按候选名顺序查找。 */
function findOnPath(names, env) {
  for (const dir of pathDirs(env)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

function firstFile(candidates) {
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function parseRegistryOutput(text, displayName) {
  const blocks = String(text || "").split(/\r?\n(?=HKEY_)/);
  for (const block of blocks) {
    if (!block.trim().startsWith("HKEY_")) continue;
    const fields = {};
    for (const line of block.split(/\r?\n/)) {
      const match = line.match(/^\s{2,}([A-Za-z0-9_]+)\s+REG_[A-Z_]+\s+(.*)$/);
      if (match) fields[match[1]] = match[2].trim();
    }
    if (!fields.DisplayName || fields.DisplayName.toLowerCase() !== displayName.toLowerCase()) continue;
    const displayIcon = (fields.DisplayIcon || "")
      .replace(/^"(.*)"$/, "$1")
      .replace(/,\s*-?\d+$/, "")
      .trim();
    const installLocation = (fields.InstallLocation || "").replace(/^"(.*)"$/, "$1").trim();
    return { displayIcon, installLocation };
  }
  return null;
}

function queryUninstall(displayName, env) {
  if (process.platform !== "win32") return Promise.resolve(null);
  if (envValue(env, "YANZHOU_LOCAL_AGENT_SKIP_REGISTRY") === "1") return Promise.resolve(null);
  const cached = registryCache.get(displayName);
  if (cached && Date.now() - cached.at < REGISTRY_TTL_MS) return Promise.resolve(cached.value);
  const hives = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  return new Promise((resolve) => {
    const tryHive = (index, found) => {
      if (index >= hives.length || found) {
        registryCache.set(displayName, { at: Date.now(), value: found });
        resolve(found);
        return;
      }
      execFile(
        "reg.exe",
        ["query", hives[index], "/s", "/f", displayName],
        { windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" },
        (error, stdout) => {
          if (error && !stdout) {
            tryHive(index + 1, found);
            return;
          }
          tryHive(index + 1, parseRegistryOutput(stdout, displayName) || found);
        },
      );
    };
    tryHive(0, null);
  });
}

function normalizeModel(value) {
  const model = typeof value === "string" ? value.trim() : "";
  if (!model || model === "auto") return "";
  if (!/^[\w./:@#+-]{1,120}$/.test(model)) throw new Error("模型名称无效。");
  return model;
}

function parseProviderModel(text) {
  if (typeof text !== "string") return null;
  const value = text.trim();
  if (!value) return null;
  if (value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value);
      if (
        Array.isArray(parsed) &&
        parsed.length >= 2 &&
        typeof parsed[0] === "string" &&
        typeof parsed[1] === "string"
      ) {
        return { provider: parsed[0], model: parsed[1] };
      }
    } catch {
      /* 不是 JSON 形式的模型值，继续按 provider/model 解析。 */
    }
  }
  const slash = value.indexOf("/");
  if (slash > 0 && slash < value.length - 1) {
    return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
  }
  return { provider: "", model: value };
}

function dshModelSpec(model) {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw || raw === "auto") return { provider: "deepseek-account", model: "deepseek-flash" };
  const slash = raw.indexOf("/");
  if (slash > 0 && slash < raw.length - 1) {
    return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) };
  }
  return { provider: "deepseek-account", model: raw };
}

/**
 * DSH 的 headless 模板默认禁用凭据库（credentials / authorization / deepseek-account），
 * 并把默认模型指向需要 DEEPSEEK_API_KEY 的 deepseek-official 路由。
 * 这里用 --patch 覆盖恢复桌面端已保存的 DeepSeek 账号登录，并把默认路由切到
 * deepseek-account（桌面登录实际使用的账号路由）。ACP 模板默认启用凭据库，
 * 只需把 acp 行的默认 provider/model 切到 deepseek-account。
 */
function dshOverlays(model) {
  const spec = dshModelSpec(model);
  const acp = [
    "# 由砚舟小说工作台生成：让 DSH 的 ACP 会话复用桌面端已登录的 DeepSeek 账号路由。",
    "- id: acp",
    "  config:",
    `    provider: ${spec.provider}`,
    `    model: ${spec.model}`,
    "",
  ].join("\n");
  const headless = [
    "# 由砚舟小说工作台生成：headless 默认关闭凭据库，这里恢复已保存的登录并指定账号路由。",
    "- id: credentials",
    "  disabled: false",
    "- id: authorization",
    "  disabled: false",
    "- id: deepseek-account",
    "  disabled: false",
    "- id: agent-default-model",
    "  config:",
    `    provider: ${spec.provider}`,
    `    model: ${spec.model}`,
    "",
  ].join("\n");
  return { acp, headless };
}

function staticCapabilities(id, mode) {
  const effectiveMode = mode && MODES[id]?.includes(mode) ? mode : RECOMMENDED_MODE[id];
  if (id === "codex" && effectiveMode === "app-server") {
    return {
      supportsStreaming: true,
      supportsUsage: true,
      supportsQuota: true,
      supportsReasoningEffort: true,
      supportsSessionReuse: true,
      supportsCancellation: true,
      supportsModelSelection: true,
      supportsContextUsage: true,
      streamingMode: "delta",
      sessionReuseMode: "process",
      source: "static",
    };
  }
  if (id === "codex" && effectiveMode === "cli") {
    return {
      supportsStreaming: false,
      supportsUsage: true,
      supportsQuota: false,
      supportsReasoningEffort: false,
      supportsSessionReuse: false,
      supportsCancellation: true,
      supportsModelSelection: true,
      supportsContextUsage: false,
      streamingMode: "message",
      sessionReuseMode: "none",
      source: "static",
    };
  }
  if (effectiveMode === "acp") {
    return {
      supportsStreaming: true,
      supportsUsage: true,
      supportsQuota: id === "antigravity" || id === "opencode",
      supportsReasoningEffort: false,
      supportsSessionReuse: true,
      supportsCancellation: true,
      supportsModelSelection: id !== "custom",
      supportsContextUsage: false,
      streamingMode: "delta",
      sessionReuseMode: "process",
      source: "static",
    };
  }
  if (id === "opencode" && effectiveMode === "cli") {
    return {
      supportsStreaming: true,
      supportsUsage: true,
      supportsQuota: true,
      supportsReasoningEffort: false,
      supportsSessionReuse: false,
      supportsCancellation: true,
      supportsModelSelection: true,
      supportsContextUsage: false,
      streamingMode: "delta",
      sessionReuseMode: "none",
      source: "static",
    };
  }
  if (id === "dsh" && effectiveMode === "cli") {
    return {
      supportsStreaming: false,
      supportsUsage: true,
      supportsQuota: false,
      supportsReasoningEffort: false,
      supportsSessionReuse: false,
      supportsCancellation: true,
      supportsModelSelection: true,
      supportsContextUsage: false,
      streamingMode: "final",
      sessionReuseMode: "none",
      source: "static",
    };
  }
  if (id === "claude") {
    return {
      supportsStreaming: false,
      supportsUsage: true,
      supportsQuota: false,
      supportsReasoningEffort: false,
      supportsSessionReuse: false,
      supportsCancellation: true,
      supportsModelSelection: true,
      supportsContextUsage: false,
      streamingMode: "final",
      sessionReuseMode: "none",
      source: "static",
    };
  }
  return {
    supportsStreaming: false,
    supportsUsage: false,
    supportsQuota: id === "antigravity",
    supportsReasoningEffort: false,
    supportsSessionReuse: false,
    supportsCancellation: true,
    supportsModelSelection: id !== "custom",
    supportsContextUsage: false,
    streamingMode: "final",
    sessionReuseMode: "none",
    source: "static",
  };
}

function legacyCapabilityFields(id, mode) {
  const effectiveMode = mode && MODES[id]?.includes(mode) ? mode : RECOMMENDED_MODE[id];
  const capabilities = staticCapabilities(id, effectiveMode);
  const note = id === "codex" && effectiveMode === "app-server"
    ? "由 Codex app-server model/list 声明的 supportedReasoningEfforts 决定"
    : effectiveMode === "acp"
      ? "由内核在 ACP 会话中声明的 reasoning_effort 选项决定"
      : "内核未提供";
  return {
    streaming: capabilities.streamingMode,
    reasoningEffort: {
      supported: capabilities.supportsReasoningEffort,
      options: [],
      note,
    },
    usage: capabilities.supportsUsage ? "kernel" : "unknown",
    quota: capabilities.supportsQuota ? "kernel" : "not_provided",
    capabilities,
  };
}

function unavailableKernel(id, note) {
  return {
    id,
    label: LABELS[id],
    available: false,
    modes: MODES[id],
    recommendedMode: RECOMMENDED_MODE[id],
    supportsModel: true,
    ...legacyCapabilityFields(id, RECOMMENDED_MODE[id]),
    ...(MODELS[id] ? { models: MODELS[id] } : {}),
    note: note || UNAVAILABLE_NOTES[id],
  };
}

function availableKernel(id, command, extra) {
  return {
    id,
    label: LABELS[id],
    available: true,
    command,
    modes: MODES[id],
    recommendedMode: RECOMMENDED_MODE[id],
    supportsModel: true,
    ...legacyCapabilityFields(id, RECOMMENDED_MODE[id]),
    ...(MODELS[id] ? { models: MODELS[id] } : {}),
    note: NOTES[id],
    ...(extra || {}),
  };
}

function customKernel() {
  return {
    id: "custom",
    label: LABELS.custom,
    available: true,
    modes: MODES.custom,
    recommendedMode: RECOMMENDED_MODE.custom,
    supportsModel: false,
    ...legacyCapabilityFields("custom", RECOMMENDED_MODE.custom),
    note: NOTES.custom,
  };
}

async function locateDsh(env, overrideCommand) {
  const binInInstall = join("lib", "bin.js");
  const binInApp = join(
    "resources",
    "app.asar",
    "dsh",
    "node_modules",
    "@deepseek-ai",
    "dsh",
    "lib",
    "bin.js",
  );
  const explicitExe = overrideCommand || envValue(env, "DSH_NODE_EXECUTABLE");
  let exe = isFile(explicitExe) ? explicitExe : null;
  let bin = null;

  const installDir = envValue(env, "DSH_INSTALL_DIR");
  if (installDir && isFile(join(installDir, binInInstall))) bin = join(installDir, binInInstall);

  if (!exe) {
    const localAppData = envValue(env, "LOCALAPPDATA");
    const programFiles = envValue(env, "ProgramFiles");
    exe = firstFile([
      join(localAppData, "Programs", "DeepSeek Harness", "DeepSeek Harness.exe"),
      join(localAppData, "DeepSeek Harness", "DeepSeek Harness.exe"),
      join(programFiles, "DeepSeek Harness", "DeepSeek Harness.exe"),
    ]);
  }
  if (!exe) {
    const fromPath = findOnPath(["dsh.exe", "dsh.cmd"], env);
    if (fromPath) exe = fromPath;
  }
  if (!exe) {
    const found = await queryUninstall("DeepSeek Harness", env);
    if (found) {
      const candidates = [];
      if (found.displayIcon) candidates.push(found.displayIcon);
      if (found.installLocation) candidates.push(join(found.installLocation, "DeepSeek Harness.exe"));
      exe = firstFile(candidates);
    }
  }
  if (!exe) return unavailableKernel("dsh");
  if (!bin) {
    const candidate = join(dirname(exe), binInApp);
    // 普通 Node 无法 stat app.asar 内部路径；Electron 主进程可以，但统一用 app.asar 文件兜底：
    // 按 DSH 0.4.x 的固定布局接受该入口，运行时 bin 缺失会得到明确的启动错误。
    if (isFile(candidate) || isFile(join(dirname(exe), "resources", "app.asar"))) bin = candidate;
  }
  if (!bin) {
    return unavailableKernel(
      "dsh",
      "检测到 DeepSeek Harness，但未找到其 CLI 入口（lib/bin.js）；需要 DSH 0.4.x 桌面安装。",
    );
  }
  return availableKernel("dsh", exe, { bin });
}

async function locateOpencode(env, overrideCommand) {
  let command = isFile(overrideCommand) ? overrideCommand : null;
  if (!command) {
    command = findOnPath(["opencode-cli.exe", "opencode.exe", "opencode.cmd", "opencode.bat", "opencode"], env);
  }
  if (!command) {
    const localAppData = envValue(env, "LOCALAPPDATA");
    const userProfile = envValue(env, "USERPROFILE");
    const appData = envValue(env, "APPDATA");
    command = firstFile([
      join(localAppData, "Programs", "opencode", "opencode-cli.exe"),
      join(localAppData, "Programs", "opencode", "opencode.exe"),
      join(localAppData, "opencode", "opencode-cli.exe"),
      join(userProfile, ".opencode", "bin", "opencode.exe"),
      join(appData, "npm", "opencode.cmd"),
    ]);
  }
  if (!command) {
    const found = await queryUninstall("OpenCode", env);
    if (found) {
      const candidates = [];
      if (found.installLocation) {
        candidates.push(join(found.installLocation, "opencode-cli.exe"));
        candidates.push(join(found.installLocation, "opencode.exe"));
      }
      if (found.displayIcon) {
        candidates.push(join(dirname(found.displayIcon), "opencode-cli.exe"));
      }
      command = firstFile(candidates);
    }
  }
  if (!command) return unavailableKernel("opencode");
  return availableKernel("opencode", command);
}

function locateCodex(env, overrideCommand) {
  let command = isFile(overrideCommand) ? overrideCommand : null;
  if (!command) command = findOnPath(["codex.exe", "codex.cmd"], env);
  if (!command) {
    const localAppData = envValue(env, "LOCALAPPDATA");
    const appData = envValue(env, "APPDATA");
    command = firstFile([
      join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
      join(localAppData, "Programs", "codex", "codex.exe"),
      join(appData, "npm", "codex.cmd"),
    ]);
  }
  if (!command) return unavailableKernel("codex");
  return availableKernel("codex", command);
}

function locateAntigravity(env, overrideCommand) {
  let command = isFile(overrideCommand) ? overrideCommand : null;
  if (!command) command = findOnPath(["agy.exe", "agy.cmd"], env);
  if (!command) {
    const localAppData = envValue(env, "LOCALAPPDATA");
    command = firstFile([
      join(localAppData, "agy", "bin", "agy.exe"),
      join(localAppData, "Programs", "Antigravity", "agy.exe"),
    ]);
  }
  if (!command) return unavailableKernel("antigravity");
  return availableKernel("antigravity", command);
}

function locateClaude(env, overrideCommand) {
  let command = isFile(overrideCommand) ? overrideCommand : null;
  if (!command) command = findOnPath(["claude.exe", "claude.cmd"], env);
  if (!command) {
    const localAppData = envValue(env, "LOCALAPPDATA");
    const userProfile = envValue(env, "USERPROFILE");
    const appData = envValue(env, "APPDATA");
    command = firstFile([
      join(userProfile, ".local", "bin", "claude.exe"),
      join(localAppData, "Programs", "claude", "claude.exe"),
      join(userProfile, ".claude", "local", "claude.exe"),
      join(appData, "npm", "claude.cmd"),
    ]);
  }
  if (!command) return unavailableKernel("claude");
  return availableKernel("claude", command);
}

function locateGemini(env, overrideCommand) {
  let command = isFile(overrideCommand) ? overrideCommand : null;
  if (!command) command = findOnPath(["gemini.exe", "gemini.cmd"], env);
  if (!command) {
    const localAppData = envValue(env, "LOCALAPPDATA");
    const userProfile = envValue(env, "USERPROFILE");
    const appData = envValue(env, "APPDATA");
    command = firstFile([
      join(appData, "npm", "gemini.cmd"),
      join(localAppData, "Programs", "gemini-cli", "gemini.exe"),
      join(userProfile, ".local", "bin", "gemini.exe"),
    ]);
  }
  if (!command) return unavailableKernel("gemini");
  return availableKernel("gemini", command);
}

async function locateKernel(id, env = process.env, overrideCommand) {
  switch (id) {
    case "dsh":
      return locateDsh(env, overrideCommand);
    case "opencode":
      return locateOpencode(env, overrideCommand);
    case "codex":
      return locateCodex(env, overrideCommand);
    case "antigravity":
      return locateAntigravity(env, overrideCommand);
    case "claude":
      return locateClaude(env, overrideCommand);
    case "gemini":
      return locateGemini(env, overrideCommand);
    case "custom":
      return customKernel();
    default:
      throw new Error(`未知的本机 Agent 预设“${id}”。`);
  }
}

async function discoverKernels(env = process.env) {
  const kernels = await Promise.all(PRIORITY.map((id) => locateKernel(id, env)));
  kernels.push(customKernel());
  const best = kernels.find((kernel) => kernel.id !== "custom" && kernel.available);
  if (best) best.recommended = true;
  return kernels;
}

/**
 * 为内置预设生成落盘配置与参数。
 * @returns {{ config: {command:string,argv:string[],mode:string,preset:string,label:string,model:string,env?:Record<string,string>}, files: Array<{path:string,content:string}> }}
 */
async function buildPresetConfig(preset, options = {}) {
  const env = options.env || process.env;
  const dataHome = options.dataHome;
  const located = await locateKernel(preset, env, options.command);
  if (!located.available) {
    const error = new Error(located.note ? `${located.label} 不可用：${located.note}` : `未检测到可用的 ${located.label}。`);
    error.code = "KERNEL_NOT_FOUND";
    throw error;
  }
  const mode = options.mode || RECOMMENDED_MODE[preset];
  if (!MODES[preset].includes(mode)) {
    throw new Error(`${located.label} 不支持 ${mode} 模式（支持：${MODES[preset].join("、")}）。`);
  }
  const model = normalizeModel(options.model);
  const modelArgs = model ? ["--model", model] : [];
  const files = [];
  let argv;
  let extraEnv;

  switch (preset) {
    case "dsh": {
      const overlays = dshOverlays(model);
      const acpPatch = join(dataHome, "dsh-acp.patch.yml");
      const headlessPatch = join(dataHome, "dsh-headless.patch.yml");
      files.push({ path: acpPatch, content: overlays.acp }, { path: headlessPatch, content: overlays.headless });
      argv =
        mode === "acp"
          ? [located.bin, "--profile", "acp", "--patch", acpPatch]
          : [
              located.bin,
              "--profile",
              "headless",
              "--patch",
              headlessPatch,
              "--json",
              "--approval-policy",
              "never",
              "-",
            ];
      extraEnv = { ELECTRON_RUN_AS_NODE: "1" };
      break;
    }
    case "opencode":
      argv =
        mode === "acp"
          ? ["acp"]
          : ["run", "--format", "json", "--standalone", ...modelArgs];
      break;
    case "codex":
      argv =
        mode === "app-server"
          ? ["app-server", "--listen", "stdio://"]
          : [
              "exec",
              "--sandbox",
              "read-only",
              "--skip-git-repo-check",
              "--ephemeral",
              "--ignore-user-config",
              "--ignore-rules",
              "--no-subagents",
              "--color",
              "never",
              ...modelArgs,
              "--json",
              "-",
            ];
      break;
    case "antigravity":
      argv =
        mode === "acp"
          ? ["acp", "--sandbox", "--disable-telemetry"]
          : [
              "--sandbox",
              "--mode",
              "plan",
              "--no-server",
              "--output-format",
              "json",
              ...modelArgs,
              "--print={prompt}",
            ];
      break;
    case "claude":
      argv = ["-p", "--output-format", "json", ...modelArgs];
      break;
    case "gemini":
      argv = ["--output-format", "json", ...modelArgs];
      break;
    default:
      throw new Error("未知的内置预设。");
  }

  return {
    config: {
      command: located.command,
      argv,
      mode,
      preset,
      label: located.label,
      model,
      ...(extraEnv ? { env: extraEnv } : {}),
    },
    files,
  };
}

module.exports = {
  PRIORITY,
  LABELS,
  MODES,
  RECOMMENDED_MODE,
  MODELS,
  NOTES,
  envValue,
  isFile,
  findOnPath,
  normalizeModel,
  parseProviderModel,
  dshModelSpec,
  dshOverlays,
  staticCapabilities,
  legacyCapabilityFields,
  locateKernel,
  discoverKernels,
  buildPresetConfig,
};
