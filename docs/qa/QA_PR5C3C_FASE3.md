# QA PR5c-3c (archivado lógico) - Fase 3

Autora: Elena (QA). Fecha: 2026-10-28. Rama `feat/020-web-flujo-clinico-pr5c3c`, HEAD `3b52197` (5 commits sobre `0a407a7`).
Entorno: Node v24.11.0, JDK 25.0.1 (solo en sesión), emuladores Firestore+Auth locales, proyecto `demo-tfg-vr`, datos sintéticos. Nada contra producción. Sin Quest.

## 1. Suites automáticas (todas ejecutadas)

| Suite | Comando | Esperado | Obtenido | Duración |
|---|---|---|---|---|
| Unitarios W1/W2 | `npm test` | 42 | 42 pasan / 0 fallan / 0 omitidos | 0,2 s (0,7 s reloj) |
| Reglas (rules.next + actuales) | `npm run test:rules` | 313 | 313 / 0 / 0 | 45,9 s (54 s reloj) |
| Emulador (servicios + SDK real) | `npm run test:emulator` | 309 | 309 / 0 / 0 | 94,6 s (102 s reloj) |
| Build | `npm run build -- --outDir <scratch>/dist --emptyOutDir` | OK | OK ("built in 7,51 s"); solo aviso de chunk > 500 kB (preexistente) | 8,9 s |

`git status` tras el build: sin artefactos (salida a scratchpad; `dist/` del repo está en `.gitignore` y no se tocó).

## 2. Typecheck (`node_modules/.bin/tsc --noEmit -p .`)

- HEAD: exit 2, 199 líneas de salida (185 `error TS`).
- Base `0a407a7` (git worktree temporal, `node_modules` enlazado con junction): exit 2, 199 líneas.
- Comparadas sin números de línea (`sed 's/([0-9]+,[0-9]+)//' | sort` + `diff`): IDENTICAS. Regresiones nuevas: 0. Todos los errores son preexistentes (App.old.tsx, ResultsPage.backup.tsx, PatientsScreen.tsx de `components/screens`, etc.). El typecheck no es una puerta de calidad útil mientras existan.
- Worktree eliminado (`git worktree remove --force` + `prune`; junction retirado antes con `rmdir`, `node_modules` real intacto).

## 3. Interfaz (Chrome headless por CDP contra Vite `--mode emulator` + emuladores sembrados con `seed:emulator` y 3 sesiones sintéticas adicionales)

Sin herramienta de navegador integrada; se automatizó Chrome instalado con un script temporal en scratchpad (no está en el repo). Evidencia: capturas `ui/profile-archived.png` y `ui/history.png` en el scratchpad. Consola del navegador: solo el aviso "MODO EMULADOR"; sin errores de arranque (único aviso adicional: ver INC-02).

| Flujo | Estado | Evidencia |
|---|---|---|
| Arranque de la app, login clínico sintético | PROBADO | login -> Dashboard OK |
| Confirmación al archivar (aviso "se conservan / no se puede deshacer") | PROBADO | diálogo desde el perfil; Cancelar no archiva |
| Archivar con confirmación (escritura real) | PROBADO | Firestore: `status=archivado`, `archivadoPor=fisio-sintetico`, `archivadoEn` de servidor, sin otros campos; toast "Paciente archivado: su historial se conserva" |
| Icono Archivar de la tarjeta en el listado | PROBADO - FALLA | ver INC-01 |
| Toggle Mostrar/Ocultar archivados | PROBADO | contador "1 archivados", tarjeta con "Ver historial", oculta de nuevo |
| Archivado fuera del listado activo | PROBADO | quedan 2 botones Archivar |
| Ocultar archivados en Nueva sesión | PROBADO | PS1 no aparece, PS2 sí |
| Perfil archivado solo lectura | PROBADO | badge Archivado, sin Editar/Archivar/Nueva Sesión/Iniciar Primera Sesión |
| Historial del perfil de archivado | PROBADO | "Historial de Sesiones (2)", gráfica y KPI visibles |
| Historial global con sesiones del archivado | PROBADO (aparece PS1) | |
| Resultados (ResultsPage) / detalle de sesión de archivado | VERIFICADO SOLO POR LECTURA DE CÓDIGO | `ResultsPage` recibe `patients` completo (no filtrado) |
| Dashboard solo con activos | VERIFICADO SOLO POR LECTURA DE CÓDIGO | `patients={activePatients}` |
| `handleSelectPatient` bloquea archivados (toast) | VERIFICADO SOLO POR LECTURA DE CÓDIGO | App.tsx |
| Quest / sesión en curso real | NO PROBADO (requiere Quest 3) | |

Nota: `PatientProfileScreen` (App.tsx ~2208) es código muerto (la app usa `pages/PatientProfilePage`); no se evaluó.

## 4. Revisión de regresión

- `git diff 0a407a7..HEAD -- Plataforma_Clinica/firestore.rules`: vacío (0 líneas). La regla desplegada no cambió. Los cambios de reglas están solo en `firestore.rules.next` (no desplegada).
- Cambios fuera de `Plataforma_Clinica/`: ninguno (Godot, escenas, models intactos). 16 ficheros, todos bajo `Plataforma_Clinica/`.
- `deletePatient`/`deleteSession`: ya no existen en `db.ts`. Referencias residuales solo en código muerto no importado: `App.old.tsx` (alias `archivePatient as deletePatient`, línea 22) y `pages/ResultsPage.backup.tsx` (línea 22 importa `deletePatient` inexistente; ya fallaba con "Cannot find module './db'" en la línea base). Ninguna en código vivo.
- Secretos/datos reales: solo `apiKey: 'demo-api-key'`, `PruebaSintetica-123`, correos `@example.test`, nombres `PACIENTE-SINTETICO-n`. Sin claves reales.

## 5. Casos límite (script temporal en scratchpad, no en el repo; emulador + rules.next)

| Caso | Resultado |
|---|---|
| E1a doble archivado concurrente, mismo clínico | FALLA: 1.ª llamada `yaArchivado:false`, 2.ª rechazada `permiso_denegado` (INC-02) |
| E1b dos clínicos archivan a la vez | FALLA: igual; estado final correcto (`archivado`, autor del primero) |
| E2 pid duplicado (activo + archivado con el mismo pid) | OK: la sesión queda `identidadAmbigua`, no se asigna; sesiones legado por id resuelven; pid_e_id coincidentes siguen ambiguos; `identificadorParaQuest(archivado)` lanza `paciente_archivado` |
| E3 archivado con sesión pendiente/en curso | Resultado tardío por pid se asocia al archivado (OK); `exigirPacienteActivo` bloquea re-publicar (OK); desarchivar/editar/cambiar `archivadoPor` por SDK crudo denegado (OK). FALLA parcial: INC-03 (la `sesion_activa` pendiente no se cancela) |
| E4 archivar paciente `inactivo` | Rechazado `estado_no_archivable` (diseño; ver D-1) |

## 6. Incidencias

**INC-01 (Media, preexistente en estructura, ahora afecta al nuevo flujo) - El icono Archivar de la tarjeta navega al perfil y el diálogo de la lista se pierde.**
Entorno: web local contra emuladores. Pasos: Pacientes -> clic en el icono Archivar (cubo/archivo) de una tarjeta. Esperado: diálogo "¿Archivar paciente?" en la lista. Obtenido: el clic se propaga al `div` padre `onClick={() => onViewProfile(p)}` (App.tsx ~948, los botones no hacen `stopPropagation`), la pantalla cambia al perfil y `PatientsScreen` (dueño del diálogo) se desmonta. El archivado sigue siendo posible desde el botón del perfil, que sí funciona. Lo mismo afecta al icono Editar (misma estructura; la base `0a407a7` ya la tenía con Eliminar). Evidencia: ejecución CDP ("Perfil del Paciente" tras el clic). Recomendación (Mateo): `e.stopPropagation()` en los dos botones (o sacar los botones del `div` clicable) y añadir test de interfaz.

**INC-02 (Baja-Media) - Archivados concurrentes devuelven `permiso_denegado` aunque el paciente quedó archivado.**
Pasos: dos `archivarPaciente` simultáneos sobre el mismo paciente (o doble clic programático en el diálogo de confirmación, o dos clínicos). Esperado: segunda llamada `yaArchivado:true` (idempotente, como en la prueba secuencial). Obtenido: error tipado `permiso_denegado` ("El servidor rechazó el archivado: sin permiso."), el SDK no reintenta porque las reglas ven ya `archivado`; en la UI aparece un toast de error engañoso tras el de éxito (observado con doble clic en el mismo tick; con un clic humano normal no apareció). Los datos quedan correctos. Evidencia: E1a/E1b y log de consola `permission-denied` en el `Commit`. Recomendación (Mateo): ante `permission-denied` en `archivarPaciente`, releer el documento y devolver `yaArchivado:true` si ya está archivado; y/o guarda de "en curso" en `handleArchivePatient`/diálogo. Añadir test concurrente (los actuales son secuenciales).

**INC-03 (Baja-Media, decisión del autor) - Archivar no cancela una `sesion_activa` pendiente.**
Pasos: publicar sesión para un paciente, archivarlo. Obtenido: `dispositivos/{uid}/sesion_activa/current` sigue vigente hasta `venceEn`; la gafa puede iniciar y completar una sesión de un paciente archivado (el resultado se guarda y aparece en su historial). Es coherente con el "límite conocido" documentado en `firestore.rules.next` (las reglas no buscan por pid) pero la web podría borrar la sesión activa al archivar. Decisión del autor: permitir terminar la sesión en curso o cancelarla al archivar.

## 7. Decisiones del autor / observaciones

- D-1: un paciente `inactivo` no se puede archivar (el botón se deshabilita; hay que reactivarlo editando primero). Decidir si es intencionado.
- D-2: el archivado es irreversible desde la plataforma (por diseño y por reglas); confirmar que se admite para el TFG (texto del diálogo ya lo avisa).
- D-3: `firestore.rules.next` NO está desplegada; con las reglas actuales `status:'archivado'` no es válido (aviso ya en `db.ts`). Hay que desplegar antes de usar el archivado en producción; no probado fuera del emulador.
- Limitación de mi UI: automatización por texto de DOM; no se evaluó aspecto visual más allá de las dos capturas.

## 8. Estado final

`git status` final: solo `?? .qa-pr4b-final/` y este informe (`docs/qa/QA_PR5C3C_FASE3.md`, creado, sin tracking). Emuladores, Vite y Chrome cerrados (puertos 5199/8080/9099/4400 libres); worktree temporal eliminado (`git worktree list` solo muestra los 3 preexistentes). Archivos temporales solo en el scratchpad de la sesión. Ningún commit/push/deploy.

---

## Fase 3b (HEAD f377ed6) - ambigüedad de identidad, regresión INC-01/INC-02

Entorno: JDK 25 solo en sesión, `npm run` / `node_modules/.bin`, proyecto `demo-tfg-vr`, solo datos sintéticos. Rama `feat/020-web-flujo-clinico-pr5c3c`, HEAD `f377ed6` (commits revisados: `cbce46a` ambigüedad, `f377ed6` README).

### 1. Suites y build

| Prueba | Esperado | Obtenido | Estado |
|---|---|---|---|
| `npm test` | 42 | 42 pass / 0 fail | ejecutada-OK |
| `npm run test:rules` | 313 | 313 pass / 0 fail | ejecutada-OK |
| `npm run test:emulator` | 340 | 340 pass / 0 fail | ejecutada-OK |
| `vite build --outDir <scratchpad>` | compila | built in 8.9 s (aviso de chunk > 500 kB, preexistente) | ejecutada-OK |
| Typecheck `tsc --noEmit -p .` | 199 líneas | HEAD 199 líneas (185 `error TS`), exit 2; base 0a407a7 (worktree temporal) 199 líneas; comparados sin números de línea: IDÉNTICOS | ejecutada-OK (0 regresiones; los 185 errores son preexistentes) |

### 2. Interfaz (Chrome headless por CDP, Vite `--mode emulator`, emuladores con `seed:emulator` + casos sintéticos de ambigüedad)

Datos: A (`amb-A`, pid X), B (id Firestore = pid X), C y D (pid duplicado), N (normal con pid), L (legado sin pid) y 4 sesiones: `ses-x` (pid_e_id_coinciden), `ses-dup` (pid_duplicado), `ses-norm` (N por pid), `ses-leg` (L por id). Capturas en el scratchpad (`ui/f3b/amb-*.png`).

| Verificación | Estado |
|---|---|
| Perfil de A, B, C y D no muestran ninguna sesión ambigua (0 sesiones) | PROBADO |
| Perfil de N muestra solo 333; perfil de L solo 444 | PROBADO |
| Historial: aviso "Sesión con identidad ambigua (sin asignar): 2 sesiones no se asignan a ningún paciente..." visible; filas vacías para A, B, C, D; N=333, L=444 | PROBADO |
| Dashboard: etiqueta "Sesión con identidad ambigua (sin asignar)" x2 en la tabla, nota "2 sesiones tienen identidad ambigua..." y sin nombres de A/B/C/D en esa tabla | PROBADO |
| ResultsPage de N (por pid) y de L (legada) desde Historial: estado ready, sin mismatch, muestra el paciente correcto, sin etiqueta ambigua | PROBADO |
| ResultsPage de sesión ambigua (a y b): estado ready, muestra la etiqueta y ningún nombre de paciente | PROBADO con inyección del estado de React (no existe ruta de UI hasta esa pantalla: el Historial excluye las ambiguas y el Dashboard no tiene "Ver resultados") |
| Control del guard `expectedPatientId` (inyección): pid de N esperando L -> mismatch; legada de L esperando N -> mismatch; pid de N esperando N y legada de L esperando L -> ready; ambigua esperando A o B -> mismatch (seguro) | PROBADO (inyección) |
| Flujo real de envío a gafas con identidad ambigua (`expectResult`) | NO PROBADO (solo lectura de código: `sesionCoincideConEsperado` devuelve false -> pantalla de mismatch) |
| Regresión INC-01 (Editar/Archivar de la tarjeta no navegan al perfil, diálogo en la lista, Cancelar) | PROBADO |
| Regresión INC-02 (doble clic en confirmar: 1 archivado, toast de éxito, sin toast de error) | PROBADO |
| Consola | solo el aviso "MODO EMULADOR"; sin errores ni excepciones |

Nota del driver: en la primera pasada hubo falsos fallos de mi script (selector de pacientes y búsqueda del hook); se corrigieron en el driver y se repitió la ejecución completa. Un chequeo con 0 nodos clicados daba "OK" vacío; se endureció (`c>0`) y se volvió a ejecutar.

### 3. Alcance del cambio

- `git diff 0a407a7..HEAD -- Plataforma_Clinica/firestore.rules`: vacío.
- `git diff --stat 0a407a7..HEAD -- . ':!Plataforma_Clinica'`: vacío (nada fuera de Plataforma_Clinica en los commits de Mateo). Contra `main` solo difiere `.gitignore` (+5 líneas, de `b5b193c`/`50fffdc`, anteriores a 0a407a7); `git diff main..HEAD -- '*.gd'` sin cambios (los .gd son idénticos a main).
- Sin dependencias nuevas (package.json y pnpm-lock.yaml sin cambios). Búsqueda de secretos en las líneas añadidas: solo `demo-api-key` y la contraseña sintética de pruebas; sin datos reales.

### 4. Incidencias nuevas

Ninguna (0 bloqueantes, 0 funcionales). Observación no bloqueante: el Dashboard (tabla de sesiones y lista de últimos pacientes) usa `name.split(" ")[0] [1]`, que con nombres de una sola palabra muestra solo la primera; preexistente y sin relación con este cambio.

### 5. Limpieza

Emuladores, Vite y Chrome cerrados; worktree temporal y su junction retirados; `.env.emulator` creado y borrado; puertos 8080, 9099, 5199, 9333 y 4400 libres; `git status`: solo `?? .qa-pr4b-final/` y `?? docs/`.
