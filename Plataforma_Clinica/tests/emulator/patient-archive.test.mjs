// PR5c-3c - Archivado lógico y prevención de asignaciones duplicadas, contra Auth Emulator + Firestore Emulator con
// firestore.rules.next (NO desplegadas). SDK web REAL; datos SINTÉTICOS; proyecto demo-tfg-vr.
// Casos: 4 (ambigüedad con datos reales del emulador), 5 (historial de archivados), 6 (resultado desconocido tras
// timeout: consultar antes de reasignar) y 7 (un archivado no recibe sesiones/identidad nuevas ni se borra).
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInAnonymously } from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, collection, runTransaction, updateDoc, deleteDoc,
  serverTimestamp,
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

const I = await import(pathToFileURL(join(root, 'app', 'domain', 'patientIdentity.ts')).href);
// El módulo de archivado se crea en la fase de implementación: si aún no existe, cada prueba falla por separado.
const A = await import(pathToFileURL(join(root, 'app', 'domain', 'patientArchive.ts')).href).catch(() => ({}));

const apps = [];
let adminApp, aAuth, aDb, n = 0;

function cliente() {
  const app = initializeApp({ apiKey: 'demo-api-key', authDomain: 'localhost', projectId: PROJECT_ID, appId: 'demo-app-id' }, `arch-${n++}`);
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
  return c;
}

const paciente = (i, over = {}) => ({
  name: `PACIENTE-SINTETICO-${i}`, initials: 'PS', age: 60, affectedSide: 'Derecho', lastSession: '', progress: 0,
  diagnosis: 'Dato sintético', sessions: 0, status: 'activo', colorIdx: 1, notes: '', createdAt: AdminTs.now(), ...over,
});
const sembrar = async (ids, over = {}) => { for (const id of ids) await aDb.doc(`pacientes/${id}`).set(paciente(id, over)); };
const ver = async (id) => (await aDb.doc(`pacientes/${id}`).get()).data();
const verContador = async () => { const s = await aDb.doc('config/aliasPacientes').get(); return s.exists ? s.data() : null; };
async function limpiar() {
  for (const col of ['pacientes', 'config', 'sesiones']) {
    for (const d of await aDb.collection(col).listDocuments()) await d.delete();
  }
}
const esperarMs = (ms) => new Promise((r) => setTimeout(r, ms));
const archivar = (c, pacienteId, extra = {}) => A.archivarPaciente({ db: c.db, pacienteId, uid: c.uid, ...extra });
const asegurar = (c, pacienteId, extra = {}) => I.asegurarIdentidadPaciente({ db: c.db, pacienteId, esperaBaseMs: 5, ...extra });

/** Transacción que CONFIRMA en el servidor y después falla como si se hubiera cortado la red al volver la respuesta. */
const confirmaYFallaConUnavailable = (contador) => async (db, fn, opts) => {
  const r = await runTransaction(db, fn, opts);
  contador.n++;
  const e = new Error('corte de red tras el commit'); e.code = 'unavailable';
  throw e;
};

describe('PR5c-3c archivado lógico (servicio) y asignaciones duplicadas', () => {
  let FA, FB, SINROL;
  before(async () => {
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
    await fetch(`http://${FS}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
    adminApp = adminInit({ projectId: PROJECT_ID }, 'arch-admin');
    aAuth = adminAuth(adminApp);
    aDb = adminFirestore(adminApp);
    for (const [uid, email, rol] of [['ar-a', 'aa@example.test', 'fisioterapeuta'], ['ar-b', 'ab@example.test', 'fisioterapeuta'],
                                     ['ar-sr', 'asr@example.test', null]]) {
      await aAuth.createUser({ uid, email, password: PASSWORD, emailVerified: true });
      if (rol) await aDb.doc(`usuarios/${uid}`).set({ rol });
    }
    FA = await entrar('aa@example.test'); FB = await entrar('ab@example.test'); SINROL = await entrar('asr@example.test');
  });
  after(async () => {
    for (const a of apps) { try { await deleteApp(a); } catch { /* ya cerrada */ } }
    try { await adminDelete(adminApp); } catch { /* ya cerrada */ }
  });
  beforeEach(limpiar);

  // ------------------------------------------------------------------ archivado
  it('archivarPaciente: status archivado + archivadoEn (servidor) + archivadoPor (uid); nada más cambia', async () => {
    await sembrar(['p1']);
    const antes = await ver('p1');
    const r = await archivar(FA, 'p1');
    assert.equal(r.yaArchivado, false);
    const d = await ver('p1');
    assert.equal(d.status, 'archivado');
    assert.equal(d.archivadoPor, 'ar-a');
    assert.ok(Math.abs(d.archivadoEn.toMillis() - Date.now()) < 60_000);
    const { status: _s, archivadoEn: _e, archivadoPor: _p, ...resto } = d;
    const { status: _s0, ...restoAntes } = antes;
    assert.deepEqual(resto, restoAntes, 'ningún otro campo cambia (ni updatedAt)');
  });
  it('es idempotente: archivar dos veces (otro clínico) no cambia fecha ni autor y devuelve yaArchivado', async () => {
    await sembrar(['p1']);
    await archivar(FA, 'p1');
    const d1 = await ver('p1');
    await esperarMs(15);
    const r2 = await archivar(FB, 'p1');
    assert.equal(r2.yaArchivado, true);
    const d2 = await ver('p1');
    assert.equal(d2.archivadoEn.toMillis(), d1.archivadoEn.toMillis());
    assert.equal(d2.archivadoPor, 'ar-a');
  });
  // INC-02: archivados concurrentes (Promise.all reales contra el emulador)
  it('concurrente, mismo clínico: ambas llamadas terminan bien, una escribe y la otra yaArchivado:true', async () => {
    await sembrar(['pc1']);
    const rs = await Promise.all([archivar(FA, 'pc1'), archivar(FA, 'pc1')]);
    assert.deepEqual(rs.map((r) => r.yaArchivado).sort(), [false, true]);
    const d = await ver('pc1');
    assert.equal(d.status, 'archivado'); assert.equal(d.archivadoPor, 'ar-a');
  });
  it('concurrente, mismo clínico, ráfaga de 5: nunca error; exactamente una escritura', async () => {
    await sembrar(['pc2']);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => archivar(FA, 'pc2')));
    assert.equal(rs.filter((r) => !r.yaArchivado).length, 1);
    assert.equal(rs.filter((r) => r.yaArchivado).length, 4);
  });
  it('concurrente, dos clínicos: ambos OK y el estado final es coherente (status/archivadoPor de uno de ellos)', async () => {
    await sembrar(['pc3']);
    const rs = await Promise.all([archivar(FA, 'pc3'), archivar(FB, 'pc3')]);
    assert.deepEqual(rs.map((r) => r.yaArchivado).sort(), [false, true]);
    const d = await ver('pc3');
    assert.equal(d.status, 'archivado');
    assert.ok(['ar-a', 'ar-b'].includes(d.archivadoPor));
  });
  it('denegación genuina sigue propagándose: sin rol (concurrente) y paciente NO archivado -> permiso_denegado', async () => {
    await sembrar(['pc4']);
    const rs = await Promise.allSettled([archivar(SINROL, 'pc4'), archivar(SINROL, 'pc4')]);
    for (const r of rs) {
      assert.equal(r.status, 'rejected');
      assert.ok(r.reason instanceof A.ErrorArchivado && r.reason.codigo === 'permiso_denegado');
    }
    assert.equal((await ver('pc4')).status, 'activo', 'no se archivó');
  });
  it('uid ajeno sobre paciente activo sigue siendo permiso_denegado; un inactivo SÍ se archiva', async () => {
    await sembrar(['pc5']); await sembrar(['pc6'], { status: 'inactivo' });
    await assert.rejects(A.archivarPaciente({ db: FA.db, pacienteId: 'pc5', uid: 'otro-uid' }),
      (e) => e.codigo === 'permiso_denegado');
    assert.equal((await archivar(FA, 'pc6')).yaArchivado, false);
    assert.equal((await ver('pc6')).status, 'archivado');
    assert.equal((await ver('pc6')).archivadoPor, 'ar-a');
    assert.equal((await ver('pc5')).status, 'activo');
  });
  it('permission-denied simulado: si al releer NO está archivado se propaga; si lo está, yaArchivado:true', async () => {
    await sembrar(['pc7']);
    const deniega = async () => { const e = new Error('denegado'); e.code = 'permission-denied'; throw e; };
    await assert.rejects(archivar(FA, 'pc7', { ejecutarTransaccion: deniega }), (e) => e.codigo === 'permiso_denegado');
    await archivar(FA, 'pc7');
    const r = await archivar(FB, 'pc7', { ejecutarTransaccion: deniega });
    assert.equal(r.yaArchivado, true);
  });
  it('errores tipados: inexistente, id inválido, estado desconocido no archivable, sin permiso, uid ajeno', async () => {
    await sembrar(['act'], {}); await sembrar(['inact'], { status: 'pausado' });
    await assert.rejects(archivar(FA, 'no-existe'), (e) => e instanceof A.ErrorArchivado && e.codigo === 'paciente_inexistente');
    for (const malo of ['', 'a/b']) {
      await assert.rejects(archivar(FA, malo), (e) => e instanceof A.ErrorArchivado && e.codigo === 'paciente_inexistente', malo);
    }
    await assert.rejects(archivar(FA, 'inact'), (e) => e instanceof A.ErrorArchivado && e.codigo === 'estado_no_archivable');
    await assert.rejects(archivar(SINROL, 'act'), (e) => e instanceof A.ErrorArchivado && e.codigo === 'permiso_denegado');
    await assert.rejects(A.archivarPaciente({ db: FA.db, pacienteId: 'act', uid: 'otro-uid' }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'permiso_denegado');
    await assert.rejects(A.archivarPaciente({ db: FA.db, pacienteId: 'act', uid: '' }),
      (e) => e instanceof A.ErrorArchivado && e.codigo === 'uid_invalido');
    assert.equal((await ver('act')).status, 'activo');
    assert.equal((await ver('inact')).status, 'pausado');
  });
  it('7. no se puede borrar ni desarchivar con el SDK real (rules.next)', async () => {
    await sembrar(['p1']);
    await archivar(FA, 'p1');
    await assert.rejects(deleteDoc(doc(FA.db, 'pacientes/p1')), (e) => e.code === 'permission-denied');
    await assert.rejects(updateDoc(doc(FA.db, 'pacientes/p1'), { status: 'activo', updatedAt: serverTimestamp() }), (e) => e.code === 'permission-denied');
    assert.equal((await ver('p1')).status, 'archivado');
    await sembrar(['p2']);
    await assert.rejects(deleteDoc(doc(FA.db, 'pacientes/p2')), (e) => e.code === 'permission-denied', 'tampoco un activo');
  });

  // ------------------------------------------------------------------ 5. historial conservado
  it('5. el archivado conserva sus sesiones (antiguas por id y nuevas por pid) y se sigue resolviendo en el historial', async () => {
    await sembrar(['h1', 'h2']);
    const ident = await asegurar(FA, 'h1');
    await aDb.doc('sesiones/s-antigua').set({ patientId: 'h1', gameId: 'gems', score: 1 });
    await aDb.doc('sesiones/s-nueva').set({ patientId: ident.pid, gameId: 'gems', score: 2 });
    await aDb.doc('sesiones/s-otro').set({ patientId: 'h2', gameId: 'gems', score: 3 });
    const antes = (await aDb.collection('sesiones').get()).docs.map((d) => [d.id, d.data()]);
    await archivar(FA, 'h1');
    const despues = (await aDb.collection('sesiones').get()).docs.map((d) => [d.id, d.data()]);
    assert.deepEqual(despues, antes, 'archivar no toca ninguna sesión');
    // lectura como la web: lista de pacientes (incluye archivados) + sesiones, reescritura por pid
    const pacientes = (await getDocs(collection(FA.db, 'pacientes'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    const sesiones = (await getDocs(collection(FA.db, 'sesiones'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    assert.equal(pacientes.length, 2, 'el archivado sigue en la lista de lectura');
    const out = I.reescribirSesiones(sesiones, pacientes);
    const deH1 = out.filter((s) => s.patientId === 'h1').map((s) => s.id).sort();
    assert.deepEqual(deH1, ['s-antigua', 's-nueva']);
    assert.equal(I.resolverIdentificadorSesion(pacientes, ident.pid).paciente.status, 'archivado');
  });

  // ------------------------------------------------------------------ 7. sin sesiones/identidad nuevas
  it('7. asegurarIdentidadPaciente rechaza a un archivado (sin identidad) con paciente_archivado y no escribe nada', async () => {
    await sembrar(['x1']);
    await archivar(FA, 'x1');
    await assert.rejects(asegurar(FB, 'x1'), (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_archivado');
    assert.equal(await verContador(), null);
    assert.equal((await ver('x1')).pid, undefined);
  });
  it('7. también rechaza a un archivado que YA tenía identidad (no se entrega pid de un archivado)', async () => {
    await sembrar(['x2']);
    await asegurar(FA, 'x2');
    await archivar(FA, 'x2');
    await assert.rejects(asegurar(FB, 'x2'), (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_archivado');
    assert.equal((await verContador()).ultimo, 1);
  });
  it('7. las reglas impiden saltarse el servicio: asignar identidad a un archivado con el SDK web crudo falla', async () => {
    await sembrar(['x3']);
    await archivar(FA, 'x3');
    const db = FB.db;
    await assert.rejects(runTransaction(db, async (tx) => {
      await tx.get(doc(db, 'pacientes/x3'));
      tx.set(doc(db, 'config/aliasPacientes'), { ultimo: 1, ultimoPacienteId: 'x3', actualizadoEn: serverTimestamp() });
      tx.update(doc(db, 'pacientes/x3'), { alias: 'P-001', aliasNum: 1, pid: I.generarPid(), updatedAt: serverTimestamp() });
    }, { maxAttempts: 1 }), (e) => e.code === 'permission-denied');
    assert.equal(await verContador(), null);
  });

  // ------------------------------------------------------------------ 6. resultado desconocido
  it('6. identidad: commit confirmado + corte de red => resultadoDesconocido; al reintentar se CONSULTA y no se reasigna', async () => {
    await sembrar(['t1', 't2']);
    const veces = { n: 0 };
    const rechazo = await asegurar(FA, 't1', { ejecutarTransaccion: confirmaYFallaConUnavailable(veces) }).then(() => null, (e) => e);
    assert.ok(rechazo instanceof I.ErrorIdentidad);
    assert.equal(rechazo.codigo, 'red');
    assert.equal(rechazo.resultadoDesconocido, true, 'el llamante sabe que NO puede suponer que no se escribió');
    assert.equal(veces.n, 1);
    const escrito = await ver('t1');
    assert.equal(escrito.alias, 'P-001', 'el commit sí llegó');
    // Reintento: no debe abrir transacción alguna (espía) y debe devolver la MISMA identidad
    let transacciones = 0;
    const r = await asegurar(FB, 't1', { ejecutarTransaccion: (...a) => { transacciones++; return runTransaction(...a); } });
    assert.equal(transacciones, 0, 'consultó la identidad existente antes de reasignar');
    assert.equal(r.nueva, false);
    assert.deepEqual([r.pid, r.alias, r.aliasNum], [escrito.pid, escrito.alias, escrito.aliasNum]);
    assert.equal((await verContador()).ultimo, 1, 'sin alias duplicado ni hueco');
    // y el siguiente paciente recibe P-002 (el contador no se adelantó por el reintento)
    assert.equal((await asegurar(FA, 't2')).alias, 'P-002');
  });
  it('6. identidad: timeout interno (la transacción acaba confirmándose TARDE) => un reintento inmediato tampoco duplica', async () => {
    await sembrar(['t3']);
    const lenta = async (db, fn, opts) => { await esperarMs(150); return runTransaction(db, fn, opts); };
    const rechazo = await asegurar(FA, 't3', { ejecutarTransaccion: lenta, tiempoMaxMs: 40 }).then(() => null, (e) => e);
    assert.equal(rechazo?.codigo, 'red');
    assert.equal(rechazo?.resultadoDesconocido, true);
    // Reintento inmediato mientras la anterior sigue en vuelo, con la transacción normal: como mucho UNA identidad
    const r = await asegurar(FB, 't3');
    await esperarMs(400);                                                // deja terminar la transacción tardía
    const d = await ver('t3');
    assert.equal(d.alias, 'P-001');
    assert.equal(d.pid, r.pid, 'la identidad final es la devuelta; no hay sobrescritura');
    assert.equal((await verContador()).ultimo, 1);
  });
  it('6. archivado: commit confirmado + corte de red => resultadoDesconocido; reintento devuelve yaArchivado con misma fecha', async () => {
    await sembrar(['t4']);
    const veces = { n: 0 };
    const rechazo = await archivar(FA, 't4', { ejecutarTransaccion: confirmaYFallaConUnavailable(veces) }).then(() => null, (e) => e);
    assert.ok(rechazo instanceof A.ErrorArchivado);
    assert.equal(rechazo.codigo, 'red');
    assert.equal(rechazo.resultadoDesconocido, true);
    const d1 = await ver('t4');
    assert.equal(d1.status, 'archivado');
    const r = await archivar(FA, 't4');
    assert.equal(r.yaArchivado, true);
    assert.equal((await ver('t4')).archivadoEn.toMillis(), d1.archivadoEn.toMillis());
  });

  // ------------------------------------------------------------------ 4. ambigüedad con datos reales
  it('4. dos pacientes con el mismo pid en Firestore: las sesiones de ese pid quedan marcadas ambiguas y NO se asignan', async () => {
    const PID = 'pidxxxxxxxxxxxxxxxxx77';
    await aDb.doc('pacientes/amb-a').set(paciente('amb-a', { pid: PID, alias: 'P-001', aliasNum: 1 }));
    await aDb.doc('pacientes/amb-b').set(paciente('amb-b', { pid: PID, alias: 'P-002', aliasNum: 2, status: 'archivado', archivadoEn: AdminTs.now(), archivadoPor: 'ar-a' }));
    await aDb.doc('pacientes/ok-c').set(paciente('ok-c', { pid: 'pidxxxxxxxxxxxxxxxxx78', alias: 'P-003', aliasNum: 3 }));
    await aDb.doc('sesiones/sa').set({ patientId: PID, gameId: 'gems' });
    await aDb.doc('sesiones/sb').set({ patientId: 'pidxxxxxxxxxxxxxxxxx78', gameId: 'gems' });
    const pacientes = (await getDocs(collection(FA.db, 'pacientes'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    const sesiones = (await getDocs(collection(FA.db, 'sesiones'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    const out = Object.fromEntries(I.reescribirSesiones(sesiones, pacientes).map((s) => [s.id, s]));
    assert.equal(out.sa.identidadAmbigua, true);
    assert.equal(out.sa.patientId, '', 'queda sin asignar: no se reasigna a ninguno de los dos');
    assert.equal(out.sa.patientIdAmbiguo, PID);
    assert.deepEqual(I.sesionesDePaciente(Object.values(out), 'amb-a'), [], 'ni el perfil de A ni el de B la reciben');
    assert.deepEqual(I.sesionesDePaciente(Object.values(out), 'amb-b'), []);
    assert.deepEqual(I.sesionesDePaciente(Object.values(out), 'ok-c').map((s) => s.id), ['sb']);
    assert.equal(I.contarSesionesAmbiguas(Object.values(out)), 1);
    assert.equal(out.sb.patientId, 'ok-c');
    assert.equal(I.resolverIdentificadorSesion(pacientes, PID).tipo, 'ambiguo');
  });
  it('4b. pid_e_id_coinciden con datos reales: la sesión no se atribuye al paciente cuyo id coincide con el pid de otro', async () => {
    const PID = 'pidxxxxxxxxxxxxxxxxx79';
    await aDb.doc('pacientes/amb-d').set(paciente('amb-d', { pid: PID, alias: 'P-001', aliasNum: 1 }));
    await aDb.doc(`pacientes/${PID}`).set(paciente(PID)); // su id de Firestore ES el pid de amb-d
    await aDb.doc('sesiones/sx').set({ patientId: PID, gameId: 'gems', score: 1 });
    await aDb.doc('sesiones/sl').set({ patientId: PID, gameId: 'gems', score: 2, fromVR: false }); // misma cadena, mismo caso
    const pacientes = (await getDocs(collection(FA.db, 'pacientes'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    const sesiones = (await getDocs(collection(FA.db, 'sesiones'))).docs.map((d) => ({ ...d.data(), id: d.id }));
    assert.equal(I.resolverIdentificadorSesion(pacientes, PID).motivo, 'pid_e_id_coinciden');
    const out = I.reescribirSesiones(sesiones, pacientes);
    assert.equal(out.every((x) => x.identidadAmbigua === true && x.patientId === ''), true);
    assert.deepEqual(I.sesionesDePaciente(out, PID), [], 'el paciente cuyo id coincide NO la recibe en su perfil');
    assert.deepEqual(I.sesionesDePaciente(out, 'amb-d'), [], 'ni el paciente que posee el pid');
    assert.equal(I.contarSesionesAmbiguas(out), 2);
  });
});
