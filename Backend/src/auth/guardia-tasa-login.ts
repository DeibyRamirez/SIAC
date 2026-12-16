import { ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';
import { limiteLoginIntentos, limiteLoginTtlMs } from '../common/config/limites-auth';

interface EntradaLimiteCuenta {
  intentos: number;
  reinicioEn: number;
}

/**
 * Límite de intentos de login:
 * - por IP (ventana configurable), usando `req.ip` con la confianza de proxy documentada;
 * - por cuenta (correo normalizado), independiente de la IP y de cabeceras de proxy, para que
 *   rotar X-Forwarded-For o la IP de salida no permita fuerza bruta contra una cuenta.
 */
@Injectable()
export class GuardiaTasaLogin extends ThrottlerGuard {
  private readonly intentosPorCuenta = new Map<string, EntradaLimiteCuenta>();

  override async canActivate(contexto: ExecutionContext): Promise<boolean> {
    this.verificarLimitePorCuenta(contexto);
    return super.canActivate(contexto);
  }

  private verificarLimitePorCuenta(contexto: ExecutionContext): void {
    const solicitud = contexto.switchToHttp().getRequest<{
      body?: { correo?: unknown };
    }>();
    const correo =
      typeof solicitud.body?.correo === 'string'
        ? solicitud.body.correo.trim().toLowerCase()
        : '';
    if (!correo) return;

    const ahora = Date.now();
    const limite = limiteLoginIntentos();
    const ttl = limiteLoginTtlMs();

    if (this.intentosPorCuenta.size > 5000) {
      for (const [clave, entrada] of this.intentosPorCuenta) {
        if (entrada.reinicioEn <= ahora) this.intentosPorCuenta.delete(clave);
      }
    }

    const actual = this.intentosPorCuenta.get(correo);
    if (!actual || actual.reinicioEn <= ahora) {
      this.intentosPorCuenta.set(correo, { intentos: 1, reinicioEn: ahora + ttl });
      return;
    }

    if (actual.intentos >= limite) {
      throw this.crearExcepcionLimite();
    }
    actual.intentos += 1;
  }

  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const ip = typeof req.ip === 'string' && req.ip.length > 0 ? req.ip : 'sin-ip';
    return `login-ip:${ip}`;
  }

  protected async throwThrottlingException(
    _contexto: ExecutionContext,
    _detalle: ThrottlerLimitDetail,
  ): Promise<void> {
    throw this.crearExcepcionLimite();
  }

  private crearExcepcionLimite(): HttpException {
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: 'Demasiados intentos de inicio de sesión. Intente de nuevo en un minuto.',
        error: 'Too Many Requests',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
