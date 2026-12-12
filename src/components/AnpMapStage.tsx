import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  MapMouseEvent,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  Crosshair,
  Layers,
  LocateFixed,
  MapPin,
  Maximize2,
  X,
} from 'lucide-react';
import {
  AnpRecord,
  BasemapType,
  CATEGORY_META,
  CATEGORY_ORDER,
  formatCompactHa,
  formatDms,
} from '../types/anp';
import litePolygonsRaw from '../data/anpPolygonsLite.json';

const litePolygons = litePolygonsRaw as Record<
  string,
  { type: 'MultiPolygon'; coordinates: number[][][][] }
>;

const MEXICO_CENTER = { lat: 23.6345, lng: -102.5528 };
const MEXICO_ZOOM = 5;
const ORIGIN_SHIFT = 20037508.342789244;

function tileToMercatorBbox(x: number, y: number, zoom: number): string {
  const tiles = Math.pow(2, zoom);
  const res = (2 * ORIGIN_SHIFT) / tiles;
  const minX = -ORIGIN_SHIFT + x * res;
  const maxX = -ORIGIN_SHIFT + (x + 1) * res;
  const maxY = ORIGIN_SHIFT - y * res;
  const minY = ORIGIN_SHIFT - (y + 1) * res;
  return `${minX.toFixed(3)},${minY.toFixed(3)},${maxX.toFixed(3)},${maxY.toFixed(3)}`;
}

interface IdentifyResult {
  coordinates: { lat: number; lng: number };
  matches: AnpRecord[];
  nearest: { anp: AnpRecord; distanceKm: number } | null;
  source: string;
}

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

function MapLayersController({
  allAnpsById,
  filteredAnps,
  selectedAnp,
  selectedState,
  onSelectAnp,
  showVectors,
  showConabioWms,
  wmsOpacity,
  identifyMode,
  focusRequestTick,
  resetTick,
  onHoverAnp,
  onIdentifyCoords,
  onGeometryLoaded,
}: {
  allAnpsById: Record<string, AnpRecord>;
  filteredAnps: AnpRecord[];
  selectedAnp: AnpRecord | null;
  selectedState: string;
  onSelectAnp: (anp: AnpRecord) => void;
  showVectors: boolean;
  showConabioWms: boolean;
  wmsOpacity: number;
  identifyMode: boolean;
  focusRequestTick: number;
  resetTick: number;
  onHoverAnp: (anp: AnpRecord | null) => void;
  onIdentifyCoords: (lat: number, lng: number) => void;
  onGeometryLoaded?: (idAnp: string, geojson: unknown, source: string) => void;
}) {
  const map = useMap();
  const vectorLayerRef = useRef<google.maps.Data | null>(null);
  const selectedLayerRef = useRef<google.maps.Data | null>(null);
  const wmsOverlayRef = useRef<google.maps.ImageMapType | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const identifyModeRef = useRef<boolean>(identifyMode);
  const onSelectRef = useRef(onSelectAnp);
  const onHoverRef = useRef(onHoverAnp);
  const onIdentifyRef = useRef(onIdentifyCoords);
  const onGeometryLoadedRef = useRef(onGeometryLoaded);
  const allByIdRef = useRef(allAnpsById);
  const fetchedGeomCacheRef = useRef<Record<string, { geojson: unknown; source: string }>>({});

  selectedIdRef.current = selectedAnp?.idAnp ?? null;
  identifyModeRef.current = identifyMode;
  onSelectRef.current = onSelectAnp;
  onHoverRef.current = onHoverAnp;
  onIdentifyRef.current = onIdentifyCoords;
  onGeometryLoadedRef.current = onGeometryLoaded;
  allByIdRef.current = allAnpsById;

  const prevStateRef = useRef<string>(selectedState);

  // Reset camera to full Mexico extent
  useEffect(() => {
    if (!map || resetTick === 0) return;
    map.panTo(MEXICO_CENTER);
    map.setZoom(MEXICO_ZOOM);
  }, [map, resetTick]);

  // Smoothly fit bounds whenever the user selects a specific Mexican state/entity
  useEffect(() => {
    if (!map) return;
    const prevState = prevStateRef.current;
    prevStateRef.current = selectedState;
    if (prevState === selectedState) return;

    if (selectedState === 'ALL') {
      if (!selectedIdRef.current) {
        map.panTo(MEXICO_CENTER);
        map.setZoom(MEXICO_ZOOM);
      }
      return;
    }

    const stateAnps = Object.values(allByIdRef.current).filter((a) =>
      a.estadosList.includes(selectedState)
    );
    if (stateAnps.length === 0) return;

    const bounds = new google.maps.LatLngBounds();
    for (const item of stateAnps) {
      const [minLng, minLat, maxLng, maxLat] = item.bbox;
      bounds.extend({ lat: minLat, lng: minLng });
      bounds.extend({ lat: maxLat, lng: maxLng });
    }
    map.fitBounds(bounds, { top: 64, bottom: 56, left: 48, right: 48 });
    const listener = google.maps.event.addListenerOnce(map, 'idle', () => {
      const z = map.getZoom();
      if (z !== undefined && z > 11) {
        map.setZoom(11);
      }
    });
    return () => {
      google.maps.event.removeListener(listener);
    };
  }, [map, selectedState]);

  // Fit bounds when selectedAnp or explicit focusRequestTick changes
  useEffect(() => {
    if (!map || !selectedAnp) return;
    const [minLng, minLat, maxLng, maxLat] = selectedAnp.bbox;
    const bounds = new google.maps.LatLngBounds(
      { lat: minLat, lng: minLng },
      { lat: maxLat, lng: maxLng }
    );
    map.fitBounds(bounds, { top: 64, bottom: 64, left: 48, right: 48 });
    const listener = google.maps.event.addListenerOnce(map, 'idle', () => {
      const z = map.getZoom();
      if (z !== undefined && z > 13) {
        map.setZoom(13);
      }
    });
    return () => {
      google.maps.event.removeListener(listener);
    };
  }, [map, selectedAnp?.idAnp, focusRequestTick]);

  // Manage CONABIO live WMS overlay (cnb:anpsep2026gw)
  useEffect(() => {
    if (!map) return;

    // Remove existing WMS overlay if any
    const removeExisting = () => {
      if (!wmsOverlayRef.current) return;
      const overlays = map.overlayMapTypes;
      for (let i = overlays.getLength() - 1; i >= 0; i--) {
        if (overlays.getAt(i) === wmsOverlayRef.current) {
          overlays.removeAt(i);
        }
      }
      wmsOverlayRef.current = null;
    };

    if (!showConabioWms) {
      removeExisting();
      return;
    }

    if (!wmsOverlayRef.current) {
      const wmsLayer = new google.maps.ImageMapType({
        getTileUrl: (coord, zoom) => {
          if (!coord || zoom < 3 || zoom > 16) return '';
          const bbox = tileToMercatorBbox(coord.x, coord.y, zoom);
          return `/api/conabio/wms?bbox=${bbox}&width=256&height=256&srs=EPSG:3857`;
        },
        tileSize: new google.maps.Size(256, 256),
        opacity: wmsOpacity,
        name: 'CONABIO ANP Sep 2026 (WMS)',
      });
      wmsOverlayRef.current = wmsLayer;
      map.overlayMapTypes.insertAt(0, wmsLayer);
    } else {
      wmsOverlayRef.current.setOpacity(wmsOpacity);
    }

    return () => {
      // Keep overlay across opacity changes; only clean on unmount via separate effect
    };
  }, [map, showConabioWms, wmsOpacity]);

  useEffect(() => {
    if (!map) return;
    return () => {
      if (wmsOverlayRef.current) {
        const overlays = map.overlayMapTypes;
        for (let i = overlays.getLength() - 1; i >= 0; i--) {
          if (overlays.getAt(i) === wmsOverlayRef.current) {
            overlays.removeAt(i);
          }
        }
        wmsOverlayRef.current = null;
      }
    };
  }, [map]);

  // Manage filtered interactive vector polygons layer
  useEffect(() => {
    if (!map) return;

    if (!vectorLayerRef.current) {
      const dataLayer = new google.maps.Data();
      vectorLayerRef.current = dataLayer;

      dataLayer.setStyle((feature) => {
        const idAnp = String(feature.getProperty('idAnp') || '');
        const cat = String(feature.getProperty('catManejo') || 'RB') as keyof typeof CATEGORY_META;
        const meta = CATEGORY_META[cat] ?? CATEGORY_META.RB;
        const isSelected = idAnp === selectedIdRef.current;
        const isHovered = idAnp === hoveredIdRef.current;

        return {
          fillColor: meta.color,
          fillOpacity: isSelected ? 0.12 : isHovered ? 0.45 : meta.fillOpacity,
          strokeColor: isSelected ? '#0f172a' : meta.stroke,
          strokeWeight: isSelected ? 2 : isHovered ? 2 : 1,
          strokeOpacity: isSelected ? 0.9 : isHovered ? 0.95 : 0.78,
          zIndex: isSelected ? 20 : isHovered ? 15 : 5,
        };
      });

      dataLayer.addListener('mouseover', (ev: google.maps.Data.MouseEvent) => {
        const idAnp = String(ev.feature.getProperty('idAnp') || '');
        hoveredIdRef.current = idAnp;
        dataLayer.overrideStyle(ev.feature, {
          fillOpacity: 0.48,
          strokeWeight: 2,
          strokeColor: '#0f172a',
        });
        const record = allByIdRef.current[idAnp] ?? null;
        onHoverRef.current(record);
      });

      dataLayer.addListener('mouseout', (ev: google.maps.Data.MouseEvent) => {
        hoveredIdRef.current = null;
        dataLayer.revertStyle(ev.feature);
        onHoverRef.current(null);
      });

      dataLayer.addListener('click', (ev: google.maps.Data.MouseEvent) => {
        if (identifyModeRef.current && ev.latLng) {
          onIdentifyRef.current(ev.latLng.lat(), ev.latLng.lng());
          return;
        }
        const idAnp = String(ev.feature.getProperty('idAnp') || '');
        const record = allByIdRef.current[idAnp];
        if (record) {
          onSelectRef.current(record);
        }
      });
    }

    const layer = vectorLayerRef.current;
    // Clear previous features
    layer.forEach((f) => layer.remove(f));

    if (showVectors) {
      const features = filteredAnps
        .filter((anp) => Boolean(litePolygons[anp.idAnp]))
        .map((anp) => ({
          type: 'Feature' as const,
          id: anp.idAnp,
          geometry: litePolygons[anp.idAnp],
          properties: {
            idAnp: anp.idAnp,
            catManejo: anp.catManejo,
            nombre: anp.nombre,
          },
        }));

      layer.addGeoJson({
        type: 'FeatureCollection',
        features,
      });
      layer.setMap(map);
    } else {
      layer.setMap(null);
    }
  }, [map, filteredAnps, showVectors]);

  // Cleanup vector layers on unmount
  useEffect(() => {
    return () => {
      if (vectorLayerRef.current) {
        vectorLayerRef.current.setMap(null);
        vectorLayerRef.current = null;
      }
      if (selectedLayerRef.current) {
        selectedLayerRef.current.setMap(null);
        selectedLayerRef.current = null;
      }
    };
  }, []);

  // Refresh vector styling & load full-resolution CONABIO WFS polygon for selected ANP
  const selectedId = selectedAnp?.idAnp ?? null;
  const selectedCat = selectedAnp?.catManejo ?? 'RB';

  useEffect(() => {
    if (!map) return;

    // Trigger restyle of base vector layer
    if (vectorLayerRef.current) {
      vectorLayerRef.current.revertStyle();
    }

    if (!selectedLayerRef.current) {
      selectedLayerRef.current = new google.maps.Data();
    }
    const selLayer = selectedLayerRef.current;
    selLayer.forEach((f) => selLayer.remove(f));

    if (!selectedId) {
      selLayer.setMap(null);
      return;
    }

    const meta = CATEGORY_META[selectedCat] ?? CATEGORY_META.RB;
    selLayer.setStyle({
      fillColor: meta.color,
      fillOpacity: 0.34,
      strokeColor: '#0f172a',
      strokeWeight: 2.5,
      strokeOpacity: 1,
      clickable: false,
      zIndex: 40,
    });

    // Immediately show cached lite polygon while fetching full-res CONABIO WFS polygon
    const lite = litePolygons[selectedId];
    if (lite) {
      selLayer.addGeoJson({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: lite, properties: { idAnp: selectedId } }],
      });
      selLayer.setMap(map);
    }

    let cancelled = false;

    const cached = fetchedGeomCacheRef.current[selectedId];
    if (cached) {
      selLayer.forEach((f) => selLayer.remove(f));
      selLayer.addGeoJson(cached.geojson as object);
      selLayer.setMap(map);
      onGeometryLoadedRef.current?.(selectedId, cached.geojson, cached.source);
      return;
    }

    fetch(`/api/conabio/geometry/${encodeURIComponent(selectedId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: { featureCollection?: unknown; source?: string } | null) => {
        if (cancelled || !payload?.featureCollection) return;
        const source = payload.source || 'conabio-cache';
        fetchedGeomCacheRef.current[selectedId] = {
          geojson: payload.featureCollection,
          source,
        };
        selLayer.forEach((f) => selLayer.remove(f));
        selLayer.addGeoJson(payload.featureCollection as object);
        selLayer.setMap(map);
        onGeometryLoadedRef.current?.(selectedId, payload.featureCollection, source);
      })
      .catch(() => {
        // Lite polygon already rendered cleanly
      });

    return () => {
      cancelled = true;
    };
  }, [map, selectedId, selectedCat]);

  return null;
}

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
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const [showVectors, setShowVectors] = useState(true);
  const [showConabioWms, setShowConabioWms] = useState(false);
  const [wmsOpacity, setWmsOpacity] = useState(0.7);
  const [showCentroids, setShowCentroids] = useState(true);
  const [layersOpen, setLayersOpen] = useState(false);
  const [identifyMode, setIdentifyMode] = useState(false);
  const [identifying, setIdentifying] = useState(false);
  const [identifyResult, setIdentifyResult] = useState<IdentifyResult | null>(null);
  const [hoveredAnp, setHoveredAnp] = useState<AnpRecord | null>(null);
  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [resetTick, setResetTick] = useState(0);

  const allAnpsById = useMemo<Record<string, AnpRecord>>(
    () => Object.fromEntries(allAnps.map((a) => [a.idAnp, a])),
    [allAnps]
  );

  const runIdentify = useCallback(
    async (lat: number, lng: number) => {
      setIdentifying(true);
      setIdentifyResult(null);
      try {
        const res = await fetch(
          `/api/conabio/identify?lat=${encodeURIComponent(lat.toFixed(6))}&lng=${encodeURIComponent(lng.toFixed(6))}`
        );
        if (!res.ok) throw new Error('Identify failed');
        const data = (await res.json()) as {
          matches: string[];
          nearest: { idAnp: string; distanceKm: number } | null;
          source: string;
        };
        const matches = data.matches
          .map((id) => allAnpsById[id])
          .filter((item): item is AnpRecord => Boolean(item));
        const nearest =
          data.nearest && allAnpsById[data.nearest.idAnp]
            ? { anp: allAnpsById[data.nearest.idAnp], distanceKm: data.nearest.distanceKm }
            : null;

        setIdentifyResult({
          coordinates: { lat, lng },
          matches,
          nearest,
          source: data.source,
        });

        if (matches.length === 1) {
          onSelectAnp(matches[0]);
        }
      } catch {
        setIdentifyResult({
          coordinates: { lat, lng },
          matches: [],
          nearest: null,
          source: 'error',
        });
      } finally {
        setIdentifying(false);
      }
    },
    [allAnpsById, onSelectAnp]
  );

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      const latLng = ev.detail.latLng;
      if (!latLng) return;
      if (identifyMode) {
        void runIdentify(latLng.lat, latLng.lng);
      }
    },
    [identifyMode, runIdentify]
  );

  const handleMapMouseMove = useCallback((ev: MapMouseEvent) => {
    const latLng = ev.detail.latLng;
    if (latLng) {
      setCursorCoords({ lat: latLng.lat, lng: latLng.lng });
    }
  }, []);

  // Show centroid pins efficiently (all filtered if <= 60 or always show selected)
  const visibleMarkers = useMemo(() => {
    if (!showCentroids) {
      return selectedAnp ? [selectedAnp] : [];
    }
    return filteredAnps;
  }, [showCentroids, filteredAnps, selectedAnp]);

  if (!apiKey) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-100 p-8 text-center">
        <div className="max-w-md border border-slate-200 bg-white p-6">
          <h3 className="text-base font-semibold text-slate-900">Clave de Google Maps no configurada</h3>
          <p className="mt-2 text-sm text-slate-600">
            Configure la variable de entorno <code className="font-mono text-xs">VITE_GOOGLE_MAPS_API_KEY</code> para activar el visor cartográfico interactivo.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`relative h-full w-full overflow-hidden bg-slate-100 ${identifyMode ? 'cursor-crosshair' : ''}`}>
      <APIProvider
        apiKey={apiKey}
        language="es"
        region="MX"
        libraries={['marker']}
      >
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={MEXICO_CENTER}
          defaultZoom={MEXICO_ZOOM}
          minZoom={4}
          maxZoom={17}
          mapTypeId={basemap}
          gestureHandling="greedy"
          disableDefaultUI={true}
          zoomControl={true}
          scaleControl={true}
          clickableIcons={false}
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          onClick={handleMapClick}
          onMousemove={handleMapMouseMove}
          style={{ width: '100%', height: '100%' }}
        >
          <MapLayersController
            allAnpsById={allAnpsById}
            filteredAnps={filteredAnps}
            selectedAnp={selectedAnp}
            selectedState={selectedState}
            onSelectAnp={onSelectAnp}
            showVectors={showVectors}
            showConabioWms={showConabioWms}
            wmsOpacity={wmsOpacity}
            identifyMode={identifyMode}
            focusRequestTick={focusRequestTick}
            resetTick={resetTick}
            onHoverAnp={setHoveredAnp}
            onIdentifyCoords={runIdentify}
            onGeometryLoaded={onGeometryLoaded}
          />

          {/* Modern AdvancedMarker centroid pins */}
          {visibleMarkers.map((anp) => {
            const isSelected = selectedAnp?.idAnp === anp.idAnp;
            const cat = CATEGORY_META[anp.catManejo];
            return (
              <AdvancedMarker
                key={anp.idAnp}
                position={anp.centroid}
                title={`${anp.nombre} (${anp.catManejo})`}
                zIndex={isSelected ? 100 : 10}
                onClick={() => {
                  if (identifyMode) {
                    void runIdentify(anp.centroid.lat, anp.centroid.lng);
                  } else {
                    onSelectAnp(anp);
                  }
                }}
              >
                <div
                  className={`flex items-center justify-center transition-transform duration-150 ${
                    isSelected
                      ? 'h-5 w-5 scale-110 rounded-full border-2 border-white shadow-md ring-2 ring-slate-900'
                      : 'h-2.5 w-2.5 rounded-full border border-white/90 shadow-xs hover:scale-150'
                  }`}
                  style={{ backgroundColor: cat.color }}
                />
              </AdvancedMarker>
            );
          })}

          {/* Coordinate probe marker when identifying */}
          {identifyResult && (
            <AdvancedMarker position={identifyResult.coordinates} zIndex={120}>
              <div className="flex h-6 w-6 -translate-y-0 items-center justify-center rounded-full border-2 border-slate-900 bg-white text-slate-900 shadow-md">
                <Crosshair className="h-3.5 w-3.5" />
              </div>
            </AdvancedMarker>
          )}
        </GoogleMap>
      </APIProvider>

      {/* Top-Left Map Controls HUD */}
      <div className="no-print pointer-events-none absolute top-3 left-3 z-20 flex flex-wrap items-center gap-2">
        {/* Basemap Segmented Control */}
        <div
          className="pointer-events-auto flex items-center border border-slate-200 bg-white/95 p-0.5 shadow-sm backdrop-blur-xs"
          role="group"
          aria-label="Tipo de mapa base"
        >
          {(
            [
              { id: 'terrain', label: 'Relieve' },
              { id: 'satellite', label: 'Satélite' },
              { id: 'hybrid', label: 'Híbrido' },
              { id: 'roadmap', label: 'Mapa' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeBasemap(item.id)}
              className={`px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-emerald-800 ${
                basemap === item.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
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

      {/* Top-Right Layers & Legend Control */}
      <div className="no-print absolute top-3 right-3 z-20 flex flex-col items-end gap-2">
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

        {layersOpen && (
          <div className="w-72 border border-slate-200 bg-white/98 p-4 shadow-md backdrop-blur-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <span className="text-xs font-semibold text-slate-900">Capas Geoportal CONABIO</span>
              <button
                type="button"
                onClick={() => setLayersOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Cerrar panel de capas"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-3 space-y-2.5 text-xs">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={showVectors}
                  onChange={(e) => setShowVectors(e.target.checked)}
                  className="mt-0.5 accent-emerald-800"
                />
                <span>
                  <span className="block font-medium text-slate-900">Poligonales vectoriales (232)</span>
                  <span className="text-slate-500">Selección directa y filtrado por categoría</span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5">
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

              <div className="border-t border-slate-100 pt-2.5">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={showConabioWms}
                    onChange={(e) => setShowConabioWms(e.target.checked)}
                    className="mt-0.5 accent-emerald-800"
                  />
                  <span>
                    <span className="block font-medium text-slate-900">Servicio WMS CONABIO en vivo</span>
                    <span className="font-mono text-[11px] text-slate-500">cnb:anpsep2026gw</span>
                  </span>
                </label>

                {showConabioWms && (
                  <div className="mt-2 pl-6">
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>Opacidad WMS</span>
                      <span className="font-mono tabular-nums">{Math.round(wmsOpacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.15}
                      max={1}
                      step={0.05}
                      value={wmsOpacity}
                      onChange={(e) => setWmsOpacity(Number(e.target.value))}
                      className="mt-1 w-full accent-emerald-800"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Category Legend */}
            <div className="mt-4 border-t border-slate-200 pt-3">
              <div className="text-xs font-semibold text-slate-900">Categorías de manejo (Art. 46 LGEEPA)</div>
              <div className="mt-2 space-y-1.5">
                {CATEGORY_ORDER.map((code) => {
                  const meta = CATEGORY_META[code];
                  return (
                    <div key={code} className="flex items-center gap-2 text-xs text-slate-700">
                      <span
                        className="h-3 w-3 shrink-0 border"
                        style={{
                          backgroundColor: `${meta.color}40`,
                          borderColor: meta.stroke,
                        }}
                      />
                      <span className="font-mono font-semibold text-slate-900 w-10 shrink-0">{code}</span>
                      <span className="truncate text-slate-600">{meta.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Identify Mode Banner / Result Card */}
      {(identifyMode || identifyResult) && (
        <div className="no-print absolute top-14 left-3 z-20 w-80 max-w-[calc(100%-1.5rem)] border border-slate-200 bg-white/98 p-3.5 shadow-md backdrop-blur-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <LocateFixed className="h-3.5 w-3.5 text-emerald-800" />
              <span>Identificación espacial CONABIO</span>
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
              Haga clic en cualquier punto terrestre o marino del mapa para consultar intersección espacial con las 232 poligonales federales.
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

      {/* Bottom-Left Live Hover & WGS84 Coordinate HUD */}
      <div className="no-print pointer-events-none absolute bottom-3 left-3 z-20 flex flex-col gap-1.5">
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
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="hidden sm:inline text-slate-400">WGS84 / EPSG:4326</span>
            </>
          ) : (
            <span>CONABIO · cnb:anpsep2026gw · WGS84</span>
          )}
        </div>
      </div>
    </div>
  );
};
