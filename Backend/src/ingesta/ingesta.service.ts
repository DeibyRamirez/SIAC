import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { PrismaService } from '../prisma/prisma.module';
import { CodigoDocumentoGuia, EstadoEvidencia, RolUsuario } from '@prisma/client';
import {
  mensajePeriodoInvalido,
  motivoBloqueoCargaPeriodo,
  REGEX_PERIODO_ACADEMICO,
} from '../dominio/periodo-academico';
import { codigosGuiaPermitidos } from '../programas/catalogo-tramites-siac';
import { validarNuevaCargaEvidencia } from '../dominio/reglas-carga-evidencia';
import { ServicioAlcancePrograma } from '../common/alcance/servicio-alcance-programa';
import { AvanceProcesoSIACService } from '../programas/avance-proceso-siac.service';

interface FilaExcel {
  fila: number;
  nombre?: string;
  programaCodigo?: string;
  periodo?: string;
  codigoGuia?: string;
}

const CODIGOS_GUIA = Object.values(CodigoDocumentoGuia) as string[];

function esGuiaInstitucional(codigoGuia: CodigoDocumentoGuia): boolean {
  return codigoGuia === CodigoDocumentoGuia.G3 || codigoGuia === CodigoDocumentoGuia.G4;
}

@Injectable()
export class IngestaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly alcance: ServicioAlcancePrograma,
    private readonly avanceProceso: AvanceProcesoSIACService,
  ) {}

  async parsearExcel(
    buffer: Buffer,
    autorId: string,
    rol: RolUsuario,
  ): Promise<{
    registrosProcesados: number;
    registrosExitosos: number;
    registrosFallidos: number;
    errores: { fila: number; motivo: string }[];
  }> {
    const workbook = new ExcelJS.Workbook();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await workbook.xlsx.load(buffer as any);

    const hoja = workbook.worksheets[0];
    if (!hoja) {
      throw new BadRequestException('El archivo Excel no contiene hojas.');
    }

    const errores: { fila: number; motivo: string }[] = [];
    let exitosos = 0;
    let procesados = 0;

    for (let numeroFila = 2; numeroFila <= hoja.rowCount; numeroFila++) {
      const fila = hoja.getRow(numeroFila);
      if (fila.cellCount === 0) continue;

      procesados++;
      const datos: FilaExcel = {
        fila: numeroFila,
        nombre: String(fila.getCell(1).value ?? '').trim(),
        programaCodigo: String(fila.getCell(2).value ?? '').trim(),
        periodo: String(fila.getCell(3).value ?? '').trim(),
        codigoGuia: String(fila.getCell(4).value ?? '').trim().toUpperCase(),
      };

      if (!datos.nombre) {
        errores.push({ fila: numeroFila, motivo: "Campo 'nombre' vacío" });
        continue;
      }
      if (!datos.programaCodigo) {
        errores.push({ fila: numeroFila, motivo: "Campo 'programa' vacío" });
        continue;
      }
      if (!datos.periodo) {
        errores.push({ fila: numeroFila, motivo: "Campo 'periodo' vacío" });
        continue;
      }
      if (!REGEX_PERIODO_ACADEMICO.test(datos.periodo)) {
        errores.push({ fila: numeroFila, motivo: mensajePeriodoInvalido(datos.periodo) });
        continue;
      }
      const bloqueoPeriodo = motivoBloqueoCargaPeriodo(rol, datos.periodo);
      if (bloqueoPeriodo) {
        errores.push({ fila: numeroFila, motivo: bloqueoPeriodo });
        continue;
      }
      if (!datos.codigoGuia || !CODIGOS_GUIA.includes(datos.codigoGuia)) {
        errores.push({
          fila: numeroFila,
          motivo: "Campo 'codigoGuia' inválido (use G1, G2, G3 o G4)",
        });
        continue;
      }

      try {
        await this.crearEvidenciaDesdeFila(datos, autorId, rol);
        exitosos++;
      } catch (error) {
        const motivo =
          error instanceof BadRequestException ||
          error instanceof ForbiddenException ||
          error instanceof ConflictException
            ? error.message
            : 'Programa no encontrado o error al guardar';
        errores.push({ fila: numeroFila, motivo });
      }
    }

    return {
      registrosProcesados: procesados,
      registrosExitosos: exitosos,
      registrosFallidos: errores.length,
      errores,
    };
  }

  private async crearEvidenciaDesdeFila(
    datos: FilaExcel,
    autorId: string,
    rol: RolUsuario,
  ) {
    const programa = await this.prisma.programa.findUnique({
      where: { codigo: datos.programaCodigo },
    });

    if (!programa) {
      throw new Error('Programa no encontrado');
    }

    const autor = await this.prisma.usuario.findUnique({ where: { id: autorId } });
    const codigoGuia = datos.codigoGuia as CodigoDocumentoGuia;

    if (esGuiaInstitucional(codigoGuia)) {
      const responsable = await this.alcance.esResponsableProcesoInstitucional(autorId);
      if (!responsable) {
        throw new ForbiddenException(
          'No está asignado como responsable del proceso institucional (G3/G4).',
        );
      }
      const institucion = await this.prisma.institucion.findFirst();
      if (!institucion) {
        throw new BadRequestException(
          'No hay institución configurada para evidencias G3/G4.',
        );
      }
      const permitidas = codigosGuiaPermitidos(institucion.tipoTramiteActivo);
      if (!permitidas.includes(codigoGuia)) {
        throw new BadRequestException(
          `La guía ${codigoGuia} no corresponde al trámite activo de la institución (${institucion.tipoTramiteActivo}).`,
        );
      }
      const progreso = await this.avanceProceso.calcularProgresoInstitucion(institucion.id);
      const bloqueo = validarNuevaCargaEvidencia(codigoGuia, progreso);
      if (bloqueo) throw new ConflictException(bloqueo);

      await this.prisma.evidencia.create({
        data: {
          nombre: datos.nombre!,
          institucionId: institucion.id,
          periodo: datos.periodo!,
          codigoGuia,
          requiereChecklistMaestro: false,
          estado: EstadoEvidencia.Borrador,
          autorId,
          nombreArchivo: `${datos.nombre}.xlsx`,
          responsable: autor?.nombre,
        },
      });
      return;
    }

    if (rol !== RolUsuario.Administrador && rol !== RolUsuario.SuperAdmin) {
      const asignado = await this.alcance.estaAsignado(autorId, programa.id);
      if (!asignado) {
        throw new ForbiddenException('No tiene este programa asignado.');
      }
    }

    if (programa.tipoTramiteActivo) {
      const permitidas = codigosGuiaPermitidos(programa.tipoTramiteActivo);
      if (!permitidas.includes(codigoGuia)) {
        throw new BadRequestException(
          `La guía ${codigoGuia} no corresponde al trámite activo del programa (${programa.tipoTramiteActivo}).`,
        );
      }
    }

    const progreso = await this.avanceProceso.calcularProgresoPrograma(programa.id);
    const bloqueo = validarNuevaCargaEvidencia(codigoGuia, progreso);
    if (bloqueo) throw new ConflictException(bloqueo);

    await this.prisma.evidencia.create({
      data: {
        nombre: datos.nombre!,
        programaId: programa.id,
        periodo: datos.periodo!,
        codigoGuia,
        requiereChecklistMaestro: codigoGuia === CodigoDocumentoGuia.G1,
        estado: EstadoEvidencia.Borrador,
        autorId,
        nombreArchivo: `${datos.nombre}.xlsx`,
        responsable: autor?.nombre,
      },
    });
  }
}
