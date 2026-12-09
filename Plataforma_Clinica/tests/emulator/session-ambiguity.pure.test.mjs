// Hallazgo de Hugo (IMPORTANTE): una sesión con identidad ambigua NO debe atribuirse a ningún paciente en perfil,
// historial, estadísticas ni resultados. Pruebas PURAS (sin emulador) del consumo real: las mismas funciones que usan
// PatientProfilePage, HistoryScreen, DashboardScreen, NewSession y ResultsPage. Datos SINTÉTICOS.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const I = await import(pathToFileURL(join(root, 'app', 'domain', 'patientIdentity.ts')).href);
const H = await import(pathToFileURL(join(root, 'app', 'utils', 'sessionHistory.ts')).href);
const leer = (...p) => readFileSync(join(root, 'app', ...p), 'utf8');

const PIDX = 'pidxxxxxxxxxxxxxxxxx01'; // pid de A; además es el id de Firestore de B (pid_e_id_coinciden)
const PIDD = 'pidxxxxxxxxxxxxxxxxx02'; // pid duplicado en C y D (pid_duplicado)
const PIDOK = 'pidxxxxxxxxxxxxxxxxx03';
const P = (id, pid, extra = {}) => ({ id, name: `PACIENTE-SINTETICO-${id}`, status: 'activo', ...(pid ? { pid, alias: 'P-001' } : {}), ...extra });

const A = P('docA', PIDX);
const B = P(PIDX);                      // su id de Firestore coincide con el pid de A
const C = P('docC', PIDD);
const D = P('docD', PIDD, { status: 'archivado' });
const OK = P('docOK', PIDOK);
const pacientes = [A, B, C, D, OK];

const sesiones = [
  { id: 's-x', patientId: PIDX, score: 10, accuracy: 50, duration: 60, fromVR: true, sessionId: 'x', game: 'Gemas' },   // pid_e_id_coinciden
  { id: 's-d', patientId: PIDD, score: 20, accuracy: 60, duration: 60, fromVR: true, sessionId: 'y', game: 'Gemas' },   // pid_duplicado
  { id: 's-ok', patientId: PIDOK, score: 30, accuracy: 70, duration: 60, fromVR: true, sessionId: 'z', game: 'Gemas' }, // normal (pid)
  { id: 's-leg', patientId: 'docA', score: 40, accuracy: 80, duration: 1, game: 'Gemas' },                              // legado de A
];
const out = I.reescribirSesiones(sesiones, pacientes);
const porId = Object.fromEntries(out.map((s) => [s.id, s]));

describe('reescribirSesiones: la sesión ambigua queda SIN asignar', () => {
  it('pid_e_id_coinciden: patientId vacío (ya no es el id de B), marcada y con el identificador original solo como traza', () => {
    assert.equal(I.resolverIdentificadorSesion(pacientes, PIDX).motivo, 'pid_e_id_coinciden');
    assert.equal(porId['s-x'].identidadAmbigua, true);
    assert.equal(porId['s-x'].patientId, '');
    assert.equal(porId['s-x'].patientIdAmbiguo, PIDX);
  });
  it('pid_duplicado: patientId vacío y marcada', () => {
    assert.equal(I.resolverIdentificadorSesion(pacientes, PIDD).motivo, 'pid_duplicado');
    assert.equal(porId['s-d'].identidadAmbigua, true);
    assert.equal(porId['s-d'].patientId, '');
    assert.equal(porId['s-d'].patientIdAmbiguo, PIDD);
  });
  it('no muta los originales y las no ambiguas se comportan como antes', () => {
    assert.equal(sesiones[0].patientId, PIDX);
    assert.equal(sesiones[0].identidadAmbigua, undefined);
    assert.equal(porId['s-ok'].patientId, 'docOK');
    assert.equal(porId['s-leg'], sesiones[3]);
  });
});

describe('sesionesDePaciente (perfil, estadísticas, "último juego" de NewSession)', () => {
  it('B (id == pid de A) NO recibe la sesión ambigua', () => {
    assert.deepEqual(I.sesionesDePaciente(out, B.id).map((s) => s.id), []);
  });
  it('A solo recibe su sesión legada, no la ambigua', () => {
    assert.deepEqual(I.sesionesDePaciente(out, 'docA').map((s) => s.id), ['s-leg']);
  });
  it('C y D (pid duplicado) no reciben la sesión ambigua; OK recibe la suya', () => {
    assert.deepEqual(I.sesionesDePaciente(out, 'docC'), []);
    assert.deepEqual(I.sesionesDePaciente(out, 'docD'), []);
    assert.deepEqual(I.sesionesDePaciente(out, 'docOK').map((s) => s.id), ['s-ok']);
  });
  it('defensa en profundidad: aunque una sesión marcada conservara el patientId de B, se excluye', () => {
    const trampa = [{ id: 't', patientId: B.id, identidadAmbigua: true }, { id: 'u', patientId: B.id }];
    assert.deepEqual(I.sesionesDePaciente(trampa, B.id).map((s) => s.id), ['u']);
  });
  it('id vacío/nulo no atribuye nada (las ambiguas tienen patientId vacío)', () => {
    assert.deepEqual(I.sesionesDePaciente(out, ''), []);
    assert.deepEqual(I.sesionesDePaciente(out, null), []);
    assert.deepEqual(I.sesionesDePaciente(out, undefined), []);
  });
});

describe('contador y etiqueta de sesiones sin asignar', () => {
  it('cuenta exactamente las ambiguas', () => {
    assert.equal(I.contarSesionesAmbiguas(out), 2);
    assert.equal(I.contarSesionesAmbiguas(sesiones), 0);
    assert.equal(I.esSesionAmbigua(porId['s-x']), true);
    assert.equal(I.esSesionAmbigua(porId['s-ok']), false);
    assert.equal(I.esSesionAmbigua(null), false);
  });
  it('texto explícito para la UI', () => {
    assert.match(I.TEXTO_SESION_AMBIGUA, /ambigua/i);
    assert.match(I.TEXTO_SESION_AMBIGUA, /sin asignar/i);
  });
});

describe('historial (selectPatientSessions) y normalizeSession', () => {
  it('el historial de B no incluye la sesión ambigua y la de A solo la legada', () => {
    assert.deepEqual(H.selectPatientSessions(out, B.id).map((s) => s.id), []);
    assert.deepEqual(H.selectPatientSessions(out, 'docA').map((s) => s.id), ['s-leg']);
  });
  it('defensa en profundidad también en el historial', () => {
    const trampa = [{ id: 't', patientId: B.id, identidadAmbigua: true }];
    assert.deepEqual(H.selectPatientSessions(trampa, B.id), []);
  });
  it('normalizeSession conserva la marca para que el Dashboard pueda etiquetarla', () => {
    assert.equal(H.normalizeSession(porId['s-x']).identidadAmbigua, true);
    assert.equal(H.normalizeSession(porId['s-ok']).identidadAmbigua, false);
  });
});

describe('resultados (ResultsPage): atribución y coincidencia con el paciente esperado', () => {
  it('pacienteDeSesion: ambiguas -> ambigua (sin paciente); pid y legado -> asignada', () => {
    assert.deepEqual(I.pacienteDeSesion(pacientes, PIDX), { estado: 'ambigua' });
    assert.deepEqual(I.pacienteDeSesion(pacientes, PIDD), { estado: 'ambigua' });
    assert.equal(I.pacienteDeSesion(pacientes, PIDOK).paciente, OK);
    assert.equal(I.pacienteDeSesion(pacientes, 'docA').paciente, A);
    assert.deepEqual(I.pacienteDeSesion(pacientes, 'nadie'), { estado: 'sin_paciente' });
    assert.deepEqual(I.pacienteDeSesion(pacientes, undefined), { estado: 'sin_paciente' });
  });
  it('sesionCoincideConEsperado: una ambigua NO coincide con ningún paciente esperado (ni con B ni con A)', () => {
    assert.equal(I.sesionCoincideConEsperado(pacientes, PIDX, B.id), false);
    assert.equal(I.sesionCoincideConEsperado(pacientes, PIDX, 'docA'), false);
    assert.equal(I.sesionCoincideConEsperado(pacientes, PIDD, 'docC'), false);
  });
  it('sesionCoincideConEsperado: pid y legado se comparan con el id del paciente resuelto; resto, igualdad exacta como antes', () => {
    assert.equal(I.sesionCoincideConEsperado(pacientes, PIDOK, 'docOK'), true);
    assert.equal(I.sesionCoincideConEsperado(pacientes, PIDOK, 'docA'), false);
    assert.equal(I.sesionCoincideConEsperado(pacientes, 'docA', 'docA'), true);
    assert.equal(I.sesionCoincideConEsperado(pacientes, 'otro', 'otro'), true);
    assert.equal(I.sesionCoincideConEsperado(pacientes, 'otro', 'distinto'), false);
    assert.equal(I.sesionCoincideConEsperado(pacientes, undefined, 'docA'), false);
  });
});

describe('cableado: los consumidores usan estas funciones (análisis de fuente; no hay harness de componentes)', () => {
  it('PatientProfilePage filtra con sesionesDePaciente (no con === sobre patientId)', () => {
    const f = leer('pages', 'PatientProfilePage.tsx');
    assert.match(f, /sesionesDePaciente\(/);
    assert.doesNotMatch(f, /s\.patientId === patient\.id/);
  });
  it('ResultsPage resuelve la atribución con pacienteDeSesion / sesionCoincideConEsperado', () => {
    const f = leer('pages', 'ResultsPage.tsx');
    assert.match(f, /pacienteDeSesion\(/);
    assert.match(f, /sesionCoincideConEsperado\(/);
    assert.match(f, /TEXTO_SESION_AMBIGUA/);
  });
  it('App.tsx: historial y dashboard muestran el aviso/etiqueta y NewSession no usa === sobre patientId', () => {
    const f = leer('App.tsx');
    assert.match(f, /contarSesionesAmbiguas\(/);
    assert.match(f, /TEXTO_SESION_AMBIGUA/);
    assert.match(f, /sesionesDePaciente\(sessions, selectedPatient\.id\)/);
  });
});
