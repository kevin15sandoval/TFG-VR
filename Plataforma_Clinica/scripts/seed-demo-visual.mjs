// Siembra SINTÉTICA ADICIONAL para la validación visual (ejecutar DESPUÉS de seed-emulator.mjs). Solo emulador local.
// Da identidad (P-001 + pid + índice pacientesPorPid + contador) al primer paciente sintético y crea 2 resultados de Gemas
// para que Historial, Perfil y Resultados tengan datos. Aborta salvo emulador local (127.0.0.1/localhost) y proyecto "demo-*".
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const abortar = (m) => { console.error(`[seed-demo-visual] ABORTADO: ${m}`); process.exit(1); };
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!host || !/^(127\.0\.0\.1|localhost):\d{1,5}$/.test(host)) abortar(`FIRESTORE_EMULATOR_HOST="${host}" no es un emulador local.`);
if (process.env.GOOGLE_APPLICATION_CREDENTIALS) abortar('GOOGLE_APPLICATION_CREDENTIALS definida.');
for (const v of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) if (process.env[v] && !process.env[v].startsWith('demo-')) abortar(`${v} no empieza por "demo-".`);
const projectId = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT ?? 'demo-tfg-vr';
if (!projectId.startsWith('demo-')) abortar(`projectId "${projectId}" no empieza por "demo-".`);

initializeApp({ projectId });
const db = getFirestore();
const ID = 'paciente-sintetico-1';
const PID = 'DemoVisualPid_0000001A'; // 22 caracteres base64url, sintético
const ALIAS = 'P-001';

const p = await db.doc(`pacientes/${ID}`).get();
if (!p.exists) abortar('falta paciente-sintetico-1: ejecuta antes seed-emulator.mjs.');
if (p.data().pid && p.data().pid !== PID) abortar('el paciente ya tiene otro pid: no se toca.');

await db.doc(`pacientes/${ID}`).update({ pid: PID, alias: ALIAS, aliasNum: 1 });
await db.doc(`pacientesPorPid/${PID}`).set({ pacienteId: ID, creadoEn: Timestamp.now() });
await db.doc('config/aliasPacientes').set({ ultimo: 1, ultimoPacienteId: ID, actualizadoEn: Timestamp.now() });

const base = (sid, status, dur, score, offMin) => ({
  patientId: PID, patientAlias: ALIAS, sessionId: sid, deviceUid: 'dispositivo-sintetico', gameId: 'gems', duration: dur, score,
  fromVR: true, notes: '', status, durationUnit: 's', accuracy: 80, gemsNormal: 5, gemsGolden: 1, gemsGreen: 0, gemsPurple: 0,
  gemsRed: 0, gemsRedAvoided: 2, totalGems: 6, avgTimePerGem: 2.1, totalMovements: 6, movementsSummary: [],
  zonesWorked: { Alto: 1, Medio: 2, Lateral: 2, Bajo: 1 }, createdAt: Timestamp.fromMillis(Date.now() - offMin * 60_000),
});
await db.doc('sesiones/DemoVisualSesion000001').set(base('DemoVisualSesion000001', 'completed', 300, 120, 60 * 24));
await db.doc('sesiones/DemoVisualSesion000002').set(base('DemoVisualSesion000002', 'interrupted', 180, 70, 60));
console.log(`[seed-demo-visual] OK: ${ID} -> ${ALIAS}/${PID}, índice, contador y 2 resultados de Gemas (proyecto ${projectId}).`);
