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

**Conclusión:** nunca aparece 404 en una escritura de la Quest. «Registro inexistente» es indistinguible por el código de un 403 de política. La fila «404 = registro inexistente» de la propuesta era errónea y se corrige.

### 1.2 Inicio `pending → running` (REST, reglas actuales frente a Opción B)
| Escenario | Actuales | Opción B |
|---|---|---|
| paciente activo | 200 | 200 |
| inactivo / archivado / sin índice / alias distinto | **200** (hueco) | 403 |
| sesión cancelada / ya running / vencida (sigue pending) | 403 | 403 |
| dispositivo revocado / sin_vincular | 403 | 403 |
| `current` apunta a otro sid / no hay `current` | 403 | 403 |
| cuerpo sin `REQUEST_TIME` | 403 | 403 |

Con las reglas actuales la Quest **inicia** la sesión de un paciente inactivo o archivado (hueco confirmado). La Opción B lo cierra y no cambia ningún otro resultado.

### 1.3 Presupuesto de accesos (límite 10 documentos por evaluación), por relleno con documentos extra
- Reglas actuales: consumen **2 de 10** (dispositivo + `current`).
- Opción B: consumen **6 de 10** (caben 4 extra). **Mi estimación anterior «~4» era errónea.** Holgura 4: aceptable, pero cualquier regla futura que sume documentos al inicio debe re-medirse.

### 1.4 Qué puede leer la Quest (reglas actuales)
| Lectura | Vinculada | Cancelada | Revocada | Sin vincular |
|---|---|---|---|---|
| `dispositivos/{yo}` | 200 | 200 | **200** | **200** |
| `sesion_activa/current` | 200 | 200 | 403 | 403 |
| `sesiones_registro/{sid}` | 200 | 200 (muestra `cancelled`) | 403 | 403 |
| `dispositivos/{otro}`, `pacientes/*`, `pacientesPorPid/*` | 403 | 403 | 403 | 403 |

- **Posible:** distinguir «desvinculado» (`GET dispositivos/{yo}` → `estado`), «cancelada», «ya running/terminada» y «sustituida» (leyendo `current` y el registro) **solo mientras esté vinculada**.
- **Imposible por las reglas:** saber el estado del paciente o del índice. «Paciente no activo» solo se deduce **por eliminación** tras un diagnóstico limpio y un control positivo.
- **Hora del servidor:** el emulador **no envía cabecera `Date`** (null). `documents:batchGet` sí devuelve `readTime`. **Recomendación: usar `readTime` de un `batchGet` de `dispositivos/{yo}` (siempre legible) y no la cabecera `Date`.** Verificado solo en emulador.

### 1.5 Carrera inicio vs cancelación (12 rondas concurrentes, REST)
Gana el inicio 9, gana la cancelación 3, **incoherentes 0**: exactamente uno gana y el estado final coincide. Las carreras desactivar/archivar frente a publicar e iniciar ya están cubiertas por las pruebas `CARRERA` (emulador) y el resultado es el mismo.
**Diseño de las carreras restantes (no ejecutadas aún con la Opción B, porque requiere aplicar la regla):** (a) inicio vs desactivación con la `pending` en un dispositivo no listado por la web; (b) inicio durante una desactivación que se reintenta; (c) cancelación manual + desactivación + inicio simultáneos. Invariante: no puede quedar `running` si el paciente quedó `inactivo` por una desactivación que se declaró completada.

## 2. Recomendación definitiva D-3

**Adoptar la Opción B** (añadir `pidPublicable(resource.data.patientId, resource.data.patientAlias)` a la rama de inicio), condicionada a que Codex implemente el diagnóstico. Razones: es el único mecanismo que cierra el hueco confirmado en servidor (incluidos dispositivos de otros clínicos), cuesta 4 accesos más (6/10), no cambia rutas, campos ni estados, y no altera el resultado de ningún otro caso.
Hasta que Codex lo acepte y lo pruebe en su emulador: **no se aplica** (Opción A vigente).

**Riesgos de B:** (1) un 403 sin diagnóstico se puede leer como «vínculo perdido»; (2) un bug del cliente (cuerpo mal formado) también da 403 y quedaría oculto: exige control positivo; (3) pacientes con pid anterior al índice dejan de poder iniciar sesiones ya publicadas hasta el backfill; (4) la conclusión «paciente no activo» es por eliminación.

## 3. Cambios mínimos que necesita Codex
1. Iniciar **siempre con `:commit`** y `iniciadaEn` = transform `REQUEST_TIME` (el PATCH plano nunca puede cumplir la regla).
2. **No tratar un 403 como desvinculación.** Ante 403: `GET dispositivos/{yo}`; solo `estado != 'vinculado'` es desvinculación. Con vínculo intacto, leer `current` y el registro (si da 403 entre medias, repetir desde el GET de dispositivo una vez).
3. **No esperar 404** para «registro inexistente»: llegará como 403; el diagnóstico (registro 404 en el GET) lo resuelve.
4. Hora del servidor: `readTime` de `batchGet` (no cabecera `Date`).
5. Marcador local `intentando_iniciar:{sid}` antes de enviar el commit (resultado desconocido tras timeout), a validar con ellos.
6. Test de control positivo en su emulador: un inicio bien formado de una sesión válida **debe** devolver 200 antes de interpretar ningún 403 como «paciente no activo».
7. Mensaje neutro al usuario; sin revelar el estado clínico.

**Cambio de la web si se acuerda (no aplicado):** una condición en la regla de inicio, pruebas de reglas para los escenarios de §1.2 y re-medir el presupuesto (esperado 6/10).
