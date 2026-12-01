// Capa de almacenamiento híbrida:
//   - Modo OneDrive Conectado (Producción / GitHub Pages): fuente de verdad en OneDrive con ETag/If-Match
//   - Modo Local (localhost): semilla opcional de prueba sin tocar el Excel original
// Conserva 100% intactos los 118 registros históricos (incluidos los folios duplicados 1..17 de filas 88..104)
// y asigna consecutivos globales ilimitados a partir del 119.

const STORAGE_KEYS = {
  EXPEDIENTES: 'infra_expedientes_v2',
  CATALOGO: 'infra_catalogo_normales_v2',
  SECUENCIA: 'infra_secuencia_folios_v2',
  GLOSARIO: 'infra_glosario_v2',
  CONFIG: 'infra_config_cedula_v2',
  CLOUD_CFG: 'infra_supabase_public_cfg_v1' // Solo URL pública y Anon Key, JAMÁS contraseñas
};

import { CLOUD_DEFAULT_CONFIG } from './cloud_config.js';
import { CATALOGO_NORMALES_BASE } from './catalogo_base.js';

const EMPTY_SEED = {
  catalogo_normales: CATALOGO_NORMALES_BASE,
  indice_expedientes: { version: '1.0.0', total_registros: 0, ultimo_folio_global: 118, siguiente_folio_disponible: 119, expedientes: [] },
  secuencia_folios: { version: '1.0.0', ultimo_folio: 118, siguiente_folio_esperado: 119, sin_limite_superior: true, ultimas_reservas: [] },
  glosario_tecnico: {
    version: '1.0.0',
    siglas_institucionales_protegidas: ['IMIFE', 'PAD', 'PPR', 'CSF', 'EDINEN', 'U300', 'INAH', 'CFE', 'IMSS', 'RFC'],
    terminos_tecnicos_obra_protegidos: ['DRO', 'PU', 'FSR', 'M.O.', 'PTR', 'PVC', 'SPC', "f'c", 'acostillamiento', 'chuleado']
  },
  config_cedula: {
    version: '1.0.0',
    etiquetas_cedula: {
      titulo: 'CÉDULA DE REVISIÓN DE PROYECTO DE INFRAESTRUCTURA',
      col_normal: 'Esc. Normal',
      col_oficio: 'No. oficio',
      col_fecha: 'Fecha',
      col_cuenta: 'Cuenta',
      col_monto: 'Monto',
      col_folio: 'No. Folio',
      barra_descripcion: 'Descripción y observación del análisis de los trabajos a realizar:',
      etiqueta_revision: 'REVISIÓN',
      etiqueta_fecha_revision: 'Fecha',
      procede_si: 'SI PROCEDE',
      procede_no: 'NO PROCEDE',
      revisor_predeterminado: 'Arq. Alfredo Alfonso Monroy Ambríz'
    },
    nomenclatura_archivos: {
      modo_nombre_escuela: 'oficial'
    }
  }
};

// Carga semilla local de forma tolerante: si seed_data.js fue omitido al publicar en GitHub Pages (privacidad),
// la app arranca vacía hasta que el usuario inicie sesión con su cuenta institucional @edugem.gob.mx.
let SEED_DATA = EMPTY_SEED;
try {
  const mod = await import('./seed_data.js');
  if (mod && mod.SEED_DATA) SEED_DATA = mod.SEED_DATA;
} catch (_) {
  SEED_DATA = EMPTY_SEED;
}

export const TIENE_SEMILLA_LOCAL = SEED_DATA !== EMPTY_SEED;

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadOrSeed(key, seedValue) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn('Error leyendo localStorage, usando semilla:', key, e);
  }
  const initial = clone(seedValue);
  try {
    localStorage.setItem(key, JSON.stringify(initial));
  } catch (e) {
    console.warn('No se pudo persistir semilla en localStorage:', e);
  }
  return initial;
}

export class InfraestructuraStore {
  constructor() {
    this.catalogoDoc = loadOrSeed(STORAGE_KEYS.CATALOGO, SEED_DATA.catalogo_normales);
    // Auto-reparar si una carga previa sin sesión guardó el catálogo vacío [] en localStorage
    if (!this.catalogoDoc || !Array.isArray(this.catalogoDoc.normales) || this.catalogoDoc.normales.length === 0) {
      this.catalogoDoc = clone(CATALOGO_NORMALES_BASE);
      this._persist(STORAGE_KEYS.CATALOGO, this.catalogoDoc);
    }
    this.indiceDoc = loadOrSeed(STORAGE_KEYS.EXPEDIENTES, SEED_DATA.indice_expedientes);
    this.secuenciaDoc = loadOrSeed(STORAGE_KEYS.SECUENCIA, SEED_DATA.secuencia_folios);
    this.glosarioDoc = loadOrSeed(STORAGE_KEYS.GLOSARIO, SEED_DATA.glosario_tecnico);
    this.configDoc = loadOrSeed(STORAGE_KEYS.CONFIG, SEED_DATA.config_cedula);
    this.oneDriveCfg = loadOrSeed(STORAGE_KEYS.CLOUD_CFG, {
      supabaseUrl: CLOUD_DEFAULT_CONFIG.supabaseUrl || '',
      supabaseAnonKey: CLOUD_DEFAULT_CONFIG.supabaseAnonKey || ''
    });

    // Si cambió el proyecto oficial en cloud_config.js (ej. migración de cuenta Google -> @edugem),
    // actualizar automáticamente la URL/Key y descartar cualquier sesión del proyecto anterior.
    const defUrl = String(CLOUD_DEFAULT_CONFIG.supabaseUrl || '').trim().replace(/\/+$/, '');
    const savedUrl = String(this.oneDriveCfg?.supabaseUrl || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
    if (defUrl && savedUrl !== defUrl) {
      this.oneDriveCfg = {
        supabaseUrl: defUrl,
        supabaseAnonKey: CLOUD_DEFAULT_CONFIG.supabaseAnonKey || ''
      };
      this._persist(STORAGE_KEYS.CLOUD_CFG, this.oneDriveCfg);
      try {
        localStorage.removeItem('infra_supabase_session_persist_v1');
      } catch (_) {}
    }
  }

  getCloudConfig() {
    const rawUrl = this.oneDriveCfg?.supabaseUrl || CLOUD_DEFAULT_CONFIG.supabaseUrl || '';
    const cleanUrl = String(rawUrl).trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
    return {
      supabaseUrl: cleanUrl,
      supabaseAnonKey: this.oneDriveCfg?.supabaseAnonKey || CLOUD_DEFAULT_CONFIG.supabaseAnonKey || ''
    };
  }

  guardarCloudConfig({ supabaseUrl, supabaseAnonKey }) {
    this.oneDriveCfg = {
      supabaseUrl: String(supabaseUrl || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, ''),
      supabaseAnonKey: String(supabaseAnonKey || '').trim()
    };
    this._persist(STORAGE_KEYS.CLOUD_CFG, this.oneDriveCfg);
    return this.oneDriveCfg;
  }

  aplicarDatosDesdeNube({ catalogoDoc, indiceDoc, secuenciaDoc, glosarioDoc, configDoc }) {
    if (catalogoDoc) {
      this.catalogoDoc = catalogoDoc;
      this._persist(STORAGE_KEYS.CATALOGO, catalogoDoc);
    }
    if (indiceDoc) {
      this.indiceDoc = indiceDoc;
      this._persist(STORAGE_KEYS.EXPEDIENTES, indiceDoc);
    }
    if (secuenciaDoc) {
      this.secuenciaDoc = secuenciaDoc;
      this._persist(STORAGE_KEYS.SECUENCIA, secuenciaDoc);
    }
    if (glosarioDoc) {
      this.glosarioDoc = glosarioDoc;
      this._persist(STORAGE_KEYS.GLOSARIO, glosarioDoc);
    }
    if (configDoc) {
      this.configDoc = configDoc;
      this._persist(STORAGE_KEYS.CONFIG, configDoc);
    }
  }

  construirRegistroConFolioAsignado({ folio, recordId, campos, projectId = null, parentRecordId = null, archivos = null, usuario = 'alfredo.monroy926@edugem.gob.mx' }) {
    const now = new Date().toISOString();
    const finalProjectId = projectId || `PRJ-${String(folio).padStart(4, '0')}`;
    const procedeClean = String(campos.procede || '').trim().toUpperCase();
    if (procedeClean !== 'SI' && procedeClean !== 'NO') {
      throw new Error('El campo PROCEDE solo permite SI o NO.');
    }

    const impConIva = campos.importe_con_iva !== '' && campos.importe_con_iva !== null ? Number(campos.importe_con_iva) : null;
    const impSinIva = campos.importe_sin_iva !== '' && campos.importe_sin_iva !== null
      ? Number(campos.importe_sin_iva)
      : (impConIva !== null ? Math.round((impConIva / 1.16) * 100) / 100 : null);

    return {
      record_id: recordId,
      project_id: finalProjectId,
      parent_record_id: parentRecordId || null,
      origen: 'captura_web_onedrive',
      creado_utc: now,
      creado_por: usuario,
      serie_historica_duplicada_1_17: false,
      bloque_texto_completo_en_E: false,
      campos: {
        np: folio,
        normal_id: campos.normal_id || null,
        normal: String(campos.normal || '').trim(),
        cct: campos.cct ? String(campos.cct).trim().toUpperCase() : null,
        obra: String(campos.obra || '').trim(),
        descripcion_trabajos: String(campos.descripcion_trabajos || '').trim(),
        oficio: String(campos.oficio || '').trim(),
        cuenta: String(campos.cuenta || '').trim(),
        importe_con_iva: impConIva,
        importe_sin_iva: impSinIva,
        empresa: String(campos.empresa || '').trim() || null,
        propuestas_entregadas: campos.propuestas_entregadas ? Number(campos.propuestas_entregadas) : 1,
        telefono: campos.telefono ? String(campos.telefono).trim() : null,
        fecha_oficio: campos.fecha_oficio || null,
        revision: Number(campos.revision) || 1,
        observaciones_analisis: String(campos.observaciones_analisis || '').trim(),
        fecha_revision: campos.fecha_revision,
        procede: procedeClean,
        reviso: String(campos.reviso || this.configDoc.etiquetas_cedula.revisor_predeterminado).trim(),
        procede2: `${procedeClean} PROCEDE`,
        observa_interna: String(campos.observa_interna || '').trim() || null
      },
      archivos: archivos || {
        cedula_pdf: null,
        fotografias_originales: [],
        fotografias_procesadas: []
      }
    };
  }

  _persist(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  getExpedientes() {
    return this.indiceDoc.expedientes || [];
  }

  getExpedienteById(recordId) {
    return this.getExpedientes().find((e) => e.record_id === recordId) || null;
  }

  getRevisionesDeProyecto(projectId) {
    if (!projectId) return [];
    return this.getExpedientes()
      .filter((e) => e.project_id === projectId)
      .sort((a, b) => (a.campos.revision || 0) - (b.campos.revision || 0) || (a.campos.np || 0) - (b.campos.np || 0));
  }

  getCatalogoNormales() {
    return this.catalogoDoc.normales || [];
  }

  getNormalById(normalId) {
    return this.getCatalogoNormales().find((n) => n.id === normalId) || null;
  }

  getGlosario() {
    return this.glosarioDoc;
  }

  getConfig() {
    return this.configDoc;
  }

  getProximoFolioProvisional() {
    return (this.secuenciaDoc.ultimo_folio || 118) + 1;
  }

  // Reserva atómica local (en Fase 5 se sustituye por PUT OneDrive con HTTP If-Match / ETag)
  reservarSiguienteFolio(usuario = 'alfredo.monroy926@edugem.gob.mx') {
    const siguiente = (this.secuenciaDoc.ultimo_folio || 118) + 1;
    const now = new Date().toISOString();
    const uuid = (crypto && crypto.randomUUID) ? crypto.randomUUID() : `REC-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const recordId = `EXP-${siguiente}-${uuid.slice(0, 8).toUpperCase()}`;

    this.secuenciaDoc.ultimo_folio = siguiente;
    this.secuenciaDoc.siguiente_folio_esperado = siguiente + 1;
    this.secuenciaDoc.actualizado_utc = now;
    this.secuenciaDoc.ultimas_reservas = [
      { folio: siguiente, record_id: recordId, usuario, fecha_utc: now, estado: 'confirmado' },
      ...(this.secuenciaDoc.ultimas_reservas || []).slice(0, 49)
    ];
    this._persist(STORAGE_KEYS.SECUENCIA, this.secuenciaDoc);
    return { folio: siguiente, recordId };
  }

  // Buscar posibles expedientes previos (criterio inicial Normal + CCT + Obra, más alerta de Oficio)
  buscarPosiblesAntecedentes({ normalId, cct, obra, oficio }) {
    const obraNorm = String(obra || '').trim().toUpperCase();
    const oficioNorm = String(oficio || '').trim().toUpperCase();
    const cctNorm = String(cct || '').trim().toUpperCase();
    if (!normalId && !cctNorm && !oficioNorm) return [];

    return this.getExpedientes().filter((e) => {
      const c = e.campos;
      const mismaNormal = normalId ? c.normal_id === normalId : (cctNorm && String(c.cct || '').toUpperCase() === cctNorm);
      if (!mismaNormal) return false;

      const eObra = String(c.obra || '').trim().toUpperCase();
      const eOficio = String(c.oficio || '').trim().toUpperCase();
      const coincideObra = obraNorm.length >= 3 && eObra && (eObra === obraNorm || eObra.includes(obraNorm) || obraNorm.includes(eObra));
      const coincideOficio = oficioNorm.length >= 3 && oficioNorm !== 'SIN OFICIO' && eOficio === oficioNorm;
      return coincideObra || coincideOficio;
    }).slice(-6).reverse();
  }

  crearExpediente({ campos, projectId = null, parentRecordId = null, archivos = null, usuario = 'alfredo.monroy926@edugem.gob.mx' }) {
    const { folio, recordId } = this.reservarSiguienteFolio(usuario);
    const now = new Date().toISOString();
    const finalProjectId = projectId || `PRJ-${String(folio).padStart(4, '0')}`;

    const procedeClean = String(campos.procede || '').trim().toUpperCase();
    if (procedeClean !== 'SI' && procedeClean !== 'NO') {
      throw new Error('El campo PROCEDE solo permite SI o NO.');
    }

    const impConIva = campos.importe_con_iva !== '' && campos.importe_con_iva !== null ? Number(campos.importe_con_iva) : null;
    const impSinIva = campos.importe_sin_iva !== '' && campos.importe_sin_iva !== null
      ? Number(campos.importe_sin_iva)
      : (impConIva !== null ? Math.round((impConIva / 1.16) * 100) / 100 : null);

    const nuevo = {
      record_id: recordId,
      project_id: finalProjectId,
      parent_record_id: parentRecordId || null,
      origen: 'captura_web_fase2',
      creado_utc: now,
      creado_por: usuario,
      serie_historica_duplicada_1_17: false,
      bloque_texto_completo_en_E: false,
      campos: {
        np: folio,
        normal_id: campos.normal_id || null,
        normal: String(campos.normal || '').trim(),
        cct: campos.cct ? String(campos.cct).trim().toUpperCase() : null,
        obra: String(campos.obra || '').trim(),
        descripcion_trabajos: String(campos.descripcion_trabajos || '').trim(),
        oficio: String(campos.oficio || '').trim(),
        cuenta: String(campos.cuenta || '').trim(),
        importe_con_iva: impConIva,
        importe_sin_iva: impSinIva,
        empresa: String(campos.empresa || '').trim() || null,
        propuestas_entregadas: campos.propuestas_entregadas ? Number(campos.propuestas_entregadas) : 1,
        telefono: campos.telefono ? String(campos.telefono).trim() : null,
        fecha_oficio: campos.fecha_oficio || null,
        revision: Number(campos.revision) || 1,
        observaciones_analisis: String(campos.observaciones_analisis || '').trim(),
        fecha_revision: campos.fecha_revision, // Dato histórico inmutable
        procede: procedeClean,
        reviso: String(campos.reviso || this.configDoc.etiquetas_cedula.revisor_predeterminado).trim(),
        procede2: `${procedeClean} PROCEDE`,
        observa_interna: String(campos.observa_interna || '').trim() || null
      },
      archivos: archivos || {
        cedula_pdf: null,
        fotografias_originales: [],
        fotografias_procesadas: []
      }
    };

    this.indiceDoc.expedientes.push(nuevo);
    this.indiceDoc.total_registros = this.indiceDoc.expedientes.length;
    this.indiceDoc.ultimo_folio_global = folio;
    this.indiceDoc.siguiente_folio_disponible = folio + 1;
    this._persist(STORAGE_KEYS.EXPEDIENTES, this.indiceDoc);
    return nuevo;
  }

  agregarOActualizarNormal({ id, nombre_corto, nombre_oficial, cct }) {
    const corto = String(nombre_corto || '').trim().toUpperCase();
    const oficial = String(nombre_oficial || corto).trim().toUpperCase();
    const cctClean = cct ? String(cct).trim().toUpperCase() : null;
    if (!corto) throw new Error('El nombre de la Escuela Normal es obligatorio.');

    const normales = this.catalogoDoc.normales;
    const existente = id ? normales.find((n) => n.id === id) : normales.find((n) => n.nombre_corto.toUpperCase() === corto);
    if (existente) {
      existente.nombre_corto = corto;
      existente.nombre_oficial = oficial;
      existente.cct = cctClean;
      delete existente.cct_pendiente;
    } else {
      const nuevoId = `EN-${corto.replace(/[^A-Z0-9]/g, '').slice(0, 6)}-${Date.now().toString().slice(-3)}`;
      normales.push({
        id: nuevoId,
        nombre_corto: corto,
        nombre_oficial: oficial,
        cct: cctClean,
        variantes: [corto],
        agregada_por_usuario: true
      });
      normales.sort((a, b) => a.nombre_corto.localeCompare(b.nombre_corto, 'es'));
    }
    this.catalogoDoc.total_normales = normales.length;
    this.catalogoDoc.pendientes_cct = normales.filter((n) => !n.cct).map((n) => n.nombre_corto);
    this._persist(STORAGE_KEYS.CATALOGO, this.catalogoDoc);
    return this.catalogoDoc;
  }

  agregarTerminoGlosario(termino, categoria = 'siglas_institucionales_protegidas') {
    const clean = String(termino || '').trim();
    if (!clean) return;
    const lista = this.glosarioDoc[categoria] || [];
    if (!lista.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      lista.push(clean);
      this.glosarioDoc[categoria] = lista;
      this._persist(STORAGE_KEYS.GLOSARIO, this.glosarioDoc);
    }
  }

  actualizarConfig(parcial) {
    this.configDoc = {
      ...this.configDoc,
      ...parcial,
      etiquetas_cedula: {
        ...this.configDoc.etiquetas_cedula,
        ...(parcial.etiquetas_cedula || {})
      },
      nomenclatura_archivos: {
        ...this.configDoc.nomenclatura_archivos,
        ...(parcial.nomenclatura_archivos || {})
      }
    };
    this._persist(STORAGE_KEYS.CONFIG, this.configDoc);
    return this.configDoc;
  }

  restaurarSemillaLocal() {
    [STORAGE_KEYS.EXPEDIENTES, STORAGE_KEYS.CATALOGO, STORAGE_KEYS.SECUENCIA, STORAGE_KEYS.GLOSARIO, STORAGE_KEYS.CONFIG]
      .forEach((k) => localStorage.removeItem(k));
    this.catalogoDoc = loadOrSeed(STORAGE_KEYS.CATALOGO, SEED_DATA.catalogo_normales);
    this.indiceDoc = loadOrSeed(STORAGE_KEYS.EXPEDIENTES, SEED_DATA.indice_expedientes);
    this.secuenciaDoc = loadOrSeed(STORAGE_KEYS.SECUENCIA, SEED_DATA.secuencia_folios);
    this.glosarioDoc = loadOrSeed(STORAGE_KEYS.GLOSARIO, SEED_DATA.glosario_tecnico);
    this.configDoc = loadOrSeed(STORAGE_KEYS.CONFIG, SEED_DATA.config_cedula);
  }
}
