const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdir, mkdtemp, readFile, readdir, writeFile } = require("node:fs/promises");
const { dirname, join, resolve } = require("node:path");
const { chromium } = require("../packages/studio/node_modules/@playwright/test");

async function launch(executable, data) {
  await mkdir(data, { recursive: true });
  const child = spawn(executable, ["--remote-debugging-port=0", `--data-dir=${data}`], {
    cwd: dirname(executable), windowsHide: false, stdio: ["ignore", "ignore", "pipe"],
  });
  const endpoint = await new Promise((done, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error(`Electron DevTools did not start: ${log}`)), 30000);
    child.once("error", reject);
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Electron exited ${code}: ${log}`)); });
    child.stderr.on("data", (chunk) => {
      log += chunk.toString();
      const match = log.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); done(match[1]); }
    });
  }).catch((error) => { child.kill(); throw error; });
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 30000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 30000 });
  return { page, stop: async () => { await page.close().catch(() => {}); await browser.close().catch(() => {}); } };
}

async function checkSingleInstance(executable, data) {
  const second = spawn(executable, [`--data-dir=${data}`], { cwd: dirname(executable), windowsHide: true, stdio: "ignore" });
  await new Promise((done, reject) => {
    const timeout = setTimeout(() => { second.kill(); reject(new Error("Second instance did not close")); }, 12000);
    second.once("error", (error) => { clearTimeout(timeout); reject(error); });
    second.once("exit", () => { clearTimeout(timeout); done(); });
  });
}

async function main() {
  const executablePath = resolve(process.argv[2]);
  const output = resolve(process.argv[3]);
  const dir = await mkdtemp(join(output, "验证 中文 空格-"));
  const data = join(dir, "应用数据 中文");
  let app = await launch(executablePath, data);
  let page = app.page;
  page.on("pageerror", (error) => console.error("RENDERER", error.message));
  try {
    await page.getByRole("heading", { name: "砚舟小说工作台" }).waitFor({ timeout: 15000 });
    const url = new URL(page.url());
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal((await fetch(new URL("/api/v1/project", url))).status, 403);
    console.log("PASS first-run Chinese window and authenticated loopback");
    await checkSingleInstance(executablePath, data);
    console.log("PASS second process exits and existing workspace stays open");

    await page.getByRole("button", { name: "模型设置" }).click();
    await page.getByText("配置 DeepSeek", { exact: true }).waitFor();
    await page.getByText("本机 Agent · 高级设置", { exact: true }).click();
    await page.locator("select").filter({ has: page.locator('option[value="acp"]') }).waitFor();
    await page.getByRole("button", { name: "模型设置" }).click();
    await page.getByRole("button", { name: "免密钥演练" }).click();
    await page.getByRole("heading", { name: "演练·退潮收信人" }).waitFor();
    await page.getByText("查看小说规划", { exact: true }).waitFor();
    await page.getByRole("button", { name: "生成下一章并审阅" }).click();
    await page.getByText("模拟审阅通过。", { exact: false }).waitFor();
    await page.getByRole("button", { name: "修订最新章" }).click();
    await page.waitForFunction(async () => {
      const payload = await fetch("/api/v1/desktop/guided").then((response) => response.json());
      if (payload.job?.status === "error") throw Error(payload.job.error);
      return payload.job?.action === "revise" && payload.job?.status === "done";
    });
    await page.getByRole("button", { name: "通过审阅" }).click();
    await page.getByRole("button", { name: "已通过" }).waitFor();
    console.log("PASS local mock plan, write, review, revise and approve");

    for (const [label, filename] of [["导出 TXT", "作品.txt"], ["导出 Word", "作品.docx"]]) {
      const target = join(dir, filename);
      const href = await page.getByRole("link", { name: label }).getAttribute("href");
      const result = await page.evaluate(async (href) => {
        const response = await fetch(href);
        return { status: response.status, bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
      }, href);
      assert.equal(result.status, 200);
      await writeFile(target, Buffer.from(result.bytes));
      const bytes = await readFile(target);
      if (filename.endsWith(".docx")) assert.equal(bytes.subarray(0, 2).toString(), "PK");
      else assert.match(bytes.toString("utf8"), /浅浅的墨痕/);
    }
    console.log("PASS browser downloads TXT and Word to Chinese path");

    await page.getByRole("button", { name: /^第 1 章/ }).click();
    await page.getByRole("button", { name: /编辑/ }).first().click();
    const editor = page.locator(".paper-sheet textarea");
    await editor.waitFor();
    await editor.fill(`${await editor.inputValue()}\n\n自动保存回归验证。`);
    await page.getByText("草稿已自动保存", { exact: true }).waitFor();
    await app.stop();
    const closingUntil = Date.now() + 6000;
    while (Date.now() < closingUntil && await fetch(new URL("/", url)).then(() => true, () => false)) await new Promise((done) => setTimeout(done, 200));
    await assert.rejects(fetch(new URL("/", url)));
    console.log("PASS editor draft saved and loopback closed with app");

    app = await launch(executablePath, data);
    page = app.page;
    await page.getByRole("heading", { name: "砚舟小说工作台" }).waitFor();
    await page.getByRole("button", { name: "演练·退潮收信人" }).click();
    await page.getByRole("button", { name: /^第 1 章/ }).click();
    await page.getByRole("button", { name: /编辑/ }).first().click();
    await page.getByText("已恢复上次编辑草稿", { exact: true }).waitFor();
    assert.match(await page.locator(".paper-sheet textarea").inputValue(), /自动保存回归验证/);
    assert.ok((await readdir(join(data, "作品库", "books"))).length);
    await page.screenshot({ path: join(dir, "重启恢复.png") });
    console.log("PASS reopen and persisted draft recovery");
    console.log(`DATA=${dir}`);
  } finally {
    await app.stop().catch(() => undefined);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
