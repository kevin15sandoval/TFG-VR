# Reactivación de un paciente con una sesión pendiente viva (investigación y propuesta; sin cambiar reglas)

Estado: **propuesta, NO implementada.** Base: `app/domain/patientArchive.ts`, `firestore.rules.next`, `docs/design/MEDICIONES_D3.md`.

## Qué pasa hoy
1. `desactivarPaciente` cancela de forma atómica **todas** las `pending` del paciente en las Quest **propias** del clínico y bloquea si hay `running`.
2. Reactivar (`inactivo → activo`) solo cambia `status` (+`updatedAt`). No resucita lo cancelado (probado: `session-flow`/`patient-archive-sessions`, «no se resucita»).
3. Una `pending` puede **sobrevivir** a la desactivación solo si estaba en: (a) una Quest de **otro clínico** (no legible), (b) una Quest vinculada **entre** el listado y el commit, (c) un fallo parcial reintentado tarde.
4. Con las reglas actuales esa pendiente ya es iniciable aunque el paciente esté inactivo (hueco medido). Con la Opción B (no aplicada) dejaría de serlo mientras esté inactivo, pero **volvería a ser iniciable al reactivar** si sigue vigente (≤ 20 min en el cliente; tope 1 h en la regla).

## Riesgo
Una sesión publicada antes de la desactivación (quizá con parámetros ya obsoletos) podría iniciarse tras la reactivación sin que el clínico lo espere. Ventana: la vigencia de la pendiente. Solo afecta a Quest propias residuales o ajenas.

## Propuesta segura (solo cliente, sin tocar reglas)
**`reactivarPaciente` atómico**, con el mismo núcleo que archivar/desactivar (`transicionarCancelando`, plan `inactivo → activo`):
- lectura previa al servidor y listado de Quest propias (falla cerrado);
- cancela en la **misma transacción** las `pending` residuales del paciente en Quest propias (`cancelada_por_web`), y bloquea ante `running`/`cancel_requested`;
- pone `status: 'activo'` (+`updatedAt`), que la rama (c) de las reglas ya permite.
Así reactivar nunca deja viva una sesión anterior en las Quest propias. El clínico publica una sesión **nueva** si la quiere (coherente con «no se resucita»).

**Límites que NO cierra (honestos):** pendientes de Quest de otros clínicos y dispositivos vinculados entre medias. Se acotan con la vigencia (20 min cliente) y, si el autor lo aprueba más adelante, con recortar el tope de la regla; el cierre completo exige D1 (aislamiento por clínica) o backend.

## Alternativas descartadas
- Que las reglas impidan reactivar con pendientes vivas: no pueden enumerar dispositivos ajenos.
- Dejarlo como está y avisar: viable pero deja la ventana abierta en Quest propias, que sí se puede cerrar.

## Pruebas previstas (al aprobarse)
Reactivar con pending propia → cancelada y paciente activo; con running → `sesion_en_curso` y nada cambia; fallo de lectura/listado → falla cerrado; atomicidad (denegar una cancelación revierte todo); offline con caché caliente; idempotencia; carrera reactivar vs publicar.
