-- ============================================================================
-- ACADEMIA ROCKEFELLER - LIMPIEZA UNICA DE DATOS DE PRUEBA
-- ============================================================================
-- OBJETIVO
--   Dejar la base lista para produccion, sin alumnos, boletas, pagos,
--   entregas, devoluciones, cierres ni auditoria de prueba.
--   Incluye la boleta 1303 y cualquier otra boleta de prueba.
--
-- SE CONSERVA
--   * Roles y perfiles (public.perfiles).
--   * Usuarios de Supabase Auth (auth.users). NO se tocan.
--   * Sedes (public.sedes).
--   * Salones / grados (public.grados) y sus tutores asignados.
--   * Tarifas por grado (public.tarifas_grado).
--
-- NUMERACION
--   La primera y UNICA vez que se ejecuta este script reinicia la secuencia
--   de boletas a 001- N° 000001. Despues de entrar a produccion NUNCA se
--   debe reiniciar. La numeracion global continua para siempre.
--
-- COMO USARLO
--   1. Ejecuta primero sql/actualizacion_v8_ajustes.sql.
--   2. Descarga un respaldo (Panel financiero > Cierre financiero > Excel).
--   3. Abre este archivo y cambia  v_confirmar  de false a true.
--   4. Ejecuta todo el script en el SQL Editor de Supabase.
--   5. Vuelve a dejar  v_confirmar  en false para evitar ejecuciones accidentales.
--
-- Es transaccional: si algo falla, no borra nada.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_confirmar BOOLEAN := false;          -- CAMBIAR A true SOLO UNA VEZ
  v_reiniciar_numeracion BOOLEAN := true; -- Unico reinicio antes de produccion
  v_total_alumnos BIGINT := 0;
  v_total_boletas BIGINT := 0;
  v_total_pagos BIGINT := 0;
  v_total_entregas BIGINT := 0;
  v_total_solicitudes BIGINT := 0;
  v_total_devoluciones BIGINT := 0;
  v_total_cierres BIGINT := 0;
  v_total_auditoria BIGINT := 0;
  v_boleta_1303 BIGINT := 0;
BEGIN
  IF to_regclass('public.alumnos') IS NULL
     OR to_regclass('public.boletas') IS NULL
     OR to_regclass('public.boleta_pagos') IS NULL THEN
    RAISE EXCEPTION 'Faltan tablas base. Ejecuta primero las migraciones V5, V6, V7 y V8.';
  END IF;

  SELECT count(*) INTO v_total_alumnos FROM public.alumnos;
  SELECT count(*) INTO v_total_boletas FROM public.boletas;
  SELECT count(*) INTO v_total_pagos FROM public.boleta_pagos;

  IF to_regclass('public.entregas_dinero') IS NOT NULL THEN
    SELECT count(*) INTO v_total_entregas FROM public.entregas_dinero;
  END IF;
  IF to_regclass('public.solicitudes_eliminacion_boleta') IS NOT NULL THEN
    SELECT count(*) INTO v_total_solicitudes FROM public.solicitudes_eliminacion_boleta;
  END IF;
  IF to_regclass('public.devoluciones_boleta') IS NOT NULL THEN
    SELECT count(*) INTO v_total_devoluciones FROM public.devoluciones_boleta;
  END IF;
  IF to_regclass('public.cierres_financieros') IS NOT NULL THEN
    SELECT count(*) INTO v_total_cierres FROM public.cierres_financieros;
  END IF;
  IF to_regclass('public.auditoria_financiera') IS NOT NULL THEN
    SELECT count(*) INTO v_total_auditoria FROM public.auditoria_financiera;
  END IF;

  SELECT count(*) INTO v_boleta_1303
  FROM public.boletas
  WHERE numero_correlativo = 1303
     OR numero_boleta LIKE '%1303%';

  RAISE NOTICE '--------------------------------------------------------------';
  RAISE NOTICE 'LIMPIEZA DE DATOS DE PRUEBA - ACADEMIA ROCKEFELLER';
  RAISE NOTICE 'Alumnos: %, Boletas: %, Pagos: %', v_total_alumnos, v_total_boletas, v_total_pagos;
  RAISE NOTICE 'Entregas: %, Solicitudes: %, Devoluciones: %', v_total_entregas, v_total_solicitudes, v_total_devoluciones;
  RAISE NOTICE 'Cierres: %, Auditoria: %, Boletas 1303: %', v_total_cierres, v_total_auditoria, v_boleta_1303;
  RAISE NOTICE 'Se conservan perfiles, Auth, sedes, salones y tarifas.';
  RAISE NOTICE '--------------------------------------------------------------';

  IF NOT v_confirmar THEN
    RAISE NOTICE 'MODO SEGURO (DRY-RUN): no se borro nada.';
    RAISE NOTICE 'Abre este archivo, cambia v_confirmar a true y vuelve a ejecutar.';
    RETURN;
  END IF;

  -- 1. Detalles de entregas (dependen de boletas y pagos).
  IF to_regclass('public.entrega_dinero_detalles') IS NOT NULL THEN
    DELETE FROM public.entrega_dinero_detalles;
  END IF;

  -- 2. Pagos de boletas.
  DELETE FROM public.boleta_pagos;

  -- 3. Entregas de dinero.
  IF to_regclass('public.entregas_dinero') IS NOT NULL THEN
    DELETE FROM public.entregas_dinero;
  END IF;

  -- 4. Solicitudes de anulacion.
  IF to_regclass('public.solicitudes_eliminacion_boleta') IS NOT NULL THEN
    DELETE FROM public.solicitudes_eliminacion_boleta;
  END IF;

  -- 5. Devoluciones registradas.
  IF to_regclass('public.devoluciones_boleta') IS NOT NULL THEN
    DELETE FROM public.devoluciones_boleta;
  END IF;

  -- 6. Cierres financieros.
  IF to_regclass('public.cierres_financieros') IS NOT NULL THEN
    DELETE FROM public.cierres_financieros;
  END IF;

  -- 7. Auditoria financiera.
  IF to_regclass('public.auditoria_financiera') IS NOT NULL THEN
    DELETE FROM public.auditoria_financiera;
  END IF;

  -- 8. Boletas (incluye la 1303 y cualquier boleta de prueba).
  DELETE FROM public.boletas;

  -- 9. Asistencias.
  IF to_regclass('public.asistencias') IS NOT NULL THEN
    DELETE FROM public.asistencias;
  END IF;

  -- 10. Alumnos.
  DELETE FROM public.alumnos;

  -- 11. Reinicio unico de la numeracion global de boletas.
  IF v_reiniciar_numeracion THEN
    IF to_regclass('public.seq_numero_boleta') IS NOT NULL THEN
      EXECUTE 'ALTER SEQUENCE public.seq_numero_boleta RESTART WITH 1';
      RAISE NOTICE 'Numeracion reiniciada: la proxima boleta sera 001- N° 000001.';
    ELSE
      RAISE NOTICE 'No existe public.seq_numero_boleta: se omite el reinicio de numeracion.';
    END IF;
  END IF;

  -- 12. Verificacion final.
  SELECT count(*) INTO v_total_alumnos FROM public.alumnos;
  SELECT count(*) INTO v_total_boletas FROM public.boletas;

  RAISE NOTICE '--------------------------------------------------------------';
  RAISE NOTICE 'LIMPIEZA COMPLETADA. Alumnos: %, Boletas: %', v_total_alumnos, v_total_boletas;
  RAISE NOTICE 'Perfiles, Auth, sedes, salones y tarifas se conservaron.';
  RAISE NOTICE 'La numeracion queda en 001- N° 000001 y NO debe reiniciarse otra vez.';
  RAISE NOTICE '--------------------------------------------------------------';
END $$;

COMMIT;

-- ============================================================================
-- FIN DEL SCRIPT DE LIMPIEZA
-- Despues de ejecutarlo, deja v_confirmar en false.
-- ============================================================================
