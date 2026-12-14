import { SEDES_NOMBRES, formatearFechaLatam } from './config.js';

function cargarImagenBase64(ruta) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        resolve({
          dataUrl: canvas.toDataURL('image/jpeg', 0.94),
          ratio: canvas.height / canvas.width
        });
      } catch (e) {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = ruta;
  });
}

let bannerCache;
let bannerCacheListo = false;

async function obtenerBannerDisponible() {
  if (bannerCacheListo) return bannerCache;
  const candidatos = ['img/banner.jpg', 'img/banner.jpeg', 'img/banner.JPG'];
  for (const ruta of candidatos) {
    const res = await cargarImagenBase64(ruta);
    if (res) {
      bannerCache = res;
      bannerCacheListo = true;
      return res;
    }
  }
  // No se memoriza el fallo: si luego hay conexión, se reintenta.
  return null;
}

let bannerBoletaCache;
let bannerBoletaListo = false;

async function obtenerBannerBoleta() {
  if (bannerBoletaListo) return bannerBoletaCache;
  const candidatos = ['img/banner-boleta.jpg', 'img/banner.jpg', 'img/banner.jpeg', 'img/banner.JPG'];
  for (const ruta of candidatos) {
    const res = await cargarImagenBase64(ruta);
    if (res) {
      bannerBoletaCache = res;
      bannerBoletaListo = true;
      return res;
    }
  }
  return null;
}

function obtenerJsPdf() {
  if (!window.jspdf || typeof window.jspdf.jsPDF !== 'function') {
    throw new Error('La librería de PDF no está disponible. Revisa tu conexión a Internet e intenta nuevamente.');
  }
  return window.jspdf.jsPDF;
}

function verificarAutoTable(doc) {
  if (typeof doc.autoTable !== 'function') {
    throw new Error('La librería de tablas PDF no se cargó correctamente. Recarga la página e intenta nuevamente.');
  }
}

async function dibujarEncabezadoOficial(doc, subtituloDocumento) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const banner = await obtenerBannerDisponible();
  let y = 10;

  if (banner) {
    const imgWidth = pageWidth - 28;
    const imgHeight = Math.min(34, imgWidth * banner.ratio);
    doc.addImage(banner.dataUrl, 'JPEG', 14, y, imgWidth, imgHeight);
    y += imgHeight + 6;
  } else {
    doc.setFillColor(11, 31, 77);
    doc.rect(14, y, pageWidth - 28, 20, 'F');
    doc.setDrawColor(200, 155, 60);
    doc.setLineWidth(1);
    doc.line(14, y + 20, pageWidth - 14, y + 20);
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'bold');
    doc.text('ACADEMIA ROCKEFELLER - REGISTRO DE ASISTENCIA', pageWidth / 2, y + 12.5, { align: 'center' });
    y += 26;
  }

  doc.setTextColor(11, 31, 77);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'bold');
  doc.text(subtituloDocumento, 14, y);
  return y + 6;
}

function mostrarODescargarPdf(doc, nombreArchivo, onPreview, opciones) {
  if (typeof onPreview === 'function') {
    const arrayBuffer = doc.output('arraybuffer');
    const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    onPreview(url, nombreArchivo, arrayBuffer, opciones);
  } else {
    doc.save(nombreArchivo);
  }
}

export async function generarPdfSalon({ sedeId, turno, gradoNombre, fecha, tutorNombre, filas, onPreview }) {
  const jsPDF = obtenerJsPdf();
  const doc = new jsPDF('p', 'mm', 'a4');
  verificarAutoTable(doc);

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE DE ASISTENCIA, FALTAS Y JUSTIFICADAS POR SALÓN');

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  doc.text(`Sede: ${SEDES_NOMBRES[sedeId] || sedeId}   |   Turno: ${turno}   |   Fecha: ${formatearFechaLatam(fecha)}`, 14, y);
  y += 5;
  doc.text(`Grado / Ciclo: ${gradoNombre || '-'}   |   Tutor(es): ${tutorNombre || 'No asignado'}`, 14, y);
  y += 5;

  const etiquetas = {
    presente: 'PRESENTE',
    falta: 'FALTA',
    falta_justificada: 'FALTA JUSTIFICADA'
  };

  const body = filas.map((f, i) => [
    i + 1,
    `${f.apellidos || ''}, ${f.nombres || ''}`,
    etiquetas[f.estado] || 'SIN MARCAR',
    f.estado === 'falta_justificada'
      ? `${f.motivo_justificacion || 'Justificada'}${f.secretaria_nombre ? ' (Por: ' + f.secretaria_nombre + ')' : ''}`
      : (f.estado === 'falta' ? 'Inasistencia' : 'Asistió')
  ]);

  const totalP = filas.filter(f => f.estado === 'presente').length;
  const totalF = filas.filter(f => f.estado === 'falta').length;
  const totalFJ = filas.filter(f => f.estado === 'falta_justificada').length;

  doc.autoTable({
    startY: y + 2,
    head: [['N.°', 'Apellidos y Nombres', 'Estado', 'Observación / Justificación']],
    body,
    theme: 'grid',
    headStyles: { fillColor: [11, 31, 77], textColor: 255, fontStyle: 'bold' },
    styles: { fontSize: 8.5, cellPadding: 2.3 },
    columnStyles: {
      0: { cellWidth: 12, halign: 'center' },
      2: { cellWidth: 38, halign: 'center', fontStyle: 'bold' }
    },
    didParseCell(data) {
      if (data.section === 'body' && data.column.index === 2) {
        const val = data.cell.raw;
        if (val === 'PRESENTE') data.cell.styles.textColor = [21, 128, 61];
        else if (val === 'FALTA') data.cell.styles.textColor = [185, 28, 28];
        else if (val === 'FALTA JUSTIFICADA') data.cell.styles.textColor = [180, 83, 9];
      }
    }
  });

  const finalY = (doc.lastAutoTable?.finalY || y) + 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(11, 31, 77);
  doc.text(
    `Resumen del Salón: Total: ${filas.length}  |  Presentes: ${totalP}  |  Faltas: ${totalF}  |  Faltas Justificadas: ${totalFJ}`,
    14,
    finalY
  );

  const salonArchivo = String(gradoNombre || 'Salon').replace(/\s+/g, '_');
  const nombreArchivo = `Asistencia_${SEDES_NOMBRES[sedeId] || sedeId}_${salonArchivo}_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}

export async function generarPdfSecretariaFaltas({ sedeId, fecha, filas, onPreview }) {
  const jsPDF = obtenerJsPdf();
  const doc = new jsPDF('p', 'mm', 'a4');
  verificarAutoTable(doc);

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE DE INASISTENCIAS Y JUSTIFICACIONES - SECRETARÍA');

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  doc.text(`Sede: ${SEDES_NOMBRES[sedeId] || sedeId}   |   Fecha: ${formatearFechaLatam(fecha)}   |   Total registros: ${filas.length}`, 14, y);

  const body = filas.map((f, i) => {
    const secNombre = f.justificador ? `${f.justificador.nombres} ${f.justificador.apellidos}` : '';
    const textoEstado = f.estado === 'falta_justificada'
      ? `JUSTIFICADA: ${f.motivo_justificacion || ''}${secNombre ? ' (Secretaría: ' + secNombre + ')' : ''}`
      : (f.estado === 'presente' ? 'PRESENTE' : 'FALTA');

    return [
      i + 1,
      `${f.alumnos?.apellidos || ''}, ${f.alumnos?.nombres || ''}`,
      `${f.grados?.nombre || ''} (${f.turno})`,
      f.alumnos?.celular_apoderado || '',
      textoEstado,
      f.notificado_whatsapp ? 'Avisado' : 'Pendiente'
    ];
  });

  doc.autoTable({
    startY: y + 5,
    head: [['N.°', 'Alumno', 'Grado / Turno', 'Cel. Apoderado', 'Estado / Justificación', 'WhatsApp']],
    body,
    theme: 'grid',
    headStyles: { fillColor: [11, 31, 77], textColor: 255 },
    styles: { fontSize: 8.2, cellPadding: 2.2 }
  });

  const nombreArchivo = `Faltas_${SEDES_NOMBRES[sedeId] || sedeId}_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}

export async function generarPdfAdminConsolidado({ sedeFiltro, fecha, filas, onPreview }) {
  const jsPDF = obtenerJsPdf();
  const doc = new jsPDF('p', 'mm', 'a4');
  verificarAutoTable(doc);

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE RESUMEN DE ASISTENCIA POR SEDES');

  const nombreSede = sedeFiltro === 'TODAS' ? 'Jauja, Huancayo y Acolla' : (SEDES_NOMBRES[sedeFiltro] || sedeFiltro);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  doc.text(`Sede(s): ${nombreSede}   |   Fecha: ${formatearFechaLatam(fecha)}`, 14, y);

  const body = filas.map(r => [
    SEDES_NOMBRES[r.sede_id] || r.sede_id,
    r.turno,
    r.grado_nombre,
    r.tutor_nombre,
    r.presentes,
    r.faltas,
    r.justificadas
  ]);

  doc.autoTable({
    startY: y + 5,
    head: [['Sede', 'Turno', 'Grado / Ciclo', 'Tutor(es)', 'Presentes', 'Faltas', 'Justif.']],
    body,
    theme: 'grid',
    headStyles: { fillColor: [11, 31, 77], textColor: 255 },
    styles: { fontSize: 8.5, cellPadding: 2.3 }
  });

  const nombreArchivo = `Resumen_Rockefeller_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}

export async function generarPdfDetalladoSedes({ sedeFiltro, fecha, bloquesSalones, onPreview }) {
  const jsPDF = obtenerJsPdf();
  const doc = new jsPDF('p', 'mm', 'a4');
  verificarAutoTable(doc);

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE DETALLADO DE ASISTENCIAS, FALTAS Y JUSTIFICADAS');

  const nombreSede = sedeFiltro === 'TODAS' ? 'Jauja, Huancayo y Acolla' : (SEDES_NOMBRES[sedeFiltro] || sedeFiltro);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  doc.text(`Sede(s): ${nombreSede}   |   Fecha: ${formatearFechaLatam(fecha)}`, 14, y);
  y += 6;

  if (bloquesSalones.length === 0) {
    doc.text('No se encontraron registros de asistencia para los filtros seleccionados.', 14, y + 4);
  }

  for (const bloque of bloquesSalones) {
    if (y > 250) {
      doc.addPage();
      y = await dibujarEncabezadoOficial(doc, 'REPORTE DETALLADO DE ASISTENCIAS (CONTINUACIÓN)');
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(11, 31, 77);
    doc.text(
      `${SEDES_NOMBRES[bloque.sede_id] || bloque.sede_id} | ${bloque.turno} | ${bloque.grado_nombre} — Tutor(es): ${bloque.tutor_nombre}`,
      14,
      y
    );

    const etiquetas = {
      presente: 'PRESENTE',
      falta: 'FALTA',
      falta_justificada: 'FALTA JUSTIFICADA'
    };

    const body = bloque.alumnos.map((a, idx) => [
      idx + 1,
      `${a.apellidos || ''}, ${a.nombres || ''}`,
      a.celular_apoderado || '',
      etiquetas[a.estado] || 'SIN MARCAR',
      a.estado === 'falta_justificada'
        ? `${a.motivo_justificacion || ''}${a.secretaria_nombre ? ' (Por: ' + a.secretaria_nombre + ')' : ''}`
        : ''
    ]);

    doc.autoTable({
      startY: y + 2,
      head: [['N.°', 'Apellidos y Nombres', 'Cel. Apoderado', 'Estado', 'Justificación / Secretaría']],
      body,
      theme: 'grid',
      headStyles: { fillColor: [11, 31, 77], textColor: 255 },
      styles: { fontSize: 8, cellPadding: 2 },
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        2: { cellWidth: 26, halign: 'center' },
        3: { cellWidth: 34, halign: 'center', fontStyle: 'bold' }
      }
    });

    y = (doc.lastAutoTable?.finalY || y) + 8;
  }

  const nombreArchivo = `Detalle_Asistencia_Faltas_Justificadas_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}

// ============================================================================
// BOLETA DE PAGO / VENTA INTERNA
// ============================================================================
function formatearMonedaBoleta(valor) {
  const numero = Number(valor || 0);
  return `S/ ${numero.toFixed(2)}`;
}

function etiquetaTurnoBoleta(turno) {
  const valor = String(turno || '').toUpperCase();
  if (valor === 'MAÑANA') return 'Mañana';
  if (valor === 'TARDE') return 'Tarde';
  if (valor === 'AMBOS') return 'Ambos turnos';
  return turno || '-';
}

function etiquetaBeneficioBoleta(beneficio) {
  if (beneficio === 'Beca integral') return 'Beca integral (75%)';
  if (beneficio === 'Media beca') return 'Media beca (50%)';
  if (beneficio === 'Cuarta beca') return 'Cuarta beca (25%)';
  return beneficio || 'Ninguno';
}

function etiquetaEntregaBoleta(estado) {
  const etiquetas = {
    pendiente_entrega: 'Pendiente de entrega',
    en_solicitud: 'En solicitud de entrega',
    entregado_confirmado: 'Entregado y confirmado',
    rechazada: 'Entrega rechazada'
  };
  return etiquetas[estado] || estado || '-';
}

function horaPeruBoleta(iso) {
  if (!iso) return '-';
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return '-';
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(fecha);
}

function nombreArchivoBoleta(boleta) {
  const numero = String(boleta.numero_boleta || 'borrador').replace(/[^0-9A-Za-z-]+/g, '_');
  const alumno = String(boleta.estudiante_nombre || 'estudiante')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^0-9A-Za-z]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `Boleta_${numero}_${alumno || 'estudiante'}.pdf`;
}

export async function generarPdfBoleta({ boleta, pagos = [], borrador = false }, onPreview) {
  const jsPDF = obtenerJsPdf();
  const doc = new jsPDF('p', 'mm', 'a4');
  verificarAutoTable(doc);

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentWidth = pageWidth - margin * 2;
  let y = 8;

  const banner = await obtenerBannerBoleta();
  if (banner) {
    const imgWidth = contentWidth;
    const imgHeight = Math.min(70, imgWidth * banner.ratio);
    doc.addImage(banner.dataUrl, 'JPEG', margin, y, imgWidth, imgHeight);
    y += imgHeight + 3;
  } else {
    doc.setFillColor(11, 31, 77);
    doc.rect(margin, y, contentWidth, 30, 'F');
    doc.setDrawColor(200, 155, 60);
    doc.setLineWidth(1.2);
    doc.line(margin, y + 30, pageWidth - margin, y + 30);
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(15);
    doc.setFont('helvetica', 'bold');
    doc.text('CORPORACIÓN EDUCATIVA ROCKEFELLER', pageWidth / 2, y + 11, { align: 'center' });
    doc.setFontSize(7.6);
    doc.setFont('helvetica', 'normal');
    doc.text('JR. BOLOGNESI N° 352 - JAUJA   |   JR. BOLOGNESI N° 261 - JAUJA', pageWidth / 2, y + 18, { align: 'center' });
    doc.text('Telf. 934 050 172 / 924 839 168   |   RUC 20613272179', pageWidth / 2, y + 24, { align: 'center' });
    y += 34;
  }

  // Recuadro de RUC y número, alineado a la derecha como en el formato oficial.
  const boxW = 76;
  const boxX = pageWidth - margin - boxW;
  const boxY = y;
  const rucH = 7.5;
  const tituloH = 6.5;
  const numeroH = 9.5;
  const boxH = rucH + tituloH + numeroH;

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(200, 155, 60);
  doc.setLineWidth(0.9);
  doc.rect(boxX, boxY, boxW, boxH, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('R.U.C. 20613272179', boxX + boxW / 2, boxY + 5.3, { align: 'center' });

  doc.setFillColor(11, 31, 77);
  doc.rect(boxX, boxY + rucH, boxW, tituloH, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(8.8);
  doc.text('BOLETA DE VENTA', boxX + boxW / 2, boxY + rucH + 4.5, { align: 'center' });

  doc.setTextColor(11, 31, 77);
  doc.setFontSize(11.5);
  const correlativoMostrar = /^\d+$/.test(String(boleta.numero_correlativo || ''))
    ? String(boleta.numero_correlativo).padStart(6, '0')
    : '000000';
  doc.text(`001- N° ${correlativoMostrar}`, boxX + boxW / 2, boxY + rucH + tituloH + 6.8, { align: 'center' });

  // Datos del comprobante.
  y = boxY + boxH + 5;
  doc.setTextColor(11, 31, 77);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.6);
  doc.text('DATOS DEL ESTUDIANTE Y APODERADO', margin, y);
  y += 3;
  const labelH = 9;
  const gap = 1.5;

  const dibujarCampo = (label, value, x, yCampo, ancho) => {
    doc.setDrawColor(150, 160, 180);
    doc.setLineWidth(0.3);
    doc.rect(x, yCampo, ancho, labelH);
    doc.setTextColor(100, 110, 130);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.3);
    doc.text(label, x + 1.8, yCampo + 3.2);
    doc.setTextColor(20, 30, 50);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.text(String(value || '-'), x + 1.8, yCampo + 7.3, { maxWidth: ancho - 3.6 });
  };

  dibujarCampo('Estudiante:', boleta.estudiante_nombre, margin, y, contentWidth);
  y += labelH + gap;
  dibujarCampo('Apoderado:', boleta.apoderado_nombre, margin, y, contentWidth * 0.64);
  dibujarCampo('Celular:', boleta.apoderado_celular, margin + contentWidth * 0.64 + gap, y, contentWidth * 0.36 - gap);
  y += labelH + gap;

  const w1 = contentWidth * 0.29;
  const w2 = contentWidth * 0.43;
  const w3 = contentWidth - w1 - w2 - gap * 2;
  dibujarCampo('Campus:', boleta.sede_nombre || SEDES_NOMBRES[boleta.sede_id] || boleta.sede_id, margin, y, w1);
  dibujarCampo('Ciclo académico:', boleta.ciclo_academico || boleta.nivel, margin + w1 + gap, y, w2);
  dibujarCampo('Turno:', etiquetaTurnoBoleta(boleta.turno), margin + w1 + w2 + gap * 2, y, w3);
  y += labelH + gap;

  const w4 = contentWidth * 0.29;
  const w5 = contentWidth * 0.29;
  const w6 = contentWidth - w4 - w5 - gap * 2;
  dibujarCampo('Beneficio:', etiquetaBeneficioBoleta(boleta.beneficio), margin, y, w4);
  dibujarCampo('Mes:', boleta.mes_correspondiente || '-', margin + w4 + gap, y, w5);
  dibujarCampo('Fecha / Hora:', `${formatearFechaLatam(boleta.fecha_emision)}  ${horaPeruBoleta(boleta.emitida_en)}`, margin + w4 + w5 + gap * 2, y, w6);
  y += labelH + gap;

  const w7 = contentWidth * 0.38;
  const w8 = contentWidth * 0.44;
  const w9 = contentWidth - w7 - w8 - gap * 2;
  dibujarCampo('Modalidad de pago:', boleta.modalidad_pago, margin, y, w7);
  dibujarCampo('Registrado por:', `${boleta.registrado_por_nombre || '-'}${boleta.registrado_por_rol ? ' (' + boleta.registrado_por_rol + ')' : ''}`, margin + w7 + gap, y, w8);
  dibujarCampo('Estado:', boleta.anulada ? 'ANULADA' : boleta.estado_pago, margin + w7 + w8 + gap * 2, y, w9);
  y += labelH + 3;

  const montoBase = Number(boleta.monto_base || 0);
  const descuentoAdicional = Number(boleta.descuento_adicional_monto || 0);
  const montoTotal = Number(boleta.monto_total || 0);
  const descuentoBeneficio = Math.max(0, montoBase - montoTotal - descuentoAdicional);
  const descripcion = `MATRÍCULA Y PENSIÓN ACADÉMICA - ${boleta.ciclo_academico || boleta.nivel || ''}`.trim();

  doc.autoTable({
    startY: y,
    margin: { left: margin, right: margin },
    head: [['CANT.', 'DESCRIPCIÓN', 'P. UNIT.', 'IMPORTE']],
    body: [
      [1, descripcion, formatearMonedaBoleta(montoBase), formatearMonedaBoleta(montoBase)],
      ...Array.from({ length: 5 }, () => ['', '', '', ''])
    ],
    theme: 'grid',
    headStyles: {
      fillColor: [17, 45, 105],
      textColor: 255,
      fontStyle: 'bold',
      halign: 'center',
      lineWidth: 0.3
    },
    styles: { fontSize: 7.8, cellPadding: 1.7, textColor: [20, 30, 50], lineColor: [150, 160, 180], lineWidth: 0.3 },
    columnStyles: {
      0: { cellWidth: 14, halign: 'center' },
      2: { cellWidth: 30, halign: 'right' },
      3: { cellWidth: 30, halign: 'right' }
    }
  });

  let totalsY = (doc.lastAutoTable?.finalY || y) + 5;
  const totalsW = 84;
  const totalsX = pageWidth - margin - totalsW;
  const filaTotal = (label, value, bold = false, color = [20, 30, 50]) => {
    doc.setDrawColor(150, 160, 180);
    doc.setLineWidth(0.3);
    doc.rect(totalsX, totalsY, totalsW, 6.5);
    doc.setTextColor(70, 80, 100);
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(8);
    doc.text(label, totalsX + 2, totalsY + 4.3);
    doc.setTextColor(...color);
    doc.setFont('helvetica', 'bold');
    doc.text(String(value), totalsX + totalsW - 2, totalsY + 4.3, { align: 'right' });
    totalsY += 6.5;
  };

  filaTotal('Monto base:', formatearMonedaBoleta(montoBase));
  if (descuentoBeneficio > 0) filaTotal('Descuento beneficio:', `- ${formatearMonedaBoleta(descuentoBeneficio)}`);
  if (descuentoAdicional > 0) filaTotal('Descuento adicional:', `- ${formatearMonedaBoleta(descuentoAdicional)}`);
  filaTotal('Monto total:', formatearMonedaBoleta(montoTotal), true, [11, 31, 77]);
  filaTotal('Pago realizado:', formatearMonedaBoleta(boleta.pago_realizado), true, [21, 128, 61]);
  filaTotal('Deuda pendiente:', formatearMonedaBoleta(boleta.deuda_pendiente), true, Number(boleta.deuda_pendiente) > 0 ? [185, 28, 28] : [21, 128, 61]);
  filaTotal('ESTADO:', boleta.anulada ? 'ANULADA' : boleta.estado_pago, true, boleta.anulada ? [185, 28, 28] : [11, 31, 77]);

  // Datos de pago al lado izquierdo del recuadro de totales.
  let footerY = (doc.lastAutoTable?.finalY || y) + 11;
  const metodo = boleta.metodo_pago_inicial || '-';
  const codigo = metodo === 'Yape'
    ? boleta.codigo_yape_inicial
    : (metodo === 'Transferencia bancaria' ? boleta.codigo_transferencia_inicial : null);
  doc.setTextColor(20, 30, 50);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(`Método de pago: ${metodo}${codigo ? ` (Código: ${codigo})` : ''}`, margin, footerY);
  footerY += 4.5;
  doc.text(`Descuento adicional: ${descuentoAdicional > 0 ? `${formatearMonedaBoleta(descuentoAdicional)} - ${boleta.descuento_adicional_motivo || 'Sin motivo'}` : 'No aplica'}`, margin, footerY);
  footerY += 4.5;

  if (boleta.modalidad_pago === 'Pago en dos cuotas') {
    const c1 = `${formatearMonedaBoleta(boleta.cuota1_monto)} - ${formatearFechaLatam(boleta.cuota1_fecha)}`;
    const c2 = `${formatearMonedaBoleta(boleta.cuota2_monto)} - ${formatearFechaLatam(boleta.cuota2_fecha)}`;
    doc.text(`Modalidad: 2 Cuotas (Cuota 1: ${c1} | Cuota 2: ${c2})`, margin, footerY);
    footerY += 4.5;
  } else if (boleta.modalidad_pago) {
    doc.text(`Modalidad: ${boleta.modalidad_pago}`, margin, footerY);
    footerY += 4.5;
  }

  // Los pagos se muestran debajo del bloque de totales y de los datos de pago.
  footerY = Math.max(footerY, totalsY + 3);

  if (Array.isArray(pagos) && pagos.length > 0) {
    if (footerY > 225) {
      doc.addPage();
      footerY = 18;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(11, 31, 77);
    doc.text('PAGOS REGISTRADOS', margin, footerY);
    footerY += 3;

    doc.autoTable({
      startY: footerY,
      margin: { left: margin, right: margin },
      head: [['Fecha', 'Abono', 'Monto', 'Método', 'Código', 'Cobrado por', 'Entrega']],
      body: pagos.map((p) => [
        formatearFechaLatam(p.fecha_pago),
        p.numero_abono || '',
        formatearMonedaBoleta(p.monto),
        p.metodo_pago || '',
        p.codigo_yape || p.codigo_transferencia || '-',
        p.cobrado_por_nombre || '-',
        etiquetaEntregaBoleta(p.estado_entrega)
      ]),
      theme: 'grid',
      headStyles: { fillColor: [22, 53, 122], textColor: 255, fontStyle: 'bold' },
      styles: { fontSize: 7.2, cellPadding: 1.8 },
      columnStyles: {
        0: { cellWidth: 22 },
        1: { cellWidth: 13, halign: 'center' },
        2: { cellWidth: 22, halign: 'right' },
        3: { cellWidth: 30 },
        4: { cellWidth: 25 },
        6: { cellWidth: 32 }
      }
    });
  }

  const notaY = Math.min(
    pageHeight - 14,
    Math.max((doc.lastAutoTable?.finalY || 0) + 10, footerY + 8, 248)
  );
  doc.setDrawColor(200, 155, 60);
  doc.setLineWidth(0.6);
  doc.line(margin, notaY - 2, pageWidth - margin, notaY - 2);
  doc.setTextColor(80, 90, 110);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.text(
    'COMPROBANTE DE PAGO DE ACADEMIA - CORPORACIÓN EDUCATIVA ROCKEFELLER',
    pageWidth / 2,
    notaY + 4,
    { align: 'center' }
  );
  doc.text('Documento interno de la academia. ¡GRACIAS POR SU PREFERENCIA!', pageWidth / 2, notaY + 8, { align: 'center' });

  if (borrador || boleta.anulada) {
    doc.saveGraphicsState();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(58);
    doc.setTextColor(borrador ? 220 : 235, borrador ? 220 : 180, borrador ? 220 : 180);
    doc.text(borrador ? 'BORRADOR' : 'ANULADA', pageWidth / 2, pageHeight / 2, {
      align: 'center',
      angle: 45
    });
    doc.restoreGraphicsState();
  }

  mostrarODescargarPdf(doc, nombreArchivoBoleta(boleta), onPreview, {
    descargable: !borrador,
    esBoleta: true
  });
}
