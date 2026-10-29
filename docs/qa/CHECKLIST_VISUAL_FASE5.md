# Checklist de comprobación visual — interfaz clínica, Fase 5

Estado: **NO EJECUTADA.** En la sesión de desarrollo de la Fase 5 no había herramienta de navegador disponible, por lo que la interfaz solo está verificada
**leyendo el código** (Elena) y con el build y los tests de servicio/reglas en emulador. Esta lista es para que el autor (o una sesión con navegador) la ejecute
y anote el resultado. Marcar cada punto como **OK / FALLO / NO PROBADO** con una captura. **Solo datos sintéticos; sin Firebase real.**

## Preparación (3 terminales, en `Plataforma_Clinica/`, con JDK 21+ en el PATH de la terminal de emuladores)

```
cp .env.emulator.example .env.emulator            # una vez (el fichero está en .gitignore)
pnpm emulators:dev                                # terminal 1: Auth 9099 + Firestore 8080 (reglas firestore.rules.next)
pnpm seed:emulator                                # terminal 2: usuarios y 3 pacientes sintéticos
pnpm dev:emulator                                 # terminal 3: web en modo emulador
```

Entrada: `fisio.sintetico@example.test` / `PruebaSintetica-123`. Aviso: **no tener otra ejecución de `test:emulator` a la vez** (comparten puertos 8080/9099).

## Qué comprobar

| # | Pantalla | Acción | Resultado esperado |
|---|---|---|---|
| 1 | Pacientes | Abrir la lista | Cada tarjeta activa muestra los iconos Editar, **Desactivar (candado)** y Archivar. |
| 2 | Pacientes | Pulsar **Desactivar** en un paciente activo | Diálogo «¿Desactivar paciente?» con el texto sobre sesiones pendientes. Cancelar no cambia nada. |
| 3 | Pacientes | Confirmar Desactivar | Toast «Paciente desactivado…»; la tarjeta pasa a «inactivo» y muestra **Reactivar (flecha circular)** en lugar del candado. |
| 4 | Pacientes | Pulsar **Reactivar** | Toast «Paciente reactivado»; vuelve a «activo» con el candado. |
| 5 | Pacientes | **Editar** un paciente | El formulario **no** tiene selector de estado: muestra un cuadro gris de solo lectura «Activo/Inactivo». Guardar otros campos funciona y no cambia el estado. |
| 6 | Pacientes | **Añadir** paciente | Se crea como **activo** (el formulario no pregunta el estado). |
| 7 | Pacientes | Clic en la tarjeta de un paciente **inactivo** (iniciar sesión) | Toast «El paciente está inactivo: reactívalo…»; no se abre «Nueva sesión». |
| 8 | Nueva sesión | Abrir desde el menú | El selector de pacientes **no lista** inactivos ni archivados. |
| 9 | Pacientes | Desactivar con una sesión **pendiente** publicada en una Quest vinculada | Toast indica «N sesión(es) pendiente(s) cancelada(s)»; en Dispositivos VR la sesión aparece cancelada. |
| 10 | Pacientes | Desactivar con una sesión **en curso** (running) | Toast de error `sesión en curso`; el paciente **sigue activo**. |
| 11 | Pacientes | Doble clic rápido en Desactivar/Reactivar | Una sola operación (guarda de doble envío). |
| 12 | Pacientes | Archivar un inactivo | Sigue siendo archivable; pasa a la sección de archivados. |
| 13 | General | Consola del navegador | Sin errores de React ni de permisos inesperados durante 1–12. |
| 14 | General | Tamaño de ventana estrecho | Los tres iconos de la tarjeta no se solapan con el nombre. |

## Qué NO cubre esta lista
Quest física, Firebase real, reglas desplegadas, y accesibilidad. Resultados a rellenar por quien la ejecute: fecha, navegador y versión, y cada fila.
