const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { createHash, randomUUID } = require("node:crypto");
const { createWriteStream, existsSync } = require("node:fs");
const { mkdir, readFile, rename, unlink, writeFile } = require("node:fs/promises");
const { dirname, join } = require("node:path");
const { Readable } = require("node:stream");

const DEFAULT_UPDATE_BASE_URL = "https://update.fossradar.com";
const DEFAULT_FALLBACK_VERSION = "1.3.1";
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function isAllowLocalHttp() {
  return process.env.YANZHOU_ALLOW_LOCAL_HTTP === "1";
}

function isLocalHttpHostname(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

function validateUpdateUrl(rawUrl, label = "更新地址") {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`${label}无效。`);
  }
  if (parsed.protocol === "https:") return parsed;
  if (parsed.protocol === "http:" && isAllowLocalHttp() && isLocalHttpHostname(parsed.hostname)) {
    return parsed;
  }
  throw new Error(`${label}必须使用 HTTPS 安全连接。`);
}

function isAllowedDownloadOrigin(downloadParsed, baseParsed) {
  if (isAllowLocalHttp() && isLocalHttpHostname(downloadParsed.hostname)) return true;
  if (downloadParsed.origin === baseParsed.origin) return true;
  const baseParts = baseParsed.hostname.toLowerCase().split(".");
  if (baseParts.length >= 2) {
    const rootDomain = baseParts.slice(-2).join(".");
    const dlHost = downloadParsed.hostname.toLowerCase();
    if (dlHost === rootDomain || dlHost.endsWith(`.${rootDomain}`)) return true;
  }
  return false;
}

function sanitizeInstallerFilename(rawFilename) {
  const rawBase = String(rawFilename || "").split(/[\\/]/).pop() || "";
  const cleaned = rawBase.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^\.+/, "").trim();
  if (!cleaned || cleaned.includes("..") || WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    throw new Error("更新服务器返回了不合法的安装包文件名。");
  }
  if (!/\.exe$/i.test(cleaned)) {
    throw new Error("更新安装包必须是 .exe 可执行文件。");
  }
  return cleaned;
}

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
          version: parsed.version || app?.getVersion?.() || DEFAULT_FALLBACK_VERSION,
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
    version: app?.getVersion?.() || DEFAULT_FALLBACK_VERSION,
    autoUpdate: false,
    updateBaseUrl: "",
  };
}

function parseSemver(version) {
  const cleaned = String(version || "0.0.0").trim().replace(/^v/i, "").split("+")[0] || "0.0.0";
  const dashIndex = cleaned.indexOf("-");
  const coreRaw = dashIndex >= 0 ? cleaned.slice(0, dashIndex) : cleaned;
  const preRaw = dashIndex >= 0 ? cleaned.slice(dashIndex + 1) : "";
  const core = coreRaw.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const prerelease = preRaw ? preRaw.split(".").filter(Boolean) : [];
  return { core, prerelease };
}

function compareVersions(a, b) {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  const len = Math.max(va.core.length, vb.core.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = va.core[i] || 0;
    const db = vb.core[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  if (va.prerelease.length === 0 && vb.prerelease.length === 0) return 0;
  if (va.prerelease.length === 0) return 1;
  if (vb.prerelease.length === 0) return -1;
  const preLen = Math.max(va.prerelease.length, vb.prerelease.length);
  for (let i = 0; i < preLen; i += 1) {
    const ia = va.prerelease[i];
    const ib = vb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) {
      const diff = Number(ia) - Number(ib);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (ia !== ib) {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}

function isPortableRuntime() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
}

function createUpdater({ dataHome, resourceFile, getMainWindow, editionTitle, checkIdle }) {
  const meta = loadEditionMeta(
    typeof resourceFile === "function" ? dirname(resourceFile("edition.json")) : (process.resourcesPath || __dirname),
  );
  const stateFile = join(dataHome, "updater.json");
  let updaterWindow = null;
  let activeAbort = null;
  let ipcRegistered = false;
  let saveQueue = Promise.resolve();
  let cachedState = null;

  async function readState() {
    if (cachedState) return { ...cachedState };
    let raw = {};
    let fileMissing = false;
    let fileCorrupt = false;
    let corruptRaw = "";
    try {
      corruptRaw = await readFile(stateFile, "utf8");
      raw = JSON.parse(corruptRaw);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        fileCorrupt = true;
        raw = {};
      }
    } catch (error) {
      if (error && error.code === "ENOENT") {
        fileMissing = true;
      } else if (error instanceof SyntaxError) {
        fileCorrupt = true;
      } else {
        throw error;
      }
      raw = {};
    }
    if (fileCorrupt) {
      const backupFile = `${stateFile}.corrupt.${Date.now()}.bak`;
      await mkdir(dataHome, { recursive: true }).catch(() => undefined);
      await writeFile(backupFile, corruptRaw, "utf8").catch(() => undefined);
      // Do not overwrite corrupt state file or rotate persisted deviceId automatically.
      raw.deviceId = typeof raw.deviceId === "string" && raw.deviceId ? raw.deviceId : "";
    }
    let changed = false;
    if (fileMissing && (!raw.deviceId || typeof raw.deviceId !== "string")) {
      raw.deviceId = randomUUID();
      changed = true;
    }
    if (typeof raw.deviceId !== "string") raw.deviceId = "";
    if (typeof raw.updateKey !== "string") raw.updateKey = "";
    if (typeof raw.autoCheck !== "boolean") raw.autoCheck = true;
    if (typeof raw.skippedVersion !== "string") raw.skippedVersion = "";
    if (typeof raw.customBaseUrl !== "string") raw.customBaseUrl = "";
    cachedState = { ...raw };
    if (changed) await saveState(raw).catch(() => undefined);
    return { ...raw };
  }

  async function saveState(next) {
    const snapshot = { ...next };
    cachedState = snapshot;
    const run = saveQueue.catch(() => undefined).then(async () => {
      await mkdir(dataHome, { recursive: true });
      const tmp = `${stateFile}.${process.pid}.${randomUUID()}.tmp`;
      let renamed = false;
      try {
        await writeFile(tmp, JSON.stringify(snapshot, null, 2), "utf8");
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            await rename(tmp, stateFile);
            renamed = true;
            return;
          } catch (error) {
            const code = error && error.code;
            const retryable = code === "EBUSY" || code === "EPERM" || code === "EACCES";
            if (!retryable || attempt === 4) throw error;
            await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
          }
        }
      } finally {
        if (!renamed) await unlink(tmp).catch(() => undefined);
      }
    });
    saveQueue = run;
    await run;
  }

  function resolveBaseUrl(state) {
    const candidates = [
      process.env.YANZHOU_UPDATE_URL,
      state.customBaseUrl,
      meta.updateBaseUrl,
      DEFAULT_UPDATE_BASE_URL,
    ];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "string" || !candidate.trim()) continue;
      const validated = validateUpdateUrl(candidate.trim(), "更新源地址");
      return `${validated.origin}${validated.pathname}`.replace(/\/+$/, "");
    }
    return DEFAULT_UPDATE_BASE_URL;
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

    const baseParsed = validateUpdateUrl(baseUrl, "更新源地址");
    const downloadParsed = validateUpdateUrl(ticket.downloadUrl, "更新下载地址");
    if (!isAllowedDownloadOrigin(downloadParsed, baseParsed)) {
      throw new Error("更新下载地址不在允许的安全来源范围内，已拒绝下载。");
    }

    const safeFilename = sanitizeInstallerFilename(ticket.filename);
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
    const downloadTimer = setTimeout(() => controller.abort(new Error("DOWNLOAD_TIMEOUT")), DOWNLOAD_TIMEOUT_MS);
    let out = null;
    try {
      const response = await fetch(downloadParsed.href, {
        signal: controller.signal,
        headers: { "User-Agent": `YanzhouStudio/${meta.version} (auto)` },
      });
      if (!response.ok || !response.body) {
        throw new Error(`下载更新失败（HTTP ${response.status}）`);
      }
      const total = Number(response.headers.get("content-length")) || Number(ticket.size) || 0;
      if (total > MAX_DOWNLOAD_BYTES) {
        throw new Error("更新安装包超过允许的最大体积，已取消下载。");
      }
      const hash = createHash("sha256");
      out = createWriteStream(tmpPath);
      let received = 0;
      let lastReport = 0;

      const nodeStream = Readable.fromWeb(response.body);
      await new Promise((resolveStream, rejectStream) => {
        nodeStream.on("data", (chunk) => {
          received += chunk.length;
          if (received > MAX_DOWNLOAD_BYTES) {
            controller.abort();
            nodeStream.destroy(new Error("更新安装包超过允许的最大体积，已取消下载。"));
            return;
          }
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
      if (out && !out.destroyed) {
        out.destroy();
        await new Promise((r) => setTimeout(r, 20));
      }
      await unlink(tmpPath).catch(() => undefined);
      if (error && error.name === "AbortError") {
        throw new Error(controller.signal.reason?.message === "DOWNLOAD_TIMEOUT" ? "下载更新超时，请稍后重试。" : "已取消下载。");
      }
      throw error;
    } finally {
      clearTimeout(downloadTimer);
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
      if (typeof url === "string" && /^(https:\/\/|mailto:)/i.test(url.trim())) {
        await shell.openExternal(url.trim());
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
        if (typeof checkIdle === "function") {
          await checkIdle();
        }
        const { spawn } = require("node:child_process");
        const child = spawn(result.destPath, [], { detached: true, stdio: "ignore" });
        let spawnFailed = false;
        await new Promise((resolveSpawn) => {
          child.once("error", (err) => {
            spawnFailed = true;
            dialog.showErrorBox(`${editionTitle} · 更新启动失败`, `无法启动安装程序：${err.message}\n\n安装包已保留在：${result.destPath}`);
            resolveSpawn();
          });
          child.once("spawn", () => resolveSpawn());
        });
        if (spawnFailed) {
          shell.showItemInFolder(result.destPath);
          return { ...result, action: "setup-saved" };
        }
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
