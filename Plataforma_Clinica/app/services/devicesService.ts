// Instancia del servicio de dispositivos ligada a la app (Firebase real o emuladores según app/services/firebase.ts).
// Sin pantallas todavía: las usarán PR5c-2/PR5c-3.
import { db, auth } from "./firebase";
import { crearServicioDispositivos } from "../domain/devices";

export const dispositivos = crearServicioDispositivos({ db, auth });
export {
  ErrorDispositivo, siguienteAliasPaciente, normalizarCodigo, estadoVista, generarSessionId,
  type DispositivoVista, type SesionParaDispositivo, type RegistroVista, type EstadoVistaSesion,
  type EstadoRegistro, type CodigoErrorDispositivo, type OpcionesPublicacion,
} from "../domain/devices";
