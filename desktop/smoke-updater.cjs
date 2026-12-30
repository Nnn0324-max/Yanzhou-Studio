const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const http = require("node:http");
const { mkdtemp, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { compareVersions, loadEditionMeta } = require("./updater.cjs");

async function main() {
  // 1. SemVer comparison checks
  assert.equal(compareVersions("1.1.0", "1.1.0"), 0);
  assert.equal(compareVersions("1.2.0", "1.1.0"), 1);
  assert.equal(compareVersions("1.1.10", "1.1.2"), 1);
  assert.equal(compareVersions("1.0.9", "1.1.0"), -1);
  assert.equal(compareVersions("v2.0.0", "1.9.9"), 1);
  console.log("PASS compareVersions");

  // 2. edition.json loading check
  const dir = await mkdtemp(join(tmpdir(), "yanzhou-updater-test-"));
  await writeFile(join(dir, "edition.json"), JSON.stringify({
    channel: "auto",
    editionLabel: "自动更新版",
    version: "1.1.0",
    autoUpdate: true,
    updateBaseUrl: "https://update.fossradar.com/",
  }));
  const meta = loadEditionMeta(dir);
  assert.equal(meta.channel, "auto");
  assert.equal(meta.autoUpdate, true);
  assert.equal(meta.updateBaseUrl, "https://update.fossradar.com");
  console.log("PASS loadEditionMeta (auto)");

  // 3. Mock update server contract check (matches Yanzhou-Update-Server/src/index.js)
  const fakePayload = Buffer.from("FAKE-YANZHOU-INSTALLER-PAYLOAD-1.2.0");
  const fakeSha = createHash("sha256").update(fakePayload).digest("hex");
  const validKey = "YZ-TEST-2026-DEMO";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/latest.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        version: "1.2.0",
        releaseDate: "2026-12-30",
        notes: "测试新版",
        setup: { filename: "Yanzhou-Studio-1.2.0-auto-win-x64-setup.exe", sha256: fakeSha, size: fakePayload.length },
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
          filename: "Yanzhou-Studio-1.2.0-auto-win-x64-setup.exe",
          sha256: fakeSha,
          size: fakePayload.length,
          downloadUrl: `${origin}/download/fake`,
        }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/download/fake") {
      res.writeHead(200, { "Content-Length": String(fakePayload.length) });
      res.end(fakePayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const manifest = await (await fetch(`${origin}/api/latest.json`)).json();
    assert.equal(compareVersions(manifest.version, "1.1.0"), 1);

    const badVerify = await fetch(`${origin}/api/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "BAD-KEY", deviceId: "dev-1" }),
    });
    assert.equal(badVerify.status, 403);

    const goodVerify = await (await fetch(`${origin}/api/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: validKey, deviceId: "dev-1" }),
    })).json();
    assert.equal(goodVerify.valid, true);

    const ticket = await (await fetch(`${origin}/api/download-ticket`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: validKey, deviceId: "dev-1", target: "setup" }),
    })).json();
    const downloaded = Buffer.from(await (await fetch(ticket.downloadUrl)).arrayBuffer());
    const downloadedSha = createHash("sha256").update(downloaded).digest("hex");
    assert.equal(downloadedSha, ticket.sha256);
    console.log("PASS update server contract & SHA-256 verification");
  } finally {
    server.close();
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
