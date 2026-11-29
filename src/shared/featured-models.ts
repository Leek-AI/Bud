/**
 * Curated shortcuts shown at the top of the model picker.
 *
 * To add, remove, or reorder featured models in the future, edit this array.
 * Display names are intentionally human-friendly; modelId must match the id
 * returned by the server's /v1/models endpoint.
 */
export interface FeaturedModel {
  modelId: string;
  displayName: string;
}

export const FEATURED_MODELS: readonly FeaturedModel[] = [
  { modelId: 'gemma4:e2b', displayName: 'Gemma4:E2B' },
  { modelId: 'gemma4:e4b', displayName: 'Gemma4:E4B' },
  { modelId: 'lfm3-vl:2b', displayName: 'LFM3-VL:2B' },
  { modelId: 'qwen3.6:35b', displayName: 'Qwen3.6:35B-A3B' },
];

export function featuredModelFor(modelId: string | null | undefined): FeaturedModel | null {
  if (!modelId) return null;
  return FEATURED_MODELS.find((model) => model.modelId === modelId) ?? null;
}

export function modelDisplayName(modelId: string | null | undefined): string {
  return featuredModelFor(modelId)?.displayName ?? modelId ?? 'Choose model';
}
