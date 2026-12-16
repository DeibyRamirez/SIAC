import { ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';

/**
 * 30 POST y 120 GET por minuto. El contador usa el id del integrador ya autenticado si existe;
 * en caso contrario usa la IP. Nunca usa la cabecera x-api-key sin autenticar, porque rotar
 * valores arbitrarios creaba un cupo nuevo y permitía evadir el límite.
 */
@Injectable()
export class GuardiaTasaCifras extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const integrador = req.integrador as { id?: unknown } | undefined;
    if (typeof integrador?.id === 'string' && integrador.id.length > 0) {
      return `integrador:${integrador.id}`;
    }
    const ip = typeof req.ip === 'string' && req.ip ? req.ip : 'sin-ip';
    return `ip:${ip}`;
  }

  protected async throwThrottlingException(
    _contexto: ExecutionContext,
    _detalle: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: 'Demasiadas solicitudes para esta clave. Intente de nuevo en un minuto.',
        error: 'Too Many Requests',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
