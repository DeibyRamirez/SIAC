import { ConflictException, NotFoundException } from '@nestjs/common';
import { EstadoEvidencia, RolUsuario } from '@prisma/client';
import { DocumentosService } from './documentos.service';
import { EvidenciaRepositorio } from './evidencia.repositorio';
import { ServicioAlcancePrograma } from '../common/alcance/servicio-alcance-programa';

describe('DocumentosService · guardas de estado y existencia', () => {
  const evidenciaBase = {
    id: 'ev-1',
    estado: EstadoEvidencia.Borrador,
    autorId: 'car-1',
    programaId: 'prog-1',
    institucionId: null,
    rutaArchivo: 'evidencias/ev-1/v1/doc.docx',
    version: 1,
    codigoGuia: null,
  };
  const repositorio = {
    buscarPorId: jest.fn(),
    actualizar: jest.fn(),
    eliminar: jest.fn(),
    existe: jest.fn(),
  };
  const almacenamiento = { eliminarArchivo: jest.fn() };
  const alcance = { estaAsignado: jest.fn().mockResolvedValue(true) };
  const servicio = new DocumentosService(
    repositorio as unknown as EvidenciaRepositorio,
    almacenamiento as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    alcance as unknown as ServicioAlcancePrograma,
    {} as never,
  );

  const autor = { id: 'car-1', rol: RolUsuario.Cargador };

  beforeEach(() => {
    jest.clearAllMocks();
    repositorio.buscarPorId.mockResolvedValue({ ...evidenciaBase });
    alcance.estaAsignado.mockResolvedValue(true);
  });

  it('rechaza PATCH de metadatos cuando la evidencia está EnRevision', async () => {
    repositorio.buscarPorId.mockResolvedValue({
      ...evidenciaBase,
      estado: EstadoEvidencia.EnRevision,
    });

    await expect(servicio.actualizar('ev-1', { nombre: 'cambio' }, autor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(repositorio.actualizar).not.toHaveBeenCalled();
  });

  it('permite PATCH de metadatos en Borrador', async () => {
    repositorio.actualizar.mockResolvedValue({ ...evidenciaBase, nombre: 'nuevo' });
    await expect(servicio.actualizar('ev-1', { nombre: 'nuevo' }, autor)).resolves.toMatchObject({
      nombre: 'nuevo',
    });
    expect(repositorio.actualizar).toHaveBeenCalledWith('ev-1', { nombre: 'nuevo' });
  });

  it('rechaza DELETE de una evidencia EnRevision sin borrar el archivo', async () => {
    repositorio.buscarPorId.mockResolvedValue({
      ...evidenciaBase,
      estado: EstadoEvidencia.EnRevision,
    });

    await expect(servicio.eliminar('ev-1', autor)).rejects.toBeInstanceOf(ConflictException);
    expect(repositorio.eliminar).not.toHaveBeenCalled();
    expect(almacenamiento.eliminarArchivo).not.toHaveBeenCalled();
  });

  it('la guarda de estado también aplica a SuperAdmin', async () => {
    repositorio.buscarPorId.mockResolvedValue({
      ...evidenciaBase,
      estado: EstadoEvidencia.EnRevision,
    });

    await expect(
      servicio.eliminar('ev-1', { id: 'sa-1', rol: RolUsuario.SuperAdmin }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repositorio.eliminar).not.toHaveBeenCalled();
  });

  it('permite DELETE de un Borrador propio y elimina archivo y registro', async () => {
    repositorio.eliminar.mockResolvedValue({ id: 'ev-1' });
    await expect(servicio.eliminar('ev-1', autor)).resolves.toEqual({ id: 'ev-1' });
    expect(almacenamiento.eliminarArchivo).toHaveBeenCalledWith(
      'evidencias/ev-1/v1/doc.docx',
      'evidencias',
    );
    expect(repositorio.eliminar).toHaveBeenCalledWith('ev-1');
  });

  it('responde 404 uniforme cuando la evidencia no existe o no es accesible', async () => {
    repositorio.buscarPorId.mockResolvedValue(null);
    repositorio.existe.mockResolvedValue(true);

    await expect(servicio.obtenerPorId('ev-inexistente', autor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
