import { LANGS, LOCALES } from './locales.js';
import * as ai from './ai.js';

const $ = id => document.getElementById(id);
const RADII = [200, 300, 500, 1000, 2000, 3000, 5000, 10000];
const NEAR_LIMIT = 2000;      // up to this radius sort by distance, beyond it by notability
const OSM_MAX_RADIUS = 3000;  // keep public Overpass queries light
const PAGE = 50;

const store = {
  get(k, d) { try { const v = localStorage.getItem('ryadom:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ryadom:' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
};
const cfg = Object.assign({ lang: 'en', extra: ['es', 'ca', 'uk', 'ru'] }, store.get('settings', {}));
if (!LOCALES[cfg.lang]) cfg.lang = 'en';
let T = LOCALES[cfg.lang];
const wikiLangs = () => [...new Set([cfg.lang, 'en', ...cfg.extra])];

let radius = store.get('radius', 1000);
if (!RADII.includes(radius)) radius = 1000;
let pos = null, places = [], loadedRadius = 0, truncated = false, loadId = 0, shown = PAGE, message = '';

// ---------- helpers ----------
const num = (n, d) => n.toLocaleString(cfg.lang, { maximumFractionDigits: d });
const fmt = m => m < 995 ? `${Math.round(m / 10) * 10} ${T.m}` : `${num(m / 1000, 1)} ${T.km}`;
const rad = d => d * Math.PI / 180;
function distance(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
function arrow(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return '↑↗→↘↓↙←↖'[Math.round(((Math.atan2(y, x) * 180 / Math.PI + 360) % 360) / 45) % 8];
}
async function getJson(url, opt = {}, ms = 20000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { ...opt, signal: c.signal });
    if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
    return await r.json();
  } finally { clearTimeout(t); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Wikipedia rejects bursts of geosearch requests ("Search is currently too busy"), so back off and retry.
async function wikiApi(lang, params) {
  for (let i = 0; ; i++) {
    let error;
    try {
      const d = await wikiFetch(lang, params);
      if (!d.error) return d;
      error = new Error(d.error.info);
    } catch (e) {
      if (e.status !== 429 && !(e.status >= 500)) throw e;
      error = e;
    }
    if (i === 3) throw error;
    await sleep(700 * 2 ** i + Math.random() * 400);
  }
}
const wikiFetch = (lang, params) => getJson(`https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({ action: 'query', format: 'json', formatversion: 2, origin: '*', ...params }));

// ---------- data sources ----------
async function wikiNear(lang, r) {
  const limit = r > NEAR_LIMIT ? 500 : 200, pages = new Map();
  let cont = {};
  for (let i = 0; i < 6; i++) {
    const d = await wikiApi(lang, { generator: 'geosearch', ggscoord: `${pos.lat}|${pos.lon}`, ggsradius: r, ggslimit: limit, prop: 'coordinates|info|description|pageprops', ppprop: 'wikibase_item', colimit: 'max', ...cont });
    for (const p of d.query?.pages || []) pages.set(p.pageid, Object.assign(pages.get(p.pageid) || {}, p));
    if (!d.continue) break;
    cont = d.continue;
  }
  return { lang, full: pages.size >= limit, pages: [...pages.values()].filter(p => p.coordinates?.length) };
}
function mergeWiki(results) {
  const byId = new Map();
  for (const { lang, pages } of results) for (const p of pages) {
    const id = p.pageprops?.wikibase_item || `${lang}:${p.pageid}`;
    let o = byId.get(id);
    // Languages are processed in preference order, so the first hit names the place.
    if (!o) byId.set(id, o = { id, name: p.title, desc: '', lat: p.coordinates[0].lat, lon: p.coordinates[0].lon, articles: [] });
    if (!o.desc && p.description) o.desc = p.description;
    o.articles.push({ lang, title: p.title, length: p.length || 0 });
  }
  return [...byId.values()];
}
async function osmNear(r) {
  const a = `(around:${Math.min(r, OSM_MAX_RADIUS)},${pos.lat},${pos.lon})`;
  const q = `[out:json][timeout:20];(nwr${a}[name][historic];nwr${a}[name][tourism~"^(attraction|viewpoint|museum|artwork|gallery)$"];nwr${a}[name][natural~"^(peak|cave_entrance|beach|spring)$"];);out center 300;`;
  const d = await getJson('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) }, 25000);
  return (d.elements || []).map(e => {
    const t = e.tags || {}, c = e.center || e, w = /^([a-z-]+):(.+)$/.exec(t.wikipedia || '');
    const kind = [t.tourism, t.historic, t.natural].map(k => T.kinds[k]).find(Boolean) || T.kinds.other;
    return { id: t.wikidata || `osm:${e.type}/${e.id}`, name: t['name:' + cfg.lang] || t.name, desc: t['description:' + cfg.lang] || kind, lat: c.lat, lon: c.lon, articles: w ? [{ lang: w[1], title: w[2], length: 0 }] : [] };
  }).filter(p => p.name && Number.isFinite(p.lat) && Number.isFinite(p.lon));
}
const norm = s => s.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// Edit-distance similarity: matches spellings such as "Villa romana" and "Vila Romana".
function similar(a, b) {
  if (a === b) return true;
  const max = Math.max(a.length, b.length);
  if (max < 6 || Math.abs(a.length - b.length) > max / 4) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= max / 4;
}
function addOsm(base, extra) {
  const out = [...base], ids = new Set(base.map(p => p.id));
  for (const p of extra) {
    if (ids.has(p.id)) continue;
    const n = norm(p.name);
    const dup = out.some(o => distance(o, p) < 200 && [o.name, ...o.articles.map(a => a.title)].some(t => similar(norm(t), n)));
    if (!dup) { ids.add(p.id); out.push(p); }
  }
  return out;
}

// ---------- loading ----------
async function load() {
  const id = ++loadId, r = radius;
  message = T.loading; render();
  const langs = wikiLangs(), results = [], queue = langs.map((lang, i) => ({ lang, i }));
  let wiki = [];
  const work = async () => {
    for (let job; (job = queue.shift()) && id === loadId;) {
      try { results[job.i] = await wikiNear(job.lang, r); } catch (e) { console.warn(`Wikipedia (${job.lang}) failed:`, e.message); continue; }
      if (id !== loadId) return;
      wiki = mergeWiki(results.filter(Boolean)); // keeps language preference order
      if (wiki.length) { places = wiki; render(); }
    }
  };
  await Promise.all([work(), work()]);
  if (id !== loadId) return;
  const ok = results.filter(Boolean);
  if (!ok.length) {
    const last = store.get('last');
    if (last && !places.length) places = last.places;
    loadedRadius = 0; message = places.length ? T.offline : T.loadFail;
    render(); return;
  }
  places = wiki; truncated = ok.some(s => s.full); message = '';
  loadedRadius = ok.length === langs.length ? r : 0; // an incomplete result is reloaded on the next change
  render();
  try {
    const osm = await osmNear(r);
    if (id !== loadId) return;
    places = addOsm(wiki, osm); render();
  } catch { /* OSM is optional */ }
  if (id === loadId) store.set('last', { pos, places: places.slice(0, 400) });
}
function locate() {
  const id = ++loadId;
  message = T.locating; render();
  if (!navigator.geolocation) { message = T.geoFail; render(); return; }
  navigator.geolocation.getCurrentPosition(p => {
    if (id !== loadId) return;
    pos = { lat: p.coords.latitude, lon: p.coords.longitude }; shown = PAGE; load();
  }, e => {
    if (id !== loadId) return;
    message = e.code === 1 ? T.geoDenied : T.geoFail; render();
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 15000 });
}

// ---------- list ----------
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const score = p => p.articles.reduce((s, a) => s + Math.min(a.length, 60000) + 5000, 0);
function render() {
  $('radiusOut').textContent = fmt(radius);
  $('radius').setAttribute('aria-valuetext', fmt(radius));
  let rows = pos ? places.map(p => ({ p, d: distance(pos, p) })).filter(x => x.d <= radius) : [];
  const near = radius <= NEAR_LIMIT;
  rows.sort(near ? (a, b) => a.d - b.d : (a, b) => score(b.p) - score(a.p) || a.d - b.d);
  $('count').textContent = pos && places.length ? T.places(rows.length) : '';
  $('status').textContent = message || (rows.length ? (near ? T.straight : T.sortedNotable) : pos ? T.empty : '');
  $('more').hidden = rows.length <= shown;
  $('list').replaceChildren(...rows.slice(0, shown).map(({ p, d }) => {
    const li = el('li', p.articles.length ? '' : 'thin'), info = el('div', 'info'), dist = el('div', 'dist', fmt(d)), b = el('button', 'play', '▶');
    info.append(el('div', 'name', p.name), el('div', 'desc', [p.desc, p.articles.length ? '' : T.noArticle].filter(Boolean).join(' · ')));
    dist.append(el('span', 'dir', arrow(pos, p)));
    b.setAttribute('aria-label', `${T.play}: ${p.name}`);
    b.onclick = () => openPlace(p);
    li.append(b, info, dist);
    return li;
  }));
}

// ---------- story ----------
async function fetchArticle(a, intro) {
  const d = await wikiApi(a.lang, { prop: 'extracts', explaintext: 1, redirects: 1, titles: a.title, ...(intro ? { exintro: 1 } : {}) });
  const t = (d.query?.pages?.[0]?.extract || '').replace(/^=+.*=+$/gm, '').replace(/\n{2,}/g, '\n').trim();
  if (!t) throw new Error('empty article');
  return t;
}
// The phone reads about 20-60 tokens per second, so the model gets only the start of the article.
const ARTICLE_LIMIT = 1800;
const STORY_MIN = 400; // with less text to retell the model starts making things up
function shorten(text) {
  if (text.length <= ARTICLE_LIMIT) return text;
  const cut = text.slice(0, ARTICLE_LIMIT), end = cut.lastIndexOf('. ') + 1;
  return end > ARTICLE_LIMIT / 2 ? cut.slice(0, end) : cut;
}
// Free machine translation by Wikimedia (MinT). The small model retells well but translates badly and makes up facts.
async function translateText(text, from, to) {
  const html = text.split(/\n+/).filter(l => l.trim()).map(l => { const p = document.createElement('p'); p.textContent = l; return p.outerHTML; }).join('');
  const d = await getJson(`https://cxserver.wikimedia.org/v2/translate/${from}/${to}/MinT`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html: `<div>${html}</div>` }) }, 30000); // without one root element only the first paragraph comes back
  const t = [...new DOMParser().parseFromString(d.contents || '', 'text/html').querySelectorAll('p')].map(p => p.textContent.trim()).join('\n');
  if (t.length < text.length / 2) throw new Error('incomplete translation'); // the model would fill the gaps with made-up facts
  return t;
}
// An article in the story language needs no translation, so take it unless it is just a stub.
function pickSource(p) {
  const longest = [...p.articles].sort((a, b) => b.length - a.length)[0];
  const own = p.articles.find(a => a.lang === cfg.lang);
  return own && own.length >= 1500 ? own : longest;
}

// ---------- player ----------
const synth = window.speechSynthesis;
let openId = 0, playing = false, writing = false, pending = false, downloading = false, idx = 0, parts = [], spans = [];
let voiceLang = cfg.lang, utter = null, lock = null, current = null;

function sentences(text, l) {
  return window.Intl?.Segmenter ? [...new Intl.Segmenter(l, { granularity: 'sentence' }).segment(text)].map(s => s.segment) : text.match(/[^.!?]+[.!?]*\s*/g) || [text];
}
// Long utterances can be cut off by Chrome, so keep every chunk short.
const chunks = s => (s.length > 220 ? s.match(/.{1,220}(?:[\s,;:]|$)|.{1,220}/gs) : [s]).filter(x => x.trim());
function append(text) {
  for (const c of sentences(text, voiceLang).flatMap(chunks)) {
    const s = el('span', '', c);
    parts.push(c); spans.push(s); $('text').append(s);
  }
  if (!parts.length) return;
  $('toggle').disabled = false;
  if (playing && !utter) speak();
}
function resetText() { stopVoice(); parts = []; spans = []; idx = 0; $('text').textContent = ''; }

function setPlaying(v) {
  playing = v;
  $('toggle').textContent = v ? '❚❚' : '▶';
  $('toggle').setAttribute('aria-label', v ? T.pause : T.play);
  keepAwake();
}
async function keepAwake() {
  const need = () => playing || writing || downloading;
  if (!need()) { lock?.release().catch(() => {}); lock = null; return; }
  if (lock || !navigator.wakeLock) return;
  try {
    const l = await navigator.wakeLock.request('screen');
    if (!need() || lock) { l.release(); return; }
    lock = l; l.onrelease = () => { if (lock === l) lock = null; };
  } catch { /* wake lock is optional */ }
}
// Cancel only when needed: on Android an utterance queued right after cancel() may be dropped.
function stopVoice() { utter = null; if (synth?.speaking || synth?.pending) synth.cancel(); }
const VOICE_REGIONS = { en: 'en-US', uk: 'uk-UA', ru: 'ru-RU', es: 'es-ES' };
function pickVoice(lang) {
  const tag = v => v.lang.replace('_', '-').toLowerCase(), region = VOICE_REGIONS[lang]?.toLowerCase();
  const voices = synth.getVoices().filter(v => tag(v).split('-')[0] === lang);
  return voices.find(v => tag(v) === region) || voices[0];
}
function voiceFailed(u, code) {
  if (utter !== u) return;
  utter = null; setPlaying(false);
  if (code === 'interrupted' || code === 'canceled') return; // another app took over the speech engine
  $('voiceNote').textContent = code === 'not-allowed' ? T.voiceBlocked
    : /^(language|voice|synthesis)-unavailable$/.test(code) ? T.noVoice : T.voiceFail;
}
function speak() {
  stopVoice();
  if (idx >= parts.length) {
    if (writing || pending) return; // append() resumes as soon as the next sentence is ready
    idx = 0; mark(-1); setPlaying(false); return;
  }
  const u = new SpeechSynthesisUtterance(parts[idx]);
  const v = pickVoice(voiceLang);
  let started = false;
  u.lang = v ? v.lang.replace('_', '-') : VOICE_REGIONS[voiceLang] || voiceLang;
  if (v) u.voice = v;
  const silent = () => voiceFailed(u, v ? 'no-start' : 'voice-unavailable');
  u.onend = () => {
    if (!started) silent(); // without a matching voice some browsers finish at once, with no sound and no error
    else if (utter === u && playing) { idx++; speak(); }
  };
  u.onstart = () => { started = true; if (utter === u) $('voiceNote').textContent = ''; };
  u.onerror = e => voiceFailed(u, e.error);
  utter = u; mark(idx);
  if (synth.paused) synth.resume();
  synth.speak(u);
  // Some browsers drop an utterance without firing any event.
  setTimeout(() => { if (!started && !synth.speaking && !synth.pending) silent(); }, 1500);
}
function mark(i) {
  spans.forEach((s, n) => s.classList.toggle('on', n === i));
  const s = spans[i];
  if (s) $('text').scrollTop = s.offsetTop - $('text').offsetTop - 40;
}
function play() {
  $('voiceNote').textContent = synth ? '' : T.noVoice;
  if (!synth) return;
  setPlaying(true); speak();
}
function pause() { setPlaying(false); stopVoice(); } // native pause() is unreliable on Android

function showSource(a) {
  $('wiki').hidden = false;
  $('wiki').href = `https://${a.lang}.wikipedia.org/wiki/${encodeURIComponent(a.title.replace(/ /g, '_'))}`;
}
const storyKey = p => `story2:${cfg.lang}:${p.id}`;
function stopStory() {
  openId++;
  if (writing) ai.interrupt();
  writing = pending = false; pause();
}
async function openPlace(p, fresh = false) {
  stopStory();
  const id = openId, stale = () => id !== openId, lang = cfg.lang;
  current = p; resetText(); voiceLang = lang;
  $('player').hidden = false; $('pName').textContent = p.name; $('note').textContent = T.preparing;
  pending = true; $('toggle').disabled = true; $('wiki').hidden = true; $('retell').hidden = true;
  $('route').href = `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${p.lat},${p.lon}`;
  pad(); play();
  try {
    if (!p.articles.length) { append(T.thin(p.name, p.desc)); $('note').textContent = T.thinNote; return; }
    const saved = !fresh && store.get(storyKey(p));
    if (saved) {
      append(saved.text); showSource(saved.src); $('note').textContent = T.byAi(saved.model); $('retell').hidden = false;
      return;
    }
    const src = pickSource(p), useAi = !downloading && await ai.isDownloaded();
    if (stale()) return;
    if (useAi) ai.load().catch(() => {}); // start early, writeStory() reports a failure
    let text = shorten(await fetchArticle(src, !useAi)), note = useAi ? '' : T.noModel;
    if (stale()) return;
    showSource(src);
    if (src.lang !== lang) {
      $('note').textContent = T.translating;
      try { text = await translateText(text, src.lang, lang); note = `${T.translated} ${note}`; } catch (e) {
        console.warn('Translation failed:', e);
        voiceLang = src.lang; note = T.notTranslated;
      }
      if (stale()) return;
    }
    if (useAi && text.length < STORY_MIN) note = `${note} ${T.shortArticle}`.trim();
    else if (useAi && voiceLang === lang) {
      try { await writeStory(p, src, text, storyKey(p), stale); return; } catch (e) {
        if (stale()) return;
        console.warn('Story generation failed:', e);
        note = T.aiFail; resetText();
      }
    }
    append(text); $('note').textContent = note;
  } catch {
    if (stale()) return;
    resetText(); setPlaying(false); $('note').textContent = T.storyFail; $('toggle').disabled = false;
  } finally {
    if (!stale()) { pending = false; pad(); if (playing && !utter) speak(); }
  }
}
async function writeStory(p, src, text, key, stale) {
  const began = performance.now();
  let wait = 0;
  writing = true; keepAwake();
  try {
    $('note').textContent = T.loadingModel;
    await ai.load();
    if (stale()) return;
    $('note').textContent = T.writing;
    let used = 0;
    const take = (text, last) => {
      const s = sentences(text.slice(used), voiceLang);
      if (!last) s.pop(); // the last sentence may still be growing
      const ready = s.join('');
      if (ready.trim()) { wait ||= performance.now() - began; used += ready.length; append(ready); pad(); }
    };
    const { text: story, complete } = await ai.generate([{ role: 'user', content: T.storyPrompt(text) }], t => take(t, false), stale);
    if (complete || !parts.length) take(story, true); // drop a sentence cut off by the length limit
    if (!parts.length) throw new Error('empty story');
    store.set(key, { text: parts.join(''), src, model: ai.MODEL.name });
    $('note').textContent = `${T.byAi(ai.MODEL.name)} ${T.timing(num(wait / 1000, 0), num((performance.now() - began) / 1000, 0))}`; $('retell').hidden = false;
  } finally {
    if (!stale()) { writing = false; keepAwake(); }
  }
}
const pad = () => { document.body.style.paddingBottom = $('player').hidden ? '' : $('player').offsetHeight + 'px'; };
$('toggle').onclick = () => playing ? pause() : parts.length ? play() : openPlace(current);
$('retell').onclick = () => openPlace(current, true);
$('close').onclick = closePlayer;
function closePlayer() { stopStory(); $('player').hidden = true; pad(); }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  keepAwake();
  if (playing && !synth.speaking) speak();
});
addEventListener('pagehide', () => synth?.cancel());

// ---------- settings ----------
let stateId = 0;
async function showModelState(error = '') {
  const id = ++stateId, btn = $('modelBtn');
  $('bar').hidden = !downloading;
  if (downloading) { btn.disabled = false; btn.textContent = T.cancel; btn.onclick = ai.cancelDownload; return; }
  $('modelState').textContent = error || T.checking; btn.disabled = true; btn.textContent = T.download;
  const ready = await ai.isDownloaded();
  if (id !== stateId) return;
  if (!error) $('modelState').textContent = ready ? T.ready : T.notReady;
  btn.disabled = false; btn.textContent = ready ? T.remove : `${T.download} (${num(ai.MODEL.gb, 1)} ${T.gb})`;
  btn.onclick = ready ? async () => { btn.disabled = true; closePlayer(); await ai.remove().catch(() => {}); showModelState(); } : downloadModel;
}
async function downloadModel() {
  closePlayer();
  const progress = p => { if (!downloading) return; $('bar').value = p; $('modelState').textContent = T.progress(Math.floor(p * 100)); };
  let error = '';
  downloading = true; keepAwake(); showModelState(); progress(0);
  try { await ai.downloadModel(progress); } catch (e) {
    console.warn('Model download failed:', e);
    error = { 'no-space': T.noSpace, cancelled: '' }[e.message] ?? T.downloadFail;
  }
  downloading = false; keepAwake(); showModelState(error);
}
function translate() {
  T = LOCALES[cfg.lang];
  document.documentElement.lang = cfg.lang; document.title = T.title;
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = T[e.dataset.t]; });
  $('radius').setAttribute('aria-label', T.radius); $('close').setAttribute('aria-label', T.close);
  $('modelName').textContent = `${T.modelLabel}: ${ai.MODEL.name}`;
}
const save = () => store.set('settings', cfg);
$('lang').append(...Object.entries(LANGS).map(([k, v]) => new Option(v, k)));
$('lang').value = cfg.lang;
$('lang').onchange = e => {
  cfg.lang = e.target.value; save(); closePlayer(); translate();
  if (!downloading) showModelState(); else $('modelBtn').textContent = T.cancel;
  if (pos) load(); else locate();
};
$('extra').value = cfg.extra.join(', ');
$('extra').onchange = e => {
  cfg.extra = [...new Set(e.target.value.toLowerCase().split(/[\s,]+/).filter(l => /^[a-z-]{2,12}$/.test(l)))];
  e.target.value = cfg.extra.join(', '); save();
  if (pos) load();
};
$('gear').onclick = () => { $('settings').showModal(); if (!downloading) showModelState(); };

// ---------- startup ----------
// The service worker adds the headers that let the AI model use several CPU threads. They apply only
// to pages it serves, so the very first visit needs one reload.
async function isolate() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  const changed = new Promise(r => sw.addEventListener('controllerchange', r, { once: true }));
  try { await sw.register('sw.js'); } catch { return; }
  try { if (crossOriginIsolated || sessionStorage.getItem('ryadom:isolated')) return; } catch { return; }
  await Promise.race([changed, sleep(4000)]);
  if (!sw.controller) return;
  sessionStorage.setItem('ryadom:isolated', '1');
  location.reload();
  await new Promise(() => {}); // stop here until the page reloads
}
// Free the space taken by the WebGPU models of earlier versions.
function removeOldModels() {
  if (store.get('oldModelsRemoved')) return;
  for (const name of ['webllm/model', 'webllm/config', 'webllm/wasm']) indexedDB.deleteDatabase(name);
  store.set('oldModelsRemoved', true);
}

// ---------- controls ----------
translate();
$('radius').value = RADII.indexOf(radius);
$('radius').oninput = e => { radius = RADII[e.target.value]; shown = PAGE; render(); };
$('radius').onchange = () => { store.set('radius', radius); if (pos && (radius > loadedRadius || (truncated && radius !== loadedRadius))) load(); };
$('locate').onclick = locate;
$('more').onclick = () => { shown += PAGE; render(); };
synth?.getVoices(); // triggers async voice loading in Chrome
removeOldModels();
await isolate();
locate();
