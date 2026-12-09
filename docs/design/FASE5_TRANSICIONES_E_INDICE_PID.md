# Fase 5 — Transiciones de paciente e índice `pacientesPorPid` (diseño original; ver estado actual)

> **ACTUALIZACIÓN (HEAD `73a0d97`, rama `feat/022-indice-pid-publicacion-activa`).** Este documento es el diseño aprobado (D-1 a D-5);
> el texto de abajo conserva su redacción original, escrita ANTES de implementar. Estado real:
> **[I][P] en emulador** índice `pacientesPorPid`, publicación solo a `activo` en `firestore.rules.next`, `desactivarPaciente` atómico, rama de reglas `activo ⇄ inactivo`,
> formulario sin estado y botones Desactivar/Reactivar (la interfaz NO tiene pruebas automáticas ni se ha visto en navegador), pruebas CARRERA deterministas.
> **[PEND]** backfill del índice (no implementado ni ejecutado), D-3 (inicio de la Quest, a acordar con Codex), mitigación `getAfter` (hallazgo de Elena, a decidir),
> D1 (aislamiento por clínica), despliegue de reglas, y toda prueba en Firebase real o Quest 3 física. La mitigación C-1 (escribir en el índice) NO se implementó: la prueba CARRERA demostró en el emulador que no hace falta.
> Cifras actuales y contrato con la Quest: `CONTRATO_WEB_QUEST.md`. Cifras en `73a0d97`: `npm test` 42, `test:rules` 349, `test:emulator` 404, build OK.

Estado original del documento: **propuesta para aprobación del autor**. Nada de esto estaba implementado, probado ni desplegado.
Base: rama `fix/021-archivado-fallo-cerrado` (HEAD en el momento de redactar: `0cfc880`). Sin push, sin despliegue, sin migración.
Leyenda: **[I]** implementado · **[P]** probado en emulador · **[PEND]** pendiente · **[HIP]** hipótesis a verificar con prueba.

---

## 0. Cierre de QA de fase 4

| Prueba pedida | Resultado |
|---|---|
| `tx.get` falla dentro de la transacción, sin escrituras parciales | **[P]** `QA fase 4 (a)`: error `red`, paciente activo, dos pendientes intactas |
| Denegación de reglas en una cancelación revierte todo | **[P]** `QA fase 4 (b)`: la 2ª cancelación lleva un campo extra → `permission-denied`; ninguna cancelada, paciente activo |
| No se archiva con datos de caché | **[P]** `QA fase 4 (c)`: caché caliente + `disableNetwork` → `red`, nada escrito. Comprobado por mutación: con `getDoc/getDocs` (caché) la prueba **falla** |
| `test:rules` en HEAD final | **[P]** 315/315 en `0cfc880` |

Cifras en `0cfc880`: `npm test` 42/42 · `test:rules` 315/315 · `test:emulator` 376/376.

Limitaciones que **no** se declaran validadas:
- (c) prueba el camino sin red por la API del SDK; no reproduce una red intermitente real.
- `conTope` no aborta la transacción en vuelo: tras un timeout puede confirmarse (se trata con `resultadoDesconocido`).
- Contención real entre un archivado y una Quest que inicia una sesión: el emulador serializa, no se ha demostrado carrera real.

---

## 1. Transiciones de estado del paciente

### 1.1 Situación actual (leída en código y reglas)

| Transición | Cómo ocurre hoy | Qué impide / qué no |
|---|---|---|
| crear → `activo`/`inactivo` | `addPatient` (db.ts:37), regla `create` | Sin alias/pid/aliasNum. No puede nacer `archivado`. |
| `activo` ⇄ `inactivo` | Formulario de edición → `updatePatient` (db.ts:45) → regla `update` rama (a) | **Sin ninguna restricción de transición**: cualquier `status` no archivado vale. **No cancela pendientes.** |
| `activo`/`inactivo` → `archivado` | `archivarPaciente` (transacción atómica) + regla rama (b) | Cancela pendientes propias; bloquea con `running`/`cancel_requested`. [I][P] |
| `archivado` → cualquiera | — | Imposible por reglas (`resource.status != 'archivado'`). [P] |

Guardas de sesiones nuevas hoy:
- `exigirPacienteActivo` y `identificadorParaQuest` solo rechazan **`archivado`** (patientIdentity.ts). Un `inactivo` **sí recibe sesiones**. Esto contradice la decisión 2. **[PEND]**
- En reglas: `regNuevoOk` valida forma del registro y que el buzón apunte a él, pero **no consulta al paciente**: las reglas no pueden buscar por pid. Todo el bloqueo es de cliente.

### 1.2 Política propuesta

1. **Solo `activo` recibe sesiones nuevas.** Se impone en cliente (guarda de servicio) **y**, tras el índice, en reglas (§2.4).
2. **`activo` → `inactivo`** deja de ser una edición de formulario y pasa por una operación dedicada `desactivarPaciente`, misma estructura que `archivarPaciente`:
   - lectura previa al servidor (falla cerrado), listado de dispositivos propios, transacción;
   - cancela **todas** las `pending` del paciente en dispositivos propios (mismas escrituras `cancelada_por_web` que ya validan las reglas);
   - `running`/`cancel_requested` → error `sesion_en_curso`, **no cambia nada** (política conservadora: nunca se descartan resultados);
   - sesiones terminales no se tocan; el historial se conserva.
   - Reutiliza el núcleo de `patientArchive.ts` (extraer `cancelarPendientesDelPaciente` común) para no duplicar lógica crítica. **Refactor pequeño, con las 376 pruebas como red.**
3. **`inactivo` → `activo`**: edición simple, sin efectos laterales (no resucita nada cancelado).
4. El formulario de edición **no** puede cambiar `status` por la vía genérica; el cambio se hace con los botones/operaciones dedicados.

### 1.3 Reglas necesarias (cambios en `pacientes/{id}` update)

- Rama (a) edición normal: `status` **sin cambios** (`!diff.affectedKeys().hasAny(['status'])`).
- Rama (c) nueva `activo ⇄ inactivo`: `diff.affectedKeys().hasOnly(['status','updatedAt'])`, ambos extremos en `['activo','inactivo']`.
- Rama (b) archivado: sin cambios.
- **Límite honesto:** las reglas no pueden obligar a que las pendientes se cancelen en el mismo commit (no pueden consultar el otro lado). La garantía de cancelación es de cliente; la garantía de servidor viene de §2.4 (la publicación) y de la opción Q-1 (el inicio).

### 1.4 Opción Q-1 — impedir que la Quest INICIE una pending de un paciente no activo

Cerraría el hueco de pendientes huérfanas (dispositivo de otro clínico, carrera, cliente saltado). Añadiría a la regla `pending → running` la comprobación `paciente activo` (+2 lecturas: índice y paciente).

**Impacto en el contrato Quest:** la Quest recibiría **403** al iniciar. El plan de Codex interpreta 403 como *pérdida de permiso/vínculo*. Habría que acordar un tratamiento distinto (releer registro: si sigue `pending` y se deniega el inicio → «sesión no disponible», no «desvinculada»).
→ **No se incluye en la primera iteración.** Se presenta como decisión del autor (§7, D-3).

---

## 2. Índice `pacientesPorPid/{pid}`

### 2.1 Esquema

```
pacientesPorPid/{pid}            id = pid (22 caracteres base64url, el MISMO que recibe la Quest)
  pacienteId : string            id real del documento pacientes/{pacienteId}
  creadoEn   : timestamp         == request.time
```

Decisión de diseño: **el índice NO duplica `status`**. Las reglas leen `pacientes/{pacienteId}.status` en el momento de publicar. Así no hay estado denormalizado que sincronizar y es imposible que índice y paciente discrepen en el estado. El índice solo resuelve «pid → paciente».

### 2.2 Propiedades exigidas y cómo se cumplen

| Exigencia | Mecanismo | Estado |
|---|---|---|
| **Unicidad de pid** | El pid es el **id del documento**: dos pacientes con el mismo pid colisionan. `create` solo si `!exists`; `update`/`delete` = `false` → inmutable. | [PEND] |
| **Correspondencia segura** | `create` del índice exige `getAfter(pacientes/pacienteId).pid == pid` y que ese paciente **no tuviera pid antes** (mismo patrón que el contador `config/aliasPacientes`). | [PEND] |
| **Creación atómica con la asignación** | `asegurarIdentidadPaciente` añade `tx.set(índice)` a la transacción que ya escribe contador + paciente. La regla `primeraAsignacion` exige además `existsAfter(índice)` y `getAfter(índice).pacienteId == id`. O se crean los tres o ninguno. | [PEND] |
| **Sin permisos indebidos** | `get`: solo `esClinico()`; `list`: `false`; escritura: solo vía asignación. Un anónimo (Quest) **no** lee el índice. | [PEND] |
| **Activo en reglas** | Ver §2.4. | [PEND] |

### 2.3 Compatibilidad con pacientes antiguos

- Sin pid (legados): no están en el índice; lo reciben al asignar identidad (perezoso), y el índice se crea en ese mismo commit.
- Con pid pero sin índice (asignados antes de este cambio): **bloqueados al publicar (falla cerrado)** hasta el backfill (§5). Es el comportamiento seguro deliberado.
- No hay datos clínicos reales en Firebase (restricción vigente), por lo que el riesgo real hoy es de datos sintéticos/emulador.

### 2.4 Regla de publicación (`sesiones_registro` create)

Añadir a `regNuevoOk`:

```
&& exists(/pacientesPorPid/$(d.patientId))
&& get(/pacientesPorPid/$(d.patientId)).data.pacienteId  → P
&& get(/pacientes/$(P)).data.pid == d.patientId          // coherencia pid ↔ paciente
&& get(/pacientes/$(P)).data.status == 'activo'          // bloquea inactivo Y archivado
&& get(/pacientes/$(P)).data.alias == d.patientAlias     // el alias del registro es el real
```

Efecto: **el servidor impide publicar para inactivos y archivados**, cerrando el hueco que hoy documenta el README (hueco 2) y el plan de Codex. Un cliente web que se salte la guarda ya no basta.

### 2.5 Presupuesto de accesos (a verificar con emulador, no asumido)

Publicación actual: 7 documentos distintos en el batch (cabecera de reglas). Con la regla nueva: + índice + paciente = **9** (≤ 20 por batch). Por evaluación (límite 10): `usuarios/uid`, `dispositivos/X`, `getAfter(current)`, índice, paciente = 5. Holgado, pero **[HIP]**: se medirá con prueba que publique en el caso peor (con `vencida` anterior) y con la regla de asignación (usuarios, paciente, contador, índice).

---

## 3. Riesgos de concurrencia

| # | Escenario | Riesgo | Mitigación propuesta | Estado |
|---|---|---|---|---|
| C-1 | Publicar y archivar a la vez | Si la publicación valida «activo» y el archivado commitea después sin ver la nueva `current`, queda una pending de un archivado | Orden A: archivado antes → la regla deniega (seguro). Orden B: publicación antes → el archivado debe *ver* la nueva pending. **[HIP]**: si el SDK solo protege con precondición lo que escribe (hueco 4 ya documentado), hay ventana. Mitigación candidata: que el batch de publicación **toque el documento del índice** (campo `ultimaPublicacionEn`) y que el archivado lo **lea y escriba** en su transacción → conflicto de precondición → reintento que ya ve la pending. Requiere permitir `update` acotado del índice. | [PEND] diseño + prueba determinista (intercalar con `Proxy`, como en QA fase 4 (b)) |
| C-2 | Dos asignaciones de identidad simultáneas | Mismo pid o alias duplicado | Ya cubierto por contador monótono; el índice añade unicidad por id de documento | contador [P]; índice [PEND] |
| C-3 | Dos pestañas asignan al mismo paciente | Índice duplicado | `create` con `!exists` + lectura previa idempotente | [PEND] |
| C-4 | Inactivar mientras la Quest inicia | pending→running a mitad | Política conservadora: si se vio `running` → bloquea; si inicia después de la lectura, el commit puede fallar y reintentar (misma incógnita que C-1) | [PEND] |
| C-5 | Dispositivo vinculado entre listado y commit | No se procesa | Hueco 3 ya documentado; Q-1 lo cubriría | conocido |

Regla de método: ninguna de estas mitigaciones se declarará validada sin su prueba. Donde el emulador serialice y no pueda reproducir la carrera, se documentará como **no demostrada**.

---

## 4. Pruebas previstas

**Reglas (`tests/rules`)**
- Índice: create con paciente coherente OK; create sin asignación simultánea denegado; pid duplicado denegado; update/delete denegados; pid distinto al del paciente denegado; anónimo no lee; clínico sin rol no lee; `list` denegado.
- Asignación: sin índice denegada; índice a otro paciente denegado; contador y paciente coherentes.
- Publicación: paciente `activo` OK; `inactivo` denegado; `archivado` denegado; pid sin índice denegado; índice apuntando a paciente con otro pid denegado; alias distinto denegado.
- Transición `activo⇄inactivo`: solo `status`+`updatedAt`; edición genérica con cambio de `status` denegada; archivado sigue inmutable.
- Presupuesto: publicación en el peor caso no supera límites.

**Emulador (`tests/emulator`)**
- `desactivarPaciente`: cancela pending, bloquea running/cancel_requested, falla cerrado, caché/offline, conflicto de pid, atomicidad (mismos patrones que archivado).
- Asignación: tres documentos o ninguno; reintento tras resultado desconocido sin duplicar.
- C-1 determinista (intercalado controlado) en ambos órdenes.
- Regresión: las 376 + 315 actuales.

**Migración**: backfill en emulador con datos sintéticos: idempotencia (ejecutar 2 veces), colisión detectada sin sobrescritura, `--dry-run` sin escrituras.

---

## 5. Plan de migración (nada se ejecuta contra Firebase real)

1. Script Admin SDK `scripts/backfill-pacientes-por-pid.mjs`, **`--dry-run` por defecto**; `--apply` exige además `--project` explícito y rechaza cualquier proyecto que no sea `demo-*` salvo bandera expresa del autor.
2. Para cada `pacientes/*` con pid válido: `create()` del índice (falla si existe). Si ya existe: comprobar `pacienteId` igual → *saltado*; distinto → **colisión: se informa y se detiene ese paciente, nunca se sobrescribe**.
3. Informe final: creados / saltados / colisiones / sin pid / pid inválido.
4. Orden de despliegue (cuando el autor lo decida): backfill → reglas → cliente. Las reglas nuevas fallan cerrado ante índice ausente, de modo que un orden incorrecto bloquea publicar en vez de abrir un hueco.
5. Reversible: el índice es aditivo; revertir = retirar reglas nuevas (el índice sobrante no afecta a las antiguas).

---

## 6. Dependencias y coordinación con Codex (`agent/codex/pr6-godot`)

- **El contrato de la Quest no cambia**: mismas rutas (`dispositivos/{uid}/sesion_activa/current`, `sesiones_registro`, `sesiones/{sid}`), mismos campos, mismos estados; sigue recibiendo el pid opaco. El índice es invisible para la Quest (no lo lee).
- **Efecto observable:** con las reglas nuevas, la **publicación** (web) puede ser denegada para inactivos/archivados. A la Quest no le afecta; sí a las pruebas de Codex que publiquen desde el emulador con pacientes sintéticos: deberán sembrar índice (o usar `asegurarIdentidadPaciente`). Se les entregará un helper de siembra cuando exista.
- **Única incompatibilidad potencial:** Q-1 (403 al iniciar). Se presenta y **no** se aplica sin acuerdo.
- No se tocan archivos ni ramas de Codex.

---

## 7. Decisiones que necesito del autor

- **D-1** Aprobar la política de §1.2 (solo `activo` recibe sesiones; `desactivarPaciente` atómico; el formulario no cambia `status`).
- **D-2** Aprobar el esquema de §2.1 (índice sin estado duplicado) frente a la alternativa con `status` espejado (más barata en lecturas, pero exige mantener ambos sincronizados y abre más ventanas de inconsistencia). **Recomendación: sin espejo.**
- **D-3** Q-1: ¿incluir «no iniciar sesiones de paciente no activo» en servidor? Mejora la seguridad, pero toca el contrato de errores de la Quest. **Recomendación: aplazar a una iteración posterior acordada con Codex.**
- **D-4** Mitigación de C-1 (escribir `ultimaPublicacionEn` en el índice): ¿aceptas un `update` acotado del índice, o prefieres documentar la ventana como límite conocido hasta tener backend (Cloud Functions)?
- **D-5** Aislamiento por clínica (D1): el índice es **global**, igual que `config/aliasPacientes` y la lectura de pacientes (`esClinico()` ve todos). Esto **no resuelve D1**. Cuando se diseñe, el índice pasaría a `clinicas/{id}/pacientesPorPid/{pid}`; el diseño actual no lo impide, pero tampoco lo anticipa. Hasta entonces, **solo datos sintéticos**.

## 8. Orden de implementación propuesto (tras aprobación, un especialista cada vez)

1. Mateo: reglas del índice + asignación (rama `feat/…`), pruebas de reglas. 2. Elena: ejecución independiente. 3. Hugo: revisión. 4. Mateo: `desactivarPaciente` + cambios de formulario. 5. Mateo: backfill con pruebas. 6. Conexión de la UI de PR6 (`publicarSesionEnDispositivo`) cuando el contrato esté validado con Codex.
