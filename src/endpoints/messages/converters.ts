import type {
  GenerateTextResult,
  StreamTextResult,
  FinishReason,
  ToolSet,
  ModelMessage,
  AssistantContent,
  LanguageModelUsage,
  TextStreamPart,
  AssistantModelMessage,
  ToolModelMessage,
  UserModelMessage,
  FilePart,
  TextPart,
  ToolCallPart,
  ToolResultPart,
  ReasoningOutput,
} from "ai";
import { Output, jsonSchema, tool } from "ai";

import {
  parseBase64,
  parseImageInput,
  parsePromptCachingOptions,
  normalizeToolName,
  stripEmptyKeys,
  resolveResponseServiceTier,
  extractReasoningMetadata,
  parseJsonOrText,
  type RuntimeContext,
  type TextCallOptions,
} from "../shared/converters.ts";
import type { ReasoningConfig, ServiceTier } from "../shared/schema.ts";
import type {
  MessagesInputs,
  MessagesMessage,
  UserContentBlock,
  MessagesTool,
  MessagesCustomTool,
  MessagesToolChoice,
  MessagesThinkingConfig,
  MessagesOutputConfig,
  Messages,
  MessagesResponseContentBlock,
  MessagesStopReason,
  MessagesUsage,
  MessagesStream,
  MessagesStreamEvent,
  MessagesServiceTier,
  ContentBlockStartEvent,
  SystemBlock,
} from "./schema.ts";

// --- Request Flow ---

export function convertToTextCallOptions(inputs: MessagesInputs): TextCallOptions {
  const options: TextCallOptions = {
    messages: convertToModelMessages(inputs.messages, inputs.system),
    temperature: inputs.temperature,
    maxOutputTokens: inputs.max_tokens,
    topP: inputs.top_p,
    stopSequences: inputs.stop_sequences,
    providerOptions: {},
  };

  // Tools
  const toolSet = convertToToolSet(inputs.tools);
  if (toolSet) options.tools = toolSet;

  const toolChoice = convertToToolChoiceOptions(inputs.tool_choice);
  if (toolChoice) options.toolChoice = toolChoice;

  // Build providerOptions.unknown in one pass — reasoning, cache control, metadata,
  // and service tier all go into the same object for middleware consumption.
  const unknown: Record<string, unknown> = {};

  // Thinking/reasoning — convert to the shared `reasoning` config format so the
  // model middleware (claudeReasoningMiddleware) and provider middleware
  // (bedrockClaudeReasoningMiddleware) handle provider-specific conversion.
  const reasoningResult = convertThinkingToReasoning(inputs.thinking, inputs.output_config);
  if (reasoningResult) {
    unknown["reasoning"] = reasoningResult.reasoning;
    unknown["reasoning_effort"] = reasoningResult.reasoning_effort;
  }

  // Per-block cache control is handled in convertToModelMessages.
  // Top-level automatic caching:
  if (inputs.cache_control) {
    Object.assign(unknown, parsePromptCachingOptions(undefined, undefined, inputs.cache_control));
  }

  // Metadata passthrough
  if (inputs.metadata) {
    unknown["metadata"] = inputs.metadata;
  }

  // Service tier — map Anthropic-native values to internal representation
  if (inputs.service_tier) {
    unknown["service_tier"] = toInternalServiceTier(inputs.service_tier);
  }

  if (Object.keys(unknown).length > 0) {
    (options.providerOptions as Record<string, unknown>)["unknown"] = unknown;
  }

  // Structured output
  if (inputs.output_config) {
    options.output = convertToOutput(inputs.output_config);
  }

  return options;
}

function convertToOutput(config: MessagesOutputConfig): Output.Output | undefined {
  if (!config.format || config.format.type !== "json_schema") return undefined;

  return Output.object({
    schema: jsonSchema(config.format.schema),
  });
}

export function convertThinkingToReasoning(
  thinking?: MessagesThinkingConfig | null,
  outputConfig?: MessagesOutputConfig,
): { reasoning: ReasoningConfig; reasoning_effort?: ReasoningConfig["effort"] } | undefined {
  // Map Anthropic "max" effort → internal "xhigh"
  const effort: ReasoningConfig["effort"] =
    outputConfig?.effort === "max" ? "xhigh" : outputConfig?.effort;

  if (!thinking) {
    return effort ? { reasoning: { enabled: true, effort }, reasoning_effort: effort } : undefined;
  }

  if (thinking.type === "disabled") {
    return { reasoning: { enabled: false } };
  }

  const summary =
    thinking.display === "summarized"
      ? "auto"
      : thinking.display === "omitted"
        ? "none"
        : undefined;

  if (thinking.type === "enabled") {
    const reasoning: ReasoningConfig = {
      enabled: true,
      max_tokens: thinking.budget_tokens,
      summary,
    };
    if (effort) reasoning.effort = effort;
    return { reasoning, reasoning_effort: effort };
  }

  // adaptive — no fixed token budget; effort defaults to "high" per API spec
  const adaptiveEffort = effort ?? "high";
  return {
    reasoning: { enabled: true, effort: adaptiveEffort, summary },
    reasoning_effort: adaptiveEffort,
  };
}

// --- Message Conversion ---

export function convertToModelMessages(
  messages: MessagesMessage[],
  system?: string | SystemBlock[],
): ModelMessage[] {
  const modelMessages: ModelMessage[] = [];

  // System prompt
  if (system) modelMessages.push(fromSystemContent(system));

  // Tool call id → name map built incrementally; assistant messages always
  // precede their corresponding tool results in a valid conversation.
  const toolNameMap = new Map<string, string>();

  for (const message of messages) {
    if (message.role === "user") {
      const userMessages = fromUserMessage(message, toolNameMap);
      for (let i = 0; i < userMessages.length; i++) {
        modelMessages.push(userMessages[i]!);
      }
    } else if (message.role === "system") {
      // Anthropic allows mid-conversation system turns; keep the position and let
      // the provider decide how to express it.
      modelMessages.push(fromSystemContent(message.content));
    } else if (message.role === "assistant") {
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          // oxlint-disable-next-line max-depth
          if (block.type === "tool_use") toolNameMap.set(block.id, block.name);
        }
      }
      modelMessages.push(fromAssistantMessage(message));
    }
  }

  return modelMessages;
}

function fromSystemContent(content: string | SystemBlock[]): ModelMessage {
  if (typeof content === "string") return { role: "system", content };

  // Called once per system turn, and Claude Code sends a `<system-reminder>` turn of a
  // single block on most requests, so concatenate in place instead of `map().join()`.
  let text = "";
  for (let i = 0; i < content.length; i++) text += content[i]!.text;

  const message: ModelMessage = { role: "system", content: text };

  // Pass through cache_control from the last block that has it
  for (let i = content.length - 1; i >= 0; i--) {
    const cacheControl = content[i]!.cache_control;
    if (cacheControl) {
      message.providerOptions = { unknown: { cache_control: cacheControl } };
      break;
    }
  }

  return message;
}

function fromUserMessage(
  message: MessagesMessage & { role: "user" },
  toolNameMap: Map<string, string>,
): Array<UserModelMessage | ToolModelMessage> {
  if (typeof message.content === "string") {
    return [{ role: "user", content: message.content }];
  }

  const result: Array<UserModelMessage | ToolModelMessage> = [];
  let currentParts: Array<TextPart | FilePart | ToolResultPart> = [];
  let currentRole: string | undefined;

  for (const block of message.content) {
    const isToolResult = block.type === "tool_result";
    const role = isToolResult ? "tool" : "user";
    const part = isToolResult
      ? fromToolResultBlock(block, toolNameMap)
      : fromUserContentBlock(block);
    if (!part) continue;

    if (role === currentRole) {
      currentParts.push(part);
    } else {
      currentParts = [part];
      currentRole = role;
      result.push({ role, content: currentParts } as UserModelMessage | ToolModelMessage);
    }
  }

  return result.length > 0 ? result : [{ role: "user" as const, content: "" }];
}

function fromUserContentBlock(block: UserContentBlock): TextPart | FilePart | undefined {
  // tool_result blocks are handled separately in fromUserMessage
  // oxlint-disable-next-line switch-exhaustiveness-check
  switch (block.type) {
    case "text": {
      const part: TextPart = { type: "text", text: block.text };
      if (block.cache_control) {
        part.providerOptions = { unknown: { cache_control: block.cache_control } };
      }
      return part;
    }
    case "image": {
      if (block.source.type === "base64") {
        const part: FilePart = {
          type: "file",
          data: parseBase64(block.source.data),
          mediaType: block.source.media_type,
        };
        if (block.cache_control) {
          part.providerOptions = { unknown: { cache_control: block.cache_control } };
        }
        return part;
      }
      // URL source; media type is unknown, fall back to the top-level type.
      const { image, mediaType } = parseImageInput(block.source.url);
      const part: FilePart = { type: "file", data: image, mediaType: mediaType ?? "image" };
      if (block.cache_control) {
        part.providerOptions = { unknown: { cache_control: block.cache_control } };
      }
      return part;
    }
    case "document": {
      if (block.source.type === "base64") {
        const filePart: FilePart = {
          type: "file",
          data: parseBase64(block.source.data),
          mediaType: block.source.media_type,
        };
        if (block.cache_control) {
          filePart.providerOptions = { unknown: { cache_control: block.cache_control } };
        }
        return filePart;
      }
      if (block.source.type === "url") {
        const filePart: FilePart = {
          type: "file",
          data: new URL(block.source.url),
          // Anthropic only accepts PDFs as URL document sources.
          mediaType: "application/pdf",
        };
        if (block.cache_control) {
          filePart.providerOptions = { unknown: { cache_control: block.cache_control } };
        }
        return filePart;
      }
      // text source
      const textPart: TextPart = { type: "text", text: block.source.data };
      if (block.cache_control) {
        textPart.providerOptions = { unknown: { cache_control: block.cache_control } };
      }
      return textPart;
    }
    default:
      return undefined;
  }
}

function fromToolResultBlock(
  block: UserContentBlock & { type: "tool_result" },
  toolNameMap: Map<string, string>,
): ToolResultPart {
  let output: ToolResultPart["output"];

  if (block.content === undefined || block.content === null) {
    output = { type: "text", value: "" };
  } else if (typeof block.content === "string") {
    output = parseJsonOrText(block.content);
  } else {
    const parts: Extract<ToolResultPart["output"], { type: "content" }>["value"] = [];
    for (const part of block.content) {
      if (part.type === "text") {
        parts.push({ type: "text", text: part.text });
      } else if (part.type === "image") {
        if (part.source.type === "base64") {
          parts.push({
            type: "file",
            data: { type: "data", data: part.source.data },
            mediaType: part.source.media_type,
          });
        } else {
          parts.push({
            type: "file",
            mediaType: "image",
            data: { type: "url", url: new URL(part.source.url) },
          });
        }
      }
    }
    output = { type: "content", value: parts };
  }

  const result: ToolResultPart = {
    type: "tool-result",
    toolCallId: block.tool_use_id,
    toolName: toolNameMap.get(block.tool_use_id) ?? "",
    output,
  };

  if (block.cache_control) {
    result.providerOptions = { unknown: { cache_control: block.cache_control } };
  }

  return result;
}

function fromAssistantMessage(
  message: MessagesMessage & { role: "assistant" },
): AssistantModelMessage {
  if (typeof message.content === "string") {
    return { role: "assistant", content: message.content };
  }

  const parts: AssistantContent = [];

  for (const block of message.content) {
    switch (block.type) {
      case "text":
        parts.push({ type: "text", text: block.text });
        break;
      case "tool_use": {
        const toolCallPart: ToolCallPart = {
          type: "tool-call",
          toolCallId: block.id,
          toolName: block.name,
          input: block.input,
        };
        if (block.extra_content) toolCallPart.providerOptions = block.extra_content;
        parts.push(toolCallPart);
        break;
      }
      case "thinking":
        parts.push({
          type: "reasoning",
          text: block.thinking,
          providerOptions: {
            unknown: { signature: block.signature },
          },
        });
        break;
      case "redacted_thinking":
        parts.push({
          type: "reasoning",
          text: "",
          providerOptions: {
            unknown: { redactedData: block.data },
          },
        });
        break;
    }
  }

  return {
    role: "assistant",
    content: parts.length > 0 ? parts : "",
  };
}

// --- Tool Conversion ---

export function convertToToolSet(tools: MessagesTool[] | undefined): ToolSet | undefined {
  if (!tools || tools.length === 0) return undefined;

  const toolSet: ToolSet = {};
  for (const t of tools) {
    // Hosted/server tools (e.g. web_search_20250305) are accepted at the edge
    // but not executed by the gateway; drop anything with a non-"custom" type.
    // FUTURE: log dropped hosted tools at warn level (once per request, batched)
    if (t.type !== undefined && t.type !== "custom") continue;
    const fn = t as MessagesCustomTool;
    toolSet[fn.name] = tool({
      description: fn.description,
      inputSchema: jsonSchema(fn.input_schema),
      strict: fn.strict,
    });
  }
  return Object.keys(toolSet).length > 0 ? toolSet : undefined;
}

export function convertToToolChoiceOptions(
  toolChoice: MessagesToolChoice | undefined,
): TextCallOptions["toolChoice"] | undefined {
  if (!toolChoice) return undefined;

  switch (toolChoice.type) {
    case "auto":
      return "auto";
    case "any":
      return "required";
    case "none":
      return "none";
    case "tool":
      return { type: "tool", toolName: toolChoice.name };
    default:
      return undefined;
  }
}

// --- Response Flow ---

export function toMessages(
  result: GenerateTextResult<ToolSet, RuntimeContext, Output.Output>,
  modelId: string,
): Messages {
  const content: MessagesResponseContentBlock[] = [];

  // Thinking blocks
  for (const part of result.content) {
    if (part.type === "reasoning") {
      content.push(toThinkingBlock(part));
    }
  }

  // Text blocks
  for (const part of result.content) {
    if (part.type === "text" && part.text) {
      content.push({ type: "text", text: part.text });
    }
  }

  // Tool use blocks
  const toolCalls = result.toolCalls;
  for (let i = 0; i < toolCalls.length; i++) {
    const tc = toolCalls[i]!;
    const toolUseBlock: Extract<MessagesResponseContentBlock, { type: "tool_use" }> = {
      type: "tool_use",
      id: tc.toolCallId,
      name: normalizeToolName(tc.toolName),
      input: stripEmptyKeys(tc.input as Record<string, unknown>) ?? {},
    };
    if (tc.providerMetadata) toolUseBlock.extra_content = tc.providerMetadata;
    content.push(toolUseBlock);
  }

  return {
    id: `msg_${crypto.randomUUID()}`,
    type: "message",
    role: "assistant",
    content,
    model: modelId,
    stop_reason: mapStopReason(result.finishReason),
    stop_sequence: null,
    usage: mapUsage(result.usage),
    service_tier: toMessagesServiceTier(
      resolveResponseServiceTier(result.finalStep.providerMetadata),
    ),
  };
}

function toThinkingBlock(reasoning: ReasoningOutput): MessagesResponseContentBlock {
  const { redactedData, signature } = extractReasoningMetadata(reasoning.providerMetadata);

  if (redactedData) {
    return { type: "redacted_thinking", data: redactedData };
  }

  return {
    type: "thinking",
    thinking: reasoning.text,
    signature: signature ?? "",
  };
}

export function mapStopReason(reason: FinishReason): MessagesStopReason {
  switch (reason) {
    case "stop":
      return "end_turn";
    case "tool-calls":
      return "tool_use";
    case "length":
      return "max_tokens";
    case "content-filter":
      return "end_turn";
    case "error":
    case "other":
    case "interrupted":
      return null;
    default:
      return null;
  }
}

export function mapUsage(usage?: LanguageModelUsage): MessagesUsage {
  // Anthropic's input_tokens counts only the uncached part of the prompt, with cache reads
  // and writes reported beside it. The AI SDK's inputTokens is the whole prompt.
  const details = usage?.inputTokenDetails;
  const uncached =
    details?.noCacheTokens ??
    (usage?.inputTokens === undefined
      ? undefined
      : Math.max(
          0,
          usage.inputTokens - (details?.cacheReadTokens ?? 0) - (details?.cacheWriteTokens ?? 0),
        ));
  const result: MessagesUsage = {
    input_tokens: uncached ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
  };

  if (usage?.inputTokenDetails?.cacheWriteTokens !== undefined) {
    result.cache_creation_input_tokens = usage.inputTokenDetails.cacheWriteTokens;
  }

  if (usage?.inputTokenDetails?.cacheReadTokens !== undefined) {
    result.cache_read_input_tokens = usage.inputTokenDetails.cacheReadTokens;
  }

  return result;
}

// --- Service Tier Mapping ---

function toInternalServiceTier(tier: MessagesServiceTier): ServiceTier {
  if (tier === "standard_only") return "default";
  return tier; // "auto" maps directly
}

function toMessagesServiceTier(tier?: ServiceTier): MessagesServiceTier | undefined {
  if (!tier) return undefined;
  if (tier === "default") return "standard_only";
  if (tier === "auto") return "auto";
  return undefined; // flex, scale, priority don't have Anthropic equivalents
}

// --- Streaming ---

export function toMessagesStream(
  result: StreamTextResult<ToolSet, RuntimeContext, Output.Output>,
  modelId: string,
): MessagesStream {
  return result.stream.pipeThrough(new MessagesTransformStream(modelId));
}

export class MessagesTransformStream extends TransformStream<
  TextStreamPart<ToolSet>,
  MessagesStreamEvent
> {
  constructor(modelId: string) {
    let blockIndex = 0;
    let currentToolCallId: string | undefined;

    super({
      start(controller) {
        const emptyMessage: Messages = {
          id: `msg_${crypto.randomUUID()}`,
          type: "message",
          role: "assistant",
          content: [],
          model: modelId,
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        };

        controller.enqueue({
          event: "message_start",
          data: { type: "message_start", message: emptyMessage },
        });
      },

      transform(part, controller) {
        // Not all TextStreamPart types are relevant for Messages SSE format
        // oxlint-disable-next-line switch-exhaustiveness-check
        switch (part.type) {
          case "reasoning-start": {
            controller.enqueue({
              event: "content_block_start",
              data: {
                type: "content_block_start",
                index: blockIndex,
                content_block: { type: "thinking", thinking: "" },
              },
            });
            break;
          }

          case "reasoning-delta": {
            const { signature } = extractReasoningMetadata(part.providerMetadata);
            if (signature) {
              controller.enqueue({
                event: "content_block_delta",
                data: {
                  type: "content_block_delta",
                  index: blockIndex,
                  delta: { type: "signature_delta", signature },
                },
              });
            } else {
              controller.enqueue({
                event: "content_block_delta",
                data: {
                  type: "content_block_delta",
                  index: blockIndex,
                  delta: { type: "thinking_delta", thinking: part.text },
                },
              });
            }
            break;
          }

          case "reasoning-end": {
            controller.enqueue({
              event: "content_block_stop",
              data: { type: "content_block_stop", index: blockIndex },
            });
            blockIndex++;
            break;
          }

          case "text-start": {
            controller.enqueue({
              event: "content_block_start",
              data: {
                type: "content_block_start",
                index: blockIndex,
                content_block: { type: "text", text: "" },
              },
            });
            break;
          }

          case "text-delta": {
            controller.enqueue({
              event: "content_block_delta",
              data: {
                type: "content_block_delta",
                index: blockIndex,
                delta: { type: "text_delta", text: part.text },
              },
            });
            break;
          }

          case "text-end": {
            controller.enqueue({
              event: "content_block_stop",
              data: { type: "content_block_stop", index: blockIndex },
            });
            blockIndex++;
            break;
          }

          case "tool-input-start": {
            currentToolCallId = part.id;

            const contentBlock: Extract<
              ContentBlockStartEvent["data"]["content_block"],
              { type: "tool_use" }
            > = {
              type: "tool_use",
              id: part.id,
              name: normalizeToolName(part.toolName),
              input: {},
            };
            if (part.providerMetadata) contentBlock.extra_content = part.providerMetadata;

            controller.enqueue({
              event: "content_block_start",
              data: {
                type: "content_block_start",
                index: blockIndex,
                content_block: contentBlock,
              },
            });
            break;
          }

          case "tool-input-delta": {
            controller.enqueue({
              event: "content_block_delta",
              data: {
                type: "content_block_delta",
                index: blockIndex,
                delta: { type: "input_json_delta", partial_json: part.delta },
              },
            });
            break;
          }

          case "tool-call": {
            // If we had streaming tool input, close the block
            if (currentToolCallId === part.toolCallId) {
              controller.enqueue({
                event: "content_block_stop",
                data: { type: "content_block_stop", index: blockIndex },
              });
              blockIndex++;
              currentToolCallId = undefined;
            } else {
              // Non-streaming tool call: emit start + stop
              const contentBlock: Extract<
                ContentBlockStartEvent["data"]["content_block"],
                { type: "tool_use" }
              > = {
                type: "tool_use",
                id: part.toolCallId,
                name: normalizeToolName(part.toolName),
                input: {},
              };
              if (part.providerMetadata) contentBlock.extra_content = part.providerMetadata;
              controller.enqueue({
                event: "content_block_start",
                data: {
                  type: "content_block_start",
                  index: blockIndex,
                  content_block: contentBlock,
                },
              });
              const inputStr =
                typeof part.input === "string"
                  ? part.input
                  : JSON.stringify(stripEmptyKeys(part.input as Record<string, unknown>));
              if (inputStr) {
                controller.enqueue({
                  event: "content_block_delta",
                  data: {
                    type: "content_block_delta",
                    index: blockIndex,
                    delta: { type: "input_json_delta", partial_json: inputStr },
                  },
                });
              }
              controller.enqueue({
                event: "content_block_stop",
                data: { type: "content_block_stop", index: blockIndex },
              });
              blockIndex++;
            }
            break;
          }

          case "finish-step": {
            // No-op for messages; metadata is not surfaced in Anthropic stream format
            break;
          }

          case "finish": {
            const stopReason = mapStopReason(part.finishReason);

            controller.enqueue({
              event: "message_delta",
              data: {
                type: "message_delta",
                delta: { stop_reason: stopReason, stop_sequence: null },
                usage: mapUsage(part.totalUsage),
              },
            });

            controller.enqueue({
              event: "message_stop",
              data: { type: "message_stop" },
            });
            break;
          }

          case "error": {
            const message = part.error instanceof Error ? part.error.message : String(part.error);
            controller.enqueue({
              event: "error",
              data: {
                type: "error",
                error: { type: "api_error", message },
              },
            });
            break;
          }

          default:
            break;
        }
      },
    });
  }
}
