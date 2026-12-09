// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTES GLOBALES - Plataforma Clínica VR
// ═══════════════════════════════════════════════════════════════════════════

export const AVATAR_COLORS = [
  "bg-blue-100 text-blue-700",
  "bg-violet-100 text-violet-700",
  "bg-emerald-100 text-emerald-700",
  "bg-amber-100 text-amber-700",
  "bg-rose-100 text-rose-700",
  "bg-cyan-100 text-cyan-700",
  "bg-pink-100 text-pink-700",
  "bg-indigo-100 text-indigo-700",
];

export const SIDES = ["Izquierdo", "Derecho", "Ambos"];
export const DIFFICULTIES = ["Fácil", "Media", "Difícil"];
export const HEIGHTS = ["Baja", "Media", "Alta", "Mixta"];
export const SESSION_TYPES = [
  "Alcance",
  "Coordinación",
  "Precisión",
  "Equilibrio",
  "Movilidad de tronco",
  "Planificación motora",
  "Navegación espacial",
  "Fuerza",
];
export const DURATIONS = [1, 3, 5, 10];

/**
 * La «Altura de objetivos» (heightMode) NO forma parte del contrato web/Quest: la sesión publicada no la lleva, así que el
 * ejercicio la ignoraría. Se OCULTA en la interfaz de publicación (la lógica y los datos se conservan). Solo debe volver a
 * `true` cuando (1) exista un campo acordado en el contrato web/Quest, (2) Codex lo reciba y lo aplique realmente en Godot y
 * (3) se hayan probado sus valores y límites. Ver docs/design/CONTRATO_WEB_QUEST.md.
 */
export const ALTURA_EN_CONTRATO = false;
