# Integración real: portal web → emulador (reglas reales) → Godot → portal

**Estado: arnés escrito; NO ejecutado todavía** (ver el informe: el equipo estaba sin memoria). No se declara nada como probado hasta ejecutarlo.

Qué es real y qué no:
- REAL: reglas `firestore.rules.next`, emulador Firestore/Auth, servicios web (`publicarSesionClinica`, `devices.ts`, `patientArchive.ts`), y en Godot `DeviceAuth`, `VinculacionService`, `LectorSesiones`, `SesionClinica`, `AdaptadorResultados` y el `GameManager` auténtico por **HTTP real** al emulador. Cada paso Godot es un proceso distinto (prueba también el reinicio).
- NO es real: la física 3D de las gemas (no existe en headless). Las recolecciones se inyectan con `GameManager.collect_gem`, el mismo código que calcula las métricas. La APK en Quest sigue sin probarse.
- D1 (aislamiento entre clínicas) **NO existe**: el último test documenta la fuga, no la valida. Bloqueante para uso clínico real.

## Comandos (PowerShell, UN emulador a la vez; cierra otros `test:emulator`/`test:rules`)
```powershell
Set-Location C:\Users\USUARIO\Documents\k-tfg\TFG-VR\Plataforma_Clinica
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-25.0.1.8-hotspot"; $env:Path = "$env:JAVA_HOME\bin;$env:APPDATA\npm;$env:Path"
$env:GODOT_EXE = "$env:USERPROFILE\Downloads\Godot_v4.6.1-stable_win64.exe\Godot_v4.6.1-stable_win64_console.exe"
$env:QUEST_PROJECT = "C:\Users\USUARIO\Documents\k-tfg\TFG-VR-clinica"     # worktree de Godot (rama feat/026-integracion-clinica), ya importado
npm run test:integracion
```
Memoria: necesita ~3 GB libres (emulador + Godot por proceso). Comprobar antes: `(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB`.
Suite de regresión de Godot (secuencial, con diagnóstico de memoria): `powershell -File tests\ejecutar_suite_godot.ps1` en el worktree de Godot.
