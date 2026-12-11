/* ============================================================================
   HISTORICO - NO EJECUTAR SOBRE UNA BASE YA CREADA.
   Para bases existentes usa sql/actualizacion_v5.sql (parche vigente).
   ============================================================================ */

/* BASE DE DATOS COMPLETA V3: SISTEMA DE ASISTENCIA - ACADEMIA ROCKEFELLER */

-- 1. TABLA DE SEDES
CREATE TABLE public.sedes (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL UNIQUE,
  activo BOOLEAN NOT NULL DEFAULT true
);

INSERT INTO public.sedes (id, nombre) VALUES
  ('jauja', 'Jauja'),
  ('huancayo', 'Huancayo'),
  ('acolla', 'Acolla');

-- 2. TABLA DE PERFILES DE USUARIO (Admin, Coordinador, Secretaría, Tutor)
CREATE TABLE public.perfiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  nombres TEXT NOT NULL CHECK (char_length(trim(nombres)) > 0),
  apellidos TEXT NOT NULL CHECK (char_length(trim(apellidos)) > 0),
  rol TEXT NOT NULL CHECK (rol IN ('admin', 'coordinador', 'secretaria', 'tutor')),
  sede_id TEXT REFERENCES public.sedes(id),
  activo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_sede_por_rol CHECK (
    (rol = 'admin') OR (rol IN ('coordinador', 'secretaria', 'tutor') AND sede_id IS NOT NULL)
  )
);

-- 3. TABLA DE GRADOS / CICLOS POR SEDE Y TURNO (HASTA 2 TUTORES POR SALÓN)
CREATE TABLE public.grados (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sede_id TEXT NOT NULL REFERENCES public.sedes(id),
  turno TEXT NOT NULL CHECK (turno IN ('MAÑANA', 'TARDE')),
  nivel TEXT NOT NULL CHECK (nivel IN ('Inicial', 'Primaria', 'Secundaria', 'Preuniversitario')),
  nombre TEXT NOT NULL CHECK (char_length(trim(nombre)) > 0),
  tutor_id UUID REFERENCES public.perfiles(id),
  tutor_id_2 UUID REFERENCES public.perfiles(id),
  activo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT unique_grado_sede_turno UNIQUE (sede_id, turno, nivel, nombre),
  CONSTRAINT chk_tutores_distintos CHECK (
    tutor_id IS NULL OR tutor_id_2 IS NULL OR tutor_id <> tutor_id_2
  )
);

-- Pre-carga de grados/ciclos para MAÑANA y TARDE en Acolla, Huancayo y Jauja
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['MAÑANA', 'TARDE']
  LOOP
    -- ACOLLA
    INSERT INTO public.grados (sede_id, turno, nivel, nombre) VALUES
      ('acolla', t, 'Primaria', '1° Primaria'),
      ('acolla', t, 'Primaria', '2° Primaria'),
      ('acolla', t, 'Primaria', '3° Primaria'),
      ('acolla', t, 'Primaria', '4° Primaria'),
      ('acolla', t, 'Primaria', '5° Primaria'),
      ('acolla', t, 'Primaria', '6° Primaria'),
      ('acolla', t, 'Secundaria', '1° Secundaria'),
      ('acolla', t, 'Secundaria', '2° Secundaria'),
      ('acolla', t, 'Secundaria', '3° Secundaria'),
      ('acolla', t, 'Secundaria', '4° Secundaria'),
      ('acolla', t, 'Secundaria', '5° Secundaria');

    -- HUANCAYO
    INSERT INTO public.grados (sede_id, turno, nivel, nombre) VALUES
      ('huancayo', t, 'Secundaria', 'Ciclo 0'),
      ('huancayo', t, 'Preuniversitario', 'Primera Selección - Áreas 1 y 2'),
      ('huancayo', t, 'Preuniversitario', 'Primera Selección - Áreas 3 y 4'),
      ('huancayo', t, 'Preuniversitario', 'Intensivo - Áreas 1 y 2'),
      ('huancayo', t, 'Preuniversitario', 'Intensivo - Áreas 3 y 4');

    -- JAUJA
    INSERT INTO public.grados (sede_id, turno, nivel, nombre) VALUES
      ('jauja', t, 'Inicial', 'Inicial'),
      ('jauja', t, 'Primaria', '1° Primaria'),
      ('jauja', t, 'Primaria', '2° Primaria'),
      ('jauja', t, 'Primaria', '3° Primaria'),
      ('jauja', t, 'Primaria', '4° Primaria'),
      ('jauja', t, 'Primaria', '5° Primaria'),
      ('jauja', t, 'Primaria', '6° Primaria'),
      ('jauja', t, 'Secundaria', '1° Secundaria'),
      ('jauja', t, 'Secundaria', '2° Secundaria'),
      ('jauja', t, 'Secundaria', '3° Secundaria'),
      ('jauja', t, 'Secundaria', 'Ciclo 0'),
      ('jauja', t, 'Preuniversitario', 'Primera Selección - Áreas 1 y 2'),
      ('jauja', t, 'Preuniversitario', 'Primera Selección - Áreas 3 y 4'),
      ('jauja', t, 'Preuniversitario', 'Intensivo - Áreas 1 y 2'),
      ('jauja', t, 'Preuniversitario', 'Intensivo - Áreas 3 y 4');
  END LOOP;
END $$;

-- 4. TABLA DE ALUMNOS
CREATE TABLE public.alumnos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sede_id TEXT NOT NULL REFERENCES public.sedes(id),
  turno TEXT NOT NULL CHECK (turno IN ('MAÑANA', 'TARDE')),
  grado_id UUID NOT NULL REFERENCES public.grados(id) ON DELETE RESTRICT,
  nombres TEXT NOT NULL CHECK (char_length(trim(nombres)) >= 2),
  apellidos TEXT NOT NULL CHECK (char_length(trim(apellidos)) >= 2),
  celular_apoderado TEXT NOT NULL CHECK (trim(celular_apoderado) ~ '^9[0-9]{8}$'),
  activo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. TABLA DE ASISTENCIAS
CREATE TABLE public.asistencias (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sede_id TEXT NOT NULL REFERENCES public.sedes(id),
  turno TEXT NOT NULL CHECK (turno IN ('MAÑANA', 'TARDE')),
  grado_id UUID NOT NULL REFERENCES public.grados(id),
  alumno_id UUID NOT NULL REFERENCES public.alumnos(id) ON DELETE CASCADE,
  fecha DATE NOT NULL DEFAULT (now() AT TIME ZONE 'America/Lima')::date,
  estado TEXT NOT NULL CHECK (estado IN ('presente', 'falta', 'falta_justificada')),
  motivo_justificacion TEXT,
  notificado_whatsapp BOOLEAN NOT NULL DEFAULT false,
  fecha_notificacion TIMESTAMPTZ,
  registrado_por UUID REFERENCES public.perfiles(id),
  justificado_por UUID REFERENCES public.perfiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT unique_asistencia_diaria UNIQUE (alumno_id, fecha)
);

-- 6. REGLA BLINDADA: SOLO SECRETARÍA PUEDE JUSTIFICAR FALTAS
CREATE OR REPLACE FUNCTION public.validar_permisos_asistencia()
RETURNS TRIGGER AS $$
DECLARE
  v_rol TEXT;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT rol INTO v_rol FROM public.perfiles WHERE id = auth.uid();

    IF NEW.estado = 'falta_justificada' AND v_rol IS DISTINCT FROM 'secretaria' THEN
      RAISE EXCEPTION 'Acceso denegado: Solo Secretaría puede cambiar el estado a Falta Justificada.';
    END IF;

    IF NEW.estado = 'falta_justificada' AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'falta_justificada') THEN
      NEW.justificado_por := auth.uid();
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE TRIGGER trg_validar_asistencia
BEFORE INSERT OR UPDATE ON public.asistencias
FOR EACH ROW EXECUTE FUNCTION public.validar_permisos_asistencia();

-- 7. FUNCIÓN PARA ELIMINAR PERSONAL POR DESPIDO O RENUNCIA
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
  DELETE FROM auth.users WHERE id = p_user_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 8. ROW LEVEL SECURITY (RLS)
CREATE OR REPLACE FUNCTION public.mi_rol()
RETURNS TEXT AS $$
  SELECT rol FROM public.perfiles WHERE id = auth.uid();
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.mi_sede()
RETURNS TEXT AS $$
  SELECT sede_id FROM public.perfiles WHERE id = auth.uid();
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

ALTER TABLE public.sedes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.perfiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alumnos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asistencias ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Ver sedes" ON public.sedes
  FOR SELECT TO authenticated USING (true);

CREATE POLICY "Ver perfiles por sede" ON public.perfiles
  FOR SELECT TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede() OR id = auth.uid());

CREATE POLICY "Admin gestiona perfiles" ON public.perfiles
  FOR ALL TO authenticated USING (public.mi_rol() = 'admin');

CREATE POLICY "Ver grados por sede" ON public.grados
  FOR SELECT TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Admin Secretaria y Coordinador gestionan grados" ON public.grados
  FOR ALL TO authenticated USING (
    public.mi_rol() = 'admin'
    OR (public.mi_rol() IN ('secretaria', 'coordinador') AND sede_id = public.mi_sede())
  );

CREATE POLICY "Ver alumnos por sede" ON public.alumnos
  FOR SELECT TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Agregar alumnos en mi sede" ON public.alumnos
  FOR INSERT TO authenticated WITH CHECK (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Actualizar alumnos en mi sede" ON public.alumnos
  FOR UPDATE TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Eliminar alumnos en mi sede" ON public.alumnos
  FOR DELETE TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Ver asistencias por sede" ON public.asistencias
  FOR SELECT TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Registrar asistencia en mi sede" ON public.asistencias
  FOR INSERT TO authenticated WITH CHECK (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());

CREATE POLICY "Actualizar asistencia en mi sede" ON public.asistencias
  FOR UPDATE TO authenticated USING (public.mi_rol() = 'admin' OR sede_id = public.mi_sede());
