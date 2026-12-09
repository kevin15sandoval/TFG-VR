// INC-01 / INC-02 (UI) - Pruebas PURAS de app/domain/cardActions.ts y de su uso en App.tsx. Sin emulador, sin dependencias.
// No hay harness de componentes en el repo (sin jsdom/testing-library y no se añaden). Por eso la lógica se extrae a
// funciones puras y aquí se comprueba (a) su comportamiento y (b) que los botones de la tarjeta la usan (análisis de
// fuente). La verificación completa de navegador (clic real, diálogo que persiste) se hizo con Chrome headless por CDP
// (ver informe QA y el informe de Mateo). Datos SINTÉTICOS.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const C = await import(pathToFileURL(join(root, 'app', 'domain', 'cardActions.ts')).href).catch(() => ({}));

describe('sinPropagar (INC-01)', () => {
  it('detiene la propagación del evento y ejecuta la acción exactamente una vez', () => {
    let detenido = 0, llamadas = 0;
    const evento = { stopPropagation() { detenido++; } };
    C.sinPropagar(() => { llamadas++; })(evento);
    assert.equal(detenido, 1);
    assert.equal(llamadas, 1);
  });
  it('detiene la propagación ANTES de ejecutar la acción (aunque esta lance)', () => {
    const orden = [];
    const evento = { stopPropagation() { orden.push('stop'); } };
    assert.throws(() => C.sinPropagar(() => { orden.push('accion'); throw new Error('x'); })(evento));
    assert.deepEqual(orden, ['stop', 'accion']);
  });
});

describe('App.tsx: botones Editar/Archivar de la tarjeta (INC-01)', () => {
  const src = readFileSync(join(root, 'app', 'App.tsx'), 'utf8');
  const lineas = src.split('\n');
  it('setEditTarget(p) y setArchiveTarget(p) se invocan envueltos en sinPropagar', () => {
    for (const nombre of ['setEditTarget(p)', 'setArchiveTarget(p)']) {
      const l = lineas.filter((x) => x.includes('<button') && x.includes(nombre));
      assert.equal(l.length, 1, `un único botón con ${nombre}`);
      assert.ok(l[0].includes(`onClick={sinPropagar(() => ${nombre})}`), l[0]);
    }
  });
});

describe('crearGuardaEnCurso (INC-02, doble envío)', () => {
  it('ignora una segunda llamada con la misma clave mientras la primera sigue en curso y la libera al terminar', async () => {
    const g = C.crearGuardaEnCurso();
    let n = 0, abrir;
    const espera = new Promise((r) => { abrir = r; });
    const p1 = g.intentar('p1', async () => { n++; await espera; return 'ok'; });
    const p2 = g.intentar('p1', async () => { n++; return 'dup'; });
    assert.equal(await p2, undefined, 'segunda llamada ignorada');
    assert.equal(g.enCurso('p1'), true);
    abrir();
    assert.equal(await p1, 'ok');
    assert.equal(n, 1);
    assert.equal(g.enCurso('p1'), false);
    assert.equal(await g.intentar('p1', async () => 'otra'), 'otra', 'se puede volver a intentar');
  });
  it('libera la clave aunque la acción falle; claves distintas no se bloquean entre sí', async () => {
    const g = C.crearGuardaEnCurso();
    await assert.rejects(g.intentar('a', async () => { throw new Error('boom'); }), /boom/);
    assert.equal(g.enCurso('a'), false);
    let abrir; const espera = new Promise((r) => { abrir = r; });
    const pa = g.intentar('a', () => espera);
    assert.equal(await g.intentar('b', async () => 'b'), 'b');
    abrir(); await pa;
  });
});
