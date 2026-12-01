// Editor fotográfico no destructivo 100% local en navegador (HTML5 Canvas + Homografía 3x3)
// Funciones incluidas:
//   - Recorte manual y corrección de perspectiva de 4 puntos (deformación trapezoidal)
//   - Rotación rápida (-90° / +90° / 180°) y enderezado fino (-15° a +15°)
//   - Mejora de iluminación, contraste, reducción de sombras (normalización por fondo suavizado)
//   - Escala de grises y modo Documento Escaneado (apariencia de escáner nítido)
//   - Regla inmutable: siempre parte del original en color sin modificarlo ni sobrescribirlo.

/**
 * Resuelve un sistema lineal Ax = b mediante eliminación gaussiana con pivoteo parcial.
 */
function resolverSistemaLineal(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
    }
    if (Math.abs(M[maxRow][col]) < 1e-12) {
      throw new Error('Los 4 puntos seleccionados son colineales; ajuste las esquinas.');
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Calcula la matriz de homografía 3x3 que transforma 4 puntos destino (rectángulo)
 * a 4 puntos origen (cuadrilátero/trapezoide del documento) para mapeo inverso sin huecos.
 * Orden de puntos: [topLeft, topRight, bottomRight, bottomLeft] en coordenadas {x, y}.
 */
export function calcularHomografiaInversa(dstPts, srcPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const x = dstPts[i].x;
    const y = dstPts[i].y;
    const u = srcPts[i].x;
    const v = srcPts[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = resolverSistemaLineal(A, b);
  return [
    h[0], h[1], h[2],
    h[3], h[4], h[5],
    h[6], h[7], 1
  ];
}

export function aplicarHomografiaPunto(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w
  };
}

export function crearEstadoEdicionInicial() {
  return {
    rotacion90: 0,        // 0, 90, 180, 270
    anguloFino: 0,        // -15 a +15 grados
    // 4 esquinas normalizadas (0..1) sobre la imagen ya rotada: TL, TR, BR, BL
    esquinas: [
      { x: 0.02, y: 0.02 },
      { x: 0.98, y: 0.02 },
      { x: 0.98, y: 0.98 },
      { x: 0.02, y: 0.98 }
    ],
    brillo: 0,            // -50 a +50
    contraste: 10,        // -50 a +80
    reduccionSombras: 35, // 0 a 100
    modo: 'escaneado'     // 'color' | 'grises' | 'escaneado'
  };
}

export function cargarImagenDesdeDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo cargar la imagen.'));
    img.src = dataUrl;
  });
}

/**
 * Paso 1: Rota la imagen original (múltiplos de 90° + ángulo fino opcional) sin alterar el original.
 */
export function renderImagenRotada(img, rotacion90 = 0, anguloFino = 0, maxDim = 1800) {
  const rot = ((rotacion90 % 360) + 360) % 360;
  const swap = rot === 90 || rot === 270;
  const baseW = swap ? img.naturalHeight : img.naturalWidth;
  const baseH = swap ? img.naturalWidth : img.naturalHeight;

  const scale = Math.min(1, maxDim / Math.max(baseW, baseH));
  const w = Math.max(1, Math.round(baseW * scale));
  const h = Math.max(1, Math.round(baseH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(((rot + anguloFino) * Math.PI) / 180);
  const drawW = Math.round(img.naturalWidth * scale);
  const drawH = Math.round(img.naturalHeight * scale);
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
  return canvas;
}

/**
 * Paso 2: Aplica corrección de perspectiva de 4 puntos (homografía con interpolación bilineal)
 * y luego aplica reducción de sombras, brillo/contraste y modo color/grises/escaneado.
 */
export function procesarImagenCompleta(img, editState, maxSalida = 1600) {
  const rotCanvas = renderImagenRotada(img, editState.rotacion90, editState.anguloFino, maxSalida);
  const srcW = rotCanvas.width;
  const srcH = rotCanvas.height;
  const srcCtx = rotCanvas.getContext('2d', { willReadFrequently: true });
  const srcImgData = srcCtx.getImageData(0, 0, srcW, srcH);
  const src = srcImgData.data;

  // Convertir esquinas normalizadas (0..1) a píxeles
  const pts = editState.esquinas.map((p) => ({
    x: Math.max(0, Math.min(srcW - 1, p.x * srcW)),
    y: Math.max(0, Math.min(srcH - 1, p.y * srcH))
  }));

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const widthTop = dist(pts[0], pts[1]);
  const widthBot = dist(pts[3], pts[2]);
  const heightLeft = dist(pts[0], pts[3]);
  const heightRight = dist(pts[1], pts[2]);

  let outW = Math.max(80, Math.round(Math.max(widthTop, widthBot)));
  let outH = Math.max(80, Math.round(Math.max(heightLeft, heightRight)));
  const outScale = Math.min(1, maxSalida / Math.max(outW, outH));
  outW = Math.round(outW * outScale);
  outH = Math.round(outH * outScale);

  const dstPts = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 }
  ];

  const H = calcularHomografiaInversa(dstPts, pts);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  const outImgData = outCtx.createImageData(outW, outH);
  const dst = outImgData.data;

  // Remuestreo bilineal proyectivo
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;
      const idx = (y * outW + x) * 4;

      if (sx < 0 || sy < 0 || sx >= srcW - 1 || sy >= srcH - 1) {
        dst[idx] = 255;
        dst[idx + 1] = 255;
        dst[idx + 2] = 255;
        dst[idx + 3] = 255;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const dx = sx - x0;
      const dy = sy - y0;
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      const w00 = (1 - dx) * (1 - dy);
      const w10 = dx * (1 - dy);
      const w01 = (1 - dx) * dy;
      const w11 = dx * dy;

      dst[idx] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      dst[idx + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      dst[idx + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImgData, 0, 0);

  // Paso 3: Reducción de sombras (estimación rápida de fondo suavizado en baja resolución)
  const shadowStrength = Math.max(0, Math.min(100, Number(editState.reduccionSombras) || 0)) / 100;
  let bgData = null;
  if (shadowStrength > 0.02) {
    const bgCanvas = document.createElement('canvas');
    const bgW = Math.max(16, Math.round(outW / 24));
    const bgH = Math.max(16, Math.round(outH / 24));
    bgCanvas.width = bgW;
    bgCanvas.height = bgH;
    const bgCtx = bgCanvas.getContext('2d');
    bgCtx.filter = 'blur(3px)';
    bgCtx.drawImage(outCanvas, 0, 0, bgW, bgH);

    // Re-escalar el fondo suavizado al tamaño de salida
    const fullBg = document.createElement('canvas');
    fullBg.width = outW;
    fullBg.height = outH;
    const fullBgCtx = fullBg.getContext('2d', { willReadFrequently: true });
    fullBgCtx.imageSmoothingEnabled = true;
    fullBgCtx.drawImage(bgCanvas, 0, 0, outW, outH);
    bgData = fullBgCtx.getImageData(0, 0, outW, outH).data;
  }

  // Paso 4: Ajustes de brillo, contraste, escala de grises y modo Documento Escaneado
  const finalImg = outCtx.getImageData(0, 0, outW, outH);
  const d = finalImg.data;
  const brillo = (Number(editState.brillo) || 0) * 2.2;
  const cVal = Number(editState.contraste) || 0;
  const contrastFactor = (259 * (cVal * 1.8 + 255)) / (255 * (259 - cVal * 1.8));
  const modo = editState.modo || 'escaneado';

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    // Normalización adaptativa de iluminación / reducción de sombras
    if (bgData) {
      const bgLum = Math.max(45, 0.299 * bgData[i] + 0.587 * bgData[i + 1] + 0.114 * bgData[i + 2]);
      const gain = Math.min(2.6, 245 / bgLum);
      const blend = 1 + (gain - 1) * shadowStrength;
      r = Math.min(255, r * blend);
      g = Math.min(255, g * blend);
      b = Math.min(255, b * blend);
    }

    if (modo === 'grises' || modo === 'escaneado') {
      let gray = 0.299 * r + 0.587 * g + 0.114 * b;
      gray = contrastFactor * (gray - 128) + 128 + brillo;
      if (modo === 'escaneado') {
        // Realce de documento escaneado: limpia fondo claro a blanco puro preservando tinta y lápiz
        gray = (gray - 128) * 1.32 + 134;
        if (gray > 218) gray = 255;
        else if (gray < 32) gray = Math.max(0, gray * 0.7);
      }
      gray = Math.max(0, Math.min(255, gray));
      d[i] = d[i + 1] = d[i + 2] = gray;
    } else {
      d[i] = Math.max(0, Math.min(255, contrastFactor * (r - 128) + 128 + brillo));
      d[i + 1] = Math.max(0, Math.min(255, contrastFactor * (g - 128) + 128 + brillo));
      d[i + 2] = Math.max(0, Math.min(255, contrastFactor * (b - 128) + 128 + brillo));
    }
  }

  outCtx.putImageData(finalImg, 0, 0);
  return {
    canvas: outCanvas,
    dataUrl: outCanvas.toDataURL('image/jpeg', 0.90),
    width: outW,
    height: outH
  };
}
