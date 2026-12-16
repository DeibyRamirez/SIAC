import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { UsuarioRepositorio } from '../usuarios/usuario.repositorio';
import { RolUsuario } from '@prisma/client';
import { contextoRlsActual, ejecutarConContextoVacio } from '../prisma/contexto-rls';

jest.mock('bcryptjs', () => ({
  hash: jest.fn(),
  compare: jest.fn(),
}));

import * as bcrypt from 'bcryptjs';

describe('AuthService', () => {
  let authService: AuthService;
  let usuarioRepo: jest.Mocked<UsuarioRepositorio>;
  let jwtSign: jest.Mock;

  beforeEach(async () => {
    jwtSign = jest.fn().mockReturnValue('token-jwt-test');
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: UsuarioRepositorio,
          useValue: {
            buscarParaLogin: jest.fn(),
            incrementarVersionSesion: jest.fn(),
          },
        },
        {
          provide: JwtService,
          useValue: {
            sign: jwtSign,
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'DOMINIO_INSTITUCIONAL') return 'uniautonoma.edu.co';
              return undefined;
            }),
          },
        },
      ],
    }).compile();

    authService = module.get(AuthService);
    usuarioRepo = module.get(UsuarioRepositorio);

    usuarioRepo.buscarParaLogin.mockResolvedValue({
      id: 'usr-1',
      codigoInstitucional: null,
      nombre: 'María Cortés',
      correo: 'maria.cargadora@uniautonoma.edu.co',
      contrasena: 'hash-almacenado',
      cargo: null,
      dependencia: null,
      rol: RolUsuario.Cargador,
      responsableProcesoInstitucional: false,
      activo: true,
      versionSesion: 0,
      idExterno: null,
      origenDato: 'Manual',
      fechaSincronizacion: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    (bcrypt.compare as jest.Mock).mockImplementation(
      (plain: string) => Promise.resolve(plain === 'clave-de-prueba'),
    );
  });

  it('debe emitir JWT con credenciales válidas', async () => {
    const resultado = await authService.iniciarSesion({
      correo: 'maria.cargadora@uniautonoma.edu.co',
      contrasena: 'clave-de-prueba',
    });

    expect(resultado.token).toBe('token-jwt-test');
    expect(resultado.usuario.rol).toBe(RolUsuario.Cargador);
    expect(jwtSign).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 'usr-1', tv: 0 }),
    );
  });

  it('debe rechazar correo fuera del dominio institucional sin revelar el dominio', async () => {
    await expect(
      authService.iniciarSesion({
        correo: 'usuario@gmail.com',
        contrasena: 'test1234',
      }),
    ).rejects.toThrow('Credenciales inválidas.');
    expect(usuarioRepo.buscarParaLogin).not.toHaveBeenCalled();
    expect(bcrypt.compare).toHaveBeenCalled();
  });

  it('debe rechazar credenciales inválidas', async () => {
    (bcrypt.compare as jest.Mock).mockResolvedValue(false);

    await expect(
      authService.iniciarSesion({
        correo: 'maria.cargadora@uniautonoma.edu.co',
        contrasena: 'incorrecta',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('no emite token a un usuario inactivo aunque la contraseña sea correcta', async () => {
    usuarioRepo.buscarParaLogin.mockResolvedValueOnce({
      id: 'usr-2',
      nombre: 'Inactiva',
      correo: 'inactiva@uniautonoma.edu.co',
      contrasena: 'hash',
      rol: RolUsuario.Cargador,
      activo: false,
      responsableProcesoInstitucional: false,
      versionSesion: 0,
    });

    await expect(
      authService.iniciarSesion({ correo: 'inactiva@uniautonoma.edu.co', contrasena: 'clave-de-prueba' }),
    ).rejects.toThrow('Credenciales inválidas.');
  });

  it('rechaza usuario inexistente con el mismo mensaje genérico y ejecuta bcrypt señuelo', async () => {
    usuarioRepo.buscarParaLogin.mockResolvedValueOnce(null);
    (bcrypt.compare as jest.Mock).mockResolvedValue(false);

    await expect(
      authService.iniciarSesion({
        correo: "admin' OR '1'='1'@uniautonoma.edu.co",
        contrasena: "' OR 1=1 --",
      }),
    ).rejects.toThrow('Credenciales inválidas.');
    expect(bcrypt.compare).toHaveBeenCalledWith(
      "' OR 1=1 --",
      expect.stringMatching(/^\$2[aby]\$10\$/),
    );
  });

  it('cerrarSesion incrementa la versión de sesión del usuario', async () => {
    await authService.cerrarSesion('usr-1');
    expect(usuarioRepo.incrementarVersionSesion).toHaveBeenCalledWith('usr-1');
  });

  it('pasa el correo normalizado al repositorio (consulta parametrizada)', async () => {
    await authService.iniciarSesion({
      correo: '  Maria.Cargadora@uniautonoma.edu.co  ',
      contrasena: 'clave-de-prueba',
    });

    expect(usuarioRepo.buscarParaLogin).toHaveBeenCalledWith('maria.cargadora@uniautonoma.edu.co');
  });

  it('tras el login fija el usuario en el contexto de RLS de la petición', async () => {
    await ejecutarConContextoVacio(async () => {
      await authService.iniciarSesion({
        correo: 'maria.cargadora@uniautonoma.edu.co',
        contrasena: 'clave-de-prueba',
      });
      expect(contextoRlsActual()).toEqual({ usuarioId: 'usr-1', rol: RolUsuario.Cargador });
    });
  });
});
