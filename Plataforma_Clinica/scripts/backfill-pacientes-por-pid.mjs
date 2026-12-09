// Backfill del índice pacientesPorPid/{pid} = { pacienteId, creadoEn } para pacientes con pid anterior al índice (Fase 5).
//
// SEGURIDAD POR CONSTRUCCIÓN (aprobado por el autor: solo preparación, probado con datos sintéticos en emulador):
//   - DRY-RUN por defecto: sin --apply NO se escribe nada; solo se imprime el informe de lo que haría.
//   - Solo contra EMULADOR LOCAL: aborta (código 1) salvo que FIRESTORE_EMULATOR_HOST apunte a 127.0.0.1/localhost y todo
//     projectId empiece por "demo-". Un proyecto demo REMOTO también se rechaza: ejecutar contra Firebase real o remoto
//     exige nueva autorización del autor y cambiar este script a propósito. Rechaza GOOGLE_APPLICATION_CREDENTIALS.
//   - NO SOBRESCRIBE: cada alta es create() (falla si el documento existe). Un índice ya existente se respeta.
//   - TODO O NADA ante conflictos: si el plan contiene CUALQUIER conflicto (pid duplicado, pid inválido, identidad incompleta,
//     índice que apunta a otro paciente o huérfano), --apply se niega a escribir (código 2). Se corrige a mano y se reejecuta.
//   - REEJECUTABLE: lo ya creado se detecta como "ya existe" y se salta; ejecutar dos veces deja el mismo estado.
//   - Pacientes SIN pid (legados) se saltan: reciben identidad + índice de forma perezosa por patientIdentity.ts.
//   - El índice es independiente del estado del paciente (activo, inactivo y archivado se indexan igual).
//
// Uso (emuladores arrancados):
//   node scripts/backfill-pacientes-por-pid.mjs                  informe (dry-run)
//   node scripts/backfill-pacientes-por-pid.mjs --apply          escribe (solo si no hay conflictos)
import { pathToFileURL } from 'node:url';

const RE_PID = /^[A-Za-z0-9_-]{22}$/;
const LOCAL = new Set(['127.0.0.1', 'localhost']);

/** PURA. Devuelve { ok: true, projectId } o { ok: false, motivo }. */
export function comprobarEntorno(env, projectIdArg) {
  const host = env.FIRESTORE_EMULATOR_HOST;
  if (!host) return { ok: false, motivo: 'falta FIRESTORE_EMULATOR_HOST: este script solo se ejecuta contra el emulador local.' };
  const m = /^([^:/\s]+):(\d{1,5})$/.exec(host);
  if (!m || !LOCAL.has(m[1])) return { ok: false, motivo: `FIRESTORE_EMULATOR_HOST="${host}" no es 127.0.0.1:<puerto> ni localhost:<puerto>.` };
  if (env.GOOGLE_APPLICATION_CREDENTIALS) return { ok: false, motivo: 'GOOGLE_APPLICATION_CREDENTIALS está definida: se rechazan credenciales reales.' };
  for (const v of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'SEED_PROJECT_ID']) {
    if (env[v] && !env[v].startsWith('demo-')) return { ok: false, motivo: `${v}="${env[v]}" no empieza por "demo-".` };
  }
  const projectId = projectIdArg ?? env.SEED_PROJECT_ID ?? env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT ?? 'demo-tfg-vr';
  if (!projectId.startsWith('demo-')) return { ok: false, motivo: `projectId "${projectId}" no empieza por "demo-".` };
  return { ok: true, projectId };
}

/**
 * PURA. pacientes: [{ id, data }]; indice: [{ pid, pacienteId }] (entradas existentes).
 * Devuelve { crear, yaExisten, sinPid, conflictos }. No toca nada.
 */
export function planificar(pacientes, indice) {
  const crear = [], yaExisten = [], sinPid = [], conflictos = [];
  const porId = new Map(pacientes.map((p) => [p.id, p]));
  const idx = new Map(indice.map((e) => [e.pid, e]));

  // pids presentes (para detectar duplicados)
  const duenos = new Map();
  for (const p of pacientes) {
    const pid = p.data?.pid;
    if (pid === undefined || pid === null) continue;
    if (typeof pid === 'string' && pid.length > 0) {
      if (!duenos.has(pid)) duenos.set(pid, []);
      duenos.get(pid).push(p.id);
    }
  }
  const duplicados = new Set([...duenos].filter(([, ids]) => ids.length > 1).map(([pid]) => pid));
  for (const pid of duplicados) conflictos.push({ tipo: 'pid_duplicado', pid, pacientes: duenos.get(pid).slice().sort() });

  for (const p of [...pacientes].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const d = p.data ?? {};
    if (d.pid === undefined || d.pid === null) { sinPid.push(p.id); continue; }
    if (typeof d.pid !== 'string' || !RE_PID.test(d.pid)) { conflictos.push({ tipo: 'pid_invalido', pacienteId: p.id }); continue; }
    if (duplicados.has(d.pid)) continue; // ya informado como pid_duplicado
    if (typeof d.alias !== 'string' || !Number.isInteger(d.aliasNum)) { conflictos.push({ tipo: 'identidad_incompleta', pacienteId: p.id, pid: d.pid }); continue; }
    const e = idx.get(d.pid);
    if (!e) crear.push({ pid: d.pid, pacienteId: p.id });
    else if (e.pacienteId === p.id) yaExisten.push({ pid: d.pid, pacienteId: p.id });
    else conflictos.push({ tipo: 'indice_apunta_a_otro', pid: d.pid, pacienteId: p.id, indiceApuntaA: e.pacienteId });
  }
  // entradas del índice que no corresponden a ningún paciente con ese pid
  for (const e of indice) {
    const p = porId.get(e.pacienteId);
    if (!p) conflictos.push({ tipo: 'indice_huerfano_sin_paciente', pid: e.pid, indiceApuntaA: e.pacienteId });
    else if (p.data?.pid !== e.pid && !conflictos.some((c) => c.tipo === 'indice_apunta_a_otro' && c.pid === e.pid)) {
      conflictos.push({ tipo: 'indice_pid_distinto', pid: e.pid, indiceApuntaA: e.pacienteId });
    }
  }
  return { crear, yaExisten, sinPid, conflictos };
}

/** Informe legible. No incluye nombres ni datos clínicos: solo ids de documento y pids opacos. */
export function formatearInforme(plan, { apply, projectId }) {
  const l = [];
  l.push(`Backfill pacientesPorPid — proyecto ${projectId} — modo ${apply ? 'APPLY (escribe)' : 'DRY-RUN (no escribe)'}`);
  l.push(`  crearía:        ${plan.crear.length}`);
  l.push(`  ya existen:     ${plan.yaExisten.length}`);
  l.push(`  sin pid (omitidos, identidad perezosa): ${plan.sinPid.length}`);
  l.push(`  CONFLICTOS:     ${plan.conflictos.length}`);
  for (const c of plan.conflictos) l.push(`    - ${c.tipo}: ${JSON.stringify({ ...c, tipo: undefined })}`);
  for (const c of plan.crear) l.push(`  + pacientesPorPid/${c.pid} -> pacientes/${c.pacienteId}`);
  if (plan.conflictos.length > 0) l.push(apply ? '  RESULTADO: --apply RECHAZADO por conflictos; no se ha escrito nada.' : '  Con conflictos, --apply se negará a escribir.');
  return l.join('\n');
}

/**
 * Lee, planifica y (solo si apply y sin conflictos) escribe con create(). `db` es un Firestore de firebase-admin.
 * Devuelve { plan, informe, escritos, saltados, rechazado }.
 */
export async function ejecutarBackfill({ db, apply = false, projectId = 'demo-tfg-vr', FieldValue }) {
  const [sp, si] = await Promise.all([db.collection('pacientes').get(), db.collection('pacientesPorPid').get()]);
  const pacientes = sp.docs.map((d) => ({ id: d.id, data: d.data() }));
  const indice = si.docs.map((d) => ({ pid: d.id, pacienteId: d.data().pacienteId }));
  const plan = planificar(pacientes, indice);
  const informe = formatearInforme(plan, { apply, projectId });
  let escritos = 0, saltados = 0;
  const rechazado = apply && plan.conflictos.length > 0;
  if (apply && !rechazado) {
    for (const c of plan.crear) {
      try {
        await db.doc(`pacientesPorPid/${c.pid}`).create({ pacienteId: c.pacienteId, creadoEn: FieldValue.serverTimestamp() });
        escritos++;
      } catch (e) {
        if (e?.code === 6 || /ALREADY_EXISTS/i.test(String(e?.message))) saltados++; // alguien lo creó entre la lectura y el alta: se respeta
        else throw e;
      }
    }
  }
  return { plan, informe, escritos, saltados, rechazado };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const i = args.indexOf('--project');
  const e = comprobarEntorno(process.env, i >= 0 ? args[i + 1] : undefined);
  if (!e.ok) {
    console.error(`[backfill] ABORTADO: ${e.motivo}`);
    console.error('[backfill] Solo se ejecuta contra emuladores locales con projectId "demo-*". Firebase real o remoto requiere nueva autorización.');
    process.exit(1);
  }
  const { initializeApp } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  initializeApp({ projectId: e.projectId });
  const r = await ejecutarBackfill({ db: getFirestore(), apply, projectId: e.projectId, FieldValue });
  console.log(r.informe);
  if (apply && !r.rechazado) console.log(`  escritos: ${r.escritos}, saltados (ya existían): ${r.saltados}`);
  process.exit(r.rechazado ? 2 : 0);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => { console.error('[backfill] ERROR:', err?.message ?? err); process.exit(1); });
}
