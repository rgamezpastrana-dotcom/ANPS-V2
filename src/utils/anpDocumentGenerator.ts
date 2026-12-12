import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AnpRecord,
  BASEMAP_LABELS,
  BasemapType,
  CATEGORY_META,
  CONABIO_METADATA,
  formatDateEs,
  formatDms,
  formatHectares,
} from '../types/anp';
import { BASEMAP_SPECS } from '../config/basemaps';
import { loadFullAnpGeoJson } from './spatialIndex';
import litePolygonsRaw from '../data/anpPolygonsLite.json';
import mexicoStatesRaw from '../data/mexicoStatesOutline.json';

export type PageFormatId = 'letter' | 'a4' | 'a3';
export type PageOrientation = 'portrait' | 'landscape';
export type RasterDpi = 96 | 150 | 300;
export type ExportBasemapMode = 'active' | 'white';

export interface PageFormatSpec {
  id: PageFormatId;
  label: string;
  widthMm: number;
  heightMm: number;
  jsPdfFormat: 'letter' | 'a4' | 'a3';
}

export const PAGE_FORMAT_SPECS: Record<PageFormatId, PageFormatSpec> = {
  letter: { id: 'letter', label: 'Carta (216 × 279 mm)', widthMm: 215.9, heightMm: 279.4, jsPdfFormat: 'letter' },
  a4: { id: 'a4', label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297, jsPdfFormat: 'a4' },
  a3: { id: 'a3', label: 'A3 (297 × 420 mm)', widthMm: 297, heightMm: 420, jsPdfFormat: 'a3' },
};

export interface ExportProgress {
  percent: number;
  stage: string;
}

export interface DocumentExportOptions {
  anp: AnpRecord;
  basemap: BasemapType;
  loadedGeoJson: unknown | null;
  pageFormat?: PageFormatId;
  orientation?: PageOrientation;
  dpi?: RasterDpi;
  basemapMode?: ExportBasemapMode;
  includeDetailMap?: boolean;
  includeMexicoLocator?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

export interface GeneratedDocumentResult {
  pdfBlob: Blob;
  filename: string;
  mapPngBlob: Blob | null;
  mapDataUrl: string | null;
  locatorDataUrl: string | null;
  scaleDenom: number | null;
  basemapAttribution: string;
  mapWarning: string | null;
  pageFormat: PageFormatId;
  orientation: PageOrientation;
  dpi: RasterDpi;
}

export interface GeneratedMapPngResult {
  blob: Blob;
  filename: string;
  scaleDenom: number;
  basemapAttribution: string;
  mapWarning: string | null;
}

const litePolygons = litePolygonsRaw as Record<
  string,
  { type: 'MultiPolygon'; coordinates: number[][][][] }
>;

interface MexicoStateOutline {
  name: string;
  rings: number[][][];
}

const mexicoStates = mexicoStatesRaw as MexicoStateOutline[];

interface GeoJsonGeometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: number[][][] | number[][][][];
}

interface GeoJsonFeatureCollection {
  type?: string;
  features?: Array<{ geometry?: GeoJsonGeometry }>;
}

const INSTITUTIONAL_TITLE = 'ATLAS DE ÁREAS NATURALES PROTEGIDAS FEDERALES 2026';
const AUTHOR_CREDIT = 'R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA';

export class ExportCancelledError extends Error {
  constructor() {
    super('Generación cancelada por el usuario.');
    this.name = 'ExportCancelledError';
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ExportCancelledError();
  }
}

/**
 * Yields control back to the browser event loop so the UI, progress indicator,
 * Cancel button, and Close button never freeze during heavy raster/PDF work.
 */
function yieldToMainThread(signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      if (signal?.aborted) {
        reject(new ExportCancelledError());
      } else {
        resolve();
      }
    }, 0);
    if (signal) {
      const onAbort = () => {
        globalThis.clearTimeout(timer);
        reject(new ExportCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  try {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore cleanup errors
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('No se pudo codificar la imagen del mapa.'));
    }, type);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('No se pudo leer la imagen generada.'));
    };
    reader.onerror = () => reject(new Error('Error al leer la imagen generada.'));
    reader.readAsDataURL(blob);
  });
}

function createSafeSlug(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 42);
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function normalizeStateKey(raw: string): string {
  const clean = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (clean.includes('baja califonia sur') || clean.includes('baja california sur')) {
    return 'baja california sur';
  }
  if (clean.includes('baja california')) return 'baja california';
  if (clean.includes('distrito federal') || clean.includes('ciudad de mexico')) {
    return 'ciudad de mexico';
  }
  if (clean === 'estado de mexico' || clean === 'mexico') return 'mexico';
  if (clean.startsWith('coahuila')) return 'coahuila';
  if (clean.startsWith('michoacan')) return 'michoacan';
  if (clean.startsWith('veracruz')) return 'veracruz';
  return clean;
}

// Web Mercator projection helpers
function lngToWorldX(lng: number, zoom: number): number {
  return ((lng + 180) / 360) * 256 * Math.pow(2, zoom);
}

function latToWorldY(lat: number, zoom: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return y * 256 * Math.pow(2, zoom);
}

function worldXToLng(worldX: number, zoom: number): number {
  return (worldX / (256 * Math.pow(2, zoom))) * 360 - 180;
}

function worldYToLat(worldY: number, zoom: number): number {
  const n = Math.PI - (2 * Math.PI * worldY) / (256 * Math.pow(2, zoom));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function computeBestZoomAndCenter(
  bbox: [number, number, number, number],
  logicalWidth: number,
  logicalHeight: number
): { centerLat: number; centerLng: number; zoom: number } {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  let chosenZoom = 5;
  for (let z = 14; z >= 4; z--) {
    const xMin = lngToWorldX(minLng, z);
    const xMax = lngToWorldX(maxLng, z);
    const yTop = latToWorldY(maxLat, z);
    const yBot = latToWorldY(minLat, z);
    const spanX = Math.abs(xMax - xMin);
    const spanY = Math.abs(yBot - yTop);
    if (spanX <= logicalWidth * 0.68 && spanY <= logicalHeight * 0.68) {
      chosenZoom = z;
      break;
    }
  }
  const cx = (lngToWorldX(minLng, chosenZoom) + lngToWorldX(maxLng, chosenZoom)) / 2;
  const cy = (latToWorldY(minLat, chosenZoom) + latToWorldY(maxLat, chosenZoom)) / 2;
  return {
    centerLat: worldYToLat(cy, chosenZoom),
    centerLng: worldXToLng(cx, chosenZoom),
    zoom: chosenZoom,
  };
}

function extractPolygons(loadedGeoJson: unknown, idAnp: string): number[][][][] {
  const fc = loadedGeoJson as GeoJsonFeatureCollection | null;
  if (fc?.features && fc.features.length > 0) {
    const polys: number[][][][] = [];
    for (const feat of fc.features) {
      const g = feat.geometry;
      if (!g) continue;
      if (g.type === 'MultiPolygon') {
        polys.push(...(g.coordinates as number[][][][]));
      } else if (g.type === 'Polygon') {
        polys.push(g.coordinates as number[][][]);
      }
    }
    if (polys.length > 0) return polys;
  }
  const lite = litePolygons[idAnp];
  return lite ? lite.coordinates : [];
}

/**
 * Loads full-resolution original CONABIO geometry (preserving all multipolygons and
 * interior holes) from static public/data/anp-full/ via import.meta.env.BASE_URL,
 * with automatic fallback to bundled overview polygons (100% GitHub Pages compatible).
 */
async function resolveAnpGeometry(
  idAnp: string,
  loadedGeoJson: unknown | null,
  signal?: AbortSignal
): Promise<number[][][][]> {
  if (loadedGeoJson) {
    const polys = extractPolygons(loadedGeoJson, idAnp);
    if (polys.length > 0) return polys;
  }

  throwIfAborted(signal);
  try {
    const fullFc = await loadFullAnpGeoJson(idAnp, signal);
    if (fullFc) {
      const polys = extractPolygons(fullFc, idAnp);
      if (polys.length > 0) return polys;
    }
  } catch {
    throwIfAborted(signal);
  }

  return extractPolygons(null, idAnp);
}

/**
 * Loads a CORS-authorized image with strict timeout and AbortSignal cancellation.
 * Returns null cleanly on timeout/error instead of hanging Promise.all.
 */
function loadCorsImageWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<HTMLImageElement | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;

    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      img.src = '';
      finish(null);
    };

    const timer = globalThis.setTimeout(() => {
      img.src = '';
      finish(null);
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

function fillTileTemplate(template: string, z: number, x: number, y: number): string {
  return template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
}

/**
 * Returns direct browser-accessible, CORS-authorized (Access-Control-Allow-Origin: *)
 * tile URLs from the open-source basemap catalog (zero API keys, GitHub Pages ready).
 */
function buildCorsTileUrls(
  basemap: BasemapType,
  z: number,
  x: number,
  y: number
): { urls: string[]; fallbackUrl: string | null; maxZoom: number; attribution: string } {
  const spec = BASEMAP_SPECS[basemap] ?? BASEMAP_SPECS.osm;
  const maxZoom = spec.exportLayers.reduce(
    (acc, l) => Math.min(acc, l.maxZoom),
    16
  );
  return {
    urls: spec.exportLayers.map((l) => fillTileTemplate(l.urlTemplate, z, x, y)),
    fallbackUrl: spec.exportFallbackTemplate
      ? fillTileTemplate(spec.exportFallbackTemplate, z, x, y)
      : null,
    maxZoom,
    attribution: spec.shortAttribution,
  };
}

/**
 * Renders a crisp, clean white cartographic backdrop with INEGI/CONABIO Mexican state
 * outlines and a WGS 84 coordinate graticule — works 100% offline with zero CORS risk.
 */
function drawWhiteCartographicBackdrop(
  ctx: CanvasRenderingContext2D,
  projectPoint: (lng: number, lat: number) => [number, number],
  mapWest: number,
  mapEast: number,
  mapSouth: number,
  mapNorth: number,
  canvasW: number,
  canvasH: number
): void {
  ctx.save();
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Subtle coordinate graticule
  const lonSpan = Math.max(0.1, mapEast - mapWest);
  const rawStep = lonSpan / 4;
  const niceSteps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5];
  const step = niceSteps.find((s) => s >= rawStep) ?? 5;

  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = Math.max(1, canvasW / 1100);
  const startLon = Math.ceil(mapWest / step) * step;
  for (let lon = startLon; lon <= mapEast; lon += step) {
    const [gx] = projectPoint(lon, (mapNorth + mapSouth) / 2);
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, canvasH);
    ctx.stroke();
  }
  const startLat = Math.ceil(mapSouth / step) * step;
  for (let lat = startLat; lat <= mapNorth; lat += step) {
    const [, gy] = projectPoint((mapWest + mapEast) / 2, lat);
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(canvasW, gy);
    ctx.stroke();
  }

  // Official CONABIO/INEGI state context outlines
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = Math.max(1.2, canvasW / 800);
  ctx.lineJoin = 'round';
  for (const st of mexicoStates) {
    for (const ring of st.rings) {
      ctx.beginPath();
      for (let i = 0; i < ring.length; i++) {
        const [px, py] = projectPoint(ring[i][0], ring[i][1]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function chooseNiceScaleKm(targetKm: number): number {
  const candidates = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
  let best = candidates[0];
  for (const c of candidates) {
    if (c <= targetKm * 1.15) best = c;
  }
  return best;
}

function drawNorthArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, uiScale: number): void {
  const r = 24 * uiScale;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.fill();
  ctx.lineWidth = 1.4 * uiScale;
  ctx.strokeStyle = '#334155';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx, cy - 15.5 * uiScale);
  ctx.lineTo(cx + 7.5 * uiScale, cy + 10 * uiScale);
  ctx.lineTo(cx, cy + 4.5 * uiScale);
  ctx.closePath();
  ctx.fillStyle = '#0f172a';
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(cx, cy - 15.5 * uiScale);
  ctx.lineTo(cx - 7.5 * uiScale, cy + 10 * uiScale);
  ctx.lineTo(cx, cy + 4.5 * uiScale);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1.2 * uiScale;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 ${Math.round(12 * uiScale)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('N', cx, cy + 20 * uiScale);
  ctx.restore();
}

function drawGraphicScaleBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  metersPerPixel: number,
  uiScale: number,
  dpi: RasterDpi
): { scaleDenom: number } {
  const targetPx = 190 * uiScale;
  const targetKm = (targetPx * metersPerPixel) / 1000;
  const barKm = chooseNiceScaleKm(targetKm);
  const barPx = (barKm * 1000) / metersPerPixel;

  ctx.save();
  const padX = 12 * uiScale;
  const boxW = Math.max(barPx + padX * 2, 120 * uiScale);
  const boxH = 40 * uiScale;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.3 * uiScale;
  ctx.strokeRect(x, y, boxW, boxH);

  const barX = x + padX;
  const barY = y + 22 * uiScale;
  const barH = 7.5 * uiScale;
  const half = barPx / 2;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(barX, barY, half, barH);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(barX + half, barY, half, barH);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.3 * uiScale;
  ctx.strokeRect(barX, barY, barPx, barH);

  ctx.fillStyle = '#0f172a';
  ctx.font = `600 ${Math.round(11 * uiScale)}px monospace`;
  ctx.textAlign = 'left';
  ctx.fillText('0', barX, y + 16 * uiScale);
  ctx.textAlign = 'center';
  ctx.fillText(
    barKm < 1 ? `${Math.round(barKm * 500)} m` : `${barKm / 2}`,
    barX + half,
    y + 16 * uiScale
  );
  ctx.textAlign = 'right';
  ctx.fillText(
    barKm < 1 ? `${Math.round(barKm * 1000)} m` : `${barKm} km`,
    barX + barPx,
    y + 16 * uiScale
  );
  ctx.restore();

  const metersPerPixelPaper = 0.0254 / dpi;
  const scaleDenom = Math.round(metersPerPixel / metersPerPixelPaper / 1000) * 1000;
  return { scaleDenom: Math.max(10000, scaleDenom) };
}

/**
 * Generates the detailed ANP map independently on an offscreen canvas using
 * CORS-authorized basemap tiles (GitHub Pages compatible) or clean white background,
 * then encodes to PNG Blob and explicitly releases canvas memory.
 */
async function renderDetailMapComponent(params: {
  anp: AnpRecord;
  polygons: number[][][][];
  basemap: BasemapType;
  basemapMode: ExportBasemapMode;
  widthMm: number;
  heightMm: number;
  dpi: RasterDpi;
  includeStandaloneFrame?: boolean;
  signal?: AbortSignal;
}): Promise<{
  blob: Blob;
  dataUrl: string;
  scaleDenom: number;
  mapWest: number;
  mapEast: number;
  mapNorth: number;
  mapSouth: number;
  basemapAttribution: string;
  mapWarning: string | null;
}> {
  const {
    anp,
    polygons,
    basemap,
    basemapMode,
    widthMm,
    heightMm,
    dpi,
    includeStandaloneFrame = false,
    signal,
  } = params;
  const cat = CATEGORY_META[anp.catManejo];

  // Compute native raster dimensions for requested DPI, capped safely at 2048px to protect browser RAM
  const rawW = Math.round((widthMm / 25.4) * dpi);
  const rawH = Math.round((heightMm / 25.4) * dpi);
  const clampFactor = Math.min(1, 2048 / Math.max(rawW, rawH));
  const canvasW = Math.max(420, Math.round(rawW * clampFactor));
  const canvasH = Math.max(300, Math.round(rawH * clampFactor));

  // Logical reference frame (640 × proportional height) for consistent zoom calculation
  const logicalW = 640;
  const logicalH = Math.round(logicalW * (canvasH / canvasW));
  const pixelScale = canvasW / logicalW;
  const uiScale = canvasW / 1200;

  const { centerLat, centerLng, zoom } = computeBestZoomAndCenter(anp.bbox, logicalW, logicalH);

  const centerWorldX = lngToWorldX(centerLng, zoom);
  const centerWorldY = latToWorldY(centerLat, zoom);
  const mapWest = worldXToLng(centerWorldX - logicalW / 2, zoom);
  const mapEast = worldXToLng(centerWorldX + logicalW / 2, zoom);
  const mapNorth = worldYToLat(centerWorldY - logicalH / 2, zoom);
  const mapSouth = worldYToLat(centerWorldY + logicalH / 2, zoom);

  const projectPoint = (lng: number, lat: number): [number, number] => [
    (lngToWorldX(lng, zoom) - centerWorldX) * pixelScale + canvasW / 2,
    (latToWorldY(lat, zoom) - centerWorldY) * pixelScale + canvasH / 2,
  ];

  let canvas: HTMLCanvasElement | null = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;

  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('No se pudo inicializar el lienzo del mapa.');
    }

    let basemapAttribution = 'Fondo cartográfico blanco (INEGI · CONABIO)';
    let mapWarning: string | null = null;
    let isDarkBasemap = false;

    if (basemapMode === 'white' || basemap === 'none') {
      drawWhiteCartographicBackdrop(
        ctx,
        projectPoint,
        mapWest,
        mapEast,
        mapSouth,
        mapNorth,
        canvasW,
        canvasH
      );
      basemapAttribution = BASEMAP_SPECS.none.shortAttribution;
    } else {
      // Draw CORS-authorized open-source basemap tiles directly in the browser (GitHub Pages ready)
      const metaSample = buildCorsTileUrls(basemap, zoom, 0, 0);
      const tileZoom = Math.min(
        metaSample.maxZoom,
        dpi >= 150 ? Math.min(16, zoom + 1) : zoom
      );
      const tileScaleFactor = Math.pow(2, zoom - tileZoom) * pixelScale;
      const tilePx = 256 * tileScaleFactor;

      const cwx = lngToWorldX(centerLng, tileZoom);
      const cwy = latToWorldY(centerLat, tileZoom);
      const halfWWorld = canvasW / 2 / tileScaleFactor;
      const halfHWorld = canvasH / 2 / tileScaleFactor;

      const minTx = Math.floor((cwx - halfWWorld) / 256);
      const maxTx = Math.floor((cwx + halfWWorld) / 256);
      const minTy = Math.floor((cwy - halfHWorld) / 256);
      const maxTy = Math.floor((cwy + halfHWorld) / 256);
      const maxIdx = Math.pow(2, tileZoom) - 1;

      const jobs: Array<{ tx: number; ty: number; dx: number; dy: number }> = [];
      for (let tx = minTx; tx <= maxTx; tx++) {
        for (let ty = minTy; ty <= maxTy; ty++) {
          if (ty < 0 || ty > maxIdx) continue;
          const wrappedX = ((tx % (maxIdx + 1)) + (maxIdx + 1)) % (maxIdx + 1);
          jobs.push({
            tx: wrappedX,
            ty,
            dx: (tx * 256 - cwx) * tileScaleFactor + canvasW / 2,
            dy: (ty * 256 - cwy) * tileScaleFactor + canvasH / 2,
          });
        }
      }

      isDarkBasemap = basemap === 'satellite' || basemap === 'hybrid';
      ctx.fillStyle = isDarkBasemap ? '#0c2236' : '#e8eff5';
      ctx.fillRect(0, 0, canvasW, canvasH);

      basemapAttribution = metaSample.attribution;
      const layerCount = metaSample.urls.length;
      let loadedTiles = 0;

      // Load tiles in bounded chunks of 8 to keep main thread fluid and responsive to cancellation
      const BATCH_SIZE = 8;
      for (let layerIdx = 0; layerIdx < layerCount; layerIdx++) {
        for (let start = 0; start < jobs.length; start += BATCH_SIZE) {
          throwIfAborted(signal);
          const batch = jobs.slice(start, start + BATCH_SIZE);
          const imgs = await Promise.all(
            batch.map(async (job) => {
              const info = buildCorsTileUrls(basemap, tileZoom, job.tx, job.ty);
              const primary = await loadCorsImageWithTimeout(info.urls[layerIdx], 4500, signal);
              if (primary) return primary;
              if (layerIdx === 0 && info.fallbackUrl) {
                return loadCorsImageWithTimeout(info.fallbackUrl, 4500, signal);
              }
              return null;
            })
          );
          throwIfAborted(signal);
          imgs.forEach((img, idx) => {
            if (!img) return;
            if (layerIdx === 0) loadedTiles++;
            const job = batch[idx];
            ctx.drawImage(img, job.dx, job.dy, tilePx + 0.6, tilePx + 0.6);
          });
          await yieldToMainThread(signal);
        }
      }

      if (loadedTiles === 0) {
        // Automatic clean fallback if external tiles are unreachable
        isDarkBasemap = false;
        drawWhiteCartographicBackdrop(
          ctx,
          projectPoint,
          mapWest,
          mapEast,
          mapSouth,
          mapNorth,
          canvasW,
          canvasH
        );
        basemapAttribution = 'Fondo cartográfico blanco (alternativa sin conexión de teselas)';
        mapWarning =
          'No fue posible descargar las teselas del mapa base; se utilizó un fondo cartográfico blanco autorizado.';
      }
    }

    await yieldToMainThread(signal);

    // Draw official CONABIO polygon(s)
    let minPx = Infinity;
    let maxPx = -Infinity;
    let minPy = Infinity;
    let maxPy = -Infinity;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const poly of polygons) {
      ctx.beginPath();
      for (const ring of poly) {
        for (let i = 0; i < ring.length; i++) {
          const [px, py] = projectPoint(ring[i][0], ring[i][1]);
          if (px < minPx) minPx = px;
          if (px > maxPx) maxPx = px;
          if (py < minPy) minPy = py;
          if (py > maxPy) maxPy = py;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.fillStyle = hexToRgba(cat.color, isDarkBasemap ? 0.36 : 0.28);
      ctx.fill('evenodd');

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = Math.max(2.6, 4.2 * uiScale);
      ctx.stroke();

      ctx.strokeStyle = cat.stroke;
      ctx.lineWidth = Math.max(1.5, 2.3 * uiScale);
      ctx.stroke();
    }
    ctx.restore();

    // Small polygon centroid indicator ring
    const spanPx = Math.max(maxPx - minPx, maxPy - minPy);
    const [centPx, centPy] = projectPoint(anp.centroid.lng, anp.centroid.lat);
    if (!Number.isFinite(spanPx) || spanPx < 24 * uiScale) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(centPx, centPy, 16 * uiScale, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fill();
      ctx.lineWidth = 2.6 * uiScale;
      ctx.strokeStyle = cat.stroke;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(centPx, centPy, 4.8 * uiScale, 0, Math.PI * 2);
      ctx.fillStyle = cat.color;
      ctx.fill();
      ctx.restore();
    }

    // North arrow + Graphic scale bar
    const metersPerPixel =
      (156543.03392 * Math.cos((centerLat * Math.PI) / 180)) / (Math.pow(2, zoom) * pixelScale);
    drawNorthArrow(ctx, canvasW - 38 * uiScale, 38 * uiScale, uiScale);
    const { scaleDenom } = drawGraphicScaleBar(
      ctx,
      16 * uiScale,
      16 * uiScale,
      metersPerPixel,
      uiScale,
      dpi
    );

    if (includeStandaloneFrame) {
      // Footer cartographic title & credit strip for standalone PNG map download
      const stripH = Math.round(42 * uiScale);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fillRect(0, canvasH - stripH, canvasW, stripH);
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(13 * uiScale)}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText(
        `${anp.nombre} (${cat.code} · ${anp.idAnp})`,
        14 * uiScale,
        canvasH - stripH + 17 * uiScale
      );
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `500 ${Math.round(10.5 * uiScale)}px monospace`;
      ctx.fillText(
        `WGS 84 · Escala aprox. 1:${scaleDenom.toLocaleString('es-MX')} · ${CONABIO_METADATA.layerId}`,
        14 * uiScale,
        canvasH - stripH + 33 * uiScale
      );
      ctx.textAlign = 'right';
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `600 ${Math.round(10.5 * uiScale)}px sans-serif`;
      ctx.fillText(
        AUTHOR_CREDIT,
        canvasW - 14 * uiScale,
        canvasH - stripH + 33 * uiScale
      );
    }

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = Math.max(1.5, 2 * uiScale);
    ctx.strokeRect(1, 1, canvasW - 2, canvasH - 2);

    await yieldToMainThread(signal);
    const blob = await canvasToBlob(canvas, 'image/png');
    const dataUrl = await blobToDataUrl(blob);

    return {
      blob,
      dataUrl,
      scaleDenom,
      mapWest,
      mapEast,
      mapNorth,
      mapSouth,
      basemapAttribution,
      mapWarning,
    };
  } finally {
    releaseCanvas(canvas);
    canvas = null;
  }
}

/**
 * Generates the official 32-state CONABIO/INEGI Mexico macro-locator map independently
 * at the requested DPI and immediately releases its backing canvas.
 */
async function renderMexicoLocatorComponent(params: {
  anp: AnpRecord;
  anpPolygons: number[][][][];
  dpi: RasterDpi;
  signal?: AbortSignal;
}): Promise<string> {
  const { anp, anpPolygons, dpi, signal } = params;
  const cat = CATEGORY_META[anp.catManejo];

  const LON_MIN = -119.4;
  const LON_MAX = -85.6;
  const LAT_MIN = 13.6;
  const LAT_MAX = 33.4;
  const COS_LAT = Math.cos((23.5 * Math.PI) / 180);
  const PROJ_W = (LON_MAX - LON_MIN) * COS_LAT;
  const PROJ_H = LAT_MAX - LAT_MIN;

  const targetW = dpi === 96 ? 480 : dpi === 150 ? 680 : 940;
  const canvasW = targetW;
  const canvasH = Math.round(canvasW * (PROJ_H / PROJ_W));
  const s = canvasW / 940;

  let canvas: HTMLCanvasElement | null = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;

  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const padL = 36 * s;
    const padR = 12 * s;
    const padT = 22 * s;
    const padB = 12 * s;
    const drawW = canvasW - padL - padR;
    const drawH = canvasH - padT - padB;
    const scale = Math.min(drawW / PROJ_W, drawH / PROJ_H);
    const offsetX = padL + (drawW - PROJ_W * scale) / 2;
    const offsetY = padT + (drawH - PROJ_H * scale) / 2;

    const project = (lng: number, lat: number): [number, number] => [
      offsetX + (lng - LON_MIN) * COS_LAT * scale,
      offsetY + (LAT_MAX - lat) * scale,
    ];

    ctx.fillStyle = '#e7f1f8';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 5-degree graticule
    ctx.save();
    ctx.strokeStyle = '#cfe0ec';
    ctx.lineWidth = Math.max(0.8, s);
    ctx.font = `500 ${Math.max(9, Math.round(13 * s))}px monospace`;
    ctx.fillStyle = '#64748b';
    for (const lon of [-115, -110, -105, -100, -95, -90]) {
      const [gx] = project(lon, LAT_MAX);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, canvasH - padB);
      ctx.stroke();
      if (lon === -115 || lon === -105 || lon === -95) {
        ctx.textAlign = 'center';
        ctx.fillText(`${Math.abs(lon)}°O`, gx, 15 * s);
      }
    }
    for (const lat of [15, 20, 25, 30]) {
      const [, gy] = project(LON_MIN, lat);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(canvasW - padR, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${lat}°N`, padL - 5 * s, gy + 4 * s);
    }
    ctx.restore();

    const hostStateKeys = new Set(anp.estadosList.map(normalizeStateKey));
    const traceRing = (ring: number[][]) => {
      for (let i = 0; i < ring.length; i++) {
        const [px, py] = project(ring[i][0], ring[i][1]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    // Pass 1: Unified national silhouette edge
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.fillStyle = '#dde5ed';
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = Math.max(1.5, 2.6 * s);
    for (const st of mexicoStates) {
      for (const ring of st.rings) {
        ctx.beginPath();
        traceRing(ring);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();

    // Pass 2: Individual 32 Mexican states with host state highlight
    ctx.save();
    ctx.lineJoin = 'round';
    for (const st of mexicoStates) {
      const isHost = hostStateKeys.has(normalizeStateKey(st.name));
      ctx.fillStyle = isHost ? hexToRgba(cat.color, 0.24) : '#f4f6f8';
      ctx.strokeStyle = isHost ? hexToRgba(cat.stroke, 0.72) : '#94a3b8';
      ctx.lineWidth = isHost ? Math.max(1.2, 1.8 * s) : Math.max(0.7, 1.05 * s);
      for (const ring of st.rings) {
        ctx.beginPath();
        traceRing(ring);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();

    // Water labels
    ctx.save();
    ctx.font = `italic 600 ${Math.max(8, Math.round(13 * s))}px sans-serif`;
    ctx.fillStyle = '#5c7c96';
    ctx.textAlign = 'center';
    const [pacX, pacY] = project(-111.5, 17.4);
    ctx.fillText('OCÉANO PACÍFICO', pacX, pacY);
    const [golX, golY] = project(-93.2, 24.4);
    ctx.fillText('GOLFO DE MÉXICO', golX, golY);
    const [carX, carY] = project(-86.5, 16.5);
    ctx.font = `italic 600 ${Math.max(7, Math.round(11 * s))}px sans-serif`;
    ctx.fillText('MAR CARIBE', carX, carY);
    ctx.restore();

    // ANP footprint + beacon
    ctx.save();
    ctx.fillStyle = hexToRgba(cat.color, 0.78);
    ctx.strokeStyle = cat.stroke;
    ctx.lineWidth = Math.max(1, 1.6 * s);
    for (const poly of anpPolygons) {
      if (!poly[0] || poly[0].length < 3) continue;
      ctx.beginPath();
      for (const ring of poly) {
        if (ring.length >= 3) {
          traceRing(ring);
        }
      }
      ctx.fill('evenodd');
      ctx.stroke();
    }
    ctx.restore();

    const [cx, cy] = project(anp.centroid.lng, anp.centroid.lat);
    ctx.save();
    ctx.strokeStyle = hexToRgba(cat.stroke, 0.45);
    ctx.lineWidth = Math.max(0.8, 1.2 * s);
    ctx.setLineDash([5 * s, 4 * s]);
    ctx.beginPath();
    ctx.moveTo(padL, cy);
    ctx.lineTo(canvasW - padR, cy);
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, canvasH - padB);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(cx, cy, 15 * s, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(cat.color, 0.22);
    ctx.fill();
    ctx.lineWidth = 2.2 * s;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 13.5 * s, 0, Math.PI * 2);
    ctx.lineWidth = 1.9 * s;
    ctx.strokeStyle = cat.stroke;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 5.2 * s, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();
    ctx.lineWidth = 1.6 * s;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = Math.max(1, 1.5 * s);
    ctx.strokeRect(padL, padT, canvasW - padL - padR, canvasH - padT - padB);

    await yieldToMainThread(signal);
    const blob = await canvasToBlob(canvas, 'image/png');
    return await blobToDataUrl(blob);
  } finally {
    releaseCanvas(canvas);
    canvas = null;
  }
}

/**
 * Generates an independent high-resolution PNG map of the selected ANP.
 */
export async function generateAnpMapPng(params: {
  anp: AnpRecord;
  basemap: BasemapType;
  loadedGeoJson: unknown | null;
  dpi?: RasterDpi;
  basemapMode?: ExportBasemapMode;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}): Promise<GeneratedMapPngResult> {
  const {
    anp,
    basemap,
    loadedGeoJson,
    dpi = 300,
    basemapMode = 'active',
    signal,
    onProgress,
  } = params;

  onProgress?.({ percent: 15, stage: 'Preparando poligonal oficial CONABIO...' });
  const polygons = await resolveAnpGeometry(anp.idAnp, loadedGeoJson, signal);
  await yieldToMainThread(signal);

  onProgress?.({ percent: 45, stage: `Renderizando mapa cartográfico (${dpi} DPI)...` });
  const mapResult = await renderDetailMapComponent({
    anp,
    polygons,
    basemap,
    basemapMode,
    widthMm: 160,
    heightMm: 112,
    dpi,
    includeStandaloneFrame: true,
    signal,
  });

  onProgress?.({ percent: 100, stage: 'Mapa PNG listo.' });
  const slug = createSafeSlug(anp.nombre);
  return {
    blob: mapResult.blob,
    filename: `Mapa_ANP_${anp.idAnp}_${slug}.png`,
    scaleDenom: mapResult.scaleDenom,
    basemapAttribution: mapResult.basemapAttribution,
    mapWarning: mapResult.mapWarning,
  };
}

/**
 * Independently builds the full vector PDF Technical Sheet + Location Maps using
 * jsPDF + jsPDF-AutoTable, with full async yielding, cancellation, timeouts,
 * Carta/A4/A3 sizing, 96/150/300 DPI raster options, and zero DOM/html2canvas capture.
 */
export async function generateAnpTechnicalDocument(
  options: DocumentExportOptions
): Promise<GeneratedDocumentResult> {
  const {
    anp,
    basemap,
    loadedGeoJson,
    pageFormat = 'letter',
    orientation = 'portrait',
    dpi = 300,
    basemapMode = 'active',
    includeDetailMap = true,
    includeMexicoLocator = true,
    signal,
    onProgress,
  } = options;

  const spec = PAGE_FORMAT_SPECS[pageFormat];
  const isLandscape = orientation === 'landscape';
  const cat = CATEGORY_META[anp.catManejo];
  const catR = parseInt(cat.color.slice(1, 3), 16);
  const catG = parseInt(cat.color.slice(3, 5), 16);
  const catB = parseInt(cat.color.slice(5, 7), 16);

  onProgress?.({ percent: 8, stage: 'Cargando poligonal oficial CONABIO...' });
  const polygons = await resolveAnpGeometry(anp.idAnp, loadedGeoJson, signal);
  await yieldToMainThread(signal);

  // Page layout dimensions scaled cleanly for Carta, A4, A3 in Portrait or Landscape
  const PAGE_W = isLandscape ? spec.heightMm : spec.widthMm;
  const PAGE_H = isLandscape ? spec.widthMm : spec.heightMm;
  const scaleFactor = isLandscape ? PAGE_H / 215.9 : PAGE_W / 215.9;
  const MARGIN = Math.round((isLandscape ? 11.5 : 13.5) * scaleFactor * 10) / 10;
  const CONTENT_W = PAGE_W - MARGIN * 2;

  const MAP_W = isLandscape
    ? Math.round(CONTENT_W * 0.495 * 10) / 10
    : Math.round(CONTENT_W * 0.565 * 10) / 10;
  const MAP_H = isLandscape
    ? Math.round(MAP_W * 0.66 * 10) / 10
    : Math.round(MAP_W * 0.703 * 10) / 10;

  let detailMap: Awaited<ReturnType<typeof renderDetailMapComponent>> | null = null;
  let mapWarning: string | null = null;
  let basemapAttribution = 'Sin mapa base ráster incluido';

  if (includeDetailMap) {
    onProgress?.({
      percent: 25,
      stage:
        basemapMode === 'white' || basemap === 'none'
          ? 'Generando poligonal oficial sobre fondo blanco...'
          : 'Descargando teselas autorizadas y componiendo mapa...',
    });
    try {
      detailMap = await renderDetailMapComponent({
        anp,
        polygons,
        basemap,
        basemapMode,
        widthMm: MAP_W,
        heightMm: MAP_H,
        dpi,
        includeStandaloneFrame: false,
        signal,
      });
      basemapAttribution = detailMap.basemapAttribution;
      mapWarning = detailMap.mapWarning;
    } catch (err) {
      if (err instanceof ExportCancelledError) throw err;
      mapWarning =
        'No se pudo renderizar el mapa detallado; el documento se generó preservando el resto de la ficha técnica.';
    }
  }

  let locatorDataUrl: string | null = null;
  if (includeMexicoLocator) {
    onProgress?.({
      percent: 62,
      stage: 'Renderizando mapa de ubicación nacional (32 entidades INEGI/CONABIO)...',
    });
    try {
      locatorDataUrl = await renderMexicoLocatorComponent({
        anp,
        anpPolygons: polygons,
        dpi,
        signal,
      });
    } catch (err) {
      if (err instanceof ExportCancelledError) throw err;
      mapWarning = mapWarning
        ? `${mapWarning} Tampoco se pudo renderizar el mapa de México.`
        : 'No se pudo renderizar el mapa de ubicación en México.';
    }
  }

  onProgress?.({ percent: 80, stage: 'Componiendo tablas vectoriales y documento PDF...' });
  await yieldToMainThread(signal);

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: spec.jsPdfFormat,
    compress: true,
  });

  // --- 1. HEADER BAND (vector text at infinite resolution) ---
  const HEADER_H = (isLandscape ? 20.5 : 23.5) * scaleFactor;
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, PAGE_W, HEADER_H, 'F');
  doc.setFillColor(catR, catG, catB);
  doc.rect(0, HEADER_H, PAGE_W, 1.3, 'F');

  doc.setTextColor(203, 213, 225);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize((isLandscape ? 6.8 : 7.2) * scaleFactor);
  doc.text(
    `${INSTITUTIONAL_TITLE} · FICHA TÉCNICA Y MAPA DE UBICACIÓN`,
    MARGIN,
    (isLandscape ? 6.8 : 8.2) * scaleFactor
  );

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize((isLandscape ? 12.6 : 13.5) * scaleFactor);
  const titleLines = doc.splitTextToSize(anp.nombre, CONTENT_W - 44 * scaleFactor);
  doc.text(titleLines[0], MARGIN, (isLandscape ? 13.2 : 15.2) * scaleFactor);

  doc.setTextColor(226, 232, 240);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize((isLandscape ? 7.6 : 8.2) * scaleFactor);
  doc.text(
    `${cat.label} (${cat.code}) · ${cat.lgeepaRef} · ${anp.estados}`,
    MARGIN,
    (isLandscape ? 18.0 : 20.6) * scaleFactor
  );

  doc.setTextColor(255, 255, 255);
  doc.setFont('courier', 'bold');
  doc.setFontSize(9.6 * scaleFactor);
  doc.text(anp.idAnp, PAGE_W - MARGIN, (isLandscape ? 13.2 : 15.2) * scaleFactor, {
    align: 'right',
  });

  doc.setTextColor(148, 163, 184);
  doc.setFont('courier', 'normal');
  doc.setFontSize(7 * scaleFactor);
  doc.text('WGS 84 · EPSG:4326', PAGE_W - MARGIN, (isLandscape ? 18.0 : 20.6) * scaleFactor, {
    align: 'right',
  });

  const drawDetailMapFrame = (mapX: number, mapY: number, mapW: number, mapH: number) => {
    if (detailMap) {
      doc.addImage(detailMap.dataUrl, 'PNG', mapX, mapY, mapW, mapH, undefined, 'FAST');
      doc.setDrawColor(100, 116, 139);
      doc.setLineWidth(0.25);
      doc.rect(mapX, mapY, mapW, mapH);

      doc.setFont('courier', 'normal');
      doc.setFontSize(5.8 * scaleFactor);
      doc.setTextColor(71, 85, 105);
      for (const frac of [0.15, 0.5, 0.85]) {
        const tx = mapX + mapW * frac;
        const lngVal = detailMap.mapWest + (detailMap.mapEast - detailMap.mapWest) * frac;
        doc.line(tx, mapY - 1.0, tx, mapY);
        doc.line(tx, mapY + mapH, tx, mapY + mapH + 1.0);
        doc.text(`${lngVal.toFixed(2)}°`, tx, mapY - 1.5, { align: 'center' });
        doc.text(`${lngVal.toFixed(2)}°`, tx, mapY + mapH + 3.0, { align: 'center' });
      }
      for (const frac of [0.18, 0.5, 0.82]) {
        const ty = mapY + mapH * frac;
        const latVal = detailMap.mapNorth - (detailMap.mapNorth - detailMap.mapSouth) * frac;
        doc.line(mapX - 1.0, ty, mapX, ty);
        doc.text(`${latVal.toFixed(2)}°`, mapX - 1.4, ty + 0.8, { align: 'right' });
      }
    } else {
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.25);
      doc.rect(mapX, mapY, mapW, mapH, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8 * scaleFactor);
      doc.setTextColor(100, 116, 139);
      doc.text(
        includeDetailMap
          ? 'Mapa detallado omitido por restricción de red.'
          : 'Mapa detallado desactivado por el usuario.',
        mapX + mapW / 2,
        mapY + mapH / 2,
        { align: 'center' }
      );
    }
  };

  const drawMexicoLocatorBox = (boxX: number, boxY: number, boxW: number, boxH: number) => {
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.rect(boxX, boxY, boxW, boxH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.3 * scaleFactor);
    doc.setTextColor(15, 23, 42);
    doc.text('UBICACIÓN EN MÉXICO', boxX + 2.2, boxY + 3.6 * scaleFactor);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.2 * scaleFactor);
    doc.setTextColor(100, 116, 139);
    doc.text('INEGI · CONABIO', boxX + boxW - 2.2, boxY + 3.6 * scaleFactor, {
      align: 'right',
    });

    if (locatorDataUrl) {
      const locImgW = boxW - 3.8;
      const locImgH = Math.min(boxH - 5.2 * scaleFactor, locImgW * (601 / 940));
      const locImgDrawW = locImgH * (940 / 601);
      const locImgX = boxX + (boxW - locImgDrawW) / 2;
      const locImgY = boxY + 4.5 * scaleFactor;
      doc.addImage(locatorDataUrl, 'PNG', locImgX, locImgY, locImgDrawW, locImgH, undefined, 'FAST');
    } else {
      doc.setFontSize(6.6 * scaleFactor);
      doc.setTextColor(148, 163, 184);
      doc.text('Mapa nacional no incluido', boxX + boxW / 2, boxY + boxH / 2, {
        align: 'center',
      });
    }
  };

  const basemapShort =
    basemapMode === 'white' || basemap === 'none'
      ? 'Fondo blanco'
      : BASEMAP_SPECS[basemap]?.shortLabel ?? BASEMAP_LABELS[basemap];

  const drawSymbologyBox = (boxX: number, boxY: number, boxW: number, boxH: number) => {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.rect(boxX, boxY, boxW, boxH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.3 * scaleFactor);
    doc.setTextColor(15, 23, 42);
    doc.text('SIMBOLOGÍA Y PARÁMETROS', boxX + 2.2, boxY + 3.6 * scaleFactor);

    doc.setFillColor(catR, catG, catB);
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.22);
    doc.rect(boxX + 2.2, boxY + 5.1 * scaleFactor, 4 * scaleFactor, 2.4 * scaleFactor, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.1 * scaleFactor);
    doc.setTextColor(30, 41, 59);
    doc.text(`Poligonal ANP (${cat.code})`, boxX + 7.5 * scaleFactor, boxY + 7.1 * scaleFactor);

    const specRows: Array<[string, string]> = [
      ['Mapa base:', basemapShort],
      [
        'Escala aprox.:',
        detailMap ? `1 : ${detailMap.scaleDenom.toLocaleString('es-MX')}` : 'N/D',
      ],
      ['Formato:', `${spec.id === 'letter' ? 'Carta' : spec.id.toUpperCase()} (${isLandscape ? 'Horiz.' : 'Vert.'})`],
      ['SRC / Datum:', 'WGS 84 · EPSG:4326'],
      ['Capa fuente:', CONABIO_METADATA.layerId],
    ];

    let specY = boxY + 10.9 * scaleFactor;
    const stepY = Math.min(3.35 * scaleFactor, (boxH - 12 * scaleFactor) / specRows.length);
    for (const [label, val] of specRows) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.8 * scaleFactor);
      doc.setTextColor(100, 116, 139);
      doc.text(label, boxX + 2.2, specY);
      doc.setFont('courier', 'normal');
      doc.setTextColor(15, 23, 42);
      doc.text(val, boxX + boxW - 2.0, specY, { align: 'right' });
      specY += stepY;
    }
  };

  const totalHa = anp.superficie || 1;
  const pctTerres = Math.min(100, Math.max(0, (anp.sTerres / totalHa) * 100));
  const pctMarina = Math.min(100, Math.max(0, (anp.sMarina / totalHa) * 100));

  const drawSurfaceBox = (boxX: number, boxY: number, boxW: number, boxH: number) => {
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.rect(boxX, boxY, boxW, boxH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7 * scaleFactor);
    doc.setTextColor(71, 85, 105);
    doc.text('SUPERFICIE OFICIAL DECRETADA', boxX + 3.5, boxY + 4.5 * scaleFactor);

    const colW = boxW / 3;
    doc.setFont('courier', 'bold');
    doc.setFontSize((isLandscape ? 9.4 : 11.5) * scaleFactor);
    doc.setTextColor(15, 23, 42);
    doc.text(`${formatHectares(anp.superficie, 2)} ha`, boxX + 3.5, boxY + 10.6 * scaleFactor);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6 * scaleFactor);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Total (${formatHectares(anp.superficie / 100, 2)} km²)`,
      boxX + 3.5,
      boxY + 14.3 * scaleFactor
    );

    doc.setFont('courier', 'bold');
    doc.setFontSize((isLandscape ? 8.8 : 10.2) * scaleFactor);
    doc.setTextColor(21, 128, 61);
    doc.text(`${formatHectares(anp.sTerres, 2)} ha`, boxX + colW + 3.5, boxY + 10.6 * scaleFactor);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6 * scaleFactor);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Terrestre (${pctTerres.toFixed(1)}%)`,
      boxX + colW + 3.5,
      boxY + 14.3 * scaleFactor
    );

    doc.setFont('courier', 'bold');
    doc.setFontSize((isLandscape ? 8.8 : 10.2) * scaleFactor);
    doc.setTextColor(3, 105, 161);
    doc.text(
      `${formatHectares(anp.sMarina, 2)} ha`,
      boxX + colW * 2 + 3.5,
      boxY + 10.6 * scaleFactor
    );
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6 * scaleFactor);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Marina (${pctMarina.toFixed(1)}%)`,
      boxX + colW * 2 + 3.5,
      boxY + 14.3 * scaleFactor
    );

    const barX = boxX + 3.5;
    const barY = boxY + 17.2 * scaleFactor;
    const barW = boxW - 7;
    const barH = 2.3 * scaleFactor;
    doc.setFillColor(226, 232, 240);
    doc.rect(barX, barY, barW, barH, 'F');
    if (pctTerres > 0) {
      doc.setFillColor(21, 128, 61);
      doc.rect(barX, barY, (barW * pctTerres) / 100, barH, 'F');
    }
    if (pctMarina > 0) {
      doc.setFillColor(3, 105, 161);
      doc.rect(barX + (barW * pctTerres) / 100, barY, (barW * pctMarina) / 100, barH, 'F');
    }
  };

  const footerY = PAGE_H - (isLandscape ? 19.5 : 22) * scaleFactor;

  if (isLandscape) {
    // --- LANDSCAPE TWO-ZONE CARTOGRAPHIC LAYOUT ---
    const topY = HEADER_H + 5.2 * scaleFactor;
    const MAP_X = MARGIN + 5.2 * scaleFactor;
    const MAP_Y = topY + 3.8 * scaleFactor;

    drawDetailMapFrame(MAP_X, MAP_Y, MAP_W, MAP_H);

    // Below detail map on left: Mexico Locator + Symbology side by side
    const subY = MAP_Y + MAP_H + 5.5 * scaleFactor;
    const subH = Math.max(32 * scaleFactor, footerY - subY - 3 * scaleFactor);
    const leftTotalW = MAP_W + 5.2 * scaleFactor;
    const locW = leftTotalW * 0.52;
    const symW = leftTotalW - locW - 3 * scaleFactor;

    drawMexicoLocatorBox(MARGIN, subY, locW, subH);
    drawSymbologyBox(MARGIN + locW + 3 * scaleFactor, subY, symW, subH);

    // Right Zone: Surface Box + Legal Table + Geospatial Table + Legal Definition
    const rightX = MAP_X + MAP_W + 5 * scaleFactor;
    const rightW = PAGE_W - MARGIN - rightX;
    const surfH = 21.8 * scaleFactor;
    drawSurfaceBox(rightX, MAP_Y, rightW, surfH);

    const t1Y = MAP_Y + surfH + 3.8 * scaleFactor;
    autoTable(doc, {
      startY: t1Y,
      margin: { left: rightX, right: MARGIN },
      tableWidth: rightW,
      theme: 'plain',
      head: [['REGISTRO OFICIAL Y MARCO JURÍDICO', '']],
      body: [
        ['Núm. registro ANP / Clave CONANP', `#${anp.numAnp} · ${anp.idAnp}`],
        ['Identificador DOF', anp.idDof || 'No asignado'],
        ['Categoría de manejo', `${cat.label} (${cat.code})`],
        ['Primer decreto / Última pub. DOF', `${formatDateEs(anp.primDec)} · ${formatDateEs(anp.ultDof)}`],
        ['Programa de Manejo', anp.pm ? formatDateEs(anp.pm) : 'Sin publicación registrada'],
        ['Certificación SINAP', anp.certSinap || 'No inscrita en SINAP'],
      ],
      headStyles: {
        font: 'helvetica',
        fontStyle: 'bold',
        fontSize: 6.9 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 0.4, bottom: 1.4, left: 0, right: 0 },
        lineWidth: { bottom: 0.35 },
        lineColor: [15, 23, 42],
      },
      bodyStyles: {
        font: 'helvetica',
        fontSize: 6.5 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.15, bottom: 1.15, left: 0, right: 0 },
        lineWidth: { bottom: 0.16 },
        lineColor: [226, 232, 240],
      },
      columnStyles: {
        0: { textColor: [100, 116, 139], fontStyle: 'normal', cellWidth: rightW * 0.45 },
        1: { halign: 'right', fontStyle: 'bold', cellWidth: rightW * 0.55 },
      },
    });
    const t1End =
      (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
      t1Y + 38;

    const t2Y = t1End + 3.5 * scaleFactor;
    autoTable(doc, {
      startY: t2Y,
      margin: { left: rightX, right: MARGIN },
      tableWidth: rightW,
      theme: 'plain',
      head: [['REFERENCIA GEOESPACIAL (WGS 84)', '']],
      body: [
        ['Entidades federativas', anp.estados],
        ['Dirección Regional', anp.region],
        ['Centroide (Lat, Lon)', `${anp.centroid.lat.toFixed(5)}°, ${anp.centroid.lng.toFixed(5)}°`],
        ['Centroide (GMS)', `${formatDms(anp.centroid.lat, true)}, ${formatDms(anp.centroid.lng, false)}`],
        ['Envolvente N / S · O / E', `${anp.bbox[3].toFixed(3)}°/${anp.bbox[1].toFixed(3)}° · ${anp.bbox[0].toFixed(3)}°/${anp.bbox[2].toFixed(3)}°`],
        ['Subpolígonos en capa', `${anp.polygonCount} ${anp.polygonCount === 1 ? 'polígono' : 'polígonos'}`],
      ],
      headStyles: {
        font: 'helvetica',
        fontStyle: 'bold',
        fontSize: 6.9 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 0.4, bottom: 1.4, left: 0, right: 0 },
        lineWidth: { bottom: 0.35 },
        lineColor: [15, 23, 42],
      },
      bodyStyles: {
        font: 'helvetica',
        fontSize: 6.5 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.15, bottom: 1.15, left: 0, right: 0 },
        lineWidth: { bottom: 0.16 },
        lineColor: [226, 232, 240],
      },
      columnStyles: {
        0: { textColor: [100, 116, 139], fontStyle: 'normal', cellWidth: rightW * 0.42 },
        1: { halign: 'right', fontStyle: 'bold', cellWidth: rightW * 0.58 },
      },
    });
    const t2End =
      (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
      t2Y + 36;

    const legalY = t2End + 3.8 * scaleFactor;
    if (legalY < footerY - 12 * scaleFactor) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.6 * scaleFactor);
      doc.setTextColor(15, 23, 42);
      doc.text(`DEFINICIÓN LEGAL · ${cat.label.toUpperCase()} (${cat.lgeepaRef})`, rightX, legalY);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.2 * scaleFactor);
      doc.setTextColor(51, 65, 85);
      const legalLines = doc.splitTextToSize(cat.legalDescription, rightW);
      const maxLines = Math.max(2, Math.floor((footerY - (legalY + 3.5 * scaleFactor)) / (2.7 * scaleFactor)));
      doc.text(legalLines.slice(0, maxLines), rightX, legalY + 3.4 * scaleFactor);
    }
  } else {
    // --- PORTRAIT LAYOUT (PRESERVING ORIGINAL TECHNICAL SHEET DESIGN) ---
    let y = HEADER_H + 6.5 * scaleFactor;
    const MAP_X = MARGIN + 5.2 * scaleFactor;
    const MAP_Y = y + 4.2 * scaleFactor;

    drawDetailMapFrame(MAP_X, MAP_Y, MAP_W, MAP_H);

    const RIGHT_X = MAP_X + MAP_W + 4.2 * scaleFactor;
    const RIGHT_W = PAGE_W - MARGIN - RIGHT_X;
    const LOC_H = Math.round(MAP_H * 0.615 * 10) / 10;

    drawMexicoLocatorBox(RIGHT_X, MAP_Y, RIGHT_W, LOC_H);

    const LEG_Y = MAP_Y + LOC_H + 2 * scaleFactor;
    const LEG_H = MAP_H - LOC_H - 2 * scaleFactor;
    drawSymbologyBox(RIGHT_X, LEG_Y, RIGHT_W, LEG_H);

    y = MAP_Y + MAP_H + 7.5 * scaleFactor;
    const SURF_H = 23.5 * scaleFactor;
    drawSurfaceBox(MARGIN, y, CONTENT_W, SURF_H);

    const tablesStartY = y + SURF_H + 5 * scaleFactor;
    const HALF_W = (CONTENT_W - 5.5 * scaleFactor) / 2;
    const RIGHT_COL_X = MARGIN + HALF_W + 5.5 * scaleFactor;

    autoTable(doc, {
      startY: tablesStartY,
      margin: { left: MARGIN, right: PAGE_W - (MARGIN + HALF_W) },
      tableWidth: HALF_W,
      theme: 'plain',
      head: [['REGISTRO OFICIAL Y MARCO JURÍDICO', '']],
      body: [
        ['Núm. registro ANP', `#${anp.numAnp}`],
        ['Clave CONANP (id_anp)', anp.idAnp],
        ['Identificador DOF', anp.idDof || 'No asignado'],
        ['Categoría de manejo', `${cat.label} (${cat.code})`],
        ['Primer decreto (DOF)', formatDateEs(anp.primDec)],
        ['Última publicación DOF', formatDateEs(anp.ultDof)],
        ['Programa de Manejo', anp.pm ? formatDateEs(anp.pm) : 'Sin publicación registrada'],
        ['Certificación SINAP', anp.certSinap || 'No inscrita en SINAP'],
      ],
      headStyles: {
        font: 'helvetica',
        fontStyle: 'bold',
        fontSize: 7.4 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 0.5, bottom: 1.8, left: 0, right: 0 },
        lineWidth: { bottom: 0.35 },
        lineColor: [15, 23, 42],
      },
      bodyStyles: {
        font: 'helvetica',
        fontSize: 7 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.5, bottom: 1.5, left: 0, right: 0 },
        lineWidth: { bottom: 0.18 },
        lineColor: [226, 232, 240],
      },
      columnStyles: {
        0: { textColor: [100, 116, 139], fontStyle: 'normal', cellWidth: HALF_W * 0.46 },
        1: { halign: 'right', fontStyle: 'bold', cellWidth: HALF_W * 0.54 },
      },
    });
    const leftEndY =
      (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
      tablesStartY + 50;

    autoTable(doc, {
      startY: tablesStartY,
      margin: { left: RIGHT_COL_X, right: MARGIN },
      tableWidth: HALF_W,
      theme: 'plain',
      head: [['REFERENCIA GEOESPACIAL (WGS 84)', '']],
      body: [
        ['Entidades federativas', anp.estados],
        ['Dirección Regional', anp.region],
        ['Centroide (Lat, Lon)', `${anp.centroid.lat.toFixed(5)}°, ${anp.centroid.lng.toFixed(5)}°`],
        ['Centroide (GMS)', `${formatDms(anp.centroid.lat, true)}, ${formatDms(anp.centroid.lng, false)}`],
        ['Envolvente N / S', `${anp.bbox[3].toFixed(4)}° / ${anp.bbox[1].toFixed(4)}°`],
        ['Envolvente O / E', `${anp.bbox[0].toFixed(4)}° / ${anp.bbox[2].toFixed(4)}°`],
        ['Subpolígonos en capa', `${anp.polygonCount} ${anp.polygonCount === 1 ? 'polígono' : 'polígonos'}`],
      ],
      headStyles: {
        font: 'helvetica',
        fontStyle: 'bold',
        fontSize: 7.4 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 0.5, bottom: 1.8, left: 0, right: 0 },
        lineWidth: { bottom: 0.35 },
        lineColor: [15, 23, 42],
      },
      bodyStyles: {
        font: 'helvetica',
        fontSize: 7 * scaleFactor,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.5, bottom: 1.5, left: 0, right: 0 },
        lineWidth: { bottom: 0.18 },
        lineColor: [226, 232, 240],
      },
      columnStyles: {
        0: { textColor: [100, 116, 139], fontStyle: 'normal', cellWidth: HALF_W * 0.44 },
        1: { halign: 'right', fontStyle: 'bold', cellWidth: HALF_W * 0.56 },
      },
    });
    const rightEndY =
      (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
      tablesStartY + 50;

    const legalY = Math.max(leftEndY, rightEndY) + 4.5 * scaleFactor;
    if (legalY < footerY - 12 * scaleFactor) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.4 * scaleFactor);
      doc.setTextColor(15, 23, 42);
      doc.text(`DEFINICIÓN LEGAL · ${cat.label.toUpperCase()} (${cat.lgeepaRef})`, MARGIN, legalY);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.1 * scaleFactor);
      doc.setTextColor(51, 65, 85);
      const legalLines = doc.splitTextToSize(cat.legalDescription, CONTENT_W);
      doc.text(legalLines, MARGIN, legalY + 4 * scaleFactor);
    }
  }

  // --- 6. OFFICIAL SOURCES & AUTHORSHIP FOOTER ---
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.line(MARGIN, footerY, PAGE_W - MARGIN, footerY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.4 * scaleFactor);
  doc.setTextColor(51, 65, 85);
  doc.text('FUENTE CARTOGRÁFICA OFICIAL Y LICENCIA', MARGIN, footerY + 3.8 * scaleFactor);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.1 * scaleFactor);
  doc.setTextColor(100, 116, 139);
  const citeText = `${CONABIO_METADATA.citation} Licencia: ${CONABIO_METADATA.license}.`;
  const citeLines = doc.splitTextToSize(citeText, CONTENT_W);
  doc.text(citeLines, MARGIN, footerY + 7.2 * scaleFactor);

  const generatedAt = new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date());

  doc.text(
    `${basemapAttribution} · Generado: ${generatedAt}`,
    MARGIN,
    PAGE_H - 5.5 * scaleFactor
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.2 * scaleFactor);
  doc.setTextColor(71, 85, 105);
  doc.text(AUTHOR_CREDIT, PAGE_W - MARGIN, PAGE_H - 5.5 * scaleFactor, { align: 'right' });

  await yieldToMainThread(signal);
  onProgress?.({ percent: 94, stage: 'Empaquetando archivo PDF...' });

  const pdfBlob = doc.output('blob');
  const slug = createSafeSlug(anp.nombre);
  const orientTag = isLandscape ? 'horizontal' : 'vertical';
  const filename = `Ficha_ANP_${anp.idAnp}_${slug}_${pageFormat}_${orientTag}.pdf`;

  onProgress?.({ percent: 100, stage: 'Documento listo.' });

  return {
    pdfBlob,
    filename,
    mapPngBlob: detailMap?.blob ?? null,
    mapDataUrl: detailMap?.dataUrl ?? null,
    locatorDataUrl,
    scaleDenom: detailMap?.scaleDenom ?? null,
    basemapAttribution,
    mapWarning,
    pageFormat,
    orientation,
    dpi,
  };
}

/**
 * Triggers a safe browser file download from a Blob and cleans up the ObjectURL asynchronously.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
