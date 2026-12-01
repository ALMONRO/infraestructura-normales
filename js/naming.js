// Motor de nomenclatura definitiva de archivos (PDF y fotografías)
// Regla definitiva:
//   PDF:         {FOLIO} - {ESCUELA_NORMAL} - {OBRA}.pdf
//   Fotografías: {FOLIO} - {ESCUELA_NORMAL} - {OBRA} {1..N}.{ext}
// Originales y procesadas comparten nombre base y consecutivo, separadas por carpeta.

const FORBIDDEN_CHARS = /[\\/:*?"<>|]+/g;

export function sanitizarSegmentoArchivo(texto) {
  if (!texto) return '';
  return String(texto)
    .replace(FORBIDDEN_CHARS, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export function construirNombreBase({ folio, escuelaNombre, obra }) {
  const f = folio !== undefined && folio !== null && String(folio).trim() !== '' ? String(folio).trim() : 'SIN-FOLIO';
  const esc = sanitizarSegmentoArchivo(escuelaNombre || 'SIN ESCUELA').toUpperCase();
  const ob = sanitizarSegmentoArchivo(obra || 'SIN OBRA').toUpperCase();
  return `${f} - ${esc} - ${ob}`;
}

export function construirNombrePdf(params) {
  return `${construirNombreBase(params)}.pdf`;
}

export function construirNombreFoto(params, indiceBase1, extension = 'jpg') {
  const idx = Math.max(1, Number(indiceBase1) || 1);
  const ext = String(extension || 'jpg').replace(/^\./, '').toLowerCase();
  return `${construirNombreBase(params)} ${idx}.${ext}`;
}

export function construirRutasOneDrive({ anio, escuelaNombre, folio, obra, cantidadFotos = 0, extensionesOriginales = [] }) {
  const carpetaAnio = String(anio || new Date().getFullYear());
  const carpetaNormal = sanitizarSegmentoArchivo(escuelaNombre || 'SIN ESCUELA').toUpperCase();
  const baseFolder = `SOLICITUDES DE INFRAESTRUCTURA/${carpetaAnio}/${carpetaNormal}`;
  const nombrePdf = construirNombrePdf({ folio, escuelaNombre, obra });

  const fotosOriginales = [];
  const fotosProcesadas = [];
  for (let i = 1; i <= cantidadFotos; i++) {
    const extOrig = extensionesOriginales[i - 1] || 'jpg';
    fotosOriginales.push({
      indice: i,
      nombre: construirNombreFoto({ folio, escuelaNombre, obra }, i, extOrig),
      ruta: `${baseFolder}/COTIZACIONES ORIGINALES/${construirNombreFoto({ folio, escuelaNombre, obra }, i, extOrig)}`
    });
    fotosProcesadas.push({
      indice: i,
      nombre: construirNombreFoto({ folio, escuelaNombre, obra }, i, 'jpg'),
      ruta: `${baseFolder}/FOTOGRAFÍAS PROCESADAS/${construirNombreFoto({ folio, escuelaNombre, obra }, i, 'jpg')}`
    });
  }

  return {
    carpetaRaiz: baseFolder,
    pdf: {
      nombre: nombrePdf,
      ruta: `${baseFolder}/CÉDULAS PDF/${nombrePdf}`
    },
    fotosOriginales,
    fotosProcesadas
  };
}
