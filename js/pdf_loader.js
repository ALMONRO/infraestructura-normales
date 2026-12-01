// Cargador local de PDFs de cotizaciones usando PDF.js (costo $0, 100% en el navegador)
// Permite: (1) extraer texto nativo instantáneo si el PDF es digital, y
//          (2) renderizar cada página a imagen PNG/JPEG de alta resolución para el editor y la cédula.

const PDFJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs';
const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs';

let pdfjsLibPromise = null;

async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import(PDFJS_CDN_URL).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return lib;
    });
  }
  return pdfjsLibPromise;
}

/**
 * Carga un archivo PDF local, extrae texto embebido por página y renderiza cada página a imagen.
 * @param {File} file
 * @param {(msg: string) => void} onProgress
 * @returns {Promise<{ textoNativo: string, paginas: Array<{ pageNumber: number, dataUrl: string, width: number, height: number }> }>}
 */
export async function procesarArchivoPdfCotizacion(file, onProgress = () => {}) {
  onProgress('Cargando lector PDF local...');
  const pdfjs = await getPdfJs();
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: buffer }).promise;

  const textos = [];
  const paginas = [];
  const total = pdf.numPages;

  for (let p = 1; p <= total; p++) {
    onProgress(`Procesando página ${p} de ${total} del PDF...`);
    const page = await pdf.getPage(p);

    // 1. Extraer texto nativo (si el PDF no es escaneado)
    try {
      const textContent = await page.getTextContent();
      // Reconstruir líneas aproximadas respetando saltos verticales (transform[5])
      let lastY = null;
      let line = '';
      const lines = [];
      for (const item of textContent.items) {
        const y = item.transform ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (line.trim()) lines.push(line.trim());
          line = item.str || '';
        } else {
          line += (line && item.str && !line.endsWith(' ') && !item.str.startsWith(' ') ? ' ' : '') + (item.str || '');
        }
        if (y !== null) lastY = y;
      }
      if (line.trim()) lines.push(line.trim());
      if (lines.length > 0) textos.push(lines.join('\n'));
    } catch (_) {
      // Si falla extracción de texto, se usará OCR sobre la imagen renderizada
    }

    // 2. Renderizar página a Canvas (escala ~2.0 para buena resolución de impresión Carta)
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;

    paginas.push({
      pageNumber: p,
      dataUrl: canvas.toDataURL('image/jpeg', 0.92),
      width: canvas.width,
      height: canvas.height
    });
  }

  return {
    textoNativo: textos.join('\n\n').trim(),
    paginas
  };
}
