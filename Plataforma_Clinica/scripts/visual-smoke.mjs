// Recorrido visual AUTOMATIZADO (ver docs/qa/CHECKLIST_VISUAL_FASE5.md). Sin dependencias nuevas; solo web local.
// Requisitos: emuladores (8080/9099) + seed-emulator + seed-demo-visual + `pnpm dev:emulator`. Uso: node scripts/visual-smoke.mjs [--url http://localhost:5173] [--visible]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abrirNavegador } from './lib/cdp.mjs';

const { ev, vista, foto, ir, esperar, escribir, pulsar, texto, hay, errores, cerrar, dormir, OUT, URL_BASE } = await abrirNavegador();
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
  await dormir(400); await pulsar('desactivar', `document.querySelector('.fixed.inset-0.z-50')`); await dormir(900);
  const solape = await ev(`(() => { const t = document.querySelector('[role=status] > div'); const b = [...document.querySelectorAll('button')].find((x) => /añadir paciente/i.test(x.textContent)); if (!t || !b) return null; const a = t.getBoundingClientRect(), c = b.getBoundingClientRect(); return !(a.right < c.left || a.left > c.right || a.bottom < c.top || a.top > c.bottom); })()`);
  await foto('13-desactivado');
  return solape === false && /desactivado/i.test(await texto()) && (await ev(`!!document.querySelector('button[title="Reactivar paciente"]')`));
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
  await pulsar('archivar', `document.querySelector('.fixed.inset-0.z-50')`); await dormir(2000); await foto('17-archivado');
  return dlg && /archivado/i.test(await texto());
});

// ---- dispositivo, publicación, resultados
await ir('/dispositivos');
await paso('Dispositivos: vincular la Quest sintética con el código PRUEBAS2', async () => {
  await escribir('input[placeholder="ABCD-EFGH"]', 'PRUEBAS2'); await escribir('input[placeholder="Quest consulta 1"]', 'Quest demo');
  await foto('18-vincular-formulario'); await pulsar('vincular'); await dormir(2500); await foto('19-vinculada');
  return /Quest demo/.test(await texto());
});
// ---- publicación real (PR6 web): paciente activo -> juego -> parámetros -> Quest vinculada -> publicar -> cancelar
const FS = process.env.FIRESTORE_EMULATOR_HOST;
const registrosFs = async () => {
  if (!FS || !/^127\.0\.0\.1:\d+$/.test(FS)) throw new Error('FIRESTORE_EMULATOR_HOST no es un emulador local');
  const r = await fetch(`http://${FS}/v1/projects/demo-tfg-vr/databases/(default)/documents:runQuery`, { method: 'POST', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'sesiones_registro', allDescendants: true }] } }) });
  return (await r.json()).filter((x) => x.document).map((x) => ({ ruta: x.document.name, campos: Object.fromEntries(Object.entries(x.document.fields).map(([k, v]) => [k, Object.values(v)[0]])) }));
};
await ir('/nueva-sesion');
await paso('Publicar: asistente paciente -> juego -> parámetros -> pantalla de conexión', async () => {
  await pulsar('PACIENTE-SINTETICO-1'); await dormir(300); await pulsar('siguiente'); await dormir(500);
  await ev(`document.querySelector('button.text-left.p-5')?.click()`); await dormir(300); await pulsar('siguiente'); await dormir(600);
  await foto('20-nueva-sesion-parametros'); await pulsar('iniciar vr'); await dormir(1500); await foto('20b-conectar');
  return /Quest de destino/.test(await texto()) && /Quest demo/.test(await texto());
});
await paso('Publicar: la Quest vinculada se elige sola y el botón Enviar está activo', async () => ev(`(() => { const r = document.querySelector('[aria-pressed=true][data-quest]'); const b = [...document.querySelectorAll('button')].find((x) => /enviar sesión/i.test(x.textContent)); return !!r && !!b && !b.disabled; })()`));
await paso('Publicar: enviar -> «Esperando a la Quest» y UN registro pending en la Quest', async () => {
  await pulsar('enviar sesión'); await dormir(3500); await foto('20c-esperando');
  const reg = (await registrosFs()).filter((x) => x.campos.status === 'pending');
  return /Esperando a la Quest/.test(await texto()) && reg.length === 1;
});
await paso('Publicar: la Quest recibe el pid opaco y el alias, sin nombre ni id interno, y nada en la ruta antigua', async () => {
  const [r] = (await registrosFs()).filter((x) => x.campos.status === 'pending');
  const c = r.campos; const todo = JSON.stringify(c);
  const antigua = await fetch(`http://${FS}/v1/projects/demo-tfg-vr/databases/(default)/documents/sesion_activa/current`, { headers: { authorization: 'Bearer owner' } });
  return c.patientId === 'DemoVisualPid_0000001A' && /^P-\d{3,6}$/.test(c.patientAlias) && !/PACIENTE-SINTETICO|paciente-sintetico-1|patientName/.test(todo) && c.duration === '300' && antigua.status === 404;
});
await paso('Publicar: cancelar la sesión pendiente -> «La sesión se canceló» y registro cancelled', async () => {
  await pulsar('cancelar sesión'); await dormir(2500); await foto('20d-cancelada');
  const [r] = await registrosFs();
  return /La sesión se canceló/.test(await texto()) && r.campos.status === 'cancelled';
});
await ir('/historial');
await paso('Historial: aparecen los 2 resultados sintéticos de Gemas', async () => { await dormir(1000); await foto('21-historial'); return /P-001|PACIENTE-SINTETICO-1/.test(await texto()); });
await paso('Resultados: «Ver resultados» abre el detalle', async () => {
  const ok = await pulsar('ver resultados'); await dormir(2000); await foto('22-resultados'); return ok && (await texto()).length > 200;
});

// El diseño adaptable (menú, anchos, recortes, accesibilidad) lo cubre scripts/visual-responsive.mjs.
await vista('escritorio');
await paso('Consola: sin excepciones ni console.error de la aplicación en todo el recorrido', async () => { const malos = errores.filter((e) => e.startsWith('EXCEPCIÓN') || e.startsWith('console.error')); if (malos.length) throw new Error(malos[0].slice(0, 160)); return true; });

writeFileSync(join(OUT, 'informe.json'), JSON.stringify({ fecha: new Date().toISOString(), url: URL_BASE, informe, erroresConsola: errores }, null, 2));
const cuenta = (e) => informe.filter((x) => x.estado === e).length;
const md = ['# Informe visual automatizado', '', `PASS ${cuenta('PASS')} · FAIL ${cuenta('FAIL')} · NO_IMPLEMENTADO ${cuenta('NO_IMPLEMENTADO')}`, '', '| Estado | Paso | Detalle |', '|---|---|---|', ...informe.map((x) => `| ${x.estado} | ${x.nombre} | ${x.detalle ?? ''} |`), '', '## Errores de consola', ...(errores.length ? errores.map((e) => `- ${e}`) : ['(ninguno)'])].join('\n');
writeFileSync(join(OUT, 'informe.md'), md);
console.log(`\nPASS ${cuenta('PASS')} · FAIL ${cuenta('FAIL')} · NO_IMPLEMENTADO ${cuenta('NO_IMPLEMENTADO')} · errores de consola ${errores.length}\nCapturas e informe en ${OUT}`);
await cerrar();
process.exit(cuenta('FAIL') ? 1 : 0);
