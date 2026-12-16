import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module';
import {
  ActualizarCarpetaDto,
  ActualizarDocumentoDto,
  ActualizarEtapaDto,
  CrearCarpetaDto,
  CrearDocumentoDto,
  CrearEtapaDto,
} from './dto/estructura.dto';

@Injectable()
export class EstructuraService {
  constructor(private readonly prisma: PrismaService) {}

  listarEtapas() {
    return this.prisma.etapaAcreditacion.findMany({
      include: { carpetas: { include: { documentos: true }, orderBy: { orden: 'asc' } } },
      orderBy: { orden: 'asc' },
    });
  }

  crearEtapa(datos: CrearEtapaDto) {
    return this.prisma.etapaAcreditacion.create({
      data: {
        nombre: datos.nombre,
        tipo: datos.tipo,
        descripcion: datos.descripcion,
        orden: datos.orden,
      },
    });
  }

  actualizarEtapa(id: string, datos: ActualizarEtapaDto) {
    return this.prisma.etapaAcreditacion.update({
      where: { id },
      data: {
        ...(datos.nombre !== undefined ? { nombre: datos.nombre } : {}),
        ...(datos.descripcion !== undefined ? { descripcion: datos.descripcion } : {}),
        ...(datos.activa !== undefined ? { activa: datos.activa } : {}),
        ...(datos.orden !== undefined ? { orden: datos.orden } : {}),
      },
    });
  }

  eliminarEtapa(id: string) {
    return this.prisma.etapaAcreditacion.delete({ where: { id } });
  }

  crearCarpeta(datos: CrearCarpetaDto) {
    return this.prisma.carpetaNormativa.create({
      data: {
        etapaId: datos.etapaId,
        ...(datos.condicionId ? { condicionId: datos.condicionId } : {}),
        nombre: datos.nombre,
        descripcion: datos.descripcion,
        orden: datos.orden,
      },
    });
  }

  actualizarCarpeta(id: string, datos: ActualizarCarpetaDto) {
    return this.prisma.carpetaNormativa.update({
      where: { id },
      data: {
        ...(datos.nombre !== undefined ? { nombre: datos.nombre } : {}),
        ...(datos.descripcion !== undefined ? { descripcion: datos.descripcion } : {}),
        ...(datos.activa !== undefined ? { activa: datos.activa } : {}),
        ...(datos.orden !== undefined ? { orden: datos.orden } : {}),
      },
    });
  }

  eliminarCarpeta(id: string) {
    return this.prisma.carpetaNormativa.delete({ where: { id } });
  }

  crearDocumento(datos: CrearDocumentoDto) {
    return this.prisma.documentoRequerido.create({
      data: {
        carpetaId: datos.carpetaId,
        nombre: datos.nombre,
        esPlantilla: datos.esPlantilla,
        formato: datos.formato,
        obligatorio: datos.obligatorio,
        orden: datos.orden,
      },
    });
  }

  actualizarDocumento(id: string, datos: ActualizarDocumentoDto) {
    return this.prisma.documentoRequerido.update({
      where: { id },
      data: {
        ...(datos.nombre !== undefined ? { nombre: datos.nombre } : {}),
        ...(datos.obligatorio !== undefined ? { obligatorio: datos.obligatorio } : {}),
        ...(datos.orden !== undefined ? { orden: datos.orden } : {}),
      },
    });
  }

  eliminarDocumento(id: string) {
    return this.prisma.documentoRequerido.delete({ where: { id } });
  }
}
