// Utilidades de interfaz PURAS (sin React ni dependencias) para la tarjeta de paciente. Se extraen de App.tsx para
// poder probarlas con node --test (el repo no tiene harness de componentes).

/** Evento mínimo necesario: así se prueba sin DOM. */
export interface EventoDetenible { stopPropagation: () => void }

/**
 * INC-01: los botones Editar/Archivar de la tarjeta están dentro de un div clicable (abre el perfil). Sin esto el clic
 * se propaga al padre, la pantalla cambia y el diálogo (estado de PatientsScreen) se desmonta.
 * Detiene la propagación ANTES de ejecutar la acción.
 */
export function sinPropagar(accion: () => void): (e: EventoDetenible) => void {
  return (e) => { e.stopPropagation(); accion(); };
}

/**
 * INC-02 (UI): guarda de "en curso" por clave. Una segunda llamada con la misma clave mientras la primera no ha
 * terminado se ignora (devuelve undefined). La clave se libera siempre (también si la acción falla).
 */
export function crearGuardaEnCurso() {
  const claves = new Set<string>();
  return {
    enCurso: (clave: string): boolean => claves.has(clave),
    async intentar<T>(clave: string, accion: () => Promise<T>): Promise<T | undefined> {
      if (claves.has(clave)) return undefined;
      claves.add(clave);
      try { return await accion(); } finally { claves.delete(clave); }
    },
  };
}
