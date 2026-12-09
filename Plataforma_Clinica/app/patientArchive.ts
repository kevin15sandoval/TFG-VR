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
// patientIdentity.ts); TODA sesión PENDIENTE (aún no iniciada) del paciente en una Quest PROPIA se cancela en la MISMA
// transacción que el archivado (todo o nada), con las mismas escrituras que devices.ts cancelarSesion
// (status 'cancelled', motivo 'cancelada_por_web', cierrePor, finalizadaEn): ver camposCancelacionPendiente().
//  - LECTURAS AL SERVIDOR (getDocFromServer / getDocsFromServer, como devices.ts): nunca decisiones con datos de caché,
//    que podrían dar una lista de dispositivos vacía sin error.
//  - FALLA CERRADO: si no se puede leer el paciente o listar los dispositivos propios, el archivado FALLA sin modificar
//    nada (nunca se sigue con una lista vacía). La lectura previa guarda el pid y si los dispositivos se cargaron; si
//    dentro de la transacción el paciente tiene pid y los dispositivos no se cargaron o el pid difiere del previo
//    (incluido "antes sin pid, ahora con pid"), se lanza 'conflicto' sin escribir (el usuario reintenta).
//  - SIN RELOJ DEL CLIENTE: se cancelan TODAS las pending, también las de venceEn pasado; el reloj del navegador no
//    decide nada (decidirSesion es pura sobre status). Las reglas aceptan cancelar una pending vencida.
//  - Las lecturas (puntero current y registro de cada dispositivo) se hacen ANTES de cualquier escritura.
//  - running / cancel_requested del paciente -> NO se archiva: ErrorArchivado 'sesion_en_curso' (política provisional y
//    aislada en POLITICA_SESION_EN_CURSO / decidirSesion; el autor puede preferir 'archivar + solicitar cancelación').
//  - Sesión terminal (completed, interrupted, cancelled, vencida): no se toca; el resultado nunca se pierde.
//  - Se procesan como máximo MAX_DISPOSITIVOS_POR_ARCHIVADO dispositivos propios (las reglas limitan a ~20 documentos
//    por transacción: usuarios/{uid} + dispositivos/X por cancelación + margen). Si hay más: 'limite_dispositivos'
//    y no se archiva a medias.
//  - HUECOS (no cubiertos; requieren decisión del autor): (1) los dispositivos de OTROS clínicos no son legibles, así que
//    sus pendientes no se cancelan; (2) CERRADO EN reglas.next (Fase 5): el índice pacientesPorPid + la regla de publicación
//    deniegan en SERVIDOR publicar para pacientes no activos (con las reglas ACTUALES sigue abierto: solo guarda de cliente);
//    (3) la lista de dispositivos se obtiene FUERA de la transacción: un dispositivo vinculado entre la lista y el commit no
//    se procesa; (4) MEDIDO en el emulador (tests CARRERA, SDK 12.19): una publicación confirmada entre las lecturas y el
//    commit invalida la transacción (el SDK protege también los documentos solo LEÍDOS), que se reintenta, ve la nueva pending
//    y la cancela; una Quest que inicie (pending -> running) acaba en sesion_en_curso. NO verificado contra Firebase real.
import {
  collection, doc, getDocFromServer, getDocsFromServer, query, runTransaction, serverTimestamp, where,
  type Firestore, type DocumentReference, type FieldValue,
} from "firebase/firestore";

export type CodigoErrorArchivado =
  | "paciente_inexistente"
  | "estado_no_archivable"   // estado desconocido: solo se archiva desde 'activo' o 'inactivo' (las reglas imponen lo mismo)
  | "estado_no_desactivable" // Fase 5: solo se desactiva desde 'activo' (un archivado es terminal)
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
  estado_no_desactivable: "Solo se puede desactivar a un paciente activo.",
  sesion_en_curso: "El paciente tiene una sesión en curso en una Quest. Finalice o cancele la sesión en curso antes de archivarlo o desactivarlo.",
  limite_dispositivos: "Hay demasiados dispositivos vinculados para archivar con seguridad en una sola operación. Revoque los que no use e inténtelo de nuevo.",
  uid_invalido: "No se pudo identificar al clínico que archiva.",
  permiso_denegado: "El servidor rechazó el archivado: sin permiso.",
  conflicto: "El paciente cambió mientras se archivaba (o no se pudo verificar). No se ha modificado nada: reintenta.",
  red: "Sin conexión con el servidor. Comprueba si el paciente quedó archivado antes de reintentar.",
  desconocido: "Error inesperado al cambiar el estado del paciente.",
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

export interface ResultadoDesactivacion {
  /** true si ya estaba inactivo: no se escribió nada. */
  yaInactivo: boolean;
  /** Pendientes canceladas en esta operación, como "deviceUid/sessionId". */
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

/** Decide qué hacer con el registro de sesión de ESTE paciente (PURA sobre status; no usa reloj ni venceEn). */
export function decidirSesion(r: { status?: unknown } | null): DecisionSesion {
  if (!r) return "ignorar";
  if (r.status === "running" || r.status === "cancel_requested") {
    return POLITICA_SESION_EN_CURSO === "bloquear" ? "bloquear" : "ignorar";
  }
  if (r.status === "pending") return "cancelar"; // toda pending, vencida o no: el reloj del cliente no decide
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
  /** Inyectables en pruebas (fallos de lectura). Por defecto getDocFromServer / consulta de dispositivos propios del SDK web. */
  leerDoc?: typeof getDocFromServer;
  listarDispositivos?: (db: Firestore, uid: string) => Promise<string[]>;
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
  const snap = await conTope(getDocsFromServer(query(collection(db, "dispositivos"), where("ownerUid", "==", uid))), 10000);
  return snap.docs.map((d) => d.id);
}

/**
 * Fase 5: plan de una transición de estado que CANCELA las pendientes propias del paciente en la misma transacción.
 * Archivar y desactivar comparten TODO el núcleo (fallo cerrado, conflicto de pid, sin reloj, running bloquea, todo o nada);
 * solo cambian los estados de origen/destino y los campos que se escriben en el paciente.
 */
interface PlanTransicion {
  yaEn: "archivado" | "inactivo";                       // estado destino: si ya está, es idempotente
  origenes: readonly string[];                          // estados desde los que se puede transicionar
  codigoEstadoInvalido: CodigoErrorArchivado;
  campos: (uid: string) => { [campo: string]: string | FieldValue }; // update del documento del paciente
}

const PLAN_ARCHIVAR: PlanTransicion = {
  yaEn: "archivado", origenes: ["activo", "inactivo"], codigoEstadoInvalido: "estado_no_archivable",
  campos: (uid) => ({ status: "archivado", archivadoEn: serverTimestamp(), archivadoPor: uid }),
};
const PLAN_DESACTIVAR: PlanTransicion = {
  yaEn: "inactivo", origenes: ["activo"], codigoEstadoInvalido: "estado_no_desactivable",
  campos: () => ({ status: "inactivo", updatedAt: serverTimestamp() }),
};

/** Archiva (borrado lógico) a un paciente activo o inactivo y cancela sus pendientes propias. Ver cabecera del módulo. */
export async function archivarPaciente(o: OpcionesArchivar): Promise<ResultadoArchivado> {
  const r = await transicionarCancelando(o, PLAN_ARCHIVAR);
  return { yaArchivado: r.yaEnDestino, sesionesCanceladas: r.sesionesCanceladas };
}

/**
 * Fase 5 (D-1): activo -> inactivo, atómico. Cancela TODAS las pendientes propias del paciente; si tiene una sesión
 * running / cancel_requested NO cambia nada (sesion_en_curso) y los resultados se preservan. Idempotente si ya está inactivo.
 * Un inactivo ya no recibe sesiones nuevas (reglas.next: publicación solo para 'activo').
 */
export async function desactivarPaciente(o: OpcionesArchivar): Promise<ResultadoDesactivacion> {
  const r = await transicionarCancelando(o, PLAN_DESACTIVAR);
  return { yaInactivo: r.yaEnDestino, sesionesCanceladas: r.sesionesCanceladas };
}

async function transicionarCancelando(o: OpcionesArchivar, plan: PlanTransicion): Promise<{ yaEnDestino: boolean; sesionesCanceladas: string[] }> {
  if (typeof o.pacienteId !== "string" || o.pacienteId.length === 0 || o.pacienteId.includes("/")) {
    throw err("paciente_inexistente");
  }
  if (typeof o.uid !== "string" || o.uid.length === 0) throw err("uid_invalido");
  const run = o.ejecutarTransaccion ?? runTransaction;
  const leer = o.leerDoc ?? getDocFromServer;
  const listar = o.listarDispositivos ?? dispositivosPropios;
  try {
    const refPac = doc(o.db, "pacientes", o.pacienteId);
    // Lectura previa (fuera de la transacción). FALLA CERRADO: sin .catch; cualquier error aborta sin escribir.
    const previo = await conTope(leer(refPac), 10000);
    const dPrevio = previo.exists() ? (previo.data() as { pid?: unknown; status?: unknown }) : null;
    const pidPrevio = dPrevio && typeof dPrevio.pid === "string" ? dPrevio.pid : "";
    let dispositivos: string[] = [];
    let dispositivosCargados = false;
    if (pidPrevio.length > 0 && dPrevio?.status !== plan.yaEn) {
      dispositivos = await listar(o.db, o.uid); // si falla, el archivado falla
      dispositivosCargados = true;
      if (dispositivos.length > MAX_DISPOSITIVOS_POR_ARCHIVADO) throw err("limite_dispositivos");
    }
    return await conTope(
      run(o.db, async (tx) => {
        const snap = await tx.get(refPac);
        if (!snap.exists()) throw err("paciente_inexistente");
        const datos = snap.data() as { status?: unknown; pid?: unknown };
        const estado = datos.status;
        if (estado === plan.yaEn) return { yaEnDestino: true, sesionesCanceladas: [] };
        if (typeof estado !== "string" || !plan.origenes.includes(estado)) throw err(plan.codigoEstadoInvalido);
        // 1) TODAS las lecturas antes de escribir.
        const pid = typeof datos.pid === "string" ? datos.pid : "";
        const aCancelar: { ref: DocumentReference; clave: string }[] = [];
        // Fallo cerrado: con pid hace falta haber cargado los dispositivos para ESE mismo pid; si no, se reintenta.
        if (pid !== pidPrevio || (pid && !dispositivosCargados)) throw err("conflicto");
        if (pid && dispositivos.length > 0) {
          for (const dev of dispositivos) {
            const cur = await tx.get(doc(o.db, "dispositivos", dev, "sesion_activa", "current"));
            if (!cur.exists()) continue;
            const sid = (cur.data() as { sessionId?: unknown }).sessionId;
            if (typeof sid !== "string" || !RE_SID.test(sid)) continue;
            const refReg = doc(o.db, "dispositivos", dev, "sesiones_registro", sid);
            const reg = await tx.get(refReg);
            if (!reg.exists()) continue;
            const r = reg.data() as { patientId?: unknown; status?: unknown };
            if (r.patientId !== pid) continue;
            const d = decidirSesion(r);
            if (d === "bloquear") throw err("sesion_en_curso");
            if (d === "cancelar") aCancelar.push({ ref: refReg, clave: `${dev}/${sid}` });
          }
        }
        // 2) Escrituras: cancelaciones + archivado, confirmadas juntas o ninguna.
        for (const c of aCancelar) tx.update(c.ref, camposCancelacionPendiente(o.uid));
        tx.update(refPac, plan.campos(o.uid));
        return { yaEnDestino: false, sesionesCanceladas: aCancelar.map((c) => c.clave) };
      }, { maxAttempts: 5 }),
      o.tiempoMaxMs ?? 20000,
    );
  } catch (e) {
    const clasificado = clasificarErrorArchivado(e);
    if (clasificado.codigo === "permiso_denegado" && (await yaEstaEn(o.db, o.pacienteId, plan.yaEn))) {
      return { yaEnDestino: true, sesionesCanceladas: [] };
    }
    throw clasificado;
  }
}

/** Relectura tras un permission-denied. Cualquier fallo de lectura (p. ej. sin rol) cuenta como "no está en el destino". */
async function yaEstaEn(db: Firestore, pacienteId: string, estado: string): Promise<boolean> {
  try {
    const snap = await conTope(getDocFromServer(doc(db, "pacientes", pacienteId)), 10000);
    return snap.exists() && (snap.data() as { status?: unknown }).status === estado;
  } catch {
    return false;
  }
}
