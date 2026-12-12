import { AnpRecord, haversineKm } from '../types/anp';
import litePolygonsRaw from '../data/anpPolygonsLite.json';
import simecMapRaw from '../data/anpSimecMap.json';
import simecDocsRaw from '../data/anpSimecDocs.json';

export interface MultiPolygonGeom {
  type: 'MultiPolygon';
  coordinates: number[][][][];
}

export interface AnpGeoJsonFeature {
  type: 'Feature';
  id?: string;
  properties: Record<string, unknown>;
  geometry: MultiPolygonGeom | { type: 'Polygon'; coordinates: number[][][] };
}

export interface AnpGeoJsonCollection {
  type: 'FeatureCollection';
  features: AnpGeoJsonFeature[];
}

export const litePolygonsById = litePolygonsRaw as Record<string, MultiPolygonGeom>;

const simecMap = simecMapRaw as Record<string, { simecId: number; simecNombre: string }>;
const simecDocs = simecDocsRaw as Record<
  string,
  {
    simecId: number;
    links: Partial<
      Record<
        'decreto' | 'recategorizacion' | 'pm_libro' | 'pm_dof' | 'etj' | 'sinap' | 'poligono',
        { url: string; label: string }
      >
    >;
  }
>;

// Bounded LRU cache for original full-resolution CONABIO GeoJSON files (prevents duplicate downloads & protects RAM)
const MAX_FULL_GEOJSON_CACHE = 45;
const fullGeoJsonCache = new Map<string, AnpGeoJsonCollection>();
const inflightGeoJsonRequests = new Map<string, Promise<AnpGeoJsonCollection | null>>();

function getBaseUrl(): string {
  const base = import.meta.env.BASE_URL || './';
  return base.endsWith('/') ? base : `${base}/`;
}

/**
 * Progressively loads the original full-resolution CONABIO GeoJSON (preserving all
 * multipolygons and interior holes in WGS 84 / EPSG:4326) from static public/data/anp-full/.
 * Compatible with GitHub Pages subdirectories via import.meta.env.BASE_URL.
 */
export async function loadFullAnpGeoJson(
  idAnp: string,
  signal?: AbortSignal
): Promise<AnpGeoJsonCollection | null> {
  const cached = fullGeoJsonCache.get(idAnp);
  if (cached) {
    // Refresh LRU order
    fullGeoJsonCache.delete(idAnp);
    fullGeoJsonCache.set(idAnp, cached);
    return cached;
  }

  if (signal?.aborted) return null;

  const existing = inflightGeoJsonRequests.get(idAnp);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<AnpGeoJsonCollection | null> => {
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => controller.abort(), 8000);
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const url = `${getBaseUrl()}data/anp-full/${encodeURIComponent(idAnp)}.geojson`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/html')) return null;

      const data = (await res.json()) as AnpGeoJsonCollection;
      if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || data.features.length === 0) {
        return null;
      }

      if (fullGeoJsonCache.size >= MAX_FULL_GEOJSON_CACHE) {
        const oldestKey = fullGeoJsonCache.keys().next().value;
        if (oldestKey) fullGeoJsonCache.delete(oldestKey);
      }
      fullGeoJsonCache.set(idAnp, data);
      return data;
    } catch {
      return null;
    } finally {
      globalThis.clearTimeout(timeout);
      signal?.removeEventListener('abort', onOuterAbort);
      inflightGeoJsonRequests.delete(idAnp);
    }
  })();

  inflightGeoJsonRequests.set(idAnp, promise);
  return promise;
}

export function getCachedFullAnpGeoJson(idAnp: string): AnpGeoJsonCollection | null {
  return fullGeoJsonCache.get(idAnp) ?? null;
}

export function buildFallbackFeatureCollection(anp: AnpRecord): AnpGeoJsonCollection | null {
  const geom = litePolygonsById[anp.idAnp];
  if (!geom) return null;
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: anp.idAnp,
        geometry: geom,
        properties: {
          num_anp: anp.numAnp,
          id_anp: anp.idAnp,
          id_dof: anp.idDof,
          nombre: anp.nombre,
          cat_manejo: anp.catManejo,
          estados: anp.estados,
          region: anp.region,
          superficie: anp.superficie,
          s_terres: anp.sTerres,
          s_marina: anp.sMarina,
          prim_dec: anp.primDec,
          ult_dof: anp.ultDof,
          pm: anp.pm,
          cert_sinap: anp.certSinap,
        },
      },
    ],
  };
}

/**
 * Ray-casting point-in-ring test in WGS 84 (EPSG:4326) geographic coordinates.
 */
function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Accurate point-in-polygon check with interior holes (rings[0] = outer boundary,
 * rings[1..] = interior exclusion holes).
 */
export function pointInPolygonWithHoles(lng: number, lat: number, rings: number[][][]): boolean {
  if (!rings.length || !pointInRing(lng, lat, rings[0])) {
    return false;
  }
  for (let h = 1; h < rings.length; h++) {
    if (pointInRing(lng, lat, rings[h])) {
      return false;
    }
  }
  return true;
}

export function pointInMultiPolygonWithHoles(
  lng: number,
  lat: number,
  coords: number[][][][]
): boolean {
  for (const poly of coords) {
    if (pointInPolygonWithHoles(lng, lat, poly)) {
      return true;
    }
  }
  return false;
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
 * Lightweight 2D uniform spatial grid index (2° × 2° cells in WGS 84) over all ANP bounding boxes
 * for O(1) candidate narrowing during point-identification queries.
 */
export class AnpSpatialGridIndex {
  private readonly cellSize = 2;
  private readonly cells = new Map<string, AnpRecord[]>();

  constructor(anps: AnpRecord[]) {
    for (const anp of anps) {
      const [minLng, minLat, maxLng, maxLat] = anp.bbox;
      const x0 = Math.floor(minLng / this.cellSize);
      const x1 = Math.floor(maxLng / this.cellSize);
      const y0 = Math.floor(minLat / this.cellSize);
      const y1 = Math.floor(maxLat / this.cellSize);
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = `${x},${y}`;
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(anp);
        }
      }
    }
  }

  queryCandidates(lat: number, lng: number): AnpRecord[] {
    const key = `${Math.floor(lng / this.cellSize)},${Math.floor(lat / this.cellSize)}`;
    const bucket = this.cells.get(key);
    if (!bucket) return [];
    return bucket.filter((item) => {
      const [minLng, minLat, maxLng, maxLat] = item.bbox;
      return lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
    });
  }
}

export interface ClientIdentifyResponse {
  coordinates: { lat: number; lng: number };
  matches: AnpRecord[];
  nearest: { anp: AnpRecord; distanceKm: number } | null;
  source: 'conabio-original-geojson' | 'conabio-overview';
}

/**
 * Pure client-side geographic point-in-polygon identification (WGS 84 / EPSG:4326)
 * using spatial grid pre-filtering and progressive verification against original
 * full-resolution CONABIO geometries (including interior holes).
 */
export async function identifyAnpAtCoordinate(
  lat: number,
  lng: number,
  allAnps: AnpRecord[],
  spatialIndex: AnpSpatialGridIndex,
  signal?: AbortSignal
): Promise<ClientIdentifyResponse> {
  const candidates = spatialIndex.queryCandidates(lat, lng);
  const matches: AnpRecord[] = [];
  let usedFullPrecision = false;

  for (const candidate of candidates) {
    if (signal?.aborted) break;
    // Load original full-precision polygon (cached after first fetch) for exact hole/edge accuracy
    const fullFc = await loadFullAnpGeoJson(candidate.idAnp, signal);
    if (fullFc) {
      usedFullPrecision = true;
      const coords = extractMultiPolygonCoords(fullFc);
      if (pointInMultiPolygonWithHoles(lng, lat, coords)) {
        matches.push(candidate);
      }
    } else {
      const lite = litePolygonsById[candidate.idAnp];
      if (lite && pointInMultiPolygonWithHoles(lng, lat, lite.coordinates)) {
        matches.push(candidate);
      }
    }
  }

  matches.sort((a, b) => a.superficie - b.superficie);

  let nearest: { anp: AnpRecord; distanceKm: number } | null = null;
  if (matches.length === 0) {
    let best: AnpRecord | null = null;
    let bestDist = Infinity;
    for (const item of allAnps) {
      const d = haversineKm(lat, lng, item.centroid.lat, item.centroid.lng);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    if (best) {
      nearest = { anp: best, distanceKm: Number(bestDist.toFixed(1)) };
    }
  }

  return {
    coordinates: { lat, lng },
    matches,
    nearest,
    source: usedFullPrecision ? 'conabio-original-geojson' : 'conabio-overview',
  };
}

// ============================================================================
// Pure Client-Side Official SIMEC / CONANP / DOF Document Resolver
// (100% static GitHub Pages compatible — zero Node/Express backend required)
// ============================================================================

export interface OfficialDocumentItem {
  key: string;
  category: 'dof' | 'pm' | 'etj' | 'complementario';
  label: string;
  subtitle: string;
  available: boolean;
  filename: string;
  dateLabel: string | null;
  externalUrl: string | null;
}

export interface OfficialDocumentsPayload {
  idAnp: string;
  simecId: number | null;
  simecFichaUrl: string | null;
  dofDateUrl: string | null;
  dofSearchUrl: string;
  etjDofSearchUrl: string;
  conanpConsultaUrl: string;
  source: 'simec-static-index';
  documents: OfficialDocumentItem[];
}

function sanitizeFilenamePart(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function buildDofDateUrl(isoDate: string | null): string | null {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [year, month, day] = isoDate.split('-');
  return `https://www.dof.gob.mx/index_113.php?year=${year}&month=${month}&day=${day}`;
}

function buildDofSearchUrl(query: string): string {
  const params = new URLSearchParams({
    BUSCAR_EN: 'T',
    TIPO_TEXTO: 'T',
    textobu: query,
  });
  return `https://www.dof.gob.mx/busqueda_detalle.php?${params.toString()}`;
}

export function resolveClientOfficialDocuments(anp: AnpRecord): OfficialDocumentsPayload {
  const mapInfo = simecMap[anp.idAnp];
  const docEntry = simecDocs[anp.idAnp];
  const simecId = docEntry?.simecId ?? mapInfo?.simecId ?? null;
  const links = docEntry?.links ?? {};

  const simecFichaUrl = simecId
    ? `https://simec.conanp.gob.mx/informacion/ficha/${simecId}?reg=11`
    : null;
  const slug = sanitizeFilenamePart(anp.nombre);
  const dofDateUrl = buildDofDateUrl(anp.ultDof || anp.primDec);
  const dofSearchUrl = buildDofSearchUrl(`"Área Natural Protegida" "${anp.nombre}"`);
  const etjDofSearchUrl = buildDofSearchUrl(`"Estudio Previo Justificativo" "${anp.nombre}"`);
  const conanpConsultaUrl = 'https://www.conanp.gob.mx/acciones/consulta/';

  const documents: OfficialDocumentItem[] = [
    {
      key: 'decreto',
      category: 'dof',
      label: 'Decreto de creación (DOF)',
      subtitle: links.decreto?.label
        ? `Publicado en el DOF (${links.decreto.label}) · Archivo oficial SIMEC-CONANP`
        : anp.primDec
        ? `Primer decreto registrado: ${anp.primDec} · SIMEC-CONANP`
        : 'Decreto federal en repositorio SIMEC-CONANP',
      available: Boolean(links.decreto?.url),
      filename: `${anp.idAnp}_${slug}_Decreto_DOF.pdf`,
      dateLabel: links.decreto?.label || anp.primDec,
      externalUrl: links.decreto?.url ?? null,
    },
  ];

  if (links.recategorizacion?.url) {
    documents.push({
      key: 'recategorizacion',
      category: 'dof',
      label: 'Modificación / Recategorización (DOF)',
      subtitle: links.recategorizacion.label
        ? `Publicación DOF (${links.recategorizacion.label}) · SIMEC-CONANP`
        : 'Decreto modificatorio publicado en el DOF',
      available: true,
      filename: `${anp.idAnp}_${slug}_Recategorizacion_DOF.pdf`,
      dateLabel: links.recategorizacion.label || anp.ultDof,
      externalUrl: links.recategorizacion.url,
    });
  }

  documents.push(
    {
      key: 'pm_libro',
      category: 'pm',
      label: 'Programa de Manejo (Versión extensa)',
      subtitle: links.pm_libro?.url
        ? 'Documento completo oficial publicado por CONANP'
        : anp.pm
        ? 'Versión libro no digitalizada en SIMEC; revise el resumen DOF'
        : 'Esta ANP no cuenta con Programa de Manejo publicado en SIMEC',
      available: Boolean(links.pm_libro?.url),
      filename: `${anp.idAnp}_${slug}_Programa_Manejo.pdf`,
      dateLabel: anp.pm,
      externalUrl: links.pm_libro?.url ?? null,
    },
    {
      key: 'pm_dof',
      category: 'pm',
      label: 'Programa de Manejo (Resumen DOF)',
      subtitle: links.pm_dof?.label
        ? `${links.pm_dof.label} · Publicación oficial en el DOF`
        : anp.pm
        ? `Resumen DOF registrado (${anp.pm})`
        : 'Sin resumen de Programa de Manejo publicado en el DOF',
      available: Boolean(links.pm_dof?.url),
      filename: `${anp.idAnp}_${slug}_Resumen_PM_DOF.pdf`,
      dateLabel: links.pm_dof?.label || anp.pm,
      externalUrl: links.pm_dof?.url ?? null,
    },
    {
      key: 'etj',
      category: 'etj',
      label: 'Estudio Técnico / Previo Justificativo (ETJ / EPJ)',
      subtitle: links.etj?.url
        ? 'Documento técnico oficial disponible en CONANP'
        : 'Los EPJ/ETJ (Art. 58 LGEEPA) se publican por consulta temporal en CONANP/DOF y no se archivan en SIMEC',
      available: Boolean(links.etj?.url),
      filename: `${anp.idAnp}_${slug}_ETJ_EPJ.pdf`,
      dateLabel: null,
      externalUrl: links.etj?.url ?? null,
    }
  );

  if (links.sinap?.url) {
    documents.push({
      key: 'sinap',
      category: 'complementario',
      label: 'Certificado SINAP',
      subtitle: 'Constancia de inscripción en el Sistema Nacional de ANP',
      available: true,
      filename: `${anp.idAnp}_${slug}_Certificado_SINAP.pdf`,
      dateLabel: anp.certSinap,
      externalUrl: links.sinap.url,
    });
  }

  if (links.poligono?.url) {
    documents.push({
      key: 'poligono',
      category: 'complementario',
      label: 'Cuadro de construcción / Polígono (SIMEC)',
      subtitle: 'Descripción limítrofe y poligonal oficial en PDF',
      available: true,
      filename: `${anp.idAnp}_${slug}_Poligono_SIMEC.pdf`,
      dateLabel: null,
      externalUrl: links.poligono.url,
    });
  }

  return {
    idAnp: anp.idAnp,
    simecId,
    simecFichaUrl,
    dofDateUrl,
    dofSearchUrl,
    etjDofSearchUrl,
    conanpConsultaUrl,
    source: 'simec-static-index',
    documents,
  };
}
