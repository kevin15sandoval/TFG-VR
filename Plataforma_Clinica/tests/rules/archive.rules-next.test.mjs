// PR5c-3c - Archivado lógico de pacientes en firestore.rules.next (NO desplegadas). Solo emulador local (demo-tfg-vr),
// datos SINTÉTICOS. Se ejecuta con `npm run test:rules`.
// Modelo: pacientes/{id}.status = 'archivado' + archivadoEn (== request.time) + archivadoPor (== auth.uid).
// Sin borrado, sin desarchivado, sin ediciones de un archivado, sin asignación de identidad a un archivado.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, writeBatch, query, where,
  serverTimestamp, Timestamp, deleteField,
} from 'firebase/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const RULES_PATH = join(here, '..', '..', 'firestore.rules.next');
const FS_HOSTPORT = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';

let env;
const ok = assertSucceeds;
const ko = assertFails;

before(async () => {
  const [host, port] = FS_HOSTPORT.split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-tfg-vr',
    firestore: { rules: readFileSync(RULES_PATH, 'utf8'), host, port: Number(port) },
  });
});
after(async () => { await env?.cleanup(); });

const gafaDb = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const clinDb = (uid, { verified = true, provider = 'password' } = {}) =>
  env.authenticatedContext(uid, { email: `${uid}@example.invalid`, email_verified: verified, firebase: { sign_in_provider: provider } }).firestore();
const noAuthDb = () => env.unauthenticatedContext().firestore();
const c1 = () => clinDb('clin-1');
const c2 = () => clinDb('clin-2');
const adm = () => clinDb('admin-1');
const seed = (fn) => env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore()); });

const paciente = (over = {}) => ({
  name: 'Paciente Sintetico', initials: 'PS', age: 67, affectedSide: 'Izquierdo', lastSession: '22 jun 2026',
  progress: 10, diagnosis: 'ictus-sintetico', sessions: 3, status: 'activo', colorIdx: 1, notes: '', ...over,
});
const PID = 'pidxxxxxxxxxxxxxxxxx01';                                   // 22 caracteres válidos
const identidad = { alias: 'P-001', aliasNum: 1, pid: PID };
const archivado = (uid = 'clin-1', over = {}) =>
  paciente({ status: 'archivado', archivadoEn: Timestamp.now(), archivadoPor: uid, ...over });
const sesionHistorica = (over = {}) => ({ patientId: 'pac-act', gameId: 'gems', score: 10, ...over });
const pRef = (db, id) => doc(db, `pacientes/${id}`);
const archiva = (db, id, over = {}) => updateDoc(pRef(db, id), {
  status: 'archivado', archivadoEn: serverTimestamp(), archivadoPor: 'clin-1', ...over,
});

async function seed_get(path) {
  let out;
  await seed(async (db) => { const s = await getDoc(doc(db, path)); out = s.exists() ? s.data() : null; });
  return out;
}

beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    for (const [uid, rol] of [['clin-1', 'fisioterapeuta'], ['clin-2', 'fisioterapeuta'], ['admin-1', 'admin'],
                              ['clin-sinverif', 'fisioterapeuta'], ['gafa-a', 'admin']]) {
      await setDoc(doc(db, `usuarios/${uid}`), { rol, creadoEn: Timestamp.now() });
    }
    await setDoc(pRef(db, 'pac-act'), paciente(identidad));              // activo con identidad
    await setDoc(pRef(db, 'pac-act-sin'), paciente());                   // activo SIN identidad
    await setDoc(pRef(db, 'pac-inact'), paciente({ status: 'inactivo' }));
    await setDoc(pRef(db, 'pac-arch'), archivado('clin-1', identidad));  // ya archivado, con identidad
    await setDoc(pRef(db, 'pac-arch-sin'), archivado('clin-1'));         // ya archivado, SIN identidad
    await setDoc(doc(db, 'sesiones/s-hist-1'), sesionHistorica());
    await setDoc(doc(db, 'sesiones/s-hist-2'), sesionHistorica({ patientId: PID }));
  });
});

describe('archivar: transición válida', () => {
  it('un clínico archiva a un paciente activo (status + archivadoEn == request.time + archivadoPor == uid)', async () => {
    await ok(archiva(c1(), 'pac-act'));
    const s = await seed_get('pacientes/pac-act');
    assert.equal(s.status, 'archivado');
    assert.equal(s.archivadoPor, 'clin-1');
    assert.equal(typeof s.archivadoEn?.toMillis, 'function');
    assert.equal(s.name, 'Paciente Sintetico');                          // resto de campos intactos
    assert.equal(s.pid, PID);
  });
  it('un admin archiva con SU uid', async () => {
    await ok(archiva(adm(), 'pac-act-sin', { archivadoPor: 'admin-1' }));
  });
  it('también un paciente legado sin identidad (sin pid ni alias)', async () => {
    await ok(archiva(c1(), 'pac-act-sin'));
  });
});

describe('archivar: transiciones inválidas', () => {
  it('archivadoEn debe ser la hora del servidor (no una fecha del cliente, ni futura, ni pasada)', async () => {
    await ko(archiva(c1(), 'pac-act', { archivadoEn: Timestamp.now() }));
    await ko(archiva(c1(), 'pac-act', { archivadoEn: Timestamp.fromMillis(Date.now() + 3_600_000) }));
    await ko(archiva(c1(), 'pac-act', { archivadoEn: Timestamp.fromMillis(0) }));
    await ko(archiva(c1(), 'pac-act', { archivadoEn: 'ayer' }));
  });
  it('archivadoPor debe ser el uid de quien escribe (no otro clínico, no vacío, no número)', async () => {
    await ko(archiva(c1(), 'pac-act', { archivadoPor: 'clin-2' }));
    await ko(archiva(c1(), 'pac-act', { archivadoPor: '' }));
    await ko(archiva(c1(), 'pac-act', { archivadoPor: 7 }));
    await ko(archiva(c2(), 'pac-act', { archivadoPor: 'clin-1' }));      // suplantación
  });
  it('faltan campos de archivado: solo status, status+archivadoEn, status+archivadoPor, sin status', async () => {
    await ko(updateDoc(pRef(c1(), 'pac-act'), { status: 'archivado' }));
    await ko(updateDoc(pRef(c1(), 'pac-act'), { status: 'archivado', archivadoEn: serverTimestamp() }));
    await ko(updateDoc(pRef(c1(), 'pac-act'), { status: 'archivado', archivadoPor: 'clin-1' }));
    await ko(updateDoc(pRef(c1(), 'pac-act'), { archivadoEn: serverTimestamp(), archivadoPor: 'clin-1' }));
  });
  it('sin alterar ningún otro campo: ni notas, ni nombre, ni updatedAt, ni identidad', async () => {
    await ko(archiva(c1(), 'pac-act', { notes: 'otra' }));
    await ko(archiva(c1(), 'pac-act', { name: 'Otro' }));
    await ko(archiva(c1(), 'pac-act', { sessions: 99 }));
    await ko(archiva(c1(), 'pac-act', { updatedAt: serverTimestamp() }));
    await ko(archiva(c1(), 'pac-act', { alias: 'P-009' }));
    await ko(archiva(c1(), 'pac-act', { pid: 'pidxxxxxxxxxxxxxxxxx99' }));
    await ko(archiva(c1(), 'pac-act', { extra: 1 }));
  });
  it('desde activo O inactivo (decisión del autor): un inactivo se archiva con status + archivadoEn + archivadoPor', async () => {
    await ok(archiva(c1(), 'pac-inact'));
    const s = await seed_get('pacientes/pac-inact');
    assert.equal(s.status, 'archivado');
    assert.equal(s.archivadoPor, 'clin-1');
  });
  it('un inactivo con campos de archivado alterados NO se archiva (fecha cliente, autor ajeno, campos extra, faltantes)', async () => {
    await ko(archiva(c1(), 'pac-inact', { archivadoEn: Timestamp.now() }));
    await ko(archiva(c1(), 'pac-inact', { archivadoPor: 'clin-2' }));
    await ko(archiva(c1(), 'pac-inact', { notes: 'otra' }));
    await ko(archiva(c1(), 'pac-inact', { updatedAt: serverTimestamp() }));
    await ko(updateDoc(pRef(c1(), 'pac-inact'), { status: 'archivado' }));
    await ko(updateDoc(pRef(c1(), 'pac-inact'), { status: 'archivado', archivadoEn: serverTimestamp() }));
    assert.equal((await seed_get('pacientes/pac-inact')).status, 'inactivo');
  });
  it('un estado desconocido (dato corrupto/legado) NO se archiva', async () => {
    // el estado desconocido no es siquiera un paciente válido para las reglas; se siembra con reglas desactivadas
    await seed(async (db) => { await setDoc(pRef(db, 'pac-raro'), { ...paciente(), status: 'pausado' }); });
    await ko(archiva(c1(), 'pac-raro'));
    assert.equal((await seed_get('pacientes/pac-raro')).status, 'pausado');
  });
  it('sin rol clínico: gafa anónima, sin token, clínico sin verificar y usuario sin rol no archivan', async () => {
    await ko(archiva(gafaDb('gafa-a'), 'pac-act', { archivadoPor: 'gafa-a' }));
    await ko(archiva(noAuthDb(), 'pac-act'));
    await ko(archiva(clinDb('clin-sinverif', { verified: false }), 'pac-act', { archivadoPor: 'clin-sinverif' }));
    await ko(archiva(env.authenticatedContext('sin-rol', { email: 'x@example.invalid', email_verified: true }).firestore(),
      'pac-act', { archivadoPor: 'sin-rol' }));
  });
});

describe('un archivado es inmutable y no se borra', () => {
  it('no se puede desarchivar (status -> activo/inactivo), ni borrando los campos de archivado', async () => {
    await ko(updateDoc(pRef(c1(), 'pac-arch'), { status: 'activo' }));
    await ko(updateDoc(pRef(c1(), 'pac-arch'), { status: 'inactivo' }));
    await ko(updateDoc(pRef(c1(), 'pac-arch'), { status: 'activo', archivadoEn: deleteField(), archivadoPor: deleteField() }));
    await ko(updateDoc(pRef(adm(), 'pac-arch'), { status: 'activo', archivadoEn: deleteField(), archivadoPor: deleteField() }));
    await ko(setDoc(pRef(c1(), 'pac-arch'), paciente(identidad)));       // sobrescritura completa (sin campos de archivado)
    assert.equal((await seed_get('pacientes/pac-arch')).status, 'archivado');
  });
  it('no se puede editar un archivado (notas, datos, ni re-archivar para cambiar fecha/autor)', async () => {
    await ko(updateDoc(pRef(c1(), 'pac-arch'), { notes: 'x', updatedAt: serverTimestamp() }));
    await ko(updateDoc(pRef(c1(), 'pac-arch'), { name: 'Otro' }));
    await ko(archiva(c1(), 'pac-arch'));                                 // re-archivar: nueva fecha/autor
    await ko(archiva(c2(), 'pac-arch', { archivadoPor: 'clin-2' }));
  });
  it('NO se borra: ni clínico, ni admin, ni gafa, ni sin token (activo, inactivo ni archivado)', async () => {
    for (const id of ['pac-act', 'pac-act-sin', 'pac-inact', 'pac-arch', 'pac-arch-sin']) {
      for (const d of [c1(), c2(), adm(), gafaDb('gafa-a'), noAuthDb()]) await ko(deleteDoc(pRef(d, id)));
    }
    assert.ok(await seed_get('pacientes/pac-act'));
    assert.ok(await seed_get('pacientes/pac-arch'));
  });
  it('no se puede crear un paciente ya archivado ni con campos de archivado; el alta normal sigue', async () => {
    await ko(setDoc(pRef(c1(), 'nuevo-1'), paciente({ status: 'archivado', archivadoEn: serverTimestamp(), archivadoPor: 'clin-1', createdAt: serverTimestamp() })));
    await ko(setDoc(pRef(c1(), 'nuevo-2'), paciente({ archivadoEn: serverTimestamp(), createdAt: serverTimestamp() })));
    await ko(setDoc(pRef(c1(), 'nuevo-3'), paciente({ archivadoPor: 'clin-1', createdAt: serverTimestamp() })));
    await ok(setDoc(pRef(c1(), 'nuevo-4'), paciente({ createdAt: serverTimestamp() })));
  });
  it('una edición normal de un activo no puede introducir campos de archivado ni status archivado a mano', async () => {
    await ko(updateDoc(pRef(c1(), 'pac-act'), { archivadoEn: serverTimestamp() }));
    await ko(updateDoc(pRef(c1(), 'pac-act'), { archivadoPor: 'clin-1' }));
    await ko(updateDoc(pRef(c1(), 'pac-act'), { status: 'archivado', updatedAt: serverTimestamp() }));
    await ok(updateDoc(pRef(c1(), 'pac-act'), { notes: 'edición normal', updatedAt: serverTimestamp() }));
    await ok(updateDoc(pRef(c1(), 'pac-act'), { status: 'inactivo', updatedAt: serverTimestamp() }));
  });
});

describe('archivado: sin asignación de identidad nueva', () => {
  it('un archivado SIN identidad no recibe pid/alias (batch con contador) aunque lo demás sea válido', async () => {
    const db = c1();
    const b = writeBatch(db);
    b.update(pRef(db, 'pac-arch-sin'), { alias: 'P-001', aliasNum: 1, pid: PID, updatedAt: serverTimestamp() });
    b.set(doc(db, 'config/aliasPacientes'), { ultimo: 1, ultimoPacienteId: 'pac-arch-sin', actualizadoEn: serverTimestamp() });
    b.set(doc(db, `pacientesPorPid/${PID}`), { pacienteId: 'pac-arch-sin', creadoEn: serverTimestamp() });
    await ko(b.commit());
    assert.equal((await seed_get('pacientes/pac-arch-sin')).pid, undefined);
  });
  it('contraste: un ACTIVO sin identidad sí la recibe (la asignación sigue operativa)', async () => {
    const db = c1();
    const b = writeBatch(db);
    b.update(pRef(db, 'pac-act-sin'), { alias: 'P-001', aliasNum: 1, pid: PID, updatedAt: serverTimestamp() });
    b.set(doc(db, 'config/aliasPacientes'), { ultimo: 1, ultimoPacienteId: 'pac-act-sin', actualizadoEn: serverTimestamp() });
    b.set(doc(db, `pacientesPorPid/${PID}`), { pacienteId: 'pac-act-sin', creadoEn: serverTimestamp() });
    await ok(b.commit());
  });
});

describe('historial conservado', () => {
  it('las sesiones de un archivado siguen leyéndose y listándose; el archivado también', async () => {
    await ok(archiva(c1(), 'pac-act'));
    await ok(getDoc(doc(c1(), 'sesiones/s-hist-1')));
    const l = await ok(getDocs(query(collection(c1(), 'sesiones'), where('patientId', '==', 'pac-act'))));
    assert.equal(l.size, 1);
    const p = await ok(getDoc(pRef(c1(), 'pac-act')));
    assert.equal(p.data().status, 'archivado');
    const todos = await ok(getDocs(collection(c1(), 'pacientes')));
    assert.equal(todos.size, 5);                                         // el archivado NO desaparece del listado
  });
  it('las notas clínicas de las sesiones siguen editables; las sesiones NO se borran', async () => {
    await ok(updateDoc(doc(c1(), 'sesiones/s-hist-1'), { notes: 'nota posterior', updatedAt: serverTimestamp() }));
    await ko(deleteDoc(doc(c1(), 'sesiones/s-hist-1')));
    await ko(deleteDoc(doc(adm(), 'sesiones/s-hist-2')));
    await ko(deleteDoc(doc(gafaDb('gafa-a'), 'sesiones/s-hist-1')));
  });
  it('archivar un paciente NO toca sus sesiones (documentos intactos tras la transición)', async () => {
    const antes = await seed_get('sesiones/s-hist-1');
    await ok(archiva(c1(), 'pac-act'));
    assert.deepEqual(await seed_get('sesiones/s-hist-1'), antes);
  });
});
