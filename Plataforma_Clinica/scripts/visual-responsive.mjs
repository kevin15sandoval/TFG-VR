// Pruebas automáticas de diseño adaptable a 390 (móvil), 768 (tableta) y 1440 px (escritorio). Sin dependencias nuevas; solo web local.
// Comprueba: menú (apertura, cierre con botón, fondo y Escape, foco), navegación, accesibilidad básica y ausencia de contenido recortado.
// Requisitos: emuladores + seed-emulator + `pnpm dev:emulator`. Uso: node scripts/visual-responsive.mjs [--url ...] [--visible]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abrirNavegador } from './lib/cdp.mjs';

const { send, ev, vista, foto, ir, esperar, escribir, pulsar, errores, cerrar, dormir, OUT } = await abrirNavegador(process.argv.slice(2), 19223);
const informe = [];
async function paso(nombre, fn) {
  try {
    const r = await fn();
    informe.push({ nombre, estado: r === false ? 'FAIL' : 'PASS' });
  } catch (e) { informe.push({ nombre, estado: 'FAIL', detalle: String(e.message).slice(0, 220) }); }
  const x = informe.at(-1);
  console.log(`${x.estado.padEnd(5)} ${nombre}${x.detalle ? ' — ' + x.detalle : ''}`);
}
const igual = (a, b, msg) => { if (a !== b) throw new Error(`${msg}: esperado ${b}, obtenido ${a}`); return true; };

// ---- acceso
await vista('escritorio');
await ir('/');
await esperar("!!document.querySelector('input[type=email]')");
await escribir('input[type=email]', 'fisio.sintetico@example.test'); await escribir('input[type=password]', 'PruebaSintetica-123');
await pulsar('iniciar sesión'); await esperar("!!document.querySelector('aside')", 15000);

// ---- utilidades de medida
const visible = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const c = getComputedStyle(e); const r = e.getBoundingClientRect(); return c.visibility !== 'hidden' && c.display !== 'none' && r.width > 0 && r.right > 1 && r.left < window.innerWidth - 1; })()`);
const rect = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r ? { l: r.left, r: r.right, w: r.width, h: r.height } : null; })()`);
const abierto = () => ev(`document.querySelector('aside')?.dataset.abierto === 'true'`);
const ruta = () => ev('location.pathname');
const focoEn = () => ev(`(document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || '').trim()`);
const clic = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e?.click(); return !!e; })()`);
// Pulsación real (keyDown + keyUp) por CDP: la ejecuta el navegador como si fuera el teclado.
const tecla = async (key, shift = false) => { const p = { key, code: key === 'Tab' ? 'Tab' : key, windowsVirtualKeyCode: key === 'Escape' ? 27 : key === 'Tab' ? 9 : 0, modifiers: shift ? 8 : 0 }; await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...p }); await send('Input.dispatchKeyEvent', { type: 'keyUp', ...p }); };

// Elementos visibles cuyo borde derecho se sale del viewport y que NO están dentro de un contenedor con desplazamiento propio.
const recortados = () => ev(`(() => {
  const W = window.innerWidth, malos = [];
  const main = document.querySelector('main'); if (!main) return ['sin <main>'];
  if (document.documentElement.scrollWidth > W + 1) malos.push('documento con scroll horizontal ' + document.documentElement.scrollWidth);
  for (const e of main.querySelectorAll('*')) {
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    if (r.width === 0 || r.height === 0 || c.visibility === 'hidden' || c.display === 'none' || c.position === 'fixed') continue;
    if (r.right <= W + 1) continue;
    let p = e.parentElement, tieneScroll = false;
    while (p && p !== main) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll') { tieneScroll = true; break; } p = p.parentElement; }
    if (!tieneScroll) malos.push(e.tagName.toLowerCase() + '.' + String(e.className).split(' ').slice(0, 3).join('.') + ' right=' + Math.round(r.right));
    if (malos.length >= 5) break;
  }
  return malos;
})()`);
const sinNombre = () => ev(`[...document.querySelectorAll('button,a[href],input,select,textarea')].filter((e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e); if (r.width === 0 || c.visibility === 'hidden') return false; const n = (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.title || e.textContent || e.placeholder || (e.id && document.querySelector('label[for="' + e.id + '"]')?.textContent) || e.closest('label')?.textContent || '').trim(); return !n; }).slice(0, 5).map((e) => e.tagName.toLowerCase() + '.' + String(e.className).split(' ').slice(0, 2).join('.'))`);

const PANTALLAS = [['/', 'inicio'], ['/pacientes', 'pacientes'], ['/nueva-sesion', 'nueva-sesion'], ['/minijuegos', 'minijuegos'], ['/historial', 'historial'], ['/dispositivos', 'dispositivos'], ['/configuracion', 'configuracion']];

for (const [vp, ancho] of [['movil', 390], ['tableta', 768], ['escritorio', 1440]]) {
  const pequeno = ancho < 1024;
  await vista(vp); await ir('/'); await dormir(500);
  await foto(`RESP-${vp}-inicio`);

  if (pequeno) {
    await paso(`[${vp} ${ancho}px] menú cerrado: barra lateral fuera de pantalla e invisible, botón «Abrir menú» visible`, async () =>
      igual(await abierto(), false, 'abierto') && !(await visible('aside')) && (await visible('header button[aria-label="Abrir menú"]')));
    await paso(`[${vp}] contenido principal usa todo el ancho`, async () => { const m = await rect('main'); const cw = await ev('document.documentElement.clientWidth'); return Math.abs(m.w - cw) <= 1 || (() => { throw new Error('main.w=' + m.w); })(); });
    await paso(`[${vp}] el botón del menú mide al menos 44×44 px (diana táctil)`, async () => { const r = await rect('header button[aria-label="Abrir menú"]'); return (r.w >= 44 && r.h >= 44) || (() => { throw new Error(`${r.w}x${r.h}`); })(); });
    await paso(`[${vp}] abrir menú: visible, aria-expanded=true, fondo visible, el foco pasa a «Cerrar menú»`, async () => {
      await clic('header button[aria-label="Abrir menú"]'); await dormir(400); await foto(`RESP-${vp}-menu-abierto`);
      igual(await abierto(), true, 'abierto');
      igual(await ev(`document.querySelector('header button[aria-label="Abrir menú"]').getAttribute('aria-expanded')`), 'true', 'aria-expanded');
      igual(await visible('aside'), true, 'aside visible'); igual(await visible('[data-testid=menu-fondo]'), true, 'fondo');
      const r = await rect('aside'); if (r.w > ancho * 0.85 + 1) throw new Error('el menú ocupa ' + r.w);
      return igual(await focoEn(), 'Cerrar menú', 'foco');
    });
    await paso(`[${vp}] Escape cierra el menú y devuelve el foco al botón «Abrir menú»`, async () => {
      await tecla('Escape'); await dormir(400);
      igual(await abierto(), false, 'abierto'); igual(await visible('aside'), false, 'aside visible');
      return igual(await focoEn(), 'Abrir menú', 'foco');
    });
    await paso(`[${vp}] menú abierto: el contenido está inerte y el foco NUNCA cae en él (24 Tab y 24 Shift+Tab); al cerrar se quita inert`, async () => {
      await clic('header button[aria-label="Abrir menú"]'); await dormir(350);
      igual(await ev(`document.querySelector('main').hasAttribute('inert')`), true, 'main inert');
      // Con main inerte, tras el último elemento del menú el foco pasa al navegador (BODY): es normal. Lo que NO puede pasar es que
      // caiga en el contenido tapado por el fondo.
      for (const sh of [false, true]) {
        for (let i = 0; i < 24; i++) {
          await tecla('Tab', sh); await dormir(30);
          const enContenido = await ev(`!!document.activeElement?.closest('main')`);
          if (enContenido) throw new Error((sh ? 'Shift+' : '') + 'Tab llevó el foco al contenido tapado en la pulsación ' + (i + 1) + ': ' + (await ev(`document.activeElement?.tagName + ' ' + (document.activeElement?.textContent || '').slice(0, 30)`)));
        }
      }
      const enMenu = await ev(`!!document.querySelector('aside')?.querySelector('button:not([disabled])')`); igual(enMenu, true, 'el menú tiene controles alcanzables');
      await clic('aside button[aria-label="Cerrar menú"]'); await dormir(350);
      return igual(await ev(`document.querySelector('main').hasAttribute('inert')`), false, 'main sin inert tras cerrar');
    });
    await paso(`[${vp}] el botón «Cerrar menú» y el fondo también cierran`, async () => {
      await clic('header button[aria-label="Abrir menú"]'); await dormir(300); await clic('button[aria-label="Cerrar menú"]'); await dormir(350);
      igual(await abierto(), false, 'cerrar con botón');
      await clic('header button[aria-label="Abrir menú"]'); await dormir(300); await clic('[data-testid=menu-fondo]'); await dormir(350);
      return igual(await abierto(), false, 'cerrar con fondo');
    });
    await paso(`[${vp}] navegar desde el menú: cambia de pantalla, se cierra y marca aria-current`, async () => {
      await clic('header button[aria-label="Abrir menú"]'); await dormir(300);
      await ev(`[...document.querySelectorAll('aside nav button')].find((b) => /Pacientes/.test(b.textContent))?.click()`); await dormir(900);
      igual(await ruta(), '/pacientes', 'ruta'); igual(await abierto(), false, 'cerrado tras navegar');
      await clic('header button[aria-label="Abrir menú"]'); await dormir(300);
      const actual = await ev(`document.querySelector('aside nav [aria-current=page]')?.textContent.trim()`);
      await tecla('Escape'); await dormir(300);
      return actual?.startsWith('Pacientes') || (() => { throw new Error('aria-current=' + actual); })();
    });
  } else {
    await paso(`[${vp} ${ancho}px] barra lateral fija visible (256 px) y sin botón de menú`, async () => {
      const r = await rect('aside'); igual(await visible('aside'), true, 'aside visible');
      igual(await visible('header button[aria-label="Abrir menú"]'), false, 'botón menú oculto');
      return Math.abs(r.w - 256) <= 1 || (() => { throw new Error('ancho ' + r.w); })();
    });
    await paso(`[${vp}] contenido principal ocupa el resto del ancho`, async () => { const m = await rect('main'); const cw = await ev('document.documentElement.clientWidth'); return Math.abs(m.w - (cw - 256)) <= 2 || (() => { throw new Error('main.w=' + m.w); })(); });
    await paso(`[${vp}] navegar desde la barra lateral`, async () => {
      await ev(`[...document.querySelectorAll('aside nav button')].find((b) => /Historial/.test(b.textContent))?.click()`); await dormir(900);
      return igual(await ruta(), '/historial', 'ruta');
    });
  }

  await paso(`[${vp}] accesibilidad básica: <html lang>, <nav> y <aside> con nombre, un único aria-current, controles con nombre accesible`, async () => {
    await ir('/pacientes');
    igual(await ev(`!!document.documentElement.lang`), true, 'html lang');
    igual(await ev(`!!document.querySelector('aside[aria-label]') && !!document.querySelector('nav[aria-label]')`), true, 'aside/nav con aria-label');
    if (!pequeno) igual(await ev(`document.querySelectorAll('aside nav [aria-current=page]').length`), 1, 'aria-current');
    const malos = await sinNombre(); if (malos.length) throw new Error('sin nombre: ' + malos.join(', '));
    return true;
  });
  for (const [r, n] of PANTALLAS) {
    await ir(r); await dormir(400);
    await foto(`RESP-${vp}-${n}`);
    await paso(`[${vp}] ${r}: sin contenido recortado ni scroll horizontal`, async () => { const m = await recortados(); if (m.length) throw new Error(m.join(' | ')); return true; });
  }
}
await vista('escritorio');
await paso('Consola: sin excepciones ni console.error de la aplicación', async () => { const malos = errores.filter((e) => e.startsWith('EXCEPCIÓN') || e.startsWith('console.error')); if (malos.length) throw new Error(malos[0].slice(0, 160)); return true; });
const cuenta = (e) => informe.filter((x) => x.estado === e).length;
writeFileSync(join(OUT, 'informe-responsive.json'), JSON.stringify({ fecha: new Date().toISOString(), informe, erroresConsola: errores }, null, 2));
console.log(`\nPASS ${cuenta('PASS')} · FAIL ${cuenta('FAIL')} · errores de consola ${errores.length}\nCapturas e informe en ${OUT}`);
await cerrar();
process.exit(cuenta('FAIL') ? 1 : 0);
