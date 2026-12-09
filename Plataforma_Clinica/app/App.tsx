import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { Routes, Route, useNavigate, useLocation } from "react-router-dom";
import {
  LayoutDashboard, Users, PlayCircle, Gamepad2, History,
  Settings, Brain, TrendingUp, Search, Plus, Eye, Hand,
  Move, Shield, Sparkles, CheckCircle, Timer, Award,
  ChevronRight, ArrowRight, RotateCcw, Headset, Activity,
  Calendar, Download, Filter, Target, Trophy, User,
  BarChart3, Gem, ArrowLeft, Zap, Layers, Crosshair,
  Pencil, Trash2, Archive, X, Save, Bell, Monitor, Lock, ChevronDown,
  Loader2, LogOut, Menu,
} from "lucide-react";
import type { User as FirebaseUser } from "firebase/auth";
import { logout } from "./services/auth";
import { pacienteArchivado, reescribirSesiones, sesionesDePaciente, contarSesionesAmbiguas, TEXTO_SESION_AMBIGUA } from "./domain/patientIdentity";
import {
  LineChart, Line, AreaChart, Area,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { generatePatientReport } from "./services/pdfReport";
import type { Patient, SessionRecord, SessionConfig, Screen } from "./domain/types";
import {
  subscribePatients, subscribeSessions,
  addPatient, updatePatient, archivePatient, deactivatePatient, reactivatePatient,
  updateSession,
  createDeviceLink, subscribeDeviceLink, db,
} from "./services/db";
import { collection, query, where, limit, onSnapshot } from "firebase/firestore";
import { sinPropagar, crearGuardaEnCurso } from "./domain/cardActions";

// INC-02: evita el doble envío de «Archivar» (una segunda petición con el mismo id mientras la primera sigue en curso se ignora).
const guardaArchivado = crearGuardaEnCurso();

// ═══════════════════════════════════════════════════════════════════════════
// IMPORTS MODULARIZADOS
// ═══════════════════════════════════════════════════════════════════════════

import { ConnectDevicePage } from "./pages/ConnectDevicePage";
import { ResultsPage } from "./pages/ResultsPage.tsx";
import type { ResultsTarget } from "./utils/resultsView";
import { GameSpecPage } from "./pages/GameSpecPage";
import { SessionDetailPage } from "./pages/SessionDetailPage";
import { PatientProfilePage } from "./pages/PatientProfilePage";
import { DevicesPage } from "./pages/DevicesPage";
// ═══════════════════════════════════════════════════════════════════════════

import { cx, getInitials } from "./utils/helpers";
import {
  normalizeDuration, normalizeSession,
  selectPatientSessions, filterByRange, computeStats, buildChartData,
  resolveActivePatientId, deriveHistoryStatus, formatDuration, qualityLabel,
  normalizeAll, sumDuration, formatTotalDuration, durationNotice, originLabel, formatRawDuration,
  type HistoryRange,
} from "./utils/sessionHistory";
import { AVATAR_COLORS, SIDES, DIFFICULTIES, HEIGHTS, SESSION_TYPES, DURATIONS, ALTURA_EN_CONTRATO } from "./domain/constants";
import { GAME_CONFIG_FIELDS, getGameConfig, getGameInfo } from "./config/gameConfig";
import { AvatarIcon, Badge, ProgressBar } from "./components/shared";

// ─── TIPOS — importados desde ./types ─────────────────────────────────────────
// Patient, SessionRecord, SessionConfig, Screen

// ═══════════════════════════════════════════════════════════════════════════

const MINIGAMES = [
  { id: "gems", name: "Recolectar gemas", description: "Ejercicio de alcance funcional y coordinación ojo-mano", Icon: Sparkles, difficulty: "Media", diffColor: "amber", area: "Alcance · Coordinación ojo-mano", bg: "bg-blue-50", iconBg: "bg-blue-100", iconColor: "text-blue-600", border: "border-blue-200" },
  { id: "vault_escape", name: "Laser Vault Escape", description: "Planificación motora y precisión evitando obstáculos láser", Icon: Lock, difficulty: "Media", diffColor: "amber", area: "Planificación · Control postural · Función ejecutiva", bg: "bg-slate-50", iconBg: "bg-slate-100", iconColor: "text-slate-600", border: "border-slate-200" },
  { id: "urban_attention_quest", name: "Urban Attention Quest", description: "Navegación 360° y rehabilitación de negligencia espacial", Icon: Crosshair, difficulty: "Media", diffColor: "amber", area: "Negligencia espacial · Rotación cervical · Orientación", bg: "bg-cyan-50", iconBg: "bg-cyan-100", iconColor: "text-cyan-600", border: "border-cyan-200" },
  { id: "luggage_handler", name: "Luggage Handler", description: "Entrenamiento de fuerza, resistencia y rotación de tronco", Icon: Layers, difficulty: "Media", diffColor: "amber", area: "Fuerza · Resistencia · Rotación de tronco", bg: "bg-orange-50", iconBg: "bg-orange-100", iconColor: "text-orange-600", border: "border-orange-200" },
];

// Especificaciones clínicas de los juegos
export const GAME_SPECIFICATIONS: Record<string, any> = {
  gems: {
    id: "gems",
    name: "Recolectar gemas",
    description: "Ejercicio de alcance funcional multidireccional con componente de coordinación visomotora",
    targetMuscles: [
      { name: "Deltoides anterior", activation: 90, description: "Flexión y elevación del brazo" },
      { name: "Deltoides medio", activation: 85, description: "Abducción del hombro" },
      { name: "Deltoides posterior", activation: 70, description: "Extensión y estabilización" },
      { name: "Trapecio superior", activation: 75, description: "Elevación escapular" },
      { name: "Serrato anterior", activation: 80, description: "Rotación escapular ascendente" },
      { name: "Tríceps braquial", activation: 65, description: "Extensión de codo en alcance" },
      { name: "Bíceps braquial", activation: 60, description: "Control excéntrico" },
      { name: "Músculos del manguito rotador", activation: 75, description: "Estabilización glenohumeral" },
    ],
    primaryMovements: [
      "Flexión de hombro (0-180°)",
      "Abducción de hombro (0-180°)",
      "Extensión de codo",
      "Alcance funcional multidireccional",
    ],
    secondaryMovements: [
      "Rotación externa/interna de hombro",
      "Aducción horizontal",
      "Prono-supinación de antebrazo",
      "Estabilización de tronco",
    ],
    workZones: [
      { zone: "Alto", percentage: 35, description: "Flexión de hombro >120°. Trabaja rango final de movimiento y fuerza anti-gravitatoria." },
      { zone: "Medio", percentage: 40, description: "Flexión 60-120°. Rango funcional principal para AVDs. Mayor volumen de trabajo." },
      { zone: "Lateral", percentage: 15, description: "Abducción >60°. Enfatiza deltoides medio y estabilizadores escapulares." },
      { zone: "Bajo", percentage: 10, description: "Alcance por debajo de hombro. Trabaja extensión y control excéntrico." },
    ],
    therapeuticBenefits: [
      "Mejora del rango de movimiento activo del hombro",
      "Fortalecimiento de musculatura estabilizadora escapular",
      "Desarrollo de coordinación ojo-mano",
      "Entrenamiento de alcance funcional para AVDs",
      "Mejora de la propiocepción y control motor",
      "Incremento de resistencia muscular en miembro superior",
    ],
    contraindications: [
      "Luxación glenohumeral reciente (<6 semanas)",
      "Fractura no consolidada de miembro superior",
      "Tendinopatía aguda del manguito rotador",
      "Síndrome de pinzamiento subacromial severo sin tratamiento",
      "Dolor que aumenta con el movimiento (>7/10)",
    ],
    progressionCriteria: {
      beginner: "Precisión <70%, Tiempo >12s/mov. Iniciar con velocidad lenta y menor cantidad de objetivos.",
      intermediate: "Precisión 70-85%, Tiempo 7-12s/mov. Aumentar velocidad y cantidad de objetivos.",
      advanced: "Precisión >85%, Tiempo <7s/mov. Introducir distractores y objetivos más pequeños.",
    },
    clinicalNotes: `
<div class="clinical-notes-content">
  <div class="notes-section">
    <div class="section-title">Dosificación recomendada:</div>
    <ul class="notes-list">
      <li>Frecuencia: 3-5 sesiones/semana</li>
      <li>Duración: 5-10 minutos por sesión</li>
      <li>Progresión: Aumentar dificultad cada 2-3 sesiones si se mantiene precisión >80%</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Indicadores de fatiga:</div>
    <ul class="notes-list">
      <li>Aumento progresivo del tiempo de respuesta (>20% respecto al inicio)</li>
      <li>Disminución de precisión (>15% respecto a sesiones previas)</li>
      <li>Aparición de compensaciones (elevación escapular excesiva, inclinación de tronco)</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Ajustes según patología:</div>
    <ul class="notes-list">
      <li><strong>Ictus:</strong> Énfasis en lado afecto, progresión lenta, pausas frecuentes</li>
      <li><strong>Hemiparesia:</strong> Priorizar control sobre velocidad, integrar lado sano gradualmente</li>
      <li><strong>Lesión de plexo braquial:</strong> Evitar rangos extremos inicialmente, enfatizar zona media</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Integración con otras terapias:</div>
    <ul class="notes-list">
      <li><strong>Complementa bien con:</strong> Estiramientos pasivos, movilizaciones glenohumerales, fortalecimiento resistido</li>
      <li><strong>Realizar después de:</strong> Calentamiento, movilizaciones articulares</li>
      <li><strong>Realizar antes de:</strong> Ejercicios de fuerza máxima, actividades de alta demanda</li>
    </ul>
  </div>
</div>
    `.trim(),
  },
  vault_escape: {
    id: "vault_escape",
    name: "Laser Vault Escape",
    description: "Ejercicio de doble tarea (cognitivo-motora) para planificación motora, control postural y función ejecutiva",
    targetMuscles: [
      { name: "Deltoides (anterior, medio, posterior)", activation: 85, description: "Alcance multidireccional y elevación" },
      { name: "Core (recto abdominal, oblicuos)", activation: 80, description: "Estabilización de tronco durante movimiento" },
      { name: "Trapecio y romboides", activation: 70, description: "Control escapular" },
      { name: "Cuádriceps y glúteos", activation: 75, description: "Agacharse y levantarse" },
      { name: "Manguito rotador", activation: 70, description: "Estabilización glenohumeral" },
    ],
    primaryMovements: [
      "Alcance selectivo multidireccional",
      "Control postural dinámico",
      "Flexión y extensión de tronco",
      "Cruce de línea media",
      "Coordinación bilateral",
    ],
    secondaryMovements: [
      "Rotación de tronco",
      "Flexión de rodillas (agacharse)",
      "Planificación de trayectorias",
      "Inhibición motora (evitar láser)",
    ],
    workZones: [
      { zone: "Alto", percentage: 25, description: "Paneles por encima de la cabeza. Trabaja flexión máxima de hombro." },
      { zone: "Medio", percentage: 45, description: "Altura del pecho. Rango funcional principal." },
      { zone: "Bajo", percentage: 20, description: "Paneles bajos. Requiere agacharse, trabaja miembros inferiores." },
      { zone: "Cruce línea media", percentage: 10, description: "Paneles en lado contralateral. Compensación hemisférica." },
    ],
    therapeuticBenefits: [
      "Entrenamiento de doble tarea (motor + cognitivo)",
      "Mejora de función ejecutiva y planificación",
      "Desarrollo de control inhibitorio",
      "Trabajo de memoria de trabajo espacial",
      "Mejora de coordinación ojo-mano con obstáculos",
      "Entrenamiento de resolución de problemas dinámicos",
      "Mejora de atención sostenida",
    ],
    contraindications: [
      "Episodios epilépticos no controlados (estímulos visuales intensos)",
      "Dolor severo al movimiento (>7/10)",
      "Inestabilidad postural severa sin soporte",
      "Mareos o vértigo no resuelto",
      "Ansiedad severa (el ambiente puede ser estresante)",
    ],
    progressionCriteria: {
      beginner: "Láser estáticos, espacios amplios, sin tiempo límite. Enfoque en confianza.",
      intermediate: "Láser móviles, 8 paneles, 3 minutos. Trabaja planificación y memoria.",
      advanced: "Láser parpadeantes, 10+ paneles, 2 minutos, secuencia numérica. Máxima demanda cognitiva.",
    },
    clinicalNotes: `
<div class="clinical-notes-content">
  <div class="notes-section">
    <div class="section-title">Evidencia científica:</div>
    <ul class="notes-list">
      <li><strong>Dual-task training:</strong> Combinación motor + cognitivo mejora outcomes en ictus (>20% vs. monotarea)</li>
      <li><strong>Gamificación:</strong> Narrativa ("escapar") aumenta adherencia +35%</li>
      <li><strong>Feedback inmediato:</strong> Acelera aprendizaje motor</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Dosificación:</div>
    <ul class="notes-list">
      <li>Frecuencia: 3-4 sesiones/semana</li>
      <li>Duración: 3-5 minutos (alta demanda cognitiva)</li>
      <li>Descanso: 2-3 minutos entre sesiones</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Indicadores de progreso:</div>
    <ul class="notes-list">
      <li>Disminución de toques de láser (mejor planificación)</li>
      <li>Reducción de tiempo por panel (velocidad de procesamiento)</li>
      <li>Mayor número de cruces de línea media</li>
      <li>Aumento de rango vertical</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Ajustes terapéuticos:</div>
    <ul class="notes-list">
      <li><strong>Fase aguda:</strong> Pocos láser, sin tiempo, enfoque en alcance básico</li>
      <li><strong>Fase subaguda:</strong> Introducir planificación, cruces de línea media</li>
      <li><strong>Fase crónica:</strong> Máxima dificultad, secuencias, entrenamiento funcional</li>
    </ul>
  </div>
</div>
    `.trim(),
  },
  urban_attention_quest: {
    id: "urban_attention_quest",
    name: "Urban Attention Quest",
    description: "Rehabilitación específica de negligencia espacial unilateral (hemineglect), orientación y navegación 360° con detección por mirada",
    targetMuscles: [
      { name: "Esternocleidomastoideo", activation: 90, description: "Rotación cervical izquierda/derecha" },
      { name: "Trapecio superior", activation: 85, description: "Extensión cervical" },
      { name: "Escalenos", activation: 75, description: "Flexión lateral cervical" },
      { name: "Esplenio de la cabeza", activation: 80, description: "Extensión y rotación cervical" },
      { name: "Core y erectores espinales", activation: 70, description: "Estabilización durante giros" },
    ],
    primaryMovements: [
      "Rotación cervical (0-90° bilateral)",
      "Rotación de tronco 360°",
      "Flexión/extensión cervical",
      "Escaneo visual activo",
      "Búsqueda visual bilateral",
    ],
    secondaryMovements: [
      "Estabilización postural durante giros",
      "Cambios de peso corporal",
      "Coordinación ojo-cabeza",
      "Planificación de secuencias espaciales",
    ],
    workZones: [
      { zone: "Lado izquierdo", percentage: 25, description: "Detección de negligencia izquierda (común post-ictus)." },
      { zone: "Lado derecho", percentage: 25, description: "Comparación bilateral para asimetría." },
      { zone: "Detrás (180°)", percentage: 20, description: "Requiere giro completo. Trabaja conciencia espacial posterior." },
      { zone: "Arriba/abajo", percentage: 30, description: "Rango vertical completo. Flexión/extensión cervical." },
    ],
    therapeuticBenefits: [
      "Detección temprana de negligencia espacial unilateral",
      "Rehabilitación de hemineglect (déficit post-ictus frecuente)",
      "Mejora de escaneo visual sistemático",
      "Entrenamiento de rotación cervical funcional",
      "Desarrollo de orientación espacial urbana (AVD)",
      "Trabajo de atención sostenida y dividida",
      "Mejora de confianza en navegación y giros",
      "Transferencia a actividades cotidianas (cruzar calles, buscar objetos)",
    ],
    contraindications: [
      "Espondilosis cervical severa no tratada",
      "Mareos o vértigo posicional no resuelto",
      "Síndrome vertiginoso agudo",
      "Dolor cervical agudo (>7/10)",
      "Inestabilidad atlantoaxial",
      "Hernias cervicales con compresión neural activa",
    ],
    progressionCriteria: {
      beginner: "Targets solo frente y lados, sin tiempo, asistencia con flechas. Familiarización.",
      intermediate: "Targets bilaterales + algunos atrás, secuencia obligatoria, 3 minutos. Detecta negligencia.",
      advanced: "Targets 360° completo, 15-20 objetivos, 2 minutos, sin asistencia. Autonomía máxima.",
    },
    clinicalNotes: `
<div class="clinical-notes-content">
  <div class="notes-section">
    <div class="section-title">Evidencia para negligencia espacial:</div>
    <ul class="notes-list">
      <li><strong>Prevalencia:</strong> 30-50% de pacientes post-ictus hemisferio derecho presentan hemineglect</li>
      <li><strong>Impacto funcional:</strong> Negligencia reduce independencia AVD en 60%</li>
      <li><strong>VR efectividad:</strong> Entornos virtuales mejoran transferencia vs. terapia convencional (+40%)</li>
      <li><strong>Detección por mirada:</strong> Mide atención visual pura, sin compensación manual</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Métricas claves:</div>
    <ul class="notes-list">
      <li><strong>Asimetría:</strong> >20% = negligencia moderada, >30% = severa</li>
      <li><strong>Tiempos de reacción:</strong> Diferencia izq/der >1s indica hemineglect</li>
      <li><strong>Rotaciones 180°:</strong> <2 en sesión = evita espacio posterior</li>
      <li><strong>Score negligencia:</strong> <70 requiere intervención intensiva</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Protocolo recomendado:</div>
    <ul class="notes-list">
      <li>Semanas 1-4: Nivel FÁCIL, énfasis en exploración sin presión</li>
      <li>Semanas 5-8: Nivel MEDIA, feedback activo de asimetría</li>
      <li>Semanas 9-12: Nivel DIFÍCIL, autonomía completa</li>
      <li>Frecuencia: 3-5 sesiones/semana, 10-15 min/sesión</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Complementar con:</div>
    <ul class="notes-list">
      <li><strong>Prismas ópticos:</strong> Tratamiento convencional paralelo</li>
      <li><strong>Estimulación vestibular:</strong> Mejora orientación espacial</li>
      <li><strong>Escaneo visual guiado:</strong> Transferir estrategias a vida real</li>
      <li><strong>Práctica en entornos reales:</strong> Salidas supervisadas a exteriores</li>
    </ul>
  </div>
</div>
    `.trim(),
  },
  luggage_handler: {
    id: "luggage_handler",
    name: "Luggage Handler",
    description: "Ejercicio de manipulación de objetos virtuales para mejorar rango de movimiento, resistencia motora y rotación de tronco funcional",
    targetMuscles: [
      { name: "Deltoides (anterior, medio, posterior)", activation: 85, description: "Levantamiento y elevación de maletas" },
      { name: "Bíceps braquial y braquiorradial", activation: 80, description: "Flexión de codo y agarre" },
      { name: "Tríceps braquial", activation: 70, description: "Extensión de codo al colocar" },
      { name: "Trapecio superior y medio", activation: 75, description: "Elevación y retracción escapular" },
      { name: "Core (recto abdominal, oblicuos)", activation: 80, description: "Estabilización durante giros" },
      { name: "Erectores espinales", activation: 75, description: "Control de columna bajo carga" },
      { name: "Cuádriceps y glúteos", activation: 60, description: "Agacharse y levantarse" },
    ],
    primaryMovements: [
      "Alcance y manipulación de objetos virtuales",
      "Rotación de tronco izquierda/derecha",
      "Transferencia de peso bilateral",
      "Alcance multidireccional sin resistencia física",
      "Agarre y control motor fino",
    ],
    secondaryMovements: [
      "Flexión y extensión de codo",
      "Abducción y flexión de hombro",
      "Cruce de línea media",
      "Estabilización postural dinámica",
      "Coordinación bimanual",
    ],
    workZones: [
      { zone: "Zona Verde (Izquierda)", percentage: 35, description: "Rotación de tronco a izquierda. Trabajo de oblicuos y rotadores." },
      { zone: "Zona Amarilla (Derecha)", percentage: 35, description: "Rotación de tronco a derecha. Simetría bilateral." },
      { zone: "Zona Roja (Atrás)", percentage: 30, description: "Rotación 180°. Máxima demanda de movilidad troncal." },
    ],
    therapeuticBenefits: [
      "Mejora de rango de movimiento activo sin resistencia",
      "Desarrollo de resistencia motora por repeticiones de alto volumen",
      "Mejora de rotación de tronco funcional",
      "Entrenamiento de manipulación de objetos (AVD)",
      "Trabajo de coordinación bilateral",
      "Transferencia a tareas cotidianas (alcanzar, girar, colocar)",
      "Mejora de tolerancia al movimiento repetitivo",
    ],
    contraindications: [
      "Dolor lumbar agudo no controlado (>7/10)",
      "Hernia discal con compromiso neural activo",
      "Inestabilidad vertebral",
      "Hipertensión arterial no controlada (ejercicio de fuerza)",
      "Tendinopatía aguda de hombro",
      "Cirugía reciente de columna (<3 meses)",
    ],
    progressionCriteria: {
      beginner: "Pocas maletas, 2 zonas, 3 min, velocidad lenta. Enfoque en técnica y postura.",
      intermediate: "Mayor cantidad de maletas, 3 zonas, rotación completa, 3-5 min. Mayor volumen.",
      advanced: "Todas las maletas, velocidad alta, 5 min. Máximo volumen de repeticiones.",
    },
    clinicalNotes: `
<div class="clinical-notes-content">
  <div class="notes-section">
    <div class="section-title">Evidencia para entrenamiento de movimiento post-ictus:</div>
    <ul class="notes-list">
      <li><strong>Efectividad:</strong> Mejora rango de movimiento activo +30-45% en 8-12 semanas</li>
      <li><strong>Seguridad:</strong> No aumenta espasticidad ni deteriora función</li>
      <li><strong>Dosis óptima:</strong> 2-3 sesiones/semana, repeticiones de alto volumen</li>
      <li><strong>Transferencia funcional:</strong> Contexto realista mejora generalización a AVD</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Dosificación recomendada:</div>
    <ul class="notes-list">
      <li>Frecuencia: 2-3 sesiones/semana (mínimo 48h recuperación)</li>
      <li>Duración: 3-5 minutos por sesión (alta demanda muscular)</li>
      <li>Progresión: Aumentar peso cada 2-3 semanas si tolera bien</li>
      <li>Descanso: 2-3 minutos entre sesiones si se repiten</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Indicadores de progreso:</div>
    <ul class="notes-list">
      <li>Aumento del volumen total de repeticiones por sesión (+10-20% cada 2 semanas)</li>
      <li>Disminución del índice de fatiga motora (<0.3 = buen rendimiento)</li>
      <li>Mayor simetría en rotaciones (asimetría <20%)</li>
      <li>Mejora en precisión de colocación (>85%)</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Precauciones específicas:</div>
    <ul class="notes-list">
      <li><strong>Técnica correcta:</strong> Evitar flexión lumbar excesiva, mantener postura erecta</li>
      <li><strong>Respiración:</strong> Mantener respiración natural durante movimientos</li>
      <li><strong>Dolor:</strong> Detener si aparece dolor agudo (>4/10)</li>
      <li><strong>Fatiga motora:</strong> Si índice >0.5, reducir cantidad o duración siguiente sesión</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Ajustes terapéuticos por fase:</div>
    <ul class="notes-list">
      <li><strong>Fase aguda (1-3 meses):</strong> Pocas repeticiones, 2 zonas, 2-3 min, sin rotación atrás</li>
      <li><strong>Fase subaguda (3-6 meses):</strong> Aumentar volumen, 3 zonas, 3-5 min, incluir rotación</li>
      <li><strong>Fase crónica (6+ meses):</strong> Alto volumen, velocidad alta, máxima funcionalidad</li>
    </ul>
  </div>

  <div class="notes-section">
    <div class="section-title">Integración con otras terapias:</div>
    <ul class="notes-list">
      <li><strong>Combina bien con:</strong> Estiramientos de tronco, movilizaciones articulares, ejercicios de equilibrio</li>
      <li><strong>Realizar después de:</strong> Calentamiento cardiovascular (5-10 min)</li>
      <li><strong>Realizar antes de:</strong> Actividades de coordinación fina</li>
      <li><strong>Complementar con:</strong> Ejercicios de core específicos fuera de VR</li>
    </ul>
  </div>
</div>
    `.trim(),
  },
};

// NOTA: AVATAR_COLORS, SIDES, DIFFICULTIES, etc. ahora están en ./constants.ts
// NOTA: GAME_CONFIG_FIELDS ahora está en ./config/gameConfig.ts
// NOTA: Funciones cx(), getInitials(), formatDate() ahora están en ./utils/helpers.ts

const DIAGNOSES = ["Ictus isquémico", "Ictus hemorrágico", "AIT recurrente", "Ictus lacunar", "Hemorragia subaracnoidea"];

const DEFAULT_CONFIG: SessionConfig = {
  patientId: null, duration: 5, therapySide: "Izquierdo",
  difficulty: "Media", heightMode: "Media", sessionType: "Alcance", selectedGame: "",
};

// NOTA: Funciones cx(), getInitials(), formatDate() ahora están en ./utils/helpers.ts

// ─── MINIGAMES — importado desde ./config/gameConfig.ts ──────────────────────
// MINIGAMES array ahora en config/gameConfig.ts

// ─── UTILIDADES ────────────────────────────────────────────────────────────────
// Ya importadas desde módulos

// ─── COMPONENTES UI COMPARTIDOS ───────────────────────────────────────────────
// Ya importados desde ./components/shared

function OptionPill({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={cx("px-4 py-2 rounded-lg border text-sm font-medium transition-all duration-150 cursor-pointer", selected ? "bg-blue-600 border-blue-600 text-white shadow-md shadow-blue-200" : "bg-white border-slate-200 text-slate-600 hover:border-blue-300 hover:text-blue-600")}>
      {label}
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">{children}</p>;
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx("bg-white rounded-xl border border-slate-100 shadow-sm", className)}>{children}</div>;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <h2 className="text-base font-bold text-slate-800">{title}</h2>
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer transition-colors"><X size={16} /></button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

function ConfirmDialog({ message, onConfirm, onCancel, title = "¿Confirmar eliminación?", confirmLabel = "Eliminar", icon = "trash" }: {
  message: string; onConfirm: () => void; onCancel: () => void;
  title?: string; confirmLabel?: string; icon?: "trash" | "archive";
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6">
        <div className="w-12 h-12 rounded-full bg-rose-100 flex items-center justify-center mx-auto mb-4">{icon === "archive" ? <Archive size={20} className="text-rose-500" /> : <Trash2 size={20} className="text-rose-500" />}</div>
        <h3 className="text-base font-bold text-slate-800 text-center mb-2">{title}</h3>
        <p className="text-sm text-slate-500 text-center mb-6">{message}</p>
        <div className="flex gap-3">
          <button onClick={onCancel} className="flex-1 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer transition-all">Cancelar</button>
          <button onClick={onConfirm} className="flex-1 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-sm font-bold cursor-pointer transition-all">{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

// ─── PATIENT FORM ─────────────────────────────────────────────────────────────

function PatientForm({ initial, usedColorIdxs, onSave, onClose }: {
  initial?: Partial<Patient>;
  usedColorIdxs: number[];
  onSave: (p: Omit<Patient, "id" | "sessions" | "lastSession" | "progress" | "status">) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [age, setAge] = useState(String(initial?.age ?? ""));
  const [affectedSide, setAffectedSide] = useState(initial?.affectedSide ?? "Izquierdo");
  const [diagnosis, setDiagnosis] = useState(initial?.diagnosis ?? DIAGNOSES[0]);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const nextColor = useMemo(() => {
    for (let i = 0; i < AVATAR_COLORS.length; i++) {
      if (!usedColorIdxs.includes(i)) return i;
    }
    return Math.floor(Math.random() * AVATAR_COLORS.length);
  }, [usedColorIdxs]);

  function validate() {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = "El nombre es obligatorio";
    const ageN = parseInt(age);
    if (isNaN(ageN) || ageN < 1 || ageN > 120) e.age = "Edad inválida (1-120)";
    return e;
  }

  function handleSubmit() {
    const e = validate();
    if (Object.keys(e).length) { setErrors(e); return; }
    const initials = getInitials(name);
    onSave({ name: name.trim(), initials, age: parseInt(age), affectedSide, diagnosis, colorIdx: initial?.colorIdx ?? nextColor, notes });
    onClose();
  }

  return (
    <div className="space-y-4">
      <div>
        <label className="text-xs font-semibold text-slate-500 mb-1 block">Nombre completo *</label>
        <input value={name} onChange={e => { setName(e.target.value); setErrors(p => ({ ...p, name: "" })); }} placeholder="Nombre y apellidos" className={cx("w-full px-3 py-2.5 rounded-xl border text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-all", errors.name ? "border-rose-400" : "border-slate-200 focus:border-blue-400")} />
        {errors.name && <p className="text-xs text-rose-500 mt-1">{errors.name}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Edad *</label>
          <input value={age} onChange={e => { setAge(e.target.value); setErrors(p => ({ ...p, age: "" })); }} placeholder="Ej: 65" type="number" min={1} max={120} className={cx("w-full px-3 py-2.5 rounded-xl border text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition-all", errors.age ? "border-rose-400" : "border-slate-200 focus:border-blue-400")} />
          {errors.age && <p className="text-xs text-rose-500 mt-1">{errors.age}</p>}
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Estado</label>
          {/* Fase 5: el estado NO se edita aquí. Desactivar cancela sesiones pendientes y se hace desde la lista (botones de la tarjeta). */}
          <div className="w-full px-3 py-2.5 rounded-xl border border-slate-100 bg-slate-50 text-sm text-slate-500" title="Se cambia con Desactivar / Reactivar en la lista de pacientes">
            {initial?.status === "inactivo" ? "Inactivo" : "Activo"}
          </div>
        </div>
      </div>
      <div>
        <label className="text-xs font-semibold text-slate-500 mb-1 block">Diagnóstico</label>
        <select value={diagnosis} onChange={e => setDiagnosis(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 bg-white cursor-pointer transition-all">
          {DIAGNOSES.map(d => <option key={d}>{d}</option>)}
        </select>
      </div>
      <div>
        <label className="text-xs font-semibold text-slate-500 mb-1 block">Lado afectado</label>
        <div className="flex gap-2">
          {SIDES.map(s => <OptionPill key={s} label={s} selected={affectedSide === s} onClick={() => setAffectedSide(s)} />)}
        </div>
      </div>
      <div>
        <label className="text-xs font-semibold text-slate-500 mb-1 block">Notas clínicas</label>
        <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} placeholder="Observaciones, tolerancia al esfuerzo..." className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 resize-none transition-all" />
      </div>
      <div className="flex gap-3 pt-2">
        <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer transition-all">Cancelar</button>
        <button onClick={handleSubmit} className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold cursor-pointer transition-all flex items-center justify-center gap-2">
          <Save size={14} /> {initial ? "Guardar cambios" : "Añadir paciente"}
        </button>
      </div>
    </div>
  );
}

// ─── SIDEBAR ──────────────────────────────────────────────────────────────────

const NAV = [
  { id: "dashboard", label: "Dashboard", Icon: LayoutDashboard },
  { id: "patients", label: "Pacientes", Icon: Users },
  { id: "new-session", label: "Nueva sesión", Icon: PlayCircle },
  { id: "minigames", label: "Minijuegos", Icon: Gamepad2 },
  { id: "history", label: "Historial", Icon: History },
  { id: "devices", label: "Dispositivos VR", Icon: Headset },
  { id: "settings", label: "Configuración", Icon: Settings },
] as const;

// Navegación principal. A partir de `lg` (1024 px) es la barra lateral fija de siempre; por debajo es un menú plegable
// (fuera de pantalla e invisible para el teclado mientras está cerrado) con fondo, cierre con Escape y foco gestionado.
function Sidebar({ current, onNavigate, activeCount, user, onLogout, open, onClose }: {
  current: Screen; onNavigate: (s: Screen) => void;
  activeCount: number; user: FirebaseUser; onLogout: () => void;
  open: boolean; onClose: () => void;
}) {
  const cerrar = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) cerrar.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const alTeclear = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", alTeclear);
    return () => window.removeEventListener("keydown", alTeclear);
  }, [open, onClose]);
  return (
    <>
    {open && <div data-testid="menu-fondo" className="fixed inset-0 z-30 bg-black/50 lg:hidden" onClick={onClose} aria-hidden="true" />}
    <aside id="menu-principal" aria-label="Navegación principal" data-abierto={open ? "true" : "false"}
      className={cx("fixed inset-y-0 left-0 z-40 w-64 max-w-[85vw] overflow-y-auto bg-[#0C1B3A] flex flex-col transition-transform duration-200",
        "lg:static lg:z-auto lg:max-w-none lg:flex-shrink-0 lg:min-h-screen lg:translate-x-0 lg:visible",
        open ? "translate-x-0 visible" : "-translate-x-full invisible")}>
      <div className="px-5 py-5 border-b border-white/10">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-400/25 flex items-center justify-center flex-shrink-0">
            <Brain className="w-5 h-5 text-blue-400" />
          </div>
          <div>
            <div className="text-white font-bold text-[15px] leading-tight">NeuroVR Rehab</div>
            <div className="text-slate-500 text-[11px] leading-tight font-medium tracking-wide">Plataforma clínica</div>
          </div>
          <button ref={cerrar} type="button" onClick={onClose} aria-label="Cerrar menú"
            className="ml-auto lg:hidden w-10 h-10 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400">
            <X size={18} />
          </button>
        </div>
      </div>
      <nav aria-label="Secciones" className="flex-1 px-3 py-4 space-y-0.5">
        {NAV.map(({ id, label, Icon }) => {
          const active = current === id || (id === "patients" && current === "patient-profile");
          return (
            <button key={id} onClick={() => onNavigate(id as Screen)} aria-current={active ? "page" : undefined}
              className={cx("w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 font-medium transition-all duration-150 text-left cursor-pointer",
                active ? "bg-blue-600 text-white shadow-lg shadow-blue-900/40" : "text-slate-400 hover:text-white hover:bg-white/10")}>
              <Icon size={17} className="flex-shrink-0" />
              {label}
              {id === "new-session" && !active && <span className="ml-auto w-2 h-2 rounded-full bg-emerald-400" />}
              {id === "patients" && !active && activeCount > 0 && (
                <span className="ml-auto bg-blue-500/30 text-blue-300 text-[10px] font-bold px-1.5 py-0.5 rounded-full">{activeCount}</span>
              )}
            </button>
          );
        })}
      </nav>
      <div className="px-4 py-4 border-t border-white/10">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-blue-500/20 border border-blue-400/25 flex items-center justify-center flex-shrink-0">
            <span className="text-[11px] font-bold text-blue-300">
              {(user.displayName ?? user.email ?? "U").slice(0, 2).toUpperCase()}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-white text-xs font-semibold leading-tight truncate">
              {user.displayName ?? user.email ?? "Usuario"}
            </div>
            <div className="text-slate-500 text-[11px] leading-tight truncate">{user.email}</div>
          </div>
          <button onClick={onLogout} title="Cerrar sesión"
            className="w-7 h-7 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer transition-colors flex-shrink-0">
            <LogOut size={13} />
          </button>
        </div>
      </div>
    </aside>
    </>
  );
}

// ─── PAGINACIÓN ───────────────────────────────────────────────────────────────

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
type PageSize = typeof PAGE_SIZE_OPTIONS[number];

function usePagination<T>(items: T[], defaultSize: PageSize = 10) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(defaultSize);

  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;
  const paged = items.slice(start, start + pageSize);

  function changeSize(s: PageSize) { setPageSize(s); setPage(1); }
  function changePage(p: number) { setPage(Math.max(1, Math.min(p, totalPages))); }

  return { paged, page: safePage, pageSize, totalPages, total: items.length, changeSize, changePage };
}

function Paginacion({ page, pageSize, totalPages, total, changeSize, changePage }: {
  page: number; pageSize: PageSize; totalPages: number; total: number;
  changeSize: (s: PageSize) => void; changePage: (p: number) => void;
}) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  const pages: (number | "…")[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (page > 3) pages.push("…");
    for (let i = Math.max(2, page - 1); i <= Math.min(totalPages - 1, page + 1); i++) pages.push(i);
    if (page < totalPages - 2) pages.push("…");
    pages.push(totalPages);
  }

  return (
    <div className="flex items-center justify-between px-4 py-3 border-t border-slate-100 flex-wrap gap-3">
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <span>Mostrar</span>
        <select value={pageSize} onChange={e => changeSize(Number(e.target.value) as PageSize)}
          className="border border-slate-200 rounded-lg px-2 py-1 text-xs text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400 cursor-pointer">
          {PAGE_SIZE_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <span>por página · <strong>{from}–{to}</strong> de <strong>{total}</strong></span>
      </div>
      <div className="flex items-center gap-1">
        <button onClick={() => changePage(page - 1)} disabled={page === 1} aria-label="Página anterior"
          className="w-9 h-9 lg:w-7 lg:h-7 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer transition-colors">
          <ArrowLeft size={12} />
        </button>
        {pages.map((p, i) =>
          p === "…"
            ? <span key={`e${i}`} className="w-7 h-7 flex items-center justify-center text-xs text-slate-400">…</span>
            : <button key={p} onClick={() => changePage(p as number)} aria-label={`Página ${p}`} aria-current={page === p ? "page" : undefined}
                className={cx("w-9 h-9 lg:w-7 lg:h-7 rounded-lg text-xs font-semibold border transition-colors cursor-pointer",
                  page === p ? "bg-blue-600 border-blue-600 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>
                {p}
              </button>
        )}
        <button onClick={() => changePage(page + 1)} disabled={page === totalPages} aria-label="Página siguiente"
          className="w-9 h-9 lg:w-7 lg:h-7 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer transition-colors">
          <ArrowRight size={12} />
        </button>
      </div>
    </div>
  );
}

// ─── SCREEN: DASHBOARD ────────────────────────────────────────────────────────

function DashboardScreen({ patients, sessions, onNewSession, onViewHistory, onPatients, onSelectPatient }: {
  patients: Patient[]; sessions: SessionRecord[];
  onNewSession: () => void; onViewHistory: () => void; onPatients: () => void;
  onSelectPatient: (p: Patient) => void;
}) {
  const activeCount = patients.filter(p => p.status === "activo").length;
  // Duración normalizada (s/min según origen); indeterminables y no VR no se suman
  const normalizedSessions = useMemo(() => normalizeAll(sessions as unknown as Record<string, unknown>[]), [sessions]);
  const totalDuration = useMemo(() => sumDuration(normalizedSessions), [normalizedSessions]);
  const avgProgress = patients.length ? Math.round(patients.reduce((a, p) => a + p.progress, 0) / patients.length) : 0;
  const recentSessions = normalizedSessions.slice(0, 5);
  const ambiguas = useMemo(() => contarSesionesAmbiguas(sessions), [sessions]);

  const stats = [
    { label: "Pacientes activos", value: String(activeCount), Icon: Users, iconBg: "bg-blue-100", iconColor: "text-blue-600", trend: `${patients.length} total` },
    { label: "Sesiones realizadas", value: String(sessions.length), Icon: Activity, iconBg: "bg-emerald-100", iconColor: "text-emerald-600", trend: "Total acumulado" },
    { label: "Tiempo rehabilitación", value: formatTotalDuration(totalDuration.seconds), Icon: Timer, iconBg: "bg-violet-100", iconColor: "text-violet-600", trend: durationNotice(totalDuration) || "Total acumulado (sesiones VR)" },
    { label: "Progreso medio", value: `${avgProgress}%`, Icon: TrendingUp, iconBg: "bg-amber-100", iconColor: "text-amber-600", trend: "Todos los pacientes" },
  ];

  const recentPatients = [...patients].sort((a, b) => b.id - a.id).slice(0, 5);

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto">
      <div className="flex items-start justify-between mb-8">
        <div>
          <p className="text-sm text-slate-500 font-medium mb-1 flex items-center gap-1.5"><Calendar size={13} /> Lunes, 22 de junio de 2026</p>
          <h1 className="text-2xl font-bold text-slate-800">Dashboard clínico</h1>
          <p className="text-slate-500 text-sm mt-1">Bienvenida, Dra. Martínez. Aquí tienes el resumen de hoy.</p>
        </div>
        <button onClick={onNewSession} className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-5 py-2.5 rounded-xl text-sm font-semibold shadow-md shadow-blue-200 transition-all cursor-pointer">
          <Plus size={16} /> Nueva sesión
        </button>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {stats.map(s => (
          <Card key={s.label} className="p-5">
            <div className="flex items-center justify-between mb-3">
              <div className={cx("w-9 h-9 rounded-lg flex items-center justify-center", s.iconBg)}>
                <s.Icon size={18} className={s.iconColor} />
              </div>
            </div>
            <div className="text-2xl font-bold text-slate-800 mb-0.5">{s.value}</div>
            <div className="text-sm font-medium text-slate-600 mb-1">{s.label}</div>
            <div className="text-xs text-slate-400">{s.trend}</div>
          </Card>
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-2">
          <Card>
            <div className="px-5 py-4 border-b border-slate-50 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-700">Últimos pacientes</h2>
              <button onClick={onPatients} className="text-xs text-blue-600 hover:text-blue-700 font-medium flex items-center gap-1 cursor-pointer">Ver todos <ChevronRight size={12} /></button>
            </div>
            <div className="divide-y divide-slate-50">
              {recentPatients.map(p => (
                <div key={p.id} className="px-5 py-3.5 flex items-center gap-3 hover:bg-slate-50 transition-colors cursor-pointer" onClick={() => onSelectPatient(p)}>
                  <AvatarIcon initials={p.initials} colorIdx={p.colorIdx} size="sm" />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold text-slate-700 truncate">{p.name}</div>
                    <div className="text-xs text-slate-400">{p.lastSession}</div>
                  </div>
                  <div className="flex-shrink-0 text-right">
                    <div className="text-xs font-bold text-emerald-600">{p.progress}%</div>
                    <div className="w-14 mt-1"><ProgressBar value={p.progress} colorClass={p.progress >= 70 ? "bg-emerald-500" : p.progress >= 40 ? "bg-amber-400" : "bg-rose-400"} /></div>
                  </div>
                </div>
              ))}
              {patients.length === 0 && <div className="px-5 py-8 text-center text-xs text-slate-400">No hay pacientes registrados</div>}
            </div>
          </Card>
        </div>
        <div className="lg:col-span-3">
          <Card>
            <div className="px-5 py-4 border-b border-slate-50 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-700">Últimas sesiones</h2>
              <button onClick={onViewHistory} className="text-xs text-blue-600 hover:text-blue-700 font-medium flex items-center gap-1 cursor-pointer">Ver historial <ChevronRight size={12} /></button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-50">
                    {["Paciente", "Ejercicio", "Fecha", "Puntuación", "Precisión"].map(h => (
                      <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wide">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {recentSessions.map(s => {
                    const pat = s.identidadAmbigua ? undefined : patients.find(p => p.id === s.patientId);
                    if (!pat && !s.identidadAmbigua) return null;
                    return (
                      <tr key={s.id} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-3">{pat
                          ? <div className="flex items-center gap-2.5"><AvatarIcon initials={pat.initials} colorIdx={pat.colorIdx} size="sm" /><span className="font-medium text-slate-700 text-xs truncate max-w-[100px]">{pat.name.split(" ")[0]} {pat.name.split(" ")[1]}</span></div>
                          : <span className="text-xs font-medium text-amber-700">{TEXTO_SESION_AMBIGUA}</span>}</td>
                        <td className="px-4 py-3 text-xs text-slate-500">{s.game}{s.origin !== "vr" && <span className="block text-[10px] text-amber-700">{originLabel(s.origin)}</span>}</td>
                        <td className="px-4 py-3 text-xs text-slate-400">{s.dateLabel}</td>
                        <td className="px-4 py-3 text-right"><span className="text-xs font-bold text-slate-700 font-mono">{typeof s.score === "number" ? s.score.toLocaleString() : "—"}</span></td>
                        <td className="px-4 py-3 text-right">{typeof s.accuracy === "number" ? <Badge color={s.accuracy >= 80 ? "green" : s.accuracy >= 65 ? "amber" : "red"}>{s.accuracy}%</Badge> : <span className="text-xs text-slate-400">—</span>}</td>
                      </tr>
                    );
                  })}
                  {sessions.length === 0 && <tr><td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-400">No hay sesiones registradas</td></tr>}
                </tbody>
              </table>
            </div>
            {ambiguas > 0 && (
              <p className="px-5 py-2 text-xs text-amber-700 bg-amber-50 border-t border-amber-100" role="note">
                {ambiguas} {ambiguas === 1 ? "sesión tiene" : "sesiones tienen"} identidad ambigua y no se {ambiguas === 1 ? "asigna" : "asignan"} a ningún paciente.
              </p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

// ─── SCREEN: PATIENTS (CRUD) ──────────────────────────────────────────────────

function PatientsScreen({ patients, archivedPatients, onSelectPatient, onAdd, onEdit, onArchive, onDeactivate, onReactivate, onViewProfile, initialEditTarget, onEditComplete }: {
  patients: Patient[];            // SOLO no archivados (listado activo)
  archivedPatients: Patient[];    // archivados: solo lectura (historial conservado)
  onSelectPatient: (p: Patient) => void;
  onAdd: (p: Omit<Patient, "id" | "sessions" | "lastSession" | "progress" | "status">) => void;
  onEdit: (id: string, p: Omit<Patient, "id" | "sessions" | "lastSession" | "progress" | "status">) => void;
  onArchive: (id: string) => void;
  onDeactivate: (id: string) => void;
  onReactivate: (id: string) => void;
  onViewProfile: (p: Patient) => void;
  initialEditTarget?: Patient | null;
  onEditComplete?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [editTarget, setEditTarget] = useState<Patient | null>(initialEditTarget || null);
  const [archiveTarget, setArchiveTarget] = useState<Patient | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<Patient | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [filterStatus, setFilterStatus] = useState<"all" | "activo" | "inactivo">("all");

  // Si viene initialEditTarget, abrir el modal automáticamente
  useEffect(() => {
    if (initialEditTarget) {
      setEditTarget(initialEditTarget);
    }
  }, [initialEditTarget]);

  const usedColors = patients.map(p => p.colorIdx);

  const filtered = useMemo(() => patients.filter(p => {
    const matchQ = p.name.toLowerCase().includes(query.toLowerCase()) || p.diagnosis.toLowerCase().includes(query.toLowerCase());
    const matchS = filterStatus === "all" || p.status === filterStatus;
    return matchQ && matchS;
  }), [patients, query, filterStatus]);

  const pag = usePagination(filtered, 10);

  // Reset a página 1 cuando cambia el filtro
  useMemo(() => { pag.changePage(1); }, [query, filterStatus]); // eslint-disable-line

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-7">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Pacientes</h1>
          <p className="text-slate-500 text-sm mt-0.5">{patients.filter(p => p.status === "activo").length} activos · {patients.length} total · {archivedPatients.length} archivados</p>
        </div>
        <button onClick={() => setShowAdd(true)} className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold shadow-md shadow-blue-200 transition-all cursor-pointer">
          <Plus size={15} /> Añadir paciente
        </button>
      </div>
      <div className="flex gap-3 mb-6">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar por nombre o diagnóstico..."
            className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition-all" />
        </div>
        <select value={filterStatus} onChange={e => setFilterStatus(e.target.value as typeof filterStatus)}
          className="px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500/30 cursor-pointer">
          <option value="all">Todos</option><option value="activo">Activos</option><option value="inactivo">Inactivos</option>
        </select>
      </div>
      {filtered.length === 0 && (
        <div className="text-center py-16 text-slate-400"><Users size={36} className="mx-auto mb-3 opacity-30" /><p className="text-sm">No se encontraron pacientes</p></div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {pag.paged.map(p => (
          <Card key={p.id} className="p-5 hover:shadow-md transition-shadow duration-200">
            <div className="flex items-start gap-3 mb-4 cursor-pointer" onClick={() => onViewProfile(p)}>
              <AvatarIcon initials={p.initials} colorIdx={p.colorIdx} size="lg" />
              <div className="flex-1 min-w-0">
                <div className="font-bold text-slate-800 text-sm leading-tight">{p.name}</div>
                <div className="text-xs text-slate-400 mt-0.5">{p.diagnosis}</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <Badge color="gray">{p.age} años</Badge>
                  <Badge color={p.affectedSide === "Izquierdo" ? "blue" : p.affectedSide === "Derecho" ? "purple" : "amber"}>{p.affectedSide}</Badge>
                  <Badge color={p.status === "activo" ? "green" : "gray"}>{p.status}</Badge>
                </div>
              </div>
              <div className="flex gap-1">
                <button onClick={sinPropagar(() => setEditTarget(p))} aria-label={`Editar a ${p.name}`} title="Editar paciente" className="w-9 h-9 lg:w-7 lg:h-7 rounded-lg hover:bg-blue-50 text-slate-400 hover:text-blue-600 flex items-center justify-center cursor-pointer transition-colors"><Pencil size={13} /></button>
                {p.status === "inactivo"
                  ? <button onClick={sinPropagar(() => onReactivate(p.id))} title="Reactivar paciente" aria-label={`Reactivar a ${p.name}`} className="w-9 h-9 lg:w-7 lg:h-7 rounded-lg hover:bg-emerald-50 text-slate-400 hover:text-emerald-600 flex items-center justify-center cursor-pointer transition-colors"><RotateCcw size={13} /></button>
                  : <button onClick={sinPropagar(() => setDeactivateTarget(p))} title="Desactivar paciente" aria-label={`Desactivar a ${p.name}`} className="w-9 h-9 lg:w-7 lg:h-7 rounded-lg hover:bg-amber-50 text-slate-400 hover:text-amber-600 flex items-center justify-center cursor-pointer transition-colors"><Lock size={13} /></button>}
                <button onClick={sinPropagar(() => setArchiveTarget(p))} disabled={pacienteArchivado(p)} title={pacienteArchivado(p) ? "El paciente ya está archivado" : "Archivar paciente"} aria-label={`Archivar a ${p.name}`} className="w-9 h-9 lg:w-7 lg:h-7 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-500 flex items-center justify-center cursor-pointer transition-colors disabled:opacity-30 disabled:cursor-not-allowed"><Archive size={13} /></button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs mb-4">
              <div className="bg-slate-50 rounded-lg px-3 py-2"><div className="text-slate-400 mb-0.5">Última sesión</div><div className="font-semibold text-slate-700">{p.lastSession}</div></div>
              <div className="bg-slate-50 rounded-lg px-3 py-2"><div className="text-slate-400 mb-0.5">Sesiones totales</div><div className="font-semibold text-slate-700">{p.sessions}</div></div>
            </div>
            <div className="mb-4">
              <div className="flex justify-between items-center mb-1.5">
                <span className="text-xs text-slate-500 font-medium">Progreso rehabilitación</span>
                <span className="text-xs font-bold text-emerald-600">{p.progress}%</span>
              </div>
              <ProgressBar value={p.progress} colorClass={p.progress >= 70 ? "bg-emerald-500" : p.progress >= 40 ? "bg-amber-400" : "bg-rose-400"} />
            </div>
            <button onClick={() => onSelectPatient(p)} className="w-full py-2 bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white rounded-lg text-xs font-semibold transition-all duration-150 flex items-center justify-center gap-1.5 cursor-pointer border border-blue-100 hover:border-blue-600">
              <PlayCircle size={13} /> Iniciar sesión
            </button>
            <button onClick={() => onViewProfile(p)} className="mt-2 w-full py-2 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-lg text-xs font-semibold transition-all duration-150 flex items-center justify-center gap-1.5 cursor-pointer border border-slate-200">
              <User size={13} /> Ver perfil completo
            </button>
          </Card>
        ))}
      </div>

      {filtered.length > 0 && (
        <div className="mt-4 bg-white rounded-xl border border-slate-100 shadow-sm">
          <Paginacion {...pag} />
        </div>
      )}

      {showAdd && (
        <Modal title="Añadir nuevo paciente" onClose={() => setShowAdd(false)}>
          <PatientForm usedColorIdxs={usedColors} onSave={onAdd} onClose={() => setShowAdd(false)} />
        </Modal>
      )}
      {editTarget && (
        <Modal title="Editar paciente" onClose={() => { setEditTarget(null); onEditComplete?.(); }}>
          <PatientForm initial={editTarget} usedColorIdxs={usedColors} onSave={(data) => { onEdit(editTarget.id, data); setEditTarget(null); onEditComplete?.(); }} onClose={() => { setEditTarget(null); onEditComplete?.(); }} />
        </Modal>
      )}
      {archivedPatients.length > 0 && (
        <div className="mt-8">
          <button onClick={() => setShowArchived(v => !v)} className="text-xs font-semibold text-slate-500 hover:text-slate-700 cursor-pointer">
            {showArchived ? "Ocultar" : "Mostrar"} pacientes archivados ({archivedPatients.length})
          </button>
          {showArchived && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 mt-3">
              {archivedPatients.map(p => (
                <Card key={p.id} className="p-4 bg-slate-50">
                  <div className="font-bold text-slate-700 text-sm">{p.name}</div>
                  <div className="text-xs text-slate-400 mt-0.5">Archivado · historial conservado · sin sesiones nuevas</div>
                  <button onClick={() => onViewProfile(p)} className="mt-3 w-full py-2 bg-white hover:bg-slate-100 text-slate-600 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer border border-slate-200">
                    <User size={13} /> Ver historial
                  </button>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}
      {deactivateTarget && (
        <ConfirmDialog
          icon="archive"
          title="¿Desactivar paciente?"
          confirmLabel="Desactivar"
          message={`¿Desactivar a ${deactivateTarget.name}? No podrá recibir sesiones nuevas y sus sesiones pendientes de iniciar en tus Quest se cancelarán. Su historial se conserva y puedes reactivarlo cuando quieras. Si tiene una sesión en curso, no se desactivará.`}
          onConfirm={() => { onDeactivate(deactivateTarget.id); setDeactivateTarget(null); }}
          onCancel={() => setDeactivateTarget(null)}
        />
      )}
      {archiveTarget && (
        <ConfirmDialog
          icon="archive"
          title="¿Archivar paciente?"
          confirmLabel="Archivar"
          message={`¿Archivar a ${archiveTarget.name}? Su historial y sus resultados se conservan, pero no podrá recibir sesiones nuevas, sus sesiones pendientes de iniciar en tus Quest se cancelarán y no se puede deshacer desde la plataforma.`}
          onConfirm={() => { onArchive(archiveTarget.id); setArchiveTarget(null); }}
          onCancel={() => setArchiveTarget(null)}
        />
      )}
    </div>
  );
}

// ─── SCREEN: NEW SESSION (3 steps) ────────────────────────────────────────────

// ─── SCREEN: NEW SESSION — Paciente → Minijuego → Configuración ───────────────

function StepIndicator({ step }: { step: number }) {
  const labels = ["Paciente", "Minijuego", "Configuración"];
  return (
    <div className="flex items-center mb-8">
      {labels.map((label, i) => {
        const n = i + 1; const done = step > n; const active = step === n;
        return (
          <div key={label} className="flex items-center" aria-current={active ? "step" : undefined}>
            <div className="flex items-center gap-2">
              <div className={cx("w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all",
                done ? "bg-emerald-500 text-white" : active ? "bg-blue-600 text-white shadow-md shadow-blue-200" : "bg-slate-100 text-slate-400")}>
                {done ? <CheckCircle size={14} /> : n}
              </div>
              <span className={cx("text-sm font-medium", active ? "text-slate-800" : done ? "text-emerald-600" : "text-slate-400", !active && "hidden sm:inline")}>{label}</span>
            </div>
            {i < labels.length - 1 && <div className={cx("mx-2 sm:mx-3 h-px w-6 sm:w-12", done ? "bg-emerald-400" : "bg-slate-200")} />}
          </div>
        );
      })}
    </div>
  );
}

function NewSessionScreen({ patients, sessions, initialPatient, initialGame, onLaunch }: {
  patients: Patient[]; sessions: SessionRecord[];
  initialPatient?: Patient | null; initialGame?: string;
  onLaunch: (config: SessionConfig) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(initialPatient ? 2 : 1);
  const [config, setConfig] = useState<SessionConfig>({
    ...DEFAULT_CONFIG,
    patientId: initialPatient?.id ?? null,
    selectedGame: initialGame ?? "",
    therapySide: initialPatient?.affectedSide ?? "Izquierdo",
  });
  const [query, setQuery] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(initialPatient ?? null);

  const filtered = useMemo(() => patients.filter(p =>
    p.name.toLowerCase().includes(query.toLowerCase()) ||
    p.diagnosis.toLowerCase().includes(query.toLowerCase())
  ), [patients, query]);
  const pagPat = usePagination(filtered, 10);
  const set = (key: keyof SessionConfig, val: string | number | null) =>
    setConfig(c => ({ ...c, [key]: val }));

  const lastPlayedMap = useMemo(() => {
    if (!selectedPatient) return {} as Record<string, string>;
    const map: Record<string, string> = {};
    for (const g of MINIGAMES) {
      const last = sesionesDePaciente(sessions, selectedPatient.id)
        .filter(s => s.gameId === g.id)
        .sort((a, b) => (b.id > a.id ? 1 : -1))[0];
      if (last) map[g.id] = last.date;
    }
    return map;
  }, [sessions, selectedPatient]);

  const selectedGame = MINIGAMES.find(g => g.id === config.selectedGame);

  return (
    <div className="p-6 md:p-8 max-w-5xl mx-auto">
      <div className="mb-7">
        <h1 className="text-2xl font-bold text-slate-800">Nueva sesión VR</h1>
        <p className="text-slate-500 text-sm mt-1">Configura la sesión para conectar con Meta Quest 3</p>
      </div>
      <StepIndicator step={step} />

      {step === 1 && (
        <div>
          <div className="relative mb-5">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar paciente por nombre o diagnóstico..."
              className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition-all" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
            {pagPat.paged.map(p => (
              <button key={p.id} onClick={() => { setSelectedPatient(p); set("patientId", p.id); set("therapySide", p.affectedSide); }}
                className={cx("flex items-center gap-3 p-4 rounded-xl border-2 text-left transition-all cursor-pointer",
                  selectedPatient?.id === p.id ? "border-blue-500 bg-blue-50 shadow-md shadow-blue-100" : "border-slate-100 bg-white hover:border-blue-200 hover:bg-blue-50/50")}>
                <AvatarIcon initials={p.initials} colorIdx={p.colorIdx} />
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-sm text-slate-800 truncate">{p.name}</div>
                  <div className="text-xs text-slate-400">{p.diagnosis} · {p.age} años</div>
                  <div className="flex items-center gap-2 mt-1.5">
                    <Badge color={p.affectedSide === "Izquierdo" ? "blue" : p.affectedSide === "Derecho" ? "purple" : "amber"}>{p.affectedSide}</Badge>
                    <span className="text-xs text-slate-400">{p.sessions} sesiones · {p.progress}%</span>
                  </div>
                </div>
                {selectedPatient?.id === p.id && <CheckCircle size={18} className="text-blue-600 flex-shrink-0" />}
              </button>
            ))}
            {filtered.length === 0 && <div className="col-span-2 py-10 text-center text-xs text-slate-400">No hay pacientes</div>}
          </div>
          {filtered.length > 0 && <div className="mb-4 bg-white rounded-xl border border-slate-100 shadow-sm"><Paginacion {...pagPat} /></div>}
          <div className="flex justify-end">
            <button disabled={!selectedPatient} onClick={() => setStep(2)}
              className={cx("flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-bold transition-all cursor-pointer",
                selectedPatient ? "bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-200" : "bg-slate-100 text-slate-400 cursor-not-allowed")}>
              Siguiente <ArrowRight size={16} />
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div>
          {selectedPatient && (
            <div className="flex items-center gap-3 p-4 bg-white rounded-xl border border-slate-100 shadow-sm mb-5">
              <AvatarIcon initials={selectedPatient.initials} colorIdx={selectedPatient.colorIdx} size="sm" />
              <div className="flex-1">
                <div className="text-sm font-bold text-slate-800">{selectedPatient.name}</div>
                <div className="text-xs text-slate-400">{selectedPatient.diagnosis} · Lado {selectedPatient.affectedSide}</div>
              </div>
              <button onClick={() => { setSelectedPatient(null); set("patientId", null); setStep(1); }}
                className="text-xs text-slate-400 hover:text-slate-600 cursor-pointer">Cambiar</button>
            </div>
          )}
          <p className="text-sm text-slate-500 mb-4">Selecciona el ejercicio. Se indica la última vez que jugó este paciente.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 mb-6">
            {MINIGAMES.map(g => {
              const lastPlayed = lastPlayedMap[g.id];
              const isSelected = config.selectedGame === g.id;
              return (
                <button key={g.id} onClick={() => set("selectedGame", g.id)}
                  className={cx("text-left p-5 rounded-xl border-2 transition-all cursor-pointer",
                    isSelected ? "border-blue-500 bg-blue-50 shadow-md shadow-blue-100" : `${g.bg} ${g.border} hover:shadow-sm`)}>
                  <div className="flex items-start justify-between mb-3">
                    <div className={cx("w-11 h-11 rounded-xl flex items-center justify-center", g.iconBg)}><g.Icon size={22} className={g.iconColor} /></div>
                    <Badge color={g.diffColor as "amber" | "red" | "green"}>{g.difficulty}</Badge>
                  </div>
                  <h3 className="font-bold text-sm text-slate-800 mb-1">{g.name}</h3>
                  <p className="text-xs text-slate-500 leading-relaxed mb-3">{g.description}</p>
                  <div className="text-xs text-slate-400 font-medium mb-2">{g.area}</div>
                  <div className={cx("flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg",
                    lastPlayed ? "bg-white/80 text-slate-600" : "bg-white/50 text-slate-400")}>
                    <Calendar size={10} />
                    {lastPlayed ? <span>Última vez: <strong>{lastPlayed}</strong></span> : <span>Sin sesiones previas</span>}
                  </div>
                  {isSelected && <div className="mt-2 flex items-center gap-1.5 text-blue-600 text-xs font-semibold"><CheckCircle size={13} /> Seleccionado</div>}
                </button>
              );
            })}
          </div>
          <div className="flex justify-between">
            <button onClick={() => setStep(1)} className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"><ArrowLeft size={14} /> Atrás</button>
            <button disabled={!config.selectedGame} onClick={() => setStep(3)}
              className={cx("flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-bold cursor-pointer transition-all",
                config.selectedGame ? "bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-200" : "bg-slate-100 text-slate-400 cursor-not-allowed")}>
              Siguiente <ArrowRight size={16} />
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-4">
            {(() => {
              // Obtener configuración del juego seleccionado
              const gameConfig = GAME_CONFIG_FIELDS[config.selectedGame] || GAME_CONFIG_FIELDS.default;
              
              // Construir array de fields según configuración del juego
              const fields = [];
              
              // Duración (siempre presente)
              if (gameConfig.duration) {
                fields.push({
                  key: "duration" as const,
                  label: "Duración",
                  Icon: Timer,
                  iconBg: "bg-blue-100",
                  iconColor: "text-blue-600",
                  options: DURATIONS.map(d => ({ val: d, label: `${d} min` })),
                });
              }
              
              // Lado a trabajar (solo si el juego lo requiere)
              if (gameConfig.therapySide) {
                fields.push({
                  key: "therapySide" as const,
                  label: "Lado a trabajar",
                  Icon: Hand,
                  iconBg: "bg-violet-100",
                  iconColor: "text-violet-600",
                  options: SIDES.map(s => ({ val: s, label: s })),
                });
              }
              
              // Dificultad (casi siempre presente)
              if (gameConfig.difficulty) {
                fields.push({
                  key: "difficulty" as const,
                  label: "Dificultad",
                  Icon: Zap,
                  iconBg: "bg-amber-100",
                  iconColor: "text-amber-600",
                  options: DIFFICULTIES.map(d => ({ val: d, label: d })),
                });
              }
              
              // Altura de objetivos (solo para juegos de alcance)
              if (ALTURA_EN_CONTRATO && gameConfig.heightMode) {
                fields.push({
                  key: "heightMode" as const,
                  label: "Altura de objetivos",
                  Icon: Layers,
                  iconBg: "bg-emerald-100",
                  iconColor: "text-emerald-600",
                  options: HEIGHTS.map(h => ({ val: h, label: h })),
                });
              }
              
              // Tipo de sesión (solo para juegos genéricos)
              if (gameConfig.sessionType) {
                fields.push({
                  key: "sessionType" as const,
                  label: "Tipo de sesión",
                  Icon: Target,
                  iconBg: "bg-rose-100",
                  iconColor: "text-rose-600",
                  options: SESSION_TYPES.map(t => ({ val: t, label: t })),
                });
              }
              
              return fields.map(({ key, label, Icon, iconBg, iconColor, options }) => (
                <Card key={key} className="p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <div className={cx("w-7 h-7 rounded-lg flex items-center justify-center", iconBg)}>
                      <Icon size={14} className={iconColor} />
                    </div>
                    <SectionLabel>{label}</SectionLabel>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {options.map(o => (
                      <OptionPill 
                        key={String(o.val)} 
                        label={o.label} 
                        selected={config[key] === o.val} 
                        onClick={() => set(key, o.val)} 
                      />
                    ))}
                  </div>
                </Card>
              ));
            })()}
            
            {/* Campos personalizados específicos del juego */}
            {(() => {
              const gameConfig = GAME_CONFIG_FIELDS[config.selectedGame];
              if (!gameConfig || !gameConfig.customFields) return null;
              
              return gameConfig.customFields.map(({ key, label, Icon, iconBg, iconColor, options }) => (
                <Card key={key} className="p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <div className={cx("w-7 h-7 rounded-lg flex items-center justify-center", iconBg)}>
                      <Icon size={14} className={iconColor} />
                    </div>
                    <SectionLabel>{label}</SectionLabel>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {options.map(o => (
                      <OptionPill 
                        key={o.val} 
                        label={o.label} 
                        selected={config[key] === o.val} 
                        onClick={() => set(key as any, o.val)} 
                      />
                    ))}
                  </div>
                </Card>
              ));
            })()}
          </div>
          <div className="lg:col-span-1">
            <div className="sticky top-6">
              <Card className="p-5 mb-4">
                <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2"><User size={14} className="text-blue-500" /> Resumen</h3>
                {selectedGame && (
                  <div className={cx("flex items-center gap-3 mb-3 p-3 rounded-lg border", selectedGame.bg, selectedGame.border)}>
                    <div className={cx("w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0", selectedGame.iconBg)}>
                      <selectedGame.Icon size={16} className={selectedGame.iconColor} />
                    </div>
                    <div><div className="text-xs font-bold text-slate-800">{selectedGame.name}</div><div className="text-xs text-slate-500">{selectedGame.difficulty}</div></div>
                  </div>
                )}
                {selectedPatient && (
                  <div className="flex items-center gap-3 mb-4 p-3 bg-blue-50 rounded-lg">
                    <AvatarIcon initials={selectedPatient.initials} colorIdx={selectedPatient.colorIdx} size="sm" />
                    <div><div className="text-xs font-bold text-slate-800">{selectedPatient.name}</div><div className="text-xs text-slate-400">{selectedPatient.diagnosis}</div></div>
                  </div>
                )}
                <div className="space-y-1.5 text-xs">
                  {(() => {
                    const gameConfig = GAME_CONFIG_FIELDS[config.selectedGame] || GAME_CONFIG_FIELDS.default;
                    const summaryItems = [];
                    
                    // Agregar solo los campos relevantes al resumen
                    summaryItems.push(["Duración", `${config.duration} min`]);
                    if (gameConfig.therapySide) summaryItems.push(["Lado", config.therapySide]);
                    summaryItems.push(["Dificultad", config.difficulty]);
                    if (ALTURA_EN_CONTRATO && gameConfig.heightMode) summaryItems.push(["Altura", config.heightMode]);
                    if (gameConfig.sessionType) summaryItems.push(["Tipo", config.sessionType]);
                    
                    return summaryItems.map(([l, v]) => (
                      <div key={l} className="flex justify-between py-1.5 border-b border-slate-50 last:border-0">
                        <span className="text-slate-400">{l}</span><span className="font-bold text-slate-700">{v}</span>
                      </div>
                    ));
                  })()}
                </div>
              </Card>
              <div className="flex gap-2">
                <button onClick={() => setStep(2)} className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"><ArrowLeft size={14} /> Atrás</button>
                <button onClick={() => onLaunch(config)} className="flex-1 flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-violet-600 hover:from-blue-700 hover:to-violet-700 text-white px-4 py-2.5 rounded-xl text-sm font-bold shadow-lg shadow-blue-300/40 cursor-pointer transition-all">
                  <Headset size={16} /> Iniciar VR
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── SCREEN: SESSION DETAIL (pantalla completa) ───────────────────────────────

function SessionDetailScreen({ session, onBack, onSaveNotes }: {
  session: SessionRecord; onBack: () => void;
  onSaveNotes: (id: string, notes: string) => void;
}) {
  const [notes, setNotes] = useState(session.notes ?? "");
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setSaving(true);
    onSaveNotes(session.id, notes);
    setTimeout(() => { setSaving(false); }, 600);
  }

  const game = MINIGAMES.find(g => g.id === session.gameId);
  const hasVRData = session.movementsSummary && session.movementsSummary.length > 0;

  // CÁLCULOS DE MÉTRICAS AVANZADAS
  const totalMovements = hasVRData ? session.movementsSummary!.reduce((sum, m) => sum + m.count, 0) : 0;
  
  // Ratio de eficiencia (puntos por minuto)
  const detailSecs = normalizeDuration(session as unknown as Record<string, unknown>).seconds;
  const efficiencyRatio = detailSecs !== null && detailSecs > 0 ? Math.round(session.score / (detailSecs / 60)) : 0;
  
  // Balance de trabajo (simetría entre tipos de movimiento opuestos)
  const movementBalance = hasVRData ? (() => {
    const byType: Record<string, number> = {};
    session.movementsSummary!.forEach(m => {
      byType[m.type] = (byType[m.type] || 0) + m.count;
    });
    const flexion = byType["Flexión"] || 0;
    const extension = byType["Extensión"] || 0;
    const abduccion = byType["Abducción"] || 0;
    const aduccion = byType["Aducción"] || 0;
    
    const flexExtBalance = flexion + extension > 0 ? Math.round((Math.min(flexion, extension) / Math.max(flexion, extension)) * 100) : 100;
    const abdAddBalance = abduccion + aduccion > 0 ? Math.round((Math.min(abduccion, aduccion) / Math.max(abduccion, aduccion)) * 100) : 100;
    
    return {
      flexionExtension: flexExtBalance,
      abduccionAduccion: abdAddBalance,
      overall: Math.round((flexExtBalance + abdAddBalance) / 2)
    };
  })() : null;

  // Distribución de carga (qué zonas se trabajaron más)
  const workloadDistribution = hasVRData && session.zonesWorked ? (() => {
    const total = Object.values(session.zonesWorked).reduce((a, b) => a + b, 0);
    return Object.entries(session.zonesWorked).map(([zone, count]) => ({
      zone,
      count,
      percentage: Math.round((count / total) * 100)
    })).sort((a, b) => b.count - a.count);
  })() : null;

  // Interpretación clínica según movimientos
  function getClinicalInterpretation(): string {
    if (!session.movementsSummary || session.movementsSummary.length === 0) return "";
    
    const byType: Record<string, number> = {};
    session.movementsSummary.forEach(m => {
      byType[m.type] = (byType[m.type] || 0) + m.count;
    });
    const dominant = Object.entries(byType).sort((a, b) => b[1] - a[1])[0];
    
    let interpretation = `<strong>Volumen de trabajo:</strong> Se realizaron ${totalMovements} movimientos en total durante ${formatDuration(detailSecs)}. `;
    interpretation += `El tipo de movimiento predominante fue ${dominant[0]} con ${dominant[1]} repeticiones (${Math.round((dominant[1]/totalMovements)*100)}% del total). `;
    
    // Análisis de balance
    if (movementBalance) {
      if (movementBalance.overall >= 80) {
        interpretation += `<strong>Balance muscular:</strong> Excelente equilibrio entre movimientos agonistas y antagonistas (${movementBalance.overall}%). `;
      } else if (movementBalance.overall >= 60) {
        interpretation += `<strong>Balance muscular:</strong> Balance aceptable (${movementBalance.overall}%), pero se recomienda trabajar más los movimientos menos frecuentes. `;
      } else {
        interpretation += `<strong>Balance muscular:</strong> Desbalance significativo detectado (${movementBalance.overall}%). Se recomienda enfatizar los movimientos opuestos en próximas sesiones. `;
      }
    }
    
    // Análisis de tiempo de respuesta
    if (session.avgTimePerGem) {
      if (session.avgTimePerGem < 5) {
        interpretation += `<strong>Velocidad:</strong> Respuesta motora excelente (${session.avgTimePerGem}s/mov). Indica buena capacidad de reacción y control motor. `;
      } else if (session.avgTimePerGem < 8) {
        interpretation += `<strong>Velocidad:</strong> Tiempo de respuesta adecuado (${session.avgTimePerGem}s/mov) dentro del rango esperado para este nivel. `;
      } else if (session.avgTimePerGem < 12) {
        interpretation += `<strong>Velocidad:</strong> Tiempos elevados (${session.avgTimePerGem}s/mov) sugieren posible fatiga o dificultad. Considerar pausas más frecuentes. `;
      } else {
        interpretation += `<strong>Velocidad:</strong> Tiempos significativamente elevados (${session.avgTimePerGem}s/mov). Requiere evaluación y posible ajuste de dificultad. `;
      }
    }
    
    // Análisis de precisión
    if (session.accuracy >= 85) {
      interpretation += `<strong>Precisión:</strong> Excelente control motor (${session.accuracy}%). El paciente está listo para aumentar la dificultad. `;
    } else if (session.accuracy >= 70) {
      interpretation += `<strong>Precisión:</strong> Control motor adecuado (${session.accuracy}%). Mantener este nivel antes de progresar. `;
    } else {
      interpretation += `<strong>Precisión:</strong> Precisión por debajo del objetivo (${session.accuracy}%). Considerar reducir velocidad o dificultad temporalmente. `;
    }
    
    // Recomendaciones
    interpretation += "<br><br><strong>Recomendaciones:</strong> ";
    const recommendations = [];
    
    if (session.avgTimePerGem && session.avgTimePerGem > 10) {
      recommendations.push("Incorporar ejercicios de velocidad de reacción");
    }
    if (movementBalance && movementBalance.overall < 70) {
      recommendations.push("Enfatizar movimientos opuestos para mejorar balance");
    }
    if (session.accuracy < 70) {
      recommendations.push("Reducir velocidad para mejorar precisión");
    }
    if (workloadDistribution) {
      const lowZones = workloadDistribution.filter(z => z.percentage < 15);
      if (lowZones.length > 0) {
        recommendations.push(`Trabajar más las zonas: ${lowZones.map(z => z.zone).join(", ")}`);
      }
    }
    if (session.accuracy >= 85 && session.avgTimePerGem && session.avgTimePerGem < 7) {
      recommendations.push("Paciente listo para nivel de dificultad superior");
    }
    
    interpretation += recommendations.length > 0 ? recommendations.join("; ") + "." : "Continuar con el plan actual.";
    
    return interpretation;
  }

  // Calcular gráfico de tipos de movimiento
  const movementsByType = hasVRData ? (() => {
    const byType: Record<string, number> = {};
    session.movementsSummary!.forEach(m => {
      byType[m.type] = (byType[m.type] || 0) + m.count;
    });
    return Object.entries(byType).map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count);
  })() : [];

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-7">
        <button onClick={onBack} className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center cursor-pointer transition-colors text-slate-500">
          <ArrowLeft size={16} />
        </button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-slate-800">Detalle de Sesión</h1>
          <p className="text-slate-500 text-sm">{session.date} · {session.game}</p>
        </div>
        <button onClick={handleSave} disabled={saving}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-md shadow-blue-200 cursor-pointer transition-all">
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          Guardar notas
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Columna izquierda: KPIs y configuración */}
        <div className="space-y-6">
          {/* KPIs principales */}
          <Card className="p-5">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <Activity size={14} className="text-blue-500" /> Resultados de la sesión
            </h3>
            <div className="space-y-3">
              {[
                { label: "Puntuación", value: session.score.toLocaleString(), color: "text-blue-600", bg: "bg-blue-50", Icon: Trophy },
                { label: "Precisión", value: `${session.accuracy}%`, color: session.accuracy >= 80 ? "text-emerald-600" : session.accuracy >= 65 ? "text-amber-600" : "text-rose-600", bg: session.accuracy >= 80 ? "bg-emerald-50" : session.accuracy >= 65 ? "bg-amber-50" : "bg-rose-50", Icon: Target },
                { label: "Duración", value: formatDuration(detailSecs), color: "text-violet-600", bg: "bg-violet-50", Icon: Timer },
              ].map(({ label, value, color, bg, Icon }) => (
                <div key={label} className={cx("rounded-xl px-4 py-3 flex items-center justify-between", bg)}>
                  <div className="flex items-center gap-2">
                    <Icon size={16} className={color} />
                    <span className="text-sm text-slate-600">{label}</span>
                  </div>
                  <div className={cx("text-2xl font-black", color)}>{value}</div>
                </div>
              ))}
            </div>
          </Card>

          {/* Configuración de sesión */}
          <Card className="p-5">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <Settings size={14} className="text-slate-400" /> Configuración
            </h3>
            <div className="space-y-2.5">
              {[
                { label: "Lado trabajado", value: session.side, Icon: Hand },
                { label: "Dificultad", value: session.difficulty, Icon: Zap },
                { label: "Tipo de sesión", value: session.sessionType, Icon: Target },
              ].map(({ label, value, Icon }) => (
                <div key={label} className="flex items-center justify-between py-2 border-b border-slate-50 last:border-0">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Icon size={12} className="text-slate-400" />
                    {label}
                  </div>
                  <span className="text-sm font-bold text-slate-700">{value}</span>
                </div>
              ))}
            </div>
          </Card>

          {/* Métricas VR adicionales */}
          {hasVRData && session.totalMovements && (
            <Card className="p-5">
              <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                <BarChart3 size={14} className="text-emerald-500" /> Métricas de rendimiento
              </h3>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between py-2 border-b border-slate-50">
                  <span className="text-xs text-slate-500">Total movimientos</span>
                  <span className="text-sm font-bold text-slate-700">{session.totalMovements}</span>
                </div>
                {session.gemsRedAvoided !== undefined && (
                  <div className="flex items-center justify-between py-2 border-b border-slate-50">
                    <span className="text-xs text-slate-500">Gemas rojas evitadas</span>
                    <span className="text-sm font-bold text-emerald-600">{session.gemsRedAvoided}</span>
                  </div>
                )}
                {session.avgTimePerGem && (
                  <div className="flex items-center justify-between py-2 border-b border-slate-50">
                    <span className="text-xs text-slate-500">Tiempo medio/movimiento</span>
                    <span className="text-lg font-black text-blue-600">{session.avgTimePerGem}s</span>
                  </div>
                )}
                <div className="flex items-center justify-between py-2">
                  <span className="text-xs text-slate-500">Ratio de eficiencia</span>
                  <span className="text-sm font-bold text-purple-600">{efficiencyRatio} pts/min</span>
                </div>
              </div>
            </Card>
          )}

          {/* Balance Muscular */}
          {hasVRData && movementBalance && (
            <Card className="p-5">
              <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                <Target size={14} className="text-cyan-500" /> Balance Muscular
              </h3>
              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs text-slate-500">Flexión/Extensión</span>
                    <span className="text-xs font-bold text-slate-700">{movementBalance.flexionExtension}%</span>
                  </div>
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div 
                      className={cx("h-full rounded-full transition-all", 
                        movementBalance.flexionExtension >= 80 ? "bg-emerald-500" : 
                        movementBalance.flexionExtension >= 60 ? "bg-amber-500" : "bg-rose-500"
                      )} 
                      style={{ width: `${movementBalance.flexionExtension}%` }} 
                    />
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs text-slate-500">Abducción/Aducción</span>
                    <span className="text-xs font-bold text-slate-700">{movementBalance.abduccionAduccion}%</span>
                  </div>
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div 
                      className={cx("h-full rounded-full transition-all",
                        movementBalance.abduccionAduccion >= 80 ? "bg-emerald-500" : 
                        movementBalance.abduccionAduccion >= 60 ? "bg-amber-500" : "bg-rose-500"
                      )} 
                      style={{ width: `${movementBalance.abduccionAduccion}%` }} 
                    />
                  </div>
                </div>
                <div className={cx("mt-3 p-3 rounded-lg text-center",
                  movementBalance.overall >= 80 ? "bg-emerald-50 text-emerald-700" :
                  movementBalance.overall >= 60 ? "bg-amber-50 text-amber-700" : "bg-rose-50 text-rose-700"
                )}>
                  <div className="text-xs font-semibold mb-1">Balance General</div>
                  <div className="text-2xl font-black">{movementBalance.overall}%</div>
                </div>
              </div>
            </Card>
          )}
        </div>

        {/* Columna derecha: Análisis clínico detallado */}
        <div className="lg:col-span-2 space-y-6">
          {/* Métricas específicas de Urban Attention Quest (CityWorld) */}
          {session.gameId === "urban_attention_quest" && session.neglect_score !== undefined && (
            <>
              {/* Negligencia Espacial */}
              <Card className="p-6 bg-gradient-to-br from-cyan-50 to-blue-50 border-cyan-100">
                <h3 className="text-sm font-bold text-cyan-800 mb-4 flex items-center gap-2">
                  <Eye size={16} className="text-cyan-600" /> Análisis de Negligencia Espacial
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                  <div className="bg-white rounded-xl p-4 text-center border-2 border-cyan-100">
                    <div className="text-3xl font-black text-cyan-600 mb-1">{session.left_side_targets || 0}</div>
                    <div className="text-xs font-semibold text-slate-500 uppercase">Targets Izquierda</div>
                  </div>
                  <div className="bg-white rounded-xl p-4 text-center border-2 border-blue-100">
                    <div className="text-3xl font-black text-blue-600 mb-1">{session.right_side_targets || 0}</div>
                    <div className="text-xs font-semibold text-slate-500 uppercase">Targets Derecha</div>
                  </div>
                  <div className={cx("rounded-xl p-4 text-center border-2",
                    (session.neglect_score || 0) >= 80 ? "bg-emerald-50 border-emerald-200" :
                    (session.neglect_score || 0) >= 60 ? "bg-amber-50 border-amber-200" : "bg-rose-50 border-rose-200"
                  )}>
                    <div className={cx("text-3xl font-black mb-1",
                      (session.neglect_score || 0) >= 80 ? "text-emerald-600" :
                      (session.neglect_score || 0) >= 60 ? "text-amber-600" : "text-rose-600"
                    )}>{Math.round(session.neglect_score || 0)}</div>
                    <div className="text-xs font-semibold text-slate-500 uppercase">Score Negligencia</div>
                  </div>
                </div>
                <div className="bg-white rounded-lg p-4 border border-cyan-100">
                  <p className="text-xs text-cyan-700 leading-relaxed">
                    <strong>Interpretación:</strong> {
                      (session.asymmetry_percentage || 0) < 15 
                        ? `Exploración espacial equilibrada (asimetría: ${Math.round(session.asymmetry_percentage || 0)}%). Excelente conciencia bilateral.`
                        : (session.asymmetry_percentage || 0) < 30
                        ? `Asimetría leve detectada (${Math.round(session.asymmetry_percentage || 0)}%). Trabajar más el lado ${(session.left_side_targets || 0) < (session.right_side_targets || 0) ? 'izquierdo' : 'derecho'}.`
                        : `Asimetría significativa (${Math.round(session.asymmetry_percentage || 0)}%). Indicativo de negligencia ${(session.left_side_targets || 0) < (session.right_side_targets || 0) ? 'izquierda' : 'derecha'}. Requiere entrenamiento intensivo.`
                    }
                  </p>
                </div>
              </Card>

              {/* ROM Cervical */}
              <Card className="p-6">
                <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                  <Activity size={14} className="text-violet-500" /> Rango de Movimiento Cervical (ROM)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                  <div className="space-y-3">
                    <div className="bg-violet-50 rounded-xl p-4">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-slate-600">Rotación Izquierda</span>
                        <span className="text-lg font-black text-violet-600">{Math.round(session.cervical_rom_left || 0)}°</span>
                      </div>
                      <div className="h-2 w-full bg-white rounded-full overflow-hidden">
                        <div className="h-full bg-violet-500 rounded-full" style={{ width: `${Math.min(100, ((session.cervical_rom_left || 0) / 90) * 100)}%` }} />
                      </div>
                    </div>
                    <div className="bg-blue-50 rounded-xl p-4">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-slate-600">Rotación Derecha</span>
                        <span className="text-lg font-black text-blue-600">{Math.round(session.cervical_rom_right || 0)}°</span>
                      </div>
                      <div className="h-2 w-full bg-white rounded-full overflow-hidden">
                        <div className="h-full bg-blue-500 rounded-full" style={{ width: `${Math.min(100, ((session.cervical_rom_right || 0) / 90) * 100)}%` }} />
                      </div>
                    </div>
                  </div>
                  <div className="space-y-3">
                    <div className="bg-emerald-50 rounded-xl p-4">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-slate-600">Extensión (Arriba)</span>
                        <span className="text-lg font-black text-emerald-600">{Math.round(session.cervical_rom_extension || 0)}°</span>
                      </div>
                      <div className="h-2 w-full bg-white rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, ((session.cervical_rom_extension || 0) / 50) * 100)}%` }} />
                      </div>
                    </div>
                    <div className="bg-amber-50 rounded-xl p-4">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-slate-600">Flexión (Abajo)</span>
                        <span className="text-lg font-black text-amber-600">{Math.round(session.cervical_rom_flexion || 0)}°</span>
                      </div>
                      <div className="h-2 w-full bg-white rounded-full overflow-hidden">
                        <div className="h-full bg-amber-500 rounded-full" style={{ width: `${Math.min(100, ((session.cervical_rom_flexion || 0) / 40) * 100)}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
                <div className={cx("rounded-xl p-4 text-center border-2",
                  (session.cervical_rom_total || 0) >= 200 ? "bg-emerald-50 border-emerald-200" :
                  (session.cervical_rom_total || 0) >= 135 ? "bg-amber-50 border-amber-200" : "bg-rose-50 border-rose-200"
                )}>
                  <div className={cx("text-4xl font-black mb-1",
                    (session.cervical_rom_total || 0) >= 200 ? "text-emerald-600" :
                    (session.cervical_rom_total || 0) >= 135 ? "text-amber-600" : "text-rose-600"
                  )}>{Math.round(session.cervical_rom_total || 0)}°</div>
                  <div className="text-xs font-semibold text-slate-500 uppercase mb-2">ROM Total</div>
                  <div className="text-[10px] text-slate-500">
                    {(session.cervical_rom_total || 0) >= 200 ? "Movilidad cervical excelente" :
                     (session.cervical_rom_total || 0) >= 135 ? "Movilidad funcional aceptable" : "ROM limitado, requiere trabajo"}
                  </div>
                </div>
              </Card>

              {/* Scores Clínicos Funcionales */}
              <Card className="p-6">
                <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                  <Award size={14} className="text-blue-500" /> Scores Clínicos Funcionales
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {[
                    { label: "Conciencia Espacial", value: session.spatial_awareness || 0, color: "blue" },
                    { label: "Orientación", value: session.orientation || 0, color: "violet" },
                    { label: "Velocidad Procesamiento", value: session.processing_speed || 0, color: "emerald" },
                    { label: "Movilidad Cervical", value: session.cervical_mobility || 0, color: "amber" },
                    { label: "Eficiencia Búsqueda Visual", value: session.visual_search_efficiency || 0, color: "rose" },
                  ].map(({ label, value, color }) => {
                    const bgColors: Record<string, string> = {
                      blue: "bg-blue-50 border-blue-200",
                      violet: "bg-violet-50 border-violet-200",
                      emerald: "bg-emerald-50 border-emerald-200",
                      amber: "bg-amber-50 border-amber-200",
                      rose: "bg-rose-50 border-rose-200",
                    };
                    const textColors: Record<string, string> = {
                      blue: "text-blue-600",
                      violet: "text-violet-600",
                      emerald: "text-emerald-600",
                      amber: "text-amber-600",
                      rose: "text-rose-600",
                    };
                    
                    return (
                      <div key={label} className={cx("rounded-xl p-4 border-2", bgColors[color])}>
                        <div className={cx("text-3xl font-black mb-1", textColors[color])}>{value}</div>
                        <div className="text-[10px] font-semibold text-slate-500 uppercase mb-2">{label}</div>
                        <div className="h-1.5 w-full bg-white rounded-full overflow-hidden">
                          <div className={cx("h-full rounded-full",
                            value >= 80 ? "bg-emerald-500" :
                            value >= 60 ? "bg-amber-500" : "bg-rose-500"
                          )} style={{ width: `${value}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>

              {/* Métricas Adicionales de CityWorld */}
              <Card className="p-6">
                <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                  <BarChart3 size={14} className="text-cyan-500" /> Métricas del Ejercicio
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-slate-50 rounded-xl p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-500">Targets Completados</span>
                      <span className="text-xl font-black text-slate-700">{session.targets_collected}/{session.total_targets}</span>
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-500">Errores de Secuencia</span>
                      <span className={cx("text-xl font-black", 
                        (session.sequence_errors || 0) === 0 ? "text-emerald-600" :
                        (session.sequence_errors || 0) <= 2 ? "text-amber-600" : "text-rose-600"
                      )}>{session.sequence_errors || 0}</span>
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-500">Tiempo Medio Reacción</span>
                      <span className="text-xl font-black text-blue-600">{(session.avg_reaction_time || 0).toFixed(1)}s</span>
                    </div>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-500">Completitud</span>
                      <span className="text-xl font-black text-violet-600">{Math.round(session.completion_percentage || 0)}%</span>
                    </div>
                  </div>
                </div>
              </Card>
            </>
          )}

          {hasVRData ? (
            <>
              {/* Interpretación clínica */}
              <Card className="p-6 bg-gradient-to-br from-amber-50 to-orange-50 border-amber-100">
                <h3 className="text-sm font-bold text-amber-800 mb-3 flex items-center gap-2">
                  <Award size={16} className="text-amber-600" /> Interpretación Clínica Automática
                </h3>
                <div 
                  className="text-sm text-amber-700 leading-relaxed"
                  dangerouslySetInnerHTML={{ __html: getClinicalInterpretation() }}
                />
              </Card>

              {/* Gráfico de tipos de movimiento */}
              <Card className="p-6">
                <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                  <BarChart3 size={14} className="text-blue-500" /> Repeticiones por Tipo de Movimiento
                </h3>
                <div className="space-y-3">
                  {movementsByType.map(({ type, count }) => {
                    const maxCount = movementsByType[0].count;
                    const pct = Math.round((count / maxCount) * 100);
                    const colors: Record<string, { bar: string; text: string; bg: string }> = {
                      "Flexión": { bar: "bg-blue-500", text: "text-blue-600", bg: "bg-blue-50" },
                      "Extensión": { bar: "bg-emerald-500", text: "text-emerald-600", bg: "bg-emerald-50" },
                      "Abducción": { bar: "bg-purple-500", text: "text-purple-600", bg: "bg-purple-50" },
                      "Aducción": { bar: "bg-amber-500", text: "text-amber-600", bg: "bg-amber-50" },
                      "Rotación Externa": { bar: "bg-rose-500", text: "text-rose-600", bg: "bg-rose-50" },
                      "Rotación Interna": { bar: "bg-indigo-500", text: "text-indigo-600", bg: "bg-indigo-50" },
                    };
                    const color = colors[type] || { bar: "bg-slate-500", text: "text-slate-600", bg: "bg-slate-50" };
                    
                    return (
                      <div key={type} className={cx("rounded-xl p-4", color.bg)}>
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-semibold text-slate-700">{type}</span>
                          <span className={cx("text-lg font-black", color.text)}>{count} reps</span>
                        </div>
                        <div className="h-2 w-full bg-white/50 rounded-full overflow-hidden">
                          <div className={cx("h-full rounded-full transition-all", color.bar)} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>

              {/* Detalle por ejercicio */}
              <Card className="p-6">
                <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                  <Activity size={14} className="text-violet-500" /> Detalle por Ejercicio
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-100">
                        <th className="text-left py-2 px-2 text-xs font-semibold text-slate-400 uppercase">Ejercicio</th>
                        <th className="text-center py-2 px-2 text-xs font-semibold text-slate-400 uppercase">Tipo</th>
                        <th className="text-right py-2 px-2 text-xs font-semibold text-slate-400 uppercase">Repeticiones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-50">
                      {session.movementsSummary!.map((m, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="py-3 px-2 text-sm font-medium text-slate-700">{m.exercise}</td>
                          <td className="py-3 px-2 text-center">
                            <Badge color="gray">{m.type}</Badge>
                          </td>
                          <td className="py-3 px-2 text-right font-mono text-sm font-bold text-slate-700">{m.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* Zonas de alcance trabajadas */}
              {session.zonesWorked && workloadDistribution && (
                <Card className="p-6">
                  <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                    <Layers size={14} className="text-cyan-500" /> Distribución de Zonas de Alcance
                  </h3>
                  <div className="grid grid-cols-4 gap-4 mb-4">
                    {workloadDistribution.map(({ zone, count, percentage }) => {
                      const colors: Record<string, { bg: string; text: string; border: string }> = {
                        "Alto": { bg: "bg-sky-50", text: "text-sky-700", border: "border-sky-200" },
                        "Medio": { bg: "bg-emerald-50", text: "text-emerald-700", border: "border-emerald-200" },
                        "Lateral": { bg: "bg-purple-50", text: "text-purple-700", border: "border-purple-200" },
                        "Bajo": { bg: "bg-amber-50", text: "text-amber-700", border: "border-amber-200" },
                      };
                      const color = colors[zone] || { bg: "bg-slate-50", text: "text-slate-700", border: "border-slate-200" };
                      
                      return (
                        <div key={zone} className={cx("rounded-xl p-5 text-center border-2", color.bg, color.border)}>
                          <div className={cx("text-4xl font-black mb-1", color.text)}>{count}</div>
                          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">{zone}</div>
                          <div className={cx("text-lg font-bold", color.text)}>{percentage}%</div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="bg-white rounded-lg p-4 border border-slate-100">
                    <p className="text-xs text-slate-500 leading-relaxed mb-2">
                      <strong>Análisis de distribución:</strong> {
                        workloadDistribution[0].percentage > 50 
                          ? `Concentración excesiva en zona ${workloadDistribution[0].zone} (${workloadDistribution[0].percentage}%). Se recomienda mayor variedad.`
                          : workloadDistribution[workloadDistribution.length - 1].percentage < 15
                          ? `Zona ${workloadDistribution[workloadDistribution.length - 1].zone} poco trabajada (${workloadDistribution[workloadDistribution.length - 1].percentage}%). Considerar más énfasis.`
                          : "Distribución equilibrada entre las diferentes zonas de alcance."
                      }
                    </p>
                  </div>
                </Card>
              )}
            </>
          ) : (
            /* No hay datos VR */
            <Card className="p-8 text-center">
              <div className="w-16 h-16 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-4">
                <Activity size={32} className="text-slate-300" />
              </div>
              <h3 className="text-lg font-bold text-slate-700 mb-2">Sin métricas clínicas detalladas</h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Las métricas clínicas detalladas estarán disponibles cuando la sesión se realice con el headset Meta Quest 3 conectado.
              </p>
            </Card>
          )}

          {/* Notas del fisioterapeuta */}
          <Card className="p-6">
            <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2">
              <Pencil size={14} className="text-blue-500" /> Notas del Fisioterapeuta
            </h3>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={5}
              placeholder="Observaciones sobre la sesión, tolerancia al ejercicio, incidencias, progreso observado, objetivos para la próxima sesión..."
              className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 resize-none transition-all" />
          </Card>
        </div>
      </div>
    </div>
  );
}

// ─── SCREEN: GAME SPECIFICATION ───────────────────────────────────────────────

function GameSpecificationScreen({ gameId, onBack }: { gameId: string; onBack: () => void }) {
  const spec = GAME_SPECIFICATIONS[gameId];
  const game = MINIGAMES.find(g => g.id === gameId);
  
  if (!spec || !game) return null;

  return (
    <div className="p-6 md:p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-7">
        <button onClick={onBack} className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center cursor-pointer transition-colors text-slate-500">
          <ArrowLeft size={16} />
        </button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-slate-800">Especificaciones Clínicas</h1>
          <p className="text-slate-500 text-sm">{spec.name} · {spec.description}</p>
        </div>
        <div className={cx("flex items-center gap-2 px-4 py-2 rounded-xl border-2", game.bg, game.border)}>
          <game.Icon size={18} className={game.iconColor} />
          <span className="text-sm font-bold text-slate-700">{game.name}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Columna izquierda */}
        <div className="space-y-6">
          {/* Músculos trabajados */}
          <Card className="p-5">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <Activity size={14} className="text-rose-500" /> Músculos Trabajados
            </h3>
            <div className="space-y-3">
              {spec.targetMuscles.map((muscle: any, idx: number) => (
                <div key={idx} className="bg-slate-50 rounded-xl p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-slate-700">{muscle.name}</span>
                    <span className={cx("text-xs font-bold px-2 py-0.5 rounded-full", 
                      muscle.activation >= 80 ? "bg-emerald-100 text-emerald-700" :
                      muscle.activation >= 60 ? "bg-amber-100 text-amber-700" : "bg-slate-200 text-slate-600"
                    )}>
                      {muscle.activation}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden mb-1.5">
                    <div 
                      className={cx("h-full rounded-full",
                        muscle.activation >= 80 ? "bg-emerald-500" :
                        muscle.activation >= 60 ? "bg-amber-500" : "bg-slate-400"
                      )} 
                      style={{ width: `${muscle.activation}%` }} 
                    />
                  </div>
                  <p className="text-[10px] text-slate-500 leading-tight">{muscle.description}</p>
                </div>
              ))}
            </div>
          </Card>

          {/* Distribución de zonas */}
          <Card className="p-5">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <Layers size={14} className="text-cyan-500" /> Distribución Típica de Zonas
            </h3>
            <div className="space-y-3">
              {spec.workZones.map((zone: any, idx: number) => {
                const colors: Record<string, string> = {
                  "Alto": "text-sky-600",
                  "Medio": "text-emerald-600",
                  "Lateral": "text-purple-600",
                  "Bajo": "text-amber-600",
                };
                return (
                  <div key={idx} className="bg-slate-50 rounded-xl p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-slate-700">{zone.zone}</span>
                      <span className={cx("text-lg font-black", colors[zone.zone])}>{zone.percentage}%</span>
                    </div>
                    <p className="text-[10px] text-slate-500 leading-relaxed">{zone.description}</p>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* Columna central y derecha */}
        <div className="lg:col-span-2 space-y-6">
          {/* Movimientos */}
          <Card className="p-6">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <Move size={14} className="text-blue-500" /> Movimientos Trabajados
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <h4 className="text-xs font-semibold text-blue-600 mb-2 uppercase tracking-wide">Movimientos Primarios</h4>
                <ul className="space-y-1.5">
                  {spec.primaryMovements.map((mov: string, idx: number) => (
                    <li key={idx} className="text-sm text-slate-700 flex items-start gap-2">
                      <CheckCircle size={14} className="text-blue-500 mt-0.5 flex-shrink-0" />
                      <span>{mov}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="text-xs font-semibold text-violet-600 mb-2 uppercase tracking-wide">Movimientos Secundarios</h4>
                <ul className="space-y-1.5">
                  {spec.secondaryMovements.map((mov: string, idx: number) => (
                    <li key={idx} className="text-sm text-slate-700 flex items-start gap-2">
                      <ChevronRight size={14} className="text-violet-500 mt-0.5 flex-shrink-0" />
                      <span>{mov}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </Card>

          {/* Beneficios terapéuticos */}
          <Card className="p-6 bg-gradient-to-br from-emerald-50 to-teal-50 border-emerald-100">
            <h3 className="text-sm font-bold text-emerald-800 mb-3 flex items-center gap-2">
              <Award size={14} className="text-emerald-600" /> Beneficios Terapéuticos
            </h3>
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {spec.therapeuticBenefits.map((benefit: string, idx: number) => (
                <li key={idx} className="text-sm text-emerald-700 flex items-start gap-2">
                  <CheckCircle size={14} className="text-emerald-600 mt-0.5 flex-shrink-0" />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
          </Card>

          {/* Criterios de progresión */}
          <Card className="p-6">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <TrendingUp size={14} className="text-violet-500" /> Criterios de Progresión
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                { level: "Principiante", criteria: spec.progressionCriteria.beginner, color: "bg-green-50 border-green-200 text-green-700" },
                { level: "Intermedio", criteria: spec.progressionCriteria.intermediate, color: "bg-amber-50 border-amber-200 text-amber-700" },
                { level: "Avanzado", criteria: spec.progressionCriteria.advanced, color: "bg-rose-50 border-rose-200 text-rose-700" },
              ].map(({ level, criteria, color }, idx) => (
                <div key={idx} className={cx("rounded-xl p-4 border-2", color)}>
                  <h4 className="text-xs font-bold mb-2 uppercase tracking-wide">{level}</h4>
                  <p className="text-xs leading-relaxed">{criteria}</p>
                </div>
              ))}
            </div>
          </Card>

          {/* Contraindicaciones */}
          <Card className="p-6 bg-rose-50 border-rose-100">
            <h3 className="text-sm font-bold text-rose-800 mb-3 flex items-center gap-2">
              <Shield size={14} className="text-rose-600" /> Contraindicaciones y Precauciones
            </h3>
            <ul className="space-y-2">
              {spec.contraindications.map((contra: string, idx: number) => (
                <li key={idx} className="text-sm text-rose-700 flex items-start gap-2">
                  <X size={14} className="text-rose-600 mt-0.5 flex-shrink-0" />
                  <span>{contra}</span>
                </li>
              ))}
            </ul>
          </Card>

          {/* Notas clínicas */}
          <Card className="p-6">
            <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
              <Pencil size={14} className="text-blue-500" /> Notas Clínicas y Recomendaciones
            </h3>
            <div 
              className="clinical-notes text-sm text-slate-600 leading-relaxed"
              dangerouslySetInnerHTML={{ __html: spec.clinicalNotes }}
              style={{
                '--section-title-color': '#1e293b',
                '--section-title-weight': '600',
                '--list-item-spacing': '0.5rem',
              } as any}
            />
            <style jsx>{`
              .clinical-notes :global(.notes-section) {
                margin-bottom: 1.5rem;
              }
              .clinical-notes :global(.notes-section:last-child) {
                margin-bottom: 0;
              }
              .clinical-notes :global(.section-title) {
                color: var(--section-title-color);
                font-weight: var(--section-title-weight);
                margin-bottom: 0.75rem;
                font-size: 0.875rem;
              }
              .clinical-notes :global(.notes-list) {
                list-style: none;
                padding-left: 0;
                margin: 0;
              }
              .clinical-notes :global(.notes-list li) {
                padding-left: 1.25rem;
                margin-bottom: var(--list-item-spacing);
                position: relative;
                line-height: 1.6;
              }
              .clinical-notes :global(.notes-list li:before) {
                content: "•";
                position: absolute;
                left: 0;
                color: #3b82f6;
                font-weight: bold;
              }
              .clinical-notes :global(strong) {
                color: #1e293b;
                font-weight: 600;
              }
            `}</style>
          </Card>
        </div>
      </div>
    </div>
  );
}

// ─── SCREEN: PATIENT PROFILE ──────────────────────────────────────────────────

function PatientProfileScreen({ patient, sessions, onBack, onStartSession, onEdit, onDelete, onUpdateSessionNotes, onViewSessionDetail }: {
  patient: Patient; sessions: SessionRecord[];
  onBack: () => void; onStartSession: (p: Patient) => void;
  onEdit: () => void; onDelete: () => void;
  onUpdateSessionNotes: (sessionId: string, notes: string) => void;
  onViewSessionDetail: (session: SessionRecord) => void;
}) {

  const patientSessions = useMemo(() =>
    sessions.filter(s => s.patientId === patient.id).sort((a, b) => b.id > a.id ? 1 : -1),
    [sessions, patient.id]
  );
  const pagSess = usePagination(patientSessions, 10);

  // Métricas calculadas siempre desde las sesiones reales de Firestore
  const totalSessions = patientSessions.length;
  const bestScore = totalSessions ? Math.max(...patientSessions.map(s => s.score)) : 0;
  const avgAccuracy = totalSessions
    ? Math.round(patientSessions.reduce((a, s) => a + s.accuracy, 0) / totalSessions) : 0;
  const profileDuration = sumDuration(patientSessions.map(s => normalizeSession(s as unknown as Record<string, unknown>)));
  const lastSessionDate = patientSessions[0]?.date ?? patient.lastSession;

  const chartData = patientSessions.slice().reverse().map((s, i) => ({
    s: `S${i + 1}`, score: s.score, precision: s.accuracy,
  }));

  const sideColor = patient.affectedSide === "Izquierdo" ? "blue" : patient.affectedSide === "Derecho" ? "purple" : "amber";

  return (
    <div className="p-6 md:p-8 max-w-6xl mx-auto">
      {/* Header — usa datos dinámicos de Firestore */}
      <div className="flex items-center gap-3 mb-7">
        <button onClick={onBack} className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center cursor-pointer transition-colors text-slate-500">
          <ArrowLeft size={16} />
        </button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-slate-800">Perfil del paciente</h1>
          <p className="text-slate-500 text-sm">{patient.diagnosis} · {totalSessions} sesiones registradas</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => generatePatientReport(patient, patientSessions)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer transition-all">
            <Download size={14} /> Exportar PDF
          </button>
          <button onClick={onEdit} className="flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer transition-all">
            <Pencil size={14} /> Editar
          </button>
          <button onClick={() => onStartSession(patient)} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-md shadow-blue-200 cursor-pointer transition-all">
            <PlayCircle size={14} /> Iniciar sesión
          </button>
        </div>
      </div>

      {/* Ficha principal con datos dinámicos */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-6">
        <Card className="lg:col-span-2 p-6">
          <div className="flex items-start gap-5">
            <AvatarIcon initials={patient.initials} colorIdx={patient.colorIdx} size="lg" />
            <div className="flex-1">
              <h2 className="text-xl font-bold text-slate-800 mb-1">{patient.name}</h2>
              <p className="text-sm text-slate-500 mb-3">{patient.diagnosis}</p>
              <div className="flex flex-wrap gap-2 mb-4">
                <Badge color="gray">{patient.age} años</Badge>
                <Badge color={sideColor}>Lado {patient.affectedSide}</Badge>
                <Badge color={patient.status === "activo" ? "green" : "gray"}>{patient.status}</Badge>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: "Última sesión",   value: lastSessionDate },
                  { label: "Total sesiones",  value: String(totalSessions) },
                  { label: "Tiempo total",    value: formatTotalDuration(profileDuration.seconds) },
                  { label: "Precisión media", value: totalSessions ? `${avgAccuracy}%` : "—" },
                ].map(({ label, value }) => (
                  <div key={label} className="bg-slate-50 rounded-xl px-3 py-2.5">
                    <div className="text-xs text-slate-400 mb-0.5">{label}</div>
                    <div className="text-sm font-bold text-slate-700">{value}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Card>

        {/* Progreso */}
        <Card className="p-6">
          <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
            <TrendingUp size={14} className="text-emerald-500" /> Progreso de rehabilitación
          </h3>
          <div className="flex items-center justify-center mb-4">
            <div className="relative w-28 h-28">
              <svg className="w-28 h-28 -rotate-90" viewBox="0 0 100 100">
                <circle cx="50" cy="50" r="40" fill="none" stroke="#F1F5F9" strokeWidth="10" />
                <circle cx="50" cy="50" r="40" fill="none"
                  stroke={patient.progress >= 70 ? "#10B981" : patient.progress >= 40 ? "#F59E0B" : "#F43F5E"}
                  strokeWidth="10" strokeLinecap="round"
                  strokeDasharray={`${patient.progress * 2.51} 251`} />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-2xl font-black text-slate-800">{patient.progress}%</span>
              </div>
            </div>
          </div>
          <div className="space-y-2">
            {[
              { label: "Mejor puntuación", value: bestScore ? bestScore.toLocaleString() : "—", Icon: Trophy, color: "text-amber-500" },
              { label: "Total sesiones",   value: String(totalSessions), Icon: Activity, color: "text-blue-500" },
            ].map(({ label, value, Icon, color }) => (
              <div key={label} className="flex items-center justify-between py-1.5 border-b border-slate-50 last:border-0">
                <div className={cx("flex items-center gap-2 text-xs text-slate-400")}><Icon size={12} className={color} /> {label}</div>
                <span className="text-xs font-bold text-slate-700">{value}</span>
              </div>
            ))}
          </div>
          {patient.notes && (
            <div className="mt-4 bg-amber-50 border border-amber-100 rounded-xl p-3">
              <p className="text-xs font-semibold text-amber-700 mb-1">Notas clínicas</p>
              <p className="text-xs text-amber-600 leading-relaxed">{patient.notes}</p>
            </div>
          )}
        </Card>
      </div>

      {/* Gráfico evolución */}
      {chartData.length > 1 && (
        <Card className="p-5 mb-5">
          <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
            <BarChart3 size={14} className="text-blue-500" /> Evolución de puntuación y precisión
          </h3>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5FB" />
                <XAxis dataKey="s" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                <YAxis yAxisId="score" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} width={50} />
                <YAxis yAxisId="prec" orientation="right" domain={[40, 100]} tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} width={35} unit="%" />
                <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #E2E8F0", fontSize: "12px" }} />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: "12px", paddingTop: "8px" }} />
                <Line yAxisId="score" type="monotone" dataKey="score" stroke="#3B82F6" strokeWidth={2.5} dot={{ fill: "#3B82F6", r: 3 }} name="Puntuación" />
                <Line yAxisId="prec" type="monotone" dataKey="precision" stroke="#10B981" strokeWidth={2} strokeDasharray="5 3" dot={false} name="Precisión %" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}

      {/* Tabla de sesiones — clic para abrir detalle */}
      <Card>
        <div className="px-5 py-4 border-b border-slate-50 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-700 flex items-center gap-2">
            <Calendar size={14} className="text-slate-400" /> Historial de sesiones ({totalSessions})
          </h3>
          <button onClick={onDelete} className="flex items-center gap-1.5 text-xs text-rose-500 hover:text-rose-600 font-semibold cursor-pointer transition-colors">
            <Archive size={12} /> Archivar paciente
          </button>
        </div>
        {totalSessions === 0 ? (
          <div className="py-12 text-center text-slate-400">
            <Activity size={28} className="mx-auto mb-2 opacity-30" />
            <p className="text-sm">Sin sesiones registradas todavía</p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-50">
                    {["Fecha", "Ejercicio", "Duración", "Lado", "Dificultad", "Puntuación", "Precisión", "Notas"].map(h => (
                      <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wide">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {pagSess.paged.map(row => (
                    <tr key={row.id} className="hover:bg-blue-50/40 transition-colors cursor-pointer" onClick={() => onViewSessionDetail(row)}>
                      <td className="px-4 py-3 text-xs text-slate-500">{row.date}</td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-700">{row.game}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{formatRawDuration(row)}</td>
                      <td className="px-4 py-3"><Badge color={row.side === "Izquierdo" ? "blue" : row.side === "Derecho" ? "purple" : "amber"}>{row.side}</Badge></td>
                      <td className="px-4 py-3"><Badge color={row.difficulty === "Fácil" ? "green" : row.difficulty === "Media" ? "amber" : "red"}>{row.difficulty}</Badge></td>
                      <td className="px-4 py-3 text-xs font-bold text-slate-700 font-mono">{row.score.toLocaleString()}</td>
                      <td className="px-4 py-3"><Badge color={row.accuracy >= 80 ? "green" : row.accuracy >= 65 ? "amber" : "red"}>{row.accuracy}%</Badge></td>
                      <td className="px-4 py-3">
                        {row.notes ? (
                          <span className="text-xs text-amber-600 font-medium truncate max-w-[120px] block">{row.notes}</span>
                        ) : (
                          <span className="text-xs text-slate-300 italic">Añadir nota</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {totalSessions > 0 && <Paginacion {...pagSess} />}
          </>
        )}
      </Card>
    </div>
  );
}

// ─── SCREEN: MINIGAMES ────────────────────────────────────────────────────────

function MinigamesScreen({ onStartSession, onViewSpec }: { 
  onStartSession: (gameId: string) => void;
  onViewSpec: (gameId: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <div className="p-6 md:p-8 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-7">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Catálogo de minijuegos</h1>
          <p className="text-slate-500 text-sm mt-1">Ejercicios terapéuticos diseñados para rehabilitación de ictus en VR</p>
        </div>
        <button onClick={() => onStartSession("")} className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold shadow-md shadow-blue-200 transition-all cursor-pointer">
          <Plus size={15} /> Nueva sesión
        </button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {MINIGAMES.map(g => {
          const hasSpec = GAME_SPECIFICATIONS[g.id];
          return (
            <Card key={g.id} className={cx("overflow-hidden hover:shadow-md transition-shadow duration-200", selected === g.id ? "ring-2 ring-blue-500" : "")}>
              <div className={cx("h-2 w-full", g.iconBg)} />
              <div className="p-5">
                <div className="flex items-start justify-between mb-4">
                  <div className={cx("w-12 h-12 rounded-xl flex items-center justify-center", g.iconBg)}><g.Icon size={24} className={g.iconColor} /></div>
                  <Badge color={g.diffColor as "amber" | "red" | "green"}>Dificultad {g.difficulty}</Badge>
                </div>
                <h3 className="font-bold text-slate-800 mb-1.5">{g.name}</h3>
                <p className="text-sm text-slate-500 leading-relaxed mb-4">{g.description}</p>
                <div className="bg-slate-50 rounded-lg px-3 py-2 mb-4">
                  <p className="text-xs text-slate-400 font-medium mb-0.5">Área terapéutica</p>
                  <p className="text-xs font-semibold text-slate-700">{g.area}</p>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => setSelected(g.id === selected ? null : g.id)}
                    className={cx("flex-1 py-2.5 rounded-lg text-sm font-semibold transition-all cursor-pointer", 
                      selected === g.id ? "bg-blue-600 text-white" : "bg-white border border-slate-200 text-slate-600 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-600")}>
                    {selected === g.id ? "✓ Seleccionado" : "Seleccionar"}
                  </button>
                  {hasSpec && (
                    <button 
                      onClick={() => onViewSpec(g.id)}
                      className="px-3 py-2.5 rounded-lg text-sm font-semibold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer transition-all"
                      title="Ver especificaciones clínicas"
                    >
                      <Eye size={16} />
                    </button>
                  )}
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      {selected && (
        <div className="mt-6 p-5 bg-blue-50 border-2 border-blue-200 rounded-xl flex items-center justify-between">
          <div className="flex items-center gap-3">
            <CheckCircle size={20} className="text-blue-600" />
            <div>
              <p className="text-sm font-bold text-slate-800">{MINIGAMES.find(g => g.id === selected)?.name} seleccionado</p>
              <p className="text-xs text-slate-500">Configura la sesión para iniciar el ejercicio</p>
            </div>
          </div>
          <button onClick={() => onStartSession(selected)} className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-5 py-2.5 rounded-xl text-sm font-bold shadow-md shadow-blue-200 transition-all cursor-pointer">
            <Headset size={16} /> Configurar sesión
          </button>
        </div>
      )}
    </div>
  );
}

// ─── SCREEN: HISTORY ──────────────────────────────────────────────────────────

function HistoryScreen({ patients, sessions, sessionsLoading, sessionsError, onViewResults }: {
  patients: Patient[]; sessions: SessionRecord[]; sessionsLoading: boolean; sessionsError: boolean;
  onViewResults: (session: { id: string; patientId: string }) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterDate, setFilterDate] = useState<HistoryRange>("all");
  const activePatientId = resolveActivePatientId(patients, selectedId);

  const patient = patients.find(p => String(p.id) === activePatientId) ?? patients[0];
  // Datos reales de Firestore normalizados en memoria (no se modifica lo almacenado)
  const patientSessions = useMemo(
    () => selectPatientSessions(sessions as unknown as Record<string, unknown>[], activePatientId),
    [sessions, activePatientId]);
  const filteredSessions = useMemo(() => filterByRange(patientSessions, filterDate), [patientSessions, filterDate]);
  const stats = useMemo(() => computeStats(filteredSessions), [filteredSessions]);
  const chartData = useMemo(() => buildChartData(filteredSessions), [filteredSessions]);
  const status = deriveHistoryStatus({ loading: sessionsLoading, error: sessionsError, count: filteredSessions.length });

  const pagSessions = usePagination(filteredSessions, 10);
  const pagPatients = usePagination(patients, 25);
  const ambiguas = useMemo(() => contarSesionesAmbiguas(sessions), [sessions]);

  if (!patient) return <div className="p-8 text-center text-slate-400">No hay pacientes registrados</div>;

  const metrics = [
    { label: "Mejor puntuación", value: stats.bestScore !== null ? stats.bestScore.toLocaleString() : "—", Icon: Trophy, color: "text-amber-600", bg: "bg-amber-50" },
    { label: "Precisión media", value: stats.avgAccuracy !== null ? `${stats.avgAccuracy}%` : "—", Icon: Award, color: "text-blue-600", bg: "bg-blue-50" },
    { label: "Total sesiones", value: status === "ready" || status === "empty" ? String(stats.total) : "—", Icon: Activity, color: "text-violet-600", bg: "bg-violet-50" },
    { label: "Progreso global", value: `${patient.progress}%`, Icon: TrendingUp, color: "text-emerald-600", bg: "bg-emerald-50" },
  ];

  return (
    <div className="p-6 md:p-8 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-7">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Historial de paciente</h1>
          <p className="text-slate-500 text-sm mt-1">Evolución clínica y registro de sesiones</p>
        </div>
        <button className="flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-all cursor-pointer">
          <Download size={14} /> Exportar PDF
        </button>
      </div>
      <Card className="p-4 mb-6">
        <div className="flex items-center gap-2 flex-wrap">
          {pagPatients.paged.map(p => (
            <button key={p.id} onClick={() => setSelectedId(String(p.id))} aria-pressed={activePatientId === String(p.id)}
              className={cx("flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all cursor-pointer", activePatientId === String(p.id) ? "bg-blue-600 border-blue-600 text-white" : "bg-white border-slate-200 text-slate-600 hover:border-blue-200")}>
              <AvatarIcon initials={p.initials} colorIdx={p.colorIdx} size="sm" />
              {p.name.split(" ")[0]} {p.name.split(" ")[1]}
            </button>
          ))}
        </div>
        {patients.length > pagPatients.pageSize && <Paginacion {...pagPatients} />}
      </Card>
      <Card className="p-5 mb-6">
        <div className="flex items-center gap-4">
          <AvatarIcon initials={patient.initials} colorIdx={patient.colorIdx} size="lg" />
          <div className="flex-1">
            <div className="font-bold text-slate-800 text-base">{patient.name}</div>
            <div className="text-sm text-slate-400 mb-2">{patient.diagnosis} · {patient.age} años · Lado: <strong>{patient.affectedSide}</strong></div>
            <div className="flex items-center gap-3">
              <div className="flex-1 max-w-xs"><ProgressBar value={patient.progress} colorClass="bg-emerald-500" /></div>
              <span className="text-sm font-bold text-emerald-600">{patient.progress}% progreso global</span>
            </div>
          </div>
          {patient.notes && <div className="hidden lg:block max-w-xs bg-slate-50 rounded-lg px-3 py-2"><p className="text-xs text-slate-400 font-medium mb-0.5">Notas</p><p className="text-xs text-slate-600">{patient.notes}</p></div>}
        </div>
      </Card>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {metrics.map(m => (
          <Card key={m.label} className="p-4 flex items-center gap-3">
            <div className={cx("w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0", m.bg)}><m.Icon size={17} className={m.color} /></div>
            <div><div className="text-lg font-black text-slate-800">{m.value}</div><div className="text-xs text-slate-400 font-medium leading-tight">{m.label}</div></div>
          </Card>
        ))}
      </div>
      {status === "ready" && chartData.length > 0 && (
        <Card className="p-5 mb-6">
          <h2 className="text-sm font-bold text-slate-700 mb-5 flex items-center gap-2"><TrendingUp size={15} className="text-blue-500" /> Evolución de puntuación y precisión</h2>
          <div className="h-56" role="img" aria-label={`Gráfica de evolución de puntuación y precisión con ${chartData.length} sesiones`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5FB" />
                <XAxis dataKey="s" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                <YAxis yAxisId="score" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} width={50} />
                <YAxis yAxisId="prec" orientation="right" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} domain={[0, 100]} width={35} unit="%" />
                <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #E2E8F0", fontSize: "12px" }} labelStyle={{ fontWeight: "bold", color: "#1E293B" }} />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: "12px", paddingTop: "12px" }} />
                <Line yAxisId="score" type="monotone" dataKey="score" stroke="#3B82F6" strokeWidth={2.5} dot={{ fill: "#3B82F6", r: 3 }} activeDot={{ r: 5 }} name="Puntuación" />
                <Line yAxisId="prec" type="monotone" dataKey="precision" stroke="#10B981" strokeWidth={2} strokeDasharray="5 3" dot={false} activeDot={{ r: 5 }} name="Precisión %" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
      <Card>
        <div className="px-5 py-4 border-b border-slate-50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-700 flex items-center gap-2"><Calendar size={14} className="text-slate-400" /> Registro de sesiones ({status === "ready" || status === "empty" ? filteredSessions.length : "—"})</h2>
          <div className="flex items-center gap-2">
            <Filter size={13} className="text-slate-400" />
            <select aria-label="Filtrar sesiones por fecha" value={filterDate} onChange={e => setFilterDate(e.target.value as HistoryRange)} className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400 cursor-pointer">
              <option value="all">Todas las fechas</option>
              <option value="week">Última semana</option>
              <option value="month">Último mes</option>
            </select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-50">
                {["Fecha", "Ejercicio", "Duración", "Lado", "Dificultad", "Puntuación", "Precisión", "Resultados"].map(h => (
                  <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wide">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {status === "loading" && (
                <tr><td colSpan={8} className="px-5 py-10 text-center text-xs text-slate-400" role="status" aria-live="polite">Cargando sesiones…</td></tr>
              )}
              {status === "error" && (
                <tr><td colSpan={8} className="px-5 py-10 text-center text-xs text-red-600" role="alert">No se pudieron cargar las sesiones. Comprueba tu conexión o tus permisos e inténtalo de nuevo.</td></tr>
              )}
              {status === "empty" && (
                <tr><td colSpan={8} className="px-5 py-10 text-center text-xs text-slate-400" role="status">No hay sesiones registradas para este paciente{filterDate !== "all" ? " en el periodo seleccionado" : ""}.</td></tr>
              )}
              {status === "ready" && pagSessions.paged.map(row => (
                <tr key={row.id} data-session-id={row.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-4 py-3 text-xs text-slate-500">{row.dateLabel}</td>
                  <td className="px-4 py-3 text-xs font-medium text-slate-700">{row.game}<span className={cx("block text-[10px] font-normal", row.origin === "vr" ? "text-slate-400" : "text-amber-700")}>{originLabel(row.origin)}</span></td>
                  <td className="px-4 py-3 text-xs text-slate-500">{formatDuration(row.durationSec)}</td>
                  <td className="px-4 py-3"><Badge color={row.side === "Izquierdo" ? "blue" : row.side === "Derecho" ? "purple" : "amber"}>{row.side}</Badge></td>
                  <td className="px-4 py-3"><Badge color={row.difficulty === "Fácil" ? "green" : row.difficulty === "Media" ? "amber" : "red"}>{row.difficulty}</Badge></td>
                  <td className="px-4 py-3 text-xs font-bold text-slate-700 font-mono">{row.score === null ? "—" : row.score.toLocaleString()}</td>
                  <td className="px-4 py-3">
                    {row.insufficient
                      ? <Badge color="amber">{qualityLabel(row.quality)}</Badge>
                      : row.accuracy === null ? <span className="text-xs text-slate-400">—</span>
                      : <Badge color={row.accuracy >= 80 ? "green" : row.accuracy >= 65 ? "amber" : "red"}>{row.accuracy}%</Badge>}
                  </td>
                  <td className="px-4 py-3">
                    <button type="button" onClick={() => onViewResults({ id: row.id, patientId: row.patientId })} className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer">Ver resultados</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {status === "ready" && filteredSessions.some(r => r.quality === "desconocida") && (
          <p className="px-5 py-2 text-xs text-slate-500 border-t border-slate-100" role="note">
            Los datos disponibles no indican si cada sesión se completó o se interrumpió; se muestran tal como se registraron.
          </p>
        )}
        {ambiguas > 0 && (
          <p className="px-5 py-2 text-xs text-amber-700 bg-amber-50 border-t border-amber-100" role="note">
            {TEXTO_SESION_AMBIGUA}: {ambiguas} {ambiguas === 1 ? "sesión no se asigna" : "sesiones no se asignan"} a ningún paciente y no aparece{ambiguas === 1 ? "" : "n"} en este historial.
          </p>
        )}
        {status === "ready" && stats.unverified > 0 && (
          <p className="px-5 py-2 text-xs text-amber-700 bg-amber-50 border-t border-amber-100" role="note">
            {stats.unverified} {stats.unverified === 1 ? "registro no procedente de VR (manual de la plataforma u origen no determinado) excluido" : "registros no procedentes de VR (manuales de la plataforma u origen no determinado) excluidos"} de la gráfica y de los promedios; se muestra{stats.unverified === 1 ? "" : "n"} en la tabla con su procedencia.
          </p>
        )}
        {status === "ready" && stats.insufficient > 0 && (
          <p className="px-5 py-2 text-xs text-amber-700 bg-amber-50 border-t border-amber-100" role="note">
            {stats.insufficient} {stats.insufficient === 1 ? "sesión sin datos suficientes excluida" : "sesiones sin datos suficientes excluidas"} de la gráfica y de los promedios.
          </p>
        )}
        {status === "ready" && <Paginacion {...pagSessions} />}
      </Card>
    </div>
  );
}

// ─── SCREEN: SETTINGS ─────────────────────────────────────────────────────────

function SettingsScreen({ user }: { user: FirebaseUser }) {
  const [notif, setNotif] = useState(true);
  const [darkMode, setDarkMode] = useState(false);
  const [autoSave, setAutoSave] = useState(true);
  const [vrDevice, setVrDevice] = useState("Meta Quest 3");
  const [therapistName, setTherapistName] = useState(user.displayName ?? "");
  const [clinic, setClinic] = useState("Hospital Universitario La Paz");
  const [saved, setSaved] = useState(false);

  function handleSave() {
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  const Toggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
    <button onClick={() => onChange(!value)} className={cx("relative w-10 h-6 rounded-full transition-colors cursor-pointer flex-shrink-0", value ? "bg-blue-600" : "bg-slate-200")}>
      <span className={cx("absolute top-1 w-4 h-4 rounded-full bg-white shadow transition-all", value ? "left-5" : "left-1")} />
    </button>
  );

  return (
    <div className="p-6 md:p-8 max-w-2xl mx-auto">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-slate-800">Configuración</h1>
        <p className="text-slate-500 text-sm mt-1">Preferencias del sistema y del perfil clínico</p>
      </div>

      <div className="space-y-5">
        {/* Profile */}
        <Card className="p-5">
          <h2 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2"><User size={14} className="text-blue-500" /> Perfil del terapeuta</h2>
          <div className="space-y-3">
            <div>
              <label className="text-xs font-semibold text-slate-500 mb-1 block">Nombre completo</label>
              <input value={therapistName} onChange={e => setTherapistName(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition-all" />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-500 mb-1 block">Centro clínico</label>
              <input value={clinic} onChange={e => setClinic(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition-all" />
            </div>
          </div>
        </Card>

        {/* VR Device */}
        <Card className="p-5">
          <h2 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2"><Monitor size={14} className="text-violet-500" /> Dispositivo VR</h2>
          <div>
            <label className="text-xs font-semibold text-slate-500 mb-1 block">Modelo del headset</label>
            <div className="relative">
              <select value={vrDevice} onChange={e => setVrDevice(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 bg-white cursor-pointer appearance-none transition-all pr-8">
                <option>Meta Quest 3</option>
                <option>Meta Quest 3S</option>
                <option>Meta Quest Pro</option>
                <option>Meta Quest 2</option>
              </select>
              <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-emerald-600 bg-emerald-50 px-3 py-2 rounded-lg">
            <CheckCircle size={12} /> Dispositivo configurado y listo para conectar
          </div>
        </Card>

        {/* Preferences */}
        <Card className="p-5">
          <h2 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2"><Bell size={14} className="text-amber-500" /> Preferencias</h2>
          <div className="space-y-4">
            {[
              { label: "Notificaciones de sesión", desc: "Alertas antes de cada sesión programada", value: notif, onChange: setNotif },
              { label: "Guardado automático", desc: "Guardar resultados al finalizar cada sesión", value: autoSave, onChange: setAutoSave },
              { label: "Modo oscuro", desc: "Interfaz con fondo oscuro (próximamente)", value: darkMode, onChange: setDarkMode },
            ].map(item => (
              <div key={item.label} className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-slate-700">{item.label}</div>
                  <div className="text-xs text-slate-400">{item.desc}</div>
                </div>
                <Toggle value={item.value} onChange={item.onChange} />
              </div>
            ))}
          </div>
        </Card>

        {/* Security */}
        <Card className="p-5">
          <h2 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2"><Lock size={14} className="text-slate-500" /> Seguridad</h2>
          <button className="w-full py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer transition-all">Cambiar contraseña</button>
        </Card>

        <div className="flex justify-end pt-2">
          <button onClick={handleSave} className={cx("flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-bold transition-all cursor-pointer shadow-md", saved ? "bg-emerald-500 text-white shadow-emerald-200" : "bg-blue-600 hover:bg-blue-700 text-white shadow-blue-200")}>
            {saved ? <><CheckCircle size={15} /> Guardado</> : <><Save size={15} /> Guardar cambios</>}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── ROOT APP ─────────────────────────────────────────────────────────────────

export default function App({ user }: { user: FirebaseUser }) {
  const navigateRouter = useNavigate();
  const location = useLocation();
  const [screen, setScreen] = useState<Screen>("dashboard");
  const [patients, setPatients] = useState<Patient[]>([]);
  const [rawSessions, setSessions] = useState<SessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState(false);
  const [pendingPatient, setPendingPatient] = useState<Patient | null>(null);
  const [pendingGame, setPendingGame] = useState<string>("");
  const [lastConfig, setLastConfig] = useState<SessionConfig>(DEFAULT_CONFIG);
  // Sesión que muestra ResultsPage (solo lectura). expectResult: se llega desde el envío a las gafas.
  const [resultsTarget, setResultsTarget] = useState<{ target: ResultsTarget; expectedPatientId: string | null; expectResult: boolean } | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: "success" | "error" } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const botonMenu = useRef<HTMLButtonElement>(null);
  const menuEstabaAbierto = useRef(false);
  const cerrarMenu = useCallback(() => setMenuOpen(false), []);
  const contenidoPrincipal = useRef<HTMLElement>(null);
  // Al cerrar el menú el foco vuelve al botón que lo abrió (teclado y lectores de pantalla).
  // OJO: el botón está dentro de <main>, que es inerte mientras el menú está abierto. Este focus() solo funciona porque React ejecuta
  // el cleanup del efecto de `inert` (más abajo) ANTES que el cuerpo de este efecto. Si se reordena o se cambia ese cleanup, hay
  // que diferir el foco (queueMicrotask). Lo vigila visual-responsive.mjs («el foco vuelve a Abrir menú»).
  useEffect(() => {
    if (menuEstabaAbierto.current && !menuOpen) botonMenu.current?.focus();
    menuEstabaAbierto.current = menuOpen;
  }, [menuOpen]);
  // Con el menú abierto el contenido queda INERTE: Tab no puede alcanzar lo que tapa el fondo y los lectores de pantalla lo ignoran.
  // (`inert` se pone por atributo: React 18 no lo admite como propiedad booleana.)
  useEffect(() => {
    const el = contenidoPrincipal.current;
    if (!el) return;
    if (menuOpen) el.setAttribute("inert", ""); else el.removeAttribute("inert");
    return () => el.removeAttribute("inert");
  }, [menuOpen]);
  // Si la ventana pasa a escritorio (>= lg) el menú plegable deja de existir: se cierra para no dejar el contenido inerte.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const alCambiar = () => { if (mq.matches) setMenuOpen(false); };
    mq.addEventListener("change", alCambiar);
    return () => mq.removeEventListener("change", alCambiar);
  }, []);
  const [profilePatient, setProfilePatient] = useState<Patient | null>(null);
  const [selectedSession, setSelectedSession] = useState<SessionRecord | null>(null);
  const [selectedGameSpec, setSelectedGameSpec] = useState<string | null>(null);
  const [editFromProfile, setEditFromProfile] = useState(false);

  // ── Sincronización de screen con URL ──────────────────────────────────────
  useEffect(() => {
    const pathToScreen: Record<string, Screen> = {
      "/": "dashboard",
      "/pacientes": "patients",
      "/nueva-sesion": "new-session",
      "/minijuegos": "minigames",
      "/historial": "history",
      "/dispositivos": "devices",
      "/configuracion": "settings",
    };
    const newScreen = pathToScreen[location.pathname] || "dashboard";
    setScreen(newScreen);
  }, [location.pathname]);

  // ── Suscripción en tiempo real a Firestore ────────────────────────────────
  useEffect(() => {
    const unsubP = subscribePatients(data => { setPatients(data); setLoading(false); });
    const unsubS = subscribeSessions(
      data => { setSessions(data); setSessionsError(false); setSessionsLoading(false); },
      () => { setSessionsError(true); setSessionsLoading(false); });
    return () => { unsubP(); unsubS(); };
  }, []);

  // Archivados: se conservan en la lista COMPLETA (historial/resultados/perfil) pero no en los listados activos
  // ni al elegir paciente para una sesión nueva.
  const activePatients = useMemo(() => patients.filter(p => !pacienteArchivado(p)), [patients]);
  const archivedPatients = useMemo(() => patients.filter(p => pacienteArchivado(p)), [patients]);
  // Fase 5 (D-1): solo los pacientes ACTIVOS pueden recibir sesiones nuevas.
  const sessionablePatients = useMemo(() => activePatients.filter(p => p.status === "activo"), [activePatients]);
  // Las sesiones nuevas de la Quest llevan patientId = pid; se reescriben (en memoria, sin migrar nada) al id del
  // paciente. Un pid ambiguo NO se asigna a nadie (se marca identidadAmbigua). Las sesiones antiguas quedan intactas.
  const sessions = useMemo(
    () => reescribirSesiones(rawSessions as unknown as Array<{ patientId?: unknown }>, patients) as unknown as SessionRecord[],
    [rawSessions, patients],
  );

  function showToast(msg: string, type: "success" | "error" = "success") {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 2500);
  }

  const navigate = useCallback((s: Screen) => {
    if (s !== "new-session") { setPendingPatient(null); setPendingGame(""); }
    setScreen(s);
    
    // Actualizar URL
    const screenToPath: Record<Screen, string> = {
      "dashboard": "/",
      "patients": "/pacientes",
      "new-session": "/nueva-sesion",
      "minigames": "/minijuegos",
      "history": "/historial",
      "devices": "/dispositivos",
      "settings": "/configuracion",
      "patient-profile": "/pacientes",
      "session-detail": "/historial",
      "game-spec": "/minijuegos",
      "connect-device": "/conectar",
      "results": "/resultados",
    };
    navigateRouter(screenToPath[s] || "/");
  }, [navigateRouter]);

  // ── PATIENT CRUD ──────────────────────────────────────────────────────────

  async function handleAddPatient(data: Omit<Patient, "id" | "sessions" | "lastSession" | "progress" | "status">) {
    try {
      await addPatient({ ...data, status: "activo", sessions: 0, lastSession: "Sin sesiones", progress: 0 });
      showToast("Paciente añadido correctamente");
    } catch { showToast("Error al añadir el paciente", "error"); }
  }

  async function handleEditPatient(id: string, data: Omit<Patient, "id" | "sessions" | "lastSession" | "progress" | "status">) {
    try {
      await updatePatient(id, data);
      showToast("Paciente actualizado");
    } catch { showToast("Error al actualizar el paciente", "error"); }
  }

  // Archivado lógico (sustituye al borrado en cascada): conserva el paciente y todas sus sesiones.
  async function handleArchivePatient(id: string): Promise<boolean> {
    const ok = await guardaArchivado.intentar(id, async () => {
      try {
        await archivePatient(id);
        showToast("Paciente archivado: su historial se conserva");
        return true;
      } catch (e) {
        showToast(e instanceof Error && e.message ? e.message : "Error al archivar el paciente", "error");
        return false;
      }
    });
    return ok ?? false; // undefined = petición duplicada ignorada (ya hay una en curso para este paciente)
  }

  // Fase 5: activo -> inactivo atómico (cancela pendientes propias; bloquea si hay sesión en curso).
  async function handleDeactivatePatient(id: string) {
    await guardaArchivado.intentar(`desactivar-${id}`, async () => {
      try {
        const r = await deactivatePatient(id);
        const n = r.sesionesCanceladas.length;
        showToast(r.yaInactivo ? "El paciente ya estaba inactivo" : n > 0 ? `Paciente desactivado; ${n} sesión(es) pendiente(s) cancelada(s)` : "Paciente desactivado");
      } catch (e) {
        showToast(e instanceof Error && e.message ? e.message : "Error al desactivar el paciente", "error");
      }
    });
  }

  async function handleReactivatePatient(id: string) {
    await guardaArchivado.intentar(`reactivar-${id}`, async () => {
      try { await reactivatePatient(id); showToast("Paciente reactivado"); }
      catch { showToast("Error al reactivar el paciente", "error"); }
    });
  }

  async function handleUpdateSessionNotes(sessionId: string, notes: string) {
    try {
      await updateSession(sessionId, { notes });
      showToast("Nota guardada");
    } catch { showToast("Error al guardar la nota", "error"); }
  }

  // ── SESSION FLOW ──────────────────────────────────────────────────────────

  function handleSelectPatient(p: Patient) {
    if (pacienteArchivado(p)) { showToast("El paciente está archivado: no puede recibir sesiones nuevas", "error"); return; }
    if (p.status !== "activo") { showToast("El paciente está inactivo: reactívalo para asignarle sesiones nuevas", "error"); return; }
    setPendingPatient(p);
    setScreen("new-session");
  }

  function handleViewProfile(p: Patient) {
    setProfilePatient(p);
    setScreen("patient-profile");
  }

  function handleViewSessionDetail(session: SessionRecord) {
    setSelectedSession(session);
    setScreen("session-detail");
  }

  function handleViewGameSpec(gameId: string) {
    setSelectedGameSpec(gameId);
    setScreen("game-spec");
  }

  function handleStartFromMinigames(gameId: string) {
    setPendingGame(gameId);
    setPendingPatient(null);
    setScreen("new-session");
  }

  async function handleLaunch(config: SessionConfig) {
    setLastConfig(config);
    // Va a la pantalla de vinculación de dispositivo
    setScreen("connect-device");
  }

  // Abre los resultados de una sesión ya almacenada (solo lectura; no escribe en Firestore).
  function handleViewSessionResults(session: { id: string; patientId: string }) {
    setResultsTarget({ target: { kind: "docId", value: session.id }, expectedPatientId: session.patientId || null, expectResult: false });
    setScreen("results");
  }

  const activeCount = patients.filter(p => p.status === "activo").length;

  // ── Pantalla de carga ─────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#EEF2F7]">
        <div className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-blue-100 flex items-center justify-center mx-auto mb-4">
            <Loader2 size={28} className="text-blue-600 animate-spin" />
          </div>
          <p className="text-sm font-semibold text-slate-600">Conectando con Firebase...</p>
          <p className="text-xs text-slate-400 mt-1">Cargando datos clínicos</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen font-[Plus_Jakarta_Sans,system-ui,sans-serif] bg-[#EEF2F7]">
      <Sidebar current={screen} onNavigate={(s) => { setMenuOpen(false); navigate(s); }} activeCount={activeCount} user={user} onLogout={logout}
        open={menuOpen} onClose={cerrarMenu} />

      <main ref={contenidoPrincipal} className="flex-1 min-w-0 overflow-y-auto min-h-screen relative">
        {/* Barra superior solo en pantallas pequeñas: abre el menú */}
        <header className="lg:hidden flex items-center gap-3 px-4 h-14 bg-[#0C1B3A] text-white">
          <button ref={botonMenu} type="button" onClick={() => setMenuOpen(true)} aria-label="Abrir menú" aria-expanded={menuOpen} aria-controls="menu-principal"
            className="w-11 h-11 -ml-2 rounded-lg hover:bg-white/10 flex items-center justify-center cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400">
            <Menu size={22} />
          </button>
          <Brain className="w-5 h-5 text-blue-400" />
          <span className="font-bold text-[15px]">NeuroVR Rehab</span>
        </header>
        {/* Aviso: abajo y centrado, para no tapar los botones de acción de la cabecera; se anuncia a lectores de pantalla */}
        <div role="status" aria-live="polite" className="pointer-events-none fixed bottom-4 inset-x-0 z-50 flex justify-center px-4">
          {toast && (
            <div className={cx("max-w-full px-4 py-2.5 rounded-xl text-sm font-semibold shadow-lg flex items-center gap-2", toast.type === "success" ? "bg-emerald-600 text-white" : "bg-rose-600 text-white")}>
              {toast.type === "success" ? <CheckCircle size={15} className="flex-shrink-0" /> : <X size={15} className="flex-shrink-0" />} <span>{toast.msg}</span>
            </div>
          )}
        </div>

        {screen === "dashboard" && (
          <DashboardScreen patients={activePatients} sessions={sessions}
            onNewSession={() => navigate("new-session")} onViewHistory={() => navigate("history")}
            onPatients={() => navigate("patients")} onSelectPatient={handleSelectPatient} />
        )}
        {screen === "patients" && (
          <PatientsScreen patients={activePatients} archivedPatients={archivedPatients} onSelectPatient={handleSelectPatient}
            onAdd={handleAddPatient} onEdit={handleEditPatient} onArchive={handleArchivePatient}
            onDeactivate={handleDeactivatePatient} onReactivate={handleReactivatePatient}
            onViewProfile={handleViewProfile} 
            initialEditTarget={editFromProfile ? profilePatient : null}
            onEditComplete={() => { setEditFromProfile(false); setProfilePatient(null); }} />
        )}
        {screen === "new-session" && (
          <NewSessionScreen key={`${pendingPatient?.id ?? "fresh"}-${pendingGame}`}
            patients={sessionablePatients} sessions={sessions} initialPatient={pendingPatient}
            initialGame={pendingGame} onLaunch={handleLaunch} />
        )}
        {screen === "minigames" && <MinigamesScreen onStartSession={handleStartFromMinigames} onViewSpec={handleViewGameSpec} />}
        {screen === "connect-device" && (
          <ConnectDevicePage
            config={lastConfig}
            patients={patients}
            onBack={() => setScreen("new-session")}
            onGoDevices={() => navigate("devices")}
            onSessionSent={(sessionId) => {
              // Godot guarda la sesión en el campo `sessionId` (no como id de documento).
              setResultsTarget({ target: { kind: "sessionId", value: sessionId }, expectedPatientId: lastConfig.patientId || null, expectResult: true });
              showToast("Resultados de las gafas recibidos ✓");
              setTimeout(() => setScreen("results"), 1500);
            }}
          />
        )}
        {screen === "results" && (
          <ResultsPage
            target={resultsTarget?.target ?? null}
            patients={patients}
            expectedPatientId={resultsTarget?.expectedPatientId ?? null}
            expectResult={resultsTarget?.expectResult ?? false}
            onNewSession={() => navigate("new-session")}
            onViewHistory={() => navigate("history")}
          />
        )}
        {screen === "history" && <HistoryScreen patients={patients} sessions={sessions} sessionsLoading={sessionsLoading} sessionsError={sessionsError} onViewResults={handleViewSessionResults} />}
        {screen === "patient-profile" && profilePatient && (
          <PatientProfilePage
            patient={patients.find(p => p.id === profilePatient.id) ?? profilePatient}
            sessions={sessions}
            onBack={() => navigate("patients")}
            onStartSession={(p) => { handleSelectPatient(p); }}
            onEdit={() => { setEditFromProfile(true); navigate("patients"); }}
            onArchive={async () => {
              if (await handleArchivePatient(profilePatient.id)) navigate("patients");
            }}
            onUpdateSessionNotes={handleUpdateSessionNotes}
            onViewSessionDetail={handleViewSessionDetail}
          />
        )}
        {screen === "session-detail" && selectedSession && (
          <SessionDetailPage
            session={selectedSession}
            onBack={() => {
              setSelectedSession(null);
              navigate("patient-profile");
            }}
            onSaveNotes={handleUpdateSessionNotes}
          />
        )}
        {screen === "game-spec" && selectedGameSpec && (
          <GameSpecPage
            gameId={selectedGameSpec}
            onBack={() => {
              setSelectedGameSpec(null);
              navigate("minigames");
            }}
          />
        )}
        {screen === "devices" && <DevicesPage key={user.uid} />}
        {screen === "settings" && <SettingsScreen user={user} />}
      </main>
    </div>
  );
}
