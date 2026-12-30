const { spawn } = require("node:child_process");
const { copyFile } = require("node:fs/promises");
const { basename, resolve } = require("node:path");
const builderUtil = require("builder-util");

// app-builder-lib 26.13.1 imports this helper, but pins builder-util 26.13.0,
// which only ships the older helper without captured compiler output.
if (!builderUtil.spawnAndWriteWithOutput) {
  builderUtil.spawnAndWriteWithOutput = (program, args, input, options) => new Promise((resolveProcess, reject) => {
    const child = spawn(program, args, { ...options, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (line) => { stdout += line; });
    child.stderr.setEncoding("utf8").on("data", (line) => { stderr += line; });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolveProcess({ stdout, stderr });
      else reject(new Error(`NSIS failed (${code})\n${stdout}\n${stderr}`));
    });
    child.stdin.end(input);
  });
}

// Local recovery when an installer retry uses the same already-archived app directory.
const cachedArchive = process.env.YANZHOU_PREBUILT_ARCHIVE;
if (cachedArchive) {
  const archive = require("app-builder-lib/out/targets/archive");
  const run = archive.archive;
  archive.archive = async (format, target, appDirectory, options) => {
    if (format === "7z" && basename(target) === basename(cachedArchive)) {
      if (resolve(target) !== resolve(cachedArchive)) await copyFile(cachedArchive, target);
      return target;
    }
    return run(format, target, appDirectory, options);
  };
}

require("electron-builder/cli.js");
