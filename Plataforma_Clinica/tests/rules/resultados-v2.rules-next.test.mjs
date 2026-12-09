// Contratos v2 de Vault y City + carreras cancelación/finalización, contra firestore.rules.next (NO desplegada).
// Solo emulador local (demo-tfg-vr), datos sintéticos. ESCRITA, SIN EJECUTAR.
// Doble función: (1) validar tipos, rangos, claves permitidas y coherencia entre contadores; (2) EVIDENCIA DEL PRESUPUESTO DE EXPRESIONES:
// los casos «resultado con TODAS las claves» deben aceptarse; si un validador superase el límite de expresiones por evaluación,
// esos casos serían denegados y fallarían (el emulador no muestra el contador, solo el rechazo).
import { describe, it, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';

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
const clin = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.invalid`, email_verified: true, firebase: { sign_in_provider: 'password' } }).firestore();
const seed = (fn) => env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore()); });
const MIN = 60_000;
const ts = (offsetMs) => Timestamp.fromMillis(Date.now() + offsetMs);

const SID = 'sidAAAAAAAAAAAAAAAAAAA';
const PID = 'pidxxxxxxxxxxxxxxxxxxx';
const regRef = (db, dev, sid) => doc(db, `dispositivos/${dev}/sesiones_registro/${sid}`);
const resRef = (db, sid) => doc(db, `sesiones/${sid}`);
const DEV = 'gafa-1';

beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'usuarios/clin-1'), { rol: 'fisioterapeuta' });
    await setDoc(doc(db, 'pacientes/pac-1'), { name: 'Sintetico', status: 'activo', pid: PID, alias: 'P-001', aliasNum: 1 });
    await setDoc(doc(db, `pacientesPorPid/${PID}`), { pacienteId: 'pac-1', creadoEn: Timestamp.now() });
    await setDoc(doc(db, `dispositivos/${DEV}`), { estado: 'vinculado', ownerUid: 'clin-1', codigoActual: 'AAAAAAAA', creadoEn: Timestamp.now() });
    await setDoc(doc(db, 'dispositivos/gafa-2'), { estado: 'vinculado', ownerUid: 'clin-1', codigoActual: 'AAAAAAAA', creadoEn: Timestamp.now() });
    await setDoc(doc(db, 'dispositivos/gafa-rev'), { estado: 'revocado', ownerUid: 'clin-1', codigoActual: 'AAAAAAAA', creadoEn: Timestamp.now() });
  });
});

const sembrar = (gameId, status = 'running', over = {}) => seed(async (db) => {
  await setDoc(regRef(db, DEV, SID), {
    sessionId: SID, patientId: PID, patientAlias: 'P-001', gameId, duration: 600, difficulty: 'Media', therapySide: 'Derecho',
    sessionType: 'Alcance', deviceUid: DEV, ownerUid: 'clin-1', publicadaEn: ts(-8 * MIN), venceEn: ts(12 * MIN),
    status, iniciadaEn: ts(-3 * MIN), ...over,
  });
});

const comun = (gameId, over = {}) => ({
  patientId: PID, sessionId: SID, deviceUid: DEV, gameId, duration: 150, score: 100, fromVR: true, notes: '', createdAt: serverTimestamp(),
  status: 'completed', durationUnit: 's', patientAlias: 'P-001', difficulty: 'Media', side: 'Derecho', sessionType: 'Alcance', ...over,
});
const vault = (over = {}) => comun('vault_escape', {
  lasers_dodged: 7, laser_hits: 3, lasers_total: 10,
  presented_h_high: 3, presented_h_mid: 2, presented_h_low: 2, presented_v_left: 2, presented_v_right: 1, presented_diag: 1,
  hits_h_high: 1, hits_h_mid: 1, hits_h_low: 0, hits_v_left: 1, hits_v_right: 0, hits_diag: 0, ...over,
});
const vaultTodo = () => vault({ dodge_rate_percentage: 70, idx_motor_control: 55 });
const city = (over = {}) => comun('urban_attention_quest', {
  targets_collected: 8, total_targets: 12, sequence_errors: 2, left_side_targets: 5, right_side_targets: 3, completion_percentage: 66.6, ...over,
});
const cityTodo = () => city({
  accuracy: 80, asymmetry_percentage: 25, avg_target_interval: 9.5, left_avg_interval: 8.1, right_avg_interval: 11.2,
  cervical_rom_left: 40, cervical_rom_right: 35, cervical_rom_extension: 20, cervical_rom_flexion: 15,
  idx_spatial_awareness: 60, idx_orientation: 70, idx_cervical_mobility: 65, idx_visual_search: 55,
});

// cierre atómico de la Quest: resultado + registro en un batch
async function cierra(res, { status = 'completed', motivo, sinResultado = false, reg = {} } = {}) {
  const db = gafa(DEV);
  const b = writeBatch(db);
  if (!sinResultado) b.set(resRef(db, SID), { ...res, status });
  const cambios = { status, finalizadaEn: serverTimestamp(), tardio: false, ...(sinResultado ? {} : { resultadoEn: serverTimestamp() }), ...reg };
  if (status === 'interrupted') cambios.motivo = motivo ?? 'abandono';
  b.update(regRef(db, DEV, SID), cambios);
  return b.commit();
}

describe('Vault v2: contadores de eventos por tipo de láser', () => {
  beforeEach(() => sembrar('vault_escape'));
  it('resultado válido (obligatorias)', async () => { await ok(cierra(vault())); });
  it('resultado con TODAS las claves (opcionales incluidas): evidencia de presupuesto de expresiones', async () => { await ok(cierra(vaultTodo())); });
  it('interrumpido por el paciente con parcial: aceptado', async () => { await ok(cierra(vault(), { status: 'interrupted', motivo: 'abandono' })); });
  it('opcionales ausentes: aceptado (no se exige un 0 supuesto)', async () => { await ok(cierra(vault())); });
  it('lasers_total distinto de esquivados + toques: denegado', async () => { await ko(cierra(vault({ lasers_total: 11 }))); });
  it('toques por tipo que no suman laser_hits: denegado', async () => { await ko(cierra(vault({ hits_diag: 1 }))); });
  it('toques de un tipo > presentados de ese tipo: denegado', async () => { await ko(cierra(vault({ presented_h_mid: 0, hits_h_mid: 1 }))); });
  it('presentados totales < resueltos: denegado', async () => {
    await ko(cierra(vault({ presented_h_high: 1, presented_h_mid: 1, presented_h_low: 1, presented_v_left: 1, presented_v_right: 1, presented_diag: 1 })));
  });
  it('falta un contador por tipo: denegado', async () => { const v = vault(); delete v.hits_diag; await ko(cierra(v)); });
  it('claves del contrato antiguo de paneles / puntuaciones retiradas: denegadas', async () => {
    await ko(cierra(vault({ panels_collected: 3 })));
    await ko(cierra(vault({ flexibility_score: 70 })));
    await ko(cierra(vault({ motor_control_score: 70 })));
    await ko(cierra(vault({ avg_dodge_time: 3 })));
  });
  it('rangos y tipos: contador negativo, índice > 100, tasa string: denegados', async () => {
    await ko(cierra(vault({ presented_diag: -1 })));
    await ko(cierra(vault({ idx_motor_control: 101 })));
    await ko(cierra(vault({ dodge_rate_percentage: '70' })));
    await ko(cierra(vault({ dodge_rate_percentage: 100.5 })));
  });
  it('el resultado de Vault no cabe en una sesión de otro juego', async () => {
    await seed(async (db) => { await setDoc(regRef(db, DEV, SID), { sessionId: SID, patientId: PID, patientAlias: 'P-001', gameId: 'gems', duration: 600, difficulty: 'Media', therapySide: 'Derecho', sessionType: 'Alcance', deviceUid: DEV, ownerUid: 'clin-1', publicadaEn: ts(-8 * MIN), venceEn: ts(12 * MIN), status: 'running', iniciadaEn: ts(-3 * MIN) }); });
    await ko(cierra(vault()));
  });
});

describe('City v2: claves planas, opcionales por medición', () => {
  beforeEach(() => sembrar('urban_attention_quest'));
  it('resultado válido (obligatorias)', async () => { await ok(cierra(city())); });
  it('resultado con TODAS las claves (opcionales incluidas): evidencia de presupuesto de expresiones', async () => { await ok(cierra(cityTodo())); });
  it('sin accuracy ni asimetría (sin eventos): aceptado', async () => { await ok(cierra(city({ targets_collected: 0, left_side_targets: 0, right_side_targets: 0, completion_percentage: 0 }))); });
  it('interrumpido con parcial: aceptado', async () => { await ok(cierra(cityTodo(), { status: 'interrupted', motivo: 'cancelada_por_web' })); });
  it('claves retiradas: neglect_score, cervical_rom_total, avg_reaction_time, anidados: denegadas', async () => {
    await ko(cierra(city({ neglect_score: 50 })));
    await ko(cierra(city({ cervical_rom_total: 100 })));
    await ko(cierra(city({ avg_reaction_time: 3 })));
    await ko(cierra(city({ cervical_rom_degrees: { rotation_left: 3 } })));
  });
  it('recogidas > totales: denegado', async () => { await ko(cierra(city({ targets_collected: 13 }))); });
  it('rangos y tipos: accuracy 101, grados > 360, intervalo negativo, string: denegados', async () => {
    await ko(cierra(city({ accuracy: 101 })));
    await ko(cierra(city({ cervical_rom_left: 361 })));
    await ko(cierra(city({ left_avg_interval: -1 })));
    await ko(cierra(city({ idx_orientation: '70' })));
  });
  it('falta una esencial (sequence_errors): denegado', async () => { const c = city(); delete c.sequence_errors; await ko(cierra(c)); });
});

describe('Carreras cancelación / finalización (estados sembrados; el servidor decide)', () => {
  it('cancel_requested y la Quest cierra COMPLETED con resultado: aceptado (el resultado honesto prevalece)', async () => {
    await sembrar('vault_escape', 'cancel_requested', { cancelSolicitadaEn: ts(-1 * MIN), cancelSolicitadaPor: 'clin-1' });
    await ok(cierra(vault()));
  });
  it('cancel_requested y la Quest cierra INTERRUPTED(cancelada_por_web) con parcial: aceptado', async () => {
    await sembrar('vault_escape', 'cancel_requested', { cancelSolicitadaEn: ts(-1 * MIN), cancelSolicitadaPor: 'clin-1' });
    await ok(cierra(vault(), { status: 'interrupted', motivo: 'cancelada_por_web' }));
  });
  it('registro ya CANCELLED por el profesional: la Quest ya no puede cerrarlo con resultado', async () => {
    await sembrar('vault_escape', 'cancelled', { finalizadaEn: ts(-1 * MIN), motivo: 'cancelada_por_web', cierrePor: 'clin-1' });
    await ko(cierra(vault()));
  });
  it('registro ya COMPLETED: un segundo cierre (otro resultado con el mismo sessionId) denegado', async () => {
    await sembrar('vault_escape');
    await ok(cierra(vault()));
    await ko(cierra(vault({ lasers_dodged: 8, lasers_total: 11 })));
  });
  it('cierre sin resultado con motivo (interrupción sin métricas): aceptado', async () => {
    await sembrar('urban_attention_quest');
    await ok(cierra(null, { status: 'interrupted', motivo: 'abandono', sinResultado: true }));
  });
  it('motivo fuera de la lista (visor_retirado): denegado hasta que las reglas lo admitan', async () => {
    await sembrar('urban_attention_quest');
    await ko(cierra(null, { status: 'interrupted', motivo: 'visor_retirado', sinResultado: true }));
  });
});

// ============================================================ pausedSeconds, endReason y tiempo de resolucion (campos opcionales)
describe('pausedSeconds, endReason y avg_laser_resolution_time', () => {
  beforeEach(() => sembrar('vault_escape'));
  it('pausedSeconds entero 0..86400: aceptado', async () => { await ok(cierra(vault({ pausedSeconds: 120 }))); });
  it('pausedSeconds negativo denegado', async () => { await ko(cierra(vault({ pausedSeconds: -1 }))); });
  it('pausedSeconds decimal denegado', async () => { await ko(cierra(vault({ pausedSeconds: 1.5 }))); });
  it('pausedSeconds string denegado', async () => { await ko(cierra(vault({ pausedSeconds: '5' }))); });
  it('pausedSeconds > 86400 denegado', async () => { await ko(cierra(vault({ pausedSeconds: 86401 }))); });
  it('endReason en un resultado COMPLETED: denegado', async () => { await ko(cierra(vault({ endReason: 'abandono' }))); });
  it('endReason coherente con el motivo del registro (interrupted/abandono): aceptado', async () => {
    await ok(cierra(vault({ endReason: 'abandono' }), { status: 'interrupted', motivo: 'abandono' }));
  });
  it('endReason distinto del motivo del registro: denegado', async () => {
    await ko(cierra(vault({ endReason: 'abandono' }), { status: 'interrupted', motivo: 'cancelada_por_web' }));
  });
  it('endReason fuera de la lista (visor_retirado): denegado', async () => {
    await ko(cierra(vault({ endReason: 'visor_retirado' }), { status: 'interrupted', motivo: 'abandono' }));
  });
  it('avg_laser_resolution_time dentro de 0..3600: aceptado', async () => { await ok(cierra(vault({ avg_laser_resolution_time: 2.4 }))); });
  it('avg_laser_resolution_time negativo denegado', async () => { await ko(cierra(vault({ avg_laser_resolution_time: -1 }))); });
  it('avg_laser_resolution_time > 3600 denegado', async () => { await ko(cierra(vault({ avg_laser_resolution_time: 3601 }))); });
});

// ============================================================ resultado TARDIO (camino de recuperacion) e aislamiento
const forzadoReg = (over = {}) => ({ status: 'interrupted', motivo: 'sin_respuesta', finalizadaEn: ts(-5 * MIN), cierrePor: 'clin-1', forzadoPor: 'clin-1',
  forzadoEn: ts(-5 * MIN), forzadoMotivo: 'Sin respuesta de la gafa', ...over });
// commit tardio: resultado + registro (solo resultadoEn y tardio, sin tocar status)
async function tardio(res, { reg = {} } = {}) {
  const db = gafa(DEV);
  const b = writeBatch(db);
  b.set(resRef(db, SID), res);
  b.update(regRef(db, DEV, SID), { resultadoEn: serverTimestamp(), tardio: true, ...reg });
  return b.commit();
}
const HORA = 3_600_000;

describe('D/E. Resultado tardio tras cierre forzado por el profesional (ventana de 24 h)', () => {
  it('D: a las 23 h del inicio: aceptado, el parcial conserva su status interrupted', async () => {
    await sembrar('vault_escape', 'interrupted', forzadoReg({ iniciadaEn: ts(-23 * HORA) }));
    await ok(tardio(vault({ status: 'interrupted', endReason: 'cancelada_por_web' })));
  });
  it('D: el resultado puede declarar completed (la partida termino sola mientras estaba sin red)', async () => {
    await sembrar('vault_escape', 'interrupted', forzadoReg({ iniciadaEn: ts(-23 * HORA) }));
    await ok(tardio(vault({ status: 'completed' })));
  });
  it('E: a las 25 h del inicio (mas duration): fuera de la ventana, denegado', async () => {
    await sembrar('vault_escape', 'interrupted', forzadoReg({ iniciadaEn: ts(-25 * HORA) }));
    await ko(tardio(vault({ status: 'interrupted' })));
  });
  it('un segundo tardio sobre el mismo registro (ya tiene resultadoEn): denegado; el resultado no se duplica', async () => {
    await sembrar('vault_escape', 'interrupted', forzadoReg({ iniciadaEn: ts(-2 * HORA) }));
    await ok(tardio(vault({ status: 'interrupted' })));
    await ko(tardio(vault({ status: 'interrupted', lasers_dodged: 8, lasers_total: 11 })));
  });
  it('el tardio no puede cambiar status ni el motivo del registro', async () => {
    await sembrar('vault_escape', 'interrupted', forzadoReg({ iniciadaEn: ts(-2 * HORA) }));
    await ko(tardio(vault({ status: 'interrupted' }), { reg: { status: 'completed' } }));
    await ko(tardio(vault({ status: 'interrupted' }), { reg: { motivo: 'abandono' } }));
  });
  it('el tardio exige tardio == true', async () => {
    await sembrar('vault_escape', 'interrupted', forzadoReg({ iniciadaEn: ts(-2 * HORA) }));
    await ko(tardio(vault({ status: 'interrupted' }), { reg: { tardio: false } }));
  });
  it('solo sobre registros cerrados a la fuerza: un interrupted/abandono no admite resultado despues', async () => {
    await sembrar('vault_escape', 'interrupted', { motivo: 'abandono', finalizadaEn: ts(-5 * MIN), iniciadaEn: ts(-2 * HORA) });
    await ko(tardio(vault({ status: 'interrupted' })));
  });
  it('un registro COMPLETED no admite un resultado tardio', async () => {
    await sembrar('vault_escape', 'completed', { finalizadaEn: ts(-5 * MIN), iniciadaEn: ts(-2 * HORA) });
    await ko(tardio(vault({ status: 'completed' })));
  });
  it('un registro CANCELLED (la sesion nunca empezo) no admite resultado', async () => {
    await sembrar('vault_escape', 'cancelled', { finalizadaEn: ts(-5 * MIN), motivo: 'cancelada_por_web', cierrePor: 'clin-1' });
    await ko(tardio(vault({ status: 'interrupted' })));
  });
});

describe('I. Aislamiento entre sesiones, pacientes y dispositivos', () => {
  beforeEach(() => sembrar('vault_escape'));
  it('otra gafa vinculada no puede escribir el resultado de la sesion de gafa-1', async () => {
    const db = gafa('gafa-2');
    const b = writeBatch(db);
    b.set(resRef(db, SID), vault({ deviceUid: 'gafa-2' }));
    b.update(regRef(db, 'gafa-2', SID), { status: 'completed', finalizadaEn: serverTimestamp(), tardio: false, resultadoEn: serverTimestamp() });
    await ko(b.commit());
  });
  it('deviceUid del resultado distinto del uid autenticado: denegado', async () => { await ko(cierra(vault({ deviceUid: 'gafa-2' }))); });
  it('patientId del resultado distinto del del registro: denegado', async () => { await ko(cierra(vault({ patientId: 'pidyyyyyyyyyyyyyyyyyyy' }))); });
  it('patientAlias distinto del del registro: denegado', async () => { await ko(cierra(vault({ patientAlias: 'P-002' }))); });
  it('gameId distinto del del registro: denegado', async () => { await ko(cierra(city())); });
  it('sessionId del resultado distinto del id del documento: denegado', async () => {
    const db = gafa(DEV);
    const b = writeBatch(db);
    b.set(resRef(db, SID), vault({ sessionId: 'sidZZZZZZZZZZZZZZZZZZZ' }));
    b.update(regRef(db, DEV, SID), { status: 'completed', finalizadaEn: serverTimestamp(), tardio: false, resultadoEn: serverTimestamp() });
    await ko(b.commit());
  });
  it('dispositivo revocado no escribe resultados', async () => {
    await seed(async (db) => { await setDoc(regRef(db, 'gafa-rev', SID), { sessionId: SID, patientId: PID, patientAlias: 'P-001', gameId: 'vault_escape', duration: 600, difficulty: 'Media', therapySide: 'Derecho', sessionType: 'Alcance', deviceUid: 'gafa-rev', ownerUid: 'clin-1', publicadaEn: ts(-8 * MIN), venceEn: ts(12 * MIN), status: 'running', iniciadaEn: ts(-3 * MIN) }); });
    const db = gafa('gafa-rev');
    const b = writeBatch(db);
    b.set(resRef(db, SID), vault({ deviceUid: 'gafa-rev' }));
    b.update(regRef(db, 'gafa-rev', SID), { status: 'completed', finalizadaEn: serverTimestamp(), tardio: false, resultadoEn: serverTimestamp() });
    await ko(b.commit());
  });
  it('el profesional no puede crear resultados (solo la gafa)', async () => {
    await ko(setDoc(resRef(clin('clin-1'), SID), vault({ createdAt: serverTimestamp() })));
  });
  it('un resultado existente no se puede sobrescribir ni editar sus metricas', async () => {
    await ok(cierra(vault()));
    await ko(updateDoc(resRef(clin('clin-1'), SID), { score: 999 }));
    await ko(setDoc(resRef(gafa(DEV), SID), vault()));
  });
});
