// Exportador y generador de Concentrado Excel (.xlsx) con estructura exacta de columnas A:T
// 100% en el navegador usando SheetJS Community Edition ($0).
// Conserva intactos los folios históricos 1..17 de filas 88..104 y agrega los nuevos 119+ sin límite de 1045.

const XLSX_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm',
  'https://esm.sh/xlsx@0.18.5'
];

let xlsxLibPromise = null;

async function cargarSheetJs(override = null) {
  if (override) return override;
  if (!xlsxLibPromise) {
    xlsxLibPromise = (async () => {
      let lastErr = null;
      for (const url of XLSX_CDN_URLS) {
        try {
          const mod = await import(url);
          const lib = mod.default || mod;
          if (lib && lib.utils && lib.write) return lib;
        } catch (err) {
          lastErr = err;
        }
      }
      throw new Error(`No se pudo cargar SheetJS desde CDN: ${lastErr?.message || 'sin conexión'}`);
    })();
  }
  return xlsxLibPromise;
}

export const ENCABEZADOS_A_T = [
  'N.P.',
  'NORMAL',
  'CCT',
  'OBRA',
  'Descripción de trabajos (para)',
  'OFICIO',
  'CUENTA',
  'IMPORTE CON IVA',
  'IMPORTE SIN IVA',
  'EMPRESA',
  'PROPUESTAS ENTREGADAS',
  'TELEFONO',
  'FECHA DEL OFICIO',
  'REVISION',
  'OBSERVACIONES DEL ANÁLISIS',
  'FECHA DE REVISIÓN',
  'PROCEDE',
  'REVISÓ',
  'PROCEDE2',
  'OBSERVA'
];

export function mapearExpedienteAFilaAT(exp) {
  const c = exp.campos || {};
  return [
    c.np ?? '',
    c.normal ?? '',
    c.cct ?? '',
    c.obra ?? '',
    c.descripcion_trabajos ?? '',
    c.oficio ?? '',
    c.cuenta ?? '',
    c.importe_con_iva !== null && c.importe_con_iva !== undefined ? Number(c.importe_con_iva) : '',
    c.importe_sin_iva !== null && c.importe_sin_iva !== undefined ? Number(c.importe_sin_iva) : '',
    c.empresa ?? '',
    c.propuestas_entregadas ?? '',
    c.telefono ?? '',
    c.fecha_oficio ?? '',
    c.revision ?? '',
    c.observaciones_analisis ?? '',
    c.fecha_revision ?? '',
    c.procede ?? '',
    c.reviso ?? '',
    c.procede2 ?? (c.procede ? `${c.procede} PROCEDE` : ''),
    c.observa_interna ?? ''
  ];
}

export async function generarExcelConcentradorBlob({ expedientes, catalogoNormales = [], xlsxOverride = null }) {
  const XLSX = await cargarSheetJs(xlsxOverride);
  const wb = XLSX.utils.book_new();

  // Pestaña 1: compilado (columnas A:T exactas)
  const aoaCompilado = [
    ENCABEZADOS_A_T,
    ...expedientes.map(mapearExpedienteAFilaAT)
  ];
  const wsCompilado = XLSX.utils.aoa_to_sheet(aoaCompilado);
  wsCompilado['!cols'] = [
    { wch: 8 },  // A N.P.
    { wch: 28 }, // B NORMAL
    { wch: 13 }, // C CCT
    { wch: 24 }, // D OBRA
    { wch: 40 }, // E DESCRIPCION
    { wch: 22 }, // F OFICIO
    { wch: 14 }, // G CUENTA
    { wch: 16 }, // H IMPORTE CON IVA
    { wch: 16 }, // I IMPORTE SIN IVA
    { wch: 30 }, // J EMPRESA
    { wch: 12 }, // K PROPUESTAS
    { wch: 14 }, // L TELEFONO
    { wch: 14 }, // M FECHA OFICIO
    { wch: 10 }, // N REVISION
    { wch: 60 }, // O OBSERVACIONES
    { wch: 14 }, // P FECHA REVISION
    { wch: 10 }, // Q PROCEDE
    { wch: 32 }, // R REVISO
    { wch: 14 }, // S PROCEDE2
    { wch: 36 }  // T OBSERVA
  ];
  XLSX.utils.book_append_sheet(wb, wsCompilado, 'compilado');

  // Pestaña 2: catalogo_normales
  if (catalogoNormales.length > 0) {
    const aoaCat = [
      ['ID', 'NOMBRE CORTO', 'NOMBRE OFICIAL', 'CCT'],
      ...catalogoNormales.map((n) => [n.id, n.nombre_corto, n.nombre_oficial || n.nombre_corto, n.cct || ''])
    ];
    const wsCat = XLSX.utils.aoa_to_sheet(aoaCat);
    wsCat['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 46 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, wsCat, 'catalogo_normales');
  }

  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  return { blob, totalFilas: expedientes.length };
}
