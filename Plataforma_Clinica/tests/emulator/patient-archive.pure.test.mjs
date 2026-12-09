// PR5c-3c - Pruebas PURAS (sin emulador) de resolución de identidades y reglas de archivado en app/domain/patientIdentity.ts.
// Casos: 1 pacientes antiguos (patientId = id de Firestore), 2 nuevos (pid), 3 identificadores vacíos/inexistentes,
// 4 asociaciones ambiguas/duplicadas (se DETECTAN, nunca se resuelven por aproximación), 5 archivados conservados,
// 7 un archivado no puede recibir sesiones nuevas. Datos SINTÉTICOS.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const I = await import(pathToFileURL(join(root, 'app', 'domain', 'patientIdentity.ts')).href);

const PID1 = 'pidxxxxxxxxxxxxxxxxx01';
const PID2 = 'pidxxxxxxxxxxxxxxxxx02';
const PID3 = 'pidxxxxxxxxxxxxxxxxx03';
const P = (id, pid, extra = {}) => ({ id, name: `PACIENTE-SINTETICO-${id}`, status: 'activo', ...(pid ? { pid, alias: 'P-001' } : {}), ...extra });

describe('resolverIdentificadorSesion: casos básicos', () => {
  const antiguo = P('docAntiguoAAAAAAAAAA');
  const nuevo = P('docNuevoBBBBBBBBBBB', PID1);
  const lista = [antiguo, nuevo, P('docOtroCCCCCCCCCCCC', PID2)];

  it('1. paciente ANTIGUO: patientId = id de Firestore -> tipo legado (sin migrar)', () => {
    const r = I.resolverIdentificadorSesion(lista, 'docAntiguoAAAAAAAAAA');
    assert.equal(r.tipo, 'legado');
    assert.equal(r.paciente, antiguo);
  });
  it('1b. un paciente con pid también se resuelve por su id de Firestore (sesiones antiguas suyas)', () => {
    const r = I.resolverIdentificadorSesion(lista, 'docNuevoBBBBBBBBBBB');
    assert.equal(r.tipo, 'legado');
    assert.equal(r.paciente, nuevo);
  });
  it('2. paciente NUEVO: patientId = pid -> tipo pid', () => {
    const r = I.resolverIdentificadorSesion(lista, PID1);
    assert.equal(r.tipo, 'pid');
    assert.equal(r.paciente, nuevo);
  });
  it('3. identificadores vacíos o ausentes -> tipo vacio', () => {
    for (const v of [undefined, null, '', ]) assert.equal(I.resolverIdentificadorSesion(lista, v).tipo, 'vacio', String(v));
  });
  it('3b. inexistentes, mal formados o no string -> tipo inexistente (sin recorte ni mayúsculas/minúsculas)', () => {
    for (const v of ['nadie', PID3, ' ' + PID1, PID1 + ' ', PID1.toUpperCase(), 'docantiguoaaaaaaaaaa', 42, {}, ' ']) {
      assert.equal(I.resolverIdentificadorSesion(lista, v).tipo, 'inexistente', JSON.stringify(v));
    }
  });
  it('3c. lista de pacientes vacía: cualquier identificador no vacío es inexistente', () => {
    assert.equal(I.resolverIdentificadorSesion([], PID1).tipo, 'inexistente');
    assert.equal(I.resolverIdentificadorSesion([], '').tipo, 'vacio');
  });
  it('3d. un pid mal formado en el paciente no se indexa (no hay coincidencia por aproximación)', () => {
    const l = [P('x1', 'corto')];
    assert.equal(I.resolverIdentificadorSesion(l, 'corto').tipo, 'inexistente');
  });
});

describe('4. ambigüedad: se detecta y se trata explícitamente', () => {
  it('dos pacientes con el MISMO pid -> ambiguo (pid_duplicado) con ambos candidatos; no gana ninguno', () => {
    const a = P('a1', PID1), b = P('b1', PID1);
    const r = I.resolverIdentificadorSesion([a, P('c1', PID2), b], PID1);
    assert.equal(r.tipo, 'ambiguo');
    assert.equal(r.motivo, 'pid_duplicado');
    assert.deepEqual(r.candidatos.map((p) => p.id).sort(), ['a1', 'b1']);
  });
  it('el pid de un paciente coincide con el id de Firestore de OTRO -> ambiguo (pid_e_id_coinciden)', () => {
    const a = P('a1', PID1);
    const b = P(PID1);                                                   // otro paciente cuyo id de Firestore es ese texto
    const r = I.resolverIdentificadorSesion([a, b], PID1);
    assert.equal(r.tipo, 'ambiguo');
    assert.equal(r.motivo, 'pid_e_id_coinciden');
    assert.equal(r.candidatos.length, 2);
  });
  it('mismo id de Firestore repetido en la lista -> ambiguo (id_duplicado)', () => {
    const r = I.resolverIdentificadorSesion([P('dup'), P('dup')], 'dup');
    assert.equal(r.tipo, 'ambiguo');
    assert.equal(r.motivo, 'id_duplicado');
  });
  it('un paciente cuyo pid es SU PROPIO id no es ambiguo (un solo candidato)', () => {
    const a = P(PID1, PID1);
    const r = I.resolverIdentificadorSesion([a], PID1);
    assert.equal(r.tipo, 'pid');
    assert.equal(r.paciente, a);
  });
  it('la ambigüedad también afecta a ARCHIVADOS: dos pacientes (uno archivado) con el mismo pid -> ambiguo', () => {
    const r = I.resolverIdentificadorSesion([P('a1', PID1), P('b1', PID1, { status: 'archivado' })], PID1);
    assert.equal(r.tipo, 'ambiguo');
  });
  it('detectarPidsAmbiguos lista solo los pids repetidos', () => {
    const m = I.detectarPidsAmbiguos([P('a1', PID1), P('b1', PID1), P('c1', PID2), P('d1')]);
    assert.deepEqual([...m.keys()], [PID1]);
    assert.equal(m.get(PID1).length, 2);
  });
  it('construirMapaPidAPaciente EXCLUYE los pids ambiguos (antes: gana el último en silencio)', () => {
    const m = I.construirMapaPidAPaciente([P('a1', PID1), P('b1', PID1), P('c1', PID2)]);
    assert.deepEqual([...m.keys()], [PID2]);
  });
  it('resolverPacientePorPid devuelve null ante un pid ambiguo (no elige el primero)', () => {
    assert.equal(I.resolverPacientePorPid([P('a1', PID1), P('b1', PID1)], PID1), null);
    assert.equal(I.resolverPacientePorPid([P('a1', PID1), P('c1', PID2)], PID1).id, 'a1');
  });
});

describe('reescribirPatientId con ambigüedad y reescribirSesiones', () => {
  const lista = [P('doc1', PID1), P('doc2', PID2), P('dupA', PID3), P('dupB', PID3)];
  const mapa = I.construirMapaPidAPaciente(lista);
  const amb = I.detectarPidsAmbiguos(lista);

  it('pid ambiguo: NO se reescribe; copia marcada identidadAmbigua con el patientId original', () => {
    const s = Object.freeze({ id: 's1', patientId: PID3, score: 5 });
    const r = I.reescribirPatientId(s, mapa, amb);
    assert.notEqual(r, s);
    assert.equal(r.patientId, PID3);
    assert.equal(r.identidadAmbigua, true);
    assert.equal(r.patientIdPid, undefined);
  });
  it('sin el tercer parámetro el comportamiento anterior no cambia (pid conocido -> id; desconocido -> misma sesión)', () => {
    assert.equal(I.reescribirPatientId({ patientId: PID1 }, mapa).patientId, 'doc1');
    const s = { patientId: PID3 };
    assert.equal(I.reescribirPatientId(s, mapa), s);
  });
  it('reescribirSesiones mezcla antiguas, nuevas, vacías, inexistentes y ambiguas SIN adivinar nada', () => {
    const ses = [
      { id: 'a', patientId: 'doc1' },                                   // antigua
      { id: 'b', patientId: PID2 },                                     // nueva
      { id: 'c' },                                                      // sin patientId
      { id: 'd', patientId: 'zzz' },                                    // inexistente
      { id: 'e', patientId: PID3 },                                     // ambigua
    ];
    const out = I.reescribirSesiones(ses, lista);
    assert.equal(out.length, 5);
    assert.equal(out[0], ses[0]);                                       // intacta (misma referencia)
    assert.deepEqual(out[1], { id: 'b', patientId: 'doc2', patientIdPid: PID2 });
    assert.equal(out[2], ses[2]);
    assert.equal(out[3], ses[3]);
    assert.equal(out[4].identidadAmbigua, true);
    assert.equal(out[4].patientId, '', 'queda sin asignar (ya no conserva un identificador que otro paciente pueda reclamar)');
    assert.equal(out[4].patientIdAmbiguo, PID3);
    assert.equal(ses[1].patientId, PID2, 'no muta el original');
  });
  it('reescribirSesiones: pid_e_id_coinciden tampoco se resuelve; queda marcada', () => {
    const l = [P('a1', PID1), P(PID1)];
    const out = I.reescribirSesiones([{ id: 'x', patientId: PID1 }], l);
    assert.equal(out[0].identidadAmbigua, true);
    assert.equal(out[0].patientId, '');
    assert.equal(out[0].patientIdAmbiguo, PID1);
  });
});

describe('5. archivados: se conservan para historial y resultados', () => {
  const arch = P('docArch', PID1, { status: 'archivado', archivadoEn: 1, archivadoPor: 'u1' });
  const lista = [arch, P('docAct', PID2)];
  it('un archivado se resuelve igual por pid y por id (la identidad no se pierde al archivar)', () => {
    assert.equal(I.resolverIdentificadorSesion(lista, PID1).paciente, arch);
    assert.equal(I.resolverIdentificadorSesion(lista, 'docArch').paciente, arch);
    assert.equal(I.resolverPacientePorPid(lista, PID1), arch);
  });
  it('las sesiones de un archivado se reescriben a su id (siguen apareciendo en su historial)', () => {
    const out = I.reescribirSesiones([{ id: 's', patientId: PID1 }], lista);
    assert.equal(out[0].patientId, 'docArch');
  });
  it('pacienteArchivado distingue activo, inactivo y archivado', () => {
    assert.equal(I.pacienteArchivado(arch), true);
    assert.equal(I.pacienteArchivado(P('x')), false);
    assert.equal(I.pacienteArchivado({ status: 'inactivo' }), false);
    assert.equal(I.pacienteArchivado(null), false);
    assert.equal(I.pacienteArchivado(undefined), false);
  });
});

describe('7. un archivado no puede recibir sesiones nuevas (servicio)', () => {
  const arch = P('docArch', PID1, { status: 'archivado', alias: 'P-007' });
  it('identificadorParaQuest lanza paciente_archivado aunque tenga pid y alias válidos', () => {
    assert.throws(() => I.identificadorParaQuest(arch), (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_archivado');
  });
  it('identificadorParaQuest funciona para activos y rechaza inactivos (Fase 5: solo activos reciben sesiones)', () => {
    assert.deepEqual(I.identificadorParaQuest(P('x', PID1, { alias: 'P-007' })), { patientId: PID1, patientAlias: 'P-007' });
    assert.throws(() => I.identificadorParaQuest({ pid: PID1, alias: 'P-007', status: 'inactivo' }),
      (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_inactivo');
  });
  it('exigirPacienteActivo: SOLO deja pasar a activo; archivado, inactivo, sin estado, estado desconocido y null no', () => {
    assert.doesNotThrow(() => I.exigirPacienteActivo(P('x')));
    assert.throws(() => I.exigirPacienteActivo(arch), (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_archivado');
    for (const p of [{ status: 'inactivo' }, {}, { status: 'raro' }, { status: undefined }, { status: null }]) {
      assert.throws(() => I.exigirPacienteActivo(p), (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_inactivo', JSON.stringify(p));
    }
    assert.throws(() => I.exigirPacienteActivo(null), (e) => e instanceof I.ErrorIdentidad && e.codigo === 'paciente_inexistente');
  });
  it('el código paciente_inactivo tiene mensaje legible', () => {
    try { I.exigirPacienteActivo({ status: 'inactivo' }); assert.fail('debía lanzar'); }
    catch (e) { assert.match(e.message, /no está activo/i); }
  });
  it('el código paciente_archivado tiene mensaje legible', () => {
    try { I.exigirPacienteActivo(arch); assert.fail('debía lanzar'); }
    catch (e) { assert.match(e.message, /archivad/i); }
  });
});

describe('decidirSesion (archivado): pura sobre status, sin reloj', () => {
  let AR;
  it('carga el módulo sin depender de devices.ts', async () => {
    AR = await import(pathToFileURL(join(root, 'app', 'domain', 'patientArchive.ts')).href);
    assert.equal(typeof AR.decidirSesion, 'function');
  });
  it('pending -> cancelar siempre, con venceEn pasado, futuro o ausente', () => {
    const pasado = { toMillis: () => Date.now() - 3_600_000 }, futuro = { toMillis: () => Date.now() + 3_600_000 };
    for (const venceEn of [pasado, futuro, undefined, null]) assert.equal(AR.decidirSesion({ status: 'pending', venceEn }), 'cancelar');
  });
  it('running/cancel_requested -> bloquear; terminales, desconocidos y null -> ignorar', () => {
    for (const st of ['running', 'cancel_requested']) assert.equal(AR.decidirSesion({ status: st }), 'bloquear');
    for (const st of ['completed', 'interrupted', 'cancelled', 'vencida', 'raro', undefined]) assert.equal(AR.decidirSesion({ status: st }), 'ignorar');
    assert.equal(AR.decidirSesion(null), 'ignorar');
  });
  it('no usa el reloj: el resultado no cambia aunque Date.now se manipule', () => {
    const real = Date.now;
    try {
      for (const t of [0, 4e12]) { Date.now = () => t; assert.equal(AR.decidirSesion({ status: 'pending', venceEn: { toMillis: () => 1000 } }), 'cancelar'); }
    } finally { Date.now = real; }
  });
});
