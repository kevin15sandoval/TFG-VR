# Contrato compartido Web ↔ Quest (clínica ↔ Godot) — PR6

Estado: **documento para contraste entre equipos** (Claude: plataforma web; Codex: Godot/OpenXR). Fuente de verdad ejecutable:
`Plataforma_Clinica/firestore.rules.next` (candidata, **no desplegada**). Si este texto y las reglas discrepan, mandan las reglas y se corrige este texto.
Leyenda: **[I]** implementado · **[P]** probado en emulador · **[PEND]** pendiente · **[NO APLICADO]** propuesta.
Rama de referencia: `feat/022-indice-pid-publicacion-activa`. Base común con Codex: `a612d97`.

## 1. Lo que NO cambia para la Quest (Fase 5)

| Elemento | Valor | Estado |
|---|---|---|
| Buzón | `dispositivos/{deviceUid}/sesion_activa/current` = `{ sessionId, publicadaEn, venceEn }` (solo esas 3 claves) | sin cambios |
| Registro | `dispositivos/{deviceUid}/sesiones_registro/{sessionId}` (fuente de verdad del estado) | sin cambios |
| Resultado | `sesiones/{sessionId}` (create-only, `id == sessionId`) | sin cambios |
| Estados del registro | `pending, running, cancel_requested, completed, interrupted, cancelled, vencida` | sin cambios |
| Identidad hacia la Quest | `patientId` = **pid opaco** (22 caracteres base64url) y `patientAlias` = `P-NNN`. **Nunca** el id interno de Firestore ni el nombre | sin cambios |
| Transición de la Quest | `pending → running` con `iniciadaEn == request.time` y `request.time < venceEn` | sin cambios |
| Cierre de la Quest | `running / cancel_requested → completed / interrupted`, con resultado atómico (`existsAfter`) | sin cambios |

La Quest **no lee** `pacientes` ni `pacientesPorPid`. El índice es invisible para ella.

## 2. Lo que SÍ cambia (lado web) y su efecto observable

1. **Publicación solo para pacientes `activo`** [I][P]. La regla de creación del registro exige: el `patientId` existe en `pacientesPorPid`, apunta a un paciente real cuyo `pid` y `alias` coinciden con `patientId` / `patientAlias`, y cuyo `status == 'activo'`. Un paciente `inactivo`, `archivado`, sin estado o sin entrada en el índice → la web recibe `permission-denied` al publicar.
   - **Efecto para Codex:** ninguno en el flujo de la gafa. Sí en sus **pruebas de emulador que publiquen desde cero**: deben sembrar un paciente `activo` con `pid`/`alias` y su `pacientesPorPid/{pid}` (o asignar identidad con `asegurarIdentidadPaciente`). Ejemplo mínimo de siembra (Admin SDK, sin reglas):
     ```
     pacientes/{id}            = { name, status: 'activo', pid, alias: 'P-001', aliasNum: 1, ... }
     pacientesPorPid/{pid}     = { pacienteId: '{id}', creadoEn: <timestamp> }
     ```
2. **Cancelaciones web más frecuentes** [I][P]. Al **archivar** o **desactivar** un paciente la web cancela en la misma transacción todas sus sesiones `pending` en las Quest del clínico: `status: 'cancelled'`, `motivo: 'cancelada_por_web'`, `cierrePor`, `finalizadaEn`. Si hay `running` / `cancel_requested`, la web **no** archiva ni desactiva (`sesion_en_curso`) y nunca descarta resultados.
   - **Efecto para Codex:** el polling del buzón puede encontrar un registro `cancelled` aunque la sesión no hubiera vencido. Debe tratarlo como «sesión no disponible» y volver al Hub sin reutilizarla (ya previsto en su plan).
3. **Cambio de estado del paciente** [I][P]: solo `activo ⇄ inactivo` tocando `status` (+`updatedAt`); la edición genérica ya no cambia el estado.

4. **Publicación desde la interfaz clínica [I][P en emulador con Quest simulada]** (rama `feat/024-web-publicacion-dispositivo`): `publicarSesionClinica` (`app/services/sessionPublish.ts`) valida paciente ACTIVO, asigna identidad si falta, exige una Quest propia y VINCULADA, valida juego (los 4) y duración (minutos → segundos enteros 1..7200) y publica con `publicarSesionEnDispositivo`. Payload exacto: `patientId` (pid), `patientAlias`, `gameId`, `duration`, `difficulty`, `therapySide`, `sessionType`. **No se envía `heightMode`** (no está en el contrato; el camino antiguo tampoco) y el control «Altura» está **OCULTO** en la interfaz de publicación (`ALTURA_EN_CONTRATO = false` en `app/domain/constants.ts`; lógica y datos conservados). Solo volverá a mostrarse cuando exista un campo acordado en el contrato, Codex lo reciba y aplique en Godot y se hayan probado valores y límites. **No cambia ninguna ruta, campo ni estado** respecto a lo ya acordado. `publishActiveSession` (ruta raíz con `patientName`) queda retirada. Tras un resultado desconocido se reconcilia SOLO con el `sessionId` del intento (comparando paciente, juego, duración, dificultad, lado y tipo); si no se puede demostrar que es la propia, se propaga el resultado desconocido y no se adopta nada. Antes de asignar identidad se comprueba que no haya una sesión viva en esa Quest.

## 3. Índice `pacientesPorPid/{pid}` (web)

`{ pacienteId: string, creadoEn: timestamp }`. El `pid` es el id del documento (unicidad). Inmutable. Se crea en el mismo commit que la asignación de identidad. Lectura: solo clínicos; `list` denegado. **Global**: aislamiento por clínica (D1) pendiente → solo datos sintéticos. Pacientes con `pid` anterior al índice: bloqueados al publicar hasta el backfill con Admin SDK. El script `scripts/backfill-pacientes-por-pid.mjs` está **[I][P] en emulador** (dry-run por defecto, solo emulador local, sin sobrescribir); **[PEND] no se ha ejecutado contra ningún Firebase** ni sobre datos reales.

## 4. Propuesta D-3 — impedir inicios indebidos sin confundir el 403 con «vínculo perdido» [NO APLICADO]

**Problema.** Una `pending` puede sobrevivir a la desactivación/archivado del paciente (dispositivo de otro clínico, dispositivo vinculado entre el listado y el commit). Hoy la Quest podría iniciarla.

**Opción A — no hacer nada en servidor** (estado actual). Se confía en la cancelación del cliente. Hueco residual documentado.

**Opción B — la regla de inicio exige paciente activo.** `pending → running` pasa a exigir además `pidPublicable(patientId, patientAlias)` (la misma comprobación que la publicación). Coste: +2 documentos leídos en el inicio (de 2 a 4; muy lejos del límite).
- *Riesgo:* el rechazo llega como **403**. El plan de Codex interpreta 403 como pérdida de vínculo/permiso.
- *Desambiguación propuesta (sin cambiar campos ni rutas):* tras un 403 en la transición de inicio, la Quest hace `GET dispositivos/{su uid}` (permitido a la propia gafa):
  - `estado == 'vinculado'` → el vínculo sigue intacto: es «sesión no iniciable». Releer el registro, descartarla en local y volver al Hub **sin desvincular**.
  - `estado == 'revocado'` o 403/404 en ese GET → vínculo perdido (flujo actual).

**Opción C — marcar la pending como no iniciable desde la web** (otra escritura). Descartada: reintroduce el problema de alcance (dispositivos ajenos) y exige permisos de escritura nuevos sobre registros.

**Recomendación:** B con la desambiguación, pero **solo con acuerdo explícito de Codex** y pruebas en su emulador. Hasta entonces: A.

## 5. Pendientes que afectan al contrato

- [PEND] Decisión de Codex sobre la Opción B (§4).
- [PEND] Despliegue de `firestore.rules.next`: **no desplegada**. Las reglas activas no son la prueba de compatibilidad de PR6.
- [PEND] D1 (aislamiento por clínica): cambiará la ruta del índice a `clinicas/{id}/pacientesPorPid/{pid}` y las reglas de lectura. No afecta a la Quest.
- [PEND] Ejecución del backfill: el script está implementado y probado con datos sintéticos en emulador; **sin ejecutar** en ningún proyecto Firebase (requiere nueva autorización del autor).
- [PEND] Pruebas en Quest 3 física: nada de este contrato está probado en dispositivo.

- [PEND] Interfaz web (botones Desactivar/Reactivar, filtro de pacientes sesionables, formulario sin estado): **sin pruebas automáticas y sin comprobar en navegador**; lo marcado [P] arriba se refiere a servicio y reglas en emulador.
- [I][P en emulador] Hallazgo de QA cerrado: la regla de publicación exige `activo` también DESPUÉS del batch (`getAfter`), aprobado por el autor. Publicar+desactivar y publicar+archivar en un mismo batch se deniegan. **Residuo que las reglas no pueden cerrar:** publicar y desactivar en commits distintos y en ese orden (lo cubre la cancelación del cliente y, si se aprueba, la Opción B de D-3). No afecta a la Quest; sin probar en Firebase real.

## 6. Cómo contrastar este contrato

Cada equipo marca en su lado qué punto de las secciones 1–2 cumple y con qué prueba. Cualquier cambio de campo, ruta, estado o permiso que afecte a la gafa se propone aquí **antes** de implementarse.

## 7. Registro de cambios en `firestore.rules.next`
- `8ccb192` (docs): **solo comentarios** (explica el conteo de accesos de `pidPublicable`); **ninguna sentencia de regla cambió**. Es el único cambio del fichero desde `373ff04`; en ese rango se afirmó por error que no había cambiado.
- La Opción B de D-3 NO está en este fichero: solo existe como variante en memoria en `tests/emulator/d3-opcion-b.test.mjs`.
