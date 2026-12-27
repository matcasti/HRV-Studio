// Pruebas de HRV Studio. Abren index.html en jsdom, con un canvas y un Chart.js simulados.
//   npm install --no-save jsdom fake-indexeddb && node tests/app.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(process.env.JSDOM_FROM || import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');
const { IDBFactory } = require('fake-indexeddb');

const root = new URL('..', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const code = readFileSync(new URL('js/app.js', root), 'utf8');

async function boot() {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.detail?.stack || e.stack || String(e)));
  vc.on('error', (...a) => errors.push(a.map(x => x?.stack || x).join(' ')));
  const dom = new JSDOM(html, { url: 'https://example.org/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  Object.defineProperty(w, 'indexedDB', { value: new IDBFactory() });
  w.structuredClone = structuredClone;
  const grad = { addColorStop() {} };
  const ctx = new Proxy({}, {
    get: (t, k) => k in t ? t[k] : k === 'measureText' ? () => ({ width: 20 }) : /Gradient/.test(String(k)) ? () => grad : () => {},
    set: (t, k, v) => { t[k] = v; return true; }
  });
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,';
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 300, width: 800, height: 300, x: 0, y: 0 });
  for (const [k, v] of [['offsetWidth', 800], ['offsetHeight', 300], ['clientWidth', 800], ['clientHeight', 300]]) {
    Object.defineProperty(w.HTMLElement.prototype, k, { get: () => v });
  }
  w.Chart = class { constructor() { this.data = {}; } destroy() {} update() {} static getChart() {} };
  w.Chart.defaults = { font: {}, plugins: {} };
  w.Chart.register = () => {};
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.confirms = []; w.answer = true;
  w.confirm = m => { w.confirms.push(m); return w.answer; };
  const blobs = [];
  w.URL.createObjectURL = b => { blobs.push(b); return 'blob:x'; };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () { if (this.download) blobs.at(-1).filename = this.download; };
  const script = w.document.createElement('script');
  script.textContent = code + '\n;window.T = { App, UI, IO, DB, HRV, Parse, Clean, Charts, WindowMgr, state };';
  w.document.body.append(script);
  const wait = (ms = 60) => new Promise(r => setTimeout(r, ms));
  await wait(150);
  const text = b => new Promise(r => { const f = new w.FileReader(); f.onload = () => r(f.result); f.readAsText(b); });
  return { w, d: w.document, ...w.T, errors, blobs, wait, text, $: s => w.document.querySelector(s), $$: s => [...w.document.querySelectorAll(s)] };
}

let ok = 0;
const test = async (name, fn) => {
  try { await fn(); ok++; console.log('ok    ' + name); }
  catch (e) { process.exitCode = 1; console.log('FALLA ' + name + '\n' + (e.stack || e)); }
};
const near = (x, y, t = 1e-9) => assert.ok(Math.abs(x - y) <= t, `${x} no es ${y}`);

const a = await boot();

await test('primera visita: abre la bienvenida, sin errores', () => {
  assert.ok(a.$('#welcomeModal').classList.contains('open'));
  assert.deepEqual(a.errors, []);
});

await test('registro de ejemplo: tres ventanas y siempre los mismos latidos', async () => {
  a.App.closeWelcome(); await a.App.loadExample(); await a.wait();
  const rec = a.state.currentRecording;
  assert.equal(rec.windows.length, 3);
  assert.equal(a.state.currentView, 'analyze');
  assert.deepEqual([...rec.rrMs], [...a.App._exampleSeries().rr]);
  const [rest, ex, reco] = rec.windows.map(x => x.analysis.td.meanHR);
  assert.ok(rest < 72 && ex > 95 && reco < ex, [rest, ex, reco].join(' '));
  assert.ok(a.$$('.metric-item').length > 20);
  await a.App.loadExample();
  assert.equal(a.state.recordings.length, 1);
  assert.match(a.$('#folderTree').textContent, /Todas\s*1/);
});

await test('histograma: intervalos de menor a mayor, también con valores negativos', () => {
  const h = a.Charts.histogram([-35, -10, -1, 0, 9, 20], 10);
  assert.deepEqual([...h.labels], ['-40', '-30', '-20', '-10', '0', '10', '20']);
  assert.deepEqual([...h.counts], [1, 0, 0, 2, 2, 0, 1]);
});

await test('marcas redondas en los ejes', () => {
  assert.deepEqual([...a.Charts.ticks(519, 1104, 4)], [600, 800, 1000]);
  assert.deepEqual([...a.Charts.beatTicks(1181)], [1, 250, 500, 750, 1000]);
});

await test('SDNN, RMSSD y pNN50 de una serie calculada a mano', () => {
  const td = a.HRV.fullAnalysis([800, 900, 800, 900, 800, 900, 800, 900, 800, 900]).td;
  near(td.mean, 850); near(td.sdnn, 52.7); near(td.rmssd, 100); near(td.pnn50, 100);
});

await test('SDANN y desviación de la FC dividen por n - 1', () => {
  near(a.HRV.timeDomain([...Array(375).fill(800), ...Array(300).fill(1000)]).sdann, 141.4);
  near(a.HRV.timeDomain([1000, 1000, 1000, 600, 600, 600]).sdHR, 21.9);
});

await test('CVI de Toichi: log10(16 · SD1 · SD2)', () => near(a.HRV.cvi({ sd1: 25, sd2: 100 }), 4.602));

await test('un registro guardado con las fórmulas anteriores se actualiza al cargar', async () => {
  const [rec] = await a.DB.getAll('recordings'), td = { ...rec.td }, cvi = rec.comp.cvi, w = { ...rec.windows[0].analysis.td };
  const old = structuredClone(rec);
  delete old.formulas;
  old.td.sdnn = 1; old.td.cv = 1; old.td.sdann = 1; old.td.sdHR = 1; old.comp.cvi = 1; old.windows[0].analysis.td.sdnn = 1;
  await a.DB.put('recordings', old); await a.App.loadRecordings();
  const [now] = await a.DB.getAll('recordings');
  near(now.td.sdnn, td.sdnn); near(now.td.cv, td.cv); near(now.td.sdann, td.sdann); near(now.td.sdHR, td.sdHR); near(now.comp.cvi, cvi); near(now.windows[0].analysis.td.sdnn, w.sdnn);
  a.state.currentRecording = a.state.recordings[0];
});

await test('lectura de archivos: columna con nombre, coma decimal, índice y comentarios', () => {
  const leer = t => { const d = a.Parse.detect(t); return d && [...a.Parse.parse(t, d)]; };
  assert.deepEqual(leer('time,RR (ms)\n0,800\n1,810\n2,790'), [800, 810, 790]);
  assert.deepEqual(leer('0,853\n0,861\n0,840\n0,850'), [0.853, 0.861, 0.84, 0.85]);
  assert.deepEqual(leer('# Sujeto: 1\r\n800\r\n810\r\n'), [800, 810]);
  assert.deepEqual(leer('tiempo;rr\n0,8;812,5\n1,6;799'), [812.5, 799]);
  assert.equal(a.Parse.detect('\n\n'), null);
});

await test('limpieza: quita los ectópicos del ejemplo, deshace y vuelve al original', async () => {
  a.App.switchView('clean'); await a.wait();
  const before = [...a.state.currentRecording.rrMs];
  a.Clean.applyMalikFilter();
  const removed = +a.$('#cleanRemoved').textContent;
  assert.ok(removed >= 4 && removed < 30, `quitó ${removed}`);
  a.Clean.undoLast();
  assert.equal(+a.$('#cleanRemoved').textContent, 0);
  a.Clean.applyMalikFilter(); await a.Clean.saveClean(); await a.wait();
  assert.ok(a.state.currentRecording.cleanRR.length < before.length);
  a.App.switchView('clean'); await a.wait();
  a.Clean.resetAll(); await a.Clean.saveClean(); await a.wait();
  assert.deepEqual([...a.state.currentRecording.cleanRR], before);
});

await test('guardar la limpieza conserva la ventana abierta y sus métricas', async () => {
  const win = a.state.currentRecording.windows[1];
  a.App.switchView('analyze'); a.WindowMgr.setActive(win.id); await a.wait();
  const shown = a.$('#mainMetricsContainer').textContent;
  a.App.switchView('clean'); await a.wait(); await a.Clean.saveClean(); await a.wait();
  assert.equal(a.state.activeWindowId, win.id);
  assert.equal(a.$('#mainMetricsContainer').textContent, shown);
  a.UI.restoreFullRecording();
});

await test('salir de Limpiar con cambios sin guardar pregunta antes', async () => {
  a.App.switchView('library');
  a.App.switchView('clean'); await a.wait(); a.Clean.applyMalikFilter();
  a.w.confirms.length = 0; a.w.answer = false;
  a.App.switchView('library');
  assert.equal(a.state.currentView, 'clean'); assert.equal(a.w.confirms.length, 1);
  a.w.answer = true;
  a.App.switchView('library');
  assert.equal(a.state.currentView, 'library');
});

await test('nombres con HTML no se ejecutan en la página ni en el reporte', async () => {
  const bad = '<img src=x onerror=alert(1)>', rec = a.state.recordings[0];
  rec.name = bad; rec.metadata.notes = '</script><b>x'; rec.windows[0].label = bad;
  await a.DB.put('recordings', rec); await a.App.loadRecordings();
  a.App.switchView('library'); a.App.setLibraryView('list'); a.App.setLibraryView('grid');
  a.App.selectRecording(rec.id); await a.wait();
  assert.equal(a.$$('img').length, 0);
  a.UI.openReportModal(); await a.wait();
  assert.ok(a.$('#reportFrame').srcdoc.length > 5000);
  assert.ok(!a.$('#reportFrame').srcdoc.includes('<img src=x'));
  a.UI.dismissModal(a.$('.modal-overlay.open'));
});

await test('exportaciones: cada tarjeta descarga un archivo con nombre válido', async () => {
  a.App.switchView('export'); await a.wait();
  assert.ok(a.$$('.export-card').length >= 4);
  for (const c of a.$$('#exportCards .export-card')) {
    c.click(); await a.wait(30);
    a.$('.modal-overlay.open .modal-footer .btn-primary')?.click(); await a.wait(30);
    a.$$('.modal-overlay.open').forEach(m => a.UI.dismissModal(m));
  }
  assert.equal(a.blobs.length, a.$$('#exportCards .export-card').length);
  for (const b of a.blobs) assert.ok(b.size > 50 && !/[<>:"\/\\|?*]/.test(b.filename), b.filename);
});

await test('copia de seguridad: ida y vuelta', async () => {
  a.blobs.length = 0; await a.IO.exportBackup(); await a.wait();
  const data = JSON.parse(await a.text(a.blobs[0]));
  assert.equal(data.recordings.length, 1); assert.equal(data.recordings[0].windows.length, 3);
  await a.DB.replaceAll({ recordings: data.recordings, folders: data.folders, tags: data.tags }); await a.App.loadRecordings();
  assert.equal(a.state.recordings.length, 1);
});

await test('ajustes: rechaza una banda al revés', async () => {
  const antes = a.state.settings.lfMin;
  await a.App.updateHRVSetting('lfMin', '0.5');
  assert.equal(a.state.settings.lfMin, antes);
});

await test('todas las secciones, el tema y las ayudas, sin errores en consola', async () => {
  for (const v of ['library', 'analyze', 'clean', 'export', 'settings']) { a.App.switchView(v); await a.wait(); }
  a.App.toggleTheme(); a.App.toggleSidebar(); a.App.closeSidebar();
  a.App.switchView('analyze'); await a.wait();
  for (const t of a.$$('.dtab-btn')) { t.click(); await a.wait(); }
  a.$('.metric-panel .mi-info').dispatchEvent(new a.w.MouseEvent('mouseover', { bubbles: true }));
  assert.equal(a.$('#infoTooltip').hidden, false);
  assert.deepEqual(a.errors, []);
});

console.log(`\n${ok} pruebas correctas`);
process.exit(process.exitCode || 0);
