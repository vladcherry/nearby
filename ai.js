// On-device language model on the CPU: download, load and streaming generation. No WebGPU needed.
export const MODEL = {
  name: 'Gemma 3 1B', gb: 0.7,
  url: 'https://huggingface.co/ggml-org/gemma-3-1b-it-qat-GGUF/resolve/c2531de7eec944fecd05bb2c23804c50d5a915c4/gemma-3-1b-it-qat-Q4_0.gguf'
};
// More threads spill over to the slow cores and make generation slower.
const THREADS = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));

let manager = null, engine = null, loading = null, download = null, request = null, tail = Promise.resolve();

const getLib = () => import('./vendor/wllama/index.js');
// Files are kept in the origin private file system, out of reach of other sites' service workers that clean Cache Storage.
async function getManager() {
  const l = await getLib();
  l.DOWNLOAD_CONFIG.savePrefixEvery = 32 * 1024 * 1024; // phones close background tabs, so keep resume points close
  return manager || (manager = new l.ModelManager({ allowOffline: true, logger: l.LoggerWithoutDebug }));
}
const findModel = async () => (await (await getManager()).getModels()).find(m => m.url === MODEL.url);

export async function isDownloaded() {
  try { return !!await findModel(); } catch { return false; }
}
export async function downloadModel(onProgress) {
  const m = await getManager();
  await navigator.storage?.persist?.().catch(() => false);
  const e = await navigator.storage?.estimate?.().catch(() => null);
  if (e?.quota && e.quota - e.usage < MODEL.gb * 1.1e9) throw new Error('no-space');
  download = new AbortController();
  const { signal } = download;
  try {
    await m.downloadModel(MODEL.url, { signal, progressCallback: p => onProgress(p.loaded / p.total) });
  } catch (err) { throw signal.aborted ? new Error('cancelled') : err; } finally { download = null; }
}
export function cancelDownload() { download?.abort(); }
export async function remove() {
  await unload();
  await (await findModel())?.remove();
}

export function load() {
  return loading || (loading = start().catch(e => { loading = null; throw e; }));
}
async function start() {
  const l = await getLib(), file = await findModel();
  if (!file) throw new Error('model not downloaded');
  const e = new l.Wllama({ default: new URL('./vendor/wllama/wllama.wasm', import.meta.url).href }, { logger: l.LoggerWithoutDebug, suppressNativeLog: true });
  try { await e.loadModel(file, { n_ctx: 2048, n_threads: THREADS, n_gpu_layers: 0, n_parallel: 1 }); } catch (err) { await e.exit().catch(() => {}); throw err; }
  engine = e;
}
async function unload() {
  await loading?.catch(() => {});
  const e = engine;
  engine = loading = null;
  await e?.exit().catch(() => {});
}

export function interrupt() { request?.abort(); }
// Messages should be in the story language: small models keep to it much better that way.
// Calls onText with the whole cleaned text so far. Requests run strictly one after another.
export function generate(messages, onText, isStale) {
  const run = tail.then(async () => {
    if (isStale()) throw new Error('stale');
    request = new AbortController();
    const stream = await engine.createChatCompletion({ messages, stream: true, temperature: 0.2, top_p: 0.9, max_tokens: 400, abortSignal: request.signal });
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
// Drops markdown and an opening line such as "Here is the story:".
const clean = s => s.replace(/[*#_`]/g, '').trimStart().replace(/^[^\n]{1,160}:\s*\n+/, '').replace(/[ \t]{2,}/g, ' ');
