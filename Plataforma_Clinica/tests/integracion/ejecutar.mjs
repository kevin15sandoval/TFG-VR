// INTEGRACIÓN REAL: portal web -> emulador Firestore con las reglas candidatas REALES (firestore.rules.next) -> cliente Godot -> portal.
// Sin simulaciones del servidor: el cliente Godot (tests/integracion/quest_cliente.gd en el worktree de Godot) usa DeviceAuth,
// VinculacionService, LectorSesiones, SesionClinica y el GameManager auténtico por HTTP real. Cada paso Godot es un PROCESO distinto.
// Solo emulador local (demo-tfg-vr), datos sintéticos, Firebase de producción aislado (el cliente Godot aborta si no es 127.0.0.1).
//
// Requisitos: JDK 21+ en el PATH, firebase-tools local, Godot 4.6.1 y el worktree de Godot importado.
//   $env:GODOT_EXE   = ruta a Godot_v4.6.1-stable_win64_console.exe
//   $env:QUEST_PROJECT = ruta al worktree de Godot (TFG-VR-clinica)
//   npm run test:integracion        (= firebase emulators:exec ... node --test tests/integracion/ejecutar.mjs)
// UN emulador a la vez (8080/9099): no ejecutar a la vez que test:emulator / test:rules.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, collection } from 'firebase/firestore';
import { initializeApp as adminInit, deleteApp as adminDelete } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore as adminFirestore, Timestamp as AdminTs } from 'firebase-admin/firestore';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT_ID = 'demo-tfg-vr';
const FS = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const [FS_HOST, FS_PORT] = FS.split(':');
const PASSWORD = 'PruebaSintetica-123';
const GODOT = process.env.GODOT_EXE ?? join(process.env.USERPROFILE ?? '', 'Downloads', 'Godot_v4.6.1-stable_win64.exe', 'Godot_v4.6.1-stable_win64_console.exe');
const QUEST = process.env.QUEST_PROJECT ?? join(root, '..', '..', 'TFG-VR-clinica');
if (!/^127\.0\.0\.1:\d+$/.test(FS) || !/^127\.0\.0\.1:\d+$/.test(AUTH)) throw new Error('solo emulador local');
if (!existsSync(GODOT) || !existsSync(join(QUEST, 'project.godot'))) throw new Error(`Falta GODOT_EXE (${GODOT}) o QUEST_PROJECT (${QUEST})`);

const P = await import(pathToFileURL(join(root, 'app', 'services', 'sessionPublish.ts')).href);
const D = await import(pathToFileURL(join(root, 'app', 'domain', 'devices.ts')).href);
const I = await import(pathToFileURL(join(root, 'app', 'domain', 'patientIdentity.ts')).href);

// ---------------------------------------------------------------- cliente Godot por pasos
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Lanza un paso. Devuelve {json, jsons, salida}. `onJson(j)` se llama con cada línea JSON (p. ej. el código de vinculación). */
function quest(disp, paso, extra = [], { onJson, tope = 60 } = {}) {
  return new Promise((resolve) => {
    const a = ['--headless', '--path', QUEST, '-s', 'res://tests/integracion/quest_cliente.gd', '--', `--paso=${paso}`, `--disp=${disp}`, `--tope=${tope}`, ...extra];
    const p = spawn(GODOT, a, { env: { ...process.env, TFGVR_EMULATOR: '1' }, windowsHide: true });
    let buf = ''; const jsons = [];
    const lee = (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l.startsWith('JSON:')) { try { const j = JSON.parse(l.slice(5)); jsons.push(j); onJson?.(j); } catch { /* línea parcial */ } } } };
    p.stdout.on('data', lee); p.stderr.on('data', () => {});
    const matar = setTimeout(() => { spawn('taskkill', ['/PID', String(p.pid), '/T', '/F']); }, (tope + 40) * 1000);
    p.on('close', (code) => { clearTimeout(matar); resolve({ json: jsons.at(-1) ?? { estado: 'sin_salida', code }, jsons, code }); });
  });
}

// ---------------------------------------------------------------- portal (servicios web reales) y administrador
let adminApp, aAuth, aDb, n = 0;
const apps = [];
function cliente() {
  const app = initializeApp({ apiKey: 'demo-api-key', authDomain: 'localhost', projectId: PROJECT_ID, appId: 'demo-app-id' }, `int-${n++}`);
  apps.push(app);
  const auth = getAuth(app); connectAuthEmulator(auth, `http://${AUTH}`, { disableWarnings: true });
  const db = getFirestore(app); connectFirestoreEmulator(db, FS_HOST, Number(FS_PORT));
  return { app, auth, db };
}
async function entrar(email) {
  const c = cliente(); const cred = await signInWithEmailAndPassword(c.auth, email, PASSWORD);
  c.uid = cred.user.uid; c.svc = D.crearServicioDispositivos({ db: c.db, auth: c.auth }); return c;
}
const limpiar = () => fetch(`http://${FS}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
const paciente = (over = {}) => ({ name: 'NOMBRE-SINTETICO-PRIVADO', initials: 'NS', age: 60, affectedSide: 'Derecho', lastSession: '', progress: 0, diagnosis: 'Dato sintético', sessions: 0, status: 'activo', colorIdx: 1, notes: '', createdAt: AdminTs.now(), ...over });
const CFG = (id, over = {}) => ({ patientId: id, duration: 1, therapySide: 'Derecho', difficulty: 'Media', sessionType: 'Alcance', selectedGame: 'gems', ...over });
const reg = async (dev, sid) => (await aDb.doc(`dispositivos/${dev}/sesiones_registro/${sid}`).get()).data();
const res = async (sid) => { const s = await aDb.doc(`sesiones/${sid}`).get(); return s.exists ? s.data() : null; };
const espera = async (cond, ms = 30000, paso = 250) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await cond()) return true; await sleep(paso); } return false; };
const pub = (c, id, dev, over = {}) => P.publicarSesionClinica({ db: c.db, servicio: c.svc, config: CFG(id, over), deviceUid: dev });
const codigosDe = (j) => j.codigos ?? {};
const deniega = (c) => c === 403 || c === 401;

let FA, FB, devA, devB, pids = {};

describe('INTEGRACIÓN REAL web -> emulador (reglas reales) -> Godot -> web', () => {
  before(async () => {
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
    adminApp = adminInit({ projectId: PROJECT_ID }, 'int-admin'); aAuth = adminAuth(adminApp); aDb = adminFirestore(adminApp);
    for (const [uid, email] of [['int-a', 'inta@example.test'], ['int-b', 'intb@example.test']]) await aAuth.createUser({ uid, email, password: PASSWORD, emailVerified: true });
    await limpiar();
    for (const u of ['int-a', 'int-b']) await aDb.doc(`usuarios/${u}`).set({ rol: 'fisioterapeuta' });
    for (const id of ['p1', 'p2', 'p3']) await aDb.doc(`pacientes/${id}`).set(paciente());
    FA = await entrar('inta@example.test'); FB = await entrar('intb@example.test');
  });
  after(async () => {
    for (const a of apps) { try { await deleteApp(a); } catch { /* cerrada */ } }
    try { await adminDelete(adminApp); } catch { /* cerrada */ }
  });

  // ------------------------------------------------------------ vinculación de dos Quest (A -> fisio A, B -> fisio B)
  it('VINCULACIÓN autenticada: dos Quest (identidad anónima real) se vinculan a clínicos distintos', async () => {
    for (const [disp, fisio] of [['A', FA], ['B', FB]]) {
      let confirmado = null;
      const r = await quest(disp, 'vincular', ['--espera_vinculo=40'], { tope: 70, onJson: async (j) => {
        if (j.estado === 'codigo' && j.codigo && !confirmado) { confirmado = fisio.svc.confirmarVinculo(j.codigo, `Quest ${disp}`).catch((e) => e); }
      } });
      const c = await confirmado; assert.ok(!(c instanceof Error), `confirmarVinculo ${disp}: ${c?.message}`);
      assert.equal(r.json.estado, 'vinculado', JSON.stringify(r.json));
      if (disp === 'A') devA = r.json.uid; else devB = r.json.uid;
      const d = (await aDb.doc(`dispositivos/${r.json.uid}`).get()).data();
      assert.equal(d.estado, 'vinculado'); assert.equal(d.ownerUid, fisio.uid);
    }
    assert.notEqual(devA, devB);
  });

  // ------------------------------------------------------------ camino feliz
  it('CIRCUITO COMPLETO: publicar (portal) -> leer -> iniciar (commit) -> jugar Gemas (GameManager real) -> cierre atómico -> resultado visible en el portal', async () => {
    const p = await pub(FA, 'p1', devA);
    const lectura = await quest('A', 'leer');
    assert.equal(lectura.json.estado, 'disponible', JSON.stringify(lectura.json));
    assert.equal(lectura.json.config.sessionId, p.sessionId); assert.equal(lectura.json.config.duration, 60);
    assert.doesNotMatch(JSON.stringify(lectura.json), /NOMBRE-SINTETICO-PRIVADO|"p1"/, 'la Quest no recibe nombre ni id de Firestore');
    const j = await quest('A', 'jugar', ['--gemas=6']);
    assert.equal(j.json.estado, 'jugada', JSON.stringify(j.json)); assert.equal(j.json.cierre, 'enviado');
    const r = await reg(devA, p.sessionId);
    assert.equal(r.status, 'completed'); assert.ok(r.iniciadaEn && r.finalizadaEn && r.resultadoEn); assert.equal(r.tardio, false);
    const s = await res(p.sessionId);
    assert.ok(s, 'existe sesiones/{sid}'); assert.equal(s.deviceUid, devA); assert.equal(s.gameId, 'gems'); assert.equal(s.durationUnit, 's'); assert.equal(s.status, 'completed');
    assert.equal(s.score, j.json.score); assert.equal(s.totalGems, 6); assert.equal(s.fromVR, true);
    const pac = (await aDb.doc('pacientes/p1').get()).data();
    assert.equal(s.patientId, pac.pid); assert.equal(s.patientAlias, pac.alias);
    assert.equal(s.patientName, undefined, 'el resultado no lleva nombre');
    // PORTAL: el clínico lo lee con su sesión y la web lo asocia al paciente por pid
    const vis = await getDoc(doc(FA.db, 'sesiones', p.sessionId));
    assert.equal(vis.exists(), true); assert.equal(vis.data().score, j.json.score);
    const lista = (await getDocs(collection(FA.db, 'sesiones'))).docs.map((d) => ({ id: d.id, ...d.data() }));
    const asoc = I.resolverSesionAPaciente ? null : true; assert.ok(asoc);
    assert.ok(lista.some((x) => x.id === p.sessionId && x.patientId === pac.pid));
    assert.equal((await aDb.doc('sesion_activa/current').get()).exists, false, 'no se usó la ruta antigua de la raíz');
  });

  it('REINTENTOS sin duplicar: reenviar tras un cierre confirmado no crea ni modifica nada', async () => {
    const antes = (await aDb.collection('sesiones').get()).size;
    const r = await quest('A', 'reenviar');
    assert.equal(r.json.reenviados, 0); assert.equal((await aDb.collection('sesiones').get()).size, antes);
  });

  // ------------------------------------------------------------ cancelación
  it('CANCELACIÓN ANTES de iniciar: la Quest no la inicia y el registro queda cancelled', async () => {
    const p = await pub(FA, 'p1', devA);
    await FA.svc.cancelarSesion(devA, p.sessionId);
    const j = await quest('A', 'jugar');
    assert.equal(j.json.estado, 'no_disponible', JSON.stringify(j.json));
    const r = await reg(devA, p.sessionId); assert.equal(r.status, 'cancelled'); assert.equal(r.iniciadaEn, undefined); assert.equal(await res(p.sessionId), null);
  });

  it('CANCELACIÓN DURANTE la ejecución: solicitud web -> la Quest la detecta, cierra interrupted/cancelada_por_web y conserva el parcial', async () => {
    const p = await pub(FA, 'p1', devA);
    const prom = quest('A', 'jugar', ['--gemas=3', '--espera_cancel=40'], { tope: 80 });
    assert.ok(await espera(async () => (await reg(devA, p.sessionId))?.status === 'running', 40000), 'la Quest inició (running)');
    await FA.svc.solicitarCancelacion(devA, p.sessionId);
    const j = (await prom).json;
    assert.equal(j.estado, 'jugada', JSON.stringify(j)); assert.equal(j.cancelada_detectada, true); assert.equal(j.cierre, 'enviado');
    const r = await reg(devA, p.sessionId); assert.equal(r.status, 'interrupted'); assert.equal(r.motivo, 'cancelada_por_web');
    const s = await res(p.sessionId); assert.ok(s); assert.equal(s.status, 'interrupted'); assert.equal(s.totalGems, 3);
  });

  // ------------------------------------------------------------ red y reinicio
  it('PÉRDIDA DE CONEXIÓN al cerrar: el resultado queda pendiente en disco, no se pierde, se reenvía UNA vez y no duplica', async () => {
    const p = await pub(FA, 'p1', devA);
    const j = (await quest('A', 'jugar', ['--gemas=5', '--red_caida_cierre'])).json;
    assert.equal(j.cierre, 'pendiente_envio', JSON.stringify(j)); assert.deepEqual(j.pendientes, [p.sessionId]);
    assert.equal((await reg(devA, p.sessionId)).status, 'running'); assert.equal(await res(p.sessionId), null);
    const r1 = (await quest('A', 'reenviar')).json;
    assert.equal(r1.reenviados, 1); assert.equal(r1.pendientes, 0);
    assert.equal((await reg(devA, p.sessionId)).status, 'completed'); assert.ok(await res(p.sessionId));
    const r2 = (await quest('A', 'reenviar')).json;
    assert.equal(r2.reenviados, 0);
    assert.equal((await aDb.collection('sesiones').where('sessionId', '==', p.sessionId).get()).size, 1, 'exactamente un resultado');
  });

  it('REINICIO de la app con la sesión en curso: al volver se cierra como interrupted/reinicio, sin inventar métricas', async () => {
    const p = await pub(FA, 'p1', devA);
    const j = (await quest('A', 'jugar', ['--sin_cierre'])).json;
    assert.equal(j.estado, 'iniciada_sin_cierre');
    assert.equal((await reg(devA, p.sessionId)).status, 'running');
    const r = (await quest('A', 'recuperar')).json;
    assert.equal(r.marcador, 'recuperada_interrumpida', JSON.stringify(r));
    const rg = await reg(devA, p.sessionId); assert.equal(rg.status, 'interrupted'); assert.equal(rg.motivo, 'reinicio');
    assert.equal(await res(p.sessionId), null, 'sin resultado: no hay métricas');
    assert.equal((await quest('A', 'recuperar')).json.marcador, 'sin_marcador', 'idempotente');
  });

  // ------------------------------------------------------------ rechazos y aislamiento
  it('NO AUTORIZADOS: contra las reglas reales una Quest NO puede leer/iniciar lo ajeno, listar, usar rutas antiguas, suplantar paciente ni cerrar sin registro', async () => {
    const pB = await pub(FB, 'p3', devB);                         // sesión pending del dispositivo B (del clínico B)
    const pA = await pub(FA, 'p1', devA);
    const iniciada = (await quest('A', 'jugar', ['--sin_cierre'])).json; assert.equal(iniciada.estado, 'iniciada_sin_cierre');
    const pidP1 = (await aDb.doc('pacientes/p1').get()).data(); const pidP2 = (await (async () => { const id = (await I.asegurarIdentidadPaciente({ db: FA.db, pacienteId: 'p2' })); return id; })());
    const s = (await quest('A', 'sonda', [`--otro_uid=${devB}`, `--otro_sid=${pB.sessionId}`, `--sid=${pA.sessionId}`, `--pid=${pidP1.pid}`, `--alias=${pidP1.alias}`, `--patient_otro=${pidP2.pid}`])).json;
    const c = codigosDe(s);
    for (const k of ['leer_registro_ajeno', 'leer_buzon_ajeno', 'iniciar_sesion_ajena', 'leer_pacientes', 'leer_indice_pid', 'post_sesiones_raiz_legado', 'listar_sesiones', 'patch_plano_inicio', 'resultado_de_otro_paciente', 'resultado_sin_cerrar_registro']) {
      assert.ok(deniega(c[k]), `${k} debe denegarse y dio ${c[k]} (${JSON.stringify(c)})`);
    }
    assert.equal((await reg(devB, pB.sessionId)).status, 'pending', 'la sesión ajena no se tocó');
    assert.equal((await reg(devA, pA.sessionId)).status, 'running'); assert.equal(await res(pA.sessionId), null, 'ningún resultado indebido');
    await quest('A', 'recuperar');                                // control: el cierre legítimo sí funciona
    assert.equal((await reg(devA, pA.sessionId)).status, 'interrupted');
    await FB.svc.cancelarSesion(devB, pB.sessionId);
  });

  it('AISLAMIENTO entre clínicos y dispositivos: el clínico B no puede publicar ni cancelar en la Quest de A; la Quest B no ve la sesión de A', async () => {
    const pA = await pub(FA, 'p1', devA);
    await assert.rejects(pub(FB, 'p1', devA), (e) => e.codigo === 'dispositivo_no_vinculado' || e.codigo === 'permiso_denegado' || e.code === 'permission-denied');
    await assert.rejects(FB.svc.cancelarSesion(devA, pA.sessionId), (e) => e.codigo === 'permiso_denegado' || e.codigo === 'sesion_inexistente' || e.code === 'permission-denied');
    assert.equal((await reg(devA, pA.sessionId)).status, 'pending');
    const lb = (await quest('B', 'leer')).json; assert.notEqual(lb.config?.sessionId, pA.sessionId, 'la Quest B no recibe la sesión de A');
    await FA.svc.cancelarSesion(devA, pA.sessionId);
  });

  it('REVOCACIÓN: tras revocar la Quest ya no lee ni inicia sesiones (desvinculada)', async () => {
    const pB = await pub(FB, 'p3', devB);
    await FB.svc.revocarDispositivo(devB);
    const l = (await quest('B', 'leer')).json;
    assert.ok(['desvinculado', 'sin_sesion', 'invalida'].includes(l.estado) && l.estado !== 'disponible', JSON.stringify(l));
    assert.notEqual((await reg(devB, pB.sessionId)).status, 'running');
  });

  it('PACIENTE DESACTIVADO: la web cancela las pendientes y la Quest no las inicia; no se puede publicar para un inactivo', async () => {
    const p = await pub(FA, 'p2', devA);
    const { desactivarPaciente } = await import(pathToFileURL(join(root, 'app', 'domain', 'patientArchive.ts')).href);
    const r = await desactivarPaciente({ db: FA.db, pacienteId: 'p2', uid: FA.uid });
    assert.deepEqual(r.sesionesCanceladas, [`${devA}/${p.sessionId}`]);
    const j = (await quest('A', 'jugar')).json; assert.equal(j.estado, 'no_disponible');
    await assert.rejects(pub(FA, 'p2', devA), (e) => e.codigo === 'paciente_inactivo');
  });

  // ------------------------------------------------------------ concurrencia
  it('CARRERA publicación/cancelación/inicio (8 rondas, Quest real): exactamente uno gana y el estado final es coherente', async () => {
    let gInicio = 0, gCancel = 0;
    for (let k = 0; k < 8; k++) {
      const p = await pub(FA, 'p1', devA);
      const [q, c] = await Promise.allSettled([quest('A', 'jugar', ['--gemas=2']), FA.svc.cancelarSesion(devA, p.sessionId)]);
      const rg = await reg(devA, p.sessionId); const s = await res(p.sessionId);
      if (rg.status === 'cancelled') { gCancel++; assert.equal(c.status, 'fulfilled'); assert.equal(s, null, `ronda ${k}: cancelada pero con resultado`); assert.equal(rg.iniciadaEn, undefined); }
      else { gInicio++; assert.equal(c.status, 'rejected', `ronda ${k}: inició y la cancelación también "ganó"`); assert.ok(['completed', 'running'].includes(rg.status), rg.status);
        if (rg.status === 'completed') assert.ok(s, `ronda ${k}: completada sin resultado`); }
      if (rg.status === 'running') await quest('A', 'recuperar');   // limpieza
    }
    assert.equal(gInicio + gCancel, 8);
    console.log(`# carrera: gana inicio=${gInicio} gana cancelación=${gCancel}`);
  });

  // ------------------------------------------------------------ D1 (límite CONOCIDO, no validado)
  it('D1 — BLOQUEANTE PARA USO CLÍNICO REAL (documenta el límite, NO lo valida): cualquier clínico puede listar los resultados y pacientes de otro', async () => {
    const todos = await getDocs(collection(FB.db, 'sesiones'));
    const pacs = await getDocs(collection(FB.db, 'pacientes'));
    assert.ok(todos.size > 0 && pacs.size > 0, 'el clínico B ve resultados y pacientes de todos: SIN aislamiento entre clínicas (D1 pendiente)');
  });
});
