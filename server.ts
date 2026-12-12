import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONABIO_WMS_BASE = 'http://geoportal.conabio.gob.mx/geoservices/wms';
const CONABIO_WFS_BASE = 'http://geoportal.conabio.gob.mx/geoservices/wfs';
const CONABIO_LAYER = 'cnb:anpsep2026gw';

interface LiteMultiPolygon {
  type: 'MultiPolygon';
  coordinates: number[][][][];
}

interface CatalogEntry {
  numAnp: number;
  idAnp: string;
  idDof: string;
  nombre: string;
  catManejo: string;
  estados: string;
  estadosList: string[];
  region: string;
  regionesList: string[];
  superficie: number;
  sTerres: number;
  sMarina: number;
  primDec: string | null;
  ultDof: string | null;
  pm: string | null;
  certSinap: string | null;
  centroid: { lat: number; lng: number };
  bbox: [number, number, number, number];
  polygonCount: number;
}

const catalogPath = path.resolve(__dirname, 'src/data/anpCatalog.json');
const litePath = path.resolve(__dirname, 'src/data/anpPolygonsLite.json');
const simecMapPath = path.resolve(__dirname, 'src/data/anpSimecMap.json');

const catalog: CatalogEntry[] = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const litePolygons: Record<string, LiteMultiPolygon> = JSON.parse(fs.readFileSync(litePath, 'utf8'));
const simecMap: Record<string, { simecId: number; simecNombre: string }> = JSON.parse(
  fs.readFileSync(simecMapPath, 'utf8')
);
const catalogById: Record<string, CatalogEntry> = Object.fromEntries(
  catalog.map((item) => [item.idAnp, item])
);

// Bounded in-memory cache for full-resolution CONABIO WFS geometries
const geometryCache: Record<string, unknown> = {};
const geometryCacheKeys: string[] = [];
const MAX_GEOM_CACHE = 60;

function cacheGeometry(idAnp: string, data: unknown) {
  if (!(idAnp in geometryCache)) {
    geometryCacheKeys.push(idAnp);
    if (geometryCacheKeys.length > MAX_GEOM_CACHE) {
      const oldest = geometryCacheKeys.shift();
      if (oldest) delete geometryCache[oldest];
    }
  }
  geometryCache[idAnp] = data;
}

type OfficialDocKey =
  | 'decreto'
  | 'recategorizacion'
  | 'pm_libro'
  | 'pm_dof'
  | 'etj'
  | 'sinap'
  | 'sinap_aviso'
  | 'poligono'
  | 'ficha_simec';

interface ResolvedDocItem {
  key: OfficialDocKey;
  category: 'dof' | 'pm' | 'etj' | 'complementario';
  label: string;
  subtitle: string;
  available: boolean;
  sourceUrl: string | null;
  filename: string;
  dateLabel?: string | null;
}

interface ResolvedAnpDocuments {
  idAnp: string;
  simecId: number | null;
  simecFichaUrl: string | null;
  dofDateUrl: string | null;
  dofSearchUrl: string;
  etjDofSearchUrl: string;
  conanpConsultaUrl: string;
  fetchedAt: number;
  source: 'simec-live' | 'fallback';
  documents: ResolvedDocItem[];
}

const documentsCache = new Map<string, ResolvedAnpDocuments>();
const MAX_DOCS_CACHE = 120;
const DOCS_CACHE_TTL_MS = 30 * 60 * 1000;

const ALLOWED_PDF_HOSTS = new Set([
  'simec.conanp.gob.mx',
  'www.conanp.gob.mx',
  'conanp.gob.mx',
]);

function sanitizeFilenamePart(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&ntilde;/gi, 'ñ')
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

function isAllowedOfficialPdfUrl(rawUrl: string | null): rawUrl is string {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      ALLOWED_PDF_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

async function resolveOfficialDocuments(entry: CatalogEntry): Promise<ResolvedAnpDocuments> {
  const cached = documentsCache.get(entry.idAnp);
  if (cached && Date.now() - cached.fetchedAt < DOCS_CACHE_TTL_MS) {
    return cached;
  }

  const simecInfo = simecMap[entry.idAnp];
  const simecId = simecInfo?.simecId ?? null;
  const simecFichaUrl = simecId
    ? `https://simec.conanp.gob.mx/informacion/ficha/${simecId}?reg=11`
    : null;
  const slug = sanitizeFilenamePart(entry.nombre);
  const dofDateUrl = buildDofDateUrl(entry.ultDof || entry.primDec);
  const dofSearchUrl = buildDofSearchUrl(`"Área Natural Protegida" "${entry.nombre}"`);
  const etjDofSearchUrl = buildDofSearchUrl(`"Estudio Previo Justificativo" "${entry.nombre}"`);
  const conanpConsultaUrl = 'https://www.conanp.gob.mx/acciones/consulta/';

  const foundLinks = new Map<string, { href: string; text: string }>();
  let source: 'simec-live' | 'fallback' = 'fallback';

  if (simecId && simecFichaUrl) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(simecFichaUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'AtlasANPMexico-CONABIO/1.0' },
      });
      if (res.ok) {
        const html = await res.text();
        source = 'simec-live';
        const anchorRegex = /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let match: RegExpExecArray | null;
        while ((match = anchorRegex.exec(html)) !== null) {
          const href = match[1].trim();
          const text = decodeHtmlEntities(match[2]);
          if (href.includes('/pdf_decretos/')) foundLinks.set('decreto', { href, text });
          else if (href.includes('/pdf_recategorizacion/')) foundLinks.set('recategorizacion', { href, text });
          else if (href.includes('/pdf_libro_pm/')) foundLinks.set('pm_libro', { href, text });
          else if (href.includes('/pdf_pcym/')) foundLinks.set('pm_dof', { href, text });
          else if (href.includes('/pdf_sinap/')) foundLinks.set('sinap', { href, text });
          else if (href.includes('/pdf_sinap_aviso/')) foundLinks.set('sinap_aviso', { href, text });
          else if (href.includes('/pdf_poligonos/')) foundLinks.set('poligono', { href, text });
          else if (/pdf_(epj|etj|estudio)/i.test(href)) foundLinks.set('etj', { href, text });
        }
      }
    } catch {
      // Gracefully keep fallback URLs if SIMEC is temporarily slow
    } finally {
      clearTimeout(timeout);
    }
  }

  const decLink = foundLinks.get('decreto');
  const recaLink = foundLinks.get('recategorizacion');
  const pmLibroLink = foundLinks.get('pm_libro');
  const pmDofLink = foundLinks.get('pm_dof');
  const etjLink = foundLinks.get('etj');
  const sinapLink = foundLinks.get('sinap');
  const polLink = foundLinks.get('poligono');

  const documents: ResolvedDocItem[] = [
    {
      key: 'decreto',
      category: 'dof',
      label: 'Decreto de creación (DOF)',
      subtitle: decLink?.text
        ? `Publicado en el DOF (${decLink.text}) · Archivo oficial SIMEC-CONANP`
        : entry.primDec
        ? `Primer decreto registrado: ${entry.primDec} · SIMEC-CONANP`
        : 'Decreto federal en repositorio SIMEC-CONANP',
      available: Boolean(decLink && isAllowedOfficialPdfUrl(decLink.href)),
      sourceUrl: decLink?.href ?? null,
      filename: `${entry.idAnp}_${slug}_Decreto_DOF.pdf`,
      dateLabel: decLink?.text || entry.primDec,
    },
  ];

  if (recaLink && isAllowedOfficialPdfUrl(recaLink.href)) {
    documents.push({
      key: 'recategorizacion',
      category: 'dof',
      label: 'Modificación / Recategorización (DOF)',
      subtitle: recaLink.text
        ? `Publicación DOF (${recaLink.text}) · SIMEC-CONANP`
        : 'Decreto modificatorio publicado en el DOF',
      available: true,
      sourceUrl: recaLink.href,
      filename: `${entry.idAnp}_${slug}_Recategorizacion_DOF.pdf`,
      dateLabel: recaLink.text || entry.ultDof,
    });
  }

  documents.push(
    {
      key: 'pm_libro',
      category: 'pm',
      label: 'Programa de Manejo (Versión extensa)',
      subtitle: pmLibroLink
        ? 'Documento completo oficial publicado por CONANP'
        : entry.pm
        ? 'Versión libro no digitalizada en SIMEC; revise el resumen DOF'
        : 'Esta ANP no cuenta con Programa de Manejo publicado en SIMEC',
      available: Boolean(pmLibroLink && isAllowedOfficialPdfUrl(pmLibroLink.href)),
      sourceUrl: pmLibroLink?.href ?? null,
      filename: `${entry.idAnp}_${slug}_Programa_Manejo.pdf`,
      dateLabel: entry.pm,
    },
    {
      key: 'pm_dof',
      category: 'pm',
      label: 'Programa de Manejo (Resumen DOF)',
      subtitle: pmDofLink?.text
        ? `${pmDofLink.text} · Publicación oficial en el DOF`
        : entry.pm
        ? `Resumen DOF registrado (${entry.pm})`
        : 'Sin resumen de Programa de Manejo publicado en el DOF',
      available: Boolean(pmDofLink && isAllowedOfficialPdfUrl(pmDofLink.href)),
      sourceUrl: pmDofLink?.href ?? null,
      filename: `${entry.idAnp}_${slug}_Resumen_PM_DOF.pdf`,
      dateLabel: pmDofLink?.text || entry.pm,
    },
    {
      key: 'etj',
      category: 'etj',
      label: 'Estudio Técnico / Previo Justificativo (ETJ / EPJ)',
      subtitle: etjLink
        ? 'Documento técnico oficial disponible en CONANP'
        : 'Los EPJ/ETJ (Art. 58 LGEEPA) se publican por consulta temporal en CONANP/DOF y no se archivan en SIMEC',
      available: Boolean(etjLink && isAllowedOfficialPdfUrl(etjLink.href)),
      sourceUrl: etjLink?.href ?? null,
      filename: `${entry.idAnp}_${slug}_ETJ_EPJ.pdf`,
      dateLabel: null,
    }
  );

  if (sinapLink && isAllowedOfficialPdfUrl(sinapLink.href)) {
    documents.push({
      key: 'sinap',
      category: 'complementario',
      label: 'Certificado SINAP',
      subtitle: 'Constancia de inscripción en el Sistema Nacional de ANP',
      available: true,
      sourceUrl: sinapLink.href,
      filename: `${entry.idAnp}_${slug}_Certificado_SINAP.pdf`,
      dateLabel: entry.certSinap,
    });
  }

  if (polLink && isAllowedOfficialPdfUrl(polLink.href)) {
    documents.push({
      key: 'poligono',
      category: 'complementario',
      label: 'Cuadro de construcción / Polígono (SIMEC)',
      subtitle: 'Descripción limítrofe y poligonal oficial en PDF',
      available: true,
      sourceUrl: polLink.href,
      filename: `${entry.idAnp}_${slug}_Poligono_SIMEC.pdf`,
      dateLabel: null,
    });
  }

  const resolved: ResolvedAnpDocuments = {
    idAnp: entry.idAnp,
    simecId,
    simecFichaUrl,
    dofDateUrl,
    dofSearchUrl,
    etjDofSearchUrl,
    conanpConsultaUrl,
    fetchedAt: Date.now(),
    source,
    documents,
  };

  if (documentsCache.size >= MAX_DOCS_CACHE) {
    const firstKey = documentsCache.keys().next().value;
    if (firstKey) documentsCache.delete(firstKey);
  }
  documentsCache.set(entry.idAnp, resolved);
  return resolved;
}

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

function pointInMultiPolygon(lng: number, lat: number, geom: LiteMultiPolygon): boolean {
  for (const poly of geom.coordinates) {
    if (poly.length > 0 && pointInRing(lng, lat, poly[0])) {
      return true;
    }
  }
  return false;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findLocalMatches(lat: number, lng: number): CatalogEntry[] {
  const matches: CatalogEntry[] = [];
  for (const item of catalog) {
    const [minLng, minLat, maxLng, maxLat] = item.bbox;
    if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) continue;
    const geom = litePolygons[item.idAnp];
    if (geom && pointInMultiPolygon(lng, lat, geom)) {
      matches.push(item);
    }
  }
  return matches.sort((a, b) => a.superficie - b.superficie);
}

function findNearestAnp(lat: number, lng: number): { anp: CatalogEntry; distanceKm: number } | null {
  let best: CatalogEntry | null = null;
  let bestDist = Infinity;
  for (const item of catalog) {
    const d = haversineKm(lat, lng, item.centroid.lat, item.centroid.lng);
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best ? { anp: best, distanceKm: Number(bestDist.toFixed(1)) } : null;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Proxy official CONABIO WMS tiles for cnb:anpsep2026gw (solves HTTPS mixed-content + CORS)
  app.get('/api/conabio/wms', async (req, res) => {
    const bbox = typeof req.query.bbox === 'string' ? req.query.bbox : '';
    if (!/^-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(bbox)) {
      return res.status(400).json({ error: 'Parámetro bbox inválido.' });
    }

    const width = Math.min(512, Math.max(64, Number(req.query.width) || 256));
    const height = Math.min(512, Math.max(64, Number(req.query.height) || 256));
    const srs = req.query.srs === 'EPSG:4326' ? 'EPSG:4326' : 'EPSG:3857';

    const params = new URLSearchParams({
      SERVICE: 'WMS',
      VERSION: '1.1.1',
      REQUEST: 'GetMap',
      LAYERS: CONABIO_LAYER,
      STYLES: '',
      FORMAT: 'image/png',
      TRANSPARENT: 'true',
      SRS: srs,
      WIDTH: String(width),
      HEIGHT: String(height),
      BBOX: bbox,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const upstream = await fetch(`${CONABIO_WMS_BASE}?${params.toString()}`, {
        signal: controller.signal,
      });
      if (!upstream.ok) {
        return res.status(502).end();
      }
      const contentType = upstream.headers.get('content-type') || 'image/png';
      if (!contentType.includes('image/')) {
        return res.status(502).end();
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(buffer);
    } catch {
      return res.status(504).end();
    } finally {
      clearTimeout(timeout);
    }
  });

  // Fetch full-resolution GeoJSON geometry for a single Federal ANP from CONABIO WFS
  app.get('/api/conabio/geometry/:idAnp', async (req, res) => {
    const idAnp = String(req.params.idAnp || '').trim();
    if (!/^[A-Z0-9_-]{3,32}$/.test(idAnp) || !catalogById[idAnp]) {
      return res.status(404).json({ error: 'Clave ANP no encontrada.' });
    }

    if (geometryCache[idAnp]) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.json(geometryCache[idAnp]);
    }

    const params = new URLSearchParams({
      SERVICE: 'WFS',
      VERSION: '1.1.0',
      REQUEST: 'GetFeature',
      TYPENAME: CONABIO_LAYER,
      SRSNAME: 'EPSG:4326',
      OUTPUTFORMAT: 'application/json',
      CQL_FILTER: `id_anp='${idAnp}'`,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const upstream = await fetch(`${CONABIO_WFS_BASE}?${params.toString()}`, {
        signal: controller.signal,
      });
      if (upstream.ok) {
        const json = (await upstream.json()) as {
          type?: string;
          features?: Array<{ geometry?: unknown; properties?: Record<string, unknown> }>;
        };
        if (json?.features && json.features.length > 0) {
          const payload = {
            source: 'conabio-wfs-live',
            layer: CONABIO_LAYER,
            featureCollection: json,
          };
          cacheGeometry(idAnp, payload);
          res.setHeader('Cache-Control', 'public, max-age=3600');
          return res.json(payload);
        }
      }
    } catch {
      // Fall through cleanly to local verified CONABIO geometry
    } finally {
      clearTimeout(timeout);
    }

    const fallbackGeom = litePolygons[idAnp];
    const entry = catalogById[idAnp];
    return res.json({
      source: 'conabio-cache',
      layer: CONABIO_LAYER,
      featureCollection: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: entry.idAnp,
            geometry: fallbackGeom,
            properties: {
              num_anp: entry.numAnp,
              id_anp: entry.idAnp,
              id_dof: entry.idDof,
              nombre: entry.nombre,
              cat_manejo: entry.catManejo,
              estados: entry.estados,
              region: entry.region,
              superficie: entry.superficie,
              s_terres: entry.sTerres,
              s_marina: entry.sMarina,
              prim_dec: entry.primDec,
              ult_dof: entry.ultDof,
              pm: entry.pm,
              cert_sinap: entry.certSinap,
            },
          },
        ],
      },
    });
  });

  // Identify Federal ANP at geographic coordinates (lat, lng) using CONABIO WFS spatial query + local fallback
  app.get('/api/conabio/identify', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Coordenadas inválidas.' });
    }

    const params = new URLSearchParams({
      SERVICE: 'WFS',
      VERSION: '1.1.0',
      REQUEST: 'GetFeature',
      TYPENAME: CONABIO_LAYER,
      SRSNAME: 'EPSG:4326',
      OUTPUTFORMAT: 'application/json',
      PROPERTYNAME: 'id_anp,nombre,cat_manejo,superficie',
      CQL_FILTER: `INTERSECTS(the_geom, POINT(${lng.toFixed(6)} ${lat.toFixed(6)}))`,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    try {
      const upstream = await fetch(`${CONABIO_WFS_BASE}?${params.toString()}`, {
        signal: controller.signal,
      });
      if (upstream.ok) {
        const json = (await upstream.json()) as {
          features?: Array<{ properties?: { id_anp?: string } }>;
        };
        const ids = (json.features || [])
          .map((f) => String(f.properties?.id_anp || ''))
          .filter((id) => Boolean(catalogById[id]));

        if (ids.length > 0) {
          const matched = ids
            .map((id) => catalogById[id])
            .sort((a, b) => a.superficie - b.superficie);
          return res.json({
            source: 'conabio-wfs-live',
            coordinates: { lat, lng },
            matches: matched.map((m) => m.idAnp),
            nearest: null,
          });
        }

        // Valid live response with 0 matches: compute nearest ANP
        const nearest = findNearestAnp(lat, lng);
        return res.json({
          source: 'conabio-wfs-live',
          coordinates: { lat, lng },
          matches: [],
          nearest: nearest ? { idAnp: nearest.anp.idAnp, distanceKm: nearest.distanceKm } : null,
        });
      }
    } catch {
      // Fallback to local ray-casting check
    } finally {
      clearTimeout(timeout);
    }

    const localMatches = findLocalMatches(lat, lng);
    const nearest = localMatches.length === 0 ? findNearestAnp(lat, lng) : null;
    return res.json({
      source: 'conabio-cache',
      coordinates: { lat, lng },
      matches: localMatches.map((m) => m.idAnp),
      nearest: nearest ? { idAnp: nearest.anp.idAnp, distanceKm: nearest.distanceKm } : null,
    });
  });

  // High-resolution Google Maps Static API proxy for 300 DPI PDF export (matches user-selected basemap)
  app.get('/api/static-map', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const zoom = Math.round(Number(req.query.zoom));
    const width = Math.min(640, Math.max(128, Math.round(Number(req.query.width) || 640)));
    const height = Math.min(640, Math.max(128, Math.round(Number(req.query.height) || 450)));
    const rawMapType = String(req.query.maptype || 'terrain');
    const maptype = ['terrain', 'satellite', 'hybrid', 'roadmap'].includes(rawMapType)
      ? rawMapType
      : 'terrain';

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -85 ||
      lat > 85 ||
      lng < -180 ||
      lng > 180 ||
      !Number.isFinite(zoom) ||
      zoom < 3 ||
      zoom > 16
    ) {
      return res.status(400).json({ error: 'Parámetros de mapa estático inválidos.' });
    }

    const apiKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    if (!apiKey) {
      return res.status(503).json({ error: 'API key no disponible en servidor.' });
    }

    const params = new URLSearchParams({
      center: `${lat.toFixed(6)},${lng.toFixed(6)}`,
      zoom: String(zoom),
      size: `${width}x${height}`,
      scale: '2',
      maptype,
      format: 'png32',
      language: 'es',
      region: 'MX',
      solution_id: 'gmp_mcp_codeassist_v1_aistudio',
      key: apiKey,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
      const upstream = await fetch(
        `https://maps.googleapis.com/maps/api/staticmap?${params.toString()}`,
        { signal: controller.signal }
      );

      if (upstream.status === 429) {
        return res.status(429).json({ error: { status: 'RESOURCE_EXHAUSTED' } });
      }

      const contentType = upstream.headers.get('content-type') || '';
      if (!upstream.ok || !contentType.startsWith('image/')) {
        return res.status(502).json({
          error: 'Maps Static API no devolvió una imagen válida.',
          upstreamStatus: upstream.status,
        });
      }

      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Basemap-Provider', 'google-maps-static');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buffer);
    } catch {
      return res.status(504).json({ error: 'Tiempo de espera agotado al obtener mapa estático.' });
    } finally {
      clearTimeout(timeout);
    }
  });

  // Fallback cartographic tile proxy when Maps Static API SKU is restricted on a project key
  app.get('/api/basemap-tile', async (req, res) => {
    const z = Math.round(Number(req.query.z));
    const x = Math.round(Number(req.query.x));
    const y = Math.round(Number(req.query.y));
    const style = String(req.query.style || 'terrain');

    if (
      !Number.isFinite(z) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      z < 2 ||
      z > 16 ||
      x < 0 ||
      y < 0
    ) {
      return res.status(400).end();
    }

    let tileUrl: string;
    switch (style) {
      case 'satellite':
      case 'hybrid':
        tileUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
        break;
      case 'hybrid-labels':
        tileUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;
        break;
      case 'terrain':
        tileUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`;
        break;
      case 'roadmap':
      default:
        tileUrl = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
        break;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const upstream = await fetch(tileUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'AtlasANPMexico-CONABIO/1.0',
        },
      });
      if (!upstream.ok) {
        return res.status(502).end();
      }
      const contentType = upstream.headers.get('content-type') || 'image/png';
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(buffer);
    } catch {
      return res.status(504).end();
    } finally {
      clearTimeout(timeout);
    }
  });

  // Resolve official CONANP/SIMEC/DOF documents (Decreto DOF, Programa de Manejo, ETJ/EPJ, SINAP)
  app.get('/api/conanp/documents/:idAnp', async (req, res) => {
    const idAnp = String(req.params.idAnp || '').trim();
    const entry = catalogById[idAnp];
    if (!/^[A-Z0-9_-]{3,32}$/.test(idAnp) || !entry) {
      return res.status(404).json({ error: 'Clave ANP no encontrada.' });
    }

    try {
      const resolved = await resolveOfficialDocuments(entry);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      return res.json({
        idAnp: resolved.idAnp,
        simecId: resolved.simecId,
        simecFichaUrl: resolved.simecFichaUrl,
        dofDateUrl: resolved.dofDateUrl,
        dofSearchUrl: resolved.dofSearchUrl,
        etjDofSearchUrl: resolved.etjDofSearchUrl,
        conanpConsultaUrl: resolved.conanpConsultaUrl,
        source: resolved.source,
        documents: resolved.documents.map((d) => ({
          key: d.key,
          category: d.category,
          label: d.label,
          subtitle: d.subtitle,
          available: d.available,
          filename: d.filename,
          dateLabel: d.dateLabel ?? null,
          downloadUrl: d.available
            ? `/api/conanp/download/${encodeURIComponent(entry.idAnp)}/${encodeURIComponent(d.key)}`
            : null,
          externalUrl: d.sourceUrl,
        })),
      });
    } catch {
      return res.status(502).json({ error: 'No se pudo consultar el repositorio oficial SIMEC-CONANP.' });
    }
  });

  // SSRF-safe official PDF download proxy with clean attachment filename
  app.get('/api/conanp/download/:idAnp/:docKey', async (req, res) => {
    const idAnp = String(req.params.idAnp || '').trim();
    const docKey = String(req.params.docKey || '').trim() as OfficialDocKey;
    const entry = catalogById[idAnp];
    if (!/^[A-Z0-9_-]{3,32}$/.test(idAnp) || !entry) {
      return res.status(404).json({ error: 'Clave ANP no encontrada.' });
    }

    const allowedKeys: OfficialDocKey[] = [
      'decreto',
      'recategorizacion',
      'pm_libro',
      'pm_dof',
      'etj',
      'sinap',
      'sinap_aviso',
      'poligono',
      'ficha_simec',
    ];
    if (!allowedKeys.includes(docKey)) {
      return res.status(400).json({ error: 'Tipo de documento no válido.' });
    }

    try {
      const resolved = await resolveOfficialDocuments(entry);
      const doc = resolved.documents.find((d) => d.key === docKey);
      if (!doc || !doc.available || !isAllowedOfficialPdfUrl(doc.sourceUrl)) {
        return res.status(404).json({
          error: 'Este documento no cuenta con archivo PDF digitalizado en SIMEC-CONANP.',
        });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      try {
        const upstream = await fetch(doc.sourceUrl, {
          signal: controller.signal,
          headers: { 'User-Agent': 'AtlasANPMexico-CONABIO/1.0' },
        });
        if (!upstream.ok) {
          return res.status(502).json({ error: 'El servidor oficial de CONANP no devolvió el documento.' });
        }
        const contentType = upstream.headers.get('content-type') || 'application/pdf';
        if (!contentType.toLowerCase().includes('pdf') && !contentType.toLowerCase().includes('octet-stream')) {
          return res.status(502).json({ error: 'El recurso oficial no corresponde a un archivo PDF.' });
        }
        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${doc.filename}"`);
        res.setHeader('Content-Length', String(buffer.length));
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.send(buffer);
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      return res.status(504).json({ error: 'Tiempo de espera agotado al descargar el PDF oficial.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Atlas ANP México server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
