// Motor de OCR local asistido ($0, 100% en navegador con Tesseract.js WASM)
// Restricción estricta de negocio:
//   SOLAMENTE intenta reconocer 3 campos:
//     1. Nombre del proveedor / empresa (Col J)
//     2. Teléfono (Col L)
//     3. Importe total con IVA (Col H)
//   No extrae conceptos, cantidades ni precios unitarios.
//   Nunca acepta automáticamente valores de baja confianza (< 65%); exige confirmación manual.

const TESSERACT_CDN_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';

let tesseractModulePromise = null;

async function getTesseract() {
  if (!tesseractModulePromise) {
    tesseractModulePromise = import(TESSERACT_CDN_URL);
  }
  return tesseractModulePromise;
}

// Líneas típicas de encabezado que NO corresponden al nombre del proveedor
const PATRONES_EXCLUIR_PROVEEDOR = [
  /^\s*(cotizaci[oó]n|presupuesto|nota\s+de\s+venta|factura|remisi[oó]n)\b/i,
  /\bgobierno\s+del\s+estado\b/i,
  /\bescuela\s+normal\b/i,
  /\bsecretar[ií]a\s+de\s+educaci[oó]n\b/i,
  /\b(cliente|dirigido\s+a|atenci[oó]n|at'?n|presente|fecha|folio|vigencia|condiciones|vendedor|sucursal|direcci[oó]n|domicilio|correo|email|e-mail|rfc|curp|tel[eé]?fono|cel\.?|c\.p\.?|cantidad|concepto|descripci[oó]n|subtotal|total|i\.?v\.?a\.?)\b/i,
  /^(p\.?\s*arq|arq|ing|lic|dr|dra|profa?|mtro|mtra)\.?\s+/i,
  /^\d+[\s\-\/\.]\d+/,
  /^[\$\d,\.\s]+$/
];

const PATRON_RAZON_SOCIAL = /\b(S\.?\s*A\.?\s*DE\s*C\.?\s*V\.?|S\.?\s*DE\s*R\.?\s*L\.?|S\.?\s*A\.?\s*P\.?\s*I\.?|S\.?\s*C\.?|A\.?\s*C\.?|CONSTRUCCIONES|CONSTRUCTORA|ARQUITECTOS|INGENIER[IÍ]A|ESTUDIO|MOBILIARIO|COMERCIALIZADORA|DISTRIBUIDORA|MATERIALES|PROVEEDORA|FERRETER[IÍ]A|SOLUCIONES|SERVICIOS|PINTURAS|VIDRIER[IÍ]A|HERRER[IÍ]A|SODIMAC|HOME\s+DEPOT|COMEX)\b/i;

function limpiarLinea(linea) {
  return String(linea || '').replace(/[|_~`]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseMontoMX(str) {
  if (!str) return null;
  let clean = String(str).replace(/[^\d.,]/g, '').trim();
  if (!clean) return null;
  // Si hay punto y coma, determinar separador decimal
  if (clean.includes(',') && clean.includes('.')) {
    if (clean.lastIndexOf('.') > clean.lastIndexOf(',')) {
      clean = clean.replace(/,/g, '');
    } else {
      clean = clean.replace(/\./g, '').replace(',', '.');
    }
  } else if (clean.includes(',')) {
    // Ej: "29,969.06" ya cubierto; "29,969" -> miles; "29,50" -> decimal
    const parts = clean.split(',');
    if (parts[parts.length - 1].length === 2 && parts.length === 2) {
      clean = clean.replace(',', '.');
    } else {
      clean = clean.replace(/,/g, '');
    }
  }
  const num = Number(clean);
  if (!Number.isFinite(num) || num <= 0 || num > 100000000) return null;
  return Math.round(num * 100) / 100;
}

function clasificarNivelConfianza(score) {
  if (score >= 80) return 'alta';
  if (score >= 65) return 'media';
  return 'baja';
}

/**
 * Extrae EXCLUSIVAMENTE los 3 campos permitidos a partir de texto (PDF nativo o resultado OCR).
 * Función pura y determinística (100% testeable en Node y navegador).
 */
export function extraerTresCamposDesdeTexto(textoPlano, confianzaBaseOcr = 90) {
  const lineas = String(textoPlano || '')
    .split(/\r?\n/)
    .map(limpiarLinea)
    .filter((l) => l.length >= 2);

  // =========================================================
  // 1. PROVEEDOR / EMPRESA (Col J)
  // =========================================================
  const candidatosProveedor = [];
  const limiteSuperior = Math.min(lineas.length, 28);

  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    if (l.length < 3 || l.length > 90) continue;
    // Ignorar líneas con demasiados dígitos (direcciones/tablas)
    const digitRatio = (l.match(/\d/g) || []).length / l.length;
    if (digitRatio > 0.3) continue;

    // Caso especial: firma de propietario/representante legal cerca del bloque de RFC
    const excl = PATRONES_EXCLUIR_PROVEEDOR.some((re) => re.test(l));
    const tieneRazon = PATRON_RAZON_SOCIAL.test(l);

    if (tieneRazon && !/\b(cliente|gobierno|escuela\s+normal|dirigido|domicilio|direcci[oó]n)\b/i.test(l)) {
      // Quitar prefijos accidentales como "EMPRESA:" o "PROVEEDOR:"
      const limpio = l.replace(/^(empresa|proveedor|raz[oó]n\s+social)\s*[:\-]\s*/i, '').trim();
      if (limpio.length >= 3) {
        let score = 88;
        if (i < limiteSuperior) score += 6;
        if (/\bS\.?\s*A\.?\s*DE\s*C\.?\s*V\.?\b/i.test(limpio)) score += 4;
        candidatosProveedor.push({ valor: limpio, score: Math.min(98, Math.round(score * (confianzaBaseOcr / 100))) });
      }
      continue;
    }

    // Heurística secundaria: líneas en la parte superior en MAYÚSCULAS cerca de RFC
    if (!excl && i < 12 && l.length >= 5 && l === l.toUpperCase() && /[A-ZÁÉÍÓÚÑ]{4,}/.test(l)) {
      const cercaRfc = lineas.slice(Math.max(0, i - 2), Math.min(lineas.length, i + 5)).some((x) => /\bRFC\b/i.test(x));
      let score = cercaRfc ? 82 : 66;
      candidatosProveedor.push({ valor: l, score: Math.min(92, Math.round(score * (confianzaBaseOcr / 100))) });
    }
  }

  // Deduplicar candidatos de proveedor
  const provUnicos = [];
  const seenProv = new Set();
  for (const c of candidatosProveedor.sort((a, b) => b.score - a.score)) {
    const k = c.valor.toUpperCase();
    if (!seenProv.has(k)) {
      seenProv.add(k);
      provUnicos.push(c);
    }
  }
  const mejorProv = provUnicos[0] || null;

  // =========================================================
  // 2. TELÉFONO (Col L)
  // =========================================================
  const candidatosTel = [];
  const seenTel = new Set();

  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    // Descartar líneas que son claramente de fecha/RFC/CURP/folio/cliente
    const esLineaTel = /\b(tel[eé]?fono|tel\.?|cel\.?|whatsapp|m[oó]vil|contacto)\b/i.test(l);
    const esLineaCliente = /\b(cliente|director|escuela\s+normal)\b/i.test(l) && !esLineaTel;

    // Buscar secuencias telefónicas mexicanas (10 dígitos en cualquier agrupación: 55-1234-5678, 72-04-77-42-08, (722) 838 9784)
    const matches = l.matchAll(/(?:\+?52[\s.\-]?)?(?:\(\d{2,3}\)[\s.\-]?)?\d{2,4}(?:[\s.\-]\d{2,4}){1,4}|\b\d{10}\b/g);
    for (const m of matches) {
      const raw = m[0];
      // Evitar fechas tipo 24/11/2026 o montos con decimales
      if (/\//.test(raw) || /\.\d{2}\b/.test(raw)) continue;
      let digits = raw.replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('52')) digits = digits.slice(2);
      if (digits.length !== 10) continue;
      // Evitar años pegados o números falsos como 0000000000
      if (/^(\d)\1{7,}$/.test(digits)) continue;

      let score = esLineaTel ? 92 : 70;
      if (esLineaCliente) score -= 22;
      if (/\bcel/i.test(l)) score += 2;
      const finalScore = Math.max(40, Math.min(98, Math.round(score * (confianzaBaseOcr / 100))));

      if (!seenTel.has(digits)) {
        seenTel.add(digits);
        candidatosTel.push({ valor: digits, contexto: l.slice(0, 70), score: finalScore });
      }
    }
  }
  candidatosTel.sort((a, b) => b.score - a.score);
  const mejorTel = candidatosTel[0] || null;

  // =========================================================
  // 3. IMPORTE TOTAL CON IVA (Col H)
  // =========================================================
  const candidatosTotal = [];
  let subtotalDetectado = null;
  let ivaDetectado = null;

  // Paso 3a: localizar subtotal e IVA solo para validar matemáticamente el total
  for (const l of lineas) {
    const montosLinea = Array.from(l.matchAll(/\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{2})|\d{3,7}\.\d{2})/g))
      .map((m) => parseMontoMX(m[1]))
      .filter((v) => v !== null);
    if (montosLinea.length === 0) continue;

    if (/\bsub[\s\-]?total\b/i.test(l) && !/\bgran\s+total\b/i.test(l)) {
      subtotalDetectado = montosLinea[montosLinea.length - 1];
    } else if (/\bi\.?\s*v\.?\s*a\.?\b/i.test(l) && !/\btotal\b/i.test(l) && !/\bincluye\s+iva\b/i.test(l)) {
      const candIva = montosLinea[montosLinea.length - 1];
      if (!subtotalDetectado || candIva < subtotalDetectado) {
        ivaDetectado = candIva;
      }
    }
  }

  // Paso 3b: detectar candidatos de TOTAL CON IVA (solo mirar línea siguiente si la actual no trae monto)
  const seenMontos = new Map();
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    const esSubtotal = /\bsub[\s\-]?total\b/i.test(l);
    if (esSubtotal) continue;

    const esTotalFuerte = /\b(total\s+a\s+pagar|gran\s+total|importe\s+total|total\s+etapa\s*\d*|total\s+de\s+presupuesto|total\s+con\s+iva|con\s+descuento\s+de\s+socio|total\s+neto)\b/i.test(l);
    const esTotalNormal = /\btotal\b/i.test(l) && !/\bsub[\s\-]?total\b/i.test(l);

    if (esTotalFuerte || esTotalNormal) {
      let matches = Array.from(l.matchAll(/\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{2})|\d{3,7}\.\d{2})/g));
      if (matches.length === 0 && lineas[i + 1]) {
        matches = Array.from(lineas[i + 1].matchAll(/\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{2})|\d{3,7}\.\d{2})/g));
      }
      for (const m of matches) {
        const val = parseMontoMX(m[1]);
        if (val === null) continue;
        // Evitar repetir subtotal si quedó en la línea siguiente
        if (subtotalDetectado && Math.abs(val - subtotalDetectado) < 0.02 && !/descuento/i.test(l)) continue;

        let score = esTotalFuerte ? 92 : 84;
        // Validar coherencia matemática con Subtotal + IVA (16%)
        if (subtotalDetectado && ivaDetectado && Math.abs((subtotalDetectado + ivaDetectado) - val) <= 1.0) {
          score = 98;
        } else if (subtotalDetectado && Math.abs(subtotalDetectado * 1.16 - val) <= 1.5) {
          score = 96;
        }
        // Priorizar totales hacia la parte inferior del documento
        if (i > lineas.length * 0.45) score = Math.min(99, score + 2);
        // En cotizaciones con "con descuento de socio" (ej. Sodimac), darle prioridad alta
        if (/con\s+descuento/i.test(l)) score = Math.max(score, 95);

        const finalScore = Math.min(99, Math.round(score * (confianzaBaseOcr / 100)));
        const prev = seenMontos.get(val);
        if (!prev || finalScore > prev.score) {
          const item = { valor: val, contexto: l.slice(0, 75), score: finalScore };
          seenMontos.set(val, item);
        }
      }
    }
  }
  candidatosTotal.push(...seenMontos.values());

  // Si hubo múltiples "TOTAL DE PRESUPUESTO" (ej. ARVI: primero subtotal=450,157.51, luego IVA, luego total=522,182.71),
  // favorecer el mayor que cumpla relación 1.16 con otro monto detectado
  if (candidatosTotal.length > 1) {
    for (const c of candidatosTotal) {
      const coincideConOtro = candidatosTotal.some((o) => o.valor !== c.valor && Math.abs(o.valor * 1.16 - c.valor) <= 1.5);
      if (coincideConOtro) c.score = Math.min(99, Math.max(c.score, 97));
    }
  }

  candidatosTotal.sort((a, b) => b.score - a.score);
  const mejorTotal = candidatosTotal[0] || null;

  const construirCampo = (mejor, candidatos) => {
    if (!mejor) {
      return {
        valor: null,
        confianza: 0,
        nivel: 'baja',
        aceptableSugerencia: false,
        candidatos: [],
        estado: 'No reconocido — pendiente de captura manual'
      };
    }
    const nivel = clasificarNivelConfianza(mejor.score);
    const aceptable = mejor.score >= 65;
    return {
      valor: aceptable ? mejor.valor : null,
      valorBajaConfianza: aceptable ? null : mejor.valor,
      confianza: mejor.score,
      nivel,
      aceptableSugerencia: aceptable,
      candidatos: candidatos.slice(0, 4),
      estado: aceptable
        ? `Detectado (confianza ${nivel}: ${mejor.score}%) — confirme antes de aplicar`
        : `Baja confianza (${mejor.score}%) — no autocompletado; capture manualmente`
    };
  };

  return {
    proveedor: construirCampo(mejorProv, provUnicos),
    telefono: construirCampo(mejorTel, candidatosTel),
    importe_con_iva: construirCampo(mejorTotal, candidatosTotal),
    resumenVerificacionIva: subtotalDetectado ? { subtotal: subtotalDetectado, iva: ivaDetectado } : null
  };
}

/**
 * Preprocesa fotos grandes de cámara móvil (redimensiona a ~1500 px + escala de grises + contraste suave)
 * para que Tesseract.js sea mucho más rápido y preciso en celular. Nunca modifica el original.
 */
async function prepararImagenParaOcr(imagenSource) {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof imagenSource !== 'string') {
    return imagenSource;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 1500;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const factor = 1.28;
        for (let i = 0; i < d.length; i += 4) {
          let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          g = Math.max(0, Math.min(255, (g - 128) * factor + 132));
          d[i] = d[i + 1] = d[i + 2] = g;
        }
        ctx.putImageData(imgData, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      } catch (_) {
        resolve(imagenSource);
      }
    };
    img.onerror = () => resolve(imagenSource);
    img.src = imagenSource;
  });
}

/**
 * Ejecuta OCR local con Tesseract.js (WASM en navegador, idioma español) sobre una imagen (dataUrl/Blob).
 */
export async function ejecutarOcrEnImagen(imagenSource, onProgress = () => {}) {
  onProgress('Optimizando fotografía y cargando OCR local (español)...');
  const imagenLista = await prepararImagenParaOcr(imagenSource);
  const TesseractMod = await getTesseract();
  const createWorker = TesseractMod.createWorker || TesseractMod.default?.createWorker;
  if (!createWorker) {
    throw new Error('No se pudo cargar el motor local Tesseract.js.');
  }

  const worker = await createWorker('spa', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        onProgress(`Leyendo proveedor, teléfono y total... ${Math.round((m.progress || 0) * 100)}%`);
      } else if (m.status) {
        onProgress(`OCR local: ${m.status}...`);
      }
    }
  });

  try {
    const result = await worker.recognize(imagenLista);
    const texto = result?.data?.text || '';
    const conf = typeof result?.data?.confidence === 'number' ? Math.max(40, Math.min(99, Math.round(result.data.confidence))) : 75;
    const extraccion = extraerTresCamposDesdeTexto(texto, conf);
    return {
      fuente: 'ocr_tesseract_local',
      confianzaGlobalOcr: conf,
      ...extraccion
    };
  } finally {
    await worker.terminate();
  }
}
