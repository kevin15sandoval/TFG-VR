// ─── ARCHIVADO LÓGICO DE PACIENTES — PR5c-3c ─────────────────────────────────
// Sustituye al borrado en cascada (db.ts deletePatient, retirado). Un paciente archivado:
//   - conserva su documento, su identidad (pid/alias) y TODAS sus sesiones (historial y resultados siguen visibles);
//   - no recibe sesiones nuevas ni identidad nueva (patientIdentity.ts + firestore.rules.next);
//   - no se puede desarchivar, editar ni borrar (firestore.rules.next).
// Modelo en pacientes/{id}: status = 'archivado', archivadoEn (hora del SERVIDOR) y archivadoPor (uid del clínico).
// Nota: el campo de estado ya existente es `status` (valores 'activo' | 'inactivo'); se añade 'archivado'.
// Estados archivables (decisión del autor): 'activo' e 'inactivo' -> 'archivado'. 'archivado' es terminal.
//
// Diseño (como patientIdentity.ts y devices.ts): recibe `db` por parámetro y usa solo sintaxis TypeScript "borrable",
// así se prueba con node contra el emulador.
//
// Transacción: lee el paciente y, en la MISMA transacción, escribe status + archivadoEn + archivadoPor.
//  - Idempotente: si ya está archivado devuelve { yaArchivado: true } sin escribir (no cambia fecha ni autor).
//  - Resultado desconocido: si el corte de red ocurre durante el commit, el error lleva resultadoDesconocido = true;
//    al reintentar, la lectura inicial detecta si el archivado llegó a confirmarse y no vuelve a escribir.
//  - Concurrencia (INC-02): si dos archivados se cruzan, el SDK puede reintentar la transacción perdedora; las reglas
//    ven ya 'archivado' y devuelven permission-denied. Ante permission-denied se RELEE el documento: si está archivado
//    el objetivo se cumplió -> { yaArchivado: true }; si no lo está (o no se puede leer) se propaga la denegación real.
//
// SESIONES EN DISPOSITIVOS PROPIOS (decisión del autor): archivar impide sesiones nuevas (guardas de cliente, ver
// patientIdentity.ts); una sesión PENDIENTE (aún no iniciada) del paciente en una Quest PROPIA se cancela en la MISMA
// transacción que el archivado (todo o nada), con las mismas escrituras que devices.ts cancelarSesion
// (status 'cancelled', motivo 'cancelada_por_web', cierrePor, finalizadaEn): ver camposCancelacionPendiente().
//  - Las lecturas (puntero current y registro de cada dispositivo) se hacen ANTES de cualquier escritura.
//  - running / cancel_requested del paciente -> NO se archiva: ErrorArchivado 'sesion_en_curso' (política provisional y
//    aislada en POLITICA_SESION_EN_CURSO / decidirSesion; el autor puede preferir 'archivar + solicitar cancelación').
//  - Sesión terminal (completed, interrupted, cancelled, vencida): no se toca; el resultado nunca se pierde.
//  - Pending ya vencida (ahora >= venceEn + margen): no se toca (ya no puede iniciarse; las reglas lo impiden) y se archiva.
//  - Se procesan como máximo MAX_DISPOSITIVOS_POR_ARCHIVADO dispositivos propios (las reglas limitan a ~20 documentos
//    por transacción: usuarios/{uid} + dispositivos/X por cancelación + margen). Si hay más: 'limite_dispositivos'
//    y no se archiva a medias.
//  - HUECOS (no cubiertos; requieren decisión del autor): (1) los dispositivos de OTROS clínicos no son legibles, así que
//    sus pendientes no se cancelan; (2) las reglas no pueden buscar un paciente por pid, así que una sesión publicada
//    DESPUÉS del archivado (por un cliente que se salte la guarda) no se bloquea en servidor; (3) el SDK web solo protege
//    con precondición los documentos ESCRITOS: una Quest que inicie (pending -> running) entre la lectura y el commit
//    hace fallar la cancelación (las reglas exigen status == pending), y la transacción se reintenta y acaba en
//    sesion_en_curso; no se ha demostrado contención real (el emulador serializa).
import {
  collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, where,
  type Firestore, type DocumentReference,
} from "firebase/firestore";
import { MARGEN_RELOJ_MS } from "./devices.ts";

export type CodigoErrorArchivado =
  | "paciente_inexistente"
  | "estado_no_archivable"   // estado desconocido: solo se archiva desde 'activo' o 'inactivo' (las reglas imponen lo mismo)
  | "sesion_en_curso"        // hay una sesión running/cancel_requested del paciente en una Quest propia
  | "limite_dispositivos"    // más dispositivos propios de los que caben en una transacción segura
  | "uid_invalido"
  | "permiso_denegado"
  | "conflicto"
  | "red"
  | "desconocido";

export class ErrorArchivado extends Error {
  codigo: CodigoErrorArchivado;
  causa?: unknown;
  /** true si la escritura PUDO llegar a confirmarse (timeout o corte durante el commit). Reintentar es seguro. */
  resultadoDesconocido: boolean;
  constructor(codigo: CodigoErrorArchivado, mensaje: string, causa?: unknown, resultadoDesconocido = false) {
    super(mensaje);
    this.name = "ErrorArchivado";
    this.codigo = codigo;
    this.causa = causa;
    this.resultadoDesconocido = resultadoDesconocido;
  }
}

const MENSAJES: Record<CodigoErrorArchivado, string> = {
  paciente_inexistente: "El paciente no existe.",
  estado_no_archivable: "Solo se puede archivar a un paciente activo o inactivo.",
  sesion_en_curso: "El paciente tiene una sesión en curso en una Quest. Finalice o cancele la sesión en curso antes de archivarlo.",
  limite_dispositivos: "Hay demasiados dispositivos vinculados para archivar con seguridad en una sola operación. Revoque los que no use e inténtelo de nuevo.",
  uid_invalido: "No se pudo identificar al clínico que archiva.",
  permiso_denegado: "El servidor rechazó el archivado: sin permiso.",
  conflicto: "No se pudo archivar por concurrencia. Inténtalo de nuevo.",
  red: "Sin conexión con el servidor. Comprueba si el paciente quedó archivado antes de reintentar.",
  desconocido: "Error inesperado al archivar al paciente.",
};

function err(codigo: CodigoErrorArchivado, causa?: unknown, resultadoDesconocido = false): ErrorArchivado {
  return new ErrorArchivado(codigo, MENSAJES[codigo], causa, resultadoDesconocido);
}

export function clasificarErrorArchivado(e: unknown): ErrorArchivado {
  if (e instanceof ErrorArchivado) return e;
  const code = String((e as { code?: unknown })?.code ?? "");
  const c = code.startsWith("firestore/") ? code.slice("firestore/".length) : code;
  if (c === "permission-denied") return err("permiso_denegado", e);
  if (c === "unavailable" || c === "deadline-exceeded") return err("red", e, true); // conservador: puede ser tras el commit
  if (c === "aborted" || c === "failed-precondition") return err("conflicto", e);
  return err("desconocido", e);
}

export interface ResultadoArchivado {
  /** true si ya estaba archivado: no se escribió nada (fecha y autor originales intactos). */
  yaArchivado: boolean;
  /** Pendientes canceladas en esta operación, como "deviceUid/sessionId" (vacío si ninguna o ya archivado). */
  sesionesCanceladas: string[];
}

/** Dispositivos propios procesables en una transacción (reglas: ~20 documentos; 1 usuarios + 1 por cancelación + margen). */
export const MAX_DISPOSITIVOS_POR_ARCHIVADO = 10;

/**
 * Política ante una sesión en ejecución del paciente. 'bloquear' = error sesion_en_curso (conservadora, vigente).
 * Cambiar aquí y en decidirSesion si el autor prefiere 'archivar + solicitar cancelación'.
 */
export const POLITICA_SESION_EN_CURSO: "bloquear" | "ignorar" = "bloquear" as "bloquear" | "ignorar";

/** Escrituras de cancelación de una pending: IDÉNTICAS a devices.ts cancelarSesion (las reglas exigen estas claves exactas). */
export function camposCancelacionPendiente(uid: string) {
  return { status: "cancelled", finalizadaEn: serverTimestamp(), motivo: "cancelada_por_web", cierrePor: uid };
}

export type DecisionSesion = "cancelar" | "bloquear" | "ignorar";

/** Decide qué hacer con el registro de sesión de ESTE paciente (PURA). */
export function decidirSesion(r: { status?: unknown; venceEn?: unknown } | null, ahoraMs: number): DecisionSesion {
  if (!r) return "ignorar";
  if (r.status === "running" || r.status === "cancel_requested") {
    return POLITICA_SESION_EN_CURSO === "bloquear" ? "bloquear" : "ignorar";
  }
  if (r.status === "pending") {
    const v = r.venceEn as { toMillis?: () => number } | null | undefined;
    const venceMs = v && typeof v.toMillis === "function" ? v.toMillis() : null;
    if (venceMs !== null && ahoraMs >= venceMs + MARGEN_RELOJ_MS) return "ignorar"; // vencida: ya no puede iniciarse
    return "cancelar";
  }
  return "ignorar"; // terminales y estados desconocidos
}

export interface OpcionesArchivar {
  db: Firestore;
  pacienteId: string;
  /** uid del clínico autenticado: se guarda en archivadoPor y las reglas exigen que coincida con request.auth.uid. */
  uid: string;
  /** Inyectable en pruebas (corte de red simulado). Por defecto runTransaction del SDK web. */
  ejecutarTransaccion?: typeof runTransaction;
  /** Tope de tiempo (ms). Sin red, runTransaction tarda ~5 min en rendirse. Por defecto 20000. */
  tiempoMaxMs?: number;
  /** Reloj inyectable (ms epoch) para decidir si una pending ya venció. Por defecto Date.now. */
  ahora?: () => number;
}

function conTope<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const limite = new Promise<never>((_, rej) => { t = setTimeout(() => rej(err("red", undefined, true)), ms); });
  p.catch(() => undefined);
  return Promise.race([p, limite]).finally(() => clearTimeout(t));
}

const RE_SID = /^[A-Za-z0-9_-]{22}$/;

/** Dispositivos propios (ownerUid == uid): única forma de list que permiten las reglas. Fuera de la transacción. */
async function dispositivosPropios(db: Firestore, uid: string): Promise<string[]> {
  const snap = await conTope(getDocs(query(collection(db, "dispositivos"), where("ownerUid", "==", uid))), 10000);
  return snap.docs.map((d) => d.id);
}

/** Archiva (borrado lógico) a un paciente activo o inactivo y cancela sus pendientes propias. Ver cabecera del módulo. */
export async function archivarPaciente(o: OpcionesArchivar): Promise<ResultadoArchivado> {
  if (typeof o.pacienteId !== "string" || o.pacienteId.length === 0 || o.pacienteId.includes("/")) {
    throw err("paciente_inexistente");
  }
  if (typeof o.uid !== "string" || o.uid.length === 0) throw err("uid_invalido");
  const run = o.ejecutarTransaccion ?? runTransaction;
  const ahora = o.ahora ?? (() => Date.now());
  try {
    const refPac = doc(o.db, "pacientes", o.pacienteId);
    // Lectura previa (fuera de la transacción): la lista de dispositivos solo hace falta si el paciente tiene pid y no está archivado.
    const previo = await conTope(getDoc(refPac), 10000).catch(() => null);
    const dPrevio = previo && previo.exists() ? (previo.data() as { pid?: unknown; status?: unknown }) : null;
    let dispositivos: string[] = [];
    if (dPrevio && typeof dPrevio.pid === "string" && dPrevio.pid.length > 0 && dPrevio.status !== "archivado") {
      dispositivos = await dispositivosPropios(o.db, o.uid);
      if (dispositivos.length > MAX_DISPOSITIVOS_POR_ARCHIVADO) throw err("limite_dispositivos");
    }
    return await conTope(
      run(o.db, async (tx) => {
        const snap = await tx.get(refPac);
        if (!snap.exists()) throw err("paciente_inexistente");
        const datos = snap.data() as { status?: unknown; pid?: unknown };
        const estado = datos.status;
        if (estado === "archivado") return { yaArchivado: true, sesionesCanceladas: [] };
        if (estado !== "activo" && estado !== "inactivo") throw err("estado_no_archivable");
        // 1) TODAS las lecturas antes de escribir.
        const pid = typeof datos.pid === "string" ? datos.pid : "";
        const aCancelar: { ref: DocumentReference; clave: string }[] = [];
        if (pid && dispositivos.length > 0) {
          const ahoraMs = ahora();
          for (const dev of dispositivos) {
            const cur = await tx.get(doc(o.db, "dispositivos", dev, "sesion_activa", "current"));
            if (!cur.exists()) continue;
            const sid = (cur.data() as { sessionId?: unknown }).sessionId;
            if (typeof sid !== "string" || !RE_SID.test(sid)) continue;
            const refReg = doc(o.db, "dispositivos", dev, "sesiones_registro", sid);
            const reg = await tx.get(refReg);
            if (!reg.exists()) continue;
            const r = reg.data() as { patientId?: unknown; status?: unknown; venceEn?: unknown };
            if (r.patientId !== pid) continue;
            const d = decidirSesion(r, ahoraMs);
            if (d === "bloquear") throw err("sesion_en_curso");
            if (d === "cancelar") aCancelar.push({ ref: refReg, clave: `${dev}/${sid}` });
          }
        }
        // 2) Escrituras: cancelaciones + archivado, confirmadas juntas o ninguna.
        for (const c of aCancelar) tx.update(c.ref, camposCancelacionPendiente(o.uid));
        tx.update(refPac, { status: "archivado", archivadoEn: serverTimestamp(), archivadoPor: o.uid });
        return { yaArchivado: false, sesionesCanceladas: aCancelar.map((c) => c.clave) };
      }, { maxAttempts: 5 }),
      o.tiempoMaxMs ?? 20000,
    );
  } catch (e) {
    const clasificado = clasificarErrorArchivado(e);
    if (clasificado.codigo === "permiso_denegado" && (await yaEstaArchivado(o.db, o.pacienteId))) {
      return { yaArchivado: true, sesionesCanceladas: [] };
    }
    throw clasificado;
  }
}

/** Relectura tras un permission-denied. Cualquier fallo de lectura (p. ej. sin rol) cuenta como "no archivado". */
async function yaEstaArchivado(db: Firestore, pacienteId: string): Promise<boolean> {
  try {
    const snap = await conTope(getDoc(doc(db, "pacientes", pacienteId)), 10000);
    return snap.exists() && (snap.data() as { status?: unknown }).status === "archivado";
  } catch {
    return false;
  }
}
