// ─── CAPA DE DATOS — FIRESTORE ────────────────────────────────────────────────
// Todas las operaciones CRUD contra Firebase Firestore.
// Colecciones:  "pacientes",  "sesiones",  "sesion_activa"

import {
  collection, doc, addDoc, updateDoc, deleteDoc, setDoc,
  onSnapshot, query, orderBy, serverTimestamp,
  Timestamp, writeBatch, getDocs, where, limit,
} from "firebase/firestore";
import { db, auth } from "./firebase";
import { archivarPaciente, desactivarPaciente } from "./patientArchive";
import { exigirPacienteActivo } from "./patientIdentity";
import { sortRawSessionsDesc } from "./utils/sessionHistory";
import type { Patient, SessionRecord, SessionConfig } from "./types";

// Re-exportar db para uso externo
export { db };

// ── Colecciones ───────────────────────────────────────────────────────────────

const COL_PATIENTS       = "pacientes";
const COL_SESSIONS       = "sesiones";
const COL_ACTIVE_SESSION = "sesion_activa";   // Godot lee esto al arrancar

// ── PACIENTES ─────────────────────────────────────────────────────────────────

/** Suscripción en tiempo real a todos los pacientes ordenados por nombre */
export function subscribePatients(cb: (patients: Patient[]) => void) {
  const q = query(collection(db, COL_PATIENTS), orderBy("name"));
  return onSnapshot(q, snap => {
    const patients = snap.docs.map(d => ({ ...(d.data() as Omit<Patient, "id">), id: d.id } as unknown as Patient));
    cb(patients);
  });
}

/** Añadir paciente nuevo */
export async function addPatient(data: Omit<Patient, "id">) {
  return addDoc(collection(db, COL_PATIENTS), {
    ...data,
    createdAt: serverTimestamp(),
  });
}

/** Editar paciente existente */
export async function updatePatient(id: string, data: Partial<Omit<Patient, "id">>) {
  return updateDoc(doc(db, COL_PATIENTS, String(id)), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

/**
 * Archivar paciente (PR5c-3c). Sustituye al borrado en cascada: el paciente y TODAS sus sesiones se conservan;
 * solo cambia status -> 'archivado' (+ archivadoEn/archivadoPor). Ver app/patientArchive.ts y firestore.rules.next.
 * Requiere que firestore.rules.next esté desplegada: con las reglas ACTUALES el estado 'archivado' no es válido.
 */
export async function archivePatient(id: string) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("No hay sesión de clínico iniciada: no se puede archivar.");
  return archivarPaciente({ db, pacienteId: String(id), uid });
}

/**
 * Desactivar paciente (Fase 5, D-1): activo -> inactivo, atómico. Cancela sus sesiones pendientes en tus Quest; si hay una
 * sesión en curso NO se desactiva (error sesion_en_curso). Un inactivo no recibe sesiones nuevas.
 * Requiere firestore.rules.next: con las reglas ACTUALES el cambio de estado va por la edición genérica.
 */
export async function deactivatePatient(id: string) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("No hay sesión de clínico iniciada: no se puede desactivar.");
  return desactivarPaciente({ db, pacienteId: String(id), uid });
}

/** Reactivar paciente (inactivo -> activo): cambia SOLO status (+updatedAt); las reglas.next lo permiten solo así. */
export async function reactivatePatient(id: string) {
  return updateDoc(doc(db, COL_PATIENTS, String(id)), { status: "activo", updatedAt: serverTimestamp() });
}

// ── SESIONES ──────────────────────────────────────────────────────────────────

/**
 * Suscripción en tiempo real a todas las sesiones. No usa orderBy("createdAt"):
 * Firestore excluiría los documentos sin ese campo (p. ej. los de Godot actuales).
 * El orden (fecha desc, createdAt desc, id) se aplica en cliente con sortRawSessionsDesc.
 * La consulta sigue siendo la misma colección completa; no cambia quién puede leer qué.
 */
export function subscribeSessions(cb: (sessions: SessionRecord[]) => void, onError?: (err: unknown) => void) {
  const q = query(collection(db, COL_SESSIONS));
  return onSnapshot(q, snap => {
    const unsorted = snap.docs.map(d => {
      const data = d.data();
      return {
        ...(data as Omit<SessionRecord, "id">),
        id: d.id,
        // Convertir Timestamp de Firestore a string legible si hace falta.
        // Sin date ni createdAt se deja vacío: no se inventa fecha (la UI muestra "—").
        date: data.date ?? (data.createdAt instanceof Timestamp
          ? data.createdAt.toDate().toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" })
          : ""),
      } as unknown as SessionRecord;
    });
    const sessions = sortRawSessionsDesc(unsorted as unknown as Record<string, unknown>[]) as unknown as SessionRecord[];
    cb(sessions);
    
    // Auto-limpiar sesión activa si detectamos nueva sesión desde VR
    // (el juego terminó y guardó resultados)
    // Solo cuenta con createdAt real (Timestamp): un documento sin createdAt NO
    // debe considerarse "reciente", o limpiaría la sesión activa en cada snapshot.
    const latestFromVR = sessions.find(s => s.fromVR === true && s.createdAt instanceof Timestamp);
    if (latestFromVR) {
      // Verificar si es reciente (últimos 10 segundos)
      const now = Date.now();
      const sessionTime = (latestFromVR.createdAt as unknown as Timestamp).toMillis();

      if (now - sessionTime < 10000) {  // Menos de 10 segundos
        console.log("[DB] Nueva sesión VR detectada, limpiando sesión activa...");
        clearActiveSession().catch(console.error);
      }
    }
  }, err => { console.error("[DB] Error en suscripción a sesiones:", err); onError?.(err); });
}

/**
 * Lectura (solo lectura, sin escrituras) de UNA sesión para la pantalla de resultados.
 * - kind "sessionId": busca por el campo `sessionId` (Godot guarda ahí la sesión enviada;
 *   el id del documento lo autogenera Firestore). Devuelve 0..5 documentos para poder avisar de duplicados.
 * - kind "docId": lee el documento por id (acceso desde el Historial).
 * Devuelve la función para cancelar la suscripción.
 */
export function subscribeSessionResult(
  target: { kind: "sessionId" | "docId"; value: string },
  cb: (docs: Array<Record<string, unknown>>) => void,
  onError: (err: unknown) => void,
) {
  // includeMetadataChanges: los snapshots que vienen SOLO de la caché local (sin confirmar con el servidor) se
  // ignoran: no significan "no existe" ni garantizan que el usuario siga autorizado ni que el dato esté al día.
  // La pantalla sigue en "cargando" hasta la respuesta del servidor (o error de permisos/red).
  const opts = { includeMetadataChanges: true };
  const toRaw = (d: { id: string; data: () => Record<string, unknown> }) => ({ ...d.data(), id: d.id });
  if (target.kind === "docId") {
    return onSnapshot(doc(db, COL_SESSIONS, target.value), opts, snap => {
      if (snap.metadata.fromCache) return;
      cb(snap.exists() ? [toRaw(snap as unknown as { id: string; data: () => Record<string, unknown> })] : []);
    }, onError);
  }
  const q = query(collection(db, COL_SESSIONS), where("sessionId", "==", target.value), limit(5));
  return onSnapshot(q, opts, snap => {
    if (snap.metadata.fromCache) return;
    cb(snap.docs.map(d => toRaw(d)));
  }, onError);
}

/** Guardar una sesión completada */
export async function addSession(data: Omit<SessionRecord, "id">) {
  return addDoc(collection(db, COL_SESSIONS), {
    ...data,
    createdAt: serverTimestamp(),
  });
}

/** Actualizar campos de una sesión (ej: notas del fisio) */
export async function updateSession(id: string, data: Partial<Omit<SessionRecord, "id">>) {
  return updateDoc(doc(db, COL_SESSIONS, id), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

// Las sesiones (resultados clínicos) NO se borran desde la web: ver firestore.rules.next (delete: false).

// ── SEED — datos iniciales ────────────────────────────────────────────────────
// Solo se ejecuta si Firestore está vacío (primera vez)
// Flag para evitar doble ejecución en React StrictMode

let _seedRunning = false;

export async function seedIfEmpty(
  initialPatients: Omit<Patient, "id">[],
  initialSessions: Omit<SessionRecord, "id">[]
) {
  if (_seedRunning) return;
  _seedRunning = true;

  try {
    const pSnap = await getDocs(collection(db, COL_PATIENTS));
    if (!pSnap.empty) return; // Ya hay datos, no hacer nada

    const batch = writeBatch(db);

    // Insertar pacientes y mapear índice -> ID Firestore
    const patientRefs: Record<number, string> = {};
    initialPatients.forEach((p, idx) => {
      const ref = doc(collection(db, COL_PATIENTS));
      batch.set(ref, { ...p, createdAt: serverTimestamp() });
      patientRefs[idx + 1] = ref.id;
    });

    // Insertar sesiones con el patientId correcto de Firestore
    for (const s of initialSessions) {
      const ref = doc(collection(db, COL_SESSIONS));
      const numericId = parseInt(String(s.patientId));
      const firestorePatientId = patientRefs[numericId] ?? String(s.patientId);
      batch.set(ref, { ...s, patientId: firestorePatientId, createdAt: serverTimestamp() });
    }

    await batch.commit();
    console.log("✅ Firebase: datos iniciales insertados");
  } finally {
    _seedRunning = false;
  }
}

// ── SESIÓN ACTIVA (para Godot) ────────────────────────────────────────────────

/** Escribe la config de sesión en Firestore para que Godot la lea al arrancar */
export async function publishActiveSession(
  config: SessionConfig,
  patient: Patient,
  sessionId: string
) {
  exigirPacienteActivo(patient); // un paciente archivado no recibe sesiones nuevas (PR5c-3c)
  return setDoc(doc(db, COL_ACTIVE_SESSION, "current"), {
    patientId:    patient.id,
    patientName:  patient.name,
    sessionId,
    duration:     config.duration * 60,     // Godot usa segundos
    difficulty:   config.difficulty,
    therapySide:  config.therapySide,
    sessionType:  config.sessionType,
    gameId:       config.selectedGame,
    status:       "pending",                // CRÍTICO: Hub solo detecta sesiones "pending"
    publishedAt:  serverTimestamp(),
  });
}

/** Elimina la sesión activa (al cancelar o terminar) */
export async function clearActiveSession() {
  return deleteDoc(doc(db, COL_ACTIVE_SESSION, "current"));
}

// ── DISPOSITIVOS VR (vinculación Quest) ───────────────────────────────────────

const COL_DEVICES = "dispositivos";

/** Genera un código de 4 letras+números legible */
function generateCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

/** Crea un documento de vinculación y devuelve el código */
export async function createDeviceLink(): Promise<string> {
  const code = generateCode();
  await setDoc(doc(db, COL_DEVICES, code), {
    code,
    status:    "waiting",      // waiting → linked → playing → done
    deviceId:  null,
    sessionId: null,
    createdAt: serverTimestamp(),
  });
  return code;
}

/** Suscripción en tiempo real al estado de un código de vinculación */
export function subscribeDeviceLink(
  code: string,
  cb: (data: { status: string; deviceId: string | null }) => void
) {
  return onSnapshot(doc(db, COL_DEVICES, code), snap => {
    if (!snap.exists()) return;
    const d = snap.data();
    cb({ status: d.status ?? "waiting", deviceId: d.deviceId ?? null });
  });
}

/** Envía la config de sesión al dispositivo vinculado */
export async function sendSessionToDevice(
  code: string,
  config: SessionConfig,
  patient: Patient,
  sessionId: string
) {
  // Escribe en sesion_activa (Godot lee esto) y actualiza el dispositivo
  await publishActiveSession(config, patient, sessionId);
  return updateDoc(doc(db, COL_DEVICES, code), {
    status:    "session_ready",
    sessionId,
    sentAt:    serverTimestamp(),
  });
}

/** Marca el dispositivo como desvinculado */
export async function unlinkDevice(code: string) {
  return deleteDoc(doc(db, COL_DEVICES, code));
}
