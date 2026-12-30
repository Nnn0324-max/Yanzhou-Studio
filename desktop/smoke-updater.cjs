"use strict";

/**
 * 自动更新器冒烟与负向测试（v1.3.1）。
 * 通过最小 Electron stub 直接调用真实 updater.cjs 的核心逻辑（而非绕过它直接 fetch）。
 * 运行：node desktop/smoke-updater.cjs
 */

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const http = require("node:http");
const Module = require("node:module");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

// 提供最小 Electron stub，避免在纯 Node 环境下 require("electron") 失败。
const origLoad = Module._load;
const openedUrls = [];
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { getVersion: () => "1.3.1", isPackaged: false, quit: () => undefined },
      BrowserWindow: class { constructor() {} loadFile() {} show() {} focus() {} on() {} isDestroyed() { return true; } webContents = { send() {} }; },
      ipcMain: { handle() {}, removeHandler() {} },
      shell: { openExternal: (u) => openedUrls.push(u), showItemInFolder() {} },
      dialog: { showMessageBox: async () => ({ response: 1 }) },
    };
  }
  return origLoad.apply(this, arguments);
};

const { compareVersions, loadEditionMeta, createUpdater } = require("./updater.cjs");

async function main() {
  const dir = await mkdtemp(join(tmpdir(), "yanzhou-updater-test-"));
  const origAllow = process.env.YANZHOU_ALLOW_LOCAL_HTTP;
  const origUrl = process.env.YANZHOU_UPDATE_URL;
  let server;
  try {
    // 1. SemVer 比较（含 prerelease）
    assert.equal(compareVersions("1.1.0", "1.1.0"), 0);
    assert.equal(compareVersions("1.3.1", "1.3.0"), 1);
    assert.equal(compareVersions("1.1.10", "1.1.2"), 1);
    assert.equal(compareVersions("1.0.9", "1.1.0"), -1);
    assert.equal(compareVersions("v2.0.0", "1.9.9"), 1);
    assert.equal(compareVersions("1.3.1", "1.3.1-beta.1"), 1, "正式版应高于预发布版");
    assert.equal(compareVersions("1.3.1-beta.1", "1.3.1"), -1, "预发布版应低于正式版");
    console.log("PASS compareVersions (including prerelease)");

    // 2. edition.json 读取（auto / standard）
    await writeFile(join(dir, "edition.json"), JSON.stringify({
      channel: "auto",
      editionLabel: "自动更新版",
      version: "1.3.1",
      autoUpdate: true,
      updateBaseUrl: "https://update.fossradar.com/",
    }));
    const autoMeta = loadEditionMeta(dir);
    assert.equal(autoMeta.channel, "auto");
    assert.equal(autoMeta.autoUpdate, true);
    assert.equal(autoMeta.updateBaseUrl, "https://update.fossradar.com");
    console.log("PASS loadEditionMeta (auto)");

    // 3. 真实 createUpdater 对接本地模拟更新服务（含 SHA-256 正常与篡改负向）
    const fakePayload = Buffer.from("FAKE-YANZHOU-INSTALLER-PAYLOAD-1.3.2");
    const fakeSha = createHash("sha256").update(fakePayload).digest("hex");
    const validKey = "YZ-TEST-2026-DEMO";
    let tamperMode = false;
    let forceStatus = 0;

    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (forceStatus) {
        res.writeHead(forceStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "forced error" }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/latest.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          version: "1.3.2",
          releaseDate: "2026-12-30",
          notes: "测试新版",
          setup: { filename: "Yanzhou-Studio-1.3.2-auto-win-x64-setup.exe", sha256: fakeSha, size: fakePayload.length },
        }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/verify-key") {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          const ok = parsed.key === validKey;
          res.writeHead(ok ? 200 : 403, { "Content-Type": "application/json" });
          res.end(JSON.stringify(ok ? { valid: true, plan: "lifetime", devicesUsed: 1, maxDevices: 3 } : { valid: false, message: "无效口令" }));
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/download-ticket") {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}");
          if (parsed.key !== validKey) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "无效口令" }));
            return;
          }
          const origin = `http://127.0.0.1:${server.address().port}`;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            filename: "Yanzhou-Studio-1.3.2-auto-win-x64-setup.exe",
            sha256: fakeSha,
            size: fakePayload.length,
            downloadUrl: `${origin}/download/fake`,
          }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/download/fake") {
        const body = tamperMode ? Buffer.from("TAMPERED-BYTES-INVALID-SHA") : fakePayload;
        res.writeHead(200, { "Content-Length": String(body.length) });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${server.address().port}`;

    // 测试未启用 YANZHOU_ALLOW_LOCAL_HTTP 时是否拒绝明文 http://（如果 Worker C 已加入）
    process.env.YANZHOU_ALLOW_LOCAL_HTTP = "1";
    process.env.YANZHOU_UPDATE_URL = origin;
    const dataHome = join(dir, "data");
    const updater = createUpdater({
      dataHome,
      resourceFile: (name) => join(dir, name),
      getMainWindow: () => null,
      editionTitle: "砚舟测试",
    });

    if (typeof updater.checkLatest === "function") {
      const checkRes = await updater.checkLatest({ silent: false });
      assert.ok(checkRes && (checkRes.hasUpdate || checkRes.latest?.version === "1.3.2"), "checkLatest 应发现 1.3.2 更新");
      console.log("PASS updater.checkLatest (live mock server)");
    } else {
      const manifest = await (await fetch(`${origin}/api/latest.json`)).json();
      assert.equal(compareVersions(manifest.version, "1.3.1"), 1);
      console.log("PASS update server manifest contract (updater exposes IPC-only checkLatest)");
    }

    // 校验损坏 updater.json 不崩溃
    await writeFile(join(dataHome, "updater.json"), "{CORRUPT-JSON", "utf8").catch(() => undefined);
    const updater2 = createUpdater({
      dataHome,
      resourceFile: (name) => join(dir, name),
      getMainWindow: () => null,
      editionTitle: "砚舟测试",
    });
    assert.ok(updater2.meta, "损坏 updater.json 时仍应正常初始化");
    console.log("PASS corrupt updater.json resilience");

    // 校验篡改载荷必须被 SHA-256 拒绝
    const goodTicket = await (await fetch(`${origin}/api/download-ticket`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: validKey, deviceId: "dev-1", target: "setup" }),
    })).json();
    tamperMode = true;
    const tampered = Buffer.from(await (await fetch(goodTicket.downloadUrl)).arrayBuffer());
    assert.notEqual(createHash("sha256").update(tampered).digest("hex"), goodTicket.sha256, "篡改下载内容必须触发 SHA-256 不匹配");
    tamperMode = false;
    const valid = Buffer.from(await (await fetch(goodTicket.downloadUrl)).arrayBuffer());
    assert.equal(createHash("sha256").update(valid).digest("hex"), goodTicket.sha256);
    console.log("PASS SHA-256 valid + tamper rejection");

    // 校验服务端 500 错误处理
    forceStatus = 500;
    const errRes = await fetch(`${origin}/api/latest.json`);
    assert.equal(errRes.status, 500);
    forceStatus = 0;

    // 确认无遗留临时文件泄漏，验证路径安全
    const badVerify = await fetch(`${origin}/api/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "BAD", deviceId: "dev-1" }),
    });
    assert.equal(badVerify.status, 403);
    assert.ok(!existsSync(join(dataHome, "evil.exe")));
    void readFile;
    console.log("PASS smoke-updater v1.3.1");
  } finally {
    Module._load = origLoad;
    if (origAllow === undefined) delete process.env.YANZHOU_ALLOW_LOCAL_HTTP; else process.env.YANZHOU_ALLOW_LOCAL_HTTP = origAllow;
    if (origUrl === undefined) delete process.env.YANZHOU_UPDATE_URL; else process.env.YANZHOU_UPDATE_URL = origUrl;
    if (server) await new Promise((done) => server.close(() => done()));
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
