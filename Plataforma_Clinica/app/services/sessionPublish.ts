// ─── PUBLICACIÓN CLÍNICA DE UNA SESIÓN EN UNA QUEST — PR6 web ────────────────
// Flujo: fisioterapeuta -> paciente ACTIVO -> identidad (pid/alias) -> Quest propia y VINCULADA -> juego y parámetros -> publicar.
// Sustituye a db.ts publishActiveSession (ruta antigua sesion_activa/current en la raíz, que enviaba patientName y el id de
// Firestore y que firestore.rules.next deniega). Publica por dispositivo con publicarSesionEnDispositivo (devices.ts), según
// docs/design/CONTRATO_WEB_QUEST.md: la Quest recibe SOLO el pid opaco y el alias P-NNN, nunca el nombre ni el id interno.
//
// Diseño (como devices.ts / patientIdentity.ts): recibe sus dependencias por parámetro y usa solo sintaxis TypeScript "borrable",
// así se prueba con node contra el emulador.
//
// Garantías (verificadas ANTES de escribir; si falla una de estas comprobaciones, no se escribe nada, ni siquiera la identidad):
//   1. el paciente existe y está ACTIVO (lectura al SERVIDOR; las reglas.next lo vuelven a exigir al publicar);
//   2. tiene identidad: se asigna (transacción idempotente) si falta;
//   3. la Quest pertenece al clínico y está VINCULADA (lista de SUS dispositivos; las reglas lo vuelven a exigir al publicar);
//   4. el juego es uno de los cuatro y la duración es un número positivo de minutos (se envía en segundos, entero 1..7200);
//   5. no se duplica: ANTES de asignar identidad se comprueba si hay una sesión viva en esa Quest (sesion_pendiente_viva /
//      sesion_en_curso; el servicio la vuelve a comprobar al publicar). Tras un resultado desconocido se RECONCILIA por el
//      sessionId DEL INTENTO (el que el servicio generó y puso en el error): solo se adopta ESE registro, nunca «la sesión
//      vigente», así que una sesión de otra pestaña no se puede adoptar por error. Si no se puede demostrar, se propaga el
//      resultado desconocido y se pide al usuario revisar el estado antes de repetir.
// No se envía heightMode: no forma parte del contrato (el camino antiguo tampoco lo enviaba).
import { doc, getDocFromServer, type Firestore } from "firebase/firestore";
import { asegurarIdentidadPaciente, exigirPacienteActivo, identificadorParaQuest } from "../domain/patientIdentity.ts";
import { ErrorDispositivo, JUEGOS_VALIDOS, MARGEN_RELOJ_MS, validarSesionParaDispositivo, type JuegoId, type SesionParaDispositivo, type RegistroVista, type DispositivoVista } from "../domain/devices.ts";

export type CodigoErrorPublicacion =
  | "config_invalida"        // falta paciente, Quest o juego
  | "paciente_inexistente"
  | "dispositivo_no_vinculado" // no es una Quest propia y vinculada
  | "juego_invalido"
  | "duracion_invalida";

const MENSAJES: Record<CodigoErrorPublicacion, string> = {
  config_invalida: "Faltan datos para enviar la sesión: paciente, Quest o juego.",
  paciente_inexistente: "El paciente no existe.",
  dispositivo_no_vinculado: "Esa Quest no está vinculada a tu cuenta. Vincúlala en Dispositivos VR o elige otra.",
  juego_invalido: "El juego seleccionado no es válido.",
  duracion_invalida: "La duración debe ser un número positivo de minutos (máximo 120).",
};

export class ErrorPublicacion extends Error {
  codigo: CodigoErrorPublicacion;
  constructor(codigo: CodigoErrorPublicacion) {
    super(MENSAJES[codigo]);
    this.name = "ErrorPublicacion";
    this.codigo = codigo;
  }
}

/** Lo mínimo que se usa de la configuración de pantalla (SessionConfig). */
export interface ConfigSesion {
  patientId: string | null;
  duration: number;       // MINUTOS (la interfaz ofrece 1, 3, 5, 10)
  therapySide: string;
  difficulty: string;
  sessionType: string;
  selectedGame: string;
}

/** Lo mínimo que se usa del servicio de dispositivos (crearServicioDispositivos). */
export interface ServicioPublicacion {
  listarMisDispositivosUnaVez(): Promise<DispositivoVista[]>;
  publicarSesionEnDispositivo(deviceUid: string, sesion: SesionParaDispositivo): Promise<{ sessionId: string; venceEn: number; vencidaAnterior: string | null }>;
  leerSesionVigente(deviceUid: string): Promise<RegistroVista | null>;
  leerRegistro(deviceUid: string, sessionId: string): Promise<RegistroVista | null>;
}

export interface ResultadoPublicacion {
  sessionId: string;
  deviceUid: string;
  venceEn: number;
  /** true si el commit quedó con resultado desconocido y se confirmó releyendo la sesión vigente. */
  recuperada: boolean;
}

export interface OpcionesPublicar {
  db: Firestore;
  servicio: ServicioPublicacion;
  config: ConfigSesion;
  deviceUid: string;
  /** Inyectables en pruebas. */
  leerPaciente?: (db: Firestore, id: string) => Promise<Record<string, unknown> | null>;
  asegurarIdentidad?: typeof asegurarIdentidadPaciente;
  ahora?: () => number;
}

async function leerPacienteServidor(db: Firestore, id: string): Promise<Record<string, unknown> | null> {
  const s = await getDocFromServer(doc(db, "pacientes", id));
  return s.exists() ? (s.data() as Record<string, unknown>) : null;
}

/** PURA. Convierte la configuración de pantalla en el payload del contrato. Sin nombre ni id de Firestore: solo la lista blanca. */
export function construirSesionParaQuest(
  config: ConfigSesion,
  identidad: { patientId: string; patientAlias: string },
): SesionParaDispositivo {
  if (!(JUEGOS_VALIDOS as readonly string[]).includes(config.selectedGame)) throw new ErrorPublicacion("juego_invalido");
  const minutos = config.duration;
  if (typeof minutos !== "number" || !Number.isFinite(minutos) || minutos <= 0 || minutos > 120) throw new ErrorPublicacion("duracion_invalida");
  const segundos = Math.round(minutos * 60);
  if (segundos < 1 || segundos > 7200) throw new ErrorPublicacion("duracion_invalida");
  return {
    patientId: identidad.patientId,
    patientAlias: identidad.patientAlias,
    gameId: config.selectedGame as JuegoId,
    duration: segundos,
    difficulty: config.difficulty,
    therapySide: config.therapySide,
    sessionType: config.sessionType,
  };
}

/** Publica la sesión. Lanza ErrorPublicacion / ErrorIdentidad / ErrorDispositivo (con código) sin escribir nada si falla una comprobación. */
export async function publicarSesionClinica(o: OpcionesPublicar): Promise<ResultadoPublicacion> {
  const { config, deviceUid } = o;
  if (!config || typeof config.patientId !== "string" || config.patientId.length === 0 || config.patientId.includes("/")
      || typeof deviceUid !== "string" || deviceUid.length === 0 || !config.selectedGame) {
    throw new ErrorPublicacion("config_invalida");
  }
  // 1) paciente existente y ACTIVO (servidor).
  const paciente = await (o.leerPaciente ?? leerPacienteServidor)(o.db, config.patientId);
  if (paciente === null) throw new ErrorPublicacion("paciente_inexistente");
  exigirPacienteActivo(paciente); // archivado -> paciente_archivado; inactivo/otro -> paciente_inactivo
  // 3) Quest propia y vinculada (antes de asignar identidad: no se toca nada del paciente si la Quest no vale).
  const mias = await o.servicio.listarMisDispositivosUnaVez();
  const disp = mias.find((d) => d.uid === deviceUid);
  if (!disp || disp.estado !== "vinculado") throw new ErrorPublicacion("dispositivo_no_vinculado");
  // sesión viva en esa Quest: se rechaza ANTES de asignar identidad (no se consume un alias si la publicación no puede ocurrir)
  const viva = await o.servicio.leerSesionVigente(deviceUid);
  if (viva) {
    const t = (o.ahora ?? Date.now)();
    if (viva.status === "running" || viva.status === "cancel_requested") throw new ErrorDispositivo("sesion_en_curso", "Hay una sesión en curso en esa Quest. Espera a que termine o solicita su cancelación.", undefined, viva.sessionId);
    if (viva.status === "pending" && (viva.venceEn === null || t < viva.venceEn + MARGEN_RELOJ_MS)) throw new ErrorDispositivo("sesion_pendiente_viva", "Ya hay una sesión pendiente de iniciar en esa Quest. Cancélala antes de enviar otra.", undefined, viva.sessionId);
  }
  // validar juego y duración también antes de asignar identidad (construirSesionParaQuest los comprueba)
  // (con una identidad de relleno: valida la forma COMPLETA con el mismo validador que usará el servicio, sin tocar al paciente)
  validarSesionParaDispositivo(construirSesionParaQuest(config, { patientId: "x".repeat(22), patientAlias: "P-001" }));
  // 2) identidad (idempotente; el pid solo existe tras esto)
  const ident = await (o.asegurarIdentidad ?? asegurarIdentidadPaciente)({ db: o.db, pacienteId: config.patientId });
  const para = identificadorParaQuest({ pid: ident.pid, alias: ident.alias, status: "activo" });
  const sesion = construirSesionParaQuest(config, para);
  // 5) publicar sin duplicar
  try {
    const r = await o.servicio.publicarSesionEnDispositivo(deviceUid, sesion);
    return { sessionId: r.sessionId, deviceUid, venceEn: r.venceEn, recuperada: false };
  } catch (e) {
    if (!(e instanceof ErrorDispositivo) || e.codigo !== "resultado_desconocido") throw e;
    // El commit pudo aplicarse. Se reconcilia SOLO con el registro de ESTE intento (e.sessionId lo genera el servicio en este
    // intento y es único: 128 bits aleatorios). Sin identificador del intento no se adopta nada.
    if (typeof e.sessionId !== "string" || e.sessionId.length === 0) throw e;
    const t0 = (o.ahora ?? Date.now)();
    const r = await o.servicio.leerRegistro(deviceUid, e.sessionId);
    if (r && r.sessionId === e.sessionId && r.deviceUid === deviceUid
        && r.patientId === sesion.patientId && r.patientAlias === sesion.patientAlias && r.gameId === sesion.gameId
        && r.duration === sesion.duration && r.difficulty === sesion.difficulty
        && r.therapySide === sesion.therapySide && r.sessionType === sesion.sessionType
        && r.publicadaEn !== null && t0 - r.publicadaEn < 5 * 60_000 && r.venceEn !== null) {
      // Es nuestra. Puede estar ya en cualquier estado (p. ej. la Quest la inició entre medias): la pantalla sigue su estado real.
      return { sessionId: r.sessionId, deviceUid, venceEn: r.venceEn, recuperada: true };
    }
    throw e; // no se pudo confirmar: el llamante debe revisar el estado antes de repetir
  }
}
