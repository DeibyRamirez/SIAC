import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { IniciarSesionDto, RespuestaAuthDto } from './dto/auth.dto';
import { UsuarioRepositorio } from '../usuarios/usuario.repositorio';
import { fijarUsuarioEnContexto } from '../prisma/contexto-rls';

/**
 * Hash bcrypt de costo 10 usado como señuelo para que el login de un correo inexistente
 * tarde lo mismo que el de una cuenta real y no permita enumerar cuentas por tiempo.
 */
const HASH_SEÑUELO = '$2a$10$0uOiv3O7m1gUAM5uv7XPVeuGOYNaFtsFYCseCNxkF6ox3B7o/Vlnm';

const MENSAJE_CREDENCIALES_INVALIDAS = 'Credenciales inválidas.';

@Injectable()
export class AuthService {
  constructor(
    private readonly usuarioRepo: UsuarioRepositorio,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  async iniciarSesion(dto: IniciarSesionDto): Promise<RespuestaAuthDto> {
    const dominio = this.config.get<string>('DOMINIO_INSTITUCIONAL') ?? 'uniautonoma.edu.co';
    const correo = dto.correo.trim().toLowerCase();
    const dominioValido = correo.endsWith(`@${dominio}`);
    const usuario = dominioValido ? await this.usuarioRepo.buscarParaLogin(correo) : null;

    // Siempre se ejecuta bcrypt (contra el hash real o el señuelo) para evitar el oráculo de tiempos.
    const coincide = await bcrypt.compare(
      dto.contrasena,
      usuario?.contrasena ?? HASH_SEÑUELO,
    );
    if (!dominioValido || !usuario || !coincide || !usuario.activo) {
      throw new UnauthorizedException(MENSAJE_CREDENCIALES_INVALIDAS);
    }
    fijarUsuarioEnContexto(usuario.id, usuario.rol);

    const token = this.jwtService.sign({
      sub: usuario.id,
      correo: usuario.correo,
      rol: usuario.rol,
      tv: usuario.versionSesion,
    });

    return {
      token,
      usuario: {
        id: usuario.id,
        nombre: usuario.nombre,
        correo: usuario.correo,
        rol: usuario.rol,
        responsableProcesoInstitucional: usuario.responsableProcesoInstitucional,
      },
    };
  }

  async cerrarSesion(usuarioId: string): Promise<void> {
    await this.usuarioRepo.incrementarVersionSesion(usuarioId);
  }
}
