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

// ======================================================================== mitigación getAfter: publicar en el mismo batch que cambia el estado
describe('publicar en el MISMO batch que desactiva o archiva al paciente: denegado (getAfter)', () => {
  const lote = (db, dev, sid, cambiosPaciente, { pid = pidDe(1), alias = aliasDe(1) } = {}) => {
    const v = ts(20 * MIN);
    const b = writeBatch(db);
    if (cambiosPaciente) b.update(pRef(db, 'pac-1'), cambiosPaciente);
    b.set(regRef(db, dev, sid), {
      sessionId: sid, patientId: pid, patientAlias: alias, gameId: 'gems', duration: 600, difficulty: 'Fácil', therapySide: 'Izquierdo',
      sessionType: 'Rehabilitación', deviceUid: dev, ownerUid: 'clin-1', publicadaEn: serverTimestamp(), venceEn: v, status: 'pending',
    });
    b.set(curRef(db, dev), { sessionId: sid, publicadaEn: serverTimestamp(), venceEn: v });
    return b.commit();
  };
  beforeEach(async () => { await seedPacConIndice('pac-1', 1); });

  it('control: publicación legítima de un paciente activo (batch sin tocar al paciente)', async () => {
    await ok(lote(clin('clin-1'), 'gafa-1', SA, null));
  });
  it('publicar + editar notas del paciente en el mismo batch (sigue activo): OK, sin regresión', async () => {
    await ok(lote(clin('clin-1'), 'gafa-1', SA, { notes: 'edición normal', updatedAt: serverTimestamp() }));
  });
  it('publicar + DESACTIVAR en el mismo batch: denegado y no queda nada escrito', async () => {
    await ko(lote(clin('clin-1'), 'gafa-1', SA, { status: 'inactivo', updatedAt: serverTimestamp() }));
    assert.equal((await leerDoc('pacientes/pac-1')).status, 'activo');
    assert.equal(await leerDoc(`dispositivos/gafa-1/sesiones_registro/${SA}`), null);
    assert.equal(await leerDoc('dispositivos/gafa-1/sesion_activa/current'), null);
  });
  it('publicar + ARCHIVAR en el mismo batch: denegado y no queda nada escrito', async () => {
    await ko(lote(clin('clin-1'), 'gafa-1', SA, { status: 'archivado', archivadoEn: serverTimestamp(), archivadoPor: 'clin-1' }));
    assert.equal((await leerDoc('pacientes/pac-1')).status, 'activo');
    assert.equal(await leerDoc(`dispositivos/gafa-1/sesiones_registro/${SA}`), null);
  });
  it('un inactivo que se REACTIVA y publica en el mismo batch: denegado (conservador: get ve el estado previo); en dos pasos, OK', async () => {
    await seed((db) => updateDoc(pRef(db, 'pac-1'), { status: 'inactivo' }));
    await ko(lote(clin('clin-1'), 'gafa-1', SA, { status: 'activo', updatedAt: serverTimestamp() }));
    await ok(updateDoc(pRef(clin('clin-1'), 'pac-1'), { status: 'activo', updatedAt: serverTimestamp() }));
    await ok(lote(clin('clin-1'), 'gafa-1', SA, null));
  });
  it('identidades incorrectas en el batch siguen denegadas: pid de otro paciente, alias ajeno, pid sin índice', async () => {
    await seedPacConIndice('pac-2', 2);
    await ko(lote(clin('clin-1'), 'gafa-1', SA, null, { pid: pidDe(2), alias: aliasDe(1) }));
    await ko(lote(clin('clin-1'), 'gafa-1', SA, null, { pid: pidDe(1), alias: aliasDe(2) }));
    await ko(lote(clin('clin-1'), 'gafa-1', SA, null, { pid: pidDe(9), alias: aliasDe(1) }));
    await ok(lote(clin('clin-1'), 'gafa-1', SA, null, { pid: pidDe(2), alias: aliasDe(2) }));
  });
  it('tras desactivar en un commit y publicar en otro: sigue denegado (regla de estado previo)', async () => {
    await ok(updateDoc(pRef(clin('clin-1'), 'pac-1'), { status: 'inactivo', updatedAt: serverTimestamp() }));
    await ko(lote(clin('clin-1'), 'gafa-1', SA, null));
  });
});

describe('presupuesto de accesos con getAfter: varias publicaciones en un mismo batch', () => {
  const lotes = (db, n) => {
    const b = writeBatch(db); const v = ts(20 * MIN);
    for (let i = 0; i < n; i++) {
      const dev = `gafa-b${i}`; const sid = `sid${String(i).padStart(19, 'B')}`;
      b.set(regRef(db, dev, sid), {
        sessionId: sid, patientId: pidDe(1), patientAlias: aliasDe(1), gameId: 'gems', duration: 600, difficulty: 'Fácil', therapySide: 'Izquierdo',
        sessionType: 'Rehabilitación', deviceUid: dev, ownerUid: 'clin-1', publicadaEn: serverTimestamp(), venceEn: v, status: 'pending',
      });
      b.set(curRef(db, dev), { sessionId: sid, publicadaEn: serverTimestamp(), venceEn: v });
    }
    return b.commit();
  };
  const sembrarDispositivos = (n) => seed(async (db) => {
    for (let i = 0; i < n; i++) await setDoc(doc(db, `dispositivos/gafa-b${i}`), { estado: 'vinculado', ownerUid: 'clin-1', codigoActual: 'AAAAAAAA', creadoEn: Timestamp.now() });
  });
  beforeEach(async () => { await seedPacConIndice('pac-1', 1); await sembrarDispositivos(15); });

  it('2 publicaciones (2 dispositivos) en un mismo batch con la regla nueva: OK (holgura sobre el uso normal de 1)', async () => {
    await ok(lotes(clin('clin-1'), 2));
  });
  // MEDIDO en el emulador (Fase 5): con la regla antigua (solo get) y con la nueva (get + getAfter) caben 14 publicaciones por batch y
  // la 15ª supera el límite de accesos. getAfter sobre el MISMO documento no consume accesos extra. Uso real: 1 publicación por batch
  // (peor caso 2 escrituras de registro: la nueva + la anterior a 'vencida'). Si estas dos aserciones cambian, el presupuesto ha variado.
  it('MEDIDA: 14 publicaciones en un batch caben y 15 superan el límite de accesos (la regla nueva no lo reduce)', async () => {
    await ok(lotes(clin('clin-1'), 14));
    await env.clearFirestore();
    await seedPacConIndice('pac-1', 1); await sembrarDispositivos(15);
    await seed(async (db) => { await setDoc(doc(db, 'usuarios/clin-1'), { rol: 'fisioterapeuta' }); });
    await ko(lotes(clin('clin-1'), 15));
  });
});
