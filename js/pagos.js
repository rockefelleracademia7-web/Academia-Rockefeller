import { supabase, SEDES_NOMBRES, fechaHoyPeru, formatearFechaLatam } from './config.js';
import { generarPdfBoleta } from './pdf.js';

const $ = (id) => document.getElementById(id);

let ctx = {
  profile: null,
  abrirVisorPdf: null,
  showToast: null
};

let catalogos = {
  grados: [],
  alumnos: [],
  tarifas: new Map()
};

let historialCache = [];
let finanzasCache = [];
let entregaCache = [];
let devolucionesCache = [];
let solicitudesPendientes = new Set();
let historialCompleto = true;
let pendientesCompleto = true;
let finanzasCompleto = true;
let resumenFinancieroActual = null;
let resumenTimer = null;
let resumenFallbackAvisado = false;

const MAX_FILAS_FINANCIERAS = 30000;
const TAMANO_BLOQUE = 500;

const BENEFICIOS = {
  'Ninguno': 0,
  'Cuarta beca': 0.25,
  'Media beca': 0.50,
  'Beca integral': 0.75
};

const TURNOS = {
  MAÑANA: 'Mañana',
  TARDE: 'Tarde',
  AMBOS: 'Ambos turnos'
};

function esc(valor = '') {
  return String(valor)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function money(valor) {
  return `S/ ${Number(valor || 0).toFixed(2)}`;
}

function toast(mensaje) {
  if (typeof ctx.showToast === 'function') ctx.showToast(mensaje);
}

function errorMsg(error) {
  return error?.message || 'Ocurrió un error inesperado.';
}

// Descarga por bloques para no quedar atados al máximo de filas de PostgREST.
// La consulta debe incluir { count: 'exact' } en su .select(...).
async function consultarEnBloques(crearConsulta, maximo = MAX_FILAS_FINANCIERAS) {
  const filas = [];
  let desde = 0;
  let total = null;

  while (filas.length < maximo) {
    const { data, error, count } = await crearConsulta()
      .range(desde, desde + TAMANO_BLOQUE - 1);
    if (error) throw error;

    if (total === null && typeof count === 'number') total = count;

    const lote = data || [];
    if (!lote.length) break;
    filas.push(...lote);
    desde += lote.length;

    if (total !== null && filas.length >= total) break;
    if (total === null && lote.length < TAMANO_BLOQUE) break;
  }

  return {
    filas: filas.slice(0, maximo),
    completo: total === null ? filas.length < maximo : filas.length >= total
  };
}

function finDeMes(isoMes) {
  if (!isoMes) return '';
  const [anio, mes] = isoMes.split('-').map(Number);
  const ultimo = new Date(anio, mes, 0).getDate();
  return `${anio}-${String(mes).padStart(2, '0')}-${String(ultimo).padStart(2, '0')}`;
}

// Rango de fechas que usan el resumen y el cierre financiero.
// Si hay un mes seleccionado, tiene prioridad sobre Desde/Hasta.
function rangoDesdeFiltros() {
  const mes = $('fin-mes')?.value || '';
  if (mes) return { desde: `${mes}-01`, hasta: finDeMes(mes) };

  const desde = $('fin-desde')?.value || '';
  const hasta = $('fin-hasta')?.value || '';
  return { desde: desde || null, hasta: hasta || null };
}

function sedeNombre(id) {
  return SEDES_NOMBRES[id] || id || '-';
}

function turnoLabel(turno) {
  return TURNOS[String(turno || '').toUpperCase()] || turno || '-';
}

function estadoBoleta(b) {
  if (b.anulada) return 'ANULADA';
  return b.estado_pago || '-';
}

function badgeEstado(b) {
  if (b.anulada) return 'badge-red';
  if (b.estado_pago === 'Cancelado') return 'badge-green';
  return 'badge-amber';
}

function badgeEntrega(estado) {
  if (estado === 'entregado_confirmado') return 'badge-green';
  if (estado === 'en_solicitud') return 'badge-amber';
  if (estado === 'rechazada') return 'badge-red';
  return 'badge-navy';
}

function etiquetaEntrega(estado) {
  return {
    pendiente_entrega: 'Pendiente de entrega',
    en_solicitud: 'En solicitud',
    entregado_confirmado: 'Entregado y confirmado',
    rechazada: 'Rechazada'
  }[estado] || estado || '-';
}

function periodoActual() {
  return fechaHoyPeru().slice(0, 7);
}

function periodoATexto(iso) {
  if (!iso) return '-';
  const [anio, mes] = String(iso).split('-');
  const meses = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Setiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const indice = Number(mes) - 1;
  return indice >= 0 && indice < 12 ? `${meses[indice]} ${anio}` : iso;
}

function periodoADia(isoMes) {
  return isoMes ? `${isoMes}-01` : null;
}

function optionHtml(value, label, selected = false) {
  return `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
}

function llenarSelect(select, opciones, placeholder = 'Seleccionar...') {
  if (!select) return;
  select.innerHTML = optionHtml('', placeholder) + opciones.join('');
}

async function cargarCatalogos() {
  const [gradosRes, alumnosRes, tarifasRes] = await Promise.all([
    supabase
      .from('grados')
      .select('id,sede_id,turno,nivel,nombre,activo')
      .eq('activo', true)
      .order('sede_id')
      .order('nivel')
      .order('nombre'),
    supabase
      .from('alumnos')
      .select('id,sede_id,grado_id,grado_id_2,turno,nombres,apellidos,nombre_apoderado,celular_apoderado,activo')
      .eq('activo', true)
      .order('apellidos')
      .order('nombres'),
    supabase
      .from('tarifas_grado')
      .select('grado_id,monto_base,monto_ambos,activo')
  ]);

  if (gradosRes.error) throw gradosRes.error;
  if (alumnosRes.error) throw alumnosRes.error;
  if (tarifasRes.error) throw tarifasRes.error;

  catalogos.grados = gradosRes.data || [];
  catalogos.alumnos = alumnosRes.data || [];
  catalogos.tarifas = new Map((tarifasRes.data || []).map((t) => [t.grado_id, t]));
}

function gradosPermitidos() {
  const sede = ctx.profile?.rol === 'admin' ? $('pb-sede')?.value : ctx.profile?.sede_id;
  return catalogos.grados.filter((g) => !sede || g.sede_id === sede);
}

function llenarSedes() {
  const select = $('pb-sede');
  if (!select) return;

  const sedes = ctx.profile?.rol === 'admin'
    ? Object.entries(SEDES_NOMBRES)
    : [[ctx.profile?.sede_id, sedeNombre(ctx.profile?.sede_id)]];

  select.innerHTML = sedes.map(([id, nombre]) => optionHtml(id, nombre)).join('');
  select.value = ctx.profile?.rol === 'admin' ? (sedes[0]?.[0] || '') : (ctx.profile?.sede_id || '');
  select.disabled = ctx.profile?.rol !== 'admin';
}

function llenarGrados() {
  const select = $('pb-grado');
  if (!select) return;

  const grados = gradosPermitidos();
  llenarSelect(
    select,
    grados.map((g) => optionHtml(
      g.id,
      `${g.nivel} - ${g.nombre} (${turnoLabel(g.turno)})`
    )),
    grados.length ? 'Seleccionar grado / ciclo...' : 'No hay grados disponibles'
  );

  llenarAlumnos();
}

function llenarAlumnos() {
  const select = $('pb-alumno');
  if (!select) return;

  const gradoId = $('pb-grado')?.value;
  // Un alumno de AMBOS turnos pertenece a dos salones y debe aparecer en ambos.
  const alumnos = catalogos.alumnos.filter(
    (a) => a.grado_id === gradoId || a.grado_id_2 === gradoId
  );

  llenarSelect(
    select,
    alumnos.map((a) => optionHtml(a.id, `${a.apellidos}, ${a.nombres}`)),
    alumnos.length ? 'Seleccionar estudiante...' : 'No hay estudiantes en este grado'
  );

  const estudiante = $('pb-estudiante');
  if (estudiante) estudiante.value = '';
  const apoderado = $('pb-apoderado');
  const celular = $('pb-celular');
  if (apoderado) apoderado.value = '';
  if (celular) celular.value = '';
  recalcularTotalesFormulario();
}

function gradoSeleccionado() {
  return catalogos.grados.find((g) => g.id === $('pb-grado')?.value) || null;
}

function alumnoSeleccionado() {
  return catalogos.alumnos.find((a) => a.id === $('pb-alumno')?.value) || null;
}

function tarifaSeleccionada() {
  const grado = gradoSeleccionado();
  return grado ? catalogos.tarifas.get(grado.id) : null;
}

function calcularBaseFormulario() {
  const tarifa = tarifaSeleccionada();
  if (!tarifa) return 0;
  const turno = $('pb-turno')?.value || gradoSeleccionado()?.turno || '';
  return Number(turno === 'AMBOS' ? (tarifa.monto_ambos ?? tarifa.monto_base) : tarifa.monto_base) || 0;
}

function recalcularTotalesFormulario() {
  const base = calcularBaseFormulario();
  const beneficio = $('pb-beneficio')?.value || 'Ninguno';
  const descuento = Math.max(0, Number($('pb-descuento')?.value || 0));
  const factor = BENEFICIOS[beneficio] ?? 0;
  const total = Math.max(0, Number((base * (1 - factor) - descuento).toFixed(2)));

  if ($('pb-base')) $('pb-base').value = base.toFixed(2);
  if ($('pb-total')) $('pb-total').value = total.toFixed(2);
  if ($('pb-pago') && Number($('pb-pago').value || 0) > total) $('pb-pago').value = total.toFixed(2);

  const pago = Math.max(0, Number($('pb-pago')?.value || 0));
  if ($('pb-cuota1')) $('pb-cuota1').value = pago.toFixed(2);
  if ($('pb-cuota2')) $('pb-cuota2').value = Math.max(0, Number((total - pago).toFixed(2))).toFixed(2);
}

// Las cuotas no se editan a mano:
//   Cuota 1 = pago inicial.
//   Cuota 2 = saldo restante (monto total - pago inicial).
function actualizarCuotas() {
  const modalidad = $('pb-modalidad')?.value;
  const wrap = $('pb-cuotas-wrap');
  if (!wrap) return;

  const dos = modalidad === 'Pago en dos cuotas';
  wrap.classList.toggle('hidden', !dos);

  if (dos) {
    const total = Number($('pb-total')?.value || 0);
    const pago = Math.max(0, Number($('pb-pago')?.value || 0));
    if ($('pb-cuota1')) $('pb-cuota1').value = pago.toFixed(2);
    if ($('pb-cuota2')) $('pb-cuota2').value = Math.max(0, Number((total - pago).toFixed(2))).toFixed(2);
    if ($('pb-cuota1-fecha') && !$('pb-cuota1-fecha').value) $('pb-cuota1-fecha').value = fechaHoyPeru();
    if ($('pb-cuota2-fecha') && !$('pb-cuota2-fecha').value) {
      const d = new Date(`${fechaHoyPeru()}T12:00:00`);
      d.setMonth(d.getMonth() + 1);
      $('pb-cuota2-fecha').value = d.toISOString().slice(0, 10);
    }
  }
}

function actualizarCodigoPago() {
  const metodo = $('pb-metodo')?.value || '';
  const wrap = $('pb-codigo-wrap');
  const input = $('pb-codigo');
  if (!wrap || !input) return;

  if (metodo === 'Yape') {
    wrap.classList.remove('hidden');
    input.maxLength = 3;
    input.inputMode = 'numeric';
    input.placeholder = 'Código Yape de 3 dígitos';
    input.value = input.value.replace(/\D/g, '').slice(0, 3);
  } else if (metodo === 'Transferencia bancaria') {
    wrap.classList.remove('hidden');
    input.maxLength = 10;
    input.inputMode = 'numeric';
    input.placeholder = 'Código de transferencia de 10 dígitos';
    input.value = input.value.replace(/\D/g, '').slice(0, 10);
  } else {
    wrap.classList.add('hidden');
    input.value = '';
  }
}

function llenarDatosAlumno() {
  const alumno = alumnoSeleccionado();
  if (!alumno) return;

  if ($('pb-estudiante')) $('pb-estudiante').value = `${alumno.apellidos}, ${alumno.nombres}`;
  if ($('pb-apoderado')) $('pb-apoderado').value = alumno.nombre_apoderado || '';
  if ($('pb-celular')) $('pb-celular').value = alumno.celular_apoderado || '';
  if (alumno.turno === 'AMBOS' && $('pb-turno')) $('pb-turno').value = 'AMBOS';
  recalcularTotalesFormulario();
  actualizarCuotas();
}

function seleccionarGrado() {
  const grado = gradoSeleccionado();
  if (!grado) return;

  if ($('pb-turno')) $('pb-turno').value = grado.turno;
  llenarAlumnos();
  recalcularTotalesFormulario();
}

function leerFormularioBoleta() {
  const grado = gradoSeleccionado();
  const alumno = alumnoSeleccionado();
  const tarifa = tarifaSeleccionada();

  if (!grado) throw new Error('Selecciona el grado / ciclo.');
  if (!alumno) throw new Error('Selecciona el estudiante.');
  if (!tarifa) throw new Error('Este grado no tiene tarifa. El Administrador debe configurarla primero.');
  if (!ctx.profile) throw new Error('No se pudo identificar al usuario de la sesión.');

  const apoderado = ($('pb-apoderado')?.value || '').trim();
  const celular = ($('pb-celular')?.value || '').trim();
  if (apoderado.length < 3) throw new Error('El nombre del apoderado es obligatorio (mínimo 3 caracteres).');
  if (!/^9[0-9]{8}$/.test(celular)) throw new Error('El celular del apoderado debe tener 9 dígitos y empezar con 9.');

  const periodo = $('pb-mes')?.value;
  if (!periodo) throw new Error('Selecciona el mes correspondiente al pago.');

  const beneficio = $('pb-beneficio')?.value || 'Ninguno';
  const descuento = Math.max(0, Number($('pb-descuento')?.value || 0));
  const motivoDescuento = ($('pb-descuento-motivo')?.value || '').trim();
  if (descuento > 0 && motivoDescuento.length < 5) {
    throw new Error('Indica el motivo del descuento adicional (mínimo 5 caracteres).');
  }

  const base = calcularBaseFormulario();
  const total = Math.max(0, Number((base * (1 - (BENEFICIOS[beneficio] ?? 0)) - descuento).toFixed(2)));
  const pago = Math.max(0, Number($('pb-pago')?.value || 0));

  if (pago > total) throw new Error('El pago inicial no puede superar el monto total.');
  if (pago > 0 && !['Efectivo', 'Yape', 'Transferencia bancaria'].includes($('pb-metodo')?.value)) {
    throw new Error('Selecciona un método de pago válido.');
  }

  const metodo = $('pb-metodo')?.value || 'Efectivo';
  const codigo = ($('pb-codigo')?.value || '').trim();
  if (pago > 0 && metodo === 'Yape' && !/^[0-9]{3}$/.test(codigo)) {
    throw new Error('El código Yape debe tener exactamente 3 dígitos.');
  }
  if (pago > 0 && metodo === 'Transferencia bancaria' && !/^[0-9]{10}$/.test(codigo)) {
    throw new Error('El código de transferencia debe tener exactamente 10 dígitos.');
  }

  const modalidad = $('pb-modalidad')?.value || 'Pago en una sola cuota';
  let cuota1Monto = null;
  let cuota1Fecha = null;
  let cuota2Monto = null;
  let cuota2Fecha = null;

  if (modalidad === 'Pago en dos cuotas') {
    cuota1Fecha = $('pb-cuota1-fecha')?.value;
    cuota2Fecha = $('pb-cuota2-fecha')?.value;

    if (!cuota1Fecha || !cuota2Fecha) throw new Error('Indica las fechas de ambas cuotas.');
    if (pago < 50) throw new Error('En el pago en dos cuotas, el pago inicial debe ser mayor o igual a S/ 50.');
    if (pago >= total) throw new Error('En el pago en dos cuotas, el pago inicial debe ser menor al monto total.');

    // El servidor calcula y valida las cuotas. Aquí se envían los mismos
    // valores para que la vista previa y la boleta coincidan.
    cuota1Monto = pago;
    cuota2Monto = Number((total - pago).toFixed(2));
  }

  const boleta = {
    numero_correlativo: 'BORRADOR',
    numero_boleta: 'BORRADOR',
    estudiante_nombre: `${alumno.apellidos}, ${alumno.nombres}`,
    apoderado_nombre: apoderado,
    apoderado_celular: celular,
    sede_id: grado.sede_id,
    sede_nombre: sedeNombre(grado.sede_id),
    ciclo_academico: grado.nombre,
    nivel: grado.nivel,
    turno: $('pb-turno')?.value || grado.turno,
    beneficio,
    monto_base: base,
    descuento_adicional_monto: descuento,
    descuento_adicional_motivo: motivoDescuento,
    monto_total: total,
    pago_realizado: pago,
    deuda_pendiente: Math.max(0, Number((total - pago).toFixed(2))),
    estado_pago: total - pago <= 0 ? 'Cancelado' : 'Pendiente',
    fecha_emision: fechaHoyPeru(),
    emitida_en: new Date().toISOString(),
    mes_correspondiente: periodoATexto(periodo),
    periodo_mes: periodoADia(periodo),
    metodo_pago_inicial: metodo,
    codigo_yape_inicial: metodo === 'Yape' ? codigo : null,
    codigo_transferencia_inicial: metodo === 'Transferencia bancaria' ? codigo : null,
    modalidad_pago: modalidad,
    cuota1_monto: modalidad === 'Pago en dos cuotas' ? cuota1Monto : total,
    cuota1_fecha: modalidad === 'Pago en dos cuotas' ? cuota1Fecha : fechaHoyPeru(),
    cuota2_monto: modalidad === 'Pago en dos cuotas' ? cuota2Monto : null,
    cuota2_fecha: modalidad === 'Pago en dos cuotas' ? cuota2Fecha : null,
    registrado_por_nombre: `${ctx.profile.nombres} ${ctx.profile.apellidos}`,
    registrado_por_rol: ctx.profile.rol,
    anulada: false
  };

  return {
    boleta,
    rpc: {
      p_alumno_id: alumno.id,
      p_grado_id: grado.id,
      p_turno: boleta.turno,
      p_periodo_mes: periodoADia(periodo),
      p_beneficio: beneficio,
      p_descuento_adicional_monto: descuento,
      p_descuento_adicional_motivo: motivoDescuento || null,
      p_pago_realizado: pago,
      p_metodo_pago: metodo,
      p_codigo_pago: codigo || null,
      p_modalidad_pago: modalidad,
      p_cuota1_monto: cuota1Monto,
      p_cuota1_fecha: cuota1Fecha,
      p_cuota2_monto: cuota2Monto,
      p_cuota2_fecha: cuota2Fecha,
      p_apoderado_nombre: apoderado,
      p_apoderado_celular: celular
    }
  };
}

function mostrarErrorFormulario(mensaje) {
  const box = $('pb-error');
  if (!box) return;
  if (!mensaje) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = mensaje;
  box.classList.remove('hidden');
}

async function previsualizarBoleta() {
  try {
    mostrarErrorFormulario('');
    const { boleta } = leerFormularioBoleta();
    await generarPdfBoleta({ boleta, pagos: [], borrador: true }, ctx.abrirVisorPdf);
  } catch (error) {
    mostrarErrorFormulario(errorMsg(error));
  }
}

async function emitirBoleta() {
  const boton = $('btn-pb-emit');
  try {
    mostrarErrorFormulario('');
    const { rpc } = leerFormularioBoleta();
    if (boton) {
      boton.disabled = true;
      boton.textContent = 'Emitiendo...';
    }

    const { data, error } = await supabase.rpc('emitir_boleta', rpc);
    if (error) throw error;

    toast(`Boleta ${data?.numero_boleta || ''} emitida correctamente.`);
    if ($('pb-pago')) $('pb-pago').value = '0.00';
    if ($('pb-descuento')) $('pb-descuento').value = '0';
    if ($('pb-descuento-motivo')) $('pb-descuento-motivo').value = '';
    if ($('pb-codigo')) $('pb-codigo').value = '';
    recalcularTotalesFormulario();
    actualizarCuotas();

    await Promise.all([cargarHistorial(), cargarPendientes(), cargarEntregas()]);

    if (data?.id) {
      await verPdfBoleta(data.id);
    }
  } catch (error) {
    mostrarErrorFormulario(errorMsg(error));
  } finally {
    if (boton) {
      boton.disabled = false;
      boton.textContent = 'Emitir boleta';
    }
  }
}

function renderHistorial() {
  const tbody = $('ph-tbody');
  if (!tbody) return;

  const buscar = ($('ph-buscar')?.value || '').toLowerCase().trim();
  const sede = $('ph-sede')?.value || '';
  const ciclo = $('ph-ciclo')?.value || '';
  const estado = $('ph-estado')?.value || '';
  const desde = $('ph-desde')?.value || '';
  const hasta = $('ph-hasta')?.value || '';
  const mes = $('ph-mes')?.value || '';
  const montoMin = Number($('ph-min')?.value || 0);
  const montoMaxValor = $('ph-max')?.value;
  const montoMax = montoMaxValor === '' || montoMaxValor == null ? null : Number(montoMaxValor);
  const entregaFiltro = $('ph-entrega')?.value || '';

  const filas = historialCache.filter((b) => {
    if (buscar) {
      const texto = `${b.numero_boleta} ${b.estudiante_nombre} ${b.apoderado_nombre}`.toLowerCase();
      if (!texto.includes(buscar)) return false;
    }
    if (sede && b.sede_id !== sede) return false;
    if (ciclo && b.ciclo_academico !== ciclo) return false;
    if (estado && estadoBoleta(b) !== estado) return false;
    if (desde && b.fecha_emision < desde) return false;
    if (hasta && b.fecha_emision > hasta) return false;
    if (mes && String(b.periodo_mes || '').slice(0, 7) !== mes) return false;
    if (montoMin > 0 && Number(b.monto_total || 0) < montoMin) return false;
    if (montoMax != null && !Number.isNaN(montoMax) && Number(b.monto_total || 0) > montoMax) return false;
    // Una boleta anulada no tiene dinero operativo pendiente de entrega.
    if (entregaFiltro && b.anulada) return false;
    if (entregaFiltro === 'pendiente' && Number(b.pendiente_entrega || 0) <= 0) return false;
    if (entregaFiltro === 'en_solicitud' && Number(b.total_en_solicitud || 0) <= 0) return false;
    if (entregaFiltro === 'entregado' && Number(b.pendiente_entrega || 0) > 0) return false;
    return true;
  });

  if (!filas.length) {
    tbody.innerHTML = '<tr><td colspan="12" class="empty-cell">No se encontraron boletas con esos filtros.</td></tr>';
  } else {
    tbody.innerHTML = filas.map((b) => {
      // Las boletas anuladas no generan deuda: se anulan sin impacto financiero.
      const deuda = b.anulada ? 0 : Number(b.deuda_calculada ?? b.deuda_pendiente ?? 0);
      const deudaTexto = b.anulada ? '—' : money(deuda);
      const enRevision = solicitudesPendientes.has(b.id);
      const acciones = [
        `<button class="btn btn-sm btn-outline" data-ph-pdf="${b.id}">PDF</button>`
      ];

      if (!b.anulada && deuda > 0) {
        acciones.push(`<button class="btn btn-sm btn-navy" data-ph-pago="${b.id}">Registrar pago</button>`);
        acciones.push(`<button class="btn btn-sm btn-gold" data-ph-cancelar="${b.id}">Cancelar deuda</button>`);
      }

      if (!b.anulada && enRevision) {
        acciones.push('<span class="badge badge-amber">Anulación en revisión</span>');
      } else if (!b.anulada && ctx.profile?.rol === 'admin') {
        acciones.push(`<button class="btn btn-sm btn-danger-outline" data-ph-anular="${b.id}">Anular</button>`);
      } else if (!b.anulada) {
        acciones.push(`<button class="btn btn-sm btn-danger-outline" data-ph-solicitar="${b.id}">Solicitar anulación</button>`);
      }

      return `
        <tr>
          <td><strong>${esc(b.numero_boleta)}</strong></td>
          <td>${esc(formatearFechaLatam(b.fecha_emision))}</td>
          <td>${esc(b.estudiante_nombre)}</td>
          <td>${esc(b.apoderado_nombre)}</td>
          <td>${esc(sedeNombre(b.sede_id))}</td>
          <td>${esc(b.ciclo_academico)}</td>
          <td>${esc(b.mes_correspondiente || '')}</td>
          <td class="text-right">${money(b.monto_total)}</td>
          <td class="text-right">${money(b.pago_realizado)}</td>
          <td class="text-right">${deudaTexto}</td>
          <td><span class="badge ${badgeEstado(b)}">${esc(estadoBoleta(b))}</span></td>
          <td><div class="acciones-tabla">${acciones.join('')}</div></td>
        </tr>
      `;
    }).join('');
  }

  const activas = filas.filter((b) => !b.anulada);
  const sufijoParcial = historialCompleto ? '' : ` · Mostrando las últimas ${historialCache.length.toLocaleString('es-PE')} boletas (resultados parciales)`;
  $('ph-resumen').textContent = `${filas.length} boleta(s) · ${activas.length} activa(s) · Deuda: ${money(activas.reduce((s, b) => s + Number(b.deuda_calculada ?? b.deuda_pendiente ?? 0), 0))}${sufijoParcial}`;

  document.querySelectorAll('[data-ph-pdf]').forEach((btn) => {
    btn.addEventListener('click', () => verPdfBoleta(btn.dataset.phPdf));
  });
  document.querySelectorAll('[data-ph-pago]').forEach((btn) => {
    btn.addEventListener('click', () => abrirPagoPorBoleta(btn.dataset.phPago, false));
  });
  document.querySelectorAll('[data-ph-cancelar]').forEach((btn) => {
    btn.addEventListener('click', () => abrirPagoPorBoleta(btn.dataset.phCancelar, true));
  });
  document.querySelectorAll('[data-ph-anular]').forEach((btn) => {
    btn.addEventListener('click', () => abrirModalAnulacion(btn.dataset.phAnular, true));
  });
  document.querySelectorAll('[data-ph-solicitar]').forEach((btn) => {
    btn.addEventListener('click', () => abrirModalAnulacion(btn.dataset.phSolicitar, false));
  });
}

async function cargarHistorial() {
  try {
    const [boletasRes, solicitudesRes] = await Promise.all([
      consultarEnBloques(() =>
        supabase
          .from('vw_boletas_estado')
          .select('*', { count: 'exact' })
          .eq('eliminada', false)
          .order('fecha_emision', { ascending: false })
          .order('numero_correlativo', { ascending: false })
      ),
      consultarEnBloques(() =>
        supabase
          .from('solicitudes_eliminacion_boleta')
          .select('boleta_id', { count: 'exact' })
          .eq('estado', 'pendiente')
      )
    ]);

    historialCache = boletasRes.filas;
    historialCompleto = boletasRes.completo;
    solicitudesPendientes = new Set(solicitudesRes.filas.map((s) => s.boleta_id));
    renderHistorial();
  } catch (error) {
    toast(`No se pudo cargar el historial: ${errorMsg(error)}`);
  }
}

async function verPdfBoleta(id) {
  try {
    const [{ data: boleta, error: errB }, { data: pagos, error: errP }] = await Promise.all([
      supabase.from('vw_boletas_estado').select('*').eq('id', id).single(),
      supabase.from('boleta_pagos').select('*').eq('boleta_id', id).order('numero_abono')
    ]);

    if (errB) throw errB;
    if (errP) throw errP;

    await generarPdfBoleta({ boleta, pagos: pagos || [], borrador: false }, ctx.abrirVisorPdf);
  } catch (error) {
    toast(`No se pudo generar el PDF: ${error.message}`);
  }
}

function crearModal(html) {
  const existente = $('modal-pagos-dinamico');
  if (existente) existente.remove();

  const wrapper = document.createElement('div');
  wrapper.id = 'modal-pagos-dinamico';
  wrapper.className = 'modal-backdrop';
  wrapper.setAttribute('role', 'dialog');
  wrapper.setAttribute('aria-modal', 'true');
  wrapper.innerHTML = `<div class="modal-box">${html}</div>`;
  document.body.appendChild(wrapper);

  wrapper.querySelectorAll('[data-pagos-close]').forEach((btn) => {
    btn.addEventListener('click', () => wrapper.remove());
  });

  return wrapper;
}

function boletaPorId(id) {
  return historialCache.find((b) => b.id === id)
    || finanzasCache.find((b) => b.id === id)
    || pendientesCache.find((b) => b.boleta_id === id)
    || null;
}

async function abrirPagoPorBoleta(id, cancelarDeuda) {
  try {
    const { data: boleta, error } = await supabase
      .from('vw_boletas_estado')
      .select('*')
      .eq('id', id)
      .single();

    if (error) throw error;
    if (boleta.anulada) throw new Error('La boleta está anulada.');
    if (Number(boleta.deuda_calculada ?? boleta.deuda_pendiente) <= 0) {
      throw new Error('La boleta ya no tiene deuda pendiente.');
    }

    abrirModalPago(boleta, cancelarDeuda);
  } catch (error) {
    toast(errorMsg(error));
  }
}

function abrirModalPago(boleta, cancelarDeuda = false) {
  const deuda = Number(boleta.deuda_calculada ?? boleta.deuda_pendiente ?? 0);
  const modal = crearModal(`
    <div class="modal-header">
      <div>
        <h3>Registrar pago</h3>
        <p class="muted">${esc(boleta.numero_boleta)} · ${esc(boleta.estudiante_nombre)}</p>
      </div>
      <button type="button" class="modal-close" data-pagos-close>&times;</button>
    </div>
    <div class="filters-grid" style="margin-bottom: 12px;">
      <div class="kpi-card"><span class="kpi-label">Monto total</span><span class="kpi-value" style="font-size:1.2rem;">${money(boleta.monto_total)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Pagado</span><span class="kpi-value" style="font-size:1.2rem;color:var(--green);">${money(boleta.pago_realizado)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Deuda</span><span class="kpi-value" style="font-size:1.2rem;color:var(--red);">${money(deuda)}</span></div>
    </div>
    <form id="form-modal-pago" class="form-stack">
      <div class="form-group">
        <label>Monto a pagar (S/) *</label>
        <input type="number" id="mp-monto" min="0.01" max="${deuda.toFixed(2)}" step="0.01" value="${cancelarDeuda ? deuda.toFixed(2) : ''}" placeholder="0.00" ${cancelarDeuda ? 'readonly' : ''} required />
        ${cancelarDeuda ? '<small class="muted">El monto está fijado a la deuda pendiente. No se puede pagar menos ni más.</small>' : ''}
      </div>
      <div class="form-group">
        <label>Método de pago *</label>
        <select id="mp-metodo" required>
          <option value="Efectivo">Efectivo</option>
          <option value="Yape">Yape</option>
          <option value="Transferencia bancaria">Transferencia bancaria</option>
        </select>
      </div>
      <div class="form-group hidden" id="mp-codigo-wrap">
        <label id="mp-codigo-label">Código de seguridad *</label>
        <input type="text" id="mp-codigo" inputmode="numeric" />
      </div>
      <div class="form-group">
        <label>Fecha de pago</label>
        <input type="date" id="mp-fecha" value="${fechaHoyPeru()}" readonly />
      </div>
      <div id="mp-error" class="alert alert-error hidden"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-pagos-close>Cancelar</button>
        <button type="submit" id="mp-submit" class="btn btn-primary">${cancelarDeuda ? 'Cancelar deuda completa' : 'Registrar pago'}</button>
      </div>
    </form>
  `);

  const metodo = modal.querySelector('#mp-metodo');
  const codigoWrap = modal.querySelector('#mp-codigo-wrap');
  const codigo = modal.querySelector('#mp-codigo');
  const labelCodigo = modal.querySelector('#mp-codigo-label');

  const actualizarCodigo = () => {
    const valor = metodo.value;
    if (valor === 'Yape') {
      codigoWrap.classList.remove('hidden');
      codigo.maxLength = 3;
      codigo.placeholder = '3 dígitos';
      labelCodigo.textContent = 'Código Yape (3 dígitos) *';
      codigo.value = codigo.value.replace(/\D/g, '').slice(0, 3);
    } else if (valor === 'Transferencia bancaria') {
      codigoWrap.classList.remove('hidden');
      codigo.maxLength = 10;
      codigo.placeholder = '10 dígitos';
      labelCodigo.textContent = 'Código de transferencia (10 dígitos) *';
      codigo.value = codigo.value.replace(/\D/g, '').slice(0, 10);
    } else {
      codigoWrap.classList.add('hidden');
      codigo.value = '';
    }
  };

  metodo.addEventListener('change', actualizarCodigo);
  actualizarCodigo();

  modal.querySelector('#form-modal-pago').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = modal.querySelector('#mp-error');
    const boton = modal.querySelector('#mp-submit');
    errorBox.classList.add('hidden');

    const monto = Number(modal.querySelector('#mp-monto').value || 0);
    const metodoPago = metodo.value;
    const codigoPago = codigo.value.trim();

    try {
      if (monto <= 0 || monto > deuda) throw new Error('El monto debe ser mayor a 0 y no superar la deuda.');
      if (cancelarDeuda && Math.abs(monto - deuda) > 0.01) {
        throw new Error('Para cancelar la deuda, el monto debe ser exactamente la deuda pendiente.');
      }
      if (metodoPago === 'Yape' && !/^[0-9]{3}$/.test(codigoPago)) throw new Error('El código Yape debe tener 3 dígitos.');
      if (metodoPago === 'Transferencia bancaria' && !/^[0-9]{10}$/.test(codigoPago)) throw new Error('El código de transferencia debe tener 10 dígitos.');

      boton.disabled = true;
      boton.textContent = 'Guardando...';

      const rpc = cancelarDeuda
        ? supabase.rpc('cancelar_deuda_boleta', {
            p_boleta_id: boleta.id,
            p_metodo_pago: metodoPago,
            p_codigo_pago: codigoPago || null
          })
        : supabase.rpc('registrar_pago', {
            p_boleta_id: boleta.id,
            p_monto: monto,
            p_metodo_pago: metodoPago,
            p_codigo_pago: codigoPago || null,
            p_fecha_pago: fechaHoyPeru()
          });

      const { error } = await rpc;
      if (error) throw error;

      modal.remove();
      toast(cancelarDeuda ? 'Deuda cancelada correctamente.' : 'Pago registrado correctamente.');
      await Promise.all([cargarHistorial(), cargarPendientes(), cargarEntregas()]);
    } catch (error) {
      errorBox.textContent = errorMsg(error);
      errorBox.classList.remove('hidden');
      boton.disabled = false;
      boton.textContent = cancelarDeuda ? 'Cancelar deuda completa' : 'Registrar pago';
    }
  });
}

function abrirModalAnulacion(id, directoAdmin) {
  const boleta = boletaPorId(id);
  const modal = crearModal(`
    <div class="modal-header">
      <div>
        <h3>${directoAdmin ? 'Anular boleta' : 'Solicitar anulación'}</h3>
        <p class="muted">${esc(boleta?.numero_boleta || '')} · ${esc(boleta?.estudiante_nombre || '')}</p>
      </div>
      <button type="button" class="modal-close" data-pagos-close>&times;</button>
    </div>
    <p class="muted" style="margin-bottom: 12px;">
      La boleta no se borra: queda en el historial con estado ANULADA. No suma en recaudado, deuda ni dinero pendiente de entregar.
      Si tenía pagos, el dinero cobrado se traslada al apartado <strong>Devoluciones</strong> para registrarlo cuando se devuelva al apoderado.
    </p>
    <form id="form-modal-anular" class="form-stack">
      <div class="form-group">
        <label>Motivo *</label>
        <textarea id="ma-motivo" rows="3" minlength="5" required placeholder="Explica el motivo de la anulación"></textarea>
      </div>
      <div id="ma-error" class="alert alert-error hidden"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-pagos-close>Cancelar</button>
        <button type="submit" class="btn btn-danger-outline">${directoAdmin ? 'Anular boleta' : 'Enviar solicitud'}</button>
      </div>
    </form>
  `);

  modal.querySelector('#form-modal-anular').addEventListener('submit', async (event) => {
    event.preventDefault();
    const motivo = modal.querySelector('#ma-motivo').value.trim();
    const errorBox = modal.querySelector('#ma-error');

    try {
      if (motivo.length < 5) throw new Error('El motivo debe tener al menos 5 caracteres.');

      const { error } = directoAdmin
        ? await supabase.rpc('anular_boleta', { p_boleta_id: id, p_motivo: motivo })
        : await supabase.rpc('solicitar_eliminacion_boleta', { p_boleta_id: id, p_motivo: motivo });

      if (error) throw error;

      modal.remove();
      toast(directoAdmin ? 'Boleta anulada.' : 'Solicitud enviada al Administrador.');
      await Promise.all([cargarHistorial(), cargarPendientes(), cargarEntregas()]);
      if (directoAdmin) await cargarDevoluciones();
    } catch (error) {
      errorBox.textContent = errorMsg(error);
      errorBox.classList.remove('hidden');
    }
  });
}

let pendientesCache = [];

function renderPendientes() {
  const tbody = $('pp-tbody');
  if (!tbody) return;

  const buscar = ($('pp-buscar')?.value || '').toLowerCase().trim();
  const filas = pendientesCache.filter((p) => {
    if (!buscar) return true;
    return `${p.numero_boleta} ${p.estudiante_nombre}`.toLowerCase().includes(buscar);
  });

  if (!filas.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">No hay pagos pendientes de entrega.</td></tr>';
  } else {
    tbody.innerHTML = filas.map((p) => `
      <tr>
        <td><strong>${esc(p.numero_boleta)}</strong>${p.anulada ? ' <span class="badge badge-red">ANULADA</span>' : ''}</td>
        <td>${esc(p.estudiante_nombre)}</td>
        <td>${esc(formatearFechaLatam(p.fecha_pago))}</td>
        <td class="text-right">${money(p.monto)}</td>
        <td class="text-right">${money(p.monto_entregado)}</td>
        <td class="text-right">${money(p.monto_en_solicitud)}</td>
        <td class="text-right"><strong>${money(p.por_entregar)}</strong></td>
        <td>${esc(p.metodo_pago)}</td>
        <td>${esc(p.cobrado_por_nombre || '-')}</td>
        <td><span class="badge ${badgeEntrega(p.estado_entrega)}">${esc(etiquetaEntrega(p.estado_entrega))}</span></td>
      </tr>
    `).join('');
  }

  const total = filas.reduce((s, p) => s + Number(p.por_entregar || 0), 0);
  if ($('pp-resumen')) {
    const sufijoParcial = pendientesCompleto ? '' : ' · Resultados parciales';
    $('pp-resumen').textContent = `${filas.length} pago(s) · Pendiente de entregar: ${money(total)}${sufijoParcial}`;
  }
}

async function cargarPendientes() {
  try {
    const resultado = await consultarEnBloques(() =>
      supabase
        .from('vw_pagos_pendientes_entrega')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .order('pago_id', { ascending: false })
    );

    pendientesCache = resultado.filas;
    pendientesCompleto = resultado.completo;
    renderPendientes();
  } catch (error) {
    toast(`No se pudieron cargar los pagos pendientes: ${errorMsg(error)}`);
  }
}

function renderEntregas() {
  const tbody = $('pe-tbody');
  if (!tbody) return;

  const propios = entregaCache.filter((p) => p.cobrado_por === ctx.profile?.id);
  if (!propios.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No tienes dinero pendiente de entregar.</td></tr>';
    if ($('pe-total')) $('pe-total').textContent = money(0);
    return;
  }

  tbody.innerHTML = propios.map((p) => `
    <tr>
      <td><input type="checkbox" class="pe-check" data-pago-id="${p.pago_id}" data-por-entregar="${Number(p.por_entregar || 0).toFixed(2)}" /></td>
      <td><strong>${esc(p.numero_boleta)}</strong></td>
      <td>${esc(p.estudiante_nombre)}</td>
      <td>${esc(formatearFechaLatam(p.fecha_pago))}</td>
      <td class="text-right">${money(p.monto)}</td>
      <td class="text-right">${money(p.monto_entregado)}</td>
      <td class="text-right"><strong>${money(p.por_entregar)}</strong></td>
      <td><span class="badge ${badgeEntrega(p.estado_entrega)}">${esc(etiquetaEntrega(p.estado_entrega))}</span></td>
    </tr>
  `).join('');

  const actualizarTotal = () => {
    let total = 0;
    tbody.querySelectorAll('.pe-check:checked').forEach((check) => {
      total += Number(check.dataset.porEntregar || 0);
    });
    if ($('pe-total')) $('pe-total').textContent = money(total);
  };

  tbody.querySelectorAll('.pe-check').forEach((el) => {
    el.addEventListener('change', actualizarTotal);
  });

  actualizarTotal();
}

async function cargarEntregas() {
  try {
    const resultado = await consultarEnBloques(() =>
      supabase
        .from('vw_pagos_pendientes_entrega')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .order('pago_id', { ascending: false })
    );

    entregaCache = resultado.filas;
    renderEntregas();
    await cargarHistorialEntregas();
  } catch (error) {
    toast(`No se pudo cargar el dinero por entregar: ${errorMsg(error)}`);
  }
}

async function cargarHistorialEntregas() {
  const contenedor = $('pe-historial');
  if (!contenedor) return;

  const { data, error } = await supabase
    .from('entregas_dinero')
    .select('*, entrega_dinero_detalles(*)')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    contenedor.innerHTML = `<p class="muted">No se pudo cargar el historial: ${esc(error.message)}</p>`;
    return;
  }

  const filas = (data || []).filter((e) => e.usuario_id === ctx.profile?.id || ctx.profile?.rol === 'admin');
  if (!filas.length) {
    contenedor.innerHTML = '<p class="muted">Aún no hay solicitudes de entrega.</p>';
    return;
  }

  contenedor.innerHTML = `
    <div class="table-responsive">
      <table class="data-table">
        <thead>
          <tr><th>Fecha</th><th>Monto</th><th>Boletas</th><th>Estado</th><th>Revisado por</th><th>Motivo rechazo</th></tr>
        </thead>
        <tbody>
          ${filas.map((e) => `
            <tr>
              <td>${esc(formatearFechaLatam(e.created_at))}</td>
              <td class="text-right">${money(e.monto_total)}</td>
              <td>${esc(e.cantidad_boletas)}</td>
              <td><span class="badge ${e.estado === 'aceptada' ? 'badge-green' : e.estado === 'rechazada' ? 'badge-red' : 'badge-amber'}">${esc(e.estado.toUpperCase())}</span></td>
              <td>${esc(e.revisado_por_nombre || '-')}</td>
              <td>${esc(e.motivo_rechazo || '-')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

async function solicitarEntrega() {
  const tbody = $('pe-tbody');
  if (!tbody) return;

  const items = [];
  tbody.querySelectorAll('.pe-check:checked').forEach((check) => {
    const monto = Number(check.dataset.porEntregar || 0);
    if (monto > 0) items.push({ pago_id: check.dataset.pagoId, monto });
  });

  if (!items.length) throw new Error('Selecciona al menos un pago pendiente de entrega.');

  const { error } = await supabase.rpc('solicitar_entrega_dinero', {
    p_items: items,
    p_observacion: ($('pe-observacion')?.value || '').trim() || null
  });

  if (error) throw error;

  if ($('pe-observacion')) $('pe-observacion').value = '';
  toast('Solicitud de entrega enviada al Administrador.');
  await cargarEntregas();
  await cargarPendientes();
}

function renderFormularioPagos() {
  const root = $('pagos-root');
  if (!root) return;

  const esAdmin = ctx.profile?.rol === 'admin';

  root.innerHTML = `
    <div class="card">
      <div class="card-header-flex">
        <div>
          <h2>Boletas y Cobranzas</h2>
          <p class="muted">Emite boletas, registra abonos y controla el dinero por entregar al dueño.</p>
        </div>
        <span class="badge badge-gold">${esc(ctx.profile?.rol?.toUpperCase() || '')}</span>
      </div>
      <div class="pagos-subnav" id="pagos-subnav">
        <button type="button" class="pagos-subtab active" data-pagos-tab="registrar">Registrar boleta</button>
        <button type="button" class="pagos-subtab" data-pagos-tab="historial">Historial</button>
        <button type="button" class="pagos-subtab" data-pagos-tab="pendientes">Pagos pendientes</button>
        ${esAdmin ? '' : '<button type="button" class="pagos-subtab" data-pagos-tab="entregar">Entregar dinero</button>'}
      </div>
    </div>

    <div id="pagos-panel-registrar" class="pagos-panel">
      <div class="card" style="margin-top: 14px;">
        <div class="card-header-flex">
          <div>
            <h2>Nueva boleta</h2>
            <p class="muted">El número, la fecha y la hora se asignan automáticamente al emitir.</p>
          </div>
        </div>

        <div class="filters-grid">
          <div class="form-group">
            <label for="pb-sede">Campus *</label>
            <select id="pb-sede"></select>
          </div>
          <div class="form-group">
            <label for="pb-grado">Ciclo académico / Grado *</label>
            <select id="pb-grado"></select>
          </div>
          <div class="form-group">
            <label for="pb-alumno">Estudiante *</label>
            <select id="pb-alumno"></select>
          </div>
          <div class="form-group">
            <label for="pb-turno">Turno *</label>
            <select id="pb-turno">
              <option value="MAÑANA">Mañana</option>
              <option value="TARDE">Tarde</option>
              <option value="AMBOS">Ambos turnos</option>
            </select>
          </div>
        </div>

        <div class="filters-grid">
          <div class="form-group">
            <label for="pb-estudiante">Estudiante</label>
            <input type="text" id="pb-estudiante" readonly />
          </div>
          <div class="form-group">
            <label for="pb-apoderado">Apoderado *</label>
            <input type="text" id="pb-apoderado" placeholder="Nombre completo del apoderado" required />
          </div>
          <div class="form-group">
            <label for="pb-celular">Celular del apoderado *</label>
            <input type="tel" id="pb-celular" maxlength="9" inputmode="numeric" placeholder="9 dígitos" required />
          </div>
          <div class="form-group">
            <label for="pb-mes">Mes correspondiente al pago *</label>
            <input type="month" id="pb-mes" value="${periodoActual()}" required />
          </div>
        </div>

        <div class="filters-grid">
          <div class="form-group">
            <label for="pb-beneficio">Beneficio *</label>
            <select id="pb-beneficio">
              <option value="Ninguno">Ninguno</option>
              <option value="Cuarta beca">Cuarta beca (25%)</option>
              <option value="Media beca">Media beca (50%)</option>
              <option value="Beca integral">Beca integral (75%)</option>
            </select>
          </div>
          <div class="form-group">
            <label for="pb-descuento">Descuento adicional (S/)</label>
            <input type="number" id="pb-descuento" min="0" step="0.01" value="0" />
          </div>
          <div class="form-group">
            <label for="pb-descuento-motivo">Motivo del descuento adicional</label>
            <input type="text" id="pb-descuento-motivo" placeholder="Obligatorio si el descuento es mayor a 0" />
          </div>
          <div class="form-group">
            <label for="pb-base">Monto base del grado</label>
            <input type="text" id="pb-base" readonly value="0.00" />
          </div>
          <div class="form-group">
            <label for="pb-total">Monto total</label>
            <input type="text" id="pb-total" readonly value="0.00" />
          </div>
        </div>

        <div class="filters-grid">
          <div class="form-group">
            <label for="pb-pago">Pago inicial (S/)</label>
            <input type="number" id="pb-pago" min="0" step="0.01" value="0" />
            <small class="muted">En dos cuotas: mínimo S/ 50 y menor al monto total.</small>
          </div>
          <div class="form-group">
            <label for="pb-metodo">Método de pago *</label>
            <select id="pb-metodo">
              <option value="Efectivo">Efectivo</option>
              <option value="Yape">Yape</option>
              <option value="Transferencia bancaria">Transferencia bancaria</option>
            </select>
          </div>
          <div class="form-group hidden" id="pb-codigo-wrap">
            <label for="pb-codigo" id="pb-codigo-label">Código de seguridad *</label>
            <input type="text" id="pb-codigo" inputmode="numeric" />
          </div>
          <div class="form-group">
            <label for="pb-modalidad">Modalidad de pago *</label>
            <select id="pb-modalidad">
              <option value="Pago en una sola cuota">Pago en una sola cuota</option>
              <option value="Pago en dos cuotas">Pago en dos cuotas</option>
            </select>
          </div>
        </div>

        <div class="filters-grid hidden" id="pb-cuotas-wrap">
          <div class="form-group">
            <label for="pb-cuota1">Cuota 1 (S/) = pago inicial</label>
            <input type="number" id="pb-cuota1" min="0" step="0.01" readonly />
          </div>
          <div class="form-group">
            <label for="pb-cuota1-fecha">Fecha cuota 1</label>
            <input type="date" id="pb-cuota1-fecha" />
          </div>
          <div class="form-group">
            <label for="pb-cuota2">Cuota 2 (S/) = saldo restante</label>
            <input type="number" id="pb-cuota2" min="0" step="0.01" readonly />
          </div>
          <div class="form-group">
            <label for="pb-cuota2-fecha">Fecha cuota 2</label>
            <input type="date" id="pb-cuota2-fecha" />
          </div>
        </div>

        <div class="form-group">
          <label>Registrado por</label>
          <input type="text" value="${esc(`${ctx.profile?.nombres || ''} ${ctx.profile?.apellidos || ''} (${ctx.profile?.rol || ''})`)}" readonly />
        </div>

        <div id="pb-error" class="alert alert-error hidden"></div>

        <div class="modal-actions" style="justify-content: flex-start; margin-top: 14px; flex-wrap: wrap;">
          <button type="button" id="btn-pb-preview" class="btn btn-outline">Vista previa (borrador)</button>
          <button type="button" id="btn-pb-emit" class="btn btn-primary">Emitir boleta</button>
        </div>
      </div>
    </div>

    <div id="pagos-panel-historial" class="pagos-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <div class="card-header-flex">
          <div><h2>Historial de boletas</h2><p id="ph-resumen" class="muted"></p></div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-ph-refresh">Actualizar</button>
        </div>
        <div class="filters-grid">
          <div class="form-group"><label>Buscar</label><input type="search" id="ph-buscar" placeholder="Número, estudiante o apoderado" /></div>
          <div class="form-group"><label>Sede</label><select id="ph-sede"><option value="">Todas</option></select></div>
          <div class="form-group"><label>Ciclo</label><select id="ph-ciclo"><option value="">Todos</option></select></div>
          <div class="form-group"><label>Mes</label><input type="month" id="ph-mes" /></div>
          <div class="form-group"><label>Estado</label><select id="ph-estado"><option value="">Todos</option><option value="Pendiente">Pendiente</option><option value="Cancelado">Cancelado</option><option value="ANULADA">Anulada</option></select></div>
          <div class="form-group"><label>Desde</label><input type="date" id="ph-desde" /></div>
          <div class="form-group"><label>Hasta</label><input type="date" id="ph-hasta" /></div>
          <div class="form-group"><label>Monto total desde (S/)</label><input type="number" id="ph-min" min="0" step="0.01" /></div>
          <div class="form-group"><label>Monto total hasta (S/)</label><input type="number" id="ph-max" min="0" step="0.01" /></div>
          <div class="form-group"><label>Dinero cobrado</label><select id="ph-entrega"><option value="">Todos</option><option value="pendiente">Con pendiente de entregar</option><option value="en_solicitud">En solicitud de entrega</option><option value="entregado">Entregado y confirmado</option></select></div>
        </div>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr><th>Número</th><th>Fecha</th><th>Estudiante</th><th>Apoderado</th><th>Campus</th><th>Ciclo</th><th>Mes</th><th>Total</th><th>Pagado</th><th>Deuda</th><th>Estado</th><th>Acciones</th></tr>
            </thead>
            <tbody id="ph-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div id="pagos-panel-pendientes" class="pagos-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <div class="card-header-flex">
          <div><h2>Pagos pendientes de entrega</h2><p id="pp-resumen" class="muted"></p></div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-pp-refresh">Actualizar</button>
        </div>
        <div class="filters-grid">
          <div class="form-group"><label>Buscar</label><input type="search" id="pp-buscar" placeholder="Boleta o estudiante" /></div>
        </div>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr><th>Boleta</th><th>Estudiante</th><th>Fecha pago</th><th>Monto</th><th>Entregado</th><th>En solicitud</th><th>Por entregar</th><th>Método</th><th>Cobrado por</th><th>Estado</th></tr>
            </thead>
            <tbody id="pp-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    ${esAdmin ? '' : `
      <div id="pagos-panel-entregar" class="pagos-panel hidden">
        <div class="card" style="margin-top: 14px;">
          <div class="card-header-flex">
            <div><h2>Entregar dinero al dueño</h2><p class="muted">Marca las boletas a entregar. El monto de cada boleta es fijo: es su pendiente exacto.</p></div>
            <button type="button" class="btn btn-outline btn-sm" id="btn-pe-refresh">Actualizar</button>
          </div>
          <div class="table-responsive">
            <table class="data-table">
              <thead>
                <tr><th></th><th>Boleta</th><th>Estudiante</th><th>Fecha pago</th><th>Monto</th><th>Entregado</th><th>Por entregar</th><th>Estado</th></tr>
              </thead>
              <tbody id="pe-tbody"></tbody>
            </table>
          </div>
          <div class="filters-grid" style="margin-top: 12px;">
            <div class="form-group">
              <label>Total seleccionado</label>
              <input type="text" id="pe-total" readonly value="S/ 0.00" />
            </div>
            <div class="form-group">
              <label>Observación (opcional)</label>
              <input type="text" id="pe-observacion" placeholder="Ej. entrega parcial en efectivo" />
            </div>
          </div>
          <div class="modal-actions" style="justify-content: flex-start;">
            <button type="button" id="btn-pe-solicitar" class="btn btn-primary">Solicitar entrega</button>
          </div>
          <div style="margin-top: 20px;">
            <h3 style="font-size: 1rem; color: var(--navy); margin-bottom: 8px;">Mis solicitudes de entrega</h3>
            <div id="pe-historial"></div>
          </div>
        </div>
      </div>
    `}
  `;

  // Sub-tabs
  root.querySelectorAll('[data-pagos-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('[data-pagos-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      root.querySelectorAll('.pagos-panel').forEach((panel) => panel.classList.add('hidden'));
      const panel = $(`pagos-panel-${btn.dataset.pagosTab}`);
      if (panel) panel.classList.remove('hidden');
    });
  });

  // Catálogos y formulario
  llenarSedes();
  llenarGrados();

  $('pb-sede')?.addEventListener('change', () => {
    llenarGrados();
  });

  $('pb-grado')?.addEventListener('change', seleccionarGrado);
  $('pb-alumno')?.addEventListener('change', llenarDatosAlumno);

  ['pb-turno', 'pb-beneficio', 'pb-descuento'].forEach((id) => {
    $(id)?.addEventListener('input', recalcularTotalesFormulario);
    $(id)?.addEventListener('change', recalcularTotalesFormulario);
  });

  $('pb-pago')?.addEventListener('input', () => {
    recalcularTotalesFormulario();
    actualizarCuotas();
  });
  $('pb-pago')?.addEventListener('change', () => {
    recalcularTotalesFormulario();
    actualizarCuotas();
  });

  $('pb-metodo')?.addEventListener('change', actualizarCodigoPago);
  $('pb-modalidad')?.addEventListener('change', () => {
    actualizarCuotas();
    recalcularTotalesFormulario();
  });

  $('btn-pb-preview')?.addEventListener('click', previsualizarBoleta);
  $('btn-pb-emit')?.addEventListener('click', emitirBoleta);

  // Historial
  ['ph-buscar', 'ph-sede', 'ph-ciclo', 'ph-mes', 'ph-estado', 'ph-desde', 'ph-hasta', 'ph-min', 'ph-max', 'ph-entrega'].forEach((id) => {
    $(id)?.addEventListener('input', renderHistorial);
    $(id)?.addEventListener('change', renderHistorial);
  });
  $('btn-ph-refresh')?.addEventListener('click', cargarHistorial);

  // Pendientes
  $('pp-buscar')?.addEventListener('input', renderPendientes);
  $('btn-pp-refresh')?.addEventListener('click', cargarPendientes);

  // Entrega
  $('btn-pe-refresh')?.addEventListener('click', cargarEntregas);
  $('btn-pe-solicitar')?.addEventListener('click', async () => {
    try {
      await solicitarEntrega();
    } catch (error) {
      toast(errorMsg(error));
    }
  });

  // Llenar filtros de sede/ciclo.
  const sedes = ctx.profile?.rol === 'admin'
    ? Object.entries(SEDES_NOMBRES)
    : [[ctx.profile?.sede_id, sedeNombre(ctx.profile?.sede_id)]];
  $('ph-sede').innerHTML = '<option value="">Todas</option>' + sedes.map(([id, nombre]) => optionHtml(id, nombre)).join('');
  const ciclos = [...new Set(catalogos.grados.map((g) => g.nombre))].sort();
  $('ph-ciclo').innerHTML = '<option value="">Todos</option>' + ciclos.map((c) => optionHtml(c, c)).join('');

  actualizarCodigoPago();
  actualizarCuotas();
  recalcularTotalesFormulario();
}

export async function initVistaPagos(context) {
  if (context) ctx = { ...ctx, ...context };
  if (!ctx.profile) return;

  try {
    await cargarCatalogos();
    renderFormularioPagos();
    await Promise.all([cargarHistorial(), cargarPendientes(), cargarEntregas()]);
  } catch (error) {
    const root = $('pagos-root');
    if (root) root.innerHTML = `<div class="card"><div class="alert alert-error">No se pudo iniciar el módulo de pagos: ${esc(errorMsg(error))}</div></div>`;
  }
}

// ============================================================================
// PANEL FINANCIERO DEL ADMINISTRADOR
// ============================================================================
function renderTarifas() {
  const tbody = $('fin-tarifas-tbody');
  if (!tbody) return;

  const grados = catalogos.grados;
  if (!grados.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No hay grados disponibles.</td></tr>';
    return;
  }

  tbody.innerHTML = grados.map((g) => {
    const t = catalogos.tarifas.get(g.id) || {};
    return `
      <tr>
        <td>${esc(g.nivel)}</td>
        <td>${esc(g.nombre)}</td>
        <td>${esc(sedeNombre(g.sede_id))}</td>
        <td>${esc(turnoLabel(g.turno))}</td>
        <td><input type="number" class="tarifa-base" data-grado="${g.id}" min="0" step="0.01" value="${Number(t.monto_base || 0).toFixed(2)}" style="width: 110px;" /></td>
        <td><input type="number" class="tarifa-ambos" data-grado="${g.id}" min="0" step="0.01" value="${t.monto_ambos == null ? '' : Number(t.monto_ambos).toFixed(2)}" placeholder="Mismo que base" style="width: 110px;" /></td>
        <td><button type="button" class="btn btn-sm btn-navy" data-guardar-tarifa="${g.id}">Guardar</button></td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-guardar-tarifa]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const gradoId = btn.dataset.guardarTarifa;
      const base = Number(tbody.querySelector(`.tarifa-base[data-grado="${gradoId}"]`)?.value || 0);
      const ambosValor = tbody.querySelector(`.tarifa-ambos[data-grado="${gradoId}"]`)?.value;
      const ambos = ambosValor === '' ? null : Number(ambosValor);

      try {
        btn.disabled = true;
        const { error } = await supabase.rpc('guardar_tarifa_grado', {
          p_grado_id: gradoId,
          p_monto_base: base,
          p_monto_ambos: ambos,
          p_activo: true
        });
        if (error) throw error;
        catalogos.tarifas.set(gradoId, { grado_id: gradoId, monto_base: base, monto_ambos: ambos, activo: true });
        toast('Tarifa guardada.');
      } catch (error) {
        toast(errorMsg(error));
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function renderResumenCards(resumen) {
  if (!$('fin-cards') || !resumen) return;

  const cards = [
    ['Boletas activas', Number(resumen.boletas_activas || 0), ''],
    ['Canceladas', Number(resumen.boletas_canceladas || 0), 'kpi-green'],
    ['Pendientes', Number(resumen.boletas_pendientes || 0), 'kpi-amber'],
    ['Anuladas', Number(resumen.boletas_anuladas || 0), 'kpi-red'],
    ['Monto emitido', money(resumen.monto_emitido), ''],
    ['Recaudado', money(resumen.total_recaudado), 'kpi-green'],
    ['Entregado y confirmado', money(resumen.total_entregado), 'kpi-green'],
    ['En solicitud', money(resumen.total_en_solicitud), 'kpi-amber'],
    ['Pendiente de entregar', money(resumen.total_pendiente_entrega), 'kpi-amber'],
    ['Deuda del apoderado', money(resumen.total_deuda), 'kpi-red'],
    ['Por devolver (anuladas)', money(resumen.total_por_devolver), 'kpi-red']
  ];

  $('fin-cards').innerHTML = cards.map(([label, value, clase]) => `
    <div class="kpi-card ${clase}">
      <span class="kpi-label">${esc(label)}</span>
      <span class="kpi-value" style="font-size:${String(value).length > 10 ? '1.2rem' : '1.55rem'};">${esc(value)}</span>
    </div>
  `).join('');
}

// Respaldo local solo si la V7 todavía no está aplicada en Supabase.
function calcularResumenLocal() {
  const { desde, hasta } = rangoDesdeFiltros();
  const sede = $('fin-sede')?.value || '';
  const ciclo = $('fin-ciclo')?.value || '';
  const vigentes = finanzasCache.filter((b) => {
    if (b.eliminada) return false;
    if (desde && b.fecha_emision < desde) return false;
    if (hasta && b.fecha_emision > hasta) return false;
    if (sede && b.sede_id !== sede) return false;
    if (ciclo && b.ciclo_academico !== ciclo) return false;
    return true;
  });
  const activas = vigentes.filter((b) => !b.anulada);

  return {
    boletas_activas: activas.length,
    boletas_canceladas: activas.filter((b) => b.estado_pago === 'Cancelado').length,
    boletas_pendientes: activas.filter((b) => b.estado_pago !== 'Cancelado').length,
    boletas_anuladas: vigentes.filter((b) => b.anulada).length,
    monto_emitido: activas.reduce((s, b) => s + Number(b.monto_total || 0), 0),
    total_recaudado: activas.reduce((s, b) => s + Number(b.total_pagado || 0), 0),
    total_entregado: activas.reduce((s, b) => s + Number(b.total_entregado || 0), 0),
    total_en_solicitud: activas.reduce((s, b) => s + Number(b.total_en_solicitud || 0), 0),
    total_pendiente_entrega: activas.reduce((s, b) => s + Number(b.pendiente_entrega || 0), 0),
    total_deuda: activas.reduce((s, b) => s + Number(b.deuda_calculada ?? b.deuda_pendiente ?? 0), 0),
    total_por_devolver: devolucionesCache.reduce((s, d) => s + Number(d.pendiente_devolver || 0), 0)
  };
}

async function actualizarResumenFinanciero() {
  const { desde, hasta } = rangoDesdeFiltros();
  const sede = $('fin-sede')?.value || null;
  const ciclo = $('fin-ciclo')?.value || null;

  try {
    const { data, error } = await supabase.rpc('resumen_financiero', {
      p_desde: desde,
      p_hasta: hasta,
      p_sede_id: sede,
      p_ciclo: ciclo
    });
    if (error) throw error;

    resumenFinancieroActual = data;
    renderResumenCards(data);
  } catch (error) {
    resumenFinancieroActual = calcularResumenLocal();
    renderResumenCards(resumenFinancieroActual);

    if (!resumenFallbackAvisado) {
      resumenFallbackAvisado = true;
      toast('No se pudo usar el resumen del servidor. Ejecuta sql/actualizacion_v7_finanzas.sql. Se muestra un cálculo local.');
    }
  }
}

function programarResumenFinanciero() {
  clearTimeout(resumenTimer);
  resumenTimer = setTimeout(actualizarResumenFinanciero, 300);
}

function renderFinanzas() {
  const tbody = $('fin-boletas-tbody');
  if (!tbody) return;

  const buscar = ($('fin-buscar')?.value || '').toLowerCase().trim();
  const sede = $('fin-sede')?.value || '';
  const ciclo = $('fin-ciclo')?.value || '';
  const estado = $('fin-estado')?.value || '';
  const usuario = $('fin-usuario')?.value || '';
  const rango = rangoDesdeFiltros();

  const filas = finanzasCache.filter((b) => {
    if (buscar && !`${b.numero_boleta} ${b.estudiante_nombre} ${b.apoderado_nombre}`.toLowerCase().includes(buscar)) return false;
    if (sede && b.sede_id !== sede) return false;
    if (ciclo && b.ciclo_academico !== ciclo) return false;
    if (estado && estadoBoleta(b) !== estado) return false;
    if (rango.desde && b.fecha_emision < rango.desde) return false;
    if (rango.hasta && b.fecha_emision > rango.hasta) return false;
    if (usuario && b.registrado_por !== usuario) return false;
    return true;
  });

  if (!filas.length) {
    tbody.innerHTML = '<tr><td colspan="12" class="empty-cell">No hay boletas con esos filtros.</td></tr>';
  } else {
    tbody.innerHTML = filas.map((b) => `
      <tr>
        <td><strong>${esc(b.numero_boleta)}</strong></td>
        <td>${esc(formatearFechaLatam(b.fecha_emision))}</td>
        <td>${esc(b.registrado_por_nombre || '-')}</td>
        <td>${esc(b.estudiante_nombre)}</td>
        <td>${esc(sedeNombre(b.sede_id))}</td>
        <td>${esc(b.ciclo_academico)}</td>
        <td>${esc(b.mes_correspondiente || '')}</td>
        <td class="text-right">${money(b.monto_total)}</td>
        <td class="text-right">${money(b.total_pagado)}</td>
        <td class="text-right">${b.anulada ? '—' : money(b.deuda_calculada ?? b.deuda_pendiente)}</td>
        <td><span class="badge ${badgeEstado(b)}">${esc(estadoBoleta(b))}</span></td>
        <td>
          <div class="acciones-tabla">
            <button class="btn btn-sm btn-outline" data-fin-pdf="${b.id}">PDF</button>
            ${!b.anulada ? `<button class="btn btn-sm btn-danger-outline" data-fin-anular="${b.id}">Anular</button>` : ''}
          </div>
        </td>
      </tr>
    `).join('');
  }

  if ($('fin-resumen-tabla')) {
    const sufijo = finanzasCompleto ? '' : ` · Resultados parciales (${finanzasCache.length.toLocaleString('es-PE')} boletas cargadas)`;
    $('fin-resumen-tabla').textContent = `${filas.length} boleta(s) con esos filtros${sufijo}`;
  }

  tbody.querySelectorAll('[data-fin-pdf]').forEach((btn) => {
    btn.addEventListener('click', () => verPdfBoleta(btn.dataset.finPdf));
  });
  tbody.querySelectorAll('[data-fin-anular]').forEach((btn) => {
    btn.addEventListener('click', () => abrirModalAnulacion(btn.dataset.finAnular, true));
  });
}

async function cargarFinanzas() {
  try {
    const resultado = await consultarEnBloques(() =>
      supabase
        .from('vw_boletas_estado')
        .select('*', { count: 'exact' })
        .eq('eliminada', false)
        .order('fecha_emision', { ascending: false })
        .order('numero_correlativo', { ascending: false })
    );

    finanzasCache = resultado.filas;
    finanzasCompleto = resultado.completo;
    renderFinanzas();
    await actualizarResumenFinanciero();
  } catch (error) {
    toast(`No se pudo cargar el panel financiero: ${errorMsg(error)}`);
  }
}

function renderEntregasAdmin() {
  const contenedor = $('fin-entregas');
  if (!contenedor) return;

  const pendientes = (entregaCache || []).filter((e) => e.estado === 'pendiente');
  if (!pendientes.length) {
    contenedor.innerHTML = '<p class="muted">No hay solicitudes de entrega pendientes.</p>';
    renderEntregasHistorialAdmin();
    return;
  }

  contenedor.innerHTML = pendientes.map((e) => `
    <div class="fin-aprobacion">
      <div class="fin-aprobacion-header">
        <div>
          <strong>${esc(e.usuario_nombre || 'Usuario')}</strong>
          <span class="muted">· ${esc(formatearFechaLatam(e.created_at))} · ${esc(e.cantidad_boletas)} boleta(s)</span>
        </div>
        <span class="badge badge-gold">${money(e.monto_total)}</span>
      </div>
      <div class="table-responsive">
        <table class="data-table">
          <thead><tr><th>Boleta</th><th>Estudiante</th><th>Monto</th></tr></thead>
          <tbody>
            ${(e.entrega_dinero_detalles || []).map((d) => `
              <tr><td>${esc(d.numero_boleta)}</td><td>${esc(d.estudiante_nombre)}</td><td class="text-right">${money(d.monto_entregado)}</td></tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      ${e.observacion_usuario ? `<p class="muted" style="margin-top:8px;">Observación: ${esc(e.observacion_usuario)}</p>` : ''}
      <div class="acciones-tabla" style="margin-top:10px;">
        <button class="btn btn-sm btn-primary" data-fin-aceptar-entrega="${e.id}">Aceptar entrega</button>
        <button class="btn btn-sm btn-danger-outline" data-fin-rechazar-entrega="${e.id}">Rechazar</button>
      </div>
    </div>
  `).join('');

  contenedor.querySelectorAll('[data-fin-aceptar-entrega]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const { error } = await supabase.rpc('responder_entrega_dinero', {
          p_entrega_id: btn.dataset.finAceptarEntrega,
          p_accion: 'aceptar',
          p_motivo_rechazo: null
        });
        if (error) throw error;
        toast('Entrega confirmada.');
        await cargarDatosFinancieros();
      } catch (error) {
        toast(errorMsg(error));
      }
    });
  });

  contenedor.querySelectorAll('[data-fin-rechazar-entrega]').forEach((btn) => {
    btn.addEventListener('click', () => abrirRechazoEntrega(btn.dataset.finRechazarEntrega));
  });

  renderEntregasHistorialAdmin();
}

function renderEntregasHistorialAdmin() {
  const contenedor = $('fin-entregas-historial');
  if (!contenedor) return;

  const procesadas = (entregaCache || []).filter((e) => e.estado !== 'pendiente');
  if (!procesadas.length) {
    contenedor.innerHTML = '<p class="muted">Aún no hay entregas aceptadas ni rechazadas.</p>';
    return;
  }

  contenedor.innerHTML = procesadas.map((e) => `
    <div class="fin-aprobacion">
      <div class="fin-aprobacion-header">
        <div>
          <strong>${esc(e.usuario_nombre || 'Usuario')}</strong>
          <span class="muted">· ${esc(formatearFechaLatam(e.created_at))} · ${esc(e.cantidad_boletas)} boleta(s)</span>
        </div>
        <div class="acciones-tabla">
          <span class="badge badge-gold">${money(e.monto_total)}</span>
          <span class="badge ${e.estado === 'aceptada' ? 'badge-green' : 'badge-red'}">${esc(String(e.estado || '').toUpperCase())}</span>
        </div>
      </div>
      <details>
        <summary class="muted" style="cursor:pointer;">Ver pagos incluidos y montos confirmados</summary>
        <div class="table-responsive" style="margin-top:8px;">
          <table class="data-table">
            <thead><tr><th>Boleta</th><th>Estudiante</th><th>Monto entregado</th><th>Monto confirmado</th></tr></thead>
            <tbody>
              ${(e.entrega_dinero_detalles || []).map((d) => `
                <tr>
                  <td>${esc(d.numero_boleta)}</td>
                  <td>${esc(d.estudiante_nombre)}</td>
                  <td class="text-right">${money(d.monto_entregado)}</td>
                  <td class="text-right">${money(d.monto_confirmado)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </details>
      <p class="muted" style="margin-top:8px;">
        Revisado por: ${esc(e.revisado_por_nombre || '-')}
        ${e.fecha_revision ? `· ${esc(formatearFechaLatam(e.fecha_revision))}` : ''}
        ${e.motivo_rechazo ? `· Motivo de rechazo: ${esc(e.motivo_rechazo)}` : ''}
      </p>
    </div>
  `).join('');
}

function abrirRechazoEntrega(entregaId) {
  const modal = crearModal(`
    <div class="modal-header">
      <h3>Rechazar entrega</h3>
      <button type="button" class="modal-close" data-pagos-close>&times;</button>
    </div>
    <form id="form-rechazo-entrega" class="form-stack">
      <div class="form-group">
        <label>Motivo del rechazo *</label>
        <textarea id="re-motivo" rows="3" minlength="3" required></textarea>
      </div>
      <div id="re-error" class="alert alert-error hidden"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-pagos-close>Cancelar</button>
        <button type="submit" class="btn btn-danger-outline">Rechazar entrega</button>
      </div>
    </form>
  `);

  modal.querySelector('#form-rechazo-entrega').addEventListener('submit', async (event) => {
    event.preventDefault();
    const motivo = modal.querySelector('#re-motivo').value.trim();
    try {
      if (motivo.length < 3) throw new Error('Indica el motivo del rechazo.');
      const { error } = await supabase.rpc('responder_entrega_dinero', {
        p_entrega_id: entregaId,
        p_accion: 'rechazar',
        p_motivo_rechazo: motivo
      });
      if (error) throw error;
      modal.remove();
      toast('Entrega rechazada.');
      await cargarDatosFinancieros();
    } catch (error) {
      const box = modal.querySelector('#re-error');
      box.textContent = errorMsg(error);
      box.classList.remove('hidden');
    }
  });
}

// ============================================================================
// DEVOLUCIONES DE BOLETAS ANULADAS
// ============================================================================
function renderDevoluciones() {
  const tbody = $('fin-devoluciones-tbody');
  if (!tbody) return;

  const buscar = ($('fin-devoluciones-buscar')?.value || '').toLowerCase().trim();
  const filas = devolucionesCache.filter((d) => {
    if (!buscar) return true;
    return `${d.numero_boleta} ${d.estudiante_nombre} ${d.apoderado_nombre}`.toLowerCase().includes(buscar);
  });

  const totales = filas.reduce((acc, d) => {
    acc.cobrado += Number(d.total_cobrado || 0);
    acc.entregado += Number(d.total_entregado_al_dueno || 0);
    acc.devuelto += Number(d.total_devuelto || 0);
    acc.pendiente += Number(d.pendiente_devolver || 0);
    return acc;
  }, { cobrado: 0, entregado: 0, devuelto: 0, pendiente: 0 });

  if ($('fin-devoluciones-resumen')) {
    $('fin-devoluciones-resumen').innerHTML = `
      <div class="kpi-grid" style="margin-bottom: 12px;">
        <div class="kpi-card"><span class="kpi-label">Total cobrado (anuladas)</span><span class="kpi-value" style="font-size:1.25rem;">${money(totales.cobrado)}</span></div>
        <div class="kpi-card"><span class="kpi-label">Entregado al dueño</span><span class="kpi-value" style="font-size:1.25rem;">${money(totales.entregado)}</span></div>
        <div class="kpi-card kpi-green"><span class="kpi-label">Ya devuelto</span><span class="kpi-value" style="font-size:1.25rem;">${money(totales.devuelto)}</span></div>
        <div class="kpi-card kpi-red"><span class="kpi-label">Pendiente por devolver</span><span class="kpi-value" style="font-size:1.25rem;">${money(totales.pendiente)}</span></div>
      </div>
    `;
  }

  if (!filas.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="empty-cell">No hay boletas anuladas con dinero cobrado.</td></tr>';
    return;
  }

  tbody.innerHTML = filas.map((d) => {
    const pendiente = Number(d.pendiente_devolver || 0);
    const badge = d.estado_devolucion === 'DEVUELTO'
      ? 'badge-green'
      : (d.estado_devolucion === 'PARCIAL' ? 'badge-amber' : 'badge-red');
    return `
      <tr>
        <td><strong>${esc(d.numero_boleta)}</strong></td>
        <td>${esc(d.estudiante_nombre)}</td>
        <td>${esc(d.apoderado_nombre || '-')}</td>
        <td>${esc(sedeNombre(d.sede_id))}</td>
        <td>${esc(formatearFechaLatam(d.fecha_anulacion))}</td>
        <td class="text-right">${money(d.total_cobrado)}</td>
        <td class="text-right">${money(d.total_entregado_al_dueno)}</td>
        <td class="text-right">${money(d.total_devuelto)}</td>
        <td class="text-right"><strong>${money(pendiente)}</strong></td>
        <td><span class="badge ${badge}">${esc(d.estado_devolucion)}</span></td>
        <td>
          <div class="acciones-tabla">
            <button class="btn btn-sm btn-outline" data-fin-pdf-devolucion="${d.boleta_id}">PDF</button>
            ${pendiente > 0
              ? `<button class="btn btn-sm btn-navy" data-fin-devolver="${d.boleta_id}">Registrar devolución</button>`
              : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-fin-pdf-devolucion]').forEach((btn) => {
    btn.addEventListener('click', () => verPdfBoleta(btn.dataset.finPdfDevolucion));
  });
  tbody.querySelectorAll('[data-fin-devolver]').forEach((btn) => {
    btn.addEventListener('click', () => abrirModalDevolucion(btn.dataset.finDevolver));
  });
}

async function cargarDevoluciones() {
  const tbody = $('fin-devoluciones-tbody');
  if (!tbody) return;

  try {
    const { data, error } = await supabase
      .from('vw_devoluciones_boletas')
      .select('*')
      .order('fecha_anulacion', { ascending: false });

    if (error) throw error;

    devolucionesCache = data || [];
    renderDevoluciones();
  } catch (error) {
    devolucionesCache = [];
    tbody.innerHTML = `<tr><td colspan="11" class="empty-cell">No se pudieron cargar las devoluciones. Verifica que ejecutaste sql/actualizacion_v8_ajustes.sql: ${esc(errorMsg(error))}</td></tr>`;
  }
}

function abrirModalDevolucion(boletaId) {
  const devolucion = devolucionesCache.find((d) => d.boleta_id === boletaId);
  if (!devolucion) {
    toast('No se encontró la boleta anulada.');
    return;
  }

  const pendiente = Number(devolucion.pendiente_devolver || 0);
  if (pendiente <= 0) {
    toast('Esta boleta ya no tiene dinero pendiente de devolución.');
    return;
  }

  const modal = crearModal(`
    <div class="modal-header">
      <div>
        <h3>Registrar devolución</h3>
        <p class="muted">${esc(devolucion.numero_boleta)} · ${esc(devolucion.estudiante_nombre)}</p>
      </div>
      <button type="button" class="modal-close" data-pagos-close>&times;</button>
    </div>
    <div class="filters-grid" style="margin-bottom: 12px;">
      <div class="kpi-card"><span class="kpi-label">Total cobrado</span><span class="kpi-value" style="font-size:1.2rem;">${money(devolucion.total_cobrado)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Ya devuelto</span><span class="kpi-value" style="font-size:1.2rem;color:var(--green);">${money(devolucion.total_devuelto)}</span></div>
      <div class="kpi-card"><span class="kpi-label">Pendiente</span><span class="kpi-value" style="font-size:1.2rem;color:var(--red);">${money(pendiente)}</span></div>
    </div>
    <form id="form-modal-devolucion" class="form-stack">
      <div class="form-group">
        <label>Monto a devolver (S/) *</label>
        <input type="number" id="md-monto" min="0.01" max="${pendiente.toFixed(2)}" step="0.01" value="${pendiente.toFixed(2)}" required />
        <small class="muted">Puedes registrar una devolución total o parcial.</small>
      </div>
      <div class="form-group">
        <label>Método de devolución *</label>
        <select id="md-metodo" required>
          <option value="Efectivo">Efectivo</option>
          <option value="Yape">Yape</option>
          <option value="Transferencia bancaria">Transferencia bancaria</option>
        </select>
      </div>
      <div class="form-group">
        <label>Observación</label>
        <input type="text" id="md-observacion" placeholder="Ej. devolución parcial acordada con el apoderado" />
      </div>
      <div id="md-error" class="alert alert-error hidden"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-pagos-close>Cancelar</button>
        <button type="submit" class="btn btn-primary">Registrar devolución</button>
      </div>
    </form>
  `);

  modal.querySelector('#form-modal-devolucion').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = modal.querySelector('#md-error');
    const boton = modal.querySelector('button[type="submit"]');
    errorBox.classList.add('hidden');

    const monto = Number(modal.querySelector('#md-monto').value || 0);
    const metodo = modal.querySelector('#md-metodo').value;
    const observacion = modal.querySelector('#md-observacion').value.trim();

    try {
      if (monto <= 0 || monto > pendiente) {
        throw new Error(`El monto debe ser mayor a 0 y no superar ${money(pendiente)}.`);
      }

      boton.disabled = true;
      boton.textContent = 'Guardando...';

      const { error } = await supabase.rpc('registrar_devolucion_boleta', {
        p_boleta_id: boletaId,
        p_monto: monto,
        p_metodo: metodo,
        p_observacion: observacion || null
      });
      if (error) throw error;

      modal.remove();
      toast('Devolución registrada correctamente.');
      await cargarDevoluciones();
      await actualizarResumenFinanciero();
    } catch (error) {
      errorBox.textContent = errorMsg(error);
      errorBox.classList.remove('hidden');
      boton.disabled = false;
      boton.textContent = 'Registrar devolución';
    }
  });
}

function renderSolicitudesAdmin() {
  const contenedor = $('fin-solicitudes');
  if (!contenedor) return;

  const pendientes = (window.__solicitudesAnulacion || []).filter((s) => s.estado === 'pendiente');
  if (!pendientes.length) {
    contenedor.innerHTML = '<p class="muted">No hay solicitudes de anulación pendientes.</p>';
    renderSolicitudesHistorialAdmin();
    return;
  }

  contenedor.innerHTML = pendientes.map((s) => `
    <div class="fin-aprobacion">
      <div class="fin-aprobacion-header">
        <div>
          <strong>${esc(s.numero_boleta)}</strong>
          <span class="muted">· ${esc(s.estudiante_nombre)} · Solicitado por ${esc(s.solicitado_por_nombre)}</span>
        </div>
        <span class="badge badge-amber">PENDIENTE</span>
      </div>
      <p class="muted" style="margin:8px 0;">Motivo: ${esc(s.motivo)}</p>
      <div class="acciones-tabla">
        <button class="btn btn-sm btn-primary" data-fin-aprobar-solicitud="${s.id}">Aprobar anulación</button>
        <button class="btn btn-sm btn-danger-outline" data-fin-rechazar-solicitud="${s.id}">Rechazar</button>
      </div>
    </div>
  `).join('');

  contenedor.querySelectorAll('[data-fin-aprobar-solicitud]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const { error } = await supabase.rpc('responder_eliminacion_boleta', {
          p_solicitud_id: btn.dataset.finAprobarSolicitud,
          p_accion: 'aprobar',
          p_comentario: null
        });
        if (error) throw error;
        toast('Boleta anulada.');
        await cargarDatosFinancieros();
      } catch (error) {
        toast(errorMsg(error));
      }
    });
  });

  contenedor.querySelectorAll('[data-fin-rechazar-solicitud]').forEach((btn) => {
    btn.addEventListener('click', () => abrirRechazoAnulacion(btn.dataset.finRechazarSolicitud));
  });

  renderSolicitudesHistorialAdmin();
}

function renderSolicitudesHistorialAdmin() {
  const contenedor = $('fin-solicitudes-historial');
  if (!contenedor) return;

  const procesadas = (window.__solicitudesAnulacion || []).filter((s) => s.estado !== 'pendiente');
  if (!procesadas.length) {
    contenedor.innerHTML = '<p class="muted">Aún no hay solicitudes revisadas.</p>';
    return;
  }

  contenedor.innerHTML = `
    <div class="table-responsive">
      <table class="data-table">
        <thead>
          <tr><th>Boleta</th><th>Estudiante</th><th>Solicitado por</th><th>Motivo</th><th>Estado</th><th>Revisado por</th><th>Comentario</th></tr>
        </thead>
        <tbody>
          ${procesadas.map((s) => `
            <tr>
              <td><strong>${esc(s.numero_boleta)}</strong></td>
              <td>${esc(s.estudiante_nombre)}</td>
              <td>${esc(s.solicitado_por_nombre || '-')}</td>
              <td>${esc(s.motivo || '-')}</td>
              <td><span class="badge ${s.estado === 'aprobada' ? 'badge-red' : 'badge-green'}">${esc(String(s.estado || '').toUpperCase())}</span></td>
              <td>${esc(s.revisado_por_nombre || '-')}</td>
              <td>${esc(s.comentario_admin || '-')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function abrirRechazoAnulacion(solicitudId) {
  const modal = crearModal(`
    <div class="modal-header">
      <h3>Rechazar solicitud de anulación</h3>
      <button type="button" class="modal-close" data-pagos-close>&times;</button>
    </div>
    <form id="form-rechazo-anulacion" class="form-stack">
      <div class="form-group">
        <label>Comentario para el usuario</label>
        <textarea id="ra-comentario" rows="3"></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-pagos-close>Cancelar</button>
        <button type="submit" class="btn btn-danger-outline">Rechazar solicitud</button>
      </div>
    </form>
  `);

  modal.querySelector('#form-rechazo-anulacion').addEventListener('submit', async (event) => {
    event.preventDefault();
    const comentario = modal.querySelector('#ra-comentario').value.trim();
    try {
      const { error } = await supabase.rpc('responder_eliminacion_boleta', {
        p_solicitud_id: solicitudId,
        p_accion: 'rechazar',
        p_comentario: comentario || null
      });
      if (error) throw error;
      modal.remove();
      toast('Solicitud rechazada.');
      await cargarDatosFinancieros();
    } catch (error) {
      toast(errorMsg(error));
    }
  });
}

async function cargarDatosFinancieros() {
  try {
    const [entregasRes, solicitudesRes] = await Promise.all([
      consultarEnBloques(
        () =>
          supabase
            .from('entregas_dinero')
            .select('*, entrega_dinero_detalles(*)', { count: 'exact' })
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        5000
      ),
      consultarEnBloques(
        () =>
          supabase
            .from('solicitudes_eliminacion_boleta')
            .select('*', { count: 'exact' })
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        5000
      )
    ]);

    entregaCache = entregasRes.filas;
    window.__solicitudesAnulacion = solicitudesRes.filas;

    renderEntregasAdmin();
    renderSolicitudesAdmin();
    await cargarDevoluciones();
    await cargarFinanzas();
    await cargarCierresFinancieros();
  } catch (error) {
    toast(`No se pudieron cargar las entregas y anulaciones: ${errorMsg(error)}`);
  }
}

function etiquetaRango(desde, hasta) {
  if (desde && hasta) return `${formatearFechaLatam(desde)} al ${formatearFechaLatam(hasta)}`;
  if (desde) return `Desde ${formatearFechaLatam(desde)}`;
  if (hasta) return `Hasta ${formatearFechaLatam(hasta)}`;
  return 'Historial completo';
}

function nombreArchivoCierre(desde, hasta) {
  return `Cierre_Financiero_Rockefeller_${desde || 'inicio'}_al_${hasta || fechaHoyPeru()}.xlsx`;
}

function mostrarMensajeCierre(texto, tipo = 'success') {
  const box = $('fin-cierre-msg');
  if (!box) return;
  box.textContent = texto;
  box.className = `alert alert-${tipo}`;
  box.classList.remove('hidden');
}

async function cargarDatosCierre(desde, hasta) {
  const filtroBoletas = (q) => {
    let consulta = q;
    if (desde) consulta = consulta.gte('fecha_emision', desde);
    if (hasta) consulta = consulta.lte('fecha_emision', hasta);
    return consulta;
  };

  const filtroPagos = (q) => {
    let consulta = q;
    if (desde) consulta = consulta.gte('fecha_pago', desde);
    if (hasta) consulta = consulta.lte('fecha_pago', hasta);
    return consulta;
  };

  const filtroCreados = (q) => {
    let consulta = q;
    if (desde) consulta = consulta.gte('created_at', `${desde}T00:00:00-05:00`);
    if (hasta) consulta = consulta.lte('created_at', `${hasta}T23:59:59-05:00`);
    return consulta;
  };

  const filtroDevoluciones = (q) => {
    let consulta = q;
    if (desde) consulta = consulta.gte('fecha_anulacion', `${desde}T00:00:00-05:00`);
    if (hasta) consulta = consulta.lte('fecha_anulacion', `${hasta}T23:59:59-05:00`);
    return consulta;
  };

  const resumenPromesa = supabase
    .rpc('resumen_financiero', { p_desde: desde, p_hasta: hasta })
    .then(({ data, error }) => {
      if (error) {
        throw new Error(
          'No se pudo calcular el resumen financiero del periodo. ' +
          'Verifica que ejecutaste sql/actualizacion_v7_finanzas.sql en Supabase. ' +
          `Detalle: ${error.message}`
        );
      }
      return data;
    });

  const [boletas, pagos, entregas, anulaciones, devoluciones, resumen] = await Promise.all([
    consultarEnBloques(() =>
      filtroBoletas(
        supabase
          .from('vw_boletas_estado')
          .select('*', { count: 'exact' })
          .eq('eliminada', false)
      )
        .order('fecha_emision', { ascending: true })
        .order('numero_correlativo', { ascending: true })
    ),
    consultarEnBloques(() =>
      filtroPagos(
        supabase
          .from('boleta_pagos')
          .select('*, boletas(numero_boleta, estudiante_nombre, apoderado_nombre, sede_id, ciclo_academico, anulada, eliminada, fecha_emision)', { count: 'exact' })
      )
        .order('fecha_pago', { ascending: true })
        .order('numero_abono', { ascending: true })
        .order('id', { ascending: true })
    ),
    // Las entregas y anulaciones suelen ser pocas, pero también se paginan.
    consultarEnBloques(
      () =>
        filtroCreados(
          supabase
            .from('entregas_dinero')
            .select('*, entrega_dinero_detalles(*)', { count: 'exact' })
        )
          .order('created_at', { ascending: true })
          .order('id', { ascending: true }),
      5000
    ),
    consultarEnBloques(() =>
      filtroCreados(
        supabase
          .from('solicitudes_eliminacion_boleta')
          .select('*', { count: 'exact' })
      )
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
    ),
    consultarEnBloques(
      () =>
        filtroDevoluciones(
          supabase
            .from('vw_devoluciones_boletas')
            .select('*', { count: 'exact' })
        )
          .order('fecha_anulacion', { ascending: true })
          .order('boleta_id', { ascending: true }),
      5000
    ),
    resumenPromesa
  ]);

  return {
    boletas: boletas.filas,
    pagos: pagos.filas.filter((p) => !p.boletas?.eliminada),
    entregas: entregas.filas,
    anulaciones: anulaciones.filas,
    devoluciones: devoluciones.filas,
    resumen,
    completo: boletas.completo && pagos.completo && entregas.completo && anulaciones.completo && devoluciones.completo
  };
}

function filasBoletasCierre(boletas) {
  return boletas.map((b) => ({
    Numero: b.numero_boleta || '',
    Fecha_Emision: b.fecha_emision || '',
    Hora_Emision: b.emitida_en ? String(b.emitida_en).slice(11, 19) : '',
    Emisor: b.registrado_por_nombre || '',
    Rol_Emisor: b.registrado_por_rol || '',
    Estudiante: b.estudiante_nombre || '',
    Apoderado: b.apoderado_nombre || '',
    Celular_Apoderado: b.apoderado_celular || '',
    Sede: sedeNombre(b.sede_id),
    Ciclo: b.ciclo_academico || '',
    Nivel: b.nivel || '',
    Turno: turnoLabel(b.turno),
    Beneficio: b.beneficio || '',
    Monto_Base: Number(b.monto_base || 0),
    Descuento_Adicional: Number(b.descuento_adicional_monto || 0),
    Motivo_Descuento: b.descuento_adicional_motivo || '',
    Monto_Total: Number(b.monto_total || 0),
    Pagado: Number(b.total_pagado || 0),
    Deuda: Number(b.deuda_calculada ?? b.deuda_pendiente ?? 0),
    Metodo_Inicial: b.metodo_pago_inicial || '',
    Codigo_Yape: b.codigo_yape_inicial || '',
    Codigo_Transferencia: b.codigo_transferencia_inicial || '',
    Modalidad: b.modalidad_pago || '',
    Cuota_1: b.cuota1_monto == null ? '' : Number(b.cuota1_monto),
    Fecha_Cuota_1: b.cuota1_fecha || '',
    Cuota_2: b.cuota2_monto == null ? '' : Number(b.cuota2_monto),
    Fecha_Cuota_2: b.cuota2_fecha || '',
    Estado: estadoBoleta(b),
    Anulada: b.anulada ? 'SI' : 'NO',
    Motivo_Anulacion: b.motivo_anulacion || '',
    Mes_Correspondiente: b.mes_correspondiente || ''
  }));
}

function filasPagosCierre(pagos) {
  return pagos.map((p) => ({
    Boleta: p.boletas?.numero_boleta || '',
    Estudiante: p.boletas?.estudiante_nombre || '',
    Sede: sedeNombre(p.boletas?.sede_id),
    Ciclo: p.boletas?.ciclo_academico || '',
    Abono: p.numero_abono,
    Fecha_Pago: p.fecha_pago || '',
    Monto: Number(p.monto || 0),
    Metodo: p.metodo_pago || '',
    Codigo_Yape: p.codigo_yape || '',
    Codigo_Transferencia: p.codigo_transferencia || '',
    Cobrado_Por: p.cobrado_por_nombre || '',
    Entregado: Number(p.monto_entregado || 0),
    En_Solicitud: Number(p.monto_en_solicitud || 0),
    Por_Entregar: Number((Number(p.monto || 0) - Number(p.monto_entregado || 0) - Number(p.monto_en_solicitud || 0)).toFixed(2)),
    Estado_Entrega: etiquetaEntrega(p.estado_entrega),
    Boleta_Anulada: p.boletas?.anulada ? 'SI' : 'NO',
    Registrado: p.created_at || ''
  }));
}

function filasEntregasCierre(entregas) {
  return entregas.map((e) => ({
    Solicitud: e.id,
    Usuario: e.usuario_nombre || '',
    Sede: sedeNombre(e.sede_id),
    Monto_Total: Number(e.monto_total || 0),
    Cantidad_Boletas: e.cantidad_boletas || 0,
    Estado: e.estado || '',
    Revisado_Por: e.revisado_por_nombre || '',
    Fecha_Revision: e.fecha_revision || '',
    Motivo_Rechazo: e.motivo_rechazo || '',
    Observacion: e.observacion_usuario || '',
    Creado: e.created_at || ''
  }));
}

function filasDetalleEntregasCierre(entregas) {
  const filas = [];
  entregas.forEach((e) => {
    (e.entrega_dinero_detalles || []).forEach((d) => {
      filas.push({
        Solicitud: e.id,
        Usuario: e.usuario_nombre || '',
        Boleta: d.numero_boleta || '',
        Estudiante: d.estudiante_nombre || '',
        Pago_ID: d.pago_id || '',
        Monto: Number(d.monto_entregado || 0),
        Estado_Solicitud: e.estado || '',
        Creado: e.created_at || ''
      });
    });
  });
  return filas;
}

function filasAnulacionesCierre(anulaciones) {
  return anulaciones.map((s) => ({
    Boleta: s.numero_boleta || '',
    Estudiante: s.estudiante_nombre || '',
    Apoderado: s.apoderado_nombre || '',
    Monto_Total: Number(s.monto_total || 0),
    Estado_Pago: s.estado_pago || '',
    Solicitado_Por: s.solicitado_por_nombre || '',
    Motivo: s.motivo || '',
    Estado: s.estado || '',
    Revisado_Por: s.revisado_por_nombre || '',
    Fecha_Revision: s.fecha_revision || '',
    Comentario_Admin: s.comentario_admin || '',
    Creado: s.created_at || ''
  }));
}

function filasDevolucionesCierre(devoluciones) {
  return (devoluciones || []).map((d) => ({
    Boleta: d.numero_boleta || '',
    Estudiante: d.estudiante_nombre || '',
    Apoderado: d.apoderado_nombre || '',
    Sede: sedeNombre(d.sede_id),
    Ciclo: d.ciclo_academico || '',
    Fecha_Anulacion: d.fecha_anulacion || '',
    Motivo_Anulacion: d.motivo_anulacion || '',
    Total_Cobrado: Number(d.total_cobrado || 0),
    Entregado_Al_Dueno: Number(d.total_entregado_al_dueno || 0),
    Total_Devuelto: Number(d.total_devuelto || 0),
    Pendiente_Devolver: Number(d.pendiente_devolver || 0),
    Estado_Devolucion: d.estado_devolucion || ''
  }));
}

function hojaConDatos(nombre, filas) {
  const datos = filas.length ? filas : [{ Sin_datos: 'No hay registros en el periodo' }];
  const ws = XLSX.utils.json_to_sheet(datos);
  const llaves = Object.keys(datos[0] || {});
  ws['!cols'] = llaves.map((k) => ({
    wch: Math.min(42, Math.max(12, k.length + 3, ...datos.slice(0, 50).map((f) => String(f[k] ?? '').length + 2)))
  }));
  return { nombre, ws };
}

function construirWorkbookCierre(datos, etiqueta, desde, hasta, generadoPor = '') {
  if (typeof XLSX === 'undefined') {
    throw new Error('No se pudo cargar la librería de Excel. Revisa tu conexión y recarga la aplicación.');
  }

  const resumen = datos.resumen || {};
  const wb = XLSX.utils.book_new();
  const nombreGenerador = generadoPor
    || (ctx.profile ? `${ctx.profile.nombres || ''} ${ctx.profile.apellidos || ''}`.trim() : '');

  const filasResumen = [
    ['ACADEMIA ROCKEFELLER - CIERRE FINANCIERO', ''],
    ['Etiqueta', etiqueta],
    ['Desde', desde || 'Inicio'],
    ['Hasta', hasta || fechaHoyPeru()],
    ['Generado', new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' })],
    ['Generado por', nombreGenerador],
    ['Resultado', datos.completo ? 'Completo' : 'Parcial (revisar limites de carga)'],
    [],
    ['Indicador', 'Valor'],
    ['Boletas activas', Number(resumen.boletas_activas || 0)],
    ['Boletas canceladas', Number(resumen.boletas_canceladas || 0)],
    ['Boletas pendientes', Number(resumen.boletas_pendientes || 0)],
    ['Boletas anuladas', Number(resumen.boletas_anuladas || 0)],
    ['Monto emitido', Number(resumen.monto_emitido || 0)],
    ['Recaudado', Number(resumen.total_recaudado || 0)],
    ['Entregado y confirmado', Number(resumen.total_entregado || 0)],
    ['En solicitud', Number(resumen.total_en_solicitud || 0)],
    ['Pendiente de entregar', Number(resumen.total_pendiente_entrega || 0)],
    ['Deuda del apoderado', Number(resumen.total_deuda || 0)],
    ['Por devolver (boletas anuladas)', Number(resumen.total_por_devolver || 0)],
    ['Cantidad de boletas en el reporte', datos.boletas.length],
    ['Cantidad de pagos en el reporte', datos.pagos.length],
    [],
    ['NOTA', 'Este cierre es un respaldo. No elimina boletas, pagos ni entregas. La numeracion continua.']
  ];
  const wsResumen = XLSX.utils.aoa_to_sheet(filasResumen);
  wsResumen['!cols'] = [{ wch: 34 }, { wch: 55 }];
  XLSX.utils.book_append_sheet(wb, wsResumen, 'Resumen');

  const hojas = [
    hojaConDatos('Boletas', filasBoletasCierre(datos.boletas)),
    hojaConDatos('Pagos', filasPagosCierre(datos.pagos)),
    hojaConDatos('Entregas', filasEntregasCierre(datos.entregas)),
    hojaConDatos('Detalle_Entregas', filasDetalleEntregasCierre(datos.entregas)),
    hojaConDatos('Anulaciones', filasAnulacionesCierre(datos.anulaciones)),
    hojaConDatos('Devoluciones', filasDevolucionesCierre(datos.devoluciones))
  ];

  hojas.forEach(({ nombre, ws }) => XLSX.utils.book_append_sheet(wb, ws, nombre));
  return wb;
}

// Reutilizable por el cierre de ciclo academico (js/app.js).
export async function agregarHojasFinancieras(wb, { desde = null, hasta = null, etiqueta = '', perfil = null } = {}) {
  const datos = await cargarDatosCierre(desde, hasta);
  const etiquetaFinal = etiqueta || etiquetaRango(desde, hasta);
  const generadoPor = perfil ? `${perfil.nombres || ''} ${perfil.apellidos || ''}`.trim() : '';
  const wbFin = construirWorkbookCierre(datos, etiquetaFinal, desde, hasta, generadoPor);

  // Incluye tambien el resumen financiero dentro del respaldo de ciclo.
  wbFin.SheetNames.forEach((nombre) => {
    let destino = nombre === 'Resumen' ? 'Resumen_Financiero' : nombre;
    while (wb.SheetNames.includes(destino)) destino = `${destino}_1`;
    XLSX.utils.book_append_sheet(wb, wbFin.Sheets[nombre], destino);
  });

  return { resumen: datos.resumen, completo: datos.completo, boletas: datos.boletas.length, pagos: datos.pagos.length };
}

async function exportarCierreFinanciero() {
  const desde = $('fin-cierre-desde')?.value || null;
  const hasta = $('fin-cierre-hasta')?.value || null;
  const etiqueta = ($('fin-cierre-etiqueta')?.value || '').trim() || etiquetaRango(desde, hasta);

  if (desde && hasta && desde > hasta) {
    throw new Error('La fecha inicial no puede ser mayor que la fecha final.');
  }

  const datos = await cargarDatosCierre(desde, hasta);
  const wb = construirWorkbookCierre(datos, etiqueta, desde, hasta);
  XLSX.writeFile(wb, nombreArchivoCierre(desde, hasta));

  mostrarMensajeCierre(
    `Excel generado: ${datos.boletas.length} boleta(s) y ${datos.pagos.length} pago(s). ` +
    (datos.completo ? 'Reporte completo.' : 'Reporte parcial: revisa los límites de carga.'),
    datos.completo ? 'success' : 'warning'
  );
  return datos;
}

async function registrarCierreFinanciero() {
  const desde = $('fin-cierre-desde')?.value || null;
  const hasta = $('fin-cierre-hasta')?.value || null;
  const etiqueta = ($('fin-cierre-etiqueta')?.value || '').trim() || etiquetaRango(desde, hasta);

  if (desde && hasta && desde > hasta) {
    throw new Error('La fecha inicial no puede ser mayor que la fecha final.');
  }

  const confirmado = window.confirm(
    `Se registrará el cierre "${etiqueta}".\n\n` +
    'No se eliminarán boletas, pagos ni entregas. La numeración continuará normalmente.\n\n' +
    '¿Deseas continuar?'
  );
  if (!confirmado) return;

  const { error } = await supabase.rpc('registrar_cierre_financiero', {
    p_desde: desde,
    p_hasta: hasta,
    p_etiqueta: etiqueta
  });
  if (error) throw error;

  mostrarMensajeCierre('Cierre registrado correctamente. Descarga el Excel como respaldo.', 'success');
  toast('Cierre financiero registrado.');
  await cargarCierresFinancieros();
}

function renderCierresFinancieros(cierres) {
  const contenedor = $('fin-cierres-lista');
  if (!contenedor) return;

  if (!cierres.length) {
    contenedor.innerHTML = '<p class="muted">Todavía no hay cierres registrados.</p>';
    return;
  }

  contenedor.innerHTML = `
    <div class="table-responsive">
      <table class="data-table">
        <thead>
          <tr><th>Etiqueta</th><th>Periodo</th><th>Emitido</th><th>Recaudado</th><th>Deuda</th><th>Boletas</th><th>Pagos</th><th>Registrado por</th><th>Fecha</th></tr>
        </thead>
        <tbody>
          ${cierres.map((c) => `
            <tr>
              <td><strong>${esc(c.etiqueta)}</strong></td>
              <td>${esc(c.periodo_desde || 'Inicio')} — ${esc(c.periodo_hasta || 'Hoy')}</td>
              <td class="text-right">${money(c.monto_emitido)}</td>
              <td class="text-right">${money(c.total_recaudado)}</td>
              <td class="text-right">${money(c.total_deuda)}</td>
              <td class="text-right">${Number(c.cantidad_boletas || 0)}</td>
              <td class="text-right">${Number(c.cantidad_pagos || 0)}</td>
              <td>${esc(c.creado_por_nombre || '-')}</td>
              <td>${esc(formatearFechaLatam(c.created_at))}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

async function cargarCierresFinancieros() {
  const contenedor = $('fin-cierres-lista');
  if (!contenedor) return;

  contenedor.innerHTML = '<p class="muted">Cargando cierres...</p>';

  const { data, error } = await supabase.rpc('listar_cierres_financieros');
  if (error) {
    contenedor.innerHTML = `<p class="alert alert-error">No se pudieron cargar los cierres: ${esc(errorMsg(error))}</p>`;
    return;
  }

  renderCierresFinancieros(data || []);
}

function renderFinanzasSkeleton() {
  const root = $('finanzas-root');
  if (!root) return;

  root.innerHTML = `
    <div class="card">
      <div class="card-header-flex">
        <div>
          <h2>Panel financiero</h2>
          <p class="muted">Resumen general, entregas de dinero, anulaciones y tarifas por grado.</p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btn-fin-refresh">Actualizar</button>
      </div>
      <div class="pagos-subnav" id="fin-subnav">
        <button type="button" class="pagos-subtab active" data-fin-tab="resumen">Resumen</button>
        <button type="button" class="pagos-subtab" data-fin-tab="cierres">Cierre financiero</button>
        <button type="button" class="pagos-subtab" data-fin-tab="entregas">Entregas de dinero</button>
        <button type="button" class="pagos-subtab" data-fin-tab="anulaciones">Anulaciones</button>
        <button type="button" class="pagos-subtab" data-fin-tab="devoluciones">Devoluciones</button>
        <button type="button" class="pagos-subtab" data-fin-tab="tarifas">Tarifas por grado</button>
      </div>
    </div>

    <div id="fin-panel-resumen" class="fin-panel">
      <div class="card" style="margin-top: 14px;">
        <div id="fin-cards" class="kpi-grid"></div>
        <p class="muted" style="margin: 4px 0 10px;">Los indicadores respetan las fechas, la sede y el ciclo. La búsqueda, el estado y el usuario solo filtran la tabla.</p>
        <div class="filters-grid">
          <div class="form-group"><label>Buscar</label><input type="search" id="fin-buscar" placeholder="Boleta, estudiante o apoderado" /></div>
          <div class="form-group"><label>Sede</label><select id="fin-sede"><option value="">Todas</option></select></div>
          <div class="form-group"><label>Ciclo</label><select id="fin-ciclo"><option value="">Todos</option></select></div>
          <div class="form-group"><label>Mes de emisión</label><input type="month" id="fin-mes" /></div>
          <div class="form-group"><label>Desde</label><input type="date" id="fin-desde" /></div>
          <div class="form-group"><label>Hasta</label><input type="date" id="fin-hasta" /></div>
          <div class="form-group"><label>Estado</label><select id="fin-estado"><option value="">Todos</option><option value="Pendiente">Pendiente</option><option value="Cancelado">Cancelado</option><option value="ANULADA">Anulada</option></select></div>
          <div class="form-group"><label>Usuario</label><select id="fin-usuario"><option value="">Todos</option></select></div>
        </div>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr><th>Número</th><th>Fecha</th><th>Registrado por</th><th>Estudiante</th><th>Campus</th><th>Ciclo</th><th>Mes correspondiente</th><th>Total</th><th>Pagado</th><th>Deuda</th><th>Estado</th><th>Acciones</th></tr>
            </thead>
            <tbody id="fin-boletas-tbody"></tbody>
          </table>
        </div>
        <p id="fin-resumen-tabla" class="muted" style="margin-top: 8px;"></p>
      </div>
    </div>

    <div id="fin-panel-cierres" class="fin-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <div class="card-header-flex">
          <div>
            <h2>Cierre financiero</h2>
            <p class="muted">Descarga un Excel con boletas, pagos, entregas y anulaciones del periodo. No elimina datos ni reinicia la numeración.</p>
          </div>
        </div>
        <div class="filters-grid">
          <div class="form-group"><label>Desde</label><input type="date" id="fin-cierre-desde" /></div>
          <div class="form-group"><label>Hasta</label><input type="date" id="fin-cierre-hasta" /></div>
          <div class="form-group"><label>Etiqueta</label><input type="text" id="fin-cierre-etiqueta" placeholder="Ej. Diciembre 2026" /></div>
        </div>
        <div class="acciones-tabla" style="margin-top: 12px;">
          <button type="button" id="btn-fin-exportar-cierre" class="btn btn-navy">Exportar Excel</button>
          <button type="button" id="btn-fin-registrar-cierre" class="btn btn-gold">Registrar cierre</button>
        </div>
        <div id="fin-cierre-msg" class="alert hidden" style="margin-top: 12px;"></div>
        <h3 style="color: var(--navy); font-size: 1.05rem; margin: 20px 0 10px;">Cierres registrados</h3>
        <div id="fin-cierres-lista"></div>
      </div>
    </div>

    <div id="fin-panel-entregas" class="fin-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <h2 style="color:var(--navy); font-size:1.15rem; margin-bottom:12px;">Solicitudes de entrega pendientes</h2>
        <div id="fin-entregas"></div>
        <h2 style="color:var(--navy); font-size:1.15rem; margin:20px 0 12px;">Historial de entregas procesadas</h2>
        <div id="fin-entregas-historial"></div>
      </div>
    </div>

    <div id="fin-panel-anulaciones" class="fin-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <h2 style="color:var(--navy); font-size:1.15rem; margin-bottom:12px;">Solicitudes de anulación pendientes</h2>
        <div id="fin-solicitudes"></div>
        <h2 style="color:var(--navy); font-size:1.15rem; margin:20px 0 12px;">Historial de anulaciones revisadas</h2>
        <div id="fin-solicitudes-historial"></div>
      </div>
    </div>

    <div id="fin-panel-devoluciones" class="fin-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <div class="card-header-flex">
          <div>
            <h2>Devoluciones de boletas anuladas</h2>
            <p class="muted">Controla el dinero cobrado en boletas anuladas que debe devolverse al apoderado. No modifica la deuda ni el dinero pendiente de entregar.</p>
          </div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-fin-refresh-devoluciones">Actualizar</button>
        </div>
        <div class="filters-grid">
          <div class="form-group"><label>Buscar</label><input type="search" id="fin-devoluciones-buscar" placeholder="Boleta, estudiante o apoderado" /></div>
        </div>
        <div id="fin-devoluciones-resumen"></div>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr><th>Boleta</th><th>Estudiante</th><th>Apoderado</th><th>Campus</th><th>Anulación</th><th>Total cobrado</th><th>Entregado al dueño</th><th>Devuelto</th><th>Pendiente</th><th>Estado</th><th>Acciones</th></tr>
            </thead>
            <tbody id="fin-devoluciones-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div id="fin-panel-tarifas" class="fin-panel hidden">
      <div class="card" style="margin-top: 14px;">
        <div class="card-header-flex">
          <div>
            <h2>Tarifas por grado</h2>
            <p class="muted">Define el precio normal y el precio especial para “Ambos turnos”. Si dejas el segundo vacío, se usa el precio normal.</p>
          </div>
        </div>
        <div class="table-responsive">
          <table class="data-table">
            <thead><tr><th>Nivel</th><th>Grado / Ciclo</th><th>Campus</th><th>Turno</th><th>Precio normal (S/)</th><th>Precio ambos turnos (S/)</th><th></th></tr></thead>
            <tbody id="fin-tarifas-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-fin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('[data-fin-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      root.querySelectorAll('.fin-panel').forEach((panel) => panel.classList.add('hidden'));
      $(`fin-panel-${btn.dataset.finTab}`)?.classList.remove('hidden');

      // Al abrir el cierre, hereda el rango del resumen si el usuario lo definió.
      if (btn.dataset.finTab === 'cierres') {
        const { desde, hasta } = rangoDesdeFiltros();
        if (desde) $('fin-cierre-desde').value = desde;
        if (hasta) $('fin-cierre-hasta').value = hasta;
        if ((desde || hasta) && $('fin-cierre-etiqueta')) {
          $('fin-cierre-etiqueta').value = etiquetaRango(desde, hasta);
        }
      }

      if (btn.dataset.finTab === 'devoluciones') {
        cargarDevoluciones();
      }
    });
  });

  ['fin-buscar', 'fin-sede', 'fin-ciclo', 'fin-mes', 'fin-desde', 'fin-hasta', 'fin-estado', 'fin-usuario'].forEach((id) => {
    $(id)?.addEventListener('input', () => {
      renderFinanzas();
      programarResumenFinanciero();
    });
    $(id)?.addEventListener('change', () => {
      renderFinanzas();
      programarResumenFinanciero();
    });
  });

  // Un solo criterio de fecha: el mes manda sobre Desde/Hasta y viceversa.
  $('fin-mes')?.addEventListener('change', () => {
    if ($('fin-mes')?.value) {
      if ($('fin-desde')) $('fin-desde').value = '';
      if ($('fin-hasta')) $('fin-hasta').value = '';
    }
  });
  ['fin-desde', 'fin-hasta'].forEach((id) => {
    $(id)?.addEventListener('change', () => {
      if ($(id)?.value && $('fin-mes')) $('fin-mes').value = '';
    });
  });

  $('btn-fin-refresh')?.addEventListener('click', cargarDatosFinancieros);
  $('btn-fin-refresh-devoluciones')?.addEventListener('click', cargarDevoluciones);
  $('fin-devoluciones-buscar')?.addEventListener('input', renderDevoluciones);

  $('btn-fin-exportar-cierre')?.addEventListener('click', async () => {
    const btn = $('btn-fin-exportar-cierre');
    try {
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Generando Excel...';
      }
      await exportarCierreFinanciero();
    } catch (error) {
      mostrarMensajeCierre(errorMsg(error), 'error');
      toast(errorMsg(error));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Exportar Excel';
      }
    }
  });

  $('btn-fin-registrar-cierre')?.addEventListener('click', async () => {
    const btn = $('btn-fin-registrar-cierre');
    try {
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Registrando...';
      }
      await registrarCierreFinanciero();
    } catch (error) {
      mostrarMensajeCierre(errorMsg(error), 'error');
      toast(errorMsg(error));
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Registrar cierre';
      }
    }
  });
}

async function cargarUsuariosPanel() {
  const select = $('fin-usuario');
  if (!select) return;

  const { data, error } = await supabase
    .from('perfiles')
    .select('id,nombres,apellidos,rol')
    .in('rol', ['admin', 'secretaria', 'coordinador'])
    .order('apellidos');

  if (error) return;

  select.innerHTML = '<option value="">Todos</option>' + (data || []).map((p) => optionHtml(p.id, `${p.apellidos}, ${p.nombres} (${p.rol})`)).join('');
}

export async function initVistaAdminFinanzas(context) {
  if (context) ctx = { ...ctx, ...context };
  if (!ctx.profile || ctx.profile.rol !== 'admin') return;

  try {
    renderFinanzasSkeleton();
    await cargarCatalogos();

    // Valores iniciales del cierre: mes actual. Se pueden borrar para exportar todo.
    const mesActual = fechaHoyPeru().slice(0, 7);
    if ($('fin-cierre-desde')) $('fin-cierre-desde').value = `${mesActual}-01`;
    if ($('fin-cierre-hasta')) $('fin-cierre-hasta').value = finDeMes(mesActual);
    if ($('fin-cierre-etiqueta')) $('fin-cierre-etiqueta').value = periodoATexto(mesActual);

    const sedes = Object.entries(SEDES_NOMBRES);
    $('fin-sede').innerHTML = '<option value="">Todas</option>' + sedes.map(([id, nombre]) => optionHtml(id, nombre)).join('');
    const ciclos = [...new Set(catalogos.grados.map((g) => g.nombre))].sort();
    $('fin-ciclo').innerHTML = '<option value="">Todos</option>' + ciclos.map((c) => optionHtml(c, c)).join('');

    await cargarUsuariosPanel();
    renderTarifas();
    await cargarDatosFinancieros();
  } catch (error) {
    const root = $('finanzas-root');
    if (root) root.innerHTML = `<div class="card"><div class="alert alert-error">No se pudo iniciar el panel: ${esc(errorMsg(error))}</div></div>`;
  }
}
