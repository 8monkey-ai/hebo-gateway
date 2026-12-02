import * as z from "zod";

import type { SseErrorFrame, SseFrame } from "../../utils/stream.ts";
import {
  CacheControlSchema as ChatCompletionsCacheControlSchema,
  type CacheControl as ChatCompletionsCacheControl,
  ReasoningEffortSchema as ChatCompletionsReasoningEffortSchema,
  type ReasoningEffort as ChatCompletionsReasoningEffort,
  ReasoningConfigSchema as ChatCompletionsReasoningConfigSchema,
  type ReasoningConfig as ChatCompletionsReasoningConfig,
  ServiceTierSchema as ChatCompletionsServiceTierSchema,
  type ServiceTier as ChatCompletionsServiceTier,
  ProviderMetadataSchema as ChatCompletionsProviderMetadataSchema,
  type ProviderMetadata as ChatCompletionsProviderMetadata,
  ContentPartAudioSchema as ChatCompletionsContentPartAudioSchema,
  type ContentPartAudio as ChatCompletionsContentPartAudio,
  TraceSchema,
} from "../shared/schema.ts";

export {
  ChatCompletionsCacheControlSchema,
  type ChatCompletionsCacheControl,
  ChatCompletionsReasoningEffortSchema,
  type ChatCompletionsReasoningEffort,
  ChatCompletionsReasoningConfigSchema,
  type ChatCompletionsReasoningConfig,
  ChatCompletionsServiceTierSchema,
  type ChatCompletionsServiceTier,
  ChatCompletionsProviderMetadataSchema,
  type ChatCompletionsProviderMetadata,
  ChatCompletionsContentPartAudioSchema,
  type ChatCompletionsContentPartAudio,
};

export const ChatCompletionsContentPartTextSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  // Extension origin: Anthropic/OpenRouter/Vercel
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});
export type ChatCompletionsContentPartText = z.infer<typeof ChatCompletionsContentPartTextSchema>;

export const ChatCompletionsContentPartImageSchema = z.object({
  type: z.literal("image_url"),
  image_url: z.object({
    url: z.string(),
    detail: z.enum(["low", "high", "auto"]).nullish(),
  }),
  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});

// Inline base64 payload with an explicit media type.
const ChatCompletionsFileInlineSchema = z.object({
  data: z.string(),
  media_type: z.string(),
  filename: z.string().nullish(),
});

// Extension origin: OpenRouter — `file_data` is a data URL or a remote URL.
const ChatCompletionsFileDataSchema = z.object({
  file_data: z.string(),
  // Extension: overrides the media type of the data URL, or of a remote URL / bare
  // base64 that carries none.
  media_type: z.string().nullish().meta({ extension: true }),
  filename: z.string().nullish(),
});

export const ChatCompletionsContentPartFileSchema = z.object({
  type: z.literal("file"),
  file: z.union([ChatCompletionsFileInlineSchema, ChatCompletionsFileDataSchema]),
  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});

export const ChatCompletionsContentPartSchema = z.discriminatedUnion("type", [
  ChatCompletionsContentPartTextSchema,
  ChatCompletionsContentPartImageSchema,
  ChatCompletionsContentPartFileSchema,
  ChatCompletionsContentPartAudioSchema,
]);
export type ChatCompletionsContentPart = z.infer<typeof ChatCompletionsContentPartSchema>;

export const ChatCompletionsToolCallSchema = z.object({
  type: z.literal("function"),
  id: z.string(),
  function: z.object({
    arguments: z.string(),
    name: z.string(),
  }),
  // Extension origin: Gemini
  extra_content: ChatCompletionsProviderMetadataSchema.nullish().meta({ extension: true }),
});
export type ChatCompletionsToolCall = z.infer<typeof ChatCompletionsToolCallSchema>;

export const ChatCompletionsSystemMessageSchema = z.object({
  role: z.literal("system"),
  content: z.union([z.string(), z.array(ChatCompletionsContentPartTextSchema)]),
  name: z.string().nullish(),
  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});
export type ChatCompletionsSystemMessage = z.infer<typeof ChatCompletionsSystemMessageSchema>;

// Replaces `system` for o1-and-newer OpenAI models; treated as system instructions.
export const ChatCompletionsDeveloperMessageSchema = z.object({
  role: z.literal("developer"),
  content: z.union([z.string(), z.array(ChatCompletionsContentPartTextSchema)]),
  name: z.string().nullish(),
  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});
export type ChatCompletionsDeveloperMessage = z.infer<typeof ChatCompletionsDeveloperMessageSchema>;

export const ChatCompletionsUserMessageSchema = z.object({
  role: z.literal("user"),
  content: z.union([z.string(), z.array(ChatCompletionsContentPartSchema)]),
  name: z.string().nullish(),
  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});
export type ChatCompletionsUserMessage = z.infer<typeof ChatCompletionsUserMessageSchema>;

export const ChatCompletionsReasoningDetailSchema = z.object({
  id: z.string().nullish(),
  index: z.int().nonnegative(),
  type: z.string(),
  text: z.string().nullish(),
  signature: z.string().nullish(),
  data: z.string().nullish(),
  summary: z.string().nullish(),
  format: z.string().nullish(),
});
export type ChatCompletionsReasoningDetail = z.infer<typeof ChatCompletionsReasoningDetailSchema>;

export const ChatCompletionsAssistantMessageSchema = z.object({
  role: z.literal("assistant"),
  content: z
    .union([z.string(), z.null(), z.array(ChatCompletionsContentPartTextSchema)])
    .optional(),
  name: z.string().nullish(),
  // FUTURE: This should also support Custom Tool Calls
  tool_calls: z.array(ChatCompletionsToolCallSchema).nullish(),
  // Extension origin: OpenRouter/Vercel
  reasoning: z.string().nullish().meta({ extension: true }),
  // Extension origin: OpenRouter/Vercel
  reasoning_details: z
    .array(ChatCompletionsReasoningDetailSchema)
    .nullish()
    .meta({ extension: true }),
  // Extension origin: Gemini
  extra_content: ChatCompletionsProviderMetadataSchema.nullish().meta({ extension: true }),
  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.nullish().meta({ extension: true }),
});
export type ChatCompletionsAssistantMessage = z.infer<typeof ChatCompletionsAssistantMessageSchema>;

export const ChatCompletionsToolMessageSchema = z.object({
  role: z.literal("tool"),
  content: z.union([z.string(), z.array(ChatCompletionsContentPartTextSchema)]),
  tool_call_id: z.string(),
});
export type ChatCompletionsToolMessage = z.infer<typeof ChatCompletionsToolMessageSchema>;

export const ChatCompletionsMessageSchema = z.discriminatedUnion("role", [
  ChatCompletionsSystemMessageSchema,
  ChatCompletionsDeveloperMessageSchema,
  ChatCompletionsUserMessageSchema,
  ChatCompletionsAssistantMessageSchema,
  ChatCompletionsToolMessageSchema,
]);
export type ChatCompletionsMessage = z.infer<typeof ChatCompletionsMessageSchema>;

export const ChatCompletionsFunctionToolSchema = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string(),
    description: z.string().optional(),
    parameters: z.record(z.string(), z.unknown()),
    strict: z.boolean().optional(),
  }),
  // FUTURE: cache_control support on tools
});
export type ChatCompletionsFunctionTool = z.infer<typeof ChatCompletionsFunctionToolSchema>;

// Hosted/built-in tools (e.g. web_search, file_search, code_interpreter).
// Accepted at the edge so clients like Codex can send their default payload,
// but not executed by the gateway — they are dropped before the AI SDK call
// unless the downstream handler explicitly opts them in.
export const ChatCompletionsHostedToolSchema = z
  .looseObject({
    type: z.string(),
  })
  .refine((value) => value.type !== "function", {
    message: 'Function tools must use the function tool schema (type: "function")',
  });
export type ChatCompletionsHostedTool = z.infer<typeof ChatCompletionsHostedToolSchema>;

export const ChatCompletionsToolSchema = z.union([
  ChatCompletionsFunctionToolSchema,
  ChatCompletionsHostedToolSchema,
]);
export type ChatCompletionsTool = z.infer<typeof ChatCompletionsToolSchema>;

const ChatCompletionsNamedFunctionToolChoiceSchema = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string(),
  }),
});

const ChatCompletionsAllowedFunctionToolChoiceSchema = z.object({
  type: z.literal("allowed_tools"),
  allowed_tools: z.object({
    mode: z.enum(["auto", "required"]),
    tools: z.array(ChatCompletionsNamedFunctionToolChoiceSchema).nonempty(),
  }),
});

export const ChatCompletionsToolChoiceSchema = z.union([
  z.enum(["none", "auto", "required", "validated"]),
  z.discriminatedUnion("type", [
    ChatCompletionsNamedFunctionToolChoiceSchema,
    ChatCompletionsAllowedFunctionToolChoiceSchema,
  ]),
  // FUTURE: Missing CustomTool
]);
export type ChatCompletionsToolChoice = z.infer<typeof ChatCompletionsToolChoiceSchema>;

export const ChatCompletionsResponseFormatJsonSchema = z.object({
  // FUTURE: consider support for legacy json_object (if demand)
  type: z.literal("json_schema"),
  json_schema: z.object({
    name: z.string(),
    description: z.string().optional(),
    schema: z.record(z.string(), z.unknown()),
    // FUTURE: consider support for non-strict mode (for providers that support it)
    strict: z.boolean().optional(),
  }),
});
export const ChatCompletionsResponseFormatTextSchema = z.object({
  type: z.literal("text"),
});
export const ChatCompletionsResponseFormatSchema = z.discriminatedUnion("type", [
  ChatCompletionsResponseFormatJsonSchema,
  ChatCompletionsResponseFormatTextSchema,
]);
export type ChatCompletionsResponseFormat = z.infer<typeof ChatCompletionsResponseFormatSchema>;

export const ChatCompletionsMetadataSchema = z.record(
  z.string().min(1).max(64),
  z.string().max(512),
);
export type ChatCompletionsMetadata = z.infer<typeof ChatCompletionsMetadataSchema>;

const ChatCompletionsInputsSchema = z.object({
  messages: z.array(ChatCompletionsMessageSchema),
  tools: z.array(ChatCompletionsToolSchema).optional(),
  tool_choice: ChatCompletionsToolChoiceSchema.optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.int().nonnegative().optional(),
  max_completion_tokens: z.int().nonnegative().optional(),
  frequency_penalty: z.number().min(-2.0).max(2.0).optional(),
  presence_penalty: z.number().min(-2.0).max(2.0).optional(),
  seed: z.int().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  top_p: z.number().min(0).max(1.0).optional(),
  metadata: ChatCompletionsMetadataSchema.optional(),
  response_format: ChatCompletionsResponseFormatSchema.optional(),
  reasoning_effort: ChatCompletionsReasoningEffortSchema.nullish(),
  service_tier: ChatCompletionsServiceTierSchema.optional(),
  prompt_cache_key: z.string().optional(),
  prompt_cache_retention: z.enum(["in-memory", "24h"]).optional(),
  parallel_tool_calls: z.boolean().optional(),

  // FUTURE: OpenAI configurations
  // logprobs: z.boolean().optional(),
  // top_logprobs: z.number().int().optional(),
  // user: z.string().optional(),

  // Extension origin: OpenRouter/Vercel/Anthropic
  cache_control: ChatCompletionsCacheControlSchema.optional().meta({ extension: true }),
  // Extension origin: OpenRouter
  reasoning: ChatCompletionsReasoningConfigSchema.nullish().meta({ extension: true }),
  // Extension origin: Gemini extra_body
  // https://docs.cloud.google.com/vertex-ai/generative-ai/docs/migrate/openai/overview#extra_body
  extra_body: ChatCompletionsProviderMetadataSchema.optional().meta({ extension: true }),
});
export type ChatCompletionsInputs = z.infer<typeof ChatCompletionsInputsSchema>;

export const ChatCompletionsBodySchema = z.looseObject({
  model: z.string(),
  stream: z.boolean().optional(),
  trace: TraceSchema,
  ...ChatCompletionsInputsSchema.shape,
});
export type ChatCompletionsBody = z.infer<typeof ChatCompletionsBodySchema>;

export const ChatCompletionsFinishReasonSchema = z.enum([
  "stop",
  "length",
  "content_filter",
  "tool_calls",
]);
export type ChatCompletionsFinishReason = z.infer<typeof ChatCompletionsFinishReasonSchema>;

export const ChatCompletionsChoiceSchema = z.object({
  index: z.int().nonnegative(),
  message: ChatCompletionsAssistantMessageSchema,
  finish_reason: ChatCompletionsFinishReasonSchema,
  // FUTURE: model this out
  logprobs: z.unknown().optional(),
});
export type ChatCompletionsChoice = z.infer<typeof ChatCompletionsChoiceSchema>;

export const ChatCompletionsUsageSchema = z.object({
  prompt_tokens: z.int().nonnegative().optional(),
  completion_tokens: z.int().nonnegative().optional(),
  total_tokens: z.int().nonnegative().optional(),
  completion_tokens_details: z
    .object({
      // FUTURE: add missing properties
      reasoning_tokens: z.int().nonnegative().optional(),
    })
    .optional(),
  prompt_tokens_details: z
    .object({
      // FUTURE: add missing properties
      cached_tokens: z.int().nonnegative().optional(),
      // Extension origin: OpenRouter
      cache_write_tokens: z.int().nonnegative().optional().meta({ extension: true }),
    })
    .optional(),
});
export type ChatCompletionsUsage = z.infer<typeof ChatCompletionsUsageSchema>;

export const ChatCompletionsSchema = z.object({
  id: z.string(),
  object: z.literal("chat.completion"),
  created: z.int().nonnegative(),
  model: z.string(),
  choices: z.array(ChatCompletionsChoiceSchema),
  usage: ChatCompletionsUsageSchema.nullable(),
  service_tier: ChatCompletionsServiceTierSchema.optional(),
  // Extension origin: Vercel AI Gateway
  provider_metadata: ChatCompletionsProviderMetadataSchema.optional().meta({ extension: true }),
});
export type ChatCompletions = z.infer<typeof ChatCompletionsSchema>;

export const ChatCompletionsToolCallDeltaSchema = ChatCompletionsToolCallSchema.partial().extend({
  index: z.int().nonnegative(),
});
export type ChatCompletionsToolCallDelta = z.infer<typeof ChatCompletionsToolCallDeltaSchema>;

export const ChatCompletionsAssistantMessageDeltaSchema =
  ChatCompletionsAssistantMessageSchema.partial().extend({
    tool_calls: z.array(ChatCompletionsToolCallDeltaSchema).optional(),
  });
export type ChatCompletionsAssistantMessageDelta = z.infer<
  typeof ChatCompletionsAssistantMessageDeltaSchema
>;

export const ChatCompletionsChoiceDeltaSchema = z.object({
  index: z.int().nonnegative(),
  delta: ChatCompletionsAssistantMessageDeltaSchema,
  finish_reason: ChatCompletionsFinishReasonSchema.nullable(),
  // FUTURE: model this out
  logprobs: z.unknown().optional(),
});
export type ChatCompletionsChoiceDelta = z.infer<typeof ChatCompletionsChoiceDeltaSchema>;

export const ChatCompletionsChunkSchema = z.object({
  id: z.string(),
  object: z.literal("chat.completion.chunk"),
  created: z.int().nonnegative(),
  model: z.string(),
  choices: z.array(ChatCompletionsChoiceDeltaSchema),
  usage: ChatCompletionsUsageSchema.nullable(),
  service_tier: ChatCompletionsServiceTierSchema.optional(),
  // Extension origin: Vercel AI Gateway
  provider_metadata: ChatCompletionsProviderMetadataSchema.optional().meta({ extension: true }),
});
export type ChatCompletionsChunk = z.infer<typeof ChatCompletionsChunkSchema>;
export type ChatCompletionsStream = ReadableStream<SseFrame<ChatCompletionsChunk> | SseErrorFrame>;
