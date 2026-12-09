# Plan de integración clínica Quest ↔ plataforma, empezando por Gemas

Estado: **plan; nada de esto está implementado en Godot ni probado en Quest.** Base: diagnóstico de solo lectura de `agent/codex/pr6-godot` (HEAD `6d41785` + trabajo sin commitear de Codex), la demo `feat/025-demo-quest-gemas` (`c769df2`) y el contrato `CONTRATO_WEB_QUEST.md`. Codex no está disponible temporalmente: no se ha tocado su worktree ni su rama.

## 1. Estado real (diagnóstico)
| Pieza | Estado | Dónde |
|---|---|---|
| Identidad anónima del dispositivo (DeviceAuth) | Implementada, con pruebas de regresión en escritorio | Codex `scripts/device_auth.gd` |
| Vinculación en el Hub (servicio + panel) | Implementada, pruebas en escritorio/emulador | Codex `vinculacion_service.gd`, `vinculacion_panel.gd` |
| Lectura autenticada de la sesión propia (puntero + registro, clasificación de rechazos 401/403/404/red) | Implementada | Codex `lector_sesiones.gd` |
| Adaptador de resultados con lista blanca (Gemas y Luggage) | Implementado y validado | Codex `adaptador_resultados.gd` |
| Contexto de sesión en autoload | Prueba nueva sin commitear | Codex `tests/regresion/test_pr6_contexto_autoload.gd` |
| **Inicio `pending → running`** (commit con `REQUEST_TIME`) | **NO existe** (no hay `iniciadaEn` ni `:commit` salvo en vinculación) | — |
| **Cierre atómico** (resultado `sesiones/{sid}` + registro `completed/interrupted`) | **NO existe** | — |
| Sustitución del sondeo global y del DELETE de la raíz en los 4 mundos | **Pendiente** (siguen en `firebase_manager.gd` y `*_vr_start.gd`) | — |
| Marcador `intentando_iniciar` | Solo análisis (`PR6_D3_MARCADOR_INICIO.md`) | Codex |
| Adaptador City y Vault | Propuesta de métricas, sin implementar | Codex docs |
| **Prueba en Quest / OpenXR real** | **Ninguna** | — |
| Demo Gemas sin Firebase (APK debug) | Generada, **sin probar en visor** | `feat/025-demo-quest-gemas` |

## 2. Estrategia de ramas (conflictos medidos)
La demo (`feat/025`, base `feat/018`) y la rama de Codex parten de `main` y **solo chocan en `hub_manager.gd` y `scripts/firebase_manager.gd`** (simulación de unión, 2 conflictos). Propuesta: la rama de integración parte de **Codex `pr6-godot`** (identidad/lector/adaptador) y se le incorpora de la demo únicamente `modo_local.gd`, `debug_game_selector.gd`, `debug_return_to_hub.gd` y los puntos de red protegidos, resolviendo esos dos ficheros a mano. Hasta que Codex vuelva, no se unen; **la demo se prueba tal cual**.

## 3. Fases (Gemas primero)
**F0 — Prueba física de la demo** (`DEMO_QUEST3_GEMAS.md`). Criterio de salida: instala, se ve inmersiva, el selector funciona con mandos, se completa una partida y se vuelve al Hub. Si falla, se corrige **antes** de integrar nada.
**F1 — Hub clínico en Quest (sin iniciar aún).** Vinculación + lectura autenticada de la sesión propia en la APK, contra emulador/proyecto de pruebas aislado. Criterio: el Hub muestra «sesión pendiente de Gemas para P-NNN» leyendo el registro creado por la web (`session-flow`/`visual-smoke` ya lo crean).
**F2 — Inicio autorizado.** `:commit` con `status: running` + `iniciadaEn` = `REQUEST_TIME` (el PATCH plano da 403). Guardar antes el marcador local `{deviceUid, sessionId}`. Ante 403: diagnóstico de `MEDICIONES_D3.md`/`d3-opcion-b.test.mjs` (`diagnosticarFalloInicio`); **nunca desvincular por un 403**; control positivo en su prueba; hora de servidor por `readTime` de `batchGet`.
**F3 — Parámetros terapéuticos.** `duration` (segundos), `difficulty`, `therapySide`, `sessionType` → `GameManager.apply_config`. Validar contra los valores que ofrece la web (duración 1/3/5/10 min = 60/180/300/600 s; Altura **no** se envía y está oculta). Rechazar `gameId` desconocido, sin valor por defecto.
**F4 — Ejecución de Gemas** con `pid`, alias, `sessionId` y `deviceUid` fijados en el contexto compartido durante el cambio de escena; el juego respeta la duración configurada y arranca una sola vez.
**F5 — Cierre atómico.** Un `:commit` que crea `sesiones/{sid}` (lista blanca de Gemas del adaptador, `durationUnit: 's'`, `status` explícito, `deviceUid`, sin `patientName`) y actualiza el registro (`completed|interrupted`, `finalizadaEn`, `resultadoEn`, `tardio` según las reglas). Resultado pendiente local si falla la red; reconciliar con GET antes de reintentar (sin duplicados). Volver al Hub **sin borrar el puntero**.
**F6 — Métricas y visualización.** La web ya sigue el registro y el documento `sesiones/{sid}` (`ConnectDevicePage`) y abre Resultados por `sessionId`. Verificar de extremo a extremo con una Quest real: publicar desde la web → jugar → ver el resultado.
**F7 — Después:** Luggage (adaptador ya validado), luego City y Vault (propuesta de métricas de Codex pendiente).

## 4. Riesgos pendientes (conectar la plataforma clínica)
1. **Nada está probado en visor**: OpenXR, rendimiento (APK de 253 MB), interacción con mandos, almacenamiento `user://`.
2. **Reglas `firestore.rules.next` no desplegadas**: la integración solo es válida contra emulador o un proyecto de pruebas aislado; el proyecto `tfg-vr` real las rechazaría (y su sondeo global sigue en los mundos).
3. **Hub y mundos aún con sondeo global y DELETE de la raíz**: prohibido por las reglas candidatas; hay que sustituirlos antes de F5.
4. **Resultado tras reinicio con la sesión `running`**: sin contexto duradero no se pueden atribuir métricas completas; cerrar como `interrupted` motivo `reinicio` según contrato (decisión pendiente).
5. **403 ambiguo y oráculo de D-3** (Opción B no aplicada; ver `MEDICIONES_D3.md` §4).
6. **Pacientes con `pid` anterior al índice**: no publican hasta el backfill (sin ejecutar).
7. **D1 (aislamiento por clínica)** pendiente: solo datos sintéticos.
8. **Conflictos de unión** `hub_manager.gd` y `firebase_manager.gd` entre demo y Codex.
9. **Hand tracking** en el preset (aviso del exportador) sin comprobar.
10. **Codex no disponible**: nada de F1–F5 avanza hasta su vuelta o hasta que el autor autorice otro especialista a trabajar en una rama propia.

## 5. Un especialista cada vez
Propuesta de orden al reanudar: Lucía (Godot/OpenXR) F0–F1; Mateo (contrato/reglas) F2 y diagnóstico de 403; Lucía F3–F5; Elena prueba cada fase; Hugo revisa seguridad. Cada fase con commit pequeño y sin tocar el worktree de Codex.
