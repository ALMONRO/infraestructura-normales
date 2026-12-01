// Motor de generación de PDF vectorial nativo ($0, 100% local en navegador con pdf-lib)
// Especificación exacta:
//   - Tamaño Carta vertical: 8.5 × 11.0 pulgadas (612 × 792 pt)
//   - Reproduce fielmente la estructura de imprimible y 115 CUATITLAN MATERIAL ELECTRICO.pdf
//   - Fotografías ajustadas proporcionalmente únicamente entre el fin del texto y el pie (SI PROCEDE | REVISIÓN | Fecha)
//   - Anexo Fotográfico Opcional (Hoja 2+) vinculado al mismo folio y expediente cuando no quepan con legibilidad
//   - Fecha de revisión inmutable tomada de Columna P (nunca TODAY())

import {
  formatearFechaCorta,
  formatearMoneda,
  construirParrafoCedula,
  resolverNombreRevisor,
  resolverTextoProcede
} from './cedula_preview.js';
import { construirNombrePdf, construirNombreFoto } from './naming.js';

const PDFLIB_ESM_URLS = [
  'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm',
  'https://esm.sh/pdf-lib@1.17.1'
];

let pdfLibPromise = null;

async function cargarPdfLib(override = null) {
  if (override) return override;
  if (!pdfLibPromise) {
    pdfLibPromise = (async () => {
      let lastErr = null;
      for (const url of PDFLIB_ESM_URLS) {
        try {
          const mod = await import(url);
          if (mod && mod.PDFDocument) return mod;
        } catch (err) {
          lastErr = err;
        }
      }
      throw new Error(`No se pudo cargar pdf-lib desde CDN: ${lastErr?.message || 'sin conexión'}`);
    })();
  }
  return pdfLibPromise;
}

// Geometría exacta calibrada a Tamaño Carta (612 × 792 pt)
export const CARTA_GEOMETRIA = {
  PAGE_W: 612.0,          // 8.5 in
  PAGE_H: 792.0,          // 11.0 in
  MARGIN_X: 25.2,         // 0.35 in
  MARGIN_TOP: 36.0,       // 0.50 in
  MARGIN_BOTTOM: 36.0,    // 0.50 in
  CONTENT_W: 561.6,       // 7.80 in
  TITLE_Y: 745.0,
  TABLE_TOP_Y: 726.0,
  HEADER_ROW_H: 17.0,
  VALUE_ROW_H: 36.0,
  SUBBAR_H: 16.0,
  FOOTER_H: 84.0,         // y = 36 .. 120
  FOOTER_TOP_Y: 120.0,
  // Proporciones exactas medidas en 115 CUATITLAN MATERIAL ELECTRICO.pdf
  COL_RATIOS: [0.2870, 0.1449, 0.0954, 0.2364, 0.1182, 0.1181]
};

/**
 * Sanitiza caracteres fuera de WinAnsi (StandardFonts) para evitar excepciones al escribir texto en PDF.
 */
export function sanitizarWinAnsi(texto) {
  if (texto === null || texto === undefined) return '';
  return String(texto)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/²/g, '2')
    .replace(/³/g, '3')
    // Eliminar cualquier carácter fuera de rango Latin-1 / WinAnsi imprimible
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

/**
 * Envuelve texto en líneas respetando un ancho máximo (usa función measureWidth(str)).
 */
export function dividirLineasTexto(texto, maxWidth, measureWidth) {
  const limpio = sanitizarWinAnsi(texto).replace(/\r\n/g, '\n');
  if (!limpio.trim()) return [];
  const parrafos = limpio.split('\n');
  const resultado = [];

  for (const parrafo of parrafos) {
    if (!parrafo.trim()) {
      resultado.push('');
      continue;
    }
    const palabras = parrafo.trim().split(/\s+/);
    let actual = '';
    for (const palabra of palabras) {
      const prueba = actual ? `${actual} ${palabra}` : palabra;
      if (measureWidth(prueba) <= maxWidth) {
        actual = prueba;
      } else {
        if (actual) resultado.push(actual);
        // Si una sola palabra (ej. un oficio largo) excede el ancho, dividirla limpiamente
        if (measureWidth(palabra) > maxWidth) {
          let chunk = '';
          for (const ch of palabra) {
            if (measureWidth(chunk + ch) > maxWidth && chunk) {
              resultado.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          actual = chunk;
        } else {
          actual = palabra;
        }
      }
    }
    if (actual) resultado.push(actual);
  }
  return resultado;
}

/**
 * Escala proporcional (contain) de una imagen dentro de una caja [boxW × boxH] sin deformación.
 */
export function ajustarProporcionalEnCaja(imgW, imgH, boxW, boxH) {
  const safeW = Math.max(1, Number(imgW) || 1);
  const safeH = Math.max(1, Number(imgH) || 1);
  const scale = Math.min(boxW / safeW, boxH / safeH);
  const drawW = safeW * scale;
  const drawH = safeH * scale;
  return {
    width: drawW,
    height: drawH,
    offsetX: (boxW - drawW) / 2,
    offsetY: (boxH - drawH) / 2,
    scale
  };
}

/**
 * Decide con precisión geométrica cómo distribuir las fotografías entre Hoja 1 y Anexo Fotográfico Opcional (Hoja 2+).
 * Garantiza que nunca se reduzcan excesivamente ni invadan textos/recuadros.
 *
 * @param {Array<{ width: number, height: number }>} fotosDims
 * @param {number} availW Ancho libre dentro del cuerpo en pt
 * @param {number} availH Alto libre dentro del cuerpo en pt (desde fin de texto hasta pie)
 * @param {'auto'|'anexo_desde_2'|'todas_anexo'} politicaAnexo
 */
export function calcularDistribucionFotos(fotosDims, availW, availH, politicaAnexo = 'auto') {
  const total = fotosDims.length;
  if (total === 0) {
    return {
      hoja1Indices: [],
      hoja1Disposicion: 'vacio',
      anexoIndices: [],
      generaAnexo: false,
      motivoAnexo: null
    };
  }

  if (politicaAnexo === 'todas_anexo') {
    return {
      hoja1Indices: [],
      hoja1Disposicion: 'vacio',
      anexoIndices: fotosDims.map((_, i) => i),
      generaAnexo: true,
      motivoAnexo: 'El usuario eligió ubicar todas las fotografías en el Anexo Fotográfico.'
    };
  }

  // Umbral mínimo de legibilidad en Hoja 1 (al menos 2.1 in = 151 pt de altura útil)
  const MIN_ALTURA_LEGIBLE_1 = 151;
  if (availH < MIN_ALTURA_LEGIBLE_1) {
    return {
      hoja1Indices: [],
      hoja1Disposicion: 'vacio',
      anexoIndices: fotosDims.map((_, i) => i),
      generaAnexo: true,
      motivoAnexo: `El texto ocupa demasiado espacio vertical (quedan ${Math.round(availH)} pt); se genera Anexo Fotográfico para conservar legibilidad.`
    };
  }

  if (total === 1) {
    return {
      hoja1Indices: [0],
      hoja1Disposicion: 'unica',
      anexoIndices: [],
      generaAnexo: false,
      motivoAnexo: null
    };
  }

  if (politicaAnexo === 'anexo_desde_2' || total >= 3) {
    return {
      hoja1Indices: [0],
      hoja1Disposicion: 'unica',
      anexoIndices: fotosDims.slice(1).map((_, i) => i + 1),
      generaAnexo: true,
      motivoAnexo: total >= 3
        ? `Con ${total} fotografías, colocar todas en la hoja 1 reduciría excesivamente su tamaño; la Foto 1 permanece en Hoja 1 y ${total - 1} pasan al Anexo Fotográfico.`
        : 'Modo seleccionado: Foto 1 en Hoja 1 y adicionales en Anexo Fotográfico.'
    };
  }

  // Caso exactamente 2 fotografías en modo 'auto':
  // Evaluar 2 columnas lado a lado vs 2 filas apiladas y comprobar legibilidad mínima
  const gap = 10;
  const colW = (availW - gap) / 2;
  const side0 = ajustarProporcionalEnCaja(fotosDims[0].width, fotosDims[0].height, colW, availH);
  const side1 = ajustarProporcionalEnCaja(fotosDims[1].width, fotosDims[1].height, colW, availH);
  const areaCols = side0.width * side0.height + side1.width * side1.height;
  const minDimCols = Math.min(side0.width, side0.height, side1.width, side1.height);

  const rowH = (availH - gap) / 2;
  const stack0 = ajustarProporcionalEnCaja(fotosDims[0].width, fotosDims[0].height, availW, rowH);
  const stack1 = ajustarProporcionalEnCaja(fotosDims[1].width, fotosDims[1].height, availW, rowH);
  const areaRows = stack0.width * stack0.height + stack1.width * stack1.height;
  const minDimRows = Math.min(stack0.width, stack0.height, stack1.width, stack1.height);

  const mejorModo = areaCols >= areaRows ? 'columnas' : 'filas';
  const mejorMinDim = mejorModo === 'columnas' ? minDimCols : minDimRows;

  // Si ambas fotos mantienen al menos 155 pt (~2.15 in) en su lado menor, caben muy bien en Hoja 1 (como caso real N.P. 109)
  if (mejorMinDim >= 155) {
    return {
      hoja1Indices: [0, 1],
      hoja1Disposicion: mejorModo,
      anexoIndices: [],
      generaAnexo: false,
      motivoAnexo: null
    };
  }

  // Si reduciría demasiado alguna de las 2 fotos, Foto 1 en Hoja 1 y Foto 2 en Anexo Fotográfico
  return {
    hoja1Indices: [0],
    hoja1Disposicion: 'unica',
    anexoIndices: [1],
    generaAnexo: true,
    motivoAnexo: 'El espacio libre tras el texto no permite 2 fotografías legibles en la hoja 1; la Fotografía 2 se ubica en el Anexo Fotográfico.'
  };
}

function dataUrlToUint8Array(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const isPng = /image\/png/i.test(header);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, isPng };
}

/**
 * Genera el PDF vectorial exacto Tamaño Carta (8.5 × 11 in) + Anexo Fotográfico Opcional si aplica.
 *
 * @returns {Promise<{ bytes: Uint8Array, blob: Blob, fileName: string, totalPages: number, distribucion: object }>}
 */
export async function generarCedulaPdf({
  campos,
  config,
  bloqueTextoCompletoEnE = false,
  fotos = [], // Array<{ dataUrl: string, nombreArchivo?: string }>
  politicaAnexo = 'auto',
  pdfLibOverride = null
}) {
  const pdfLib = await cargarPdfLib(pdfLibOverride);
  const { PDFDocument, StandardFonts, rgb } = pdfLib;

  const doc = await PDFDocument.create();
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const et = config?.etiquetas_cedula || {};
  const g = CARTA_GEOMETRIA;
  const black = rgb(0, 0, 0);
  const grayHeader = rgb(0.851, 0.851, 0.851); // #D9D9D9
  const grayFooter = rgb(0.749, 0.749, 0.749); // #BFBFBF
  const redFolio = rgb(1, 0, 0);               // #FF0000
  const grayMuted = rgb(0.32, 0.36, 0.42);
  const borderLight = rgb(0.75, 0.78, 0.82);

  // Metadatos del documento PDF
  const folioStr = campos.np !== null && campos.np !== undefined ? String(campos.np) : 'SIN-FOLIO';
  const escuelaArchivo = campos.normal_archivo || campos.normal || 'ESCUELA NORMAL';
  const fileName = construirNombrePdf({ folio: folioStr, escuelaNombre: escuelaArchivo, obra: campos.obra || 'OBRA' });
  doc.setTitle(sanitizarWinAnsi(`${et.titulo || 'CÉDULA DE REVISIÓN'} - Folio ${folioStr}`));
  doc.setAuthor(sanitizarWinAnsi(resolverNombreRevisor(campos.reviso, config)));
  doc.setSubject(sanitizarWinAnsi(`Expediente ${folioStr} - ${campos.normal || ''} - ${campos.obra || ''}`));
  doc.setCreator('Sistema de Validación de Cotizaciones de Infraestructura');

  // Embeber todas las fotografías (preferentemente procesadas) para medir sus dimensiones exactas
  const embeddedImages = [];
  for (let i = 0; i < fotos.length; i++) {
    const f = fotos[i];
    if (!f || !f.dataUrl) continue;
    const { bytes, isPng } = dataUrlToUint8Array(f.dataUrl);
    const img = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    embeddedImages.push({
      index: i,
      img,
      width: img.width,
      height: img.height,
      nombreArchivo: f.nombreArchivo || construirNombreFoto({ folio: folioStr, escuelaNombre: escuelaArchivo, obra: campos.obra || 'OBRA' }, i + 1, 'jpg')
    });
  }

  // Helper para texto centrado horizontal y verticalmente en una celda
  const drawCenteredCellText = (page, text, x, yBottom, w, h, font, size, color = black) => {
    const clean = sanitizarWinAnsi(text);
    if (!clean) return;
    const padX = 4;
    const lines = dividirLineasTexto(clean, Math.max(10, w - padX * 2), (s) => font.widthOfTextAtSize(s, size));
    const lineH = size * 1.18;
    const totalH = lines.length * lineH;
    let currentY = yBottom + (h + totalH) / 2 - size * 0.88;
    for (const line of lines) {
      const lw = font.widthOfTextAtSize(line, size);
      const lx = x + (w - lw) / 2;
      if (currentY >= yBottom + 1 && currentY <= yBottom + h) {
        page.drawText(line, { x: lx, y: currentY, size, font, color });
      }
      currentY -= lineH;
    }
  };

  // =========================================================================
  // HOJA 1: CÉDULA PRINCIPAL (SIEMPRE 1 HOJA TAMAÑO CARTA 612 × 792 pt)
  // =========================================================================
  const page1 = doc.addPage([g.PAGE_W, g.PAGE_H]);

  // 1. Título principal
  const titulo = sanitizarWinAnsi(et.titulo || 'CÉDULA DE REVISIÓN DE PROYECTO DE INFRAESTRUCTURA');
  const titleSize = 11.5;
  const titleW = fontBold.widthOfTextAtSize(titulo, titleSize);
  page1.drawText(titulo, {
    x: (g.PAGE_W - titleW) / 2,
    y: g.TITLE_Y,
    size: titleSize,
    font: fontBold,
    color: black
  });

  // 2. Tabla de metadatos (6 columnas proporcionales exactas)
  const colWidths = g.COL_RATIOS.map((r) => g.CONTENT_W * r);
  const colX = [];
  let accX = g.MARGIN_X;
  for (const cw of colWidths) {
    colX.push(accX);
    accX += cw;
  }

  const headerBottomY = g.TABLE_TOP_Y - g.HEADER_ROW_H;
  const valueBottomY = headerBottomY - g.VALUE_ROW_H;
  const subbarBottomY = valueBottomY - g.SUBBAR_H;

  const headers = [
    et.col_normal || 'Esc. Normal',
    et.col_oficio || 'No. oficio',
    et.col_fecha || 'Fecha',
    et.col_cuenta || 'Cuenta',
    et.col_monto || 'Monto',
    et.col_folio || 'No. Folio'
  ];

  // Encabezados grises (#D9D9D9)
  for (let i = 0; i < 6; i++) {
    page1.drawRectangle({
      x: colX[i],
      y: headerBottomY,
      width: colWidths[i],
      height: g.HEADER_ROW_H,
      color: grayHeader,
      borderColor: black,
      borderWidth: 0.75
    });
    drawCenteredCellText(page1, headers[i], colX[i], headerBottomY, colWidths[i], g.HEADER_ROW_H, fontBold, 10);
  }

  // Fila de valores
  const valores = [
    { txt: campos.normal || '', font: fontBold, size: 9.2, color: black },
    { txt: campos.oficio || '', font: fontRegular, size: 9.5, color: black },
    { txt: formatearFechaCorta(campos.fecha_oficio), font: fontRegular, size: 8.8, color: black },
    { txt: campos.cuenta || '', font: fontRegular, size: 9.5, color: black },
    { txt: formatearMoneda(campos.importe_con_iva), font: fontRegular, size: 9.8, color: black },
    { txt: folioStr, font: fontBold, size: 10.8, color: redFolio }
  ];

  for (let i = 0; i < 6; i++) {
    page1.drawRectangle({
      x: colX[i],
      y: valueBottomY,
      width: colWidths[i],
      height: g.VALUE_ROW_H,
      borderColor: black,
      borderWidth: 0.75
    });
    drawCenteredCellText(page1, valores[i].txt, colX[i], valueBottomY, colWidths[i], g.VALUE_ROW_H, valores[i].font, valores[i].size, valores[i].color);
  }

  // 3. Barra "Descripción y observación del análisis de los trabajos a realizar:"
  page1.drawRectangle({
    x: g.MARGIN_X,
    y: subbarBottomY,
    width: g.CONTENT_W,
    height: g.SUBBAR_H,
    color: grayHeader,
    borderColor: black,
    borderWidth: 0.75
  });
  drawCenteredCellText(
    page1,
    et.barra_descripcion || 'Descripción y observación del análisis de los trabajos a realizar:',
    g.MARGIN_X,
    subbarBottomY,
    g.CONTENT_W,
    g.SUBBAR_H,
    fontBold,
    10
  );

  // 4. Recuadro cuerpo (desde FOOTER_TOP_Y hasta subbarBottomY)
  const bodyTopY = subbarBottomY;
  const bodyBottomY = g.FOOTER_TOP_Y;
  const bodyH = bodyTopY - bodyBottomY;
  page1.drawRectangle({
    x: g.MARGIN_X,
    y: bodyBottomY,
    width: g.CONTENT_W,
    height: bodyH,
    borderColor: black,
    borderWidth: 0.75
  });

  // Texto de descripción y observaciones en la parte superior del cuerpo
  const parrafo = construirParrafoCedula(campos, bloqueTextoCompletoEnE);
  const textPadX = 7;
  const textPadTop = 14;
  let textFontSize = 9.8;
  let lineHeight = 12.2;
  let textLines = dividirLineasTexto(parrafo, g.CONTENT_W - textPadX * 2, (s) => fontRegular.widthOfTextAtSize(s, textFontSize));

  // Si un texto histórico excepcionalmente extenso (ej. N.P. 109) supera el cuerpo, ajustar ligeramente fuente para no desbordar
  if (textLines.length * lineHeight > bodyH - 24) {
    textFontSize = 8.4;
    lineHeight = 10.2;
    textLines = dividirLineasTexto(parrafo, g.CONTENT_W - textPadX * 2, (s) => fontRegular.widthOfTextAtSize(s, textFontSize));
  }

  let cursorY = bodyTopY - textPadTop;
  for (const line of textLines) {
    if (cursorY < bodyBottomY + 10) break;
    if (line) {
      page1.drawText(line, {
        x: g.MARGIN_X + textPadX,
        y: cursorY,
        size: textFontSize,
        font: fontRegular,
        color: black
      });
    }
    cursorY -= lineHeight;
  }

  // 5. Cálculo exacto del espacio disponible para fotografías (entre fin del texto y recuadro inferior)
  const photoTopY = cursorY - 6;
  const photoBottomY = bodyBottomY + 12;
  const availW = g.CONTENT_W - 18;
  const availH = Math.max(0, photoTopY - photoBottomY);

  const distribucion = calcularDistribucionFotos(
    embeddedImages.map((e) => ({ width: e.width, height: e.height })),
    availW,
    availH,
    politicaAnexo
  );

  const drawFotoEnCaja = (page, emb, boxX, boxY, boxW, boxH) => {
    const fit = ajustarProporcionalEnCaja(emb.width, emb.height, boxW, boxH);
    page.drawImage(emb.img, {
      x: boxX + fit.offsetX,
      y: boxY + fit.offsetY,
      width: fit.width,
      height: fit.height
    });
  };

  // Reservar 14 pt abajo si hay aviso de anexo fotográfico
  const notaAnexoReserva = distribucion.generaAnexo ? 14 : 0;
  const effectiveBottomY = photoBottomY + notaAnexoReserva;
  const effectiveH = Math.max(0, photoTopY - effectiveBottomY);
  const photoAreaX = g.MARGIN_X + 9;

  if (distribucion.hoja1Indices.length === 1 && effectiveH > 40) {
    const emb = embeddedImages[distribucion.hoja1Indices[0]];
    drawFotoEnCaja(page1, emb, photoAreaX, effectiveBottomY, availW, effectiveH);
  } else if (distribucion.hoja1Indices.length === 2 && effectiveH > 40) {
    const gap = 10;
    const emb0 = embeddedImages[distribucion.hoja1Indices[0]];
    const emb1 = embeddedImages[distribucion.hoja1Indices[1]];
    if (distribucion.hoja1Disposicion === 'columnas') {
      const cw = (availW - gap) / 2;
      drawFotoEnCaja(page1, emb0, photoAreaX, effectiveBottomY, cw, effectiveH);
      drawFotoEnCaja(page1, emb1, photoAreaX + cw + gap, effectiveBottomY, cw, effectiveH);
    } else {
      const rh = (effectiveH - gap) / 2;
      drawFotoEnCaja(page1, emb0, photoAreaX, effectiveBottomY + rh + gap, availW, rh);
      drawFotoEnCaja(page1, emb1, photoAreaX, effectiveBottomY, availW, rh);
    }
  }

  if (distribucion.generaAnexo) {
    const nota = sanitizarWinAnsi(
      distribucion.hoja1Indices.length === 0
        ? `Ver Anexo Fotográfico adjunto (${distribucion.anexoIndices.length} fotografía${distribucion.anexoIndices.length > 1 ? 's' : ''}).`
        : `Continúa en Anexo Fotográfico adjunto (${distribucion.anexoIndices.length} fotografía${distribucion.anexoIndices.length > 1 ? 's' : ''} adicional${distribucion.anexoIndices.length > 1 ? 'es' : ''}).`
    );
    const nw = fontRegular.widthOfTextAtSize(nota, 8);
    page1.drawText(nota, {
      x: g.MARGIN_X + g.CONTENT_W - 8 - nw,
      y: bodyBottomY + 5,
      size: 8,
      font: fontRegular,
      color: grayMuted
    });
  }

  // 6. Recuadro inferior (SI PROCEDE | REVISIÓN | Fecha + Firma + Fecha histórica P)
  page1.drawRectangle({
    x: g.MARGIN_X,
    y: g.MARGIN_BOTTOM,
    width: g.CONTENT_W,
    height: g.FOOTER_H,
    borderColor: black,
    borderWidth: 0.75
  });

  // Caja SI PROCEDE / NO PROCEDE (ancho = Col A + Col B = 43.19% = 242.55 pt)
  const procedeW = colWidths[0] + colWidths[1];
  const procedeBoxY = g.FOOTER_TOP_Y - 28;
  const procedeBoxH = 16;
  page1.drawRectangle({
    x: g.MARGIN_X,
    y: procedeBoxY,
    width: procedeW,
    height: procedeBoxH,
    color: grayFooter,
    borderColor: black,
    borderWidth: 0.75
  });
  drawCenteredCellText(page1, resolverTextoProcede(campos, config), g.MARGIN_X, procedeBoxY, procedeW, procedeBoxH, fontBold, 10.5);

  // Nombre del revisor (Col R)
  const nombreRevisor = resolverNombreRevisor(campos.reviso, config);
  drawCenteredCellText(page1, nombreRevisor, g.MARGIN_X, g.MARGIN_BOTTOM + 10, procedeW, 24, fontRegular, 11);

  // Caja REVISIÓN (alineada a columna D, sin borde, fondo #BFBFBF)
  const revBoxX = colX[3];
  const revBoxW = colWidths[3] * 0.52;
  page1.drawRectangle({
    x: revBoxX,
    y: procedeBoxY,
    width: revBoxW,
    height: procedeBoxH,
    color: grayFooter
  });
  drawCenteredCellText(page1, et.etiqueta_revision || 'REVISIÓN', revBoxX, procedeBoxY, revBoxW, procedeBoxH, fontBold, 10.2);
  drawCenteredCellText(page1, campos.revision !== null && campos.revision !== undefined ? String(campos.revision) : '', revBoxX, procedeBoxY - 18, revBoxW, 16, fontRegular, 10.2);

  // Etiqueta Fecha y Fecha de revisión histórica (Col P inmutable)
  const fechaColX = colX[4];
  const fechaColW = colWidths[4] + colWidths[5];
  drawCenteredCellText(page1, et.etiqueta_fecha_revision || 'Fecha', fechaColX, procedeBoxY, fechaColW, procedeBoxH, fontBold, 10.2);
  drawCenteredCellText(page1, formatearFechaCorta(campos.fecha_revision), fechaColX, g.MARGIN_BOTTOM + 3, fechaColW, 16, fontBold, 9.8);

  // =========================================================================
  // HOJA 2+: ANEXO FOTOGRÁFICO OPCIONAL (2 fotografías grandes por hoja Carta)
  // =========================================================================
  const anexoFotos = distribucion.anexoIndices.map((idx) => embeddedImages[idx]).filter(Boolean);
  const fotosPorHojaAnexo = 2;
  const totalPaginasAnexo = Math.ceil(anexoFotos.length / fotosPorHojaAnexo);
  const totalPages = 1 + totalPaginasAnexo;

  for (let pIdx = 0; pIdx < totalPaginasAnexo; pIdx++) {
    const pageA = doc.addPage([g.PAGE_W, g.PAGE_H]);
    const pageNum = pIdx + 2;

    // Encabezado del Anexo vinculado al mismo folio y expediente
    const anTitulo = sanitizarWinAnsi(`ANEXO FOTOGRÁFICO — ${et.titulo || 'CÉDULA DE REVISIÓN DE PROYECTO DE INFRAESTRUCTURA'}`);
    const anTw = fontBold.widthOfTextAtSize(anTitulo, 10.2);
    pageA.drawText(anTitulo, {
      x: (g.PAGE_W - anTw) / 2,
      y: g.TITLE_Y,
      size: 10.2,
      font: fontBold,
      color: black
    });

    // Barra de vinculación del expediente
    const metaBoxH = 34;
    const metaBoxY = g.TABLE_TOP_Y - metaBoxH;
    pageA.drawRectangle({
      x: g.MARGIN_X,
      y: metaBoxY,
      width: g.CONTENT_W,
      height: metaBoxH,
      color: rgb(0.96, 0.97, 0.98),
      borderColor: black,
      borderWidth: 0.75
    });

    const lineaMeta1 = sanitizarWinAnsi(`Esc. Normal: ${campos.normal || '—'}   |   Oficio: ${campos.oficio || '—'}   |   Fecha rev.: ${formatearFechaCorta(campos.fecha_revision) || '—'}`);
    const lineaMeta2 = sanitizarWinAnsi(`Obra: ${campos.obra || '—'}   |   Revisión: ${campos.revision ?? '—'}   |   Página ${pageNum} de ${totalPages}`);
    pageA.drawText(lineaMeta1, { x: g.MARGIN_X + 8, y: metaBoxY + 20, size: 8.8, font: fontBold, color: black });
    pageA.drawText(lineaMeta2, { x: g.MARGIN_X + 8, y: metaBoxY + 7, size: 8.5, font: fontRegular, color: black });

    // Folio destacado en rojo en la esquina derecha del encabezado del anexo
    const folioTag = sanitizarWinAnsi(`Folio: ${folioStr}`);
    const ftw = fontBold.widthOfTextAtSize(folioTag, 10.5);
    pageA.drawText(folioTag, {
      x: g.MARGIN_X + g.CONTENT_W - 10 - ftw,
      y: metaBoxY + 13,
      size: 10.5,
      font: fontBold,
      color: redFolio
    });

    // Área útil de fotografías en la hoja de anexo
    const slice = anexoFotos.slice(pIdx * fotosPorHojaAnexo, (pIdx + 1) * fotosPorHojaAnexo);
    const areaTop = metaBoxY - 12;
    const areaBottom = g.MARGIN_BOTTOM + 14;
    const areaH = areaTop - areaBottom;
    const slotGap = 14;
    const slotH = slice.length === 1 ? areaH : (areaH - slotGap) / 2;

    slice.forEach((emb, sIdx) => {
      const slotBottom = slice.length === 1
        ? areaBottom
        : (sIdx === 0 ? areaBottom + slotH + slotGap : areaBottom);

      pageA.drawRectangle({
        x: g.MARGIN_X,
        y: slotBottom,
        width: g.CONTENT_W,
        height: slotH,
        borderColor: borderLight,
        borderWidth: 0.75
      });

      const captionH = 16;
      drawFotoEnCaja(pageA, emb, g.MARGIN_X + 8, slotBottom + captionH + 4, g.CONTENT_W - 16, slotH - captionH - 12);

      const cap = sanitizarWinAnsi(`Fotografía ${emb.index + 1} de ${embeddedImages.length} — ${emb.nombreArchivo}`);
      const capW = fontRegular.widthOfTextAtSize(cap, 8);
      pageA.drawText(cap, {
        x: g.MARGIN_X + (g.CONTENT_W - capW) / 2,
        y: slotBottom + 5,
        size: 8,
        font: fontRegular,
        color: grayMuted
      });
    });

    // Pie sutil del anexo
    const pieAnexo = sanitizarWinAnsi(`Anexo vinculado a Cédula Folio ${folioStr} (${campos.normal || ''}) — Página ${pageNum} de ${totalPages}`);
    pageA.drawText(pieAnexo, { x: g.MARGIN_X, y: g.MARGIN_BOTTOM - 2, size: 7.5, font: fontRegular, color: grayMuted });
  }

  const bytes = await doc.save();
  const blob = new Blob([bytes], { type: 'application/pdf' });

  return {
    bytes,
    blob,
    fileName,
    totalPages,
    distribucion
  };
}

export function descargarBlobComoArchivo(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
