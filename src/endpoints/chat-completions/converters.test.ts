import { describe, expect, test } from "bun:test";

import type {
  GenerateTextResult,
  ToolSet,
  Output,
  TextPart,
  FilePart,
  LanguageModelUsage,
  AssistantModelMessage,
  TextStreamPart,
} from "ai";

import type { RuntimeContext } from "../shared/converters.ts";
import {
  ChatCompletionsTransformStream,
  convertToTextCallOptions,
  toChatCompletions,
  toChatCompletionsAssistantMessage,
  toChatCompletionsToolCall,
  toChatCompletionsUsage,
  toChatCompletionsFinishReason,
  fromChatCompletionsAssistantMessage,
  fromChatCompletionsToolResultMessage,
} from "./converters.ts";
import type { ChatCompletionsAssistantMessageDelta, ChatCompletionsToolMessage } from "./schema.ts";

test("interrupted output uses a supported chat completion finish reason", () => {
  expect(toChatCompletionsFinishReason("interrupted")).toBe("stop");
});

const mockUsage = (overrides: Partial<LanguageModelUsage> = {}): LanguageModelUsage =>
  ({
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    inputTokenDetails: {
      cacheReadTokens: undefined,
      cacheWriteTokens: undefined,
      noCacheTokens: undefined,
    },
    outputTokenDetails: {
      textTokens: undefined,
      reasoningTokens: undefined,
    },
    ...overrides,
  }) satisfies LanguageModelUsage;

const mockGenerateTextResult = (
  overrides: Partial<GenerateTextResult<ToolSet, RuntimeContext, Output.Output>["finalStep"]>,
): GenerateTextResult<ToolSet, RuntimeContext, Output.Output> => {
  const result = {
    text: "",
    toolCalls: [],
    staticToolCalls: [],
    dynamicToolCalls: [],
    toolResults: [],
    staticToolResults: [],
    dynamicToolResults: [],
    finishReason: "stop",
    usage: mockUsage(),
    warnings: [],
    content: [],
    reasoning: [],
    reasoningText: undefined,
    files: [],
    sources: [],
    rawFinishReason: undefined,
    request: {},
    response: {
      id: "res-1",
      modelId: "mock",
      timestamp: new Date(),
      messages: [],
    },
    responseMessages: [],
    providerMetadata: undefined,
    steps: [],
    output: undefined,
    ...overrides,
  };

  // AI SDK v7 reads final-step values off `finalStep`; mirror the top-level
  // fields so tests can keep declaring them in one place.
  return {
    ...result,
    finalStep: { ...result, stepNumber: 0 },
  } as unknown as GenerateTextResult<ToolSet, RuntimeContext, Output.Output>;
};

const streamDeltas = async (parts: TextStreamPart<ToolSet>[]) => {
  const source = new ReadableStream<TextStreamPart<ToolSet>>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });

  const deltas: ChatCompletionsAssistantMessageDelta[] = [];
  for await (const frame of source.pipeThrough(new ChatCompletionsTransformStream("mock"))) {
    if (frame.data instanceof Error) throw frame.data;
    deltas.push(frame.data.choices[0]!.delta);
  }
  return deltas;
};

describe("Chat Completions Converters", () => {
  describe("fromChatCompletionsToolResultMessage", () => {
    test("should handle tool message with string content", () => {
      const assistantMessage = {
        role: "assistant" as const,
        tool_calls: [
          {
            id: "call_1",
            type: "function" as const,
            function: { name: "test_tool", arguments: "{}" },
          },
        ],
      };
      const toolById = new Map<string, ChatCompletionsToolMessage>([
        ["call_1", { role: "tool", content: "hello world", tool_call_id: "call_1" }],
      ]);

      const result = fromChatCompletionsToolResultMessage(assistantMessage, toolById);
      expect(result).toBeDefined();
      expect(result!.content[0]).toMatchObject({
        type: "tool-result",
        toolCallId: "call_1",
        output: { type: "text", value: "hello world" },
      });
    });

    test("should handle tool message with content parts array", () => {
      const assistantMessage = {
        role: "assistant" as const,
        tool_calls: [
          {
            id: "call_1",
            type: "function" as const,
            function: { name: "test_tool", arguments: "{}" },
          },
        ],
      };
      const toolById = new Map<string, ChatCompletionsToolMessage>([
        [
          "call_1",
          {
            role: "tool",
            content: [
              { type: "text", text: "part 1" },
              { type: "text", text: " part 2" },
            ],
            tool_call_id: "call_1",
          },
        ],
      ]);

      const result = fromChatCompletionsToolResultMessage(assistantMessage, toolById);
      expect(result).toBeDefined();
      expect(result!.content[0]).toMatchObject({
        type: "tool-result",
        toolCallId: "call_1",
        output: {
          type: "content",
          value: [
            { type: "text", text: "part 1" },
            { type: "text", text: " part 2" },
          ],
        },
      });
    });

    test("should handle tool message with content parts array containing JSON string", () => {
      const assistantMessage = {
        role: "assistant" as const,
        tool_calls: [
          {
            id: "call_1",
            type: "function" as const,
            function: { name: "test_tool", arguments: "{}" },
          },
        ],
      };
      const toolById = new Map<string, ChatCompletionsToolMessage>([
        [
          "call_1",
          {
            role: "tool",
            content: [{ type: "text", text: '{"result": "success"}' }],
            tool_call_id: "call_1",
          },
        ],
      ]);

      const result = fromChatCompletionsToolResultMessage(assistantMessage, toolById);
      expect(result).toBeDefined();
      expect(result!.content[0]).toMatchObject({
        type: "tool-result",
        toolCallId: "call_1",
        output: {
          type: "content",
          value: [{ type: "text", text: '{"result": "success"}' }],
        },
      });
    });
  });

  describe("toChatCompletionsAssistantMessage", () => {
    test("should pass through providerMetadata to extra_content", () => {
      const mockResult = mockGenerateTextResult({
        text: "hello",
        content: [
          {
            type: "text",
            text: "hello",
            providerMetadata: {
              vertex: {
                thought_signature: "signature-abc",
              },
            },
          },
        ],
      });

      const message = toChatCompletionsAssistantMessage(mockResult);

      expect(message.extra_content).toEqual({
        vertex: {
          thought_signature: "signature-abc",
        },
      });
    });

    test("should pass through providerMetadata to tool calls", () => {
      const mockResult = mockGenerateTextResult({
        finishReason: "tool-calls",
        toolCalls: [
          {
            type: "tool-call",
            toolCallId: "call_123",
            toolName: "get_weather",
            input: { location: "London" },
            providerMetadata: {
              vertex: { thought_signature: "tool-signature" },
            },
          },
        ],
      });

      const message = toChatCompletionsAssistantMessage(mockResult);

      expect(message.tool_calls![0]!.extra_content).toEqual({
        vertex: { thought_signature: "tool-signature" },
      });
    });

    test("should extract reasoning_details from reasoning parts", () => {
      const mockResult = mockGenerateTextResult({
        text: "Final answer.",
        content: [
          {
            type: "reasoning",
            text: "I am thinking...",
            providerMetadata: {
              anthropic: {
                signature: "sig-123",
              },
            },
          },
          {
            type: "text",
            text: "Final answer.",
          },
        ],
        reasoningText: "I am thinking...",
      });

      const message = toChatCompletionsAssistantMessage(mockResult);

      expect(message.reasoning).toBe("I am thinking...");
      expect(message.reasoning_details![0]).toMatchObject({
        type: "reasoning.text",
        text: "I am thinking...",
        signature: "sig-123",
        format: "anthropic-claude-v1",
        index: 0,
      });
      expect(message.reasoning_details![0]!.id).toStartWith("reasoning-");
      expect(message.content).toBe("Final answer.");
    });

    test("should handle redacted/encrypted reasoning", () => {
      const mockResult = mockGenerateTextResult({
        content: [
          {
            type: "reasoning",
            text: "",
            providerMetadata: {
              anthropic: {
                redactedData: "encrypted-content",
              },
            },
          },
        ],
      });

      const message = toChatCompletionsAssistantMessage(mockResult);

      expect(message.reasoning_details![0]).toMatchObject({
        type: "reasoning.encrypted",
        data: "encrypted-content",
      });
      expect(message.reasoning_details![0]!.text).toBeUndefined();
      expect(message.reasoning_details![0]!.signature).toBeUndefined();
    });

    test("should mirror a tool call thought signature into reasoning_details", () => {
      const mockResult = mockGenerateTextResult({
        finishReason: "tool-calls",
        toolCalls: [
          {
            type: "tool-call",
            toolCallId: "call_123",
            toolName: "get_weather",
            input: { location: "London" },
            providerMetadata: { vertex: { thought_signature: "tool-signature" } },
          },
        ],
      });

      const message = toChatCompletionsAssistantMessage(mockResult);

      expect(message.reasoning_details).toEqual([
        {
          id: "call_123",
          index: 0,
          type: "reasoning.encrypted",
          data: "tool-signature",
          format: "google-gemini-v1",
        },
      ]);
    });

    test("should emit OpenAI encrypted reasoning once per item", () => {
      const providerMetadata = {
        openai: { itemId: "rs_1", reasoningEncryptedContent: "encrypted-trace" },
      };
      const mockResult = mockGenerateTextResult({
        content: [
          { type: "reasoning", text: "First summary.", providerMetadata },
          { type: "reasoning", text: "Second summary.", providerMetadata },
        ],
      });

      const message = toChatCompletionsAssistantMessage(mockResult);

      expect(message.reasoning_details).toEqual([
        {
          id: "rs_1",
          index: 0,
          type: "reasoning.text",
          text: "First summary.",
          signature: undefined,
          format: "openai-responses-v1",
        },
        {
          id: "rs_1",
          index: 1,
          type: "reasoning.encrypted",
          data: "encrypted-trace",
          format: "openai-responses-v1",
        },
        {
          id: "rs_1",
          index: 2,
          type: "reasoning.text",
          text: "Second summary.",
          signature: undefined,
          format: "openai-responses-v1",
        },
      ]);
    });
  });

  describe("ChatCompletionsTransformStream", () => {
    test("should emit a thought signature detail alongside the tool call", async () => {
      const deltas = await streamDeltas([
        {
          type: "reasoning-delta",
          id: "r1",
          text: "Thinking...",
          providerMetadata: { vertex: {} },
        },
        {
          type: "tool-call",
          toolCallId: "call_123",
          toolName: "get_weather",
          input: { location: "London" },
          providerMetadata: { vertex: { thought_signature: "tool-signature" } },
        },
      ] as unknown as TextStreamPart<ToolSet>[]);

      expect(deltas[0]!.reasoning_details![0]!.index).toBe(0);
      expect(deltas[1]!.tool_calls![0]!.id).toBe("call_123");
      // A separate index, so clients merging deltas by index keep them apart.
      expect(deltas[1]!.reasoning_details).toEqual([
        {
          id: "call_123",
          index: 1,
          type: "reasoning.encrypted",
          data: "tool-signature",
          format: "google-gemini-v1",
        },
      ]);
    });

    test("should emit Anthropic redacted thinking from reasoning-start", async () => {
      const deltas = await streamDeltas([
        {
          type: "reasoning-start",
          id: "0",
          providerMetadata: { anthropic: { redactedData: "redacted-blob" } },
        },
        { type: "reasoning-start", id: "1" },
        { type: "reasoning-delta", id: "1", text: "Thinking..." },
      ] as unknown as TextStreamPart<ToolSet>[]);

      expect(deltas).toHaveLength(2);
      expect(deltas[0]!.reasoning_details).toEqual([
        {
          id: "0",
          index: 0,
          type: "reasoning.encrypted",
          data: "redacted-blob",
          format: "anthropic-claude-v1",
        },
      ]);
      expect(deltas[1]!.reasoning).toBe("Thinking...");
    });

    test("should emit OpenAI encrypted reasoning once, on reasoning-end", async () => {
      const providerMetadata = {
        openai: { itemId: "rs_1", reasoningEncryptedContent: "encrypted-trace" },
      };
      const deltas = await streamDeltas([
        { type: "reasoning-delta", id: "rs_1:0", text: "Summary.", providerMetadata },
        { type: "reasoning-end", id: "rs_1:0", providerMetadata },
        { type: "reasoning-end", id: "rs_1:1", providerMetadata },
      ] as unknown as TextStreamPart<ToolSet>[]);

      expect(deltas).toHaveLength(2);
      expect(deltas[1]!.reasoning_details).toEqual([
        {
          id: "rs_1",
          index: 1,
          type: "reasoning.encrypted",
          data: "encrypted-trace",
          format: "openai-responses-v1",
        },
      ]);
    });
  });

  describe("fromChatCompletionsAssistantMessage", () => {
    test("should convert reasoning_details back to reasoning parts with unknown providerOptions", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: "The result is 42.",
        reasoning_details: [
          {
            type: "reasoning.text",
            text: "Thinking hard...",
            signature: "sig-xyz",
            format: "unknown",
            index: 0,
          },
        ],
      });

      expect(Array.isArray(message.content)).toBe(true);
      const content = message.content;
      expect(content).toHaveLength(2);
      expect(content[0]).toEqual({
        type: "reasoning",
        text: "Thinking hard...",
        providerOptions: {
          unknown: {
            signature: "sig-xyz",
            thoughtSignature: "sig-xyz",
          },
        },
      });
      expect(content[1]).toEqual({
        type: "text",
        text: "The result is 42.",
      });
    });

    test("should convert reasoning.encrypted back to reasoning parts", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: "Hello",
        reasoning_details: [
          {
            type: "reasoning.encrypted",
            data: "secret-data",
            format: "unknown",
            index: 0,
          },
        ],
      });

      expect(Array.isArray(message.content)).toBe(true);
      const content = message.content;
      expect(content[0]).toEqual({
        type: "reasoning",
        text: "",
        providerOptions: {
          unknown: {
            redactedData: "secret-data",
            reasoningEncryptedContent: "secret-data",
          },
        },
      });
    });

    test("should reattach a gemini thought signature to its tool call", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: null,
        reasoning_details: [
          {
            id: "call_1",
            index: 0,
            type: "reasoning.encrypted",
            data: "thought-sig",
            format: "google-gemini-v1",
          },
        ],
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "bash", arguments: "{}" } },
          { id: "call_2", type: "function", function: { name: "bash", arguments: "{}" } },
        ],
      });

      const content = message.content;
      // The signature entry becomes tool call options, never a reasoning part.
      expect(content).toHaveLength(2);
      expect(content[0]).toMatchObject({
        type: "tool-call",
        toolCallId: "call_1",
        providerOptions: { unknown: { thoughtSignature: "thought-sig" } },
      });
      expect(content[1]).toEqual({
        type: "tool-call",
        toolCallId: "call_2",
        toolName: "bash",
        input: {},
      });
    });

    test("should prefer extra_content over reasoning_details for tool call signatures", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: null,
        reasoning_details: [
          {
            id: "call_1",
            index: 0,
            type: "reasoning.encrypted",
            data: "from-details",
            format: "google-gemini-v1",
          },
        ],
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "bash", arguments: "{}" },
            extra_content: { vertex: { thought_signature: "from-extra-content" } },
          },
        ],
      });

      expect(message.content[0]).toMatchObject({
        providerOptions: { vertex: { thought_signature: "from-extra-content" } },
      });
    });

    test("should merge OpenAI text and encrypted entries onto one reasoning part", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: "Done.",
        reasoning_details: [
          {
            id: "rs_1",
            index: 0,
            type: "reasoning.text",
            text: "Summary.",
            format: "openai-responses-v1",
          },
          {
            id: "rs_1",
            index: 1,
            type: "reasoning.encrypted",
            data: "encrypted-trace",
            format: "openai-responses-v1",
          },
        ],
      });

      const content = message.content;
      expect(content).toHaveLength(2);
      expect(content[0]).toEqual({
        type: "reasoning",
        text: "Summary.",
        providerOptions: {
          unknown: {
            itemId: "rs_1",
            redactedData: "encrypted-trace",
            reasoningEncryptedContent: "encrypted-trace",
          },
        },
      });
    });

    test("should push a message-level thought signature onto the text part", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: "Let me check the weather.",
        extra_content: { vertex: { thought_signature: "text-sig" } },
      });

      expect(message.content[0]).toEqual({
        type: "text",
        text: "Let me check the weather.",
        providerOptions: { unknown: { thoughtSignature: "text-sig" } },
      });
    });

    test("should handle both content and tool_calls", () => {
      const message = fromChatCompletionsAssistantMessage({
        role: "assistant",
        content: "I will call a tool.",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "my_tool",
              arguments: "{}",
            },
          },
        ],
      });

      expect(Array.isArray(message.content)).toBe(true);
      const content = message.content;
      expect(content).toHaveLength(2);
      expect(content[0]).toEqual({
        type: "text",
        text: "I will call a tool.",
      });
      expect(content[1]).toEqual({
        type: "tool-call",
        toolCallId: "call_1",
        toolName: "my_tool",
        input: {},
      });
    });
  });

  describe("convertToTextCallOptions", () => {
    test("should pass parallel_tool_calls in providerOptions", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        parallel_tool_calls: true,
      });
      expect(result.providerOptions["unknown"]).toMatchObject({
        parallel_tool_calls: true,
      });
    });

    test("should use max_completion_tokens when present", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        max_completion_tokens: 200,
      });
      expect(result.maxOutputTokens).toBe(200);
    });

    test("should use max_tokens when max_completion_tokens is absent", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 100,
      });
      expect(result.maxOutputTokens).toBe(100);
    });

    test("should favor max_completion_tokens over max_tokens when both are present", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 100,
        max_completion_tokens: 200,
      });
      expect(result.maxOutputTokens).toBe(200);
    });

    test("should handle neither being present", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
      });
      expect(result.maxOutputTokens).toBeUndefined();
    });

    test("should convert response_format json_schema to output.object", async () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "weather",
            description: "Structured weather response",
            schema: {
              type: "object",
              properties: {
                city: { type: "string" },
              },
              required: ["city"],
              additionalProperties: false,
            },
            strict: true,
          },
        },
      });

      expect(result.output!.name).toBe("object");

      const parsed: unknown = await result.output!.parseCompleteOutput(
        {
          text: '{"city":"San Francisco"}',
        },
        {
          response: {
            id: "res-1",
            modelId: "mock",
            timestamp: new Date(),
          },
          usage: mockUsage(),
          finishReason: "stop",
        },
      );

      expect(parsed).toEqual({ city: "San Francisco" });
    });

    test("should treat response_format text as default text output", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        response_format: {
          type: "text",
        },
      });

      expect(result.output).toBeUndefined();
    });

    test("should throw error when image_url has non-image media type", () => {
      expect(() =>
        convertToTextCallOptions({
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: {
                    url: "data:application/pdf;base64,aGVsbG8=",
                  },
                },
              ],
            },
          ],
        }),
      ).toThrow(/Unsupported image media type/u);
    });

    test("should forward an OpenRouter file_data remote URL to the provider", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "file",
                file: { filename: "report.pdf", file_data: "https://example.com/report.pdf" },
              },
            ],
          },
        ],
      });

      expect(result.messages[0]!.content).toEqual([
        {
          type: "file",
          data: new URL("https://example.com/report.pdf"),
          filename: "report.pdf",
          mediaType: "application/pdf",
        },
      ]);
    });

    test.each([
      [
        "the URL extension",
        { file_data: "https://example.com/files/report.PDF" },
        "application/pdf",
      ],
      [
        "the filename extension",
        { file_data: "https://example.com/download?id=1", filename: "notes.csv" },
        "text/csv",
      ],
      [
        "an explicit media_type",
        { file_data: "https://example.com/download?id=1", media_type: "application/pdf" },
        "application/pdf",
      ],
      // A top-level type lets the AI SDK adopt the downloaded file's Content-Type.
      [
        "nothing (top-level fallback)",
        { file_data: "https://example.com/download" },
        "application",
      ],
    ])("should resolve a file_data remote URL media type from %s", (_, file, mediaType) => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: [{ type: "file", file }] }],
      });

      expect(result.messages[0]!.content).toEqual([
        expect.objectContaining({ type: "file", data: new URL(file.file_data), mediaType }),
      ]);
    });

    test("should let an explicit media_type override a file_data data URL or bare base64", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "file",
                file: {
                  file_data: "data:application/octet-stream;base64,aGVsbG8=",
                  media_type: "application/pdf",
                },
              },
              { type: "file", file: { file_data: "aGVsbG8=", media_type: "text/plain" } },
            ],
          },
        ],
      });

      expect(result.messages[0]!.content).toEqual([
        expect.objectContaining({ mediaType: "application/pdf" }),
        expect.objectContaining({ mediaType: "text/plain" }),
      ]);
    });

    test("should decode an OpenRouter file_data data URL with an uppercase scheme", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "file",
                file: { filename: "a.pdf", file_data: "DATA:application/pdf;base64,aGVsbG8=" },
              },
            ],
          },
        ],
      });

      expect(result.messages[0]!.content).toEqual([
        {
          type: "file",
          data: new Uint8Array([104, 101, 108, 108, 111]),
          filename: "a.pdf",
          mediaType: "application/pdf",
        },
      ]);
    });

    test("should reject an OpenRouter file_data URL with a non-HTTP(S) scheme", () => {
      expect(() =>
        convertToTextCallOptions({
          messages: [
            {
              role: "user",
              content: [{ type: "file", file: { file_data: "file:///etc/passwd" } }],
            },
          ],
        }),
      ).toThrow(/Unsupported file URL protocol/u);
    });

    test("should convert input_audio content parts to file user content", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: {
                  data: "aGVsbG8=",
                  format: "wav",
                },
              },
            ],
          },
        ],
      });

      const userMessage = result.messages[0]!;
      expect(userMessage.role).toBe("user");
      expect(Array.isArray(userMessage.content)).toBe(true);

      const part = (userMessage.content as FilePart[])[0]!;
      expect(part.type).toBe("file");
      expect(part.mediaType).toBe("audio/wav");
      expect(part.data).toBeInstanceOf(Uint8Array);
      expect(Array.from(part.data as Uint8Array)).toEqual([104, 101, 108, 108, 111]);
    });

    test("should map tool_choice 'validated' to 'auto'", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        tool_choice: "validated",
      });
      expect(result.toolChoice).toBe("auto");
    });

    test("should map allowed_tools to activeTools and auto mode", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        tool_choice: {
          type: "allowed_tools",
          allowed_tools: {
            mode: "auto",
            tools: [
              {
                type: "function",
                function: { name: "get_weather" },
              },
            ],
          },
        },
      });

      expect(result.toolChoice).toBe("auto");
      expect(result.activeTools).toEqual(["get_weather"]);
    });

    test("should map allowed_tools required mode to required", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        tool_choice: {
          type: "allowed_tools",
          allowed_tools: {
            mode: "required",
            tools: [
              {
                type: "function",
                function: { name: "get_weather" },
              },
            ],
          },
        },
      });

      expect(result.toolChoice).toBe("required");
      expect(result.activeTools).toEqual(["get_weather"]);
    });

    test("should convert function tools into tool set entries", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              description: "Get weather",
              parameters: {
                type: "object",
                properties: {},
              },
            },
          },
        ],
      });

      expect(result.tools).toBeDefined();
      expect(Object.keys(result.tools!)).toEqual(["get_weather"]);
    });

    test("should drop hosted tools when mixed with function tools", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              description: "Get weather",
              parameters: { type: "object", properties: {} },
            },
          },
          { type: "web_search" },
          { type: "file_search", vector_store_ids: ["vs_123"] },
        ],
      });

      expect(result.tools).toBeDefined();
      expect(Object.keys(result.tools!)).toEqual(["get_weather"]);
    });

    test("should leave tools undefined when only hosted tools are present", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "web_search" }, { type: "code_interpreter" }],
      });

      expect(result.tools).toBeUndefined();
    });

    test("should map prompt cache options into providerOptions.unknown", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "system", content: "You are concise." }],
        prompt_cache_key: "tenant:docs:v1",
        prompt_cache_retention: "24h",
      });

      expect(result.providerOptions).toEqual({
        unknown: {
          prompt_cache_key: "tenant:docs:v1",
          prompt_cache_retention: "24h",
          cache_control: {
            type: "ephemeral",
            ttl: "24h",
          },
        },
      });
    });

    test("should sync retention from cache_control ttl", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "system", content: "You are concise." }],
        cache_control: {
          type: "ephemeral",
          ttl: "5m",
        },
      });

      expect(result.providerOptions).toEqual({
        unknown: {
          prompt_cache_retention: "in-memory",
          cache_control: {
            type: "ephemeral",
            ttl: "5m",
          },
        },
      });
    });

    test("should preserve cache_control on message and content parts", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "system",
            content: "Policy block",
            cache_control: { type: "ephemeral", ttl: "1h" },
          },
          {
            role: "user",
            content: [{ type: "text", text: "Question", cache_control: { type: "ephemeral" } }],
          },
        ],
      });

      expect(result.messages[0]!.providerOptions!["unknown"]!["cache_control"]).toEqual({
        type: "ephemeral",
        ttl: "1h",
      });
      expect(
        (result.messages[1]!.content[0] as TextPart).providerOptions!["unknown"]!["cache_control"],
      ).toEqual({
        type: "ephemeral",
      });
    });

    test("should preserve extra_content and cache_control on assistant message", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "assistant",
            content: "Response",
            cache_control: { type: "ephemeral", ttl: "1h" },
            extra_content: {
              google: {
                thought: "thinking...",
              },
            },
          },
        ],
      });

      const msg = result.messages[0] as AssistantModelMessage;
      expect(msg.providerOptions).toEqual({
        google: {
          thought: "thinking...",
        },
        unknown: {
          cache_control: { type: "ephemeral", ttl: "1h" },
        },
      });
    });

    test("should normalize array content in system message to string", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "system",
            content: [{ type: "text", text: "You are a helpful assistant." }],
          },
          { role: "user", content: "hi" },
        ],
      });

      expect(result.messages[0]).toMatchObject({
        role: "system",
        content: "You are a helpful assistant.",
      });
    });

    test("should concatenate multiple array content parts in system message", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "system",
            content: [
              { type: "text", text: "You are Brave Assistant, " },
              { type: "text", text: "a helpful AI." },
            ],
          },
          { role: "user", content: "hi" },
        ],
      });

      expect(result.messages[0]).toMatchObject({
        role: "system",
        content: "You are Brave Assistant, a helpful AI.",
      });
    });

    test("should preserve cache_control on system message with array content", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "system",
            content: [{ type: "text", text: "Policy block" }],
            cache_control: { type: "ephemeral", ttl: "1h" },
          },
        ],
      });

      expect(result.messages[0]).toMatchObject({
        role: "system",
        content: "Policy block",
      });
      expect(result.messages[0]!.providerOptions!["unknown"]!["cache_control"]).toEqual({
        type: "ephemeral",
        ttl: "1h",
      });
    });

    test("should convert developer messages to system role", () => {
      const result = convertToTextCallOptions({
        messages: [
          { role: "developer", content: "You are concise." },
          { role: "user", content: "hi" },
        ],
      });

      expect(result.messages).toEqual([
        { role: "system", content: "You are concise." },
        { role: "user", content: "hi" },
      ]);
    });

    test("should normalize array content and cache_control in developer message", () => {
      const result = convertToTextCallOptions({
        messages: [
          {
            role: "developer",
            content: [
              { type: "text", text: "You are Brave Assistant, " },
              { type: "text", text: "a helpful AI." },
            ],
            cache_control: { type: "ephemeral", ttl: "1h" },
          },
          { role: "user", content: "hi" },
        ],
      });

      expect(result.messages[0]).toMatchObject({
        role: "system",
        content: "You are Brave Assistant, a helpful AI.",
      });
      expect(result.messages[0]!.providerOptions!["unknown"]!["cache_control"]).toEqual({
        type: "ephemeral",
        ttl: "1h",
      });
    });

    test("should map service_tier into providerOptions.unknown", () => {
      const result = convertToTextCallOptions({
        messages: [{ role: "user", content: "hi" }],
        service_tier: "priority",
      });

      expect(result.providerOptions).toEqual({
        unknown: {
          service_tier: "priority",
        },
      });
    });
  });

  describe("toChatCompletions", () => {
    const returnedServiceTierCases = [
      { provider: "openai", value: "auto", expected: "auto" },
      { provider: "openai", value: "flex", expected: "flex" },
      { provider: "groq", value: "on_demand", expected: "default" },
      { provider: "groq", value: "performance", expected: "priority" },
      { provider: "bedrock", value: "reserved", expected: "scale" },
    ] as const;

    for (const { provider, value, expected } of returnedServiceTierCases) {
      test(`should normalize returned ${provider} service tier ${value}`, () => {
        const completion = toChatCompletions(
          mockGenerateTextResult({
            finishReason: "stop",
            text: "hello",
            content: [{ type: "text", text: "hello" }],
            providerMetadata: {
              [provider]: {
                service_tier: value,
              },
            },
          }),
          "openai/gpt-5",
        );

        expect(completion.service_tier).toBe(expected);
      });
    }

    const geminiTrafficTypeCases = [
      { trafficType: "ON_DEMAND", expected: "default" },
      { trafficType: "ON_DEMAND_FLEX", expected: "flex" },
      { trafficType: "ON_DEMAND_PRIORITY", expected: "priority" },
      { trafficType: "PROVISIONED_THROUGHPUT", expected: "scale" },
      { trafficType: "TRAFFIC_TYPE_UNSPECIFIED", expected: "auto" },
    ] as const;

    for (const { trafficType, expected } of geminiTrafficTypeCases) {
      test(`should parse Gemini trafficType fallback ${trafficType}`, () => {
        const completion = toChatCompletions(
          mockGenerateTextResult({
            finishReason: "stop",
            text: "hello",
            content: [{ type: "text", text: "hello" }],
            providerMetadata: {
              vertex: {
                usage_metadata: {
                  traffic_type: trafficType,
                },
              },
            },
          }),
          "google/gemini-3.1-pro-preview",
        );

        expect(completion.service_tier).toBe(expected);
      });
    }

    test("should not set service_tier when metadata is missing", () => {
      const completion = toChatCompletions(
        mockGenerateTextResult({
          finishReason: "stop",
          text: "hello",
          content: [{ type: "text", text: "hello" }],
        }),
        "openai/gpt-5",
      );

      expect(completion.service_tier).toBeUndefined();
    });
  });

  describe("toChatCompletionsUsage", () => {
    test("should include cached token details", () => {
      const usage = toChatCompletionsUsage({
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        inputTokenDetails: {
          cacheReadTokens: 60,
          cacheWriteTokens: 10,
          noCacheTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: 20,
          reasoningTokens: undefined,
        },
      });

      expect(usage.prompt_tokens_details).toEqual({
        cached_tokens: 60,
        cache_write_tokens: 10,
      });
    });
  });

  describe("toChatCompletionsToolCall", () => {
    test("should filter top-level empty-string keys from object arguments", () => {
      const call = toChatCompletionsToolCall("call_1", "my_tool", {
        "": {},
        city: "San Francisco",
        nested: {
          "": {},
          country: "US",
        },
      });

      expect(call.function.arguments).toBe(
        JSON.stringify({
          city: "San Francisco",
          nested: {
            "": {},
            country: "US",
          },
        }),
      );
    });

    test("should pass through JSON string arguments unchanged", () => {
      const call = toChatCompletionsToolCall(
        "call_1",
        "my_tool",
        '{"":{},"city":"San Francisco","nested":{"":{},"country":"US"}}',
      );

      expect(call.function.arguments).toBe(
        '{"":{},"city":"San Francisco","nested":{"":{},"country":"US"}}',
      );
    });

    test("should normalize invalid tool names", () => {
      const call = toChatCompletionsToolCall("call_1", "bad. Tool- name1!@", {});
      expect(call.function.name).toBe("bad._Tool-_name1__");
    });

    test("should truncate tool names longer than 128 chars", () => {
      const call = toChatCompletionsToolCall("call_1", "a".repeat(200), {});
      expect(call.function.name).toHaveLength(128);
      expect(call.function.name).toBe("a".repeat(128));
    });
  });
});
