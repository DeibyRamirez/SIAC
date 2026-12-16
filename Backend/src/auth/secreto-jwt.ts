import { ConfigService } from '@nestjs/config';

type VariablesEntorno = Record<string, string | undefined>;

/** Longitud mínima recomendada para el secreto de firma en producción. */
export const LONGITUD_MINIMA_SECRETO_JWT = 32;

/** Valores de ejemplo o de desarrollo que nunca deben usarse como secreto real. */
const SECRETOS_PROHIBIDOS = new Set([
  'dev-secreto',
  'CHANGE_ME_JWT_SECRET',
  'solo-para-generar-el-contrato',
]);

/**
 * Lee y valida `JWT_SECRETO`.
 * - Siempre exige la variable y rechaza valores de ejemplo conocidos.
 * - En producción exige al menos 32 caracteres.
 */
export function obtenerSecretoJwt(config: ConfigService, entorno: VariablesEntorno = process.env): string {
  const secreto = config.get<string>('JWT_SECRETO')?.trim();
  if (!secreto) {
    throw new Error('Falta JWT_SECRETO: defina un secreto de firma para los tokens de sesión.');
  }
  if (SECRETOS_PROHIBIDOS.has(secreto)) {
    throw new Error('JWT_SECRETO usa un valor de ejemplo prohibido; defina un secreto aleatorio.');
  }
  if (entorno.NODE_ENV === 'production' && secreto.length < LONGITUD_MINIMA_SECRETO_JWT) {
    throw new Error(
      `JWT_SECRETO debe tener al menos ${LONGITUD_MINIMA_SECRETO_JWT} caracteres en producción.`,
    );
  }
  return secreto;
}
