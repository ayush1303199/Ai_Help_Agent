'use strict';

/**
 * Offline Neural Code & Text Embedder Bridge.
 * Uses `@huggingface/transformers` strictly against cached local models unless
 * `AI_ENABLE_REMOTE_MODELS=1` is explicitly enabled, guaranteeing zero unexpected
 * network downloads during startup or unit tests.
 */

const path = require('node:path');
const os = require('node:os');

let cachedExtractorPromise = null;
let cachedExtractorKey = '';

function deterministicHashFallback(text, dim = 256) {
  const vec = new Array(dim).fill(0);
  const tokens = String(text || '')
    .toLowerCase()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-z0-9_]+/)
    .filter((tok) => tok.length >= 2);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = (h >>> 0) % dim;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm > 1e-8) {
    for (let i = 0; i < vec.length; i += 1) {
      vec[i] /= norm;
    }
  }
  return vec;
}

async function loadLocalExtractor(modelId = 'Xenova/all-MiniLM-L6-v2') {
  const allowRemote = process.env.AI_ENABLE_REMOTE_MODELS === '1';
  const key = `${modelId}:${allowRemote ? 'remote' : 'local'}`;
  if (cachedExtractorPromise && cachedExtractorKey === key) {
    return cachedExtractorPromise;
  }
  cachedExtractorKey = key;
  cachedExtractorPromise = (async () => {
    const mod = await import('@huggingface/transformers');
    if (mod.env) {
      const fs = require('node:fs');
      const bundledModelsDir = process.resourcesPath ? path.join(process.resourcesPath, 'models') : '';
      const userModelsDir = path.join(os.homedir(), '.ai-help-agent', 'models');
      mod.env.allowLocalModels = true;
      mod.env.allowRemoteModels = allowRemote;
      mod.env.cacheDir = (bundledModelsDir && fs.existsSync(bundledModelsDir)) ? bundledModelsDir : userModelsDir;
    }
    const extractor = await mod.pipeline('feature-extraction', modelId, {
      local_files_only: !allowRemote,
    });
    return extractor;
  })();
  try {
    return await cachedExtractorPromise;
  } catch (err) {
    cachedExtractorPromise = null;
    throw err;
  }
}

async function embedTexts({ texts = [], modelId = 'Xenova/all-MiniLM-L6-v2' } = {}) {
  const cleanTexts = Array.isArray(texts) ? texts.map((t) => String(t || '').slice(0, 4000)) : [];
  if (cleanTexts.length === 0) {
    return { ok: true, backend: 'transformers-noop', dim: 0, vectors: [] };
  }
  try {
    const extractor = await loadLocalExtractor(modelId);
    const vectors = [];
    for (const text of cleanTexts) {
      const output = await extractor(text, { pooling: 'mean', normalize: true });
      const data = output && output.data ? Array.from(output.data, (v) => Number(v)) : [];
      if (!data.length) {
        throw new Error('Empty transformer tensor output');
      }
      vectors.push(data);
    }
    return {
      ok: true,
      backend: 'transformers-onnx-local',
      modelId,
      dim: vectors[0].length,
      vectors,
    };
  } catch (err) {
    const vectors = cleanTexts.map((t) => deterministicHashFallback(t, 256));
    return {
      ok: true,
      fallback: true,
      backend: 'js-deterministic-hash-256',
      modelId,
      dim: 256,
      reason: err instanceof Error ? err.message : String(err),
      vectors,
    };
  }
}

module.exports = {
  embedTexts,
  deterministicHashFallback,
};
