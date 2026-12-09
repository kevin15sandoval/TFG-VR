# Validación visual de la plataforma clínica (NeuroVR) — guía y checklist

Estado: **recorrido automático ejecutado (Chrome headless, emulador, datos sintéticos); la revisión humana manual NO está hecha.** Resultado y hallazgos en §6.
Todo es **local, con emuladores y datos sintéticos**. Sin Firebase real, sin despliegues, sin datos clínicos reales. No interfiere con el worktree de Codex.

## 1. Requisitos (una vez)
- Windows PowerShell, Node 22+ (hay 24), **JDK 21+** (el del PATH global es 17 y NO vale para firebase-tools; la sesión de abajo usa el 25 ya instalado).
- Dependencias ya instaladas (`Plataforma_Clinica/node_modules`). Si faltaran: `pnpm install --frozen-lockfile --os=win32 --cpu=x64` (el `pnpm-workspace.yaml` solo declara Linux).
- Chrome o Edge instalados (el conductor automático los usa; no se instala Playwright).

## 2. Arranque exacto (3 ventanas de PowerShell)

> Los puertos **8080 y 9099 son fijos** en la web (`app/services/firebase.ts`). **No ejecutes `npm run test:emulator`/`test:rules` a la vez**: comparten puertos y se pisan los datos.

**Ventana 1 — emuladores** (reglas candidatas `firestore.rules.next`, no las de producción)
```powershell
Set-Location C:\Users\USUARIO\Documents\k-tfg\TFG-VR\Plataforma_Clinica
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-25.0.1.8-hotspot"
$env:Path = "$env:JAVA_HOME\bin;$env:APPDATA\npm;$env:Path"
java -version                      # debe indicar 21 o superior
pnpm emulators:dev                 # Auth 127.0.0.1:9099, Firestore 127.0.0.1:8080, proyecto demo-tfg-vr
```

**Ventana 2 — configuración y datos sintéticos** (con la ventana 1 ya arrancada)
```powershell
Set-Location C:\Users\USUARIO\Documents\k-tfg\TFG-VR\Plataforma_Clinica
if (-not (Test-Path .env.emulator)) { Copy-Item .env.emulator.example .env.emulator }   # solo valores ficticios; está en .gitignore
pnpm seed:emulator                                  # usuarios y 3 pacientes sintéticos + una Quest simulada con código PRUEBAS2
node scripts/seed-demo-visual.mjs                   # P-001 con identidad e índice + 2 resultados de Gemas
```
(El segundo comando necesita `$env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"; $env:GCLOUD_PROJECT="demo-tfg-vr"` si no los carga tu shell; el script aborta si no apuntan a un emulador local.)

**Ventana 3 — la web en modo emulador**
```powershell
Set-Location C:\Users\USUARIO\Documents\k-tfg\TFG-VR\Plataforma_Clinica
pnpm dev:emulator                  # abre http://localhost:5173 ; la consola del navegador debe avisar «MODO EMULADOR … demo-tfg-vr»
```

**Usuario clínico de demostración (sintético):** `fisio.sintetico@example.test` / `PruebaSintetica-123` (rol fisioterapeuta, correo verificado). Otros: `admin.sintetico@example.test`, `noverificado.sintetico@example.test` (debe ser bloqueado), `sinrol.sintetico@example.test` (debe ser bloqueado).
**Código para vincular la Quest simulada:** `PRUEBAS2` (caduca a los ~9 min; si caduca, repite `pnpm seed:emulator`).

Parar y limpiar: Ctrl+C en cada ventana (los datos del emulador se pierden al cerrarlo).

## 3. Recorrido manual (marcar OK / FALLO / NO PROBADO con captura)

| # | Pantalla | Acción | Resultado esperado |
|---|---|---|---|
| 1 | Acceso | Credenciales erróneas | Mensaje de error; no entra. |
| 2 | Acceso | `noverificado…` y `sinrol…` | Quedan bloqueados con su mensaje (no ven pacientes). |
| 3 | Acceso | `fisio.sintetico…` | Entra al panel. |
| 4 | Pacientes | Abrir lista | 3 pacientes sintéticos; botones Editar, **Desactivar (candado)**, Archivar. |
| 5 | Pacientes | **Añadir** sin nombre | Error «obligatorio». |
| 6 | Pacientes | Añadir con datos | Se crea **activo**; el formulario **no tiene selector de estado**. |
| 7 | Pacientes | **Desactivar** → Cancelar | Nada cambia. |
| 8 | Pacientes | **Desactivar** → Confirmar | Aviso de desactivación; tarjeta «inactivo» con botón **Reactivar**. |
| 9 | Nueva sesión | Abrir | El selector **no lista** inactivos ni archivados. |
| 10 | Pacientes | **Reactivar** | Vuelve a «activo». |
| 11 | Pacientes | **Editar** | Muestra el estado en solo lectura; guardar no lo cambia. |
| 12 | Pacientes | **Archivar** → Confirmar | Aviso; pasa a la sección «archivados»; no se puede editar ni reactivar. |
| 13 | Pacientes | Doble clic rápido en Desactivar/Archivar | Una sola operación. |
| 14 | Minijuegos | Abrir y seleccionar un juego | Se muestra la ficha; «iniciar sesión» lleva a Nueva sesión. |
| 15 | Nueva sesión | Elegir paciente activo, juego y parámetros | Pasa a «Conectar dispositivo». |
| 16 | Dispositivos VR | Vincular `PRUEBAS2` con un nombre | La Quest aparece como vinculada. Código inválido/caducado → mensaje claro. |
| 17 | Dispositivos VR | Renombrar y revocar | Cambia el nombre / queda revocada. |
| 18 | Conectar dispositivo | **Enviar sesión** | **Ver §4: NO es el flujo de PR6.** |
| 19 | Historial | Abrir | Aparecen los 2 resultados sintéticos de P-001. |
| 20 | Historial | **Ver resultados** | Detalle de la sesión de Gemas con métricas. |
| 21 | Cualquiera | Consola del navegador | Sin excepciones de React; los errores de permisos deben ser solo los esperados. |
| 22 | Responsive | 1440×900, 768×1024, 390×844 | Sin desplazamiento horizontal, botones accesibles, tarjetas legibles. |
| 23 | Teclado | Tabulación en diálogos | El foco queda en el diálogo; Escape cancela. |

## 4. Qué está implementado y qué NO (no presentarlo como operativo)

| Función | Estado | Evidencia |
|---|---|---|
| Acceso con rol y correo verificado | **Implementado y probado en emulador** | `access-*.test.mjs`, 13/13 |
| Alta, edición, desactivar, reactivar, archivar | **Implementado y probado en emulador (servicio y reglas).** La interfaz **no tiene pruebas de componentes**; solo la revisión de código y, si se ejecuta, el recorrido visual | `patient-archive-sessions.test.mjs`, reglas |
| Identidad pseudónima P-NNN + pid + índice | **Implementado y probado en emulador** | `patient-identity.test.mjs`, `pid-index.rules-next.test.mjs` |
| Vincular / renombrar / revocar Quest | **Implementado y probado en emulador** con una Quest *simulada* | `devices*.test.mjs` |
| Historial y resultados | **Implementado**; se alimenta de `sesiones` en Firestore (en la demo, sembrados) | `session-view`, `resultsView` |
| **Publicar sesión a la Quest desde la interfaz** | **Implementado (PR6 web) y probado en emulador con una Quest SIMULADA**: «Conectar dispositivo» usa `publicarSesionClinica` → `publicarSesionEnDispositivo` (pid opaco + alias, Quest vinculada elegida, seguimiento del registro, cancelar pendiente). El camino antiguo `publishActiveSession` está **retirado** (lanza). **Pendiente:** que una Quest real (Codex) acepte la sesión, juegue y devuelva resultados; `heightMode` no se envía (no está en el contrato) | `session-flow.test.mjs` 15/15; `visual-smoke.mjs` pasos «Publicar» |
| Ejecución en Quest 3 y métricas reales | **NO probado** (Godot lo desarrolla Codex) | — |
| Aislamiento por clínica (D1) | **NO implementado**: cualquier clínico ve a todos los pacientes | `CONTRATO_WEB_QUEST.md` |
| Reglas desplegadas / Firebase real | **NO**: solo emulador | — |
| Backfill del índice | Script listo y probado en emulador; **sin ejecutar** | `backfill-pacientes-por-pid.mjs` |

En la demostración, el paso 18 funciona **hasta el registro en Firestore** (la Quest es simulada): no hay juego real hasta que Codex complete el lado Godot.

## 5. Automatización sin instalar nada
Dos scripts con el mismo conductor (`scripts/lib/cdp.mjs`): `visual-smoke.mjs` (recorrido funcional) y **`visual-responsive.mjs`** (diseño adaptable a 390, 768 y 1440 px: menú, foco, navegación, accesibilidad básica y contenido recortado). Se lanzan con `node scripts/<nombre>.mjs` en las mismas condiciones.

`scripts/visual-smoke.mjs` conduce Chrome/Edge por el protocolo CDP con el `WebSocket` nativo de Node (sin Playwright ni dependencias nuevas; justificación: Playwright no está en el proyecto y se pidió no instalar). Con las 3 ventanas del §2 en marcha:
```powershell
Set-Location C:\Users\USUARIO\Documents\k-tfg\TFG-VR\Plataforma_Clinica
node scripts/visual-smoke.mjs                 # headless; añade --visible para verlo; --url http://localhost:5173 por defecto
Get-Content .visual-out\informe.md            # resumen PASS / FAIL / NO_IMPLEMENTADO ; capturas en .visual-out\*.png
```
Cubre acceso, navegación, alta/desactivar/reactivar/archivar, vincular, historial/resultados, capturas en 3 tamaños y desbordamiento horizontal, y registra los errores de consola. Marca el paso de publicar como `NO_IMPLEMENTADO`.
**No sustituye la revisión humana** (jerarquía visual, textos, accesibilidad fina). Un FAIL puede ser un hallazgo real o un selector que cambió: mirar la captura `FAIL-N.png`.

## 6. Resultado de la última ejecución automática (29-oct-2026, Chrome headless, emulador local, HEAD de la rama feat/022)
`node scripts/visual-smoke.mjs` → **PASS 28 · FAIL 4 · NO_IMPLEMENTADO 1**. Una ejecución previa (sin la comprobación de la barra lateral) dio 24 PASS · 0 FAIL en dos pasadas seguidas.
Cubre: acceso (incluido credenciales erróneas), navegación a las 6 pantallas, alta con validación, desactivar (cancelar y confirmar), inactivo excluido de «Nueva sesión», reactivar, archivar, vincular la Quest `PRUEBAS2`, historial y detalle de resultados, y capturas a 1440, 768 y 390 px. Capturas en `Plataforma_Clinica/.visual-out/` (no versionadas).

**Hallazgos reales (no del conductor):**
1. **FAIL — Móvil (390 px): la barra lateral no es responsive.** `app/App.tsx` define `<aside className="w-64 …">` fijo (256 px = 66 % del ancho) sin variantes responsive ni menú plegable; el contenido queda recortado (no hay scroll horizontal, simplemente se corta). En tableta (768 px) ocupa el 33 % y es aceptable. Es un defecto de diseño de la plataforma; **no se ha corregido** (fuera del alcance de esta tarea) y conviene tratarlo antes de afirmar que es «responsive».
2. **Menor — el aviso emergente («Paciente desactivado») se superpone al botón «Añadir paciente»** en escritorio.
3. **Menor — falta `favicon.ico` (404 en consola).**
4. **Observación — el guard de acceso falla cerrado:** si Firestore no responde en 10 s muestra «Sin conexión» y no deja entrar. Es el comportamiento deseado.
5. **Datos de demo:** en «Resultados» de las sesiones sembradas, Lado y Dificultad salen «—» porque el sembrado no los incluye; no es un defecto de la interfaz.

**Limitaciones del conductor (no sustituye a una persona):** no valida jerarquía visual, textos ni accesibilidad fina. Los errores de consola esperados son el 400 del login erróneo intencionado y el favicon. Tras la primera carga navega dentro de la SPA (pushState): las recargas completas seguidas dejaban flujos de escucha de Firestore abiertos y el emulador dejaba de responder; se interpretó como artefacto del conductor y **no se ha demostrado** que la aplicación no pueda sufrirlo al recargar muchas veces.

## 7. Corrección responsive (rama feat/023-ui-responsive)
Tras el hallazgo 1 de §6: por debajo de `lg` (1024 px) la navegación es un menú plegable con barra superior (botón «Abrir menú» de 44 px, fondo, cierre con botón, fondo o Escape, foco gestionado, `aria-expanded`/`aria-controls`/`aria-current`); desde 1024 px la barra lateral fija es la de siempre. Los avisos van abajo y centrados (`role=status`), sin tapar «Añadir paciente». Se añadió el favicon (`public/favicon.svg`) y `grid-cols-1` base a 17 rejillas que se desbordaban. Los iconos de las tarjetas y la paginación tienen nombre accesible y 36 px táctiles en pantallas pequeñas.
**Resultado:** `visual-responsive.mjs` **42 PASS · 0 FAIL**; `visual-smoke.mjs` **16 PASS · 0 FAIL · 1 NO_IMPLEMENTADO**. Antes de las correcciones: 36 PASS · 6 FAIL. No es una revisión humana: no juzga jerarquía visual ni accesibilidad fina (lectores de pantalla, contraste).
