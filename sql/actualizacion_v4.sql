-- ============================================================================
-- HISTORICO - NO EJECUTAR SOBRE UNA BASE YA CREADA.
-- Para bases existentes usa sql/actualizacion_v5.sql (parche vigente).
-- ============================================================================

-- ============================================================================
-- ACTUALIZACIÓN V4 - ACADEMIA ROCKEFELLER (JAUJA, HUANCAYO, ACOLLA)
-- Ejecutar en Supabase -> SQL Editor -> Run
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. DNI OBLIGATORIO Y ÚNICO (8 DÍGITOS) + NOMBRE DE APODERADO EN ALUMNOS
ALTER TABLE public.alumnos
  ADD COLUMN IF NOT EXISTS dni VARCHAR(8),
  ADD COLUMN IF NOT EXISTS nombre_apoderado TEXT NOT NULL DEFAULT '';

-- Asignar código temporal de 8 dígitos únicamente si hubiera registros antiguos sin DNI válido
WITH sin_dni AS (
  SELECT id, row_number() OVER (ORDER BY created_at) AS rn
  FROM public.alumnos
  WHERE dni IS NULL OR dni !~ '^[0-9]{8}$'
)
UPDATE public.alumnos a
SET dni = '00' || lpad(s.rn::text, 6, '0')
FROM sin_dni s
WHERE a.id = s.id;

ALTER TABLE public.alumnos
  ALTER COLUMN dni SET NOT NULL;

ALTER TABLE public.alumnos
  DROP CONSTRAINT IF EXISTS chk_alumnos_dni_8_digitos;

ALTER TABLE public.alumnos
  ADD CONSTRAINT chk_alumnos_dni_8_digitos CHECK (dni ~ '^[0-9]{8}$');

ALTER TABLE public.alumnos
  DROP CONSTRAINT IF EXISTS alumnos_dni_key;

ALTER TABLE public.alumnos
  ADD CONSTRAINT alumnos_dni_key UNIQUE (dni);

-- 2. PROTEGER JUSTIFICACIONES DE SECRETARÍA CONTRA SOBRESCRITURA DEL TUTOR
CREATE OR REPLACE FUNCTION public.validar_permisos_asistencia()
RETURNS TRIGGER AS $$
DECLARE
  v_rol TEXT;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT rol INTO v_rol FROM public.perfiles WHERE id = auth.uid();

    IF TG_OP = 'UPDATE'
       AND OLD.estado = 'falta_justificada'
       AND NEW.estado IS DISTINCT FROM 'falta_justificada'
       AND v_rol = 'tutor' THEN
      RAISE EXCEPTION 'Esta falta ya fue justificada por Secretaría y no puede ser modificada por el tutor.';
    END IF;

    IF NEW.estado = 'falta_justificada'
       AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'falta_justificada')
       AND v_rol IS DISTINCT FROM 'secretaria' THEN
      RAISE EXCEPTION 'Acceso denegado: Solo Secretaría puede cambiar el estado a Falta Justificada.';
    END IF;

    IF NEW.estado = 'falta_justificada'
       AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'falta_justificada') THEN
      NEW.justificado_por := auth.uid();
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 3. EDITAR DATOS Y CONTRASEÑA DEL PERSONAL (EXCLUSIVO DIRECTOR / ADMIN)
CREATE OR REPLACE FUNCTION public.admin_actualizar_personal(
  p_user_id UUID,
  p_nombres TEXT,
  p_apellidos TEXT,
  p_rol TEXT,
  p_sede_id TEXT,
  p_nueva_password TEXT DEFAULT NULL
)
RETURNS VOID AS $$
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: Solo el Director (Admin) puede editar personal o contraseñas.';
  END IF;

  IF p_rol NOT IN ('admin', 'coordinador', 'secretaria', 'tutor') THEN
    RAISE EXCEPTION 'Rol inválido.';
  END IF;

  UPDATE public.perfiles
  SET
    nombres = trim(p_nombres),
    apellidos = trim(p_apellidos),
    rol = p_rol,
    sede_id = p_sede_id
  WHERE id = p_user_id;

  IF p_nueva_password IS NOT NULL AND length(trim(p_nueva_password)) > 0 THEN
    IF length(trim(p_nueva_password)) < 6 THEN
      RAISE EXCEPTION 'La nueva contraseña debe tener al menos 6 caracteres.';
    END IF;

    UPDATE auth.users
    SET
      encrypted_password = extensions.crypt(trim(p_nueva_password), extensions.gen_salt('bf')),
      updated_at = now()
    WHERE id = p_user_id;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, extensions;

GRANT EXECUTE ON FUNCTION public.admin_actualizar_personal(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 4. ELIMINAR PERSONAL SIN CHOCAR CON EL TRIGGER DE ASISTENCIAS
CREATE OR REPLACE FUNCTION public.eliminar_personal(p_user_id UUID)
RETURNS VOID AS $$
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Director (Admin) puede eliminar personal.';
  END IF;

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'No puedes eliminar tu propia cuenta.';
  END IF;

  UPDATE public.grados SET tutor_id = NULL WHERE tutor_id = p_user_id;
  UPDATE public.grados SET tutor_id_2 = NULL WHERE tutor_id_2 = p_user_id;
  UPDATE public.asistencias SET registrado_por = NULL WHERE registrado_por = p_user_id;
  UPDATE public.asistencias SET justificado_por = NULL WHERE justificado_por = p_user_id;

  DELETE FROM public.perfiles WHERE id = p_user_id;

  BEGIN
    DELETE FROM auth.users WHERE id = p_user_id;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth;

GRANT EXECUTE ON FUNCTION public.eliminar_personal(UUID) TO authenticated;

-- 5. CIERRE DE CICLO ACADÉMICO (CONSERVA CUENTAS DEL PERSONAL)
CREATE OR REPLACE FUNCTION public.cerrar_y_reiniciar_ciclo()
RETURNS TEXT AS $$
DECLARE
  v_asistencias INT;
  v_alumnos INT;
  v_grados INT;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: Solo el Director puede cerrar el ciclo.';
  END IF;

  SELECT COUNT(*) INTO v_asistencias FROM public.asistencias;
  SELECT COUNT(*) INTO v_alumnos FROM public.alumnos;
  SELECT COUNT(*) INTO v_grados FROM public.grados;

  DELETE FROM public.asistencias WHERE id IS NOT NULL;
  DELETE FROM public.alumnos WHERE id IS NOT NULL;
  DELETE FROM public.grados WHERE id IS NOT NULL;

  RETURN format(
    'Ciclo cerrado: se limpiaron %s asistencias, %s alumnos y %s salones.',
    v_asistencias, v_alumnos, v_grados
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

GRANT EXECUTE ON FUNCTION public.cerrar_y_reiniciar_ciclo() TO authenticated;
