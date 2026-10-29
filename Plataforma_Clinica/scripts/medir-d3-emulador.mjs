// Medición D-3 (Fase 5). Ejecutar SOLO contra un emulador local aislado, con puertos propios, p. ej.:
//   RULES_FILE=firestore.rules.next firebase emulators:exec --config <cfg con auth 19099 y firestore 18080> --only firestore,auth --project demo-tfg-vr "node scripts/medir-d3-emulador.mjs"
// Carga variantes de las reglas EN MEMORIA (no modifica firestore.rules.next). Aborta si los hosts no son 127.0.0.1.
// AVISO: PISA las reglas y BORRA todos los datos del emulador al que apunte. Usar solo en una instancia PROPIA y aislada, nunca
// junto a otras suites ni al emulador de desarrollo. Exige ALLOW_D3_MEDICION=1 y RULES_FILE.
// MEDICIÓN D-3 (emulador aislado, datos sintéticos, REST puro como la Quest). No toca el repo ni las reglas versionadas:
// carga variantes de firestore.rules.next EN MEMORIA vía la API del emulador.
import { readFileSync } from 'node:fs';
const FS = process.env.FIRESTORE_EMULATOR_HOST, AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (process.env.ALLOW_D3_MEDICION !== '1') throw new Error('falta ALLOW_D3_MEDICION=1 (el script pisa reglas y borra datos del emulador)');
if (!process.env.RULES_FILE) throw new Error('falta RULES_FILE (ruta de firestore.rules.next)');
if (!/^127\.0\.0\.1:\d+$/.test(FS ?? '') || !/^127\.0\.0\.1:\d+$/.test(AUTH ?? '')) throw new Error('solo emulador local');
const P = 'demo-tfg-vr';
const BASE = readFileSync(process.env.RULES_FILE, 'utf8').replace(/\r\n/g, '\n');
const DOCS = `http://${FS}/v1/projects/${P}/databases/(default)/documents`;
const MIN = 60000;

// ---------- variantes de reglas
const INIT_A = "              && get(curRuta()).data.sessionId == sid)\n          // propietario: marca como 'vencida'";
if (!BASE.includes(INIT_A)) throw new Error('no encuentro la rama de inicio');
const conB = BASE.replace(INIT_A, "              && get(curRuta()).data.sessionId == sid\n              && pidPublicable(resource.data.patientId, resource.data.patientAlias))\n          // propietario: marca como 'vencida'");
const pad = (src, k) => {
  if (k === 0) return src;
  const ex = Array.from({ length: k }, (_, i) => `&& exists(/databases/$(database)/documents/pad/p${i})`).join(' ');
  return src.replace("              && get(curRuta()).data.sessionId == sid", `              && get(curRuta()).data.sessionId == sid ${ex}`);
};
async function setRules(content) {
  const r = await fetch(`http://${FS}/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  if (!r.ok) throw new Error('setRules ' + r.status + await r.text());
}
// ---------- REST
const val = (v) => v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === 'string' ? { stringValue: v } : Number.isInteger(v) ? { integerValue: String(v) } : { booleanValue: !!v };
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const admin = async (path, data) => { const r = await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ fields: fields(data) }) }); if (!r.ok) throw new Error('admin ' + path + ' ' + r.status + await r.text()); };
const limpiar = () => fetch(`http://${FS}/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
const anon = async () => { const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"returnSecureToken":true}' }); const j = await r.json(); return { uid: j.localId, token: j.idToken }; };
const get = async (path, token) => { const r = await fetch(`${DOCS}/${path}`, { headers: { authorization: `Bearer ${token}` } }); return { st: r.status, j: await r.json() }; };
const res = (x) => `${x.st}${x.st === 200 ? '' : ' ' + (x.j?.error?.status ?? '')}`;
const commitInit = async (token, dev, sid, { exists, transform = true, status = 'running' } = {}) => {
  const name = `projects/${P}/databases/(default)/documents/dispositivos/${dev}/sesiones_registro/${sid}`;
  const w = { update: { name, fields: fields({ status }) }, updateMask: { fieldPaths: transform ? ['status', 'iniciadaEn'] : ['status'] } };
  if (transform) w.updateTransforms = [{ fieldPath: 'iniciadaEn', setToServerValue: 'REQUEST_TIME' }];
  if (exists !== undefined) w.currentDocument = { exists };
  const r = await fetch(`http://${FS}/v1/projects/${P}/databases/(default)/documents:commit`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ writes: [w] }) });
  return { st: r.status, j: await r.json() };
};
const patchPlain = async (token, dev, sid, body, mask) => {
  const q = mask.map((m) => `updateMask.fieldPaths=${m}`).join('&');
  const r = await fetch(`${DOCS}/dispositivos/${dev}/sesiones_registro/${sid}?${q}`, { method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields: fields(body) }) });
  return { st: r.status, j: await r.json() };
};
// ---------- mundo sintético
const SID = 'sidAAAAAAAAAAAAAAAAAAA';
const PID = 'pid' + '1'.padStart(19, 'x');
async function mundo({ pac = 'activo', disp = 'vinculado', reg = 'pending', venceMin = 15, conIndice = true, conCurrent = true, regExiste = true, aliasReg = 'P-001', sidCurrent = SID } = {}) {
  await limpiar();
  const q = await anon();
  await admin('usuarios/clin', { rol: 'fisioterapeuta' });
  await admin(`dispositivos/${q.uid}`, { estado: disp, ownerUid: 'clin', codigoActual: 'ABCDEFGH', creadoEn: new Date() });
  await admin('pacientes/pac1', { name: 'SINT', status: pac, pid: PID, alias: 'P-001', aliasNum: 1 });
  if (conIndice) await admin(`pacientesPorPid/${PID}`, { pacienteId: 'pac1', creadoEn: new Date() });
  const v = new Date(Date.now() + venceMin * MIN);
  if (regExiste) await admin(`dispositivos/${q.uid}/sesiones_registro/${SID}`, { sessionId: SID, patientId: PID, patientAlias: aliasReg, gameId: 'gems', duration: 600, difficulty: 'F', therapySide: 'D', sessionType: 'R', deviceUid: q.uid, ownerUid: 'clin', publicadaEn: new Date(Date.now() - MIN), venceEn: v, status: reg });
  if (conCurrent) await admin(`dispositivos/${q.uid}/sesion_activa/current`, { sessionId: sidCurrent, publicadaEn: new Date(Date.now() - MIN), venceEn: v });
  for (let i = 0; i < 12; i++) await admin(`pad/p${i}`, { x: 1 });
  return q;
}
const out = [];
const log = (s) => { out.push(s); console.log(s); };

// =============== 1. PATCH/commit sobre documento inexistente
await setRules(BASE);
log('=== 1. DOCUMENTO INEXISTENTE (reglas actuales, Quest vinculada, current apunta al sid) ===');
{
  const q = await mundo({ regExiste: false });
  log(`commit REQUEST_TIME sin precondición        -> ${res(await commitInit(q.token, q.uid, SID))}`);
  log(`commit REQUEST_TIME exists=true             -> ${res(await commitInit(q.token, q.uid, SID, { exists: true }))}`);
  log(`PATCH plano {status} máscara status         -> ${res(await patchPlain(q.token, q.uid, SID, { status: 'running' }, ['status']))}`);
  const ex = await mundo();
  const a = await patchPlain(ex.token, ex.uid, SID, { status: 'running', iniciadaEn: new Date() }, ['status', 'iniciadaEn']);
  log(`PATCH plano con iniciadaEn=hora cliente, doc EXISTE y pending válido -> ${res(a)}  (la Quest DEBE usar :commit con REQUEST_TIME)`);
  // inexistente porque el id no existe pero current apunta a otro
  const q2 = await mundo({ regExiste: false, conCurrent: false });
  log(`commit sobre inexistente y SIN current       -> ${res(await commitInit(q2.token, q2.uid, SID))}`);
  const q3 = await mundo({ regExiste: false });
  const otro = 'sidBBBBBBBBBBBBBBBBBBB';
  log(`commit sobre sid ajeno (no existe)           -> ${res(await commitInit(q3.token, q3.uid, otro))}`);
  let net; try { await fetch('http://127.0.0.1:1/x'); } catch (e) { net = e.cause?.code ?? e.message; }
  log(`error de red (puerto muerto)                 -> excepción ${net} (no hay código HTTP: distinguible de 403/404)`);
}

// =============== 2/3. Escenarios de inicio: reglas actuales vs Opción B
const escenarios = [
  ['paciente activo', {}],
  ['paciente inactivo', { pac: 'inactivo' }],
  ['paciente archivado', { pac: 'archivado' }],
  ['sin índice (paciente antiguo)', { conIndice: false }],
  ['alias del registro distinto al del paciente', { aliasReg: 'P-002' }],
  ['sesión cancelada', { reg: 'cancelled' }],
  ['sesión ya running', { reg: 'running' }],
  ['sesión vencida (venceEn pasado, sigue pending)', { venceMin: -5 }],
  ['dispositivo revocado', { disp: 'revocado' }],
  ['dispositivo sin_vincular', { disp: 'sin_vincular' }],
  ['current apunta a otro sid', { sidCurrent: 'sidBBBBBBBBBBBBBBBBBBB' }],
  ['sin documento current', { conCurrent: false }],
];
for (const [titulo, reglas] of [['REGLAS ACTUALES', BASE], ['OPCIÓN B (pidPublicable en el inicio)', conB]]) {
  await setRules(reglas);
  log(`\n=== 2. INICIO pending->running con ${titulo} ===`);
  for (const [n, o] of escenarios) {
    const q = await mundo(o);
    const r = await commitInit(q.token, q.uid, SID);
    log(`${n.padEnd(52)} -> ${res(r)}`);
  }
  const q = await mundo();
  const malo = await commitInit(q.token, q.uid, SID, { transform: false });
  log(`${'cuerpo mal formado (sin REQUEST_TIME en iniciadaEn)'.padEnd(52)} -> ${res(malo)}`);
}

// =============== 3. Presupuesto de accesos por relleno (límite 10 documentos por evaluación)
log('\n=== 3. PRESUPUESTO: máximo de documentos EXTRA distintos que aún permiten un inicio válido (límite 10) ===');
for (const [titulo, src] of [['reglas actuales', BASE], ['Opción B', conB]]) {
  let maxK = -1;
  for (let k = 0; k <= 11; k++) {
    await setRules(pad(src, k));
    const q = await mundo();
    const r = await commitInit(q.token, q.uid, SID);
    if (r.st === 200) maxK = k; else break;
  }
  log(`${titulo.padEnd(16)} -> caben ${maxK} documentos extra => la regla consume ${10 - maxK} de 10 accesos`);
}

// =============== 4. Qué puede leer la Quest (diagnóstico)
await setRules(BASE);
log('\n=== 4. LECTURAS DE LA QUEST (reglas actuales) ===');
for (const [n, o] of [['vinculada, paciente activo', {}], ['vinculada, sesión cancelada', { reg: 'cancelled' }], ['REVOCADA', { disp: 'revocado' }], ['sin_vincular', { disp: 'sin_vincular' }]]) {
  const q = await mundo(o);
  const ajeno = await anon();
  await admin(`dispositivos/${ajeno.uid}`, { estado: 'vinculado', ownerUid: 'clin', codigoActual: 'ABCDEFGH', creadoEn: new Date() });
  const l = {
    'dispositivos/{yo}': await get(`dispositivos/${q.uid}`, q.token),
    'sesion_activa/current': await get(`dispositivos/${q.uid}/sesion_activa/current`, q.token),
    'sesiones_registro/{sid}': await get(`dispositivos/${q.uid}/sesiones_registro/${SID}`, q.token),
    'dispositivos/{otro}': await get(`dispositivos/${ajeno.uid}`, q.token),
    'pacientes/pac1': await get('pacientes/pac1', q.token),
    'pacientesPorPid/{pid}': await get(`pacientesPorPid/${PID}`, q.token),
  };
  log(`[${n}] ` + Object.entries(l).map(([k, v]) => `${k}=${res(v)}`).join(' | '));
}
log('Cabecera Date de una respuesta del servidor (emulador): ' + (await fetch(`${DOCS}/pad/p0`, { headers: { authorization: 'Bearer owner' } })).headers.get('date'));

// =============== 5. Carreras (REST puro de la Quest contra escrituras del propietario hechas como admin; ver también tests CARRERA)
await setRules(BASE);
log('\n=== 5. CARRERA inicio vs cancelación del propietario (reglas actuales, 12 rondas, Promise.all) ===');
let ganaInicio = 0, ganaCancel = 0, incoherente = 0;
for (let i = 0; i < 12; i++) {
  const q = await mundo();
  const owner = await (async () => { // propietario real: usuario con email verificado vía emulador Auth
    const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `c${i}@example.test`, password: 'Prueba-123456', returnSecureToken: true }) });
    const j = await r.json();
    await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: j.localId, emailVerified: true }) });
    const r2 = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `c${i}@example.test`, password: 'Prueba-123456', returnSecureToken: true }) });
    const j2 = await r2.json(); return { uid: j2.localId, token: j2.idToken };
  })();
  await admin(`usuarios/${owner.uid}`, { rol: 'fisioterapeuta' });
  await admin(`dispositivos/${q.uid}`, { estado: 'vinculado', ownerUid: owner.uid, codigoActual: 'ABCDEFGH', creadoEn: new Date() });
  await admin(`dispositivos/${q.uid}/sesiones_registro/${SID}`, { sessionId: SID, patientId: PID, patientAlias: 'P-001', gameId: 'gems', duration: 600, difficulty: 'F', therapySide: 'D', sessionType: 'R', deviceUid: q.uid, ownerUid: owner.uid, publicadaEn: new Date(Date.now() - MIN), venceEn: new Date(Date.now() + 15 * MIN), status: 'pending' });
  const cancelar = async () => {
    const name = `projects/${P}/databases/(default)/documents/dispositivos/${q.uid}/sesiones_registro/${SID}`;
    const r = await fetch(`http://${FS}/v1/projects/${P}/databases/(default)/documents:commit`, { method: 'POST', headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ writes: [{ update: { name, fields: fields({ status: 'cancelled', motivo: 'cancelada_por_web', cierrePor: owner.uid }) }, updateMask: { fieldPaths: ['status', 'motivo', 'cierrePor', 'finalizadaEn'] }, updateTransforms: [{ fieldPath: 'finalizadaEn', setToServerValue: 'REQUEST_TIME' }] }] }) });
    return { st: r.status, j: await r.json() };
  };
  const [a, b] = await Promise.all([commitInit(q.token, q.uid, SID), cancelar()]);
  const reg = (await get(`dispositivos/${q.uid}/sesiones_registro/${SID}`, 'owner')).j.fields?.status?.stringValue;
  if (a.st === 200 && b.st !== 200 && reg === 'running') ganaInicio++;
  else if (a.st !== 200 && b.st === 200 && reg === 'cancelled') ganaCancel++;
  else { incoherente++; log(`  ronda ${i}: inicio=${a.st} cancel=${b.st} final=${reg}`); }
}
log(`gana inicio=${ganaInicio} gana cancelación=${ganaCancel} incoherentes=${incoherente} (exactamente uno debe ganar)`);
