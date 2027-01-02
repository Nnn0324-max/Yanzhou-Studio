const { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } = require("electron");
const { randomBytes, randomUUID } = require("node:crypto");
const { existsSync, mkdirSync } = require("node:fs");
const { createRequire } = require("node:module");
const { cp, mkdir, readFile, readdir, rename, stat, writeFile } = require("node:fs/promises");
const { basename, dirname, extname, isAbsolute, join, relative, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { createLocalAgent } = require("./local-agent.cjs");
const { createUpdater } = require("./updater.cjs");

const edition = "砚舟小说工作台";
const dataArg = process.argv.find((argument) => argument.startsWith("--data-dir="));
const dataHome = dataArg ? resolve(dataArg.slice("--data-dir=".length)) : join(app.getPath("appData"), "YanzhouStudio");
mkdirSync(dataHome, { recursive: true });
app.setPath("userData", dataHome);

const sourceCommit = "52075bb97422a07315a27094c666dd87e60506b7";
const productionCoreCommit = "9a46f831a14d9b1e18dfa88ad578b26a6f395241";
function resourceFile(name) {
  const installed = join(process.resourcesPath, name);
  return existsSync(installed) ? installed : join(__dirname, name);
}
const guideFile = resourceFile("快速上手.txt");
const settingsFile = join(dataHome, "workspace.json");
const directories = ["books", "worlds", "dramas", "storyboards", "translations", "genres", "skills", "prompt", "interactive-films", ".inkos"];
const mime = { ".js": "application/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".woff": "font/woff", ".wasm": "application/wasm", ".html": "text/html; charset=utf-8" };
let window;
let server;
let workspace;
let studio;
let updater;
let localAgent;
const agentChildren = new Set();

async function workspacePath() {
  const settings = await readFile(settingsFile, "utf8").then(JSON.parse).catch(() => ({}));
  const name = /^restore-[\w-]+$/.test(settings.workspace) ? settings.workspace : "作品库";
  return join(dataHome, name);
}

async function initializeWorkspace(root) {
  await mkdir(join(root, "books"), { recursive: true });
  const initial = {
    name: edition, version: "0.1.0", language: "zh",
    llm: { provider: "openai", service: "deepseek", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-flash", defaultModel: "deepseek-v4-flash", configSource: "studio", services: [{ service: "deepseek" }] },
  };
  await writeFile(join(root, "inkos.json"), JSON.stringify(initial, null, 2), { flag: "wx" }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
}

function isInside(parent, child) {
  const sub = relative(parent, child);
  return sub === "" || (!sub.startsWith("..") && !isAbsolute(sub));
}

async function copyWorkspace(source, target) {
  for (const name of directories) {
    const from = join(source, name);
    const present = await stat(from).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (!present) continue;
    await cp(from, join(target, name), {
      recursive: true,
      filter: async (path) => {
        const name = basename(path);
        if (name === "secrets.json" || name.startsWith(".tmp-") || name.endsWith(".lock")) return false;
        const { lstat } = require("node:fs/promises");
        return !(await lstat(path)).isSymbolicLink();
      },
    });
  }
}

async function checkIdle() {
  const response = await studio.request("/api/v1/desktop/activity");
  if ((await response.json()).busy) throw new Error("当前正在创作。请等待保存完成后再备份或恢复。");
}

async function backup() {
  const picked = await dialog.showOpenDialog(window, { title: "选择备份存放位置", properties: ["openDirectory", "createDirectory"] });
  if (picked.canceled) return;
  if (isInside(workspace, picked.filePaths[0])) throw new Error("请选择作品库以外的备份位置。");
  await checkIdle();
  const target = join(picked.filePaths[0], `砚舟备份-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`);
  await mkdir(target);
  await copyWorkspace(workspace, target);
  await writeFile(join(target, "yanzhou-backup.json"), JSON.stringify({ format: 1, date: new Date().toISOString() }));
  await dialog.showMessageBox(window, { type: "info", message: "作品备份已完成", detail: target });
}

async function restore() {
  const picked = await dialog.showOpenDialog(window, { title: "选择砚舟备份文件夹", properties: ["openDirectory"] });
  if (picked.canceled) return;
  const source = picked.filePaths[0];
  const marker = await readFile(join(source, "yanzhou-backup.json"), "utf8").then(JSON.parse).catch(() => ({}));
  if (marker.format !== 1) throw new Error("该文件夹缺少有效的砚舟备份标记。");
  await checkIdle();
  const confirm = await dialog.showMessageBox(window, { type: "question", message: "从备份打开另一个作品库？", detail: "当前作品库会保留。恢复后工作台将重启，请先保存手工编辑。", buttons: ["恢复并重启", "取消"], defaultId: 1, cancelId: 1 });
  if (confirm.response !== 0) return;
  const name = `restore-${randomUUID()}`;
  const restored = join(dataHome, name);
  await initializeWorkspace(restored);
  await copyWorkspace(source, restored);
  const temp = `${settingsFile}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify({ workspace: name }));
  await rename(temp, settingsFile);
  app.relaunch();
  app.quit();
}

function guarded(action) {
  return () => { void action().catch((error) => dialog.showErrorBox(edition, error.message)); };
}

function getVersionLabel() {
  return updater?.meta ? `${updater.meta.version}（${updater.meta.editionLabel}）` : app.getVersion();
}

function showAboutDialog() {
  const versionLabel = getVersionLabel();
  return dialog.showMessageBox(window, {
    type: "info",
    message: `${edition} ${versionLabel}`,
    detail: `本软件按 GNU AGPL-3.0-only 许可分发。\n内置 InkOS 2.0.0 生产内核（提交 ${productionCoreCommit}）和 InkOS 1.8.0 兼容内核（提交 ${sourceCommit}）。\n对应完整源码、构建说明与许可证随发行包提供。安装目录附 LICENSE 和第三方许可证。\n问题反馈：contact@fossradar.com`,
  });
}

function registerDesktopIpc() {
  const handlers = {
    "desktop:window-minimize": () => { window?.minimize(); },
    "desktop:window-toggle-maximize": () => {
      if (!window || window.isDestroyed()) return false;
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
      return window.isMaximized();
    },
    "desktop:window-close": () => { window?.close(); },
    "desktop:window-is-maximized": () => Boolean(window && !window.isDestroyed() && window.isMaximized()),
    "desktop:get-meta": () => ({
      edition,
      versionLabel: getVersionLabel(),
      autoUpdate: Boolean(updater?.meta?.autoUpdate),
    }),
    "desktop:open-workspace": async () => {
      const error = await shell.openPath(workspace);
      if (error) throw new Error(error);
    },
    "desktop:backup": async () => { await backup(); },
    "desktop:restore": async () => { await restore(); },
    "desktop:open-guide": async () => {
      const error = await shell.openPath(guideFile);
      if (error) throw new Error(error);
    },
    "desktop:open-updater": (_event, mode) => {
      const safeMode = mode === "check" || mode === "key" || mode === "info" ? mode : (updater?.meta?.autoUpdate ? "check" : "info");
      updater?.openUpdaterWindow(safeMode);
    },
    "desktop:show-about": async () => { await showAboutDialog(); },
  };
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        dialog.showErrorBox(edition, message);
        throw error;
      }
    });
  }
}

function installMenu() {
  // 无边框浮岛窗口：移除顶部原生黑菜单栏，菜单项已迁入应用左栏「更多」，同时保留通用编辑快捷键支持
  Menu.setApplicationMenu(null);
}

async function start() {
  workspace = await workspacePath();
  process.env.INKOS_DESKTOP_HOME = join(dataHome, "isolated-profile");
  for (const key of Object.keys(process.env)) {
    if (/^(INKOS_|DEEPSEEK_|OPENAI_|ANTHROPIC_|GEMINI_|MOONSHOT_|MINIMAX_|DASHSCOPE_|ARK_|VOLCENGINE_|GOOGLE_API_KEY|XAI_|OPENROUTER_|ZHIPU_)/i.test(key) && key !== "INKOS_DESKTOP_HOME") delete process.env[key];
  }
  await initializeWorkspace(workspace);
  const studioEntry = require.resolve("@actalk/inkos-studio");
  const studioRequire = createRequire(studioEntry);
  const { serve } = studioRequire("@hono/node-server");
  const { createStudioServer } = await import(pathToFileURL(join(dirname(studioEntry), "server.js")).href);
  const { loadProjectConfig } = await import("@actalk/inkos-core");
  const config = await loadProjectConfig(workspace, { consumer: "studio", requireApiKey: false });
  localAgent = createLocalAgent(dataHome, async () => {
    const selected = await dialog.showOpenDialog(window, { title: "选择本机 Agent 内核", properties: ["openFile"], filters: [{ name: "Windows 可执行程序", extensions: ["exe"] }] });
    return selected.canceled ? null : selected.filePaths[0];
  }, async (command, args) => {
    const answer = await dialog.showMessageBox(window, { type: "warning", message: "允许砚舟运行此本机 Agent？", detail: `${command}\n${args.join(" ")}\n\n它将接收你在创作中提交的文字，并使用自己的登录状态、权限和额度。`, buttons: ["允许", "取消"], defaultId: 1, cancelId: 1 });
    return answer.response === 0;
  }, agentChildren);
  studio = createStudioServer(config, workspace, { desktop: true, localAgent });
  const dist = resolve(dirname(studioEntry), "..");
  const index = (await readFile(join(dist, "index.html"), "utf8")).replace(/<html\b/, '<html data-desktop="true"');
  const secret = randomBytes(32).toString("hex");

  await new Promise((ready, reject) => {
    server = serve({ hostname: "127.0.0.1", port: 0, overrideGlobalObjects: false, fetch: async (request) => {
      if (request.headers.get("x-yanzhou-session") !== secret) return new Response("Forbidden", { status: 403 });
      let parsedUrl;
      try {
        parsedUrl = new URL(request.url);
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
      const path = parsedUrl.pathname;
      if (path.startsWith("/api/")) return studio.fetch(request);
      const headers = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" };
      if (path === "/") return new Response(index, { headers: { ...headers, "Content-Type": mime[".html"] } });
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(path);
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
      if (decodedPath.includes("\0")) return new Response("Not found", { status: 404 });
      const file = resolve(dist, `.${decodedPath}`);
      if (!isInside(dist, file)) return new Response("Not found", { status: 404 });
      return readFile(file).then((body) => new Response(body, { headers: { ...headers, "Content-Type": mime[extname(file)] ?? "application/octet-stream" } }), () => new Response("Not found", { status: 404 }));
    } }, ready);
    server.once("error", reject);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const viewSession = session.fromPartition("yanzhou-window");
  viewSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  viewSession.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => callback({ requestHeaders: { ...details.requestHeaders, "x-yanzhou-session": secret } }));

  updater = createUpdater({
    dataHome,
    resourceFile,
    getMainWindow: () => window,
    editionTitle: edition,
    checkIdle,
  });
  const windowTitle = updater.meta.autoUpdate ? `${edition}（自动更新版）` : edition;
  window = new BrowserWindow({
    title: windowTitle,
    icon: resourceFile("icon.ico"),
    width: 1280,
    height: 850,
    minWidth: 820,
    minHeight: 630,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: "#e9f0f1",
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      session: viewSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.on("ready-to-show", () => window.show());
  window.on("maximize", () => window?.webContents?.send("desktop:maximized", true));
  window.on("unmaximize", () => window?.webContents?.send("desktop:maximized", false));
  registerDesktopIpc();
  window.webContents.on("page-title-updated", (event) => event.preventDefault());
  window.webContents.on("will-navigate", (event, url) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      event.preventDefault();
      return;
    }
    if (parsed.origin === origin) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(parsed.protocol)) void shell.openExternal(url);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (/^(https?:|mailto:)/i.test(parsed.protocol) && (parsed.protocol === "mailto:" || parsed.origin !== origin)) {
        void shell.openExternal(url);
      }
    } catch {
      // Ignore malformed URLs.
    }
    return { action: "deny" };
  });
  installMenu();
  await window.loadURL(origin);
  updater.scheduleSilentCheck();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  let quittingAfterFlush = false;
  app.on("before-quit", (event) => {
    if (quittingAfterFlush) return;
    event.preventDefault();
    quittingAfterFlush = true;
    for (const child of agentChildren) {
      try {
        child.kill();
      } catch {
        /* 已退出子进程忽略。 */
      }
    }
    try {
      localAgent?.dispose?.();
    } catch {
      /* 空闲连接已关闭时忽略。 */
    }
    const shutdownWork = (async () => {
      const flushPromise = Promise.resolve()
        .then(() => studio?.flushLogs?.())
        .catch(() => undefined);
      const closePromise = new Promise((resolveClose) => {
        if (!server) {
          resolveClose();
          return;
        }
        try {
          server.close(() => resolveClose());
        } catch {
          resolveClose();
        }
      });
      await Promise.race([
        Promise.allSettled([flushPromise, closePromise]),
        new Promise((resolveTimeout) => setTimeout(resolveTimeout, 500)),
      ]);
      try {
        studio?.dispose?.();
      } catch {
        /* 已释放资源忽略。 */
      }
      try {
        server?.closeAllConnections?.();
      } catch {
        /* 忽略。 */
      }
    })();
    void shutdownWork.finally(() => app.quit());
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(start).catch(async (error) => {
    console.error(error);
    await mkdir(dataHome, { recursive: true }).then(() => writeFile(join(dataHome, "启动错误.log"), error.stack ?? String(error))).catch(() => undefined);
    dialog.showErrorBox("砚舟启动失败", `${error.message}\n\n作品目录：${workspace ?? dataHome}`);
    app.exit(1);
  });
}
