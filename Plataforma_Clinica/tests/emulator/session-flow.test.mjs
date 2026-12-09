// PR6 web - publicarSesionClinica (app/services/sessionPublish.ts) contra el emulador con el servicio REAL y firestore.rules.next.
// Solo emulador local (demo-tfg-vr), datos sintéticos.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { initializeApp as adminInit, deleteApp as adminDelete } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore as adminFirestore, Timestamp as AdminTs } from 'firebase-admin/firestore';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT_ID = 'demo-tfg-vr';
const FS = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const PASSWORD = 'PruebaSintetica-123';
const [FS_HOST, FS_PORT] = FS.split(':');

const P = await import(pathToFileURL(join(root, 'app', 'services', 'sessionPublish.ts')).href);
const D = await import(pathToFileURL(join(root, 'app', 'domain', 'devices.ts')).href);
const I = await import(pathToFileURL(join(root, 'app', 'domain', 'patientIdentity.ts')).href);

let adminApp, aAuth, aDb, n = 0, nd = 0, A, B;
const apps = [];
function cliente() {
  const app = initializeApp({ apiKey: 'demo-api-key', authDomain: 'localhost', projectId: PROJECT_ID, appId: 'demo-app-id' }, `sf-${n++}`);
  apps.push(app);
  const auth = getAuth(app); connectAuthEmulator(auth, `http://${AUTH}`, { disableWarnings: true });
  const db = getFirestore(app); connectFirestoreEmulator(db, FS_HOST, Number(FS_PORT));
  return { app, auth, db };
}
async function entrar(email) {
  const c = cliente();
  const cred = await signInWithEmailAndPassword(c.auth, email, PASSWORD);
  c.uid = cred.user.uid; c.svc = D.crearServicioDispositivos({ db: c.db, auth: c.auth });
  return c;
}
const limpiar = () => fetch(`http://${FS}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
const pac = (over = {}) => ({ name: 'NOMBRE-SINTETICO-PRIVADO', initials: 'NS', age: 60, affectedSide: 'Derecho', lastSession: '', progress: 0, diagnosis: 'Dato sintético', sessions: 0, status: 'activo', colorIdx: 1, notes: '', createdAt: AdminTs.now(), ...over });
async function sembrarPac(id, over = {}) { await aDb.doc(`pacientes/${id}`).set(pac(over)); }
async function sembrarDisp(owner, estado = 'vinculado') {
  const id = `dev-flow-${nd++}`;
  await aDb.doc(`dispositivos/${id}`).set({ estado, ownerUid: owner, codigoActual: 'ABCDEFGH', creadoEn: AdminTs.now(), vinculadoEn: AdminTs.now() });
  return id;
}
const CFG = (id, over = {}) => ({ patientId: id, duration: 5, therapySide: 'Derecho', difficulty: 'Media', sessionType: 'Alcance', selectedGame: 'gems', ...over });
const publicar = (c, id, dev, over = {}, extra = {}) => P.publicarSesionClinica({ db: c.db, servicio: c.svc, config: CFG(id, over), deviceUid: dev, ...extra });
const registros = async (dev) => (await aDb.collection(`dispositivos/${dev}/sesiones_registro`).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const nada = async (dev) => { assert.equal((await registros(dev)).length, 0, 'no hay registro'); assert.equal((await aDb.doc(`dispositivos/${dev}/sesion_activa/current`).get()).exists, false, 'no hay buzón'); };
const rechaza = (p, ctor, codigo) => assert.rejects(p, (e) => e instanceof ctor && e.codigo === codigo, `${ctor.name}:${codigo}`);

describe('PR6 web: publicarSesionClinica', () => {
  before(async () => {
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
    adminApp = adminInit({ projectId: PROJECT_ID }, 'sf-admin'); aAuth = adminAuth(adminApp); aDb = adminFirestore(adminApp);
    for (const [uid, email] of [['sf-a', 'sfa@example.test'], ['sf-b', 'sfb@example.test']]) await aAuth.createUser({ uid, email, password: PASSWORD, emailVerified: true });
    await limpiar();
    for (const u of ['sf-a', 'sf-b']) await aDb.doc(`usuarios/${u}`).set({ rol: 'fisioterapeuta' });
    A = await entrar('sfa@example.test'); B = await entrar('sfb@example.test');
  });
  after(async () => {
    for (const a of apps) { try { await deleteApp(a); } catch { /* cerrada */ } }
    try { await adminDelete(adminApp); } catch { /* cerrada */ }
  });
  beforeEach(async () => {
    await limpiar();
    for (const u of ['sf-a', 'sf-b']) await aDb.doc(`usuarios/${u}`).set({ rol: 'fisioterapeuta' });
  });

  it('camino feliz: paciente activo SIN identidad -> se asigna y se publica; la Quest solo recibe pid + alias y los 13 campos del contrato', async () => {
    await sembrarPac('p1'); const dev = await sembrarDisp('sf-a');
    const r = await publicar(A, 'p1', dev);
    assert.match(r.sessionId, /^[A-Za-z0-9_-]{22}$/); assert.equal(r.recuperada, false);
    const [{ id: _id, ...reg }] = await registros(dev);
    assert.equal(reg.status, 'pending'); assert.equal(reg.sessionId, r.sessionId);
    const p = (await aDb.doc('pacientes/p1').get()).data();
    assert.equal(reg.patientId, p.pid, 'pid opaco'); assert.equal(reg.patientAlias, p.alias);
    assert.notEqual(reg.patientId, 'p1', 'nunca el id de Firestore');
    assert.deepEqual(Object.keys(reg).sort(), ['deviceUid', 'difficulty', 'duration', 'gameId', 'ownerUid', 'patientAlias', 'patientId', 'publicadaEn', 'sessionId', 'sessionType', 'status', 'therapySide', 'venceEn']);
    assert.equal(reg.duration, 300, '5 min -> 300 s'); assert.equal(reg.gameId, 'gems');
    const todo = JSON.stringify([reg, (await aDb.doc(`dispositivos/${dev}/sesion_activa/current`).get()).data()]);
    assert.doesNotMatch(todo, /NOMBRE-SINTETICO-PRIVADO|"p1"/, 'ni nombre ni id interno en lo que ve la Quest');
    assert.equal((await aDb.doc(`pacientesPorPid/${p.pid}`).get()).data().pacienteId, 'p1', 'índice creado');
    assert.equal((await aDb.doc('sesion_activa/current').get()).exists, false, 'no se toca la ruta antigua de la raíz');
  });
  it('paciente con identidad previa: se reutiliza el mismo pid (no se reasigna)', async () => {
    await sembrarPac('p2'); const dev = await sembrarDisp('sf-a');
    const ident = await I.asegurarIdentidadPaciente({ db: A.db, pacienteId: 'p2' });
    await publicar(A, 'p2', dev);
    assert.equal((await registros(dev))[0].patientId, ident.pid);
    assert.equal((await aDb.doc('pacientes/p2').get()).data().pid, ident.pid);
  });
  it('los cuatro juegos y duraciones 1, 3, 5, 10 min -> segundos exactos', async () => {
    await sembrarPac('p3');
    for (const [g, m] of [['gems', 1], ['vault_escape', 3], ['urban_attention_quest', 5], ['luggage_handler', 10]]) {
      const dev = await sembrarDisp('sf-a'); await publicar(A, 'p3', dev, { selectedGame: g, duration: m });
      const [reg] = await registros(dev); assert.equal(reg.gameId, g); assert.equal(reg.duration, m * 60);
    }
  });
  it('paciente INACTIVO / ARCHIVADO / inexistente / estado ausente: error tipado y NO se escribe nada (ni identidad)', async () => {
    const dev = await sembrarDisp('sf-a');
    await sembrarPac('i1', { status: 'inactivo' }); await rechaza(publicar(A, 'i1', dev), I.ErrorIdentidad, 'paciente_inactivo');
    await sembrarPac('i2', { status: 'archivado', archivadoEn: AdminTs.now(), archivadoPor: 'sf-a' }); await rechaza(publicar(A, 'i2', dev), I.ErrorIdentidad, 'paciente_archivado');
    await aDb.doc('pacientes/i3').set({ name: 'x' }); await rechaza(publicar(A, 'i3', dev), I.ErrorIdentidad, 'paciente_inactivo');
    await rechaza(publicar(A, 'no-existe', dev), P.ErrorPublicacion, 'paciente_inexistente');
    await nada(dev);
    for (const id of ['i1', 'i2', 'i3']) assert.equal((await aDb.doc(`pacientes/${id}`).get()).data().pid, undefined, `${id} sin identidad nueva`);
  });
  it('Quest NO válida: revocada, sin vincular, de otro clínico o inexistente -> dispositivo_no_vinculado y el paciente no recibe identidad', async () => {
    await sembrarPac('d1');
    for (const dev of [await sembrarDisp('sf-a', 'revocado'), await sembrarDisp('sf-a', 'sin_vincular'), await sembrarDisp('sf-b'), 'dev-inexistente']) {
      await rechaza(publicar(A, 'd1', dev), P.ErrorPublicacion, 'dispositivo_no_vinculado');
    }
    assert.equal((await aDb.doc('pacientes/d1').get()).data().pid, undefined, 'sin identidad si la Quest no vale');
  });
  it('parámetros inválidos: juego desconocido o vacío, duración 0/negativa/NaN/Infinity/121/texto -> error y nada escrito', async () => {
    await sembrarPac('v1'); const dev = await sembrarDisp('sf-a');
    for (const g of ['', 'otro', 'GEMS', undefined]) await rechaza(publicar(A, 'v1', dev, { selectedGame: g }), P.ErrorPublicacion, g ? 'juego_invalido' : 'config_invalida');
    for (const m of [0, -1, NaN, Infinity, 121, '5', null]) await rechaza(publicar(A, 'v1', dev, { duration: m }), P.ErrorPublicacion, 'duracion_invalida');
    await assert.rejects(publicar(A, 'v1', dev, { difficulty: '' }), (e) => e.codigo === 'sesion_invalida');
    await nada(dev);
    assert.equal((await aDb.doc('pacientes/v1').get()).data().pid, undefined, 'parámetros inválidos no asignan identidad');
  });
  it('configuración incompleta: sin paciente, sin Quest, id con barra', async () => {
    const dev = await sembrarDisp('sf-a');
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: A.svc, config: CFG(null), deviceUid: dev }), P.ErrorPublicacion, 'config_invalida');
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: A.svc, config: CFG('p'), deviceUid: '' }), P.ErrorPublicacion, 'config_invalida');
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: A.svc, config: CFG('a/b'), deviceUid: dev }), P.ErrorPublicacion, 'config_invalida');
  });
  it('SIN DUPLICADOS: una segunda publicación con la primera viva se rechaza; tras cancelar se puede publicar otra', async () => {
    await sembrarPac('u1'); const dev = await sembrarDisp('sf-a');
    const r1 = await publicar(A, 'u1', dev);
    await rechaza(publicar(A, 'u1', dev), D.ErrorDispositivo, 'sesion_pendiente_viva');
    assert.equal((await registros(dev)).length, 1);
    await A.svc.cancelarSesion(dev, r1.sessionId);
    const r2 = await publicar(A, 'u1', dev);
    assert.notEqual(r2.sessionId, r1.sessionId);
    assert.deepEqual((await registros(dev)).map((r) => r.status).sort(), ['cancelled', 'pending']);
  });
  it('SIN DUPLICADOS (carrera): tres publicaciones simultáneas (dos pestañas) -> exactamente una sesión pending', async () => {
    await sembrarPac('u2'); const dev = await sembrarDisp('sf-a');
    const A2 = await entrar('sfa@example.test');
    const rs = await Promise.allSettled([publicar(A, 'u2', dev), publicar(A2, 'u2', dev), publicar(A, 'u2', dev)]);
    assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(rs.map((r) => r.reason?.codigo)));
    assert.equal((await registros(dev)).filter((r) => r.status === 'pending').length, 1);
  });
  it('sesión en curso (running) en esa Quest: sesion_en_curso, sin segunda sesión', async () => {
    await sembrarPac('u3'); const dev = await sembrarDisp('sf-a');
    const r = await publicar(A, 'u3', dev);
    await aDb.doc(`dispositivos/${dev}/sesiones_registro/${r.sessionId}`).update({ status: 'running', iniciadaEn: AdminTs.now() });
    await rechaza(publicar(A, 'u3', dev), D.ErrorDispositivo, 'sesion_en_curso');
    assert.equal((await registros(dev)).length, 1);
  });
  // ------------------------------------------------------------------ reconciliación tras RESULTADO DESCONOCIDO (por el sessionId del intento)
  // conCorte(svc) = servicio real que aplica el commit y luego pierde la confirmación (error con el sessionId del intento).
  const conCorte = (svc, { despuesDeAplicar, sidFalso, sinSid } = {}) => ({
    ...svc,
    publicarSesionEnDispositivo: async (...a) => {
      if (sidFalso) { await sidFalso(); throw new D.ErrorDispositivo('resultado_desconocido', 'corte', undefined, sinSid ? undefined : D.generarSessionId()); }
      const r = await svc.publicarSesionEnDispositivo(...a);
      if (despuesDeAplicar) await despuesDeAplicar(r);
      throw new D.ErrorDispositivo('resultado_desconocido', 'corte tras el commit', undefined, sinSid ? undefined : r.sessionId);
    },
  });
  it('RESULTADO DESCONOCIDO tras el commit: se adopta SOLO el registro del intento y NO se duplica', async () => {
    await sembrarPac('r1'); const dev = await sembrarDisp('sf-a');
    const r = await P.publicarSesionClinica({ db: A.db, servicio: conCorte(A.svc), config: CFG('r1'), deviceUid: dev });
    assert.equal(r.recuperada, true);
    const regs = await registros(dev); assert.equal(regs.length, 1); assert.equal(regs[0].sessionId, r.sessionId);
  });
  it('RESULTADO DESCONOCIDO y la Quest ya la inició (running) antes de reconciliar: se adopta igualmente (es la nuestra)', async () => {
    await sembrarPac('r1b'); const dev = await sembrarDisp('sf-a');
    const svc = conCorte(A.svc, { despuesDeAplicar: (r) => aDb.doc(`dispositivos/${dev}/sesiones_registro/${r.sessionId}`).update({ status: 'running', iniciadaEn: AdminTs.now() }) });
    const r = await P.publicarSesionClinica({ db: A.db, servicio: svc, config: CFG('r1b'), deviceUid: dev });
    assert.equal(r.recuperada, true); assert.equal((await registros(dev))[0].status, 'running');
  });
  it('resultado desconocido y el intento NO se aplicó: se propaga el error aunque OTRA PESTAÑA haya publicado lo mismo (no se adopta su sesión)', async () => {
    await sembrarPac('r2'); const dev = await sembrarDisp('sf-a'); const A2 = await entrar('sfa@example.test');
    let ajena;
    const svc = conCorte(A.svc, { sidFalso: async () => { ajena = await publicar(A2, 'r2', dev); } }); // la pestaña 2 publica ANTES del corte, con los MISMOS parámetros
    await assert.rejects(P.publicarSesionClinica({ db: A.db, servicio: svc, config: CFG('r2'), deviceUid: dev }), (e) => e instanceof D.ErrorDispositivo && e.codigo === 'resultado_desconocido');
    const regs = await registros(dev); assert.equal(regs.length, 1, 'solo la sesión de la otra pestaña');
    assert.equal(regs[0].sessionId, ajena.sessionId);
  });
  it('resultado desconocido SIN sessionId del intento: nunca se adopta nada, aunque el registro exista y coincida', async () => {
    await sembrarPac('r3'); const dev = await sembrarDisp('sf-a');
    const roto = { ...A.svc, publicarSesionEnDispositivo: async (...a) => { await A.svc.publicarSesionEnDispositivo(...a); throw new D.ErrorDispositivo('resultado_desconocido', 'corte'); } };
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: roto, config: CFG('r3'), deviceUid: dev }), D.ErrorDispositivo, 'resultado_desconocido');
    assert.equal((await registros(dev)).length, 1, 'se aplicó, pero sin sessionId del intento no se puede demostrar que es nuestra');
  });
  it('resultado desconocido y el registro de ESE sessionId existe pero con parámetros distintos: no se adopta', async () => {
    await sembrarPac('r4'); const dev = await sembrarDisp('sf-a');
    const svc = conCorte(A.svc, { despuesDeAplicar: (r) => aDb.doc(`dispositivos/${dev}/sesiones_registro/${r.sessionId}`).update({ difficulty: 'Otra' }) });
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: svc, config: CFG('r4'), deviceUid: dev }), D.ErrorDispositivo, 'resultado_desconocido');
  });
  it('resultado desconocido y el registro es de OTRO paciente con el mismo juego: no se adopta', async () => {
    await sembrarPac('r5'); await sembrarPac('r5b'); const dev = await sembrarDisp('sf-a');
    const otro = await I.asegurarIdentidadPaciente({ db: A.db, pacienteId: 'r5b' });
    const svc = conCorte(A.svc, { despuesDeAplicar: (r) => aDb.doc(`dispositivos/${dev}/sesiones_registro/${r.sessionId}`).update({ patientId: otro.pid, patientAlias: otro.alias }) });
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: svc, config: CFG('r5'), deviceUid: dev }), D.ErrorDispositivo, 'resultado_desconocido');
  });
  it('resultado desconocido y no se aplicó: error propagado y nada escrito', async () => {
    await sembrarPac('r6'); const dev = await sembrarDisp('sf-a');
    const roto = { ...A.svc, publicarSesionEnDispositivo: async () => { throw new D.ErrorDispositivo('resultado_desconocido', 'sin red', undefined, D.generarSessionId()); } };
    await rechaza(P.publicarSesionClinica({ db: A.db, servicio: roto, config: CFG('r6'), deviceUid: dev }), D.ErrorDispositivo, 'resultado_desconocido');
    await nada(dev);
  });
  it('CONCURRENCIA entre pestañas con corte: la pestaña A pierde la confirmación y la B publica lo mismo; exactamente UNA sesión pending y ninguna adopción cruzada', async () => {
    for (let k = 0; k < 4; k++) {
      await sembrarPac(`cc${k}`); const dev = await sembrarDisp('sf-a'); const B2 = await entrar('sfa@example.test');
      const rs = await Promise.allSettled([P.publicarSesionClinica({ db: A.db, servicio: conCorte(A.svc), config: CFG(`cc${k}`), deviceUid: dev }), publicar(B2, `cc${k}`, dev)]);
      const pend = (await registros(dev)).filter((r) => r.status === 'pending');
      assert.equal(pend.length, 1, `ronda ${k}: ${JSON.stringify(rs.map((r) => r.status + ':' + (r.reason?.codigo ?? r.value?.sessionId)))}`);
      for (const r of rs) if (r.status === 'fulfilled') assert.equal(r.value.sessionId, pend[0].sessionId, 'quien declara éxito apunta a la única sesión viva');
    }
  });
  it('IDENTIDAD tras la comprobación de sesión viva: con una sesión pendiente viva en la Quest no se asigna identidad ni se consume alias', async () => {
    await sembrarPac('v9'); await sembrarPac('v10'); const dev = await sembrarDisp('sf-a');
    await publicar(A, 'v9', dev);                                   // sesión viva de OTRO paciente (consume el alias 1)
    const antes = (await aDb.doc('config/aliasPacientes').get()).data().ultimo;
    await rechaza(publicar(A, 'v10', dev), D.ErrorDispositivo, 'sesion_pendiente_viva');
    assert.equal((await aDb.doc('pacientes/v10').get()).data().pid, undefined, 'v10 sin identidad');
    assert.equal((await aDb.doc('config/aliasPacientes').get()).data().ultimo, antes, 'contador de alias intacto');
  });
  it('reglas.next: un cliente que se salta las guardas y publica para un inactivo recibe permission-denied (defensa en servidor)', async () => {
    await sembrarPac('s1'); const dev = await sembrarDisp('sf-a');
    const ident = await I.asegurarIdentidadPaciente({ db: A.db, pacienteId: 's1' });
    await aDb.doc('pacientes/s1').update({ status: 'inactivo' });
    await assert.rejects(A.svc.publicarSesionEnDispositivo(dev, { patientId: ident.pid, patientAlias: ident.alias, gameId: 'gems', duration: 60, difficulty: 'Media', therapySide: 'Derecho', sessionType: 'Alcance' }),
      (e) => e.codigo === 'permiso_denegado' || e.code === 'permission-denied');
    await nada(dev);
  });
});

describe('PR6 web: construirSesionParaQuest (pura)', () => {
  const ident = { patientId: 'A'.repeat(22), patientAlias: 'P-001' };
  it('devuelve exactamente la lista blanca de 7 campos y descarta heightMode, nombre e id', () => {
    const s = P.construirSesionParaQuest({ ...CFG('id-interno'), heightMode: 'Alta', patientName: 'NOMBRE' }, ident);
    assert.deepEqual(Object.keys(s).sort(), ['difficulty', 'duration', 'gameId', 'patientAlias', 'patientId', 'sessionType', 'therapySide']);
    assert.doesNotMatch(JSON.stringify(s), /id-interno|NOMBRE|Alta/);
  });
  it('minutos fraccionarios se redondean a segundos enteros; 120 min es el máximo', () => {
    assert.equal(P.construirSesionParaQuest(CFG('x', { duration: 0.5 }), ident).duration, 30);
    assert.equal(P.construirSesionParaQuest(CFG('x', { duration: 120 }), ident).duration, 7200);
    assert.throws(() => P.construirSesionParaQuest(CFG('x', { duration: 120.1 }), ident), (e) => e.codigo === 'duracion_invalida');
  });
});
