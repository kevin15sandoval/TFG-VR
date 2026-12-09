// PR5c-3c (decisiones del autor) - Archivado con cancelación ATÓMICA de sesiones PENDIENTES propias, contra Auth Emulator +
// Firestore Emulator con firestore.rules.next (NO desplegadas). SDK web REAL; datos SINTÉTICOS; proyecto demo-tfg-vr.
// Admin SDK SOLO para preparar estados sintéticos. ADVERTENCIA: el emulador serializa las operaciones; estas pruebas de
// concurrencia (Promise.all) ejercitan los reintentos del SDK y las reglas, pero NO demuestran contención real en producción.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { randomInt } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInAnonymously } from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, updateDoc, writeBatch, runTransaction, serverTimestamp, Timestamp,
  getDoc, getDocs, collection, query, where, disableNetwork, enableNetwork,
} from 'firebase/firestore';
import { initializeApp as adminInit, deleteApp as adminDelete } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore as adminFirestore, Timestamp as AdminTs } from 'firebase-admin/firestore';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT_ID = 'demo-tfg-vr';
const FS = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const PASSWORD = 'PruebaSintetica-123';
const [FS_HOST, FS_PORT] = FS.split(':');
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MIN = 60_000;

const A = await import(pathToFileURL(join(root, 'app', 'domain', 'patientArchive.ts')).href);
const D = await import(pathToFileURL(join(root, 'app', 'domain', 'devices.ts')).href);
const { generarPid } = await import(pathToFileURL(join(root, 'app', 'domain', 'patientIdentity.ts')).href);

const apps = [];
let adminApp, aAuth, aDb, n = 0, nd = 0;
let FA;

function cliente() {
  const app = initializeApp({ apiKey: 'demo-api-key', authDomain: 'localhost', projectId: PROJECT_ID, appId: 'demo-app-id' }, `ars-${n++}`);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH}`, { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, FS_HOST, Number(FS_PORT));
  return { app, auth, db };
}
async function entrar(email) {
  const c = cliente();
  const cred = await signInWithEmailAndPassword(c.auth, email, PASSWORD);
  c.uid = cred.user.uid;
  c.svc = D.crearServicioDispositivos({ db: c.db, auth: c.auth });
  return c;
}
const regPath = (dev, s) => `dispositivos/${dev}/sesiones_registro/${s}`;
const curPath = (dev) => `dispositivos/${dev}/sesion_activa/current`;
const verReg = async (dev, s) => (await aDb.doc(regPath(dev, s)).get()).data();
const verPac = async (id) => (await aDb.doc(`pacientes/${id}`).get()).data();
const archivar = (c, pacienteId, extra = {}) => A.archivarPaciente({ db: c.db, pacienteId, uid: c.uid, ...extra });
const sesionDe = (pid) => ({
  patientId: pid, patientAlias: 'P-001', gameId: 'gems', duration: 300, difficulty: 'Fácil', therapySide: 'Derecho', sessionType: 'Rehabilitación',
});

const paciente = (pid, over = {}) => ({
  name: 'PACIENTE-SINTETICO', initials: 'PS', age: 60, affectedSide: 'Derecho', lastSession: '', progress: 0,
  diagnosis: 'Dato sintético', sessions: 0, status: 'activo', colorIdx: 1, notes: '', createdAt: AdminTs.now(),
  alias: 'P-001', aliasNum: 1, pid, ...over,
});
async function sembrarPaciente(id, pid, over = {}) {
  await aDb.doc(`pacientes/${id}`).set(paciente(pid, over));
  // Fase 5: índice pacientesPorPid (estado coherente tras la asignación de identidad)
  if (typeof pid === 'string' && /^[A-Za-z0-9_-]{22}$/.test(pid)) await aDb.doc(`pacientesPorPid/${pid}`).set({ pacienteId: id, creadoEn: AdminTs.now() });
}
/** Dispositivo sintético (sin Quest real) propiedad de `owner`. */
async function sembrarDisp(owner, estado = 'vinculado') {
  const id = `dev-sint-${nd++}`;
  await aDb.doc(`dispositivos/${id}`).set({ estado, ownerUid: owner, codigoActual: 'ABCDEFGH', creadoEn: AdminTs.now(), vinculadoEn: AdminTs.now() });
  return id;
}
/** Registro + buzón sintéticos. */
async function sembrarSesion(dev, owner, pid, status = 'pending', over = {}) {
  const sid = generarPid();
  const ahora = Date.now();
  const venceEn = over.venceEn ?? AdminTs.fromMillis(ahora + 20 * MIN);
  await aDb.doc(regPath(dev, sid)).set({
    sessionId: sid, patientId: pid, patientAlias: 'P-001', gameId: 'gems', duration: 300, difficulty: 'Fácil', therapySide: 'Derecho',
    sessionType: 'Rehabilitación', deviceUid: dev, ownerUid: owner, publicadaEn: AdminTs.now(), venceEn, status,
    ...(status !== 'pending' ? { iniciadaEn: AdminTs.fromMillis(ahora - 5 * MIN) } : {}), ...over,
  });
  await aDb.doc(curPath(dev)).set({ sessionId: sid, publicadaEn: AdminTs.now(), venceEn });
  return sid;
}
async function limpiar() {
  await fetch(`http://${FS}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  for (const uid of ['as-a', 'as-b']) await aDb.doc(`usuarios/${uid}`).set({ rol: 'fisioterapeuta' });
}
const confirmaYFallaConUnavailable = async (db, fn, opts) => {
  await runTransaction(db, fn, opts);
  const e = new Error('corte de red tras el commit'); e.code = 'unavailable'; throw e;
};

/** Quest = anónimo real vinculado al fisio `owner` (para probar el inicio / resultado tardío desde la gafa). */
async function questVinculada(owner) {
  const c = cliente();
  const { user } = await signInAnonymously(c.auth);
  const cod = Array.from({ length: 8 }, () => ALFABETO[randomInt(ALFABETO.length)]).join('');
  const b = writeBatch(c.db);
  b.set(doc(c.db, 'dispositivos', user.uid), { estado: 'sin_vincular', codigoActual: cod, creadoEn: serverTimestamp() });
  b.set(doc(c.db, 'vinculos', cod), { deviceUid: user.uid, estado: 'pendiente', usado: false, creadoEn: serverTimestamp(), expira: Timestamp.fromMillis(Date.now() + 9 * MIN) });
  await b.commit();
  await owner.svc.confirmarVinculo(cod, 'Quest sintetica');
  return { ...c, uid: user.uid };
}
const iniciaQuest = (q, sid) => updateDoc(doc(q.db, regPath(q.uid, sid)), { status: 'running', iniciadaEn: serverTimestamp() });
const tardioQuest = (q, sid, pid) => {
  const b = writeBatch(q.db);
  b.set(doc(q.db, `sesiones/${sid}`), {
    patientId: pid, sessionId: sid, deviceUid: q.uid, gameId: 'gems', duration: 120, score: 10, fromVR: true, notes: '', status: 'interrupted',
    durationUnit: 's', patientAlias: 'P-001', accuracy: 80, gemsNormal: 5, gemsGolden: 1, gemsGreen: 0, gemsPurple: 0, gemsRed: 0,
    gemsRedAvoided: 0, totalGems: 6, avgTimePerGem: 2, totalMovements: 6, movementsSummary: [],
    zonesWorked: { Alto: 1, Medio: 2, Lateral: 2, Bajo: 1 }, createdAt: serverTimestamp(),
  });
  b.update(doc(q.db, regPath(q.uid, sid)), { resultadoEn: serverTimestamp(), tardio: true });
  return b.commit();
};

describe('PR5c-3c archivado + cancelación atómica de sesiones pendientes propias', () => {
  before(async () => {
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
    adminApp = adminInit({ projectId: PROJECT_ID }, 'ars-admin');
    aAuth = adminAuth(adminApp);
    aDb = adminFirestore(adminApp);
    for (const [uid, email] of [['as-a', 'asa@example.test'], ['as-b', 'asb@example.test']]) {
      await aAuth.createUser({ uid, email, password: PASSWORD, emailVerified: true });
    }
    await limpiar();
    FA = await entrar('asa@example.test');
  });
  after(async () => {
    for (const a of apps) { try { await deleteApp(a); } catch { /* ya cerrada */ } }
    try { await adminDelete(adminApp); } catch { /* ya cerrada */ }
  });
  beforeEach(limpiar);

  // ---------------------------------------------------------------- casos básicos
  it('pending propia: queda cancelled (cancelada_por_web, cierrePor) y el paciente archivado, en la misma operación', async () => {
    const pid = generarPid(); await sembrarPaciente('p1', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const r = await archivar(FA, 'p1');
    assert.equal(r.yaArchivado, false);
    assert.deepEqual(r.sesionesCanceladas, [`${dev}/${sid}`]);
    const reg = await verReg(dev, sid);
    assert.equal(reg.status, 'cancelled'); assert.equal(reg.motivo, 'cancelada_por_web'); assert.equal(reg.cierrePor, 'as-a');
    assert.ok(reg.finalizadaEn);
    assert.equal((await verPac('p1')).status, 'archivado');
  });
  it('atomicidad: si la escritura del paciente es denegada NO queda la sesión cancelada (todo o nada)', async () => {
    const pid = generarPid();
    const { notes: _n, ...sinNotes } = paciente(pid);               // inválido para las reglas: el update se deniega al commit
    await aDb.doc('pacientes/p2').set(sinNotes);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(archivar(FA, 'p2'), (e) => e instanceof A.ErrorArchivado && e.codigo === 'permiso_denegado');
    assert.equal((await verReg(dev, sid)).status, 'pending', 'la cancelación no se aplicó a medias');
    assert.equal((await verPac('p2')).status, 'activo');
  });
  it('running y cancel_requested: error sesion_en_curso; el paciente sigue activo y NADA cambia', async () => {
    for (const st of ['running', 'cancel_requested']) {
      const pid = generarPid(); const id = `pr-${st}`; await sembrarPaciente(id, pid);
      const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid, st);
      const antes = await verReg(dev, sid);
      await assert.rejects(archivar(FA, id), (e) => e instanceof A.ErrorArchivado && e.codigo === 'sesion_en_curso');
      assert.equal((await verPac(id)).status, 'activo');
      assert.deepEqual(await verReg(dev, sid), antes);
    }
  });
  it('running en un dispositivo y pending en otro: sesion_en_curso y la pending TAMBIÉN queda intacta (no se archiva a medias)', async () => {
    const pid = generarPid(); await sembrarPaciente('p3', pid);
    const d1 = await sembrarDisp('as-a'); const d2 = await sembrarDisp('as-a');
    await sembrarSesion(d1, 'as-a', pid, 'running'); const s2 = await sembrarSesion(d2, 'as-a', pid);
    await assert.rejects(archivar(FA, 'p3'), (e) => e.codigo === 'sesion_en_curso');
    assert.equal((await verReg(d2, s2)).status, 'pending');
    assert.equal((await verPac('p3')).status, 'activo');
  });
  it('sesiones terminales (completed, interrupted, cancelled, vencida): no se tocan; solo se archiva', async () => {
    const pid = generarPid(); await sembrarPaciente('p4', pid);
    const antes = [];
    for (const st of ['completed', 'interrupted', 'cancelled', 'vencida']) {
      const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid, st);
      antes.push([dev, sid, await verReg(dev, sid)]);
    }
    const r = await archivar(FA, 'p4');
    assert.deepEqual(r.sesionesCanceladas, []);
    for (const [dev, sid, a] of antes) assert.deepEqual(await verReg(dev, sid), a);
    assert.equal((await verPac('p4')).status, 'archivado');
  });
  it('sin sesiones, dispositivo sin buzón y paciente sin pid: archiva igual', async () => {
    await sembrarPaciente('p5', generarPid());
    assert.equal((await archivar(FA, 'p5')).yaArchivado, false);
    const { pid: _p, alias: _a, aliasNum: _n, ...legado } = paciente('x');
    await aDb.doc('pacientes/p5b').set(legado);
    await sembrarDisp('as-a');
    assert.equal((await archivar(FA, 'p5b')).yaArchivado, false);
    await sembrarPaciente('p5c', generarPid());
    assert.equal((await archivar(FA, 'p5c')).yaArchivado, false);
  });
  it('paciente INACTIVO con pending: se cancela y se archiva', async () => {
    const pid = generarPid(); await sembrarPaciente('p6', pid, { status: 'inactivo' });
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await archivar(FA, 'p6');
    assert.equal((await verReg(dev, sid)).status, 'cancelled');
    assert.equal((await verPac('p6')).status, 'archivado');
  });
  it('varios dispositivos: solo se cancelan las pending de ESTE paciente; las de otro paciente y las ajenas no se tocan', async () => {
    const pid = generarPid(), otro = generarPid(); await sembrarPaciente('p7', pid);
    const d1 = await sembrarDisp('as-a'), d2 = await sembrarDisp('as-a'), d3 = await sembrarDisp('as-a'), dB = await sembrarDisp('as-b');
    const s1 = await sembrarSesion(d1, 'as-a', pid); const s2 = await sembrarSesion(d2, 'as-a', otro);
    const s3 = await sembrarSesion(d3, 'as-a', pid, 'completed'); const sB = await sembrarSesion(dB, 'as-b', pid);
    const r = await archivar(FA, 'p7');
    assert.deepEqual(r.sesionesCanceladas, [`${d1}/${s1}`]);
    assert.equal((await verReg(d1, s1)).status, 'cancelled');
    assert.equal((await verReg(d2, s2)).status, 'pending', 'otro paciente');
    assert.equal((await verReg(d3, s3)).status, 'completed');
    assert.equal((await verReg(dB, sB)).status, 'pending', 'dispositivo de OTRO clínico: no legible ni tocado (HUECO documentado)');
  });
  it('pending VENCIDA (venceEn pasado): se cancela igualmente (el reloj no decide) y se archiva', async () => {
    const pid = generarPid(); await sembrarPaciente('p8', pid);
    const dev = await sembrarDisp('as-a');
    const sid = await sembrarSesion(dev, 'as-a', pid, 'pending', { venceEn: AdminTs.fromMillis(Date.now() - 10 * MIN) });
    const r = await archivar(FA, 'p8');
    assert.deepEqual(r.sesionesCanceladas, [`${dev}/${sid}`]);
    const reg = await verReg(dev, sid);
    assert.equal(reg.status, 'cancelled'); assert.equal(reg.motivo, 'cancelada_por_web'); assert.equal(reg.cierrePor, 'as-a');
    assert.equal((await verPac('p8')).status, 'archivado');
  });
  it('pending con venceEn pasado/futuro: se cancela siempre, con el reloj del cliente adelantado o atrasado', async () => {
    const real = Date.now.bind(Date);
    const relojes = { adelantado: () => real() + 5 * 3600_000, atrasado: () => real() - 5 * 3600_000 };
    let i = 0;
    for (const [nombre, reloj] of Object.entries(relojes)) {
      for (const dt of [-10 * MIN, 20 * MIN]) {
        const pid = generarPid(); const id = `e-${i++}`; await sembrarPaciente(id, pid);
        const dev = await sembrarDisp('as-a');
        const sid = await sembrarSesion(dev, 'as-a', pid, 'pending', { venceEn: AdminTs.fromMillis(Date.now() + dt) });
        const realDateNow = Date.now; Date.now = reloj;
        try { await archivar(FA, id); } finally { Date.now = realDateNow; }
        assert.equal((await verReg(dev, sid)).status, 'cancelled', `${nombre} dt=${dt}`);
        assert.equal((await verPac(id)).status, 'archivado');
      }
    }
  });

  // ---------------------------------------------------------------- FALLO CERRADO
  const fallo = (code) => { const e = new Error('fallo sintetico'); e.code = code; return e; };
  it('fallo cerrado: la lectura previa del paciente falla -> error, paciente activo y pendientes intactas', async () => {
    const pid = generarPid(); await sembrarPaciente('f1', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    for (const code of ['unavailable', 'permission-denied', 'otro']) {
      await assert.rejects(
        archivar(FA, 'f1', { leerDoc: () => Promise.reject(fallo(code)) }),
        (e) => e instanceof A.ErrorArchivado && e.codigo === { unavailable: 'red', 'permission-denied': 'permiso_denegado', otro: 'desconocido' }[code], code);
      assert.equal((await verPac('f1')).status, 'activo', code);
      assert.equal((await verReg(dev, sid)).status, 'pending', code);
    }
  });
  it('fallo cerrado: listar los dispositivos propios falla -> error, paciente activo y pendientes intactas', async () => {
    const pid = generarPid(); await sembrarPaciente('f2', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(
      archivar(FA, 'f2', { listarDispositivos: () => Promise.reject(fallo('unavailable')) }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'red');
    assert.equal((await verPac('f2')).status, 'activo');
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('conflicto: el pid cambia entre la lectura previa y la transacción -> conflicto y NADA escrito', async () => {
    const pid = generarPid(), pid2 = generarPid(); await sembrarPaciente('f3', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(
      archivar(FA, 'f3', { listarDispositivos: async (db, uid) => { await aDb.doc('pacientes/f3').update({ pid: pid2 }); return [dev]; } }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'conflicto');
    assert.equal((await verPac('f3')).status, 'activo');
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('conflicto: previo SIN pid y en la transacción CON pid -> conflicto y NADA escrito', async () => {
    const { pid: _p, alias: _a, aliasNum: _n, ...legado } = paciente('x');
    await aDb.doc('pacientes/f4').set(legado);
    const pid = generarPid();
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    // La lectura previa real ve el paciente sin pid; justo después aparece el pid (identidad asignada por otra pestaña).
    const leerYAsignar = async (ref) => { const snap = await (await import('firebase/firestore')).getDoc(ref); await aDb.doc('pacientes/f4').update({ pid, alias: 'P-001', aliasNum: 1 }); return snap; };
    await assert.rejects(
      archivar(FA, 'f4', { leerDoc: leerYAsignar }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'conflicto');
    assert.equal((await verPac('f4')).status, 'activo');
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });

  it('fallo cerrado: limite_dispositivos con lista inyectada de 11 -> error tipado y NADA escrito', async () => {
    const pid = generarPid(); await sembrarPaciente('f5', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(
      archivar(FA, 'f5', { listarDispositivos: async () => Array.from({ length: 11 }, (_, i) => `d${i}`) }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'limite_dispositivos');
    assert.equal((await verPac('f5')).status, 'activo');
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('ya archivado en la lectura previa: yaArchivado sin listar dispositivos ni escribir', async () => {
    const pid = generarPid(); await sembrarPaciente('f6', pid, { status: 'archivado' });
    let listado = false;
    const r = await archivar(FA, 'f6', { listarDispositivos: async () => { listado = true; return []; } });
    assert.equal(r.yaArchivado, true);
    assert.equal(listado, false);
  });
  it('current con sessionId invalido o registro de OTRO paciente: se ignoran y se archiva', async () => {
    const pid = generarPid(), otro = generarPid(); await sembrarPaciente('f7', pid);
    const dev = await sembrarDisp('as-a'); const sidAjena = await sembrarSesion(dev, 'as-a', otro);
    const r = await archivar(FA, 'f7', { listarDispositivos: async () => [dev] });
    assert.equal(r.yaArchivado, false);
    assert.deepEqual(r.sesionesCanceladas, []);
    assert.equal((await verPac('f7')).status, 'archivado');
    assert.equal((await verReg(dev, sidAjena)).status, 'pending');
    await aDb.doc(curPath(dev)).set({ sessionId: 'no-valido' });
    await sembrarPaciente('f7b', generarPid());
    // pid distinto del registro y buzón invalido: archiva igual
    const r2 = await archivar(FA, 'f7b', { listarDispositivos: async () => [dev] });
    assert.equal(r2.yaArchivado, false);
  });
  it('estado desconocido con pid: estado_no_archivable y no se cancela nada', async () => {
    const pid = generarPid(); await sembrarPaciente('f8', pid, { status: 'raro' });
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(
      archivar(FA, 'f8', { listarDispositivos: async () => [dev] }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'estado_no_archivable');
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });

  it('QA fase 4 (a): tx.get de sesiones_registro falla dentro de la transaccion -> error y NINGUNA escritura parcial', async () => {
    const pid = generarPid(); await sembrarPaciente('q1', pid);
    const d1 = await sembrarDisp('as-a'); const s1 = await sembrarSesion(d1, 'as-a', pid);
    const d2 = await sembrarDisp('as-a'); const s2 = await sembrarSesion(d2, 'as-a', pid);
    const conGetRoto = (db, fn, opts) => runTransaction(db, (tx) => fn(new Proxy(tx, {
      get: (t, k) => k === 'get'
        ? (ref) => (String(ref.path).includes('sesiones_registro') ? Promise.reject(fallo('unavailable')) : t.get(ref))
        : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
    })), opts);
    await assert.rejects(
      archivar(FA, 'q1', { listarDispositivos: async () => [d1, d2], ejecutarTransaccion: conGetRoto }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'red');
    assert.equal((await verPac('q1')).status, 'activo');
    assert.equal((await verReg(d1, s1)).status, 'pending');
    assert.equal((await verReg(d2, s2)).status, 'pending');
  });
  it('QA fase 4 (b): las reglas deniegan UNA cancelacion (la segunda) -> se revierte TODO: ninguna cancelada y paciente activo', async () => {
    const pid = generarPid(); await sembrarPaciente('q2', pid);
    const d1 = await sembrarDisp('as-a'); const s1 = await sembrarSesion(d1, 'as-a', pid);
    const d2 = await sembrarDisp('as-a'); const s2 = await sembrarSesion(d2, 'as-a', pid);
    let nReg = 0;
    // La 2ª cancelacion lleva un campo extra: las reglas exigen claves exactas -> permission-denied en el commit.
    const conSegundaInvalida = (db, fn, opts) => runTransaction(db, (tx) => fn(new Proxy(tx, {
      get: (t, k) => k === 'update'
        ? (ref, data) => { const esReg = String(ref.path).includes('sesiones_registro'); if (esReg && ++nReg === 2) data = { ...data, extra: 1 }; return t.update(ref, data); }
        : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
    })), opts);
    await assert.rejects(
      archivar(FA, 'q2', { listarDispositivos: async () => [d1, d2], ejecutarTransaccion: conSegundaInvalida }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'permiso_denegado');
    assert.ok(nReg >= 2, 'se intento la segunda cancelacion');
    assert.equal((await verPac('q2')).status, 'activo');
    assert.equal((await verReg(d1, s1)).status, 'pending');
    assert.equal((await verReg(d2, s2)).status, 'pending');
  });
  it('QA fase 4 (c): sin conexion y con cache caliente NO se archiva (lecturas al servidor)', async () => {
    const pid = generarPid(); await sembrarPaciente('q3', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    // Cache caliente: el paciente y la lista de dispositivos propios quedan en la cache del SDK.
    assert.equal((await getDoc(doc(FA.db, 'pacientes', 'q3'))).data().status, 'activo');
    assert.ok((await getDocs(query(collection(FA.db, 'dispositivos'), where('ownerUid', '==', FA.uid)))).size >= 1);
    await disableNetwork(FA.db);
    try {
      await assert.rejects(archivar(FA, 'q3', { tiempoMaxMs: 3000 }), (e) => e instanceof A.ErrorArchivado && e.codigo === 'red');
    } finally { await enableNetwork(FA.db); }
    assert.equal((await verPac('q3')).status, 'activo');
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });

  // ================================================================ Fase 5: desactivarPaciente (activo -> inactivo, atómico)
  const desactivar = (c, pacienteId, extra = {}) => A.desactivarPaciente({ db: c.db, pacienteId, uid: c.uid, ...extra });
  const codigoDe = (cod) => (e) => e instanceof A.ErrorArchivado && e.codigo === cod;

  it('desactivar: cancela la pending propia y deja inactivo, en la misma operación', async () => {
    const pid = generarPid(); await sembrarPaciente('d1', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const r = await desactivar(FA, 'd1');
    assert.equal(r.yaInactivo, false); assert.deepEqual(r.sesionesCanceladas, [`${dev}/${sid}`]);
    const reg = await verReg(dev, sid);
    assert.equal(reg.status, 'cancelled'); assert.equal(reg.motivo, 'cancelada_por_web'); assert.equal(reg.cierrePor, 'as-a');
    assert.equal((await verPac('d1')).status, 'inactivo');
  });
  it('desactivar con running / cancel_requested: sesion_en_curso, NADA cambia y el resultado se conserva', async () => {
    for (const st of ['running', 'cancel_requested']) {
      const pid = generarPid(); const id = `d2-${st}`; await sembrarPaciente(id, pid);
      const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid, st);
      await aDb.doc(`sesiones/${sid}`).set({ patientId: pid, sessionId: sid, score: 5 }); // resultado parcial ya guardado
      await assert.rejects(desactivar(FA, id), codigoDe('sesion_en_curso'), st);
      assert.equal((await verPac(id)).status, 'activo', st);
      assert.equal((await verReg(dev, sid)).status, st, st);
      assert.equal((await aDb.doc(`sesiones/${sid}`).get()).exists, true, `${st}: resultado intacto`);
    }
  });
  it('desactivar: running en un dispositivo y pending en otro -> sesion_en_curso y la pending TAMBIÉN queda intacta', async () => {
    const pid = generarPid(); await sembrarPaciente('d3', pid);
    const d1 = await sembrarDisp('as-a'); const s1 = await sembrarSesion(d1, 'as-a', pid, 'running');
    const d2 = await sembrarDisp('as-a'); const s2 = await sembrarSesion(d2, 'as-a', pid);
    await assert.rejects(desactivar(FA, 'd3'), codigoDe('sesion_en_curso'));
    assert.equal((await verReg(d2, s2)).status, 'pending'); assert.equal((await verReg(d1, s1)).status, 'running');
    assert.equal((await verPac('d3')).status, 'activo');
  });
  it('desactivar: sesiones terminales y pendientes de OTRO paciente no se tocan', async () => {
    const pid = generarPid(), otro = generarPid(); await sembrarPaciente('d4', pid);
    const d1 = await sembrarDisp('as-a'); const s1 = await sembrarSesion(d1, 'as-a', pid, 'completed', { finalizadaEn: AdminTs.now() });
    const d2 = await sembrarDisp('as-a'); const s2 = await sembrarSesion(d2, 'as-a', otro);
    const r = await desactivar(FA, 'd4');
    assert.deepEqual(r.sesionesCanceladas, []);
    assert.equal((await verReg(d1, s1)).status, 'completed'); assert.equal((await verReg(d2, s2)).status, 'pending');
    assert.equal((await verPac('d4')).status, 'inactivo');
  });
  it('desactivar: pending VENCIDA también se cancela (el reloj del cliente no decide)', async () => {
    const pid = generarPid(); await sembrarPaciente('d5', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid, 'pending', { venceEn: AdminTs.fromMillis(Date.now() - 10 * MIN) });
    await desactivar(FA, 'd5');
    assert.equal((await verReg(dev, sid)).status, 'cancelled');
  });
  it('desactivar es idempotente: si ya es inactivo no escribe ni cancela nada', async () => {
    const pid = generarPid(); await sembrarPaciente('d6', pid, { status: 'inactivo' });
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const r = await desactivar(FA, 'd6');
    assert.equal(r.yaInactivo, true); assert.deepEqual(r.sesionesCanceladas, []);
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('desactivar: un archivado o un estado desconocido NO se desactivan (estado_no_desactivable)', async () => {
    for (const st of ['archivado', 'raro']) {
      const pid = generarPid(); const id = `d7-${st}`;
      await sembrarPaciente(id, pid, { status: st, ...(st === 'archivado' ? { archivadoEn: AdminTs.now(), archivadoPor: 'as-a' } : {}) });
      const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
      await assert.rejects(desactivar(FA, id, { listarDispositivos: async () => [dev] }), codigoDe('estado_no_desactivable'), st);
      assert.equal((await verPac(id)).status, st); assert.equal((await verReg(dev, sid)).status, 'pending', st);
    }
  });
  it('desactivar: paciente inexistente / id inválido / uid vacío -> errores tipados sin escribir', async () => {
    await assert.rejects(desactivar(FA, 'no-existe'), codigoDe('paciente_inexistente'));
    await assert.rejects(desactivar(FA, 'a/b'), codigoDe('paciente_inexistente'));
    await assert.rejects(A.desactivarPaciente({ db: FA.db, pacienteId: 'x', uid: '' }), codigoDe('uid_invalido'));
  });
  it('desactivar FALLA CERRADO: lectura previa o listado de dispositivos fallan -> error y NADA cambia', async () => {
    const pid = generarPid(); await sembrarPaciente('d8', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(desactivar(FA, 'd8', { leerDoc: () => Promise.reject(fallo('unavailable')) }), codigoDe('red'));
    await assert.rejects(desactivar(FA, 'd8', { listarDispositivos: () => Promise.reject(fallo('unavailable')) }), codigoDe('red'));
    assert.equal((await verPac('d8')).status, 'activo'); assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('desactivar: el pid cambia durante la operación -> conflicto y NADA escrito', async () => {
    const pid = generarPid(), pid2 = generarPid(); await sembrarPaciente('d9', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await assert.rejects(
      desactivar(FA, 'd9', { listarDispositivos: async () => { await aDb.doc('pacientes/d9').update({ pid: pid2 }); return [dev]; } }), codigoDe('conflicto'));
    assert.equal((await verPac('d9')).status, 'activo'); assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('desactivar es ATÓMICO: si las reglas deniegan la 2ª cancelación se revierte TODO (ninguna cancelada, paciente activo)', async () => {
    const pid = generarPid(); await sembrarPaciente('d10', pid);
    const d1 = await sembrarDisp('as-a'); const s1 = await sembrarSesion(d1, 'as-a', pid);
    const d2 = await sembrarDisp('as-a'); const s2 = await sembrarSesion(d2, 'as-a', pid);
    let nReg = 0;
    const conSegundaInvalida = (db, fn, opts) => runTransaction(db, (tx) => fn(new Proxy(tx, {
      get: (t, k) => k === 'update'
        ? (ref, data) => { if (String(ref.path).includes('sesiones_registro') && ++nReg === 2) data = { ...data, extra: 1 }; return t.update(ref, data); }
        : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
    })), opts);
    await assert.rejects(desactivar(FA, 'd10', { listarDispositivos: async () => [d1, d2], ejecutarTransaccion: conSegundaInvalida }), codigoDe('permiso_denegado'));
    assert.equal((await verPac('d10')).status, 'activo');
    assert.equal((await verReg(d1, s1)).status, 'pending'); assert.equal((await verReg(d2, s2)).status, 'pending');
  });
  it('desactivar: tx.get de un registro falla dentro de la transacción -> sin escrituras parciales', async () => {
    const pid = generarPid(); await sembrarPaciente('d11', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const getRoto = (db, fn, opts) => runTransaction(db, (tx) => fn(new Proxy(tx, {
      get: (t, k) => k === 'get'
        ? (ref) => (String(ref.path).includes('sesiones_registro') ? Promise.reject(fallo('unavailable')) : t.get(ref))
        : (typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
    })), opts);
    await assert.rejects(desactivar(FA, 'd11', { ejecutarTransaccion: getRoto }), codigoDe('red'));
    assert.equal((await verPac('d11')).status, 'activo'); assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('desactivar sin conexión y con caché caliente: NO cambia nada (lecturas al servidor)', async () => {
    const pid = generarPid(); await sembrarPaciente('d12', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await getDoc(doc(FA.db, 'pacientes', 'd12'));
    await getDocs(query(collection(FA.db, 'dispositivos'), where('ownerUid', '==', FA.uid)));
    await disableNetwork(FA.db);
    try { await assert.rejects(desactivar(FA, 'd12', { tiempoMaxMs: 3000 }), codigoDe('red')); } finally { await enableNetwork(FA.db); }
    assert.equal((await verPac('d12')).status, 'activo'); assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('desactivar: corte de red tras el commit -> resultadoDesconocido y el reintento no duplica ni pierde la cancelación', async () => {
    const pid = generarPid(); await sembrarPaciente('d13', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const rechazo = await desactivar(FA, 'd13', { ejecutarTransaccion: confirmaYFallaConUnavailable }).then(() => null, (e) => e);
    assert.equal(rechazo?.codigo, 'red'); assert.equal(rechazo?.resultadoDesconocido, true);
    const reg1 = await verReg(dev, sid); assert.equal(reg1.status, 'cancelled'); assert.equal((await verPac('d13')).status, 'inactivo');
    const r = await desactivar(FA, 'd13');
    assert.equal(r.yaInactivo, true);
    assert.equal((await verReg(dev, sid)).finalizadaEn.toMillis(), reg1.finalizadaEn.toMillis(), 'no se reescribió');
  });
  it('desactivar: un paciente sin pid (legado) se desactiva igual', async () => {
    const { pid: _p, alias: _a, aliasNum: _n, ...legado } = paciente('x');
    await aDb.doc('pacientes/d14').set(legado);
    const r = await desactivar(FA, 'd14');
    assert.equal(r.yaInactivo, false); assert.equal((await verPac('d14')).status, 'inactivo');
  });
  it('desactivar -> NO se publica (servidor) -> reactivar -> se publica; lo cancelado sigue cancelado', async () => {
    const pid = generarPid(); await sembrarPaciente('d15', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await desactivar(FA, 'd15');
    await assert.rejects(FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid)), (e) => e.codigo === 'permiso_denegado' || e.code === 'permission-denied');
    assert.equal((await verReg(dev, sid)).status, 'cancelled');
    await updateDoc(doc(FA.db, 'pacientes', 'd15'), { status: 'activo', updatedAt: serverTimestamp() }); // reactivar (rama (c))
    const pub = await FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid));
    assert.equal((await verReg(dev, pub.sessionId)).status, 'pending');
    assert.equal((await verReg(dev, sid)).status, 'cancelled', 'no se resucita');
  });
  it('desactivar -> archivar: un inactivo sigue siendo archivable', async () => {
    const pid = generarPid(); await sembrarPaciente('d16', pid);
    await desactivar(FA, 'd16');
    const r = await archivar(FA, 'd16');
    assert.equal(r.yaArchivado, false); assert.equal((await verPac('d16')).status, 'archivado');
  });

  // ================================================================ Fase 5 / C: CONCURRENCIA publicar vs archivar / desactivar (determinista)
  // Se intercala una PUBLICACIÓN COMPLETA de otro cliente justo DESPUÉS de las lecturas de la transacción y ANTES de su commit.
  // No se supone qué hará el SDK: se observa (intentos de la transacción) y se exige el INVARIANTE: tras la operación el
  // paciente está en el estado destino y NO queda ninguna sesión pending suya (o se cancela o la publicación se deniega).
  const pendientesDe = async (dev) => (await aDb.collection(`dispositivos/${dev}/sesiones_registro`).get()).docs.filter((d) => d.data().status === 'pending');

  for (const [nombreOp, op, destino] of [['archivar', archivar, 'archivado'], ['desactivar', desactivar, 'inactivo']]) {
    for (const [nombreEscenario, conSesionPrevia] of [['sin sesión previa en el dispositivo (current inexistente)', false], ['con una sesión terminal previa (current existente)', true]]) {
      it(`CARRERA publicar durante ${nombreOp}, ${nombreEscenario}: estado final coherente, sin pending huérfana`, async (t) => {
        const pid = generarPid(); const id = `cc-${nombreOp}-${conSesionPrevia ? 'p' : 'n'}`; await sembrarPaciente(id, pid);
        const dev = await sembrarDisp('as-a');
        if (conSesionPrevia) await sembrarSesion(dev, 'as-a', pid, 'completed', { finalizadaEn: AdminTs.now() });
        let intentos = 0, publicado = null, errorPublicacion = null;
        const intercala = (db, fn, opts) => runTransaction(db, async (tx) => {
          intentos++;
          const r = await fn(tx);               // todas las lecturas (y las escrituras en cola) ya hechas
          if (publicado === null && errorPublicacion === null) {
            // OTRO cliente publica ahora mismo (el paciente sigue 'activo' en el servidor: las reglas lo permiten)
            try { publicado = await FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid)); } catch (e) { errorPublicacion = e; }
          }
          return r;
        }, opts);
        let resultado, errorOp = null;
        try { resultado = await op(FA, id, { listarDispositivos: async () => [dev], ejecutarTransaccion: intercala }); } catch (e) { errorOp = e; }
        const pac = await verPac(id); const pend = await pendientesDe(dev);
        t.diagnostic(`intentos de la transacción=${intentos}; publicación=${publicado ? 'confirmada' : `denegada (${errorPublicacion?.codigo ?? errorPublicacion?.code})`}; operación=${errorOp ? `error ${errorOp.codigo}` : 'ok'}; pending finales=${pend.length}`);
        assert.ok(publicado !== null || errorPublicacion !== null, 'la publicación intercalada se intentó');
        if (errorOp === null) {
          // La operación terminó: el paciente DEBE estar en el estado destino y no puede quedar ninguna pending viva.
          assert.equal(pac.status, destino);
          assert.equal(pend.length, 0, `HUECO: quedó una pending de un paciente ${destino}`);
        } else {
          // Si la operación falló, no puede haber cambiado nada del paciente.
          assert.equal(pac.status, 'activo'); assert.ok(errorOp instanceof A.ErrorArchivado, `error tipado, llegó ${errorOp?.message}`);
        }
      });
    }
  }

  it('CARRERA desactivar vs inicio de la Quest (pending -> running, Promise.all): gana uno solo y el resultado es coherente', async () => {
    for (let k = 0; k < 3; k++) {
      const pid = generarPid(); const id = `cd-${k}`; await sembrarPaciente(id, pid);
      const q = await questVinculada(FA);
      const { sessionId } = await FA.svc.publicarSesionEnDispositivo(q.uid, sesionDe(pid));
      const [rd, ri] = await Promise.allSettled([desactivar(FA, id), iniciaQuest(q, sessionId)]);
      const reg = await verReg(q.uid, sessionId); const pac = await verPac(id);
      if (reg.status === 'running') {
        assert.equal(ri.status, 'fulfilled'); assert.equal(rd.status, 'rejected');
        assert.equal(rd.reason.codigo, 'sesion_en_curso'); assert.equal(pac.status, 'activo');
      } else {
        assert.equal(reg.status, 'cancelled'); assert.equal(rd.status, 'fulfilled'); assert.equal(ri.status, 'rejected');
        assert.equal(pac.status, 'inactivo');
      }
    }
  });
  it('CARRERA desactivar y publicar a la vez (Promise.all): nunca queda pending de un inactivo', async () => {
    for (let k = 0; k < 4; k++) {
      const pid = generarPid(); const id = `cp-${k}`; await sembrarPaciente(id, pid);
      const dev = await sembrarDisp('as-a');
      const [rd, rp] = await Promise.allSettled([desactivar(FA, id), FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid))]);
      const pac = await verPac(id); const pend = await pendientesDe(dev);
      if (rd.status === 'fulfilled') {
        assert.equal(pac.status, 'inactivo');
        assert.equal(pend.length, 0, `HUECO (iteración ${k}): pending de un inactivo; publicación=${rp.status}`);
      } else { assert.equal(pac.status, 'activo'); }
    }
  });

  it('dispositivo revocado propio con pending: también se cancela (no queda viva)', async () => {
    const pid = generarPid(); await sembrarPaciente('p9', pid);
    const dev = await sembrarDisp('as-a', 'revocado'); const sid = await sembrarSesion(dev, 'as-a', pid);
    await archivar(FA, 'p9');
    assert.equal((await verReg(dev, sid)).status, 'cancelled');
  });

  // ---------------------------------------------------------------- límite
  it('límite: 10 dispositivos con pending propias se cancelan en UNA transacción (las reglas lo aceptan)', async () => {
    assert.equal(A.MAX_DISPOSITIVOS_POR_ARCHIVADO, 10);
    const pid = generarPid(); await sembrarPaciente('l1', pid);
    const pares = [];
    for (let i = 0; i < 10; i++) { const d = await sembrarDisp('as-a'); pares.push([d, await sembrarSesion(d, 'as-a', pid)]); }
    const r = await archivar(FA, 'l1');
    assert.equal(r.sesionesCanceladas.length, 10);
    for (const [d, s] of pares) assert.equal((await verReg(d, s)).status, 'cancelled');
    assert.equal((await verPac('l1')).status, 'archivado');
  });
  it('límite superado (11 dispositivos): error tipado limite_dispositivos; no se archiva ni se cancela NADA', async () => {
    const pid = generarPid(); await sembrarPaciente('l2', pid);
    const pares = [];
    for (let i = 0; i < 11; i++) { const d = await sembrarDisp('as-a'); pares.push([d, await sembrarSesion(d, 'as-a', pid)]); }
    await assert.rejects(archivar(FA, 'l2'), (e) => e instanceof A.ErrorArchivado && e.codigo === 'limite_dispositivos');
    for (const [d, s] of pares) assert.equal((await verReg(d, s)).status, 'pending');
    assert.equal((await verPac('l2')).status, 'activo');
  });

  // ---------------------------------------------------------------- idempotencia / resultado desconocido
  it('ya archivado: no escribe ni cancela nada (una pending aparecida después NO se toca: hueco documentado)', async () => {
    const pid = generarPid(); await sembrarPaciente('i1', pid);
    await archivar(FA, 'i1');
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const r = await archivar(FA, 'i1');
    assert.equal(r.yaArchivado, true);
    assert.equal((await verReg(dev, sid)).status, 'pending');
  });
  it('corte de red tras el commit: resultadoDesconocido; el reintento NO duplica ni pierde la cancelación', async () => {
    const pid = generarPid(); await sembrarPaciente('i2', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const rechazo = await archivar(FA, 'i2', { ejecutarTransaccion: confirmaYFallaConUnavailable }).then(() => null, (e) => e);
    assert.equal(rechazo?.codigo, 'red'); assert.equal(rechazo?.resultadoDesconocido, true);
    const reg1 = await verReg(dev, sid);
    assert.equal(reg1.status, 'cancelled'); assert.equal((await verPac('i2')).status, 'archivado');
    const r = await archivar(FA, 'i2');
    assert.equal(r.yaArchivado, true);
    const reg2 = await verReg(dev, sid);
    assert.equal(reg2.finalizadaEn.toMillis(), reg1.finalizadaEn.toMillis(), 'no se reescribió');
  });

  // ---------------------------------------------------------------- concurrencia (el emulador serializa: ver cabecera)
  it('doble archivado simultáneo con pending: ambos OK, exactamente una cancelación y un archivado', async () => {
    const pid = generarPid(); await sembrarPaciente('c1', pid);
    const dev = await sembrarDisp('as-a'); const sid = await sembrarSesion(dev, 'as-a', pid);
    const rs = await Promise.all([archivar(FA, 'c1'), archivar(FA, 'c1')]);
    assert.deepEqual(rs.map((r) => r.yaArchivado).sort(), [false, true]);
    assert.equal(rs.flatMap((r) => r.sesionesCanceladas).length, 1);
    assert.equal((await verReg(dev, sid)).status, 'cancelled');
  });
  it('archivar y publicar a la vez (Promise.all): estado final coherente; nunca running ni error inesperado', async () => {
    for (let k = 0; k < 3; k++) {
      const pid = generarPid(); const id = `c2-${k}`; await sembrarPaciente(id, pid);
      const dev = await sembrarDisp('as-a');
      const [ra, rp] = await Promise.allSettled([archivar(FA, id), FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid))]);
      assert.equal(ra.status, 'fulfilled', `archivado: ${ra.reason?.codigo}`);
      assert.equal(rp.status, 'fulfilled');
      const cur = (await aDb.doc(curPath(dev)).get()).data();
      const st = (await verReg(dev, cur.sessionId)).status;
      // O la publicación entró antes (cancelada por el archivado) o después (queda pending: HUECO sin bloqueo de servidor).
      assert.ok(['cancelled', 'pending'].includes(st), st);
      assert.equal((await verPac(id)).status, 'archivado');
    }
  });
  it('orden determinista 1: publicar -> archivar = la pending queda cancelled', async () => {
    const pid = generarPid(); await sembrarPaciente('c3', pid); const dev = await sembrarDisp('as-a');
    const { sessionId } = await FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid));
    await archivar(FA, 'c3');
    assert.equal((await verReg(dev, sessionId)).status, 'cancelled');
  });
  it('orden determinista 2 (Fase 5): archivar -> publicar con el servicio de dispositivos SE BLOQUEA en servidor (índice pid)', async () => {
    const pid = generarPid(); await sembrarPaciente('c4', pid); const dev = await sembrarDisp('as-a');
    await archivar(FA, 'c4');
    await assert.rejects(FA.svc.publicarSesionEnDispositivo(dev, sesionDe(pid)), (e) => e.codigo === 'permiso_denegado' || e.code === 'permission-denied');
    assert.equal((await aDb.doc(curPath(dev)).get()).exists, false, 'no queda buzón');
    assert.equal((await aDb.collection(`dispositivos/${dev}/sesiones_registro`).get()).size, 0, 'no queda registro huérfano');
  });
  it('archivar vs inicio de la Quest (pending -> running, Promise.all): o gana el inicio (sesion_en_curso) o gana el archivado (cancelled)', async () => {
    for (let k = 0; k < 3; k++) {
      const pid = generarPid(); const id = `c5-${k}`; await sembrarPaciente(id, pid);
      const q = await questVinculada(FA);
      const { sessionId } = await FA.svc.publicarSesionEnDispositivo(q.uid, sesionDe(pid));
      const [ra, ri] = await Promise.allSettled([archivar(FA, id), iniciaQuest(q, sessionId)]);
      const reg = await verReg(q.uid, sessionId); const pac = await verPac(id);
      if (reg.status === 'running') {
        assert.equal(ri.status, 'fulfilled'); assert.equal(ra.status, 'rejected');
        assert.equal(ra.reason.codigo, 'sesion_en_curso'); assert.equal(pac.status, 'activo');
      } else {
        assert.equal(reg.status, 'cancelled'); assert.equal(ra.status, 'fulfilled'); assert.equal(ri.status, 'rejected');
        assert.equal(pac.status, 'archivado');
      }
    }
  });
  it('archivar vs resultado TARDÍO de la Quest: el resultado se conserva íntegro y el paciente se archiva', async () => {
    const pid = generarPid(); await sembrarPaciente('c6', pid);
    const q = await questVinculada(FA);
    const sid = generarPid();
    await aDb.doc(regPath(q.uid, sid)).set({
      sessionId: sid, patientId: pid, patientAlias: 'P-001', gameId: 'gems', duration: 300, difficulty: 'Fácil', therapySide: 'Derecho',
      sessionType: 'Rehabilitación', deviceUid: q.uid, ownerUid: 'as-a', publicadaEn: AdminTs.now(), venceEn: AdminTs.fromMillis(Date.now() + MIN),
      status: 'interrupted', motivo: 'sin_respuesta', iniciadaEn: AdminTs.fromMillis(Date.now() - 3_600_000), finalizadaEn: AdminTs.now(),
      cierrePor: 'as-a', forzadoPor: 'as-a', forzadoEn: AdminTs.now(), forzadoMotivo: 'Sin respuesta de la gafa',
    });
    await aDb.doc(curPath(q.uid)).set({ sessionId: sid, publicadaEn: AdminTs.now(), venceEn: AdminTs.fromMillis(Date.now() + MIN) });
    const [ra, rt] = await Promise.allSettled([archivar(FA, 'c6'), tardioQuest(q, sid, pid)]);
    assert.equal(ra.status, 'fulfilled'); assert.equal(rt.status, 'fulfilled', `resultado tardío: ${rt.reason?.code}`);
    assert.equal((await aDb.doc(`sesiones/${sid}`).get()).exists, true, 'el resultado no se pierde');
    assert.equal((await verReg(q.uid, sid)).tardio, true);
    assert.equal((await verPac('c6')).status, 'archivado');
  });
});
