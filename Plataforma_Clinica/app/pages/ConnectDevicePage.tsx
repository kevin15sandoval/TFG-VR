// Publicación de la sesión en una Quest (PR6 web). Usa publicarSesionClinica (app/services/sessionPublish.ts) -> publicarSesionEnDispositivo:
// la Quest recibe SOLO el pid opaco y el alias (nunca el nombre ni el id de Firestore) y se sigue el estado REAL del registro
// (pendiente -> en curso -> resultado). Sustituye al camino antiguo publishActiveSession (ruta raíz sesion_activa/current).
import { useState, useEffect, useRef } from "react";
import { ArrowLeft, Headset, Activity, X, Loader2, RotateCcw, ArrowRight, AlertTriangle, CheckCircle } from "lucide-react";
import { doc, onSnapshot } from "firebase/firestore";
import type { Patient, SessionConfig } from "../domain/types";
import { Card, Badge, AvatarIcon } from "../components/shared";
import { cx } from "../utils/helpers";
import { MINIGAMES } from "../config/gameConfig";
import { db } from "../services/firebase";
import { dispositivos, estadoVista, type DispositivoVista, type RegistroVista } from "../services/devicesService";
import { publicarSesionClinica } from "../services/sessionPublish";

interface ConnectDevicePageProps {
  config: SessionConfig;
  patients: Patient[];
  onSessionSent: (sessionId: string) => void;
  onBack: () => void;
  /** Lleva a «Dispositivos VR» para vincular una Quest. */
  onGoDevices?: () => void;
}

type Fase = "idle" | "sending" | "tracking" | "error";

export function ConnectDevicePage({ config, patients, onSessionSent, onBack, onGoDevices }: ConnectDevicePageProps) {
  const [fase, setFase] = useState<Fase>("idle");
  const [aviso, setAviso] = useState<string>("");
  const [quests, setQuests] = useState<DispositivoVista[] | null>(null);   // null = cargando
  const [errorQuests, setErrorQuests] = useState<string>("");
  const [deviceUid, setDeviceUid] = useState<string>("");
  const [sessionId, setSessionId] = useState<string>("");
  const [registro, setRegistro] = useState<RegistroVista | null>(null);
  const [, setReloj] = useState(0);
  const enviando = useRef(false); // guarda de doble envío (doble clic / dos pestañas lo cubre el servicio)
  const cancelando = useRef(false); // guarda de doble clic al cancelar
  // La callback se guarda en una ref: si estuviera en las dependencias del efecto, cada re-render del padre
  // re-suscribiría la lectura y dispararía onSessionSent varias veces.
  const onSentRef = useRef(onSessionSent);
  onSentRef.current = onSessionSent;
  const patient = patients.find(p => p.id === config.patientId);
  const game = MINIGAMES.find(g => g.id === config.selectedGame);
  const pacienteActivo = patient?.status === "activo";

  // Quests propias y VINCULADAS (en tiempo real). Si hay una sola se elige sola.
  useEffect(() => {
    let baja: (() => void) | undefined;
    try {
      baja = dispositivos.listarMisDispositivos(
        (lista) => {
          const vinculadas = lista.filter((d) => d.estado === "vinculado");
          setQuests(vinculadas); setErrorQuests("");
          setDeviceUid((actual) => (vinculadas.some((d) => d.uid === actual) ? actual : vinculadas.length === 1 ? vinculadas[0].uid : ""));
        },
        (e) => { setQuests([]); setErrorQuests(e.message); },
      );
    } catch (e) { setQuests([]); setErrorQuests(e instanceof Error ? e.message : "No se pudieron cargar las Quest."); }
    return () => baja?.();
  }, []);

  // Seguimiento del registro de la sesión publicada.
  useEffect(() => {
    if (!sessionId || !deviceUid) return;
    const baja = dispositivos.suscribirRegistro(deviceUid, sessionId, setRegistro, (e) => setAviso(e.message));
    return baja;
  }, [sessionId, deviceUid]);

  // «Vencida» se deduce con la hora: refresco ligero mientras está pendiente.
  useEffect(() => {
    if (fase !== "tracking") return;
    const t = setInterval(() => setReloj((n) => n + 1), 15000);
    return () => clearInterval(t);
  }, [fase]);

  // Resultado: el documento sesiones/{sessionId} lo crea la Quest al terminar (id == sessionId).
  useEffect(() => {
    if (!sessionId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let notificado = false;
    const baja = onSnapshot(doc(db, "sesiones", sessionId), (s) => {
      if (s.exists() && !notificado) {
        notificado = true;
        timer = setTimeout(() => onSentRef.current(sessionId), 1000);
      }
    }, () => { /* sin permiso o sin red: el estado del registro sigue informando */ });
    return () => { if (timer) clearTimeout(timer); baja(); };
  }, [sessionId]);

  async function handleSend() {
    if (!patient || enviando.current) return;
    enviando.current = true;
    setFase("sending"); setAviso("");
    try {
      const r = await publicarSesionClinica({ db, servicio: dispositivos, config, deviceUid });
      setSessionId(r.sessionId); setRegistro(null); setFase("tracking");
      if (r.recuperada) setAviso("La conexión se cortó al enviar, pero la sesión sí llegó: se sigue su estado.");
    } catch (e) {
      setAviso(e instanceof Error && e.message ? e.message : "No se pudo enviar la sesión.");
      setFase("error");
    } finally { enviando.current = false; }
  }

  async function handleCancelar() {
    if (!sessionId || !deviceUid || cancelando.current) return;
    cancelando.current = true;
    try { await dispositivos.cancelarSesion(deviceUid, sessionId); }
    catch (e) { setAviso(e instanceof Error ? e.message : "No se pudo cancelar la sesión."); }
    finally { cancelando.current = false; }
  }

  function enviarDeNuevo() { setSessionId(""); setRegistro(null); setAviso(""); setFase("idle"); }

  const vista = registro ? estadoVista(registro, Date.now()) : null;
  const terminadaSinResultado = fase === "tracking" && (vista === "cancelada" || vista === "vencida" || vista === "interrumpida" || vista === "sin_respuesta");
  const puedeEnviar = fase === "idle" && !!patient && !!game && pacienteActivo && deviceUid !== "";

  return (
    <div className="p-4 sm:p-6 md:p-8 max-w-2xl mx-auto">
      <div className="flex items-center gap-3 mb-8">
        <button onClick={onBack} disabled={fase === "sending"} aria-label="Volver" title={fase === "sending" ? "Espera a que termine el envío" : undefined} className="w-9 h-9 rounded-xl border disabled:opacity-40 disabled:cursor-not-allowed border-slate-200 hover:bg-slate-50 flex items-center justify-center cursor-pointer transition-colors text-slate-500">
          <ArrowLeft size={16} />
        </button>
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Iniciar sesión en Meta Quest 3</h1>
          <p className="text-slate-500 text-sm">Envía la sesión a las gafas para comenzar</p>
        </div>
      </div>

      {patient && game && (
        <Card className="p-5 mb-6">
          <div className="flex items-center gap-4 flex-wrap">
            <AvatarIcon initials={patient.initials} colorIdx={patient.colorIdx} />
            <div className="flex-1">
              <div className="font-bold text-slate-800 text-sm">{patient.name}</div>
              <div className="text-xs text-slate-400">{patient.diagnosis}</div>
            </div>
            <div className={cx("flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold", game.bg, game.border)}>
              <game.Icon size={13} className={game.iconColor} /> {game.name}
            </div>
            <div className="flex gap-2 flex-wrap">
              <Badge color="blue">{config.duration} min</Badge>
              <Badge color="amber">{config.difficulty}</Badge>
              <Badge color={config.therapySide === "Izquierdo" ? "blue" : config.therapySide === "Derecho" ? "purple" : "amber"}>{config.therapySide}</Badge>
            </div>
          </div>
        </Card>
      )}

      {patient && !pacienteActivo && (
        <div role="alert" className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" /> Este paciente no está activo: solo los pacientes activos pueden recibir sesiones nuevas.
        </div>
      )}

      {/* Elección de Quest (solo antes de enviar) */}
      {fase === "idle" || fase === "error" ? (
        <Card className="p-5 mb-6">
          <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2"><Headset size={15} className="text-violet-500" /> Quest de destino</h3>
          {quests === null && <p className="text-sm text-slate-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Buscando tus Quest vinculadas…</p>}
          {errorQuests && <p role="alert" className="text-sm text-rose-600">{errorQuests}</p>}
          {quests !== null && quests.length === 0 && !errorQuests && (
            <div className="text-sm text-slate-600">
              <p className="mb-3">No tienes ninguna Quest vinculada. Vincula una para poder enviar sesiones.</p>
              {onGoDevices && <button type="button" onClick={onGoDevices} className="px-4 py-2 rounded-xl border border-blue-200 text-blue-700 text-sm font-semibold hover:bg-blue-50 cursor-pointer">Ir a Dispositivos VR</button>}
            </div>
          )}
          {quests !== null && quests.length > 0 && (
            <div role="group" aria-label="Quest de destino" className="space-y-2">
              {quests.map((d) => (
                <button key={d.uid} type="button" data-quest aria-pressed={deviceUid === d.uid} onClick={() => setDeviceUid(d.uid)}
                  className={cx("w-full min-h-[44px] text-left px-4 py-2.5 rounded-xl border text-sm font-semibold cursor-pointer transition-colors",
                    deviceUid === d.uid ? "border-blue-500 bg-blue-50 text-blue-800" : "border-slate-200 text-slate-700 hover:bg-slate-50")}>
                  {d.alias ?? "Quest sin nombre"}
                </button>
              ))}
            </div>
          )}
        </Card>
      ) : null}

      <Card className="p-8 text-center mb-6" >
        <div aria-live="polite">
        {fase === "idle" && (
          <div className="py-2">
            <div className="w-20 h-20 rounded-2xl bg-violet-100 flex items-center justify-center mx-auto mb-4">
              <Headset size={36} className="text-violet-600" />
            </div>
            <h3 className="text-lg font-bold text-slate-800 mb-2">Listo para enviar</h3>
            <p className="text-sm text-slate-500 mb-1">Asegúrate de que las gafas están encendidas</p>
            <p className="text-xs text-slate-400">y la app NeuroVR Rehab está abierta</p>
          </div>
        )}
        {fase === "sending" && (
          <div className="py-4">
            <Loader2 size={36} className="animate-spin text-blue-500 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-600">Enviando sesión a las gafas...</p>
          </div>
        )}
        {fase === "tracking" && (vista === null || vista === "pendiente") && (
          <div className="py-2">
            <div className="w-20 h-20 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-4"><Loader2 size={36} className="text-amber-600 animate-spin" /></div>
            <h3 className="text-lg font-bold text-amber-700 mb-2">Esperando a la Quest</h3>
            <p className="text-sm text-slate-500">La sesión está enviada. Se iniciará cuando el paciente la acepte en las gafas.</p>
            <button type="button" onClick={handleCancelar} className="mt-4 px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer">Cancelar sesión</button>
          </div>
        )}
        {fase === "tracking" && (vista === "en_curso" || vista === "cancelacion_solicitada") && (
          <div className="py-2">
            <div className="w-20 h-20 rounded-full bg-blue-100 flex items-center justify-center mx-auto mb-4"><Activity size={36} className="text-blue-600 animate-pulse" /></div>
            <h3 className="text-lg font-bold text-blue-700 mb-2">El paciente está jugando</h3>
            <p className="text-sm text-slate-500">Esperando resultados de la sesión...</p>
          </div>
        )}
        {fase === "tracking" && vista === "completada" && (
          <div className="py-2">
            <div className="w-20 h-20 rounded-full bg-emerald-100 flex items-center justify-center mx-auto mb-4"><CheckCircle size={36} className="text-emerald-600" /></div>
            <h3 className="text-lg font-bold text-emerald-700 mb-2">¡Sesión completada!</h3>
            <p className="text-sm text-slate-500">Cargando resultados...</p>
          </div>
        )}
        {terminadaSinResultado && (
          <div className="py-4">
            <X size={36} className="text-rose-500 mx-auto mb-3" />
            <p className="text-sm font-semibold text-rose-600">
              {vista === "cancelada" ? "La sesión se canceló." : vista === "vencida" ? "La sesión caducó sin que la Quest la iniciara." : "La sesión terminó sin completarse."}
            </p>
          </div>
        )}
        {fase === "error" && (
          <div className="py-4">
            <X size={36} className="text-rose-500 mx-auto mb-3" />
            <p role="alert" className="text-sm font-semibold text-rose-600">Error al enviar la sesión</p>
          </div>
        )}
        </div>
        {aviso && fase !== "idle" && <p role="alert" className="mt-3 text-xs text-slate-500">{aviso}</p>}
      </Card>

      <Card className="p-5 mb-6">
        <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2">
          <Headset size={15} className="text-violet-500" /> Pasos para iniciar
        </h3>
        <div className="space-y-2">
          {[
            "1. Enciende las gafas Meta Quest 3 y abre la app NeuroVR Rehab",
            "2. Elige la Quest de destino (debe estar vinculada a tu cuenta)",
            "3. Pulsa el botón de abajo para enviar la sesión",
            "4. En las gafas se mostrará solo el alias del paciente, nunca su nombre",
            "5. Los resultados aparecerán aquí cuando el paciente termine",
          ].map(step => (
            <div key={step} className="flex items-center gap-2 text-xs text-slate-600">
              <div className="w-1.5 h-1.5 rounded-full bg-blue-400 flex-shrink-0" />
              {step}
            </div>
          ))}
        </div>
      </Card>

      {(fase === "idle") && (
        <button onClick={handleSend} disabled={!puedeEnviar}
          className="w-full min-h-[52px] py-4 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-blue-300/40 transition-all">
          <Headset size={18} /> Enviar sesión a las gafas <ArrowRight size={16} />
        </button>
      )}
      {fase === "sending" && (
        <div className="w-full py-4 rounded-xl bg-blue-100 text-blue-600 text-sm font-semibold flex items-center justify-center gap-2">
          <Loader2 size={16} className="animate-spin" /> Enviando...
        </div>
      )}
      {fase === "error" && (
        <button onClick={() => { setFase("idle"); setAviso(""); }}
          className="w-full min-h-[52px] py-4 rounded-xl bg-rose-500 hover:bg-rose-600 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer transition-all">
          <RotateCcw size={16} /> Reintentar
        </button>
      )}
      {terminadaSinResultado && (
        <button onClick={enviarDeNuevo}
          className="w-full min-h-[52px] py-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer transition-all">
          <RotateCcw size={16} /> Enviar de nuevo
        </button>
      )}
    </div>
  );
}
