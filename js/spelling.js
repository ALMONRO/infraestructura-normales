// Asistente de revisión ortográfica para cédulas de infraestructura
// Protege explícitamente siglas institucionales (IMIFE, PAD, PPR, CSF, DRO, PU, FSR, etc.)
// y términos técnicos de obra, proponiendo correcciones solo como sugerencias editables.

const DICCIONARIO_CORRECCIONES = {
  'estan': 'están',
  'esta': null, // ambiguo (demostrativo vs verbo), no reemplazar automáticamente
  'lamparas': 'lámparas',
  'lampara': 'lámpara',
  'analisis': 'análisis',
  'cotizacion': 'cotización',
  'cotizcion': 'cotización',
  'solcita': 'solicita',
  'manteenr': 'mantener',
  'proyectadopara': 'proyectado para',
  'recomeinda': 'recomienda',
  'mantemiento': 'mantenimiento',
  'mantenimeinto': 'mantenimiento',
  'mantenimineto': 'mantenimiento',
  'acedemico': 'académico',
  'academico': 'académico',
  'cuardillas': 'cuadrillas',
  'financieminto': 'financiamiento',
  'vacacaiones': 'vacaciones',
  'rendieminto': 'rendimiento',
  'intregado': 'integrado',
  'idirectos': 'indirectos',
  'repeto': 'respetó',
  'respeto': null,
  'resptearon': 'respetaron',
  'originlamente': 'originalmente',
  'aicomo': 'así como',
  'suguiere': 'sugiere',
  'sugiere': null,
  'desvalance': 'desbalance',
  'inslatación': 'instalación',
  'ocrrectos': 'correctos',
  'deribado': 'derivado',
  'panteado': 'planteado',
  'volumenes': 'volúmenes',
  'numeros': 'números',
  'excavacion': 'excavación',
  'fotografica': 'fotográfica',
  'fotografias': 'fotografías',
  'croqius': 'croquis',
  'tuberia': 'tubería',
  'electrico': 'eléctrico',
  'electrica': 'eléctrica',
  'instalacion': 'instalación',
  'rehabilitacion': 'rehabilitación',
  'impermeabilizacion': 'impermeabilización',
  'impermabilizante': 'impermeabilizante',
  'impermeabiliznte': 'impermeabilizante',
  'señaletica': 'señalética',
  'ciclonica': 'ciclónica',
  'parametros': 'parámetros',
  'tecnicos': 'técnicos',
  'tecnicas': 'técnicas',
  'economica': 'económica',
  'minima': 'mínima',
  'minimo': 'mínimo',
  'mas': null, // ambiguo (más vs mas), evitar falsos positivos
  'computo': 'cómputo',
  'ducteria': 'ductería',
  'albañileria': 'albañilería',
  'herreria': 'herrería',
  'canceleria': 'cancelería',
  'preotecciones': 'protecciones',
  'ptotecciones': 'protecciones',
  'espedor': 'espesor',
  'resietncia': 'resistencia',
  'extemporaneo': 'extemporáneo',
  'razon': 'razón',
  'comun': 'común',
  'nomina': 'nómina',
  'dias': 'días',
  'lacantidad': 'la cantidad',
  'solcitada': 'solicitada',
  'despues': 'después',
  'segun': 'según',
  'especificacion': 'especificación',
  'verificacion': 'verificación',
  'autorizacion': 'autorización',
  'remodelacion': 'remodelación',
  'adecuacion': 'adecuación',
  'colocacion': 'colocación',
  'ubicacion': 'ubicación',
  'tension': 'tensión',
  'calculo': 'cálculo',
  'calcuilo': 'cálculo',
  'ocacion': 'ocasión',
  'caracteristicas': 'características',
  'construccion': 'construcción',
  'evaluacion': 'evaluación',
  'revision': 'revisión',
  'observacion': 'observación',
  'descripcion': 'descripción',
  'manzarda': 'mansarda'
};

function preservarMayusculas(original, reemplazo) {
  if (!reemplazo) return original;
  if (original === original.toUpperCase() && original.length > 1) {
    return reemplazo.toUpperCase();
  }
  if (original[0] === original[0].toUpperCase()) {
    return reemplazo[0].toUpperCase() + reemplazo.slice(1);
  }
  return reemplazo;
}

export function analizarOrtografia(texto, glosario) {
  if (!texto || !String(texto).trim()) {
    return { sugerencias: [], protegidasDetectadas: [], textoSugerido: texto || '' };
  }

  const protegidasSet = new Set([
    ...(glosario?.siglas_institucionales_protegidas || []),
    ...(glosario?.terminos_tecnicos_obra_protegidos || [])
  ].map((t) => String(t).toLowerCase()));

  const sugerencias = [];
  const protegidasDetectadas = new Set();
  let textoSugerido = String(texto);

  // Detectar siglas/términos protegidos presentes
  const rawTokens = String(texto).match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9'.]+/g) || [];
  for (const rawTok of rawTokens) {
    const rawLow = rawTok.toLowerCase();
    if (protegidasSet.has(rawLow)) {
      protegidasDetectadas.add(rawTok);
      continue;
    }
    const tok = rawTok.replace(/^\.+|\.+$/g, '');
    if (!tok) continue;
    const low = tok.toLowerCase();
    if (protegidasSet.has(low)) {
      protegidasDetectadas.add(tok);
      continue;
    }
    const corr = DICCIONARIO_CORRECCIONES[low];
    if (corr) {
      const adaptado = preservarMayusculas(tok, corr);
      if (adaptado !== tok && !sugerencias.some((s) => s.original === tok)) {
        sugerencias.push({
          tipo: low === 'manzarda' ? 'termino_confirmar' : 'ortografia',
          original: tok,
          sugerencia: adaptado,
          nota: low === 'manzarda' ? 'La RAE y la cotización usan "mansarda" (confirmar antes de cambiar)' : 'Posible error ortográfico / tilde'
        });
      }
    }
  }

  // Aplicar correcciones sugeridas solo en la vista previa de sugerencia (no para términos marcados como confirmar)
  for (const s of sugerencias) {
    if (s.tipo === 'ortografia') {
      const escaped = s.original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      textoSugerido = textoSugerido.replace(new RegExp(`(?<![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])${escaped}(?![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])`, 'g'), s.sugerencia);
    }
  }

  // Detectar doble espacio o doble punto
  if (/\.\.{1,}/.test(texto)) {
    sugerencias.push({ tipo: 'puntuacion', original: '..', sugerencia: '.', nota: 'Doble punto detectado' });
    textoSugerido = textoSugerido.replace(/\.{2,}/g, '.');
  }
  if (/ {2,}/.test(texto)) {
    sugerencias.push({ tipo: 'puntuacion', original: '(espacios dobles)', sugerencia: '(espacio simple)', nota: 'Espacios múltiples detectados' });
    textoSugerido = textoSugerido.replace(/ {2,}/g, ' ');
  }

  return {
    sugerencias,
    protegidasDetectadas: Array.from(protegidasDetectadas),
    textoSugerido: textoSugerido.trim()
  };
}
