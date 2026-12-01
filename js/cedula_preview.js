// Renderizador de vista previa fiel de la Cédula de Revisión Tamaño Carta (8.5 x 11 in)
// Reproduce la distribución y proporciones exactas de imprimible y 115 CUATITLAN MATERIAL ELECTRICO.pdf:
//   Columnas: 28.70% | 14.49% | 9.54% | 23.64% | 11.82% | 11.82%
//   Encabezados #D9D9D9 | Dictamen y Revisión #BFBFBF | Folio #FF0000
//   Fecha de revisión inmutable tomada de columna P (jamás TODAY()).

const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function formatearFechaCorta(isoDate) {
  if (!isoDate) return '';
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(isoDate);
  const anio = m[1].slice(2);
  const mes = MESES_CORTOS[Number(m[2]) - 1] || m[2];
  const dia = m[3];
  return `${dia}-${mes}-${anio}`;
}

export function formatearMoneda(valor) {
  if (valor === null || valor === undefined || valor === '') return '';
  const num = Number(valor);
  if (Number.isNaN(num)) return String(valor);
  return '$' + num.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function escaparHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function construirParrafoCedula(campos, bloqueTextoCompletoEnE = false) {
  const desc = String(campos.descripcion_trabajos || '').trim();
  const obs = String(campos.observaciones_analisis || '').trim();

  // Caso histórico filas 88..104 donde el texto completo ya empieza con "Referente a..."
  if (bloqueTextoCompletoEnE || /^referente\s+a\s+la\s+cotizaci[oó]n/i.test(desc)) {
    const base = desc.replace(/\.+$/, '');
    if (!obs || obs === desc) return base ? `${base}.` : '';
    const obsLimpio = obs.replace(/\.+$/, '');
    return `${base}, se le informa que ${obsLimpio}.`.replace(/\.{2,}/g, '.');
  }

  if (!desc && !obs) return '';
  const descLimpio = desc.replace(/[.,;:\s]+$/, '').trim();
  const obsLimpio = obs.replace(/\.+$/, '').trim();

  // Regla obligatoria solicitada por el usuario:
  // "Referente a la cotización presentada para " + [Descripción] + ", se le informa que " + [Observaciones] + "."
  if (descLimpio && obsLimpio) {
    return `Referente a la cotización presentada para ${descLimpio}, se le informa que ${obsLimpio}.`.replace(/\.{2,}/g, '.');
  }
  if (descLimpio) {
    return `Referente a la cotización presentada para ${descLimpio}.`;
  }
  return `Referente a la cotización presentada, se le informa que ${obsLimpio}.`.replace(/\.{2,}/g, '.');
}

export function resolverNombreRevisor(revisoValor, config) {
  const pred = config?.etiquetas_cedula?.revisor_predeterminado || 'Arq. Alfredo Alfonso Monroy Ambríz';
  if (!revisoValor) return pred;
  const up = String(revisoValor).trim().toUpperCase();
  if (up === 'ALFONSO') return pred;
  if (up === 'MARCIAL') return 'Arq. Marcial';
  return String(revisoValor).trim();
}

export function resolverTextoProcede(campos, config) {
  const p = String(campos.procede || '').trim().toUpperCase();
  if (p === 'SI' || p === 'SÍ') return config?.etiquetas_cedula?.procede_si || 'SI PROCEDE';
  if (p === 'NO') return config?.etiquetas_cedula?.procede_no || 'NO PROCEDE';
  if (p) return `${p} PROCEDE`;
  return 'PENDIENTE';
}

export function renderCedulaHtml({ campos, config, bloqueTextoCompletoEnE = false, fotos = [], politicaAnexo = 'auto' }) {
  const et = config?.etiquetas_cedula || {};
  const parrafo = construirParrafoCedula(campos, bloqueTextoCompletoEnE);
  const textoProcede = resolverTextoProcede(campos, config);
  const nombreRevisor = resolverNombreRevisor(campos.reviso, config);
  const folioStr = campos.np !== null && campos.np !== undefined ? String(campos.np) : '---';

  // Estimación de legibilidad alineada con pdf_generator.js
  const textoExtenso = parrafo.length > 520;
  let fotosHoja1 = [];
  let fotosAnexo = [];
  if (fotos.length > 0) {
    if (politicaAnexo === 'todas_anexo') {
      fotosHoja1 = [];
      fotosAnexo = fotos;
    } else if (politicaAnexo === 'anexo_desde_2' || fotos.length >= 3 || (fotos.length === 2 && textoExtenso)) {
      fotosHoja1 = fotos.slice(0, 1);
      fotosAnexo = fotos.slice(1);
    } else {
      fotosHoja1 = fotos;
      fotosAnexo = [];
    }
  }
  const requiereAnexo = fotosAnexo.length > 0;

  let fotosHtml = '';
  if (fotosHoja1.length > 0) {
    const gridClass = fotosHoja1.length === 1 ? 'cedula-fotos-1' : 'cedula-fotos-2';
    fotosHtml = `
      <div class="cedula-fotos-area ${gridClass}">
        ${fotosHoja1.map((f, idx) => `
          <div class="cedula-foto-item">
            <img src="${escaparHtml(f.url || f.dataUrl || '')}" alt="Cotización ${idx + 1}">
          </div>
        `).join('')}
      </div>
      ${requiereAnexo ? `<div class="cedula-aviso-anexo">Continúa en Anexo Fotográfico adjunto (${fotosAnexo.length} imagen${fotosAnexo.length > 1 ? 'es' : ''} adicional${fotosAnexo.length > 1 ? 'es' : ''}).</div>` : ''}
    `;
  } else {
    fotosHtml = `<div class="cedula-fotos-vacio"></div>`;
  }

  const hoja1 = `
    <div class="cedula-sheet" aria-label="Vista previa de cédula tamaño carta">
      <div class="cedula-titulo">${escaparHtml(et.titulo || 'CÉDULA DE REVISIÓN DE PROYECTO DE INFRAESTRUCTURA')}</div>

      <table class="cedula-header-table">
        <colgroup>
          <col style="width: 28.70%">
          <col style="width: 14.49%">
          <col style="width: 9.54%">
          <col style="width: 23.64%">
          <col style="width: 11.82%">
          <col style="width: 11.82%">
        </colgroup>
        <thead>
          <tr>
            <th>${escaparHtml(et.col_normal || 'Esc. Normal')}</th>
            <th>${escaparHtml(et.col_oficio || 'No. oficio')}</th>
            <th>${escaparHtml(et.col_fecha || 'Fecha')}</th>
            <th>${escaparHtml(et.col_cuenta || 'Cuenta')}</th>
            <th>${escaparHtml(et.col_monto || 'Monto')}</th>
            <th>${escaparHtml(et.col_folio || 'No. Folio')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="celda-normal">${escaparHtml(campos.normal || '')}</td>
            <td>${escaparHtml(campos.oficio || '')}</td>
            <td class="celda-fecha">${escaparHtml(formatearFechaCorta(campos.fecha_oficio))}</td>
            <td>${escaparHtml(campos.cuenta || '')}</td>
            <td>${escaparHtml(formatearMoneda(campos.importe_con_iva))}</td>
            <td class="celda-folio">${escaparHtml(folioStr)}</td>
          </tr>
        </tbody>
      </table>

      <div class="cedula-subbar">
        ${escaparHtml(et.barra_descripcion || 'Descripción y observación del análisis de los trabajos a realizar:')}
      </div>

      <div class="cedula-cuerpo">
        <div class="cedula-texto">${escaparHtml(parrafo)}</div>
        ${fotosHtml}
      </div>

      <div class="cedula-pie">
        <div class="cedula-pie-col-izq">
          <div class="cedula-procede-box">${escaparHtml(textoProcede)}</div>
          <div class="cedula-firma">${escaparHtml(nombreRevisor)}</div>
        </div>
        <div class="cedula-pie-col-cen">
          <div class="cedula-rev-box">${escaparHtml(et.etiqueta_revision || 'REVISIÓN')}</div>
          <div class="cedula-rev-val">${escaparHtml(campos.revision ?? '')}</div>
        </div>
        <div class="cedula-pie-col-der">
          <div class="cedula-fecha-lbl">${escaparHtml(et.etiqueta_fecha_revision || 'Fecha')}</div>
          <div class="cedula-fecha-val">${escaparHtml(formatearFechaCorta(campos.fecha_revision))}</div>
        </div>
      </div>
    </div>
  `;

  let anexoHtml = '';
  if (fotosAnexo.length > 0) {
    anexoHtml = `
      <div class="cedula-sheet cedula-sheet-anexo" aria-label="Vista previa de anexo fotográfico">
        <div class="cedula-anexo-header">
          <div class="cedula-titulo">ANEXO FOTOGRÁFICO — ${escaparHtml(et.titulo || 'CÉDULA DE REVISIÓN DE PROYECTO DE INFRAESTRUCTURA')}</div>
          <div class="cedula-anexo-meta">
            <span><strong>No. Folio:</strong> <span class="celda-folio">${escaparHtml(folioStr)}</span></span>
            <span><strong>Esc. Normal:</strong> ${escaparHtml(campos.normal || '')}</span>
            <span><strong>Oficio:</strong> ${escaparHtml(campos.oficio || '')}</span>
            <span><strong>Obra:</strong> ${escaparHtml(campos.obra || '')}</span>
          </div>
        </div>
        <div class="cedula-anexo-grid">
          ${fotosAnexo.map((f, i) => `
            <div class="cedula-anexo-item">
              <img src="${escaparHtml(f.url || f.dataUrl || '')}" alt="Anexo ${i + 2}">
              <div class="cedula-anexo-caption">Fotografía ${i + 2} — Folio ${escaparHtml(folioStr)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  return `${hoja1}${anexoHtml}`;
}
