# Propuesta D-3 — Impedir que la Quest inicie la sesión de un paciente que ya no está activo

Estado: **PROPUESTA PARA CODEX Y EL AUTOR. NO APLICADA.** No se modifica ninguna regla de `pending → running` ni el contrato compartido
(`CONTRATO_WEB_QUEST.md`) hasta que Codex y el autor la acuerden. Las referencias a reglas son a `Plataforma_Clinica/firestore.rules.next`
(candidata, no desplegada). Nada de esto está probado en Quest física.

## 1. Problema

Tras archivar o desactivar a un paciente, la web cancela sus `pending` **solo** en las Quest del clínico que actúa y que están vinculadas en ese
momento. Puede sobrevivir una `pending` (Quest de otro clínico, dispositivo vinculado entre el listado y el commit, cancelación fallida y reintentada
tarde). Hoy la regla de inicio no mira al paciente, así que la Quest podría iniciarla. Publicar para no activos ya está bloqueado en servidor
(índice `pacientesPorPid`); lo que falta es el **inicio**.

## 2. Opciones

| | Descripción | Seguridad | Coste | Impacto en la Quest |
|---|---|---|---|---|
| **A** | No hacer nada. Se confía en la cancelación del cliente web. | Hueco residual documentado. | Ninguno. | Ninguno. |
| **B** | La regla `pending → running` exige además `pidPublicable(patientId, patientAlias)` (índice + paciente `activo`). | Cierra el hueco **en servidor**, también para dispositivos ajenos y carreras. | +2 documentos leídos en el inicio (de 2 a 4; límite 10 por evaluación). | El rechazo llega como **403** indistinguible, a simple vista, de otros 403. **Exige que la Quest diagnostique** (§4). |
| **C** | La web marca la `pending` como no iniciable (escritura extra). | Débil: mismo problema de alcance (dispositivos ajenos). | Escrituras y permisos nuevos sobre registros. | Ninguno. **Descartada.** |

**Recomendación:** B **con** el protocolo de diagnóstico de §4, solo si Codex lo acepta e implementa y lo prueba en su emulador. Hasta entonces, A.

## 3. Por qué un 403 en el inicio ya es ambiguo HOY

La regla actual de inicio (`firestore.rules.next`, `sesiones_registro` update, rama de la Quest) exige a la vez: gafa **vinculada**, registro `pending`,
`request.time < venceEn`, solo `status`+`iniciadaEn` con `iniciadaEn == request.time`, y que `current.sessionId == sid`. Por tanto un `PATCH` de inicio puede dar 403 por:

1. Dispositivo desvinculado/revocado (`esQ()` falso).
2. Sesión ya cancelada, vencida o ya iniciada (`status != pending`).
3. Plazo vencido (`request.time >= venceEn`), aunque el registro siga `pending`.
4. Sesión sustituida (`current` apunta a otro `sessionId`).
5. **Con B:** paciente no activo (o índice/identidad inconsistente).

Un 403 por sí solo **no** significa «vínculo perdido». La Quest no debe desvincularse ni borrar su identidad por un 403 en el inicio.

## 4. Protocolo de diagnóstico propuesto (sin cambiar campos, rutas ni estados)

Se ejecuta **solo** cuando el `PATCH pending → running` devuelve un error. Todas las lecturas son permisos que la gafa ya tiene hoy.

**Paso 0 — clasificar la respuesta del PATCH**

| Respuesta | Interpretación | Acción |
|---|---|---|
| 200 | Iniciada. | Cargar el juego. |
| Sin respuesta, timeout, error de conexión | **Resultado desconocido** (el PATCH pudo aplicarse). | Ir al Paso 1; no asumir fallo. |
| 5xx / 429 / 503 | Error temporal. | Reintento acotado con espera creciente (máx. N). Tras agotarlo: Hub con «sin conexión», **sin tocar vínculo ni sesión**. |
| 401 | Token caducado. | Renovar **una vez** y repetir. Si persiste: problema de autenticación, no de vínculo; tratar como error temporal. |
| 404 | Registro inexistente. | Ausencia: descartar el id, volver al Hub. |
| 409 (aborted) | Contención. | Reintento acotado y releer (Paso 1). |
| **403** | **Ambiguo.** | **Paso 1.** |

**Paso 1 — `GET dispositivos/{miUid}`** (permitido a la propia gafa siempre, `get` con `request.auth.uid == deviceUid`)

| Resultado | Conclusión |
|---|---|
| Error de red / 5xx | Inconcluyente: reintentar el diagnóstico. **No concluir nada.** |
| 200 y `estado != 'vinculado'` (`revocado`, `sin_vincular`) | **DISPOSITIVO DESVINCULADO.** Flujo actual de pérdida de vínculo. |
| 403/404 en este GET | Anomalía de autenticación (el doc propio debería ser legible): renovar token una vez; si persiste, tratar como error temporal y **no** desvincular. |
| 200 y `estado == 'vinculado'` | **El vínculo está intacto.** Continuar. Un 403 con vínculo intacto **nunca** se trata como desvinculación. |

**Paso 2 — `GET dispositivos/{miUid}/sesion_activa/current`**

- `sessionId != sid` → **SESIÓN SUSTITUIDA** (hay otra más reciente). Descartar `sid`; leer la nueva.
- 404/inexistente → sin sesión; Hub.
- Igual a `sid` → Paso 3.

**Paso 3 — `GET .../sesiones_registro/{sid}`** y la hora del **servidor** (cabecera `Date` de la respuesta; no el reloj local de la gafa)

| `status` leído | Conclusión |
|---|---|
| `cancelled` | **SESIÓN CANCELADA** (`motivo`, p. ej. `cancelada_por_web`). Descartar y volver al Hub. |
| `vencida` | **SESIÓN VENCIDA**. Descartar. |
| `running` / `cancel_requested` | Ya iniciada: si `iniciadaEn` es nuestra (el PATCH previo se aplicó), **continuar el juego**; si no, otra instancia la tomó: Hub. |
| `completed` / `interrupted` | Ya terminada. Hub. |
| `pending` y hora del servidor `>= venceEn` | **SESIÓN VENCIDA** (aún no marcada). Descartar. |
| `pending`, vigente, `current == sid`, vínculo intacto, y aun así 403 | **NO INICIABLE por política del servidor** → con B esto significa *paciente no activo (inactivo/archivado) o identidad inconsistente*. Es una conclusión **por eliminación** (la gafa no puede leer `pacientes` ni el índice). |

**Acción en «no iniciable por política»:** mostrar un mensaje neutro («Esta sesión ya no está disponible. Consulta con tu terapeuta»), **no reintentar ese `sid`**,
no desvincular, no borrar la identidad del dispositivo, y volver al Hub. **No se muestra ni se deduce el estado clínico** del paciente en la gafa (privacidad):
la gafa solo sabe «no iniciable».

**Tabla resumen de lo que debe distinguir la Quest**

| Situación | Cómo se detecta | ¿Desvincular? | ¿Reintentar? |
|---|---|---|---|
| Dispositivo desvinculado | `GET dispositivos/{uid}` con `estado != vinculado` | **Sí** (flujo actual) | No |
| Sesión cancelada | registro `cancelled` | No | No |
| Sesión vencida | registro `vencida`, o `pending` con `servidor >= venceEn` | No | No |
| Sesión sustituida | `current.sessionId != sid` | No | Leer la nueva |
| Paciente inactivo/archivado (con B) | todo lo anterior descartado y 403 persiste | **No** | **No** |
| Error temporal de red | sin respuesta, 5xx, 429, GET de diagnóstico fallido | No | Sí, acotado |
| Token caducado | 401 | No | Renovar una vez |

## 5. Qué pondría la web si se aprueba B (NO aplicado)

1. Regla: en la rama `esQ() && pending → running`, añadir `&& pidPublicable(resource.data.patientId, resource.data.patientAlias)`.
2. Pruebas de reglas: inicio con paciente activo OK; inactivo/archivado/sin índice/alias distinto → denegado; sesión **ya `running`** de un paciente luego desactivado **sigue cerrándose** (el cierre no cambia); presupuesto medido (esperado 4 documentos).
3. Pruebas de emulador con una Quest real (token anónimo REAL) por REST, ejecutando exactamente el protocolo de §4 contra los 5 escenarios.
4. Actualizar `CONTRATO_WEB_QUEST.md` §2 y §4 **solo** tras la confirmación de Codex.

## 6. Qué se pide a Codex

1. Confirmar que **no** interpreta todo `permission-denied` como pérdida de vínculo (ya sucede hoy con vencida/cancelada/sustituida) y que implementará el árbol de §4.
2. Confirmar qué lecturas de diagnóstico ya hace y cuáles añadiría (máx. 3 GET por diagnóstico).
3. Confirmar que usa la hora del servidor (cabecera `Date`) y no el reloj local para decidir «vencida».
4. Proponer cambios al protocolo antes de que la web toque reglas. Cualquier desacuerdo se resuelve en `CONTRATO_WEB_QUEST.md`.

## 7. Limitaciones y riesgos

- La conclusión «paciente no activo» es **por eliminación**; si en el futuro una regla nueva añade otra causa de 403, la Quest la leerá igual como «no iniciable» (comportamiento seguro: no desvincula).
- La hora del servidor por cabecera `Date` es aproximada (segundos); el margen de «vencida» ya tiene holgura de minutos.
- Un paciente reactivado no «resucita» sesiones canceladas: hay que publicar una sesión nueva.
- No cubre a una sesión ya `running` cuyo paciente se desactiva después: esa se cierra con normalidad y conserva su resultado (decisión D-1).
- Todo es **solo emulador**; sin Firebase real ni Quest 3 física.
