// ─── ARCHIVADO LÓGICO DE PACIENTES — PR5c-3c ─────────────────────────────────
// Sustituye al borrado en cascada (db.ts deletePatient, retirado). Un paciente archivado:
//   - conserva su documento, su identidad (pid/alias) y TODAS sus sesiones (historial y resultados siguen visibles);
//   - no recibe sesiones nuevas ni identidad nueva (patientIdentity.ts + firestore.rules.next);
//   - no se puede desarchivar, editar ni borrar (firestore.rules.next).
// Modelo en pacientes/{id}: status = 'archivado', archivadoEn (hora del SERVIDOR) y archivadoPor (uid del clínico).
// Nota: el campo de estado ya existente es `status` (valores 'activo' | 'inactivo'); se añade 'archivado'.
//
// Diseño (como patientIdentity.ts y devices.ts): recibe `db` por parámetro y usa solo sintaxis TypeScript "borrable",
// así se prueba con node contra el emulador.
//
// Transacción: lee el paciente y, en la MISMA transacción, escribe solo status + archivadoEn + archivadoPor.
//  - Idempotente: si ya está archivado devuelve { yaArchivado: true } sin escribir (no cambia fecha ni autor).
//  - Resultado desconocido: si el corte de red ocurre durante el commit, el error lleva resultadoDesconocido = true;
//    al reintentar, la lectura inicial detecta si el archivado llegó a confirmarse y no vuelve a escribir.
//  - Concurrencia (INC-02): si dos archivados se cruzan, el SDK puede reintentar la transacción perdedora; las reglas
//    ven ya 'archivado' y devuelven permission-denied. Ante permission-denied se RELEE el documento: si está archivado
//    el objetivo se cumplió -> { yaArchivado: true }; si no lo está (o no se puede leer) se propaga la denegación real.
import { doc, getDoc, runTransaction, serverTimestamp, type Firestore } from "firebase/firestore";

export type CodigoErrorArchivado =
  | "paciente_inexistente"
  | "estado_no_archivable"   // solo se archiva desde 'activo' (las reglas imponen lo mismo)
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
  estado_no_archivable: "Solo se puede archivar a un paciente activo.",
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
}

function conTope<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const limite = new Promise<never>((_, rej) => { t = setTimeout(() => rej(err("red", undefined, true)), ms); });
  p.catch(() => undefined);
  return Promise.race([p, limite]).finally(() => clearTimeout(t));
}

/** Archiva (borrado lógico) a un paciente activo. Ver cabecera del módulo. */
export async function archivarPaciente(o: OpcionesArchivar): Promise<ResultadoArchivado> {
  if (typeof o.pacienteId !== "string" || o.pacienteId.length === 0 || o.pacienteId.includes("/")) {
    throw err("paciente_inexistente");
  }
  if (typeof o.uid !== "string" || o.uid.length === 0) throw err("uid_invalido");
  const run = o.ejecutarTransaccion ?? runTransaction;
  try {
    return await conTope(
      run(o.db, async (tx) => {
        const ref = doc(o.db, "pacientes", o.pacienteId);
        const snap = await tx.get(ref);
        if (!snap.exists()) throw err("paciente_inexistente");
        const estado = (snap.data() as { status?: unknown }).status;
        if (estado === "archivado") return { yaArchivado: true };
        if (estado !== "activo") throw err("estado_no_archivable");
        tx.update(ref, { status: "archivado", archivadoEn: serverTimestamp(), archivadoPor: o.uid });
        return { yaArchivado: false };
      }, { maxAttempts: 5 }),
      o.tiempoMaxMs ?? 20000,
    );
  } catch (e) {
    const clasificado = clasificarErrorArchivado(e);
    if (clasificado.codigo === "permiso_denegado" && (await yaEstaArchivado(o.db, o.pacienteId))) {
      return { yaArchivado: true };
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
