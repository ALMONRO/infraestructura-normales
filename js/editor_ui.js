// Interfaz interactiva del Editor Fotográfico No Destructivo (compatible con ratón y touch móvil)
import {
  cargarImagenDesdeDataUrl,
  crearEstadoEdicionInicial,
  renderImagenRotada,
  procesarImagenCompleta
} from './photo_editor.js';

export class PhotoEditorModal {
  constructor({ modalEl, onAccept }) {
    this.modalEl = modalEl;
    this.onAccept = onAccept;
    this.fotoActual = null;
    this.imgOriginal = null;
    this.rotCanvas = null;
    this.editState = crearEstadoEdicionInicial();
    this.draggingCorner = -1;
    this.modoVista = 'recorte'; // 'recorte' | 'resultado' | 'comparar'
    this.ultimoResultadoDataUrl = null;

    this._bindDom();
  }

  _bindDom() {
    this.cropCanvas = this.modalEl.querySelector('#edCropCanvas');
    this.cropCtx = this.cropCanvas.getContext('2d');
    this.previewImg = this.modalEl.querySelector('#edPreviewImg');
    this.compareOrigImg = this.modalEl.querySelector('#edCompareOrig');
    this.compareProcImg = this.modalEl.querySelector('#edCompareProc');

    this.paneRecorte = this.modalEl.querySelector('#edPaneRecorte');
    this.paneResultado = this.modalEl.querySelector('#edPaneResultado');
    this.paneComparar = this.modalEl.querySelector('#edPaneComparar');
    this.tituloEl = this.modalEl.querySelector('#edModalTitulo');
    this.statusEl = this.modalEl.querySelector('#edStatus');

    // Controles
    this.rngAngulo = this.modalEl.querySelector('#edAnguloFino');
    this.rngBrillo = this.modalEl.querySelector('#edBrillo');
    this.rngContraste = this.modalEl.querySelector('#edContraste');
    this.rngSombras = this.modalEl.querySelector('#edSombras');

    this.lblAngulo = this.modalEl.querySelector('#edAnguloVal');
    this.lblBrillo = this.modalEl.querySelector('#edBrilloVal');
    this.lblContraste = this.modalEl.querySelector('#edContrasteVal');
    this.lblSombras = this.modalEl.querySelector('#edSombrasVal');

    // Pestañas de vista dentro del editor
    this.modalEl.querySelectorAll('.ed-view-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.modoVista = btn.dataset.edview;
        this._actualizarVistaActiva();
      });
    });

    // Rotación ±90°
    this.modalEl.querySelector('#edRotIzq').addEventListener('click', () => {
      this.editState.rotacion90 = (this.editState.rotacion90 + 270) % 360;
      this._refrescarImagenRotada();
    });
    this.modalEl.querySelector('#edRotDer').addEventListener('click', () => {
      this.editState.rotacion90 = (this.editState.rotacion90 + 90) % 360;
      this._refrescarImagenRotada();
    });
    this.modalEl.querySelector('#edResetEsquinas').addEventListener('click', () => {
      this.editState.esquinas = crearEstadoEdicionInicial().esquinas;
      this.editState.anguloFino = 0;
      this._sincronizarControles();
      this._refrescarImagenRotada();
    });
    const btnRecorteRapido = this.modalEl.querySelector('#edRecorteMargenes');
    if (btnRecorteRapido) {
      btnRecorteRapido.addEventListener('click', () => {
        // Encoge ligeramente el encuadre hacia adentro para facilitar arrastrar las 4 esquinas en celular
        this.editState.esquinas = this.editState.esquinas.map((p) => ({
          x: Math.max(0.05, Math.min(0.95, 0.5 + (p.x - 0.5) * 0.84)),
          y: Math.max(0.05, Math.min(0.95, 0.5 + (p.y - 0.5) * 0.84))
        }));
        this._dibujarCanvasRecorte();
      });
    }

    // Modos de color (Escaneado / Escala de grises / Color)
    this.modalEl.querySelectorAll('.ed-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.editState.modo = btn.dataset.edmode;
        if (this.editState.modo === 'escaneado') {
          this.editState.reduccionSombras = Math.max(this.editState.reduccionSombras, 45);
          this.editState.contraste = Math.max(this.editState.contraste, 18);
        } else if (this.editState.modo === 'color') {
          this.editState.reduccionSombras = 0;
          this.editState.contraste = 5;
        }
        this._sincronizarControles();
        if (this.modoVista !== 'recorte') this._generarResultadoPreview();
      });
    });

    // Sliders
    this.rngAngulo.addEventListener('input', () => {
      this.editState.anguloFino = Number(this.rngAngulo.value);
      this.lblAngulo.textContent = `${this.editState.anguloFino}°`;
      this._refrescarImagenRotada();
    });

    const onFiltroInput = () => {
      this.editState.brillo = Number(this.rngBrillo.value);
      this.editState.contraste = Number(this.rngContraste.value);
      this.editState.reduccionSombras = Number(this.rngSombras.value);
      this._sincronizarEtiquetas();
      clearTimeout(this._previewTimer);
      this._previewTimer = setTimeout(() => {
        if (this.modoVista !== 'recorte') this._generarResultadoPreview();
      }, 120);
    };
    this.rngBrillo.addEventListener('input', onFiltroInput);
    this.rngContraste.addEventListener('input', onFiltroInput);
    this.rngSombras.addEventListener('input', onFiltroInput);

    // Interacción unificada: Pointer + Touch explícito con passive:false para que el celular nunca haga scroll al recortar
    this.cropCanvas.addEventListener('pointerdown', (e) => this._onStartDrag(e.clientX, e.clientY, e));
    window.addEventListener('pointermove', (e) => this._onMoveDrag(e.clientX, e.clientY, e));
    window.addEventListener('pointerup', () => { this.draggingCorner = -1; });
    window.addEventListener('pointercancel', () => { this.draggingCorner = -1; });

    this.cropCanvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        this._onStartDrag(e.touches[0].clientX, e.touches[0].clientY, e);
      }
    }, { passive: false });
    this.cropCanvas.addEventListener('touchmove', (e) => {
      if (this.draggingCorner !== -1 && e.touches.length === 1) {
        this._onMoveDrag(e.touches[0].clientX, e.touches[0].clientY, e);
      }
    }, { passive: false });
    this.cropCanvas.addEventListener('touchend', () => { this.draggingCorner = -1; });

    // Cerrar / Aceptar
    this.modalEl.querySelector('#edBtnCerrar').addEventListener('click', () => this.cerrar());
    this.modalEl.querySelector('#edBtnCancelar').addEventListener('click', () => this.cerrar());
    this.modalEl.querySelector('#edBtnPrevisualizar').addEventListener('click', () => {
      this.modoVista = 'resultado';
      this._actualizarVistaActiva();
    });
    this.modalEl.querySelector('#edBtnAceptar').addEventListener('click', () => this._aceptarEdicion());
  }

  async abrir(foto, indiceBase1) {
    this.fotoActual = foto;
    this.editState = JSON.parse(JSON.stringify(foto.editState || crearEstadoEdicionInicial()));
    this.modoVista = 'recorte';
    this.tituloEl.textContent = `Editor Fotográfico — Fotografía ${indiceBase1} (Original protegido)`;
    this.statusEl.textContent = 'Cargando fotografía original en alta resolución...';

    this.modalEl.classList.add('open');
    this.modalEl.setAttribute('aria-hidden', 'false');

    // Siempre partir del archivo ORIGINAL intacto en color
    this.imgOriginal = await cargarImagenDesdeDataUrl(foto.originalDataUrl);
    this._sincronizarControles();
    this._refrescarImagenRotada();
    this._actualizarVistaActiva();
    this.statusEl.textContent = 'Arrastre las 4 esquinas para encuadrar y corregir perspectiva. Pulse "Vista previa" antes de aceptar.';
  }

  cerrar() {
    this.modalEl.classList.remove('open');
    this.modalEl.setAttribute('aria-hidden', 'true');
    this.draggingCorner = -1;
  }

  _sincronizarEtiquetas() {
    this.lblAngulo.textContent = `${this.editState.anguloFino}°`;
    this.lblBrillo.textContent = `${this.editState.brillo}`;
    this.lblContraste.textContent = `${this.editState.contraste}`;
    this.lblSombras.textContent = `${this.editState.reduccionSombras}%`;
  }

  _sincronizarControles() {
    this.rngAngulo.value = String(this.editState.anguloFino);
    this.rngBrillo.value = String(this.editState.brillo);
    this.rngContraste.value = String(this.editState.contraste);
    this.rngSombras.value = String(this.editState.reduccionSombras);
    this._sincronizarEtiquetas();

    this.modalEl.querySelectorAll('.ed-mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.edmode === this.editState.modo);
    });
  }

  _refrescarImagenRotada() {
    if (!this.imgOriginal) return;
    // 800 px en la vista de edición mantiene fluidez de 60 FPS en celular; al aceptar se procesa a alta resolución
    this.rotCanvas = renderImagenRotada(this.imgOriginal, this.editState.rotacion90, this.editState.anguloFino, 800);
    this.cropCanvas.width = this.rotCanvas.width;
    this.cropCanvas.height = this.rotCanvas.height;
    this._dibujarCanvasRecorte();
    if (this.modoVista !== 'recorte') {
      this._generarResultadoPreview();
    }
  }

  _dibujarCanvasRecorte() {
    if (!this.rotCanvas) return;
    const ctx = this.cropCtx;
    const w = this.cropCanvas.width;
    const h = this.cropCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this.rotCanvas, 0, 0);

    // Cuadrícula guía sutil para enderezado
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((w * i) / 4, 0);
      ctx.lineTo((w * i) / 4, h);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, (h * i) / 4);
      ctx.lineTo(w, (h * i) / 4);
      ctx.stroke();
    }

    const pts = this.editState.esquinas.map((p) => ({ x: p.x * w, y: p.y * h }));

    // Oscurecer zona fuera del cuadrilátero seleccionado
    ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.closePath();
    ctx.fill('evenodd');

    // Perímetro del cuadrilátero de perspectiva
    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = Math.max(2.5, w * 0.004);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.stroke();

    // Manijas grandes y muy fáciles de agarrar con el dedo en celular
    const radio = Math.max(20, Math.min(34, w * 0.045));
    const etiquetas = ['1', '2', '3', '4'];
    pts.forEach((p, idx) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, radio, 0, Math.PI * 2);
      ctx.fillStyle = this.draggingCorner === idx ? '#f59e0b' : '#691c32';
      ctx.fill();
      ctx.lineWidth = Math.max(3, w * 0.006);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.round(radio * 0.92)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(etiquetas[idx], p.x, p.y);
    });
    ctx.restore();
  }

  _getCanvasCoordsFromClient(clientX, clientY) {
    const rect = this.cropCanvas.getBoundingClientRect();
    const scaleX = this.cropCanvas.width / Math.max(1, rect.width);
    const scaleY = this.cropCanvas.height / Math.max(1, rect.height);
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
      rect
    };
  }

  _onStartDrag(clientX, clientY, e) {
    if (this.modoVista !== 'recorte' || !this.rotCanvas) return;
    const { rect } = this._getCanvasCoordsFromClient(clientX, clientY);
    // Medir cercanía en píxeles CSS reales en pantalla (52 px táctiles) para que funcione perfecto en cualquier celular
    const touchRadiusPx = 52;
    let bestIdx = -1;
    let bestDist = Infinity;

    this.editState.esquinas.forEach((p, idx) => {
      const sx = rect.left + p.x * rect.width;
      const sy = rect.top + p.y * rect.height;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < touchRadiusPx && d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });

    if (bestIdx !== -1) {
      this.draggingCorner = bestIdx;
      if (e.pointerId !== undefined) this.cropCanvas.setPointerCapture?.(e.pointerId);
      e.preventDefault();
      this._dibujarCanvasRecorte();
    }
  }

  _onMoveDrag(clientX, clientY, e) {
    if (this.draggingCorner === -1 || !this.rotCanvas) return;
    const pos = this._getCanvasCoordsFromClient(clientX, clientY);
    const nx = Math.max(0.0, Math.min(1.0, pos.x / this.cropCanvas.width));
    const ny = Math.max(0.0, Math.min(1.0, pos.y / this.cropCanvas.height));
    this.editState.esquinas[this.draggingCorner] = { x: nx, y: ny };
    e.preventDefault();
    this._dibujarCanvasRecorte();
  }

  _actualizarVistaActiva() {
    this.modalEl.querySelectorAll('.ed-view-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.edview === this.modoVista);
    });
    this.paneRecorte.style.display = this.modoVista === 'recorte' ? 'block' : 'none';
    this.paneResultado.style.display = this.modoVista === 'resultado' ? 'block' : 'none';
    this.paneComparar.style.display = this.modoVista === 'comparar' ? 'grid' : 'none';

    if (this.modoVista !== 'recorte') {
      this._generarResultadoPreview();
    }
  }

  _generarResultadoPreview() {
    if (!this.imgOriginal) return;
    try {
      this.statusEl.textContent = 'Procesando corrección de perspectiva y mejora de legibilidad...';
      const res = procesarImagenCompleta(this.imgOriginal, this.editState, 1100);
      this.ultimoResultadoDataUrl = res.dataUrl;
      this.previewImg.src = res.dataUrl;
      this.compareOrigImg.src = this.fotoActual.originalDataUrl;
      this.compareProcImg.src = res.dataUrl;
      this.statusEl.textContent = `Vista previa lista (${res.width}×${res.height} px · modo: ${this.editState.modo}). Original en color permanece intacto.`;
    } catch (err) {
      this.statusEl.textContent = `⚠️ ${err.message}`;
    }
  }

  _aceptarEdicion() {
    if (!this.imgOriginal) return;
    try {
      this.statusEl.textContent = 'Generando versión procesada en alta resolución para impresión Carta...';
      const resAlta = procesarImagenCompleta(this.imgOriginal, this.editState, 1800);
      this.onAccept({
        processedDataUrl: resAlta.dataUrl,
        editState: JSON.parse(JSON.stringify(this.editState)),
        width: resAlta.width,
        height: resAlta.height
      });
      this.cerrar();
    } catch (err) {
      this.statusEl.textContent = `⚠️ ${err.message}`;
    }
  }
}
