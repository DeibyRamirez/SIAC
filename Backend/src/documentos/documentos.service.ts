import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'crypto';

import {
  CodigoDocumentoGuia,
  RolUsuario,
  EstadoEvidencia,
} from '@prisma/client';

import { EvidenciaRepositorio, FiltrosEvidencia } from './evidencia.repositorio';
import { PrismaService } from '../prisma/prisma.module';

import { AlmacenamientoService } from '../almacenamiento/almacenamiento.service';

import { NotificacionesDespachoService } from '../notificaciones/notificaciones-despacho.service';
import { NotificacionesDestinatariosService } from '../notificaciones/notificaciones-destinatarios.service';
import { claveDictamen, claveRevisionPendiente } from '../notificaciones/claves-evento';
import { plantillaDictamen, plantillaRevisionPendiente } from '../correo/plantillas';

import {
  CrearEvidenciaDto,
  ActualizarEvidenciaDto,
  FiltrosEvidenciaDto,
} from './dto/evidencia.dto';
import { parsearParametrosConsultaEvidencias } from './parametros-consulta-evidencias';

import { DictaminarDto } from '../aprobacion/dto/dictaminar.dto';

import { AvanceProgramaService } from '../programas/avance-programa.service';
import { AvanceProcesoSIACService } from '../programas/avance-proceso-siac.service';
import { codigosGuiaPermitidos } from '../programas/catalogo-tramites-siac';
import { validarNuevaCargaEvidencia } from '../dominio/reglas-carga-evidencia';
import {
  mensajePeriodoInvalido,
  motivoBloqueoCargaPeriodo,
  REGEX_PERIODO_ACADEMICO,
} from '../dominio/periodo-academico';
import { esGuiaSinPuntaje } from '../dominio/guias-documento';
import {
  esDocumentoAprobado,
  transicionPermitida,
} from '../dominio/maquina-estados-evidencia';

import {

  CODIGOS_CONDICION_DOCUMENTO_MAESTRO,

  TOTAL_CONDICIONES_DOCUMENTO_MAESTRO,

  etiquetaCondicion,

} from '../dominio/condiciones-documento-maestro';

import {

  CODIGOS_CONDICION_INSTITUCIONAL,

  TOTAL_CONDICIONES_INSTITUCIONALES,

  etiquetaCondicionInstitucional,

} from '../dominio/condiciones-institucionales';

import {
  formatearPuntaje,
  resolverChecklist,
} from '../dominio/puntaje-condiciones';

import { ServicioManipulacionDocx } from '../docx/servicio-manipulacion-docx.service';

import { decodificarNombreArchivoMultipart } from '../almacenamiento/utilidades-nombre-archivo';

import {
  puedeVerBorrador,
  rolPuedeDictaminar,
  ServicioAlcancePrograma,
} from '../common/alcance/servicio-alcance-programa';



const TIPOS_PERMITIDOS = [

  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',

];

const TAMANO_MAXIMO = 20 * 1024 * 1024;

/** Asuntos de correo por tipo de dictamen (HU-006, CA2). */
const ASUNTOS_CORREO_DICTAMEN: Record<string, string> = {
  dictamen_validado: '[SIAC] Evidencia validada',
  dictamen_cumple: '[SIAC] Evidencia cumple todas las condiciones',
  dictamen_con_observaciones: '[SIAC] Evidencia con observaciones',
};



interface UsuarioToken {

  id: string;

  rol: RolUsuario;

}



@Injectable()

export class DocumentosService {
  private readonly logger = new Logger(DocumentosService.name);

  constructor(

    private readonly evidenciaRepo: EvidenciaRepositorio,

    private readonly almacenamiento: AlmacenamientoService,

    private readonly notificacionesDespacho: NotificacionesDespachoService,

    private readonly notificacionesDestinatarios: NotificacionesDestinatariosService,

    private readonly avancePrograma: AvanceProgramaService,

    private readonly avanceProceso: AvanceProcesoSIACService,

    private readonly docx: ServicioManipulacionDocx,

    private readonly alcance: ServicioAlcancePrograma,

    private readonly prisma: PrismaService,

  ) {}



  async crearConArchivo(

    dto: CrearEvidenciaDto,

    archivo: Express.Multer.File,

    usuario: UsuarioToken,

  ) {

    await this.validarArchivo(archivo);
    const publicarVerificado = this.esPublicarComoVerificado(dto.publicarComoVerificado);
    if (publicarVerificado && usuario.rol !== RolUsuario.Revisor) {
      throw new BadRequestException(
        'Solo el revisor puede publicar una evidencia como verificada al cargarla.',
      );
    }
    this.exigirPeriodoCargable(dto.periodo, usuario);

    const requiereChecklistLegacy =
      dto.requiereChecklistMaestro === 'true' ||
      dto.requiereChecklistMaestro === '1';

    const codigoGuia =
      dto.codigoGuia ??
      (requiereChecklistLegacy ? CodigoDocumentoGuia.G1 : undefined);

    const esInstitucional =
      codigoGuia === CodigoDocumentoGuia.G3 || codigoGuia === CodigoDocumentoGuia.G4;

    if (esInstitucional) {
      await this.exigirResponsableInstitucional(usuario);
      if (!codigoGuia) {
        throw new BadRequestException('Debe indicar la guía del documento institucional (G3 o G4).');
      }
    } else {
      if (!dto.programaId?.trim()) {
        throw new BadRequestException('Debe seleccionar un programa para esta evidencia.');
      }
      await this.exigirProgramaAsignado(usuario, dto.programaId);
    }

    const programa =
      !esInstitucional && dto.programaId
        ? await this.evidenciaRepo.buscarPrograma(dto.programaId)
        : null;
    if (!esInstitucional && !programa) {
      throw new BadRequestException(
        'El programa seleccionado no existe. Actualice la lista de programas y vuelva a intentarlo.',
      );
    }

    if (dto.documentoRequeridoId) {
      const documento = await this.evidenciaRepo.buscarDocumentoRequerido(
        dto.documentoRequeridoId,
      );
      if (!documento) {
        throw new BadRequestException('El documento requerido no existe.');
      }
    }

    const institucion = esInstitucional
      ? await this.prisma.institucion.findFirst()
      : null;

    if (esInstitucional && !institucion) {
      throw new BadRequestException('No hay institución configurada para evidencias G3/G4.');
    }

    if (codigoGuia && esInstitucional && institucion) {
      const permitidas = codigosGuiaPermitidos(institucion.tipoTramiteActivo);
      if (!permitidas.includes(codigoGuia)) {
        throw new BadRequestException(
          `La guía ${codigoGuia} no corresponde al trámite activo de la institución (${institucion.tipoTramiteActivo}).`,
        );
      }
    }

    if (codigoGuia && !esInstitucional && programa?.tipoTramiteActivo) {
      const permitidas = codigosGuiaPermitidos(programa.tipoTramiteActivo);
      if (!permitidas.includes(codigoGuia)) {
        throw new BadRequestException(
          `La guía ${codigoGuia} no corresponde al trámite activo del programa (${programa.tipoTramiteActivo}).`,
        );
      }
    }

    if (codigoGuia) {
      const progreso =
        esInstitucional && institucion
          ? await this.avanceProceso.calcularProgresoInstitucion(institucion.id)
          : await this.avanceProceso.calcularProgresoPrograma(dto.programaId!);
      const mensajeBloqueo = validarNuevaCargaEvidencia(codigoGuia, progreso);
      if (mensajeBloqueo) {
        throw new ConflictException(mensajeBloqueo);
      }
    }

    const evidencia = await this.evidenciaRepo.crear({

      nombre: dto.nombre,

      ...(esInstitucional && institucion
        ? { institucion: { connect: { id: institucion.id } } }
        : { programa: { connect: { id: dto.programaId } } }),

      periodo: dto.periodo,

      autor: { connect: { id: usuario.id } },

      nombreArchivo: archivo.originalname,

      responsable: dto.responsable,

      estado: EstadoEvidencia.Borrador,

      requiereChecklistMaestro: codigoGuia === CodigoDocumentoGuia.G1,

      codigoGuia,

      ...(dto.documentoRequeridoId

        ? {

            documentoRequerido: { connect: { id: dto.documentoRequeridoId } },

          }

        : {}),

    });



    const clave = this.almacenamiento.generarClaveEvidencia(
      evidencia.id,
      archivo.originalname,
      1,
      {
        tipoTramite: esInstitucional
          ? institucion!.tipoTramiteActivo
          : programa!.tipoTramiteActivo,
        programaId: esInstitucional ? undefined : dto.programaId,
      },
    );

    try {

      await this.evidenciaRepo.actualizar(evidencia.id, {

        rutaArchivo: clave,

        mimeType: archivo.mimetype,

        tamanoBytes: archivo.size,

        version: 1,

      });



      await this.evidenciaRepo.registrarVersion({

        evidenciaId: evidencia.id,

        numero: 1,

        nombreArchivo: archivo.originalname,

        rutaArchivo: clave,

        mimeType: archivo.mimetype,

        tamanoBytes: archivo.size,

        subidoPorId: usuario.id,

        subidoPorRol: usuario.rol,

      });



      await this.almacenamiento.subirArchivo(

        archivo.buffer,

        clave,

        'evidencias',

        archivo.mimetype,

      );



      await this.evidenciaRepo.registrarHistorial(

        evidencia.id,

        EstadoEvidencia.Borrador,

        publicarVerificado
          ? 'Evidencia cargada por revisor (pendiente de cerrar verificación)'
          : 'Evidencia cargada',

        usuario.id,

      );



      let actualizada = await this.evidenciaRepo.buscarPorId(evidencia.id);

      if (!actualizada) throw new NotFoundException('Evidencia no encontrada tras la carga.');

      if (publicarVerificado) {
        actualizada = await this.publicarEvidenciaVerificadaPorRevisor(
          actualizada.id,
          codigoGuia ?? null,
          usuario,
        );
      }

      return actualizada;

    } catch (err) {

      await this.evidenciaRepo.eliminar(evidencia.id).catch(() => undefined);

      throw err;

    }

  }



  private esSuperAdmin(usuario: UsuarioToken): boolean {

    return usuario.rol === RolUsuario.SuperAdmin;

  }

  private esPublicarComoVerificado(valor?: string): boolean {
    if (!valor) return false;
    const normalizado = valor.trim().toLowerCase();
    return normalizado === 'true' || normalizado === '1' || normalizado === 'si' || normalizado === 'sí';
  }

  /**
   * Revisor corrige y cierra el trámite en un solo paso (G1/G3 → Cumple; G2/G4 → Validado).
   */
  private async publicarEvidenciaVerificadaPorRevisor(
    evidenciaId: string,
    codigoGuia: CodigoDocumentoGuia | null,
    revisor: UsuarioToken,
  ) {
    if (!codigoGuia) {
      throw new BadRequestException(
        'Para publicar como verificado debe indicar la guía del documento (G1–G4).',
      );
    }

    const numeroRevision = 1;
    const mensajeHistorial =
      'Cargado y verificado por el revisor (autocertificación; documento corregido sin depender del profesor).';

    let estadoFinal: EstadoEvidencia;
    let puntajeActual: number | null = null;
    let totalCondicionesActual: number | null = null;

    if (codigoGuia === CodigoDocumentoGuia.G1) {
      estadoFinal = EstadoEvidencia.Cumple;
      puntajeActual = TOTAL_CONDICIONES_DOCUMENTO_MAESTRO;
      totalCondicionesActual = TOTAL_CONDICIONES_DOCUMENTO_MAESTRO;
      await this.evidenciaRepo.guardarEvaluacionesCondicion(
        evidenciaId,
        numeroRevision,
        revisor.id,
        CODIGOS_CONDICION_DOCUMENTO_MAESTRO.map((codigo) => ({
          codigoCondicion: codigo,
          cumple: true,
          observacion: undefined,
        })),
      );
    } else if (codigoGuia === CodigoDocumentoGuia.G3) {
      estadoFinal = EstadoEvidencia.Cumple;
      puntajeActual = TOTAL_CONDICIONES_INSTITUCIONALES;
      totalCondicionesActual = TOTAL_CONDICIONES_INSTITUCIONALES;
      await this.evidenciaRepo.guardarEvaluacionesCondicionInstitucional(
        evidenciaId,
        numeroRevision,
        revisor.id,
        CODIGOS_CONDICION_INSTITUCIONAL.map((codigo) => ({
          codigoCondicion: codigo,
          cumple: true,
          observacion: undefined,
        })),
      );
    } else if (
      codigoGuia === CodigoDocumentoGuia.G2 ||
      codigoGuia === CodigoDocumentoGuia.G4
    ) {
      estadoFinal = EstadoEvidencia.Validado;
    } else {
      throw new BadRequestException('La guía indicada no admite publicación verificada.');
    }

    await this.evidenciaRepo.actualizar(evidenciaId, {
      estado: estadoFinal,
      ...(puntajeActual !== null && totalCondicionesActual !== null
        ? { puntajeActual, totalCondicionesActual }
        : {}),
    });

    await this.evidenciaRepo.registrarHistorial(
      evidenciaId,
      estadoFinal,
      mensajeHistorial,
      revisor.id,
    );

    const actualizada = await this.evidenciaRepo.buscarPorId(evidenciaId);
    if (!actualizada) throw new NotFoundException('Evidencia no encontrada tras la publicación.');
    return actualizada;
  }

  /**
   * Profesor (Cargador) no sube a un periodo cerrado. Revisor, Administrador y SuperAdmin sí.
   * Decisión reversible: quitar esta llamada deja el comportamiento anterior.
   */
  private exigirPeriodoCargable(periodo: string, usuario: UsuarioToken): void {
    if (!REGEX_PERIODO_ACADEMICO.test(periodo)) {
      throw new BadRequestException(mensajePeriodoInvalido(periodo));
    }
    const motivo = motivoBloqueoCargaPeriodo(usuario.rol, periodo);
    if (motivo) throw new BadRequestException(motivo);
  }



  async listar(usuario: UsuarioToken, query: FiltrosEvidenciaDto) {
    const filtrosAplicados = parsearParametrosConsultaEvidencias(query, {
      rolUsuario: usuario.rol,
      usarFts: true,
    });
    filtrosAplicados.estado = this.normalizarEstadoFiltro(filtrosAplicados.estado);
    filtrosAplicados.alcance = await this.alcance.filtroVisibilidad(usuario);

    const [datos, total] = await this.evidenciaRepo.listar(filtrosAplicados);

    return {
      datos,
      total,
      pagina: filtrosAplicados.pagina ?? 1,
      limite: filtrosAplicados.limite ?? 20,
    };
  }



  async conteosPorEstado(usuario: UsuarioToken) {

    const grupos = await this.evidenciaRepo.contarPorEstado(

      await this.alcance.filtroVisibilidad(usuario),

    );

    const conteos = {
      borrador: 0,
      enRevision: 0,
      conObservaciones: 0,
      cumple: 0,
      validado: 0,
      rechazado: 0,
    };

    for (const grupo of grupos) {

      if (grupo.estado === EstadoEvidencia.Borrador) conteos.borrador = grupo._count._all;

      if (grupo.estado === EstadoEvidencia.EnRevision) conteos.enRevision = grupo._count._all;

      if (grupo.estado === EstadoEvidencia.Validado) conteos.validado = grupo._count._all;

      if (grupo.estado === EstadoEvidencia.Rechazado) conteos.rechazado = grupo._count._all;

      if (grupo.estado === EstadoEvidencia.ConObservaciones) {
        conteos.conObservaciones = grupo._count._all;
      }
      if (grupo.estado === EstadoEvidencia.Cumple) conteos.cumple = grupo._count._all;

    }

    return conteos;

  }



  async obtenerPorId(id: string, usuario: UsuarioToken) {

    const evidencia = await this.evidenciaRepo.buscarPorId(id);

    if (!evidencia) return this.lanzarNoEncontradaOProhibida(id);

    try {
      await this.verificarAccesoLectura(evidencia, usuario);
    } catch (error) {
      // No revelar si la evidencia existe cuando el usuario no tiene acceso a ella.
      if (error instanceof ForbiddenException) {
        throw new NotFoundException('Evidencia no encontrada.');
      }
      throw error;
    }

    return evidencia;

  }



  async actualizar(id: string, dto: ActualizarEvidenciaDto, usuario: UsuarioToken) {

    const evidencia = await this.obtenerPorId(id, usuario);

    this.verificarEdicion(evidencia, usuario);

    if (dto.periodo) this.exigirPeriodoCargable(dto.periodo, usuario);

    return this.evidenciaRepo.actualizar(id, dto);

  }



  async reemplazarArchivo(

    id: string,

    archivo: Express.Multer.File,

    usuario: UsuarioToken,

  ) {

    await this.validarArchivo(archivo);



    const evidencia = await this.obtenerPorId(id, usuario);

    this.verificarEdicion(evidencia, usuario);



    const versionActual = evidencia.version ?? 1;

    const versionRegistro = await this.evidenciaRepo.buscarVersion(

      id,

      versionActual,

    );




    if (!transicionPermitida(evidencia.estado, evidencia.estado, evidencia.codigoGuia)) {

      throw new BadRequestException(

        'Solo se puede cargar una nueva versión en borrador, con observaciones o rechazado.',

      );

    }



    if (

      !this.esSuperAdmin(usuario) &&

      usuario.rol === RolUsuario.Cargador &&

      evidencia.autorId !== usuario.id

    ) {

      throw new ForbiddenException('Solo puede actualizar sus propias evidencias.');

    }



    return this.guardarNuevaVersion(
      evidencia,
      versionRegistro,
      archivo,
      usuario,
      `Versión ${(evidencia.version ?? 1) + 1} cargada`,
    );

  }



  /**
   * Revisor y Administrador suben una nueva versión incluso si el documento ya está validado.
   * Se conserva la versión anterior en EvidenciaVersion (quién y con qué rol la subió), el
   * estado no cambia y no se genera AlertaInApp ni correo para el profesor. La firma se valida
   * igual que en la corrección del Cargador; el alcance se comprueba en obtenerPorId (programa
   * asignado o proceso institucional).
   */
  async reemplazarDocumentoGestion(
    id: string,
    archivo: Express.Multer.File,
    usuario: UsuarioToken,
  ) {
    await this.validarArchivo(archivo);
    if (
      usuario.rol !== RolUsuario.Revisor &&
      usuario.rol !== RolUsuario.Administrador &&
      !this.esSuperAdmin(usuario)
    ) {
      throw new ForbiddenException('Solo Revisor o Administrador pueden reemplazar el documento.');
    }
    const evidencia = await this.obtenerPorId(id, usuario);
    if (evidencia.estado === EstadoEvidencia.Borrador) {
      throw new BadRequestException('El borrador lo gestiona su autor; envíelo a revisión primero.');
    }
    if (
      usuario.rol === RolUsuario.Revisor &&
      !esDocumentoAprobado(evidencia.estado)
    ) {
      throw new ConflictException(
        'Solo se puede subir una nueva versión cuando el documento está aprobado (Cumple o Validado).',
      );
    }
    const versionRegistro = await this.evidenciaRepo.buscarVersion(id, evidencia.version ?? 1);
    const nuevaVersion = (evidencia.version ?? 1) + 1;
    return this.guardarNuevaVersion(
      evidencia,
      versionRegistro,
      archivo,
      usuario,
      `Documento reemplazado por ${usuario.rol} (versión ${nuevaVersion}, estado ${evidencia.estado} conservado)`,
      true,
    );
  }

  /**
   * Verifica sin efectos secundarios que el token leído en el navegador sea el de
   * la última descarga firmada de la versión vigente. No firma, no rota ni escribe.
   */
  async verificarFirmaEvidencia(
    id: string,
    firma: string,
    usuario: UsuarioToken,
  ) {
    const evidencia = await this.obtenerPorId(id, usuario);
    const versionRegistro = await this.evidenciaRepo.buscarVersion(
      id,
      evidencia.version ?? 1,
    );
    const firmaVigente = versionRegistro?.firmaDescarga?.trim() ?? null;
    const valida = Boolean(firmaVigente && firma.trim() === firmaVigente);
    return {
      valida,
      mensaje: valida
        ? 'Documento válido: corresponde a la última descarga'
        : 'Este archivo no corresponde a la última descarga de la evidencia. Descarga de nuevo el documento y edita esa copia.',
    };
  }

  /**
   * Valida un candidato del revisor sin crear versión ni tocar firmas. El archivo
   * permanece en el navegador hasta que el usuario confirme la publicación.
   */
  async validarVersionRevisor(
    id: string,
    archivo: Express.Multer.File,
    usuario: UsuarioToken,
  ) {
    await this.validarArchivo(archivo);
    const preparado = await this.prepararCandidatoRevisor(id, archivo, usuario);
    return {
      versionOrigen: preparado.versionOrigen,
      nuevaVersion: preparado.nuevaVersion,
      nombreArchivo: preparado.nombreArchivo,
      mimeType: archivo.mimetype,
      tamanoBytes: archivo.size,
      mensaje: 'Documento validado. Aún no se ha creado ninguna versión.',
    };
  }

  /**
   * Publica el candidato con compare-and-swap sobre la versión y el estado aprobado
   * (Cumple o Validado). Si otra petición cambió la base, responde 409 sin sobrescribir.
   */
  async publicarVersionRevisor(
    id: string,
    archivo: Express.Multer.File,
    versionOrigen: number,
    usuario: UsuarioToken,
  ) {
    await this.validarArchivo(archivo);
    const preparado = await this.prepararCandidatoRevisor(
      id,
      archivo,
      usuario,
      versionOrigen,
    );
    const contexto = await this.contextoAlmacenamientoEvidencia(preparado.evidencia);
    const claveBase = this.almacenamiento.generarClaveEvidencia(
      id,
      preparado.nombreArchivo,
      preparado.nuevaVersion,
      contexto,
    );
    // Clave interna única por intento: si dos publicaciones compiten, el perdedor
    // puede borrar su archivo sin tocar el de la versión ganadora. El nombre visible
    // de la versión sigue siendo el original.
    const extension = /\.[^.]+$/.exec(claveBase)?.[0] ?? '';
    const clave = `${claveBase.slice(0, claveBase.length - extension.length)}-${randomUUID()}${extension}`;

    await this.almacenamiento.subirArchivo(
      archivo.buffer,
      clave,
      'evidencias',
      archivo.mimetype,
    );

    try {
      const actualizada = await this.evidenciaRepo.publicarVersionRevisor({
        evidenciaId: id,
        versionOrigen: preparado.versionOrigen,
        estadoOrigen: preparado.evidencia.estado,
        estadoHistorial: preparado.evidencia.estado,
        firmaOrigen: preparado.firmaOrigen,
        nuevaVersion: preparado.nuevaVersion,
        nombreArchivo: preparado.nombreArchivo,
        rutaArchivo: clave,
        mimeType: archivo.mimetype,
        tamanoBytes: archivo.size,
        subidoPorId: usuario.id,
        subidoPorRol: usuario.rol,
        observacionHistorial: `Versión ${preparado.nuevaVersion} publicada por ${usuario.rol} (estado ${preparado.evidencia.estado} conservado)`,
      });
      if (!actualizada) {
        throw new ConflictException(
          'La evidencia cambió mientras preparabas la versión. Actualiza y vuelve a intentarlo.',
        );
      }
      return actualizada;
    } catch (err) {
      await this.almacenamiento
        .eliminarArchivo(clave, 'evidencias')
        .catch(() => undefined);
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException(
          'Ya existe una versión con ese número. Actualiza el historial y vuelve a intentarlo.',
        );
      }
      throw err;
    }
  }

  private async prepararCandidatoRevisor(
    id: string,
    archivo: Express.Multer.File,
    usuario: UsuarioToken,
    versionOrigenEsperada?: number,
  ) {
    if (usuario.rol !== RolUsuario.Revisor && !this.esSuperAdmin(usuario)) {
      throw new ForbiddenException('Solo el Revisor puede preparar versiones desde este flujo.');
    }
    const evidencia = await this.obtenerPorId(id, usuario);
    if (!esDocumentoAprobado(evidencia.estado)) {
      throw new ConflictException(
        'Solo se puede subir una nueva versión cuando el documento está aprobado (Cumple o Validado).',
      );
    }
    const versionOrigen = evidencia.version ?? 1;
    if (
      versionOrigenEsperada !== undefined &&
      versionOrigenEsperada !== versionOrigen
    ) {
      throw new ConflictException(
        'La versión vigente cambió mientras preparabas el documento. Actualiza y vuelve a intentarlo.',
      );
    }
    const versionRegistro = await this.evidenciaRepo.buscarVersion(id, versionOrigen);
    if (!versionRegistro) {
      throw new NotFoundException('Versión vigente no encontrada.');
    }
    if (!versionRegistro.firmaDescarga) {
      throw new BadRequestException(
        'Descarga el documento firmado antes de subir una nueva versión.',
      );
    }
    await this.docx.validarFirmaSubida(archivo.buffer, versionRegistro.firmaDescarga);

    return {
      evidencia,
      versionOrigen,
      nuevaVersion: versionOrigen + 1,
      firmaOrigen: versionRegistro.firmaDescarga,
      nombreArchivo:
        versionRegistro.nombreArchivo?.trim() ||
        evidencia.nombreArchivo?.trim() ||
        decodificarNombreArchivoMultipart(archivo.originalname),
    };
  }

  /** Registra la versión nueva, conserva la anterior y deja constancia en el historial. */
  private async guardarNuevaVersion(
    evidencia: Awaited<ReturnType<DocumentosService['obtenerPorId']>>,
    versionRegistro: {
      nombreArchivo?: string | null;
      firmaDescarga?: string | null;
    } | null,
    archivo: Express.Multer.File,
    usuario: UsuarioToken,
    textoHistorial: string,
    requiereFirmaDescarga = false,
  ) {
    if (requiereFirmaDescarga && !versionRegistro?.firmaDescarga) {
      throw new BadRequestException(
        'Descarga el documento firmado antes de subir una nueva versión.',
      );
    }
    // Misma regla para Cargador y Revisor: si la versión vigente se descargó, el archivo
    // subido debe traer exactamente la firma de esa descarga.
    await this.docx.validarFirmaSubida(
      archivo.buffer,
      versionRegistro?.firmaDescarga,
    );

    const nuevaVersion = (evidencia.version ?? 1) + 1;

    // El nombre del archivo no se renombra al subir correcciones: se conserva el
    // nombre original de la versión (evita stems distintos o "(2).docx" del SO).
    const nombreArchivoOriginal =
      versionRegistro?.nombreArchivo?.trim() ||
      evidencia.nombreArchivo?.trim() ||
      decodificarNombreArchivoMultipart(archivo.originalname);

    const contextoClave = await this.contextoAlmacenamientoEvidencia(evidencia);
    const claveBase = this.almacenamiento.generarClaveEvidencia(
      evidencia.id,
      nombreArchivoOriginal,
      nuevaVersion,
      contextoClave,
    );
    const extension = /\.[^.]+$/.exec(claveBase)?.[0] ?? '';
    const clave = `${claveBase.slice(0, claveBase.length - extension.length)}-${randomUUID()}${extension}`;

    await this.almacenamiento.subirArchivo(
      archivo.buffer,
      clave,
      'evidencias',
      archivo.mimetype,
    );

    try {
      const actualizada = await this.evidenciaRepo.registrarVersionConCas({
        evidenciaId: evidencia.id,
        versionOrigen: evidencia.version ?? 1,
        estadoOrigen: evidencia.estado,
        estadoHistorial: evidencia.estado,
        firmaOrigen: versionRegistro?.firmaDescarga ?? null,
        nuevaVersion,
        nombreArchivo: nombreArchivoOriginal,
        rutaArchivo: clave,
        mimeType: archivo.mimetype,
        tamanoBytes: archivo.size,
        subidoPorId: usuario.id,
        subidoPorRol: usuario.rol,
        observacionHistorial: textoHistorial,
      });
      if (!actualizada) {
        throw new ConflictException(
          'La evidencia cambió mientras se preparaba la nueva versión. Actualiza y vuelve a intentarlo.',
        );
      }
      return actualizada;
    } catch (err) {
      await this.almacenamiento
        .eliminarArchivo(clave, 'evidencias')
        .catch(() => undefined);
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException(
          'Ya existe una versión con ese número. Actualiza el historial y vuelve a intentarlo.',
        );
      }
      throw err;
    }
  }

  /**
   * Usabilidad (periodos): periodos con documentos visibles para el usuario. El frontend muestra
   * los del año actual y futuros como vigentes y el resto como «Históricos».
   */
  async listarPeriodosConDatos(): Promise<{ periodos: string[] }> {
    return { periodos: await this.evidenciaRepo.listarPeriodosConDatos() };
  }

  async eliminar(id: string, usuario: UsuarioToken) {

    const evidencia = await this.obtenerPorId(id, usuario);

    if (evidencia.estado !== EstadoEvidencia.Borrador) {
      throw new ConflictException('Solo se pueden eliminar evidencias en estado Borrador.');
    }
    this.verificarEdicion(evidencia, usuario);



    if (evidencia.rutaArchivo) {

      await this.almacenamiento.eliminarArchivo(evidencia.rutaArchivo, 'evidencias');

    }



    return this.evidenciaRepo.eliminar(id);

  }



  async enviarRevision(id: string, usuario: UsuarioToken) {

    const evidencia = await this.obtenerPorId(id, usuario);



    if (!transicionPermitida(evidencia.estado, EstadoEvidencia.EnRevision, evidencia.codigoGuia)) {

      throw new BadRequestException(

        'Solo borradores, documentos con observaciones o rechazados pueden enviarse a revisión.',

      );

    }

    if (
      (evidencia.estado === EstadoEvidencia.ConObservaciones ||
        evidencia.estado === EstadoEvidencia.Rechazado) &&
      (evidencia.version ?? 1) < 2
    ) {
      throw new BadRequestException(
        'Debe subir la versión corregida del documento antes de reenviarlo a revisión.',
      );
    }



    if (
      !this.esSuperAdmin(usuario) &&
      (usuario.rol === RolUsuario.Cargador || usuario.rol === RolUsuario.Revisor) &&
      evidencia.autorId !== usuario.id
    ) {
      throw new ForbiddenException('Solo puede enviar sus propias evidencias.');
    }



    const actualizada = await this.evidenciaRepo.actualizar(id, {

      estado: EstadoEvidencia.EnRevision,

      observaciones: null,

    });



    await this.evidenciaRepo.registrarHistorial(

      id,

      EstadoEvidencia.EnRevision,

      'Enviada a revisión',

      usuario.id,

    );

    const revisores = await this.notificacionesDestinatarios.idsRevisoresParaPrograma(
      evidencia.programaId,
    );
    const mensajeRevision = `Nueva evidencia en revisión: "${evidencia.nombre}".`;
    const versionRevision = evidencia.version ?? 1;
    const plantillaRevision = plantillaRevisionPendiente({
      nombreEvidencia: evidencia.nombre,
      evidenciaId: id,
      programaId: evidencia.programaId,
    });
    for (const revisorId of [...new Set(revisores)]) {
      await this.notificacionesDespacho.notificar({
        claveEvento: claveRevisionPendiente(id, versionRevision, revisorId),
        usuarioId: revisorId,
        mensaje: mensajeRevision,
        tipo: 'revision_pendiente',
        asuntoCorreo: plantillaRevision.asunto,
        metadata: { evidenciaId: id, programaId: evidencia.programaId },
        plantilla: plantillaRevision,
      });
    }

    return actualizada;

  }



  async dictaminar(id: string, dto: DictaminarDto, revisor: UsuarioToken) {

    if (!rolPuedeDictaminar(revisor.rol)) {

      throw new ForbiddenException(

        'Solo el revisor asignado al programa puede dictaminar evidencias.',

      );

    }



    const evidencia = await this.evidenciaRepo.buscarPorId(id);

    if (!evidencia) return this.lanzarNoEncontradaOProhibida(id);



    await this.exigirAlcanceSobreEvidencia(revisor, evidencia);



    if (evidencia.estado !== EstadoEvidencia.EnRevision) {

      throw new BadRequestException('Solo se pueden dictaminar evidencias en revisión.');

    }



    const guiaDocumento = this.resolverGuiaEvidencia(evidencia);
    // Decisión del PO (06/10): G2 y G4 no se puntúan por condiciones.
    const guiaSinPuntaje = esGuiaSinPuntaje(guiaDocumento);

    if (guiaSinPuntaje && (dto.condiciones?.length || dto.condicionesInstitucionales?.length)) {
      throw new BadRequestException(
        `El ${guiaDocumento} no se evalúa por condiciones: apruébelo o déjelo «Con observaciones» con el texto de corrección.`,
      );
    }

    if (!guiaDocumento && (dto.condiciones?.length || dto.condicionesInstitucionales?.length)) {
      throw new BadRequestException(
        'El documento sin guía no se evalúa por condiciones: dictamínelo como Validado o Rechazado.',
      );
    }

    const usaChecklistPrograma =
      !guiaSinPuntaje &&
      (guiaDocumento === CodigoDocumentoGuia.G1 ||
        (dto.condiciones && dto.condiciones.length > 0));

    const usaChecklistInstitucional =
      !guiaSinPuntaje &&
      (guiaDocumento === CodigoDocumentoGuia.G3 ||
        (dto.condicionesInstitucionales &&
          dto.condicionesInstitucionales.length > 0));



    let estadoFinal = dto.estado;
    let puntajeActual: number | null = null;
    let totalCondicionesActual: number | null = null;
    let observacionesResumen = dto.observaciones;

    if (usaChecklistPrograma) {
      if (!dto.condiciones || dto.condiciones.length !== CODIGOS_CONDICION_DOCUMENTO_MAESTRO.length) {
        throw new BadRequestException(
          'Debe evaluar las 9 condiciones del documento maestro de programa (G1).',
        );
      }

      const codigosRecibidos = new Set(dto.condiciones.map((c) => c.codigo));
      for (const codigo of CODIGOS_CONDICION_DOCUMENTO_MAESTRO) {
        if (!codigosRecibidos.has(codigo)) {
          throw new BadRequestException(
            `Falta la condición ${etiquetaCondicion(codigo)} en el dictamen.`,
          );
        }
      }

      for (const condicion of dto.condiciones) {
        if (!condicion.cumple && !condicion.observacion?.trim()) {
          throw new BadRequestException(
            `La condición ${etiquetaCondicion(condicion.codigo)} requiere una observación.`,
          );
        }
      }

      // D1: el checklist produce Cumple (9/9) o Con observaciones (n<9); nunca Rechazado.
      const resultado = resolverChecklist(dto.condiciones, TOTAL_CONDICIONES_DOCUMENTO_MAESTRO);
      puntajeActual = resultado.puntaje;
      totalCondicionesActual = resultado.totalCondiciones;
      estadoFinal = resultado.estado;

      await this.evidenciaRepo.guardarEvaluacionesCondicion(
        id,
        evidencia.version,
        revisor.id,
        dto.condiciones.map((c) => ({
          codigoCondicion: c.codigo,
          cumple: c.cumple,
          observacion: c.observacion,
        })),
      );

      const lineasObservacion = dto.condiciones
        .filter((c) => !c.cumple && c.observacion?.trim())
        .map((c) => `• ${etiquetaCondicion(c.codigo)}: ${c.observacion?.trim()}`);
      observacionesResumen =
        lineasObservacion.length > 0 ? lineasObservacion.join('\n') : dto.observaciones;
    } else if (usaChecklistInstitucional) {
      if (
        !dto.condicionesInstitucionales ||
        dto.condicionesInstitucionales.length !==
          CODIGOS_CONDICION_INSTITUCIONAL.length
      ) {
        throw new BadRequestException(
          'Debe evaluar las 6 condiciones institucionales del documento maestro (G3).',
        );
      }

      const codigosRecibidos = new Set(
        dto.condicionesInstitucionales.map((c) => c.codigo),
      );
      for (const codigo of CODIGOS_CONDICION_INSTITUCIONAL) {
        if (!codigosRecibidos.has(codigo)) {
          throw new BadRequestException(
            `Falta la condición ${etiquetaCondicionInstitucional(codigo)} en el dictamen.`,
          );
        }
      }

      for (const condicion of dto.condicionesInstitucionales) {
        if (!condicion.cumple && !condicion.observacion?.trim()) {
          throw new BadRequestException(
            `La condición ${etiquetaCondicionInstitucional(condicion.codigo)} requiere una observación.`,
          );
        }
      }

      // D1 aplicado a G3: Cumple (6/6) o Con observaciones (n<6).
      const resultado = resolverChecklist(
        dto.condicionesInstitucionales,
        TOTAL_CONDICIONES_INSTITUCIONALES,
      );
      puntajeActual = resultado.puntaje;
      totalCondicionesActual = resultado.totalCondiciones;
      estadoFinal = resultado.estado;

      await this.evidenciaRepo.guardarEvaluacionesCondicionInstitucional(
        id,
        evidencia.version,
        revisor.id,
        dto.condicionesInstitucionales.map((c) => ({
          codigoCondicion: c.codigo,
          cumple: c.cumple,
          observacion: c.observacion,
        })),
      );

      const lineasObservacion = dto.condicionesInstitucionales
        .filter((c) => !c.cumple && c.observacion?.trim())
        .map(
          (c) =>
            `• ${etiquetaCondicionInstitucional(c.codigo)}: ${c.observacion?.trim()}`,
        );
      observacionesResumen =
        lineasObservacion.length > 0 ? lineasObservacion.join('\n') : dto.observaciones;
    } else if (guiaSinPuntaje) {
      // G2/G4: aprobar (Validado) o «Con observaciones» con texto de corrección; el Cargador
      // corrige y sube una versión nueva (mismo ciclo que G1). Ya no se usa «Rechazado».
      if (estadoFinal !== EstadoEvidencia.Validado && estadoFinal !== EstadoEvidencia.ConObservaciones) {
        throw new BadRequestException(
          `El dictamen del ${guiaDocumento} debe ser «Validado» (aprobado) o «Con observaciones».`,
        );
      }
      const tieneTextoCorreccion =
        !!dto.observaciones?.trim() || !!dto.comentariosInline?.some((c) => c.texto?.trim());
      if (estadoFinal === EstadoEvidencia.ConObservaciones && !tieneTextoCorreccion) {
        throw new BadRequestException(
          'Registra el texto de corrección para dejar el documento «Con observaciones».',
        );
      }
    } else {
      // Documentos sin guía (legado): decisión explícita del Revisor.
      if (
        estadoFinal !== EstadoEvidencia.Validado &&
        estadoFinal !== EstadoEvidencia.Rechazado
      ) {
        throw new BadRequestException('El dictamen debe ser Validado o Rechazado.');
      }
    }

    if (!estadoFinal) {
      throw new BadRequestException('El dictamen debe incluir un estado válido.');
    }

    if (
      !transicionPermitida(
        EstadoEvidencia.EnRevision,
        estadoFinal,
        guiaDocumento,
      )
    ) {
      throw new BadRequestException(
        `El dictamen no puede dejar la evidencia en ${estadoFinal} según su guía y su estado actual.`,
      );
    }


    observacionesResumen = this.combinarComentariosInline(
      observacionesResumen,
      dto.comentariosInline,
    );

    if (dto.comentariosInline?.length) {
      const usuarioRevisor = await this.evidenciaRepo
        .buscarUsuarioNombre(revisor.id)
        .catch(() => null);
      const autor = usuarioRevisor?.nombre?.trim() || 'Revisor SIAC';
      const comentariosPersistir = dto.comentariosInline
        .filter((c) => c.texto?.trim())
        .map((c) => ({
          hunkId: c.hunkId?.trim() || undefined,
          anchor: c.anchor?.trim() || undefined,
          quote: c.quote?.trim() || c.cita?.trim() || undefined,
          texto: c.texto.trim(),
          autor,
        }));
      if (comentariosPersistir.length > 0) {
        try {
          await this.evidenciaRepo.guardarComentariosVersion(
            id,
            evidencia.version ?? 1,
            revisor.id,
            comentariosPersistir,
          );
        } catch (err) {
          this.logger.error(
            `No se pudieron persistir ${comentariosPersistir.length} comentarios de evidencia ${id} v${evidencia.version ?? 1}. Aplique las migraciones pendientes (pnpm prisma:deploy). Detalle: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
    }

    await this.evidenciaRepo.actualizar(id, {
      estado: estadoFinal,
      observaciones: observacionesResumen,
      ...(puntajeActual !== null && totalCondicionesActual !== null
        ? { puntajeActual, totalCondicionesActual }
        : {}),
    });

    await this.evidenciaRepo.registrarHistorial(
      id,
      estadoFinal,
      observacionesResumen,
      revisor.id,
    );

    if (evidencia.programaId) {
      await this.avancePrograma.recalcularPorcentajeAvance(evidencia.programaId);
    }

    const { tipo, mensaje } = this.construirNotificacionDictamen(
      evidencia.nombre,
      estadoFinal,
      observacionesResumen,
      puntajeActual,
      totalCondicionesActual,
    );

    // T-007.3c: clave `dictamen:{evidenciaId}:v{version}:{usuarioId}` (HU-006 sin cambio visible).
    const plantillaDictamenCorreo = plantillaDictamen({
      tipo,
      mensaje,
      evidenciaId: id,
    });
    await this.notificacionesDespacho.notificar({
      claveEvento: claveDictamen(id, evidencia.version ?? 1, evidencia.autorId),
      usuarioId: evidencia.autorId,
      mensaje,
      tipo,
      asuntoCorreo: ASUNTOS_CORREO_DICTAMEN[tipo] ?? plantillaDictamenCorreo.asunto,
      metadata: { evidenciaId: id },
      plantilla: plantillaDictamenCorreo,
    });

    if (
      estadoFinal === EstadoEvidencia.ConObservaciones &&
      usaChecklistPrograma &&
      dto.condiciones &&
      evidencia.rutaArchivo
    ) {
      await this.procesarDocxConObservaciones(
        id,
        evidencia.version ?? 1,
        evidencia.rutaArchivo,
        dto.condiciones,
        revisor.id,
        revisor.rol,
      );
    }

    return this.evidenciaRepo.buscarPorId(id);
  }

  private construirNotificacionDictamen(
    nombre: string,
    estado: EstadoEvidencia,
    observaciones: string | undefined,
    puntaje: number | null,
    totalCondiciones: number | null,
  ): { tipo: string; mensaje: string } {
    const textoPuntaje =
      puntaje !== null && totalCondiciones !== null
        ? ` (${formatearPuntaje(puntaje, totalCondiciones)})`
        : '';
    const detalle = observaciones ?? 'Revisa las condiciones marcadas.';

    switch (estado) {
      case EstadoEvidencia.Cumple:
        return {
          tipo: 'dictamen_cumple',
          mensaje: `Tu evidencia "${nombre}" cumple todas las condiciones${textoPuntaje}.`,
        };
      case EstadoEvidencia.Validado:
        return {
          tipo: 'dictamen_validado',
          mensaje: `Tu evidencia "${nombre}" fue aprobada.`,
        };
      case EstadoEvidencia.ConObservaciones:
      default:
        // `Rechazado` solo existe para evidencias legadas sin guía: el flujo G1-G4
        // comunica siempre «Con observaciones» (decisión del PO, 13/10).
        return {
          tipo: 'dictamen_con_observaciones',
          mensaje: `Tu evidencia "${nombre}" quedó con observaciones${textoPuntaje}: ${detalle}`,
        };
    }
  }



  async listarMisRevisionesRevisor(

    usuario: UsuarioToken,

    pagina = 1,

    limite = 20,

  ) {

    if (!rolPuedeDictaminar(usuario.rol)) {

      throw new ForbiddenException('Solo el revisor puede consultar sus revisiones.');

    }

    if (this.esSuperAdmin(usuario)) {
      return this.evidenciaRepo.listarEnviosRevisionParaRevisor(pagina, limite);
    }

    const programaIds = await this.alcance.idsProgramasAsignados(usuario.id);
    const incluirInstitucional = await this.alcance.esResponsableProcesoInstitucional(usuario.id);

    return this.evidenciaRepo.listarEnviosRevisionParaRevisor(
      pagina,
      limite,
      programaIds,
      incluirInstitucional,
    );

  }



  private async procesarDocxConObservaciones(

    evidenciaId: string,

    numeroVersion: number,

    rutaArchivo: string,

    condiciones: DictaminarDto['condiciones'],

    revisorId: string,

    _rolRevisor: RolUsuario,

  ) {

    if (!condiciones?.length) return;



    const bufferOriginal = await this.almacenamiento.obtenerBuffer(

      rutaArchivo,

      'evidencias',

    );



    const zonas = condiciones

      .filter((c) => !c.cumple)

      .map((c, indice) => ({

        codigoCondicion: c.codigo,

        etiqueta: etiquetaCondicion(c.codigo),

        observacion: c.observacion?.trim() ?? '',

        idPermiso: 100 + indice,

      }));



    const procesado = await this.docx.procesarDocxPostDictamen(

      bufferOriginal,

      evidenciaId,

      numeroVersion,

      zonas,

    );



    await this.almacenamiento.subirArchivo(

      procesado.buffer,

      rutaArchivo,

      'evidencias',

      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',

    );



    await this.evidenciaRepo.actualizarVersion(evidenciaId, numeroVersion, {

      firmaDescarga: procesado.firmaDescarga,

      textoBaseAuditoria: procesado.textoBaseAuditoria,

      tamanoBytes: procesado.buffer.length,

    });

  }



  async obtenerEvaluacionesCondicion(
    id: string,
    usuario: UsuarioToken,
    numeroRevision?: number,
  ) {

    await this.obtenerPorId(id, usuario);

    const evaluaciones = await this.evidenciaRepo.listarEvaluacionesCondicion(
      id,
      numeroRevision,
    );

    if (evaluaciones.length === 0) return [];

    if (numeroRevision !== undefined) {

      return evaluaciones.filter((e) => e.numeroRevision === numeroRevision);

    }

    const ultimaRevision = evaluaciones[0].numeroRevision;

    return evaluaciones.filter((e) => e.numeroRevision === ultimaRevision);

  }

  async obtenerEvaluacionesCondicionInstitucional(
    id: string,
    usuario: UsuarioToken,
    numeroRevision?: number,
  ) {
    await this.obtenerPorId(id, usuario);

    const evaluaciones =
      await this.evidenciaRepo.listarEvaluacionesCondicionInstitucional(
        id,
        numeroRevision,
      );

    if (evaluaciones.length === 0) return [];

    if (numeroRevision !== undefined) {
      return evaluaciones.filter((e) => e.numeroRevision === numeroRevision);
    }

    const ultimaRevision = evaluaciones[0].numeroRevision;
    return evaluaciones.filter((e) => e.numeroRevision === ultimaRevision);
  }



  async obtenerHistorial(id: string, usuario: UsuarioToken) {

    await this.obtenerPorId(id, usuario);

    return this.evidenciaRepo.obtenerHistorial(id);

  }



  async listarVersiones(id: string, usuario: UsuarioToken) {

    await this.obtenerPorId(id, usuario);

    return this.evidenciaRepo.listarVersiones(id);

  }



  async obtenerUrlDescarga(id: string, usuario: UsuarioToken, version?: number) {

    const evidencia = await this.obtenerPorId(id, usuario);



    if (version !== undefined) {

      const versionRegistro = await this.evidenciaRepo.buscarVersion(id, version);

      if (!versionRegistro) {

        throw new NotFoundException('Versión no encontrada.');

      }

      return this.almacenamiento.generarUrlFirmada(versionRegistro.rutaArchivo, 'evidencias');

    }



    if (!evidencia.rutaArchivo) {

      throw new NotFoundException('Archivo no disponible.');

    }



    return this.almacenamiento.generarUrlFirmada(evidencia.rutaArchivo, 'evidencias');

  }



  async obtenerContenidoArchivo(
    id: string,
    usuario: UsuarioToken,
    version?: number,
  ): Promise<{ buffer: Buffer; nombreArchivo: string; mimeType: string }> {
    return this.obtenerArchivoEvidencia(id, usuario, version, true);
  }

  /** Vista previa: inyecta comentarios pero no genera ni rota `firmaDescarga`. */
  async obtenerPreviewArchivo(
    id: string,
    usuario: UsuarioToken,
    version?: number,
  ): Promise<{ buffer: Buffer; nombreArchivo: string; mimeType: string }> {
    return this.obtenerArchivoEvidencia(id, usuario, version, false);
  }

  private async obtenerArchivoEvidencia(
    id: string,
    usuario: UsuarioToken,
    version: number | undefined,
    firmarDescarga: boolean,
  ): Promise<{ buffer: Buffer; nombreArchivo: string; mimeType: string }> {

    const evidencia = await this.obtenerPorId(id, usuario);

    let rutaArchivo = evidencia.rutaArchivo;

    let nombreArchivo = evidencia.nombreArchivo;

    let numeroVersion = evidencia.version ?? 1;

    let mimeType =

      evidencia.mimeType ??

      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';



    if (version !== undefined) {

      const versionRegistro = await this.evidenciaRepo.buscarVersion(id, version);

      if (!versionRegistro) {

        throw new NotFoundException('Versión no encontrada.');

      }

      rutaArchivo = versionRegistro.rutaArchivo;

      nombreArchivo = versionRegistro.nombreArchivo;

      numeroVersion = versionRegistro.numero;

      mimeType =

        versionRegistro.mimeType ??

        'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    }



    if (!rutaArchivo) {

      throw new NotFoundException('Archivo no disponible.');

    }



    let buffer = await this.almacenamiento.obtenerBuffer(rutaArchivo, 'evidencias');



    // Comentarios del revisor acumulados (v1..vN) anclados en Word.
    const comentarios = await this.evidenciaRepo.listarComentariosHastaVersion(
      id,
      numeroVersion,
    );

    if (comentarios.length > 0) {
      try {
        const resultado = await this.docx.inyectarComentariosWord(
          buffer,
          comentarios.map((c) => ({
            quote: c.quote ?? '',
            body: c.texto,
            autor: c.autor,
            fecha: c.createdAt,
          })),
        );
        buffer = resultado.buffer;
        if (resultado.inyectados === 0) {
          const soloDeEstaVersion = comentarios.every(
            (c) => (c.numeroVersion ?? numeroVersion) === numeroVersion,
          );
          this.logger.error(
            `Comentarios de evidencia ${id} v<=${numeroVersion}: 0 de ${comentarios.length} anclados (${resultado.omitidos} omitidos).`,
          );
          if (soloDeEstaVersion) {
            throw new BadRequestException(
              'No se pudieron anclar los comentarios del revisor en el documento. Intente de nuevo o contacte al administrador.',
            );
          }
          this.logger.warn(
            `Se sirve v${numeroVersion} sin comentarios de versiones previas (texto ya corregido).`,
          );
        }
        if (resultado.omitidos > 0) {
          this.logger.warn(
            `Comentarios de evidencia ${id} v<=${numeroVersion}: ${resultado.omitidos} omitidos por cita sin coincidencia.`,
          );
        }
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        this.logger.error(
          `No se pudieron inyectar comentarios en evidencia ${id} v<=${numeroVersion}: ${err instanceof Error ? err.message : err}`,
        );
        throw new BadRequestException(
          'No se pudo preparar el documento con los comentarios del revisor. Intente de nuevo o contacte al administrador.',
        );
      }
    }

    // Solo una descarga explícita firma y rota el token. La vista previa no toca la BD.
    if (firmarDescarga) {
      const firmaDescarga = this.docx.generarValorFirma(id, numeroVersion);

      try {
        buffer = await this.docx.firmarDescarga(buffer, firmaDescarga);

        await this.evidenciaRepo.actualizarVersion(id, numeroVersion, {
          firmaDescarga,
        });
      } catch (err) {
        this.logger.warn(
          `No se pudo firmar la descarga de evidencia ${id} v${numeroVersion}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }



    return { buffer, nombreArchivo, mimeType };

  }



  private async validarArchivo(archivo: Express.Multer.File) {

    if (!archivo) throw new BadRequestException('Se requiere un archivo.');

    const extension = archivo.originalname.split('.').pop()?.toLowerCase();

    if (extension !== 'docx') {

      throw new BadRequestException(

        'Solo se permiten documentos Word (.docx) para que el revisor pueda editarlos.',

      );

    }

    if (!TIPOS_PERMITIDOS.includes(archivo.mimetype)) {

      const mime = (archivo.mimetype ?? '').toLowerCase();

      const mimeAceptado =

        mime === '' ||

        mime === 'application/octet-stream' ||

        mime === 'application/zip' ||

        mime === 'application/x-zip-compressed';

      if (!mimeAceptado) {

        throw new BadRequestException(

          'Formato no válido. Suba un archivo .docx de Microsoft Word.',

        );

      }

    }

    this.docx.validarEsDocxZip(archivo.buffer);

    if (archivo.size > TAMANO_MAXIMO) {

      throw new BadRequestException('El archivo supera el tamaño máximo de 20 MB.');

    }
    await this.docx.validarContenidoDocxSeguro(archivo.buffer);

  }



  /** Respuesta uniforme para no revelar la existencia de evidencias ajenas o inexistentes. */
  private async lanzarNoEncontradaOProhibida(_id: string): Promise<never> {
    throw new NotFoundException('Evidencia no encontrada.');
  }

  private async verificarAccesoLectura(

    evidencia: { id: string; estado: EstadoEvidencia; autorId: string; programaId: string | null },

    usuario: UsuarioToken,

  ) {

    // Regla de borradores: solo su autor los ve, también frente a Administrador y SuperAdmin.
    // Cubre detalle, historial, versiones, comentarios, comparación y descargas/URL firmadas.
    if (!puedeVerBorrador(evidencia, usuario.id)) {
      throw new ForbiddenException('El borrador solo lo consulta quien lo subió.');
    }

    if (this.esSuperAdmin(usuario)) return;



    if (usuario.rol === RolUsuario.Cargador) {

      if (evidencia.autorId !== usuario.id) {

        throw new ForbiddenException('No tiene acceso a esta evidencia.');

      }

      await this.exigirAlcanceSobreEvidencia(usuario, evidencia);

      return;

    }



    if (usuario.rol === RolUsuario.Revisor) {

      if (evidencia.estado === EstadoEvidencia.Borrador) {

        throw new ForbiddenException('El revisor no consulta borradores.');

      }

      await this.exigirAlcanceSobreEvidencia(usuario, evidencia);

      return;

    }




  }



  private async contextoAlmacenamientoEvidencia(evidencia: {
    programaId: string | null;
  }): Promise<{ tipoTramite: string | null; programaId: string | null }> {
    if (!evidencia.programaId) {
      return { tipoTramite: null, programaId: null };
    }
    const programa = await this.evidenciaRepo.buscarPrograma(evidencia.programaId);
    return {
      tipoTramite: programa?.tipoTramiteActivo ?? null,
      programaId: evidencia.programaId,
    };
  }

  private async exigirProgramaAsignado(usuario: UsuarioToken, programaId: string) {

    if (this.esSuperAdmin(usuario)) return;

    const asignado = await this.alcance.estaAsignado(usuario.id, programaId);

    if (!asignado) {

      throw new ForbiddenException('No tiene este programa asignado.');

    }

  }

  private async exigirResponsableInstitucional(usuario: UsuarioToken) {
    if (this.esSuperAdmin(usuario)) return;
    const responsable = await this.alcance.esResponsableProcesoInstitucional(usuario.id);
    if (!responsable) {
      throw new ForbiddenException(
        'No está asignado como responsable del proceso institucional (G3/G4).',
      );
    }
  }

  private async exigirAlcanceSobreEvidencia(
    usuario: UsuarioToken,
    evidencia: { programaId: string | null; institucionId?: string | null },
  ) {
    if (this.esSuperAdmin(usuario)) return;
    if (evidencia.programaId) {
      await this.exigirProgramaAsignado(usuario, evidencia.programaId);
      return;
    }
    if (evidencia.institucionId) {
      await this.exigirResponsableInstitucional(usuario);
    }
  }



  /** Evidencias G3/G4 (institucionales) no tienen programaId; omitir verificación de alcance. */

  private async exigirProgramaAsignadoSiAplica(usuario: UsuarioToken, programaId: string | null) {

    if (!programaId) return;

    await this.exigirProgramaAsignado(usuario, programaId);

  }



  private verificarEdicion(

    evidencia: { estado: EstadoEvidencia; autorId: string },

    usuario: UsuarioToken,

  ) {
    const estadosEditables: EstadoEvidencia[] = [
      EstadoEvidencia.Borrador,
      EstadoEvidencia.ConObservaciones,
      EstadoEvidencia.Rechazado,
    ];
    if (!estadosEditables.includes(evidencia.estado)) {
      throw new ConflictException(
        'Solo se puede modificar una evidencia en borrador, con observaciones o rechazada.',
      );
    }

    if (this.esSuperAdmin(usuario)) return;

    if (usuario.rol === RolUsuario.Cargador && evidencia.autorId !== usuario.id) {

      throw new ForbiddenException('Solo puede editar sus propias evidencias.');

    }

    if (

      usuario.rol === RolUsuario.Administrador

    ) {

      throw new ForbiddenException('No tiene permiso para editar evidencias.');

    }

  }

  private resolverGuiaEvidencia(evidencia: {
    codigoGuia?: CodigoDocumentoGuia | null;
    requiereChecklistMaestro: boolean;
  }): CodigoDocumentoGuia | null {
    if (evidencia.codigoGuia) return evidencia.codigoGuia;
    if (evidencia.requiereChecklistMaestro) return CodigoDocumentoGuia.G1;
    return null;
  }


  private normalizarEstadoFiltro(
    estado: FiltrosEvidencia['estado'] | string | undefined,
  ): EstadoEvidencia | undefined {
    if (!estado) return undefined;
    const mapa: Record<string, EstadoEvidencia> = {
      Borrador: EstadoEvidencia.Borrador,
      EnRevision: EstadoEvidencia.EnRevision,
      Validado: EstadoEvidencia.Validado,
      Rechazado: EstadoEvidencia.Rechazado,
      ConObservaciones: EstadoEvidencia.ConObservaciones,
      Cumple: EstadoEvidencia.Cumple,
      // Aliases legacy → estados canónicos actuales (HU-003 D1).
      Aprobado: EstadoEvidencia.Validado,
      Validada: EstadoEvidencia.Validado,
      NoCumple: EstadoEvidencia.ConObservaciones,
      EnCorreccion: EstadoEvidencia.ConObservaciones,
      Correccion: EstadoEvidencia.ConObservaciones,
      Rechazada: EstadoEvidencia.Rechazado,
      Pendiente: EstadoEvidencia.EnRevision,
      EnProceso: EstadoEvidencia.EnRevision,
      'EnRevisión': EstadoEvidencia.EnRevision,
    };
    return mapa[estado];
  }


  private combinarComentariosInline(

    observaciones: string | null | undefined,

    comentarios?: DictaminarDto['comentariosInline'],

  ): string | undefined {

    const validos = (comentarios ?? []).filter((c) => c.texto?.trim());

    if (validos.length === 0) return observaciones ?? undefined;

    const bloque = [

      'Comentarios sobre el documento:',

      ...validos.map((comentario) => {

        const cita = comentario.quote?.trim() || comentario.cita?.trim();

        return `• ${cita ? `«${cita}» — ` : ''}${comentario.texto.trim()}`;

      }),

    ].join('\n');

    return observaciones?.trim() ? `${observaciones}\n\n${bloque}` : bloque;

  }


  async compararVersiones(

    id: string,

    versionA: number,

    versionB: number,

    usuario: UsuarioToken,

  ) {

    await this.obtenerPorId(id, usuario);



    if (

      !Number.isInteger(versionA) ||

      !Number.isInteger(versionB) ||

      versionA < 1 ||

      versionB < 1

    ) {

      throw new BadRequestException(

        'Las versiones a comparar deben ser números enteros positivos.',

      );

    }

    if (versionA === versionB) {

      throw new BadRequestException(

        'Seleccione dos versiones diferentes para comparar.',

      );

    }



    const [registroA, registroB] = await Promise.all([

      this.evidenciaRepo.buscarVersion(id, versionA),

      this.evidenciaRepo.buscarVersion(id, versionB),

    ]);

    if (!registroA) throw new NotFoundException(`Versión ${versionA} no encontrada.`);

    if (!registroB) throw new NotFoundException(`Versión ${versionB} no encontrada.`);



    const [bufferA, bufferB] = await Promise.all([

      this.almacenamiento.obtenerBuffer(registroA.rutaArchivo, 'evidencias'),

      this.almacenamiento.obtenerBuffer(registroB.rutaArchivo, 'evidencias'),

    ]);



    const diff = await this.docx.compararVersiones(bufferA, bufferB);

    return {

      ...diff,

      versionA,

      versionB,

      nombreArchivoA: registroA.nombreArchivo,

      nombreArchivoB: registroB.nombreArchivo,

    };

  }


  async listarComentarios(id: string, usuario: UsuarioToken, version?: number) {

    const evidencia = await this.obtenerPorId(id, usuario);

    const numeroVersion = version ?? evidencia.version ?? 1;

    return this.evidenciaRepo.listarComentariosVersion(id, numeroVersion);

  }


  private async procesarDocxTrasRechazo(

    evidenciaId: string,

    numeroVersion: number,

    rutaArchivo: string,

    condiciones: DictaminarDto['condiciones'],

    revisorId: string,

    _rolRevisor: RolUsuario,

  ) {

    if (!condiciones?.length) return;



    const bufferOriginal = await this.almacenamiento.obtenerBuffer(

      rutaArchivo,

      'evidencias',

    );



    const zonas = condiciones

      .filter((c) => !c.cumple)

      .map((c, indice) => ({

        codigoCondicion: c.codigo,

        etiqueta: etiquetaCondicion(c.codigo),

        observacion: c.observacion?.trim() ?? '',

        idPermiso: 100 + indice,

      }));



    const procesado = await this.docx.procesarDocxPostDictamen(

      bufferOriginal,

      evidenciaId,

      numeroVersion,

      zonas,

    );



    await this.almacenamiento.subirArchivo(

      procesado.buffer,

      rutaArchivo,

      'evidencias',

      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',

    );



    await this.evidenciaRepo.actualizarVersion(evidenciaId, numeroVersion, {

      firmaDescarga: procesado.firmaDescarga,

      textoBaseAuditoria: procesado.textoBaseAuditoria,

      tamanoBytes: procesado.buffer.length,

    });

  }

}
