import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { RolUsuario } from '@prisma/client';
import { UsuarioRepositorio } from '../usuarios/usuario.repositorio';
import { fijarUsuarioEnContexto } from '../prisma/contexto-rls';
import { obtenerSecretoJwt } from './secreto-jwt';

export interface PayloadJwt {
  sub: string;
  correo: string;
  rol: RolUsuario;
  /** Versión de sesión del usuario al emitir el token. */
  tv?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly usuarioRepo: UsuarioRepositorio,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: obtenerSecretoJwt(config),
    });
  }

  async validate(payload: PayloadJwt) {
    if (!payload?.sub || !/^[a-z0-9]{20,32}$/i.test(payload.sub)) {
      throw new UnauthorizedException('Token inválido o usuario inactivo.');
    }
    const usuario = await this.usuarioRepo.buscarSesion(payload.sub);
    if (!usuario || !usuario.activo || !Number.isInteger(payload.tv) || payload.tv !== usuario.versionSesion) {
      throw new UnauthorizedException('Token inválido o usuario inactivo.');
    }
    // RLS: desde aquí las consultas de la petición corren como este usuario.
    fijarUsuarioEnContexto(usuario.id, usuario.rol);
    return {
      id: usuario.id,
      correo: usuario.correo,
      nombre: usuario.nombre,
      rol: usuario.rol,
      responsableProcesoInstitucional: usuario.responsableProcesoInstitucional,
    };
  }
}
