import {
  supabase,
  supabaseAdminAuth,
  SEDES_NOMBRES,
  formatearTutoresSalon,
  fechaHoyPeru,
  formatearFechaLatam,
  SOPORTE_CONTACTOS
} from './config.js';
import {
  generarPdfSalon,
  generarPdfSecretariaFaltas,
  generarPdfAdminConsolidado,
  generarPdfDetalladoSedes
} from './pdf.js';
import { initVistaPagos, initVistaAdminFinanzas, agregarHojasFinancieras } from './pagos.js';

let currentUser = null;
let currentProfile = null;
let tutorAlumnos = [];
let tutorAsistenciasMap = {};
let tutorGradoActual = null;
let secRegistrosActuales = [];
let gestionAlumnosCache = [];
let bulkFilasValidas = [];
let adminResumenActual = [];
let detalleSalonActual = null;
let deferredInstallPrompt = null;
let currentPdfBlobUrl = null;
let currentPdfDoc = null;
let currentPdfZoom = 1.0;
let pdfRenderToken = 0;
let avisoSalonesMostrado = false;
let addStudentContextMode = 'tutor';

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const toast = $('global-toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add('hidden'), 3500);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================================
// SOPORTE TÉCNICO
// ============================================================================
function construirContactosSoporte() {
  const contenedor = $('soporte-lista');
  if (!contenedor) return;

  const mensaje = encodeURIComponent('Hola, necesito soporte con el sistema de la Academia Rockefeller.');
  contenedor.innerHTML = SOPORTE_CONTACTOS.map((contacto) => {
    const telefonoInternacional = `+51${contacto.telefono}`;
    const telefonoWhatsApp = telefonoInternacional.replace('+', '');
    return `
      <div class="soporte-card">
        <span class="soporte-avatar">${escapeHtml(contacto.nombre.charAt(0))}</span>
        <strong class="soporte-nombre">${escapeHtml(contacto.nombre)}</strong>
        <span class="soporte-numero">${escapeHtml(contacto.telefono)}</span>
        <div class="soporte-acciones">
          <a class="btn btn-sm btn-gold" href="tel:${telefonoInternacional}" aria-label="Llamar a ${escapeHtml(contacto.nombre)}">Llamar</a>
          <a class="btn btn-sm btn-whatsapp" href="https://wa.me/${telefonoWhatsApp}?text=${mensaje}" target="_blank" rel="noopener noreferrer" aria-label="Escribir por WhatsApp a ${escapeHtml(contacto.nombre)}">WhatsApp</a>
        </div>
      </div>
    `;
  }).join('');
}

function abrirModalSoporte() {
  $('modal-soporte')?.classList.remove('hidden');
}

function mostrarErrorLogin(mensaje) {
  const errBox = $('login-error');
  if (errBox) {
    errBox.textContent = mensaje;
    errBox.classList.remove('hidden');
  }
  $('login-soporte-hint')?.classList.remove('hidden');
}

function ocultarErrorLogin() {
  $('login-error')?.classList.add('hidden');
  $('login-soporte-hint')?.classList.add('hidden');
}

construirContactosSoporte();
document.querySelectorAll('[data-open-soporte]').forEach((btn) => {
  btn.addEventListener('click', abrirModalSoporte);
});

// ============================================================================
// MOSTRAR CONTRASEÑA POR 3 SEGUNDOS (ÍCONO DE OJITO)
// ============================================================================
const passwordTimers = {};
document.querySelectorAll('[data-toggle-pass]').forEach(btn => {
  btn.addEventListener('click', () => {
    const inputId = btn.dataset.togglePass;
    const input = $(inputId);
    if (!input) return;

    clearTimeout(passwordTimers[inputId]);

    if (input.type === 'password') {
      input.type = 'text';
      btn.classList.add('active');
      passwordTimers[inputId] = setTimeout(() => {
        input.type = 'password';
        btn.classList.remove('active');
      }, 3000);
    } else {
      input.type = 'password';
      btn.classList.remove('active');
    }
  });
});

// ============================================================================
// DETECCIÓN Y AVISO DE CONEXIÓN A INTERNET (ONLINE / OFFLINE)
// ============================================================================
function actualizarEstadoConexion(esOnline) {
  const banner = $('connection-banner');
  if (!banner) return;

  clearTimeout(window._connBannerTimer);
  if (!esOnline) {
    banner.className = 'connection-banner offline';
    banner.innerHTML = '<span>⚠️ Sin conexión a Internet — Revisa tu red. Para guardar o consultar datos debes conectarte.</span>';
  } else {
    banner.className = 'connection-banner online';
    banner.innerHTML = '<span>✓ Conexión a Internet restablecida</span>';
    window._connBannerTimer = setTimeout(() => {
      banner.classList.add('hidden');
    }, 3500);
  }
}

function verificarConexionOnline() {
  if (!navigator.onLine) {
    actualizarEstadoConexion(false);
    showToast('Sin conexión a Internet. Conéctate para realizar esta acción.');
    return false;
  }
  return true;
}

window.addEventListener('offline', () => actualizarEstadoConexion(false));
window.addEventListener('online', () => actualizarEstadoConexion(true));
if (!navigator.onLine) {
  actualizarEstadoConexion(false);
}

// ============================================================================
// VISOR PDF UNIVERSAL (CELULAR Y COMPUTADORA CON PDF.JS)
// ============================================================================
async function renderizarPaginasPdf() {
  const container = $('pdf-pages-container');
  if (!currentPdfDoc || !container) return;

  const token = ++pdfRenderToken;
  container.innerHTML = '';
  const totalPaginas = currentPdfDoc.numPages;
  $('pdf-page-info').textContent = `${totalPaginas} ${totalPaginas === 1 ? 'página' : 'páginas'} • Vista lista`;
  $('pdf-zoom-label').textContent = `${Math.round(currentPdfZoom * 100)}%`;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const anchoDisponible = Math.max(container.clientWidth - 24, 260);

  for (let num = 1; num <= totalPaginas; num++) {
    if (token !== pdfRenderToken) return;
    const page = await currentPdfDoc.getPage(num);
    const viewportBase = page.getViewport({ scale: 1 });
    const escalaBase = Math.min(anchoDisponible / viewportBase.width, 1.5);
    const escalaFinal = escalaBase * currentPdfZoom;
    const viewport = page.getViewport({ scale: escalaFinal });

    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-page-canvas';
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    container.appendChild(canvas);
    await page.render({ canvasContext: ctx, viewport }).promise;
    if (token !== pdfRenderToken) return;
  }
}

async function abrirVisorPdf(blobUrl, nombreArchivo, arrayBuffer, opciones = {}) {
  if (currentPdfBlobUrl) {
    URL.revokeObjectURL(currentPdfBlobUrl);
  }
  if (currentPdfDoc) {
    try { currentPdfDoc.destroy(); } catch { /* noop */ }
    currentPdfDoc = null;
  }
  pdfRenderToken++;
  currentPdfBlobUrl = blobUrl;
  currentPdfZoom = 1.0;

  const descargable = opciones?.descargable !== false;
  const nota = $('pdf-viewer-note');
  if (nota) {
    if (opciones?.esBoleta && !descargable) {
      nota.textContent = 'Vista previa NO emitida: el documento lleva la marca BORRADOR. La descarga se habilita cuando la boleta es emitida.';
      nota.classList.remove('hidden');
    } else {
      nota.textContent = '';
      nota.classList.add('hidden');
    }
  }

  $('pdf-viewer-title').textContent = nombreArchivo;
  $('pdf-page-info').textContent = 'Cargando vista previa...';

  const dlLink = $('btn-pdf-download-direct');
  dlLink.href = blobUrl;
  dlLink.download = nombreArchivo;
  dlLink.classList.toggle('hidden', !descargable);

  const openTabLink = $('btn-pdf-open-tab');
  if (openTabLink) {
    openTabLink.href = blobUrl;
    openTabLink.classList.toggle('hidden', !descargable);
  }

  const container = $('pdf-pages-container');
  container.innerHTML = '<div class="pdf-loading-msg">Renderizando documento PDF...</div>';
  $('modal-pdf-viewer').classList.remove('hidden');

  try {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      const dataBuffer = arrayBuffer || (await (await fetch(blobUrl)).arrayBuffer());
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(dataBuffer) });
      currentPdfDoc = await loadingTask.promise;
      await renderizarPaginasPdf();
    } else {
      container.innerHTML = descargable
        ? '<div class="pdf-loading-msg">Vista previa no disponible sin librería. Usa el botón <strong>Descargar Archivo PDF</strong> de abajo.</div>'
        : '<div class="pdf-loading-msg">Vista previa no disponible. Este documento aún no fue emitido y no se puede descargar.</div>';
    }
  } catch (err) {
    currentPdfDoc = null;
    container.innerHTML = descargable
      ? '<div class="pdf-loading-msg">No se pudo previsualizar en pantalla. Pulsa <strong>Descargar Archivo PDF</strong> para abrirlo.</div>'
      : '<div class="pdf-loading-msg">No se pudo previsualizar el borrador. Cierra esta ventana e inténtalo nuevamente.</div>';
  }
}

function cerrarVisorPdf() {
  pdfRenderToken++;
  $('modal-pdf-viewer')?.classList.add('hidden');

  if (currentPdfDoc) {
    try { currentPdfDoc.destroy(); } catch { /* noop */ }
    currentPdfDoc = null;
  }
  if (currentPdfBlobUrl) {
    URL.revokeObjectURL(currentPdfBlobUrl);
    currentPdfBlobUrl = null;
  }

  const contenedor = $('pdf-pages-container');
  if (contenedor) contenedor.innerHTML = '';

  const dlLink = $('btn-pdf-download-direct');
  if (dlLink) {
    dlLink.href = '#';
    dlLink.removeAttribute('download');
  }
  const openTabLink = $('btn-pdf-open-tab');
  if (openTabLink) openTabLink.href = '#';
}

function cerrarModalSuperior() {
  const abiertos = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden)'));
  if (abiertos.length === 0) return false;
  const ultimo = abiertos[abiertos.length - 1];
  if (ultimo.id === 'modal-pdf-viewer') cerrarVisorPdf();
  else ultimo.classList.add('hidden');
  return true;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cerrarModalSuperior();
});

$('btn-pdf-zoom-in')?.addEventListener('click', async () => {
  if (!currentPdfDoc || currentPdfZoom >= 2.2) return;
  currentPdfZoom = Math.min(2.2, +(currentPdfZoom + 0.25).toFixed(2));
  await renderizarPaginasPdf();
});

$('btn-pdf-zoom-out')?.addEventListener('click', async () => {
  if (!currentPdfDoc || currentPdfZoom <= 0.75) return;
  currentPdfZoom = Math.max(0.75, +(currentPdfZoom - 0.25).toFixed(2));
  await renderizarPaginasPdf();
});

// ============================================================================
// INSTALACIÓN PWA
// ============================================================================
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  $('install-banner-login')?.classList.add('hidden');
  $('btn-install-pwa-top')?.classList.add('hidden');
  showToast('Aplicación instalada correctamente ✓');
});

async function manejarInstalacionPWA() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') deferredInstallPrompt = null;
  } else {
    $('modal-install-help').classList.remove('hidden');
  }
}

$('btn-install-pwa-login')?.addEventListener('click', manejarInstalacionPWA);
$('btn-install-pwa-top')?.addEventListener('click', manejarInstalacionPWA);

if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) {
  $('install-banner-login')?.classList.add('hidden');
  $('btn-install-pwa-top')?.classList.add('hidden');
}

// ============================================================================
// 1. AUTENTICACIÓN Y NAVEGACIÓN POR ROLES (INCLUYE ROL COORDINADOR)
// ============================================================================
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;
  const btn = $('btn-login');
  ocultarErrorLogin();
  btn.disabled = true;
  btn.textContent = 'Verificando...';

  const email = $('login-email').value.trim();
  const password = $('login-password').value;

  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      const esErrorRed = /fetch|network|failed to fetch|load failed/i.test(error.message || '');
      mostrarErrorLogin(
        esErrorRed
          ? 'No se pudo conectar con el servidor. Revisa tu conexión e intenta nuevamente.'
          : 'Correo o contraseña incorrectos.'
      );
      return;
    }

    await cargarPerfilYArrancar(data.user);
  } catch (err) {
    mostrarErrorLogin('No se pudo conectar con el servidor: ' + (err?.message || err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ingresar al Sistema';
  }
});

$('btn-logout').addEventListener('click', async () => {
  await supabase.auth.signOut({ scope: 'local' });
  sessionStorage.clear();
  location.reload();
});

async function cargarPerfilYArrancar(user) {
  currentUser = user;
  const { data: perfil, error } = await supabase
    .from('perfiles')
    .select('*')
    .eq('id', user.id)
    .single();

  if (error && error.code !== 'PGRST116') {
    // Error de red/permisos: no cerramos la sesión para no expulsar al usuario.
    mostrarErrorLogin(
      navigator.onLine
        ? 'No se pudo cargar tu perfil. Intenta nuevamente en unos segundos.'
        : 'Sin conexión a Internet. Conéctate para cargar tu perfil.'
    );
    return;
  }

  if (!perfil || !perfil.activo) {
    await supabase.auth.signOut({ scope: 'local' });
    sessionStorage.clear();
    mostrarErrorLogin('Tu cuenta no tiene un perfil activo asignado.');
    return;
  }

  currentProfile = perfil;
  ocultarErrorLogin();
  $('login-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');

  $('user-fullname').textContent = `${perfil.nombres} ${perfil.apellidos}`;
  $('user-role-badge').textContent = perfil.rol === 'admin' ? 'DIRECTOR / ADMIN' : perfil.rol.toUpperCase();
  $('user-sede-badge').textContent = perfil.sede_id ? SEDES_NOMBRES[perfil.sede_id] : 'TODAS LAS SEDES';

  construirNavegacionPorRol();
}

function construirNavegacionPorRol() {
  const nav = $('main-nav');
  nav.innerHTML = '';

  const tabsPorRol = {
    tutor: [
      { id: 'tab-tutor', label: 'Llamar Asistencia' }
    ],
    secretaria: [
      { id: 'tab-secretaria-faltas', label: 'Control de Faltas y WhatsApp' },
      { id: 'tab-gestion-alumnos', label: 'Gestión de Alumnos' },
      { id: 'tab-secretaria-carga', label: 'Carga Masiva Excel' },
      { id: 'tab-pagos', label: 'Boletas y Cobranzas' }
    ],
    coordinador: [
      { id: 'tab-admin-resumen', label: 'Asistencia de mi Sede' },
      { id: 'tab-gestion-alumnos', label: 'Gestión de Alumnos' },
      { id: 'tab-admin-salones', label: 'Delegar Tutores (Mi Sede)' },
      { id: 'tab-pagos', label: 'Boletas y Cobranzas' }
    ],
    admin: [
      { id: 'tab-admin-resumen', label: 'Consolidado 3 Sedes' },
      { id: 'tab-gestion-alumnos', label: 'Gestión de Alumnos' },
      { id: 'tab-admin-salones', label: 'Salones y Tutores' },
      { id: 'tab-admin-usuarios', label: 'Personal y Roles' },
      { id: 'tab-pagos', label: 'Boletas y Cobranzas' },
      { id: 'tab-finanzas', label: 'Panel Financiero' }
    ]
  };

  const tabs = tabsPorRol[currentProfile.rol] || [];
  tabs.forEach((t, idx) => {
    const btn = document.createElement('button');
    btn.className = `nav-tab ${idx === 0 ? 'active' : ''}`;
    btn.textContent = t.label;
    btn.dataset.target = t.id;
    btn.addEventListener('click', () => activarTab(t.id));
    nav.appendChild(btn);
  });

  if (tabs.length > 0) activarTab(tabs[0].id);
}

function activarTab(tabId) {
  document.querySelectorAll('.nav-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.target === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('hidden', p.id !== tabId);
  });

  if (tabId === 'tab-tutor') initVistaTutor();
  if (tabId === 'tab-secretaria-faltas') initVistaSecretariaFaltas();
  if (tabId === 'tab-gestion-alumnos') initVistaGestionAlumnos();
  if (tabId === 'tab-secretaria-carga') initVistaSecretariaCarga();
  if (tabId === 'tab-admin-resumen') initVistaAdminResumen();
  if (tabId === 'tab-admin-salones') initVistaAdminSalones();
  if (tabId === 'tab-admin-usuarios') initVistaAdminUsuarios();
  if (tabId === 'tab-pagos') {
    initVistaPagos({ profile: currentProfile, abrirVisorPdf, showToast });
  }
  if (tabId === 'tab-finanzas') {
    initVistaAdminFinanzas({ profile: currentProfile, abrirVisorPdf, showToast });
  }
}

// ============================================================================
// 2. VISTA TUTOR: LLAMADO DE LISTA (EDICIÓN REPETIDA SOLO HOY + BLINDAJE JUSTIF.)
// ============================================================================
async function initVistaTutor() {
  const sedeSelect = $('tutor-sede');
  sedeSelect.innerHTML = `<option value="${currentProfile.sede_id}">${SEDES_NOMBRES[currentProfile.sede_id]}</option>`;
  if (!$('tutor-fecha').value) $('tutor-fecha').value = fechaHoyPeru();
  await cargarGradosTutor();
}

async function cargarGradosTutor() {
  const sedeId = currentProfile.sede_id;
  const turno = $('tutor-turno').value;

  const { data: grados, error } = await supabase
    .from('grados')
    .select('*, tutor:perfiles!tutor_id(nombres, apellidos), tutor2:perfiles!tutor_id_2(nombres, apellidos)')
    .eq('sede_id', sedeId)
    .eq('turno', turno)
    .eq('activo', true)
    .order('nivel')
    .order('nombre');

  if (error) {
    showToast('No se pudieron cargar los salones: ' + error.message);
    return;
  }

  const asignados = (grados || []).filter(
    g => g.tutor_id === currentProfile.id || g.tutor_id_2 === currentProfile.id
  );
  const listaFinal = asignados.length > 0 ? asignados : (grados || []);

  if (asignados.length === 0 && (grados || []).length > 0 && !avisoSalonesMostrado) {
    avisoSalonesMostrado = true;
    showToast('No tienes salones asignados: se muestran todos los de tu sede.');
  }

  const select = $('tutor-grado');
  const seleccionAnterior = select.value;
  select.innerHTML = listaFinal.length
    ? listaFinal.map(g => `<option value="${g.id}">${escapeHtml(g.nivel)} — ${escapeHtml(g.nombre)}</option>`).join('')
    : '<option value="">Sin grados disponibles</option>';

  if (seleccionAnterior && listaFinal.some(g => g.id === seleccionAnterior)) {
    select.value = seleccionAnterior;
  }

  window._gradosCacheTutor = listaFinal;
  await cargarListaAlumnosTutor();
}

$('tutor-turno').addEventListener('change', cargarGradosTutor);
$('tutor-grado').addEventListener('change', cargarListaAlumnosTutor);
$('tutor-fecha').addEventListener('change', cargarListaAlumnosTutor);

async function cargarListaAlumnosTutor() {
  const gradoId = $('tutor-grado').value;
  let fecha = $('tutor-fecha').value;

  if (!gradoId) {
    tutorAlumnos = [];
    tutorAsistenciasMap = {};
    tutorGradoActual = null;
    $('tutor-students-tbody').innerHTML =
      '<tr><td colspan="4" class="empty-cell">Selecciona un grado para cargar la lista.</td></tr>';
    $('tutor-salon-meta').classList.add('hidden');
    $('tutor-quick-bar').classList.add('hidden');
    $('tutor-date-lock-banner').classList.add('hidden');
    $('btn-open-add-student').disabled = true;
    $('btn-tutor-pdf').disabled = true;
    $('btn-save-attendance').disabled = true;
    $('btn-mark-all-present').disabled = true;
    $('tutor-total-count').textContent = '0';
    $('count-p').textContent = '0';
    $('count-f').textContent = '0';
    $('count-fj').textContent = '0';
    return;
  }

  if (!fecha) {
    fecha = fechaHoyPeru();
    $('tutor-fecha').value = fecha;
  }

  tutorGradoActual = (window._gradosCacheTutor || []).find(g => g.id === gradoId);
  $('btn-open-add-student').disabled = false;

  const tutoresTexto = formatearTutoresSalon(tutorGradoActual);
  $('tutor-encargado-nombre').textContent = tutoresTexto !== 'Sin asignar'
    ? tutoresTexto
    : `${currentProfile.nombres} ${currentProfile.apellidos}`;
  $('tutor-salon-meta').classList.remove('hidden');

  const [resAlumnos, resAsistencias] = await Promise.all([
    supabase
      .from('alumnos')
      .select('*')
      .or(`grado_id.eq.${gradoId},grado_id_2.eq.${gradoId}`)
      .eq('activo', true)
      .order('apellidos', { ascending: true })
      .order('nombres', { ascending: true }),
    supabase
      .from('asistencias')
      .select('*, justificador:perfiles!justificado_por(nombres, apellidos)')
      .eq('grado_id', gradoId)
      .eq('fecha', fecha)
  ]);

  if (resAlumnos.error || resAsistencias.error) {
    showToast('No se pudo cargar la lista: ' + (resAlumnos.error || resAsistencias.error).message);
    return;
  }

  tutorAlumnos = resAlumnos.data || [];
  tutorAsistenciasMap = {};
  (resAsistencias.data || []).forEach(a => {
    tutorAsistenciasMap[a.alumno_id] = a;
  });

  $('tutor-total-count').textContent = tutorAlumnos.length;
  renderTablaTutor();
}

function renderTablaTutor() {
  const tbody = $('tutor-students-tbody');
  const fechaSeleccionada = $('tutor-fecha').value;
  const esHoy = fechaSeleccionada === fechaHoyPeru();

  $('tutor-date-lock-banner')?.classList.toggle('hidden', esHoy || tutorAlumnos.length === 0);

  if (tutorAlumnos.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">No hay alumnos activos en este salón. Usa "+ Agregar alumno" para registrar.</td></tr>';
    $('tutor-quick-bar').classList.add('hidden');
    $('btn-save-attendance').disabled = true;
    $('btn-mark-all-present').disabled = true;
    $('btn-tutor-pdf').disabled = true;
    return;
  }

  $('tutor-quick-bar').classList.remove('hidden');
  $('btn-save-attendance').disabled = !esHoy;
  $('btn-mark-all-present').disabled = !esHoy;
  $('btn-tutor-pdf').disabled = false;

  tbody.innerHTML = tutorAlumnos.map((al, index) => {
    const reg = tutorAsistenciasMap[al.id];
    const estado = reg?.estado || '';
    const esJustificada = estado === 'falta_justificada';
    const secNombre = reg?.justificador
      ? `${reg.justificador.nombres} ${reg.justificador.apellidos}`
      : '';

    return `
      <tr>
        <td style="text-align:center; font-weight:700;">${index + 1}</td>
        <td>
          <strong>${escapeHtml(al.apellidos)}</strong>, ${escapeHtml(al.nombres)}
          <div class="muted" style="font-size:0.78rem;">
            DNI: <strong>${escapeHtml(al.dni || 'Sin DNI')}</strong>${al.nombre_apoderado ? ` • Apod: ${escapeHtml(al.nombre_apoderado)}` : ''}
          </div>
        </td>
        <td style="text-align:center;">
          ${esJustificada
            ? `<span class="badge badge-amber">Falta Justificada</span>
               ${secNombre ? `<div class="muted" style="font-size:0.75rem; margin-top:2px;">Por: ${escapeHtml(secNombre)}</div>` : ''}`
            : `<div class="att-toggle-group">
                <button type="button" class="att-btn ${estado === 'presente' ? 'selected-present' : ''}" data-al="${al.id}" data-est="presente" ${!esHoy ? 'disabled' : ''}>Presente</button>
                <button type="button" class="att-btn ${estado === 'falta' ? 'selected-falta' : ''}" data-al="${al.id}" data-est="falta" ${!esHoy ? 'disabled' : ''}>Falta</button>
              </div>`
          }
        </td>
        <td style="text-align:center;">
          <div style="display:flex; gap:6px; justify-content:center; flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-outline" data-edit-al-id="${al.id}">Editar</button>
            <button type="button" class="btn btn-sm btn-danger-outline" data-retirar-id="${al.id}" data-retirar-name="${escapeHtml(al.apellidos + ', ' + al.nombres)}">
              Retirar
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  if (esHoy) {
    tbody.querySelectorAll('.att-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const alId = btn.dataset.al;
        const est = btn.dataset.est;
        tutorAsistenciasMap[alId] = { ...(tutorAsistenciasMap[alId] || {}), estado: est };
        renderTablaTutor();
      });
    });
  }

  tbody.querySelectorAll('[data-edit-al-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const al = tutorAlumnos.find(x => x.id === btn.dataset.editAlId);
      if (al) abrirModalEditarAlumno(al);
    });
  });

  tbody.querySelectorAll('[data-retirar-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      $('retirar-alumno-id').value = btn.dataset.retirarId;
      $('retirar-alumno-nombre').textContent = `Estudiante: ${btn.dataset.retirarName}`;
      $('modal-retirar-alumno').classList.remove('hidden');
    });
  });

  actualizarContadoresTutor();
}

// RETIRAR ALUMNO (LÓGICO O DEFINITIVO)
$('btn-confirmar-retiro-logico').addEventListener('click', async () => {
  if (!verificarConexionOnline()) return;
  const id = $('retirar-alumno-id').value;
  const { error } = await supabase.from('alumnos').update({ activo: false }).eq('id', id);
  if (error) {
    alert('Error al retirar alumno: ' + error.message);
    return;
  }
  $('modal-retirar-alumno').classList.add('hidden');
  showToast('Alumno retirado de la lista de asistencia ✓');
  if (!$('tab-tutor').classList.contains('hidden')) await cargarListaAlumnosTutor();
  if (!$('tab-gestion-alumnos').classList.contains('hidden')) await cargarListaGestionAlumnos();
});

$('btn-confirmar-eliminar-bd').addEventListener('click', async () => {
  if (!verificarConexionOnline()) return;
  const id = $('retirar-alumno-id').value;
  if (!confirm('¿Eliminar definitivamente este estudiante y sus registros de la base de datos?')) return;
  const { error } = await supabase.from('alumnos').delete().eq('id', id);
  if (error) {
    alert('Error al eliminar alumno: ' + error.message);
    return;
  }
  $('modal-retirar-alumno').classList.add('hidden');
  showToast('Alumno eliminado de la base de datos ✓');
  if (!$('tab-tutor').classList.contains('hidden')) await cargarListaAlumnosTutor();
  if (!$('tab-gestion-alumnos').classList.contains('hidden')) await cargarListaGestionAlumnos();
});

function actualizarContadoresTutor() {
  let p = 0, f = 0, fj = 0;
  tutorAlumnos.forEach(al => {
    const st = tutorAsistenciasMap[al.id]?.estado;
    if (st === 'presente') p++;
    else if (st === 'falta') f++;
    else if (st === 'falta_justificada') fj++;
  });
  $('count-p').textContent = p;
  $('count-f').textContent = f;
  $('count-fj').textContent = fj;
}

$('btn-mark-all-present').addEventListener('click', () => {
  if ($('tutor-fecha').value !== fechaHoyPeru()) return;
  tutorAlumnos.forEach(al => {
    if (tutorAsistenciasMap[al.id]?.estado !== 'falta_justificada') {
      tutorAsistenciasMap[al.id] = { ...(tutorAsistenciasMap[al.id] || {}), estado: 'presente' };
    }
  });
  renderTablaTutor();
});

$('btn-save-attendance').addEventListener('click', async () => {
  if (!verificarConexionOnline()) return;

  const fecha = $('tutor-fecha').value;
  if (fecha !== fechaHoyPeru()) {
    alert('Solo puedes guardar asistencia en la fecha de hoy.');
    return;
  }

  const sinMarcar = tutorAlumnos.filter(al => !tutorAsistenciasMap[al.id]?.estado);
  if (sinMarcar.length > 0) {
    alert(`Falta marcar asistencia a ${sinMarcar.length} alumno(s) antes de guardar.`);
    return;
  }

  const btn = $('btn-save-attendance');
  btn.disabled = true;
  btn.textContent = 'Guardando...';

  const turno = tutorGradoActual?.turno || $('tutor-turno').value;
  const gradoId = $('tutor-grado').value;

  if (!gradoId) {
    btn.disabled = false;
    btn.textContent = 'Guardar Asistencia del Salón';
    alert('Selecciona un salón antes de guardar.');
    return;
  }

  try {
    // Verificar en tiempo real qué alumnos ya justificó Secretaría en Supabase para no sobrescribirlos
    const { data: yaJustificados, error: errJust } = await supabase
      .from('asistencias')
      .select('alumno_id')
      .eq('grado_id', gradoId)
      .eq('fecha', fecha)
      .eq('estado', 'falta_justificada');

    if (errJust) throw new Error(errJust.message);

    const idsJustificadosEnBD = new Set((yaJustificados || []).map(x => x.alumno_id));

    const payload = tutorAlumnos
      .filter(al => {
        const estLocal = tutorAsistenciasMap[al.id]?.estado;
        return estLocal !== 'falta_justificada' && !idsJustificadosEnBD.has(al.id);
      })
      .map(al => ({
        sede_id: currentProfile.sede_id,
        turno,
        grado_id: gradoId,
        alumno_id: al.id,
        fecha,
        estado: tutorAsistenciasMap[al.id]?.estado || 'presente',
        registrado_por: currentProfile.id
      }));

    if (payload.length > 0) {
      const { error } = await supabase
        .from('asistencias')
        .upsert(payload, { onConflict: 'alumno_id,fecha,turno' });

      if (error) throw new Error(error.message);
    }

    showToast('Asistencia guardada correctamente ✓');
    await cargarListaAlumnosTutor();
  } catch (err) {
    alert('Error al guardar asistencia: ' + (err?.message || err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar Asistencia del Salón';
  }
});

$('btn-tutor-pdf').addEventListener('click', async () => {
  if (!tutorAlumnos.length) {
    alert('No hay alumnos para generar el PDF.');
    return;
  }
  const filas = tutorAlumnos.map(al => {
    const reg = tutorAsistenciasMap[al.id];
    return {
      dni: al.dni,
      apellidos: al.apellidos,
      nombres: al.nombres,
      estado: reg?.estado || '',
      motivo_justificacion: reg?.motivo_justificacion || '',
      secretaria_nombre: reg?.justificador
        ? `${reg.justificador.nombres} ${reg.justificador.apellidos}`
        : ''
    };
  });

  try {
    await generarPdfSalon({
      sedeId: currentProfile.sede_id,
      turno: $('tutor-turno').value,
      gradoNombre: tutorGradoActual?.nombre || '',
      fecha: $('tutor-fecha').value,
      tutorNombre: $('tutor-encargado-nombre').textContent,
      filas,
      onPreview: abrirVisorPdf
    });
  } catch (err) {
    alert('No se pudo generar el PDF: ' + (err?.message || err));
  }
});

// ============================================================================
// MODAL AGREGAR ALUMNO INDIVIDUAL (TUTOR Y GESTIÓN DE ALUMNOS)
// ============================================================================
async function cargarSalonesSelectorModal(sedeId, turno, selectElement, gradoPreseleccionado = '') {
  const { data: grados, error } = await supabase
    .from('grados')
    .select('*')
    .eq('sede_id', sedeId)
    .eq('turno', turno)
    .eq('activo', true)
    .order('nivel')
    .order('nombre');

  if (error) {
    showToast('No se pudieron cargar los salones: ' + error.message);
    return;
  }

  selectElement.innerHTML = (grados || []).length
    ? grados.map(g => `<option value="${g.id}" ${g.id === gradoPreseleccionado ? 'selected' : ''}>${escapeHtml(g.nivel)} — ${escapeHtml(g.nombre)}</option>`).join('')
    : '<option value="">Sin grados disponibles</option>';
}

async function cargarSalonesDobleTurno(sedeId, selectManana, selectTarde, preseleccionManana = '', preseleccionTarde = '') {
  await Promise.all([
    cargarSalonesSelectorModal(sedeId, 'MAÑANA', selectManana, preseleccionManana),
    cargarSalonesSelectorModal(sedeId, 'TARDE', selectTarde, preseleccionTarde)
  ]);
}

function actualizarEtiquetaSalonPrincipal(prefijo, turno) {
  const label = $(`${prefijo}-label`);
  if (label) label.textContent = turno === 'AMBOS' ? 'Salón de MAÑANA *' : 'Grado / Ciclo *';
}

async function actualizarSalonesAgregar() {
  const sede = $('st-sede-select').value;
  const turno = $('st-turno-select').value;
  const wrap = $('st-grado2-wrap');
  const g1 = $('st-grado-select');
  const g2 = $('st-grado2-select');

  if (turno === 'AMBOS') {
    await cargarSalonesDobleTurno(sede, g1, g2);
    wrap?.classList.remove('hidden');
  } else {
    await cargarSalonesSelectorModal(sede, turno, g1);
    wrap?.classList.add('hidden');
    if (g2) g2.innerHTML = '';
  }

  actualizarEtiquetaSalonPrincipal('st-grado', turno);
  validarCamposAlumnoNuevo();
}

async function actualizarSalonesEditar(preseleccion1 = '', preseleccion2 = '') {
  const sede = $('edit-st-sede').value;
  const turno = $('edit-st-turno').value;
  const wrap = $('edit-st-grado2-wrap');
  const g1 = $('edit-st-grado');
  const g2 = $('edit-st-grado2');

  if (turno === 'AMBOS') {
    await cargarSalonesDobleTurno(sede, g1, g2, preseleccion1, preseleccion2);
    wrap?.classList.remove('hidden');
  } else {
    await cargarSalonesSelectorModal(sede, turno, g1, preseleccion1);
    wrap?.classList.add('hidden');
    if (g2) g2.innerHTML = '';
  }

  actualizarEtiquetaSalonPrincipal('edit-st-grado', turno);
}

$('btn-open-add-student').addEventListener('click', async () => {
  addStudentContextMode = 'tutor';
  $('form-add-student').reset();
  $('st-form-error').classList.add('hidden');
  $('st-ubicacion-extra').classList.remove('hidden');
  $('btn-submit-student').disabled = true;

  $('st-sede-select').value = currentProfile.sede_id;
  $('st-sede-select').disabled = true;
  $('st-turno-select').value = $('tutor-turno').value;

  $('modal-student-context').textContent =
    `${SEDES_NOMBRES[currentProfile.sede_id]} • ${$('tutor-turno').value} • ${tutorGradoActual?.nombre || ''}`;

  await actualizarSalonesAgregar();
  if ($('st-grado-select')) $('st-grado-select').value = $('tutor-grado').value;
  $('modal-add-student').classList.remove('hidden');
});

$('btn-gestion-new-student')?.addEventListener('click', async () => {
  addStudentContextMode = 'gestion';
  $('form-add-student').reset();
  $('st-form-error').classList.add('hidden');
  $('st-ubicacion-extra').classList.remove('hidden');
  $('btn-submit-student').disabled = true;

  const sedeDefault = currentProfile.rol === 'admin' ? $('gest-sede').value : currentProfile.sede_id;
  $('st-sede-select').value = sedeDefault;
  $('st-sede-select').disabled = currentProfile.rol !== 'admin';
  $('st-turno-select').value = 'MAÑANA';
  $('modal-student-context').textContent = 'Registro individual de estudiante';

  await actualizarSalonesAgregar();
  $('modal-add-student').classList.remove('hidden');
});

['st-sede-select', 'st-turno-select'].forEach(id => {
  $(id)?.addEventListener('change', actualizarSalonesAgregar);
});

function validarCamposAlumnoNuevo() {
  const dni = $('st-dni').value.trim();
  const apellidos = $('st-apellidos').value.trim();
  const nombres = $('st-nombres').value.trim();
  const apoderado = $('st-apoderado').value.trim();
  const celular = $('st-celular').value.trim();
  const turno = $('st-turno-select').value;
  const gradoOk = Boolean($('st-grado-select').value);
  const grado2Ok = turno !== 'AMBOS' || Boolean($('st-grado2-select').value);

  const valido =
    /^[0-9]{8}$/.test(dni) &&
    apellidos.length >= 2 &&
    nombres.length >= 2 &&
    apoderado.length >= 3 &&
    /^9[0-9]{8}$/.test(celular) &&
    gradoOk &&
    grado2Ok;

  $('btn-submit-student').disabled = !valido;
  return valido;
}

['st-dni', 'st-apellidos', 'st-nombres', 'st-apoderado', 'st-celular', 'st-grado-select', 'st-grado2-select'].forEach(id => {
  $(id)?.addEventListener('input', validarCamposAlumnoNuevo);
  $(id)?.addEventListener('change', validarCamposAlumnoNuevo);
});

$('form-add-student').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;
  if (!validarCamposAlumnoNuevo()) return;

  const btn = $('btn-submit-student');
  btn.disabled = true;

  const sedeId = $('st-sede-select').value;
  const turno = $('st-turno-select').value;
  const gradoId = $('st-grado-select').value;
  const gradoId2 = turno === 'AMBOS' ? $('st-grado2-select').value : null;

  try {
    const { error } = await supabase.from('alumnos').insert({
      sede_id: sedeId,
      turno,
      grado_id: gradoId,
      grado_id_2: gradoId2,
      dni: $('st-dni').value.trim(),
      apellidos: $('st-apellidos').value.trim(),
      nombres: $('st-nombres').value.trim(),
      nombre_apoderado: $('st-apoderado').value.trim(),
      celular_apoderado: $('st-celular').value.trim()
    });

    if (error) {
      $('st-form-error').textContent = error.code === '23505'
        ? 'Ya existe un estudiante registrado con ese número de DNI.'
        : 'Error al guardar: ' + error.message;
      $('st-form-error').classList.remove('hidden');
      return;
    }

    $('modal-add-student').classList.add('hidden');
    showToast('Alumno registrado correctamente ✓');
    if (addStudentContextMode === 'tutor') await cargarListaAlumnosTutor();
    else await cargarListaGestionAlumnos();
  } catch (err) {
    $('st-form-error').textContent = 'Error de conexión: ' + (err?.message || err);
    $('st-form-error').classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

// ============================================================================
// MODAL EDITAR ALUMNO (DATOS, CAMBIO DE SALÓN O TURNO)
// ============================================================================
async function abrirModalEditarAlumno(al) {
  $('edit-st-error').classList.add('hidden');
  $('edit-st-id').value = al.id;
  $('edit-st-sede').value = al.sede_id;
  $('edit-st-sede').disabled = currentProfile.rol !== 'admin';
  $('edit-st-turno').value = al.turno;
  $('edit-st-dni').value = al.dni || '';
  $('edit-st-apellidos').value = al.apellidos || '';
  $('edit-st-nombres').value = al.nombres || '';
  $('edit-st-apoderado').value = al.nombre_apoderado || '';
  $('edit-st-celular').value = al.celular_apoderado || '';

  await actualizarSalonesEditar(
    al.grado_id,
    al.turno === 'AMBOS' ? (al.grado_id_2 || '') : ''
  );
  $('modal-edit-student').classList.remove('hidden');
}

['edit-st-sede', 'edit-st-turno'].forEach(id => {
  $(id)?.addEventListener('change', async () => {
    await actualizarSalonesEditar();
  });
});

$('form-edit-student')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;
  const id = $('edit-st-id').value;
  const dni = $('edit-st-dni').value.trim();
  const apellidos = $('edit-st-apellidos').value.trim();
  const nombres = $('edit-st-nombres').value.trim();
  const apoderado = $('edit-st-apoderado').value.trim();
  const celular = $('edit-st-celular').value.trim();
  const turno = $('edit-st-turno').value;
  const gradoId = $('edit-st-grado').value;
  const gradoId2 = turno === 'AMBOS' ? $('edit-st-grado2').value : null;

  if (!/^[0-9]{8}$/.test(dni)) {
    $('edit-st-error').textContent = 'El DNI debe tener exactamente 8 dígitos numéricos.';
    $('edit-st-error').classList.remove('hidden');
    return;
  }
  if (!/^9[0-9]{8}$/.test(celular)) {
    $('edit-st-error').textContent = 'El celular debe tener 9 dígitos y empezar con 9.';
    $('edit-st-error').classList.remove('hidden');
    return;
  }
  if (!gradoId) {
    $('edit-st-error').textContent = 'Selecciona un salón válido.';
    $('edit-st-error').classList.remove('hidden');
    return;
  }
  if (turno === 'AMBOS' && !gradoId2) {
    $('edit-st-error').textContent = 'Para AMBOS turnos debes seleccionar el salón de la tarde.';
    $('edit-st-error').classList.remove('hidden');
    return;
  }

  const btn = $('btn-save-edit-student');
  btn.disabled = true;

  try {
    const { error } = await supabase
      .from('alumnos')
      .update({
        sede_id: $('edit-st-sede').value,
        turno,
        grado_id: gradoId,
        grado_id_2: gradoId2,
        dni,
        apellidos,
        nombres,
        nombre_apoderado: apoderado,
        celular_apoderado: celular
      })
      .eq('id', id);

    if (error) {
      $('edit-st-error').textContent = error.code === '23505'
        ? 'Ya existe otro alumno registrado con ese mismo DNI.'
        : 'Error al actualizar: ' + error.message;
      $('edit-st-error').classList.remove('hidden');
      return;
    }

    $('modal-edit-student').classList.add('hidden');
    showToast('Datos del alumno actualizados ✓');
    if (!$('tab-tutor').classList.contains('hidden')) await cargarListaAlumnosTutor();
    if (!$('tab-gestion-alumnos').classList.contains('hidden')) await cargarListaGestionAlumnos();
  } catch (err) {
    $('edit-st-error').textContent = 'Error de conexión: ' + (err?.message || err);
    $('edit-st-error').classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

// ============================================================================
// VISTA GESTIÓN DE ALUMNOS (SECRETARÍA, COORDINADOR Y DIRECTOR)
// ============================================================================
async function initVistaGestionAlumnos() {
  const sedeSel = $('gest-sede');
  if (currentProfile.rol !== 'admin') {
    sedeSel.value = currentProfile.sede_id;
    sedeSel.disabled = true;
  } else {
    sedeSel.disabled = false;
  }
  await cargarSalonesFiltroGestion();
  await cargarListaGestionAlumnos();
}

async function cargarSalonesFiltroGestion() {
  const sede = currentProfile.rol !== 'admin' ? currentProfile.sede_id : $('gest-sede').value;
  const turno = $('gest-turno').value;
  const seleccionAnterior = $('gest-grado').value;

  let q = supabase.from('grados').select('*').eq('sede_id', sede).eq('activo', true).order('nombre');
  if (turno !== 'TODOS') q = q.eq('turno', turno);

  const { data: grados, error } = await q;
  if (error) {
    showToast('No se pudieron cargar los salones: ' + error.message);
    return;
  }

  $('gest-grado').innerHTML = '<option value="TODOS">Todos los grados</option>' +
    (grados || []).map(g => `<option value="${g.id}">${escapeHtml(g.nombre)} (${g.turno})</option>`).join('');

  if (seleccionAnterior && (grados || []).some(g => g.id === seleccionAnterior)) {
    $('gest-grado').value = seleccionAnterior;
  }
}

$('gest-sede')?.addEventListener('change', async () => {
  await cargarSalonesFiltroGestion();
  await cargarListaGestionAlumnos();
});
$('gest-turno')?.addEventListener('change', async () => {
  await cargarSalonesFiltroGestion();
  await cargarListaGestionAlumnos();
});
$('gest-grado')?.addEventListener('change', cargarListaGestionAlumnos);
$('gest-buscar')?.addEventListener('input', renderTablaGestionAlumnos);

async function cargarListaGestionAlumnos() {
  const sede = currentProfile.rol !== 'admin' ? currentProfile.sede_id : $('gest-sede').value;
  const turno = $('gest-turno').value;
  const gradoId = $('gest-grado').value;

  const [resAlumnos, resGrados] = await Promise.all([
    supabase
      .from('alumnos')
      .select('*')
      .eq('sede_id', sede)
      .eq('activo', true)
      .order('apellidos')
      .order('nombres'),
    supabase
      .from('grados')
      .select('id,nombre,turno')
      .eq('sede_id', sede)
  ]);

  if (resAlumnos.error || resGrados.error) {
    showToast('No se pudo cargar la lista de alumnos: ' + (resAlumnos.error || resGrados.error).message);
    return;
  }

  window._gradosMapGestion = new Map((resGrados.data || []).map(g => [g.id, g]));

  // Un alumno AMBOS pertenece a los dos turnos y a los dos salones.
  gestionAlumnosCache = (resAlumnos.data || []).filter(al => {
    if (turno !== 'TODOS' && al.turno !== turno && al.turno !== 'AMBOS') return false;
    if (gradoId !== 'TODOS' && al.grado_id !== gradoId && al.grado_id_2 !== gradoId) return false;
    return true;
  });

  renderTablaGestionAlumnos();
}

function salonesAlumnoGestion(al) {
  const mapa = window._gradosMapGestion || new Map();
  const principal = mapa.get(al.grado_id)?.nombre || '';
  const segundo = al.grado_id_2 ? (mapa.get(al.grado_id_2)?.nombre || '') : '';
  if (!segundo || segundo === principal) return principal;
  return `${principal} / ${segundo}`;
}

function renderTablaGestionAlumnos() {
  const termino = ($('gest-buscar').value || '').trim().toLowerCase();
  const filtrados = gestionAlumnosCache.filter(al => {
    if (!termino) return true;
    const texto = `${al.dni || ''} ${al.apellidos} ${al.nombres} ${al.nombre_apoderado || ''}`.toLowerCase();
    return texto.includes(termino);
  });

  const tbody = $('gest-alumnos-tbody');
  if (!tbody) return;
  if (filtrados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No se encontraron alumnos con esos filtros.</td></tr>';
    return;
  }

  tbody.innerHTML = filtrados.map(al => `
    <tr>
      <td><strong>${escapeHtml(al.dni || '-')}</strong></td>
      <td><strong>${escapeHtml(al.apellidos)}</strong>, ${escapeHtml(al.nombres)}</td>
      <td>${escapeHtml(salonesAlumnoGestion(al))} <small class="muted">(${al.turno})</small></td>
      <td>
        <div>${escapeHtml(al.nombre_apoderado || '-')}</div>
        <small class="muted">${escapeHtml(al.celular_apoderado)}</small>
      </td>
      <td style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-outline" data-gest-edit="${al.id}">Editar / Mover Salón</button>
        <button type="button" class="btn btn-sm btn-danger-outline" data-gest-retirar="${al.id}" data-gest-name="${escapeHtml(al.apellidos + ', ' + al.nombres)}">Retirar</button>
      </td>
    </tr>
  `).join('');

  tbody.querySelectorAll('[data-gest-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const al = gestionAlumnosCache.find(x => x.id === btn.dataset.gestEdit);
      if (al) abrirModalEditarAlumno(al);
    });
  });

  tbody.querySelectorAll('[data-gest-retirar]').forEach(btn => {
    btn.addEventListener('click', () => {
      $('retirar-alumno-id').value = btn.dataset.gestRetirar;
      $('retirar-alumno-nombre').textContent = `Estudiante: ${btn.dataset.gestName}`;
      $('modal-retirar-alumno').classList.remove('hidden');
    });
  });
}

// ============================================================================
// 3. VISTA SECRETARÍA: FALTAS, WHATSAPP Y JUSTIFICACIONES (CON NOMBRE SECRETARIA)
// ============================================================================
async function initVistaSecretariaFaltas() {
  const sedeId = currentProfile.sede_id;
  const seleccionGrado = $('sec-grado').value;
  $('sec-sede').innerHTML = `<option value="${sedeId}">${SEDES_NOMBRES[sedeId]}</option>`;
  if (!$('sec-fecha').value) $('sec-fecha').value = fechaHoyPeru();

  const { data: grados, error } = await supabase
    .from('grados')
    .select('*')
    .eq('sede_id', sedeId)
    .order('turno')
    .order('nombre');

  if (error) {
    showToast('No se pudieron cargar los salones: ' + error.message);
    return;
  }

  $('sec-grado').innerHTML = '<option value="TODOS">Todos los grados</option>' +
    (grados || []).map(g => `<option value="${g.id}">${escapeHtml(g.nombre)} (${g.turno})</option>`).join('');

  if (!['TODOS', ''].includes(seleccionGrado) && (grados || []).some(g => g.id === seleccionGrado)) {
    $('sec-grado').value = seleccionGrado;
  }

  await cargarFaltasSecretaria();
}

['sec-fecha', 'sec-turno', 'sec-grado', 'sec-estado'].forEach(id => {
  $(id).addEventListener('change', cargarFaltasSecretaria);
});

async function cargarFaltasSecretaria() {
  const fecha = $('sec-fecha').value;
  if (!fecha) return;

  const turno = $('sec-turno').value;
  const gradoId = $('sec-grado').value;
  const estado = $('sec-estado').value;

  let query = supabase
    .from('asistencias')
    .select('*, alumnos(dni, nombres, apellidos, nombre_apoderado, celular_apoderado), grados(nombre), justificador:perfiles!justificado_por(nombres, apellidos)')
    .eq('sede_id', currentProfile.sede_id)
    .eq('fecha', fecha)
    .order('updated_at', { ascending: false });

  if (turno !== 'TODOS') query = query.eq('turno', turno);
  if (gradoId !== 'TODOS') query = query.eq('grado_id', gradoId);
  if (estado === 'falta') query = query.eq('estado', 'falta');
  else if (estado === 'FALTAS_Y_JUST') query = query.in('estado', ['falta', 'falta_justificada']);

  const { data, error } = await query;
  const tbody = $('sec-faltas-tbody');

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Error: ${error.message}</td></tr>`;
    return;
  }

  secRegistrosActuales = data || [];

  if (secRegistrosActuales.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No hay registros para los filtros seleccionados.</td></tr>';
    return;
  }

  tbody.innerHTML = secRegistrosActuales.map(r => {
    const alumno = r.alumnos || {};
    const alumnoNombre = `${alumno.apellidos || ''}, ${alumno.nombres || ''}`;
    const cel = alumno.celular_apoderado || '';
    const saludoApoderado = alumno.nombre_apoderado
      ? `Estimado(a) ${alumno.nombre_apoderado}`
      : 'Estimado(a) padre/madre de familia';
    const mensajeWa = encodeURIComponent(
      `${saludoApoderado}, le saludamos de Academia Rockefeller (Sede ${SEDES_NOMBRES[currentProfile.sede_id]}). ` +
      `Le informamos que el estudiante ${alumno.nombres || ''} ${alumno.apellidos || ''} (DNI: ${alumno.dni || '-'}) del salón ${r.grados?.nombre || ''} (Turno ${r.turno}) ` +
      `registró INASISTENCIA el día ${formatearFechaLatam(r.fecha)}. Agradeceremos comunicarse con Secretaría.`
    );

    const secNombre = r.justificador
      ? `${r.justificador.nombres} ${r.justificador.apellidos}`
      : '';

    const estadoHtml =
      r.estado === 'presente' ? '<span class="badge badge-green">Presente</span>' :
      r.estado === 'falta' ? '<span class="badge badge-red">Falta</span>' :
      `<span class="badge badge-amber">Justificada</span>
       <div class="muted" style="font-size:0.78rem; margin-top:3px;">
         <strong>Motivo:</strong> ${escapeHtml(r.motivo_justificacion || '')}<br>
         <strong>Justificó:</strong> ${escapeHtml(secNombre || 'Secretaría')}
       </div>`;

    const waBadge = r.notificado_whatsapp
      ? '<span class="badge badge-green">Avisado ✓</span>'
      : '<span class="badge badge-red">Pendiente</span>';

    return `
      <tr>
        <td>
          <strong>${escapeHtml(alumnoNombre)}</strong>
          <div class="muted" style="font-size:0.78rem;">DNI: ${escapeHtml(alumno.dni || '-')}</div>
        </td>
        <td>${escapeHtml(r.grados?.nombre || '')} <small class="muted">(${r.turno})</small></td>
        <td>
          <div>${escapeHtml(alumno.nombre_apoderado || '-')}</div>
          <strong>${escapeHtml(cel)}</strong>
        </td>
        <td>${estadoHtml}</td>
        <td>${waBadge}</td>
        <td style="display:flex; gap:6px; flex-wrap:wrap;">
          ${r.estado !== 'presente'
            ? `<a href="https://wa.me/51${cel}?text=${mensajeWa}" target="_blank" class="btn-whatsapp" data-wa-id="${r.id}">WhatsApp</a>`
            : ''}
          ${r.estado === 'falta'
            ? `<button type="button" class="btn btn-sm btn-outline" data-just-id="${r.id}" data-just-name="${escapeHtml(alumnoNombre)}">Justificar</button>`
            : ''}
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-wa-id]').forEach(link => {
    link.addEventListener('click', async () => {
      const id = link.dataset.waId;
      try {
        const { error } = await supabase
          .from('asistencias')
          .update({ notificado_whatsapp: true, fecha_notificacion: new Date().toISOString() })
          .eq('id', id);

        if (error) {
          showToast('No se pudo registrar el aviso: ' + error.message);
          return;
        }
        await cargarFaltasSecretaria();
      } catch (err) {
        showToast('No se pudo registrar el aviso: ' + (err?.message || err));
      }
    });
  });

  tbody.querySelectorAll('[data-just-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      $('justify-asistencia-id').value = btn.dataset.justId;
      $('justify-student-name').textContent = `Alumno: ${btn.dataset.justName}`;
      $('justify-secretaria-info').textContent = `Registrado por: ${currentProfile.nombres} ${currentProfile.apellidos}`;
      $('justify-motivo').value = '';
      $('modal-justify').classList.remove('hidden');
    });
  });
}

$('form-justify').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;

  const btn = e.submitter || null;
  if (btn) btn.disabled = true;

  const id = $('justify-asistencia-id').value;
  const motivo = $('justify-motivo').value.trim();

  try {
    const { error } = await supabase
      .from('asistencias')
      .update({ estado: 'falta_justificada', motivo_justificacion: motivo })
      .eq('id', id);

    if (error) throw new Error(error.message);

    $('modal-justify').classList.add('hidden');
    showToast('Falta cambiada a Justificada ✓');
    await cargarFaltasSecretaria();
  } catch (err) {
    alert('No se pudo justificar la falta: ' + (err?.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
});

$('btn-sec-pdf').addEventListener('click', async () => {
  try {
    await generarPdfSecretariaFaltas({
      sedeId: currentProfile.sede_id,
      fecha: $('sec-fecha').value,
      filas: secRegistrosActuales,
      onPreview: abrirVisorPdf
    });
  } catch (err) {
    alert('No se pudo generar el PDF: ' + (err?.message || err));
  }
});

// ============================================================================
// 4. VISTA SECRETARÍA: CARGA MASIVA POR EXCEL ENUMERADO (1 AL 40) CON DNI
// ============================================================================
async function initVistaSecretariaCarga() {
  const sedeId = currentProfile.sede_id;
  $('bulk-sede').innerHTML = `<option value="${sedeId}">${SEDES_NOMBRES[sedeId]}</option>`;
  await cargarGradosBulk();
}

async function cargarGradosBulk() {
  const { data: grados, error } = await supabase
    .from('grados')
    .select('*')
    .eq('sede_id', currentProfile.sede_id)
    .eq('turno', $('bulk-turno').value)
    .order('nivel')
    .order('nombre');

  if (error) {
    showToast('No se pudieron cargar los salones: ' + error.message);
    return;
  }

  const seleccionAnterior = $('bulk-grado').value;

  $('bulk-grado').innerHTML = (grados || []).length
    ? (grados || []).map(g => `<option value="${g.id}">${escapeHtml(g.nivel)} — ${escapeHtml(g.nombre)}</option>`).join('')
    : '<option value="">Sin salones disponibles</option>';

  if (seleccionAnterior && (grados || []).some(g => g.id === seleccionAnterior)) {
    $('bulk-grado').value = seleccionAnterior;
  }
}

$('bulk-turno').addEventListener('change', cargarGradosBulk);

$('btn-download-template').addEventListener('click', () => {
  const wb = XLSX.utils.book_new();
  const filasPlantilla = [];
  for (let i = 1; i <= 40; i++) {
    filasPlantilla.push({
      'N°': i,
      DNI: '',
      Apellidos: '',
      Nombres: '',
      Nombre_Apoderado: '',
      Celular_Apoderado: ''
    });
  }
  const ws = XLSX.utils.json_to_sheet(filasPlantilla);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 24 },
    { wch: 22 },
    { wch: 26 },
    { wch: 20 }
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Lista_Alumnos');

  const instrucciones = XLSX.utils.aoa_to_sheet([
    ['Instrucciones para completar la plantilla'],
    [],
    ['1. Llena las columnas DNI, Apellidos, Nombres, Nombre_Apoderado y Celular_Apoderado.'],
    ['2. El DNI debe tener exactamente 8 dígitos y no repetirse.'],
    ['3. El celular del apoderado debe tener 9 dígitos y empezar con 9.'],
    ['4. Deja vacías las filas que no uses. No cambies los nombres de las columnas.'],
    ['5. En la aplicación elige la Sede, el Turno y el Salón destino antes de importar.']
  ]);
  instrucciones['!cols'] = [{ wch: 100 }];
  XLSX.utils.book_append_sheet(wb, instrucciones, 'Instrucciones');

  XLSX.writeFile(wb, 'Plantilla_Alumnos_Enumerada_Rockefeller.xlsx');
});

$('bulk-file-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onerror = () => showToast('No se pudo leer el archivo. Inténtalo nuevamente.');
  reader.onload = (evt) => {
    let wb;
    try {
      wb = XLSX.read(evt.target.result, { type: 'binary' });
    } catch {
      showToast('El archivo no es un Excel válido o está dañado.');
      return;
    }

    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) {
      showToast('El archivo no contiene hojas de cálculo.');
      return;
    }
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

    let errores = 0;
    bulkFilasValidas = [];
    const dnisVistosEnExcel = new Set();
    const htmlRowsList = [];

    rows.forEach((row, idx) => {
      const numero = row['N°'] || row['N'] || row['Numero'] || (idx + 1);
      const dni = String(row.DNI || row.dni || '').replace(/\D/g, '');
      const apellidos = String(row.Apellidos || row.apellidos || '').trim();
      const nombres = String(row.Nombres || row.nombres || '').trim();
      const apoderado = String(row.Nombre_Apoderado || row.Apoderado || row.apoderado || '').trim();
      const celular = String(row.Celular_Apoderado || row.celular_apoderado || row.Celular || '').replace(/\D/g, '');

      // Omitir filas vacías de la plantilla
      if (!dni && !apellidos && !nombres && !apoderado && !celular) {
        return;
      }

      const problemas = [];
      if (!/^[0-9]{8}$/.test(dni)) {
        problemas.push('DNI inválido (debe tener 8 dígitos)');
      } else if (dnisVistosEnExcel.has(dni)) {
        problemas.push('DNI duplicado dentro del mismo Excel');
      }

      if (apellidos.length < 2) problemas.push('Falta Apellidos');
      if (nombres.length < 2) problemas.push('Falta Nombres');
      if (!/^9[0-9]{8}$/.test(celular)) problemas.push('Celular inválido (9 dígitos empezando con 9)');

      if (problemas.length > 0) {
        errores++;
        htmlRowsList.push(`<tr class="row-invalid">
          <td>${escapeHtml(String(numero))}</td>
          <td>${escapeHtml(dni)}</td>
          <td>${escapeHtml(apellidos)}</td>
          <td>${escapeHtml(nombres)}</td>
          <td>${escapeHtml(apoderado || '-')}</td>
          <td>${escapeHtml(celular)}</td>
          <td><span class="badge badge-red">${problemas.join(' • ')}</span></td>
        </tr>`);
      } else {
        dnisVistosEnExcel.add(dni);
        bulkFilasValidas.push({
          dni,
          nombres,
          apellidos,
          nombre_apoderado: apoderado,
          celular_apoderado: celular
        });
        htmlRowsList.push(`<tr>
          <td>${escapeHtml(String(numero))}</td>
          <td><strong>${escapeHtml(dni)}</strong></td>
          <td>${escapeHtml(apellidos)}</td>
          <td>${escapeHtml(nombres)}</td>
          <td>${escapeHtml(apoderado || '-')}</td>
          <td>${escapeHtml(celular)}</td>
          <td><span class="badge badge-green">Correcto ✓</span></td>
        </tr>`);
      }
    });

    $('bulk-preview-tbody').innerHTML = htmlRowsList.join('');
    $('bulk-preview-box').classList.remove('hidden');

    const summary = $('bulk-validation-summary');
    summary.classList.remove('hidden', 'alert-error', 'alert-success');

    if (bulkFilasValidas.length === 0 && errores === 0) {
      summary.classList.add('alert-error');
      summary.textContent = 'El archivo Excel no contiene alumnos llenados.';
      $('btn-confirm-bulk').disabled = true;
    } else if (errores > 0) {
      summary.classList.add('alert-error');
      summary.textContent = `Se encontraron ${errores} fila(s) con error. Corrige el Excel y vuelve a subirlo.`;
      $('btn-confirm-bulk').disabled = true;
    } else {
      summary.classList.add('alert-success');
      summary.textContent = `${bulkFilasValidas.length} alumnos listos para importar sin errores.`;
      $('btn-confirm-bulk').disabled = false;
    }
  };
  reader.readAsBinaryString(file);
});

$('btn-confirm-bulk').addEventListener('click', async () => {
  if (!verificarConexionOnline()) return;

  const btn = $('btn-confirm-bulk');
  const gradoId = $('bulk-grado').value;

  if (!gradoId) {
    alert('Selecciona el salón destino antes de importar.');
    return;
  }
  if (bulkFilasValidas.length === 0) {
    alert('No hay alumnos válidos para importar.');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Importando...';

  try {
    const dnis = bulkFilasValidas.map(al => al.dni);
    const { data: existentes, error: errExist } = await supabase
      .from('alumnos')
      .select('dni')
      .in('dni', dnis);

    if (errExist) throw new Error(errExist.message);

    if ((existentes || []).length > 0) {
      alert('Estos DNI ya están registrados en el sistema:\n' +
        existentes.map(x => x.dni).join(', '));
      return;
    }

    const payload = bulkFilasValidas.map(al => ({
      sede_id: currentProfile.sede_id,
      turno: $('bulk-turno').value,
      grado_id: gradoId,
      dni: al.dni,
      nombres: al.nombres,
      apellidos: al.apellidos,
      nombre_apoderado: al.nombre_apoderado || '',
      celular_apoderado: al.celular_apoderado
    }));

    const { error } = await supabase.from('alumnos').insert(payload);
    if (error) {
      alert(error.code === '23505'
        ? 'Error: Uno o más alumnos del Excel tienen un DNI que ya está registrado en la base de datos.'
        : 'Error al importar: ' + error.message);
      return;
    }

    showToast(`${payload.length} alumnos importados correctamente ✓`);
    bulkFilasValidas = [];
    $('bulk-file-input').value = '';
    $('bulk-preview-box').classList.add('hidden');
    $('bulk-validation-summary').classList.add('hidden');
  } catch (err) {
    alert('Error al importar: ' + (err?.message || err));
  } finally {
    btn.textContent = 'Importar Alumnos al Salón';
    btn.disabled = $('bulk-preview-box').classList.contains('hidden');
  }
});

// ============================================================================
// 5. VISTA DIRECTOR (ADMIN) Y COORDINADOR: CONSOLIDADO + DETALLE POR ALUMNO
// ============================================================================
async function initVistaAdminResumen() {
  if (!$('admin-fecha').value) $('admin-fecha').value = fechaHoyPeru();
  const sedeSel = $('admin-sede');

  if (currentProfile.rol === 'coordinador') {
    $('resumen-titulo').textContent = `Asistencia de Sede ${SEDES_NOMBRES[currentProfile.sede_id]}`;
    $('resumen-subtitulo').textContent = 'Revisa qué alumnos asistieron, faltaron o tienen justificación en cada salón de tu sede.';
    sedeSel.innerHTML = `<option value="${currentProfile.sede_id}">${SEDES_NOMBRES[currentProfile.sede_id]}</option>`;
    sedeSel.disabled = true;
  } else {
    $('resumen-titulo').textContent = 'Reporte Consolidado por Sedes (Director)';
    $('resumen-subtitulo').textContent = 'Supervisión general y detalle individual de alumnos por salón en Jauja, Huancayo y Acolla.';
    sedeSel.disabled = false;
  }

  await cargarAdminResumen();
}

['admin-sede', 'admin-turno', 'admin-fecha'].forEach(id => {
  $(id).addEventListener('change', cargarAdminResumen);
});

async function cargarAdminResumen() {
  const sede = currentProfile.rol === 'coordinador' ? currentProfile.sede_id : $('admin-sede').value;
  const turno = $('admin-turno').value;
  let fecha = $('admin-fecha').value;
  if (!fecha) {
    fecha = fechaHoyPeru();
    $('admin-fecha').value = fecha;
  }

  let qGrados = supabase
    .from('grados')
    .select('*, tutor:perfiles!tutor_id(nombres, apellidos), tutor2:perfiles!tutor_id_2(nombres, apellidos)')
    .eq('activo', true)
    .order('sede_id')
    .order('turno')
    .order('nombre');

  let qAsist = supabase
    .from('asistencias')
    .select('grado_id, alumno_id, estado, motivo_justificacion, justificador:perfiles!justificado_por(nombres, apellidos)')
    .eq('fecha', fecha);

  if (sede !== 'TODAS') {
    qGrados = qGrados.eq('sede_id', sede);
    qAsist = qAsist.eq('sede_id', sede);
  }
  if (turno !== 'TODOS') {
    qGrados = qGrados.eq('turno', turno);
    qAsist = qAsist.eq('turno', turno);
  }

  const [resGrados, resAsist] = await Promise.all([qGrados, qAsist]);

  if (resGrados.error || resAsist.error) {
    showToast('No se pudo cargar el resumen: ' + (resGrados.error || resAsist.error).message);
    return;
  }

  const grados = resGrados.data || [];
  const asistencias = resAsist.data || [];

  let totP = 0, totF = 0, totFJ = 0;
  asistencias.forEach(a => {
    if (a.estado === 'presente') totP++;
    else if (a.estado === 'falta') totF++;
    else if (a.estado === 'falta_justificada') totFJ++;
  });

  $('kpi-total').textContent = totP + totF + totFJ;
  $('kpi-presentes').textContent = totP;
  $('kpi-faltas').textContent = totF;
  $('kpi-justificadas').textContent = totFJ;

  adminResumenActual = grados.map(g => {
    const delSalon = asistencias.filter(a => a.grado_id === g.id);
    return {
      grado_id: g.id,
      sede_id: g.sede_id,
      turno: g.turno,
      grado_nombre: g.nombre,
      tutor_nombre: formatearTutoresSalon(g),
      presentes: delSalon.filter(a => a.estado === 'presente').length,
      faltas: delSalon.filter(a => a.estado === 'falta').length,
      justificadas: delSalon.filter(a => a.estado === 'falta_justificada').length
    };
  });

  if (adminResumenActual.length === 0) {
    $('admin-resumen-tbody').innerHTML =
      '<tr><td colspan="8" class="empty-cell">No hay salones para los filtros seleccionados.</td></tr>';
    return;
  }

  $('admin-resumen-tbody').innerHTML = adminResumenActual.map(r => `
    <tr>
      <td><strong>${SEDES_NOMBRES[r.sede_id]}</strong></td>
      <td>${r.turno}</td>
      <td>${escapeHtml(r.grado_nombre)}</td>
      <td>${escapeHtml(r.tutor_nombre)}</td>
      <td><span class="badge badge-green">${r.presentes}</span></td>
      <td><span class="badge badge-red">${r.faltas}</span></td>
      <td><span class="badge badge-amber">${r.justificadas}</span></td>
      <td>
        <button type="button" class="btn btn-sm btn-outline" data-ver-salon="${r.grado_id}">
          Ver Alumnos
        </button>
      </td>
    </tr>
  `).join('');

  $('admin-resumen-tbody').querySelectorAll('[data-ver-salon]').forEach(btn => {
    btn.addEventListener('click', () => abrirDetalleAlumnosSalon(btn.dataset.verSalon));
  });
}

async function abrirDetalleAlumnosSalon(gradoId) {
  const infoSalon = adminResumenActual.find(r => r.grado_id === gradoId);
  const fecha = $('admin-fecha').value;
  if (!infoSalon) return;

  const [resAlumnos, resAsistencias] = await Promise.all([
    supabase
      .from('alumnos')
      .select('*')
      .or(`grado_id.eq.${gradoId},grado_id_2.eq.${gradoId}`)
      .eq('activo', true)
      .order('apellidos')
      .order('nombres'),
    supabase
      .from('asistencias')
      .select('*, justificador:perfiles!justificado_por(nombres, apellidos)')
      .eq('grado_id', gradoId)
      .eq('fecha', fecha)
  ]);

  if (resAlumnos.error || resAsistencias.error) {
    showToast('No se pudo cargar el detalle: ' + (resAlumnos.error || resAsistencias.error).message);
    return;
  }

  const alumnos = resAlumnos.data || [];
  const asistencias = resAsistencias.data || [];

  const mapAsist = {};
  (asistencias || []).forEach(a => { mapAsist[a.alumno_id] = a; });

  const listaCompleta = (alumnos || []).map(al => {
    const reg = mapAsist[al.id];
    return {
      dni: al.dni,
      apellidos: al.apellidos,
      nombres: al.nombres,
      celular_apoderado: al.celular_apoderado,
      estado: reg?.estado || 'sin_marcar',
      motivo_justificacion: reg?.motivo_justificacion || '',
      secretaria_nombre: reg?.justificador
        ? `${reg.justificador.nombres} ${reg.justificador.apellidos}`
        : ''
    };
  });

  detalleSalonActual = {
    ...infoSalon,
    fecha,
    alumnos: listaCompleta
  };

  $('detalle-salon-titulo').textContent = `${SEDES_NOMBRES[infoSalon.sede_id] || infoSalon.sede_id} • ${infoSalon.grado_nombre} (${infoSalon.turno})`;
  $('detalle-salon-subtitulo').textContent = `Fecha: ${formatearFechaLatam(fecha)} | Tutor(es): ${infoSalon.tutor_nombre}`;
  $('detalle-filtro-estado').value = 'TODOS';
  renderTablaDetalleSalon();
  $('modal-salon-detalle').classList.remove('hidden');
}

function renderTablaDetalleSalon() {
  if (!detalleSalonActual) return;
  const filtro = $('detalle-filtro-estado').value;
  const filtrados = detalleSalonActual.alumnos.filter(a => filtro === 'TODOS' || a.estado === filtro);

  const tbody = $('detalle-salon-tbody');
  if (filtrados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No hay alumnos en esta categoría.</td></tr>';
    return;
  }

  tbody.innerHTML = filtrados.map((a, i) => {
    const badge =
      a.estado === 'presente' ? '<span class="badge badge-green">Presente</span>' :
      a.estado === 'falta' ? '<span class="badge badge-red">Falta</span>' :
      a.estado === 'falta_justificada' ? '<span class="badge badge-amber">Falta Justificada</span>' :
      '<span class="badge">Sin marcar</span>';

    const detalleTexto = a.estado === 'falta_justificada'
      ? `<strong>Motivo:</strong> ${escapeHtml(a.motivo_justificacion)} <br><small class="muted"><strong>Justificó:</strong> ${escapeHtml(a.secretaria_nombre || 'Secretaría')}</small>`
      : (a.estado === 'presente' ? 'Asistió a clases' : (a.estado === 'falta' ? 'No asistió' : '-'));

    return `
      <tr>
        <td style="text-align:center; font-weight:700;">${i + 1}</td>
        <td><strong>${escapeHtml(a.dni || '-')}</strong></td>
        <td><strong>${escapeHtml(a.apellidos)}</strong>, ${escapeHtml(a.nombres)}</td>
        <td>${escapeHtml(a.celular_apoderado)}</td>
        <td>${badge}</td>
        <td>${detalleTexto}</td>
      </tr>
    `;
  }).join('');
}

$('detalle-filtro-estado').addEventListener('change', renderTablaDetalleSalon);

$('btn-detalle-ver-pdf').addEventListener('click', async () => {
  if (!detalleSalonActual) return;
  if (!detalleSalonActual.alumnos || detalleSalonActual.alumnos.length === 0) {
    alert('Este salón no tiene alumnos para incluir en el PDF.');
    return;
  }
  try {
    await generarPdfSalon({
      sedeId: detalleSalonActual.sede_id,
      turno: detalleSalonActual.turno,
      gradoNombre: detalleSalonActual.grado_nombre,
      fecha: detalleSalonActual.fecha,
      tutorNombre: detalleSalonActual.tutor_nombre,
      filas: detalleSalonActual.alumnos,
      onPreview: abrirVisorPdf
    });
  } catch (err) {
    alert('No se pudo generar el PDF: ' + (err?.message || err));
  }
});

$('btn-admin-pdf').addEventListener('click', async () => {
  const sede = currentProfile.rol === 'coordinador' ? currentProfile.sede_id : $('admin-sede').value;
  if (adminResumenActual.length === 0) {
    alert('No hay datos para exportar. Verifica la fecha y los filtros.');
    return;
  }
  try {
    await generarPdfAdminConsolidado({
      sedeFiltro: sede,
      fecha: $('admin-fecha').value,
      filas: adminResumenActual,
      onPreview: abrirVisorPdf
    });
  } catch (err) {
    alert('No se pudo generar el PDF: ' + (err?.message || err));
  }
});

$('btn-admin-pdf-detallado').addEventListener('click', async () => {
  const sede = currentProfile.rol === 'coordinador' ? currentProfile.sede_id : $('admin-sede').value;
  const turno = $('admin-turno').value;
  const fecha = $('admin-fecha').value;

  let qAlumnos = supabase
    .from('alumnos')
    .select('id, grado_id, grado_id_2, turno, dni, apellidos, nombres, celular_apoderado')
    .eq('activo', true)
    .order('apellidos')
    .order('nombres');

  let qAsist = supabase
    .from('asistencias')
    .select('alumno_id, grado_id, estado, motivo_justificacion, justificador:perfiles!justificado_por(nombres, apellidos)')
    .eq('fecha', fecha);

  if (sede !== 'TODAS') {
    qAlumnos = qAlumnos.eq('sede_id', sede);
    qAsist = qAsist.eq('sede_id', sede);
  }
  if (turno !== 'TODOS') {
    qAlumnos = qAlumnos.or(`turno.eq.${turno},turno.eq.AMBOS`);
    qAsist = qAsist.eq('turno', turno);
  }

  const [resAlumnos, resAsistencias] = await Promise.all([qAlumnos, qAsist]);

  if (resAlumnos.error || resAsistencias.error) {
    alert('No se pudo cargar la información: ' + (resAlumnos.error || resAsistencias.error).message);
    return;
  }

  const alumnos = resAlumnos.data || [];
  const asistencias = resAsistencias.data || [];
  // Un alumno de AMBOS turnos puede tener una asistencia por salón y turno.
  const mapAsist = {};
  (asistencias || []).forEach(a => { mapAsist[`${a.alumno_id}|${a.grado_id}`] = a; });

  const bloquesSalones = adminResumenActual
    .map(salon => {
      const alsSalon = (alumnos || [])
        .filter(a => a.grado_id === salon.grado_id || a.grado_id_2 === salon.grado_id)
        .map(a => {
          const reg = mapAsist[`${a.id}|${salon.grado_id}`];
          return {
            dni: a.dni,
            apellidos: a.apellidos,
            nombres: a.nombres,
            celular_apoderado: a.celular_apoderado,
            estado: reg?.estado || 'sin_marcar',
            motivo_justificacion: reg?.motivo_justificacion || '',
            secretaria_nombre: reg?.justificador
              ? `${reg.justificador.nombres} ${reg.justificador.apellidos}`
              : ''
          };
        });
      return { ...salon, alumnos: alsSalon };
    })
    .filter(b => b.alumnos.length > 0);

  if (bloquesSalones.length === 0) {
    alert('No hay alumnos para exportar con los filtros seleccionados.');
    return;
  }

  try {
    await generarPdfDetalladoSedes({
      sedeFiltro: sede,
      fecha,
      bloquesSalones,
      onPreview: abrirVisorPdf
    });
  } catch (err) {
    alert('No se pudo generar el PDF: ' + (err?.message || err));
  }
});

$('btn-admin-export-excel').addEventListener('click', async () => {
  const sedeFiltro = currentProfile.rol === 'coordinador' ? currentProfile.sede_id : $('admin-sede').value;

  let qAl = supabase
    .from('alumnos')
    .select('sede_id, turno, grado_id, grado_id_2, dni, nombres, apellidos, nombre_apoderado, celular_apoderado, activo, grados(nombre), grado2:grados!grado_id_2(nombre)');
  let qAs = supabase
    .from('asistencias')
    .select('fecha, sede_id, turno, estado, motivo_justificacion, alumnos(dni, apellidos, nombres), grados(nombre), justificador:perfiles!justificado_por(nombres, apellidos)');

  if (sedeFiltro !== 'TODAS') {
    qAl = qAl.eq('sede_id', sedeFiltro);
    qAs = qAs.eq('sede_id', sedeFiltro);
  }

  const [resAl, resAs] = await Promise.all([qAl, qAs]);

  if (resAl.error || resAs.error) {
    alert('No se pudo generar el respaldo: ' + (resAl.error || resAs.error).message);
    return;
  }

  const alumnos = resAl.data || [];
  const asistencias = resAs.data || [];

  const wb = XLSX.utils.book_new();
  const wsAl = XLSX.utils.json_to_sheet((alumnos || []).map(a => ({
    Sede: SEDES_NOMBRES[a.sede_id] || a.sede_id,
    Turno: a.turno,
    Salon: a.grados?.nombre || '',
    DNI: a.dni || '',
    Apellidos: a.apellidos,
    Nombres: a.nombres,
    Nombre_Apoderado: a.nombre_apoderado || '',
    Celular_Apoderado: a.celular_apoderado,
    Estado_Alumno: a.activo ? 'Activo' : 'Retirado'
  })));
  const wsAs = XLSX.utils.json_to_sheet((asistencias || []).map(x => ({
    Fecha: x.fecha,
    Sede: SEDES_NOMBRES[x.sede_id] || x.sede_id,
    Turno: x.turno,
    Salon: x.grados?.nombre || '',
    DNI: x.alumnos?.dni || '',
    Alumno: `${x.alumnos?.apellidos || ''}, ${x.alumnos?.nombres || ''}`,
    Estado: x.estado,
    Motivo: x.motivo_justificacion || '',
    Justificado_Por: x.justificador ? `${x.justificador.nombres} ${x.justificador.apellidos}` : ''
  })));

  XLSX.utils.book_append_sheet(wb, wsAl, 'Alumnos');
  XLSX.utils.book_append_sheet(wb, wsAs, 'Asistencias');
  XLSX.writeFile(wb, `Respaldo_Academia_Rockefeller_${fechaHoyPeru()}.xlsx`);
});

// ============================================================================
// 6. SALONES Y TUTORES (ADMIN Y COORDINADOR — MÁXIMO 2 TUTORES POR SALÓN)
// ============================================================================
async function initVistaAdminSalones() {
  const sedeFilter = $('salones-filter-sede');
  if (currentProfile.rol === 'coordinador') {
    $('salones-titulo').textContent = `Delegar Tutores — Sede ${SEDES_NOMBRES[currentProfile.sede_id]}`;
    $('salones-subtitulo').textContent = 'Asigna 1 o hasta 2 tutores encargados para cada salón de tu sede.';
    sedeFilter.innerHTML = `<option value="${currentProfile.sede_id}">${SEDES_NOMBRES[currentProfile.sede_id]}</option>`;
    sedeFilter.disabled = true;
  } else {
    $('salones-titulo').textContent = 'Asignación de Tutores y Creación de Salones';
    $('salones-subtitulo').textContent = 'Cada salón puede tener 1 o como máximo 2 tutores encargados.';
    sedeFilter.disabled = false;
  }

  await cargarTablaSalonesAdmin();
}

['salones-filter-sede', 'salones-filter-turno'].forEach(id => {
  $(id).addEventListener('change', cargarTablaSalonesAdmin);
});

async function cargarTablaSalonesAdmin() {
  const sede = currentProfile.rol === 'coordinador' ? currentProfile.sede_id : $('salones-filter-sede').value;
  const turno = $('salones-filter-turno').value;

  const [resGrados, resTutores] = await Promise.all([
    supabase.from('grados').select('*').eq('sede_id', sede).eq('turno', turno).order('nivel').order('nombre'),
    supabase.from('perfiles').select('*').eq('sede_id', sede).eq('rol', 'tutor').eq('activo', true)
  ]);

  if (resGrados.error || resTutores.error) {
    showToast('No se pudieron cargar los salones: ' + (resGrados.error || resTutores.error).message);
    return;
  }

  const grados = resGrados.data || [];
  const tutores = resTutores.data || [];

  if (grados.length === 0) {
    $('admin-salones-tbody').innerHTML =
      '<tr><td colspan="5" class="empty-cell">No hay salones para esta sede y turno. Puedes crear uno con el botón de arriba.</td></tr>';
    return;
  }

  $('admin-salones-tbody').innerHTML = grados.map(g => {
    const opts1 = '<option value="">-- Sin tutor asignado --</option>' +
      (tutores || []).map(t => `<option value="${t.id}" ${g.tutor_id === t.id ? 'selected' : ''}>${escapeHtml(t.nombres)} ${escapeHtml(t.apellidos)}</option>`).join('');

    const opts2 = '<option value="">-- Ninguno (solo 1 tutor) --</option>' +
      (tutores || []).map(t => `<option value="${t.id}" ${g.tutor_id_2 === t.id ? 'selected' : ''}>${escapeHtml(t.nombres)} ${escapeHtml(t.apellidos)}</option>`).join('');

    return `
      <tr>
        <td>${escapeHtml(g.nivel)}</td>
        <td><strong>${escapeHtml(g.nombre)}</strong></td>
        <td><select id="sel-tutor1-${g.id}">${opts1}</select></td>
        <td><select id="sel-tutor2-${g.id}">${opts2}</select></td>
        <td><button type="button" class="btn btn-sm btn-primary" data-save-grado="${g.id}">Guardar</button></td>
      </tr>
    `;
  }).join('');

  $('admin-salones-tbody').querySelectorAll('[data-save-grado]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!verificarConexionOnline()) return;
      const id = btn.dataset.saveGrado;
      const tutorId1 = $(`sel-tutor1-${id}`).value || null;
      const tutorId2 = $(`sel-tutor2-${id}`).value || null;

      if (tutorId1 && tutorId2 && tutorId1 === tutorId2) {
        alert('No puedes asignar al mismo tutor dos veces en el mismo salón. Elige tutores distintos o deja el segundo en "Ninguno".');
        return;
      }

      btn.disabled = true;
      try {
        const { error } = await supabase
          .from('grados')
          .update({ tutor_id: tutorId1, tutor_id_2: tutorId2 })
          .eq('id', id);

        if (error) throw new Error(error.message);
        showToast('Tutor(es) asignado(s) al salón ✓');
      } catch (err) {
        alert('No se pudo guardar la asignación: ' + (err?.message || err));
      } finally {
        btn.disabled = false;
      }
    });
  });
}

$('btn-open-new-grado').addEventListener('click', () => {
  $('form-new-grado').reset();
  if (currentProfile.rol === 'coordinador') {
    $('ng-sede').value = currentProfile.sede_id;
    $('ng-sede').disabled = true;
  } else {
    $('ng-sede').disabled = false;
  }
  $('modal-new-grado').classList.remove('hidden');
});

$('form-new-grado').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;

  const btn = e.submitter;
  if (btn) btn.disabled = true;

  const sedeVal = currentProfile.rol === 'coordinador' ? currentProfile.sede_id : $('ng-sede').value;
  const nombre = $('ng-nombre').value.trim();

  if (!sedeVal) {
    alert('Selecciona una sede.');
    if (btn) btn.disabled = false;
    return;
  }
  if (nombre.length < 2) {
    alert('Escribe el nombre del salón.');
    if (btn) btn.disabled = false;
    return;
  }

  try {
    const { error } = await supabase.from('grados').insert({
      sede_id: sedeVal,
      turno: $('ng-turno').value,
      nivel: $('ng-nivel').value,
      nombre
    });

    if (error) throw new Error(error.message);

    $('modal-new-grado').classList.add('hidden');
    showToast('Salón creado correctamente ✓');
    await cargarTablaSalonesAdmin();
  } catch (err) {
    alert('Error al crear salón: ' + (err?.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
});

// ============================================================================
// 7. USUARIOS, EDICIÓN DE PERSONAL/CONTRASEÑAS Y ROLES (ADMIN)
// ============================================================================
let perfilesCache = [];

async function initVistaAdminUsuarios() {
  const { data: perfiles, error } = await supabase
    .from('perfiles')
    .select('*')
    .order('rol')
    .order('sede_id');

  if (error) {
    showToast('No se pudo cargar el personal: ' + error.message);
    return;
  }

  perfilesCache = perfiles || [];

  $('admin-usuarios-tbody').innerHTML = perfilesCache.map(p => `
    <tr>
      <td><strong>${escapeHtml(p.nombres)} ${escapeHtml(p.apellidos)}</strong></td>
      <td><span class="badge badge-gold">${p.rol.toUpperCase()}</span></td>
      <td>${p.sede_id ? SEDES_NOMBRES[p.sede_id] : 'Todas'}</td>
      <td>${p.activo ? '<span class="badge badge-green">Activo</span>' : '<span class="badge badge-red">Inactivo</span>'}</td>
      <td style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-outline" data-edit-user="${p.id}">Editar / Clave</button>
        ${p.id !== currentProfile.id
          ? `<button type="button" class="btn btn-sm btn-outline" data-toggle-user="${p.id}" data-activo="${p.activo}">
              ${p.activo ? 'Desactivar' : 'Activar'}
            </button>
            <button type="button" class="btn btn-sm btn-danger-outline" data-delete-user="${p.id}" data-delete-name="${escapeHtml(p.nombres + ' ' + p.apellidos)}">
              Eliminar
            </button>`
          : '<span class="muted">Tu cuenta (Director)</span>'}
      </td>
    </tr>
  `).join('');

  $('admin-usuarios-tbody').querySelectorAll('[data-edit-user]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = perfilesCache.find(x => x.id === btn.dataset.editUser);
      if (!p) return;
      $('eu-error').classList.add('hidden');
      $('eu-id').value = p.id;
      $('eu-nombres').value = p.nombres || '';
      $('eu-apellidos').value = p.apellidos || '';
      $('eu-rol').value = p.rol;
      $('eu-sede').value = p.sede_id || 'huancayo';
      $('eu-password').value = '';
      $('eu-password').type = 'password';
      $('modal-edit-user').classList.remove('hidden');
    });
  });

  $('admin-usuarios-tbody').querySelectorAll('[data-toggle-user]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!verificarConexionOnline()) return;
      const id = btn.dataset.toggleUser;
      const nuevoEstado = btn.dataset.activo !== 'true';
      btn.disabled = true;
      try {
        const { error } = await supabase.from('perfiles').update({ activo: nuevoEstado }).eq('id', id);
        if (error) throw new Error(error.message);
        showToast('Estado actualizado ✓');
        await initVistaAdminUsuarios();
      } catch (err) {
        alert('No se pudo actualizar el estado: ' + (err?.message || err));
        btn.disabled = false;
      }
    });
  });

  $('admin-usuarios-tbody').querySelectorAll('[data-delete-user]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!verificarConexionOnline()) return;
      const id = btn.dataset.deleteUser;
      const nombre = btn.dataset.deleteName;
      if (!confirm(`¿Seguro que deseas ELIMINAR permanentemente a "${nombre}" del sistema? Esta acción revocará su acceso de inmediato.`)) {
        return;
      }

      btn.disabled = true;
      try {
        const { error } = await supabase.rpc('eliminar_personal', { p_user_id: id });
        if (error) throw new Error(error.message);

        showToast(`Personal "${nombre}" eliminado del sistema ✓`);
        await initVistaAdminUsuarios();
      } catch (err) {
        alert('Error al eliminar personal: ' + (err?.message || err));
        btn.disabled = false;
      }
    });
  });
}

$('form-edit-user')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;
  const errBox = $('eu-error');
  errBox.classList.add('hidden');

  const nuevaPass = $('eu-password').value.trim();
  if (nuevaPass.length > 0 && nuevaPass.length < 6) {
    errBox.textContent = 'La nueva contraseña debe tener al menos 6 caracteres.';
    errBox.classList.remove('hidden');
    return;
  }

  const btn = $('btn-save-edit-user');
  btn.disabled = true;

  try {
    const { error } = await supabase.rpc('admin_actualizar_personal', {
      p_user_id: $('eu-id').value,
      p_nombres: $('eu-nombres').value.trim(),
      p_apellidos: $('eu-apellidos').value.trim(),
      p_rol: $('eu-rol').value,
      p_sede_id: $('eu-sede').value,
      p_nueva_password: nuevaPass || null
    });

    if (error) {
      errBox.textContent = error.message;
      errBox.classList.remove('hidden');
      return;
    }

    $('modal-edit-user').classList.add('hidden');
    showToast('Datos del personal actualizados ✓');
    await initVistaAdminUsuarios();
  } catch (err) {
    errBox.textContent = 'No se pudo actualizar: ' + (err?.message || err);
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

$('btn-open-new-user').addEventListener('click', () => {
  $('form-new-user').reset();
  $('nu-password').type = 'password';
  $('nu-error').classList.add('hidden');
  $('modal-new-user').classList.remove('hidden');
});

$('form-new-user').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!verificarConexionOnline()) return;

  const btn = $('btn-submit-user');
  const errBox = $('nu-error');
  errBox.classList.add('hidden');

  const email = $('nu-email').value.trim();
  const password = $('nu-password').value;
  const nombres = $('nu-nombres').value.trim();
  const apellidos = $('nu-apellidos').value.trim();
  const rol = $('nu-rol').value;
  const sede_id = rol === 'admin' ? null : $('nu-sede').value;

  if (!email || !password || !nombres || !apellidos) {
    errBox.textContent = 'Completa todos los campos obligatorios.';
    errBox.classList.remove('hidden');
    return;
  }
  if (password.length < 6) {
    errBox.textContent = 'La contraseña debe tener al menos 6 caracteres.';
    errBox.classList.remove('hidden');
    return;
  }
  if (rol !== 'admin' && !sede_id) {
    errBox.textContent = 'Selecciona una sede para este usuario.';
    errBox.classList.remove('hidden');
    return;
  }

  btn.disabled = true;

  try {
    // Los metadatos permiten que el trigger de la base cree el perfil
    // automáticamente, incluso si el insert desde el navegador falla.
    const { data: authData, error: authErr } = await supabaseAdminAuth.auth.signUp({
      email,
      password,
      options: {
        data: { nombres, apellidos, rol, sede_id }
      }
    });

    if (authErr || !authData?.user) {
      throw new Error(authErr?.message || 'No se pudo registrar el correo.');
    }

    // Supabase puede devolver un usuario "obfuscado" (sin identidades) si el
    // correo ya existe y la confirmación por email está activada.
    if (Array.isArray(authData.user.identities) && authData.user.identities.length === 0) {
      throw new Error('Ese correo ya está registrado. Usa la opción de recuperar contraseña o edita el usuario existente.');
    }

    // Respaldo: si el trigger no está instalado, el admin crea/actualiza el perfil.
    const { error: perfErr } = await supabase
      .from('perfiles')
      .upsert(
        { id: authData.user.id, nombres, apellidos, rol, sede_id, activo: true },
        { onConflict: 'id' }
      );

    if (perfErr) {
      throw new Error(
        `La cuenta de acceso fue creada, pero no se pudo guardar el perfil (${perfErr.message}). ` +
        'Revisa Authentication > Users: si la cuenta aparece sin perfil, elimínala y vuelve a intentarlo, ' +
        'o ejecuta sql/actualizacion_v5.sql para habilitar la creación automática.'
      );
    }

    $('modal-new-user').classList.add('hidden');
    showToast('Usuario creado y asignado correctamente ✓');
    await initVistaAdminUsuarios();
  } catch (err) {
    errBox.textContent = err?.message || String(err);
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

// ============================================================================
// 8. CIERRE DE CICLO ACADÉMICO (RESPALDO EXCEL + REINICIO CONTROLADO)
// ============================================================================
$('btn-ciclo-respaldo')?.addEventListener('click', async () => {
  if (!verificarConexionOnline()) return;
  if (currentProfile?.rol !== 'admin') return;

  const btnRespaldo = $('btn-ciclo-respaldo');
  const btnCerrar = $('btn-ciclo-cerrar');
  btnRespaldo.disabled = true;
  btnRespaldo.textContent = 'Generando Excel de respaldo...';

  try {
    const [{ data: alumnos, error: errAl }, { data: asistencias, error: errAs }] = await Promise.all([
      supabase
        .from('alumnos')
        .select('sede_id, turno, dni, nombres, apellidos, nombre_apoderado, celular_apoderado, activo, grados(nombre)'),
      supabase
        .from('asistencias')
        .select('fecha, sede_id, turno, estado, motivo_justificacion, alumnos(dni, apellidos, nombres), grados(nombre), justificador:perfiles!justificado_por(nombres, apellidos)')
    ]);

    if (errAl) throw errAl;
    if (errAs) throw errAs;

    const wb = XLSX.utils.book_new();
    const wsAl = XLSX.utils.json_to_sheet((alumnos || []).map(a => ({
      Sede: SEDES_NOMBRES[a.sede_id] || a.sede_id,
      Turno: a.turno,
      Salon: [a.grados?.nombre, a.grado2?.nombre].filter(Boolean).join(' / '),
      DNI: a.dni || '',
      Apellidos: a.apellidos,
      Nombres: a.nombres,
      Nombre_Apoderado: a.nombre_apoderado || '',
      Celular_Apoderado: a.celular_apoderado,
      Estado_Alumno: a.activo ? 'Activo' : 'Retirado'
    })));

    const wsAs = XLSX.utils.json_to_sheet((asistencias || []).map(x => ({
      Fecha: x.fecha,
      Sede: SEDES_NOMBRES[x.sede_id] || x.sede_id,
      Turno: x.turno,
      Salon: x.grados?.nombre || '',
      DNI: x.alumnos?.dni || '',
      Alumno: `${x.alumnos?.apellidos || ''}, ${x.alumnos?.nombres || ''}`,
      Estado: x.estado,
      Motivo: x.motivo_justificacion || '',
      Justificado_Por: x.justificador ? `${x.justificador.nombres} ${x.justificador.apellidos}` : ''
    })));

    XLSX.utils.book_append_sheet(wb, wsAl, 'Alumnos');
    XLSX.utils.book_append_sheet(wb, wsAs, 'Asistencias');

    // Incluye boletas, pagos, entregas y anulaciones. No elimina ni reinicia nada.
    await agregarHojasFinancieras(wb, {
      etiqueta: `Cierre de ciclo ${fechaHoyPeru()}`,
      perfil: currentProfile
    });

    XLSX.writeFile(wb, `Cierre_Ciclo_Rockefeller_${fechaHoyPeru()}.xlsx`);

    showToast('Respaldo descargado ✓ Ya puedes cerrar el ciclo.');

    btnCerrar.disabled = false;
    btnCerrar.style.opacity = '1';
    btnCerrar.style.cursor = 'pointer';
  } catch (error) {
    alert('Error al generar respaldo: ' + error.message);
  } finally {
    btnRespaldo.disabled = false;
    btnRespaldo.textContent = '1. Descargar Respaldo Excel (3 Sedes)';
  }
});

$('btn-ciclo-cerrar')?.addEventListener('click', async () => {
  if (!verificarConexionOnline()) return;
  if (currentProfile?.rol !== 'admin') return;

  const confirmacion = prompt(
    'ATENCIÓN: Se eliminarán todos los alumnos y registros de asistencia de las 3 sedes. ' +
    'Los salones, la asignación de tutores y el personal se conservan.\n\n' +
    'Descarga el respaldo Excel antes de continuar. Escribe CERRAR en mayúsculas para confirmar:'
  );

  if (confirmacion !== 'CERRAR') {
    showToast('Cierre de ciclo cancelado.');
    return;
  }

  const btnCerrar = $('btn-ciclo-cerrar');
  btnCerrar.disabled = true;
  btnCerrar.textContent = 'Cerrando ciclo...';

  const { data, error } = await supabase.rpc('cerrar_y_reiniciar_ciclo');

  if (error) {
    alert('Error al cerrar ciclo: ' + error.message);
    btnCerrar.disabled = false;
    btnCerrar.textContent = '2. Cerrar Ciclo y Eliminar Alumnos/Asistencias';
    return;
  }

  alert(data);
  location.reload();
});

// CIERRE DE MODALES Y SERVICE WORKER
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.close;
    if (id === 'modal-pdf-viewer') cerrarVisorPdf();
    else $(id)?.classList.add('hidden');
  });
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./service-worker.js').catch(() => {});
}

// Solo mantiene sesión si la pestaña sigue abierta (sessionStorage)
supabase.auth.getSession().then(({ data: { session } }) => {
  if (session?.user) cargarPerfilYArrancar(session.user);
});
