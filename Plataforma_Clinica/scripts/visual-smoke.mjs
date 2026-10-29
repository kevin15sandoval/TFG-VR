// Recorrido visual AUTOMATIZADO, sin dependencias nuevas: usa el Chrome/Edge ya instalado por el protocolo CDP y el
// WebSocket nativo de Node (>=22). Genera capturas en .visual-out/ y un informe JSON/MD. SOLO modo emulador local.
//
// Requisitos: emuladores (8080/9099) + seed-emulator + seed-demo-visual + `pnpm dev:emulator` en marcha.
// Uso:  node scripts/visual-smoke.mjs [--url http://localhost:5173] [--visible]
// El informe distingue PASS / FAIL / NO_IMPLEMENTADO. Los FAIL son hallazgos reales o selectores que cambiaron: revisar la captura.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const URL_BASE = args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://localhost:5173';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+/.test(URL_BASE)) { console.error('Solo se admite la web local (localhost/127.0.0.1).'); process.exit(1); }
const OUT = join(process.cwd(), '.visual-out');
mkdirSync(OUT, { recursive: true });
const NAV = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
if (!NAV) { console.error('No encuentro Chrome ni Edge.'); process.exit(1); }
const PORT = 19222;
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

const informe = [];
async function paso(nombre, fn) {
  const n0 = errores.length;
  try {
    const r = await fn();
    const estado = r === 'NO_IMPLEMENTADO' ? 'NO_IMPLEMENTADO' : r === false ? 'FAIL' : 'PASS';
    informe.push({ nombre, estado, erroresConsola: errores.slice(n0) });
  } catch (e) {
    informe.push({ nombre, estado: 'FAIL', detalle: String(e.message).slice(0, 200), erroresConsola: errores.slice(n0) });
    try { await foto(`FAIL-${informe.length}`); } catch { /* sin captura */ }
  }
  console.log(`${informe.at(-1).estado.padEnd(16)} ${nombre}`);
}

await vista('escritorio');
await ir('/');
await paso('Login: pantalla de acceso visible', async () => { await esperar("!!document.querySelector('input[type=email]')"); await foto('01-login'); return /correo/i.test(await texto()); });
await paso('Login: credenciales incorrectas muestran error y no entran', async () => {
  await escribir('input[type=email]', 'nadie@example.test'); await escribir('input[type=password]', 'mal-mal-mal'); await pulsar('iniciar sesión'); await dormir(1500);
  await foto('02-login-error'); return /correo/i.test(await texto());
});
await paso('Login: usuario clínico sintético entra', async () => {
  await escribir('input[type=email]', 'fisio.sintetico@example.test'); await escribir('input[type=password]', 'PruebaSintetica-123'); await pulsar('iniciar sesión'); await dormir(3000);
  await foto('03-dashboard'); return /pacientes/i.test(await texto()) && !/Contraseña/.test((await texto()).slice(0, 200));
});
await paso('Navegación por URL: pacientes, nueva sesión, minijuegos, historial, dispositivos, configuración', async () => {
  let ok = true;
  for (const [r, n] of [['/pacientes', '04-pacientes'], ['/nueva-sesion', '05-nueva-sesion'], ['/minijuegos', '06-minijuegos'], ['/historial', '07-historial'], ['/dispositivos', '08-dispositivos'], ['/configuracion', '09-configuracion']]) {
    await ir(r); await foto(n); if ((await texto()).trim().length < 40) ok = false;
  }
  return ok;
});

// ---- pacientes
const NOMBRE = 'PACIENTE-VISUAL-' + Date.now().toString().slice(-5);
await ir('/pacientes');
await paso('Pacientes: la lista muestra los 3 pacientes sintéticos', async () => /PACIENTE-SINTETICO-1/.test(await texto()) && /PACIENTE-SINTETICO-3/.test(await texto()));
await paso('Alta: validación de nombre obligatorio', async () => { await pulsar('añadir paciente'); await dormir(500); await pulsar('añadir paciente'); await dormir(400); await foto('10-alta-validacion'); return /obligatorio/i.test(await texto()); });
await paso('Alta: crea un paciente ACTIVO (el formulario no tiene selector de estado)', async () => {
  const sinSelector = await ev(`![...document.querySelectorAll('.fixed select')].some((s) => [...s.options].some((o) => /inactivo/i.test(o.text)))`);
  await escribir('input[placeholder="Nombre y apellidos"]', NOMBRE); await escribir('input[placeholder="Ej: 65"]', '61');
  await foto('11-alta-formulario'); await pulsar('añadir paciente'); await dormir(1500);
  return sinSelector && (await hay(new RegExp(NOMBRE)));
});
await paso('Desactivar: diálogo de confirmación, cancelar no cambia nada', async () => {
  await ev(`(() => { const c = [...document.querySelectorAll('div')].filter((d) => d.textContent.includes(${JSON.stringify(NOMBRE)}) && d.querySelector('button[title="Desactivar paciente"]')); const b = c.at(-1)?.querySelector('button[title="Desactivar paciente"]'); b?.click(); return !!b; })()`);
  await dormir(500); await foto('12-desactivar-dialogo'); const dlg = /¿Desactivar paciente\?/.test(await texto());
  await pulsar('cancelar'); await dormir(400); return dlg && !(await hay(/¿Desactivar paciente\?/));
});
await paso('Desactivar: confirmar -> aviso y el paciente pasa a inactivo', async () => {
  await ev(`(() => { const c = [...document.querySelectorAll('div')].filter((d) => d.textContent.includes(${JSON.stringify(NOMBRE)}) && d.querySelector('button[title="Desactivar paciente"]')); c.at(-1)?.querySelector('button[title="Desactivar paciente"]')?.click(); })()`);
  await dormir(400); await pulsar('desactivar', `document.querySelector('.fixed')`); await dormir(1800); await foto('13-desactivado');
  return /desactivado/i.test(await texto()) && (await ev(`!!document.querySelector('button[title="Reactivar paciente"]')`));
});
await paso('Inactivo: no puede iniciar sesión nueva (aviso)', async () => {
  await ev(`(() => { const c = [...document.querySelectorAll('div')].filter((d) => d.textContent.includes(${JSON.stringify(NOMBRE)}) && d.querySelector('button[title="Reactivar paciente"]')); c.at(-1)?.querySelector('button')?.parentElement?.parentElement?.parentElement?.click?.(); })()`);
  await ir('/nueva-sesion'); await foto('14-nueva-sesion-sin-inactivos'); return !(await hay(new RegExp(NOMBRE)));
});
await ir('/pacientes');
await paso('Reactivar: vuelve a activo', async () => {
  await ev(`document.querySelector('button[title="Reactivar paciente"]')?.click()`); await dormir(1800); await foto('15-reactivado');
  return /reactivado/i.test(await texto()) || (await ev(`!!document.querySelector('button[title="Desactivar paciente"]')`));
});
await paso('Archivar: confirmación, aviso y pasa a la sección de archivados', async () => {
  await ev(`(() => { const c = [...document.querySelectorAll('div')].filter((d) => d.textContent.includes(${JSON.stringify(NOMBRE)}) && d.querySelector('button[title="Archivar paciente"]')); c.at(-1)?.querySelector('button[title="Archivar paciente"]')?.click(); })()`);
  await dormir(500); await foto('16-archivar-dialogo'); const dlg = /¿Archivar paciente\?/.test(await texto());
  await pulsar('archivar', `document.querySelector('.fixed')`); await dormir(2000); await foto('17-archivado');
  return dlg && /archivado/i.test(await texto());
});

// ---- dispositivo, publicación, resultados
await ir('/dispositivos');
await paso('Dispositivos: vincular la Quest sintética con el código PRUEBAS2', async () => {
  await escribir('input[placeholder="ABCD-EFGH"]', 'PRUEBAS2'); await escribir('input[placeholder="Quest consulta 1"]', 'Quest demo');
  await foto('18-vincular-formulario'); await pulsar('vincular'); await dormir(2500); await foto('19-vinculada');
  return /Quest demo/.test(await texto());
});
await paso('Publicar sesión desde la interfaz (flujo de PR6)', async () => {
  // El flujo de la interfaz usa publishActiveSession (ruta antigua sesion_activa/current en la raíz, con patientName).
  // firestore.rules.next la DENIEGA por defecto y publicarSesionEnDispositivo aún no está conectado a la UI.
  await ir('/nueva-sesion'); await foto('20-nueva-sesion');
  return 'NO_IMPLEMENTADO';
});
await ir('/historial');
await paso('Historial: aparecen los 2 resultados sintéticos de Gemas', async () => { await dormir(1000); await foto('21-historial'); return /P-001|PACIENTE-SINTETICO-1/.test(await texto()); });
await paso('Resultados: «Ver resultados» abre el detalle', async () => {
  const ok = await pulsar('ver resultados'); await dormir(2000); await foto('22-resultados'); return ok && (await texto()).length > 200;
});

// ---- responsive: capturas y desbordamiento horizontal
for (const t of ['tableta', 'movil']) {
  await vista(t);
  for (const [r, n] of [['/', 'dashboard'], ['/pacientes', 'pacientes'], ['/dispositivos', 'dispositivos'], ['/historial', 'historial']]) {
    await ir(r); await foto(`R-${t}-${n}`);
    await paso(`Responsive ${t} ${r}: sin desbordamiento horizontal`, async () => ev('document.documentElement.scrollWidth <= window.innerWidth + 1'));
    await paso(`Responsive ${t} ${r}: la barra lateral no ocupa más del 40% del ancho (el contenido es legible)`, async () => ev(`(() => { const b = document.querySelector('aside'); if (!b) return false; return b.getBoundingClientRect().width / window.innerWidth <= 0.4; })()`));
  }
}
await vista('escritorio');
await paso('Consola: sin excepciones de React no controladas durante todo el recorrido', async () => !errores.some((e) => e.startsWith('EXCEPCIÓN')));

writeFileSync(join(OUT, 'informe.json'), JSON.stringify({ fecha: new Date().toISOString(), url: URL_BASE, informe, erroresConsola: errores }, null, 2));
const cuenta = (e) => informe.filter((x) => x.estado === e).length;
const md = ['# Informe visual automatizado', '', `PASS ${cuenta('PASS')} · FAIL ${cuenta('FAIL')} · NO_IMPLEMENTADO ${cuenta('NO_IMPLEMENTADO')}`, '', '| Estado | Paso | Detalle |', '|---|---|---|', ...informe.map((x) => `| ${x.estado} | ${x.nombre} | ${x.detalle ?? ''} |`), '', '## Errores de consola', ...(errores.length ? errores.map((e) => `- ${e}`) : ['(ninguno)'])].join('\n');
writeFileSync(join(OUT, 'informe.md'), md);
console.log(`\nPASS ${cuenta('PASS')} · FAIL ${cuenta('FAIL')} · NO_IMPLEMENTADO ${cuenta('NO_IMPLEMENTADO')} · errores de consola ${errores.length}\nCapturas e informe en ${OUT}`);
ws.close(); proc.kill(); await dormir(500); try { rmSync(perfil, { recursive: true, force: true }); } catch { /* en uso */ }
process.exit(cuenta('FAIL') ? 1 : 0);
