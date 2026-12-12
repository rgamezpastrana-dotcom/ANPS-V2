import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  MapContainer,
  ScaleControl,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import {
  AlertTriangle,
  Crosshair,
  Expand,
  Layers,
  LocateFixed,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  X,
} from 'lucide-react';
import {
  AnpCategoryCode,
  AnpRecord,
  BasemapType,
  CATEGORY_META,
  CATEGORY_ORDER,
  formatCompactHa,
  formatDateEs,
  formatDms,
  formatHectares,
} from '../types/anp';
import { BASEMAP_ORDER, BASEMAP_SPECS } from '../config/basemaps';
import {
  AnpSpatialGridIndex,
  ClientIdentifyResponse,
  buildFallbackFeatureCollection,
  identifyAnpAtCoordinate,
  litePolygonsById,
  loadFullAnpGeoJson,
} from '../utils/spatialIndex';
import mexicoStatesRaw from '../data/mexicoStatesOutline.json';

// Encuadre nacional completo que abarca las 232 ANP federales (continentales, insulares y marinas)
const MEXICO_CENTER: [number, number] = [22.226, -102.016];
const MEXICO_ZOOM = 5;
const ALL_ANPS_BOUNDS = L.latLngBounds(
  L.latLng(11.9686, -118.63438),
  L.latLng(32.48333, -85.39723)
);

type MexicoStateOutline = {
  name: string;
  rings: number[][][];
};

const mexicoStatesGeoJson: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: (mexicoStatesRaw as MexicoStateOutline[]).map((st, idx) => ({
    type: 'Feature',
    id: `mx-state-${idx}`,
    properties: { idx, name: st.name },
    geometry: {
      type: 'MultiPolygon',
      coordinates: st.rings.map((ring) => [ring]),
    },
  })),
};

interface AnpMapStageProps {
  allAnps: AnpRecord[];
  filteredAnps: AnpRecord[];
  selectedAnp: AnpRecord | null;
  selectedState: string;
  basemap: BasemapType;
  onChangeBasemap: (next: BasemapType) => void;
  onSelectAnp: (anp: AnpRecord | null) => void;
  focusRequestTick: number;
  onGeometryLoaded?: (idAnp: string, geojson: unknown, source: string) => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildAnpPopupHtml(anp: AnpRecord): string {
  const cat = CATEGORY_META[anp.catManejo];
  return `
    <div style="min-width:225px;max-width:270px;font-family:'IBM Plex Sans',system-ui,sans-serif;color:#0f172a;">
      <div style="font-size:10px;font-weight:700;color:${cat.stroke};letter-spacing:0.02em;">
        ${escapeHtml(cat.label)} (${cat.code}) · ${escapeHtml(anp.idAnp)}
      </div>
      <div style="margin-top:3px;font-size:13px;font-weight:700;line-height:1.25;color:#020617;">
        ${escapeHtml(anp.nombre)}
      </div>
      <div style="margin-top:3px;font-size:11px;color:#475569;">
        ${escapeHtml(anp.estados)}
      </div>
      <div style="margin-top:8px;padding-top:6px;border-top:1px solid #e2e8f0;display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">
        <div>
          <div style="font-size:10px;color:#64748b;">Superficie total</div>
          <div style="font-family:'IBM Plex Mono',monospace;font-weight:600;">${formatHectares(anp.superficie, 1)} ha</div>
        </div>
        <div>
          <div style="font-size:10px;color:#64748b;">Primer decreto</div>
          <div style="font-family:'IBM Plex Mono',monospace;font-weight:600;">${escapeHtml(formatDateEs(anp.primDec))}</div>
        </div>
        <div>
          <div style="font-size:10px;color:#64748b;">Terrestre</div>
          <div style="font-family:'IBM Plex Mono',monospace;">${formatCompactHa(anp.sTerres)}</div>
        </div>
        <div>
          <div style="font-size:10px;color:#64748b;">Marina</div>
          <div style="font-family:'IBM Plex Mono',monospace;">${formatCompactHa(anp.sMarina)}</div>
        </div>
      </div>
    </div>
  `;
}

interface LeafletControllerProps {
  allAnpsById: Record<string, AnpRecord>;
  filteredAnps: AnpRecord[];
  selectedAnp: AnpRecord | null;
  selectedState: string;
  basemap: BasemapType;
  showVectors: boolean;
  vectorOpacity: number;
  showCentroids: boolean;
  showMexicoStates: boolean;
  identifyMode: boolean;
  identifyResult: ClientIdentifyResponse | null;
  focusRequestTick: number;
  resetTick: number;
  zoomDeltaTick: { delta: number; seq: number };
  onSelectAnp: (anp: AnpRecord) => void;
  onHoverAnp: (anp: AnpRecord | null) => void;
  onCursorMove: (coords: { lat: number; lng: number } | null) => void;
  onIdentifyCoords: (lat: number, lng: number) => void;
  onGeometryLoaded?: (idAnp: string, geojson: unknown, source: string) => void;
}

const LeafletLayersController: React.FC<LeafletControllerProps> = ({
  allAnpsById,
  filteredAnps,
  selectedAnp,
  selectedState,
  basemap,
  showVectors,
  vectorOpacity,
  showCentroids,
  showMexicoStates,
  identifyMode,
  identifyResult,
  focusRequestTick,
  resetTick,
  zoomDeltaTick,
  onSelectAnp,
  onHoverAnp,
  onCursorMove,
  onIdentifyCoords,
  onGeometryLoaded,
}) => {
  const map = useMap();

  const canvasRendererRef = useRef<L.Canvas | null>(null);
  const statesLayerRef = useRef<L.GeoJSON | null>(null);
  const vectorsLayerRef = useRef<L.GeoJSON | null>(null);
  const selectedLayerRef = useRef<L.GeoJSON | null>(null);
  const centroidsLayerRef = useRef<L.LayerGroup | null>(null);
  const probeMarkerRef = useRef<L.CircleMarker | null>(null);

  const selectedIdRef = useRef<string | null>(selectedAnp?.idAnp ?? null);
  const identifyModeRef = useRef<boolean>(identifyMode);
  const vectorOpacityRef = useRef<number>(vectorOpacity);
  const onSelectRef = useRef(onSelectAnp);
  const onHoverRef = useRef(onHoverAnp);
  const onIdentifyRef = useRef(onIdentifyCoords);
  const onGeometryLoadedRef = useRef(onGeometryLoaded);
  const allByIdRef = useRef(allAnpsById);
  const prevStateRef = useRef<string>(selectedState);

  selectedIdRef.current = selectedAnp?.idAnp ?? null;
  identifyModeRef.current = identifyMode;
  vectorOpacityRef.current = vectorOpacity;
  onSelectRef.current = onSelectAnp;
  onHoverRef.current = onHoverAnp;
  onIdentifyRef.current = onIdentifyCoords;
  onGeometryLoadedRef.current = onGeometryLoaded;
  allByIdRef.current = allAnpsById;

  // Ensure a shared Canvas renderer exists for 60fps vector performance
  const getCanvasRenderer = useCallback(() => {
    if (!canvasRendererRef.current) {
      canvasRendererRef.current = L.canvas({ padding: 0.5 });
    }
    return canvasRendererRef.current;
  }, []);

  // Mousemove & map click handlers
  useMapEvents({
    mousemove(e) {
      onCursorMove({ lat: e.latlng.lat, lng: e.latlng.lng });
    },
    mouseout() {
      onCursorMove(null);
    },
    click(e) {
      if (identifyModeRef.current) {
        onIdentifyRef.current(e.latlng.lat, e.latlng.lng);
      }
    },
  });

  // Update dynamic Leaflet attribution control per basemap + CONABIO
  useEffect(() => {
    const spec = BASEMAP_SPECS[basemap];
    const ctrl = map.attributionControl;
    if (!ctrl) return;
    ctrl.setPrefix(
      '<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a> · CONABIO / CONANP (2026)'
    );
    // Clear previous non-tile manual attribution if basemap === 'none'
    const anyCtrl = ctrl as unknown as { _attributions?: Record<string, number> };
    if (basemap === 'none') {
      ctrl.addAttribution(spec.attribution);
      return () => {
        if (anyCtrl._attributions?.[spec.attribution]) {
          ctrl.removeAttribution(spec.attribution);
        }
      };
    }
  }, [map, basemap]);

  // Programmatic Zoom In / Zoom Out buttons
  useEffect(() => {
    if (zoomDeltaTick.seq === 0) return;
    if (zoomDeltaTick.delta > 0) map.zoomIn();
    else map.zoomOut();
  }, [map, zoomDeltaTick]);

  const fitAllAnpsView = useCallback(
    (animate: boolean) => {
      map.fitBounds(ALL_ANPS_BOUNDS, {
        padding: [24, 24],
        maxZoom: 6,
        animate,
      });
    },
    [map]
  );

  // Encuadre inicial que abarca las 232 ANP federales
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      map.invalidateSize({ animate: false, pan: false });
      if (!selectedIdRef.current && prevStateRef.current === 'ALL') {
        fitAllAnpsView(false);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [map, fitAllAnpsView]);

  // Restablecer vista a las 232 ANP federales
  useEffect(() => {
    if (resetTick === 0) return;
    fitAllAnpsView(true);
  }, [resetTick, fitAllAnpsView]);

  // Auto-frame when user selects a Mexican state/entity
  useEffect(() => {
    const prevState = prevStateRef.current;
    prevStateRef.current = selectedState;
    if (prevState === selectedState) return;

    if (selectedState === 'ALL') {
      if (!selectedIdRef.current) {
        fitAllAnpsView(true);
      }
      return;
    }

    const stateAnps = Object.values(allByIdRef.current).filter((a) =>
      a.estadosList.includes(selectedState)
    );
    if (stateAnps.length === 0) return;

    const bounds = L.latLngBounds([]);
    for (const item of stateAnps) {
      const [minLng, minLat, maxLng, maxLat] = item.bbox;
      bounds.extend([minLat, minLng]);
      bounds.extend([maxLat, maxLng]);
    }
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [52, 52], maxZoom: 11 });
    }
  }, [map, selectedState]);

  // Auto-frame when selectedAnp or explicit focusRequestTick changes
  useEffect(() => {
    if (!selectedAnp) return;
    const [minLng, minLat, maxLng, maxLat] = selectedAnp.bbox;
    const bounds = L.latLngBounds([minLat, minLng], [maxLat, maxLng]);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [56, 56], maxZoom: 13 });
    }
  }, [map, selectedAnp?.idAnp, focusRequestTick]);

  // Keep map size synchronized on container resize (e.g., sidebar/drawer toggle or fullscreen)
  useEffect(() => {
    const container = map.getContainer();
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [map]);

  // 1. Mexico 32-state contour layer (essential on "Sin mapa base" and optional on other basemaps)
  useEffect(() => {
    const shouldShow = showMexicoStates || basemap === 'none';
    if (!shouldShow) {
      if (statesLayerRef.current) {
        map.removeLayer(statesLayerRef.current);
        statesLayerRef.current = null;
      }
      return;
    }

    const renderer = getCanvasRenderer();
    if (!statesLayerRef.current) {
      statesLayerRef.current = L.geoJSON(mexicoStatesGeoJson, {
        interactive: false,
        style: () => ({
          renderer,
          fillColor: basemap === 'none' ? '#f8fafc' : 'transparent',
          fillOpacity: basemap === 'none' ? 1 : 0,
          color: basemap === 'satellite' || basemap === 'hybrid' ? '#e2e8f0' : '#64748b',
          weight: basemap === 'none' ? 1.1 : 0.8,
          opacity: basemap === 'none' ? 0.9 : 0.55,
        }),
      }).addTo(map);
      statesLayerRef.current.bringToBack();
    } else {
      statesLayerRef.current.setStyle({
        fillColor: basemap === 'none' ? '#f8fafc' : 'transparent',
        fillOpacity: basemap === 'none' ? 1 : 0,
        color: basemap === 'satellite' || basemap === 'hybrid' ? '#e2e8f0' : '#64748b',
        weight: basemap === 'none' ? 1.1 : 0.8,
        opacity: basemap === 'none' ? 0.9 : 0.55,
      });
    }
  }, [map, showMexicoStates, basemap, getCanvasRenderer]);

  // 2. Filtered interactive ANP vector polygons (Canvas-rendered GeoJSON in WGS 84 -> Web Mercator)
  const buildBaseStyle = useCallback(
    (idAnp: string, catCode: AnpCategoryCode): L.PathOptions => {
      const meta = CATEGORY_META[catCode] ?? CATEGORY_META.RB;
      const isSelected = idAnp === selectedIdRef.current;
      const opacityScale = vectorOpacityRef.current;
      return {
        fillColor: meta.color,
        fillOpacity: isSelected ? 0.1 : Math.min(0.85, meta.fillOpacity * opacityScale * 1.45),
        color: isSelected ? '#0f172a' : meta.stroke,
        weight: isSelected ? 1.8 : 1.15,
        opacity: Math.min(1, 0.85 * opacityScale + 0.15),
        fillRule: 'evenodd',
      };
    },
    []
  );

  useEffect(() => {
    if (vectorsLayerRef.current) {
      map.removeLayer(vectorsLayerRef.current);
      vectorsLayerRef.current = null;
    }

    if (!showVectors) return;

    const renderer = getCanvasRenderer();
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: filteredAnps
        .filter((anp) => Boolean(litePolygonsById[anp.idAnp]))
        .map((anp) => ({
          type: 'Feature',
          id: anp.idAnp,
          geometry: litePolygonsById[anp.idAnp],
          properties: {
            idAnp: anp.idAnp,
            catManejo: anp.catManejo,
            nombre: anp.nombre,
          },
        })),
    };

    const layer = L.geoJSON(fc, {
      style: (feature) => {
        const idAnp = String(feature?.properties?.idAnp || '');
        const cat = String(feature?.properties?.catManejo || 'RB') as AnpCategoryCode;
        return {
          renderer,
          ...buildBaseStyle(idAnp, cat),
        };
      },
      onEachFeature: (feature, featureLayer) => {
        const idAnp = String(feature.properties?.idAnp || '');
        const cat = String(feature.properties?.catManejo || 'RB') as AnpCategoryCode;

        featureLayer.on('mouseover', () => {
          const path = featureLayer as L.Path;
          path.setStyle({
            fillOpacity: Math.min(0.85, 0.48 * vectorOpacityRef.current + 0.12),
            weight: 2.2,
            color: '#0f172a',
          });
          onHoverRef.current(allByIdRef.current[idAnp] ?? null);
        });

        featureLayer.on('mouseout', () => {
          const path = featureLayer as L.Path;
          path.setStyle(buildBaseStyle(idAnp, cat));
          onHoverRef.current(null);
        });

        featureLayer.on('click', (ev: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(ev);
          if (identifyModeRef.current) {
            onIdentifyRef.current(ev.latlng.lat, ev.latlng.lng);
            return;
          }
          const record = allByIdRef.current[idAnp];
          if (record) {
            onSelectRef.current(record);
            L.popup({ maxWidth: 290, className: 'anp-leaflet-popup' })
              .setLatLng(ev.latlng)
              .setContent(buildAnpPopupHtml(record))
              .openOn(map);
          }
        });
      },
    });

    layer.addTo(map);
    vectorsLayerRef.current = layer;

    if (selectedLayerRef.current) {
      selectedLayerRef.current.bringToFront();
    }
  }, [map, filteredAnps, showVectors, buildBaseStyle, getCanvasRenderer]);

  // Update opacity dynamically without rebuilding GeoJSON layer
  useEffect(() => {
    if (!vectorsLayerRef.current) return;
    vectorsLayerRef.current.eachLayer((sub) => {
      const geoSub = sub as L.GeoJSON & { feature?: GeoJSON.Feature };
      const idAnp = String(geoSub.feature?.properties?.idAnp || '');
      const cat = String(geoSub.feature?.properties?.catManejo || 'RB') as AnpCategoryCode;
      (sub as L.Path).setStyle(buildBaseStyle(idAnp, cat));
    });
  }, [vectorOpacity, selectedAnp?.idAnp, buildBaseStyle]);

  // 3. Highlighted Selected ANP Layer with progressive loading of original full-precision CONABIO GeoJSON (preserving all holes)
  const selectedId = selectedAnp?.idAnp ?? null;
  const selectedCat = selectedAnp?.catManejo ?? 'RB';

  useEffect(() => {
    if (selectedLayerRef.current) {
      map.removeLayer(selectedLayerRef.current);
      selectedLayerRef.current = null;
    }

    if (!selectedId || !selectedAnp) return;

    const renderer = getCanvasRenderer();
    const meta = CATEGORY_META[selectedCat] ?? CATEGORY_META.RB;
    const highlightStyle: L.PathOptions = {
      renderer,
      fillColor: meta.color,
      fillOpacity: Math.min(0.6, 0.32 * vectorOpacityRef.current + 0.08),
      color: '#0f172a',
      weight: 2.6,
      opacity: 1,
      fillRule: 'evenodd',
    };

    const mountHighlight = (fc: GeoJSON.GeoJsonObject) => {
      if (selectedLayerRef.current) {
        map.removeLayer(selectedLayerRef.current);
      }
      selectedLayerRef.current = L.geoJSON(fc, {
        interactive: false,
        style: () => highlightStyle,
      }).addTo(map);
      selectedLayerRef.current.bringToFront();
    };

    // Immediately show overview geometry while progressively fetching full-resolution GeoJSON
    const fallbackFc = buildFallbackFeatureCollection(selectedAnp);
    if (fallbackFc) {
      mountHighlight(fallbackFc as unknown as GeoJSON.GeoJsonObject);
    }

    const controller = new AbortController();
    void loadFullAnpGeoJson(selectedId, controller.signal).then((fullFc) => {
      if (controller.signal.aborted) return;
      if (fullFc) {
        mountHighlight(fullFc as unknown as GeoJSON.GeoJsonObject);
        onGeometryLoadedRef.current?.(selectedId, fullFc, 'conabio-original-geojson');
      } else if (fallbackFc) {
        onGeometryLoadedRef.current?.(selectedId, fallbackFc, 'conabio-overview');
      }
    });

    return () => {
      controller.abort();
    };
  }, [map, selectedId, selectedCat, selectedAnp, getCanvasRenderer]);

  // 4. Canvas CircleMarker Centroids Layer (high-performance replacement for 232 DOM markers)
  useEffect(() => {
    if (centroidsLayerRef.current) {
      map.removeLayer(centroidsLayerRef.current);
      centroidsLayerRef.current = null;
    }

    const items = showCentroids ? filteredAnps : selectedAnp ? [selectedAnp] : [];
    if (items.length === 0) return;

    const renderer = getCanvasRenderer();
    const group = L.layerGroup();

    for (const anp of items) {
      const isSelected = selectedAnp?.idAnp === anp.idAnp;
      const cat = CATEGORY_META[anp.catManejo];
      const marker = L.circleMarker([anp.centroid.lat, anp.centroid.lng], {
        renderer,
        radius: isSelected ? 7.5 : 4,
        fillColor: cat.color,
        fillOpacity: isSelected ? 1 : 0.92,
        color: isSelected ? '#0f172a' : '#ffffff',
        weight: isSelected ? 2.5 : 1.25,
      });

      marker.on('mouseover', () => onHoverRef.current(anp));
      marker.on('mouseout', () => onHoverRef.current(null));
      marker.on('click', (ev: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(ev);
        if (identifyModeRef.current) {
          onIdentifyRef.current(anp.centroid.lat, anp.centroid.lng);
          return;
        }
        onSelectRef.current(anp);
        L.popup({ maxWidth: 290, className: 'anp-leaflet-popup' })
          .setLatLng([anp.centroid.lat, anp.centroid.lng])
          .setContent(buildAnpPopupHtml(anp))
          .openOn(map);
      });

      group.addLayer(marker);
    }

    group.addTo(map);
    centroidsLayerRef.current = group;
  }, [map, filteredAnps, showCentroids, selectedAnp, getCanvasRenderer]);

  // 5. Coordinate Identify Probe Marker
  useEffect(() => {
    if (probeMarkerRef.current) {
      map.removeLayer(probeMarkerRef.current);
      probeMarkerRef.current = null;
    }
    if (!identifyResult) return;
    const { lat, lng } = identifyResult.coordinates;
    probeMarkerRef.current = L.circleMarker([lat, lng], {
      radius: 7,
      fillColor: '#ffffff',
      fillOpacity: 1,
      color: '#0f172a',
      weight: 2.5,
    }).addTo(map);
  }, [map, identifyResult]);

  // Full cleanup on unmount to release all Leaflet canvas/layer memory
  useEffect(() => {
    return () => {
      if (statesLayerRef.current) map.removeLayer(statesLayerRef.current);
      if (vectorsLayerRef.current) map.removeLayer(vectorsLayerRef.current);
      if (selectedLayerRef.current) map.removeLayer(selectedLayerRef.current);
      if (centroidsLayerRef.current) map.removeLayer(centroidsLayerRef.current);
      if (probeMarkerRef.current) map.removeLayer(probeMarkerRef.current);
      canvasRendererRef.current = null;
    };
  }, [map]);

  return null;
};

export const AnpMapStage: React.FC<AnpMapStageProps> = ({
  allAnps,
  filteredAnps,
  selectedAnp,
  selectedState,
  basemap,
  onChangeBasemap,
  onSelectAnp,
  focusRequestTick,
  onGeometryLoaded,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [showVectors, setShowVectors] = useState(true);
  const [vectorOpacity, setVectorOpacity] = useState(0.75);
  const [showCentroids, setShowCentroids] = useState(true);
  const [showMexicoStates, setShowMexicoStates] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [basemapMenuOpen, setBasemapMenuOpen] = useState(false);

  const [identifyMode, setIdentifyMode] = useState(false);
  const [identifying, setIdentifying] = useState(false);
  const [identifyResult, setIdentifyResult] = useState<ClientIdentifyResponse | null>(null);
  const [hoveredAnp, setHoveredAnp] = useState<AnpRecord | null>(null);
  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [resetTick, setResetTick] = useState(0);
  const [zoomDeltaTick, setZoomDeltaTick] = useState({ delta: 0, seq: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Tile failure resilience: auto-fallback without ever freezing the app
  const [usingFallbackTiles, setUsingFallbackTiles] = useState(false);
  const [tileNotice, setTileNotice] = useState<string | null>(null);
  const tileErrorCountRef = useRef(0);
  const identifyAbortRef = useRef<AbortController | null>(null);

  const allAnpsById = useMemo<Record<string, AnpRecord>>(
    () => Object.fromEntries(allAnps.map((a) => [a.idAnp, a])),
    [allAnps]
  );

  // Build O(1) spatial bounding-box grid index once over all 232 ANPs
  const spatialIndex = useMemo(() => new AnpSpatialGridIndex(allAnps), [allAnps]);

  // Dynamic category counts for the cartographic legend
  const filteredCategoryCounts = useMemo(() => {
    const counts: Record<AnpCategoryCode, number> = {
      RB: 0,
      PN: 0,
      APFF: 0,
      APRN: 0,
      SANT: 0,
      MN: 0,
    };
    for (const item of filteredAnps) {
      counts[item.catManejo] += 1;
    }
    return counts;
  }, [filteredAnps]);

  // Reset tile fallback state when user switches basemap
  useEffect(() => {
    setUsingFallbackTiles(false);
    setTileNotice(null);
    tileErrorCountRef.current = 0;
  }, [basemap]);

  // Sync fullscreen state with browser Fullscreen API
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Abort any in-flight identify request on unmount
  useEffect(() => {
    return () => {
      identifyAbortRef.current?.abort();
    };
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && stageRef.current?.requestFullscreen) {
        await stageRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Gracefully ignored in restricted iframes
    }
  };

  const handleTileError = useCallback(() => {
    tileErrorCountRef.current += 1;
    if (tileErrorCountRef.current < 4) return;

    const spec = BASEMAP_SPECS[basemap];
    if (!usingFallbackTiles && spec.fallbackLayer) {
      setUsingFallbackTiles(true);
      setTileNotice(
        `El proveedor principal de «${spec.shortLabel}» presentó intermitencias; se activó automáticamente el mapa base de respaldo.`
      );
    } else if (!tileNotice) {
      setTileNotice(
        `No fue posible cargar las teselas de «${spec.shortLabel}». Puede continuar consultando todas las capas vectoriales o cambiar a «Sin mapa base».`
      );
    }
  }, [basemap, usingFallbackTiles, tileNotice]);

  const runIdentify = useCallback(
    async (lat: number, lng: number) => {
      identifyAbortRef.current?.abort();
      const controller = new AbortController();
      identifyAbortRef.current = controller;

      setIdentifying(true);
      setIdentifyResult(null);
      try {
        const res = await identifyAnpAtCoordinate(
          lat,
          lng,
          allAnps,
          spatialIndex,
          controller.signal
        );
        if (controller.signal.aborted) return;
        setIdentifyResult(res);
        if (res.matches.length === 1) {
          onSelectAnp(res.matches[0]);
        }
      } catch {
        if (!controller.signal.aborted) {
          setIdentifyResult({
            coordinates: { lat, lng },
            matches: [],
            nearest: null,
            source: 'conabio-overview',
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setIdentifying(false);
        }
      }
    },
    [allAnps, spatialIndex, onSelectAnp]
  );

  const activeBasemapSpec = BASEMAP_SPECS[basemap];
  const activeTileLayers =
    usingFallbackTiles && activeBasemapSpec.fallbackLayer
      ? [activeBasemapSpec.fallbackLayer]
      : activeBasemapSpec.layers;

  return (
    <div
      ref={stageRef}
      className={`relative h-full w-full overflow-hidden ${
        basemap === 'none' ? 'bg-white' : 'bg-slate-100'
      } ${identifyMode ? 'leaflet-identify-cursor' : ''}`}
    >
      <MapContainer
        center={MEXICO_CENTER}
        zoom={MEXICO_ZOOM}
        zoomSnap={0.25}
        zoomDelta={1}
        minZoom={3.5}
        maxZoom={18}
        zoomControl={false}
        preferCanvas={true}
        worldCopyJump={false}
        className={`h-full w-full ${basemap === 'none' ? 'leaflet-white-canvas' : ''}`}
      >
        {/* Authorized Open / Key-Free Tile Layers */}
        {activeTileLayers.map((layer, idx) => (
          <TileLayer
            key={`${basemap}-${usingFallbackTiles ? 'fb' : 'pri'}-${idx}`}
            url={layer.url}
            subdomains={layer.subdomains ?? 'abc'}
            maxZoom={layer.maxZoom}
            maxNativeZoom={layer.maxNativeZoom ?? layer.maxZoom}
            opacity={layer.opacity ?? 1}
            attribution={idx === 0 ? activeBasemapSpec.attribution : ''}
            crossOrigin="anonymous"
            eventHandlers={{
              tileerror: handleTileError,
            }}
          />
        ))}

        {/* Dynamic Metric Scale Bar */}
        <ScaleControl position="bottomright" metric={true} imperial={false} maxWidth={140} />

        {/* Canvas Vector Layers, Centroids, State Outlines & Spatial Sync */}
        <LeafletLayersController
          allAnpsById={allAnpsById}
          filteredAnps={filteredAnps}
          selectedAnp={selectedAnp}
          selectedState={selectedState}
          basemap={basemap}
          showVectors={showVectors}
          vectorOpacity={vectorOpacity}
          showCentroids={showCentroids}
          showMexicoStates={showMexicoStates}
          identifyMode={identifyMode}
          identifyResult={identifyResult}
          focusRequestTick={focusRequestTick}
          resetTick={resetTick}
          zoomDeltaTick={zoomDeltaTick}
          onSelectAnp={onSelectAnp}
          onHoverAnp={setHoveredAnp}
          onCursorMove={setCursorCoords}
          onIdentifyCoords={runIdentify}
          onGeometryLoaded={onGeometryLoaded}
        />
      </MapContainer>

      {/* Top-Left Map Controls HUD */}
      <div className="no-print pointer-events-none absolute top-3 left-3 z-[420] flex flex-wrap items-start gap-2 max-w-[calc(100%-8.5rem)]">
        {/* 7-Basemap Open-Source Selector */}
        <div className="pointer-events-auto relative">
          {/* Desktop Segmented Bar for wide screens */}
          <div
            className="hidden xl:flex items-center border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur-xs"
            role="group"
            aria-label="Selector de mapa base"
          >
            {BASEMAP_ORDER.map((id) => {
              const spec = BASEMAP_SPECS[id];
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChangeBasemap(id)}
                  title={`${spec.label} — ${spec.description}`}
                  className={`px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-emerald-800 ${
                    basemap === id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {spec.shortLabel}
                </button>
              );
            })}
          </div>

          {/* Compact Dropdown Selector for medium/small viewports */}
          <div className="xl:hidden">
            <button
              type="button"
              onClick={() => setBasemapMenuOpen((v) => !v)}
              className="flex items-center gap-1.5 border border-slate-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-800 shadow-sm hover:bg-slate-50"
              aria-expanded={basemapMenuOpen}
              aria-label="Seleccionar mapa base"
            >
              <span className="text-slate-500">Base:</span>
              <span className="font-semibold text-slate-950">{activeBasemapSpec.shortLabel}</span>
            </button>
            {basemapMenuOpen && (
              <div className="absolute left-0 top-full mt-1 w-64 border border-slate-200 bg-white p-1.5 shadow-lg">
                {BASEMAP_ORDER.map((id) => {
                  const spec = BASEMAP_SPECS[id];
                  const active = basemap === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        onChangeBasemap(id);
                        setBasemapMenuOpen(false);
                      }}
                      className={`block w-full px-2.5 py-1.5 text-left transition-colors ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-semibold">{spec.shortLabel}</div>
                      <div
                        className={`text-[10px] ${
                          active ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {spec.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Identify Coordinate Mode Toggle */}
        <button
          type="button"
          onClick={() => {
            setIdentifyMode((prev) => {
              const next = !prev;
              if (!next) setIdentifyResult(null);
              return next;
            });
          }}
          className={`pointer-events-auto flex items-center gap-1.5 border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-emerald-800 ${
            identifyMode
              ? 'border-emerald-900 bg-emerald-900 text-white'
              : 'border-slate-200 bg-white/95 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
          }`}
          title="Haga clic en cualquier coordenada de México para identificar si pertenece a una ANP federal"
        >
          <Crosshair className="h-3.5 w-3.5" />
          <span>{identifyMode ? 'Identificación activa' : 'Identificar punto'}</span>
        </button>

        {/* Reset Extent */}
        <button
          type="button"
          onClick={() => setResetTick((t) => t + 1)}
          className="pointer-events-auto flex items-center gap-1.5 border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 shadow-sm transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-emerald-800"
          title="Restablecer encuadre de la República Mexicana"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Vista México</span>
        </button>
      </div>

      {/* Non-blocking Tile Provider Resilience Notice */}
      {tileNotice && (
        <div className="no-print absolute top-14 left-3 z-[425] flex max-w-md items-start gap-2 border border-amber-300 bg-amber-50/95 px-3 py-2 text-xs text-amber-950 shadow-sm">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
          <div className="min-w-0 flex-1">
            <p className="leading-snug">{tileNotice}</p>
            {basemap !== 'none' && (
              <button
                type="button"
                onClick={() => onChangeBasemap('none')}
                className="mt-1 font-semibold text-emerald-900 underline hover:text-emerald-700"
              >
                Cambiar a Sin mapa base (fondo blanco)
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setTileNotice(null)}
            className="p-0.5 text-amber-700 hover:text-amber-950"
            aria-label="Cerrar aviso cartográfico"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top-Right Layers, Legend & Navigation Controls */}
      <div className="no-print absolute top-3 right-3 z-[420] flex flex-col items-end gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="flex h-8 w-8 items-center justify-center border border-slate-200 bg-white/95 text-slate-700 shadow-sm transition-colors hover:bg-slate-50 hover:text-slate-950"
            title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setLayersOpen((prev) => !prev)}
            className={`flex items-center gap-1.5 border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-emerald-800 ${
              layersOpen
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white/95 text-slate-700 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Capas y leyenda</span>
          </button>
        </div>

        {/* Zoom +/- Vertical Control */}
        {!layersOpen && (
          <div className="flex flex-col border border-slate-200 bg-white/95 shadow-sm">
            <button
              type="button"
              onClick={() => setZoomDeltaTick((z) => ({ delta: 1, seq: z.seq + 1 }))}
              className="flex h-8 w-8 items-center justify-center border-b border-slate-200 text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950"
              title="Acercar"
              aria-label="Acercar mapa"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoomDeltaTick((z) => ({ delta: -1, seq: z.seq + 1 }))}
              className="flex h-8 w-8 items-center justify-center text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950"
              title="Alejar"
              aria-label="Alejar mapa"
            >
              <Minus className="h-4 w-4" />
            </button>
          </div>
        )}

        {layersOpen && (
          <div className="w-76 max-h-[calc(100vh-8rem)] overflow-y-auto border border-slate-200 bg-white/98 p-4 shadow-md backdrop-blur-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <span className="text-xs font-semibold text-slate-900">Capas cartográficas (WGS 84)</span>
              <button
                type="button"
                onClick={() => setLayersOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Cerrar panel de capas"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={showVectors}
                    onChange={(e) => setShowVectors(e.target.checked)}
                    className="mt-0.5 accent-emerald-800"
                  />
                  <span>
                    <span className="block font-medium text-slate-900">
                      Poligonales ANP ({filteredAnps.length} / {allAnps.length})
                    </span>
                    <span className="text-slate-500">
                      Multipolígonos y huecos oficiales CONABIO (Canvas)
                    </span>
                  </span>
                </label>

                {showVectors && (
                  <div className="mt-2 pl-6">
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>Transparencia / Opacidad</span>
                      <span className="font-mono tabular-nums">
                        {Math.round(vectorOpacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={vectorOpacity}
                      onChange={(e) => setVectorOpacity(Number(e.target.value))}
                      className="mt-1 w-full accent-emerald-800"
                    />
                  </div>
                )}
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 border-t border-slate-100 pt-2.5">
                <input
                  type="checkbox"
                  checked={showCentroids}
                  onChange={(e) => setShowCentroids(e.target.checked)}
                  className="mt-0.5 accent-emerald-800"
                />
                <span>
                  <span className="block font-medium text-slate-900">Marcadores de centroides</span>
                  <span className="text-slate-500">Ubica ANP pequeñas y santuarios costeros</span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 border-t border-slate-100 pt-2.5">
                <input
                  type="checkbox"
                  checked={showMexicoStates || basemap === 'none'}
                  disabled={basemap === 'none'}
                  onChange={(e) => setShowMexicoStates(e.target.checked)}
                  className="mt-0.5 accent-emerald-800"
                />
                <span>
                  <span className="block font-medium text-slate-900">
                    División estatal de México (32)
                  </span>
                  <span className="text-slate-500">
                    {basemap === 'none'
                      ? 'Activa por defecto en modo «Sin mapa base»'
                      : 'Límites estatales INEGI / CONABIO'}
                  </span>
                </span>
              </label>
            </div>

            {/* Dynamic Category Legend */}
            <div className="mt-4 border-t border-slate-200 pt-3">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
                <span>Leyenda (Art. 46 LGEEPA)</span>
                <span className="font-mono text-[10px] font-normal text-slate-500">
                  {filteredAnps.length} visibles
                </span>
              </div>
              <div className="mt-2 space-y-1.5">
                {CATEGORY_ORDER.map((code) => {
                  const meta = CATEGORY_META[code];
                  const count = filteredCategoryCounts[code];
                  return (
                    <div
                      key={code}
                      className={`flex items-center justify-between gap-2 text-xs ${
                        count === 0 ? 'opacity-40' : 'text-slate-700'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-3 w-3 shrink-0 border"
                          style={{
                            backgroundColor: `${meta.color}55`,
                            borderColor: meta.stroke,
                          }}
                        />
                        <span className="w-10 shrink-0 font-mono font-semibold text-slate-900">
                          {code}
                        </span>
                        <span className="truncate text-slate-600">{meta.label}</span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                        {count}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Active Basemap License Credit */}
            <div className="mt-3 border-t border-slate-100 pt-2.5 text-[10px] leading-snug text-slate-500">
              <div className="font-semibold text-slate-700">{activeBasemapSpec.label}</div>
              <div>Licencia: {activeBasemapSpec.license}</div>
            </div>
          </div>
        )}
      </div>

      {/* Identify Mode Banner / Result Card */}
      {(identifyMode || identifyResult) && (
        <div className="no-print absolute top-14 left-3 z-[420] w-80 max-w-[calc(100%-1.5rem)] border border-slate-200 bg-white/98 p-3.5 shadow-md backdrop-blur-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <LocateFixed className="h-3.5 w-3.5 text-emerald-800" />
              <span>Identificación espacial (WGS 84)</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setIdentifyResult(null);
                setIdentifyMode(false);
              }}
              className="p-0.5 text-slate-400 hover:text-slate-700"
              aria-label="Cerrar identificación"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {!identifyResult && !identifying && (
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Haga clic en cualquier punto terrestre o marino del mapa para consultar intersección espacial exacta (incluyendo huecos interiores) sobre las 232 poligonales federales.
            </p>
          )}

          {identifying && (
            <p className="mt-2 font-mono text-xs text-slate-600">
              Consultando intersección espacial...
            </p>
          )}

          {identifyResult && !identifying && (
            <div className="mt-2 space-y-2 text-xs">
              <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                {identifyResult.coordinates.lat.toFixed(5)}°, {identifyResult.coordinates.lng.toFixed(5)}° · WGS84
              </div>

              {identifyResult.matches.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="font-medium text-emerald-900">
                    {identifyResult.matches.length === 1
                      ? 'Punto ubicado dentro de 1 ANP federal:'
                      : `Punto ubicado dentro de ${identifyResult.matches.length} ANP federales:`}
                  </div>
                  {identifyResult.matches.map((anp) => (
                    <button
                      key={anp.idAnp}
                      type="button"
                      onClick={() => onSelectAnp(anp)}
                      className="flex w-full items-start justify-between gap-2 border border-slate-200 bg-slate-50 px-2.5 py-2 text-left transition-colors hover:border-emerald-800 hover:bg-white"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">{anp.nombre}</div>
                        <div className="text-[11px] text-slate-600">
                          {anp.catManejo} · {formatCompactHa(anp.superficie)}
                        </div>
                      </div>
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-800" />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-slate-600">
                    La coordenada consultada no intercepta ninguna poligonal de ANP federal vigente (septiembre 2026).
                  </p>
                  {identifyResult.nearest && (
                    <div className="border-t border-slate-100 pt-2">
                      <div className="text-[11px] text-slate-500">ANP federal más cercana</div>
                      <button
                        type="button"
                        onClick={() => onSelectAnp(identifyResult.nearest!.anp)}
                        className="mt-1 flex w-full items-center justify-between gap-2 border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left hover:border-slate-400 hover:bg-white"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-900">
                            {identifyResult.nearest.anp.nombre}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                            {identifyResult.nearest.anp.catManejo} · a {identifyResult.nearest.distanceKm} km (centroide)
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] font-medium text-emerald-800">Ver</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bottom-Right Orientation Indicator (North Arrow) above ScaleControl */}
      <div
        className="no-print pointer-events-none absolute right-3 bottom-14 z-[410] flex flex-col items-center border border-slate-200 bg-white/92 px-1.5 py-1 shadow-xs"
        aria-label="Indicador de orientación Norte"
        title="Norte geográfico (WGS 84)"
      >
        <span className="font-mono text-[9px] font-bold leading-none text-slate-900">N</span>
        <svg viewBox="0 0 20 26" className="mt-0.5 h-5 w-4" aria-hidden="true">
          <polygon points="10,2 16,22 10,17" fill="#0f172a" />
          <polygon points="10,2 4,22 10,17" fill="#ffffff" stroke="#0f172a" strokeWidth="1.2" />
        </svg>
      </div>

      {/* Bottom-Left Live Hover & WGS84 Coordinate HUD */}
      <div className="no-print pointer-events-none absolute bottom-3 left-3 z-[410] flex flex-col gap-1.5">
        {hoveredAnp && (
          <div className="border border-slate-200 bg-white/95 px-3 py-1.5 shadow-sm backdrop-blur-xs">
            <div className="text-xs font-semibold text-slate-900">{hoveredAnp.nombre}</div>
            <div className="text-[11px] text-slate-600 tabular-nums">
              {CATEGORY_META[hoveredAnp.catManejo].label} · {hoveredAnp.estados} ·{' '}
              <span className="font-mono">{formatCompactHa(hoveredAnp.superficie)}</span>
            </div>
          </div>
        )}
        <div className="inline-flex w-fit items-center gap-2 border border-slate-200 bg-white/92 px-2.5 py-1 font-mono text-[11px] text-slate-600 tabular-nums backdrop-blur-xs">
          {cursorCoords ? (
            <>
              <span>{formatDms(cursorCoords.lat, true)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatDms(cursorCoords.lng, false)}</span>
              <span aria-hidden="true" className="hidden md:inline">·</span>
              <span className="hidden md:inline text-slate-500">
                {cursorCoords.lat.toFixed(4)}°, {cursorCoords.lng.toFixed(4)}°
              </span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="hidden sm:inline text-slate-400">WGS84 / EPSG:4326</span>
            </>
          ) : (
            <span>CONABIO · cnb:anpsep2026gw · WGS84 / EPSG:4326</span>
          )}
        </div>
      </div>
    </div>
  );
};
