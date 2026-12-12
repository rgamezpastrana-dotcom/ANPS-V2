export type BasemapType =
  | 'osm'
  | 'topo'
  | 'relief'
  | 'satellite'
  | 'hybrid'
  | 'none';

export interface TileLayerSpec {
  url: string;
  subdomains?: string;
  maxZoom: number;
  maxNativeZoom?: number;
  opacity?: number;
}

export interface BasemapSpec {
  id: BasemapType;
  label: string;
  shortLabel: string;
  description: string;
  attribution: string;
  shortAttribution: string;
  license: string;
  corsExportSupported: boolean;
  /** Primary interactive tile layers (rendered in order) */
  layers: TileLayerSpec[];
  /** Optional automatic fallback layer if primary tiles fail */
  fallbackLayer?: TileLayerSpec;
  /** Tile URLs used for high-res CORS canvas export (PDF/PNG) */
  exportLayers: Array<{
    urlTemplate: string; // supports {z}, {x}, {y}
    maxZoom: number;
  }>;
  exportFallbackTemplate?: string;
}

export const BASEMAP_ORDER: BasemapType[] = [
  'osm',
  'topo',
  'relief',
  'satellite',
  'hybrid',
  'none',
];

export const BASEMAP_SPECS: Record<BasemapType, BasemapSpec> = {
  osm: {
    id: 'osm',
    label: 'Mapa convencional (OSM)',
    shortLabel: 'Convencional',
    description: 'Calles, localidades y vías de comunicación de OpenStreetMap',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    shortAttribution: 'Mapa base: © OpenStreetMap contributors (ODbL)',
    license: 'ODbL 1.0',
    corsExportSupported: true,
    layers: [
      {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        maxZoom: 19,
        maxNativeZoom: 19,
      },
    ],
    fallbackLayer: {
      url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
      subdomains: 'abcd',
      maxZoom: 19,
      maxNativeZoom: 19,
    },
    // CARTO Voyager (OSM-derived CDN) prevents OSM tile-server rate limiting during high-DPI PDF/PNG export
    exportLayers: [
      {
        urlTemplate: 'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
        maxZoom: 18,
      },
    ],
    exportFallbackTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
  },

  topo: {
    id: 'topo',
    label: 'Mapa topográfico (Esri World Topo)',
    shortLabel: 'Topográfico',
    description: 'Cartografía topográfica de tonos suaves con elevaciones, curvas de terreno e hidrografía',
    attribution:
      'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom, Intermap, iPC, USGS, FAO, NPS, NRCAN, GeoBase, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), and the GIS User Community',
    shortAttribution: 'Mapa base: Esri World Topo Map (Acceso público)',
    license: 'Esri Public Basemap Services',
    corsExportSupported: true,
    layers: [
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 18,
        maxNativeZoom: 18,
      },
    ],
    fallbackLayer: {
      url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
      subdomains: 'abcd',
      maxZoom: 18,
      maxNativeZoom: 18,
    },
    exportLayers: [
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 17,
      },
    ],
    exportFallbackTemplate:
      'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
  },

  relief: {
    id: 'relief',
    label: 'Mapa de relieve (Esri Shaded Relief)',
    shortLabel: 'Relieve',
    description: 'Relieve sombreado fisiográfico con referencias de localidades y límites',
    attribution:
      'Tiles &copy; Esri &mdash; Esri World Shaded Relief &amp; Reference Boundaries',
    shortAttribution: 'Mapa base: Esri World Shaded Relief (Acceso público)',
    license: 'Esri Public Basemap Services',
    corsExportSupported: true,
    layers: [
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 13,
        maxNativeZoom: 13,
      },
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 13,
        maxNativeZoom: 13,
        opacity: 0.72,
      },
    ],
    fallbackLayer: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      maxZoom: 16,
      maxNativeZoom: 16,
    },
    exportLayers: [
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 13,
      },
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 13,
      },
    ],
    exportFallbackTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
  },

  satellite: {
    id: 'satellite',
    label: 'Mapa satelital (Esri World Imagery)',
    shortLabel: 'Satelital',
    description: 'Imágenes satelitales y aéreas de alta resolución',
    attribution:
      'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, USDA, USGS, AeroGRID, IGN',
    shortAttribution: 'Mapa base: Esri World Imagery (Maxar, Earthstar Geographics)',
    license: 'Esri Public Basemap Services',
    corsExportSupported: true,
    layers: [
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 18,
        maxNativeZoom: 18,
      },
    ],
    exportLayers: [
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 17,
      },
    ],
  },

  hybrid: {
    id: 'hybrid',
    label: 'Mapa híbrido (Satélite + Etiquetas)',
    shortLabel: 'Híbrido',
    description: 'Imágenes satelitales con localidades, límites y vías de comunicación',
    attribution:
      'Tiles &copy; Esri &mdash; World Imagery, World Boundaries &amp; Places, World Transportation',
    shortAttribution: 'Mapa base: Esri World Imagery + Boundaries & Transportation',
    license: 'Esri Public Basemap Services',
    corsExportSupported: true,
    layers: [
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 18,
        maxNativeZoom: 18,
      },
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 18,
        maxNativeZoom: 18,
        opacity: 0.78,
      },
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 18,
        maxNativeZoom: 18,
        opacity: 0.92,
      },
    ],
    exportLayers: [
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 17,
      },
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 17,
      },
      {
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 17,
      },
    ],
  },

  none: {
    id: 'none',
    label: 'Sin mapa base (Fondo blanco)',
    shortLabel: 'Sin mapa',
    description: 'Lienzo blanco cartográfico con capas geográficas oficiales únicamente',
    attribution: 'Capas vectoriales oficiales: CONABIO / CONANP · INEGI (WGS 84)',
    shortAttribution: 'Cartografía vectorial oficial sobre fondo blanco (CONABIO / INEGI)',
    license: 'CC BY-NC 2.5 MX',
    corsExportSupported: true,
    layers: [],
    exportLayers: [],
  },
};

export const BASEMAP_LABELS: Record<BasemapType, string> = {
  osm: BASEMAP_SPECS.osm.label,
  topo: BASEMAP_SPECS.topo.label,
  relief: BASEMAP_SPECS.relief.label,
  satellite: BASEMAP_SPECS.satellite.label,
  hybrid: BASEMAP_SPECS.hybrid.label,
  none: BASEMAP_SPECS.none.label,
};
