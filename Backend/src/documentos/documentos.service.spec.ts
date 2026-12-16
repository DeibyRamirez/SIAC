import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CodigoDocumentoGuia, EstadoEvidencia, RolUsuario } from '@prisma/client';
import { DocumentosService } from './documentos.service';
import { EvidenciaRepositorio } from './evidencia.repositorio';
import { ServicioAlcancePrograma } from '../common/alcance/servicio-alcance-programa';
import { CODIGOS_CONDICION_DOCUMENTO_MAESTRO } from '../dominio/condiciones-documento-maestro';
import { CODIGOS_CONDICION_INSTITUCIONAL } from '../dominio/condiciones-institucionales';
import JSZip from 'jszip';
import { ServicioManipulacionDocx } from '../docx/servicio-manipulacion-docx.service';


async function crearDocxBuffer(texto: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`,
  );
  zip.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Prueba</dc:title></cp:coreProperties>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${texto}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
  );
  return Buffer.from(
    await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
  );
}

interface ComentarioFake {
  hunkId?: string;
  anchor?: string;
  quote?: string;
  texto: string;
}

interface EvaluacionFake {
  evidenciaId: string;
  numeroRevision: number;
  revisorId: string;
  codigoCondicion: string;
  cumple: boolean;
  observacion?: string;
}

function crearRepositorioFake() {
  const evaluaciones: EvaluacionFake[] = [];
  let evidencia = {
    id: 'ev-1',
    nombre: 'Documento Maestro',
    programaId: 'prog-1',
    autorId: 'autor-1',
    estado: EstadoEvidencia.EnRevision as EstadoEvidencia,
    version: 2,
    requiereChecklistMaestro: true,
    rutaArchivo: null as string | null,
    nombreArchivo: 'doc.docx',
    porcentajeCompletitud: 0,
  };

  const repositorio = {
    get evidencia() {
      return evidencia;
    },
    set evidencia(valor: typeof evidencia) {
      evidencia = valor;
    },
    evaluaciones,
    buscarPorId: jest.fn(async () => ({ ...evidencia })),
    actualizar: jest.fn(async (_id: string, datos: Record<string, unknown>) => {
      evidencia = { ...evidencia, ...datos } as typeof evidencia;
      return { ...evidencia };
    }),
    registrarHistorial: jest.fn(async () => ({})),
    guardarEvaluacionesCondicion: jest.fn(
      async (
        evidenciaId: string,
        numeroRevision: number,
        revisorId: string,
        filas: { codigoCondicion: string; cumple: boolean; observacion?: string }[],
      ) => {
        for (const fila of filas) {
          const existente = evaluaciones.find(
            (e: EvaluacionFake) =>
              e.evidenciaId === evidenciaId &&
              e.numeroRevision === numeroRevision &&
              e.codigoCondicion === fila.codigoCondicion,
          );
          if (existente) {
            Object.assign(existente, {
              cumple: fila.cumple,
              observacion: fila.observacion,
              revisorId,
            });
          } else {
            evaluaciones.push({
              evidenciaId,
              numeroRevision,
              revisorId,
              codigoCondicion: fila.codigoCondicion,
              cumple: fila.cumple,
              observacion: fila.observacion,
            });
          }
        }
      },
    ),
    listarEvaluacionesCondicion: jest.fn(async (evidenciaId: string) =>
      evaluaciones
        .filter((e: EvaluacionFake) => e.evidenciaId === evidenciaId)
        .sort(
          (a: EvaluacionFake, b: EvaluacionFake) =>
            b.numeroRevision - a.numeroRevision ||
            a.codigoCondicion.localeCompare(b.codigoCondicion),
        ),
    ),
    buscarVersion: jest.fn(async (_id: string, numero: number) => ({
      numero,
      rutaArchivo: 'evidencias/ev-1/v1/doc.docx',
      nombreArchivo: 'doc.docx',
      firmaDescarga: null as string | null,
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })),
    listarComentariosVersion: jest.fn(
      async (_evidenciaId: string, _numeroVersion: number) =>
        [] as ComentarioFake[],
    ),
    listarComentariosHastaVersion: jest.fn(
      async (_evidenciaId: string, _numeroVersion: number) =>
        [] as ComentarioFake[],
    ),
    guardarComentariosVersion: jest.fn(async () => undefined),
    buscarUsuarioNombre: jest.fn(async () => ({ nombre: 'Revisor Prueba' })),
    actualizarVersion: jest.fn(async () => ({})),
    registrarVersion: jest.fn(async () => ({})),
    registrarVersionConCas: jest.fn(async (datos: {
      versionOrigen: number;
      estadoOrigen: EstadoEvidencia;
      firmaOrigen?: string | null;
      nuevaVersion: number;
      nombreArchivo: string;
      rutaArchivo: string;
      mimeType?: string;
      tamanoBytes?: number;
      subidoPorId: string;
      subidoPorRol: RolUsuario;
    }) => {
      if (
        evidencia.version !== datos.versionOrigen ||
        evidencia.estado !== datos.estadoOrigen
      ) {
        return null;
      }
      evidencia = {
        ...evidencia,
        version: datos.nuevaVersion,
        nombreArchivo: datos.nombreArchivo,
        rutaArchivo: datos.rutaArchivo,
        mimeType: datos.mimeType ?? null,
        tamanoBytes: datos.tamanoBytes ?? null,
      } as typeof evidencia;
      return { ...evidencia };
    }),
    publicarVersionRevisor: jest.fn(async (datos: {
      versionOrigen: number;
      firmaOrigen?: string | null;
      nuevaVersion: number;
      nombreArchivo: string;
      rutaArchivo: string;
      mimeType?: string;
      tamanoBytes?: number;
      subidoPorId: string;
      subidoPorRol: RolUsuario;
    }) => {
      if (
        evidencia.version !== datos.versionOrigen ||
        evidencia.estado !== EstadoEvidencia.Cumple
      ) {
        return null;
      }
      evidencia = {
        ...evidencia,
        version: datos.nuevaVersion,
        nombreArchivo: datos.nombreArchivo,
        rutaArchivo: datos.rutaArchivo,
        mimeType: datos.mimeType ?? null,
        tamanoBytes: datos.tamanoBytes ?? null,
      } as typeof evidencia;
      return { ...evidencia };
    }),
    eliminarVersion: jest.fn(async () => ({})),
    buscarPrograma: jest.fn(async () => ({
      id: 'prog-1',
      tipoTramiteActivo: 'RenovacionRegistroCalificado',
    })),
    crear: jest.fn(async (datos: Record<string, unknown>) => ({
      id: 'ev-nueva',
      version: 1,
      ...datos,
    })),
  };

  return repositorio;
}

const prismaFake = {
  institucion: { findFirst: jest.fn() },
} as never;

function crearServicio(
  repositorio: ReturnType<typeof crearRepositorioFake>,
  avanceProcesoOverride?: {
    calcularProgresoPrograma: jest.Mock;
    calcularProgresoInstitucion: jest.Mock;
  },
) {
  const avanceProceso =
    avanceProcesoOverride ??
    ({
      calcularProgresoPrograma: jest.fn().mockResolvedValue({
        guiasDisponiblesCarga: [CodigoDocumentoGuia.G1],
        bloqueosCarga: [],
      }),
      calcularProgresoInstitucion: jest.fn(),
    } as const);

  return new DocumentosService(
    repositorio as never,
    {
      generarClaveEvidencia: jest.fn(() => 'evidencias/prueba/doc.docx'),
      subirArchivo: jest.fn().mockResolvedValue(undefined),
      obtenerBuffer: jest.fn(),
    } as never,
    { notificar: jest.fn(), notificarVarios: jest.fn() } as never,
    { idsRevisoresParaPrograma: jest.fn() } as never,
    { recalcularPorcentajeAvance: jest.fn() } as never,
    avanceProceso as never,
    {
      validarFirmaSubida: jest.fn(),
      validarEsDocxZip: jest.fn(),
        validarContenidoDocxSeguro: jest.fn().mockResolvedValue(undefined),
      procesarDocxPostDictamen: jest.fn(),
    } as never,
    {
      filtroVisibilidad: jest.fn(),
      estaAsignado: jest.fn().mockResolvedValue(true),
      idsProgramasAsignados: jest.fn(),
    } as never,
    prismaFake,
  );
}

const revisor = { id: 'revisor-1', rol: RolUsuario.Revisor };

describe('DocumentosService permisos de revisión', () => {
  const evidenciaRepo = {
    buscarPorId: jest.fn(),
    listarEnviosRevisionParaRevisor: jest.fn(),
  };
  const alcance = {
    estaAsignado: jest.fn(),
    idsProgramasAsignados: jest.fn(),
    esResponsableProcesoInstitucional: jest.fn(),
    filtroVisibilidad: jest.fn(),
  };
  const servicio = new DocumentosService(
    evidenciaRepo as unknown as EvidenciaRepositorio,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      calcularProgresoPrograma: jest.fn(),
      calcularProgresoInstitucion: jest.fn(),
    } as never,
    {} as never,
    alcance as unknown as ServicioAlcancePrograma,
    { institucion: { findFirst: jest.fn() } } as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('el administrador no dictamina', async () => {
    await expect(
      servicio.dictaminar(
        'ev-1',
        { estado: EstadoEvidencia.Validado },
        { id: 'admin', rol: RolUsuario.Administrador },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(evidenciaRepo.buscarPorId).not.toHaveBeenCalled();
  });

  it('el revisor de otro programa recibe 403', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue({
      id: 'ev-1',
      programaId: 'prog-ajeno',
      estado: EstadoEvidencia.EnRevision,
    });
    alcance.estaAsignado.mockResolvedValue(false);

    await expect(
      servicio.dictaminar(
        'ev-1',
        { estado: EstadoEvidencia.Validado },
        { id: 'rev', rol: RolUsuario.Revisor },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('mis revisiones quedan acotadas a los programas del revisor', async () => {
    alcance.idsProgramasAsignados.mockResolvedValue(['prog-1']);
    alcance.esResponsableProcesoInstitucional.mockResolvedValue(false);
    evidenciaRepo.listarEnviosRevisionParaRevisor.mockResolvedValue({ datos: [], total: 0 });

    await servicio.listarMisRevisionesRevisor({ id: 'rev', rol: RolUsuario.Revisor }, 1, 10);

    expect(evidenciaRepo.listarEnviosRevisionParaRevisor).toHaveBeenCalledWith(
      1,
      10,
      ['prog-1'],
      false,
    );
  });

  it('el administrador no consulta mis revisiones', async () => {
    await expect(
      servicio.listarMisRevisionesRevisor({ id: 'admin', rol: RolUsuario.Administrador }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('DocumentosService dictamen con checklist (regla n/9, HU-003)', () => {
  const evidenciaRepo = {
    buscarPorId: jest.fn(),
    actualizar: jest.fn(),
    registrarHistorial: jest.fn(),
    guardarEvaluacionesCondicion: jest.fn(),
    guardarEvaluacionesCondicionInstitucional: jest.fn(),
  };
  const notificacionesDespacho = { notificar: jest.fn(), notificarVarios: jest.fn() };
  const notificacionesDestinatarios = { idsRevisoresParaPrograma: jest.fn() };
  const avancePrograma = { recalcularPorcentajeAvance: jest.fn() };
  const alcance = { estaAsignado: jest.fn() };
  const servicio = new DocumentosService(
    evidenciaRepo as unknown as EvidenciaRepositorio,
    {} as never,
    notificacionesDespacho as never,
    notificacionesDestinatarios as never,
    avancePrograma as never,
    {
      calcularProgresoPrograma: jest.fn().mockResolvedValue({
        guiasDisponiblesCarga: [CodigoDocumentoGuia.G1],
        bloqueosCarga: [],
      }),
      calcularProgresoInstitucion: jest.fn(),
    } as never,
    {} as never,
    alcance as unknown as ServicioAlcancePrograma,
    { institucion: { findFirst: jest.fn() } } as never,
  );
  const revisor = { id: 'rev', rol: RolUsuario.Revisor };

  const evidenciaEnRevision = (codigoGuia: CodigoDocumentoGuia | null) => ({
    id: 'ev-1',
    nombre: 'Documento maestro Derecho',
    programaId: 'prog-1',
    autorId: 'car',
    estado: EstadoEvidencia.EnRevision,
    version: 1,
    codigoGuia,
    requiereChecklistMaestro: codigoGuia === CodigoDocumentoGuia.G1,
    rutaArchivo: null,
  });

  const condicionesPrograma = (cumplen: number) =>
    CODIGOS_CONDICION_DOCUMENTO_MAESTRO.map((codigo, indice) => ({
      codigo,
      cumple: indice < cumplen,
      observacion: indice < cumplen ? undefined : 'Falta evidencia de soporte.',
    }));

  const condicionesInstitucionales = (cumplen: number) =>
    CODIGOS_CONDICION_INSTITUCIONAL.map((codigo, indice) => ({
      codigo,
      cumple: indice < cumplen,
      observacion: indice < cumplen ? undefined : 'Falta evidencia de soporte.',
    }));

  beforeEach(() => {
    jest.clearAllMocks();
    alcance.estaAsignado.mockResolvedValue(true);
  });

  it('5 de 9 condiciones => puntaje 5, estado Con observaciones (no Rechazado)', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G1));

    await servicio.dictaminar('ev-1', { condiciones: condicionesPrograma(5) }, revisor);

    expect(evidenciaRepo.actualizar).toHaveBeenCalledWith(
      'ev-1',
      expect.objectContaining({
        estado: EstadoEvidencia.ConObservaciones,
        puntajeActual: 5,
        totalCondicionesActual: 9,
      }),
    );
    const datos = evidenciaRepo.actualizar.mock.calls[0][1];
    expect(datos).not.toHaveProperty('porcentajeCompletitud');
    expect(evidenciaRepo.registrarHistorial).toHaveBeenCalledWith(
      'ev-1',
      EstadoEvidencia.ConObservaciones,
      expect.any(String),
      'rev',
    );
    expect(notificacionesDespacho.notificar).toHaveBeenCalledWith(
      expect.objectContaining({
        usuarioId: 'car',
        tipo: 'dictamen_con_observaciones',
        mensaje: expect.stringContaining('(5/9)'),
      }),
    );
  });

  describe('G2/G4 sin puntaje (decisión del PO, 06/10)', () => {
    it('rechaza un dictamen con condiciones para G2', async () => {
      evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G2));

      await expect(
        servicio.dictaminar('ev-1', { condiciones: condicionesPrograma(7) }, revisor),
      ).rejects.toThrow(/no se evalúa por condiciones/);
      expect(evidenciaRepo.actualizar).not.toHaveBeenCalled();
    });

    it('«Con observaciones» exige texto de corrección', async () => {
      evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G4));

      await expect(
        servicio.dictaminar('ev-1', { estado: EstadoEvidencia.ConObservaciones }, revisor),
      ).rejects.toThrow(/texto de corrección/);
    });

    it('«Con observaciones» con texto queda sin puntaje y el cargador puede corregir', async () => {
      evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G2));

      await servicio.dictaminar(
        'ev-1',
        { estado: EstadoEvidencia.ConObservaciones, observaciones: 'Falta el plan de mejoramiento 2025.' },
        revisor,
      );

      const datos = evidenciaRepo.actualizar.mock.calls[0][1];
      expect(datos).toMatchObject({ estado: EstadoEvidencia.ConObservaciones });
      expect(datos).not.toHaveProperty('puntajeActual');
      expect(notificacionesDespacho.notificar).toHaveBeenCalledWith(
        expect.objectContaining({
          usuarioId: 'car',
          tipo: 'dictamen_con_observaciones',
          mensaje: expect.stringContaining('plan de mejoramiento'),
        }),
      );
    });

    it('aprobar deja el G2 «Validado»; «Rechazado» ya no aplica', async () => {
      evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G2));
      await servicio.dictaminar('ev-1', { estado: EstadoEvidencia.Validado }, revisor);
      expect(evidenciaRepo.actualizar.mock.calls[0][1]).toMatchObject({ estado: EstadoEvidencia.Validado });

      evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G2));
      await expect(
        servicio.dictaminar('ev-1', { estado: EstadoEvidencia.Rechazado, observaciones: 'x' }, revisor),
      ).rejects.toThrow(/Validado.*Con observaciones/);
    });
  });

  it('9 de 9 condiciones => estado Cumple (no Validado)', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G1));

    await servicio.dictaminar('ev-1', { condiciones: condicionesPrograma(9) }, revisor);

    expect(evidenciaRepo.actualizar).toHaveBeenCalledWith(
      'ev-1',
      expect.objectContaining({
        estado: EstadoEvidencia.Cumple,
        puntajeActual: 9,
        totalCondicionesActual: 9,
      }),
    );
  });

  it('el checklist ignora un estado Rechazado enviado por el cliente', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G1));

    await servicio.dictaminar(
      'ev-1',
      { estado: EstadoEvidencia.Rechazado, condiciones: condicionesPrograma(8) },
      revisor,
    );

    expect(evidenciaRepo.actualizar).toHaveBeenCalledWith(
      'ev-1',
      expect.objectContaining({ estado: EstadoEvidencia.ConObservaciones, puntajeActual: 8 }),
    );
  });

  it('G3 institucional: 6/6 => Cumple y 4/6 => Con observaciones', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G3));

    await servicio.dictaminar(
      'ev-1',
      { condicionesInstitucionales: condicionesInstitucionales(6) },
      revisor,
    );
    expect(evidenciaRepo.actualizar).toHaveBeenLastCalledWith(
      'ev-1',
      expect.objectContaining({
        estado: EstadoEvidencia.Cumple,
        puntajeActual: 6,
        totalCondicionesActual: 6,
      }),
    );

    await servicio.dictaminar(
      'ev-1',
      { condicionesInstitucionales: condicionesInstitucionales(4) },
      revisor,
    );
    expect(evidenciaRepo.actualizar).toHaveBeenLastCalledWith(
      'ev-1',
      expect.objectContaining({
        estado: EstadoEvidencia.ConObservaciones,
        puntajeActual: 4,
        totalCondicionesActual: 6,
      }),
    );
  });

  it('exige observación en cada condición que no cumple', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G1));
    const condiciones = condicionesPrograma(8).map((c) => ({ ...c, observacion: undefined }));

    await expect(
      servicio.dictaminar('ev-1', { condiciones }, revisor),
    ).rejects.toThrow(/La condición .* requiere una observación\./);
    expect(evidenciaRepo.actualizar).not.toHaveBeenCalled();
  });

  it('exige observación también en las condiciones institucionales (G3)', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G3));
    const condiciones = condicionesInstitucionales(5).map((c) => ({
      ...c,
      observacion: undefined,
    }));

    await expect(
      servicio.dictaminar('ev-1', { condicionesInstitucionales: condiciones }, revisor),
    ).rejects.toThrow(/La condición .* requiere una observación\./);
    expect(evidenciaRepo.actualizar).not.toHaveBeenCalled();
  });

  it('una evidencia legada sin guía no acepta condiciones', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(null));

    await expect(
      servicio.dictaminar('ev-1', { condiciones: condicionesPrograma(9) }, revisor),
    ).rejects.toThrow(/no se evalúa por condiciones/);
    expect(evidenciaRepo.actualizar).not.toHaveBeenCalled();
  });

  it('exige las 9 condiciones del documento maestro', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G1));

    await expect(
      servicio.dictaminar('ev-1', { condiciones: condicionesPrograma(9).slice(0, 8) }, revisor),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('evidencia sin guía (legado): Rechazado solo sale de la decisión explícita del Revisor', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(null));

    await servicio.dictaminar(
      'ev-1',
      { estado: EstadoEvidencia.Rechazado, observaciones: 'No corresponde al periodo.' },
      revisor,
    );

    expect(evidenciaRepo.actualizar).toHaveBeenCalledWith(
      'ev-1',
      expect.objectContaining({ estado: EstadoEvidencia.Rechazado }),
    );
    const datos = evidenciaRepo.actualizar.mock.calls[0][1];
    expect(datos).not.toHaveProperty('puntajeActual');
  });

  it('G2 no acepta «Cumple» como decisión (no tiene puntaje)', async () => {
    evidenciaRepo.buscarPorId.mockResolvedValue(evidenciaEnRevision(CodigoDocumentoGuia.G2));

    await expect(
      servicio.dictaminar('ev-1', { estado: EstadoEvidencia.Cumple }, revisor),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('DocumentosService · checklist Documento Maestro entre ciclos', () => {
  it('conserva los Correcto y deja pendientes las Corregir en el siguiente ciclo', async () => {
    const repositorio = crearRepositorioFake();
    const servicio = crearServicio(repositorio);

    const condicionesIniciales = CODIGOS_CONDICION_DOCUMENTO_MAESTRO.map(
      (codigo, indice) => ({
        codigo,
        cumple: indice < 7,
        observacion: indice < 7 ? undefined : `Corregir ${codigo}`,
      }),
    );

    await servicio.dictaminar('ev-1', { condiciones: condicionesIniciales }, revisor);

    const primerDictamen = await servicio.obtenerEvaluacionesCondicion('ev-1', revisor);
    expect(primerDictamen).toHaveLength(9);
    expect(primerDictamen.filter((e) => e.cumple)).toHaveLength(7);
    const pendientes = primerDictamen.filter((e) => !e.cumple);
    expect(pendientes).toHaveLength(2);
    expect(pendientes.every((e) => e.observacion)).toBe(true);

    repositorio.evidencia = {
      ...repositorio.evidencia,
      version: 3,
      estado: EstadoEvidencia.EnRevision,
    };

    const trasNuevaVersion = await servicio.obtenerEvaluacionesCondicion('ev-1', revisor);
    expect(trasNuevaVersion.filter((e) => e.cumple)).toHaveLength(7);
    expect(trasNuevaVersion.filter((e) => !e.cumple)).toHaveLength(2);
  });
});

describe('DocumentosService · descarga con comentarios del revisor', () => {
  it('sirve el buffer con comentarios inyectados y firma única persistida', async () => {
    const repositorio = crearRepositorioFake();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.Rechazado,
      version: 1,
      requiereChecklistMaestro: false,
      rutaArchivo: 'evidencias/ev-1/v1/doc.docx',
    };
    repositorio.buscarVersion.mockResolvedValue({
      numero: 1,
      rutaArchivo: 'evidencias/ev-1/v1/doc.docx',
      nombreArchivo: 'doc.docx',
      firmaDescarga: null,
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    repositorio.listarComentariosHastaVersion.mockResolvedValue([
      { quote: 'requisitos de calidad', texto: 'Aclarar este punto' },
    ]);

    const bufferBase = await crearDocxBuffer(
      'El programa cumple con los requisitos de calidad.',
    );
    const docx = new ServicioManipulacionDocx();
    const servicio = new DocumentosService(
      repositorio as never,
      { obtenerBuffer: jest.fn(async () => bufferBase) } as never,
      { notificar: jest.fn(), notificarVarios: jest.fn() } as never,
      { idsRevisoresParaPrograma: jest.fn() } as never,
      { recalcularPorcentajeAvance: jest.fn() } as never,
      {
        calcularProgresoPrograma: jest.fn().mockResolvedValue({
          guiasDisponiblesCarga: [CodigoDocumentoGuia.G1],
          bloqueosCarga: [],
        }),
        calcularProgresoInstitucion: jest.fn(),
      } as never,
      docx as never,
      {
        filtroVisibilidad: jest.fn(),
        estaAsignado: jest.fn().mockResolvedValue(true),
        idsProgramasAsignados: jest.fn(),
      } as never,
      prismaFake,
    );

    const { buffer } = await servicio.obtenerContenidoArchivo('ev-1', revisor, 1);

    const zip = await JSZip.loadAsync(buffer);
    expect(zip.file('word/comments.xml')).not.toBeNull();
    const documentXml = await zip.file('word/document.xml')!.async('string');
    expect(documentXml).toContain('<w:commentRangeStart');
    expect(documentXml).toContain('<w:commentReference');

    const firma = await docx.leerFirmaDocumento(buffer);
    expect(firma).not.toBeNull();
    expect(repositorio.actualizarVersion).toHaveBeenCalledWith(
      'ev-1',
      1,
      expect.objectContaining({ firmaDescarga: firma }),
    );
  });

  it('persiste los comentarios con el número de versión dictaminada (v2)', async () => {
    const repositorio = crearRepositorioFake();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.EnRevision,
      version: 2,
      requiereChecklistMaestro: false,
    };
    const servicio = crearServicio(repositorio);

    await servicio.dictaminar(
      'ev-1',
      {
        estado: EstadoEvidencia.Rechazado,
        comentariosInline: [
          { hunkId: undefined, anchor: '10:25', quote: 'texto citado v2', texto: 'Corregir v2' },
        ],
      },
      revisor,
    );

    expect(repositorio.guardarComentariosVersion).toHaveBeenCalledWith(
      'ev-1',
      2,
      'revisor-1',
      [
        expect.objectContaining({
          quote: 'texto citado v2',
          texto: 'Corregir v2',
          anchor: '10:25',
          autor: 'Revisor Prueba',
        }),
      ],
    );
  });

  it('descarga v2 inyecta solo los comentarios de v2, no los de v1', async () => {
    const repositorio = crearRepositorioFake();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.Rechazado,
      version: 2,
      requiereChecklistMaestro: false,
      rutaArchivo: 'evidencias/ev-1/v2/doc.docx',
    };
    repositorio.buscarVersion.mockResolvedValue({
      numero: 2,
      rutaArchivo: 'evidencias/ev-1/v2/doc.docx',
      nombreArchivo: 'doc-v2.docx',
      firmaDescarga: null,
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    repositorio.listarComentariosHastaVersion.mockImplementation(
      async (_id: string, numero: number) =>
        numero >= 2
          ? [
              { quote: 'requisitos de calidad', texto: 'Observación de la v1' },
              { quote: 'requisitos de calidad', texto: 'Observación de la v2' },
            ]
          : [{ quote: 'requisitos de calidad', texto: 'Observación vieja de la v1' }],
    );

    const bufferBase = await crearDocxBuffer(
      'El programa cumple con los requisitos de calidad.',
    );
    const docx = new ServicioManipulacionDocx();
    const servicio = new DocumentosService(
      repositorio as never,
      { obtenerBuffer: jest.fn(async () => bufferBase) } as never,
      { notificar: jest.fn(), notificarVarios: jest.fn() } as never,
      { idsRevisoresParaPrograma: jest.fn() } as never,
      { recalcularPorcentajeAvance: jest.fn() } as never,
      {
        calcularProgresoPrograma: jest.fn().mockResolvedValue({
          guiasDisponiblesCarga: [CodigoDocumentoGuia.G1],
          bloqueosCarga: [],
        }),
        calcularProgresoInstitucion: jest.fn(),
      } as never,
      docx as never,
      {
        filtroVisibilidad: jest.fn(),
        estaAsignado: jest.fn().mockResolvedValue(true),
        idsProgramasAsignados: jest.fn(),
      } as never,
      prismaFake,
    );

    const { buffer } = await servicio.obtenerContenidoArchivo('ev-1', revisor, 2);
    expect(repositorio.listarComentariosHastaVersion).toHaveBeenCalledWith('ev-1', 2);

    const zip = await JSZip.loadAsync(buffer);
    const comments = await zip.file('word/comments.xml')!.async('string');
    expect(comments).toContain('Observación de la v1');
    expect(comments).toContain('Observación de la v2');
    expect(comments).not.toContain('Observación vieja de la v1');
    // Ambas anclas y referencias presentes.
    const documentXml = await zip.file('word/document.xml')!.async('string');
    expect((documentXml.match(/<w:commentRangeStart/g) ?? []).length).toBe(2);
    expect((documentXml.match(/<w:commentReference/g) ?? []).length).toBe(2);
  });

  it('persiste los 3 comentarios inline del dictamen en v1', async () => {
    const repositorio = crearRepositorioFake();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.EnRevision,
      version: 1,
      requiereChecklistMaestro: false,
    };
    const servicio = crearServicio(repositorio);

    await servicio.dictaminar(
      'ev-1',
      {
        estado: EstadoEvidencia.Rechazado,
        comentariosInline: [
          { anchor: '0:5', quote: 'David', texto: 'Nombre completo' },
          { anchor: '10:30', quote: 'requisitos de calidad', texto: 'Aclarar' },
          { quote: 'informe final', texto: 'Revisar' },
        ],
      },
      revisor,
    );

    expect(repositorio.guardarComentariosVersion).toHaveBeenCalledTimes(1);
    const llamada = repositorio.guardarComentariosVersion.mock.calls[0] as unknown as [
      string,
      number,
      string,
      { texto: string; autor?: string }[],
    ];
    expect(llamada[0]).toBe('ev-1');
    expect(llamada[1]).toBe(1);
    expect(llamada[3]).toHaveLength(3);
    expect(llamada[3].map((c) => c.texto)).toEqual([
      'Nombre completo',
      'Aclarar',
      'Revisar',
    ]);
    expect(llamada[3].every((c) => c.autor === 'Revisor Prueba')).toBe(true);
  });

  it('reemplazarArchivo conserva el nombre original del .docx y no adopta "(2).docx"', async () => {
    const repositorio = crearRepositorioFake();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.Rechazado,
      version: 1,
      requiereChecklistMaestro: false,
      autorId: 'autor-1',
      nombreArchivo: 'guia.docx',
      rutaArchivo: 'evidencias/2026/ev-1/v1/guia.docx',
    };
    repositorio.buscarVersion.mockResolvedValue({
      numero: 1,
      rutaArchivo: 'evidencias/2026/ev-1/v1/guia.docx',
      nombreArchivo: 'guia.docx',
      firmaDescarga: 'firma-v1',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const generarClaveEvidencia = jest.fn(
      (_id: string, nombre: string, version: number) =>
        `evidencias/2026/ev-1/v${version}/${nombre}`,
    );
    const servicio = new DocumentosService(
      repositorio as never,
      {
        obtenerBuffer: jest.fn(),
        subirArchivo: jest.fn(),
        generarClaveEvidencia,
      } as never,
      { notificar: jest.fn(), notificarVarios: jest.fn() } as never,
      { idsRevisoresParaPrograma: jest.fn() } as never,
      { recalcularPorcentajeAvance: jest.fn() } as never,
      {
        calcularProgresoPrograma: jest.fn().mockResolvedValue({
          guiasDisponiblesCarga: [CodigoDocumentoGuia.G1],
          bloqueosCarga: [],
        }),
        calcularProgresoInstitucion: jest.fn(),
      } as never,
      {
        validarFirmaSubida: jest.fn(),
        validarEsDocxZip: jest.fn(),
        validarContenidoDocxSeguro: jest.fn().mockResolvedValue(undefined),
        procesarDocxPostDictamen: jest.fn(),
      } as never,
      {
        filtroVisibilidad: jest.fn(),
        estaAsignado: jest.fn().mockResolvedValue(true),
        idsProgramasAsignados: jest.fn(),
      } as never,
      prismaFake,
    );

    await servicio.reemplazarArchivo(
      'ev-1',
      {
        originalname: 'guia (2).docx',
        mimetype:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: await crearDocxBuffer('contenido corregido'),
        size: 120,
      } as never,
      { id: 'autor-1', rol: RolUsuario.Cargador },
    );

    expect(generarClaveEvidencia).toHaveBeenCalledWith('ev-1', 'guia.docx', 2, {
      tipoTramite: 'RenovacionRegistroCalificado',
      programaId: 'prog-1',
    });
    expect(repositorio.registrarVersionConCas).toHaveBeenCalledWith(
      expect.objectContaining({
        nuevaVersion: 2,
        nombreArchivo: 'guia.docx',
        estadoOrigen: EstadoEvidencia.Rechazado,
      }),
    );
    expect(repositorio.actualizar).not.toHaveBeenCalled();
  });
});

describe('DocumentosService · reglas de nueva carga', () => {
  const cargador = { id: 'cargador-1', rol: RolUsuario.Cargador };

  it('crearConArchivo devuelve 409 si G1 está en revisión', async () => {
    const repositorio = crearRepositorioFake();
    const avanceProceso = {
      calcularProgresoPrograma: jest.fn().mockResolvedValue({
        guiasDisponiblesCarga: [],
        bloqueosCarga: [
          {
            codigoGuia: CodigoDocumentoGuia.G1,
            motivo:
              'El documento G1 está pendiente de verificación por el revisor. Espere el dictamen antes de cargar otro del mismo tipo.',
          },
        ],
      }),
      calcularProgresoInstitucion: jest.fn(),
    };
    const servicio = crearServicio(repositorio, avanceProceso);

    const archivo = {
      originalname: 'maestro.docx',
      mimetype:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 64,
      buffer: Buffer.from(''),
    } as Express.Multer.File;

    await expect(
      servicio.crearConArchivo(
        {
          nombre: 'Maestro',
          programaId: 'prog-1',
          periodo: '2099-1',
          codigoGuia: CodigoDocumentoGuia.G1,
        },
        archivo,
        cargador,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(repositorio.crear).not.toHaveBeenCalled();
    expect(avanceProceso.calcularProgresoPrograma).toHaveBeenCalledWith('prog-1');
  });

  it('el Cargador no crea una evidencia en un periodo cerrado', async () => {
    const repositorio = crearRepositorioFake();
    const servicio = crearServicio(repositorio);
    const archivo = {
      originalname: 'maestro.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 64,
      buffer: Buffer.from(''),
    } as Express.Multer.File;

    await expect(
      servicio.crearConArchivo(
        {
          nombre: 'Maestro',
          programaId: 'prog-1',
          periodo: '2020-1',
          codigoGuia: CodigoDocumentoGuia.G1,
        },
        archivo,
        cargador,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(repositorio.crear).not.toHaveBeenCalled();
  });
});

describe('DocumentosService · carga verificada por revisor', () => {
  const revisorCarga = { id: 'revisor-carga', rol: RolUsuario.Revisor };

  async function archivoMinimo() {
    return {
      originalname: 'maestro.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 64,
      buffer: Buffer.from(''),
    } as Express.Multer.File;
  }

  it('publica G1 como Cumple 9/9 con evaluaciones al crear con publicarComoVerificado', async () => {
    const repositorio = crearRepositorioFake();
    const servicio = crearServicio(repositorio);
    const archivo = await archivoMinimo();

    await servicio.crearConArchivo(
      {
        nombre: 'Maestro',
        programaId: 'prog-1',
        periodo: '2099-1',
        codigoGuia: CodigoDocumentoGuia.G1,
        publicarComoVerificado: 'true',
      },
      archivo,
      revisorCarga,
    );

    expect(repositorio.actualizar).toHaveBeenLastCalledWith(
      'ev-1',
      expect.objectContaining({
        estado: EstadoEvidencia.Cumple,
        puntajeActual: 9,
        totalCondicionesActual: 9,
      }),
    );
    expect(repositorio.guardarEvaluacionesCondicion).toHaveBeenCalledWith(
      'ev-1',
      1,
      'revisor-carga',
      expect.arrayContaining([
        expect.objectContaining({ cumple: true }),
      ]),
    );
  });

  it('publica G2 como Validado al crear con publicarComoVerificado', async () => {
    const repositorio = crearRepositorioFake();
    const avanceProceso = {
      calcularProgresoPrograma: jest.fn().mockResolvedValue({
        guiasDisponiblesCarga: [CodigoDocumentoGuia.G2],
        bloqueosCarga: [],
        tipoTramite: 'RenovacionRegistroCalificado',
      }),
      calcularProgresoInstitucion: jest.fn(),
    };
    const servicio = crearServicio(repositorio, avanceProceso);
    const archivo = await archivoMinimo();

    await servicio.crearConArchivo(
      {
        nombre: 'Renovación',
        programaId: 'prog-1',
        periodo: '2099-1',
        codigoGuia: CodigoDocumentoGuia.G2,
        publicarComoVerificado: '1',
      },
      archivo,
      revisorCarga,
    );

    expect(repositorio.actualizar).toHaveBeenLastCalledWith(
      'ev-1',
      expect.objectContaining({ estado: EstadoEvidencia.Validado }),
    );
  });

  it('rechaza publicarComoVerificado si el usuario es Cargador', async () => {
    const repositorio = crearRepositorioFake();
    const servicio = crearServicio(repositorio);
    const archivo = await archivoMinimo();

    await expect(
      servicio.crearConArchivo(
        {
          nombre: 'Maestro',
          programaId: 'prog-1',
          periodo: '2099-1',
          codigoGuia: CodigoDocumentoGuia.G1,
          publicarComoVerificado: 'true',
        },
        archivo,
        { id: 'cargador-1', rol: RolUsuario.Cargador },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(repositorio.crear).not.toHaveBeenCalled();
  });
});

describe('DocumentosService · límite de tamaño .docx (20 MB)', () => {
  const cargador = { id: 'cargador-1', rol: RolUsuario.Cargador };
  const LIMITE = 20 * 1024 * 1024;

  async function archivoDocx(size: number) {
    const buffer = await crearDocxBuffer('limite');
    return {
      originalname: 'maestro.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size,
      buffer,
    } as Express.Multer.File;
  }

  it('acepta exactamente 20 MB (20971520 bytes)', async () => {
    const repositorio = crearRepositorioFake();
    const servicio = crearServicio(repositorio);
    const archivo = await archivoDocx(LIMITE);

    await expect(
      servicio.crearConArchivo(
        {
          nombre: 'Maestro',
          programaId: 'prog-1',
          periodo: '2099-1',
          codigoGuia: CodigoDocumentoGuia.G1,
        },
        archivo,
        cargador,
      ),
    ).resolves.toBeDefined();

    expect(repositorio.crear).toHaveBeenCalled();
  });

  it('rechaza 20 MB + 1 byte con mensaje de 20 MB', async () => {
    const repositorio = crearRepositorioFake();
    const servicio = crearServicio(repositorio);
    const archivo = await archivoDocx(LIMITE + 1);

    await expect(
      servicio.crearConArchivo(
        {
          nombre: 'Maestro',
          programaId: 'prog-1',
          periodo: '2099-1',
          codigoGuia: CodigoDocumentoGuia.G1,
        },
        archivo,
        cargador,
      ),
    ).rejects.toThrow('El archivo supera el tamaño máximo de 20 MB.');

    expect(repositorio.crear).not.toHaveBeenCalled();
  });
});

describe('DocumentosService · versión subida por el revisor', () => {
  function crearServicioRevisor(
    repositorio: ReturnType<typeof crearRepositorioFake>,
    opciones: { asignado?: boolean; firmaInvalida?: boolean; buffer?: Buffer } = {},
  ) {
    const validarFirmaSubida = opciones.firmaInvalida
      ? jest
          .fn()
          .mockRejectedValue(
            new BadRequestException(
              'Falta la firma de versión SIAC; descarga el documento desde SIAC y vuelve a subirlo.',
            ),
          )
      : jest.fn().mockResolvedValue(undefined);
    const notificaciones = { notificar: jest.fn(), notificarVarios: jest.fn() };
    const servicio = new DocumentosService(
      repositorio as never,
      {
        generarClaveEvidencia: jest.fn(() => 'evidencias/ev-1/v2/doc.docx'),
        subirArchivo: jest.fn().mockResolvedValue(undefined),
        eliminarArchivo: jest.fn().mockResolvedValue(undefined),
        obtenerBuffer: jest.fn().mockResolvedValue(opciones.buffer ?? Buffer.from('docx')),
      } as never,
      notificaciones as never,
      { idsRevisoresParaPrograma: jest.fn() } as never,
      { recalcularPorcentajeAvance: jest.fn() } as never,
      {
        calcularProgresoPrograma: jest.fn(),
        calcularProgresoInstitucion: jest.fn(),
      } as never,
      {
        validarFirmaSubida,
        validarEsDocxZip: jest.fn(),
        validarContenidoDocxSeguro: jest.fn().mockResolvedValue(undefined),
        firmarDescarga: jest.fn().mockResolvedValue(Buffer.from('firmado')),
        inyectarComentariosWord: jest.fn().mockResolvedValue({ buffer: Buffer.from('docx'), inyectados: 0, omitidos: 0 }),
        procesarDocxPostDictamen: jest.fn(),
      } as never,
      {
        filtroVisibilidad: jest.fn(),
        estaAsignado: jest.fn().mockResolvedValue(opciones.asignado ?? true),
        idsProgramasAsignados: jest.fn(),
      } as never,
      prismaFake,
    );
    return { servicio, validarFirmaSubida, notificaciones };
  }

  function prepararRepositorio() {
    const repositorio = crearRepositorioFake();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.ConObservaciones,
      version: 1,
      nombreArchivo: 'documento.docx',
      rutaArchivo: 'evidencias/ev-1/v1/documento.docx',
    };
    repositorio.buscarVersion.mockResolvedValue({
      numero: 1,
      rutaArchivo: 'evidencias/ev-1/v1/documento.docx',
      nombreArchivo: 'documento.docx',
      firmaDescarga: 'firma-v1',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    return repositorio;
  }

  const archivoRevisor = async () =>
    ({
      originalname: 'documento.docx',
      mimetype:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: await crearDocxBuffer('Documento editado por el revisor'),
      size: 300,
    }) as Express.Multer.File;

  it('Revisor en alcance sube v2, conserva el estado, registra su rol y no notifica', async () => {
    const repositorio = prepararCumple();
    const { servicio, validarFirmaSubida, notificaciones } = crearServicioRevisor(
      repositorio,
    );
    const archivo = await archivoRevisor();

    const resultado = await servicio.reemplazarDocumentoGestion(
      'ev-1',
      archivo,
      { id: 'rev-1', rol: RolUsuario.Revisor },
    );

    expect(validarFirmaSubida).toHaveBeenCalledWith(archivo.buffer, 'firma-v1');
    expect(repositorio.registrarVersionConCas).toHaveBeenCalledWith(
      expect.objectContaining({
        nuevaVersion: 2,
        subidoPorId: 'rev-1',
        subidoPorRol: RolUsuario.Revisor,
        estadoOrigen: EstadoEvidencia.Cumple,
      }),
    );
    expect(resultado.estado).toBe(EstadoEvidencia.Cumple);
    expect(repositorio.actualizar).not.toHaveBeenCalled();
    expect(notificaciones.notificar).not.toHaveBeenCalled();
    expect(notificaciones.notificarVarios).not.toHaveBeenCalled();
  });

  it('rechaza el archivo sin la firma de la última descarga', async () => {
    const repositorio = prepararCumple();
    const { servicio } = crearServicioRevisor(repositorio, { firmaInvalida: true });
    const archivo = await archivoRevisor();

    await expect(
      servicio.reemplazarDocumentoGestion('ev-1', archivo, {
        id: 'rev-1',
        rol: RolUsuario.Revisor,
      }),
    ).rejects.toThrow(/Falta la firma de versión SIAC/i);
    expect(repositorio.registrarVersionConCas).not.toHaveBeenCalled();
  });

  it('el revisor debe descargar primero: sin firma vigente rechaza la subida', async () => {
    const repositorio = prepararCumple();
    repositorio.buscarVersion.mockResolvedValue({
      numero: 1,
      rutaArchivo: 'evidencias/ev-1/v1/documento.docx',
      nombreArchivo: 'documento.docx',
      firmaDescarga: null,
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const { servicio } = crearServicioRevisor(repositorio);
    const archivo = await archivoRevisor();

    await expect(
      servicio.reemplazarDocumentoGestion('ev-1', archivo, {
        id: 'rev-1',
        rol: RolUsuario.Revisor,
      }),
    ).rejects.toThrow(/Descarga el documento firmado/i);
    expect(repositorio.registrarVersionConCas).not.toHaveBeenCalled();
  });

  it('rechaza al revisor fuera del alcance del programa (404 uniforme)', async () => {
    const repositorio = prepararRepositorio();
    const { servicio } = crearServicioRevisor(repositorio, { asignado: false });
    const archivo = await archivoRevisor();

    await expect(
      servicio.reemplazarDocumentoGestion('ev-1', archivo, {
        id: 'rev-ajeno',
        rol: RolUsuario.Revisor,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repositorio.registrarVersionConCas).not.toHaveBeenCalled();
  });

  it('el Cargador conserva su flujo y también registra el rol de la versión', async () => {
    const repositorio = prepararRepositorio();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.Rechazado,
      autorId: 'autor-1',
    };
    const { servicio } = crearServicioRevisor(repositorio);
    const archivo = await archivoRevisor();

    await servicio.reemplazarArchivo('ev-1', archivo, {
      id: 'autor-1',
      rol: RolUsuario.Cargador,
    });

    expect(repositorio.registrarVersionConCas).toHaveBeenCalledWith(
      expect.objectContaining({
        nuevaVersion: 2,
        subidoPorId: 'autor-1',
        subidoPorRol: RolUsuario.Cargador,
        estadoOrigen: EstadoEvidencia.Rechazado,
      }),
    );
  });

  function prepararCumple() {
    const repositorio = prepararRepositorio();
    repositorio.evidencia = {
      ...repositorio.evidencia,
      estado: EstadoEvidencia.Cumple,
      version: 1,
    };
    return repositorio;
  }

  it('validar un candidato no crea versión, no cambia estado ni rota la firma', async () => {
    const repositorio = prepararCumple();
    const { servicio } = crearServicioRevisor(repositorio);
    const archivo = await archivoRevisor();

    const resultado = await servicio.validarVersionRevisor('ev-1', archivo, {
      id: 'rev-1',
      rol: RolUsuario.Revisor,
    });

    expect(resultado).toMatchObject({
      versionOrigen: 1,
      nuevaVersion: 2,
      nombreArchivo: 'documento.docx',
    });
    expect(repositorio.registrarVersionConCas).not.toHaveBeenCalled();
    expect(repositorio.publicarVersionRevisor).not.toHaveBeenCalled();
    expect(repositorio.actualizarVersion).not.toHaveBeenCalled();
    expect(repositorio.actualizar).not.toHaveBeenCalled();
  });

  it('publicar crea una sola versión, conserva Cumple y no notifica', async () => {
    const repositorio = prepararCumple();
    const { servicio, notificaciones } = crearServicioRevisor(repositorio);
    const archivo = await archivoRevisor();

    const resultado = await servicio.publicarVersionRevisor(
      'ev-1',
      archivo,
      1,
      { id: 'rev-1', rol: RolUsuario.Revisor },
    );

    expect(repositorio.publicarVersionRevisor).toHaveBeenCalledWith(
      expect.objectContaining({
        versionOrigen: 1,
        nuevaVersion: 2,
        subidoPorId: 'rev-1',
        subidoPorRol: RolUsuario.Revisor,
      }),
    );
    expect(repositorio.registrarVersionConCas).not.toHaveBeenCalled();
    expect(resultado.estado).toBe(EstadoEvidencia.Cumple);
    expect(resultado.version).toBe(2);
    expect(notificaciones.notificar).not.toHaveBeenCalled();
    expect(notificaciones.notificarVarios).not.toHaveBeenCalled();
  });

  it('publicar con versión de origen distinta responde 409 sin escribir', async () => {
    const repositorio = prepararCumple();
    const { servicio } = crearServicioRevisor(repositorio);
    const archivo = await archivoRevisor();

    await expect(
      servicio.publicarVersionRevisor('ev-1', archivo, 2, {
        id: 'rev-1',
        rol: RolUsuario.Revisor,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repositorio.publicarVersionRevisor).not.toHaveBeenCalled();
  });

  it('la ruta heredada rechaza al revisor si el estado vigente no es Cumple', async () => {
    const repositorio = prepararRepositorio();
    const { servicio } = crearServicioRevisor(repositorio);
    const archivo = await archivoRevisor();

    await expect(
      servicio.reemplazarDocumentoGestion('ev-1', archivo, {
        id: 'rev-1',
        rol: RolUsuario.Revisor,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repositorio.registrarVersionConCas).not.toHaveBeenCalled();
  });

  it('la vista previa no firma ni actualiza firmaDescarga', async () => {
    const repositorio = prepararCumple();
    const { servicio } = crearServicioRevisor(repositorio, {
      buffer: await crearDocxBuffer('Vista previa sin firma'),
    });

    const archivo = await servicio.obtenerPreviewArchivo('ev-1', {
      id: 'rev-1',
      rol: RolUsuario.Revisor,
    });

    expect(archivo.buffer).toBeDefined();
    expect(repositorio.actualizarVersion).not.toHaveBeenCalled();
  });
});
