// On-device language model: download, load and streaming generation.
export const MODELS = [
  { id: 'Qwen3.5-2B', name: 'Qwen 3.5 2B', gb: 1.1, f16: 'Qwen3.5-2B-q4f16_1-MLC', f32: 'Qwen3.5-2B-q4f32_1-MLC' },
  { id: 'gemma-3-1b', name: 'Gemma 3 1B', gb: 0.6, f16: 'gemma3-1b-it-q4f16_1-MLC' },
  { id: 'gemma-4-e2b', name: 'Gemma 4 E2B', gb: 2.9, f16: 'gemma-4-E2B-it-q4f16_1-MLC', f32: 'gemma-4-E2B-it-q4f32_1-MLC' }
];

let lib = null, engine = null, worker = null, loadedId = '', loading = null, abortLoad = null, tail = Promise.resolve();

const getLib = async () => lib || (lib = await import('./vendor/web-llm.js'));
// All GitHub Pages projects of one user share an origin. IndexedDB keeps the model out of Cache Storage,
// which service workers of sibling projects may clean up.
const appConfig = l => ({ ...l.prebuiltAppConfig, cacheBackend: 'indexeddb' });

async function variant(model) {
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
  if (!adapter) throw new Error('no-gpu');
  const id = adapter.features.has('shader-f16') ? model.f16 : model.f32;
  if (!id) throw new Error('unsupported');
  return id;
}
export async function isDownloaded(model) {
  try { const l = await getLib(); return await l.hasModelInCache(await variant(model), appConfig(l)); } catch { return false; }
}
export async function load(model, onProgress = () => {}) {
  const id = await variant(model);
  if (loading) await loading.catch(() => {});
  if (engine && loadedId === id) return;
  loading = (async () => {
    const l = await getLib();
    unload();
    worker = new Worker('ai-worker.js', { type: 'module' });
    const cancelled = new Promise((_, reject) => {
      abortLoad = () => reject(new Error('cancelled'));
      worker.onerror = () => reject(new Error('worker failed'));
    });
    const e = new l.WebWorkerMLCEngine(worker, { appConfig: appConfig(l), initProgressCallback: r => onProgress(r.progress) });
    await Promise.race([e.reload(id), cancelled]);
    engine = e; loadedId = id;
  })();
  try { await loading; } catch (e) { unload(); throw e; } finally { loading = null; abortLoad = null; }
}
export function cancelLoad() { abortLoad?.(); }
export function unload() { worker?.terminate(); worker = null; engine = null; loadedId = ''; }

export async function download(model, onProgress) {
  await variant(model);
  await navigator.storage?.persist?.().catch(() => false);
  const e = await navigator.storage?.estimate?.().catch(() => null);
  if (e?.quota && e.quota - e.usage < model.gb * 1.1e9) throw new Error('no-space');
  await load(model, onProgress);
}
export async function remove(model) {
  const l = await getLib(), id = await variant(model);
  if (loadedId === id) unload();
  await l.deleteModelAllInfoInCache(id, appConfig(l));
}

export function interrupt() { engine?.interruptGenerate(); }
// Calls onText with the whole cleaned text so far. Requests run strictly one after another.
export function generate(messages, onText, isStale) {
  const run = tail.then(async () => {
    if (isStale()) throw new Error('stale');
    const stream = await engine.chat.completions.create({ messages, stream: true, temperature: 0.4, max_tokens: 550, extra_body: { enable_thinking: false } });
    let raw = '', reason = '';
    for await (const c of stream) {
      raw += c.choices[0]?.delta?.content || '';
      reason = c.choices[0]?.finish_reason || reason;
      if (!isStale()) onText(clean(raw));
    }
    if (isStale()) throw new Error('stale');
    return { text: clean(raw), complete: reason === 'stop' };
  });
  tail = run.catch(() => {});
  return run;
}
const clean = s => s.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/[*#_`]/g, '').trimStart();
