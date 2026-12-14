# Academia Rockefeller — Asistencia y Cobranzas

Aplicación web (PWA) para registrar asistencia, faltas y justificaciones de alumnos, además de emitir **boletas de pago internas**, controlar la deuda de los apoderados y administrar la **entrega de dinero** al dueño. Funciona como sitio estático (HTML + CSS + JavaScript) y usa **Supabase** como base de datos y autenticación.

## Roles

| Rol | Alcance |
| --- | --- |
| `admin` (Director) | Todas las sedes: consolidado, salones, tutores, personal, cierre de ciclo, boletas, panel financiero, tarifas, anulaciones, devoluciones y entregas. |
| `coordinador` | Su sede: resumen, gestión de alumnos, asignación de tutores y sus propias boletas/cobranzas. |
| `secretaria` | Su sede: faltas, WhatsApp, justificaciones, alumnos, carga masiva y sus propias boletas/cobranzas. |
| `tutor` | Su sede y salones asignados: llamado de lista del día. |

## Estructura

```
index.html            Interfaz (vistas, modales, CDN)
css/styles.css        Estilos
js/config.js          Cliente Supabase, sedes y utilidades de fecha
js/pdf.js             Generación de PDF (asistencia y boletas)
js/pagos.js           Boletas, cobranzas, entregas, devoluciones y panel financiero
js/app.js             Lógica de la aplicación y navegación por rol
service-worker.js     Caché de la PWA
manifest.json         Metadatos de instalación
img/                  Banner e íconos
sql/                  Scripts de base de datos
```

## Base de datos

En una instalación nueva ejecuta **una sola vez**:

1. `sql/supabase_schema.sql`
2. `sql/parche_v3.sql`
3. `sql/actualizacion_v4.sql`
4. `sql/actualizacion_v5.sql`
5. El script base de pagos V5 que ya ejecutaste en Supabase.
6. `sql/actualizacion_v6_pagos.sql`
7. `sql/actualizacion_v7_finanzas.sql`
8. `sql/actualizacion_v8_ajustes.sql`

Si la base **ya existe**, ejecuta únicamente `sql/actualizacion_v8_ajustes.sql`. Si tu base todavía no tiene el módulo de pagos V6 o la V7, ejecuta primero `sql/actualizacion_v6_pagos.sql`, luego `sql/actualizacion_v7_finanzas.sql` y finalmente la V8. Todos los scripts son idempotentes, no borran boletas ni pagos y dejan el estado final correcto. La V6 incluye un **blindaje**: verifica que existan las tablas del módulo V5 y crea con `IF NOT EXISTS` las columnas que falten, deteniéndose con un mensaje claro si falta una tabla base. Descarga un respaldo antes (`Database → Backups`).

> Si al ejecutar la **V6** aparece un error de una restricción antigua (por ejemplo `boletas_turno_check`) o de la secuencia (`setval: value 1 is out of bounds`), vuelve a ejecutar el script: elimina los `CHECK` viejos de `boletas` y `boleta_pagos` **antes** de normalizar los datos y amplía la secuencia a `MINVALUE 1`. Todo corre dentro de una transacción, así que un error no deja cambios a medias.

> La V7 crea índices sobre tablas con movimiento. Ejecútala en un horario de baja actividad. No borra datos, no reinicia la numeración y no modifica boletas ni pagos; solo agrega índices, la tabla `cierres_financieros` y las funciones `resumen_financiero`, `registrar_cierre_financiero` y `listar_cierres_financieros`.

> La **V8** agrega los alumnos en **AMBOS turnos**, las devoluciones de boletas anuladas, las reglas de dos cuotas y las entregas con monto fijo. No reinicia la numeración ni elimina historial. Ejecútala después de la V7 y vuelve a ejecutarla si necesitas confirmar que quedó aplicada.

Después de ejecutarlo:

- Crea el primer usuario en **Authentication → Users** y luego inserta su fila en `perfiles` con `rol = 'admin'` (el trigger solo crea perfiles cuando la cuenta se registra desde la app con metadatos).
- Verifica que `pgcrypto` esté disponible en el esquema `extensions`.
- La función `cerrar_y_reiniciar_ciclo()` elimina alumnos y asistencias, pero **conserva salones, tutores y personal**. Las boletas conservan los datos del alumno como copia histórica.
- La numeración de boletas empieza en `001- N° 000001` y **no se reinicia cada año**. Un error se corrige con **anulación** y nueva emisión, nunca borrando.
- Configura las tarifas por grado (precio normal y precio para **ambos turnos**) en **Panel Financiero → Tarifas por grado**. Sin tarifa, el sistema no permite emitir la boleta.
- Un alumno puede pertenecer a **AMBOS turnos**: se registra con un salón de MAÑANA y otro de TARDE, y aparece en las dos listas de asistencia. La base normaliza el salón de MAÑANA en `grado_id` y el de TARDE en `grado_id_2`.

## Módulo de boletas y cobranzas

- **Emisión:** el número, la fecha y la hora se asignan en el servidor. El emisor y su rol salen de la sesión. La boleta guarda una copia del alumno, apoderado, celular, campus, ciclo, turno, beneficio y montos. Un alumno de **AMBOS** turnos se emite con la tarifa especial de ambos turnos cuando corresponde.
- **Beneficios:** Beca integral 75 %, Media beca 50 %, Cuarta beca 25 %, Ninguno 0 %. El descuento adicional se aplica después del beneficio y exige motivo.
- **Pagos:** se registran sobre la misma boleta con *Registrar pago* o *Cancelar deuda completa*. El estado pasa a **Cancelado** cuando la deuda llega a cero. Nunca se crea una boleta nueva por cada cuota. Para cancelar la deuda completa, el monto sale fijado a la deuda exacta y no se puede pagar menos ni más.
- **Pago en dos cuotas:** el pago inicial debe ser **mayor o igual a S/ 50** y **menor al total**. La **cuota 1** es el pago inicial y la **cuota 2** es el saldo restante. Ambos montos son de solo lectura y el servidor vuelve a calcularlos y validarlos.
- **Códigos:** Yape exige 3 dígitos; transferencia bancaria, 10 dígitos. Efectivo no pide código.
- **PDF:** formato A4 con el banner institucional, el RUC **20613272179**, el número `001- N° 000000`, los datos del estudiante y apoderado, la tabla de conceptos y el recuadro de totales. Antes de emitir se muestra con marca **BORRADOR** (sin descarga); una vez emitida, se habilita la descarga. Las boletas anuladas se imprimen con marca **ANULADA**.
- **Anulación sin impacto financiero:** la boleta y sus pagos quedan visibles para auditoría, pero **no suman** en recaudado, deuda, dinero entregado ni dinero pendiente de entregar. Si existía una solicitud de entrega pendiente que incluía la boleta, se rechaza automáticamente y sus pagos quedan libres para volver a solicitarse.
- **Devoluciones:** en *Panel Financiero → Devoluciones* se controla el dinero cobrado en boletas anuladas: total cobrado, entregado al dueño, ya devuelto, pendiente por devolver, estado y registro de devoluciones **parciales o totales**. La devolución física se maneja fuera del sistema y aquí solo se registra.
- **Entrega de dinero:** cada pago guarda cuánto fue entregado y cuánto está en solicitud. Al entregar, **el monto por boleta no es editable**: se toma el pendiente exacto del pago. *Total seleccionado* es la suma de las boletas marcadas y el servidor exige coincidencia exacta con lo pendiente. El pago del admin queda automáticamente como **entregado y confirmado** y el admin no genera solicitudes de entrega.
- **Panel financiero (solo admin):** boletas activas/anuladas, canceladas, pendientes, monto emitido, recaudado, entregado/confirmado, en solicitud, pendiente de entregar, deuda del apoderado y **por devolver (anuladas)**. La deuda del apoderado y el dinero pendiente de entrega son conceptos separados.
- **Totales del servidor:** el panel usa la función `resumen_financiero`, no la suma de las filas cargadas en el navegador. Así los totales siguen siendo correctos aunque existan miles de boletas.

## Cierre financiero y retención de datos

La base de pagos **no se llena en el corto plazo**: los PDFs no se almacenan y solo se guardan filas de texto y números. Aun así, se recomienda un cierre periódico como respaldo y control:

- **No se elimina nada.** El cierre financiero es un snapshot: guarda los totales del periodo y descarga un Excel.
- **No se reinicia la numeración.** La secuencia global continúa; el número de boleta nunca se repite.
- **Cierre mensual o por ciclo:** en *Panel Financiero → Cierre financiero*, elige Desde/Hasta (o deja vacío para todo el historial), genera el Excel y pulsa *Registrar cierre*.
- El Excel incluye hojas **Resumen, Boletas, Pagos, Entregas, Detalle_Entregas, Anulaciones y Devoluciones**.
- El respaldo del **cierre de ciclo académico** también incluye las hojas financieras.
- Se recomienda guardar una copia mensual fuera de Supabase (Drive o disco externo) y mantener los respaldos automáticos del proyecto.
- Los cierres quedan registrados en `cierres_financieros` con usuario, fecha, periodo y totales. Solo el Director puede verlos o crearlos.

### Reglas de fechas

- Las **boletas** se filtran por `fecha_emision`.
- Los **pagos** se filtran por `fecha_pago` (flujo de caja del periodo).
- Si ambos campos de fecha están vacíos, el reporte cubre todo el historial.

## Limpieza única antes de producción

Cuando la base solo tiene datos de prueba (alumnos, boletas como la `1303`, pagos, entregas, devoluciones, cierres y auditoría), ejecuta **una sola vez** `sql/limpiar_datos_prueba.sql` en el SQL Editor de Supabase:

1. Descarga primero un respaldo completo desde *Personal y Roles → Descargar Respaldo Excel* y otro desde *Panel Financiero → Cierre financiero*.
2. Abre el archivo y cambia `v_confirmar BOOLEAN := false` por `true`.
3. Ejecuta todo el script. Trabaja dentro de una transacción: si algo falla, no borra nada.
4. Vuelve a dejar `v_confirmar` en `false`.

El script elimina alumnos, asistencias, boletas (incluida la `1303`), pagos, entregas, solicitudes, devoluciones, cierres y auditoría financiera. **Conserva** perfiles/roles, usuarios de Supabase Auth, sedes, salones con sus tutores y tarifas por grado. También reinicia **una única vez** la numeración a `001- N° 000001`; después de entrar a producción la numeración **nunca** se vuelve a reiniciar.

## Recuperación de contraseña del administrador

La aplicación no guarda contraseñas ni envía correos de recuperación. Si el Director olvida su contraseña:

1. Entra a **Supabase → Authentication → Users**.
2. Busca la cuenta del administrador y usa **Reset password** (o **Send recovery** si el correo está configurado).
3. Define una contraseña nueva y comunícala por un canal privado.
4. El perfil de `public.perfiles` no cambia: el rol y la sede siguen intactos.

No compartas la `service_role` ni ejecutes el reseteo desde el navegador. Si la cuenta quedó sin perfil, revisa `public.perfiles` y vuelve a crear la fila con el mismo `id` de Auth.

## Crear usuarios

La app registra la cuenta en Auth y guarda el perfil en `perfiles`. El parche V5 instala un trigger en `auth.users` que crea el perfil automáticamente usando los metadatos (`nombres`, `apellidos`, `rol`, `sede_id`). La app además hace un `upsert` como respaldo.

Si tu proyecto no permite triggers sobre `auth.users`, el perfil se crea desde el navegador con la sesión del Director. En ese caso, si el insert falla, la cuenta de Auth queda creada sin perfil: elimínala en **Authentication → Users** y vuelve a intentarlo. Para producción a gran escala, mueve esta operación a una **Edge Function** con la `service_role` (nunca expongas esa clave en el navegador).

## PWA y uso sin conexión

- El service worker cachea la interfaz y las librerías CDN. Los datos siempre requieren conexión (Supabase).
- Al publicar cambios, sube la versión de `CACHE_NAME` en `service-worker.js` para forzar la actualización.
- Para instalar en Android/iOS abre la app en el navegador y usa *Agregar a pantalla de inicio*.

## Soporte técnico

Ante cualquier error del sistema, el usuario puede contactar a soporte desde la pantalla de inicio de sesión o desde el pie de la aplicación. Cada contacto permite **llamar** o escribir por **WhatsApp**:

| Contacto | Teléfono |
| --- | --- |
| Aylin Yap | 990 444 899 |
| Nayara Yap | 953 316 562 |
| Hirokito Kato | 961 005 126 |

Los números se configuran en `js/config.js` (`SOPORTE_CONTACTOS`). Si cambia un contacto, actualiza esa constante y sube la versión del caché en `service-worker.js`.

## Notas de seguridad
- La clave publicable de Supabase puede estar en el cliente; **nunca** coloques la `service_role` en el frontend.
- Las políticas RLS limitan cada rol a su sede. Las funciones `admin_actualizar_personal`, `eliminar_personal` y `cerrar_y_reiniciar_ciclo` validan el rol en el servidor.
- Los datos de pago solo son visibles para `admin`, `secretaria` y `coordinador`. Tutor no ve boletas ni abonos.
- Las boletas y los abonos se crean y modifican únicamente mediante funciones RPC `SECURITY DEFINER`; los montos, la fecha y el emisor se calculan en el servidor.
- La numeración se toma de una secuencia sin reinicio anual y las anulaciones conservan todo el historial.
- El tutor no puede deshacer una falta justificada por Secretaría (trigger en `asistencias`).
- La sede y el turno de alumnos y asistencias se derivan del salón mediante triggers.

## Desarrollo

No requiere compilación ni dependencias locales: abre `index.html` con un servidor estático (por ejemplo `npx serve .`) y configura las credenciales en `js/config.js`.

## Mantenimiento rápido

- Respaldo completo: *Personal y Roles → Descargar Respaldo Excel*.
- Cierre de ciclo: descarga el respaldo y pulsa *Cerrar Ciclo* (pide escribir `CERRAR`). El Excel incluye alumnos, asistencias, boletas, pagos y entregas.
- Cierre financiero: *Panel Financiero → Cierre financiero*. Exporta el Excel y registra el cierre. No borra datos ni reinicia la numeración.
- Tarifas: *Panel Financiero → Tarifas por grado*. Sin tarifa configurada no se puede emitir.
- Devoluciones: *Panel Financiero → Devoluciones*. Registra devoluciones totales o parciales del dinero cobrado en boletas anuladas.
- Alumnos en ambos turnos: *Gestión de alumnos* permite elegir **AMBOS TURNOS** y un salón de MAÑANA y otro de TARDE; el alumno aparece en las dos listas de asistencia.
- Si un PDF no se genera, revisa la consola: las librerías `jspdf`, `jspdf-autotable` y `pdf.js` se cargan por CDN.
