/* ============================================================================
   HISTORICO - NO EJECUTAR SOBRE UNA BASE YA CREADA.
   Este script redefine eliminar_personal sin las protecciones posteriores.
   Para bases existentes usa sql/actualizacion_v5.sql (parche vigente).
   ============================================================================ */

/* EJECUTAR ESTE SCRIPT EN SUPABASE -> SQL EDITOR PARA ACTUALIZAR A LA VERSIÓN 3 */

-- 1. Agregar soporte para el rol 'coordinador' en perfiles
ALTER TABLE public.perfiles DROP CONSTRAINT IF EXISTS perfiles_rol_check;
ALTER TABLE public.perfiles ADD CONSTRAINT perfiles_rol_check
  CHECK (rol IN ('admin', 'coordinador', 'secretaria', 'tutor'));

ALTER TABLE public.perfiles DROP CONSTRAINT IF EXISTS chk_sede_por_rol;
ALTER TABLE public.perfiles ADD CONSTRAINT chk_sede_por_rol CHECK (
  (rol = 'admin') OR (rol IN ('coordinador', 'secretaria', 'tutor') AND sede_id IS NOT NULL)
);

-- 2. Permitir hasta 2 tutores por salón (tutor_id y tutor_id_2)
ALTER TABLE public.grados
  ADD COLUMN IF NOT EXISTS tutor_id_2 UUID REFERENCES public.perfiles(id);

ALTER TABLE public.grados DROP CONSTRAINT IF EXISTS chk_tutores_distintos;
ALTER TABLE public.grados ADD CONSTRAINT chk_tutores_distintos CHECK (
  tutor_id IS NULL OR tutor_id_2 IS NULL OR tutor_id <> tutor_id_2
);

-- 3. Actualizar políticas RLS para que Coordinador gestione tutores y vea asistencia de su sede
DROP POLICY IF EXISTS "Admin y Secretaria gestionan grados" ON public.grados;
DROP POLICY IF EXISTS "Admin Secretaria y Coordinador gestionan grados" ON public.grados;
CREATE POLICY "Admin Secretaria y Coordinador gestionan grados" ON public.grados
  FOR ALL TO authenticated USING (
    public.mi_rol() = 'admin'
    OR (public.mi_rol() IN ('secretaria', 'coordinador') AND sede_id = public.mi_sede())
  );

DROP POLICY IF EXISTS "Eliminar alumnos en mi sede" ON public.alumnos;
CREATE POLICY "Eliminar alumnos en mi sede" ON public.alumnos
  FOR DELETE TO authenticated USING (
    public.mi_rol() = 'admin' OR sede_id = public.mi_sede()
  );

-- 4. Función segura para que el Director (Admin) elimine personal por despido o renuncia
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
