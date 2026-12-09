// Conductor mínimo del navegador por CDP, sin dependencias (Chrome/Edge instalados + WebSocket nativo de Node >=22).
// Compartido por scripts/visual-smoke.mjs y scripts/visual-responsive.mjs. SOLO web local.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function abrirNavegador(args = process.argv.slice(2), puerto = 19222) {
  const urlArg = args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://localhost:5173';
  if (typeof urlArg !== 'string') { console.error('Falta el valor de --url (p. ej. --url http://localhost:5173).'); process.exit(1); }
  const URL_BASE = urlArg.replace(/\/$/, '');
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}\/?$/.test(URL_BASE)) { console.error('Solo se admite la web local: http://localhost:<puerto> o http://127.0.0.1:<puerto> (sin ruta, usuario ni sufijos).'); process.exit(1); }
  const OUT = join(process.cwd(), '.visual-out');
  mkdirSync(OUT, { recursive: true });
  const NAV = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  if (!NAV) { console.error('No encuentro Chrome ni Edge.'); process.exit(1); }
  const PORT = puerto;
  const perfil = mkdtempSync(join(tmpdir(), 'nvr-visual-'));
  const proc = spawn(NAV, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${perfil}`, '--no-first-run', '--no-default-browser-check', ...(args.includes('--visible') ? [] : ['--headless=new']), 'about:blank'], { stdio: 'ignore' });
  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

  async function conectar() {
    for (let i = 0; i < 60; i++) {
      try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const t = l.find((x) => x.type === 'page'); if (t) return t.webSocketDebuggerUrl; } catch { /* arrancando */ }
      await dormir(250);
    }
    throw new Error('el navegador no arrancó');
  }
  const ws = new WebSocket(await conectar());
  await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map(); const errores = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const { ok, ko } = pend.get(d.id); pend.delete(d.id); d.error ? ko(new Error(d.error.message)) : ok(d.result); return; }
    if (d.method === 'Runtime.exceptionThrown') errores.push(`EXCEPCIÓN: ${d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text}`.slice(0, 300));
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errores.push(`console.error: ${d.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 300));
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errores.push(`log: ${d.params.entry.text} ${d.params.entry.url ?? ''}`.slice(0, 300));
  };
  const send = (method, params = {}) => new Promise((ok, ko) => { const i = ++id; pend.set(i, { ok, ko }); ws.send(JSON.stringify({ id: i, method, params })); });
  for (const d of ['Page', 'Runtime', 'Log']) await send(`${d}.enable`);

  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'evaluate'); return r.result.value; };
  const TAM = { escritorio: [1440, 900], tableta: [768, 1024], movil: [390, 844] };
  const vista = (n) => send('Emulation.setDeviceMetricsOverride', { width: TAM[n][0], height: TAM[n][1], deviceScaleFactor: 1, mobile: n === 'movil' });
  const foto = async (nombre) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, `${nombre}.png`), Buffer.from(r.data, 'base64')); };
  const esperar = async (cond, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await ev(cond)) return true; } catch { /* cargando */ } await dormir(250); } return false; };
  let primeraCarga = true;
  // Tras la primera carga se navega DENTRO de la SPA (pushState + popstate): las recargas completas seguidas dejaban flujos de
  // escucha de Firestore abiertos y el emulador acababa sin responder (artefacto del conductor, no de la app).
  const ir = async (ruta) => {
    if (primeraCarga) { await send('Page.navigate', { url: URL_BASE + ruta }); primeraCarga = false; await dormir(1500); }
    else { await ev(`(() => { history.pushState({}, '', ${JSON.stringify(ruta)}); window.dispatchEvent(new PopStateEvent('popstate')); })()`); await dormir(900); }
    await esperar("!/Conectando con Firebase|Cargando datos/i.test(document.body.innerText) && document.body.innerText.length > 80", 15000); await dormir(600);
  };
  // React: asignar valor con el setter nativo y lanzar 'input'
  const escribir = (sel, valor) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const s = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set; s.call(e, ${JSON.stringify(valor)}); e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const pulsar = (texto, ambito = 'document') => ev(`(() => { const t = ${JSON.stringify(texto)}.toLowerCase(); const els = [...${ambito}.querySelectorAll('button,a,[role=button]')].filter((b) => ((b.textContent || '') + ' ' + (b.title || '') + ' ' + (b.getAttribute('aria-label') || '')).toLowerCase().includes(t) && !b.disabled); if (!els.length) return false; els[els.length - 1].click(); return true; })()`);
  const texto = () => ev('document.body.innerText');
  const hay = async (re) => re.test(await texto());


  const cerrar = async () => { ws.close(); proc.kill(); await dormir(500); try { rmSync(perfil, { recursive: true, force: true }); } catch { /* en uso */ } };
  return { send, ev, TAM, vista, foto, ir, esperar, escribir, pulsar, texto, hay, errores, cerrar, dormir, OUT, URL_BASE };
}
