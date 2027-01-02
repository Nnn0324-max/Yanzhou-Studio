const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const stageArg = process.argv[2];
if (!stageArg) throw new Error("Usage: node desktop/prepare-package.cjs <stageDir> [standard|auto] [version] [updateBaseUrl]");
const stage = path.resolve(stageArg);
const rawChannel = String(process.argv[3] || process.env.YANZHOU_EDITION || "standard").trim().toLowerCase();
if (rawChannel !== "standard" && rawChannel !== "auto") {
  throw new Error(`Invalid edition channel "${rawChannel}". Expected "standard" or "auto".`);
}
const channel = rawChannel;
const appVersion = String(process.argv[4] || process.env.YANZHOU_VERSION || "1.3.1").trim();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(appVersion)) {
  throw new Error(`Invalid app version "${appVersion}". Expected semver format (e.g. 1.3.1).`);
}
const rawUpdateBaseUrl = String(process.argv[5] || process.env.YANZHOU_UPDATE_URL || (channel === "auto" ? "https://update.fossradar.com" : "")).trim().replace(/\/+$/, "");
if (channel === "auto") {
  let parsed;
  try {
    parsed = new URL(rawUpdateBaseUrl);
  } catch {
    throw new Error(`Invalid updateBaseUrl "${rawUpdateBaseUrl}" for auto edition.`);
  }
  const allowLocalHttp = process.env.YANZHOU_ALLOW_LOCAL_HTTP === "1"
    && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (parsed.protocol !== "https:" && !allowLocalHttp) {
    throw new Error(`updateBaseUrl for auto edition must use https:// (got "${rawUpdateBaseUrl}").`);
  }
}
const updateBaseUrl = channel === "auto" ? rawUpdateBaseUrl : "";

// Fail fast if required build outputs or runtime assets are missing.
for (const pkg of ["cli", "core", "production-core", "studio"]) {
  const distDir = path.join(root, "packages", pkg, "dist");
  if (!fs.existsSync(distDir)) {
    throw new Error(`Missing build output directory: ${distDir}. Run pnpm build first.`);
  }
}
for (const asset of ["genres", "skills"]) {
  const assetDir = path.join(root, "packages", "core", asset);
  if (!fs.existsSync(assetDir)) {
    throw new Error(`Missing required core runtime asset directory: ${assetDir}`);
  }
}

const workspaceCli = path.join(root, "packages", "cli");
const packageEntries = new Map();
const candidates = new Map();

function resolvePackage(from, name) {
  for (let folder = from; ; folder = path.dirname(folder)) {
    const candidate = path.join(folder, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (folder === path.dirname(folder)) return undefined;
  }
}

function loadPackage(folder) {
  if (packageEntries.has(folder)) return packageEntries.get(folder);
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  const dependencies = new Map();
  const entry = { manifest, dependencies };
  packageEntries.set(folder, entry);
  const required = manifest.name === "@actalk/inkos-studio"
    ? Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => ["@actalk/inkos-core", "@yanzhou/production-core", "@hono/node-server", "hono"].includes(name)))
    : manifest.dependencies ?? {};
  const all = { ...manifest.peerDependencies, ...required, ...manifest.optionalDependencies };
  for (const name of Object.keys(all)) {
    const target = resolvePackage(folder, name);
    if (!target) {
      if (name in required && !(name in (manifest.optionalDependencies ?? {}))) throw new Error(`Missing ${name} required by ${manifest.name}`);
      continue;
    }
    dependencies.set(name, target);
    if (!candidates.has(name)) candidates.set(name, new Set());
    candidates.get(name).add(target);
    loadPackage(target);
  }
  return entry;
}

function workspaceFiles(source, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of ["dist", "genres", "skills", "package.json"]) {
    const from = path.join(source, name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dest, name), { recursive: true });
  }
}

const cli = loadPackage(workspaceCli);
const rootModules = new Map(cli.dependencies);
for (const [name, versions] of candidates) {
  if (versions.size === 1 && !rootModules.has(name)) rootModules.set(name, versions.values().next().value);
}

function placePackage(folder, destination, inherited) {
  if (folder.startsWith(`${root}${path.sep}packages${path.sep}`)) workspaceFiles(folder, destination);
  else fs.cpSync(folder, destination, { recursive: true, filter: (source) => path.basename(source) !== "node_modules" });
  const { dependencies } = packageEntries.get(folder);
  const local = new Map(inherited);
  const nested = new Map();
  for (const [name, target] of dependencies) {
    if (local.get(name) === target) continue;
    local.set(name, target);
    nested.set(name, target);
  }
  for (const [name, target] of nested) placePackage(target, path.join(destination, "node_modules", name), local);
}

workspaceFiles(workspaceCli, stage);
for (const [name, folder] of rootModules) placePackage(folder, path.join(stage, "node_modules", name), rootModules);
const manifest = path.join(stage, "package.json");
const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
Object.assign(pkg, {
  name: "yanzhou-studio",
  version: appVersion,
  main: "main.cjs",
  description: "Yanzhou Studio for Windows, based on InkOS",
  author: "Yanzhou Studio contributors; upstream InkOS contributors",
});
delete pkg.devDependencies;
delete pkg.scripts;
delete pkg.bin;
fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2));
const editionMeta = {
  channel,
  editionLabel: channel === "auto" ? "自动更新版" : "单版买断版",
  version: appVersion,
  autoUpdate: channel === "auto",
  updateBaseUrl: channel === "auto" ? updateBaseUrl : "",
};
fs.writeFileSync(path.join(stage, "edition.json"), JSON.stringify(editionMeta, null, 2));
for (const file of ["main.cjs", "preload.cjs", "local-agent.cjs", "local-agent-presets.cjs", "mcp-server.cjs", "updater.cjs", "preload-updater.cjs", "updater-ui.html", "快速上手.txt", "icon.ico"]) {
  fs.copyFileSync(path.join(__dirname, file), path.join(stage, file));
}
fs.copyFileSync(path.join(root, "LICENSE"), path.join(stage, "LICENSE"));

const notices = new Map();
const visited = new Set();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
function readTextSafely(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    return utf8Decoder.decode(buffer);
  } catch (error) {
    return `(Unable to read license file: ${error && error.message ? error.message : String(error)})`;
  }
}
function inspect(folder) {
  if (!fs.existsSync(folder)) return;
  let real;
  try {
    real = fs.realpathSync(folder);
  } catch {
    return;
  }
  if (visited.has(real)) return;
  visited.add(real);
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  const metadata = path.join(folder, "package.json");
  if (fs.existsSync(metadata)) {
    try {
      const pkgManifest = JSON.parse(readTextSafely(metadata));
      if (pkgManifest.name && pkgManifest.version) {
        const files = entries.filter((entry) => entry.isFile() && /^(licen[cs]e|copying|copyright|notice)([._-]|$)/i.test(entry.name));
        const text = files.map((entry) => `\n${entry.name}\n${readTextSafely(path.join(folder, entry.name))}`);
        notices.set(`${pkgManifest.name}@${pkgManifest.version}`, `${pkgManifest.license ?? "See upstream package"}\n${text.join("\n")}`);
      }
    } catch {
      // Skip malformed package.json while collecting third-party notices.
    }
  }
  for (const entry of entries) {
    if ((entry.name === "node_modules" || entry.name === ".pnpm" || entry.name.startsWith("@")) && !entry.isSymbolicLink()) inspect(path.join(folder, entry.name));
    else if (entry.isDirectory() && ["node_modules", ".pnpm"].includes(path.basename(folder))) inspect(path.join(folder, entry.name));
  }
}
inspect(path.join(stage, "node_modules"));
inspect(path.join(root, "node_modules"));
inspect(path.join(__dirname, "node_modules"));
const notice = Array.from(notices).sort(([a], [b]) => a.localeCompare(b)).map(([name, text]) => `\n--- ${name} ---\n${text}`).join("\n");
fs.writeFileSync(path.join(stage, "THIRD-PARTY-NOTICES.txt"), `Dependencies used to build or run Yanzhou Studio. Electron and Chromium also include separate notices in the application directory.\n${notice}`);
