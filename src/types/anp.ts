export type AnpCategoryCode = 'RB' | 'PN' | 'MN' | 'APRN' | 'APFF' | 'SANT';

export type BasemapType = 'terrain' | 'satellite' | 'hybrid' | 'roadmap';

export const BASEMAP_LABELS: Record<BasemapType, string> = {
  terrain: 'Relieve (Terrain)',
  satellite: 'Satélite (Satellite)',
  hybrid: 'Híbrido (Hybrid)',
  roadmap: 'Mapa vial (Roadmap)',
};

export interface AnpRecord {
  numAnp: number;
  idAnp: string;
  idDof: string;
  nombre: string;
  catManejo: AnpCategoryCode;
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
  bbox: [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]
  polygonCount: number;
}

export interface CategoryMeta {
  code: AnpCategoryCode;
  label: string;
  plural: string;
  color: string;
  stroke: string;
  fillOpacity: number;
  lgeepaRef: string;
  legalDescription: string;
}

export const CATEGORY_META: Record<AnpCategoryCode, CategoryMeta> = {
  RB: {
    code: 'RB',
    label: 'Reserva de la Biosfera',
    plural: 'Reservas de la Biosfera',
    color: '#0F766E',
    stroke: '#115E59',
    fillOpacity: 0.24,
    lgeepaRef: 'Art. 48 LGEEPA',
    legalDescription:
      'Áreas biogeográficas relevantes a nivel nacional, representativas de uno o más ecosistemas no alterados significativamente por la acción del ser humano o que requieran ser preservados y restaurados, en los cuales habitan especies representativas de la biodiversidad nacional, incluyendo endémicas, amenazadas o en peligro de extinción.',
  },
  PN: {
    code: 'PN',
    label: 'Parque Nacional',
    plural: 'Parques Nacionales',
    color: '#15803D',
    stroke: '#166534',
    fillOpacity: 0.28,
    lgeepaRef: 'Art. 50 LGEEPA',
    legalDescription:
      'Representaciones biogeográficas a nivel nacional de uno o más ecosistemas que se signifiquen por su belleza escénica, valor científico, educativo, de recreo, valor histórico, existencia de flora y fauna, aptitud para el desarrollo del turismo o por otras razones análogas de interés general.',
  },
  APFF: {
    code: 'APFF',
    label: 'Área de Protección de Flora y Fauna',
    plural: 'Áreas de Protección de Flora y Fauna',
    color: '#B45309',
    stroke: '#92400E',
    fillOpacity: 0.24,
    lgeepaRef: 'Art. 54 LGEEPA',
    legalDescription:
      'Lugares que contienen los hábitats de cuyo equilibrio y preservación dependen la existencia, transformación y desarrollo de las especies de flora y fauna silvestres, permitiendo la preservación, repoblación, propagación, aclimatación, refugio, investigación y aprovechamiento sustentable.',
  },
  APRN: {
    code: 'APRN',
    label: 'Área de Protección de Recursos Naturales',
    plural: 'Áreas de Protección de Recursos Naturales',
    color: '#1D4ED8',
    stroke: '#1E40AF',
    fillOpacity: 0.24,
    lgeepaRef: 'Art. 53 LGEEPA',
    legalDescription:
      'Áreas destinadas a la preservación y protección del suelo, las cuencas hidrográficas, las aguas y en general los recursos naturales localizados en terrenos forestales de aptitud preferentemente forestal, incluyendo reservas y zonas forestales y protectoras de ríos, lagos y manantiales.',
  },
  SANT: {
    code: 'SANT',
    label: 'Santuario',
    plural: 'Santuarios',
    color: '#0369A1',
    stroke: '#075985',
    fillOpacity: 0.3,
    lgeepaRef: 'Art. 55 LGEEPA',
    legalDescription:
      'Áreas establecidas en zonas caracterizadas por una considerable riqueza de flora o fauna, o por la presencia de especies, subespecies o hábitat de distribución restringida, tales como cañadas, vegas, relictos, grutas, cavernas, cenotes, caletas, playas de anidación u otras unidades topográficas o geográficas.',
  },
  MN: {
    code: 'MN',
    label: 'Monumento Natural',
    plural: 'Monumentos Naturales',
    color: '#7E22CE',
    stroke: '#6B21A8',
    fillOpacity: 0.3,
    lgeepaRef: 'Art. 52 LGEEPA',
    legalDescription:
      'Áreas que contienen uno o varios elementos naturales, consistentes en lugares u objetos naturales que, por su carácter único o excepcional, interés estético, valor histórico o científico, se resuelva incorporar a un régimen de protección absoluta.',
  },
};

export const CATEGORY_ORDER: AnpCategoryCode[] = ['RB', 'PN', 'APFF', 'APRN', 'SANT', 'MN'];

export const CONABIO_METADATA = {
  title: 'Áreas Naturales Protegidas Federales de México, septiembre 2026',
  layerId: 'cnb:anpsep2026gw',
  shortKey: 'anpsep2026gw',
  author: 'Comisión Nacional de Áreas Naturales Protegidas (CONANP)',
  authorDate: '30/06/2026',
  publishedDate: '23-10-2026',
  validity: 'Septiembre 2026',
  totalAreas: 232,
  legalBasis: 'Artículo 46 de la Ley General del Equilibrio Ecológico y la Protección al Ambiente (LGEEPA)',
  crs: 'WGS 84 (EPSG:4326) · Geográficas',
  nativeFormat: 'ESRI Shapefile (shp, shx, dbf, prj) / Servicios OGC WMS & WFS',
  license: 'Creative Commons Atribución-NoComercial 2.5 México (CC BY-NC 2.5 MX)',
  licenseUrl: 'http://creativecommons.org/licenses/by-nc/2.5/mx/',
  metadataHtmlUrl: 'http://geoportal.conabio.gob.mx/metadatos/doc/html/anpsep2026gw.html',
  geoportalUrl: 'http://geoportal.conabio.gob.mx/',
  conanpSigUrl: 'https://sig.conanp.gob.mx/Shape',
  wmsEndpoint: 'http://geoportal.conabio.gob.mx/geoservices/wms',
  wfsEndpoint: 'http://geoportal.conabio.gob.mx/geoservices/wfs',
  spatialDomain: {
    west: -118.634376,
    east: -85.397232,
    north: 32.483333,
    south: 11.968599,
  },
  citation:
    "CONANP, (30/06/2026). 'Áreas Naturales Protegidas Federales de México, septiembre 2026'. Comisión Nacional de Áreas Naturales Protegidas. Catálogo de metadatos geográficos. Comisión Nacional para el Conocimiento y Uso de la Biodiversidad (CONABIO). Ciudad de México, México. Publicación: 23-10-2026. Disponible en: http://geoportal.conabio.gob.mx/metadatos/doc/html/anpsep2026gw.html",
  abstract:
    'Datos espaciales de las Áreas Naturales Protegidas Federales de la República Mexicana construidos en apego a su Decreto de creación publicado en el Diario Oficial de la Federación. Manejo de datos espaciales con herramientas de los Sistemas de Información Geográfica de la Comisión Nacional de Áreas Naturales Protegidas.',
  purpose:
    'Dar a conocer a las Unidades de Estado, instancias del Poder Judicial, gobiernos en sus tres niveles, instituciones de investigación y educativas, así como al público en general, la ubicación y delimitación de las 232 Áreas Naturales Protegidas competencia de la Federación de acuerdo con el Artículo 46 de la LGEEPA.',
  attributes: [
    { field: 'num_anp', type: 'Entero', desc: 'Número consecutivo oficial del registro ANP.' },
    { field: 'id_anp', type: 'Texto', desc: 'Clave alfanumérica única del Área Natural Protegida (CONANP).' },
    { field: 'id_dof', type: 'Texto', desc: 'Identificador de clasificación en el Diario Oficial de la Federación.' },
    { field: 'nombre', type: 'Texto', desc: 'Denominación oficial del Área Natural Protegida Federal.' },
    { field: 'cat_manejo', type: 'Texto', desc: 'Categoría de manejo federal (RB, PN, MN, APRN, APFF, SANT).' },
    { field: 'estados', type: 'Texto', desc: 'Entidades federativas o zonas marinas donde se ubica el polígono.' },
    { field: 'region', type: 'Texto', desc: 'Dirección Regional de la CONANP encargada de su administración.' },
    { field: 'superficie', type: 'Decimal (ha)', desc: 'Superficie total oficial protegida expresada en hectáreas.' },
    { field: 's_terres', type: 'Decimal (ha)', desc: 'Superficie correspondiente a porción terrestre en hectáreas.' },
    { field: 's_marina', type: 'Decimal (ha)', desc: 'Superficie correspondiente a porción marina en hectáreas.' },
    { field: 'prim_dec', type: 'Fecha', desc: 'Fecha de publicación del primer decreto de creación en el DOF.' },
    { field: 'ult_dof', type: 'Fecha', desc: 'Fecha de la última modificación o recategorización en el DOF.' },
    { field: 'pm', type: 'Fecha', desc: 'Fecha de publicación del Programa de Manejo vigente en el DOF.' },
    { field: 'cert_sinap', type: 'Texto', desc: 'Clave de registro en el Sistema Nacional de Áreas Naturales Protegidas (SINAP).' },
  ],
} as const;

export function formatHectares(ha: number, decimals = 2): string {
  return new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(ha);
}

export function formatCompactHa(ha: number): string {
  if (ha >= 1_000_000) {
    return `${(ha / 1_000_000).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} M ha`;
  }
  return `${Math.round(ha).toLocaleString('es-MX')} ha`;
}

export function formatDateEs(iso: string | null): string {
  if (!iso) return 'Sin registro en capa';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  const [y, m, d] = parts.map(Number);
  if (!y || !m || !d) return iso;
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function formatDms(deg: number, isLat: boolean): string {
  const dir = isLat ? (deg >= 0 ? 'N' : 'S') : deg >= 0 ? 'E' : 'O';
  const abs = Math.abs(deg);
  const d = Math.floor(abs);
  const mFloat = (abs - d) * 60;
  const m = Math.floor(mFloat);
  const s = ((mFloat - m) * 60).toFixed(1);
  return `${d}°${String(m).padStart(2, '0')}'${s.padStart(4, '0')}" ${dir}`;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function exportAnpsToCsv(items: AnpRecord[], filename = 'anp_federales_mexico_sep2026_conabio.csv') {
  const headers = [
    'num_anp',
    'id_anp',
    'id_dof',
    'nombre',
    'cat_manejo',
    'categoria_completa',
    'estados',
    'region',
    'superficie_ha',
    'superficie_terrestre_ha',
    'superficie_marina_ha',
    'primer_decreto',
    'ultima_pub_dof',
    'programa_manejo',
    'cert_sinap',
    'lat_centroide',
    'lng_centroide',
  ];

  const escapeCsv = (val: string | number | null | undefined) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = items.map((item) =>
    [
      item.numAnp,
      item.idAnp,
      item.idDof,
      item.nombre,
      item.catManejo,
      CATEGORY_META[item.catManejo]?.label ?? item.catManejo,
      item.estados,
      item.region,
      item.superficie.toFixed(4),
      item.sTerres.toFixed(4),
      item.sMarina.toFixed(4),
      item.primDec ?? '',
      item.ultDof ?? '',
      item.pm ?? '',
      item.certSinap ?? '',
      item.centroid.lat,
      item.centroid.lng,
    ]
      .map(escapeCsv)
      .join(',')
  );

  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
