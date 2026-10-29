// D-3 (Opción B) - pruebas de EMULADOR de la variante «inicio exige paciente activo», SIN cambiar firestore.rules.next:
// la variante se construye en memoria y se carga con la API del emulador; al terminar se RESTAURA la regla real.
// Demuestra (a) qué inicios bloquea, (b) que la Quest puede distinguir desvinculación, cancelada, vencida, sustituida y «no iniciable»
// con lecturas que las reglas le permiten, sin tratar todo 403 como desvinculación, y (c) las COTAS del oráculo 400/403 (1 bit, solo
// de su propia sesión pendiente). Incluye una implementación de REFERENCIA del diagnóstico para Codex (no es código de producto).
// Solo emulador local (demo-tfg-vr), datos sintéticos, REST puro con token anónimo REAL como la Quest.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FS = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const P = 'demo-tfg-vr';
const DOCS = `http://${FS}/v1/projects/${P}/databases/(default)/documents`;
const MIN = 60000;
const RULES_REAL = readFileSync(join(root, 'firestore.rules.next'), 'utf8').replace(/\r\n/g, '\n');
const INIT_ACTUAL = "              && get(curRuta()).data.sessionId == sid)\n          // propietario: marca como 'vencida'";
assert.ok(RULES_REAL.includes(INIT_ACTUAL), 'no encuentro la rama de inicio en firestore.rules.next: actualiza la prueba');
const RULES_B = RULES_REAL.replace(INIT_ACTUAL, "              && get(curRuta()).data.sessionId == sid\n              && pidPublicable(resource.data.patientId, resource.data.patientAlias))\n          // propietario: marca como 'vencida'");
const setRules = async (c) => { const r = await fetch(`http://${FS}/emulator/v1/projects/${P}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: c }] } }) }); assert.ok(r.ok, 'setRules ' + r.status); };

// ---------- REST
const val = (v) => v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === 'string' ? { stringValue: v } : Number.isInteger(v) ? { integerValue: String(v) } : { booleanValue: !!v };
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const admin = async (path, data) => { const r = await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ fields: fields(data) }) }); assert.ok(r.ok, 'admin ' + path + ' ' + r.status); };
const limpiar = () => fetch(`http://${FS}/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
const anon = async () => { const j = await (await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"returnSecureToken":true}' })).json(); return { uid: j.localId, token: j.idToken }; };
const get = async (path, token) => { try { const r = await fetch(`${DOCS}/${path}`, { headers: { authorization: `Bearer ${token}` } }); return { st: r.status, j: await r.json() }; } catch (e) { return { st: 0, j: null, red: true }; } };
const str = (d, k) => d?.fields?.[k]?.stringValue;
const tsMs = (d, k) => { const v = d?.fields?.[k]?.timestampValue; return v ? Date.parse(v) : null; };
const commitInicio = async (q, sid, { precondicionFalsa = false, transform = true } = {}) => {
  const name = `projects/${P}/databases/(default)/documents/dispositivos/${q.uid}/sesiones_registro/${sid}`;
  const w = { update: { name, fields: fields({ status: 'running' }) }, updateMask: { fieldPaths: transform ? ['status', 'iniciadaEn'] : ['status'] } };
  if (transform) w.updateTransforms = [{ fieldPath: 'iniciadaEn', setToServerValue: 'REQUEST_TIME' }];
  if (precondicionFalsa) w.currentDocument = { updateTime: '2000-01-01T00:00:00Z' };
  const r = await fetch(`http://${FS}/v1/projects/${P}/databases/(default)/documents:commit`, { method: 'POST', headers: { authorization: `Bearer ${q.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ writes: [w] }) });
  return { st: r.status, j: await r.json() };
};
const horaServidor = async (q) => {
  const base = `projects/${P}/databases/(default)/documents`;
  const r = await fetch(`http://${FS}/v1/${base}:batchGet`, { method: 'POST', headers: { authorization: `Bearer ${q.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ documents: [`${base}/dispositivos/${q.uid}`] }) });
  const j = await r.json(); return r.ok && j[0]?.readTime ? Date.parse(j[0].readTime) : null;
};

// ---------- REFERENCIA DE DIAGNÓSTICO PARA CODEX (solo lecturas permitidas a la Quest; se llama SOLO tras un 403 real)
async function diagnosticarFalloInicio(q, sid) {
  const d = await get(`dispositivos/${q.uid}`, q.token);
  if (d.red) return 'temporal';
  if (d.st !== 200) return 'inconcluso';                        // anomalía de autenticación: reintentar, NO desvincular
  if (str(d.j, 'estado') !== 'vinculado') return 'desvinculado';
  const c = await get(`dispositivos/${q.uid}/sesion_activa/current`, q.token);
  if (c.red) return 'temporal';
  if (c.st === 404) return 'sin_sesion';
  if (c.st !== 200) return 'inconcluso';                        // p. ej. se perdió el vínculo entre pasos: repetir desde el paso 1
  if (str(c.j, 'sessionId') !== sid) return 'sustituida';
  const r = await get(`dispositivos/${q.uid}/sesiones_registro/${sid}`, q.token);
  if (r.red) return 'temporal';
  if (r.st === 404) return 'inexistente';
  if (r.st !== 200) return 'inconcluso';
  const st = str(r.j, 'status');
  if (st === 'cancelled') return 'cancelada';
  if (st === 'vencida') return 'vencida';
  if (st === 'running' || st === 'cancel_requested') return 'ya_iniciada';
  if (st === 'completed' || st === 'interrupted') return 'terminada';
  const ahora = await horaServidor(q);
  if (ahora !== null && tsMs(r.j, 'venceEn') !== null && ahora >= tsMs(r.j, 'venceEn')) return 'vencida';
  return 'no_iniciable';                                        // pending vigente, vínculo intacto, current == sid: política del servidor (o cuerpo mal formado)
}

// ---------- mundo sintético
const SID = 'sidAAAAAAAAAAAAAAAAAAA', PID = 'pid' + '1'.padStart(19, 'x');
async function mundo({ pac = 'activo', disp = 'vinculado', reg = 'pending', venceMin = 15, conIndice = true, regExiste = true, aliasReg = 'P-001', sidCurrent = SID } = {}) {
  await limpiar();
  const q = await anon();
  await admin('usuarios/clin', { rol: 'fisioterapeuta' });
  await admin(`dispositivos/${q.uid}`, { estado: disp, ownerUid: 'clin', codigoActual: 'ABCDEFGH', creadoEn: new Date() });
  await admin('pacientes/pac1', { name: 'NOMBRE-SINTETICO-PRIVADO', initials: 'NS', age: 60, affectedSide: 'Derecho', lastSession: '', progress: 0, diagnosis: 'Dato sintetico', sessions: 0, status: pac, colorIdx: 1, notes: '', pid: PID, alias: 'P-001', aliasNum: 1 });
  if (conIndice) await admin(`pacientesPorPid/${PID}`, { pacienteId: 'pac1', creadoEn: new Date() });
  const v = new Date(Date.now() + venceMin * MIN);
  if (regExiste) await admin(`dispositivos/${q.uid}/sesiones_registro/${SID}`, { sessionId: SID, patientId: PID, patientAlias: aliasReg, gameId: 'gems', duration: 600, difficulty: 'F', therapySide: 'D', sessionType: 'R', deviceUid: q.uid, ownerUid: 'clin', publicadaEn: new Date(Date.now() - MIN), venceEn: v, status: reg });
  await admin(`dispositivos/${q.uid}/sesion_activa/current`, { sessionId: sidCurrent, publicadaEn: new Date(Date.now() - MIN), venceEn: v });
  return q;
}
const estadoReg = async (q) => str((await get(`dispositivos/${q.uid}/sesiones_registro/${SID}`, 'owner')).j, 'status');

describe('D-3 Opción B (variante en memoria; firestore.rules.next NO se modifica)', () => {
  before(async () => { await setRules(RULES_B); });
  after(async () => { await setRules(RULES_REAL); });

  it('control positivo: con paciente activo el inicio bien formado devuelve 200 y la sesión queda running', async () => {
    const q = await mundo(); const r = await commitInicio(q, SID);
    assert.equal(r.st, 200); assert.equal(await estadoReg(q), 'running');
  });

  const ESCENARIOS = [
    ['paciente inactivo', { pac: 'inactivo' }, 'no_iniciable'],
    ['paciente archivado', { pac: 'archivado' }, 'no_iniciable'],
    ['paciente antiguo sin índice', { conIndice: false }, 'no_iniciable'],
    ['alias del registro distinto', { aliasReg: 'P-002' }, 'no_iniciable'],
    ['sesión cancelada', { reg: 'cancelled' }, 'cancelada'],
    ['sesión ya running', { reg: 'running' }, 'ya_iniciada'],
    ['sesión completada', { reg: 'completed' }, 'terminada'],
    ['sesión marcada vencida', { reg: 'vencida' }, 'vencida'],
    ['pending cuyo plazo ya pasó (aún pending)', { venceMin: -5 }, 'vencida'],
    ['dispositivo revocado', { disp: 'revocado' }, 'desvinculado'],
    ['dispositivo sin vincular', { disp: 'sin_vincular' }, 'desvinculado'],
    ['current apunta a otra sesión (sustituida)', { sidCurrent: 'sidBBBBBBBBBBBBBBBBBBB' }, 'sustituida'],
    ['registro inexistente', { regExiste: false }, 'inexistente'],
  ];
  for (const [nombre, opts, esperado] of ESCENARIOS) {
    it(`inicio denegado y diagnóstico correcto: ${nombre} -> 403 y «${esperado}»`, async () => {
      const q = await mundo(opts);
      const r = await commitInicio(q, SID);
      assert.equal(r.st, 403, 'el inicio debe denegarse');
      if (opts.regExiste !== false) assert.equal(await estadoReg(q), opts.reg ?? 'pending', 'el estado no cambió (no se inició)');
      assert.equal(await diagnosticarFalloInicio(q, SID), esperado);
    });
  }

  it('«desvinculado» SOLO cuando el dispositivo lo está: ningún otro 403 se diagnostica como desvinculación', async () => {
    for (const [, opts, esperado] of ESCENARIOS) {
      const q = await mundo(opts);
      const d = await diagnosticarFalloInicio(q, SID);
      if (d === 'desvinculado') assert.ok(opts.disp === 'revocado' || opts.disp === 'sin_vincular', JSON.stringify(opts));
      else assert.notEqual(esperado, 'desvinculado');
    }
  });

  it('LÍMITE CONOCIDO: un cuerpo mal formado (sin REQUEST_TIME) con paciente ACTIVO se ve como «no_iniciable»: hace falta el control positivo del cliente', async () => {
    const q = await mundo();
    const r = await commitInicio(q, SID, { transform: false });
    assert.equal(r.st, 403);
    assert.equal(await diagnosticarFalloInicio(q, SID), 'no_iniciable', 'indistinguible por lecturas: Codex debe probar que su inicio bien formado funciona');
  });

  it('error de red durante el diagnóstico -> «temporal» (no se concluye nada)', async () => {
    const q = await mundo();
    const muerto = { ...q, uid: q.uid };
    const original = globalThis.fetch;
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    try { assert.equal(await diagnosticarFalloInicio(muerto, SID), 'temporal'); } finally { globalThis.fetch = original; }
  });

  // ------------------------------------------------------------------ COTAS DEL ORÁCULO
  it('ORÁCULO (existe, 1 bit): una precondición falsa da 400 con paciente activo y 403 con inactivo; la sesión nunca se inicia', async () => {
    for (const [pac, esperado] of [['activo', 400], ['inactivo', 403], ['archivado', 403]]) {
      const q = await mundo({ pac }); const r = await commitInicio(q, SID, { precondicionFalsa: true });
      assert.equal(r.st, esperado, pac); assert.equal(await estadoReg(q), 'pending', 'la sonda no gasta la sesión');
    }
  });
  it('COTA 1: inactivo, archivado, sin índice y alias distinto dan el MISMO 403 (no se distingue el motivo)', async () => {
    const vistos = new Set();
    for (const o of [{ pac: 'inactivo' }, { pac: 'archivado' }, { conIndice: false }, { aliasReg: 'P-002' }]) {
      const q = await mundo(o); const r = await commitInicio(q, SID, { precondicionFalsa: true });
      vistos.add(`${r.st}|${r.j?.error?.status}|${r.j?.error?.message}`);
    }
    assert.equal(vistos.size, 1, [...vistos].join(' // '));
  });
  it('COTA 2: fuera de pending el resultado NO depende del paciente (sin filtración sobre sesiones ya cerradas)', async () => {
    for (const reg of ['cancelled', 'running', 'completed']) {
      const a = await mundo({ reg, pac: 'activo' }); const ra = await commitInicio(a, SID, { precondicionFalsa: true });
      const i = await mundo({ reg, pac: 'inactivo' }); const ri = await commitInicio(i, SID, { precondicionFalsa: true });
      assert.equal(ra.st, ri.st, reg); assert.equal(ra.st, 403, reg);
    }
  });
  it('COTA 3: la Quest no puede crear registros ni cambiar patientId/alias, así que solo sondea el paciente de SU sesión pendiente', async () => {
    const q = await mundo();
    const base = `projects/${P}/databases/(default)/documents/dispositivos/${q.uid}/sesiones_registro`;
    const crear = await fetch(`http://${FS}/v1/projects/${P}/databases/(default)/documents:commit`, { method: 'POST', headers: { authorization: `Bearer ${q.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ writes: [{ update: { name: `${base}/sidCCCCCCCCCCCCCCCCCCC`, fields: fields({ sessionId: 'sidCCCCCCCCCCCCCCCCCCC', patientId: 'pid' + '9'.padStart(19, 'x'), patientAlias: 'P-009', gameId: 'gems', duration: 60, difficulty: 'F', therapySide: 'D', sessionType: 'R', deviceUid: q.uid, ownerUid: q.uid, status: 'pending' }) } }] }) });
    assert.equal(crear.status, 403, 'crear un registro para sondear otro pid');
    const name = `${base}/${SID}`;
    const cambiar = await fetch(`http://${FS}/v1/projects/${P}/databases/(default)/documents:commit`, { method: 'POST', headers: { authorization: `Bearer ${q.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ writes: [{ update: { name, fields: fields({ status: 'running', patientId: 'pid' + '9'.padStart(19, 'x') }) }, updateMask: { fieldPaths: ['status', 'patientId', 'iniciadaEn'] }, updateTransforms: [{ fieldPath: 'iniciadaEn', setToServerValue: 'REQUEST_TIME' }], currentDocument: { updateTime: '2000-01-01T00:00:00Z' } }] }) });
    assert.equal(cambiar.status, 403, 'cambiar patientId para sondear otro pid');
  });
  it('COTA 4: la Quest no puede leer pacientes ni el índice (solo el bit indirecto)', async () => {
    const q = await mundo({ pac: 'inactivo' });
    for (const p of ['pacientes/pac1', `pacientesPorPid/${PID}`, 'config/aliasPacientes']) assert.equal((await get(p, q.token)).st, 403, p);
  });
  it('COTA 5: tras revocar, el sondeo deja de funcionar (403 con cualquier paciente) y el diagnóstico lo explica con la lectura permitida', async () => {
    for (const pac of ['activo', 'inactivo']) {
      const q = await mundo({ pac, disp: 'revocado' });
      assert.equal((await commitInicio(q, SID, { precondicionFalsa: true })).st, 403, pac);
    }
    const q = await mundo({ disp: 'revocado' });
    assert.equal(await diagnosticarFalloInicio(q, SID), 'desvinculado');
  });
  it('COTA 6 (sin canales extra): los cuerpos de error COMPLETOS de los 403 son idénticos entre inactivo, archivado, sin índice y alias distinto', async () => {
    // Se compara DENTRO de cada clase de petición (con y sin precondición): el texto cambia con el tipo de petición, no con el paciente.
    for (const pre of [true, false]) {
      const cuerpos = new Set();
      for (const o of [{ pac: 'inactivo' }, { pac: 'archivado' }, { conIndice: false }, { aliasReg: 'P-002' }]) {
        const q = await mundo(o); const r = await commitInicio(q, SID, { precondicionFalsa: pre }); assert.equal(r.st, 403); cuerpos.add(JSON.stringify(r.j));
      }
      assert.equal(cuerpos.size, 1, `precondición falsa=${pre}: ` + [...cuerpos].join(' // '));
    }
  });
  it('COTA 7: repetir la sonda 50 veces sobre la misma pendiente no altera el registro (la sonda no gasta la sesión)', async () => {
    const q = await mundo(); const antes = await get(`dispositivos/${q.uid}/sesiones_registro/${SID}`, 'owner');
    for (let i = 0; i < 50; i++) assert.equal((await commitInicio(q, SID, { precondicionFalsa: true })).st, 400);
    const despues = await get(`dispositivos/${q.uid}/sesiones_registro/${SID}`, 'owner');
    assert.equal(despues.j.updateTime, antes.j.updateTime); assert.equal(str(despues.j, 'status'), 'pending');
  });
  it('CARRERA inicio vs desactivación (B, 15 rondas, Promise.all): si el inicio gana, su hora es ANTERIOR a la desactivación; si pierde, 403; nunca un inicio posterior', async () => {
    let gInicio = 0, gDesactivar = 0;
    for (let i = 0; i < 15; i++) {
      const q = await mundo();
      // propietario real: usuario con correo verificado (Auth emulator)
      const em = `d3c${i}${Date.now()}@example.test`;
      const su = await (await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: em, password: 'Prueba-123456', returnSecureToken: true }) })).json();
      await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: su.localId, emailVerified: true }) });
      const si = await (await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: em, password: 'Prueba-123456', returnSecureToken: true }) })).json();
      await admin(`usuarios/${si.localId}`, { rol: 'fisioterapeuta' });
      const desactivar = () => fetch(`http://${FS}/v1/projects/${P}/databases/(default)/documents:commit`, { method: 'POST', headers: { authorization: `Bearer ${si.idToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ writes: [{ update: { name: `projects/${P}/databases/(default)/documents/pacientes/pac1`, fields: fields({ status: 'inactivo' }) }, updateMask: { fieldPaths: ['status', 'updatedAt'] }, updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }] }] }) });
      const [a, b] = await Promise.all([commitInicio(q, SID), desactivar()]);
      assert.equal(b.status, 200, 'la desactivación del propietario es válida');
      const reg = (await get(`dispositivos/${q.uid}/sesiones_registro/${SID}`, 'owner')).j, pa = (await get('pacientes/pac1', 'owner')).j;
      if (a.st === 200) { gInicio++; assert.ok(tsMs(reg, 'iniciadaEn') <= Date.parse(pa.updateTime) + 1, `inicio posterior a la desactivación en la ronda ${i}`); }
      else { gDesactivar++; assert.equal(a.st, 403); assert.equal(str(reg, 'status'), 'pending'); }
    }
    assert.equal(gInicio + gDesactivar, 15);
  });
  it('REGRESIÓN: con la regla REAL (sin Opción B) la Quest inicia la sesión de un paciente inactivo (hueco que B cierra)', async () => {
    await setRules(RULES_REAL);
    try { const q = await mundo({ pac: 'inactivo' }); assert.equal((await commitInicio(q, SID)).st, 200); }
    finally { await setRules(RULES_B); }
  });
});
