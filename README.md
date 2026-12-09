# TFG-VR — Rehabilitación de ictus en realidad virtual

Trabajo de Fin de Grado. Sistema de rehabilitación para pacientes que han sufrido un ictus, formado por un
videojuego en realidad virtual (Meta Quest 3) y una plataforma web para el equipo clínico.

## Componentes

| Componente | Tecnología | Ubicación |
|---|---|---|
| Videojuego VR | Godot 4.6, GDScript, OpenXR, Meta Quest 3 | raíz, `scenes/`, `scripts/` |
| Plataforma clínica | React 18, Vite, TypeScript, Firebase/Firestore | `Plataforma_Clinica/` |
| Memoria del TFG | LaTeX | `DOCUMENTACION_TFG/` |

## Juegos

- **Gemas** (`World.tscn`)
- **Vault** (`VaultWorld.tscn`)
- **City** (`CityWorld.tscn`)
- **Luggage** (`LuggageWorld.tscn`)

El punto de entrada es `HubWorld.tscn`, desde el que se lanzan los cuatro juegos.

## Estructura

```
scenes/              lógica y escenas de juego
scripts/             sistemas globales (GameManager, Firebase, XR…)
models/              modelos 3D y texturas
Plataforma_Clinica/  aplicación web (React + Firebase), ver abajo
DOCUMENTACION_TFG/   capítulos de la memoria
docs/                estado del proyecto, issues y diagramas
docs/archivo/        notas históricas de desarrollo
tools/               scripts auxiliares (.bat/.ps1) de verificación, logs y exportación
tests/               pruebas de regresión
```

### Plataforma clínica (`Plataforma_Clinica/`)

```
app/
  pages/             páginas (rutas)
  components/        screens, modals, shared, auth y ui
  services/          Firebase, autenticación, base de datos, publicación de sesión, PDF
  domain/            tipos, constantes y lógica de negocio (pacientes, dispositivos, acceso)
  hooks/ utils/      hooks y utilidades
scripts/             siembra de datos, mediciones y comprobaciones visuales
tests/               pruebas de reglas, emulador e integración
docs/archivo/        notas y código antiguo archivados
```

## Cómo ejecutarlo

- **VR:** abrir `project.godot` con Godot 4.6. La exportación Android y las pruebas reales requieren un Quest 3.
- **Web:**
  ```
  cd Plataforma_Clinica
  pnpm install
  pnpm dev
  ```

## Documentación

- Estado y pendientes: [`docs/ESTADO_PROYECTO.md`](docs/ESTADO_PROYECTO.md), [`docs/ISSUES_TFG.md`](docs/ISSUES_TFG.md)
- Diagramas: [`docs/`](docs/)
- Notas históricas de desarrollo: [`docs/archivo/`](docs/archivo/)

> No se usan datos reales de pacientes. Las credenciales no se versionan.
