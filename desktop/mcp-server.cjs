"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { existsSync } = require("node:fs");
const {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { createLocalAgent } = require("./local-agent.cjs");

const MCP_SERVER_NAME = "yanzhou-studio-mcp";
const MCP_SERVER_VERSION = "1.7.0";
const MCP_DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

const JSON_RPC_PARSE_ERROR = -32700;
const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_INTERNAL_ERROR = -32603;
const MCP_RESOURCE_NOT_FOUND = -32002;

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const SENSITIVE_KEYS = new Set([
  "accountid",
  "account_id",
  "email",
  "useremail",
  "user_email",
  "token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "idtoken",
  "id_token",
  "apikey",
  "api_key",
  "secret",
  "authorization",
  "cookie",
]);

const MCP_TOOLS = [
  {
    name: "yanzhou_list_books",
    description: "列出工作区中的全部书籍（读取 books/*/book.json 并统计章节数）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "yanzhou_get_book",
    description: "获取指定书籍的 book.json 配置与 chapters/index.json 章节索引。",
    inputSchema: {
      type: "object",
      properties: { bookId: { type: "string", description: "书籍 ID" } },
      required: ["bookId"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_read_chapter",
    description: "读取指定章节的 Markdown 内容，并返回 SHA-256 哈希用于乐观锁校验。",
    inputSchema: {
      type: "object",
      properties: {
        bookId: { type: "string", description: "书籍 ID" },
        chapterNumber: { type: "integer", minimum: 1, description: "章节序号（从 1 开始）" },
      },
      required: ["bookId", "chapterNumber"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_save_chapter",
    description: "原子写入章节 Markdown，支持可选 expectedHash 乐观锁冲突检测，返回新 SHA-256。",
    inputSchema: {
      type: "object",
      properties: {
        bookId: { type: "string", description: "书籍 ID" },
        chapterNumber: { type: "integer", minimum: 1, description: "章节序号（从 1 开始）" },
        content: { type: "string", description: "章节完整 Markdown 内容" },
        expectedHash: { type: "string", description: "可选：读取时获得的 SHA-256 哈希；不匹配将拒绝覆盖" },
        title: { type: "string", description: "可选：新建章节时的标题" },
      },
      required: ["bookId", "chapterNumber", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_list_truth_files",
    description: "列出 books/<bookId>/story/ 下的设定与真相文件列表（含子目录）。",
    inputSchema: {
      type: "object",
      properties: { bookId: { type: "string", description: "书籍 ID" } },
      required: ["bookId"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_read_truth_file",
    description: "读取 books/<bookId>/story/ 下的指定文件（严格路径校验，禁止路径穿越）。",
    inputSchema: {
      type: "object",
      properties: {
        bookId: { type: "string", description: "书籍 ID" },
        fileName: { type: "string", description: "相对于 story/ 的文件路径" },
      },
      required: ["bookId", "fileName"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_save_truth_file",
    description: "原子写入 books/<bookId>/story/ 下的指定文件（严格路径校验，禁止路径穿越）。",
    inputSchema: {
      type: "object",
      properties: {
        bookId: { type: "string", description: "书籍 ID" },
        fileName: { type: "string", description: "相对于 story/ 的文件路径" },
        content: { type: "string", description: "文件完整文本内容" },
      },
      required: ["bookId", "fileName", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_list_tasks",
    description: "列出工作区中已持久化的创作任务快照（.inkos/tasks）。",
    inputSchema: {
      type: "object",
      properties: {
        bookId: { type: "string", description: "可选：仅过滤指定书籍的任务" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "可选：返回数量上限，默认 50" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_get_task",
    description: "按 taskId（execution.id 或 sessionId）获取单个创作任务快照详情。",
    inputSchema: {
      type: "object",
      properties: { taskId: { type: "string", description: "任务 ID 或会话 ID" } },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_local_agent_discover",
    description: "探测本机已安装的 Local Agent 内核（DSH/OpenCode/Codex/Antigravity/Claude/Gemini 等）。",
    inputSchema: {
      type: "object",
      properties: { refresh: { type: "boolean", description: "是否强制刷新缓存" } },
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_local_agent_status",
    description: "获取当前启用的 Local Agent 状态、能力、模型列表与思考强度选项。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "yanzhou_local_agent_configure",
    description: "配置当前启用的 Local Agent 内核（preset、mode、model）。",
    inputSchema: {
      type: "object",
      properties: {
        preset: { type: "string", description: "内核预设 ID" },
        mode: { type: "string", description: "调用模式（cli / acp / app-server）" },
        model: { type: "string", description: "可选：模型 ID" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_local_agent_quota",
    description: "获取脱敏后的真实额度/用量快照（严格剥离 accountId/email/token 等凭据字段）。",
    inputSchema: {
      type: "object",
      properties: { refresh: { type: "boolean", description: "是否强制刷新额度" } },
      additionalProperties: false,
    },
  },
  {
    name: "yanzhou_local_agent_run",
    description: "通过当前启用的 Local Agent 内核执行一次提示词请求并返回完整结构化结果。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "要发送给本机 Agent 的提示词" },
        model: { type: "string", description: "可选：覆盖模型 ID" },
        reasoningEffort: { type: "string", description: "可选：思考强度选项" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 600000, description: "可选：超时毫秒数" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
];

const MCP_RESOURCES = [
  { uri: "yanzhou://books", name: "Books List", description: "工作区中全部书籍摘要与章节统计。", mimeType: "application/json" },
  { uri: "yanzhou://local-agent/status", name: "Local Agent Status", description: "当前本机 Agent 内核状态、能力与脱敏额度快照。", mimeType: "application/json" },
  { uri: "yanzhou://tasks", name: "Studio Tasks", description: "工作区持久化的创作任务快照列表。", mimeType: "application/json" },
];

const MCP_RESOURCE_TEMPLATES = [
  { uriTemplate: "yanzhou://books/{bookId}", name: "Book Detail", description: "指定书籍的配置与章节索引。", mimeType: "application/json" },
  { uriTemplate: "yanzhou://books/{bookId}/chapters/{chapterNumber}", name: "Chapter Markdown", description: "指定章节的 Markdown 正文。", mimeType: "text/markdown" },
  { uriTemplate: "yanzhou://books/{bookId}/truth/{fileName}", name: "Truth File", description: "书籍 story/ 目录下的设定与真相文件。", mimeType: "text/markdown" },
];

const MCP_PROMPTS = [
  {
    name: "polish-chapter",
    description: "润色指定章节的文笔、节奏与画面感，保持原有剧情和人设不变。",
    arguments: [
      { name: "bookId", description: "书籍 ID", required: true },
      { name: "chapterNumber", description: "章节序号", required: true },
      { name: "style", description: "可选：目标文风", required: false },
    ],
  },
  {
    name: "continue-chapter",
    description: "结合当前书籍设定与最新章节上下文，生成下一章续写指令。",
    arguments: [
      { name: "bookId", description: "书籍 ID", required: true },
      { name: "instruction", description: "可选：本章节剧情要点或创作指令", required: false },
    ],
  },
  {
    name: "check-consistency",
    description: "对照书籍设定与真相文件，核查指定章节的人物、时间线、伏笔与世界观一致性。",
    arguments: [
      { name: "bookId", description: "书籍 ID", required: true },
      { name: "chapterNumber", description: "章节序号", required: true },
    ],
  },
];

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isSafeBookId(bookId) {
  if (typeof bookId !== "string") return false;
  const trimmed = bookId.trim();
  if (!trimmed || trimmed !== bookId) return false;
  if (trimmed.length > 128) return false;
  if (trimmed === "." || trimmed === "..") return false;
  if (/[\\/\0:*?"<>|]/.test(trimmed)) return false;
  if (trimmed.includes("..")) return false;
  if (WINDOWS_RESERVED_RE.test(trimmed)) return false;
  return true;
}

function sha256Hex(content) {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

function sanitizeValue(value) {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item));
  if (!isRecord(value)) return value;
  const clean = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) continue;
    clean[key] = sanitizeValue(entry);
  }
  return clean;
}

function sanitizeQuota(raw) {
  if (!isRecord(raw)) return { supported: false, reason: "内核未提供" };
  return sanitizeValue(raw);
}

function sanitizeStatus(status) {
  if (!status) return { configured: false, available: false };
  const clean = sanitizeValue(status);
  if ("quota" in clean) clean.quota = sanitizeQuota(clean.quota);
  return clean;
}

function rpcOk(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message, data) {
  return {
    jsonrpc: "2.0",
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function toolJson(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function toolError(message, code, extra) {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: message, code, ...(extra || {}) }, null, 2) }],
  };
}

function parsePositiveInt(value) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
  }
  return null;
}

function safeBookDir(root, bookId) {
  if (!isSafeBookId(bookId)) {
    return { ok: false, message: `Invalid bookId: ${String(bookId ?? "")}` };
  }
  const booksRoot = path.resolve(root, "books");
  const bookDir = path.resolve(booksRoot, bookId);
  const rel = path.relative(booksRoot, bookDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, message: `Book path escapes workspace: ${bookId}` };
  }
  return { ok: true, bookId, dir: bookDir };
}

function resolveContainedTruthPath(bookDir, rawFileName) {
  if (typeof rawFileName !== "string") {
    return { ok: false, message: "fileName must be a string" };
  }
  const normalizedInput = rawFileName.trim().replace(/\\/g, "/");
  if (
    !normalizedInput
    || normalizedInput.includes("\0")
    || normalizedInput.startsWith("/")
    || /^[A-Za-z]:/.test(normalizedInput)
    || path.isAbsolute(normalizedInput)
    || normalizedInput.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    return { ok: false, message: `Invalid or unsafe truth file path: ${rawFileName}` };
  }
  const storyDir = path.resolve(bookDir, "story");
  const fullPath = path.resolve(storyDir, normalizedInput);
  const rel = path.relative(storyDir, fullPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, message: `Truth file path escapes story directory: ${rawFileName}` };
  }
  return { ok: true, fileName: rel.replace(/\\/g, "/"), fullPath };
}

async function atomicWriteTextFile(filePath, content) {
  const dir = path.resolve(filePath, "..");
  await mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(tempPath, content, "utf-8");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rename(tempPath, filePath);
        renamed = true;
        return;
      } catch (error) {
        const code = error && error.code;
        const retryable = code === "EBUSY" || code === "EPERM" || code === "EACCES";
        if (!retryable || attempt === 4) throw error;
        await new Promise((res) => setTimeout(res, 20 * (attempt + 1)));
      }
    }
  } finally {
    if (!renamed) {
      await unlink(tempPath).catch(() => undefined);
    }
  }
}

async function readJsonFile(filePath) {
  try {
    const raw = await readFile(filePath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseChapterNumberFromFilename(fileName) {
  const match = fileName.match(/^(\d+)(?:[_-].*)?\.md$/i);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

async function listChapterFiles(bookDir) {
  const chaptersDir = path.join(bookDir, "chapters");
  let entries;
  try {
    entries = await readdir(chaptersDir);
  } catch {
    return [];
  }
  const results = [];
  for (const name of entries) {
    const num = parseChapterNumberFromFilename(name);
    if (num === null) continue;
    results.push({ number: num, filename: name, fullPath: path.join(chaptersDir, name) });
  }
  results.sort((a, b) => a.number - b.number || a.filename.localeCompare(b.filename));
  return results;
}

async function findChapterFile(bookDir, chapterNumber) {
  const chaptersDir = path.join(bookDir, "chapters");
  let entries;
  try {
    entries = await readdir(chaptersDir);
  } catch {
    return null;
  }
  const padded = String(chapterNumber).padStart(4, "0");
  const exactPadded = entries.find((f) => f.startsWith(padded) && f.endsWith(".md") && parseChapterNumberFromFilename(f) === chapterNumber);
  if (exactPadded) return { filename: exactPadded, fullPath: path.join(chaptersDir, exactPadded) };
  const numericMatch = entries.find((f) => f.endsWith(".md") && parseChapterNumberFromFilename(f) === chapterNumber);
  if (numericMatch) return { filename: numericMatch, fullPath: path.join(chaptersDir, numericMatch) };
  return null;
}

function sanitizeFilenameSegment(input) {
  return String(input)
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

async function listBooksData(root) {
  const booksDir = path.join(root, "books");
  let entries;
  try {
    entries = await readdir(booksDir);
  } catch {
    return [];
  }
  const books = [];
  for (const entry of entries.sort()) {
    if (!isSafeBookId(entry)) continue;
    const bookDir = path.join(booksDir, entry);
    const bookJson = await readJsonFile(path.join(bookDir, "book.json"));
    if (!bookJson) continue;
    const chapters = await listChapterFiles(bookDir);
    const uniqueChapterCount = new Set(chapters.map((c) => c.number)).size;
    books.push({
      id: entry,
      title: typeof bookJson.title === "string" ? bookJson.title : entry,
      genre: typeof bookJson.genre === "string" ? bookJson.genre : undefined,
      status: typeof bookJson.status === "string" ? bookJson.status : undefined,
      language: typeof bookJson.language === "string" ? bookJson.language : undefined,
      chapterCount: uniqueChapterCount,
      updatedAt: typeof bookJson.updatedAt === "string" ? bookJson.updatedAt : undefined,
      book: bookJson,
    });
  }
  return books;
}

async function getBookData(root, bookId) {
  const check = safeBookDir(root, bookId);
  if (!check.ok) return null;
  const book = await readJsonFile(path.join(check.dir, "book.json"));
  if (!book) return null;
  const index = await readJsonFile(path.join(check.dir, "chapters", "index.json"));
  const chapterFiles = await listChapterFiles(check.dir);
  const chapters = Array.isArray(index) && index.length > 0
    ? index
    : chapterFiles.map((item) => ({
        number: item.number,
        filename: item.filename,
        title: item.filename.replace(/^\d+[_-]?/, "").replace(/\.md$/i, "") || `第${item.number}章`,
      }));
  return {
    id: check.bookId,
    book,
    chapters,
    chapterFiles: chapterFiles.map((c) => ({ number: c.number, filename: c.filename })),
  };
}

async function listTruthFilesRecursive(storyDir, currentDir = storyDir) {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "snapshots" || entry.name === "versions") continue;
      results.push(...await listTruthFilesRecursive(storyDir, fullPath));
    } else if (entry.isFile()) {
      const info = await stat(fullPath).catch(() => null);
      const rel = path.relative(storyDir, fullPath).replace(/\\/g, "/");
      results.push({
        path: rel,
        size: info ? info.size : 0,
        updatedAt: (info && info.mtime ? info.mtime : new Date(0)).toISOString(),
      });
    }
  }
  return results;
}

async function listTaskSnapshots(root) {
  const dir = path.join(root, ".inkos", "tasks");
  let files;
  try {
    files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if (error && error.code === "ENOENT") return { snapshots: [], errors: [] };
    throw error;
  }
  const snapshots = [];
  const errors = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, file), "utf-8"));
      if (
        isRecord(parsed)
        && parsed.version === 1
        && typeof parsed.sessionId === "string"
        && typeof parsed.requestedIntent === "string"
        && typeof parsed.updatedAt === "number"
        && isRecord(parsed.execution)
        && typeof parsed.execution.id === "string"
      ) {
        snapshots.push(parsed);
      } else {
        errors.push({ file, error: "任务快照格式无效或版本不受支持" });
      }
    } catch (error) {
      errors.push({ file, error: error instanceof Error ? error.message : String(error) });
    }
  }
  snapshots.sort((a, b) => b.updatedAt - a.updatedAt);
  return { snapshots, errors };
}

async function handleToolCall(name, args, deps) {
  const { root, localAgent } = deps;

  switch (name) {
    case "yanzhou_list_books": {
      const books = await listBooksData(root);
      return toolJson({ count: books.length, books });
    }

    case "yanzhou_get_book": {
      const check = safeBookDir(root, args.bookId);
      if (!check.ok) return toolError(check.message, "INVALID_BOOK_ID");
      const data = await getBookData(root, check.bookId);
      if (!data) return toolError(`Book not found: ${check.bookId}`, "BOOK_NOT_FOUND");
      return toolJson(data);
    }

    case "yanzhou_read_chapter": {
      const check = safeBookDir(root, args.bookId);
      if (!check.ok) return toolError(check.message, "INVALID_BOOK_ID");
      const chapterNumber = parsePositiveInt(args.chapterNumber);
      if (chapterNumber === null) return toolError("chapterNumber must be a positive integer", "INVALID_CHAPTER_NUMBER");
      const found = await findChapterFile(check.dir, chapterNumber);
      if (!found) return toolError(`Chapter ${chapterNumber} not found in book ${check.bookId}`, "CHAPTER_NOT_FOUND");
      const content = await readFile(found.fullPath, "utf-8");
      return toolJson({
        bookId: check.bookId,
        chapterNumber,
        filename: found.filename,
        content,
        sha256: sha256Hex(content),
        chars: content.length,
      });
    }

    case "yanzhou_save_chapter": {
      const check = safeBookDir(root, args.bookId);
      if (!check.ok) return toolError(check.message, "INVALID_BOOK_ID");
      const chapterNumber = parsePositiveInt(args.chapterNumber);
      if (chapterNumber === null) return toolError("chapterNumber must be a positive integer", "INVALID_CHAPTER_NUMBER");
      if (typeof args.content !== "string") return toolError("content must be a string", "INVALID_CONTENT");
      if (!existsSync(path.join(check.dir, "book.json"))) {
        return toolError(`Book not found: ${check.bookId}`, "BOOK_NOT_FOUND");
      }

      const expectedHash = typeof args.expectedHash === "string" && args.expectedHash.trim()
        ? args.expectedHash.trim().toLowerCase()
        : undefined;
      const existing = await findChapterFile(check.dir, chapterNumber);
      if (expectedHash && existing) {
        const currentContent = await readFile(existing.fullPath, "utf-8");
        const currentHash = sha256Hex(currentContent);
        if (currentHash.toLowerCase() !== expectedHash) {
          return toolError(
            `Chapter conflict: expected SHA-256 ${expectedHash}, but current SHA-256 is ${currentHash}`,
            "CHAPTER_CONFLICT",
            { currentHash, expectedHash, filename: existing.filename },
          );
        }
      }

      const padded = String(chapterNumber).padStart(4, "0");
      const rawTitle = typeof args.title === "string" ? sanitizeFilenameSegment(args.title) : "";
      const filename = existing ? existing.filename : (rawTitle ? `${padded}_${rawTitle}.md` : `${padded}.md`);
      await atomicWriteTextFile(path.join(check.dir, "chapters", filename), args.content);

      const sha256 = sha256Hex(args.content);
      const indexPath = path.join(check.dir, "chapters", "index.json");
      const existingIndex = await readJsonFile(indexPath);
      const now = new Date().toISOString();
      const wordCount = args.content.replace(/\s+/g, "").length;
      if (Array.isArray(existingIndex)) {
        const idx = existingIndex.findIndex((item) => item && item.number === chapterNumber);
        if (idx >= 0) {
          existingIndex[idx] = { ...existingIndex[idx], wordCount, updatedAt: now };
        } else {
          existingIndex.push({
            number: chapterNumber,
            title: rawTitle || `第${chapterNumber}章`,
            status: "ready-for-review",
            wordCount,
            createdAt: now,
            updatedAt: now,
            auditIssues: [],
            lengthWarnings: [],
          });
          existingIndex.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));
        }
        await atomicWriteTextFile(indexPath, JSON.stringify(existingIndex, null, 2));
      }

      return toolJson({
        ok: true,
        bookId: check.bookId,
        chapterNumber,
        filename,
        sha256,
        chars: args.content.length,
        wordCount,
      });
    }

    case "yanzhou_list_truth_files": {
      const check = safeBookDir(root, args.bookId);
      if (!check.ok) return toolError(check.message, "INVALID_BOOK_ID");
      if (!existsSync(check.dir)) return toolError(`Book not found: ${check.bookId}`, "BOOK_NOT_FOUND");
      const files = await listTruthFilesRecursive(path.join(check.dir, "story"));
      return toolJson({ bookId: check.bookId, count: files.length, files });
    }

    case "yanzhou_read_truth_file": {
      const check = safeBookDir(root, args.bookId);
      if (!check.ok) return toolError(check.message, "INVALID_BOOK_ID");
      const resolved = resolveContainedTruthPath(check.dir, args.fileName);
      if (!resolved.ok) return toolError(resolved.message, "INVALID_TRUTH_PATH");
      try {
        const content = await readFile(resolved.fullPath, "utf-8");
        return toolJson({
          bookId: check.bookId,
          fileName: resolved.fileName,
          content,
          sha256: sha256Hex(content),
          chars: content.length,
        });
      } catch (error) {
        if (error && error.code === "ENOENT") {
          return toolError(`Truth file not found: ${resolved.fileName}`, "TRUTH_FILE_NOT_FOUND");
        }
        throw error;
      }
    }

    case "yanzhou_save_truth_file": {
      const check = safeBookDir(root, args.bookId);
      if (!check.ok) return toolError(check.message, "INVALID_BOOK_ID");
      const resolved = resolveContainedTruthPath(check.dir, args.fileName);
      if (!resolved.ok) return toolError(resolved.message, "INVALID_TRUTH_PATH");
      if (typeof args.content !== "string") return toolError("content must be a string", "INVALID_CONTENT");
      if (!existsSync(path.join(check.dir, "book.json"))) {
        return toolError(`Book not found: ${check.bookId}`, "BOOK_NOT_FOUND");
      }
      await atomicWriteTextFile(resolved.fullPath, args.content);
      return toolJson({
        ok: true,
        bookId: check.bookId,
        fileName: resolved.fileName,
        sha256: sha256Hex(args.content),
        chars: args.content.length,
      });
    }

    case "yanzhou_list_tasks": {
      const result = await listTaskSnapshots(root);
      const filterBookId = typeof args.bookId === "string" && args.bookId.trim() ? args.bookId.trim() : undefined;
      if (filterBookId && !isSafeBookId(filterBookId)) {
        return toolError(`Invalid bookId: ${filterBookId}`, "INVALID_BOOK_ID");
      }
      const limit = Math.min(parsePositiveInt(args.limit) || 50, 200);
      const filtered = filterBookId
        ? result.snapshots.filter((s) => s.bookId === filterBookId)
        : result.snapshots;
      return toolJson({
        total: filtered.length,
        tasks: filtered.slice(0, limit),
        errors: result.errors,
      });
    }

    case "yanzhou_get_task": {
      const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
      if (!taskId) return toolError("taskId must be a non-empty string", "INVALID_TASK_ID");
      const { snapshots } = await listTaskSnapshots(root);
      const found = snapshots.find((s) => s.execution.id === taskId || s.sessionId === taskId);
      if (!found) return toolError(`Task not found: ${taskId}`, "TASK_NOT_FOUND");
      return toolJson(found);
    }

    case "yanzhou_local_agent_discover": {
      if (!localAgent || typeof localAgent.discover !== "function") {
        return toolError("Local Agent is not available", "LOCAL_AGENT_UNAVAILABLE");
      }
      const discovered = await localAgent.discover(args.refresh ? { refresh: true } : undefined);
      const kernels = Array.isArray(discovered && discovered.kernels) ? sanitizeValue(discovered.kernels) : [];
      return toolJson({ count: kernels.length, kernels });
    }

    case "yanzhou_local_agent_status": {
      if (!localAgent) {
        return toolJson({ configured: false, available: false });
      }
      const status = await localAgent.status();
      return toolJson(sanitizeStatus(status));
    }

    case "yanzhou_local_agent_configure": {
      if (!localAgent) {
        return toolError("Local Agent is not available", "LOCAL_AGENT_UNAVAILABLE");
      }
      const payload = {};
      if (typeof args.preset === "string" && args.preset.trim()) payload.preset = args.preset.trim();
      if (typeof args.mode === "string" && args.mode.trim()) payload.mode = args.mode.trim();
      if (typeof args.model === "string") payload.model = args.model.trim();
      const result = await localAgent.configure(payload);
      const status = await localAgent.status();
      return toolJson({
        result: sanitizeValue(result),
        status: sanitizeStatus(status),
      });
    }

    case "yanzhou_local_agent_quota": {
      if (!localAgent) {
        return toolJson({ supported: false, reason: "Local Agent is not available" });
      }
      if (typeof localAgent.getQuota === "function") {
        const quota = await localAgent.getQuota(args.refresh ? { refresh: true } : undefined);
        return toolJson(sanitizeQuota(quota));
      }
      const status = await localAgent.status();
      return toolJson(sanitizeQuota(status && status.quota));
    }

    case "yanzhou_local_agent_run": {
      if (!localAgent) {
        return toolError("Local Agent is not available", "LOCAL_AGENT_UNAVAILABLE");
      }
      const prompt = typeof args.prompt === "string" ? args.prompt : "";
      if (!prompt.trim()) return toolError("prompt must be a non-empty string", "INVALID_PROMPT");
      const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
      const reasoningEffort = typeof args.reasoningEffort === "string" && args.reasoningEffort.trim()
        ? args.reasoningEffort.trim()
        : undefined;
      const timeoutMs = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
        ? Math.max(1000, Math.min(600000, Math.round(args.timeoutMs)))
        : undefined;
      const controller = timeoutMs ? new AbortController() : undefined;
      const timer = controller ? setTimeout(() => controller.abort(new Error("Local Agent timed out")), timeoutMs) : undefined;
      try {
        if (typeof localAgent.runDetailed === "function") {
          const result = await localAgent.runDetailed(prompt, {
            ...(model ? { model } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(timeoutMs ? { timeoutMs } : {}),
            ...(controller ? { signal: controller.signal } : {}),
          });
          const status = await localAgent.status().catch(() => null);
          return toolJson({
            content: result.content,
            model: result.model ?? model ?? (status && status.model) ?? null,
            kernel: result.kernel ?? (status && status.preset) ?? null,
            mode: (status && status.mode) ?? null,
            usage: result.usage ? sanitizeValue(result.usage) : null,
            reasoning: result.reasoning ? sanitizeValue(result.reasoning) : null,
            stopReason: result.stopReason ?? null,
          });
        }
        const content = await localAgent.run(prompt, {
          ...(model ? { model } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
        const status = await localAgent.status().catch(() => null);
        return toolJson({
          content,
          model: model ?? (status && status.model) ?? null,
          kernel: (status && status.preset) ?? null,
          mode: (status && status.mode) ?? null,
          usage: null,
          reasoning: null,
          stopReason: "end_turn",
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    default:
      return {
        jsonRpcError: {
          code: JSON_RPC_METHOD_NOT_FOUND,
          message: `Unknown tool: ${name}`,
        },
      };
  }
}

async function handleResourceRead(uri, deps) {
  const { root, localAgent } = deps;

  if (uri === "yanzhou://books") {
    const books = await listBooksData(root);
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ count: books.length, books }, null, 2) }],
    };
  }
  if (uri === "yanzhou://local-agent/status") {
    const status = localAgent ? sanitizeStatus(await localAgent.status()) : { configured: false, available: false };
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(status, null, 2) }],
    };
  }
  if (uri === "yanzhou://tasks") {
    const tasks = await listTaskSnapshots(root);
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ total: tasks.snapshots.length, tasks: tasks.snapshots }, null, 2) }],
    };
  }

  const chapterMatch = uri.match(/^yanzhou:\/\/books\/([^/]+)\/chapters\/(\d+)$/);
  if (chapterMatch) {
    const bookId = decodeURIComponent(chapterMatch[1]);
    const chapterNumber = parsePositiveInt(chapterMatch[2]);
    const check = safeBookDir(root, bookId);
    if (!check.ok || chapterNumber === null) {
      return { code: JSON_RPC_INVALID_PARAMS, message: `Invalid chapter resource URI: ${uri}` };
    }
    const found = await findChapterFile(check.dir, chapterNumber);
    if (!found) return { code: MCP_RESOURCE_NOT_FOUND, message: `Chapter resource not found: ${uri}` };
    const text = await readFile(found.fullPath, "utf-8");
    return { contents: [{ uri, mimeType: "text/markdown", text }] };
  }

  const truthMatch = uri.match(/^yanzhou:\/\/books\/([^/]+)\/truth\/(.+)$/);
  if (truthMatch) {
    const bookId = decodeURIComponent(truthMatch[1]);
    let rawFileName;
    try {
      rawFileName = decodeURIComponent(truthMatch[2]);
    } catch {
      return { code: JSON_RPC_INVALID_PARAMS, message: `Malformed truth resource URI: ${uri}` };
    }
    const check = safeBookDir(root, bookId);
    if (!check.ok) return { code: JSON_RPC_INVALID_PARAMS, message: check.message };
    const resolved = resolveContainedTruthPath(check.dir, rawFileName);
    if (!resolved.ok) return { code: JSON_RPC_INVALID_PARAMS, message: resolved.message };
    try {
      const text = await readFile(resolved.fullPath, "utf-8");
      const mimeType = resolved.fileName.endsWith(".json") ? "application/json" : "text/markdown";
      return { contents: [{ uri, mimeType, text }] };
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return { code: MCP_RESOURCE_NOT_FOUND, message: `Truth resource not found: ${uri}` };
      }
      throw error;
    }
  }

  const bookMatch = uri.match(/^yanzhou:\/\/books\/([^/]+)$/);
  if (bookMatch) {
    const bookId = decodeURIComponent(bookMatch[1]);
    const check = safeBookDir(root, bookId);
    if (!check.ok) return { code: JSON_RPC_INVALID_PARAMS, message: check.message };
    const data = await getBookData(root, check.bookId);
    if (!data) return { code: MCP_RESOURCE_NOT_FOUND, message: `Book resource not found: ${uri}` };
    return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) }] };
  }

  return { code: MCP_RESOURCE_NOT_FOUND, message: `Resource not found: ${uri}` };
}

async function handlePromptGet(name, args, deps) {
  const { root } = deps;

  if (name === "polish-chapter") {
    const check = safeBookDir(root, args.bookId);
    const chapterNumber = parsePositiveInt(args.chapterNumber);
    if (!check.ok || chapterNumber === null) {
      return { code: JSON_RPC_INVALID_PARAMS, message: "polish-chapter requires valid bookId and chapterNumber" };
    }
    const style = typeof args.style === "string" && args.style.trim() ? args.style.trim() : "自然流畅、富有画面感与张力";
    const found = await findChapterFile(check.dir, chapterNumber);
    const chapterContent = found ? await readFile(found.fullPath, "utf-8").catch(() => "") : "";
    const text = [
      `请润色书籍《${check.bookId}》第 ${chapterNumber} 章的文字。`,
      `目标文风：${style}。`,
      "要求：保留原有剧情推进、人物设定与关键伏笔；优化句式节奏、感官描写和对话质感；不要删减核心情节。",
      chapterContent ? `\n--- 章节正文 ---\n${chapterContent}` : "\n（提示：未找到该章节正文，请先用 yanzhou_read_chapter 读取或提供内容。）",
    ].join("\n");
    return {
      description: `润色 ${check.bookId} 第 ${chapterNumber} 章`,
      messages: [{ role: "user", content: { type: "text", text } }],
    };
  }

  if (name === "continue-chapter") {
    const check = safeBookDir(root, args.bookId);
    if (!check.ok) {
      return { code: JSON_RPC_INVALID_PARAMS, message: "continue-chapter requires a valid bookId" };
    }
    const instruction = typeof args.instruction === "string" && args.instruction.trim()
      ? args.instruction.trim()
      : "延续上一章末尾冲突与悬念，自然推进主线。";
    const book = await readJsonFile(path.join(check.dir, "book.json"));
    const chapters = await listChapterFiles(check.dir);
    const latest = chapters[chapters.length - 1];
    const latestExcerpt = latest ? (await readFile(latest.fullPath, "utf-8").catch(() => "")).slice(-1200) : "";
    const currentFocus = await readFile(path.join(check.dir, "story", "current_focus.md"), "utf-8").catch(() => "");
    const nextNum = (latest ? latest.number : 0) + 1;
    const text = [
      `请为书籍《${book && typeof book.title === "string" ? book.title : check.bookId}》（ID: ${check.bookId}）续写第 ${nextNum} 章。`,
      `创作指令：${instruction}`,
      currentFocus ? `\n--- 当前聚焦（current_focus.md）---\n${currentFocus}` : "",
      latestExcerpt ? `\n--- 上一章结尾摘录 ---\n${latestExcerpt}` : "",
    ].filter(Boolean).join("\n");
    return {
      description: `续写 ${check.bookId} 第 ${nextNum} 章`,
      messages: [{ role: "user", content: { type: "text", text } }],
    };
  }

  if (name === "check-consistency") {
    const check = safeBookDir(root, args.bookId);
    const chapterNumber = parsePositiveInt(args.chapterNumber);
    if (!check.ok || chapterNumber === null) {
      return { code: JSON_RPC_INVALID_PARAMS, message: "check-consistency requires valid bookId and chapterNumber" };
    }
    const found = await findChapterFile(check.dir, chapterNumber);
    const chapterContent = found ? await readFile(found.fullPath, "utf-8").catch(() => "") : "";
    const currentState = await readFile(path.join(check.dir, "story", "current_state.md"), "utf-8").catch(() => "");
    const pendingHooks = await readFile(path.join(check.dir, "story", "pending_hooks.md"), "utf-8").catch(() => "");
    const text = [
      `请对书籍《${check.bookId}》第 ${chapterNumber} 章进行一致性核查：`,
      "1. 人物性格、称谓、当前状态与关系是否自洽；",
      "2. 时间线、地点与世界观规则有无冲突；",
      "3. 既有伏笔是否遗漏或误提前揭示；",
      "请输出问题列表、原文位置与修改建议。",
      currentState ? `\n--- 当前状态（current_state.md）---\n${currentState}` : "",
      pendingHooks ? `\n--- 待回收伏笔（pending_hooks.md）---\n${pendingHooks}` : "",
      chapterContent ? `\n--- 待核查章节正文 ---\n${chapterContent}` : "",
    ].filter(Boolean).join("\n");
    return {
      description: `核查 ${check.bookId} 第 ${chapterNumber} 章一致性`,
      messages: [{ role: "user", content: { type: "text", text } }],
    };
  }

  return { code: JSON_RPC_INVALID_PARAMS, message: `Unknown prompt: ${name}` };
}

async function handleMcpJsonRpc(body, deps) {
  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string" || !body.method) {
    const errId = isRecord(body) && (typeof body.id === "string" || typeof body.id === "number" || body.id === null) ? body.id : null;
    return rpcError(errId, JSON_RPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 request");
  }

  const hasId = Object.prototype.hasOwnProperty.call(body, "id") && body.id !== undefined;
  const id = hasId && (typeof body.id === "string" || typeof body.id === "number" || body.id === null) ? body.id : null;
  const method = body.method;
  const params = isRecord(body.params) ? body.params : {};

  if (method === "notifications/initialized" || (!hasId && method.startsWith("notifications/"))) {
    return null;
  }

  try {
    switch (method) {
      case "initialize": {
        const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
          ? requestedVersion
          : MCP_DEFAULT_PROTOCOL_VERSION;
        return rpcOk(id, {
          protocolVersion,
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        });
      }
      case "ping":
        return rpcOk(id, {});
      case "tools/list":
        return rpcOk(id, { tools: MCP_TOOLS });
      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        if (!toolName) return rpcError(id, JSON_RPC_INVALID_PARAMS, "tools/call requires params.name");
        const toolArgs = isRecord(params.arguments) ? params.arguments : {};
        const outcome = await handleToolCall(toolName, toolArgs, deps);
        if (outcome && outcome.jsonRpcError) {
          return rpcError(id, outcome.jsonRpcError.code, outcome.jsonRpcError.message);
        }
        return rpcOk(id, outcome);
      }
      case "resources/list":
        return rpcOk(id, { resources: MCP_RESOURCES });
      case "resources/templates/list":
        return rpcOk(id, { resourceTemplates: MCP_RESOURCE_TEMPLATES });
      case "resources/read": {
        const uri = typeof params.uri === "string" ? params.uri : "";
        if (!uri) return rpcError(id, JSON_RPC_INVALID_PARAMS, "resources/read requires params.uri");
        const res = await handleResourceRead(uri, deps);
        if (res && typeof res.code === "number") return rpcError(id, res.code, res.message);
        return rpcOk(id, res);
      }
      case "prompts/list":
        return rpcOk(id, { prompts: MCP_PROMPTS });
      case "prompts/get": {
        const promptName = typeof params.name === "string" ? params.name : "";
        if (!promptName) return rpcError(id, JSON_RPC_INVALID_PARAMS, "prompts/get requires params.name");
        const promptArgs = isRecord(params.arguments) ? params.arguments : {};
        const res = await handlePromptGet(promptName, promptArgs, deps);
        if (res && typeof res.code === "number") return rpcError(id, res.code, res.message);
        return rpcOk(id, res);
      }
      default:
        if (!hasId) return null;
        return rpcError(id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[yanzhou-mcp] ${method} failed: ${message}\n`);
    return rpcError(id, JSON_RPC_INTERNAL_ERROR, message);
  }
}

function parseArgs(argv) {
  let workspace = process.env.YANZHOU_WORKSPACE || process.cwd();
  const defaultDataDir = process.platform === "win32" && process.env.APPDATA
    ? path.join(process.env.APPDATA, "YanzhouStudio")
    : path.join(os.homedir(), ".yanzhou-studio");
  let dataDir = process.env.YANZHOU_DATA_DIR || defaultDataDir;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--workspace" && argv[i + 1]) {
      workspace = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--workspace=")) {
      workspace = path.resolve(arg.slice("--workspace=".length));
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = path.resolve(arg.slice("--data-dir=".length));
    }
  }
  return { workspace: path.resolve(workspace), dataDir: path.resolve(dataDir) };
}

function writeStdoutMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function startStdioServer() {
  const { workspace, dataDir } = parseArgs(process.argv.slice(2));
  const agentChildren = new Set();
  const localAgent = createLocalAgent(
    dataDir,
    async () => null,
    async () => true,
    agentChildren,
  );
  const deps = { root: workspace, localAgent };

  process.stderr.write(`[yanzhou-mcp] started stdio server v${MCP_SERVER_VERSION} (workspace=${workspace}, dataDir=${dataDir})\n`);

  let disposed = false;
  const shutdown = (reason) => {
    if (disposed) return;
    disposed = true;
    process.stderr.write(`[yanzhou-mcp] shutting down (${reason})\n`);
    try {
      if (typeof localAgent.dispose === "function") localAgent.dispose();
    } catch (error) {
      process.stderr.write(`[yanzhou-mcp] dispose error: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set();

  rl.on("line", (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      writeStdoutMessage(rpcError(null, JSON_RPC_PARSE_ERROR, "Invalid JSON line"));
      return;
    }

    const task = (async () => {
      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          writeStdoutMessage(rpcError(null, JSON_RPC_INVALID_REQUEST, "Empty JSON-RPC batch"));
          return;
        }
        const responses = [];
        for (const item of parsed) {
          const response = await handleMcpJsonRpc(item, deps);
          if (response !== null) responses.push(response);
        }
        if (responses.length > 0) writeStdoutMessage(responses);
        return;
      }
      const response = await handleMcpJsonRpc(parsed, deps);
      if (response !== null) writeStdoutMessage(response);
    })().finally(() => {
      pending.delete(task);
    });
    pending.add(task);
  });

  rl.on("close", () => {
    Promise.allSettled([...pending]).finally(() => shutdown("stdin-close"));
  });
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
  MCP_RESOURCES,
  MCP_RESOURCE_TEMPLATES,
  MCP_PROMPTS,
  handleMcpJsonRpc,
  sanitizeQuota,
  resolveContainedTruthPath,
};
