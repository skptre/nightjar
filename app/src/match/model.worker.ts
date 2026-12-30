/// <reference lib="webworker" />
/*
 * Runs the small text model (all-MiniLM-L6-v2, 23 MB, served from the app itself) off
 * the page's thread. It turns short texts into vectors whose closeness says how alike
 * they mean. Nothing here goes over the network.
 */
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { bySize } from './batch';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL('/models/', self.location.origin).href;
env.useBrowserCache = false;
if (env.backends.onnx.wasm) {
  // While developing, the runtime comes from its package (vite.config.ts); a real build bundles it beside this worker.
  if (import.meta.env.DEV) env.backends.onnx.wasm.wasmPaths = new URL('/ort/', self.location.origin).href;
  // Several threads need a cross-origin-isolated page; one always works.
  env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
}

let model: Promise<FeatureExtractionPipeline> | null = null;
// The library's own types for pipeline() are too large for the checker; this is the one we use.
const make = pipeline as unknown as (task: 'feature-extraction', model: string, options: { dtype: 'q8'; device: 'wasm' }) => Promise<FeatureExtractionPipeline>;
const load = (): Promise<FeatureExtractionPipeline> => (model ??= make('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8', device: 'wasm' }));

self.onmessage = async (event: MessageEvent<{ id: number; texts: string[] }>) => {
  const { id, texts } = event.data;
  try {
    const run = await load();
    const out = await bySize(texts, 384, async (batch) => (await run(batch.map((t) => t.slice(0, 600)), { pooling: 'mean', normalize: true })).data as Float32Array);
    (self as unknown as Worker).postMessage({ id, vectors: out }, [out.buffer]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
