import {
  type AzureOpenAIProvider,
  type AzureOpenAIProviderSettings,
  createAzure,
} from "@ai-sdk/azure";

import type { ModelId } from "../../models/types.ts";
import { withCanonicalIds } from "../registry.ts";

// `config` holds the `createAzure` settings; it is an SDK runtime field, not in its types.
type AzureTranscriptionModel = ReturnType<AzureOpenAIProvider["transcriptionModel"]> & {
  config: AzureOpenAIProviderSettings;
};

// Azure serves OpenAI transcriptions only on deployment URLs, and Responses only on v1 URLs.
const transcriptionOnDeploymentUrls = (provider: AzureOpenAIProvider) => (id: string) => {
  const model = provider.transcriptionModel(id);
  const { config } = model as AzureTranscriptionModel;
  if (config.useDeploymentBasedUrls !== undefined || config.baseURL !== undefined) return model;
  return createAzure({
    ...config,
    useDeploymentBasedUrls: true,
    apiVersion: "2025-04-01-preview",
  }).transcriptionModel(id);
};

export const withCanonicalIdsForAzure = (
  provider: AzureOpenAIProvider,
  extraMapping?: Partial<Record<ModelId, string>>,
) =>
  withCanonicalIds(
    { ...provider, transcriptionModel: transcriptionOnDeploymentUrls(provider) },
    {
      providerId: "azure",
      mapping: extraMapping,
      options: {
        stripNamespace: true,
      },
    },
  );
