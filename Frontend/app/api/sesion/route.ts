import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  NOMBRE_COOKIE_SESION,
  urlBackendInterna,
} from '@/lib/servicios/config-api';

const MAX_AGE_SEGUNDOS = 60 * 60 * 24 * 7;

function opcionesCookie() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: MAX_AGE_SEGUNDOS,
  };
}

function normalizarOrigen(valor: string): string {
  return valor.trim().replace(/\/+$/, '');
}

function origenesPermitidos(request: Request): string[] {
  const url = new URL(request.url);
  const origenes = [normalizarOrigen(url.origin)];
  const host = request.headers.get('host')?.trim();
  if (host) {
    const proto =
      request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
      url.protocol.replace(':', '');
    origenes.push(normalizarOrigen(`${proto}://${host}`));
  }
  const configurado = process.env.FRONTEND_URL?.trim();
  if (configurado) {
    try {
      origenes.push(normalizarOrigen(new URL(configurado).origin));
    } catch {
      // Una variable de entorno mal formada no amplía la lista de orígenes permitidos.
    }
  }
  return [...new Set(origenes)];
}

/** Rechaza solicitudes sin Origin/Referer válido para evitar login CSRF. */
export function origenPermitido(request: Request): boolean {
  const permitidos = origenesPermitidos(request);
  const origin = request.headers.get('origin');
  if (origin) {
    return permitidos.includes(normalizarOrigen(origin));
  }
  const referer = request.headers.get('referer');
  if (!referer) return false;
  try {
    return permitidos.includes(normalizarOrigen(new URL(referer).origin));
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  if (!origenPermitido(request)) {
    return NextResponse.json({ message: 'Origen no permitido.' }, { status: 403 });
  }

  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.startsWith('application/json')) {
    return NextResponse.json(
      { message: 'El cuerpo debe enviarse como application/json.' },
      { status: 415 },
    );
  }

  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON inválido.' }, { status: 400 });
  }

  const respuesta = await fetch(`${urlBackendInterna()}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });

  const datos = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) {
    return NextResponse.json(datos, { status: respuesta.status });
  }

  const salida = NextResponse.json({ usuario: datos.usuario });
  salida.cookies.set(NOMBRE_COOKIE_SESION, datos.token, opcionesCookie());
  return salida;
}

export async function GET() {
  const almacen = await cookies();
  const token = almacen.get(NOMBRE_COOKIE_SESION)?.value;
  if (!token) {
    return NextResponse.json({ message: 'No autenticado' }, { status: 401 });
  }

  const respuesta = await fetch(`${urlBackendInterna()}/auth/perfil`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const datos = await respuesta.json().catch(() => ({}));
  return NextResponse.json(datos, { status: respuesta.status });
}

export async function DELETE() {
  const almacen = await cookies();
  const token = almacen.get(NOMBRE_COOKIE_SESION)?.value;
  if (token) {
    try {
      await fetch(`${urlBackendInterna()}/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // La cookie local se limpia aunque el backend no esté disponible.
    }
  }

  const salida = NextResponse.json({ ok: true });
  salida.cookies.set(NOMBRE_COOKIE_SESION, '', {
    ...opcionesCookie(),
    maxAge: 0,
  });
  return salida;
}
