-- ============================================================================
-- ACADEMIA ROCKEFELLER - ACTUALIZACION V8: AJUSTES FINANCIEROS Y AMBOS TURNOS
-- ============================================================================
-- Este script NO elimina boletas, pagos ni entregas.
-- NO reinicia la numeracion: la secuencia global continua.
--
-- Incluye:
--   1. Anulacion sin impacto financiero (recaudado, deuda, entregas).
--   2. Modulo de devoluciones de boletas anuladas.
--   3. Alumnos en AMBOS turnos (dos salones) y asistencia por turno.
--   4. Reglas de dos cuotas: inicial >= S/ 50, cuota 1 = inicial,
--      cuota 2 = saldo, montos calculados en el servidor.
--   5. Entregas de dinero con monto fijo por pago.
--
-- Es idempotente: puede ejecutarse varias veces sin duplicar datos.
-- Ejecutar despues de sql/actualizacion_v7_finanzas.sql.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. VERIFICACION MINIMA
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.boletas') IS NULL
     OR to_regclass('public.boleta_pagos') IS NULL
     OR to_regclass('public.entregas_dinero') IS NULL
     OR to_regclass('public.entrega_dinero_detalles') IS NULL
     OR to_regclass('public.solicitudes_eliminacion_boleta') IS NULL
     OR to_regclass('public.alumnos') IS NULL
     OR to_regclass('public.asistencias') IS NULL
     OR to_regclass('public.vw_boletas_estado') IS NULL THEN
    RAISE EXCEPTION 'Faltan tablas del sistema. Ejecuta primero sql/actualizacion_v6_pagos.sql y sql/actualizacion_v7_finanzas.sql.';
  END IF;

  IF to_regprocedure('public.mi_rol()') IS NULL THEN
    RAISE EXCEPTION 'Falta la funcion public.mi_rol(). Ejecuta primero sql/actualizacion_v6_pagos.sql.';
  END IF;
END $$;

-- ============================================================================
-- 1. ALUMNOS EN AMBOS TURNOS
-- ============================================================================
-- Regla:
--   * turno MAÑANA/TARDE: un solo salon en grado_id, grado_id_2 = NULL.
--   * turno AMBOS: grado_id = salon de MAÑANA, grado_id_2 = salon de TARDE.
--   * Los dos salones deben ser de la misma sede.
-- ----------------------------------------------------------------------------
ALTER TABLE public.alumnos
  ADD COLUMN IF NOT EXISTS grado_id_2 UUID REFERENCES public.grados(id) ON DELETE RESTRICT;

ALTER TABLE public.alumnos DROP CONSTRAINT IF EXISTS alumnos_turno_check;
ALTER TABLE public.alumnos DROP CONSTRAINT IF EXISTS chk_alumno_turno;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_alumno_turno_ambos'
      AND conrelid = 'public.alumnos'::regclass
  ) THEN
    ALTER TABLE public.alumnos
      ADD CONSTRAINT chk_alumno_turno_ambos
      CHECK (turno IN ('MAÑANA', 'TARDE', 'AMBOS'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_alumno_ambos_salon'
      AND conrelid = 'public.alumnos'::regclass
  ) THEN
    ALTER TABLE public.alumnos
      ADD CONSTRAINT chk_alumno_ambos_salon
      CHECK (
        (turno = 'AMBOS' AND grado_id_2 IS NOT NULL)
        OR (turno <> 'AMBOS' AND grado_id_2 IS NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_alumnos_grado_2
  ON public.alumnos (grado_id_2)
  WHERE COALESCE(activo, true) = true;

-- Trigger de coherencia: sede, turno y los dos salones.
CREATE OR REPLACE FUNCTION public.validar_alumno_salon()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_grado RECORD;
  v_grado2 RECORD;
  v_temp UUID;
BEGIN
  SELECT sede_id, turno INTO v_grado
  FROM public.grados WHERE id = NEW.grado_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El salón seleccionado no existe.';
  END IF;

  NEW.sede_id := v_grado.sede_id;

  IF NEW.turno = 'AMBOS' THEN
    IF NEW.grado_id_2 IS NULL THEN
      RAISE EXCEPTION 'Para el turno AMBOS debes indicar el segundo salón.';
    END IF;

    SELECT sede_id, turno INTO v_grado2
    FROM public.grados WHERE id = NEW.grado_id_2;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'El segundo salón seleccionado no existe.';
    END IF;

    IF v_grado2.sede_id IS DISTINCT FROM v_grado.sede_id THEN
      RAISE EXCEPTION 'Los dos salones deben pertenecer a la misma sede.';
    END IF;

    IF v_grado2.turno = v_grado.turno THEN
      RAISE EXCEPTION 'Para AMBOS necesitas un salón de MAÑANA y otro de TARDE.';
    END IF;

    -- Normalizacion: grado_id siempre apunta al salon de MAÑANA.
    IF v_grado.turno = 'TARDE' THEN
      v_temp := NEW.grado_id;
      NEW.grado_id := NEW.grado_id_2;
      NEW.grado_id_2 := v_temp;
    END IF;
  ELSE
    -- Un alumno de un solo turno no puede conservar un segundo salon.
    NEW.grado_id_2 := NULL;
    NEW.turno := v_grado.turno;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_alumno_salon ON public.alumnos;
CREATE TRIGGER trg_alumno_salon
BEFORE INSERT OR UPDATE OF grado_id, grado_id_2, turno ON public.alumnos
FOR EACH ROW EXECUTE FUNCTION public.validar_alumno_salon();

-- Asistencia diaria unica por alumno, fecha y turno.
ALTER TABLE public.asistencias DROP CONSTRAINT IF EXISTS unique_asistencia_diaria;
ALTER TABLE public.asistencias DROP CONSTRAINT IF EXISTS asistencias_alumno_id_fecha_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'unique_asistencia_dia_turno'
      AND conrelid = 'public.asistencias'::regclass
  ) THEN
    ALTER TABLE public.asistencias
      ADD CONSTRAINT unique_asistencia_dia_turno
      UNIQUE (alumno_id, fecha, turno);
  END IF;
END $$;

-- ============================================================================
-- 2. ANULACION SIN IMPACTO FINANCIERO
-- ============================================================================

-- 2.1 Vista de boletas: una boleta anulada no tiene deuda operativa ni dinero
-- pendiente de entrega. Los pagos reales se conservan para auditoría.
CREATE OR REPLACE VIEW public.vw_boletas_estado
WITH (security_invoker = true) AS
SELECT
  b.*,
  s.nombre AS sede_nombre,
  COALESCE(p.total_pagado, 0) AS total_pagado,
  COALESCE(p.total_entregado, 0) AS total_entregado,
  CASE WHEN COALESCE(b.anulada, false) THEN 0 ELSE COALESCE(p.total_en_solicitud, 0) END AS total_en_solicitud,
  CASE WHEN COALESCE(b.anulada, false) THEN 0 ELSE COALESCE(p.pendiente_entrega, 0) END AS pendiente_entrega,
  CASE
    WHEN COALESCE(b.anulada, false) THEN 0
    ELSE GREATEST(0, round(b.monto_total - COALESCE(p.total_pagado, 0), 2))
  END AS deuda_calculada
FROM public.boletas b
LEFT JOIN public.sedes s ON s.id = b.sede_id
LEFT JOIN LATERAL (
  SELECT
    COALESCE(SUM(bp.monto), 0) AS total_pagado,
    COALESCE(SUM(bp.monto_entregado), 0) AS total_entregado,
    COALESCE(SUM(bp.monto_en_solicitud), 0) AS total_en_solicitud,
    COALESCE(SUM(bp.monto - bp.monto_entregado - bp.monto_en_solicitud), 0) AS pendiente_entrega
  FROM public.boleta_pagos bp
  WHERE bp.boleta_id = b.id
) p ON true;

GRANT SELECT ON public.vw_boletas_estado TO authenticated;

-- 2.2 Pagos pendientes de entrega: excluir boletas anuladas.
CREATE OR REPLACE VIEW public.vw_pagos_pendientes_entrega
WITH (security_invoker = true) AS
SELECT
  bp.id AS pago_id,
  bp.boleta_id,
  b.numero_boleta,
  b.estudiante_nombre,
  b.apoderado_nombre,
  b.sede_id,
  s.nombre AS sede_nombre,
  b.ciclo_academico,
  b.nivel,
  b.periodo_mes,
  b.anulada,
  bp.numero_abono,
  bp.fecha_pago,
  bp.monto,
  bp.monto_entregado,
  bp.monto_en_solicitud,
  round(bp.monto - bp.monto_entregado - bp.monto_en_solicitud, 2) AS por_entregar,
  bp.metodo_pago,
  bp.codigo_yape,
  bp.codigo_transferencia,
  bp.cobrado_por,
  bp.cobrado_por_nombre,
  bp.estado_entrega,
  bp.created_at
FROM public.boleta_pagos bp
JOIN public.boletas b ON b.id = bp.boleta_id
LEFT JOIN public.sedes s ON s.id = b.sede_id
WHERE COALESCE(b.eliminada, false) = false
  AND COALESCE(b.anulada, false) = false
  AND round(bp.monto - bp.monto_entregado - bp.monto_en_solicitud, 2) > 0;

GRANT SELECT ON public.vw_pagos_pendientes_entrega TO authenticated;

-- 2.3 Resumen financiero: excluir pagos de boletas anuladas.
CREATE OR REPLACE FUNCTION public.resumen_financiero(
  p_desde DATE DEFAULT NULL,
  p_hasta DATE DEFAULT NULL,
  p_sede_id TEXT DEFAULT NULL,
  p_ciclo TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_resumen JSONB;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede consultar el resumen financiero.';
  END IF;

  IF p_desde IS NOT NULL AND p_hasta IS NOT NULL AND p_desde > p_hasta THEN
    RAISE EXCEPTION 'La fecha inicial no puede ser mayor que la fecha final.';
  END IF;

  WITH b AS (
    SELECT *
    FROM public.vw_boletas_estado
    WHERE COALESCE(eliminada, false) = false
      AND (p_desde IS NULL OR fecha_emision >= p_desde)
      AND (p_hasta IS NULL OR fecha_emision <= p_hasta)
      AND (p_sede_id IS NULL OR sede_id = p_sede_id)
      AND (p_ciclo IS NULL OR ciclo_academico = p_ciclo)
  ),
  p AS (
    SELECT bp.*
    FROM public.boleta_pagos bp
    JOIN public.boletas bb ON bb.id = bp.boleta_id
    WHERE COALESCE(bb.eliminada, false) = false
      AND COALESCE(bb.anulada, false) = false
      AND (p_desde IS NULL OR bp.fecha_pago >= p_desde)
      AND (p_hasta IS NULL OR bp.fecha_pago <= p_hasta)
      AND (p_sede_id IS NULL OR bb.sede_id = p_sede_id)
      AND (p_ciclo IS NULL OR bb.ciclo_academico = p_ciclo)
  )
  SELECT jsonb_build_object(
    'boletas_activas', (SELECT count(*) FROM b WHERE COALESCE(anulada, false) = false),
    'boletas_canceladas', (
      SELECT count(*) FROM b
      WHERE COALESCE(anulada, false) = false AND estado_pago = 'Cancelado'
    ),
    'boletas_pendientes', (
      SELECT count(*) FROM b
      WHERE COALESCE(anulada, false) = false AND COALESCE(estado_pago, 'Pendiente') <> 'Cancelado'
    ),
    'boletas_anuladas', (SELECT count(*) FROM b WHERE COALESCE(anulada, false) = true),
    'monto_emitido', COALESCE((
      SELECT round(sum(monto_total), 2) FROM b WHERE COALESCE(anulada, false) = false
    ), 0),
    'total_recaudado', COALESCE((SELECT round(sum(monto), 2) FROM p), 0),
    'total_entregado', COALESCE((SELECT round(sum(monto_entregado), 2) FROM p), 0),
    'total_en_solicitud', COALESCE((SELECT round(sum(monto_en_solicitud), 2) FROM p), 0),
    'total_pendiente_entrega', COALESCE((
      SELECT round(sum(monto - monto_entregado - monto_en_solicitud), 2) FROM p
    ), 0),
    'total_deuda', COALESCE((
      SELECT round(sum(GREATEST(0, monto_total - total_pagado)), 2)
      FROM b WHERE COALESCE(anulada, false) = false
    ), 0),
    'total_por_devolver', COALESCE((
      SELECT round(sum(GREATEST(0, total_cobrado - total_devuelto)), 2)
      FROM public.vw_devoluciones_boletas
      WHERE (p_sede_id IS NULL OR sede_id = p_sede_id)
        AND (p_ciclo IS NULL OR ciclo_academico = p_ciclo)
        AND (p_desde IS NULL OR fecha_anulacion::date >= p_desde)
        AND (p_hasta IS NULL OR fecha_anulacion::date <= p_hasta)
    ), 0),
    'cantidad_boletas', (SELECT count(*) FROM b),
    'cantidad_pagos', (SELECT count(*) FROM p)
  )
  INTO v_resumen;

  RETURN v_resumen;
END;
$$;

-- 2.4 Helper interno: anula una boleta y libera sus pagos de toda entrega.
CREATE OR REPLACE FUNCTION public.marcar_boleta_anulada(
  p_boleta_id UUID,
  p_motivo TEXT,
  p_origen TEXT DEFAULT 'directa'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_nombre TEXT;
  v_boleta RECORD;
  v_entrega RECORD;
  v_det RECORD;
BEGIN
  SELECT trim(nombres || ' ' || apellidos) INTO v_admin_nombre
  FROM public.perfiles WHERE id = auth.uid();

  SELECT * INTO v_boleta
  FROM public.boletas
  WHERE id = p_boleta_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La boleta no existe.';
  END IF;

  IF v_boleta.anulada THEN
    RAISE EXCEPTION 'La boleta ya está anulada.';
  END IF;

  IF v_boleta.eliminada THEN
    RAISE EXCEPTION 'La boleta está eliminada.';
  END IF;

  -- Rechazar solicitudes de entrega pendientes que incluyan esta boleta.
  FOR v_entrega IN
    SELECT e.*
    FROM public.entregas_dinero e
    WHERE e.estado = 'pendiente'
      AND EXISTS (
        SELECT 1 FROM public.entrega_dinero_detalles d
        WHERE d.entrega_id = e.id AND d.boleta_id = p_boleta_id
      )
    FOR UPDATE
  LOOP
    FOR v_det IN
      SELECT * FROM public.entrega_dinero_detalles WHERE entrega_id = v_entrega.id
    LOOP
      UPDATE public.boleta_pagos
      SET monto_en_solicitud = GREATEST(0, round(monto_en_solicitud - v_det.monto_entregado, 2)),
          entrega_id = NULL,
          estado_entrega = CASE
            WHEN monto_entregado > 0 THEN 'pendiente_entrega'
            ELSE 'rechazada'
          END
      WHERE id = v_det.pago_id;

      UPDATE public.entrega_dinero_detalles
      SET monto_confirmado = 0
      WHERE id = v_det.id;
    END LOOP;

    UPDATE public.entregas_dinero
    SET estado = 'rechazada',
        revisado_por = auth.uid(),
        revisado_por_nombre = v_admin_nombre,
        fecha_revision = now(),
        motivo_rechazo = 'Boleta anulada: ' || COALESCE(v_boleta.numero_boleta, '')
    WHERE id = v_entrega.id;

    PERFORM public.auditar(
      'entrega', v_entrega.id, 'rechazar_por_anulacion',
      jsonb_build_object('boleta_id', p_boleta_id, 'numero_boleta', v_boleta.numero_boleta)
    );
  END LOOP;

  -- Liberar cualquier reserva restante de los pagos de esta boleta.
  UPDATE public.boleta_pagos
  SET monto_en_solicitud = 0,
      entrega_id = NULL
  WHERE boleta_id = p_boleta_id
    AND monto_en_solicitud > 0;

  UPDATE public.boleta_pagos
  SET estado_entrega = CASE
        WHEN monto_entregado >= monto THEN 'entregado_confirmado'
        ELSE 'pendiente_entrega'
      END
  WHERE boleta_id = p_boleta_id;

  -- Cerrar solicitudes de anulacion pendientes para no duplicar.
  UPDATE public.solicitudes_eliminacion_boleta
  SET estado = 'aprobada',
      revisado_por = auth.uid(),
      revisado_por_nombre = v_admin_nombre,
      fecha_revision = now(),
      comentario_admin = COALESCE(NULLIF(trim(comentario_admin), ''), 'Cerrada por anulación directa')
  WHERE boleta_id = p_boleta_id
    AND estado = 'pendiente';

  UPDATE public.boletas
  SET anulada = true,
      anulada_en = now(),
      anulada_por = auth.uid(),
      anulada_por_nombre = v_admin_nombre,
      motivo_anulacion = trim(p_motivo),
      updated_at = now()
  WHERE id = p_boleta_id;

  PERFORM public.auditar(
    'boleta', p_boleta_id, 'anular',
    jsonb_build_object('motivo', trim(p_motivo), 'origen', COALESCE(p_origen, 'directa'))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.marcar_boleta_anulada(UUID, TEXT, TEXT) FROM PUBLIC;

-- 2.4 Anulacion directa del administrador.
CREATE OR REPLACE FUNCTION public.anular_boleta(
  p_boleta_id UUID,
  p_motivo TEXT
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede anular boletas directamente.';
  END IF;

  IF p_motivo IS NULL OR char_length(trim(p_motivo)) < 5 THEN
    RAISE EXCEPTION 'Indica el motivo de la anulación (mínimo 5 caracteres).';
  END IF;

  PERFORM public.marcar_boleta_anulada(p_boleta_id, trim(p_motivo), 'directa');
END;
$$;

-- 2.5 Aprobacion de solicitud de anulacion.
CREATE OR REPLACE FUNCTION public.responder_eliminacion_boleta(
  p_solicitud_id UUID,
  p_accion TEXT,
  p_comentario TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_nombre TEXT;
  v_sol RECORD;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede aprobar o rechazar anulaciones.';
  END IF;

  SELECT trim(nombres || ' ' || apellidos) INTO v_admin_nombre
  FROM public.perfiles WHERE id = auth.uid();

  SELECT * INTO v_sol
  FROM public.solicitudes_eliminacion_boleta
  WHERE id = p_solicitud_id
  FOR UPDATE;

  IF NOT FOUND OR v_sol.estado <> 'pendiente' THEN
    RAISE EXCEPTION 'La solicitud no existe o ya fue revisada.';
  END IF;

  IF p_accion = 'aprobar' THEN
    UPDATE public.solicitudes_eliminacion_boleta
    SET estado = 'aprobada',
        revisado_por = auth.uid(),
        revisado_por_nombre = v_admin_nombre,
        fecha_revision = now(),
        comentario_admin = NULLIF(trim(COALESCE(p_comentario, '')), '')
    WHERE id = p_solicitud_id;

    PERFORM public.marcar_boleta_anulada(v_sol.boleta_id, v_sol.motivo, 'solicitud');
  ELSIF p_accion = 'rechazar' THEN
    UPDATE public.solicitudes_eliminacion_boleta
    SET estado = 'rechazada',
        revisado_por = auth.uid(),
        revisado_por_nombre = v_admin_nombre,
        fecha_revision = now(),
        comentario_admin = NULLIF(trim(COALESCE(p_comentario, '')), '')
    WHERE id = p_solicitud_id;

    PERFORM public.auditar(
      'solicitud_anulacion', p_solicitud_id, 'rechazar',
      jsonb_build_object('boleta_id', v_sol.boleta_id)
    );
  ELSE
    RAISE EXCEPTION 'Acción inválida.';
  END IF;
END;
$$;

-- ============================================================================
-- 3. DEVOLUCIONES DE BOLETAS ANULADAS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.devoluciones_boleta (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  boleta_id UUID NOT NULL REFERENCES public.boletas(id) ON DELETE RESTRICT,
  monto NUMERIC(10,2) NOT NULL CHECK (monto > 0),
  metodo TEXT NOT NULL DEFAULT 'Efectivo',
  observacion TEXT,
  registrado_por UUID REFERENCES public.perfiles(id) ON DELETE SET NULL,
  registrado_por_nombre TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_devoluciones_boleta
  ON public.devoluciones_boleta (boleta_id, created_at DESC);

ALTER TABLE public.devoluciones_boleta ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Ver devoluciones por sede" ON public.devoluciones_boleta;
CREATE POLICY "Ver devoluciones por sede" ON public.devoluciones_boleta
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.boletas b
      WHERE b.id = devoluciones_boleta.boleta_id
        AND b.sede_id = public.mi_sede()
    )
  );

CREATE OR REPLACE VIEW public.vw_devoluciones_boletas
WITH (security_invoker = true) AS
SELECT
  b.id AS boleta_id,
  b.numero_boleta,
  b.estudiante_nombre,
  b.apoderado_nombre,
  b.apoderado_celular,
  b.sede_id,
  s.nombre AS sede_nombre,
  b.ciclo_academico,
  b.monto_total,
  b.anulada_en AS fecha_anulacion,
  b.motivo_anulacion,
  COALESCE(p.total_cobrado, 0) AS total_cobrado,
  COALESCE(p.total_entregado, 0) AS total_entregado_al_dueno,
  COALESCE(d.total_devuelto, 0) AS total_devuelto,
  GREATEST(0, round(COALESCE(p.total_cobrado, 0) - COALESCE(d.total_devuelto, 0), 2)) AS pendiente_devolver,
  CASE
    WHEN COALESCE(d.total_devuelto, 0) <= 0 THEN 'PENDIENTE'
    WHEN COALESCE(d.total_devuelto, 0) >= COALESCE(p.total_cobrado, 0) THEN 'DEVUELTO'
    ELSE 'PARCIAL'
  END AS estado_devolucion
FROM public.boletas b
LEFT JOIN public.sedes s ON s.id = b.sede_id
LEFT JOIN LATERAL (
  SELECT
    COALESCE(SUM(bp.monto), 0) AS total_cobrado,
    COALESCE(SUM(bp.monto_entregado), 0) AS total_entregado
  FROM public.boleta_pagos bp
  WHERE bp.boleta_id = b.id
) p ON true
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(dv.monto), 0) AS total_devuelto
  FROM public.devoluciones_boleta dv
  WHERE dv.boleta_id = b.id
) d ON true
WHERE COALESCE(b.eliminada, false) = false
  AND COALESCE(b.anulada, false) = true
  AND COALESCE(p.total_cobrado, 0) > 0;

GRANT SELECT ON public.devoluciones_boleta TO authenticated;
GRANT SELECT ON public.vw_devoluciones_boletas TO authenticated;

CREATE OR REPLACE FUNCTION public.registrar_devolucion_boleta(
  p_boleta_id UUID,
  p_monto NUMERIC,
  p_metodo TEXT DEFAULT 'Efectivo',
  p_observacion TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_perfil RECORD;
  v_boleta RECORD;
  v_monto NUMERIC(10,2);
  v_cobrado NUMERIC(10,2);
  v_devuelto NUMERIC(10,2);
  v_pendiente NUMERIC(10,2);
  v_id UUID;
BEGIN
  SELECT id, rol, sede_id, trim(nombres || ' ' || apellidos) AS nombre
  INTO v_perfil
  FROM public.perfiles
  WHERE id = auth.uid() AND activo = true;

  IF v_perfil.id IS NULL OR v_perfil.rol NOT IN ('admin', 'secretaria', 'coordinador') THEN
    RAISE EXCEPTION 'No tienes permisos para registrar devoluciones.';
  END IF;

  SELECT * INTO v_boleta
  FROM public.boletas
  WHERE id = p_boleta_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La boleta no existe.';
  END IF;

  IF COALESCE(v_boleta.eliminada, false) THEN
    RAISE EXCEPTION 'La boleta está eliminada.';
  END IF;

  IF NOT COALESCE(v_boleta.anulada, false) THEN
    RAISE EXCEPTION 'Solo se puede devolver dinero de boletas anuladas.';
  END IF;

  IF v_perfil.rol <> 'admin' AND v_boleta.sede_id IS DISTINCT FROM v_perfil.sede_id THEN
    RAISE EXCEPTION 'Solo puedes registrar devoluciones de boletas de tu sede.';
  END IF;

  IF p_metodo IS NULL OR p_metodo NOT IN ('Efectivo', 'Yape', 'Transferencia bancaria') THEN
    RAISE EXCEPTION 'Método de devolución inválido.';
  END IF;

  SELECT COALESCE(SUM(monto), 0) INTO v_cobrado
  FROM public.boleta_pagos
  WHERE boleta_id = p_boleta_id;

  SELECT COALESCE(SUM(monto), 0) INTO v_devuelto
  FROM public.devoluciones_boleta
  WHERE boleta_id = p_boleta_id;

  v_pendiente := GREATEST(0, round(v_cobrado - v_devuelto, 2));
  v_monto := round(COALESCE(p_monto, 0), 2);

  IF v_pendiente <= 0 THEN
    RAISE EXCEPTION 'Esta boleta ya no tiene dinero pendiente de devolución.';
  END IF;

  IF v_monto <= 0 OR v_monto > v_pendiente THEN
    RAISE EXCEPTION 'El monto a devolver (S/ %) debe ser mayor a 0 y no superar lo pendiente (S/ %).', v_monto, v_pendiente;
  END IF;

  INSERT INTO public.devoluciones_boleta (
    boleta_id, monto, metodo, observacion, registrado_por, registrado_por_nombre
  ) VALUES (
    p_boleta_id, v_monto, p_metodo,
    NULLIF(trim(COALESCE(p_observacion, '')), ''),
    auth.uid(), v_perfil.nombre
  )
  RETURNING id INTO v_id;

  PERFORM public.auditar(
    'devolucion', v_id, 'registrar_devolucion',
    jsonb_build_object(
      'boleta_id', p_boleta_id,
      'numero_boleta', v_boleta.numero_boleta,
      'monto', v_monto,
      'metodo', p_metodo,
      'pendiente_antes', v_pendiente,
      'pendiente_despues', GREATEST(0, round(v_pendiente - v_monto, 2))
    )
  );

  RETURN jsonb_build_object(
    'id', v_id,
    'boleta_id', p_boleta_id,
    'numero_boleta', v_boleta.numero_boleta,
    'total_cobrado', v_cobrado,
    'total_devuelto', round(v_devuelto + v_monto, 2),
    'pendiente_devolver', GREATEST(0, round(v_pendiente - v_monto, 2))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_devolucion_boleta(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.registrar_devolucion_boleta(UUID, NUMERIC, TEXT, TEXT) TO authenticated;

-- ============================================================================
-- 4. PAGOS Y CANCELACION DE DEUDA CON DEUDA REAL
-- ============================================================================
CREATE OR REPLACE FUNCTION public.registrar_pago(
  p_boleta_id UUID,
  p_monto NUMERIC,
  p_metodo_pago TEXT,
  p_codigo_pago TEXT DEFAULT NULL,
  p_fecha_pago DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_rol TEXT;
  v_nombre_usuario TEXT;
  v_boleta RECORD;
  v_monto NUMERIC(10,2);
  v_codigo_yape TEXT;
  v_codigo_transferencia TEXT;
  v_next_abono INT;
  v_pagado_actual NUMERIC(10,2);
  v_deuda_real NUMERIC(10,2);
  v_nuevo_pagado NUMERIC(10,2);
  v_nueva_deuda NUMERIC(10,2);
  v_nuevo_estado TEXT;
  v_pago_id UUID;
  v_fecha DATE;
BEGIN
  SELECT rol, trim(nombres || ' ' || apellidos)
  INTO v_rol, v_nombre_usuario
  FROM public.perfiles
  WHERE id = auth.uid() AND activo = true;

  IF v_rol IS NULL OR v_rol NOT IN ('admin', 'secretaria', 'coordinador') THEN
    RAISE EXCEPTION 'Acceso denegado.';
  END IF;

  SELECT * INTO v_boleta FROM public.boletas WHERE id = p_boleta_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La boleta no existe.';
  END IF;

  IF v_boleta.anulada OR v_boleta.eliminada THEN
    RAISE EXCEPTION 'La boleta está anulada o eliminada.';
  END IF;

  IF v_rol <> 'admin' AND v_boleta.registrado_por IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Solo puedes registrar pagos en tus propias boletas.';
  END IF;

  SELECT COALESCE(SUM(monto), 0) INTO v_pagado_actual
  FROM public.boleta_pagos
  WHERE boleta_id = p_boleta_id;

  v_deuda_real := GREATEST(0, round(v_boleta.monto_total - v_pagado_actual, 2));

  v_monto := round(COALESCE(p_monto, 0), 2);
  IF v_monto <= 0 OR v_monto > v_deuda_real THEN
    RAISE EXCEPTION 'El monto del pago (S/ %) debe ser mayor a 0 y no superar la deuda pendiente (S/ %).', v_monto, v_deuda_real;
  END IF;

  IF p_metodo_pago IS NULL OR p_metodo_pago NOT IN ('Efectivo', 'Yape', 'Transferencia bancaria') THEN
    RAISE EXCEPTION 'Método de pago inválido.';
  END IF;

  v_codigo_yape := NULL;
  v_codigo_transferencia := NULL;

  IF p_metodo_pago = 'Yape' THEN
    IF p_codigo_pago IS NULL OR trim(p_codigo_pago) !~ '^[0-9]{3}$' THEN
      RAISE EXCEPTION 'Debes ingresar el código de seguridad Yape de 3 dígitos.';
    END IF;
    v_codigo_yape := trim(p_codigo_pago);
  ELSIF p_metodo_pago = 'Transferencia bancaria' THEN
    IF p_codigo_pago IS NULL OR trim(p_codigo_pago) !~ '^[0-9]{10}$' THEN
      RAISE EXCEPTION 'Debes ingresar el código de transferencia de 10 dígitos.';
    END IF;
    v_codigo_transferencia := trim(p_codigo_pago);
  ELSIF p_metodo_pago <> 'Efectivo' THEN
    RAISE EXCEPTION 'Método de pago inválido.';
  END IF;

  SELECT COALESCE(MAX(numero_abono), 0) + 1 INTO v_next_abono
  FROM public.boleta_pagos WHERE boleta_id = p_boleta_id;

  v_fecha := (now() AT TIME ZONE 'America/Lima')::date;

  INSERT INTO public.boleta_pagos (
    boleta_id, numero_abono, fecha_pago, monto, metodo_pago,
    codigo_yape, codigo_transferencia, cobrado_por, cobrado_por_nombre,
    estado_entrega, monto_entregado, monto_en_solicitud
  ) VALUES (
    p_boleta_id, v_next_abono, v_fecha, v_monto, p_metodo_pago,
    v_codigo_yape, v_codigo_transferencia, auth.uid(), v_nombre_usuario,
    CASE WHEN v_rol = 'admin' THEN 'entregado_confirmado' ELSE 'pendiente_entrega' END,
    CASE WHEN v_rol = 'admin' THEN v_monto ELSE 0 END,
    0
  )
  RETURNING id INTO v_pago_id;

  SELECT COALESCE(SUM(monto), 0) INTO v_nuevo_pagado
  FROM public.boleta_pagos WHERE boleta_id = p_boleta_id;

  v_nueva_deuda := GREATEST(0, round(v_boleta.monto_total - v_nuevo_pagado, 2));
  v_nuevo_estado := CASE WHEN v_nueva_deuda <= 0 THEN 'Cancelado' ELSE 'Pendiente' END;

  UPDATE public.boletas
  SET pago_realizado = round(v_nuevo_pagado, 2),
      deuda_pendiente = v_nueva_deuda,
      estado_pago = v_nuevo_estado,
      updated_at = now()
  WHERE id = p_boleta_id;

  PERFORM public.auditar(
    'boleta', p_boleta_id, 'registrar_pago',
    jsonb_build_object('pago_id', v_pago_id, 'monto', v_monto, 'metodo', p_metodo_pago, 'deuda', v_nueva_deuda)
  );

  RETURN jsonb_build_object(
    'numero_boleta', v_boleta.numero_boleta,
    'pago_realizado', round(v_nuevo_pagado, 2),
    'deuda_pendiente', v_nueva_deuda,
    'estado_pago', v_nuevo_estado
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancelar_deuda_boleta(
  p_boleta_id UUID,
  p_metodo_pago TEXT,
  p_codigo_pago TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_boleta RECORD;
  v_pagado NUMERIC(10,2);
  v_deuda NUMERIC(10,2);
BEGIN
  SELECT * INTO v_boleta
  FROM public.boletas
  WHERE id = p_boleta_id
    AND COALESCE(anulada, false) = false
    AND COALESCE(eliminada, false) = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La boleta no existe o está anulada.';
  END IF;

  SELECT COALESCE(SUM(monto), 0) INTO v_pagado
  FROM public.boleta_pagos
  WHERE boleta_id = p_boleta_id;

  v_deuda := GREATEST(0, round(v_boleta.monto_total - v_pagado, 2));

  IF v_deuda <= 0 THEN
    RETURN jsonb_build_object('mensaje', 'La boleta ya no tiene deuda pendiente.');
  END IF;

  RETURN public.registrar_pago(p_boleta_id, v_deuda, p_metodo_pago, p_codigo_pago, NULL);
END;
$$;

-- ============================================================================
-- 5. EMISION DE BOLETAS CON REGLAS DE DOS CUOTAS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.emitir_boleta(
  p_alumno_id UUID,
  p_grado_id UUID,
  p_turno TEXT DEFAULT NULL,
  p_periodo_mes DATE DEFAULT NULL,
  p_beneficio TEXT DEFAULT 'Ninguno',
  p_descuento_adicional_monto NUMERIC DEFAULT 0,
  p_descuento_adicional_motivo TEXT DEFAULT NULL,
  p_pago_realizado NUMERIC DEFAULT 0,
  p_metodo_pago TEXT DEFAULT 'Efectivo',
  p_codigo_pago TEXT DEFAULT NULL,
  p_modalidad_pago TEXT DEFAULT 'Pago en una sola cuota',
  p_cuota1_monto NUMERIC DEFAULT NULL,
  p_cuota1_fecha DATE DEFAULT NULL,
  p_cuota2_monto NUMERIC DEFAULT NULL,
  p_cuota2_fecha DATE DEFAULT NULL,
  p_apoderado_nombre TEXT DEFAULT NULL,
  p_apoderado_celular TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_rol TEXT;
  v_sede_usuario TEXT;
  v_nombre_usuario TEXT;
  v_grado RECORD;
  v_alumno RECORD;
  v_tarifa RECORD;
  v_turno TEXT;
  v_periodo DATE;
  v_factor NUMERIC(5,4);
  v_monto_base NUMERIC(10,2);
  v_descuento NUMERIC(10,2);
  v_monto_total NUMERIC(10,2);
  v_pago NUMERIC(10,2);
  v_codigo_yape TEXT;
  v_codigo_transferencia TEXT;
  v_cuota1 NUMERIC(10,2);
  v_cuota1_fecha DATE;
  v_cuota2 NUMERIC(10,2);
  v_cuota2_fecha DATE;
  v_apoderado TEXT;
  v_celular TEXT;
  v_corr BIGINT;
  v_num_boleta TEXT;
  v_deuda NUMERIC(10,2);
  v_estado TEXT;
  v_boleta_id UUID;
  v_fecha_hoy DATE;
  v_beneficio TEXT;
BEGIN
  SELECT rol, sede_id, trim(nombres || ' ' || apellidos)
  INTO v_rol, v_sede_usuario, v_nombre_usuario
  FROM public.perfiles
  WHERE id = auth.uid() AND activo = true;

  IF v_rol IS NULL OR v_rol NOT IN ('admin', 'secretaria', 'coordinador') THEN
    RAISE EXCEPTION 'No tienes permisos para emitir boletas.';
  END IF;

  SELECT g.*, s.nombre AS sede_nombre
  INTO v_grado
  FROM public.grados g
  JOIN public.sedes s ON s.id = g.sede_id
  WHERE g.id = p_grado_id AND g.activo = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El grado/ciclo seleccionado no existe o está inactivo.';
  END IF;

  IF v_rol <> 'admin' AND v_grado.sede_id IS DISTINCT FROM v_sede_usuario THEN
    RAISE EXCEPTION 'Solo puedes emitir boletas de los grados de tu sede.';
  END IF;

  SELECT * INTO v_alumno
  FROM public.alumnos
  WHERE id = p_alumno_id AND activo = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El alumno seleccionado no existe o está inactivo.';
  END IF;

  IF v_alumno.grado_id IS DISTINCT FROM p_grado_id
     AND COALESCE(v_alumno.grado_id_2, '00000000-0000-0000-0000-000000000000'::uuid) IS DISTINCT FROM p_grado_id THEN
    RAISE EXCEPTION 'El alumno no pertenece al grado/ciclo seleccionado.';
  END IF;

  SELECT * INTO v_tarifa
  FROM public.tarifas_grado
  WHERE grado_id = p_grado_id AND activo = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay tarifa configurada para este grado. El Administrador debe establecer el precio.';
  END IF;

  v_turno := COALESCE(NULLIF(trim(p_turno), ''), v_grado.turno);
  IF v_turno NOT IN ('MAÑANA', 'TARDE', 'AMBOS') THEN
    RAISE EXCEPTION 'Turno inválido.';
  END IF;

  v_monto_base := CASE
    WHEN v_turno = 'AMBOS' THEN COALESCE(v_tarifa.monto_ambos, v_tarifa.monto_base)
    ELSE v_tarifa.monto_base
  END;

  v_beneficio := COALESCE(NULLIF(trim(p_beneficio), ''), 'Ninguno');
  v_factor := CASE v_beneficio
    WHEN 'Beca integral' THEN 0.75
    WHEN 'Media beca' THEN 0.50
    WHEN 'Cuarta beca' THEN 0.25
    WHEN 'Ninguno' THEN 0
    ELSE NULL
  END;

  IF v_factor IS NULL THEN
    RAISE EXCEPTION 'Beneficio inválido.';
  END IF;

  v_descuento := round(COALESCE(p_descuento_adicional_monto, 0), 2);
  IF v_descuento < 0 THEN
    RAISE EXCEPTION 'El descuento adicional no puede ser negativo.';
  END IF;

  IF v_descuento > 0 AND char_length(trim(COALESCE(p_descuento_adicional_motivo, ''))) < 5 THEN
    RAISE EXCEPTION 'Debes indicar el motivo del descuento adicional (mínimo 5 caracteres).';
  END IF;

  v_monto_total := round((v_monto_base * (1 - v_factor)) - v_descuento, 2);
  IF v_monto_total < 0 THEN
    RAISE EXCEPTION 'El descuento adicional no puede superar el monto con beneficio.';
  END IF;

  v_pago := round(COALESCE(p_pago_realizado, 0), 2);
  IF v_pago < 0 OR v_pago > v_monto_total THEN
    RAISE EXCEPTION 'El pago inicial (S/ %) no puede ser negativo ni superar el monto total (S/ %).', v_pago, v_monto_total;
  END IF;

  IF p_metodo_pago IS NULL OR p_metodo_pago NOT IN ('Efectivo', 'Yape', 'Transferencia bancaria') THEN
    RAISE EXCEPTION 'Método de pago inválido.';
  END IF;

  v_codigo_yape := NULL;
  v_codigo_transferencia := NULL;

  IF v_pago > 0 THEN
    IF p_metodo_pago = 'Yape' THEN
      IF p_codigo_pago IS NULL OR trim(p_codigo_pago) !~ '^[0-9]{3}$' THEN
        RAISE EXCEPTION 'Para Yape debes ingresar el código de seguridad de 3 dígitos.';
      END IF;
      v_codigo_yape := trim(p_codigo_pago);
    ELSIF p_metodo_pago = 'Transferencia bancaria' THEN
      IF p_codigo_pago IS NULL OR trim(p_codigo_pago) !~ '^[0-9]{10}$' THEN
        RAISE EXCEPTION 'Para transferencia bancaria debes ingresar el código de 10 dígitos.';
      END IF;
      v_codigo_transferencia := trim(p_codigo_pago);
    ELSIF p_metodo_pago <> 'Efectivo' THEN
      RAISE EXCEPTION 'Método de pago inválido.';
    END IF;
  END IF;

  v_fecha_hoy := (now() AT TIME ZONE 'America/Lima')::date;
  v_periodo := date_trunc('month', COALESCE(p_periodo_mes, v_fecha_hoy))::date;

  IF p_modalidad_pago = 'Pago en dos cuotas' THEN
    IF p_cuota1_fecha IS NULL OR p_cuota2_fecha IS NULL THEN
      RAISE EXCEPTION 'Para dos cuotas debes indicar las fechas de ambas cuotas.';
    END IF;

    IF v_pago < 50 THEN
      RAISE EXCEPTION 'En el pago en dos cuotas, el pago inicial debe ser mayor o igual a S/ 50.';
    END IF;

    IF v_pago >= v_monto_total THEN
      RAISE EXCEPTION 'En el pago en dos cuotas, el pago inicial debe ser menor al monto total para que la cuota 2 sea mayor a 0.';
    END IF;

    -- El servidor calcula las cuotas: cuota 1 = pago inicial, cuota 2 = saldo.
    v_cuota1 := v_pago;
    v_cuota2 := round(v_monto_total - v_pago, 2);
    v_cuota1_fecha := p_cuota1_fecha;
    v_cuota2_fecha := p_cuota2_fecha;

    -- Si el cliente envio montos, deben coincidir con el calculo del servidor.
    IF p_cuota1_monto IS NOT NULL AND abs(round(p_cuota1_monto, 2) - v_cuota1) > 0.01 THEN
      RAISE EXCEPTION 'La cuota 1 debe ser igual al pago inicial (S/ %).', v_cuota1;
    END IF;

    IF p_cuota2_monto IS NOT NULL AND abs(round(p_cuota2_monto, 2) - v_cuota2) > 0.01 THEN
      RAISE EXCEPTION 'La cuota 2 debe ser igual al saldo restante (S/ %).', v_cuota2;
    END IF;
  ELSIF p_modalidad_pago = 'Pago en una sola cuota' THEN
    v_cuota1 := v_monto_total;
    v_cuota1_fecha := v_fecha_hoy;
    v_cuota2 := NULL;
    v_cuota2_fecha := NULL;
  ELSE
    RAISE EXCEPTION 'Modalidad de pago inválida.';
  END IF;

  v_apoderado := COALESCE(NULLIF(trim(p_apoderado_nombre), ''), v_alumno.nombre_apoderado, '');
  v_celular := COALESCE(NULLIF(trim(p_apoderado_celular), ''), v_alumno.celular_apoderado, '');

  IF char_length(trim(v_apoderado)) < 3 THEN
    RAISE EXCEPTION 'El nombre del apoderado es obligatorio (mínimo 3 caracteres).';
  END IF;

  IF v_celular !~ '^9[0-9]{8}$' THEN
    RAISE EXCEPTION 'El celular del apoderado debe tener 9 dígitos y empezar con 9.';
  END IF;

  -- Tomar el siguiente numero libre. Si la secuencia cae en un correlativo
  -- antiguo ya usado (por ejemplo 1303), se salta para no duplicar.
  LOOP
    v_corr := nextval('public.seq_numero_boleta');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.boletas WHERE numero_correlativo = v_corr
    );
  END LOOP;
  v_num_boleta := '001- N° ' || lpad(v_corr::text, 6, '0');
  v_deuda := round(v_monto_total - v_pago, 2);
  v_estado := CASE WHEN v_deuda <= 0 THEN 'Cancelado' ELSE 'Pendiente' END;

  INSERT INTO public.boletas (
    numero_serie, numero_correlativo, numero_boleta,
    fecha_emision, emitida_en, mes_correspondiente, periodo_mes,
    estudiante_nombre, apoderado_nombre, apoderado_celular,
    sede_id, ciclo_academico, nivel, turno,
    beneficio, monto_base, monto_total, pago_realizado, deuda_pendiente,
    descuento_adicional_monto, descuento_adicional_motivo,
    descuento_adicional_por, descuento_adicional_por_nombre,
    metodo_pago_inicial, codigo_yape_inicial, codigo_transferencia_inicial,
    modalidad_pago, cuota1_monto, cuota1_fecha, cuota2_monto, cuota2_fecha,
    estado_pago, registrado_por, registrado_por_nombre, registrado_por_rol,
    alumno_id, grado_id
  ) VALUES (
    '001', v_corr, v_num_boleta,
    v_fecha_hoy, now(), public.nombre_mes_es(v_periodo), v_periodo,
    trim(v_alumno.apellidos || ', ' || v_alumno.nombres), trim(v_apoderado), trim(v_celular),
    v_grado.sede_id, trim(v_grado.nombre), v_grado.nivel, v_turno,
    v_beneficio, v_monto_base, v_monto_total, v_pago, v_deuda,
    v_descuento, NULLIF(trim(COALESCE(p_descuento_adicional_motivo, '')), ''),
    CASE WHEN v_descuento > 0 THEN auth.uid() ELSE NULL END,
    CASE WHEN v_descuento > 0 THEN v_nombre_usuario ELSE NULL END,
    p_metodo_pago, v_codigo_yape, v_codigo_transferencia,
    p_modalidad_pago, v_cuota1, v_cuota1_fecha, v_cuota2, v_cuota2_fecha,
    v_estado, auth.uid(), v_nombre_usuario, v_rol,
    p_alumno_id, p_grado_id
  )
  RETURNING id INTO v_boleta_id;

  IF v_pago > 0 THEN
    IF v_rol = 'admin' THEN
      INSERT INTO public.boleta_pagos (
        boleta_id, numero_abono, fecha_pago, monto, metodo_pago,
        codigo_yape, codigo_transferencia, cobrado_por, cobrado_por_nombre,
        estado_entrega, monto_entregado, monto_en_solicitud
      ) VALUES (
        v_boleta_id, 1, v_fecha_hoy, v_pago, p_metodo_pago,
        v_codigo_yape, v_codigo_transferencia, auth.uid(), v_nombre_usuario,
        'entregado_confirmado', v_pago, 0
      );
    ELSE
      INSERT INTO public.boleta_pagos (
        boleta_id, numero_abono, fecha_pago, monto, metodo_pago,
        codigo_yape, codigo_transferencia, cobrado_por, cobrado_por_nombre,
        estado_entrega, monto_entregado, monto_en_solicitud
      ) VALUES (
        v_boleta_id, 1, v_fecha_hoy, v_pago, p_metodo_pago,
        v_codigo_yape, v_codigo_transferencia, auth.uid(), v_nombre_usuario,
        'pendiente_entrega', 0, 0
      );
    END IF;
  END IF;

  PERFORM public.auditar(
    'boleta', v_boleta_id, 'emitir',
    jsonb_build_object(
      'numero_boleta', v_num_boleta,
      'grado_id', p_grado_id,
      'alumno_id', p_alumno_id,
      'monto_base', v_monto_base,
      'beneficio', v_beneficio,
      'descuento_adicional', v_descuento,
      'descuento_adicional_motivo', NULLIF(trim(COALESCE(p_descuento_adicional_motivo, '')), ''),
      'monto_total', v_monto_total,
      'pago_inicial', v_pago,
      'deuda_pendiente', v_deuda,
      'modalidad_pago', p_modalidad_pago,
      'cuota1', v_cuota1,
      'cuota2', v_cuota2
    )
  );

  RETURN jsonb_build_object(
    'id', v_boleta_id,
    'numero_boleta', v_num_boleta,
    'estado_pago', v_estado,
    'monto_total', v_monto_total,
    'pago_realizado', v_pago,
    'deuda_pendiente', v_deuda
  );
END;
$$;

-- ============================================================================
-- 6. ENTREGAS DE DINERO CON MONTOS FIJOS Y VALIDACION DE ANULADAS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.solicitar_entrega_dinero(
  p_items JSONB,
  p_observacion TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_perfil RECORD;
  v_item RECORD;
  v_pago RECORD;
  v_pago_id UUID;
  v_monto NUMERIC(10,2);
  v_disponible NUMERIC(10,2);
  v_total NUMERIC(10,2) := 0;
  v_boletas UUID[] := '{}';
  v_pago_ids UUID[] := '{}';
  v_entrega_id UUID;
  v_count INT := 0;
BEGIN
  SELECT id, rol, sede_id, trim(nombres || ' ' || apellidos) AS nombre_completo
  INTO v_perfil
  FROM public.perfiles
  WHERE id = auth.uid() AND activo = true;

  IF v_perfil.id IS NULL OR v_perfil.rol NOT IN ('secretaria', 'coordinador') THEN
    RAISE EXCEPTION 'Solo secretarias y coordinadores pueden solicitar entrega de dinero.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Debes seleccionar al menos un pago pendiente de entrega.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_pago_id := (v_item.value->>'pago_id')::uuid;
    v_monto := round(COALESCE((v_item.value->>'monto')::numeric, 0), 2);

    IF v_pago_id = ANY(v_pago_ids) THEN
      RAISE EXCEPTION 'Un mismo pago no puede repetirse en la solicitud.';
    END IF;
    v_pago_ids := array_append(v_pago_ids, v_pago_id);

    SELECT bp.*, b.numero_boleta, b.estudiante_nombre, b.anulada, b.eliminada
    INTO v_pago
    FROM public.boleta_pagos bp
    JOIN public.boletas b ON b.id = bp.boleta_id
    WHERE bp.id = v_pago_id
    FOR UPDATE OF bp;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'El pago seleccionado no existe.';
    END IF;

    IF v_pago.eliminada THEN
      RAISE EXCEPTION 'La boleta del pago seleccionado fue eliminada.';
    END IF;

    IF v_pago.anulada THEN
      RAISE EXCEPTION 'No se puede solicitar entrega de una boleta anulada.';
    END IF;

    IF v_pago.cobrado_por IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Solo puedes entregar dinero que tú mismo cobraste.';
    END IF;

    v_disponible := round(v_pago.monto - v_pago.monto_entregado - v_pago.monto_en_solicitud, 2);
    IF v_monto <= 0 THEN
      RAISE EXCEPTION 'El monto a entregar debe ser mayor a 0.';
    END IF;

    IF abs(v_monto - v_disponible) > 0.01 THEN
      RAISE EXCEPTION 'El monto por boleta no es editable: debe ser exactamente S/ % (pendiente de ese pago).', v_disponible;
    END IF;

    v_total := round(v_total + v_monto, 2);

    IF NOT (v_pago.boleta_id = ANY(v_boletas)) THEN
      v_boletas := array_append(v_boletas, v_pago.boleta_id);
    END IF;
  END LOOP;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'El monto total a entregar debe ser mayor a 0.';
  END IF;

  INSERT INTO public.entregas_dinero (
    usuario_id, usuario_nombre, sede_id, monto_total, cantidad_boletas,
    observacion_usuario, estado
  ) VALUES (
    auth.uid(), v_perfil.nombre_completo, v_perfil.sede_id, v_total,
    COALESCE(cardinality(v_boletas), 0),
    NULLIF(trim(COALESCE(p_observacion, '')), ''),
    'pendiente'
  )
  RETURNING id INTO v_entrega_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_pago_id := (v_item.value->>'pago_id')::uuid;
    v_monto := round(COALESCE((v_item.value->>'monto')::numeric, 0), 2);

    SELECT bp.*, b.numero_boleta, b.estudiante_nombre
    INTO v_pago
    FROM public.boleta_pagos bp
    JOIN public.boletas b ON b.id = bp.boleta_id
    WHERE bp.id = v_pago_id
    FOR UPDATE OF bp;

    INSERT INTO public.entrega_dinero_detalles (
      entrega_id, boleta_id, pago_id, numero_boleta, estudiante_nombre, monto_entregado, monto_confirmado
    ) VALUES (
      v_entrega_id, v_pago.boleta_id, v_pago.id, v_pago.numero_boleta, v_pago.estudiante_nombre, v_monto, 0
    );

    UPDATE public.boleta_pagos
    SET monto_en_solicitud = round(monto_en_solicitud + v_monto, 2),
        entrega_id = v_entrega_id,
        estado_entrega = 'en_solicitud'
    WHERE id = v_pago_id;

    v_count := v_count + 1;
  END LOOP;

  UPDATE public.entregas_dinero
  SET cantidad_boletas = COALESCE(cardinality(v_boletas), 0)
  WHERE id = v_entrega_id;

  PERFORM public.auditar(
    'entrega', v_entrega_id, 'solicitar',
    jsonb_build_object('monto', v_total, 'pagos', v_count, 'boletas', cardinality(v_boletas))
  );

  RETURN v_entrega_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.responder_entrega_dinero(
  p_entrega_id UUID,
  p_accion TEXT,
  p_motivo_rechazo TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_nombre TEXT;
  v_entrega RECORD;
  v_det RECORD;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede confirmar o rechazar entregas de dinero.';
  END IF;

  SELECT trim(nombres || ' ' || apellidos) INTO v_admin_nombre
  FROM public.perfiles WHERE id = auth.uid();

  SELECT * INTO v_entrega FROM public.entregas_dinero WHERE id = p_entrega_id FOR UPDATE;
  IF NOT FOUND OR v_entrega.estado <> 'pendiente' THEN
    RAISE EXCEPTION 'La solicitud de entrega no existe o ya fue procesada.';
  END IF;

  IF p_accion = 'aceptar' THEN
    IF EXISTS (
      SELECT 1
      FROM public.entrega_dinero_detalles d
      JOIN public.boletas b ON b.id = d.boleta_id
      WHERE d.entrega_id = p_entrega_id
        AND COALESCE(b.anulada, false) = true
    ) THEN
      RAISE EXCEPTION 'La solicitud incluye boletas anuladas. Recházala y vuelve a solicitar la entrega.';
    END IF;

    FOR v_det IN SELECT * FROM public.entrega_dinero_detalles WHERE entrega_id = p_entrega_id LOOP
      UPDATE public.boleta_pagos
      SET monto_entregado = round(monto_entregado + v_det.monto_entregado, 2),
          monto_en_solicitud = GREATEST(0, round(monto_en_solicitud - v_det.monto_entregado, 2)),
          entrega_id = NULL,
          estado_entrega = CASE
            WHEN round(monto_entregado + v_det.monto_entregado, 2) >= monto THEN 'entregado_confirmado'
            ELSE 'pendiente_entrega'
          END
      WHERE id = v_det.pago_id;

      UPDATE public.entrega_dinero_detalles
      SET monto_confirmado = monto_entregado
      WHERE id = v_det.id;
    END LOOP;

    UPDATE public.entregas_dinero
    SET estado = 'aceptada',
        revisado_por = auth.uid(),
        revisado_por_nombre = v_admin_nombre,
        fecha_revision = now()
    WHERE id = p_entrega_id;
  ELSIF p_accion = 'rechazar' THEN
    IF p_motivo_rechazo IS NULL OR char_length(trim(p_motivo_rechazo)) < 3 THEN
      RAISE EXCEPTION 'Debes indicar el motivo del rechazo.';
    END IF;

    FOR v_det IN SELECT * FROM public.entrega_dinero_detalles WHERE entrega_id = p_entrega_id LOOP
      UPDATE public.boleta_pagos
      SET monto_en_solicitud = GREATEST(0, round(monto_en_solicitud - v_det.monto_entregado, 2)),
          entrega_id = NULL,
          estado_entrega = CASE WHEN monto_entregado > 0 THEN 'pendiente_entrega' ELSE 'rechazada' END
      WHERE id = v_det.pago_id;

      UPDATE public.entrega_dinero_detalles
      SET monto_confirmado = 0
      WHERE id = v_det.id;
    END LOOP;

    UPDATE public.entregas_dinero
    SET estado = 'rechazada',
        revisado_por = auth.uid(),
        revisado_por_nombre = v_admin_nombre,
        fecha_revision = now(),
        motivo_rechazo = trim(p_motivo_rechazo)
    WHERE id = p_entrega_id;
  ELSE
    RAISE EXCEPTION 'Acción inválida.';
  END IF;

  PERFORM public.auditar(
    'entrega', p_entrega_id, p_accion,
    jsonb_build_object('motivo_rechazo', NULLIF(trim(COALESCE(p_motivo_rechazo, '')), ''))
  );
END;
$$;

-- ============================================================================
-- 7. PERMISOS
-- ============================================================================
REVOKE ALL ON FUNCTION public.resumen_financiero(DATE, DATE, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.registrar_pago(UUID, NUMERIC, TEXT, TEXT, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancelar_deuda_boleta(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.emitir_boleta(UUID, UUID, TEXT, DATE, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, DATE, NUMERIC, DATE, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.solicitar_entrega_dinero(JSONB, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.responder_entrega_dinero(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.anular_boleta(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.responder_eliminacion_boleta(UUID, TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.resumen_financiero(DATE, DATE, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_pago(UUID, NUMERIC, TEXT, TEXT, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancelar_deuda_boleta(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.emitir_boleta(UUID, UUID, TEXT, DATE, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, DATE, NUMERIC, DATE, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.solicitar_entrega_dinero(JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.responder_entrega_dinero(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.anular_boleta(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.responder_eliminacion_boleta(UUID, TEXT, TEXT) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.resumen_financiero(DATE, DATE, TEXT, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.registrar_pago(UUID, NUMERIC, TEXT, TEXT, DATE) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.cancelar_deuda_boleta(UUID, TEXT, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.emitir_boleta(UUID, UUID, TEXT, DATE, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, DATE, NUMERIC, DATE, TEXT, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.solicitar_entrega_dinero(JSONB, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.responder_entrega_dinero(UUID, TEXT, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.anular_boleta(UUID, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.responder_eliminacion_boleta(UUID, TEXT, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.registrar_devolucion_boleta(UUID, NUMERIC, TEXT, TEXT) FROM anon';
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- FIN V8
-- La numeracion de boletas NO se toca.
-- Las boletas anuladas quedan para auditoria y en el modulo de devoluciones,
-- pero no suman en recaudado, deuda ni dinero pendiente de entregar.
-- ============================================================================
