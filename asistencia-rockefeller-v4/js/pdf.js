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

async function obtenerBannerDisponible() {
  const candidatos = ['img/banner.jpg', 'img/banner.png', 'img/banner.jpeg', 'img/banner.JPG'];
  for (const ruta of candidatos) {
    const res = await cargarImagenBase64(ruta);
    if (res) return res;
  }
  return null;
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

function mostrarODescargarPdf(doc, nombreArchivo, onPreview) {
  if (typeof onPreview === 'function') {
    const arrayBuffer = doc.output('arraybuffer');
    const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    onPreview(url, nombreArchivo, arrayBuffer);
  } else {
    doc.save(nombreArchivo);
  }
}

export async function generarPdfSalon({ sedeId, turno, gradoNombre, fecha, tutorNombre, filas, onPreview }) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE DE ASISTENCIA, FALTAS Y JUSTIFICADAS POR SALÓN');

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  doc.text(`Sede: ${SEDES_NOMBRES[sedeId] || sedeId}   |   Turno: ${turno}   |   Fecha: ${formatearFechaLatam(fecha)}`, 14, y);
  y += 5;
  doc.text(`Grado / Ciclo: ${gradoNombre}   |   Tutor(es): ${tutorNombre || 'No asignado'}`, 14, y);
  y += 5;

  const etiquetas = {
    presente: 'PRESENTE',
    falta: 'FALTA',
    falta_justificada: 'FALTA JUSTIFICADA'
  };

  const body = filas.map((f, i) => [
    i + 1,
    `${f.apellidos}, ${f.nombres}`,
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

  const finalY = doc.lastAutoTable.finalY + 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(11, 31, 77);
  doc.text(
    `Resumen del Salón: Total: ${filas.length}  |  Presentes: ${totalP}  |  Faltas: ${totalF}  |  Faltas Justificadas: ${totalFJ}`,
    14,
    finalY
  );

  const nombreArchivo = `Asistencia_${SEDES_NOMBRES[sedeId]}_${gradoNombre.replace(/\s+/g, '_')}_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}

export async function generarPdfSecretariaFaltas({ sedeId, fecha, filas, onPreview }) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');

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
      `${f.alumnos.apellidos}, ${f.alumnos.nombres}`,
      `${f.grados?.nombre || ''} (${f.turno})`,
      f.alumnos.celular_apoderado,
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

  const nombreArchivo = `Faltas_${SEDES_NOMBRES[sedeId]}_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}

export async function generarPdfAdminConsolidado({ sedeFiltro, fecha, filas, onPreview }) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE RESUMEN DE ASISTENCIA POR SEDES');

  const nombreSede = sedeFiltro === 'TODAS' ? 'Jauja, Huancayo y Acolla' : SEDES_NOMBRES[sedeFiltro];
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(40, 40, 40);
  doc.text(`Sede(s): ${nombreSede}   |   Fecha: ${formatearFechaLatam(fecha)}`, 14, y);

  const body = filas.map(r => [
    SEDES_NOMBRES[r.sede_id],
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
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');

  let y = await dibujarEncabezadoOficial(doc, 'REPORTE DETALLADO DE ASISTENCIAS, FALTAS Y JUSTIFICADAS');

  const nombreSede = sedeFiltro === 'TODAS' ? 'Jauja, Huancayo y Acolla' : SEDES_NOMBRES[sedeFiltro];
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
      y = 16;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(11, 31, 77);
    doc.text(
      `${SEDES_NOMBRES[bloque.sede_id]} | ${bloque.turno} | ${bloque.grado_nombre} — Tutor(es): ${bloque.tutor_nombre}`,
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
      `${a.apellidos}, ${a.nombres}`,
      a.celular_apoderado,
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

    y = doc.lastAutoTable.finalY + 8;
  }

  const nombreArchivo = `Detalle_Asistencia_Faltas_Justificadas_${fecha}.pdf`;
  mostrarODescargarPdf(doc, nombreArchivo, onPreview);
}
