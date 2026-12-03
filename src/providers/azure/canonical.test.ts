import { expect, test } from "bun:test";

import { type AzureOpenAIProviderSettings, createAzure } from "@ai-sdk/azure";

import { loadBundledCatalog } from "../../../test/helpers/catalog.ts";
import { withCanonicalIdsForAzure } from "./canonical.ts";

const azure = createAzure({ apiKey: "test-key", resourceName: "test-resource" });

test("withCanonicalIdsForAzure > strips canonical namespace", () => {
  const provider = withCanonicalIdsForAzure(azure);

  const model = provider.languageModel("openai/gpt-5.6-luna");
  expect(model.modelId).toBe("gpt-5.6-luna");
});

test("withCanonicalIdsForAzure > supports custom deployment names", () => {
  const provider = withCanonicalIdsForAzure(azure, {
    "openai/gpt-5.6-luna": "production-luna",
  });

  const model = provider.languageModel("openai/gpt-5.6-luna");
  expect(model.modelId).toBe("production-luna");
});

test("withCanonicalIdsForAzure > maps transcription models", () => {
  const provider = withCanonicalIdsForAzure(azure, {
    "openai/gpt-transcribe": "production-transcribe",
  });

  expect(provider.transcriptionModel("openai/gpt-transcribe").modelId).toBe(
    "production-transcribe",
  );
  // MAI-Transcribe IDs must stay MAI model names: the Azure SDK routes them to the Speech API.
  expect(provider.transcriptionModel("microsoft/mai-transcribe-2").modelId).toBe(
    "mai-transcribe-2",
  );
});

test("withCanonicalIdsForAzure > serves Cohere Embed v4, which models.dev only lists on Cohere", () => {
  const provider = withCanonicalIdsForAzure(azure);
  expect(loadBundledCatalog("azure", provider)["cohere/embed-v4.0"]?.providers).toEqual(["azure"]);
  expect(provider.embeddingModel("cohere/embed-v4.0").modelId).toBe("embed-v4.0");
});

test("withCanonicalIdsForAzure > serves OpenAI and MAI transcription models", () => {
  const provider = withCanonicalIdsForAzure(azure);
  const catalog = loadBundledCatalog("azure", provider);
  for (const id of [
    "openai/gpt-transcribe",
    "openai/gpt-4o-transcribe",
    "openai/gpt-4o-mini-transcribe",
    "openai/whisper-1",
    "microsoft/mai-transcribe-2",
  ] as const) {
    expect(catalog[id]?.providers, id).toEqual(["azure"]);
  }
  // Azure's Whisper model is named `whisper`.
  expect(provider.transcriptionModel("openai/whisper-1").modelId).toBe("whisper");
  expect(provider.transcriptionModel("openai/gpt-transcribe").modelId).toBe("gpt-transcribe");
});

const requestedUrls = async (settings: AzureOpenAIProviderSettings = {}) => {
  const urls: string[] = [];
  const provider = withCanonicalIdsForAzure(
    createAzure({
      apiKey: "k",
      resourceName: "test-res",
      ...settings,
      fetch: ((input: RequestInfo | URL) => {
        urls.push(input instanceof Request ? input.url : String(input));
        throw new Error("captured");
      }) as unknown as typeof fetch,
    }),
  );

  // The capturing fetch always throws, so only the requested URLs are asserted on.
  try {
    await provider
      .transcriptionModel("openai/gpt-transcribe")
      .doGenerate({ audio: new Uint8Array([0]), mediaType: "audio/wav" });
  } catch {
    // expected
  }
  try {
    await provider
      .languageModel("openai/gpt-6-luna")
      .doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });
  } catch {
    // expected
  }

  return urls;
};

test("withCanonicalIdsForAzure > calls transcription on deployment URLs and Responses on v1", async () => {
  expect(await requestedUrls()).toEqual([
    "https://test-res.openai.azure.com/openai/deployments/gpt-transcribe/audio/transcriptions?api-version=2025-04-01-preview",
    "https://test-res.openai.azure.com/openai/v1/responses?api-version=v1",
  ]);
});

test("withCanonicalIdsForAzure > keeps caller URL settings for transcription", async () => {
  const [transcriptionUrl] = await requestedUrls({
    useDeploymentBasedUrls: true,
    apiVersion: "2024-10-21",
  });
  expect(transcriptionUrl).toBe(
    "https://test-res.openai.azure.com/openai/deployments/gpt-transcribe/audio/transcriptions?api-version=2024-10-21",
  );
});
