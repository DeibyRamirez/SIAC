-- Revocación de sesiones JWT: versión por usuario y funciones de login/sesión actualizadas.
-- Un JWT solo es válido si su claim `tv` coincide con "Usuario"."versionSesion".

ALTER TABLE "Usuario"
  ADD COLUMN IF NOT EXISTS "versionSesion" INTEGER NOT NULL DEFAULT 0;

-- El tipo de retorno cambia al añadir versionSesion: PostgreSQL exige recrear las funciones.
DROP FUNCTION IF EXISTS siac.login_buscar_usuario(text);
DROP FUNCTION IF EXISTS siac.sesion_usuario(text);

CREATE OR REPLACE FUNCTION siac.login_buscar_usuario(p_correo text)
RETURNS TABLE (
  "id" text, "nombre" text, "correo" text, "contrasena" text, "rol" text,
  "activo" boolean, "responsableProcesoInstitucional" boolean, "versionSesion" integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u."id", u."nombre", u."correo", u."contrasena", u."rol"::text, u."activo",
         u."responsableProcesoInstitucional", u."versionSesion"
  FROM "Usuario" u WHERE u."correo" = lower(p_correo)
$$;

CREATE OR REPLACE FUNCTION siac.sesion_usuario(p_id text)
RETURNS TABLE (
  "id" text, "nombre" text, "correo" text, "rol" text,
  "activo" boolean, "responsableProcesoInstitucional" boolean, "versionSesion" integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u."id", u."nombre", u."correo", u."rol"::text, u."activo",
         u."responsableProcesoInstitucional", u."versionSesion"
  FROM "Usuario" u WHERE u."id" = p_id
$$;

GRANT EXECUTE ON FUNCTION siac.login_buscar_usuario(text) TO siac_app;
GRANT EXECUTE ON FUNCTION siac.sesion_usuario(text) TO siac_app;
