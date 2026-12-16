import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RolUsuario } from '@prisma/client';
import { JwtStrategy, PayloadJwt } from './jwt.strategy';
import { UsuarioRepositorio } from '../usuarios/usuario.repositorio';
import { obtenerSecretoJwt } from './secreto-jwt';

describe('JwtStrategy · versión de sesión', () => {
  const config = {
    get: (clave: string) => (clave === 'JWT_SECRETO' ? 'x'.repeat(32) : undefined),
  } as unknown as ConfigService;
  const usuarioRepo = {
    buscarSesion: jest.fn(),
  };
  const strategy = new JwtStrategy(
    config,
    usuarioRepo as unknown as UsuarioRepositorio,
  );

  const payloadBase: PayloadJwt = {
    sub: 'cmxovryx60000oq0j7vq21w73',
    correo: 'admin@uniautonoma.edu.co',
    rol: RolUsuario.SuperAdmin,
    tv: 2,
  };

  beforeEach(() => jest.clearAllMocks());

  it('acepta un token cuya versión coincide con la del usuario', async () => {
    usuarioRepo.buscarSesion.mockResolvedValue({
      id: payloadBase.sub,
      nombre: 'Admin',
      correo: payloadBase.correo,
      rol: RolUsuario.SuperAdmin,
      activo: true,
      responsableProcesoInstitucional: false,
      versionSesion: 2,
    });

    await expect(strategy.validate(payloadBase)).resolves.toMatchObject({
      id: payloadBase.sub,
      rol: RolUsuario.SuperAdmin,
    });
  });

  it('rechaza un token revocado (versión anterior o sin tv)', async () => {
    usuarioRepo.buscarSesion.mockResolvedValue({
      id: payloadBase.sub,
      nombre: 'Admin',
      correo: payloadBase.correo,
      rol: RolUsuario.SuperAdmin,
      activo: true,
      responsableProcesoInstitucional: false,
      versionSesion: 3,
    });

    await expect(strategy.validate(payloadBase)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy.validate({ ...payloadBase, tv: undefined })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe('obtenerSecretoJwt', () => {
  it('rechaza valores de ejemplo y secretos cortos en producción', () => {
    const ejemplo = { get: () => 'dev-secreto' } as unknown as ConfigService;
    expect(() => obtenerSecretoJwt(ejemplo, { NODE_ENV: 'development' })).toThrow(/prohibido/);

    const corto = { get: () => 'corto' } as unknown as ConfigService;
    expect(() => obtenerSecretoJwt(corto, { NODE_ENV: 'production' })).toThrow(/32/);
  });

  it('acepta un secreto largo en producción', () => {
    const valido = { get: () => 'x'.repeat(32) } as unknown as ConfigService;
    expect(obtenerSecretoJwt(valido, { NODE_ENV: 'production' })).toHaveLength(32);
  });
});
