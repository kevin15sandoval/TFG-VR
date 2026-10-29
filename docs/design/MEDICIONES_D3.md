# Mediciones D-3 y recomendación final (emulador, sin cambios en reglas ni contrato)

Estado: **resultados observados en emulador local aislado** (Auth 19099, Firestore 18080, proyecto `demo-tfg-vr`, datos sintéticos, REST puro con token anónimo REAL como la Quest). Variantes de reglas cargadas **en memoria**;
`firestore.rules.next` NO se ha modificado. Reproducible con `Plataforma_Clinica/scripts/medir-d3-emulador.mjs`. **No probado en Firebase real ni en Quest 3.** Confirmación independiente: ver el informe de QA al final.

## 1. Resultados

### 1.1 Escritura sobre un documento inexistente
| Caso | Resultado |
|---|---|
| commit con `REQUEST_TIME`, sin precondición | **403** |
| mismo, con `currentDocument.exists=true` | **403** |
| PATCH plano `{status}` | **403** |
| commit sobre sid inexistente sin `current` / sobre sid ajeno | **403** |
| PATCH plano con `iniciadaEn` = hora del cliente (doc válido) | **403** (la Quest debe usar `:commit` con transform `REQUEST_TIME`) |
| Servidor inaccesible | excepción de red, **sin código HTTP** |

**Conclusión (medida en emulador; en Firebase real podría diferir):** no aparece 404 en una escritura de la Quest. Codex debe tratar también un 404 como «registro ausente». «Registro inexistente» es indistinguible por el código de un 403 de política. La fila «404 = registro inexistente» de la propuesta era errónea y se corrige.

### 1.2 Inicio `pending → running` (REST, reglas actuales frente a Opción B)
| Escenario | Actuales | Opción B |
|---|---|---|
| paciente activo | 200 | 200 |
| inactivo / archivado / sin índice / alias distinto | **200** (hueco) | 403 |
| sesión cancelada / ya running / vencida (sigue pending) | 403 | 403 |
| dispositivo revocado / sin_vincular | 403 | 403 |
| `current` apunta a otro sid / no hay `current` | 403 | 403 |
| cuerpo sin `REQUEST_TIME` | 403 | 403 |

**Cierre de una sesión ya `running` bajo B: NO medido**; por lectura de reglas la rama de cierre no usa `pidPublicable` (una sesión en curso cierra con normalidad aunque el paciente se desactive). Debe cubrirlo una prueba de reglas antes de aplicar B.

Con las reglas actuales la Quest **inicia** la sesión de un paciente inactivo o archivado (hueco confirmado). La Opción B lo cierra y no cambia ningún otro resultado.

### 1.3 Presupuesto de accesos (límite 10 documentos por evaluación), por relleno con documentos extra
- Reglas actuales: consumen **2 de 10** (dispositivo + `current`).
- Opción B: consumen **6 de 10** (caben 4 extra), **medido en emulador**. Por lectura de reglas B añade solo 2 documentos distintos (índice y paciente) y esperaba 4/10; el 6 no está explicado (probablemente el emulador cuenta por llamada, `exists`+`get`, y no por documento distinto), por lo que en producción **probablemente sobrestima** (conservador), sin demostrarlo. Mi estimación anterior «~4» era errónea. Holgura 4 en emulador: aceptable, pero cualquier regla futura que sume documentos al inicio debe re-medirse.

### 1.4 Qué puede leer la Quest (reglas actuales)
| Lectura | Vinculada | Cancelada | Revocada | Sin vincular |
|---|---|---|---|---|
| `dispositivos/{yo}` | 200 | 200 | **200** | **200** |
| `sesion_activa/current` | 200 | 200 | 403 | 403 |
| `sesiones_registro/{sid}` | 200 | 200 (muestra `cancelled`) | 403 | 403 |
| `dispositivos/{otro}`, `pacientes/*`, `pacientesPorPid/*` | 403 | 403 | 403 | 403 |

- **Posible:** distinguir «desvinculado» (`GET dispositivos/{yo}` → `estado`), «cancelada», «ya running/terminada» y «sustituida» (leyendo `current` y el registro) **solo mientras esté vinculada**.
- **Imposible por las reglas actuales:** saber el estado del paciente o del índice. «Paciente no activo» solo se deduce **por eliminación** tras un diagnóstico limpio y un control positivo.
- **Hora del servidor:** el emulador **no envía cabecera `Date`** (null). `documents:batchGet` sí devuelve `readTime`. **Recomendación: usar `readTime` de un `batchGet` de `dispositivos/{yo}` (siempre legible) y no la cabecera `Date`.** Verificado solo en emulador.

### 1.5 Carrera inicio vs cancelación (12 rondas concurrentes, REST)
Gana el inicio 9, gana la cancelación 3, **incoherentes 0**: exactamente uno gana y el estado final coincide. Es un emulador que evalúa las reglas de forma serializada: no dice nada del servicio real, y esta carrera no involucra a B. Las carreras desactivar/archivar frente a publicar e iniciar ya están cubiertas por las pruebas `CARRERA` (emulador) y el resultado es el mismo.
**Diseño de las carreras restantes (no ejecutadas aún con la Opción B, porque requiere aplicar la regla):** (a) inicio vs desactivación con la `pending` en un dispositivo no listado por la web; (b) inicio durante una desactivación que se reintenta; (c) cancelación manual + desactivación + inicio simultáneos. Invariante: no puede quedar `running` si el paciente quedó `inactivo` por una desactivación que se declaró completada.

### 1.6 Confirmación independiente (Elena, método propio, puertos 29099/28080, HEAD 4c56468)
Todas las cifras de §1.1–§1.5 **coinciden** (403 en inexistente, 200→403 con B en inactivo/archivado/sin índice/alias, 2/10 y 6/10, lecturas de la Quest, `Date` nulo, `readTime` presente; carrera 20 rondas: 17/3/0 incoherentes).
- **Desglose del consumo** (medido por separado): `exists(X)` y `get(X)` del mismo documento cuentan **por separado**; `get` y `getAfter` del mismo documento **no suman**. `pidPublicable` cuesta **4** (idx exists, idx get, pac exists, pac get) → 2 + 4 = 6. Esto explica el 6.
- **Hallazgo nuevo — oráculo por precondición (solo emulador):** la Quest puede enviar un inicio bien formado con `currentDocument.updateTime` falso (no modifica nada). Con reglas actuales siempre da 400 `FAILED_PRECONDITION`. Con **Opción B**: paciente activo → 400; inactivo/archivado/sin índice/alias distinto → **403**. Es decir, bajo B la Quest puede averiguar, sin gastar la sesión, si el paciente de **su propia** sesión pendiente está activo. Alcance limitado (su propio pid, que ya conoce; sin identidad clínica). No se sabe si Firestore real evalúa reglas antes que la precondición. **Matiz:** la frase «la Quest no puede saber el estado del paciente» no es exacta bajo B; decisión del autor si es aceptable (a juicio de QA, riesgo bajo) y probar en Firebase real.
- No lo medido: carreras desactivación/archivado frente a inicio **con B**; el GET del registro inexistente (404) es inferencia.

## 2. Recomendación definitiva D-3

**Adoptar la Opción B** (añadir `pidPublicable(resource.data.patientId, resource.data.patientAlias)` a la rama de inicio), condicionada a que Codex implemente el diagnóstico. Razones: es el único mecanismo que cierra el hueco confirmado en servidor (incluidos dispositivos de otros clínicos), cuesta 4 accesos más (6/10), no cambia rutas, campos ni estados, y no altera el resultado de ningún otro caso.
Hasta que Codex lo acepte y lo pruebe en su emulador: **no se aplica** (Opción A vigente).

**Riesgos de B:** (0) mientras no exista D1, cualquier clínico puede desactivar o archivar un paciente y así impedir iniciar sus `pending` (por diseño; el archivado es irreversible); (0b) con B la Quest infiere por 200/403 si SU paciente está activo (fuga mínima, solo de su propio pid); (1) un 403 sin diagnóstico se puede leer como «vínculo perdido»; (2) un bug del cliente (cuerpo mal formado) también da 403 y quedaría oculto: exige control positivo; (3) solo las `pending` publicadas ANTES de desplegar la Fase 5 para pacientes sin índice dejarían de iniciar (duran como máximo 1 h; riesgo menor); (4) la conclusión «paciente no activo» es por eliminación.

## 3. Cambios mínimos que necesita Codex
1. Iniciar **siempre con `:commit`** y `iniciadaEn` = transform `REQUEST_TIME` (el PATCH plano nunca puede cumplir la regla).
2. **No tratar un 403 como desvinculación.** Ante 403: `GET dispositivos/{yo}`; solo `estado != 'vinculado'` es desvinculación. Con vínculo intacto, leer `current` y el registro (si da 403 entre medias, repetir desde el GET de dispositivo una vez).
3. **No esperar 404** para «registro inexistente»: llegará como 403; el diagnóstico (registro 404 en el GET) lo resuelve.
4. Hora del servidor: `readTime` de `batchGet` (no cabecera `Date`).
5. Marcador local `intentando_iniciar:{sid}` antes de enviar el commit (resultado desconocido tras timeout), a validar con ellos.
6. Test de control positivo en su emulador: un inicio bien formado de una sesión válida **debe** devolver 200 antes de interpretar ningún 403 como «paciente no activo».
7. Mensaje neutro al usuario; sin revelar el estado clínico. El log local del cuerpo enviado **no debe incluir `patientAlias` ni `patientId`**.
8. Diagnóstico con tope de reintentos (p. ej. 3) en cada paso; sin bucles.
9. Nota de consistencia: `CONTRATO_WEB_QUEST.md` dice «403/404 en el GET de dispositivo → vínculo perdido» y esta propuesta dice «no desvincular»; se unificará al actualizar el contrato tras la confirmación de Codex.

**Cambio de la web si se acuerda (no aplicado):** una condición en la regla de inicio, pruebas de reglas para los escenarios de §1.2 y re-medir el presupuesto (esperado 6/10).

## 4. Oráculo 400/403: análisis, cotas probadas y recomendación (Opción B aprobada solo como objetivo de desarrollo, NO para despliegue)
Estudio de Hugo (lectura de reglas) + pruebas de emulador `tests/emulator/d3-opcion-b.test.mjs` (27/27; la variante B se carga en memoria y se restaura la regla real; `firestore.rules.next` NO se modifica).

**Tesis (confirmada):** el bit es **inherente** a cualquier regla que dependa del estado del paciente, y **más débil de lo que parecía**: la Quest ya obtiene el mismo bit con el inicio real (200 = activo, 403 = no). La sonda con precondición falsa solo añade «saberlo sin consumir la sesión». Cancelar la pendiente tampoco lo evita (la Quest lee `cancelled`). No se puede ocultar con reglas.
**Cotas demostradas en emulador:** 1 bit y solo del paciente de SU sesión pendiente (la Quest no puede crear registros ni cambiar `patientId`/alias); inactivo, archivado, sin índice y alias distinto dan el mismo 403 con el **mismo cuerpo de error completo** (COTA 6); fuera de `pending` el resultado no depende del paciente (COTA 2); no lee pacientes ni índice (COTA 4); revocada, 403 con cualquier paciente (COTA 5); 50 sondas seguidas no alteran el registro (COTA 7).
**Matiz que faltaba:** la sonda es **repetible** mientras la pendiente esté viva (20 min en el cliente; tope 1 h en la regla): es un canal de cambios de estado en tiempo real de ese paciente, aún de 1 bit. Riesgo económico (lecturas de reglas) bajo y no medido.
**Carrera inicio vs desactivación (Opción B, 15 rondas):** nunca un inicio posterior a la desactivación; si el inicio pierde, 403 y la sesión sigue `pending`. Solo emulador (serializado). Un paciente reactivado puede volver a iniciar una pendiente no cancelada (decisión pendiente).

**Alternativas.** Viables: (1) **Opción B** (la de referencia); (2) **B + reducir el tope de vigencia de la pendiente en la regla** (hoy 1 h; el cliente ya usa 20 min y su máximo es 55 min → habría que bajar ambos, p. ej. a 30 y 25 min): recorta la ventana de la sonda y de cualquier pendiente huérfana a coste casi nulo. **NO aplicado**: cambia una regla de publicación y un tope del cliente; requiere acuerdo; (3) **barrido de pendientes propias de pacientes no activos** al abrir Dispositivos VR (higiene, sin cambio de reglas; no es garantía ni cubre Quest de otros clínicos). Inviables: ocultar el bit con reglas; marcar la pendiente desde la web (no alcanza dispositivos ajenos); denormalizar flags o índice inverso (rutas/campos nuevos y sigue sin poder escribir en dispositivos ajenos); Cloud Functions (el proyecto es sin backend).

**Para Codex (sin cambiar rutas, campos ni estados):** la Quest **no debe** desvincular, borrar identidad ni cerrar sesión por un 403 de inicio; **no debe** hacer comprobaciones previas («pre-flight») ni sondeos periódicos con precondición falsa; **debe** iniciar solo con `:commit`+`REQUEST_TIME`, diagnosticar tras un 403 real con las lecturas permitidas (referencia ejecutable en `d3-opcion-b.test.mjs`, función `diagnosticarFalloInicio`), y tener un control positivo. Límite conocido: un cuerpo mal formado se ve como «no iniciable».
**No medido:** cierre de una sesión `running` de un paciente desactivado/archivado bajo B; latencias entre clases; comportamiento en Firebase real (orden reglas/precondición, presupuesto, serialización de carreras); Quest 3 física.
