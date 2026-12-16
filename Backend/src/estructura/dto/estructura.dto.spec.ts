import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CrearDocumentoDto, CrearEtapaDto } from './estructura.dto';
import { EstructuraService } from '../estructura.service';

describe('Estructura DTOs', () => {
  const opciones = { whitelist: true, forbidNonWhitelisted: true };

  it('rechaza campos no declarados y relaciones Prisma anidadas', async () => {
    const dto = plainToInstance(CrearDocumentoDto, {
      carpetaId: 'carpeta-1',
      nombre: 'Documento',
      esPlantilla: false,
      formato: 'PDF',
      obligatorio: true,
      orden: 1,
      evidencias: { create: [{ nombre: 'Inyectada', estado: 'Validado' }] },
      requiereChecklistMaestro: true,
    });
    const errores = await validate(dto, opciones);
    expect(errores.length).toBeGreaterThan(0);
    expect(errores.map((e) => e.property)).toEqual(
      expect.arrayContaining(['evidencias', 'requiereChecklistMaestro']),
    );
  });

  it('acepta una etapa con los campos esperados', async () => {
    const dto = plainToInstance(CrearEtapaDto, {
      nombre: 'Etapa',
      tipo: 'Autoevaluacion',
      descripcion: 'Descripción',
      orden: 1,
    });
    await expect(validate(dto, opciones)).resolves.toEqual([]);
  });

  it('el servicio mapea solo los campos permitidos al crear un documento', async () => {
    const prisma = { documentoRequerido: { create: jest.fn().mockResolvedValue({ id: 'doc-1' }) } };
    const servicio = new EstructuraService(prisma as never);
    const entrada = {
      carpetaId: 'carpeta-1',
      nombre: 'Documento',
      esPlantilla: false,
      formato: 'PDF' as const,
      obligatorio: true,
      orden: 1,
      evidencias: { create: [] },
    };

    await servicio.crearDocumento(entrada as never);

    expect(prisma.documentoRequerido.create).toHaveBeenCalledWith({
      data: {
        carpetaId: 'carpeta-1',
        nombre: 'Documento',
        esPlantilla: false,
        formato: 'PDF',
        obligatorio: true,
        orden: 1,
      },
    });
  });
});
