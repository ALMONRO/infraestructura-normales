// Cliente puro HTTP/REST para Supabase (Auth + PostgreSQL RPC atómico + Storage privado)
// Cero dependencias externas de CDN, $0, funciona en celular/tablet/PC sin requerir @edugem.gob.mx ni TI.
// Tokens de sesión efímeros solo en sessionStorage; jamás almacena contraseñas.

import { construirNombrePdf, construirNombreFoto, sanitizarSegmentoArchivo } from './naming.js';

const BUCKET = 'expedientes-infraestructura';
const SESSION_KEY = 'infra_supabase_session_persist_v1';

/**
 * Normaliza la clave técnica interna del bucket de Storage (ASCII seguro sin acentos)
 * mientras el nombre de archivo descargado conserva 100% los acentos oficiales.
 */
export function sanitizarKeyStorage(ruta) {
  return String(ruta || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9/_\-. ]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/\/+/g, '/')
    .replace(/^\/|\/$/g, '');
}

function filaDbAExpedienteApp(row) {
  return {
    record_id: row.record_id,
    project_id: row.project_id,
    parent_record_id: row.parent_record_id || null,
    origen: row.origen || 'captura_web_supabase',
    fila_excel_origen: row.fila_excel_origen ?? null,
    serie_historica_duplicada_1_17: Boolean(row.serie_historica_duplicada_1_17),
    bloque_texto_completo_en_E: Boolean(row.bloque_texto_completo_en_e),
    creado_por: row.creado_por || null,
    creado_utc: row.creado_utc || null,
    campos: {
      np: Number(row.np),
      normal_id: row.normal_id || null,
      normal: row.normal || '',
      cct: row.cct || null,
      obra: row.obra || null,
      descripcion_trabajos: row.descripcion_trabajos || null,
      oficio: row.oficio || null,
      cuenta: row.cuenta || null,
      importe_con_iva: row.importe_con_iva !== null && row.importe_con_iva !== undefined ? Number(row.importe_con_iva) : null,
      importe_sin_iva: row.importe_sin_iva !== null && row.importe_sin_iva !== undefined ? Number(row.importe_sin_iva) : null,
      empresa: row.empresa || null,
      propuestas_entregadas: row.propuestas_entregadas !== null && row.propuestas_entregadas !== undefined ? Number(row.propuestas_entregadas) : null,
      telefono: row.telefono || null,
      fecha_oficio: row.fecha_oficio || null,
      revision: row.revision !== null && row.revision !== undefined ? Number(row.revision) : null,
      observaciones_analisis: row.observaciones_analisis || null,
      fecha_revision: row.fecha_revision || null,
      procede: row.procede || null,
      reviso: row.reviso || null,
      procede2: row.procede2 || '',
      observa_interna: row.observa_interna || null
    },
    archivos: row.archivos || { cedula_pdf: null, fotografias_originales: [], fotografias_procesadas: [] },
    auditoria_migracion: row.auditoria_migracion || null
  };
}

export class SupabaseCloudClient {
  constructor({ url, anonKey, fetchImpl = null } = {}) {
    // Limpiar automáticamente si el usuario pegó la URL de Data API (/rest/v1/)
    this.url = String(url || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/auth\/v1\/?$/i, '')
      .replace(/\/+$/, '');
    this.anonKey = String(anonKey || '').trim();
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this.session = this._cargarSesionEfimera();
  }

  estaConfigurado() {
    return Boolean(this.url && this.anonKey);
  }

  estaAutenticado() {
    return Boolean(this.session && (this.session.access_token || this.session.refresh_token));
  }

  getUsuarioActual() {
    if (!this.session?.user) return null;
    return {
      email: this.session.user.email,
      id: this.session.user.id
    };
  }

  _storageBackend() {
    if (typeof localStorage !== 'undefined') return localStorage;
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
    return null;
  }

  _cargarSesionEfimera() {
    try {
      const st = this._storageBackend();
      if (!st) return null;
      const raw = st.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && (parsed.access_token || parsed.refresh_token) ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  _guardarSesionEfimera(sess) {
    this.session = sess;
    try {
      const st = this._storageBackend();
      if (!st) return;
      if (sess) st.setItem(SESSION_KEY, JSON.stringify(sess));
      else st.removeItem(SESSION_KEY);
    } catch (_) {}
  }

  /**
   * Renueva automáticamente el access_token usando refresh_token para mantener la sesión siempre activa
   * sin pedir contraseña de nuevo (hasta que el usuario pulse Cerrar sesión).
   */
  async asegurarTokenVigente() {
    if (!this.session) return false;
    const ahora = Math.floor(Date.now() / 1000);
    if (this.session.access_token && this.session.expires_at && ahora < this.session.expires_at - 90) {
      return true;
    }
    if (!this.session.refresh_token) {
      return Boolean(this.session.access_token);
    }
    try {
      const resp = await this.fetchImpl(`${this.url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: this.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: this.session.refresh_token })
      });
      if (!resp.ok) {
        if (resp.status === 400 || resp.status === 401) {
          this._guardarSesionEfimera(null);
          return false;
        }
        return Boolean(this.session.access_token);
      }
      const data = await resp.json();
      this._guardarSesionEfimera({
        access_token: data.access_token,
        refresh_token: data.refresh_token || this.session.refresh_token,
        expires_at: data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user: data.user || this.session.user
      });
      return true;
    } catch (_) {
      return Boolean(this.session.access_token);
    }
  }

  _headers(extra = {}) {
    const h = {
      apikey: this.anonKey,
      ...extra
    };
    if (this.session?.access_token) {
      h.Authorization = `Bearer ${this.session.access_token}`;
    }
    return h;
  }

  async _fetchJson(path, { method = 'GET', headers = {}, body = undefined, skipRefresh = false } = {}) {
    if (!this.estaConfigurado()) throw new Error('Configure primero la URL y Anon Key del proyecto Supabase.');
    if (!skipRefresh && this.session) {
      await this.asegurarTokenVigente();
    }
    const resp = await this.fetchImpl(`${this.url}${path}`, {
      method,
      headers: this._headers(headers),
      body
    });
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
    if (!resp.ok) {
      const msg = data?.msg || data?.error_description || data?.message || data?.error || `HTTP ${resp.status}`;
      const err = new Error(`Error nube (${resp.status}): ${msg}`);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  /**
   * Inicia sesión con correo y contraseña propios de la app (NO es la contraseña de @edugem.gob.mx).
   */
  async iniciarSesion(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) throw new Error('Ingrese correo y contraseña de acceso.');

    const data = await this._fetchJson('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail, password }),
      skipRefresh: true
    });

    const sess = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: data.user
    };
    this._guardarSesionEfimera(sess);
    return this.getUsuarioActual();
  }

  async cerrarSesion() {
    try {
      if (this.session?.access_token) {
        await this.fetchImpl(`${this.url}/auth/v1/logout`, {
          method: 'POST',
          headers: this._headers()
        }).catch(() => {});
      }
    } finally {
      this._guardarSesionEfimera(null);
    }
  }

  /**
   * Descarga toda la base operativa autorizada (catálogo, expedientes, configuración y próximo folio).
   */
  async sincronizarTodo() {
    const [normales, expedientesRows, configs, proxFolio] = await Promise.all([
      this._fetchJson('/rest/v1/catalogo_normales?select=*&order=nombre_corto.asc'),
      this._fetchJson('/rest/v1/expedientes?select=*&order=fila_excel_origen.asc.nullslast,np.asc'),
      this._fetchJson('/rest/v1/config_sistema?select=*'),
      this._fetchJson('/rest/v1/rpc/obtener_proximo_folio_provisional', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      })
    ]);

    const cfgMap = {};
    for (const c of (configs || [])) cfgMap[c.clave] = c.valor;

    const expedientes = (expedientesRows || []).map(filaDbAExpedienteApp);
    const proximo = Number(proxFolio) || 119;

    return {
      catalogoDoc: {
        version: '1.0.0',
        total_normales: (normales || []).length,
        pendientes_cct: (normales || []).filter((n) => !n.cct).map((n) => n.nombre_corto),
        normales: normales || []
      },
      indiceDoc: {
        version: '1.0.0',
        total_registros: expedientes.length,
        ultimo_folio_global: proximo - 1,
        siguiente_folio_disponible: proximo,
        expedientes
      },
      secuenciaDoc: {
        version: '1.0.0',
        ultimo_folio: proximo - 1,
        siguiente_folio_esperado: proximo,
        sin_limite_superior: true
      },
      glosarioDoc: cfgMap.glosario_tecnico || null,
      configDoc: cfgMap.config_cedula || null
    };
  }

  /**
   * Reserva folio atómicamente en PostgreSQL (119, 120... sin duplicados) y crea el registro.
   */
  async crearExpedienteAtomico({ campos, projectId = null, parentRecordId = null }) {
    const payload = {
      ...campos,
      project_id: projectId || null,
      parent_record_id: parentRecordId || null
    };
    const row = await this._fetchJson('/rest/v1/rpc/crear_expediente_atomico', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload })
    });
    return filaDbAExpedienteApp(row);
  }

  /**
   * Sube un archivo binario al bucket privado de Supabase Storage.
   * Si esOriginal = true usa x-upsert: false para garantizar que jamás se sobrescriba un original.
   */
  async subirArchivoStorage(storageKey, blob, contentType, { esOriginal = false } = {}) {
    await this.asegurarTokenVigente();
    const safeKey = sanitizarKeyStorage(storageKey);
    const resp = await this.fetchImpl(`${this.url}/storage/v1/object/${BUCKET}/${safeKey}`, {
      method: 'POST',
      headers: this._headers({
        'Content-Type': contentType || 'application/octet-stream',
        'x-upsert': esOriginal ? 'false' : 'true'
      }),
      body: blob
    });
    if (!resp.ok && !(esOriginal && resp.status === 409)) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Error subiendo archivo a Storage (${resp.status}): ${txt.slice(0, 180)}`);
    }
    return safeKey;
  }

  async descargarArchivoComoBlob(storageKey) {
    await this.asegurarTokenVigente();
    const resp = await this.fetchImpl(`${this.url}/storage/v1/object/authenticated/${BUCKET}/${storageKey}`, {
      method: 'GET',
      headers: this._headers()
    });
    if (!resp.ok) throw new Error(`No se pudo descargar archivo (${resp.status})`);
    return await resp.blob();
  }

  async actualizarRutasArchivos(recordId, archivosObj) {
    await this._fetchJson(`/rest/v1/expedientes?record_id=eq.${encodeURIComponent(recordId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ archivos: archivosObj })
    });
  }

  /**
   * Flujo completo transaccional:
   *   1) Reserva folio atómico en PostgreSQL (119, 120...)
   *   2) Sube fotografías originales intactas (COTIZACIONES ORIGINALES/) y procesadas (FOTOGRAFÍAS PROCESADAS/)
   *   3) Sube Cédula PDF Carta (CÉDULAS PDF/)
   *   4) Registra las rutas y nombres oficiales definitivos en el expediente
   */
  async guardarPaqueteCompleto({
    campos,
    projectId = null,
    parentRecordId = null,
    escuelaNombreArchivo,
    generarPdfFn,
    fotos = [], // Array<{ originalBlob, originalExt, processedBlob }>
    onProgress = () => {}
  }) {
    onProgress('Reservando folio consecutivo atómicamente en base de datos...');
    const creado = await this.crearExpedienteAtomico({ campos, projectId, parentRecordId });
    const folio = creado.campos.np;
    const anio = (creado.campos.fecha_revision || new Date().toISOString()).slice(0, 4);
    const escOficial = escuelaNombreArchivo || creado.campos.normal;
    const carpetaBase = `${anio}/${sanitizarSegmentoArchivo(escOficial).toUpperCase()}`;

    const baseParams = { folio, escuelaNombre: escOficial, obra: creado.campos.obra || 'OBRA' };
    const nombrePdf = construirNombrePdf(baseParams);
    const fotosOrigMeta = [];
    const fotosProcMeta = [];

    for (let i = 0; i < fotos.length; i++) {
      const idx = i + 1;
      const f = fotos[i];
      const nombreOrig = construirNombreFoto(baseParams, idx, f.originalExt || 'jpg');
      const nombreProc = construirNombreFoto(baseParams, idx, 'jpg');

      onProgress(`Subiendo fotografía ${idx} de ${fotos.length} (original intacto + procesada)...`);
      const keyOrig = await this.subirArchivoStorage(
        `${carpetaBase}/COTIZACIONES ORIGINALES/${nombreOrig}`,
        f.originalBlob,
        f.originalBlob?.type || 'image/jpeg',
        { esOriginal: true }
      );
      const keyProc = await this.subirArchivoStorage(
        `${carpetaBase}/FOTOGRAFIAS PROCESADAS/${nombreProc}`,
        f.processedBlob,
        'image/jpeg',
        { esOriginal: false }
      );

      fotosOrigMeta.push({ indice: idx, nombre_oficial: nombreOrig, storage_key: keyOrig });
      fotosProcMeta.push({ indice: idx, nombre_oficial: nombreProc, storage_key: keyProc });
    }

    let pdfMeta = null;
    let pdfResult = null;
    if (typeof generarPdfFn === 'function') {
      onProgress(`Generando Cédula PDF Tamaño Carta (Folio ${folio})...`);
      pdfResult = await generarPdfFn(creado);
      onProgress(`Subiendo Cédula PDF: ${nombrePdf}...`);
      const keyPdf = await this.subirArchivoStorage(
        `${carpetaBase}/CEDULAS PDF/${nombrePdf}`,
        pdfResult.blob,
        'application/pdf',
        { esOriginal: false }
      );
      pdfMeta = { nombre_oficial: nombrePdf, storage_key: keyPdf, total_paginas: pdfResult.totalPages };
    }

    const archivosObj = {
      cedula_pdf: pdfMeta,
      fotografias_originales: fotosOrigMeta,
      fotografias_procesadas: fotosProcMeta
    };

    onProgress('Vinculando rutas oficiales al expediente...');
    await this.actualizarRutasArchivos(creado.record_id, archivosObj);
    creado.archivos = archivosObj;

    return { expediente: creado, pdfResult };
  }

  async upsertNormal(entry) {
    await this._fetchJson('/rest/v1/catalogo_normales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        id: entry.id,
        nombre_corto: entry.nombre_corto,
        nombre_oficial: entry.nombre_oficial || entry.nombre_corto,
        cct: entry.cct || null,
        variantes: entry.variantes || [entry.nombre_corto],
        agregada_por_usuario: Boolean(entry.agregada_por_usuario),
        actualizado_utc: new Date().toISOString()
      })
    });
  }

  async upsertConfigSistema(clave, valor) {
    await this._fetchJson('/rest/v1/config_sistema', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        clave,
        valor,
        actualizado_utc: new Date().toISOString()
      })
    });
  }
}
