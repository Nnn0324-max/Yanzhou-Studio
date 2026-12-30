function textFromContentParts(content: unknown): string {
  if (!Array.isArray(content)) return "";

  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const item = part as Record<string, unknown>;
      return item.type === "text" && typeof item.text === "string" ? item.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

export function summarizeToolResult(result: unknown, maxLength = 2000): string {
  let text = "";

  if (typeof result === "string") {
    text = result;
  } else if (result && typeof result === "object") {
    const record = result as Record<string, unknown>;
    if (typeof record.content === "string") text = record.content;
    else text = textFromContentParts(record.content);
    if (!text && typeof record.text === "string") text = record.text;
    if (!text && typeof record.message === "string") text = record.message;
  }

  if (!text) {
    if (result === undefined || result === null) return "";
    try {
      text = JSON.stringify(result);
    } catch {
      text = "";
    }
  }

  return text.slice(0, maxLength);
}

export interface ToolExecutionLike {
  readonly status?: string;
  readonly tool?: string;
  readonly error?: string;
  readonly result?: string;
  readonly details?: unknown;
}

/**
 * 判断一次工具执行是否应视为失败。
 *
 * 以 pi-agent 的 isError 状态为准；仅在工具把错误文本当普通结果返回时，
 * 才检查首行的结构化错误前缀。不能扫描整段文本里的“失败/error”等词：
 * propose_action 的成功结果是创作确认卡，剧情简介里完全可能自然出现
 * “调查失败”“计划失败”等词，旧逻辑会把成功确认卡误判为工具失败并
 * 返回 502，导致本机 Agent 无法通过对话创建作品。
 */
export function isLikelyFailedToolResult(exec: ToolExecutionLike): boolean {
  if (exec.status === "error" || exec.error) return true;
  if (exec.tool === "propose_action") return false;
  const text = `${exec.error ?? ""}\n${exec.result ?? ""}`.trim();
  if (!text) return false;
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? "";
  return /^(?:error|failed)\b/i.test(firstLine)
    || /^[A-Za-z0-9_.-]+\s+failed\s*:/i.test(firstLine)
    || /^(?:工具执行失败|执行失败|错误)[:：]/.test(firstLine);
}
