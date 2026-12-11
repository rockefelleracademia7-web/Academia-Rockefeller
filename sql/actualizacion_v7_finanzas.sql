-- ============================================================================
-- ACADEMIA ROCKEFELLER - ACTUALIZACION V7: CIERRE FINANCIERO Y RENDIMIENTO
-- ============================================================================
-- Este script NO elimina boletas, pagos ni entregas.
-- NO reinicia la numeracion: la secuencia global continua.
-- Solo agrega indices, una tabla de cierres y funciones de resumen/reporte.
--
-- Es idempotente: puede ejecutarse varias veces sin duplicar datos.
-- Ejecutar despues de sql/actualizacion_v6_pagos.sql.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. VERIFICACION MINIMA DE TABLAS
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.boletas') IS NULL
     OR to_regclass('public.boleta_pagos') IS NULL
     OR to_regclass('public.entregas_dinero') IS NULL
     OR to_regclass('public.entrega_dinero_detalles') IS NULL
     OR to_regclass('public.solicitudes_eliminacion_boleta') IS NULL
     OR to_regclass('public.vw_boletas_estado') IS NULL THEN
    RAISE EXCEPTION 'Faltan tablas o vistas del modulo de pagos. Ejecuta primero sql/actualizacion_v6_pagos.sql.';
  END IF;

  IF to_regprocedure('public.mi_rol()') IS NULL THEN
    RAISE EXCEPTION 'Falta la funcion public.mi_rol(). Ejecuta primero sql/actualizacion_v6_pagos.sql.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'boletas' AND column_name = 'periodo_mes'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'boletas' AND column_name = 'anulada'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'boleta_pagos' AND column_name = 'monto_entregado'
  ) THEN
    RAISE EXCEPTION 'La base no tiene las columnas de la V6. Ejecuta primero sql/actualizacion_v6_pagos.sql y luego esta V7.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. INDICES PARA HISTORIAL, PANEL FINANCIERO Y PENDIENTES
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS ix_boletas_fecha_correlativo
  ON public.boletas (fecha_emision DESC, numero_correlativo DESC);

-- Indice parcial para las consultas que excluyen boletas eliminadas.
CREATE INDEX IF NOT EXISTS ix_boletas_vigentes_fecha
  ON public.boletas (fecha_emision DESC, numero_correlativo DESC)
  WHERE COALESCE(eliminada, false) = false;

CREATE INDEX IF NOT EXISTS ix_boletas_sede
  ON public.boletas (sede_id);

CREATE INDEX IF NOT EXISTS ix_boletas_ciclo
  ON public.boletas (ciclo_academico);

CREATE INDEX IF NOT EXISTS ix_boletas_registrado_por
  ON public.boletas (registrado_por);

CREATE INDEX IF NOT EXISTS ix_boletas_estado_pago
  ON public.boletas (estado_pago);

CREATE INDEX IF NOT EXISTS ix_boletas_periodo_mes
  ON public.boletas (periodo_mes);

CREATE INDEX IF NOT EXISTS ix_boleta_pagos_boleta
  ON public.boleta_pagos (boleta_id);

CREATE INDEX IF NOT EXISTS ix_boleta_pagos_estado_entrega
  ON public.boleta_pagos (estado_entrega);

CREATE INDEX IF NOT EXISTS ix_boleta_pagos_created_at
  ON public.boleta_pagos (created_at DESC);

CREATE INDEX IF NOT EXISTS ix_boleta_pagos_cobrado_por
  ON public.boleta_pagos (cobrado_por);

CREATE INDEX IF NOT EXISTS ix_boleta_pagos_fecha_pago
  ON public.boleta_pagos (fecha_pago DESC);

-- Orden estable usado por el Excel de cierre.
CREATE INDEX IF NOT EXISTS ix_boleta_pagos_fecha_abono
  ON public.boleta_pagos (fecha_pago, numero_abono, id);

CREATE INDEX IF NOT EXISTS ix_entregas_dinero_estado
  ON public.entregas_dinero (estado);

CREATE INDEX IF NOT EXISTS ix_entregas_dinero_usuario
  ON public.entregas_dinero (usuario_id);

CREATE INDEX IF NOT EXISTS ix_entregas_dinero_created_at
  ON public.entregas_dinero (created_at DESC);

CREATE INDEX IF NOT EXISTS ix_entrega_detalles_entrega
  ON public.entrega_dinero_detalles (entrega_id);

CREATE INDEX IF NOT EXISTS ix_entrega_detalles_pago
  ON public.entrega_dinero_detalles (pago_id);

CREATE INDEX IF NOT EXISTS ix_solicitudes_estado
  ON public.solicitudes_eliminacion_boleta (estado);

CREATE INDEX IF NOT EXISTS ix_solicitudes_boleta
  ON public.solicitudes_eliminacion_boleta (boleta_id);

CREATE INDEX IF NOT EXISTS ix_solicitudes_created_at
  ON public.solicitudes_eliminacion_boleta (created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. TABLA DE CIERRES FINANCIEROS (SNAPSHOT, SIN BORRAR DATOS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cierres_financieros (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  etiqueta TEXT NOT NULL,
  periodo_desde DATE,
  periodo_hasta DATE,
  monto_emitido NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_recaudado NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_entregado NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_en_solicitud NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_pendiente_entrega NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_deuda NUMERIC(12,2) NOT NULL DEFAULT 0,
  cantidad_boletas INTEGER NOT NULL DEFAULT 0,
  cantidad_boletas_activas INTEGER NOT NULL DEFAULT 0,
  cantidad_boletas_canceladas INTEGER NOT NULL DEFAULT 0,
  cantidad_boletas_pendientes INTEGER NOT NULL DEFAULT 0,
  cantidad_boletas_anuladas INTEGER NOT NULL DEFAULT 0,
  cantidad_pagos INTEGER NOT NULL DEFAULT 0,
  creado_por UUID REFERENCES public.perfiles(id) ON DELETE SET NULL,
  creado_por_nombre TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Blindaje por si la tabla ya existia incompleta.
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS etiqueta TEXT;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS periodo_desde DATE;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS periodo_hasta DATE;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS monto_emitido NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS total_recaudado NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS total_entregado NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS total_en_solicitud NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS total_pendiente_entrega NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS total_deuda NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS cantidad_boletas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS cantidad_boletas_activas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS cantidad_boletas_canceladas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS cantidad_boletas_pendientes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS cantidad_boletas_anuladas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS cantidad_pagos INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS creado_por UUID;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS creado_por_nombre TEXT;
ALTER TABLE public.cierres_financieros ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS ix_cierres_financieros_created_at
  ON public.cierres_financieros (created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. RLS DE CIERRES: SOLO ADMIN
-- ----------------------------------------------------------------------------
ALTER TABLE public.cierres_financieros ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin ve cierres financieros" ON public.cierres_financieros;
CREATE POLICY "Admin ve cierres financieros" ON public.cierres_financieros
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

DROP POLICY IF EXISTS "Admin elimina cierres financieros" ON public.cierres_financieros;
DROP POLICY IF EXISTS "Admin actualiza cierres financieros" ON public.cierres_financieros;

-- Los cierres se crean unicamente mediante la funcion SECURITY DEFINER.
REVOKE ALL ON public.cierres_financieros FROM PUBLIC;

DO $$
BEGIN
  -- En Supabase los privilegios por defecto pueden alcanzar a anon/authenticated.
  -- Se retiran explicitamente para que solo la funcion pueda insertar.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.cierres_financieros FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.cierres_financieros FROM authenticated';
  END IF;
END $$;

GRANT SELECT ON public.cierres_financieros TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. RESUMEN FINANCIERO CALCULADO EN EL SERVIDOR
-- ----------------------------------------------------------------------------
-- Regla de fechas:
--   * Boletas: se filtran por fecha_emision.
--   * Pagos: se filtran por fecha_pago (flujo de caja del periodo).
-- Con p_desde y p_hasta en NULL se resume toda la historia.
-- p_sede_id y p_ciclo son opcionales y filtran ambas partes.
DROP FUNCTION IF EXISTS public.resumen_financiero(DATE, DATE);
DROP FUNCTION IF EXISTS public.resumen_financiero(DATE, DATE, TEXT, TEXT);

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
    'cantidad_boletas', (SELECT count(*) FROM b),
    'cantidad_pagos', (SELECT count(*) FROM p)
  )
  INTO v_resumen;

  RETURN v_resumen;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. REGISTRAR UN CIERRE (SNAPSHOT) SIN BORRAR NADA
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.registrar_cierre_financiero(
  p_desde DATE DEFAULT NULL,
  p_hasta DATE DEFAULT NULL,
  p_etiqueta TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_resumen JSONB;
  v_id UUID;
  v_nombre TEXT;
  v_etiqueta TEXT;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede registrar un cierre financiero.';
  END IF;

  IF p_desde IS NOT NULL AND p_hasta IS NOT NULL AND p_desde > p_hasta THEN
    RAISE EXCEPTION 'La fecha inicial no puede ser mayor que la fecha final.';
  END IF;

  SELECT trim(nombres || ' ' || apellidos)
  INTO v_nombre
  FROM public.perfiles
  WHERE id = auth.uid();

  v_resumen := public.resumen_financiero(p_desde, p_hasta);

  v_etiqueta := COALESCE(
    NULLIF(trim(p_etiqueta), ''),
    'Cierre ' || COALESCE(to_char(p_desde, 'DD/MM/YYYY'), 'inicio')
      || ' al ' || COALESCE(
        to_char(p_hasta, 'DD/MM/YYYY'),
        to_char((now() AT TIME ZONE 'America/Lima')::date, 'DD/MM/YYYY')
      )
  );

  INSERT INTO public.cierres_financieros (
    etiqueta, periodo_desde, periodo_hasta,
    monto_emitido, total_recaudado, total_entregado,
    total_en_solicitud, total_pendiente_entrega, total_deuda,
    cantidad_boletas, cantidad_boletas_activas, cantidad_boletas_canceladas,
    cantidad_boletas_pendientes, cantidad_boletas_anuladas, cantidad_pagos,
    creado_por, creado_por_nombre
  ) VALUES (
    v_etiqueta, p_desde, p_hasta,
    (v_resumen ->> 'monto_emitido')::NUMERIC,
    (v_resumen ->> 'total_recaudado')::NUMERIC,
    (v_resumen ->> 'total_entregado')::NUMERIC,
    (v_resumen ->> 'total_en_solicitud')::NUMERIC,
    (v_resumen ->> 'total_pendiente_entrega')::NUMERIC,
    (v_resumen ->> 'total_deuda')::NUMERIC,
    (v_resumen ->> 'cantidad_boletas')::INTEGER,
    (v_resumen ->> 'boletas_activas')::INTEGER,
    (v_resumen ->> 'boletas_canceladas')::INTEGER,
    (v_resumen ->> 'boletas_pendientes')::INTEGER,
    (v_resumen ->> 'boletas_anuladas')::INTEGER,
    (v_resumen ->> 'cantidad_pagos')::INTEGER,
    auth.uid(), v_nombre
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. LISTAR CIERRES
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.listar_cierres_financieros()
RETURNS SETOF public.cierres_financieros
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede ver los cierres financieros.';
  END IF;

  RETURN QUERY
    SELECT *
    FROM public.cierres_financieros
    ORDER BY created_at DESC
    LIMIT 100;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. PERMISOS
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.resumen_financiero(DATE, DATE, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.registrar_cierre_financiero(DATE, DATE, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.listar_cierres_financieros() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.resumen_financiero(DATE, DATE, TEXT, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.registrar_cierre_financiero(DATE, DATE, TEXT) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.listar_cierres_financieros() FROM anon';
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.resumen_financiero(DATE, DATE, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_cierre_financiero(DATE, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.listar_cierres_financieros() TO authenticated;

COMMIT;

-- ============================================================================
-- FIN V7
-- La numeracion de boletas NO se toca.
-- Los cierres son snapshots: no eliminan boletas, pagos ni entregas.
-- ============================================================================
