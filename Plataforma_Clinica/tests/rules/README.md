# Pruebas de reglas de Firestore

Hay DOS conjuntos de reglas, y cada suite valida exactamente uno de ellos:

| Suite (`tests/rules/`) | Reglas que carga | Estado de esas reglas |
|---|---|---|
| `firestore.rules.test.mjs`, `anonymous-auth.characterization.test.mjs` | `firestore.rules` (ACTUALES) | Las que hay desplegadas/versionadas hoy; se prueban SIN modificar. Los `[HALLAZGO]` describen su estado actual. |
| `roles.rules-next.test.mjs`, `alias-pid.rules-next.test.mjs`, `archive.rules-next.test.mjs`, `session-lifecycle.rules-next.test.mjs` | `firestore.rules.next` (CANDIDATAS) | Propuesta, NO desplegada. Contiene roles, alias/pid, ciclo de vida de sesiones y el estado `archivado`. |

La suite base (`firestore.rules.test.mjs`) carga `firestore.rules` (reglas versionadas ACTUALES, sin modificar) en el emulador local de Firestore y comprueba el comportamiento con usuario no autenticado y autenticado (token genérico), usando solo datos sintéticos.

> **Nota de despliegue (importante).** El orden correcto es **primero las reglas, después la web**.
> Con las reglas ACTUALES (`firestore.rules`) el estado `status: 'archivado'` NO es un valor válido del contrato: no
> las define (cualquier usuario autenticado escribe `pacientes` sin validación), por lo que no garantizan
> `archivadoEn`/`archivadoPor`, la irreversibilidad ni el rol. Solo `firestore.rules.next` lo define y lo protege. Desplegar reglas requiere la
> **aprobación explícita del autor**; ningún agente ni script de este repositorio las despliega.

## Ejecución

```bash
cd Plataforma_Clinica
pnpm install          # (o: npx pnpm@9 install)
pnpm test:rules       # arranca emuladores Firestore + Auth, lanza `node --test` (secuencial) y los apaga
```

## Requisitos

- Node 20+ (probado con Node 24; usa `node:test`).
- Java en el PATH. `firebase-tools` 15.x exige **JDK 21 o superior** (con JDK 17 falla con "no longer supports Java version before 21").
- Primera ejecución: `firebase-tools` descarga el JAR del emulador de Firestore (necesita red solo para esa descarga).

## Qué cubre

`pacientes`, `sesiones`, `sesion_activa`, `dispositivos` (lectura, creación, actualización, borrado), colecciones sin regla (denegación por defecto) y el contrato de Godot sin token (GET `sesion_activa/current` y POST `sesiones` permitidos; PATCH y DELETE de `sesion_activa` denegados).

Cada test lleva una etiqueta:

- `[ESPERADO]`: comportamiento deseable que ya se cumple.
- `[HALLAZGO]`: comportamiento indeseado que HOY está permitido (p. ej. anónimo borra sesiones, anónimo lee `sesion_activa` con `patientName`, anónimo altera dispositivos). Los tests pasan describiendo el estado actual; al endurecer las reglas en fases posteriores hay que invertir la aserción (`assertSucceeds` pasa a `assertFails`).

## Seguridad

- Proyecto ficticio `demo-tfg-vr`: el emulador no contacta con ningún proyecto real de Firebase.
- No requiere `firebase login` ni credenciales; no se despliega nada.
- Los logs del emulador (`firestore-debug.log`, etc.) están en `.gitignore`.

## PR1 - Emulador de Auth y acceso anonimo

`firebase.json` incluye el emulador de Authentication (127.0.0.1:9099) y `test:rules` usa `--only firestore,auth`. Los ficheros de test se ejecutan en secuencia (`--test-concurrency=1`) porque comparten el mismo emulador de Firestore y se limpian entre si.

`anonymous-auth.characterization.test.mjs` crea un usuario anonimo REAL en el emulador de Auth (`accounts:signUp`), comprueba en el JWT que `firebase.sign_in_provider === 'anonymous'` y hace peticiones REST a Firestore con `Authorization: Bearer <idToken>`, como lo haria Godot. Demuestra, contra las reglas ACTUALES, que un anonimo con token lee/escribe `pacientes`, lee/modifica/borra `sesiones`, escribe/borra `sesion_activa` y lee/lista/actualiza `dispositivos`: por eso NO se puede activar Anonymous Auth sin endurecer antes las reglas. Incluye contrastes `[ESPERADO]` sin token. Datos solo sinteticos (`PACIENTE-SINTETICO-1`...).

Todo es local: proyecto ficticio `demo-tfg-vr`, sin `firebase login`, sin despliegue, sin red hacia produccion. Requiere JDK 21+.

## PR3 - Propuesta de reglas con roles (`firestore.rules.next`)

IMPORTANTE: `Plataforma_Clinica/firestore.rules.next` es una PROPUESTA. **NO esta desplegada, NO sustituye a `firestore.rules`** (que sigue intacto y es lo que usa `firebase.json`) y la app web y Godot actuales NO son compatibles con ella (ver "Cambios necesarios en clientes"). Solo la carga `roles.rules-next.test.mjs`.

Ejecucion (misma orden que F0/PR1; corre las 3 suites en secuencia, 153 tests: 44 de F0/PR1 contra las reglas actuales + 109 de PR3 contra `rules.next`):

```bash
cd Plataforma_Clinica
pnpm test:rules
```

`roles.rules-next.test.mjs` usa tokens simulados de `@firebase/rules-unit-testing` (`firebase.sign_in_provider` = `anonymous` o `password`, `email_verified`) y, en el ultimo grupo, tokens REALES del emulador de Auth (anonimo y email/password verificado con `accounts:update` + `Bearer owner`, solo emulador).

### Que cubre PR3

- Roles: `usuarios/{uid}` sin escritura de cliente; un anonimo no puede crearse/editarse rol; un clinico no escala a admin; un anonimo con `usuarios/{uid}` plantado NO es clinico; clinico sin rol, rol desconocido o sin email verificado denegado.
- Vinculacion: solicitud de la gafa (batch `dispositivos` + `vinculos`), codigo fuera del alfabeto de 31 simbolos/longitud, `expira` > 10 min, `deviceUid` ajeno, sin batch coherente, colision de codigo; confirmacion valida y todas las denegaciones (expirado, usado, ya vinculado, ownerUid distinto, solo uno de los dos docs, claves extra, timestamps falsos, sin rol, sin email verificado, anonimo, gafa autoautorizandose o cambiando ownerUid/estado, segunda confirmacion).
- Revocacion (propietario y admin si; otro clinico y gafa no; estado terminal; tras revocar la gafa no lee `sesion_activa` ni crea resultados), lectura/listado/borrado de `dispositivos`, aislamiento entre gafas y sin token.
- `dispositivos/{uid}/sesion_activa/current`: publicacion valida/invalida solo por el propietario, sin list, la gafa solo PATCH `status` pending->completed.
- `sesiones` (resultados): create-only por la gafa vinculada con la sesion activa vigente, esquema por juego segun `scripts/firebase_manager.gd`, sin `patientName`, duplicados denegados; lectura propia; update clinico solo `notes`.
- `pacientes`: solo clinico, con validacion de esquema; anonimo/gafa vinculada/sin token sin acceso.
- Ajustes aprobados (21 tests nuevos): `sesiones` update clinico `notes` + `updatedAt`; edicion de `alias` por el propietario; `sesion_activa` vencida; revocacion con el MISMO contexto de auth; coincidencia de `gameId` con la sesion activa.

### Mapa de inversion de hallazgos (F0/PR1 -> PR3)

| Hallazgo actual (suite que NO se toca) | Test que lo invierte en `roles.rules-next.test.mjs` |
|---|---|
| F0: cualquier autenticado lee/escribe pacientes; provider `anonymous` accede | `pacientes` (INV-F0-P) + `token real` (INV-PR1) |
| F0: crear/modificar/borrar sesiones sin auth o con cualquier auth | `resultados`: sin token/clinico no crean; la gafa no actualiza ni borra; `patientName`/campos extra denegados (INV-F0-S) |
| F0: `sesion_activa` legible y listable sin token, escribible por cualquier auth | `sesion_activa`: lectura solo gafa vinculada/propietario, sin list, escritura solo propietario (INV-F0-A) + `aislamiento` |
| F0: `dispositivos` legible/listable/alterable sin auth | `dispositivos: lectura, listado y borrado` (INV-F0-D) + `confirmacion` (gafa no se autoriza) |
| PR1: anonimo con token real lee/escribe pacientes, sesiones, sesion_activa, dispositivos | grupo `token real del emulador de Auth` (INV-PR1) |

### Decisiones de los ajustes de PR3 (aprobadas por el autor) y justificacion

1. **Borrado de `dispositivos/{uid}`**: la gafa solo lo borra en `sin_vincular`. Vinculado o revocado no se borra desde cliente (si no, borrar y recrear evadiria la revocacion). Cubierto por tests.
2. **`sesiones` update clinico**: `affectedKeys().hasOnly(['notes','updatedAt'])`; `notes` string <= 2000; si `updatedAt` cambia debe ser `== request.time` (timestamp del servidor; un tiempo falso, ajeno o de otro tipo se deniega). Ningun campo protegido (`patientId`, `deviceUid`, `sessionId`, `score`, metricas, `createdAt`...). La gafa no actualiza. Esto conserva el `updatedAt` que ya escribe `updateSession` en la web.
3. **Alias de gafa**: update de `dispositivos` con `affectedKeys().hasOnly(['alias'])`, alias obligatorio (no se puede borrar) y validado (regex acotada, 1-30). Lo hace el propietario **o un admin** (coherente con la revocacion, que ya permitia admin). Solo con estado `vinculado`: en `revocado` (terminal) no se edita, y en `sin_vincular` no hay propietario. La gafa nunca.
4. **Sesion activa**:
   - (a) El `gameId` del resultado debe coincidir con el de `dispositivos/{uid}/sesion_activa/current` (antes era una limitacion documentada; ahora es regla).
   - (b) Vencimiento: crear resultado exige `request.time < venceEn` (denegado en `>=`); el PATCH `status` de la gafa tambien exige `request.time < venceEn`.
   - **Lectura de una sesion vencida por la gafa vinculada: PERMITIDA** (decision). Denegarla produciria un 403 indistinguible del 403 por revocacion/no vinculada, y el cliente Godot lo trata como fallo de polling, lo que podria interpretarse como revocacion. Permitirla no abre ninguna escritura (resultados y cierre ya estan denegados) y el cliente debe ignorar la sesion si `venceEn <= ahora`. El propietario puede republicar encima de una vencida.
5. **Roles**: se crean a mano en consola (Admin SDK/consola). No hay nada que implementar ni scripts con secretos; `usuarios/**` sigue sin escritura de cliente.

**Revocacion (requisito adicional)**: los tests usan el MISMO handle de auth (mismo uid/token) antes y despues de revocar. Antes: lee `sesion_activa`, crea resultado, hace PATCH `completed`, lee su resultado. Tras revocar (propietario pone `estado: revocado`), todo denegado, incluso con una `sesion_activa` pending y vigente que quede en curso. Ademas no puede borrar su doc de `dispositivos`, ni "recrearlo"/rehabilitarlo (`setDoc` sobre el existente, `estado` sin_vincular/vinculado, nuevo codigo, borrar `revocadoEn`), ni lanzar un batch de nueva solicitud, ni editar/borrar/crear `vinculos`. Una gafa A revocada tampoco puede escribir resultados con `deviceUid` de otra gafa B (ni leer/cerrar la sesion de B), y B sigue operativa. Se ajusto ademas `get` de `sesiones` por la gafa: solo mientras este `vinculado` (una revocada pierde incluso la lectura de sus resultados).

### Limites de reglas y decisiones tecnicas


- Limite de accesos a documentos (10 por operacion simple, 20 en batch): la confirmacion de vinculacion toca ~5 documentos distintos (`usuarios/uid`, `dispositivos/X`, `vinculos/C`; los accesos repetidos se cachean), muy por debajo del limite.
- Limite de 1000 expresiones por evaluacion: el esquema de resultados lo supero con helpers por campo opcional. Se resolvio con comparaciones directas y campos especificos de cada juego OBLIGATORIOS (un tipo erroneo provoca error de evaluacion = denegado). No distingue int de float en esos campos.
- `list + list` no existe en reglas: se usa `list.concat(list)`.
- Los tiempos son deterministas via `withSecurityRulesDisabled` (se siembra `venceEn` pasado/futuro con margen). No se puede probar el instante exacto `request.time == venceEn` (el reloj del servidor lo fija el emulador); la regla usa `<` estricto, es decir `>=` deniega.
- Reglas no pueden impedir que un cliente ignore `venceEn` al leer una sesion vencida (ver decision 4); solo garantizan que no puede escribir con ella.
- Si una gafa revocada es eliminada por Admin SDK/consola, el UID anonimo puede iniciar de nuevo el flujo de vinculacion como una gafa nueva (sin permisos heredados): la revocacion es terminal por UID mientras el documento exista. Si se necesita una lista negra permanente, hay que conservar el doc `revocado` (no borrarlo) o anadir una coleccion de bloqueo escrita solo por Admin.
- `notes` puede quedar eliminado (campo borrado) por un clinico con `deleteField()` en update; no afecta a metricas. Si se quiere impedir, exigir `'notes' in request.resource.data` cuando `notes` cambie.
- Los elementos de `movementsSummary` no son validables (sin bucles): solo tipo lista y <= 50 elementos.

### Cambios necesarios en clientes (no hechos en PR3)

**(HISTORICO, nota de PR3)** Godot: Anonymous Auth, `deviceUid` en cada resultado, no enviar `patientName`, nueva ruta de `sesion_activa`, flujo `dispositivos`/`vinculos`. La web ya publica por dispositivo (PR6 web); el lado Godot sigue pendiente. Web: login con email verificado + `usuarios/{uid}` creado con Admin SDK, `addSession`/`seedIfEmpty` (create de `sesiones` ya no permitido a clinicos), `updateSession` (ahora compatible: `notes` + `updatedAt` serverTimestamp), `publishActiveSession` (nueva ruta/esquema, sin nombre), `createDeviceLink`/`subscribeDeviceLink` (modelo antiguo).

## PR5a - Desarrollo local contra emuladores (reglas candidatas) y siembra sintetica

Solo infraestructura de desarrollo. No cambia `firebase.json`, `firestore.rules` ni la logica de la web. Requiere JDK 21+ (en esta maquina, JDK 25 en la sesion).

Arranque (3 terminales, desde `Plataforma_Clinica`):

```bash
cp .env.emulator.example .env.emulator   # sin secretos; esta en .gitignore
pnpm emulators:dev      # Auth 127.0.0.1:9099 + Firestore 127.0.0.1:8080 con firestore.rules.next (firebase.emulator.json, proyecto demo-tfg-vr, sin UI)
pnpm seed:emulator      # siembra sintetica (node --env-file=.env.emulator scripts/seed-emulator.mjs); idempotente
pnpm dev:emulator       # vite --mode emulator: la web se conecta a los emuladores y no inicia Analytics
```

- Usuarios sinteticos (contrasena `PruebaSintetica-123`): `fisio.sintetico@example.test` (fisioterapeuta verificado), `admin.sintetico@example.test` (admin), `noverificado.sintetico@example.test` (con rol pero sin verificar), `sinrol.sintetico@example.test` (verificado, sin `usuarios/{uid}`). Tres pacientes `PACIENTE-SINTETICO-n` (alias `Paciente n`) y una gafa anonima con solicitud `PRUEBAS2` pendiente (caduca a los 9 min; repetir `seed:emulator` la renueva).
- La web solo entra en modo emulador con `import.meta.env.DEV` y `VITE_USE_EMULATORS=true`. Con esa variable en un build de produccion la web lanza un error al arrancar (`app/services/emulators.ts`). El bundle normal no contiene host/puertos del emulador.
- El seed aborta (codigo 1) si faltan `FIRESTORE_EMULATOR_HOST`/`FIREBASE_AUTH_EMULATOR_HOST`, si no son `127.0.0.1`/`localhost`, o si algun projectId no empieza por `demo-`. No usa credenciales.
- Nota: la web actual NO es compatible con `firestore.rules.next` (ver "Cambios necesarios en clientes"); en modo emulador veras denegaciones hasta PR5b.
- Pruebas: `pnpm test:emulator` (`tests/emulator/`, 20 tests: guard, abortos del seed, seed idempotente y acceso por rol con `firestore.rules.next`). `pnpm test:rules` sigue siendo la suite de 153 tests. No ejecutarlas a la vez (mismos puertos).

## Entorno de pruebas local (Windows) y comandos

Aplica a `test:rules` y `test:emulator` (y a `emulators:dev`): arrancan los emuladores de Firestore y Auth con `firebase emulators:exec`.

- **Java 21 o superior es obligatorio** (firebase-tools 15 rechaza JDK 17 o anterior). En esta maquina el JDK 21+ no esta en el PATH global: se usa solo en la sesion de la terminal, sin tocar la configuracion global del sistema:

  ```bash
  # Git Bash
  export JAVA_HOME="/c/Program Files/Eclipse Adoptium/jdk-25.0.1.8-hotspot"
  export PATH="$JAVA_HOME/bin:$PATH"
  java -version        # debe indicar 21 o superior
  ```

  ```powershell
  # PowerShell
  $env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-25.0.1.8-hotspot"
  $env:Path = "$env:JAVA_HOME\bin;$env:Path"
  ```

  Ajusta la ruta si tu JDK es otro. Al cerrar la terminal desaparece.
- **`pnpm` y `firebase` no estan en el PATH.** Usa `npm run <script>` (por ejemplo `npm run test:rules`, `npm run test:emulator`, `npm test`) y, para invocar la CLI directamente, `node_modules/.bin/firebase` (tras instalar dependencias). Donde este documento dice `pnpm <script>`, equivale a `npm run <script>`.
- Node 22.18 o superior (probado con 24): las pruebas importan `app/*.ts` directamente (sintaxis TypeScript "borrable").
- No ejecutar `test:rules` y `test:emulator` a la vez: comparten puertos (Firestore 8080, Auth 9099).
- Ejecutar un solo fichero: `node_modules/.bin/firebase emulators:exec --only firestore,auth --project demo-tfg-vr "node --test --test-concurrency=1 tests/rules/archive.rules-next.test.mjs"` (reglas) o, para `tests/emulator/*.mjs`, anadir `--config firebase.emulator.json`.
- `npm test` (unitarias de `app/utils`) no necesita Java ni emuladores.

## PR5c-3c - Archivado logico de pacientes (`firestore.rules.next`, NO desplegado)

- Modelo en `pacientes/{id}`: `status: 'archivado'` + `archivadoEn` (hora del servidor, `== request.time`) + `archivadoPor` (`== request.auth.uid`). Sin desarchivado.
- Reglas: `delete` denegado en `pacientes` (y ya lo estaba en `sesiones`); un archivado es inmutable (ni edicion, ni identidad nueva); las unicas transiciones son `activo -> archivado` e `inactivo -> archivado` (decision del autor) tocando exactamente esos tres campos; un estado desconocido no se archiva y `archivado` es terminal.
- Limite conocido **(HISTORICO, superado en la Fase 5)**: en esta fase las reglas no podian buscar un paciente por `pid` (opaco), asi que el bloqueo de sesiones nuevas para archivados se imponia en cliente (`identificadorParaQuest`, `asegurarIdentidadPaciente`, UI) y no en la publicacion de `sesiones_registro`. Hoy el indice `pacientesPorPid` + `pidPublicable` lo imponen en servidor (solo en `firestore.rules.next`, no desplegada). `publishActiveSession` (camino antiguo a la raiz) esta **RETIRADA**; la publicacion vigente es `publicarSesionClinica` (`app/services/sessionPublish.ts`).
- Pruebas: `archive.rules-next.test.mjs` (reglas), `tests/emulator/patient-archive.test.mjs` (servicio con SDK real) y `tests/emulator/patient-archive.pure.test.mjs` (resolucion de identidades y ambiguedad, sin emulador).
- Archivado con sesiones (decision del autor): `archivarPaciente` cancela en la MISMA transaccion TODAS las sesiones `pending` del paciente en dispositivos PROPIOS (`cancelled` / `cancelada_por_web`, mismas escrituras que `cancelarSesion`; las reglas actuales ya las aceptan, tambien con `venceEn` pasado), SIN usar el reloj del cliente (`decidirSesion` es pura sobre `status`). Las terminales (`completed`, `interrupted`, `cancelled`, `vencida`) no se tocan. `running`/`cancel_requested` => error `sesion_en_curso` y no se archiva (politica provisional en `POLITICA_SESION_EN_CURSO`). Maximo 10 dispositivos propios por operacion (`limite_dispositivos`). Pruebas: `tests/emulator/patient-archive-sessions.test.mjs` y `patient-archive.pure.test.mjs`.
- Falla cerrado: si no se puede leer el paciente o listar los dispositivos propios, el archivado falla sin modificar datos. Dentro de la transaccion, si el paciente tiene `pid` y los dispositivos no se cargaron o el `pid` difiere del de la lectura previa (incluido "antes sin pid, ahora con pid"), se devuelve `conflicto` sin escribir (reintentar).
- Huecos que siguen: (1) dispositivos de OTROS clinicos (no legibles, sus pendientes no se cancelan); (2) CERRADO en `firestore.rules.next` (Fase 5, indice `pacientesPorPid`: publicar para un paciente no activo se deniega en servidor; con las reglas ACTUALES sigue abierto); (3) un dispositivo vinculado entre la lista de dispositivos y el commit no se procesa (la lista se lee fuera de la transaccion); (4) carrera publicar/archivar/desactivar: probada de forma determinista en el emulador (la transaccion se reintenta y cancela la pending nueva; mutacion que la rompe hace fallar las 6 pruebas CARRERA); NO verificada contra Firebase real.
- ADVERTENCIA: el emulador serializa las operaciones. Las pruebas con `Promise.all` ejercitan reintentos del SDK y reglas, pero NO prueban contencion real en produccion.
