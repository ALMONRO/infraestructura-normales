// Controlador principal — Fases 2 y 3: PWA Responsiva, Formulario A:T, Módulo Histórico, OCR Local (3 campos) y Editor Fotográfico
import { InfraestructuraStore } from './storage.js';
import { construirRutasOneDrive, construirNombreFoto } from './naming.js';
import { analizarOrtografia } from './spelling.js';
import {
  renderCedulaHtml,
  formatearFechaCorta,
  formatearMoneda,
  escaparHtml
} from './cedula_preview.js';
import { extraerTresCamposDesdeTexto, ejecutarOcrEnImagen } from './ocr_engine.js';
import { procesarArchivoPdfCotizacion } from './pdf_loader.js';
import { PhotoEditorModal } from './editor_ui.js';
import { crearEstadoEdicionInicial } from './photo_editor.js';
import { generarCedulaPdf, descargarBlobComoArchivo } from './pdf_generator.js';
import { SupabaseCloudClient } from './supabase_client.js';
import { generarExcelConcentradorBlob } from './excel_exporter.js';

const store = new InfraestructuraStore();
let cloudClient = null;

// Estado de la captura actual
const state = {
  modoNuevaRevision: false,
  projectIdVinculado: null,
  parentRecordId: null,
  expedientePadre: null,
  // Cada foto conserva estrictamente separado el original en color y la versión procesada
  fotosTemporales: [], // { id, name, ext, originalDataUrl, processedDataUrl, procesada, editState, textoNativoPdf }
  ocrUltimoResultado: null,
  editorFotoIdx: -1,
  politicaAnexo: 'auto',
  fotosPorRegistroId: new Map(), // Fotos procesadas de registros creados en esta sesión
  accionPendienteTrasLogin: null, // 'pdf' | 'guardar' -> se ejecuta tras iniciar sesión sin borrar lo capturado
  consultaActual: null
};

let photoEditor = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function hoyIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function mostrarToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(mostrarToast._t);
  mostrarToast._t = setTimeout(() => el.classList.remove('show'), 3600);
}

// ======================================================
// NAVEGACIÓN ENTRE VISTAS
// ======================================================
function cambiarVista(nombreVista) {
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === nombreVista));
  $$('.view-panel').forEach((p) => p.classList.toggle('active', p.id === `view-${nombreVista}`));
  if (nombreVista === 'historico') renderHistorico();
  if (nombreVista === 'catalogo') renderCatalogo();
  if (nombreVista === 'config') renderConfig();
}

$$('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => cambiarVista(btn.dataset.view));
});

// ======================================================
// POBLAR CATÁLOGOS Y VALORES INICIALES
// ======================================================
function poblarSelectsNormales() {
  const normales = store.getCatalogoNormales();
  const selForm = $('#fNormalSelect');
  const valorPrevio = selForm.value;
  selForm.innerHTML = `<option value="">-- Seleccione Escuela Normal --</option>` +
    normales.map((n) => `<option value="${escaparHtml(n.id)}">${escaparHtml(n.nombre_corto)}${n.cct ? ` (${escaparHtml(n.cct)})` : ''}</option>`).join('');
  if (valorPrevio) selForm.value = valorPrevio;

  const selFiltro = $('#filtroNormal');
  const filtroPrev = selFiltro.value;
  selFiltro.innerHTML = `<option value="">Todas las Normales</option>` +
    normales.map((n) => `<option value="${escaparHtml(n.id)}">${escaparHtml(n.nombre_corto)}</option>`).join('');
  if (filtroPrev) selFiltro.value = filtroPrev;

  $('#badgeTotalNormales').textContent = String(normales.length);
}

function actualizarBadgesGlobales() {
  const prox = store.getProximoFolioProvisional();
  $('#pillProximoFolio').textContent = `Próximo N.P.: ${prox}`;
  $('#fNp').value = String(prox);
  $('#badgeTotalExp').textContent = String(store.getExpedientes().length);
}

function obtenerNombreEscuelaArchivo(normalId, nombreCortoFallback) {
  const cfg = store.getConfig();
  const modo = cfg.nomenclatura_archivos?.modo_nombre_escuela || 'oficial';
  const entry = normalId ? store.getNormalById(normalId) : null;
  if (!entry) return nombreCortoFallback || '';
  return modo === 'corto' ? entry.nombre_corto : (entry.nombre_oficial || entry.nombre_corto);
}

function leerCamposFormulario() {
  const normalId = $('#fNormalSelect').value;
  const entry = normalId ? store.getNormalById(normalId) : null;
  return {
    np: Number($('#fNp').value) || store.getProximoFolioProvisional(),
    normal_id: normalId || null,
    normal: entry ? entry.nombre_corto : '',
    normal_archivo: obtenerNombreEscuelaArchivo(normalId, entry ? entry.nombre_corto : ''),
    cct: $('#fCct').value.trim().toUpperCase(),
    obra: $('#fObra').value.trim(),
    descripcion_trabajos: $('#fDescripcion').value.trim(),
    oficio: $('#fOficio').value.trim(),
    cuenta: $('#fCuenta').value.trim(),
    importe_con_iva: $('#fImporteConIva').value === '' ? null : Number($('#fImporteConIva').value),
    importe_sin_iva: $('#fImporteSinIva').value === '' ? null : Number($('#fImporteSinIva').value),
    empresa: $('#fEmpresa').value.trim(),
    propuestas_entregadas: Number($('#fPropuestas').value) || 1,
    telefono: $('#fTelefono').value.trim(),
    fecha_oficio: $('#fFechaOficio').value || null,
    revision: Number($('#fRevision').value) || 1,
    observaciones_analisis: $('#fObservaciones').value.trim(),
    fecha_revision: $('#fFechaRevision').value || null,
    procede: $('#fProcede').value || 'SI',
    reviso: $('#fReviso').value.trim(),
    observa_interna: $('#fObservaInterna').value.trim()
  };
}

// ======================================================
// ACTUALIZACIÓN EN TIEMPO REAL: VISTA PREVIA, RUTAS, ORTOGRAFÍA, ANTECEDENTES
// ======================================================
function actualizarVistaPreviaYRutas() {
  const campos = leerCamposFormulario();
  const cfg = store.getConfig();

  // Alerta suave si fecha de revisión < fecha de oficio
  const alertaCron = $('#alertaFechaCronologia');
  if (campos.fecha_oficio && campos.fecha_revision && campos.fecha_revision < campos.fecha_oficio) {
    alertaCron.style.display = 'block';
  } else {
    alertaCron.style.display = 'none';
  }

  // Vista previa fiel de la Cédula Tamaño Carta (+ Anexo opcional si aplica)
  // Utiliza siempre la versión procesada si el usuario ya la editó; si no, muestra la foto cargada
  const fotosParaCedula = state.fotosTemporales.map((f) => ({
    dataUrl: f.processedDataUrl || f.originalDataUrl
  }));
  $('#cedulaPreviewContainer').innerHTML = renderCedulaHtml({
    campos,
    config: cfg,
    fotos: fotosParaCedula,
    politicaAnexo: state.politicaAnexo
  });

  // Aviso proactivo de legibilidad cuando se activará el Anexo Fotográfico Opcional (Hoja 2+)
  const avisoBox = $('#avisoLegibilidadPdf');
  if (avisoBox) {
    const numFotos = state.fotosTemporales.length;
    const textoLargo = ((campos.descripcion_trabajos || '').length + (campos.observaciones_analisis || '').length) > 460;
    const generaraAnexo = numFotos > 0 && (
      state.politicaAnexo === 'todas_anexo' ||
      (state.politicaAnexo === 'anexo_desde_2' && numFotos >= 2) ||
      numFotos >= 3 ||
      (numFotos === 2 && textoLargo)
    );
    if (generaraAnexo) {
      avisoBox.style.display = 'block';
      avisoBox.innerHTML = `📑 <strong>Anexo Fotográfico Opcional activo:</strong> Para no reducir excesivamente las ${numFotos} fotografías ni perjudicar su legibilidad, la cédula principal se conserva en 1 hoja Carta y las adicionales pasan a Hoja 2+ vinculadas al mismo Folio <strong>${escaparHtml(campos.np)}</strong>.`;
    } else {
      avisoBox.style.display = 'none';
    }
  }

  // Vista previa de rutas y nombres definitivos (sin sufijo _COTIZACION_01)
  const anio = campos.fecha_revision ? campos.fecha_revision.slice(0, 4) : String(new Date().getFullYear());
  const exts = state.fotosTemporales.map((f) => f.ext);
  const rutas = construirRutasOneDrive({
    anio,
    escuelaNombre: campos.normal_archivo || campos.normal || 'ESCUELA NORMAL',
    folio: campos.np,
    obra: campos.obra || 'OBRA',
    cantidadFotos: state.fotosTemporales.length > 0 ? state.fotosTemporales.length : 1,
    extensionesOriginales: exts
  });

  const etiquetaFotoEjemplo = state.fotosTemporales.length === 0 ? ' (ejemplo con 1 fotografía)' : ` (${state.fotosTemporales.length} cargada${state.fotosTemporales.length > 1 ? 's' : ''})`;
  $('#rutasPreview').innerHTML = `
    <div>📄 <strong>PDF:</strong> ${escaparHtml(rutas.pdf.ruta)}</div>
    ${rutas.fotosOriginales.map((f) => `<div>📷 <strong>Original${etiquetaFotoEjemplo}:</strong> ${escaparHtml(f.ruta)}</div>`).join('')}
    ${rutas.fotosProcesadas.map((f) => `<div>✨ <strong>Procesada${etiquetaFotoEjemplo}:</strong> ${escaparHtml(f.ruta)}</div>`).join('')}
  `;

  if (state.fotosTemporales.length > 0) {
    renderListaFotosPreview();
  }
}

function renderSpellingBox(containerId, inputSelector) {
  const input = $(inputSelector);
  const box = $(containerId);
  const res = analizarOrtografia(input.value, store.getGlosario());

  if (res.sugerencias.length === 0 && res.protegidasDetectadas.length === 0) {
    box.innerHTML = '';
    return;
  }

  let html = '<div class="spelling-box">';
  if (res.protegidasDetectadas.length > 0) {
    html += `<div style="margin-bottom:0.35rem; color:#0f766e;">🛡️ <strong>Siglas/términos protegidos detectados (no modificados):</strong> ${res.protegidasDetectadas.map(escaparHtml).join(', ')}</div>`;
  }
  if (res.sugerencias.length > 0) {
    html += `<div style="font-weight:700; margin-bottom:0.25rem;">Sugerencias ortográficas (confirmación manual):</div>`;
    res.sugerencias.forEach((s) => {
      html += `
        <div class="spelling-item">
          <span><code>${escaparHtml(s.original)}</code> → <strong>${escaparHtml(s.sugerencia)}</strong> <em style="color:#64748b;">(${escaparHtml(s.nota)})</em></span>
        </div>`;
    });
    const hayAutomaticas = res.sugerencias.some((s) => s.tipo === 'ortografia' || s.tipo === 'puntuacion');
    if (hayAutomaticas) {
      html += `<div style="margin-top:0.45rem;"><button type="button" class="btn btn-secondary btn-sm btn-aplicar-ortografia" data-target="${inputSelector}">Aplicar sugerencias ortográficas</button></div>`;
    }
  }
  html += '</div>';
  box.innerHTML = html;

  const btnAplicar = box.querySelector('.btn-aplicar-ortografia');
  if (btnAplicar) {
    btnAplicar.addEventListener('click', () => {
      input.value = res.textoSugerido;
      renderSpellingBox(containerId, inputSelector);
      actualizarVistaPreviaYRutas();
      mostrarToast('Sugerencias ortográficas aplicadas (siglas protegidas intactas).');
    });
  }
}

function verificarAntecedentesEnVivo() {
  const box = $('#alertaAntecedentes');
  if (state.modoNuevaRevision) {
    box.style.display = 'none';
    return;
  }
  const campos = leerCamposFormulario();
  const matches = store.buscarPosiblesAntecedentes({
    normalId: campos.normal_id,
    cct: campos.cct,
    obra: campos.obra,
    oficio: campos.oficio
  });

  if (matches.length === 0) {
    box.style.display = 'none';
    return;
  }

  box.style.display = 'block';
  box.innerHTML = `
    <strong>🔎 Posibles expedientes previos detectados para esta Escuela Normal:</strong>
    <div style="margin-top:0.4rem; display:flex; flex-direction:column; gap:0.35rem;">
      ${matches.map((m) => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; flex-wrap:wrap; background:#fff; padding:0.4rem 0.6rem; border-radius:6px; border:1px solid #fcd34d;">
          <span><strong>N.P. ${m.campos.np}</strong> (Rev. ${m.campos.revision || 1}) · ${escaparHtml(m.campos.obra || 'Sin título')} · Oficio: ${escaparHtml(m.campos.oficio || 'S/N')} · ${escaparHtml(m.campos.procede2 || '')}</span>
          <button type="button" class="btn btn-accent btn-sm btn-vincular-rev" data-id="${escaparHtml(m.record_id)}">Vincular como Nueva Revisión</button>
        </div>
      `).join('')}
    </div>
    <div class="field-help" style="margin-top:0.3rem;">El sistema nunca fusiona proyectos automáticamente; usted decide si este trámite es una nueva revisión o un proyecto independiente.</div>
  `;

  box.querySelectorAll('.btn-vincular-rev').forEach((btn) => {
    btn.addEventListener('click', () => {
      const exp = store.getExpedienteById(btn.dataset.id);
      if (exp) iniciarNuevaRevisionDesde(exp);
    });
  });
}

// ======================================================
// EVENTOS DEL FORMULARIO
// ======================================================
$('#fNormalSelect').addEventListener('change', () => {
  const entry = store.getNormalById($('#fNormalSelect').value);
  if (entry && entry.cct) {
    $('#fCct').value = entry.cct;
  }
  actualizarVistaPreviaYRutas();
  verificarAntecedentesEnVivo();
});

$('#fImporteConIva').addEventListener('input', () => {
  const val = parseFloat($('#fImporteConIva').value);
  if (!Number.isNaN(val)) {
    $('#fImporteSinIva').value = (val / 1.16).toFixed(2);
  } else {
    $('#fImporteSinIva').value = '';
  }
  actualizarVistaPreviaYRutas();
});

['#fCct', '#fOficio', '#fFechaOficio', '#fObra', '#fCuenta', '#fEmpresa', '#fTelefono', '#fPropuestas', '#fImporteSinIva', '#fRevision', '#fFechaRevision', '#fReviso', '#fObservaInterna'].forEach((sel) => {
  $(sel).addEventListener('input', () => {
    actualizarVistaPreviaYRutas();
    if (sel === '#fObra' || sel === '#fOficio' || sel === '#fCct') {
      verificarAntecedentesEnVivo();
    }
  });
});

$('#fDescripcion').addEventListener('input', () => {
  renderSpellingBox('#spellingDesc', '#fDescripcion');
  actualizarVistaPreviaYRutas();
});

$('#fObservaciones').addEventListener('input', () => {
  renderSpellingBox('#spellingObs', '#fObservaciones');
  actualizarVistaPreviaYRutas();
});

$$('.chip[data-plantilla]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const ta = $('#fObservaciones');
    ta.value = ta.value.trim() ? `${ta.value.trim()}; ${chip.dataset.plantilla}` : chip.dataset.plantilla;
    renderSpellingBox('#spellingObs', '#fObservaciones');
    actualizarVistaPreviaYRutas();
  });
});

$$('.procede-option').forEach((btn) => {
  btn.addEventListener('click', () => {
    const val = btn.dataset.procede;
    $('#fProcede').value = val;
    $$('.procede-option').forEach((b) => {
      b.classList.remove('selected-si', 'selected-no');
      if (b.dataset.procede === val) {
        b.classList.add(val === 'SI' ? 'selected-si' : 'selected-no');
      }
    });
    actualizarVistaPreviaYRutas();
  });
});

// Quitar resaltado visual de OCR cuando el usuario toca/edita directamente el renglón
['#fEmpresa', '#fTelefono', '#fImporteConIva'].forEach((sel) => {
  $(sel).addEventListener('input', () => $(sel).classList.remove('ocr-prefilled'));
});

// ======================================================
// FASE 3: CARGA DE FOTOS / PDF, EDITOR NO DESTRUCTIVO Y OCR LOCAL (3 CAMPOS)
// ======================================================
async function agregarArchivosImagen(files) {
  const estabaVacio = state.fotosTemporales.length === 0;
  for (const file of files) {
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const originalDataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(file);
    });
    state.fotosTemporales.push({
      id: `F-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      ext,
      originalDataUrl,
      processedDataUrl: null,
      procesada: false,
      editState: crearEstadoEdicionInicial(),
      textoNativoPdf: null
    });
  }
  actualizarEstadoBotonOcr();
  renderListaFotosPreview();
  actualizarVistaPreviaYRutas();

  // Ejecutar OCR automáticamente al tomar o elegir fotografía si aún faltan Empresa o Importe
  const faltanDatos = !$('#fEmpresa').value.trim() || !$('#fImporteConIva').value.trim();
  if (state.fotosTemporales.length > 0 && (estabaVacio || faltanDatos)) {
    ejecutarOcrEnCotizacion({ automatico: true });
  }
}

$('#fCamaraInput').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (files.length > 0) await agregarArchivosImagen(files);
  e.target.value = '';
});

$('#fGaleriaInput').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (files.length > 0) await agregarArchivosImagen(files);
  e.target.value = '';
});

$('#fPdfInput').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;
  const prog = $('#ocrProgressBox');
  prog.style.display = 'block';
  try {
    for (const file of files) {
      const res = await procesarArchivoPdfCotizacion(file, (msg) => { prog.textContent = `📄 ${msg}`; });
      res.paginas.forEach((pag, idx) => {
        state.fotosTemporales.push({
          id: `PDF-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          name: `${file.name} (pág. ${pag.pageNumber})`,
          ext: 'jpg',
          originalDataUrl: pag.dataUrl,
          processedDataUrl: null,
          procesada: false,
          editState: crearEstadoEdicionInicial(),
          textoNativoPdf: idx === 0 ? res.textoNativo : null
        });
      });
    }
    mostrarToast(`✅ PDF cargado (${state.fotosTemporales.length} página(s)). Buscando Proveedor, Teléfono y Total...`);
    actualizarEstadoBotonOcr();
    renderListaFotosPreview();
    actualizarVistaPreviaYRutas();
    await ejecutarOcrEnCotizacion({ automatico: true });
  } catch (err) {
    mostrarToast(`⚠️ No se pudo leer el PDF: ${err.message}`);
  } finally {
    prog.style.display = 'none';
    e.target.value = '';
    actualizarEstadoBotonOcr();
    renderListaFotosPreview();
    actualizarVistaPreviaYRutas();
  }
});

function actualizarEstadoBotonOcr() {
  const btn = $('#btnEjecutarOcr');
  if (btn) btn.disabled = state.fotosTemporales.length === 0;
}

function renderListaFotosPreview() {
  const cont = $('#listaFotosPreview');
  if (state.fotosTemporales.length === 0) {
    cont.innerHTML = '';
    return;
  }
  const campos = leerCamposFormulario();
  const baseParams = {
    folio: campos.np,
    escuelaNombre: campos.normal_archivo || campos.normal || 'ESCUELA NORMAL',
    obra: campos.obra || 'OBRA'
  };

  cont.innerHTML = `
    <div class="foto-cards-grid">
      ${state.fotosTemporales.map((f, i) => {
        const idx = i + 1;
        const nombreDef = construirNombreFoto(baseParams, idx, f.procesada ? 'jpg' : f.ext);
        const thumbSrc = f.processedDataUrl || f.originalDataUrl;
        return `
          <div class="foto-card">
            <div class="foto-card-meta">
              <span>Foto ${idx}</span>
              ${f.procesada
                ? `<span class="pill pill-ok" style="padding:0.1rem 0.4rem; font-size:0.66rem;">✨ Procesada</span>`
                : `<span class="pill pill-warn" style="padding:0.1rem 0.4rem; font-size:0.66rem;">Original</span>`}
            </div>
            <img class="foto-card-thumb" src="${thumbSrc}" alt="Fotografía ${idx}">
            <div class="foto-card-name" title="${escaparHtml(nombreDef)}">${escaparHtml(nombreDef)}</div>
            <div class="foto-card-actions">
              <button type="button" class="btn btn-primary btn-sm btn-editar-foto" data-idx="${i}" style="flex:1;">✏️ Editar</button>
              ${i > 0 ? `<button type="button" class="btn btn-secondary btn-sm btn-subir-foto" data-idx="${i}" title="Mover antes">↑</button>` : ''}
              ${i < state.fotosTemporales.length - 1 ? `<button type="button" class="btn btn-secondary btn-sm btn-bajar-foto" data-idx="${i}" title="Mover después">↓</button>` : ''}
              <button type="button" class="btn btn-secondary btn-sm btn-quitar-foto" data-idx="${i}" title="Quitar">✕</button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  cont.querySelectorAll('.btn-editar-foto').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      state.editorFotoIdx = idx;
      photoEditor.abrir(state.fotosTemporales[idx], idx + 1);
    });
  });
  cont.querySelectorAll('.btn-subir-foto').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      [state.fotosTemporales[idx - 1], state.fotosTemporales[idx]] = [state.fotosTemporales[idx], state.fotosTemporales[idx - 1]];
      renderListaFotosPreview();
      actualizarVistaPreviaYRutas();
    });
  });
  cont.querySelectorAll('.btn-bajar-foto').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      [state.fotosTemporales[idx + 1], state.fotosTemporales[idx]] = [state.fotosTemporales[idx], state.fotosTemporales[idx + 1]];
      renderListaFotosPreview();
      actualizarVistaPreviaYRutas();
    });
  });
  cont.querySelectorAll('.btn-quitar-foto').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.fotosTemporales.splice(Number(btn.dataset.idx), 1);
      actualizarEstadoBotonOcr();
      renderListaFotosPreview();
      actualizarVistaPreviaYRutas();
    });
  });
}

// Ejecutar OCR local (automático al tomar foto/PDF o manual al pulsar el botón)
// Prellena directamente en los renglones editables los datos detectados con confianza aceptable (>= 65%)
async function ejecutarOcrEnCotizacion({ automatico = false } = {}) {
  if (state.fotosTemporales.length === 0) return;
  const prog = $('#ocrProgressBox');
  const btn = $('#btnEjecutarOcr');
  btn.disabled = true;
  prog.style.display = 'block';
  prog.textContent = '🔍 Buscando Proveedor, Teléfono e Importe con IVA localmente...';

  try {
    const textosPdf = state.fotosTemporales.map((f) => f.textoNativoPdf).filter((t) => t && t.length > 40);
    let resultado = null;

    if (textosPdf.length > 0) {
      prog.textContent = '🔍 Leyendo 3 campos desde el PDF (100% local)...';
      resultado = {
        fuente: 'pdf_texto_nativo',
        confianzaGlobalOcr: 96,
        ...extraerTresCamposDesdeTexto(textosPdf.join('\n\n'), 96)
      };
    } else {
      const objetivo = state.fotosTemporales[0];
      const fuenteImg = objetivo.processedDataUrl || objetivo.originalDataUrl;
      resultado = await ejecutarOcrEnImagen(fuenteImg, (msg) => { prog.textContent = `🔍 ${msg}`; });
    }

    state.ocrUltimoResultado = resultado;

    // Prellenar automáticamente los renglones del formulario que estén vacíos y tengan confianza aceptable
    const aplicados = [];
    if (resultado.proveedor.aceptableSugerencia && resultado.proveedor.valor && (!$('#fEmpresa').value.trim() || !automatico)) {
      $('#fEmpresa').value = resultado.proveedor.valor;
      $('#fEmpresa').classList.add('ocr-prefilled');
      aplicados.push('Proveedor');
    }
    if (resultado.telefono.aceptableSugerencia && resultado.telefono.valor && (!$('#fTelefono').value.trim() || !automatico)) {
      $('#fTelefono').value = resultado.telefono.valor;
      $('#fTelefono').classList.add('ocr-prefilled');
      aplicados.push('Teléfono');
    }
    if (resultado.importe_con_iva.aceptableSugerencia && resultado.importe_con_iva.valor && (!$('#fImporteConIva').value.trim() || !automatico)) {
      const valNum = Number(resultado.importe_con_iva.valor);
      $('#fImporteConIva').value = valNum.toFixed(2);
      $('#fImporteSinIva').value = (valNum / 1.16).toFixed(2);
      $('#fImporteConIva').classList.add('ocr-prefilled');
      aplicados.push('Importe con IVA');
    }

    actualizarVistaPreviaYRutas();
    renderPanelSugerenciasOcr(resultado, aplicados);

    if (aplicados.length > 0) {
      mostrarToast(`✨ Prellenado automático: ${aplicados.join(', ')}. Toque cualquier renglón si desea editarlo.`);
    } else {
      mostrarToast('ℹ️ No se pudieron leer con suficiente confianza los 3 campos. Si la foto está girada o con sombras, recórtela en "Editar" y pulse "Volver a leer 3 campos".');
    }
  } catch (err) {
    mostrarToast(`⚠️ OCR local no pudo completar la lectura: ${err.message}. Capture los datos en los renglones.`);
  } finally {
    prog.style.display = 'none';
    actualizarEstadoBotonOcr();
  }
}

$('#btnEjecutarOcr').addEventListener('click', () => ejecutarOcrEnCotizacion({ automatico: false }));

function renderPanelSugerenciasOcr(res, aplicados = []) {
  const panel = $('#ocrSugerenciasPanel');
  if (!res) {
    panel.style.display = 'none';
    panel.innerHTML = '';
    return;
  }

  const faltantes = [];
  if (!res.proveedor.aceptableSugerencia) faltantes.push('Proveedor');
  if (!res.telefono.aceptableSugerencia) faltantes.push('Teléfono');
  if (!res.importe_con_iva.aceptableSugerencia) faltantes.push('Importe con IVA');

  const renderCands = (titulo, campo, inputSel, esMoneda = false) => {
    if (!campo.candidatos || campo.candidatos.length <= 1) return '';
    return `
      <div style="margin-top:0.35rem; font-size:0.76rem;">
        <strong>Otras opciones detectadas (${titulo}):</strong>
        <div class="chips-row">
          ${campo.candidatos.slice(0, 3).map((c) => `
            <button type="button" class="chip btn-ocr-direct" data-target="${inputSel}" data-val="${escaparHtml(c.valor)}" data-moneda="${esMoneda ? '1' : '0'}">
              ${esMoneda ? formatearMoneda(c.valor) : escaparHtml(c.valor)} (${c.score}%)
            </button>
          `).join('')}
        </div>
      </div>
    `;
  };

  panel.style.display = 'block';
  panel.innerHTML = `
    <div class="ocr-panel" style="padding:0.65rem 0.8rem;">
      <div class="ocr-panel-head" style="margin-bottom:0.25rem;">
        <strong style="font-size:0.82rem;">✨ Lectura automática completada (toque cualquier renglón abajo para editar)</strong>
        <button type="button" class="btn btn-secondary btn-sm" id="btnCerrarOcrPanel">✕</button>
      </div>
      <div style="font-size:0.78rem; color:#1e293b;">
        ${aplicados.length > 0 ? `✅ Prellenados en el formulario: <strong>${aplicados.join(', ')}</strong>.` : ''}
        ${faltantes.length > 0 ? `<br>⚠️ Pendientes de captura manual (baja confianza o no visibles): <strong>${faltantes.join(', ')}</strong>.` : ''}
      </div>
      ${renderCands('Proveedor', res.proveedor, '#fEmpresa', false)}
      ${renderCands('Teléfono', res.telefono, '#fTelefono', false)}
      ${renderCands('Importe con IVA', res.importe_con_iva, '#fImporteConIva', true)}
    </div>
  `;

  panel.querySelector('#btnCerrarOcrPanel').addEventListener('click', () => {
    panel.style.display = 'none';
  });

  panel.querySelectorAll('.btn-ocr-direct').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.dataset.target);
      if (!target) return;
      if (btn.dataset.moneda === '1') {
        const n = Number(btn.dataset.val);
        target.value = n.toFixed(2);
        $('#fImporteSinIva').value = (n / 1.16).toFixed(2);
      } else {
        target.value = btn.dataset.val;
      }
      target.classList.add('ocr-prefilled');
      actualizarVistaPreviaYRutas();
      mostrarToast('✅ Valor actualizado en el renglón.');
    });
  });
}

function resetFormulario() {
  state.modoNuevaRevision = false;
  state.projectIdVinculado = null;
  state.parentRecordId = null;
  state.expedientePadre = null;
  state.fotosTemporales = [];

  $('#formSolicitud').reset();
  $('#bannerNuevaRevision').style.display = 'none';
  $('#alertaAntecedentes').style.display = 'none';
  $('#spellingDesc').innerHTML = '';
  $('#spellingObs').innerHTML = '';
  $('#listaFotosPreview').innerHTML = '';
  state.ocrUltimoResultado = null;
  renderPanelSugerenciasOcr(null);
  actualizarEstadoBotonOcr();

  const cfg = store.getConfig();
  $('#fNp').value = String(store.getProximoFolioProvisional());
  $('#fRevision').value = '1';
  $('#fPropuestas').value = '1';
  ['#fEmpresa', '#fTelefono', '#fImporteConIva'].forEach((s) => $(s).classList.remove('ocr-prefilled'));
  $('#fFechaRevision').value = hoyIsoLocal();
  $('#fReviso').value = cfg.etiquetas_cedula.revisor_predeterminado;
  $('#fProcede').value = 'SI';
  $$('.procede-option').forEach((b) => {
    b.classList.remove('selected-si', 'selected-no');
    if (b.dataset.procede === 'SI') b.classList.add('selected-si');
  });
  actualizarVistaPreviaYRutas();
}

$('#btnLimpiarForm').addEventListener('click', () => {
  resetFormulario();
  mostrarToast('Formulario reiniciado para una nueva solicitud.');
});

// Guardar solicitud (con reserva atómica ETag en OneDrive si hay sesión, o local en modo pruebas)
async function dataUrlToBlob(dataUrl) {
  const resp = await fetch(dataUrl);
  return await resp.blob();
}

$('#formSolicitud').addEventListener('submit', async (e) => {
  e.preventDefault();
  const campos = leerCamposFormulario();

  // Validaciones obligatorias
  if (!campos.normal_id) return mostrarToast('⚠️ Seleccione una Escuela Normal del catálogo.');
  if (!campos.obra) return mostrarToast('⚠️ Capture el título corto de la Obra (Col D).');
  if (!campos.descripcion_trabajos) return mostrarToast('⚠️ Capture la descripción de trabajos (Col E).');
  if (!campos.oficio) return mostrarToast('⚠️ Capture el número de oficio (Col F).');
  if (!campos.fecha_oficio) return mostrarToast('⚠️ Capture la fecha del oficio (Col M).');
  if (!campos.cuenta) return mostrarToast('⚠️ Capture la Cuenta / Partida (Col G).');
  if (campos.importe_con_iva === null || Number.isNaN(campos.importe_con_iva)) return mostrarToast('⚠️ Capture el Importe con IVA (Col H).');
  if (!campos.observaciones_analisis) return mostrarToast('⚠️ Capture las observaciones del análisis (Col O).');
  if (!campos.fecha_revision) return mostrarToast('⚠️ Capture la fecha de revisión (Col P).');

  const btnGuardar = $('#btnGuardarSolicitud');
  const progBox = $('#progresoGuardadoCloud');

  // --- FLUJO PRODUCCIÓN (OPCIÓN A): SUPABASE CONECTADO (Folio atómico SQL + Storage privado) ---
  if (cloudClient && cloudClient.estaAutenticado()) {
    btnGuardar.disabled = true;
    progBox.style.display = 'block';
    const setProg = (msg) => { progBox.textContent = `☁️ ${msg}`; };

    try {
      const escuelaArchivo = campos.normal_archivo || campos.normal;
      const fotosBlobs = [];
      for (const f of state.fotosTemporales) {
        const originalBlob = await dataUrlToBlob(f.originalDataUrl);
        const processedBlob = await dataUrlToBlob(f.processedDataUrl || f.originalDataUrl);
        fotosBlobs.push({ originalBlob, originalExt: f.ext, processedBlob });
      }

      const fotosPreviewTemporales = state.fotosTemporales.map((f) => f.processedDataUrl || f.originalDataUrl);

      const { expediente: registro } = await cloudClient.guardarPaqueteCompleto({
        campos,
        projectId: state.projectIdVinculado,
        parentRecordId: state.parentRecordId,
        escuelaNombreArchivo: escuelaArchivo,
        fotos: fotosBlobs,
        generarPdfFn: async (creadoConFolio) => {
          const fotosParaPdf = fotosPreviewTemporales.map((dataUrl, idx) => ({
            dataUrl,
            nombreArchivo: construirNombreFoto({
              folio: creadoConFolio.campos.np,
              escuelaNombre: escuelaArchivo,
              obra: creadoConFolio.campos.obra || 'OBRA'
            }, idx + 1, 'jpg')
          }));
          return generarCedulaPdf({
            campos: { ...creadoConFolio.campos, normal_archivo: escuelaArchivo },
            config: store.getConfig(),
            fotos: fotosParaPdf,
            politicaAnexo: state.politicaAnexo
          });
        },
        onProgress: setProg
      });

      if (fotosPreviewTemporales.length > 0) {
        state.fotosPorRegistroId.set(
          registro.record_id,
          fotosPreviewTemporales.map((dataUrl, idx) => ({
            dataUrl,
            nombreArchivo: construirNombreFoto({
              folio: registro.campos.np,
              escuelaNombre: escuelaArchivo,
              obra: registro.campos.obra || 'OBRA'
            }, idx + 1, 'jpg')
          }))
        );
      }

      setProg('Actualizando lista de expedientes...');
      const syncData = await cloudClient.sincronizarTodo();
      store.aplicarDatosDesdeNube(syncData);

      actualizarBadgesGlobales();
      resetFormulario();
      mostrarToast(`☁️ Guardado en la nube con Folio atómico N.P. ${registro.campos.np} (Rev. ${registro.campos.revision}).`);
      abrirModalConsulta(registro.record_id);
    } catch (err) {
      mostrarToast(`❌ Error guardando en la nube: ${err.message}`);
    } finally {
      btnGuardar.disabled = false;
      progBox.style.display = 'none';
    }
    return;
  }

  // --- SI NO HA INICIADO SESIÓN: AVISAR SIN BORRAR LO YA CAPTURADO ---
  if (!cloudClient || !cloudClient.estaAutenticado()) {
    abrirAvisoSinSesion('guardar');
    return;
  }
});

async function ejecutarDescargaPdfActual() {
  const btn = $('#btnDescargarPdfActual');
  const campos = leerCamposFormulario();
  if (!campos.normal && !campos.obra) {
    return mostrarToast('⚠️ Capture al menos los datos principales antes de generar el PDF.');
  }

  btn.disabled = true;
  const textoOrig = btn.textContent;
  btn.textContent = '⏳ Generando PDF Carta...';
  try {
    const fotosParaPdf = state.fotosTemporales.map((f, idx) => ({
      dataUrl: f.processedDataUrl || f.originalDataUrl,
      nombreArchivo: construirNombreFoto({
        folio: campos.np,
        escuelaNombre: campos.normal_archivo || campos.normal || 'ESCUELA NORMAL',
        obra: campos.obra || 'OBRA'
      }, idx + 1, 'jpg')
    }));

    const res = await generarCedulaPdf({
      campos,
      config: store.getConfig(),
      fotos: fotosParaPdf,
      politicaAnexo: state.politicaAnexo
    });
    descargarBlobComoArchivo(res.blob, res.fileName);
    const sufijo = (cloudClient && cloudClient.estaAutenticado())
      ? ''
      : ' (solo borrador local — no guardado en la nube)';
    mostrarToast(`📄 PDF Carta generado (${res.totalPages} pág.): ${res.fileName}${sufijo}`);
  } catch (err) {
    mostrarToast(`❌ Error generando PDF: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = textoOrig;
  }
}

function abrirAvisoSinSesion(tipoAccion) {
  state.accionPendienteTrasLogin = tipoAccion;
  const btnCont = $('#btnSinSesionContinuar');
  btnCont.textContent = tipoAccion === 'pdf'
    ? 'Descargar PDF borrador sin guardar'
    : 'Volver al formulario sin guardar';
  $('#modalSinSesion').classList.add('open');
  $('#modalSinSesion').setAttribute('aria-hidden', 'false');
}

function cerrarAvisoSinSesion() {
  $('#modalSinSesion').classList.remove('open');
  $('#modalSinSesion').setAttribute('aria-hidden', 'true');
}

$('#btnCerrarModalSinSesion').addEventListener('click', () => {
  state.accionPendienteTrasLogin = null;
  cerrarAvisoSinSesion();
});

$('#btnSinSesionContinuar').addEventListener('click', () => {
  const accion = state.accionPendienteTrasLogin;
  state.accionPendienteTrasLogin = null;
  cerrarAvisoSinSesion();
  if (accion === 'pdf') {
    ejecutarDescargaPdfActual();
  } else {
    mostrarToast('ℹ️ Sus datos siguen en pantalla. Inicie sesión cuando desee guardarlos en la nube.');
  }
});

$('#btnSinSesionLogin').addEventListener('click', () => {
  cerrarAvisoSinSesion();
  abrirModalLoginCloud();
});

// Selector de política de Anexo Fotográfico y botón de descarga PDF en Captura
$('#selPoliticaAnexo').addEventListener('change', (e) => {
  state.politicaAnexo = e.target.value;
  actualizarVistaPreviaYRutas();
});

$('#btnDescargarPdfActual').addEventListener('click', async () => {
  if (!cloudClient || !cloudClient.estaAutenticado()) {
    abrirAvisoSinSesion('pdf');
    return;
  }
  await ejecutarDescargaPdfActual();
});

// ======================================================
// FLUJO B: NUEVA REVISIÓN DESDE HISTÓRICO
// ======================================================
function iniciarNuevaRevisionDesde(exp) {
  const revisiones = store.getRevisionesDeProyecto(exp.project_id);
  const maxRev = Math.max(...revisiones.map((r) => Number(r.campos.revision) || 1), Number(exp.campos.revision) || 1);
  const nuevaRev = maxRev + 1;

  resetFormulario();
  state.modoNuevaRevision = true;
  state.projectIdVinculado = exp.project_id;
  state.parentRecordId = exp.record_id;
  state.expedientePadre = exp;

  $('#fNormalSelect').value = exp.campos.normal_id || '';
  $('#fCct').value = exp.campos.cct || '';
  $('#fObra').value = exp.campos.obra || '';
  $('#fDescripcion').value = exp.campos.descripcion_trabajos || '';
  $('#fOficio').value = exp.campos.oficio || '';
  $('#fCuenta').value = exp.campos.cuenta || '';
  $('#fFechaOficio').value = exp.campos.fecha_oficio || '';
  $('#fEmpresa').value = exp.campos.empresa || '';
  $('#fTelefono').value = exp.campos.telefono || '';
  $('#fPropuestas').value = exp.campos.propuestas_entregadas || 1;
  $('#fRevision').value = String(nuevaRev);
  $('#fFechaRevision').value = hoyIsoLocal();

  const banner = $('#bannerNuevaRevision');
  banner.style.display = 'block';
  banner.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; flex-wrap:wrap;">
      <div>
        <strong>🔁 Modo NUEVA REVISIÓN (Proyecto ${escaparHtml(exp.project_id)}):</strong>
        Vinculado al expediente origen <strong>N.P. ${exp.campos.np}</strong> (${escaparHtml(exp.campos.normal)} · ${escaparHtml(exp.campos.obra || 'Sin obra')}).
        Se asignará el nuevo folio consecutivo <strong>${store.getProximoFolioProvisional()}</strong> y <strong>Revisión ${nuevaRev}</strong> sin modificar el expediente anterior.
      </div>
      <button type="button" class="btn btn-secondary btn-sm" id="btnCancelarRev">Cancelar vinculación</button>
    </div>
  `;
  $('#btnCancelarRev').addEventListener('click', resetFormulario);

  cerrarModalConsulta();
  cambiarVista('captura');
  actualizarVistaPreviaYRutas();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  mostrarToast(`Nueva Revisión ${nuevaRev} preparada a partir del N.P. ${exp.campos.np}.`);
}

// ======================================================
// MÓDULO DE EXPEDIENTES HISTÓRICOS
// ======================================================
function renderHistorico() {
  const todos = store.getExpedientes();
  const totalSi = todos.filter((e) => e.campos.procede === 'SI').length;
  const totalNo = todos.filter((e) => e.campos.procede === 'NO').length;
  const prox = store.getProximoFolioProvisional();

  $('#statsHistorico').innerHTML = `
    <div class="stat-card"><div class="stat-val">${todos.length}</div><div class="stat-lbl">Expedientes totales (118 históricos + nuevos)</div></div>
    <div class="stat-card"><div class="stat-val" style="color:#166534;">${totalSi}</div><div class="stat-lbl">Dictamen SI PROCEDE</div></div>
    <div class="stat-card"><div class="stat-val" style="color:#991b1b;">${totalNo}</div><div class="stat-lbl">Dictamen NO PROCEDE</div></div>
    <div class="stat-card"><div class="stat-val">${prox}</div><div class="stat-lbl">Siguiente folio consecutivo disponible</div></div>
  `;

  const q = $('#filtroBusqueda').value.trim().toLowerCase();
  const fNorm = $('#filtroNormal').value;
  const fProc = $('#filtroProcede').value;
  const fAnio = $('#filtroAnio').value;
  const fOrd = $('#filtroOrden').value;

  let filtrados = todos.filter((e) => {
    const c = e.campos;
    if (fNorm && c.normal_id !== fNorm) return false;
    if (fProc === 'SI' && c.procede !== 'SI') return false;
    if (fProc === 'NO' && c.procede !== 'NO') return false;
    if (fProc === 'OTRO' && (c.procede === 'SI' || c.procede === 'NO')) return false;
    if (fAnio) {
      const yRev = (c.fecha_revision || '').slice(0, 4);
      const yOf = (c.fecha_oficio || '').slice(0, 4);
      if (yRev !== fAnio && yOf !== fAnio) return false;
    }
    if (q) {
      const hay = [
        String(c.np ?? ''),
        c.normal || '',
        c.cct || '',
        c.obra || '',
        c.oficio || '',
        c.empresa || '',
        c.descripcion_trabajos || '',
        e.record_id || ''
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (fOrd === 'recientes') {
    filtrados = filtrados.slice().reverse();
  } else if (fOrd === 'np_desc') {
    filtrados = filtrados.slice().sort((a, b) => (b.campos.np || 0) - (a.campos.np || 0));
  } else if (fOrd === 'np_asc') {
    filtrados = filtrados.slice().sort((a, b) => (a.campos.np || 0) - (b.campos.np || 0));
  }

  const tbody = $('#tbodyHistorico');
  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:1.5rem; color:#64748b;">No se encontraron expedientes con los filtros seleccionados.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtrados.map((e) => {
    const c = e.campos;
    const badgeProc = c.procede === 'SI'
      ? `<span class="pill pill-ok">SI PROCEDE</span>`
      : c.procede === 'NO'
        ? `<span class="pill pill-no">NO PROCEDE</span>`
        : `<span class="pill pill-warn">${escaparHtml(c.procede2 || 'PENDIENTE')}</span>`;

    return `
      <tr>
        <td>
          <span class="np-badge">${escaparHtml(c.np)}</span>
          ${e.serie_historica_duplicada_1_17 ? `<div><span class="dup-tag" title="Folio 1..17 conservado intacto de filas 88..104">Serie hist. F${e.fila_excel_origen}</span></div>` : ''}
        </td>
        <td>
          <strong>${escaparHtml(c.normal || '')}</strong>
          <div style="font-size:0.75rem; color:#64748b;">${escaparHtml(c.cct || 'Sin CCT')}</div>
        </td>
        <td>
          <strong>${escaparHtml(c.obra || 'Sin título de obra')}</strong>
          <div style="font-size:0.76rem; color:#475569;">Oficio: ${escaparHtml(c.oficio || 'S/N')}</div>
        </td>
        <td style="white-space:nowrap;">${escaparHtml(formatearMoneda(c.importe_con_iva))}</td>
        <td>${escaparHtml(c.revision ?? '—')}</td>
        <td style="white-space:nowrap;">${escaparHtml(formatearFechaCorta(c.fecha_revision) || 'Sin fecha')}</td>
        <td>${badgeProc}</td>
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-secondary btn-sm btn-consultar" data-id="${escaparHtml(e.record_id)}">Consultar</button>
            <button type="button" class="btn btn-accent btn-sm btn-nueva-rev" data-id="${escaparHtml(e.record_id)}">Nueva Rev.</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.btn-consultar').forEach((btn) => {
    btn.addEventListener('click', () => abrirModalConsulta(btn.dataset.id));
  });
  tbody.querySelectorAll('.btn-nueva-rev').forEach((btn) => {
    btn.addEventListener('click', () => {
      const exp = store.getExpedienteById(btn.dataset.id);
      if (exp) iniciarNuevaRevisionDesde(exp);
    });
  });
}

['#filtroBusqueda', '#filtroNormal', '#filtroProcede', '#filtroAnio', '#filtroOrden'].forEach((sel) => {
  $(sel).addEventListener('input', renderHistorico);
  $(sel).addEventListener('change', renderHistorico);
});

$('#btnLimpiarFiltros').addEventListener('click', () => {
  $('#filtroBusqueda').value = '';
  $('#filtroNormal').value = '';
  $('#filtroProcede').value = '';
  $('#filtroAnio').value = '';
  $('#filtroOrden').value = 'recientes';
  renderHistorico();
});

// ======================================================
// MODAL DE CONSULTA (ACCIÓN A)
// ======================================================
async function abrirModalConsulta(recordId) {
  const exp = store.getExpedienteById(recordId);
  if (!exp) return;
  state.consultaActual = exp;
  const c = exp.campos;
  const revisiones = store.getRevisionesDeProyecto(exp.project_id);
  const traz = exp.auditoria_migracion?.correcciones_documentadas || [];

  // Si el expediente tiene fotografías procesadas en Storage privado y aún no están en memoria, descargarlas
  if (
    cloudClient &&
    cloudClient.estaAutenticado() &&
    !state.fotosPorRegistroId.has(exp.record_id) &&
    Array.isArray(exp.archivos?.fotografias_procesadas) &&
    exp.archivos.fotografias_procesadas.length > 0 &&
    exp.archivos.fotografias_procesadas[0]?.storage_key
  ) {
    try {
      const cargadas = [];
      for (const item of exp.archivos.fotografias_procesadas) {
        const blob = await cloudClient.descargarArchivoComoBlob(item.storage_key);
        const dataUrl = await new Promise((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.readAsDataURL(blob);
        });
        cargadas.push({ dataUrl, nombreArchivo: item.nombre_oficial });
      }
      if (cargadas.length > 0) state.fotosPorRegistroId.set(exp.record_id, cargadas);
    } catch (_) {}
  }

  $('#modalConsultaTitulo').textContent = `Expediente N.P. ${c.np} — ${c.normal} (${c.obra || 'Sin título'})`;

  const htmlDetalle = `
    <div class="detail-grid">
      <div class="detail-item"><strong>Folio N.P. / ID Interno</strong><span>${escaparHtml(c.np)} <small style="color:#64748b;">(${escaparHtml(exp.record_id)})</small></span></div>
      <div class="detail-item"><strong>Escuela Normal</strong><span>${escaparHtml(c.normal)}</span></div>
      <div class="detail-item"><strong>CCT</strong><span>${escaparHtml(c.cct || '—')}</span></div>
      <div class="detail-item"><strong>Obra</strong><span>${escaparHtml(c.obra || '—')}</span></div>
      <div class="detail-item"><strong>Oficio / Fecha Oficio (M)</strong><span>${escaparHtml(c.oficio || '—')} · ${escaparHtml(formatearFechaCorta(c.fecha_oficio) || 'Sin fecha')}</span></div>
      <div class="detail-item"><strong>Cuenta / Propuestas</strong><span>${escaparHtml(c.cuenta || '—')} · ${escaparHtml(c.propuestas_entregadas ?? '—')} prop.</span></div>
      <div class="detail-item"><strong>Importe c/IVA / s/IVA</strong><span>${escaparHtml(formatearMoneda(c.importe_con_iva))} / ${escaparHtml(formatearMoneda(c.importe_sin_iva))}</span></div>
      <div class="detail-item"><strong>Empresa / Teléfono</strong><span>${escaparHtml(c.empresa || '—')} · ${escaparHtml(c.telefono || '—')}</span></div>
      <div class="detail-item"><strong>Revisión / Fecha Rev. (P fija)</strong><span>Rev. ${escaparHtml(c.revision ?? '—')} · ${escaparHtml(formatearFechaCorta(c.fecha_revision) || 'Sin fecha')}</span></div>
    </div>

    ${c.observa_interna ? `<div class="alert alert-warn"><strong>🔒 Nota interna (Columna T — no impresa en cédula):</strong> ${escaparHtml(c.observa_interna)}</div>` : ''}

    ${revisiones.length > 1 ? `
      <div class="alert alert-info">
        <strong>📎 Historial vinculado del proyecto (${escaparHtml(exp.project_id)}):</strong>
        ${revisiones.map((r) => `<span class="pill pill-info" style="margin:2px;">N.P. ${r.campos.np} (Rev. ${r.campos.revision || 1} · ${escaparHtml(r.campos.procede2 || 'PEND.')})</span>`).join(' ')}
      </div>
    ` : ''}

    ${traz.length > 0 ? `
      <details style="margin-bottom:0.9rem; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.6rem 0.8rem;">
        <summary style="cursor:pointer; font-weight:600; font-size:0.82rem; color:#334155;">📋 Trazabilidad de normalización histórica (${traz.length} registro${traz.length > 1 ? 's' : ''})</summary>
        <ul style="margin:0.45rem 0 0 1.2rem; font-size:0.8rem; color:#475569;">
          ${traz.map((t) => `<li><strong>${escaparHtml(t.campo)}:</strong> original <code>${escaparHtml(t.valor_original ?? 'vacío')}</code> → normalizado <code>${escaparHtml(t.valor_normalizado ?? 'vacío')}</code> (${escaparHtml(t.motivo)})</li>`).join('')}
        </ul>
      </details>
    ` : ''}

    <h3 style="margin:0.5rem 0 0.5rem 0; font-size:0.92rem; color:#4e1324;">Vista previa fiel de la Cédula Histórica (fecha P conservada intacta):</h3>
    <div class="cedula-preview-wrapper">
      ${renderCedulaHtml({
        campos: c,
        config: store.getConfig(),
        bloqueTextoCompletoEnE: Boolean(exp.bloque_texto_completo_en_E),
        fotos: state.fotosPorRegistroId.get(exp.record_id) || []
      })}
    </div>
  `;

  $('#modalConsultaBody').innerHTML = htmlDetalle;
  $('#modalConsulta').classList.add('open');
  $('#modalConsulta').setAttribute('aria-hidden', 'false');
}

function cerrarModalConsulta() {
  $('#modalConsulta').classList.remove('open');
  $('#modalConsulta').setAttribute('aria-hidden', 'true');
}

$('#btnCerrarModalConsulta').addEventListener('click', cerrarModalConsulta);
$('#btnCerrarModalConsulta2').addEventListener('click', cerrarModalConsulta);
$('#btnModalNuevaRevision').addEventListener('click', () => {
  if (state.consultaActual) iniciarNuevaRevisionDesde(state.consultaActual);
});

$('#btnModalDescargarPdf').addEventListener('click', async () => {
  const exp = state.consultaActual;
  if (!exp) return;
  const btn = $('#btnModalDescargarPdf');
  btn.disabled = true;
  const origTxt = btn.textContent;
  btn.textContent = '⏳ Generando PDF Carta...';
  try {
    const c = exp.campos;
    const camposPdf = {
      ...c,
      normal_archivo: obtenerNombreEscuelaArchivo(c.normal_id, c.normal)
    };
    const fotosExp = state.fotosPorRegistroId.get(exp.record_id) || [];
    const res = await generarCedulaPdf({
      campos: camposPdf,
      config: store.getConfig(),
      bloqueTextoCompletoEnE: Boolean(exp.bloque_texto_completo_en_E),
      fotos: fotosExp,
      politicaAnexo: 'auto'
    });
    descargarBlobComoArchivo(res.blob, res.fileName);
    mostrarToast(`📄 Cédula histórica descargada (${res.totalPages} pág., fecha P fija): ${res.fileName}`);
  } catch (err) {
    mostrarToast(`❌ Error generando PDF histórico: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = origTxt;
  }
});

// ======================================================
// MÓDULO DE CATÁLOGO DE ESCUELAS NORMALES Y CCT
// ======================================================
function renderCatalogo() {
  const normales = store.getCatalogoNormales();
  $('#tbodyCatalogo').innerHTML = normales.map((n) => `
    <tr>
      <td><strong>${escaparHtml(n.nombre_corto)}</strong></td>
      <td>${escaparHtml(n.nombre_oficial || n.nombre_corto)}</td>
      <td>
        ${n.cct ? `<span class="pill pill-ok">${escaparHtml(n.cct)}</span>` : `<span class="pill pill-warn">Pendiente</span>`}
        ${n.cct_fuente ? `<div style="font-size:0.7rem; color:#64748b; margin-top:2px;">${escaparHtml(n.cct_fuente)}</div>` : ''}
      </td>
      <td style="font-size:0.78rem; color:#475569;">${(n.variantes || []).map(escaparHtml).join(' · ')}</td>
      <td><button type="button" class="btn btn-secondary btn-sm btn-editar-normal" data-id="${escaparHtml(n.id)}">Editar</button></td>
    </tr>
  `).join('');

  $$('.btn-editar-normal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = store.getNormalById(btn.dataset.id);
      if (entry) abrirModalNormal(entry);
    });
  });
}

function abrirModalNormal(entry = null) {
  $('#modalNormalTitulo').textContent = entry ? `Editar: ${entry.nombre_corto}` : 'Agregar nueva Escuela Normal';
  $('#mNormalId').value = entry ? entry.id : '';
  $('#mNormalCorto').value = entry ? entry.nombre_corto : '';
  $('#mNormalOficial').value = entry ? (entry.nombre_oficial || entry.nombre_corto) : '';
  $('#mNormalCct').value = entry ? (entry.cct || '') : '';
  $('#modalNormal').classList.add('open');
  $('#modalNormal').setAttribute('aria-hidden', 'false');
}

function cerrarModalNormal() {
  $('#modalNormal').classList.remove('open');
  $('#modalNormal').setAttribute('aria-hidden', 'true');
}

$('#btnAbrirModalNormal').addEventListener('click', () => abrirModalNormal(null));
$('#btnAgregarNormalRapido').addEventListener('click', () => abrirModalNormal(null));
$('#btnCerrarModalNormal').addEventListener('click', cerrarModalNormal);
$('#btnCancelarModalNormal').addEventListener('click', cerrarModalNormal);

$('#btnGuardarModalNormal').addEventListener('click', () => {
  try {
    store.agregarOActualizarNormal({
      id: $('#mNormalId').value || null,
      nombre_corto: $('#mNormalCorto').value,
      nombre_oficial: $('#mNormalOficial').value,
      cct: $('#mNormalCct').value
    });
    if (cloudClient && cloudClient.estaAutenticado()) {
      const todas = store.getCatalogoNormales();
      const target = todas.find((n) => n.nombre_corto.toUpperCase() === $('#mNormalCorto').value.trim().toUpperCase());
      if (target) cloudClient.upsertNormal(target).catch(() => {});
    }
    poblarSelectsNormales();
    renderCatalogo();
    cerrarModalNormal();
    mostrarToast('✅ Catálogo de Escuelas Normales actualizado.');
  } catch (err) {
    mostrarToast(`⚠️ ${err.message}`);
  }
});

// ======================================================
// MÓDULO DE GLOSARIO Y CONFIGURACIÓN
// ======================================================
function renderConfig() {
  const glos = store.getGlosario();
  $('#chipsSiglas').innerHTML = (glos.siglas_institucionales_protegidas || [])
    .map((s) => `<span class="pill pill-info">${escaparHtml(s)}</span>`).join('');
  $('#chipsTerminos').innerHTML = (glos.terminos_tecnicos_obra_protegidos || [])
    .map((t) => `<span class="pill pill-ok">${escaparHtml(t)}</span>`).join('');

  const cfg = store.getConfig();
  $('#cfgOficio').value = cfg.etiquetas_cedula.col_oficio || 'No. oficio';
  $('#cfgProcedeSi').value = cfg.etiquetas_cedula.procede_si || 'SI PROCEDE';
  $('#cfgRevisor').value = cfg.etiquetas_cedula.revisor_predeterminado || 'Arq. Alfredo Alfonso Monroy Ambríz';
  $('#cfgNombreArchivoNormal').value = cfg.nomenclatura_archivos?.modo_nombre_escuela || 'oficial';

  const cloudCfg = store.getCloudConfig();
  $('#sbUrl').value = cloudCfg.supabaseUrl || '';
  $('#sbAnonKey').value = cloudCfg.supabaseAnonKey || '';
  actualizarUiEstadoCloud();
}

// ======================================================
// OPCIÓN A: CONEXIÓN PRIVADA SUPABASE ($0) Y RESPALDO EXCEL PARA ONEDRIVE
// ======================================================
function crearClienteCloudActual() {
  const cfg = store.getCloudConfig();
  cloudClient = new SupabaseCloudClient({
    url: cfg.supabaseUrl,
    anonKey: cfg.supabaseAnonKey
  });
  return cloudClient;
}

function actualizarUiEstadoCloud() {
  const conectado = Boolean(cloudClient && cloudClient.estaAutenticado());
  const usr = conectado ? cloudClient.getUsuarioActual() : null;

  $('#pillModoConexion').textContent = conectado
    ? `☁️ Nube activa: ${usr.email}`
    : 'Modo Local · Nube desconectada';
  $('#btnTopLoginCloud').style.display = conectado ? 'none' : 'inline-flex';
  $('#btnTopLogoutCloud').style.display = conectado ? 'inline-flex' : 'none';

  const badge = $('#badgeEstadoCloud');
  if (badge) {
    badge.textContent = conectado ? `Conectado (${usr.email})` : 'Desconectado';
    badge.className = `pill ${conectado ? 'pill-ok' : 'pill-warn'}`;
  }
  $('#btnAbrirLoginCloud').style.display = conectado ? 'none' : 'inline-flex';
  $('#btnCerrarSesionCloud').style.display = conectado ? 'inline-flex' : 'none';
  $('#btnSincronizarCloud').disabled = !conectado;

  const nota = $('#notaGuardadoModo');
  if (nota) {
    nota.textContent = conectado
      ? `☁️ Conectado (${usr.email}). Al guardar se reserva folio atómico en base de datos (119, 120...), se suben fotos originales/procesadas y PDF al almacén privado.`
      : 'Modo local activo. Inicie sesión en la nube (arriba a la derecha) para guardar con folio consecutivo atómico sincronizado entre celular, tablet y computadora.';
  }
}

function mostrarEstadoCloud(msg, tipo = 'ok') {
  const el = $('#cloudEstadoMensaje');
  if (!el) return;
  el.style.display = 'block';
  el.className = `alert alert-${tipo}`;
  el.textContent = msg;
}

function abrirModalLoginCloud() {
  const cfg = store.getCloudConfig();
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    cambiarVista('config');
    mostrarEstadoCloud('Primero pegue la URL y la Anon Key pública de su proyecto Supabase y pulse "Guardar conexión".', 'warn');
    return;
  }
  $('#loginErrorMsg').style.display = 'none';
  $('#loginPassword').value = '';
  $('#modalLoginCloud').classList.add('open');
  $('#modalLoginCloud').setAttribute('aria-hidden', 'false');
  setTimeout(() => $('#loginEmail').focus(), 80);
}

function cerrarModalLoginCloud() {
  $('#modalLoginCloud').classList.remove('open');
  $('#modalLoginCloud').setAttribute('aria-hidden', 'true');
  $('#loginPassword').value = '';
}

$('#btnGuardarCloudCfg').addEventListener('click', () => {
  store.guardarCloudConfig({
    supabaseUrl: $('#sbUrl').value,
    supabaseAnonKey: $('#sbAnonKey').value
  });
  crearClienteCloudActual();
  actualizarUiEstadoCloud();
  mostrarEstadoCloud('✅ Configuración pública de Supabase guardada. Ahora pulse "Iniciar sesión".', 'ok');
  mostrarToast('✅ Conexión Supabase configurada.');
});

$('#btnTopLoginCloud').addEventListener('click', abrirModalLoginCloud);
$('#btnAbrirLoginCloud').addEventListener('click', () => {
  if ($('#sbUrl').value.trim() && $('#sbAnonKey').value.trim()) {
    store.guardarCloudConfig({
      supabaseUrl: $('#sbUrl').value,
      supabaseAnonKey: $('#sbAnonKey').value
    });
    crearClienteCloudActual();
  }
  abrirModalLoginCloud();
});
$('#btnCerrarModalLogin').addEventListener('click', cerrarModalLoginCloud);
$('#btnCancelarLogin').addEventListener('click', cerrarModalLoginCloud);

async function sincronizarDesdeNube({ silencioso = false } = {}) {
  if (!cloudClient || !cloudClient.estaAutenticado()) return;
  const datos = await cloudClient.sincronizarTodo();
  store.aplicarDatosDesdeNube(datos);
  poblarSelectsNormales();
  actualizarBadgesGlobales();
  actualizarVistaPreviaYRutas();
  renderCatalogo();
  renderHistorico();
  if (!silencioso) {
    mostrarEstadoCloud(`✅ Sincronizado: ${store.getExpedientes().length} expedientes · ${store.getCatalogoNormales().length} Escuelas Normales · Próximo folio: ${store.getProximoFolioProvisional()}.`, 'ok');
    mostrarToast('🔄 Datos sincronizados desde la nube.');
  }
}

$('#formLoginCloud').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#loginErrorMsg');
  const btn = $('#btnSubmitLogin');
  errEl.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'Verificando...';

  try {
    crearClienteCloudActual();
    const usr = await cloudClient.iniciarSesion($('#loginEmail').value, $('#loginPassword').value);
    cerrarModalLoginCloud();
    actualizarUiEstadoCloud();
    // Sincronizar catálogo/expedientes SIN borrar ni limpiar nada de lo que ya escribió en el formulario
    await sincronizarDesdeNube({ silencioso: false });
    mostrarToast(`☁️ Sesión iniciada y permanente: ${usr.email} (sus datos en pantalla se conservaron intactos).`);

    // Si venía de pulsar Guardar o Descargar PDF sin sesión, continuar automáticamente
    const pendiente = state.accionPendienteTrasLogin;
    state.accionPendienteTrasLogin = null;
    if (pendiente === 'pdf') {
      await ejecutarDescargaPdfActual();
    } else if (pendiente === 'guardar') {
      $('#formSolicitud').requestSubmit();
    }
  } catch (err) {
    errEl.textContent = `⚠️ ${err.message}`;
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar';
  }
});

async function cerrarSesionNube() {
  if (cloudClient) await cloudClient.cerrarSesion();
  actualizarUiEstadoCloud();
  mostrarEstadoCloud('Sesión cerrada correctamente. Tokens efímeros eliminados.', 'info');
  mostrarToast('🚪 Sesión cerrada.');
}

$('#btnTopLogoutCloud').addEventListener('click', cerrarSesionNube);
$('#btnCerrarSesionCloud').addEventListener('click', cerrarSesionNube);

$('#btnSincronizarCloud').addEventListener('click', async () => {
  try {
    await sincronizarDesdeNube({ silencioso: false });
  } catch (err) {
    mostrarEstadoCloud(`⚠️ ${err.message}`, 'warn');
  }
});

$('#btnDescargarExcelLocal').addEventListener('click', async () => {
  try {
    const { blob, totalFilas } = await generarExcelConcentradorBlob({
      expedientes: store.getExpedientes(),
      catalogoNormales: store.getCatalogoNormales()
    });
    const fechaHoy = new Date().toISOString().slice(0, 10);
    descargarBlobComoArchivo(blob, `COMPILADO_SOLICITUDES_INFRAESTRUCTURA_${fechaHoy}.xlsx`);
    mostrarToast(`📊 Excel A:T descargado (${totalFilas} registros) listo para respaldar en OneDrive.`);
  } catch (err) {
    mostrarToast(`❌ Error generando Excel: ${err.message}`);
  }
});

$('#btnAgregarGlosario').addEventListener('click', () => {
  const term = $('#nuevoTerminoGlosario').value.trim();
  if (!term) return;
  store.agregarTerminoGlosario(term, $('#categoriaGlosario').value);
  if (cloudClient && cloudClient.estaAutenticado()) {
    cloudClient.upsertConfigSistema('glosario_tecnico', store.getGlosario()).catch(() => {});
  }
  $('#nuevoTerminoGlosario').value = '';
  renderConfig();
  mostrarToast(`🛡️ "${term}" agregado al glosario protegido.`);
});

$('#btnGuardarConfig').addEventListener('click', () => {
  store.actualizarConfig({
    etiquetas_cedula: {
      col_oficio: $('#cfgOficio').value,
      procede_si: $('#cfgProcedeSi').value,
      revisor_predeterminado: $('#cfgRevisor').value.trim() || 'Arq. Alfredo Alfonso Monroy Ambríz'
    },
    nomenclatura_archivos: {
      modo_nombre_escuela: $('#cfgNombreArchivoNormal').value
    }
  });
  $('#fReviso').value = store.getConfig().etiquetas_cedula.revisor_predeterminado;
  actualizarVistaPreviaYRutas();
  mostrarToast('✅ Ajustes de cédula y nomenclatura guardados.');
});

$('#btnRestaurarSemilla').addEventListener('click', () => {
  if (!confirm('¿Restaurar los datos locales de prueba a los 118 registros históricos originales?')) return;
  store.restaurarSemillaLocal();
  poblarSelectsNormales();
  actualizarBadgesGlobales();
  resetFormulario();
  renderConfig();
  mostrarToast('🔄 Datos locales restaurados a los 118 registros históricos.');
});

// ======================================================
// INICIALIZACIÓN
// ======================================================
function init() {
  photoEditor = new PhotoEditorModal({
    modalEl: $('#modalEditorFoto'),
    onAccept: ({ processedDataUrl, editState }) => {
      if (state.editorFotoIdx >= 0 && state.fotosTemporales[state.editorFotoIdx]) {
        const f = state.fotosTemporales[state.editorFotoIdx];
        // Jamás se toca f.originalDataUrl; solo se actualiza la copia procesada
        f.processedDataUrl = processedDataUrl;
        f.editState = editState;
        f.procesada = true;
        renderListaFotosPreview();
        actualizarVistaPreviaYRutas();
        mostrarToast('✨ Fotografía procesada guardada aparte (original intacto).');
        // Si aún faltan Proveedor o Importe con IVA, re-ejecutar OCR sobre la foto ya enderezada y sin sombras
        if (!$('#fEmpresa').value.trim() || !$('#fImporteConIva').value.trim()) {
          ejecutarOcrEnCotizacion({ automatico: true });
        }
      }
    }
  });

  poblarSelectsNormales();
  actualizarBadgesGlobales();
  resetFormulario();
  renderConfig();

  // Restaurar sesión efímera de Supabase si sigue vigente en esta pestaña
  crearClienteCloudActual();
  actualizarUiEstadoCloud();
  if (cloudClient && cloudClient.estaAutenticado()) {
    sincronizarDesdeNube({ silencioso: true }).catch(() => {});
  }

  // Registrar Service Worker PWA cuando corra en HTTP/HTTPS
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
