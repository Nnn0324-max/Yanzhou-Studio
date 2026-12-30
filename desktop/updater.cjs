const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { createHash, randomUUID } = require("node:crypto");
const { createWriteStream, existsSync } = require("node:fs");
const { mkdir, readFile, rename, unlink, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { Readable } = require("node:stream");

const DEFAULT_UPDATE_BASE_URL = "https://update.fossradar.com";

function loadEditionMeta(resourceDir) {
  const candidates = [
    join(resourceDir, "edition.json"),
    join(__dirname, "edition.json"),
  ];
  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
        return {
          channel: parsed.channel === "auto" ? "auto" : "standard",
          editionLabel: parsed.editionLabel || (parsed.channel === "auto" ? "自动更新版" : "单版买断版"),
          version: parsed.version || app?.getVersion?.() || "1.1.0",
          autoUpdate: Boolean(parsed.autoUpdate),
          updateBaseUrl: typeof parsed.updateBaseUrl === "string" ? parsed.updateBaseUrl.replace(/\/+$/, "") : "",
        };
      } catch {
        // Fallback below
      }
    }
  }
  return {
    channel: "standard",
    editionLabel: "单版买断版",
    version: app?.getVersion?.() || "1.1.0",
    autoUpdate: false,
    updateBaseUrl: "",
  };
}

function compareVersions(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function isPortableRuntime() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
}

function createUpdater({ dataHome, resourceFile, getMainWindow, editionTitle }) {
  const meta = loadEditionMeta(process.resourcesPath || __dirname);
  const stateFile = join(dataHome, "updater.json");
  let updaterWindow = null;
  let activeAbort = null;
  let ipcRegistered = false;

  async function readState() {
    let raw = {};
    try {
      raw = JSON.parse(await readFile(stateFile, "utf8"));
    } catch {
      raw = {};
    }
    let changed = false;
    if (!raw.deviceId || typeof raw.deviceId !== "string") {
      raw.deviceId = randomUUID();
      changed = true;
    }
    if (typeof raw.updateKey !== "string") raw.updateKey = "";
    if (typeof raw.autoCheck !== "boolean") raw.autoCheck = true;
    if (typeof raw.skippedVersion !== "string") raw.skippedVersion = "";
    if (typeof raw.customBaseUrl !== "string") raw.customBaseUrl = "";
    if (changed) await saveState(raw).catch(() => undefined);
    return raw;
  }

  async function saveState(next) {
    await mkdir(dataHome, { recursive: true });
    const tmp = `${stateFile}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2), "utf8");
    await rename(tmp, stateFile);
  }

  function resolveBaseUrl(state) {
    const envUrl = process.env.YANZHOU_UPDATE_URL;
    if (envUrl && /^https?:\/\//i.test(envUrl)) return envUrl.replace(/\/+$/, "");
    if (state.customBaseUrl && /^https?:\/\//i.test(state.customBaseUrl)) return state.customBaseUrl.replace(/\/+$/, "");
    return meta.updateBaseUrl || DEFAULT_UPDATE_BASE_URL;
  }

  async function fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 15000);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          "Accept": "application/json",
          "User-Agent": `YanzhouStudio/${meta.version} (${meta.channel})`,
          ...(options.headers || {}),
        },
      });
      const text = await response.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { message: text.slice(0, 200) };
      }
      if (!response.ok) {
        const msg = data.error || data.message || `服务器返回状态码 ${response.status}`;
        const err = new Error(msg);
        err.status = response.status;
        err.payload = data;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function checkLatest() {
    if (!meta.autoUpdate) {
      return { supported: false, currentVersion: meta.version, editionLabel: meta.editionLabel };
    }
    const state = await readState();
    const baseUrl = resolveBaseUrl(state);
    const manifest = await fetchJson(`${baseUrl}/api/latest.json`);
    const hasUpdate = compareVersions(manifest.version, meta.version) > 0;
    const targetKind = isPortableRuntime() ? "portable" : "setup";
    const asset = manifest[targetKind] || manifest.setup || null;
    return {
      supported: true,
      baseUrl,
      currentVersion: meta.version,
      editionLabel: meta.editionLabel,
      targetKind,
      hasUpdate,
      skipped: state.skippedVersion === manifest.version,
      manifest,
      asset,
    };
  }

  async function verifyKey(inputKey) {
    const state = await readState();
    const key = String(inputKey ?? state.updateKey ?? "").trim();
    if (!key) return { valid: false, message: "请输入更新口令。" };
    const baseUrl = resolveBaseUrl(state);
    const result = await fetchJson(`${baseUrl}/api/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, deviceId: state.deviceId, version: meta.version }),
    });
    if (result.valid) {
      state.updateKey = key;
      await saveState(state);
    }
    return result;
  }

  async function downloadAndInstall(onProgress) {
    if (activeAbort) throw new Error("已有更新正在下载中。");
    const state = await readState();
    const key = String(state.updateKey || "").trim();
    if (!key) throw new Error("请先填写并保存有效的更新口令。");
    const baseUrl = resolveBaseUrl(state);
    const target = isPortableRuntime() ? "portable" : "setup";

    const ticket = await fetchJson(`${baseUrl}/api/download-ticket`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, deviceId: state.deviceId, version: meta.version, target }),
    });

    if (!ticket.downloadUrl || !ticket.filename || !ticket.sha256) {
      throw new Error("更新服务器返回了不完整的下载凭证。");
    }

    const safeFilename = ticket.filename.replace(/[<>:"/\\|?*]/g, "_");
    let targetDir;
    if (target === "portable") {
      targetDir = process.env.PORTABLE_EXECUTABLE_DIR || app.getPath("downloads");
    } else {
      targetDir = join(app.getPath("temp"), "YanzhouStudio-Updates");
    }
    await mkdir(targetDir, { recursive: true });
    let destPath = join(targetDir, safeFilename);
    let tmpPath = `${destPath}.${randomUUID().slice(0, 8)}.download`;

    // Verify writability for portable folder; fall back to Downloads if read-only
    try {
      await writeFile(tmpPath, "");
      await unlink(tmpPath);
    } catch {
      targetDir = app.getPath("downloads");
      await mkdir(targetDir, { recursive: true });
      destPath = join(targetDir, safeFilename);
      tmpPath = `${destPath}.${randomUUID().slice(0, 8)}.download`;
    }

    const controller = new AbortController();
    activeAbort = controller;
    try {
      const response = await fetch(ticket.downloadUrl, {
        signal: controller.signal,
        headers: { "User-Agent": `YanzhouStudio/${meta.version} (auto)` },
      });
      if (!response.ok || !response.body) {
        throw new Error(`下载更新失败（HTTP ${response.status}）`);
      }
      const total = Number(response.headers.get("content-length")) || Number(ticket.size) || 0;
      const hash = createHash("sha256");
      const out = createWriteStream(tmpPath);
      let received = 0;
      let lastReport = 0;

      const nodeStream = Readable.fromWeb(response.body);
      await new Promise((resolveStream, rejectStream) => {
        nodeStream.on("data", (chunk) => {
          received += chunk.length;
          hash.update(chunk);
          const now = Date.now();
          if (now - lastReport > 120) {
            lastReport = now;
            onProgress?.({ received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0 });
          }
        });
        nodeStream.on("error", rejectStream);
        out.on("error", rejectStream);
        out.on("finish", resolveStream);
        nodeStream.pipe(out);
      });

      onProgress?.({ received, total: total || received, percent: 100 });
      const actualSha = hash.digest("hex").toLowerCase();
      const expectedSha = String(ticket.sha256).toLowerCase();
      if (actualSha !== expectedSha) {
        await unlink(tmpPath).catch(() => undefined);
        throw new Error("安装包 SHA-256 校验未通过，已自动删除损坏文件，请稍后重试。");
      }

      await unlink(destPath).catch(() => undefined);
      await rename(tmpPath, destPath);

      return {
        target,
        destPath,
        filename: safeFilename,
        sha256: actualSha,
        sourceUrl: ticket.sourceUrl || "",
      };
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined);
      if (error.name === "AbortError") throw new Error("已取消下载。");
      throw error;
    } finally {
      activeAbort = null;
    }
  }

  function registerIpc() {
    if (ipcRegistered) return;
    ipcRegistered = true;

    ipcMain.handle("updater:get-info", async () => {
      const state = await readState();
      return {
        meta,
        baseUrl: resolveBaseUrl(state),
        isPortable: isPortableRuntime(),
        hasKey: Boolean(state.updateKey),
        updateKey: state.updateKey,
        autoCheck: state.autoCheck,
        deviceId: state.deviceId,
      };
    });

    ipcMain.handle("updater:save-settings", async (_event, payload) => {
      const state = await readState();
      if (typeof payload?.updateKey === "string") state.updateKey = payload.updateKey.trim();
      if (typeof payload?.autoCheck === "boolean") state.autoCheck = payload.autoCheck;
      await saveState(state);
      return { ok: true };
    });

    ipcMain.handle("updater:verify-key", async (_event, key) => {
      return verifyKey(key);
    });

    ipcMain.handle("updater:check", async () => {
      return checkLatest();
    });

    ipcMain.handle("updater:skip-version", async (_event, version) => {
      const state = await readState();
      state.skippedVersion = String(version || "");
      await saveState(state);
      return { ok: true };
    });

    ipcMain.handle("updater:cancel-download", () => {
      if (activeAbort) activeAbort.abort();
      return { ok: true };
    });

    ipcMain.handle("updater:open-external", async (_event, url) => {
      if (typeof url === "string" && /^https?:\/\//i.test(url)) {
        await shell.openExternal(url);
      }
      return { ok: true };
    });

    ipcMain.handle("updater:download-and-install", async (event) => {
      const result = await downloadAndInstall((progress) => {
        if (!event.sender.isDestroyed()) event.sender.send("updater:progress", progress);
      });
      if (result.target === "portable") {
        shell.showItemInFolder(result.destPath);
        return { ...result, action: "portable-ready" };
      }
      const confirm = await dialog.showMessageBox(updaterWindow || getMainWindow(), {
        type: "info",
        title: "更新已就绪",
        message: "新版安装程序已下载并完成 SHA-256 校验",
        detail: `文件：${result.filename}\n\n点击「立即安装并重启」将退出当前工作台并启动安装向导。您的作品库保存在独立目录，升级不会丢失稿件。`,
        buttons: ["立即安装并重启", "稍后手动安装"],
        defaultId: 0,
        cancelId: 1,
      });
      if (confirm.response === 0) {
        const { spawn } = require("node:child_process");
        const child = spawn(result.destPath, [], { detached: true, stdio: "ignore" });
        child.unref();
        app.quit();
        return { ...result, action: "installing" };
      }
      shell.showItemInFolder(result.destPath);
      return { ...result, action: "setup-saved" };
    });
  }

  function openUpdaterWindow(initialMode = "check") {
    if (!meta.autoUpdate) {
      return dialog.showMessageBox(getMainWindow(), {
        type: "info",
        message: `${editionTitle} ${meta.version}（${meta.editionLabel}）`,
        detail: "当前为「买一次当前版本」离线稳定版，不包含自动更新通道。\n\n如需升级到后续新版，请向分发方获取新版安装包或升级为自动更新版。升级前建议先在「作品」菜单备份。",
      });
    }
    registerIpc();
    if (updaterWindow && !updaterWindow.isDestroyed()) {
      updaterWindow.focus();
      updaterWindow.webContents.send("updater:mode", initialMode);
      return;
    }
    updaterWindow = new BrowserWindow({
      title: `${editionTitle} · 自动更新`,
      parent: getMainWindow() || undefined,
      modal: false,
      width: 560,
      height: 540,
      resizable: false,
      minimizable: false,
      maximizable: false,
      icon: resourceFile("icon.ico"),
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, "preload-updater.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    updaterWindow.on("closed", () => {
      if (activeAbort) activeAbort.abort();
      updaterWindow = null;
    });
    void updaterWindow.loadFile(join(__dirname, "updater-ui.html"), { query: { mode: initialMode } });
  }

  function scheduleSilentCheck() {
    if (!meta.autoUpdate) return;
    setTimeout(() => {
      void (async () => {
        try {
          const state = await readState();
          if (!state.autoCheck) return;
          const result = await checkLatest();
          if (!result.hasUpdate || result.skipped) return;
          const mainWin = getMainWindow();
          if (!mainWin || mainWin.isDestroyed()) return;
          const answer = await dialog.showMessageBox(mainWin, {
            type: "info",
            title: "发现新版本",
            message: `${editionTitle} 有新版本 ${result.manifest.version}`,
            detail: `当前版本：${meta.version}\n最新版本：${result.manifest.version}\n\n${result.manifest.notes || "包含功能优化与问题修复。"}\n\n是否打开更新窗口？`,
            buttons: ["打开更新窗口", "稍后提醒", "跳过此版本"],
            defaultId: 0,
            cancelId: 1,
          });
          if (answer.response === 0) {
            openUpdaterWindow("check");
          } else if (answer.response === 2) {
            state.skippedVersion = result.manifest.version;
            await saveState(state);
          }
        } catch {
          // Silent check never interrupts offline writing
        }
      })();
    }, 5000);
  }

  return {
    meta,
    openUpdaterWindow,
    scheduleSilentCheck,
    checkLatest,
  };
}

module.exports = { createUpdater, loadEditionMeta, compareVersions };
