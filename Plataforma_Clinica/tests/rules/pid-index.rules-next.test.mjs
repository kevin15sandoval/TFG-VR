// Fase 5 - Índice pacientesPorPid/{pid} y publicación solo para pacientes ACTIVOS, contra firestore.rules.next (NO desplegada).
//   pacientesPorPid/{pid} = { pacienteId, creadoEn }  (sin 'status': las reglas leen el paciente real)
// Solo emulador local (demo-tfg-vr), datos sintéticos. El índice es GLOBAL (D1 pendiente): no usar datos reales.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp,
} from 'firebase/firestore';

const here = dirname(fileURLToPath(import.meta.url));
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
let env;
const ok = assertSucceeds;
const ko = assertFails;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-tfg-vr',
    firestore: { rules: readFileSync(join(here, '..', '..', 'firestore.rules.next'), 'utf8'), host, port: Number(port) },
  });
});
after(async () => { await env?.cleanup(); });

const gafa = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const clin = (uid, { verified = true } = {}) => env.authenticatedContext(uid, { email: `${uid}@example.invalid`, email_verified: verified, firebase: { sign_in_provider: 'password' } }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const seed = (fn) => env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore()); });
const MIN = 60_000;
const ts = (offsetMs) => Timestamp.fromMillis(Date.now() + offsetMs);

const SA = 'sidAAAAAAAAAAAAAAAAAAA', SB = 'sidBBBBBBBBBBBBBBBBBBB';
const pidDe = (n) => `pid${String(n).padStart(19, 'x')}`; // 22 caracteres válidos
const aliasDe = (n) => `P-${String(n).padStart(3, '0')}`;
const pRef = (db, id) => doc(db, `pacientes/${id}`);
const iRef = (db, pid) => doc(db, `pacientesPorPid/${pid}`);
const cRef = (db) => doc(db, 'config/aliasPacientes');
const regRef = (db, dev, sid) => doc(db, `dispositivos/${dev}/sesiones_registro/${sid}`);
const curRef = (db, dev) => doc(db, `dispositivos/${dev}/sesion_activa/current`);

const paciente = (over = {}) => ({
  name: 'Paciente Sintetico', initials: 'PS', age: 67, affectedSide: 'Izquierdo', lastSession: '22 jun 2026',
  progress: 10, diagnosis: 'ictus-sintetico', sessions: 3, status: 'activo', colorIdx: 1, notes: '', ...over,
});
const identidad = (n, over = {}) => ({ alias: aliasDe(n), aliasNum: n, pid: pidDe(n), ...over });
/** Paciente con identidad + índice, sembrado sin reglas (estado coherente del sistema). */
const seedPacConIndice = (id, n, over = {}) => seed(async (db) => {
  await setDoc(pRef(db, id), paciente(identidad(n, over)));
  await setDoc(iRef(db, pidDe(n)), { pacienteId: id, creadoEn: Timestamp.now() });
});

/** Asignación completa en un batch: paciente + contador + índice (equivale a la transacción de patientIdentity.ts). */
function asigna(db, id, n, { p = {}, c = {}, i = {}, indice = true } = {}) {
  const b = writeBatch(db);
  b.update(pRef(db, id), { ...identidad(n), updatedAt: serverTimestamp(), ...p });
  b.set(cRef(db), { ultimo: n, ultimoPacienteId: id, actualizadoEn: serverTimestamp(), ...c });
  const pid = 'pid' in p ? p.pid : pidDe(n);
  if (indice) b.set(iRef(db, pid), { pacienteId: id, creadoEn: serverTimestamp(), ...i });
  return b.commit();
}

/** Publicación atómica registro + buzón. `pid`/`alias` = lo que la web mete en el registro. */
function publica(db, dev, sid, { pid = pidDe(1), alias = aliasDe(1), prev, uid = 'clin-1' } = {}) {
  const v = ts(20 * MIN);
  const b = writeBatch(db);
  if (prev) b.update(regRef(db, dev, prev), { status: 'vencida', finalizadaEn: serverTimestamp(), motivo: 'vencida' });
  b.set(regRef(db, dev, sid), {
    sessionId: sid, patientId: pid, patientAlias: alias, gameId: 'gems', duration: 600, difficulty: 'Fácil', therapySide: 'Izquierdo',
    sessionType: 'Rehabilitación', deviceUid: dev, ownerUid: uid, publicadaEn: serverTimestamp(), venceEn: v, status: 'pending',
  });
  b.set(curRef(db, dev), { sessionId: sid, publicadaEn: serverTimestamp(), venceEn: v });
  return b.commit();
}
async function leerDoc(path) {
  let out; await seed(async (db) => { const s = await getDoc(doc(db, path)); out = s.exists() ? s.data() : null; }); return out;
}

beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    for (const [u, r] of [['clin-1', 'fisioterapeuta'], ['clin-2', 'fisioterapeuta'], ['admin-1', 'admin'], ['clin-nv', 'fisioterapeuta'], ['gafa-1', 'admin']]) {
      await setDoc(doc(db, `usuarios/${u}`), { rol: r });
    }
    await setDoc(doc(db, 'dispositivos/gafa-1'), { estado: 'vinculado', ownerUid: 'clin-1', codigoActual: 'AAAAAAAA', creadoEn: Timestamp.now() });
    for (const id of ['pac-1', 'pac-2']) await setDoc(pRef(db, id), paciente());
  });
});

// ======================================================================== creación del índice
describe('índice pacientesPorPid: creación atómica con la asignación', () => {
  it('asignación + contador + índice en un commit: válido, y el índice apunta al paciente', async () => {
    await ok(asigna(clin('clin-1'), 'pac-1', 1));
    assert.deepEqual(await leerDoc(`pacientesPorPid/${pidDe(1)}`) && Object.keys(await leerDoc(`pacientesPorPid/${pidDe(1)}`)).sort(), ['creadoEn', 'pacienteId']);
    assert.equal((await leerDoc(`pacientesPorPid/${pidDe(1)}`)).pacienteId, 'pac-1');
  });
  it('asignación SIN índice: denegada (el paciente no recibe pid sin su entrada)', async () => {
    await ko(asigna(clin('clin-1'), 'pac-1', 1, { indice: false }));
    assert.equal((await leerDoc('pacientes/pac-1')).pid, undefined);
  });
  it('índice SIN asignación simultánea (el paciente no recibe ese pid): denegado', async () => {
    const db = clin('clin-1');
    await ko(setDoc(iRef(db, pidDe(1)), { pacienteId: 'pac-1', creadoEn: serverTimestamp() }));
  });
  it('índice apuntando a OTRO paciente que el que recibe el pid: asignación denegada (suplantación)', async () => {
    await ko(asigna(clin('clin-1'), 'pac-1', 1, { i: { pacienteId: 'pac-2' } }));
    assert.equal(await leerDoc(`pacientesPorPid/${pidDe(1)}`), null);
  });
  it('índice con pid DISTINTO al que recibe el paciente: denegado', async () => {
    const db = clin('clin-1');
    const b = writeBatch(db);
    b.update(pRef(db, 'pac-1'), { ...identidad(1), updatedAt: serverTimestamp() });
    b.set(cRef(db), { ultimo: 1, ultimoPacienteId: 'pac-1', actualizadoEn: serverTimestamp() });
    b.set(iRef(db, pidDe(9)), { pacienteId: 'pac-1', creadoEn: serverTimestamp() });
    await ko(b.commit());
  });
  it('forma: clave extra, creadoEn manipulado, pacienteId inválido, pid mal formado: denegado', async () => {
    await ko(asigna(clin('clin-1'), 'pac-1', 1, { i: { status: 'activo' } }));
    await ko(asigna(clin('clin-1'), 'pac-1', 1, { i: { creadoEn: ts(-60 * MIN) } }));
    await ko(asigna(clin('clin-1'), 'pac-1', 1, { i: { pacienteId: 'con/barra' } }));
    await ko(asigna(clin('clin-1'), 'pac-1', 1, { p: { pid: 'corto' } }));
  });
  it('UNICIDAD: un segundo paciente no puede reclamar un pid ya indexado (crear sobre existente = update)', async () => {
    await ok(asigna(clin('clin-1'), 'pac-1', 1));
    await ko(asigna(clin('clin-2'), 'pac-2', 2, { p: { pid: pidDe(1) } })); // mismo pid, otro paciente
    assert.equal((await leerDoc(`pacientesPorPid/${pidDe(1)}`)).pacienteId, 'pac-1');
    assert.equal((await leerDoc('pacientes/pac-2')).pid, undefined);
  });
  it('un paciente que YA tiene pid (anterior al índice) no puede crearse el índice desde cliente: solo backfill (Admin SDK)', async () => {
    await seed((db) => setDoc(pRef(db, 'pac-1'), paciente(identidad(1))));
    await ko(setDoc(iRef(clin('clin-1'), pidDe(1)), { pacienteId: 'pac-1', creadoEn: serverTimestamp() }));
  });
});

describe('índice pacientesPorPid: inmutabilidad y lectura', () => {
  beforeEach(async () => { await seedPacConIndice('pac-1', 1); });
  it('update y delete denegados a todos (incluido admin)', async () => {
    for (const db of [clin('clin-1'), clin('clin-2'), clin('admin-1')]) {
      await ko(updateDoc(iRef(db, pidDe(1)), { pacienteId: 'pac-2' }));
      await ko(deleteDoc(iRef(db, pidDe(1))));
    }
    assert.equal((await leerDoc(`pacientesPorPid/${pidDe(1)}`)).pacienteId, 'pac-1');
  });
  it('get: clínico con rol y correo verificado sí; list: nadie', async () => {
    await ok(getDoc(iRef(clin('clin-1'), pidDe(1))));
    await ko(getDocs(collection(clin('clin-1'), 'pacientesPorPid')));
    await ko(getDocs(collection(clin('admin-1'), 'pacientesPorPid')));
  });
  it('sin acceso: anónimo, Quest (anónima), correo sin verificar, autenticado sin rol', async () => {
    await ko(getDoc(iRef(anon(), pidDe(1))));
    await ko(getDoc(iRef(gafa('gafa-1'), pidDe(1)))); // aunque exista usuarios/gafa-1 plantado
    await ko(getDoc(iRef(clin('clin-nv', { verified: false }), pidDe(1))));
    await ko(getDoc(iRef(clin('sin-rol'), pidDe(1))));
  });
});

// ======================================================================== publicación solo a pacientes activos
describe('publicación: solo pacientes ACTIVOS, resueltos por el índice', () => {
  it('activo: publica', async () => {
    await seedPacConIndice('pac-1', 1);
    await ok(publica(clin('clin-1'), 'gafa-1', SA));
  });
  it('inactivo: denegado; al reactivarse vuelve a poder publicar', async () => {
    await seedPacConIndice('pac-1', 1, { status: 'inactivo' });
    await ko(publica(clin('clin-1'), 'gafa-1', SA));
    await seed((db) => updateDoc(pRef(db, 'pac-1'), { status: 'activo' }));
    await ok(publica(clin('clin-1'), 'gafa-1', SA));
  });
  it('archivado: denegado', async () => {
    await seedPacConIndice('pac-1', 1, { status: 'archivado', archivadoEn: Timestamp.now(), archivadoPor: 'clin-1' });
    await ko(publica(clin('clin-1'), 'gafa-1', SA));
  });
  it('estado ausente o desconocido: denegado (falla cerrado)', async () => {
    await seedPacConIndice('pac-1', 1, { status: 'raro' });
    await ko(publica(clin('clin-1'), 'gafa-1', SA));
    await seed(async (db) => { await setDoc(pRef(db, 'pac-2'), { name: 'Sin estado', ...identidad(2) }); await setDoc(iRef(db, pidDe(2)), { pacienteId: 'pac-2', creadoEn: Timestamp.now() }); });
    await ko(publica(clin('clin-1'), 'gafa-1', SB, { pid: pidDe(2), alias: aliasDe(2) }));
  });
  it('pid SIN entrada en el índice (paciente con pid anterior al índice): denegado hasta el backfill; con backfill, permitido', async () => {
    await seed((db) => setDoc(pRef(db, 'pac-1'), paciente(identidad(1))));
    await ko(publica(clin('clin-1'), 'gafa-1', SA));
    await seed((db) => setDoc(iRef(db, pidDe(1)), { pacienteId: 'pac-1', creadoEn: Timestamp.now() })); // backfill (Admin SDK)
    await ok(publica(clin('clin-1'), 'gafa-1', SA));
  });
  it('pid inexistente / inventado: denegado', async () => {
    await seedPacConIndice('pac-1', 1);
    await ko(publica(clin('clin-1'), 'gafa-1', SA, { pid: pidDe(7), alias: aliasDe(1) }));
  });
  it('alias que no es el del paciente: denegado (no se puede etiquetar con otro alias)', async () => {
    await seedPacConIndice('pac-1', 1);
    await ko(publica(clin('clin-1'), 'gafa-1', SA, { alias: aliasDe(2) }));
  });
  it('índice colgante (apunta a un paciente que no existe): denegado', async () => {
    await seed((db) => setDoc(iRef(db, pidDe(1)), { pacienteId: 'fantasma', creadoEn: Timestamp.now() }));
    await ko(publica(clin('clin-1'), 'gafa-1', SA));
  });
  it('índice que apunta a un paciente con OTRO pid (asociación incorrecta): denegado', async () => {
    await seedPacConIndice('pac-1', 1);
    await seed((db) => setDoc(iRef(db, pidDe(2)), { pacienteId: 'pac-1', creadoEn: Timestamp.now() })); // pac-1 tiene pid 1, no 2
    await ko(publica(clin('clin-1'), 'gafa-1', SA, { pid: pidDe(2), alias: aliasDe(1) }));
  });
  it('pacientes distintos: cada pid se resuelve a SU paciente; uno inactivo no bloquea al otro', async () => {
    await seedPacConIndice('pac-1', 1, { status: 'inactivo' });
    await seedPacConIndice('pac-2', 2);
    await ko(publica(clin('clin-1'), 'gafa-1', SA, { pid: pidDe(1), alias: aliasDe(1) }));
    await ok(publica(clin('clin-1'), 'gafa-1', SB, { pid: pidDe(2), alias: aliasDe(2) }));
  });
  it('un clínico ajeno al dispositivo sigue sin poder publicar aunque el paciente esté activo', async () => {
    await seedPacConIndice('pac-1', 1);
    await ko(publica(clin('clin-2'), 'gafa-1', SA, { uid: 'clin-2' }));
  });
});

// ======================================================================== presupuesto de accesos a documentos
describe('presupuesto de accesos de Firestore (límite 10 por evaluación, 20 por batch)', () => {
  it('publicación en el PEOR caso (reemplaza una pending vencida: 3 escrituras + índice + paciente): válida', async () => {
    await seedPacConIndice('pac-1', 1);
    await seed(async (db) => {
      await setDoc(regRef(db, 'gafa-1', SA), {
        sessionId: SA, patientId: pidDe(1), patientAlias: aliasDe(1), gameId: 'gems', duration: 600, difficulty: 'Fácil', therapySide: 'Izquierdo',
        sessionType: 'Rehabilitación', deviceUid: 'gafa-1', ownerUid: 'clin-1', publicadaEn: ts(-30 * MIN), venceEn: ts(-10 * MIN), status: 'pending',
      });
      await setDoc(curRef(db, 'gafa-1'), { sessionId: SA, publicadaEn: ts(-30 * MIN), venceEn: ts(-10 * MIN) });
    });
    await ok(publica(clin('clin-1'), 'gafa-1', SB, { prev: SA }));
  });
  it('asignación en el peor caso (usuarios + paciente + contador + índice) como transacción real del SDK: válida', async () => {
    const { runTransaction } = await import('firebase/firestore');
    const db = clin('clin-1');
    await ok(runTransaction(db, async (tx) => {
      await tx.get(cRef(db)); await tx.get(pRef(db, 'pac-1')); await tx.get(iRef(db, pidDe(1)));
      tx.set(cRef(db), { ultimo: 1, ultimoPacienteId: 'pac-1', actualizadoEn: serverTimestamp() });
      tx.set(iRef(db, pidDe(1)), { pacienteId: 'pac-1', creadoEn: serverTimestamp() });
      tx.update(pRef(db, 'pac-1'), { ...identidad(1), updatedAt: serverTimestamp() });
    }));
  });
});

// ======================================================================== compatibilidad con pacientes antiguos
describe('compatibilidad con pacientes antiguos', () => {
  it('legado sin identidad y con alias de texto libre: recibe identidad + índice y luego publica', async () => {
    await seed((db) => setDoc(pRef(db, 'pac-1'), paciente({ alias: 'Paciente 1' })));
    await ok(asigna(clin('clin-1'), 'pac-1', 1));
    await ok(publica(clin('clin-1'), 'gafa-1', SA));
  });
  it('la edición normal de un paciente con índice no toca el índice ni la identidad', async () => {
    await seedPacConIndice('pac-1', 1);
    await ok(updateDoc(pRef(clin('clin-1'), 'pac-1'), { notes: 'edición', updatedAt: serverTimestamp() }));
    assert.equal((await leerDoc(`pacientesPorPid/${pidDe(1)}`)).pacienteId, 'pac-1');
  });
  it('las lecturas, listados e historial de pacientes sin índice siguen funcionando (solo se bloquea PUBLICAR)', async () => {
    await seed((db) => setDoc(pRef(db, 'pac-1'), paciente(identidad(1))));
    await ok(getDoc(pRef(clin('clin-1'), 'pac-1')));
    await ok(getDocs(collection(clin('clin-1'), 'pacientes')));
  });
});

// ======================================================================== transiciones de estado (Fase 5, D-1)
describe('transiciones activo <-> inactivo: solo status (+updatedAt); la edición genérica no cambia el estado', () => {
  const upd = (db, id, cambios) => updateDoc(pRef(db, id), { updatedAt: serverTimestamp(), ...cambios });
  beforeEach(async () => { await seedPacConIndice('pac-1', 1); });

  it('activo -> inactivo y de vuelta, tocando solo status y updatedAt: OK', async () => {
    await ok(upd(clin('clin-1'), 'pac-1', { status: 'inactivo' }));
    assert.equal((await leerDoc('pacientes/pac-1')).status, 'inactivo');
    await ok(upd(clin('clin-2'), 'pac-1', { status: 'activo' }));
    assert.equal((await leerDoc('pacientes/pac-1')).status, 'activo');
  });
  it('cambiar el estado JUNTO con otro campo (edición genérica): denegado', async () => {
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'inactivo', notes: 'cuelo otra edición' }));
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'inactivo', name: 'Otro' }));
    assert.equal((await leerDoc('pacientes/pac-1')).status, 'activo');
  });
  it('edición normal sin cambiar el estado (aunque el cliente reenvíe status igual): OK', async () => {
    await ok(upd(clin('clin-1'), 'pac-1', { notes: 'edición' }));
    await ok(upd(clin('clin-1'), 'pac-1', { status: 'activo', notes: 'reenvía el mismo status' }));
  });
  it('estados fuera de contrato o con campos de archivado: denegado', async () => {
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'raro' }));
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'inactivo', archivadoEn: serverTimestamp(), archivadoPor: 'clin-1' }));
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'archivado' })); // archivar solo por su rama exacta (status+archivadoEn+archivadoPor)
  });
  it('un archivado no vuelve a ningún estado', async () => {
    await seedPacConIndice('pac-9', 9, { status: 'archivado', archivadoEn: Timestamp.now(), archivadoPor: 'clin-1' });
    await ko(upd(clin('clin-1'), 'pac-9', { status: 'activo' }));
    await ko(upd(clin('clin-1'), 'pac-9', { status: 'inactivo' }));
  });
  it('sin rol, sin verificar, Quest o anónimo: no cambian el estado', async () => {
    await ko(upd(clin('clin-nv', { verified: false }), 'pac-1', { status: 'inactivo' }));
    await ko(upd(clin('sin-rol'), 'pac-1', { status: 'inactivo' }));
    await ko(upd(gafa('gafa-1'), 'pac-1', { status: 'inactivo' }));
    await ko(upd(anon(), 'pac-1', { status: 'inactivo' }));
  });
  it('la identidad sigue inmutable al cambiar el estado', async () => {
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'inactivo', pid: pidDe(5) }));
    await ko(upd(clin('clin-1'), 'pac-1', { status: 'inactivo', alias: 'P-005' }));
  });
});
