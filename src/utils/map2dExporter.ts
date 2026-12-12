import { jsPDF } from 'jspdf';
import { BASEMAP_SPECS, BasemapType } from '../config/basemaps';
import {
  AnpRecord,
  CATEGORY_META,
  CONABIO_METADATA,
  formatDms,
  formatHectares,
  haversineKm,
} from '../types/anp';
import { AnpGeoJsonCollection } from './spatialIndex';
import {
  buildDiscontinuousHypsometricBands,
  ContourIntervalMeters,
  ContourSegmentBuffer,
  ExtractedContours,
  HypsometricBand,
  latToMercY,
  lngToMercX,
  mercXToLng,
  mercYToLat,
  sampleElevationAtUv,
  Terrain3DData,
} from './terrain3dBuilder';
import { ExportCancelledError, ExportProgress, triggerBlobDownload } from './anpDocumentGenerator';

export type Map2DExportFormat = 'png' | 'pdf';

export interface Map2DViewportBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface ExportAnp2DMapOptions {
  anp: AnpRecord;
  format: Map2DExportFormat;
  viewportBounds: Map2DViewportBounds;
  basemap: BasemapType;
  geoData: AnpGeoJsonCollection | null;
  showPolygon: boolean;
  fillOpacity: number;
  showGraticule: boolean;
  contourInterval: ContourIntervalMeters;
  showHypsometric: boolean;
  demData: Terrain3DData | null;
  extractedContours: ExtractedContours | null;
  measurePoints: Array<[number, number]>;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

// True 300 DPI Landscape Letter dimensions (11 x 8.5 in = 279.4 x 215.9 mm)
const PAGE_W_PX = 3300;
const PAGE_H_PX = 2550;
const PAGE_W_MM = 279.4;
const PAGE_H_MM = 215.9;
const PIXELS_PER_METER_300DPI = 11811; // 300 / 0.0254

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ExportCancelledError();
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function formatElev(value: number): string {
  return new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(Math.round(value));
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 16;
  const g = parseInt(clean.slice(2, 4), 16) || 120;
  const b = parseInt(clean.slice(4, 6), 16) || 80;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function pickGraticuleStep(degSpan: number): number {
  const target = Math.max(0.005, degSpan / 5);
  const steps = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5];
  for (const s of steps) {
    if (s >= target) return s;
  }
  return 5;
}

function formatGridDeg(value: number, isLat: boolean, step: number): string {
  const decimals = step < 0.05 ? 3 : step < 0.5 ? 2 : step < 1 ? 1 : 0;
  const dir = isLat ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'O';
  return `${Math.abs(value).toFixed(decimals)}° ${dir}`;
}

function pickScaleBarKm(maxKm: number): number {
  const nice = [
    0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000,
  ];
  let chosen = nice[0];
  for (const v of nice) {
    if (v <= maxKm) chosen = v;
  }
  return chosen;
}

/**
 * Injects an authentic PNG `pHYs` metadata chunk (11811 px/m = 300 DPI) into a PNG Blob
 * so desktop GIS, layout, and print tools read the file at true 300 DPI natively.
 */
function injectPng300DpiMetadata(pngBytes: Uint8Array): Uint8Array {
  // Verify PNG signature (8 bytes) + IHDR chunk (4 len + 4 type + 13 data + 4 crc = 25 bytes)
  if (pngBytes.length < 33) return pngBytes;

  // Build CRC32 table
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (data: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
      c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  // pHYs chunk: length(4)=9, type(4)="pHYs", ppuX(4), ppuY(4), unit(1)=1 (meter), crc(4)
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9, false);
  chunk[4] = 0x70; // p
  chunk[5] = 0x48; // H
  chunk[6] = 0x59; // Y
  chunk[7] = 0x73; // s
  view.setUint32(8, PIXELS_PER_METER_300DPI, false);
  view.setUint32(12, PIXELS_PER_METER_300DPI, false);
  chunk[16] = 1; // meters
  view.setUint32(17, crc32(chunk.subarray(4, 17)), false);

  const insertPos = 33; // Immediately after IHDR
  const out = new Uint8Array(pngBytes.length + chunk.length);
  out.set(pngBytes.subarray(0, insertPos), 0);
  out.set(chunk, insertPos);
  out.set(pngBytes.subarray(insertPos), insertPos + chunk.length);
  return out;
}

function loadCorsImage(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 8000
): Promise<HTMLImageElement | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;

    const finish = (res: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      img.onload = null;
      img.onerror = null;
      resolve(res);
    };

    const onAbort = () => finish(null);
    const timer = globalThis.setTimeout(() => finish(null), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function drawNorthArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.save();
  // Clean white circular backing
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 14, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#334155';
  ctx.stroke();

  // Left half (dark slate)
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx - radius * 0.42, cy + radius * 0.65);
  ctx.lineTo(cx, cy + radius * 0.34);
  ctx.closePath();
  ctx.fillStyle = '#0f172a';
  ctx.fill();

  // Right half (white with dark border)
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx + radius * 0.42, cy + radius * 0.65);
  ctx.lineTo(cx, cy + radius * 0.34);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  // "N" label above
  ctx.font = '700 28px "IBM Plex Sans", sans-serif';
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('N', cx, cy - radius - 20);
  ctx.restore();
}

/**
 * Generates and downloads a true 300 DPI cartographic sheet (PNG or PDF) of the active
 * 2D viewer state including basemap, discontinuous hypsometric bands, labeled isolines,
 * official ANP polygon (with evenodd holes), WGS 84 coordinate frame, north arrow,
 * metric scale bar, and complete symbology panel.
 */
export async function exportAnp2DMap300Dpi(options: ExportAnp2DMapOptions): Promise<string> {
  const {
    anp,
    format,
    viewportBounds,
    basemap,
    geoData,
    showPolygon,
    fillOpacity,
    showGraticule,
    contourInterval,
    showHypsometric,
    demData,
    extractedContours,
    measurePoints,
    signal,
    onProgress,
  } = options;

  checkAbort(signal);
  onProgress?.({ percent: 6, stage: 'Preparando lienzo cartográfico a 300 DPI...' });
  await yieldToUi();

  const cat = CATEGORY_META[anp.catManejo] ?? CATEGORY_META.RB;
  const spec = BASEMAP_SPECS[basemap] ?? BASEMAP_SPECS.osm;

  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W_PX;
  canvas.height = PAGE_H_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No fue posible inicializar el lienzo 2D de alta resolución.');
  }

  // White paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_W_PX, PAGE_H_PX);

  // Page layout geometry (300 DPI px)
  const outerPad = 84;
  const headerH = 190;
  const footerH = 74;
  const sidebarW = 790;
  const colGap = 52;
  const coordMargin = 62; // Space around map neatline for WGS 84 coordinate tick labels

  const bodyTop = outerPad + headerH + 26;
  const bodyBottom = PAGE_H_PX - outerPad - footerH - 22;
  const bodyH = bodyBottom - bodyTop;

  const mapFrameX = outerPad + coordMargin;
  const mapFrameY = bodyTop + coordMargin;
  const mapFrameW = PAGE_W_PX - outerPad * 2 - sidebarW - colGap - coordMargin * 2;
  const mapFrameH = bodyH - coordMargin * 2;

  const sidebarX = PAGE_W_PX - outerPad - sidebarW;
  const sidebarY = bodyTop;
  const sidebarH = bodyH;

  // Compute aspect-matched Web Mercator extent covering the current 2D viewport without distortion
  const rawMercMinX = lngToMercX(viewportBounds.west);
  const rawMercMaxX = lngToMercX(viewportBounds.east);
  const rawMercMinY = latToMercY(viewportBounds.north);
  const rawMercMaxY = latToMercY(viewportBounds.south);
  const rawSpanX = Math.max(1e-5, rawMercMaxX - rawMercMinX);
  const rawSpanY = Math.max(1e-5, rawMercMaxY - rawMercMinY);
  const cxMerc = (rawMercMinX + rawMercMaxX) * 0.5;
  const cyMerc = (rawMercMinY + rawMercMaxY) * 0.5;

  const targetAspect = mapFrameW / mapFrameH;
  const currentAspect = rawSpanX / rawSpanY;
  let mercSpanX = rawSpanX;
  let mercSpanY = rawSpanY;
  if (currentAspect < targetAspect) {
    mercSpanX = rawSpanY * targetAspect;
  } else {
    mercSpanY = rawSpanX / targetAspect;
  }

  const mercMinX = clamp(cxMerc - mercSpanX * 0.5, 0.0001, 0.9999);
  const mercMaxX = clamp(cxMerc + mercSpanX * 0.5, 0.0001, 0.9999);
  const mercMinY = clamp(cyMerc - mercSpanY * 0.5, 0.0001, 0.9999);
  const mercMaxY = clamp(cyMerc + mercSpanY * 0.5, 0.0001, 0.9999);
  const effSpanX = mercMaxX - mercMinX;
  const effSpanY = mercMaxY - mercMinY;

  const mapWest = mercXToLng(mercMinX);
  const mapEast = mercXToLng(mercMaxX);
  const mapNorth = mercYToLat(mercMinY);
  const mapSouth = mercYToLat(mercMaxY);
  const centerLat = (mapNorth + mapSouth) * 0.5;

  const lngLatToMapPx = (lng: number, lat: number): [number, number] => [
    mapFrameX + ((lngToMercX(lng) - mercMinX) / effSpanX) * mapFrameW,
    mapFrameY + ((latToMercY(lat) - mercMinY) / effSpanY) * mapFrameH,
  ];

  // Outer institutional page border
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 3;
  ctx.strokeRect(outerPad - 24, outerPad - 24, PAGE_W_PX - (outerPad - 24) * 2, PAGE_H_PX - (outerPad - 24) * 2);

  // 1. HEADER BAR
  ctx.fillStyle = '#064e3b';
  ctx.fillRect(outerPad, outerPad, PAGE_W_PX - outerPad * 2, 12);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 24px "IBM Plex Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('ATLAS DE ÁREAS NATURALES PROTEGIDAS FEDERALES 2026 · VISOR CARTOGRÁFICO 2D', outerPad, outerPad + 28);

  ctx.fillStyle = '#020617';
  ctx.font = '800 50px "Plus Jakarta Sans", "IBM Plex Sans", sans-serif';
  const titleMaxW = PAGE_W_PX - outerPad * 2 - 520;
  let titleText = anp.nombre;
  while (ctx.measureText(titleText).width > titleMaxW && titleText.length > 12) {
    titleText = `${titleText.slice(0, -2)}…`;
  }
  ctx.fillText(titleText, outerPad, outerPad + 64);

  ctx.fillStyle = '#475569';
  ctx.font = '500 25px "IBM Plex Sans", sans-serif';
  ctx.fillText(
    `${cat.label} (${cat.code}) · Clave ${anp.idAnp} · ${anp.estados}`,
    outerPad,
    outerPad + 128
  );

  // Right-aligned metadata badge in header
  ctx.textAlign = 'right';
  ctx.fillStyle = '#065f46';
  ctx.font = '700 24px "IBM Plex Mono", monospace';
  ctx.fillText('300 DPI · WGS 84 (EPSG:4326)', PAGE_W_PX - outerPad, outerPad + 30);
  ctx.fillStyle = '#334155';
  ctx.font = '600 22px "IBM Plex Sans", sans-serif';
  ctx.fillText('R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA', PAGE_W_PX - outerPad, outerPad + 66);
  ctx.fillStyle = '#64748b';
  ctx.font = '500 20px "IBM Plex Mono", monospace';
  ctx.fillText(
    `Superficie decretada: ${formatHectares(anp.superficie, 2)} ha`,
    PAGE_W_PX - outerPad,
    outerPad + 100
  );

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(outerPad, outerPad + headerH);
  ctx.lineTo(PAGE_W_PX - outerPad, outerPad + headerH);
  ctx.stroke();

  // 2. CLIPPED MAP AREA: BASEMAP TILES (300 DPI)
  ctx.save();
  ctx.beginPath();
  ctx.rect(mapFrameX, mapFrameY, mapFrameW, mapFrameH);
  ctx.clip();

  ctx.fillStyle = basemap === 'none' ? '#ffffff' : '#e2e8f0';
  ctx.fillRect(mapFrameX, mapFrameY, mapFrameW, mapFrameH);

  if (basemap !== 'none' && spec.exportLayers.length > 0) {
    onProgress?.({ percent: 18, stage: 'Descargando teselas cartográficas en alta resolución...' });
    await yieldToUi();

    const maxLayerZoom = spec.exportLayers.reduce((acc, l) => Math.min(acc, l.maxZoom), 17);
    // Pick zoom targeting ~8–10 tiles across the 2100px map frame
    let tileZoom = clamp(Math.round(Math.log2(9.0 / Math.max(effSpanX, effSpanY))), 4, maxLayerZoom);
    while (tileZoom > 4) {
      const n = 2 ** tileZoom;
      const cols = Math.floor(mercMaxX * n) - Math.floor(mercMinX * n) + 1;
      const rows = Math.floor(mercMaxY * n) - Math.floor(mercMinY * n) + 1;
      if (cols <= 11 && rows <= 11) break;
      tileZoom -= 1;
    }

    const n = 2 ** tileZoom;
    const xMin = Math.max(0, Math.floor(mercMinX * n));
    const xMax = Math.min(n - 1, Math.floor(mercMaxX * n));
    const yMin = Math.max(0, Math.floor(mercMinY * n));
    const yMax = Math.min(n - 1, Math.floor(mercMaxY * n));

    const totalTiles = (xMax - xMin + 1) * (yMax - yMin + 1) * spec.exportLayers.length;
    let doneTiles = 0;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    for (let li = 0; li < spec.exportLayers.length; li++) {
      checkAbort(signal);
      const layer = spec.exportLayers[li];
      const coords: Array<{ tx: number; ty: number }> = [];
      for (let tx = xMin; tx <= xMax; tx++) {
        for (let ty = yMin; ty <= yMax; ty++) {
          coords.push({ tx, ty });
        }
      }

      let cursor = 0;
      const worker = async () => {
        while (cursor < coords.length) {
          checkAbort(signal);
          const { tx, ty } = coords[cursor++];
          const url = layer.urlTemplate
            .replace('{z}', String(tileZoom))
            .replace('{x}', String(tx))
            .replace('{y}', String(ty));

          let img = await loadCorsImage(url, signal);
          if (!img && li === 0 && spec.exportFallbackTemplate) {
            const fbUrl = spec.exportFallbackTemplate
              .replace('{z}', String(tileZoom))
              .replace('{x}', String(tx))
              .replace('{y}', String(ty));
            img = await loadCorsImage(fbUrl, signal);
          }

          doneTiles += 1;
          if (doneTiles % 6 === 0) {
            const pct = 18 + Math.round((doneTiles / Math.max(1, totalTiles)) * 34);
            onProgress?.({ percent: Math.min(52, pct), stage: 'Integrando mapa base a 300 DPI...' });
          }

          if (!img) continue;
          const dx = mapFrameX + ((tx / n - mercMinX) / effSpanX) * mapFrameW;
          const dy = mapFrameY + ((ty / n - mercMinY) / effSpanY) * mapFrameH;
          const dw = ((1 / n) / effSpanX) * mapFrameW;
          const dh = ((1 / n) / effSpanY) * mapFrameH;
          ctx.drawImage(img, dx - 0.5, dy - 0.5, dw + 1, dh + 1);
        }
      };

      const workers = Array.from({ length: Math.min(10, coords.length) }, () => worker());
      await Promise.all(workers);
    }
  }

  checkAbort(signal);
  onProgress?.({ percent: 58, stage: 'Renderizando bandas hipsométricas y polígono oficial...' });
  await yieldToUi();

  // 3. DISCONTINUOUS HYPSOMETRIC RASTER OVERLAY (native crisp resolution)
  const hypsometricInterval: Exclude<ContourIntervalMeters, 0> =
    contourInterval !== 0 ? contourInterval : 200;
  let hypsometricBands: HypsometricBand[] = [];

  if (showHypsometric && demData && demData.stats.demSource !== 'flat-fallback') {
    hypsometricBands = buildDiscontinuousHypsometricBands(
      demData.stats.minMeters,
      demData.stats.maxMeters,
      hypsometricInterval
    );

    const hypCanvas = document.createElement('canvas');
    const hypSize = 1024;
    hypCanvas.width = hypSize;
    hypCanvas.height = hypSize;
    const hCtx = hypCanvas.getContext('2d');
    if (hCtx) {
      const img = hCtx.createImageData(hypSize, hypSize);
      const buf = img.data;
      const firstBand = Math.floor(demData.stats.minMeters / hypsometricInterval) * hypsometricInterval;
      const bandColorLookup = new Map<number, [number, number, number]>();
      for (const b of hypsometricBands) {
        bandColorLookup.set(b.minMeters, b.rgb);
      }
      const maxBandKey = hypsometricBands[0]?.minMeters ?? firstBand;

      for (let y = 0; y < hypSize; y++) {
        const v = y / (hypSize - 1);
        for (let x = 0; x < hypSize; x++) {
          const u = x / (hypSize - 1);
          const elev = sampleElevationAtUv(demData, u, v);
          const key = clamp(
            Math.floor(elev / hypsometricInterval) * hypsometricInterval,
            firstBand,
            maxBandKey
          );
          const rgb = bandColorLookup.get(key) ?? [200, 200, 200];
          const idx = (y * hypSize + x) * 4;
          buf[idx] = rgb[0];
          buf[idx + 1] = rgb[1];
          buf[idx + 2] = rgb[2];
          buf[idx + 3] = 255;
        }
      }
      hCtx.putImageData(img, 0, 0);

      const dx = mapFrameX + ((demData.bounds.mercMinX - mercMinX) / effSpanX) * mapFrameW;
      const dy = mapFrameY + ((demData.bounds.mercMinY - mercMinY) / effSpanY) * mapFrameH;
      const dw = ((demData.bounds.mercMaxX - demData.bounds.mercMinX) / effSpanX) * mapFrameW;
      const dh = ((demData.bounds.mercMaxY - demData.bounds.mercMinY) / effSpanY) * mapFrameH;

      ctx.save();
      ctx.globalAlpha = basemap === 'none' ? 0.94 : 0.64;
      ctx.drawImage(hypCanvas, dx, dy, dw, dh);
      ctx.restore();
    }
    hypCanvas.width = 0;
    hypCanvas.height = 0;
  }

  // 4. WGS 84 GRATICULE INSIDE MAP
  const gratStep = pickGraticuleStep(Math.max(mapNorth - mapSouth, mapEast - mapWest));
  const isDarkSurface = !showHypsometric && (basemap === 'satellite' || basemap === 'hybrid');

  if (showGraticule) {
    ctx.save();
    ctx.strokeStyle = isDarkSurface ? 'rgba(248, 250, 252, 0.34)' : 'rgba(51, 65, 85, 0.24)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([10, 10]);

    const startLat = Math.ceil(mapSouth / gratStep) * gratStep;
    for (let lat = startLat; lat <= mapNorth; lat += gratStep) {
      const [, py] = lngLatToMapPx(mapWest, lat);
      ctx.beginPath();
      ctx.moveTo(mapFrameX, py);
      ctx.lineTo(mapFrameX + mapFrameW, py);
      ctx.stroke();
    }
    const startLng = Math.ceil(mapWest / gratStep) * gratStep;
    for (let lng = startLng; lng <= mapEast; lng += gratStep) {
      const [px] = lngLatToMapPx(lng, mapNorth);
      ctx.beginPath();
      ctx.moveTo(px, mapFrameY);
      ctx.lineTo(px, mapFrameY + mapFrameH);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. OFFICIAL ANP POLYGON (preserving ALL multipolygons & interior holes with evenodd)
  if (showPolygon && geoData) {
    const strokeHex = isDarkSurface ? '#fef08a' : cat.stroke;
    ctx.save();
    ctx.fillStyle = hexToRgba(cat.color, fillOpacity);
    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = 4.8;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (const feature of geoData.features) {
      const geom = feature.geometry;
      if (!geom) continue;
      const polys = geom.type === 'MultiPolygon' ? geom.coordinates : [geom.coordinates];
      for (const poly of polys) {
        if (!poly.length) continue;
        ctx.beginPath();
        for (const ring of poly) {
          if (ring.length < 3) continue;
          const [x0, y0] = lngLatToMapPx(ring[0][0], ring[0][1]);
          ctx.moveTo(x0, y0);
          for (let i = 1; i < ring.length; i++) {
            const [xi, yi] = lngLatToMapPx(ring[i][0], ring[i][1]);
            ctx.lineTo(xi, yi);
          }
          ctx.closePath();
        }
        if (fillOpacity > 0) ctx.fill('evenodd');
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  checkAbort(signal);
  onProgress?.({ percent: 72, stage: 'Trazando isolíneas vectoriales y etiquetas de altitud...' });
  await yieldToUi();

  // 6. VECTOR ELEVATION ISOLINES + DECLUTTERED ALTITUDE LABELS (300 DPI)
  if (extractedContours && demData) {
    const { worldWidth, worldDepth, bounds } = demData;
    const dSpanX = bounds.mercMaxX - bounds.mercMinX;
    const dSpanY = bounds.mercMaxY - bounds.mercMinY;

    const worldToMapPx = (wx: number, wz: number): [number, number] => {
      const mx = bounds.mercMinX + (wx / worldWidth + 0.5) * dSpanX;
      const my = bounds.mercMinY + (wz / worldDepth + 0.5) * dSpanY;
      return [
        mapFrameX + ((mx - mercMinX) / effSpanX) * mapFrameW,
        mapFrameY + ((my - mercMinY) / effSpanY) * mapFrameH,
      ];
    };

    const drawContourBuf = (
      buf: ContourSegmentBuffer,
      strokeColor: string,
      lineWidth: number,
      alpha: number
    ) => {
      const count = buf.elev.length;
      if (count === 0) return;
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const src = i * 4;
        const [x0, y0] = worldToMapPx(buf.xz[src], buf.xz[src + 1]);
        const [x1, y1] = worldToMapPx(buf.xz[src + 2], buf.xz[src + 3]);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
      ctx.restore();
    };

    drawContourBuf(
      extractedContours.minor,
      isDarkSurface ? '#f8fafc' : '#78350f',
      1.6,
      isDarkSurface ? 0.52 : 0.48
    );
    drawContourBuf(
      extractedContours.major,
      isDarkSurface ? '#fde68a' : '#451a03',
      3.1,
      isDarkSurface ? 0.92 : 0.88
    );
    drawContourBuf(extractedContours.bathymetry, '#0369a1', 2.0, 0.7);

    // Draw crisp, non-overlapping altitude labels within the exported frame
    const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
    ctx.save();
    ctx.font = '700 22px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const marginIn = 70;
    for (const lbl of extractedContours.labels) {
      const [px, py] = worldToMapPx(lbl.x, lbl.z);
      if (
        px < mapFrameX + marginIn ||
        px > mapFrameX + mapFrameW - marginIn ||
        py < mapFrameY + marginIn ||
        py > mapFrameY + mapFrameH - marginIn
      ) {
        continue;
      }

      const text = `${formatElev(lbl.elev)} m`;
      const tw = ctx.measureText(text).width;
      const bw = tw + 22;
      const bh = 34;

      const overlaps = placedBoxes.some(
        (b) => Math.abs(b.x - px) < (b.w + bw) * 0.65 && Math.abs(b.y - py) < (b.h + bh) * 0.75
      );
      if (overlaps) continue;
      placedBoxes.push({ x: px, y: py, w: bw, h: bh });

      ctx.fillStyle = lbl.isBathymetry
        ? 'rgba(12, 74, 110, 0.88)'
        : isDarkSurface
          ? 'rgba(15, 23, 42, 0.84)'
          : 'rgba(255, 255, 255, 0.92)';
      ctx.strokeStyle = lbl.isBathymetry
        ? 'rgba(125, 211, 252, 0.8)'
        : isDarkSurface
          ? 'rgba(253, 230, 138, 0.8)'
          : 'rgba(120, 53, 15, 0.55)';
      ctx.lineWidth = 2;
      ctx.fillRect(px - bw / 2, py - bh / 2, bw, bh);
      ctx.strokeRect(px - bw / 2, py - bh / 2, bw, bh);

      ctx.fillStyle = lbl.isBathymetry
        ? '#e0f2fe'
        : isDarkSurface
          ? '#fef3c7'
          : '#451a03';
      ctx.fillText(text, px, py + 1);
    }
    ctx.restore();
  }

  // 7. GEODESIC MEASUREMENT POLYLINE (if user measured on map)
  let totalMeasureKm = 0;
  if (measurePoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 5;
    ctx.setLineDash([16, 10]);
    ctx.beginPath();
    measurePoints.forEach((pt, idx) => {
      const [px, py] = lngLatToMapPx(pt[1], pt[0]);
      if (idx === 0) ctx.moveTo(px, py);
      else {
        ctx.lineTo(px, py);
        totalMeasureKm += haversineKm(
          measurePoints[idx - 1][0],
          measurePoints[idx - 1][1],
          pt[0],
          pt[1]
        );
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);

    measurePoints.forEach((pt) => {
      const [px, py] = lngLatToMapPx(pt[1], pt[0]);
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      ctx.fillStyle = '#dc2626';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    });
    ctx.restore();
  }

  // North Arrow & Metric Scale Bar inside map frame
  drawNorthArrow(ctx, mapFrameX + mapFrameW - 86, mapFrameY + 108, 42);

  // Metric Graphic Scale Bar (bottom-left inside map)
  const mapGroundWidthKm = haversineKm(centerLat, mapWest, centerLat, mapEast);
  const scaleKm = pickScaleBarKm(mapGroundWidthKm * 0.24);
  const scalePx = (scaleKm / Math.max(0.001, mapGroundWidthKm)) * mapFrameW;
  const approxScaleDenom = Math.round((mapGroundWidthKm * 1000) / ((mapFrameW / 300) * 0.0254));

  const sbX = mapFrameX + 40;
  const sbY = mapFrameY + mapFrameH - 76;
  const sbBoxW = Math.max(scalePx + 96, 320);

  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.fillRect(sbX - 18, sbY - 46, sbBoxW, 96);
  ctx.strokeRect(sbX - 18, sbY - 46, sbBoxW, 96);

  ctx.font = '700 21px "IBM Plex Mono", monospace';
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(
    `Escala aprox. 1 : ${new Intl.NumberFormat('es-MX').format(approxScaleDenom)}`,
    sbX,
    sbY - 34
  );

  // 4 alternating segments
  const segCount = 4;
  const segW = scalePx / segCount;
  for (let i = 0; i < segCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#0f172a' : '#ffffff';
    ctx.fillRect(sbX + i * segW, sbY, segW, 14);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.strokeRect(sbX + i * segW, sbY, segW, 14);
  }
  ctx.font = '600 19px "IBM Plex Mono", monospace';
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.fillText('0', sbX, sbY + 20);
  ctx.textAlign = 'right';
  const scaleLabel = scaleKm >= 1 ? `${scaleKm} km` : `${Math.round(scaleKm * 1000)} m`;
  ctx.fillText(scaleLabel, sbX + scalePx + 14, sbY + 20);
  ctx.restore();

  // End map clip
  ctx.restore();

  // 8. NEATLINE FRAME & EXTERNAL WGS 84 COORDINATE TICKS
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 4;
  ctx.strokeRect(mapFrameX, mapFrameY, mapFrameW, mapFrameH);

  ctx.save();
  ctx.font = '600 20px "IBM Plex Mono", monospace';
  ctx.fillStyle = '#334155';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.5;

  const tickLatStart = Math.ceil(mapSouth / gratStep) * gratStep;
  for (let lat = tickLatStart; lat <= mapNorth; lat += gratStep) {
    const [, py] = lngLatToMapPx(mapWest, lat);
    if (py < mapFrameY + 20 || py > mapFrameY + mapFrameH - 20) continue;
    // Left tick + rotated label
    ctx.beginPath();
    ctx.moveTo(mapFrameX - 12, py);
    ctx.lineTo(mapFrameX, py);
    ctx.moveTo(mapFrameX + mapFrameW, py);
    ctx.lineTo(mapFrameX + mapFrameW + 12, py);
    ctx.stroke();

    ctx.save();
    ctx.translate(mapFrameX - 24, py);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatGridDeg(lat, true, gratStep), 0, 0);
    ctx.restore();
  }

  const tickLngStart = Math.ceil(mapWest / gratStep) * gratStep;
  for (let lng = tickLngStart; lng <= mapEast; lng += gratStep) {
    const [px] = lngLatToMapPx(lng, mapNorth);
    if (px < mapFrameX + 40 || px > mapFrameX + mapFrameW - 40) continue;
    ctx.beginPath();
    ctx.moveTo(px, mapFrameY - 12);
    ctx.lineTo(px, mapFrameY);
    ctx.moveTo(px, mapFrameY + mapFrameH);
    ctx.lineTo(px, mapFrameY + mapFrameH + 12);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatGridDeg(lng, false, gratStep), px, mapFrameY - 18);
    ctx.textBaseline = 'top';
    ctx.fillText(formatGridDeg(lng, false, gratStep), px, mapFrameY + mapFrameH + 18);
  }
  ctx.restore();

  checkAbort(signal);
  onProgress?.({ percent: 82, stage: 'Construyendo panel de simbología y metadatos...' });
  await yieldToUi();

  // 9. RIGHT SIDEBAR: COMPLETE SYMBOLOGY & METADATA PANEL
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(sidebarX, sidebarY, sidebarW, sidebarH);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 3;
  ctx.strokeRect(sidebarX, sidebarY, sidebarW, sidebarH);

  // Symbology Header
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(sidebarX, sidebarY, sidebarW, 66);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 26px "IBM Plex Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('SIMBOLOGÍA Y METADATOS', sidebarX + 30, sidebarY + 33);

  let sy = sidebarY + 96;
  const sx = sidebarX + 32;
  const sw = sidebarW - 64;

  const drawSectionHeading = (label: string) => {
    ctx.fillStyle = '#065f46';
    ctx.font = '700 21px "IBM Plex Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(label, sx, sy);
    sy += 30;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + sw, sy);
    ctx.stroke();
    sy += 16;
  };

  // 9a. ANP Polygon Symbology
  drawSectionHeading('ÁREA NATURAL PROTEGIDA');
  ctx.fillStyle = hexToRgba(cat.color, Math.max(0.25, fillOpacity));
  ctx.strokeStyle = cat.stroke;
  ctx.lineWidth = 4;
  ctx.fillRect(sx, sy + 2, 54, 34);
  ctx.strokeRect(sx, sy + 2, 54, 34);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 22px "IBM Plex Sans", sans-serif';
  ctx.fillText(`${cat.label} (${cat.code})`, sx + 72, sy);
  ctx.fillStyle = '#475569';
  ctx.font = '500 20px "IBM Plex Sans", sans-serif';
  ctx.fillText(`Polígono oficial CONABIO / CONANP`, sx + 72, sy + 28);
  sy += 74;

  // 9b. Elevation Isolines Symbology (when active)
  if (extractedContours) {
    drawSectionHeading(`ISOLÍNEAS DE ALTITUD (CADA ${extractedContours.interval} m)`);

    // Major contour sample
    ctx.strokeStyle = '#451a03';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(sx, sy + 14);
    ctx.lineTo(sx + 54, sy + 14);
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 21px "IBM Plex Sans", sans-serif';
    ctx.fillText(`Curva maestra (cada ${extractedContours.majorStep} m)`, sx + 72, sy);
    sy += 38;

    // Minor contour sample
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(sx, sy + 14);
    ctx.lineTo(sx + 54, sy + 14);
    ctx.stroke();
    ctx.fillStyle = '#334155';
    ctx.font = '500 20px "IBM Plex Sans", sans-serif';
    ctx.fillText(`Curva secundaria (cada ${extractedContours.interval} m)`, sx + 72, sy);
    sy += 38;

    if (extractedContours.bathymetry.elev.length > 0) {
      ctx.strokeStyle = '#0369a1';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy + 14);
      ctx.lineTo(sx + 54, sy + 14);
      ctx.stroke();
      ctx.fillStyle = '#0369a1';
      ctx.font = '500 20px "IBM Plex Sans", sans-serif';
      ctx.fillText('Isóbata batimétrica (< 0 m)', sx + 72, sy);
      sy += 38;
    }
    sy += 12;
  }

  // 9c. Discontinuous Hypsometric Ramp Symbology (when active)
  if (showHypsometric && hypsometricBands.length > 0) {
    drawSectionHeading(`RAMPA HIPSOMÉTRICA DISCONTINUA (${hypsometricInterval} m)`);

    // Automatically use 2 columns when there are many elevation classes so every band fits crisply
    const twoCols = hypsometricBands.length > 10;
    const maxBandsToShow = twoCols ? 28 : 10;
    const shownBands =
      hypsometricBands.length <= maxBandsToShow
        ? hypsometricBands
        : hypsometricBands.filter(
            (_, idx) =>
              idx === 0 ||
              idx === hypsometricBands.length - 1 ||
              idx % Math.ceil(hypsometricBands.length / maxBandsToShow) === 0
          );

    const rowH = twoCols ? 30 : 34;
    const colW = twoCols ? sw / 2 - 8 : sw;
    const rowsPerCol = twoCols ? Math.ceil(shownBands.length / 2) : shownBands.length;

    shownBands.forEach((band, idx) => {
      const col = twoCols && idx >= rowsPerCol ? 1 : 0;
      const row = twoCols && idx >= rowsPerCol ? idx - rowsPerCol : idx;
      const bx = sx + col * (colW + 16);
      const by = sy + row * rowH;

      ctx.fillStyle = band.hex;
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.fillRect(bx, by + 2, 34, 20);
      ctx.strokeRect(bx, by + 2, 34, 20);

      ctx.fillStyle = '#1e293b';
      ctx.font = '600 18px "IBM Plex Mono", monospace';
      ctx.fillText(
        `${formatElev(band.minMeters)} – ${formatElev(band.maxMeters)} m`,
        bx + 44,
        by + 2
      );
    });

    sy += rowsPerCol * rowH + 22;
  }

  // 9d. Reference Layers (Graticule / Measurement)
  if (showGraticule || totalMeasureKm > 0) {
    drawSectionHeading('CAPAS DE REFERENCIA');
    if (showGraticule) {
      ctx.save();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(sx, sy + 13);
      ctx.lineTo(sx + 54, sy + 13);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#334155';
      ctx.font = '500 20px "IBM Plex Sans", sans-serif';
      ctx.fillText(`Cuadrícula WGS 84 (cada ${gratStep}°)`, sx + 72, sy);
      sy += 36;
    }
    if (totalMeasureKm > 0) {
      ctx.save();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 3.5;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(sx, sy + 13);
      ctx.lineTo(sx + 54, sy + 13);
      ctx.stroke();
      ctx.restore();
      const distLabel =
        totalMeasureKm >= 1
          ? `${totalMeasureKm.toFixed(2)} km`
          : `${Math.round(totalMeasureKm * 1000)} m`;
      ctx.fillStyle = '#991b1b';
      ctx.font = '600 20px "IBM Plex Sans", sans-serif';
      ctx.fillText(`Medición geodésica: ${distLabel}`, sx + 72, sy);
      sy += 36;
    }
    sy += 12;
  }

  // 9e. Technical Metadata Block (anchored cleanly near bottom of sidebar if space permits)
  const metaStartY = Math.max(sy + 10, sidebarY + sidebarH - 430);
  sy = metaStartY;
  drawSectionHeading('FICHA CARTOGRÁFICA');

  const metaRows: Array<[string, string]> = [
    ['Entidad(es):', anp.estados],
    ['Dirección Regional:', anp.region],
    ['Superficie oficial:', `${formatHectares(anp.superficie, 2)} ha (${formatHectares(anp.superficie / 100, 2)} km²)`],
    ['Centroide (GMS):', `${formatDms(anp.centroid.lat, true)}, ${formatDms(anp.centroid.lng, false)}`],
    ['Mapa base:', spec.shortLabel],
    ...(demData && (extractedContours || showHypsometric)
      ? [
          [
            'Rango altitudinal:',
            `${formatElev(demData.stats.minMeters)} a ${formatElev(demData.stats.maxMeters)} m s.n.m.`,
          ] as [string, string],
        ]
      : []),
    ['Fuente vectorial:', `${CONABIO_METADATA.layerId} (CONABIO / CONANP)`],
  ];

  for (const [k, v] of metaRows) {
    if (sy > sidebarY + sidebarH - 44) break;
    ctx.fillStyle = '#475569';
    ctx.font = '700 18px "IBM Plex Sans", sans-serif';
    ctx.fillText(k, sx, sy);
    ctx.fillStyle = '#0f172a';
    ctx.font = '500 18px "IBM Plex Sans", sans-serif';
    const valX = sx + 215;
    const lines = wrapTextLines(ctx, v, sw - 215, 2);
    lines.forEach((ln, idx) => {
      ctx.fillText(ln, valX, sy + idx * 24);
    });
    sy += Math.max(30, lines.length * 24 + 8);
  }

  // 10. FOOTER BAR
  const footerY = PAGE_H_PX - outerPad - footerH;
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(outerPad, footerY);
  ctx.lineTo(PAGE_W_PX - outerPad, footerY);
  ctx.stroke();

  const today = new Date().toLocaleDateString('es-MX', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  ctx.fillStyle = '#475569';
  ctx.font = '500 20px "IBM Plex Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const demNote =
    extractedContours || showHypsometric
      ? ' · MDE: AWS Open Data (SRTM / Terrarium)'
      : '';
  ctx.fillText(
    `${spec.shortAttribution}${demNote} · Polígonos oficiales CONABIO / CONANP 2026`,
    outerPad,
    footerY + 38
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = '600 20px "IBM Plex Sans", sans-serif';
  ctx.fillText(
    `Generado el ${today} · R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA`,
    PAGE_W_PX - outerPad,
    footerY + 38
  );

  checkAbort(signal);
  onProgress?.({
    percent: 92,
    stage: format === 'pdf' ? 'Empaquetando PDF cartográfico a 300 DPI...' : 'Codificando PNG a 300 DPI...',
  });
  await yieldToUi();

  const safeName = anp.nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .slice(0, 42);
  const baseFilename = `${anp.idAnp}_${safeName}_Mapa2D_300DPI`;

  const rawPngBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  canvas.width = 0;
  canvas.height = 0;

  if (!rawPngBlob) {
    throw new Error('No fue posible codificar la imagen PNG a 300 DPI.');
  }
  checkAbort(signal);

  if (format === 'png') {
    const rawBuf = new Uint8Array(await rawPngBlob.arrayBuffer());
    const dpiPng = injectPng300DpiMetadata(rawBuf);
    const finalBlob = new Blob([new Uint8Array(dpiPng)], { type: 'image/png' });
    const filename = `${baseFilename}.png`;
    triggerBlobDownload(finalBlob, filename);
    onProgress?.({ percent: 100, stage: 'Mapa PNG (300 DPI) descargado.' });
    return filename;
  }

  // Embed exact 3300 x 2550 px PNG into Landscape Letter PDF (279.4 x 215.9 mm = exact 300 DPI)
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Error al preparar imagen para PDF.'));
    reader.readAsDataURL(rawPngBlob);
  });
  checkAbort(signal);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'letter',
    compress: true,
  });
  doc.setProperties({
    title: `Mapa 2D · ${anp.nombre} (${anp.idAnp})`,
    subject: 'Atlas de Áreas Naturales Protegidas Federales 2026',
    author: 'R. Gámez-Pastrana · Universidad Veracruzana',
    creator: 'Atlas ANP México 2026',
  });
  doc.addImage(dataUrl, 'PNG', 0, 0, PAGE_W_MM, PAGE_H_MM, undefined, 'FAST');

  const pdfBlob = doc.output('blob');
  const filename = `${baseFilename}.pdf`;
  triggerBlobDownload(pdfBlob, filename);
  onProgress?.({ percent: 100, stage: 'Mapa PDF (300 DPI) descargado.' });
  return filename;
}
