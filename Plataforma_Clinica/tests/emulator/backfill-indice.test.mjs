// Fase 5 - Backfill de pacientesPorPid (scripts/backfill-pacientes-por-pid.mjs). SOLO emulador local, datos sintéticos.
// Cubre: planificador puro, guarda de entorno, dry-run sin escrituras, no sobrescritura, conflictos, reejecución e integración
// con el servicio real de publicación (un paciente antiguo con pid, sin índice, solo puede publicar tras el backfill).
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { initializeApp as adminInit, deleteApp as adminDelete } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore as adminFirestore, FieldValue, Timestamp as AdminTs } from 'firebase-admin/firestore';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(root, 'scripts', 'backfill-pacientes-por-pid.mjs');
const PROJECT_ID = 'demo-tfg-vr';
const FS = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const [FS_HOST, FS_PORT] = FS.split(':');
const PASSWORD = 'PruebaSintetica-123';

const B = await import(pathToFileURL(SCRIPT).href);
const D = await import(pathToFileURL(join(root, 'app', 'domain', 'devices.ts')).href);

const pidDe = (n) => `pid${String(n).padStart(19, 'x')}`;
const alias = (n) => `P-${String(n).padStart(3, '0')}`;
const pac = (n, over = {}) => ({ name: 'SINTETICO', status: 'activo', pid: pidDe(n), alias: alias(n), aliasNum: n, ...over });

// ======================================================================== puro
describe('backfill: planificador y guarda de entorno (puros)', () => {
  const P = (id, data) => ({ id, data });
  it('crea el índice de pacientes con pid válido; omite los legados sin pid; respeta activo, inactivo y archivado', () => {
    const plan = B.planificar([P('a', pac(1)), P('b', pac(2, { status: 'inactivo' })), P('c', pac(3, { status: 'archivado' })), P('d', { name: 'x', status: 'activo' })], []);
    assert.deepEqual(plan.crear.map((c) => c.pacienteId), ['a', 'b', 'c']);
    assert.deepEqual(plan.sinPid, ['d']);
    assert.equal(plan.conflictos.length, 0);
  });
  it('un índice ya correcto se salta (reejecutable)', () => {
    const plan = B.planificar([P('a', pac(1))], [{ pid: pidDe(1), pacienteId: 'a' }]);
    assert.deepEqual([plan.crear.length, plan.yaExisten.length, plan.conflictos.length], [0, 1, 0]);
  });
  it('pid duplicado entre dos pacientes: conflicto y NO se crea ninguno de los dos', () => {
    const plan = B.planificar([P('a', pac(1)), P('b', pac(2, { pid: pidDe(1) }))], []);
    assert.equal(plan.crear.length, 0);
    assert.deepEqual(plan.conflictos.map((c) => [c.tipo, c.pacientes]), [['pid_duplicado', ['a', 'b']]]);
  });
  it('pid inválido (formato, tipo) e identidad incompleta: conflicto', () => {
    const plan = B.planificar([P('a', pac(1, { pid: 'corto' })), P('b', pac(2, { pid: 123 })), P('c', { name: 'x', status: 'activo', pid: pidDe(3) }), P('d', pac(4, { aliasNum: undefined }))], []);
    assert.equal(plan.crear.length, 0);
    assert.deepEqual(plan.conflictos.map((c) => c.tipo).sort(), ['identidad_incompleta', 'identidad_incompleta', 'pid_invalido', 'pid_invalido']);
  });
  it('índice que apunta a OTRO paciente, huérfano o con pid distinto: conflicto, nunca se sobrescribe', () => {
    const plan = B.planificar([P('a', pac(1)), P('b', pac(2))], [
      { pid: pidDe(1), pacienteId: 'b' },          // el pid 1 es de 'a' pero el índice apunta a 'b'
      { pid: pidDe(7), pacienteId: 'fantasma' },   // huérfano
      { pid: pidDe(9), pacienteId: 'b' },          // 'b' tiene el pid 2, no el 9
    ]);
    assert.deepEqual(plan.conflictos.map((c) => c.tipo).sort(), ['indice_apunta_a_otro', 'indice_huerfano_sin_paciente', 'indice_pid_distinto']);
    assert.deepEqual(plan.crear.map((c) => c.pacienteId), ['b']);
  });
  it('el informe no contiene nombres ni datos clínicos', () => {
    const plan = B.planificar([P('a', pac(1, { name: 'NOMBRE-QUE-NO-DEBE-SALIR', notes: 'DATO-CLINICO' }))], []);
    const txt = B.formatearInforme(plan, { apply: false, projectId: PROJECT_ID });
    assert.doesNotMatch(txt, /NOMBRE-QUE-NO-DEBE-SALIR|DATO-CLINICO/);
    assert.match(txt, /DRY-RUN/);
  });
  it('comprobarEntorno: solo emulador local y proyecto demo-*; rechaza remoto, no-demo y credenciales', () => {
    const ok = B.comprobarEntorno({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' });
    assert.deepEqual([ok.ok, ok.projectId], [true, 'demo-tfg-vr']);
    assert.equal(B.comprobarEntorno({ FIRESTORE_EMULATOR_HOST: 'localhost:8080' }).ok, true);
    for (const env of [
      {},                                                                                                   // sin emulador
      { FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' },                                          // remoto
      { FIRESTORE_EMULATOR_HOST: '10.0.0.5:8080' },                                                         // red, no local
      { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'tfg-vr-real' },                         // proyecto real
      { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GOOGLE_APPLICATION_CREDENTIALS: 'C:/x/serviceAccount.json' }, // credenciales
    ]) assert.equal(B.comprobarEntorno(env).ok, false, JSON.stringify(env));
    // Hosts hostiles que intentan colarse como «local» (revisión de seguridad de Hugo): ninguno debe pasar la guarda.
    for (const host of [
      'localhost.evil.com:8080', '127.0.0.1.evil.com:8080', '127.0.0.1:8080@evil.com', '127.0.0.1@evil.com:8080', 'LOCALHOST:8080',
      '[::1]:8080', '::1:8080', '127.0.0.1:8080/x', '127.0.0.1:8080\n', 'localhost:8080 ', '0.0.0.0:8080', '127.0.0.2:8080', ' 127.0.0.1:8080',
      '127.0.0.1', 'localhost:', ':8080', '127.0.0.1:8080:9', 'http://127.0.0.1:8080', '127.0.0.1:123456',
    ]) assert.equal(B.comprobarEntorno({ FIRESTORE_EMULATOR_HOST: host }).ok, false, JSON.stringify(host));
    assert.equal(B.comprobarEntorno({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, 'tfg-real').ok, false);
  });
});

// ======================================================================== emulador
describe('backfill contra el emulador (datos sintéticos)', () => {
  let adminApp, aDb, aAuth;
  const apps = [];
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, FIRESTORE_EMULATOR_HOST: FS, GCLOUD_PROJECT: PROJECT_ID }, encoding: 'utf8' });
  const indice = async () => Object.fromEntries((await aDb.collection('pacientesPorPid').get()).docs.map((d) => [d.id, d.data()]));
  const limpiar = () => fetch(`http://${FS}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });

  before(async () => {
    adminApp = adminInit({ projectId: PROJECT_ID }, 'bf-admin');
    aDb = adminFirestore(adminApp); aAuth = adminAuth(adminApp);
    try { await aAuth.createUser({ uid: 'bf-fisio', email: 'bf@example.test', password: PASSWORD, emailVerified: true }); } catch { /* ya existe */ }
  });
  after(async () => {
    for (const a of apps) { try { await deleteApp(a); } catch { /* ya cerrada */ } }
    try { await adminDelete(adminApp); } catch { /* ya cerrada */ }
  });
  beforeEach(async () => { await limpiar(); await aDb.doc('usuarios/bf-fisio').set({ rol: 'fisioterapeuta' }); });

  it('DRY-RUN por defecto: informa de lo que haría y NO escribe nada', async () => {
    await aDb.doc('pacientes/a').set(pac(1)); await aDb.doc('pacientes/b').set(pac(2));
    const r = cli();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /DRY-RUN/); assert.match(r.stdout, /crearía:\s+2/);
    assert.deepEqual(await indice(), {}, 'sin --apply no hay escrituras');
  });
  it('--apply crea el índice con la forma exacta {pacienteId, creadoEn}; reejecutar es seguro (idempotente) y no cambia nada', async () => {
    await aDb.doc('pacientes/a').set(pac(1)); await aDb.doc('pacientes/c').set(pac(3, { status: 'archivado' }));
    const r1 = cli('--apply'); assert.equal(r1.status, 0, r1.stderr); assert.match(r1.stdout, /escritos: 2/);
    const i1 = await indice();
    assert.deepEqual(Object.keys(i1).sort(), [pidDe(1), pidDe(3)]);
    assert.deepEqual(Object.keys(i1[pidDe(1)]).sort(), ['creadoEn', 'pacienteId']); assert.equal(i1[pidDe(1)].pacienteId, 'a');
    const t1 = i1[pidDe(1)].creadoEn.toMillis();
    const r2 = cli('--apply'); assert.equal(r2.status, 0, r2.stderr); assert.match(r2.stdout, /escritos: 0/);
    assert.equal((await indice())[pidDe(1)].creadoEn.toMillis(), t1, 'no se reescribió');
  });
  it('NO SOBRESCRIBE: un índice existente correcto se respeta; uno que apunta a otro paciente bloquea todo el --apply (exit 2)', async () => {
    await aDb.doc('pacientes/a').set(pac(1)); await aDb.doc('pacientes/b').set(pac(2));
    await aDb.doc(`pacientesPorPid/${pidDe(1)}`).set({ pacienteId: 'b', creadoEn: AdminTs.now() }); // incorrecto
    const r = cli('--apply');
    assert.equal(r.status, 2); assert.match(r.stdout, /indice_apunta_a_otro/); assert.match(r.stdout, /RECHAZADO/);
    const i = await indice();
    assert.equal(i[pidDe(1)].pacienteId, 'b', 'el índice existente NO se tocó');
    assert.equal(i[pidDe(2)], undefined, 'y no se escribió NADA más (todo o nada)');
  });
  it('pid duplicado entre pacientes: --apply rechazado (exit 2), nada escrito; el dry-run lo informa con exit 0', async () => {
    await aDb.doc('pacientes/a').set(pac(1)); await aDb.doc('pacientes/b').set(pac(2, { pid: pidDe(1) })); await aDb.doc('pacientes/c').set(pac(3));
    const seco = cli(); assert.equal(seco.status, 0); assert.match(seco.stdout, /pid_duplicado/);
    const r = cli('--apply'); assert.equal(r.status, 2);
    assert.deepEqual(await indice(), {});
  });
  it('guarda de entorno en el CLI: emulador ausente/remoto, proyecto real y credenciales abortan con exit 1 sin tocar nada', async () => {
    await aDb.doc('pacientes/a').set(pac(1));
    const sinEmu = spawnSync(process.execPath, [SCRIPT, '--apply'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, encoding: 'utf8' });
    assert.equal(sinEmu.status, 1); assert.match(sinEmu.stderr, /ABORTADO/);
    const remoto = spawnSync(process.execPath, [SCRIPT, '--apply'], { env: { ...process.env, FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' }, encoding: 'utf8' });
    assert.equal(remoto.status, 1);
    const real = spawnSync(process.execPath, [SCRIPT, '--apply', '--project', 'tfg-vr-produccion'], { env: { ...process.env, FIRESTORE_EMULATOR_HOST: FS }, encoding: 'utf8' });
    assert.equal(real.status, 1);
    const cred = spawnSync(process.execPath, [SCRIPT, '--apply'], { env: { ...process.env, FIRESTORE_EMULATOR_HOST: FS, GOOGLE_APPLICATION_CREDENTIALS: 'C:/x/sa.json' }, encoding: 'utf8' });
    assert.equal(cred.status, 1);
    assert.deepEqual(await indice(), {});
  });
  it('INTEGRACIÓN: un paciente antiguo con pid y sin índice NO puede publicar (servidor); tras el backfill sí', async () => {
    const app = initializeApp({ apiKey: 'demo-api-key', authDomain: 'localhost', projectId: PROJECT_ID, appId: 'demo-app-id' }, `bf-${Math.random()}`);
    apps.push(app);
    const auth = getAuth(app); connectAuthEmulator(auth, `http://${AUTH}`, { disableWarnings: true });
    const db = getFirestore(app); connectFirestoreEmulator(db, FS_HOST, Number(FS_PORT));
    await signInWithEmailAndPassword(auth, 'bf@example.test', PASSWORD);
    const svc = D.crearServicioDispositivos({ db, auth });
    await aDb.doc('pacientes/antiguo').set(pac(5));
    await aDb.doc('dispositivos/bf-gafa').set({ estado: 'vinculado', ownerUid: 'bf-fisio', codigoActual: 'ABCDEFGH', creadoEn: AdminTs.now(), vinculadoEn: AdminTs.now() });
    const sesion = { patientId: pidDe(5), patientAlias: alias(5), gameId: 'gems', duration: 300, difficulty: 'Fácil', therapySide: 'Derecho', sessionType: 'Rehabilitación' };
    await assert.rejects(svc.publicarSesionEnDispositivo('bf-gafa', sesion), (e) => e.codigo === 'permiso_denegado' || e.code === 'permission-denied');
    const r = cli('--apply'); assert.equal(r.status, 0, r.stderr);
    const pub = await svc.publicarSesionEnDispositivo('bf-gafa', sesion);
    assert.equal((await aDb.doc(`dispositivos/bf-gafa/sesiones_registro/${pub.sessionId}`).get()).data().status, 'pending');
  });
  it('ejecutarBackfill (módulo): devuelve el plan y no escribe sin apply', async () => {
    await aDb.doc('pacientes/a').set(pac(1));
    const r = await B.ejecutarBackfill({ db: aDb, apply: false, projectId: PROJECT_ID, FieldValue });
    assert.equal(r.plan.crear.length, 1); assert.equal(r.escritos, 0);
    assert.deepEqual(await indice(), {});
  });
});
