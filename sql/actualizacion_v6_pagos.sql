-- ============================================================================
-- ACADEMIA ROCKEFELLER - MODULO DE BOLETAS, COBRANZAS Y CONTROL FINANCIERO
-- ACTUALIZACION V6 (VIGENTE)
-- ----------------------------------------------------------------------------
-- Ejecutar DESPUES de sql/actualizacion_v5.sql y del script base de pagos V5.
-- Es idempotente: se puede ejecutar varias veces.
--
-- IMPORTANTE:
--   * No borra boletas ni pagos.
--   * La numeracion empieza en 1 (001- N° 000001), sin reinicio anual.
--   * La anulacion reemplaza a la eliminacion fisica/logica de boletas.
--   * El dinero cobrado por el admin queda "entregado_confirmado".
--   * Yape exige codigo de 3 digitos; transferencia, codigo de 10 digitos.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. BLINDAJE: GARANTIZAR TABLAS Y COLUMNAS DEL MODULO DE PAGOS V5
-- ----------------------------------------------------------------------------
-- Si falta una tabla del V5, se detiene con un mensaje claro en lugar de
-- fallar a mitad de la migracion. Si falta una columna, se crea vacia para
-- que la V6 pueda continuar; el Administrador podra completar los datos.
DO $$
DECLARE
  v_tabla TEXT;
  v_faltan_tablas TEXT[] := '{}';
  v_faltan_ids TEXT[] := '{}';
BEGIN
  FOR v_tabla IN
    SELECT unnest(ARRAY[
      'boletas',
      'boleta_pagos',
      'entregas_dinero',
      'entrega_dinero_detalles',
      'solicitudes_eliminacion_boleta'
    ])
  LOOP
    IF to_regclass('public.' || v_tabla) IS NULL THEN
      v_faltan_tablas := array_append(v_faltan_tablas, v_tabla);
    ELSIF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = v_tabla AND column_name = 'id'
    ) THEN
      v_faltan_ids := array_append(v_faltan_ids, v_tabla);
    END IF;
  END LOOP;

  IF cardinality(v_faltan_tablas) > 0 THEN
    RAISE EXCEPTION 'Faltan tablas del modulo de pagos V5: %. Ejecuta primero tu script de pagos V5.', array_to_string(v_faltan_tablas, ', ');
  END IF;
  IF cardinality(v_faltan_ids) > 0 THEN
    RAISE EXCEPTION 'Las siguientes tablas del modulo de pagos no tienen columna id: %.', array_to_string(v_faltan_ids, ', ');
  END IF;
END $$;

-- ALUMNOS: el nombre del apoderado se usa al emitir; si falta en el V5, se crea.
ALTER TABLE public.alumnos ADD COLUMN IF NOT EXISTS nombre_apoderado TEXT;

-- BOLETAS: columnas base que la V6 lee/escribe y que debe traer el V5.
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS numero_serie TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS numero_correlativo BIGINT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS numero_boleta TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS fecha_emision DATE;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS mes_correspondiente TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS estudiante_nombre TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS apoderado_nombre TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS apoderado_celular TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS sede_id TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS ciclo_academico TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS turno TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS beneficio TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS monto_base NUMERIC(10,2);
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS monto_total NUMERIC(10,2);
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS pago_realizado NUMERIC(10,2);
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS deuda_pendiente NUMERIC(10,2);
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS metodo_pago_inicial TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS codigo_yape_inicial TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS modalidad_pago TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS cuota1_monto NUMERIC(10,2);
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS cuota1_fecha DATE;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS cuota2_monto NUMERIC(10,2);
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS cuota2_fecha DATE;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS estado_pago TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS registrado_por UUID;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS registrado_por_nombre TEXT;

-- BOLETA_PAGOS: columnas base del abono.
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS boleta_id UUID;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS numero_abono INTEGER;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS fecha_pago DATE;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS monto NUMERIC(10,2);
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS metodo_pago TEXT;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS codigo_yape TEXT;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS cobrado_por UUID;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS cobrado_por_nombre TEXT;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS estado_entrega TEXT;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS entrega_id UUID;

-- ENTREGAS_DINERO: cabecera de la solicitud de entrega.
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS usuario_id UUID;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS usuario_nombre TEXT;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS sede_id TEXT;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS monto_total NUMERIC(10,2);
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS cantidad_boletas INTEGER;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS estado TEXT;

-- ENTREGA_DINERO_DETALLES: detalle por pago/boleta.
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS entrega_id UUID;
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS boleta_id UUID;
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS pago_id UUID;
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS numero_boleta TEXT;
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS estudiante_nombre TEXT;
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS monto_entregado NUMERIC(10,2);

-- SOLICITUDES_ELIMINACION_BOLETA: snapshot para la revision del admin.
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS boleta_id UUID;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS numero_boleta TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS estudiante_nombre TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS apoderado_nombre TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS monto_total NUMERIC(10,2);
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS estado_pago TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS solicitado_por UUID;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS solicitado_por_nombre TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS motivo TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS estado TEXT;

-- TARIFAS_MATRICULA: solo se usa para migrar precios referenciales. Es opcional.
DO $$
BEGIN
  IF to_regclass('public.tarifas_matricula') IS NOT NULL THEN
    ALTER TABLE public.tarifas_matricula ADD COLUMN IF NOT EXISTS sede_id TEXT;
    ALTER TABLE public.tarifas_matricula ADD COLUMN IF NOT EXISTS turno TEXT;
    ALTER TABLE public.tarifas_matricula ADD COLUMN IF NOT EXISTS ciclo TEXT;
    ALTER TABLE public.tarifas_matricula ADD COLUMN IF NOT EXISTS monto_base NUMERIC(10,2);
    ALTER TABLE public.tarifas_matricula ADD COLUMN IF NOT EXISTS activo BOOLEAN DEFAULT true;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. FUNCIONES AUXILIARES
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mi_rol()
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT rol FROM public.perfiles WHERE id = auth.uid() AND activo = true;
$$;

CREATE OR REPLACE FUNCTION public.nombre_mes_es(p_fecha DATE)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE EXTRACT(MONTH FROM p_fecha)::int
    WHEN 1 THEN 'Enero'
    WHEN 2 THEN 'Febrero'
    WHEN 3 THEN 'Marzo'
    WHEN 4 THEN 'Abril'
    WHEN 5 THEN 'Mayo'
    WHEN 6 THEN 'Junio'
    WHEN 7 THEN 'Julio'
    WHEN 8 THEN 'Agosto'
    WHEN 9 THEN 'Setiembre'
    WHEN 10 THEN 'Octubre'
    WHEN 11 THEN 'Noviembre'
    WHEN 12 THEN 'Diciembre'
  END || ' ' || EXTRACT(YEAR FROM p_fecha)::int;
$$;

CREATE TABLE IF NOT EXISTS public.auditoria_financiera (
  id BIGSERIAL PRIMARY KEY,
  entidad TEXT NOT NULL,
  entidad_id UUID,
  accion TEXT NOT NULL,
  detalle JSONB NOT NULL DEFAULT '{}'::jsonb,
  usuario_id UUID REFERENCES public.perfiles(id) ON DELETE SET NULL,
  usuario_nombre TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.auditar(
  p_entidad TEXT,
  p_entidad_id UUID,
  p_accion TEXT,
  p_detalle JSONB DEFAULT '{}'::jsonb
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_nombre TEXT;
BEGIN
  SELECT trim(nombres || ' ' || apellidos) INTO v_nombre
  FROM public.perfiles WHERE id = auth.uid();

  INSERT INTO public.auditoria_financiera (
    entidad, entidad_id, accion, detalle, usuario_id, usuario_nombre
  ) VALUES (
    p_entidad, p_entidad_id, p_accion, COALESCE(p_detalle, '{}'::jsonb), auth.uid(), v_nombre
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. TARIFAS POR GRADO (INCLUYE PRECIO PARA "AMBOS TURNOS")
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tarifas_grado (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grado_id UUID NOT NULL UNIQUE REFERENCES public.grados(id) ON DELETE CASCADE,
  monto_base NUMERIC(10,2) NOT NULL CHECK (monto_base >= 0),
  monto_ambos NUMERIC(10,2) CHECK (monto_ambos IS NULL OR monto_ambos >= 0),
  activo BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID REFERENCES public.perfiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Si la tabla ya existia de una version anterior, completar columnas faltantes.
ALTER TABLE public.tarifas_grado ADD COLUMN IF NOT EXISTS monto_ambos NUMERIC(10,2);
ALTER TABLE public.tarifas_grado ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.tarifas_grado ADD COLUMN IF NOT EXISTS updated_by UUID;
ALTER TABLE public.tarifas_grado ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Migracion referencial desde la tabla antigua, cuando los nombres coinciden.
-- Se protege con EXCEPTION para que una tabla antigua con otro formato no aborte
-- toda la actualización: el Administrador siempre puede fijar las tarifas en la app.
DO $$
BEGIN
  INSERT INTO public.tarifas_grado (grado_id, monto_base, activo)
  SELECT g.id, t.monto_base, t.activo
  FROM public.tarifas_matricula t
  JOIN public.grados g
    ON g.sede_id = t.sede_id
   AND (
        (upper(trim(t.turno)) = 'MAÑANA' AND g.turno = 'MAÑANA')
     OR (upper(trim(t.turno)) = 'TARDE' AND g.turno = 'TARDE')
     OR (upper(trim(t.turno)) LIKE 'AMBOS%' AND g.turno = 'MAÑANA')
   )
   AND (g.nombre = t.ciclo OR g.nivel = t.ciclo)
  WHERE t.activo = true
  ON CONFLICT (grado_id) DO NOTHING;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'No se migraron tarifas antiguas automáticamente: %', SQLERRM;
END $$;

-- ----------------------------------------------------------------------------
-- 3. SECUENCIA: EMPIEZA EN 1 (NUNCA EN 1303) O CONTINUA DESPUES DEL ULTIMO
-- ----------------------------------------------------------------------------
-- Asegurar las columnas de numeracion antes de inicializar la secuencia.
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS numero_serie TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS numero_correlativo BIGINT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS numero_boleta TEXT;

CREATE SEQUENCE IF NOT EXISTS public.seq_numero_boleta
  START WITH 1
  INCREMENT BY 1
  MINVALUE 1;

-- Si la secuencia ya existia con MINVALUE 1303 (o superior), setval(..., 1)
-- fallaria con "value 1 is out of bounds". Se amplia el rango antes de reiniciar.
ALTER SEQUENCE public.seq_numero_boleta MINVALUE 1;
ALTER SEQUENCE public.seq_numero_boleta INCREMENT BY 1;

DO $$
DECLARE
  v_max BIGINT;
  v_max_bajo BIGINT;
BEGIN
  SELECT COALESCE(MAX(numero_correlativo), 0) INTO v_max FROM public.boletas;
  SELECT MAX(numero_correlativo) INTO v_max_bajo
  FROM public.boletas
  WHERE numero_correlativo < 1000;

  IF v_max = 0 THEN
    -- Base limpia: la primera boleta real sera 001- N° 000001.
    PERFORM setval('public.seq_numero_boleta', 1, false);
    RAISE NOTICE 'Numeracion de boletas reiniciada en 001- N° 000001.';
  ELSIF v_max_bajo IS NULL THEN
    -- Solo hay correlativos antiguos/de prueba (por ejemplo 1303).
    -- La numeracion real arranca en 1 y el emisor salta los numeros ya usados.
    PERFORM setval('public.seq_numero_boleta', 1, false);
    RAISE NOTICE 'Numeracion de boletas reiniciada en 001- N° 000001; se omitiran los correlativos antiguos ya usados.';
  ELSE
    -- Continua despues del ultimo correlativo normal para no duplicar.
    PERFORM setval('public.seq_numero_boleta', v_max_bajo + 1, false);
    RAISE NOTICE 'Numeracion de boletas continua en %.', v_max_bajo + 1;
  END IF;
END $$;

-- Si la base aun tiene boletas de prueba y quieres que la primera boleta real
-- sea 001- N° 000001, primero anula/elimina esas boletas y luego ejecuta:
--   SELECT setval('public.seq_numero_boleta', 1, false);

-- ----------------------------------------------------------------------------
-- 4. BOLETAS: NUEVAS COLUMNAS Y NORMALIZACION
-- ----------------------------------------------------------------------------
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS alumno_id UUID REFERENCES public.alumnos(id) ON DELETE SET NULL;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS grado_id UUID REFERENCES public.grados(id) ON DELETE SET NULL;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS nivel TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS periodo_mes DATE;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS emitida_en TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS registrado_por_rol TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS codigo_transferencia_inicial TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS descuento_adicional_monto NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS descuento_adicional_motivo TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS descuento_adicional_por UUID REFERENCES public.perfiles(id) ON DELETE SET NULL;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS descuento_adicional_por_nombre TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS anulada BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS anulada_en TIMESTAMPTZ;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS anulada_por UUID REFERENCES public.perfiles(id) ON DELETE SET NULL;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS anulada_por_nombre TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS motivo_anulacion TEXT;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS eliminada BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS eliminada_en TIMESTAMPTZ;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS eliminada_por UUID;
ALTER TABLE public.boletas ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.boletas ALTER COLUMN emitida_en SET DEFAULT now();

-- IMPORTANTE: quitar TODOS los CHECK antiguos de boletas antes de cualquier
-- UPDATE. En PostgreSQL un CHECK (aunque sea NOT VALID) se evalua en cada
-- UPDATE de la fila, aunque la columna no se toque. Si una boleta historica ya
-- no cumple un CHECK viejo (por ejemplo boletas_turno_check con 'MAÑANA'),
-- el primer UPDATE de la migracion fallaria. Los CHECK definitivos de la V6 se
-- vuelven a crear mas abajo.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.boletas'::regclass
      AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE public.boletas DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

-- Normalizar banderas y montos que pudieran haber quedado NULL en el V5.
UPDATE public.boletas SET descuento_adicional_monto = 0 WHERE descuento_adicional_monto IS NULL;
UPDATE public.boletas SET anulada = false WHERE anulada IS NULL;
UPDATE public.boletas SET eliminada = false WHERE eliminada IS NULL;

UPDATE public.boletas
SET emitida_en = COALESCE(emitida_en, now())
WHERE emitida_en IS NULL;

UPDATE public.boletas
SET periodo_mes = date_trunc('month', COALESCE(fecha_emision, now()))::date
WHERE periodo_mes IS NULL;

UPDATE public.boletas
SET mes_correspondiente = public.nombre_mes_es(periodo_mes)
WHERE (mes_correspondiente IS NULL OR trim(mes_correspondiente) = '')
  AND periodo_mes IS NOT NULL;

UPDATE public.boletas b
SET registrado_por_rol = p.rol
FROM public.perfiles p
WHERE p.id = b.registrado_por
  AND b.registrado_por_rol IS NULL;

-- Normalizar turno (los CHECK antiguos ya se quitaron arriba).
UPDATE public.boletas
SET turno = CASE upper(trim(turno))
  WHEN 'MAÑANA' THEN 'MAÑANA'
  WHEN 'TARDE' THEN 'TARDE'
  WHEN 'AMBOS' THEN 'AMBOS'
  WHEN 'AMBOS TURNOS (MAÑANA Y TARDE)' THEN 'AMBOS'
  ELSE turno
END
WHERE turno IS NOT NULL;

-- Completar cuotas faltantes en boletas antiguas de dos cuotas antes de crear
-- cualquier CHECK (los CHECK NOT VALID igual se evaluan al actualizar filas).
UPDATE public.boletas
SET
  cuota1_monto = COALESCE(cuota1_monto, round(monto_total / 2, 2)),
  cuota2_monto = COALESCE(cuota2_monto, round(monto_total - COALESCE(cuota1_monto, round(monto_total / 2, 2)), 2)),
  cuota1_fecha = COALESCE(cuota1_fecha, fecha_emision, (now() AT TIME ZONE 'America/Lima')::date),
  cuota2_fecha = COALESCE(cuota2_fecha, fecha_emision, (now() AT TIME ZONE 'America/Lima')::date)
WHERE modalidad_pago = 'Pago en dos cuotas'
  AND (
    cuota1_monto IS NULL OR cuota2_monto IS NULL
    OR cuota1_fecha IS NULL OR cuota2_fecha IS NULL
  );

ALTER TABLE public.boletas
  ADD CONSTRAINT chk_boletas_turno CHECK (turno IN ('MAÑANA', 'TARDE', 'AMBOS')) NOT VALID;

-- Si el V5 guardaba el codigo de transferencia en el campo generico, recuperarlo.
UPDATE public.boletas
SET codigo_transferencia_inicial = codigo_yape_inicial
WHERE metodo_pago_inicial = 'Transferencia bancaria'
  AND (codigo_transferencia_inicial IS NULL OR codigo_transferencia_inicial !~ '^[0-9]{10}$')
  AND codigo_yape_inicial ~ '^[0-9]{10}$';

ALTER TABLE public.boletas DROP CONSTRAINT IF EXISTS chk_transferencia_codigo_boleta;
ALTER TABLE public.boletas
  ADD CONSTRAINT chk_transferencia_codigo_boleta CHECK (
    metodo_pago_inicial <> 'Transferencia bancaria'
    OR pago_realizado = 0
    OR (codigo_transferencia_inicial IS NOT NULL AND codigo_transferencia_inicial ~ '^[0-9]{10}$')
  ) NOT VALID;

ALTER TABLE public.boletas DROP CONSTRAINT IF EXISTS chk_descuento_motivo_boleta;
ALTER TABLE public.boletas
  ADD CONSTRAINT chk_descuento_motivo_boleta CHECK (
    descuento_adicional_monto = 0
    OR char_length(trim(COALESCE(descuento_adicional_motivo, ''))) >= 5
  ) NOT VALID;

ALTER TABLE public.boletas DROP CONSTRAINT IF EXISTS chk_cuotas_boleta;
ALTER TABLE public.boletas
  ADD CONSTRAINT chk_cuotas_boleta CHECK (
    modalidad_pago <> 'Pago en dos cuotas'
    OR (
      cuota1_monto IS NOT NULL
      AND cuota2_monto IS NOT NULL
      AND cuota1_fecha IS NOT NULL
      AND cuota2_fecha IS NOT NULL
      AND abs(round(cuota1_monto + cuota2_monto, 2) - round(monto_total, 2)) <= 0.01
    )
  ) NOT VALID;

-- ----------------------------------------------------------------------------
-- 5. PAGOS: MONTOS DE ENTREGA SIN MUTILAR EL PAGO ORIGINAL
-- ----------------------------------------------------------------------------
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS monto_entregado NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS monto_en_solicitud NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS codigo_transferencia TEXT;
ALTER TABLE public.boleta_pagos ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Igual que en boletas: quitar todos los CHECK viejos antes del backfill.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.boleta_pagos'::regclass
      AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE public.boleta_pagos DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

-- Normalizar montos NULL y estados antiguos antes de validar.
UPDATE public.boleta_pagos
SET monto_entregado = COALESCE(monto_entregado, 0),
    monto_en_solicitud = COALESCE(monto_en_solicitud, 0)
WHERE monto_entregado IS NULL OR monto_en_solicitud IS NULL;

UPDATE public.boleta_pagos
SET estado_entrega = CASE lower(trim(estado_entrega))
  WHEN 'pendiente' THEN 'pendiente_entrega'
  WHEN 'pendiente_de_entrega' THEN 'pendiente_entrega'
  WHEN 'en_solicitud' THEN 'en_solicitud'
  WHEN 'solicitada' THEN 'en_solicitud'
  WHEN 'entregado' THEN 'entregado_confirmado'
  WHEN 'entregada' THEN 'entregado_confirmado'
  WHEN 'confirmado' THEN 'entregado_confirmado'
  WHEN 'confirmada' THEN 'entregado_confirmado'
  WHEN 'entregado_confirmado' THEN 'entregado_confirmado'
  WHEN 'entregado_al_admin' THEN 'entregado_confirmado'
  WHEN 'rechazado' THEN 'rechazada'
  WHEN 'rechazada' THEN 'rechazada'
  ELSE 'pendiente_entrega'
END
WHERE estado_entrega IS NULL
   OR estado_entrega NOT IN ('pendiente_entrega', 'en_solicitud', 'entregado_confirmado', 'rechazada');

-- Backfill del modelo anterior (split de pagos -> montos de entrega) ANTES de
-- crear los CHECK, porque un CHECK NOT VALID se evalua en cada UPDATE.
UPDATE public.boleta_pagos
SET
  monto_entregado = CASE WHEN estado_entrega = 'entregado_confirmado' THEN COALESCE(monto, 0) ELSE 0 END,
  monto_en_solicitud = CASE WHEN estado_entrega = 'en_solicitud' THEN COALESCE(monto, 0) ELSE 0 END
WHERE monto_entregado = 0
  AND monto_en_solicitud = 0;

-- Si el V5 guardaba el codigo de transferencia en el campo generico, recuperarlo.
UPDATE public.boleta_pagos
SET codigo_transferencia = codigo_yape
WHERE metodo_pago = 'Transferencia bancaria'
  AND (codigo_transferencia IS NULL OR codigo_transferencia !~ '^[0-9]{10}$')
  AND codigo_yape ~ '^[0-9]{10}$';

ALTER TABLE public.boleta_pagos DROP CONSTRAINT IF EXISTS chk_monto_entregado_pago;
ALTER TABLE public.boleta_pagos
  ADD CONSTRAINT chk_monto_entregado_pago CHECK (
    monto_entregado >= 0 AND monto_en_solicitud >= 0
    AND monto_entregado + monto_en_solicitud <= monto
  ) NOT VALID;

ALTER TABLE public.boleta_pagos DROP CONSTRAINT IF EXISTS chk_transferencia_codigo_abono;
ALTER TABLE public.boleta_pagos
  ADD CONSTRAINT chk_transferencia_codigo_abono CHECK (
    metodo_pago <> 'Transferencia bancaria'
    OR (codigo_transferencia IS NOT NULL AND codigo_transferencia ~ '^[0-9]{10}$')
  ) NOT VALID;

ALTER TABLE public.boleta_pagos DROP CONSTRAINT IF EXISTS chk_estado_entrega_pago;
ALTER TABLE public.boleta_pagos
  ADD CONSTRAINT chk_estado_entrega_pago CHECK (
    estado_entrega IN ('pendiente_entrega', 'en_solicitud', 'entregado_confirmado', 'rechazada')
  ) NOT VALID;

-- ----------------------------------------------------------------------------
-- 6. ENTREGAS Y DETALLES: COLUMNAS DE CONFIRMACION Y LLAVES
-- ----------------------------------------------------------------------------
ALTER TABLE public.entrega_dinero_detalles ADD COLUMN IF NOT EXISTS monto_confirmado NUMERIC(10,2) NOT NULL DEFAULT 0;

ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS revisado_por UUID;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS revisado_por_nombre TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS fecha_revision TIMESTAMPTZ;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS comentario_admin TEXT;
ALTER TABLE public.solicitudes_eliminacion_boleta ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS revisado_por UUID;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS revisado_por_nombre TEXT;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS fecha_revision TIMESTAMPTZ;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS motivo_rechazo TEXT;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS observacion_usuario TEXT;
ALTER TABLE public.entregas_dinero ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Quitar CHECK antiguos de detalles para que el recalculo no falle por
-- restricciones historicas. La V6 no define CHECK propios en esta tabla.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.entrega_dinero_detalles'::regclass
      AND contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE public.entrega_dinero_detalles DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

UPDATE public.entrega_dinero_detalles
SET monto_confirmado = COALESCE(monto_confirmado, 0)
WHERE monto_confirmado IS NULL;

UPDATE public.entrega_dinero_detalles d
SET monto_confirmado = CASE
  WHEN e.estado = 'aceptada' THEN COALESCE(d.monto_entregado, 0)
  ELSE 0
END
FROM public.entregas_dinero e
WHERE e.id = d.entrega_id
  AND d.monto_confirmado = 0;

-- ----------------------------------------------------------------------------
-- 7. LLAVES FORANEAS: PERFILES Y ENTREGAS
-- ----------------------------------------------------------------------------
ALTER TABLE public.boletas ALTER COLUMN registrado_por DROP NOT NULL;
ALTER TABLE public.boleta_pagos ALTER COLUMN cobrado_por DROP NOT NULL;
ALTER TABLE public.entregas_dinero ALTER COLUMN usuario_id DROP NOT NULL;
ALTER TABLE public.solicitudes_eliminacion_boleta ALTER COLUMN solicitado_por DROP NOT NULL;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.boletas'::regclass
      AND contype = 'f'
      AND pg_get_constraintdef(oid) ILIKE '%perfiles%'
  LOOP
    EXECUTE format('ALTER TABLE public.boletas DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.boleta_pagos'::regclass
      AND contype = 'f'
      AND pg_get_constraintdef(oid) ILIKE '%perfiles%'
  LOOP
    EXECUTE format('ALTER TABLE public.boleta_pagos DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.entregas_dinero'::regclass
      AND contype = 'f'
      AND pg_get_constraintdef(oid) ILIKE '%perfiles%'
  LOOP
    EXECUTE format('ALTER TABLE public.entregas_dinero DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.solicitudes_eliminacion_boleta'::regclass
      AND contype = 'f'
      AND pg_get_constraintdef(oid) ILIKE '%perfiles%'
  LOOP
    EXECUTE format('ALTER TABLE public.solicitudes_eliminacion_boleta DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.boletas
  ADD CONSTRAINT boletas_registrado_por_fkey FOREIGN KEY (registrado_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT boletas_eliminada_por_fkey FOREIGN KEY (eliminada_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT boletas_descuento_por_fkey FOREIGN KEY (descuento_adicional_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT boletas_anulada_por_fkey FOREIGN KEY (anulada_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID;

ALTER TABLE public.boleta_pagos
  ADD CONSTRAINT boleta_pagos_cobrado_por_fkey FOREIGN KEY (cobrado_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID;

ALTER TABLE public.entregas_dinero
  ADD CONSTRAINT entregas_dinero_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT entregas_dinero_revisado_por_fkey FOREIGN KEY (revisado_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID;

ALTER TABLE public.solicitudes_eliminacion_boleta
  ADD CONSTRAINT solicitudes_solicitado_por_fkey FOREIGN KEY (solicitado_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT solicitudes_revisado_por_fkey FOREIGN KEY (revisado_por) REFERENCES public.perfiles(id) ON DELETE SET NULL NOT VALID;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.boleta_pagos'::regclass
      AND contype = 'f'
      AND pg_get_constraintdef(oid) ILIKE '%entregas_dinero%'
  LOOP
    EXECUTE format('ALTER TABLE public.boleta_pagos DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.boleta_pagos
  ADD CONSTRAINT boleta_pagos_entrega_id_fkey
  FOREIGN KEY (entrega_id) REFERENCES public.entregas_dinero(id) ON DELETE SET NULL NOT VALID;

-- Una sola solicitud pendiente por boleta. Primero completar created_at para
-- que la limpieza de duplicados pueda comparar fechas.
UPDATE public.solicitudes_eliminacion_boleta
SET created_at = now()
WHERE created_at IS NULL;

DELETE FROM public.solicitudes_eliminacion_boleta s
USING public.solicitudes_eliminacion_boleta t
WHERE s.boleta_id = t.boleta_id
  AND s.estado = 'pendiente'
  AND t.estado = 'pendiente'
  AND (
    s.created_at > t.created_at
    OR (s.created_at = t.created_at AND s.id > t.id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS ux_solicitud_pendiente_boleta
  ON public.solicitudes_eliminacion_boleta (boleta_id)
  WHERE estado = 'pendiente';

-- ----------------------------------------------------------------------------
-- 8. VISTAS FINANCIERAS
-- ----------------------------------------------------------------------------
DROP VIEW IF EXISTS public.vw_boletas_estado CASCADE;
CREATE OR REPLACE VIEW public.vw_boletas_estado
WITH (security_invoker = true) AS
SELECT
  b.*,
  s.nombre AS sede_nombre,
  COALESCE(p.total_pagado, 0) AS total_pagado,
  COALESCE(p.total_entregado, 0) AS total_entregado,
  COALESCE(p.total_en_solicitud, 0) AS total_en_solicitud,
  COALESCE(p.pendiente_entrega, 0) AS pendiente_entrega,
  GREATEST(0, round(b.monto_total - COALESCE(p.total_pagado, 0), 2)) AS deuda_calculada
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

DROP VIEW IF EXISTS public.vw_pagos_pendientes_entrega CASCADE;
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
  AND round(bp.monto - bp.monto_entregado - bp.monto_en_solicitud, 2) > 0;

GRANT SELECT ON public.vw_boletas_estado TO authenticated;
GRANT SELECT ON public.vw_pagos_pendientes_entrega TO authenticated;
GRANT SELECT ON public.tarifas_grado TO authenticated;
GRANT SELECT ON public.auditoria_financiera TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. FUNCIONES PRINCIPALES
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT oid::regprocedure AS firma
    FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN (
        'registrar_boleta_completa',
        'registrar_boleta',
        'registrar_pago_boleta',
        'registrar_pago',
        'emitir_boleta',
        'cancelar_deuda_boleta',
        'solicitar_entrega_dinero',
        'responder_entrega_dinero',
        'confirmar_entrega_dinero',
        'rechazar_entrega_dinero',
        'solicitar_eliminacion_boleta',
        'responder_eliminacion_boleta',
        'responder_solicitud_eliminacion',
        'eliminar_boleta',
        'anular_boleta',
        'guardar_tarifa_grado',
        'obtener_siguiente_numero_boleta',
        'configurar_correlativo_boleta',
        'reiniciar_correlativo_boletas',
        'reiniciar_correlativo_anual',
        'reiniciar_numeracion_boletas'
      )
  LOOP
    EXECUTE 'DROP FUNCTION ' || r.firma::text;
  END LOOP;
END $$;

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

  IF v_alumno.grado_id IS DISTINCT FROM p_grado_id THEN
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
    IF p_cuota1_monto IS NULL OR p_cuota2_monto IS NULL OR p_cuota1_fecha IS NULL OR p_cuota2_fecha IS NULL THEN
      RAISE EXCEPTION 'Para dos cuotas debes indicar ambos montos y ambas fechas.';
    END IF;

    v_cuota1 := round(p_cuota1_monto, 2);
    v_cuota2 := round(p_cuota2_monto, 2);
    v_cuota1_fecha := p_cuota1_fecha;
    v_cuota2_fecha := p_cuota2_fecha;

    IF abs((v_cuota1 + v_cuota2) - v_monto_total) > 0.01 THEN
      RAISE EXCEPTION 'La suma de las dos cuotas debe ser igual al monto total.';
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
      'deuda_pendiente', v_deuda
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

  v_monto := round(COALESCE(p_monto, 0), 2);
  IF v_monto <= 0 OR v_monto > v_boleta.deuda_pendiente THEN
    RAISE EXCEPTION 'El monto del pago (S/ %) debe ser mayor a 0 y no superar la deuda pendiente (S/ %).', v_monto, v_boleta.deuda_pendiente;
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

  v_nueva_deuda := round(v_boleta.monto_total - v_nuevo_pagado, 2);
  IF v_nueva_deuda < 0 THEN v_nueva_deuda := 0; END IF;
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
  v_deuda NUMERIC(10,2);
BEGIN
  SELECT deuda_pendiente INTO v_deuda
  FROM public.boletas WHERE id = p_boleta_id AND anulada = false AND eliminada = false;

  IF v_deuda IS NULL THEN
    RAISE EXCEPTION 'La boleta no existe o está anulada.';
  END IF;

  IF v_deuda <= 0 THEN
    RETURN jsonb_build_object('mensaje', 'La boleta ya no tiene deuda pendiente.');
  END IF;

  RETURN public.registrar_pago(p_boleta_id, v_deuda, p_metodo_pago, p_codigo_pago, NULL);
END;
$$;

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

  -- Primera pasada: validar, bloquear y sumar.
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

    IF v_pago.cobrado_por IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Solo puedes entregar dinero que tú mismo cobraste.';
    END IF;

    v_disponible := round(v_pago.monto - v_pago.monto_entregado - v_pago.monto_en_solicitud, 2);
    IF v_monto <= 0 OR v_monto > v_disponible THEN
      RAISE EXCEPTION 'El monto a entregar (S/ %) debe ser mayor a 0 y no superar lo disponible (S/ %).', v_monto, v_disponible;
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

  -- Segunda pasada: crear detalle y reservar el dinero.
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

CREATE OR REPLACE FUNCTION public.solicitar_eliminacion_boleta(
  p_boleta_id UUID,
  p_motivo TEXT
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_usuario_nombre TEXT;
  v_boleta RECORD;
  v_sol_id UUID;
BEGIN
  IF public.mi_rol() IS NULL OR public.mi_rol() NOT IN ('secretaria', 'coordinador') THEN
    RAISE EXCEPTION 'Solo secretarias y coordinadores envían solicitudes de anulación.';
  END IF;

  IF p_motivo IS NULL OR char_length(trim(p_motivo)) < 5 THEN
    RAISE EXCEPTION 'Indica un motivo válido (mínimo 5 caracteres).';
  END IF;

  SELECT trim(nombres || ' ' || apellidos) INTO v_usuario_nombre
  FROM public.perfiles WHERE id = auth.uid();

  SELECT * INTO v_boleta FROM public.boletas WHERE id = p_boleta_id;
  IF NOT FOUND OR v_boleta.anulada OR v_boleta.eliminada THEN
    RAISE EXCEPTION 'Boleta no encontrada, anulada o eliminada.';
  END IF;

  IF v_boleta.registrado_por IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Solo puedes solicitar la anulación de boletas registradas por ti.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.solicitudes_eliminacion_boleta
    WHERE boleta_id = p_boleta_id AND estado = 'pendiente'
  ) THEN
    RAISE EXCEPTION 'Ya existe una solicitud pendiente para esta boleta.';
  END IF;

  INSERT INTO public.solicitudes_eliminacion_boleta (
    boleta_id, numero_boleta, estudiante_nombre, apoderado_nombre,
    monto_total, estado_pago, solicitado_por, solicitado_por_nombre, motivo, estado
  ) VALUES (
    v_boleta.id, v_boleta.numero_boleta, v_boleta.estudiante_nombre, v_boleta.apoderado_nombre,
    v_boleta.monto_total, v_boleta.estado_pago, auth.uid(), v_usuario_nombre, trim(p_motivo), 'pendiente'
  )
  RETURNING id INTO v_sol_id;

  PERFORM public.auditar('solicitud_anulacion', v_sol_id, 'solicitar', jsonb_build_object('boleta_id', p_boleta_id, 'motivo', trim(p_motivo)));

  RETURN v_sol_id;
END;
$$;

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

  SELECT * INTO v_sol FROM public.solicitudes_eliminacion_boleta WHERE id = p_solicitud_id FOR UPDATE;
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

    UPDATE public.boletas
    SET anulada = true,
        anulada_en = now(),
        anulada_por = auth.uid(),
        anulada_por_nombre = v_admin_nombre,
        motivo_anulacion = v_sol.motivo,
        updated_at = now()
    WHERE id = v_sol.boleta_id;
  ELSIF p_accion = 'rechazar' THEN
    UPDATE public.solicitudes_eliminacion_boleta
    SET estado = 'rechazada',
        revisado_por = auth.uid(),
        revisado_por_nombre = v_admin_nombre,
        fecha_revision = now(),
        comentario_admin = NULLIF(trim(COALESCE(p_comentario, '')), '')
    WHERE id = p_solicitud_id;
  ELSE
    RAISE EXCEPTION 'Acción inválida.';
  END IF;

  PERFORM public.auditar('solicitud_anulacion', p_solicitud_id, p_accion, jsonb_build_object('boleta_id', v_sol.boleta_id));
END;
$$;

CREATE OR REPLACE FUNCTION public.anular_boleta(
  p_boleta_id UUID,
  p_motivo TEXT
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_nombre TEXT;
  v_boleta RECORD;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede anular boletas directamente.';
  END IF;

  IF p_motivo IS NULL OR char_length(trim(p_motivo)) < 5 THEN
    RAISE EXCEPTION 'Indica el motivo de la anulación (mínimo 5 caracteres).';
  END IF;

  SELECT trim(nombres || ' ' || apellidos) INTO v_admin_nombre
  FROM public.perfiles WHERE id = auth.uid();

  SELECT * INTO v_boleta FROM public.boletas WHERE id = p_boleta_id;
  IF NOT FOUND OR v_boleta.anulada OR v_boleta.eliminada THEN
    RAISE EXCEPTION 'La boleta no existe o ya está anulada.';
  END IF;

  UPDATE public.boletas
  SET anulada = true,
      anulada_en = now(),
      anulada_por = auth.uid(),
      anulada_por_nombre = v_admin_nombre,
      motivo_anulacion = trim(p_motivo),
      updated_at = now()
  WHERE id = p_boleta_id;

  PERFORM public.auditar('boleta', p_boleta_id, 'anular', jsonb_build_object('motivo', trim(p_motivo)));
END;
$$;

CREATE OR REPLACE FUNCTION public.guardar_tarifa_grado(
  p_grado_id UUID,
  p_monto_base NUMERIC,
  p_monto_ambos NUMERIC DEFAULT NULL,
  p_activo BOOLEAN DEFAULT true
)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede configurar tarifas.';
  END IF;

  IF p_monto_base IS NULL OR p_monto_base < 0 THEN
    RAISE EXCEPTION 'El monto base debe ser mayor o igual a 0.';
  END IF;

  IF p_monto_ambos IS NOT NULL AND p_monto_ambos < 0 THEN
    RAISE EXCEPTION 'El monto para ambos turnos debe ser mayor o igual a 0.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.grados WHERE id = p_grado_id) THEN
    RAISE EXCEPTION 'El grado no existe.';
  END IF;

  INSERT INTO public.tarifas_grado (grado_id, monto_base, monto_ambos, activo, updated_by, updated_at)
  VALUES (p_grado_id, round(p_monto_base, 2), round(p_monto_ambos, 2), COALESCE(p_activo, true), auth.uid(), now())
  ON CONFLICT (grado_id) DO UPDATE
  SET monto_base = EXCLUDED.monto_base,
      monto_ambos = EXCLUDED.monto_ambos,
      activo = EXCLUDED.activo,
      updated_by = auth.uid(),
      updated_at = now();

  PERFORM public.auditar('tarifa_grado', p_grado_id, 'guardar', jsonb_build_object('monto_base', p_monto_base, 'monto_ambos', p_monto_ambos, 'activo', p_activo));
END;
$$;

CREATE OR REPLACE FUNCTION public.obtener_siguiente_numero_boleta()
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_last BIGINT;
  v_called BOOLEAN;
  v_next BIGINT;
BEGIN
  SELECT last_value, is_called INTO v_last, v_called FROM public.seq_numero_boleta;
  IF v_called THEN
    v_next := v_last + 1;
  ELSE
    v_next := v_last;
  END IF;

  -- Saltar correlativos antiguos ya usados (por ejemplo 1303).
  WHILE EXISTS (
    SELECT 1 FROM public.boletas WHERE numero_correlativo = v_next
  ) LOOP
    v_next := v_next + 1;
  END LOOP;

  RETURN '001- N° ' || lpad(v_next::text, 6, '0');
END;
$$;

CREATE OR REPLACE FUNCTION public.configurar_correlativo_boleta(p_siguiente_numero BIGINT)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_max BIGINT;
BEGIN
  IF public.mi_rol() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Solo el Administrador puede configurar la numeración de boletas.';
  END IF;

  SELECT COALESCE(MAX(numero_correlativo), 0) INTO v_max FROM public.boletas;

  IF p_siguiente_numero IS NULL OR p_siguiente_numero <= v_max THEN
    RAISE EXCEPTION 'El siguiente número debe ser mayor al último correlativo emitido (%).', v_max;
  END IF;

  PERFORM setval('public.seq_numero_boleta', p_siguiente_numero, false);
  RETURN '001- N° ' || lpad(p_siguiente_numero::text, 6, '0');
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. RLS
-- ----------------------------------------------------------------------------
ALTER TABLE public.boletas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.boleta_pagos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entregas_dinero ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entrega_dinero_detalles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitudes_eliminacion_boleta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarifas_matricula ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarifas_grado ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auditoria_financiera ENABLE ROW LEVEL SECURITY;

-- Eliminar políticas anteriores del módulo de pagos para dejar una sola regla clara.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT policyname, tablename
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'boletas', 'boleta_pagos', 'entregas_dinero', 'entrega_dinero_detalles',
        'solicitudes_eliminacion_boleta', 'tarifas_matricula', 'tarifas_grado',
        'auditoria_financiera'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Leer tarifas" ON public.tarifas_matricula;
DROP POLICY IF EXISTS "Leer tarifas pagos" ON public.tarifas_matricula;
CREATE POLICY "Leer tarifas pagos" ON public.tarifas_matricula
  FOR SELECT TO authenticated
  USING (public.mi_rol() IN ('admin', 'secretaria', 'coordinador'));

DROP POLICY IF EXISTS "Admin gestiona tarifas" ON public.tarifas_matricula;
CREATE POLICY "Admin gestiona tarifas" ON public.tarifas_matricula
  FOR ALL TO authenticated
  USING (public.mi_rol() = 'admin')
  WITH CHECK (public.mi_rol() = 'admin');

DROP POLICY IF EXISTS "Leer tarifas grado" ON public.tarifas_grado;
CREATE POLICY "Leer tarifas grado" ON public.tarifas_grado
  FOR SELECT TO authenticated
  USING (public.mi_rol() IN ('admin', 'secretaria', 'coordinador'));

DROP POLICY IF EXISTS "Admin gestiona tarifas grado" ON public.tarifas_grado;
CREATE POLICY "Admin gestiona tarifas grado" ON public.tarifas_grado
  FOR ALL TO authenticated
  USING (public.mi_rol() = 'admin')
  WITH CHECK (public.mi_rol() = 'admin');

DROP POLICY IF EXISTS "Ver boletas segun rol" ON public.boletas;
CREATE POLICY "Ver boletas segun rol" ON public.boletas
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() IN ('admin', 'secretaria', 'coordinador')
    AND (public.mi_rol() = 'admin' OR registrado_por = auth.uid())
  );

DROP POLICY IF EXISTS "Ver abonos segun rol" ON public.boleta_pagos;
CREATE POLICY "Ver abonos segun rol" ON public.boleta_pagos
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() IN ('admin', 'secretaria', 'coordinador')
    AND (
      public.mi_rol() = 'admin'
      OR cobrado_por = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.boletas b
        WHERE b.id = boleta_pagos.boleta_id AND b.registrado_por = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Ver entregas segun rol" ON public.entregas_dinero;
CREATE POLICY "Ver entregas segun rol" ON public.entregas_dinero
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() IN ('admin', 'secretaria', 'coordinador')
    AND (public.mi_rol() = 'admin' OR usuario_id = auth.uid())
  );

DROP POLICY IF EXISTS "Ver detalle entregas segun rol" ON public.entrega_dinero_detalles;
CREATE POLICY "Ver detalle entregas segun rol" ON public.entrega_dinero_detalles
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() IN ('admin', 'secretaria', 'coordinador')
    AND (
      public.mi_rol() = 'admin'
      OR EXISTS (
        SELECT 1 FROM public.entregas_dinero e
        WHERE e.id = entrega_dinero_detalles.entrega_id AND e.usuario_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Ver solicitudes eliminacion segun rol" ON public.solicitudes_eliminacion_boleta;
CREATE POLICY "Ver solicitudes eliminacion segun rol" ON public.solicitudes_eliminacion_boleta
  FOR SELECT TO authenticated
  USING (
    public.mi_rol() IN ('admin', 'secretaria', 'coordinador')
    AND (public.mi_rol() = 'admin' OR solicitado_por = auth.uid())
  );

DROP POLICY IF EXISTS "Admin ve auditoria financiera" ON public.auditoria_financiera;
CREATE POLICY "Admin ve auditoria financiera" ON public.auditoria_financiera
  FOR SELECT TO authenticated
  USING (public.mi_rol() = 'admin');

-- ----------------------------------------------------------------------------
-- 11. PERMISOS DE EJECUCION
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.emitir_boleta(UUID, UUID, TEXT, DATE, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, DATE, NUMERIC, DATE, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.emitir_boleta(UUID, UUID, TEXT, DATE, TEXT, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, DATE, NUMERIC, DATE, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.registrar_pago(UUID, NUMERIC, TEXT, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.registrar_pago(UUID, NUMERIC, TEXT, TEXT, DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.cancelar_deuda_boleta(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancelar_deuda_boleta(UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.solicitar_entrega_dinero(JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.solicitar_entrega_dinero(JSONB, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.responder_entrega_dinero(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.responder_entrega_dinero(UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.solicitar_eliminacion_boleta(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.solicitar_eliminacion_boleta(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.responder_eliminacion_boleta(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.responder_eliminacion_boleta(UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.anular_boleta(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.anular_boleta(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.guardar_tarifa_grado(UUID, NUMERIC, NUMERIC, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guardar_tarifa_grado(UUID, NUMERIC, NUMERIC, BOOLEAN) TO authenticated;

REVOKE ALL ON FUNCTION public.obtener_siguiente_numero_boleta() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtener_siguiente_numero_boleta() TO authenticated;

REVOKE ALL ON FUNCTION public.configurar_correlativo_boleta(BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.configurar_correlativo_boleta(BIGINT) TO authenticated;

REVOKE ALL ON FUNCTION public.mi_rol() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mi_rol() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
