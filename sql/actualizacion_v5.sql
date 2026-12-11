-- ============================================================================
-- ACADEMIA ROCKEFELLER - PARCHE DE CORRECCION V5 (VIGENTE)
-- ----------------------------------------------------------------------------
-- Ejecutar en Supabase -> SQL Editor -> Run.
-- Es IDEMPOTENTE: se puede ejecutar varias veces sin romper nada.
--
-- IMPORTANTE:
--   * No borra informacion (solo repara estructura y agrega protecciones).
--   * Antes de ejecutarlo, descarga un respaldo desde
--     Supabase -> Database -> Backups.
--   * Los scripts supabase_schema.sql, parche_v3.sql y actualizacion_v4.sql
--     quedan como HISTORICO. No los vuelvas a ejecutar sobre una base ya
--     creada: este archivo deja el estado final correcto.
--
-- QUE CORRIGE:
--   1. "Cerrar ciclo" ya no borra salones ni tutores.
--   2. Las contrasenas se actualizan sin depender de donde este pgcrypto.
--   3. Validaciones del admin (no quitarse el rol, sede obligatoria, etc.).
--   4. Trigger de asistencias: blindaje de justificaciones + sede/turno
--      siempre coherentes con el salon.
--   5. Trigger de alumnos: impide alumnos con sede/turno que no correspondan.
--   6. Crea el perfil automaticamente al registrar un usuario en Auth
--      (evita usuarios huerfanos si falla el insert desde el navegador).
--   7. Recrea todas las politicas RLS sin duplicados.
--   8. Re-crea los salones si un cierre de ciclo anterior los borro.
--   9. Re-afirma DNI unico, apoderado, rol coordinador, segundo tutor y la
--      llave unique_asistencia_diaria (de la que depende el upsert).
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. EXTENSIONES
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- 1. SEDES (garantizar el catalogo)
-- ---------------------------------------------------------------------------
INSERT INTO public.sedes (id, nombre)
VALUES ('jauja', 'Jauja'), ('huancayo', 'Huancayo'), ('acolla', 'Acolla')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. ALUMNOS: DNI obligatorio/unico y nombre del apoderado
-- ---------------------------------------------------------------------------
ALTER TABLE public.alumnos ADD COLUMN IF NOT EXISTS dni VARCHAR(8);
ALTER TABLE public.alumnos ADD COLUMN IF NOT EXISTS nombre_apoderado TEXT;

UPDATE public.alumnos SET nombre_apoderado = '' WHERE nombre_apoderado IS NULL;

ALTER TABLE public.alumnos ALTER COLUMN nombre_apoderado SET DEFAULT '';
ALTER TABLE public.alumnos ALTER COLUMN nombre_apoderado SET NOT NULL;

-- Solo asigna DNI temporal a registros antiguos que no tengan 8 digitos.
WITH sin_dni AS (
  SELECT id, row_number() OVER (ORDER BY created_at) AS rn
  FROM public.alumnos
  WHERE dni IS NULL OR dni !~ '^[0-9]{8}$'
)
UPDATE public.alumnos a
SET dni = '00' || lpad(s.rn::text, 6, '0')
FROM sin_dni s
WHERE a.id = s.id;

ALTER TABLE public.alumnos ALTER COLUMN dni SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.alumnos'::regclass
      AND conname = 'chk_alumnos_dni_8_digitos'
  ) THEN
    ALTER TABLE public.alumnos
      ADD CONSTRAINT chk_alumnos_dni_8_digitos CHECK (dni ~ '^[0-9]{8}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.alumnos'::regclass
      AND conname = 'alumnos_dni_key'
  ) THEN
    ALTER TABLE public.alumnos
      ADD CONSTRAINT alumnos_dni_key UNIQUE (dni);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. PERFILES: roles y sede obligatoria segun el rol
-- ---------------------------------------------------------------------------
ALTER TABLE public.perfiles DROP CONSTRAINT IF EXISTS perfiles_rol_check;
ALTER TABLE public.perfiles
  ADD CONSTRAINT perfiles_rol_check
  CHECK (rol IN ('admin', 'coordinador', 'secretaria', 'tutor'));

ALTER TABLE public.perfiles DROP CONSTRAINT IF EXISTS chk_sede_por_rol;
ALTER TABLE public.perfiles
  ADD CONSTRAINT chk_sede_por_rol
  CHECK ((rol = 'admin') OR (rol IN ('coordinador', 'secretaria', 'tutor') AND sede_id IS NOT NULL));

-- ---------------------------------------------------------------------------
-- 4. GRADOS: segundo tutor + coherencia
-- ---------------------------------------------------------------------------
ALTER TABLE public.grados ADD COLUMN IF NOT EXISTS tutor_id_2 UUID REFERENCES public.perfiles(id);

ALTER TABLE public.grados DROP CONSTRAINT IF EXISTS chk_tutores_distintos;
ALTER TABLE public.grados
  ADD CONSTRAINT chk_tutores_distintos
  CHECK (tutor_id IS NULL OR tutor_id_2 IS NULL OR tutor_id <> tutor_id_2);

-- Si un cierre de ciclo anterior borro los salones, se vuelven a crear.
DO $seed$
BEGIN
  IF (SELECT count(*) FROM public.grados) = 0 THEN
    INSERT INTO public.grados (sede_id, turno, nivel, nombre)
    SELECT b.sede_id, t.turno, b.nivel, b.nombre
    FROM (VALUES
      ('acolla', 'Primaria', '1° Primaria'),
      ('acolla', 'Primaria', '2° Primaria'),
      ('acolla', 'Primaria', '3° Primaria'),
      ('acolla', 'Primaria', '4° Primaria'),
      ('acolla', 'Primaria', '5° Primaria'),
      ('acolla', 'Primaria', '6° Primaria'),
      ('acolla', 'Secundaria', '1° Secundaria'),
      ('acolla', 'Secundaria', '2° Secundaria'),
      ('acolla', 'Secundaria', '3° Secundaria'),
      ('acolla', 'Secundaria', '4° Secundaria'),
      ('acolla', 'Secundaria', '5° Secundaria'),
      ('huancayo', 'Secundaria', 'Ciclo 0'),
      ('huancayo', 'Preuniversitario', 'Primera Selección - Áreas 1 y 2'),
      ('huancayo', 'Preuniversitario', 'Primera Selección - Áreas 3 y 4'),
      ('huancayo', 'Preuniversitario', 'Intensivo - Áreas 1 y 2'),
      ('huancayo', 'Preuniversitario', 'Intensivo - Áreas 3 y 4'),
      ('jauja', 'Inicial', 'Inicial'),
      ('jauja', 'Primaria', '1° Primaria'),
      ('jauja', 'Primaria', '2° Primaria'),
      ('jauja', 'Primaria', '3° Primaria'),
      ('jauja', 'Primaria', '4° Primaria'),
      ('jauja', 'Primaria', '5° Primaria'),
      ('jauja', 'Primaria', '6° Primaria'),
      ('jauja', 'Secundaria', '1° Secundaria'),
      ('jauja', 'Secundaria', '2° Secundaria'),
      ('jauja', 'Secundaria', '3° Secundaria'),
      ('jauja', 'Secundaria', 'Ciclo 0'),
      ('jauja', 'Preuniversitario', 'Primera Selección - Áreas 1 y 2'),
      ('jauja', 'Preuniversitario', 'Primera Selección - Áreas 3 y 4'),
      ('jauja', 'Preuniversitario', 'Intensivo - Áreas 1 y 2'),
      ('jauja', 'Preuniversitario', 'Intensivo - Áreas 3 y 4')
    ) AS b(sede_id, nivel, nombre)
    CROSS JOIN (VALUES ('MAÑANA'), ('TARDE')) AS t(turno);
  END IF;
END
$seed$;

-- ---------------------------------------------------------------------------
-- 5. ASISTENCIAS: garantizar la llave del upsert
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.asistencias'::regclass
      AND conname = 'unique_asistencia_diaria'
  ) THEN
    ALTER TABLE public.asistencias
      ADD CONSTRAINT unique_asistencia_diaria UNIQUE (alumno_id, fecha);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. FUNCIONES AUXILIARES
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mi_rol()
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT rol FROM public.perfiles WHERE id = auth.uid(); $$;

CREATE OR REPLACE FUNCTION public.mi_sede()
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT sede_id FROM public.perfiles WHERE id = auth.uid(); $$;

-- ---------------------------------------------------------------------------
-- 7. TRIGGER DE ASISTENCIAS (blindaje + coherencia de sede/turno)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validar_permisos_asistencia()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rol TEXT;
  v_grado RECORD;
BEGIN
  -- La sede y el turno siempre se toman del salon real.
  SELECT sede_id, turno INTO v_grado FROM public.grados WHERE id = NEW.grado_id;
  IF FOUND THEN
    NEW.sede_id := v_grado.sede_id;
    NEW.turno   := v_grado.turno;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    SELECT rol INTO v_rol FROM public.perfiles WHERE id = auth.uid();

    -- El tutor no puede deshacer una justificacion de Secretaria.
    IF TG_OP = 'UPDATE'
       AND OLD.estado = 'falta_justificada'
       AND NEW.estado IS DISTINCT FROM 'falta_justificada'
       AND v_rol = 'tutor' THEN
      RAISE EXCEPTION 'Esta falta ya fue justificada por Secretaría y no puede ser modificada por el tutor.';
    END IF;

    -- Solo Secretaria puede justificar.
    IF NEW.estado = 'falta_justificada'
       AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'falta_justificada')
       AND v_rol IS DISTINCT FROM 'secretaria' THEN
      RAISE EXCEPTION 'Acceso denegado: Solo Secretaría puede cambiar el estado a Falta Justificada.';
    END IF;

    -- Registrar quien justifico.
    IF NEW.estado = 'falta_justificada'
       AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'falta_justificada') THEN
      NEW.justificado_por := auth.uid();
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validar_asistencia ON public.asistencias;
CREATE TRIGGER trg_validar_asistencia
BEFORE INSERT OR UPDATE ON public.asistencias
FOR EACH ROW EXECUTE FUNCTION public.validar_permisos_asistencia();

-- ---------------------------------------------------------------------------
-- 8. TRIGGER DE ALUMNOS (sede/turno coherentes con el salon)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validar_alumno_salon()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_grado RECORD;
BEGIN
  SELECT sede_id, turno INTO v_grado FROM public.grados WHERE id = NEW.grado_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El salón seleccionado no existe.';
  END IF;
  NEW.sede_id := v_grado.sede_id;
  NEW.turno   := v_grado.turno;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_alumno_salon ON public.alumnos;
CREATE TRIGGER trg_alumno_salon
BEFORE INSERT OR UPDATE OF grado_id ON public.alumnos
FOR EACH ROW EXECUTE FUNCTION public.validar_alumno_salon();

-- ---------------------------------------------------------------------------
-- 9. CREACION AUTOMATICA DE PERFIL AL REGISTRAR UN USUARIO EN AUTH
--    (usa los metadatos que envia la app: nombres, apellidos, rol, sede_id)
--    Si tu proyecto no permite crear triggers sobre auth.users, este bloque
--    solo muestra una advertencia y la app inserta el perfil manualmente.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_nuevo_usuario()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nombres   TEXT := nullif(trim(NEW.raw_user_meta_data ->> 'nombres'), '');
  v_apellidos TEXT := nullif(trim(NEW.raw_user_meta_data ->> 'apellidos'), '');
  v_rol       TEXT := NEW.raw_user_meta_data ->> 'rol';
  v_sede      TEXT := NEW.raw_user_meta_data ->> 'sede_id';
BEGIN
  IF v_nombres IS NULL
     OR v_apellidos IS NULL
     OR v_rol IS NULL
     OR v_rol NOT IN ('admin', 'coordinador', 'secretaria', 'tutor') THEN
    RETURN NEW;
  END IF;

  IF v_rol <> 'admin' THEN
    IF v_sede IS NULL OR NOT EXISTS (SELECT 1 FROM public.sedes WHERE id = v_sede) THEN
      RETURN NEW;
    END IF;
  ELSE
    v_sede := NULL;
  END IF;

  INSERT INTO public.perfiles (id, nombres, apellidos, rol, sede_id)
  VALUES (NEW.id, v_nombres, v_apellidos, v_rol, v_sede)
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  DROP TRIGGER IF EXISTS trg_nuevo_usuario ON auth.users;
  CREATE TRIGGER trg_nuevo_usuario
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_nuevo_usuario();
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE WARNING 'No se pudo crear el trigger en auth.users (sin permisos). Si un usuario queda sin perfil, crealo manualmente o usa una Edge Function.';
END $$;

-- ---------------------------------------------------------------------------
-- 10. RPCs DEL ADMIN
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_actualizar_personal(
  p_user_id UUID,
  p_nombres TEXT,
  p_apellidos TEXT,
  p_rol TEXT,
  p_sede_id TEXT,
  p_nueva_password TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: Solo el Director (Admin) puede editar personal o contraseñas.';
  END IF;

  IF p_rol IS NULL OR p_rol NOT IN ('admin', 'coordinador', 'secretaria', 'tutor') THEN
    RAISE EXCEPTION 'Rol inválido.';
  END IF;

  IF length(trim(coalesce(p_nombres, ''))) = 0
     OR length(trim(coalesce(p_apellidos, ''))) = 0 THEN
    RAISE EXCEPTION 'Nombres y apellidos son obligatorios.';
  END IF;

  IF p_rol <> 'admin' AND (p_sede_id IS NULL OR p_sede_id = '') THEN
    RAISE EXCEPTION 'Debes asignar una sede al personal que no es Director.';
  END IF;

  IF p_user_id = auth.uid() AND p_rol <> 'admin' THEN
    RAISE EXCEPTION 'No puedes quitarte a ti mismo el rol de Director.';
  END IF;

  UPDATE public.perfiles
  SET nombres   = trim(p_nombres),
      apellidos = trim(p_apellidos),
      rol       = p_rol,
      sede_id   = CASE WHEN p_rol = 'admin' THEN NULL ELSE p_sede_id END
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El usuario indicado no existe.';
  END IF;

  IF p_nueva_password IS NOT NULL AND length(trim(p_nueva_password)) > 0 THEN
    IF length(trim(p_nueva_password)) < 6 THEN
      RAISE EXCEPTION 'La nueva contraseña debe tener al menos 6 caracteres.';
    END IF;

    UPDATE auth.users
    SET encrypted_password = crypt(trim(p_nueva_password), gen_salt('bf')),
        updated_at = now()
    WHERE id = p_user_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.eliminar_personal(p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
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
    RAISE WARNING 'Perfil eliminado, pero no se pudo borrar el usuario de Auth (%). Elimínalo desde Authentication > Users.', p_user_id;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.cerrar_y_reiniciar_ciclo()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_asistencias INT;
  v_alumnos INT;
  v_grados INT;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Acceso denegado: Solo el Director puede cerrar el ciclo.';
  END IF;

  SELECT count(*) INTO v_asistencias FROM public.asistencias;
  SELECT count(*) INTO v_alumnos     FROM public.alumnos;
  SELECT count(*) INTO v_grados      FROM public.grados;

  DELETE FROM public.asistencias;
  DELETE FROM public.alumnos;

  -- Los salones y la asignacion de tutores se conservan para el siguiente ciclo.
  RETURN format(
    'Ciclo cerrado: se eliminaron %s asistencias y %s alumnos. Se conservaron %s salones y la asignación de tutores.',
    v_asistencias, v_alumnos, v_grados
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 11. RLS: recrear todas las politicas sin duplicados
-- ---------------------------------------------------------------------------
ALTER TABLE public.sedes       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.perfiles    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grados      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alumnos     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asistencias ENABLE ROW LEVEL SECURITY;

-- SEDES
DROP POLICY IF EXISTS "Ver sedes" ON public.sedes;
CREATE POLICY "Ver sedes" ON public.sedes
  FOR SELECT TO authenticated USING (true);

-- PERFILES
DROP POLICY IF EXISTS "Ver perfiles por sede" ON public.perfiles;
CREATE POLICY "Ver perfiles por sede" ON public.perfiles
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede() OR id = auth.uid());

DROP POLICY IF EXISTS "Admin gestiona perfiles" ON public.perfiles;
CREATE POLICY "Admin gestiona perfiles" ON public.perfiles
  FOR ALL TO authenticated
  USING (public.mi_rol() = 'admin')
  WITH CHECK (public.mi_rol() = 'admin');

-- GRADOS
DROP POLICY IF EXISTS "Ver grados por sede" ON public.grados;
CREATE POLICY "Ver grados por sede" ON public.grados
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

DROP POLICY IF EXISTS "Admin y Secretaria gestionan grados" ON public.grados;
DROP POLICY IF EXISTS "Admin Secretaria y Coordinador gestionan grados" ON public.grados;
CREATE POLICY "Admin Secretaria y Coordinador gestionan grados" ON public.grados
  FOR ALL TO authenticated
  USING (
    public.mi_rol() = 'admin'
    OR (public.mi_rol() IN ('secretaria', 'coordinador') AND sede_id = public.mi_sede())
  )
  WITH CHECK (
    public.mi_rol() = 'admin'
    OR (public.mi_rol() IN ('secretaria', 'coordinador') AND sede_id = public.mi_sede())
  );

-- ALUMNOS
DROP POLICY IF EXISTS "Ver alumnos por sede" ON public.alumnos;
CREATE POLICY "Ver alumnos por sede" ON public.alumnos
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

DROP POLICY IF EXISTS "Agregar alumnos en mi sede" ON public.alumnos;
CREATE POLICY "Agregar alumnos en mi sede" ON public.alumnos
  FOR INSERT TO authenticated
  WITH CHECK (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

DROP POLICY IF EXISTS "Actualizar alumnos en mi sede" ON public.alumnos;
CREATE POLICY "Actualizar alumnos en mi sede" ON public.alumnos
  FOR UPDATE TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede())
  WITH CHECK (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

DROP POLICY IF EXISTS "Eliminar alumnos en mi sede" ON public.alumnos;
CREATE POLICY "Eliminar alumnos en mi sede" ON public.alumnos
  FOR DELETE TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

-- ASISTENCIAS
DROP POLICY IF EXISTS "Ver asistencias por sede" ON public.asistencias;
CREATE POLICY "Ver asistencias por sede" ON public.asistencias
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

DROP POLICY IF EXISTS "Registrar asistencia en mi sede" ON public.asistencias;
CREATE POLICY "Registrar asistencia en mi sede" ON public.asistencias
  FOR INSERT TO authenticated
  WITH CHECK (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

DROP POLICY IF EXISTS "Actualizar asistencia en mi sede" ON public.asistencias;
CREATE POLICY "Actualizar asistencia en mi sede" ON public.asistencias
  FOR UPDATE TO authenticated
  USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede())
  WITH CHECK (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

-- ---------------------------------------------------------------------------
-- 12. PERMISOS DE EJECUCION
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_actualizar_personal(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_actualizar_personal(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.eliminar_personal(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eliminar_personal(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.cerrar_y_reiniciar_ciclo() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cerrar_y_reiniciar_ciclo() TO authenticated;

-- Las funciones usadas por las politicas RLS deben seguir accesibles.
GRANT EXECUTE ON FUNCTION public.mi_rol() TO authenticated;
GRANT EXECUTE ON FUNCTION public.mi_sede() TO authenticated;

COMMIT;

-- Refrescar la cache de PostgREST para que tome funciones/politicas nuevas.
NOTIFY pgrst, 'reload schema';
