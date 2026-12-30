import { createAssistantMessageEventStream, streamSimple } from "@mariozechner/pi-ai";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
  ToolCall,
} from "@mariozechner/pi-ai";
import {
  assertWithinContextWindow,
  estimatePiContextTokens,
  guardAssistantMessageStream,
} from "../llm/provider.js";
import {
  LOCAL_AGENT_PI_BASE_URL,
  estimateLocalAgentUsage,
  getLocalAgentRunner,
  parseLocalAgentToolCall,
  type LocalAgentEvent,
} from "../llm/local-agent.js";
import {
  agentTrajectoryHeaders,
  beginAgentModelCall,
} from "../llm/agent-trajectory.js";

/**
 * The single Pi transport boundary used by both conversational and worker
 * agents. Pi keeps native tool calls; InkOS adds context guards, trajectory
 * headers, cancellation, and stream deadlines around the request.
 */
export function guardedPiStream<TApi extends Api>(
  model: Model<TApi>,
  context: Context,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  if (isLocalAgentModel(model)) {
    return localAgentPiStream(model, context, options);
  }
  const reservedOutputTokens = Number.isFinite(options?.maxTokens)
    ? options!.maxTokens!
    : Number.isFinite(model.maxTokens)
      ? model.maxTokens
      : 4096;
  assertWithinContextWindow({
    piModel: model,
    model: model.id,
    estimatedInputTokens: estimatePiContextTokens(context),
    reservedOutputTokens,
  });
  const modelCall = beginAgentModelCall();
  const traceHeaders = agentTrajectoryHeaders(model.baseUrl, modelCall, 1, {
    effort: String(options?.reasoning ?? (model.reasoning ? "enabled" : "disabled")),
  });
  return guardAssistantMessageStream(
    model,
    (signal) => streamSimple(model, context, {
      ...options,
      headers: { ...(options?.headers ?? {}), ...traceHeaders },
      signal,
    }),
    options?.signal,
  );
}

function isLocalAgentModel(model: Model<Api>): boolean {
  return model.provider === "local-agent" || model.baseUrl === LOCAL_AGENT_PI_BASE_URL;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const record = part as { type?: unknown; text?: unknown };
      if (record.type === "text" && typeof record.text === "string") return record.text;
      if (record.type === "image") return "[图片附件]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function localAgentContextPrompt(context: Context): string {
  const parts: string[] = [];
  if (context.systemPrompt?.trim()) parts.push(context.systemPrompt.trim());
  for (const message of context.messages) {
    if (message.role === "user") {
      parts.push(`[用户]\n${contentText(message.content)}`);
    } else if (message.role === "assistant") {
      const text = (message.content ?? [])
        .map((block) => {
          if (block.type === "text") return block.text;
          if (block.type === "toolCall") return `[调用工具 ${block.name}] ${JSON.stringify(block.arguments)}`;
          return "";
        })
        .filter(Boolean)
        .join("\n");
      if (text.trim()) parts.push(`[助手]\n${text.trim()}`);
    } else if (message.role === "toolResult") {
      parts.push(`[工具结果 ${message.toolName}]\n${contentText(message.content)}`);
    }
  }
  if (context.tools && context.tools.length > 0) {
    const toolLines = context.tools
      .map((tool) => `- ${tool.name}: ${tool.description ?? ""}\n  参数结构: ${JSON.stringify(tool.parameters ?? {})}`)
      .join("\n");
    parts.push([
      "[本机 Agent 工具调用协议]",
      "你是砚舟小说工作台的内置模型后端。需要调用工作台工具时，只输出一个 JSON 对象，不要输出 Markdown 代码块或额外解释：",
      "{\"tool\":\"工具名\",\"arguments\":{...}}",
      "一次只调用一个工具。工具结果会在下一轮以 [工具结果 ...] 提供。不需要调用工具时，直接用自然语言回答。",
      "不要运行本机命令或修改文件；只通过上述 JSON 调用工作台工具。",
      "可用工具：",
      toolLines,
    ].join("\n"));
    if (context.tools.some((tool) => tool.name === "propose_action")) {
      parts.push([
        "[propose_action 参数规范]",
        "当用户要创建长篇书籍时，调用 propose_action，action 固定为 \"create_book\"。arguments 必须包含符合 schema 的 createBook 对象，例如：",
        "{\"action\":\"create_book\",\"title\":\"潮汐邮局\",\"summary\":\"确认创建都市悬疑小说《潮汐邮局》\",\"instruction\":\"创建都市悬疑小说《潮汐邮局》，目标 10 章，每章 2000 字。主角是海港邮差林枝，在退潮时收到未来来信。\",\"createBook\":{\"title\":\"潮汐邮局\",\"genre\":\"urban\",\"platform\":\"other\",\"language\":\"zh\",\"targetChapters\":10,\"chapterWordCount\":2000}}",
        "createBook 只允许 title / genre / platform / language / targetChapters / chapterWordCount；不要添加 blurb、简介等 schema 外字段，故事简介写进 instruction。",
      ].join("\n"));
    }
  }
  return parts.join("\n\n");
}

function localAgentPiStream(
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  void (async () => {
    const runner = getLocalAgentRunner();
    const zeroUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
    const makeMessage = (content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"], usage = zeroUsage(), errorMessage?: string): AssistantMessage => ({
      role: "assistant",
      content,
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage,
      stopReason,
      ...(errorMessage ? { errorMessage } : {}),
      timestamp: Date.now(),
    });
    if (!runner) {
      const error = new Error("本机 Agent 内核尚未配置。请打开「模型设置 → 本机 Agent 内核」启用 DSH、OpenCode、Codex 等本机内核。");
      const message = makeMessage([], "error", zeroUsage(), error.message);
      stream.push({ type: "error", reason: "error", error: message });
      stream.end(message);
      return;
    }
    const prompt = localAgentContextPrompt(context);
    const toolNames = (context.tools ?? []).map((tool) => tool.name);
    const startedAt = Date.now();
    let started = false;
    let textStarted = false;
    let visibleText = "";
    let pending = "";
    // 有工具时，正文若以 { 或 ``` 开头，可能是工具调用 JSON：在确认前不推给界面，
    // 避免工具参数短暂出现在聊天正文或作品正文里。
    let streamAllowed: boolean | null = toolNames.length === 0 ? true : null;
    let firstEventAt: number | null = null;
    let firstTextAt: number | null = null;
    const partial = (): AssistantMessage => makeMessage(
      visibleText ? [{ type: "text", text: visibleText }] : [],
      "stop",
    );
    const ensureStart = () => {
      if (started) return;
      started = true;
      stream.push({ type: "start", partial: partial() });
    };
    const emitText = (delta: string) => {
      if (!delta) return;
      ensureStart();
      if (!textStarted) {
        textStarted = true;
        stream.push({ type: "text_start", contentIndex: 0, partial: partial() });
      }
      visibleText += delta;
      if (firstTextAt === null) firstTextAt = Date.now();
      stream.push({ type: "text_delta", contentIndex: 0, delta, partial: partial() });
    };
    const onEvent = (event: LocalAgentEvent) => {
      if (firstEventAt === null) firstEventAt = Date.now();
      if (event.type !== "text_delta" || typeof event.text !== "string" || !event.text) return;
      if (streamAllowed === true) {
        emitText(event.text);
        return;
      }
      if (streamAllowed === false) return;
      pending += event.text;
      const trimmed = pending.trimStart();
      if (!trimmed) return;
      streamAllowed = !(trimmed.startsWith("{") || trimmed.startsWith("```"));
      if (!streamAllowed) {
        pending = "";
        return;
      }
      const buffered = pending;
      pending = "";
      emitText(buffered);
    };
    try {
      options?.signal?.throwIfAborted();
      ensureStart();
      const result = await runner({
        prompt,
        model: model.id,
        signal: options?.signal,
        maxTokens: options?.maxTokens,
        reasoningEffort: options?.reasoning,
        sessionKey: (options as { sessionId?: string } | undefined)?.sessionId,
        onEvent,
      });
      const content = result.content.trim();
      if (!content) throw new Error("本机 Agent 未返回正文。请检查它的登录状态、模型选择和输出模式。");
      const usage = result.usage ?? estimateLocalAgentUsage(prompt, content);
      const piUsage = {
        input: usage.promptTokens ?? 0,
        output: usage.completionTokens ?? 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: usage.totalTokens ?? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      };
      const parsedTool = toolNames.length > 0 ? parseLocalAgentToolCall(content, toolNames) : null;
      let message: AssistantMessage;
      let reason: "stop" | "toolUse" | "length";
      const truncated = result.truncated === true || result.stopReason === "max_tokens";
      if (parsedTool) {
        const toolCall: ToolCall = {
          type: "toolCall",
          id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          name: parsedTool.name,
          arguments: parsedTool.arguments,
        };
        reason = "toolUse";
        message = makeMessage([toolCall], "toolUse", piUsage);
      } else {
        reason = truncated ? "length" : "stop";
        message = makeMessage([{ type: "text", text: content }], truncated ? "length" : "stop", piUsage);
      }
      // 记录真实/估算来源与内核元数据（不进入标准 AssistantMessage 字段，供上层诊断）。
      (message as unknown as Record<string, unknown>).localAgentMeta = {
        stopReason: result.stopReason ?? (truncated ? "max_tokens" : "end_turn"),
        truncated,
        usageSource: result.usage ? "kernel" : "estimated",
        kernelSessionId: result.kernelSessionId,
        kernel: (result as { kernel?: string }).kernel,
        reasoning: result.reasoning,
        timing: result.timing,
        streamed: result.streamed === true || textStarted,
        firstEventAt,
        firstTextAt,
      };
      if (textStarted && !parsedTool && visibleText !== content && !truncated) {
        // 流式阶段展示的文本与最终正文不一致（内核在中间事件后又改写）：
        // 以最终消息为准，前端 finalize 时用最终正文覆盖。
      }
      if (textStarted) {
        stream.push({ type: "text_end", contentIndex: 0, content: parsedTool ? "" : content, partial: message });
      }
      stream.push({ type: "done", reason, message });
      stream.end(message);
    } catch (error) {
      const aborted = options?.signal?.aborted === true;
      const message = makeMessage([], aborted ? "aborted" : "error", zeroUsage(), error instanceof Error ? error.message : String(error));
      stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: message });
      stream.end(message);
    } finally {
      // 诊断计时（供后续性能报告使用）。
      void startedAt;
    }
  })();
  return stream;
}
