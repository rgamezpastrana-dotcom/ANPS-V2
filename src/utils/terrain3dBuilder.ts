import { BASEMAP_SPECS, BasemapType } from '../config/basemaps';
import { AnpRecord, CATEGORY_META } from '../types/anp';
import {
  AnpGeoJsonCollection,
  litePolygonsById,
  loadFullAnpGeoJson,
} from './spatialIndex';

export type Texture3DMode = BasemapType | 'hypsometric';

export interface Terrain3DBounds {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
  centerLng: number;
  centerLat: number;
  widthKm: number;
  heightKm: number;
  mercMinX: number;
  mercMaxX: number;
  mercMinY: number;
  mercMaxY: number;
}

export interface ElevationStats {
  minMeters: number;
  maxMeters: number;
  meanMeters: number;
  reliefMeters: number;
  hasMarineDepth: boolean;
  demSource: 'aws-terrarium' | 'mapterhorn-terrarium' | 'flat-fallback';
}

export interface Terrain3DData {
  bounds: Terrain3DBounds;
  gridCols: number;
  gridRows: number;
  /** Elevation in meters, row-major [row * gridCols + col], top (north) to bottom (south) */
  elevations: Float32Array;
  stats: ElevationStats;
  /** Official WGS 84 MultiPolygon rings (outer + interior holes) */
  anpPolygons: number[][][][];
  geometrySource: 'conabio-original-geojson' | 'conabio-overview';
  tileZoom: number;
  worldWidth: number;
  worldDepth: number;
  metersPerWorldUnit: number;
}

const TERRARIUM_PRIMARY =
  'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';
const TERRARIUM_FALLBACK = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function lngToMercX(lng: number): number {
  return (lng + 180) / 360;
}

export function latToMercY(lat: number): number {
  const clamped = clamp(lat, -85.05112878, 85.05112878);
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

export function mercXToLng(mx: number): number {
  return mx * 360 - 180;
}

export function mercYToLat(my: number): number {
  const n = Math.PI - 2 * Math.PI * my;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371.0088;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function extractMultiPolygonCoords(fc: AnpGeoJsonCollection): number[][][][] {
  const out: number[][][][] = [];
  for (const f of fc.features) {
    if (!f.geometry) continue;
    if (f.geometry.type === 'MultiPolygon') {
      for (const poly of f.geometry.coordinates) out.push(poly);
    } else if (f.geometry.type === 'Polygon') {
      out.push(f.geometry.coordinates);
    }
  }
  return out;
}

/**
 * Computes an expanded, exact 1:1 square Web Mercator terrain bounding box around an ANP
 * so the 3D relief block always represents a true 1:1 proportional area (width = height)
 * with balanced surrounding valleys, mountain chains, or coastline.
 */
export function computeTerrainBounds(anp: AnpRecord): Terrain3DBounds {
  const [rawMinLng, rawMinLat, rawMaxLng, rawMaxLat] = anp.bbox;
  const rawMercMinX = lngToMercX(rawMinLng);
  const rawMercMaxX = lngToMercX(rawMaxLng);
  const rawMercMinY = latToMercY(rawMaxLat); // North = smaller mercY
  const rawMercMaxY = latToMercY(rawMinLat); // South = larger mercY

  const spanX = Math.max(rawMercMaxX - rawMercMinX, 0.00018);
  const spanY = Math.max(rawMercMaxY - rawMercMinY, 0.00018);

  // Enforce a strict 1:1 square footprint (conformal in Web Mercator -> equal E-W & N-S distance)
  const cx = (rawMercMinX + rawMercMaxX) / 2;
  const cy = (rawMercMinY + rawMercMaxY) / 2;
  const maxAllowedHalf = Math.min(cx - 0.0001, 0.9999 - cx, cy - 0.0001, 0.9999 - cy);
  const halfSpan = Math.min((Math.max(spanX, spanY) * 1.5) / 2, Math.max(0.0001, maxAllowedHalf));

  const mercMinX = cx - halfSpan;
  const mercMaxX = cx + halfSpan;
  const mercMinY = cy - halfSpan;
  const mercMaxY = cy + halfSpan;

  const minLng = mercXToLng(mercMinX);
  const maxLng = mercXToLng(mercMaxX);
  const maxLat = mercYToLat(mercMinY);
  const minLat = mercYToLat(mercMaxY);
  const centerLng = (minLng + maxLng) / 2;
  const centerLat = (minLat + maxLat) / 2;

  const widthKm = Math.max(0.5, haversineKm(centerLat, minLng, centerLat, maxLng));
  const heightKm = Math.max(0.5, haversineKm(minLat, centerLng, maxLat, centerLng));

  return {
    minLng,
    maxLng,
    minLat,
    maxLat,
    centerLng,
    centerLat,
    widthKm,
    heightKm,
    mercMinX,
    mercMaxX,
    mercMinY,
    mercMaxY,
  };
}

/**
 * Picks an optimal tile zoom so the terrain patch hits the desired tile density
 * without exceeding a safe tile-count ceiling.
 */
function pickOptimalZoom(
  bounds: Terrain3DBounds,
  maxZoom = 12,
  targetTiles = 4.2,
  maxTilesPerAxis = 11
): number {
  const span = Math.max(bounds.mercMaxX - bounds.mercMinX, bounds.mercMaxY - bounds.mercMinY);
  let zoom = clamp(Math.round(Math.log2(targetTiles / Math.max(span, 1e-6))), 5, maxZoom);
  // Guard total tiles per axis so very wide bboxes never fetch excessive tiles
  while (zoom > 5) {
    const n = 2 ** zoom;
    const cols = Math.floor(bounds.mercMaxX * n) - Math.floor(bounds.mercMinX * n) + 1;
    const rows = Math.floor(bounds.mercMaxY * n) - Math.floor(bounds.mercMinY * n) + 1;
    if (cols <= maxTilesPerAxis && rows <= maxTilesPerAxis) break;
    zoom -= 1;
  }
  return zoom;
}

function loadCorsImage(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 7500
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
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };

    const onAbort = () => finish(null);
    const timer = globalThis.setTimeout(() => finish(null), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

async function fetchTileGridCanvas(
  bounds: Terrain3DBounds,
  zoom: number,
  urlTemplates: string[],
  fallbackTemplate: string | undefined,
  canvasWidth: number,
  canvasHeight: number,
  signal?: AbortSignal,
  nearestNeighbor = false
): Promise<{ canvas: HTMLCanvasElement; loadedCount: number; usedFallback: boolean }> {
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { canvas, loadedCount: 0, usedFallback: false };
  }

  ctx.imageSmoothingEnabled = !nearestNeighbor;
  if (!nearestNeighbor) {
    ctx.imageSmoothingQuality = 'high';
  }

  const n = 2 ** zoom;
  const xMin = Math.max(0, Math.floor(bounds.mercMinX * n));
  const xMax = Math.min(n - 1, Math.floor(bounds.mercMaxX * n));
  const yMin = Math.max(0, Math.floor(bounds.mercMinY * n));
  const yMax = Math.min(n - 1, Math.floor(bounds.mercMaxY * n));

  const spanX = bounds.mercMaxX - bounds.mercMinX;
  const spanY = bounds.mercMaxY - bounds.mercMinY;

  let loadedCount = 0;
  let usedFallback = false;

  const CONCURRENCY = 12;

  for (let layerIdx = 0; layerIdx < urlTemplates.length; layerIdx++) {
    const tmpl = urlTemplates[layerIdx];
    const coords: Array<{ tx: number; ty: number }> = [];

    for (let tx = xMin; tx <= xMax; tx++) {
      for (let ty = yMin; ty <= yMax; ty++) {
        coords.push({ tx, ty });
      }
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < coords.length && !signal?.aborted) {
        const { tx, ty } = coords[cursor++];
        const url = tmpl
          .replace('{z}', String(zoom))
          .replace('{x}', String(tx))
          .replace('{y}', String(ty));

        let img = await loadCorsImage(url, signal);
        if (!img && layerIdx === 0 && fallbackTemplate && !signal?.aborted) {
          const fbUrl = fallbackTemplate
            .replace('{z}', String(zoom))
            .replace('{x}', String(tx))
            .replace('{y}', String(ty));
          img = await loadCorsImage(fbUrl, signal);
          if (img) usedFallback = true;
        }
        if (!img || signal?.aborted) continue;

        const tileMercX0 = tx / n;
        const tileMercX1 = (tx + 1) / n;
        const tileMercY0 = ty / n;
        const tileMercY1 = (ty + 1) / n;

        const dx = ((tileMercX0 - bounds.mercMinX) / spanX) * canvasWidth;
        const dy = ((tileMercY0 - bounds.mercMinY) / spanY) * canvasHeight;
        const dw = ((tileMercX1 - tileMercX0) / spanX) * canvasWidth;
        const dh = ((tileMercY1 - tileMercY0) / spanY) * canvasHeight;

        if (nearestNeighbor) {
          // Exact integer-aligned draw without RGB blending prevents Terrarium 256m rollover spikes
          const ix0 = Math.floor(dx);
          const iy0 = Math.floor(dy);
          const ix1 = Math.ceil(dx + dw);
          const iy1 = Math.ceil(dy + dh);
          ctx.drawImage(img, ix0, iy0, Math.max(1, ix1 - ix0), Math.max(1, iy1 - iy0));
        } else {
          ctx.drawImage(img, dx - 0.35, dy - 0.35, dw + 0.7, dh + 0.7);
        }
        loadedCount += 1;
      }
    };

    const workers = Array.from(
      { length: Math.min(CONCURRENCY, coords.length) },
      () => worker()
    );
    await Promise.all(workers);
    if (signal?.aborted) break;
  }

  return { canvas, loadedCount, usedFallback };
}

/**
 * Loads official full-precision ANP GeoJSON + real AWS Terrarium RGB DEM elevation grid.
 */
export async function buildAnpTerrain3DData(
  anp: AnpRecord,
  options?: {
    gridResolution?: number;
    signal?: AbortSignal;
    onProgress?: (stage: string, percent: number) => void;
  }
): Promise<Terrain3DData> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const maxGrid = options?.gridResolution ?? 160;

  onProgress?.('Cargando polígono oficial CONABIO/CONANP (WGS 84)...', 12);

  let anpPolygons: number[][][][] = [];
  let geometrySource: 'conabio-original-geojson' | 'conabio-overview' = 'conabio-overview';

  const fullFc = await loadFullAnpGeoJson(anp.idAnp, signal);
  if (signal?.aborted) {
    throw new DOMException('Carga 3D cancelada', 'AbortError');
  }
  if (fullFc) {
    anpPolygons = extractMultiPolygonCoords(fullFc);
    geometrySource = 'conabio-original-geojson';
  } else {
    const lite = litePolygonsById[anp.idAnp];
    if (lite) {
      anpPolygons = lite.coordinates;
    }
  }

  const bounds = computeTerrainBounds(anp);
  // Strict 1:1 square mesh and 3D world footprint
  const gridCols = maxGrid;
  const gridRows = maxGrid;

  const worldBaseSize = 18;
  const worldWidth = worldBaseSize;
  const worldDepth = worldBaseSize;
  const avgSpanKm = (bounds.widthKm + bounds.heightKm) / 2;
  const metersPerWorldUnit = (avgSpanKm * 1000) / worldBaseSize;

  const tileZoom = pickOptimalZoom(bounds, 14, 7.5, 9);

  onProgress?.('Descargando modelo digital de elevación de alta resolución...', 38);

  const { canvas: demCanvas, loadedCount, usedFallback } = await fetchTileGridCanvas(
    bounds,
    tileZoom,
    [TERRARIUM_PRIMARY],
    tileZoom <= 12 ? TERRARIUM_FALLBACK : undefined,
    gridCols,
    gridRows,
    signal,
    true
  );

  if (signal?.aborted) {
    demCanvas.width = 0;
    demCanvas.height = 0;
    throw new DOMException('Carga 3D cancelada', 'AbortError');
  }

  onProgress?.('Decodificando altitudes y perfil topográfico...', 72);

  const elevations = new Float32Array(gridCols * gridRows);
  let minMeters = Infinity;
  let maxMeters = -Infinity;
  let sumMeters = 0;
  let validCount = 0;
  let demSource: ElevationStats['demSource'] = 'flat-fallback';

  if (loadedCount > 0) {
    const ctx = demCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      try {
        const imgData = ctx.getImageData(0, 0, gridCols, gridRows).data;
        demSource = usedFallback ? 'mapterhorn-terrarium' : 'aws-terrarium';
        for (let i = 0; i < gridCols * gridRows; i++) {
          const r = imgData[i * 4];
          const g = imgData[i * 4 + 1];
          const b = imgData[i * 4 + 2];
          const a = imgData[i * 4 + 3];
          if (a === 0) {
            elevations[i] = 0;
            continue;
          }
          // Terrarium RGB formula: meters = (R * 256 + G + B / 256) - 32768
          const elev = clamp(r * 256 + g + b / 256 - 32768, -6000, 6500);
          elevations[i] = elev;
          if (elev < minMeters) minMeters = elev;
          if (elev > maxMeters) maxMeters = elev;
          sumMeters += elev;
          validCount += 1;
        }
      } catch {
        demSource = 'flat-fallback';
      }
    }
  }

  // Free offscreen DEM canvas memory immediately
  demCanvas.width = 0;
  demCanvas.height = 0;

  if (validCount === 0 || !Number.isFinite(minMeters) || !Number.isFinite(maxMeters)) {
    minMeters = 0;
    maxMeters = 0;
    sumMeters = 0;
    validCount = 1;
  }

  // Edge-preserving micro-filter: gently smooths flat plains (< 4.5 m gradient) while keeping ridges, peaks & canyons crisp
  if (demSource !== 'flat-fallback') {
    const smoothed = new Float32Array(elevations.length);
    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < gridCols; c++) {
        const idx = r * gridCols + c;
        const center = elevations[idx];
        if (r === 0 || c === 0 || r === gridRows - 1 || c === gridCols - 1) {
          smoothed[idx] = center;
          continue;
        }
        const left = elevations[idx - 1];
        const right = elevations[idx + 1];
        const up = elevations[idx - gridCols];
        const down = elevations[idx + gridCols];
        const maxDiff = Math.max(
          Math.abs(center - left),
          Math.abs(center - right),
          Math.abs(center - up),
          Math.abs(center - down)
        );
        if (maxDiff < 4.5) {
          smoothed[idx] = center * 0.72 + (left + right + up + down) * 0.07;
        } else {
          smoothed[idx] = center;
        }
      }
    }
    elevations.set(smoothed);
  }

  onProgress?.('Construyendo malla 3D del terreno...', 88);

  return {
    bounds,
    gridCols,
    gridRows,
    elevations,
    stats: {
      minMeters: Math.round(minMeters),
      maxMeters: Math.round(maxMeters),
      meanMeters: Math.round(sumMeters / validCount),
      reliefMeters: Math.max(0, Math.round(maxMeters - minMeters)),
      hasMarineDepth: minMeters < -2,
      demSource,
    },
    anpPolygons,
    geometrySource,
    tileZoom,
    worldWidth,
    worldDepth,
    metersPerWorldUnit,
  };
}

/**
 * Bilinearly samples the elevation (in meters) at any normalized Mercator UV (u, v in [0, 1]).
 */
export function sampleElevationAtUv(data: Terrain3DData, u: number, v: number): number {
  const { gridCols, gridRows, elevations } = data;
  const gx = clamp(u, 0, 1) * (gridCols - 1);
  const gy = clamp(v, 0, 1) * (gridRows - 1);
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gy);
  const c1 = Math.min(gridCols - 1, c0 + 1);
  const r1 = Math.min(gridRows - 1, r0 + 1);
  const fx = gx - c0;
  const fy = gy - r0;

  const h00 = elevations[r0 * gridCols + c0];
  const h10 = elevations[r0 * gridCols + c1];
  const h01 = elevations[r1 * gridCols + c0];
  const h11 = elevations[r1 * gridCols + c1];

  return (
    h00 * (1 - fx) * (1 - fy) +
    h10 * fx * (1 - fy) +
    h01 * (1 - fx) * fy +
    h11 * fx * fy
  );
}

/**
 * Computes a well-balanced vertical world scale so mountains, canyons, and flat basins
 * all read with clear relief while remaining proportionally honest to the user's exaggeration slider.
 */
export function computeWorldY(
  elevMeters: number,
  data: Terrain3DData,
  exaggeration: number
): number {
  const baseMeters = data.stats.minMeters;
  const relMeters = elevMeters - baseMeters;
  // Physical height in world units
  const physicalScale = 1 / Math.max(data.metersPerWorldUnit, 1);
  // Ensure very large regional ANPs (hundreds of km wide) still reveal legible relief
  const reliefRange = Math.max(120, data.stats.reliefMeters);
  const minVisualScale = 1.6 / reliefRange;
  const effectiveScale = Math.max(physicalScale, Math.min(minVisualScale, physicalScale * 8));
  return Math.min(8.5, relMeters * effectiveScale * exaggeration);
}

const TERRESTRIAL_HYPSOMETRIC_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [96, 156, 104]],   // Lowlands (sage green)
  [0.18, [160, 196, 120]], // Foothills (soft olive-meadow)
  [0.36, [226, 216, 148]], // Lower valleys / plateau (warm ochre)
  [0.54, [214, 168, 104]], // Mid-montane slopes (amber buff)
  [0.72, [182, 118, 84]],  // High sierra (terracotta sienna)
  [0.88, [152, 136, 132]], // Subalpine rock (warm slate)
  [1.0, [240, 244, 248]],  // High summit (alpine alabaster)
];

const BATHYMETRIC_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [16, 52, 98]],     // Deep abyssal navy
  [0.5, [34, 102, 156]],   // Continental slope blue
  [1.0, [92, 174, 206]],   // Shallow shelf turquoise
];

function sampleRampRgb(
  stops: Array<[number, [number, number, number]]>,
  tRaw: number
): [number, number, number] {
  const t = clamp(tRaw, 0, 1);
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t <= t1) {
      const f = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}

export interface HypsometricBand {
  minMeters: number;
  maxMeters: number;
  rgb: [number, number, number];
  hex: string;
  isBathymetry: boolean;
}

/**
 * Computes discrete (discontinuous) hypsometric elevation classes matching the exact
 * selected contour interval, ordered from highest elevation to lowest for cartographic legends.
 */
export function buildDiscontinuousHypsometricBands(
  minMeters: number,
  maxMeters: number,
  interval: Exclude<ContourIntervalMeters, 0>
): HypsometricBand[] {
  const firstBand = Math.floor(minMeters / interval) * interval;
  const lastBand = Math.max(firstBand, Math.floor(maxMeters / interval) * interval);

  const landMinBand = Math.max(0, firstBand);
  const landMaxBand = Math.max(landMinBand, lastBand);
  const landSpan = Math.max(interval, landMaxBand - landMinBand);

  const seaMinBand = Math.min(-interval, firstBand);
  const seaSpan = Math.max(interval, Math.abs(seaMinBand));

  const bands: HypsometricBand[] = [];
  for (let low = lastBand; low >= firstBand; low -= interval) {
    const high = low + interval;
    const isBathymetry = low < 0;
    let rgb: [number, number, number];
    if (isBathymetry) {
      // Closest to 0 m -> t = 1 (turquoise); deepest -> t = 0 (navy)
      const t = 1 - Math.abs(low + interval * 0.5) / seaSpan;
      rgb = sampleRampRgb(BATHYMETRIC_STOPS, t);
    } else {
      const t = landMaxBand === landMinBand ? 0.4 : (low - landMinBand) / landSpan;
      rgb = sampleRampRgb(TERRESTRIAL_HYPSOMETRIC_STOPS, t);
    }
    bands.push({
      minMeters: low,
      maxMeters: high,
      rgb,
      hex: rgbToHex(rgb),
      isBathymetry,
    });
  }
  return bands;
}

function hypsometricRgb(
  elevMeters: number,
  minM: number,
  maxM: number,
  bandInterval: ContourIntervalMeters = 0
): [number, number, number] {
  if (bandInterval !== 0) {
    const firstBand = Math.floor(minM / bandInterval) * bandInterval;
    const lastBand = Math.max(firstBand, Math.floor(maxM / bandInterval) * bandInterval);
    const bandLow = clamp(
      Math.floor(elevMeters / bandInterval) * bandInterval,
      firstBand,
      lastBand
    );
    if (bandLow < 0) {
      const seaSpan = Math.max(bandInterval, Math.abs(Math.min(-bandInterval, firstBand)));
      const t = 1 - Math.abs(bandLow + bandInterval * 0.5) / seaSpan;
      return sampleRampRgb(BATHYMETRIC_STOPS, t);
    }
    const landMinBand = Math.max(0, firstBand);
    const landMaxBand = Math.max(landMinBand, lastBand);
    const landSpan = Math.max(bandInterval, landMaxBand - landMinBand);
    const t = landMaxBand === landMinBand ? 0.4 : (bandLow - landMinBand) / landSpan;
    return sampleRampRgb(TERRESTRIAL_HYPSOMETRIC_STOPS, t);
  }

  if (elevMeters < 0) {
    const t = clamp(1 - Math.abs(elevMeters) / Math.max(500, Math.abs(minM)), 0, 1);
    return sampleRampRgb(BATHYMETRIC_STOPS, t);
  }
  const landMin = Math.max(0, minM);
  const t = clamp((elevMeters - landMin) / Math.max(300, maxM - landMin), 0, 1);
  return sampleRampRgb(TERRESTRIAL_HYPSOMETRIC_STOPS, t);
}

/**
 * Renders a crisp discontinuous hypsometric raster PNG data URL aligned to Web Mercator bounds
 * for direct 2D Leaflet ImageOverlay display synchronized with contour intervals.
 */
export function renderHypsometricOverlayDataUrl(
  data: Terrain3DData,
  interval: Exclude<ContourIntervalMeters, 0>,
  resolution = 768
): string {
  const size = clamp(Math.round(resolution), 256, 1280);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(size, size);
  const buf = img.data;
  const { minMeters, maxMeters } = data.stats;

  for (let y = 0; y < size; y++) {
    const v = y / (size - 1);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const elev = sampleElevationAtUv(data, u, v);
      const [r, g, b] = hypsometricRgb(elev, minMeters, maxMeters, interval);
      const idx = (y * size + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 16;
  const g = parseInt(clean.slice(2, 4), 16) || 120;
  const b = parseInt(clean.slice(4, 6), 16) || 80;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Generates a high-resolution sRGB Canvas texture combining either a CORS open basemap
 * or a procedural hypsometric elevation ramp (discontinuous stepped bands when a contour
 * interval is active), plus the official ANP polygon overlay (evenodd holes preserved).
 */
export async function buildTerrainTextureCanvas(
  anp: AnpRecord,
  data: Terrain3DData,
  mode: Texture3DMode,
  showPolygonOverlay: boolean,
  polygonOpacity: number,
  signal?: AbortSignal,
  maxTextureSize = 2560,
  hypsometricBandInterval: ContourIntervalMeters = 0
): Promise<{ canvas: HTMLCanvasElement; attribution: string }> {
  const safeMax = clamp(Math.round(maxTextureSize), 1024, 3072);
  const aspect = data.worldWidth / Math.max(0.01, data.worldDepth);
  const texW = aspect >= 1 ? safeMax : clamp(Math.round(safeMax * aspect), 768, safeMax);
  const texH = aspect >= 1 ? clamp(Math.round(safeMax / aspect), 768, safeMax) : safeMax;

  const canvas = document.createElement('canvas');
  canvas.width = texW;
  canvas.height = texH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { canvas, attribution: 'CONABIO / CONANP' };
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  let attribution = 'Modelo digital de elevación: AWS Open Data / SRTM (Terrarium)';

  if (mode === 'hypsometric') {
    const img = ctx.createImageData(texW, texH);
    const buf = img.data;
    const { minMeters, maxMeters } = data.stats;
    for (let y = 0; y < texH; y++) {
      const v = y / (texH - 1);
      for (let x = 0; x < texW; x++) {
        const u = x / (texW - 1);
        const elev = sampleElevationAtUv(data, u, v);
        const [r, g, b] = hypsometricRgb(elev, minMeters, maxMeters, hypsometricBandInterval);
        const idx = (y * texW + x) * 4;
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    attribution =
      hypsometricBandInterval > 0
        ? `Rampa hipsométrica discontinua (cada ${hypsometricBandInterval} m) · DEM SRTM / AWS Terrarium`
        : 'Rampa hipsométrica generada desde DEM SRTM / AWS Terrarium · CONABIO';
  } else if (mode === 'none') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, texW, texH);
    // Subtle geographic graticule lines for academic readability on white mode
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = Math.max(1, texW / 1200);
    for (let i = 1; i < 8; i++) {
      const gx = (texW * i) / 8;
      const gy = (texH * i) / 8;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, texH);
      ctx.moveTo(0, gy);
      ctx.lineTo(texW, gy);
      ctx.stroke();
    }
    attribution = 'Superficie neutra sobre relieve SRTM · Capas oficiales CONABIO / CONANP';
  } else {
    const spec = BASEMAP_SPECS[mode] ?? BASEMAP_SPECS.satellite;
    const maxZ = spec.exportLayers.reduce((acc, l) => Math.min(acc, l.maxZoom), 17);
    // Target ~9.0 tiles across the major axis (~2300+ native px) for razor-sharp 3D imagery
    const targetTiles = Math.max(6.5, Math.min(10.0, safeMax / 256));
    const texZoom = pickOptimalZoom(data.bounds, maxZ, targetTiles, 11);
    const urls = spec.exportLayers.map((l) => l.urlTemplate);

    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, texW, texH);

    const { canvas: tileCanvas, loadedCount } = await fetchTileGridCanvas(
      data.bounds,
      texZoom,
      urls,
      spec.exportFallbackTemplate,
      texW,
      texH,
      signal
    );

    if (loadedCount > 0) {
      ctx.drawImage(tileCanvas, 0, 0, texW, texH);
      const demLabel =
        data.stats.demSource === 'mapterhorn-terrarium'
          ? `Copernicus GLO-30 (z=${data.tileZoom})`
          : `AWS Terrarium SRTM 30 m (z=${data.tileZoom})`;
      attribution = `${spec.shortAttribution} · Relieve: ${demLabel}`;
    } else {
      // Automatic fallback to hypsometric elevation texture if tiles fail offline
      const img = ctx.createImageData(texW, texH);
      const buf = img.data;
      for (let y = 0; y < texH; y++) {
        const v = y / (texH - 1);
        for (let x = 0; x < texW; x++) {
          const u = x / (texW - 1);
          const elev = sampleElevationAtUv(data, u, v);
          const [r, g, b] = hypsometricRgb(elev, data.stats.minMeters, data.stats.maxMeters);
          const idx = (y * texW + x) * 4;
          buf[idx] = r;
          buf[idx + 1] = g;
          buf[idx + 2] = b;
          buf[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      attribution = 'Respaldo hipsométrico (SRTM) · Capas oficiales CONABIO / CONANP';
    }
    tileCanvas.width = 0;
    tileCanvas.height = 0;
  }

  // Drape official ANP polygon (preserving ALL multipolygons & interior holes with evenodd)
  if (showPolygonOverlay && data.anpPolygons.length > 0) {
    const cat = CATEGORY_META[anp.catManejo] ?? CATEGORY_META.RB;
    const spanX = data.bounds.mercMaxX - data.bounds.mercMinX;
    const spanY = data.bounds.mercMaxY - data.bounds.mercMinY;

    const toPx = (lng: number, lat: number): [number, number] => [
      ((lngToMercX(lng) - data.bounds.mercMinX) / spanX) * texW,
      ((latToMercY(lat) - data.bounds.mercMinY) / spanY) * texH,
    ];

    ctx.save();
    ctx.fillStyle = hexToRgba(cat.color, clamp(polygonOpacity, 0.08, 0.72));
    ctx.strokeStyle = mode === 'satellite' || mode === 'hybrid' ? '#fef08a' : cat.stroke;
    ctx.lineWidth = Math.max(2, texW * 0.0024);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (const poly of data.anpPolygons) {
      if (!poly[0] || poly[0].length < 3) continue;
      ctx.beginPath();
      for (const ring of poly) {
        if (ring.length < 3) continue;
        const [x0, y0] = toPx(ring[0][0], ring[0][1]);
        ctx.moveTo(x0, y0);
        for (let i = 1; i < ring.length; i++) {
          const [xi, yi] = toPx(ring[i][0], ring[i][1]);
          ctx.lineTo(xi, yi);
        }
        ctx.closePath();
      }
      ctx.fill('evenodd');
      ctx.stroke();
    }
    ctx.restore();
  }

  return { canvas, attribution };
}

export type ContourIntervalMeters = 0 | 50 | 100 | 200 | 250 | 500;

export const CONTOUR_INTERVAL_OPTIONS: Array<{
  value: ContourIntervalMeters;
  label: string;
}> = [
  { value: 0, label: 'Sin isolíneas' },
  { value: 50, label: 'Cada 50 m' },
  { value: 100, label: 'Cada 100 m' },
  { value: 200, label: 'Cada 200 m' },
  { value: 250, label: 'Cada 250 m' },
  { value: 500, label: 'Cada 500 m' },
];

export interface ContourSegmentBuffer {
  /** Interleaved world-space endpoints per segment: [x0, z0, x1, z1, ...] */
  xz: Float32Array;
  /** Elevation in meters for each segment (length = xz.length / 4) */
  elev: Float32Array;
}

export interface ContourLabelPoint {
  x: number;
  z: number;
  elev: number;
  isBathymetry: boolean;
}

export interface ExtractedContours {
  interval: ContourIntervalMeters;
  majorStep: number;
  labelStep: number;
  major: ContourSegmentBuffer;
  minor: ContourSegmentBuffer;
  bathymetry: ContourSegmentBuffer;
  labels: ContourLabelPoint[];
}

function getMajorContourStep(interval: Exclude<ContourIntervalMeters, 0>): number {
  switch (interval) {
    case 50:
      return 250;
    case 100:
      return 500;
    case 200:
      return 1000;
    case 250:
      return 1000;
    case 500:
      return 1000;
  }
}

/**
 * Extracts elevation isolines (curvas de nivel) across the 3D terrain grid using a
 * cell-driven Marching Squares algorithm with saddle-point disambiguation.
 * Runs in O(cells × crossedLevels) (~2–4 ms on a 320×320 mesh).
 */
export function extractElevationContours(
  data: Terrain3DData,
  interval: ContourIntervalMeters
): ExtractedContours | null {
  if (interval === 0 || data.stats.demSource === 'flat-fallback') {
    return null;
  }

  const { gridCols, gridRows, elevations, worldWidth, worldDepth } = data;
  if (gridCols < 2 || gridRows < 2) return null;

  const majorStep = getMajorContourStep(interval);
  const dx = worldWidth / (gridCols - 1);
  const dz = worldDepth / (gridRows - 1);
  const halfW = worldWidth * 0.5;
  const halfD = worldDepth * 0.5;

  const majorXz: number[] = [];
  const majorElev: number[] = [];
  const minorXz: number[] = [];
  const minorElev: number[] = [];
  const bathyXz: number[] = [];
  const bathyElev: number[] = [];

  const interp = (ea: number, eb: number, level: number): number => {
    const diff = eb - ea;
    if (Math.abs(diff) < 1e-6) return 0.5;
    return clamp((level - ea) / diff, 0, 1);
  };

  let pxA = 0;
  let pzA = 0;
  let pxB = 0;
  let pzB = 0;

  const edgePoint = (
    edge: number,
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    e0: number,
    e1: number,
    e2: number,
    e3: number,
    level: number,
    isFirst: boolean
  ) => {
    let x = x0;
    let z = z0;
    if (edge === 0) {
      x = x0 + interp(e0, e1, level) * (x1 - x0);
      z = z0;
    } else if (edge === 1) {
      x = x1;
      z = z0 + interp(e1, e2, level) * (z1 - z0);
    } else if (edge === 2) {
      x = x0 + interp(e3, e2, level) * (x1 - x0);
      z = z1;
    } else {
      x = x0;
      z = z0 + interp(e0, e3, level) * (z1 - z0);
    }
    if (isFirst) {
      pxA = x;
      pzA = z;
    } else {
      pxB = x;
      pzB = z;
    }
  };

  const pushSeg = (
    edgeA: number,
    edgeB: number,
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    e0: number,
    e1: number,
    e2: number,
    e3: number,
    level: number
  ) => {
    edgePoint(edgeA, x0, z0, x1, z1, e0, e1, e2, e3, level, true);
    edgePoint(edgeB, x0, z0, x1, z1, e0, e1, e2, e3, level, false);
    if (level < 0) {
      bathyXz.push(pxA, pzA, pxB, pzB);
      bathyElev.push(level);
    } else if (level % majorStep === 0) {
      majorXz.push(pxA, pzA, pxB, pzB);
      majorElev.push(level);
    } else {
      minorXz.push(pxA, pzA, pxB, pzB);
      minorElev.push(level);
    }
  };

  for (let r = 0; r < gridRows - 1; r++) {
    const z0 = r * dz - halfD;
    const z1 = (r + 1) * dz - halfD;
    const rowOffset = r * gridCols;
    const nextRowOffset = (r + 1) * gridCols;

    for (let c = 0; c < gridCols - 1; c++) {
      const e0 = elevations[rowOffset + c];
      const e1 = elevations[rowOffset + c + 1];
      const e2 = elevations[nextRowOffset + c + 1];
      const e3 = elevations[nextRowOffset + c];

      const cellMin = Math.min(e0, e1, e2, e3);
      const cellMax = Math.max(e0, e1, e2, e3);

      const firstLevel = Math.ceil(cellMin / interval) * interval;
      if (firstLevel > cellMax) continue;

      const x0 = c * dx - halfW;
      const x1 = (c + 1) * dx - halfW;

      for (let level = firstLevel; level <= cellMax; level += interval) {
        const mask =
          (e0 >= level ? 1 : 0) |
          (e1 >= level ? 2 : 0) |
          (e2 >= level ? 4 : 0) |
          (e3 >= level ? 8 : 0);

        if (mask === 0 || mask === 15) continue;

        switch (mask) {
          case 1:
          case 14:
            pushSeg(3, 0, x0, z0, x1, z1, e0, e1, e2, e3, level);
            break;
          case 2:
          case 13:
            pushSeg(0, 1, x0, z0, x1, z1, e0, e1, e2, e3, level);
            break;
          case 3:
          case 12:
            pushSeg(3, 1, x0, z0, x1, z1, e0, e1, e2, e3, level);
            break;
          case 4:
          case 11:
            pushSeg(1, 2, x0, z0, x1, z1, e0, e1, e2, e3, level);
            break;
          case 6:
          case 9:
            pushSeg(0, 2, x0, z0, x1, z1, e0, e1, e2, e3, level);
            break;
          case 7:
          case 8:
            pushSeg(2, 3, x0, z0, x1, z1, e0, e1, e2, e3, level);
            break;
          case 5: {
            const avg = (e0 + e1 + e2 + e3) * 0.25;
            if (avg >= level) {
              pushSeg(0, 1, x0, z0, x1, z1, e0, e1, e2, e3, level);
              pushSeg(2, 3, x0, z0, x1, z1, e0, e1, e2, e3, level);
            } else {
              pushSeg(3, 0, x0, z0, x1, z1, e0, e1, e2, e3, level);
              pushSeg(1, 2, x0, z0, x1, z1, e0, e1, e2, e3, level);
            }
            break;
          }
          case 10: {
            const avg = (e0 + e1 + e2 + e3) * 0.25;
            if (avg >= level) {
              pushSeg(3, 0, x0, z0, x1, z1, e0, e1, e2, e3, level);
              pushSeg(1, 2, x0, z0, x1, z1, e0, e1, e2, e3, level);
            } else {
              pushSeg(0, 1, x0, z0, x1, z1, e0, e1, e2, e3, level);
              pushSeg(2, 3, x0, z0, x1, z1, e0, e1, e2, e3, level);
            }
            break;
          }
        }
      }
    }
  }

  // Compute an adaptive elevation step for contour labels so steep mountains stay uncluttered
  // while low-relief areas still show legible altitude values (target <= 8 labeled levels).
  const relief = Math.max(0, data.stats.reliefMeters);
  let labelStep: number = majorStep;
  if (relief > 0 && relief < majorStep) {
    labelStep = interval;
  }
  while (relief / labelStep > 8) {
    labelStep *= 2;
  }

  // Gather candidate segment midpoints per labeled elevation level within the inner 85% margin
  const safeHalfW = halfW * 0.85;
  const safeHalfD = halfD * 0.85;
  const candidatesByLevel = new Map<number, Array<{ x: number; z: number }>>();

  const collectCandidates = (xz: number[], elevArr: number[]) => {
    for (let i = 0; i < elevArr.length; i++) {
      const level = elevArr[i];
      if (level % labelStep !== 0) continue;
      const mx = (xz[i * 4] + xz[i * 4 + 2]) * 0.5;
      const mz = (xz[i * 4 + 1] + xz[i * 4 + 3]) * 0.5;
      if (Math.abs(mx) > safeHalfW || Math.abs(mz) > safeHalfD) continue;
      let list = candidatesByLevel.get(level);
      if (!list) {
        list = [];
        candidatesByLevel.set(level, list);
      }
      list.push({ x: mx, z: mz });
    }
  };

  collectCandidates(majorXz, majorElev);
  if (labelStep < majorStep) {
    collectCandidates(minorXz, minorElev);
  }
  collectCandidates(bathyXz, bathyElev);

  // Place at most 1–2 well-separated labels per labeled level (max 14 total) using a golden-angle
  // azimuth preference so labels spiral cleanly around peaks instead of stacking in one column.
  const labels: ContourLabelPoint[] = [];
  const MIN_DIST_SQ = 3.1 * 3.1;
  const SAME_LEVEL_DIST_SQ = 6.8 * 6.8;
  const MAX_TOTAL_LABELS = 14;
  const GOLDEN_ANGLE = 2.399963229728653;

  const sortedLevels = Array.from(candidatesByLevel.keys()).sort((a, b) => a - b);

  const isFarEnough = (x: number, z: number, sameLevelPts: Array<{ x: number; z: number }>) => {
    for (const p of labels) {
      const ddx = x - p.x;
      const ddz = z - p.z;
      if (ddx * ddx + ddz * ddz < MIN_DIST_SQ) return false;
    }
    for (const p of sameLevelPts) {
      const ddx = x - p.x;
      const ddz = z - p.z;
      if (ddx * ddx + ddz * ddz < SAME_LEVEL_DIST_SQ) return false;
    }
    return true;
  };

  for (let li = 0; li < sortedLevels.length && labels.length < MAX_TOTAL_LABELS; li++) {
    const level = sortedLevels[li];
    const list = candidatesByLevel.get(level);
    if (!list || list.length < 4) continue; // Skip tiny noise pockets with < 4 segments

    // Subsample up to 48 evenly distributed candidates along this contour level
    const step = Math.max(1, Math.floor(list.length / 48));
    const prefAngle = li * GOLDEN_ANGLE + 0.45;
    const prefDirX = Math.cos(prefAngle);
    const prefDirZ = Math.sin(prefAngle);
    const sameLevelPlaced: Array<{ x: number; z: number }> = [];

    const maxForLevel = list.length > 90 ? 2 : 1;
    for (let attempt = 0; attempt < maxForLevel && labels.length < MAX_TOTAL_LABELS; attempt++) {
      let bestPt: { x: number; z: number } | null = null;
      let bestScore = -Infinity;
      const dirSign = attempt === 0 ? 1 : -1;

      for (let i = 0; i < list.length; i += step) {
        const cand = list[i];
        if (!isFarEnough(cand.x, cand.z, sameLevelPlaced)) continue;

        const rad = Math.hypot(cand.x, cand.z) || 1;
        const align = ((cand.x / rad) * prefDirX + (cand.z / rad) * prefDirZ) * dirSign;
        // Favor readable mid-slope positions slightly inward from the block edge
        const radialPenalty = Math.abs(rad / halfW - 0.48) * 0.4;
        const score = align - radialPenalty;
        if (score > bestScore) {
          bestScore = score;
          bestPt = cand;
        }
      }

      if (bestPt) {
        sameLevelPlaced.push(bestPt);
        labels.push({
          x: bestPt.x,
          z: bestPt.z,
          elev: level,
          isBathymetry: level < 0,
        });
      }
    }
  }

  return {
    interval,
    majorStep,
    labelStep,
    major: {
      xz: new Float32Array(majorXz),
      elev: new Float32Array(majorElev),
    },
    minor: {
      xz: new Float32Array(minorXz),
      elev: new Float32Array(minorElev),
    },
    bathymetry: {
      xz: new Float32Array(bathyXz),
      elev: new Float32Array(bathyElev),
    },
    labels,
  };
}

