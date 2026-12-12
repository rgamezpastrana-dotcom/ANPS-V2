import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  EyeOff,
  FileDown,
  Grid,
  Layers,
  Loader2,
  Map as MapIcon,
  Mountain,
  Ruler,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import { BASEMAP_ORDER, BASEMAP_SPECS, BasemapType } from '../config/basemaps';
import {
  AnpRecord,
  CATEGORY_META,
  formatDms,
  formatHectares,
  haversineKm,
} from '../types/anp';
import {
  AnpGeoJsonCollection,
  buildFallbackFeatureCollection,
  loadFullAnpGeoJson,
} from '../utils/spatialIndex';
import {
  buildAnpTerrain3DData,
  buildDiscontinuousHypsometricBands,
  ContourIntervalMeters,
  ContourSegmentBuffer,
  ExtractedContours,
  extractElevationContours,
  HypsometricBand,
  latToMercY,
  lngToMercX,
  mercXToLng,
  mercYToLat,
  renderHypsometricOverlayDataUrl,
  sampleElevationAtUv,
  Terrain3DData,
} from '../utils/terrain3dBuilder';
import { ExportCancelledError, ExportProgress } from '../utils/anpDocumentGenerator';
import { exportAnp2DMap300Dpi, Map2DExportFormat } from '../utils/map2dExporter';

const CONTOUR_2D_OPTIONS: Array<{ value: ContourIntervalMeters; label: string }> = [
  { value: 0, label: 'Sin isolíneas' },
  { value: 100, label: 'Cada 100 m' },
  { value: 200, label: 'Cada 200 m' },
  { value: 250, label: 'Cada 250 m' },
  { value: 500, label: 'Cada 500 m' },
];

function formatElev(value: number): string {
  return new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(Math.round(value));
}

interface Anp2DViewerModalProps {
  anp: AnpRecord;
  initialBasemap: BasemapType;
  initialGeoJson?: unknown | null;
  onClose: () => void;
  onSwitchTo3D?: () => void;
}

interface CursorCoords {
  lat: number;
  lng: number;
  elevMeters?: number;
}

function pickGraticuleStep(latSpanDeg: number): number {
  const target = Math.max(0.005, latSpanDeg / 5);
  const niceSteps = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5];
  for (const s of niceSteps) {
    if (s >= target) return s;
  }
  return 5;
}

function formatGridDeg(value: number, isLat: boolean, step: number): string {
  const decimals = step < 0.05 ? 3 : step < 0.5 ? 2 : step < 1 ? 1 : 0;
  const dir = isLat ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'O';
  return `${Math.abs(value).toFixed(decimals)}° ${dir}`;
}

export const Anp2DViewerModal: React.FC<Anp2DViewerModalProps> = ({
  anp,
  initialBasemap,
  initialGeoJson,
  onClose,
  onSwitchTo3D,
}) => {
  const cat = CATEGORY_META[anp.catManejo] ?? CATEGORY_META.RB;
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const basemapGroupRef = useRef<L.LayerGroup | null>(null);
  const hypsometricGroupRef = useRef<L.LayerGroup | null>(null);
  const graticuleGroupRef = useRef<L.LayerGroup | null>(null);
  const contourGroupRef = useRef<L.LayerGroup | null>(null);
  const contourRendererRef = useRef<L.Canvas | null>(null);
  const polygonGroupRef = useRef<L.LayerGroup | null>(null);
  const measureGroupRef = useRef<L.LayerGroup | null>(null);
  const anpBoundsRef = useRef<L.LatLngBounds | null>(null);

  const [basemap, setBasemap] = useState<BasemapType>(initialBasemap);
  const [showPolygon, setShowPolygon] = useState<boolean>(true);
  const [fillOpacity, setFillOpacity] = useState<number>(0.24);
  const [showGraticule, setShowGraticule] = useState<boolean>(true);
  const [contourInterval, setContourInterval] = useState<ContourIntervalMeters>(0);
  const [showHypsometric, setShowHypsometric] = useState<boolean>(false);
  const [legendCollapsed, setLegendCollapsed] = useState<boolean>(false);
  const [demData, setDemData] = useState<Terrain3DData | null>(null);
  const [loadingDem, setLoadingDem] = useState<boolean>(false);
  const [measureMode, setMeasureMode] = useState<boolean>(false);
  const [measurePoints, setMeasurePoints] = useState<Array<[number, number]>>([]);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [loadingGeo, setLoadingGeo] = useState<boolean>(true);
  const [geoData, setGeoData] = useState<AnpGeoJsonCollection | null>(null);
  const [geometrySource, setGeometrySource] = useState<'official' | 'overview'>('overview');
  const [cursorCoords, setCursorCoords] = useState<CursorCoords | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(10);
  const [exportingFormat, setExportingFormat] = useState<Map2DExportFormat | null>(null);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (exportAbortRef.current) {
        exportAbortRef.current.abort();
        exportAbortRef.current = null;
      }
    };
  }, []);

  const measureModeRef = useRef<boolean>(measureMode);
  measureModeRef.current = measureMode;
  const demDataRef = useRef<Terrain3DData | null>(null);
  demDataRef.current = demData;

  const needsDem = contourInterval !== 0 || showHypsometric;

  const extractedContours = useMemo<ExtractedContours | null>(
    () => (demData && contourInterval !== 0 ? extractElevationContours(demData, contourInterval) : null),
    [demData, contourInterval]
  );

  const hypsometricInterval: Exclude<ContourIntervalMeters, 0> =
    contourInterval !== 0 ? contourInterval : 200;

  const hypsometricBands = useMemo<HypsometricBand[]>(() => {
    if (!demData || !showHypsometric) return [];
    return buildDiscontinuousHypsometricBands(
      demData.stats.minMeters,
      demData.stats.maxMeters,
      hypsometricInterval
    );
  }, [demData, showHypsometric, hypsometricInterval]);

  // Compute total geodesic distance of the measurement polyline
  const totalDistanceKm = React.useMemo(() => {
    let total = 0;
    for (let i = 1; i < measurePoints.length; i++) {
      total += haversineKm(
        measurePoints[i - 1][0],
        measurePoints[i - 1][1],
        measurePoints[i][0],
        measurePoints[i][1]
      );
    }
    return total;
  }, [measurePoints]);

  // Lock body scroll and register Escape / H shortcuts
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (measureModeRef.current) {
          setMeasureMode(false);
        } else {
          onClose();
        }
      } else if (
        e.key.toLowerCase() === 'h' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // 1. Load official full-precision CONABIO/CONANP GeoJSON for this ANP
  useEffect(() => {
    const controller = new AbortController();
    setLoadingGeo(true);

    const existing = initialGeoJson as AnpGeoJsonCollection | null | undefined;
    if (
      existing &&
      existing.type === 'FeatureCollection' &&
      Array.isArray(existing.features) &&
      existing.features.length > 0
    ) {
      setGeoData(existing);
      setGeometrySource('official');
      setLoadingGeo(false);
      return () => controller.abort();
    }

    void loadFullAnpGeoJson(anp.idAnp, controller.signal)
      .then((full) => {
        if (controller.signal.aborted) return;
        if (full) {
          setGeoData(full);
          setGeometrySource('official');
        } else {
          const fallback = buildFallbackFeatureCollection(anp);
          setGeoData(fallback);
          setGeometrySource('overview');
        }
        setLoadingGeo(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setGeoData(buildFallbackFeatureCollection(anp));
        setGeometrySource('overview');
        setLoadingGeo(false);
      });

    return () => controller.abort();
  }, [anp, initialGeoJson]);

  // 1b. Lazily load real Terrarium DEM when user activates isolines or discontinuous hypsometric bands
  useEffect(() => {
    setDemData(null);
  }, [anp.idAnp]);

  useEffect(() => {
    if (!needsDem || demData) return;
    const controller = new AbortController();
    setLoadingDem(true);

    void buildAnpTerrain3DData(anp, {
      gridResolution: 240,
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setDemData(data);
        setLoadingDem(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoadingDem(false);
        }
      });

    return () => controller.abort();
  }, [anp, needsDem, demData]);

  // 2. Initialize dedicated isolated Leaflet map instance ONCE
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const map = L.map(container, {
      center: [anp.centroid.lat, anp.centroid.lng],
      zoom: 10,
      minZoom: 4,
      maxZoom: 18,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true,
    });

    // Dedicated zoom control positioned neatly below top-left badge on right edge
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.control.scale({ position: 'bottomleft', imperial: false, metric: true, maxWidth: 160 }).addTo(map);

    const basemapGroup = L.layerGroup().addTo(map);
    const hypsometricGroup = L.layerGroup().addTo(map);
    const graticuleGroup = L.layerGroup().addTo(map);
    const polygonGroup = L.layerGroup().addTo(map);
    const contourGroup = L.layerGroup().addTo(map);
    const contourRenderer = L.canvas({ padding: 0.4 });
    const measureGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    basemapGroupRef.current = basemapGroup;
    hypsometricGroupRef.current = hypsometricGroup;
    graticuleGroupRef.current = graticuleGroup;
    contourGroupRef.current = contourGroup;
    contourRendererRef.current = contourRenderer;
    polygonGroupRef.current = polygonGroup;
    measureGroupRef.current = measureGroup;

    // Fit immediately to ANP bounding box
    const [minLng, minLat, maxLng, maxLat] = anp.bbox;
    const initialBounds = L.latLngBounds(
      [minLat, minLng],
      [maxLat, maxLng]
    );
    anpBoundsRef.current = initialBounds;
    map.fitBounds(initialBounds, { padding: [72, 72], maxZoom: 15, animate: false });
    setZoomLevel(map.getZoom());

    const onMouseMove = (ev: L.LeafletMouseEvent) => {
      const lat = ev.latlng.lat;
      const lng = ev.latlng.lng;
      let elevMeters: number | undefined;
      const dm = demDataRef.current;
      if (dm && dm.stats.demSource !== 'flat-fallback') {
        const mx = lngToMercX(lng);
        const my = latToMercY(lat);
        const u = (mx - dm.bounds.mercMinX) / (dm.bounds.mercMaxX - dm.bounds.mercMinX);
        const v = (my - dm.bounds.mercMinY) / (dm.bounds.mercMaxY - dm.bounds.mercMinY);
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          elevMeters = Math.round(sampleElevationAtUv(dm, u, v));
        }
      }
      setCursorCoords({ lat, lng, elevMeters });
    };
    const onMouseOut = () => setCursorCoords(null);
    const onZoomEnd = () => setZoomLevel(map.getZoom());
    const onClick = (ev: L.LeafletMouseEvent) => {
      if (!measureModeRef.current) return;
      setMeasurePoints((prev) => [...prev, [ev.latlng.lat, ev.latlng.lng]]);
    };

    map.on('mousemove', onMouseMove);
    map.on('mouseout', onMouseOut);
    map.on('zoomend', onZoomEnd);
    map.on('click', onClick);

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      map.off('mousemove', onMouseMove);
      map.off('mouseout', onMouseOut);
      map.off('zoomend', onZoomEnd);
      map.off('click', onClick);
      map.remove();
      mapRef.current = null;
      basemapGroupRef.current = null;
      hypsometricGroupRef.current = null;
      graticuleGroupRef.current = null;
      contourGroupRef.current = null;
      contourRendererRef.current = null;
      polygonGroupRef.current = null;
      measureGroupRef.current = null;
    };
  }, [anp]);

  // 3. Synchronize independent basemap tile layers (with automatic fallback)
  useEffect(() => {
    const group = basemapGroupRef.current;
    const container = mapContainerRef.current;
    if (!group) return;

    group.clearLayers();
    if (container) {
      container.style.backgroundColor = basemap === 'none' ? '#ffffff' : '#e2e8f0';
    }

    const spec = BASEMAP_SPECS[basemap] ?? BASEMAP_SPECS.osm;
    let fallbackActivated = false;

    spec.layers.forEach((layerSpec, idx) => {
      let tileErrors = 0;
      const tileLayer = L.tileLayer(layerSpec.url, {
        subdomains: layerSpec.subdomains ?? 'abc',
        maxZoom: layerSpec.maxZoom,
        maxNativeZoom: layerSpec.maxNativeZoom ?? layerSpec.maxZoom,
        opacity: layerSpec.opacity ?? 1,
        crossOrigin: true,
      });

      if (idx === 0 && spec.fallbackLayer) {
        const fbSpec = spec.fallbackLayer;
        tileLayer.on('tileerror', () => {
          tileErrors += 1;
          if (tileErrors >= 4 && !fallbackActivated && basemapGroupRef.current === group) {
            fallbackActivated = true;
            group.clearLayers();
            L.tileLayer(fbSpec.url, {
              subdomains: fbSpec.subdomains ?? 'abc',
              maxZoom: fbSpec.maxZoom,
              maxNativeZoom: fbSpec.maxNativeZoom ?? fbSpec.maxZoom,
              opacity: fbSpec.opacity ?? 1,
              crossOrigin: true,
            }).addTo(group);
          }
        });
      }

      tileLayer.addTo(group);
    });
  }, [basemap]);

  // 4. Render official ANP GeoJSON polygon (preserving all multipolygons & interior holes via evenodd)
  useEffect(() => {
    const group = polygonGroupRef.current;
    const map = mapRef.current;
    if (!group || !map) return;

    group.clearLayers();
    if (!showPolygon || !geoData) return;

    const isDarkBasemap = basemap === 'satellite' || basemap === 'hybrid';
    const strokeColor = isDarkBasemap ? '#fef08a' : cat.stroke;

    const geoLayer = L.geoJSON(geoData as Parameters<typeof L.geoJSON>[0], {
      style: () => ({
        color: strokeColor,
        weight: isDarkBasemap ? 2.4 : 2.2,
        opacity: 0.96,
        fillColor: cat.color,
        fillOpacity,
        fillRule: 'evenodd',
        lineJoin: 'round',
        lineCap: 'round',
      }),
    });

    geoLayer.addTo(group);

    // Update exact polygon bounds when official GeoJSON finishes loading
    const layerBounds = geoLayer.getBounds();
    if (layerBounds.isValid()) {
      anpBoundsRef.current = layerBounds;
    }
  }, [geoData, showPolygon, fillOpacity, basemap, cat.color, cat.stroke]);

  // 5. Dynamic WGS 84 geographic graticule (updates neatly on zoom & pan)
  useEffect(() => {
    const map = mapRef.current;
    const group = graticuleGroupRef.current;
    if (!map || !group) return;

    const drawGraticule = () => {
      group.clearLayers();
      if (!showGraticule) return;

      const b = map.getBounds();
      const south = Math.max(-85, b.getSouth());
      const north = Math.min(85, b.getNorth());
      const west = Math.max(-180, b.getWest());
      const east = Math.min(180, b.getEast());
      const step = pickGraticuleStep(Math.max(north - south, east - west));

      const isDark = basemap === 'satellite' || basemap === 'hybrid';
      const lineColor = isDark ? 'rgba(248, 250, 252, 0.32)' : 'rgba(51, 65, 85, 0.22)';
      const labelClass = isDark
        ? 'text-[10px] font-mono font-semibold text-slate-100 bg-slate-900/70 px-1 py-0.5 border border-slate-400/30 whitespace-nowrap'
        : 'text-[10px] font-mono font-semibold text-slate-700 bg-white/85 px-1 py-0.5 border border-slate-300/80 whitespace-nowrap';

      const startLat = Math.ceil(south / step) * step;
      const startLng = Math.ceil(west / step) * step;

      let latCount = 0;
      for (let lat = startLat; lat <= north && latCount < 24; lat += step, latCount++) {
        L.polyline(
          [
            [lat, west],
            [lat, east],
          ],
          {
            color: lineColor,
            weight: 1,
            dashArray: '4 4',
            interactive: false,
          }
        ).addTo(group);

        const labelLng = west + (east - west) * 0.025;
        L.marker([lat, labelLng], {
          interactive: false,
          icon: L.divIcon({
            className: 'anp-graticule-label',
            html: `<span class="${labelClass}">${formatGridDeg(lat, true, step)}</span>`,
            iconSize: [0, 0],
            iconAnchor: [-4, 10],
          }),
        }).addTo(group);
      }

      let lngCount = 0;
      for (let lng = startLng; lng <= east && lngCount < 24; lng += step, lngCount++) {
        L.polyline(
          [
            [south, lng],
            [north, lng],
          ],
          {
            color: lineColor,
            weight: 1,
            dashArray: '4 4',
            interactive: false,
          }
        ).addTo(group);

        const labelLat = north - (north - south) * 0.04;
        L.marker([labelLat, lng], {
          interactive: false,
          icon: L.divIcon({
            className: 'anp-graticule-label',
            html: `<span class="${labelClass}">${formatGridDeg(lng, false, step)}</span>`,
            iconSize: [0, 0],
            iconAnchor: [22, 0],
          }),
        }).addTo(group);
      }
    };

    drawGraticule();
    map.on('moveend zoomend', drawGraticule);
    return () => {
      map.off('moveend zoomend', drawGraticule);
    };
  }, [showGraticule, basemap]);

  // 5b. Render discontinuous hypsometric raster overlay quantized to active isoline interval
  useEffect(() => {
    const group = hypsometricGroupRef.current;
    if (!group) return;

    group.clearLayers();
    if (!showHypsometric || !demData || demData.stats.demSource === 'flat-fallback') return;

    const dataUrl = renderHypsometricOverlayDataUrl(demData, hypsometricInterval, 768);
    if (!dataUrl) return;

    const { minLat, minLng, maxLat, maxLng } = demData.bounds;
    const opacity = basemap === 'none' ? 0.94 : 0.64;
    L.imageOverlay(
      dataUrl,
      [
        [minLat, minLng],
        [maxLat, maxLng],
      ],
      {
        opacity,
        interactive: false,
      }
    ).addTo(group);
  }, [demData, showHypsometric, hypsometricInterval, basemap]);

  // 5c. Render fast Canvas 2D elevation isolines + decluttered altitude labels
  useEffect(() => {
    const group = contourGroupRef.current;
    const renderer = contourRendererRef.current;
    if (!group || !renderer) return;

    group.clearLayers();
    if (!extractedContours || !demData) return;

    const { worldWidth, worldDepth, bounds } = demData;
    const spanX = bounds.mercMaxX - bounds.mercMinX;
    const spanY = bounds.mercMaxY - bounds.mercMinY;

    const worldToLatLng = (x: number, z: number): [number, number] => {
      const u = x / worldWidth + 0.5;
      const v = z / worldDepth + 0.5;
      return [
        mercYToLat(bounds.mercMinY + v * spanY),
        mercXToLng(bounds.mercMinX + u * spanX),
      ];
    };

    const addSegments = (
      buf: ContourSegmentBuffer,
      color: string,
      weight: number,
      opacity: number
    ) => {
      const count = buf.elev.length;
      if (count === 0) return;
      const multi: Array<[[number, number], [number, number]]> = new Array(count);
      for (let i = 0; i < count; i++) {
        const src = i * 4;
        multi[i] = [
          worldToLatLng(buf.xz[src], buf.xz[src + 1]),
          worldToLatLng(buf.xz[src + 2], buf.xz[src + 3]),
        ];
      }
      L.polyline(multi, {
        renderer,
        color,
        weight,
        opacity,
        interactive: false,
      }).addTo(group);
    };

    const isDark = !showHypsometric && (basemap === 'satellite' || basemap === 'hybrid');
    addSegments(
      extractedContours.minor,
      isDark ? '#f8fafc' : '#78350f',
      0.85,
      isDark ? 0.52 : 0.48
    );
    addSegments(
      extractedContours.major,
      isDark ? '#fde68a' : '#451a03',
      1.5,
      isDark ? 0.92 : 0.88
    );
    addSegments(extractedContours.bathymetry, '#0369a1', 1.0, 0.65);

    for (const lbl of extractedContours.labels) {
      const pos = worldToLatLng(lbl.x, lbl.z);
      const cls = lbl.isBathymetry
        ? 'bg-sky-900/90 text-sky-100 border-sky-300/80'
        : isDark
          ? 'bg-slate-900/88 text-amber-100 border-amber-300/80'
          : 'bg-white/95 text-amber-950 border-amber-900/55';
      L.marker(pos, {
        interactive: false,
        zIndexOffset: 650,
        icon: L.divIcon({
          className: 'anp-2d-contour-label',
          html: `<span class="inline-block border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none shadow-sm whitespace-nowrap ${cls}">${formatElev(lbl.elev)} m</span>`,
          iconSize: [0, 0],
          iconAnchor: [24, 8],
        }),
      }).addTo(group);
    }
  }, [extractedContours, demData, basemap, showHypsometric]);

  // 6. Render geodesic distance measurement polyline & vertex markers
  useEffect(() => {
    const group = measureGroupRef.current;
    if (!group) return;

    group.clearLayers();
    if (measurePoints.length === 0) return;

    if (measurePoints.length >= 2) {
      L.polyline(measurePoints, {
        color: '#dc2626',
        weight: 2.5,
        dashArray: '6 4',
        interactive: false,
      }).addTo(group);
    }

    measurePoints.forEach((pt, idx) => {
      L.circleMarker(pt, {
        radius: 4.5,
        color: '#ffffff',
        weight: 2,
        fillColor: '#dc2626',
        fillOpacity: 1,
        interactive: false,
      }).addTo(group);

      if (idx > 0) {
        const segKm = haversineKm(
          measurePoints[idx - 1][0],
          measurePoints[idx - 1][1],
          pt[0],
          pt[1]
        );
        const midLat = (measurePoints[idx - 1][0] + pt[0]) / 2;
        const midLng = (measurePoints[idx - 1][1] + pt[1]) / 2;
        const text = segKm >= 1 ? `${segKm.toFixed(2)} km` : `${Math.round(segKm * 1000)} m`;
        L.marker([midLat, midLng], {
          interactive: false,
          icon: L.divIcon({
            className: 'anp-measure-label',
            html: `<span class="bg-slate-900/90 text-white font-mono text-[10px] font-semibold px-1.5 py-0.5 border border-rose-300 whitespace-nowrap">${text}</span>`,
            iconSize: [0, 0],
            iconAnchor: [24, 10],
          }),
        }).addTo(group);
      }
    });
  }, [measurePoints]);

  // Update map cursor style when measuring
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;
    container.style.cursor = measureMode ? 'crosshair' : '';
  }, [measureMode]);

  const handleRecenter = useCallback(() => {
    const map = mapRef.current;
    const bounds = anpBoundsRef.current;
    if (!map || !bounds) return;
    map.fitBounds(bounds, { padding: [72, 72], maxZoom: 15, animate: true });
  }, []);

  const handleToggleMeasure = useCallback(() => {
    setMeasureMode((prev) => !prev);
  }, []);

  const handleClearMeasure = useCallback(() => {
    setMeasurePoints([]);
  }, []);

  const handleToggleHypsometric = useCallback(() => {
    setShowHypsometric((prev) => {
      const next = !prev;
      if (next && contourInterval === 0) {
        setContourInterval(200);
      }
      return next;
    });
  }, [contourInterval]);

  const handleCancelExport = useCallback(() => {
    if (exportAbortRef.current) {
      exportAbortRef.current.abort();
      exportAbortRef.current = null;
    }
  }, []);

  const handleExport300Dpi = useCallback(
    async (format: Map2DExportFormat) => {
      const map = mapRef.current;
      if (!map) return;

      if (exportAbortRef.current) {
        exportAbortRef.current.abort();
      }
      const controller = new AbortController();
      exportAbortRef.current = controller;

      setExportingFormat(format);
      setExportError(null);
      setExportProgress({
        percent: 5,
        stage: `Iniciando exportación ${format.toUpperCase()} a 300 DPI...`,
      });

      const b = map.getBounds();
      try {
        await exportAnp2DMap300Dpi({
          anp,
          format,
          viewportBounds: {
            south: b.getSouth(),
            west: b.getWest(),
            north: b.getNorth(),
            east: b.getEast(),
          },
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
          signal: controller.signal,
          onProgress: (p) => {
            if (!controller.signal.aborted) {
              setExportProgress(p);
            }
          },
        });
      } catch (err) {
        if (err instanceof ExportCancelledError || controller.signal.aborted) {
          return;
        }
        setExportError(
          err instanceof Error
            ? err.message
            : `No fue posible generar el mapa ${format.toUpperCase()} a 300 DPI.`
        );
      } finally {
        if (exportAbortRef.current === controller) {
          exportAbortRef.current = null;
        }
        setExportingFormat(null);
        setExportProgress(null);
      }
    },
    [
      anp,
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
    ]
  );

  const spec = BASEMAP_SPECS[basemap] ?? BASEMAP_SPECS.osm;

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Visor 2D de ${anp.nombre}`}
      className="fixed inset-0 z-[1100] flex flex-col bg-slate-200 text-slate-900 select-none"
    >
      {/* Dedicated Isolated Leaflet 2D Map Mount */}
      <div ref={mapContainerRef} className="absolute inset-0 h-full w-full" />

      {/* Top-Left Specification & Live Coordinate Badge */}
      <div className="pointer-events-none absolute top-3.5 left-3.5 z-[1110] max-w-[min(450px,calc(100vw-13rem))]">
        <div className="pointer-events-auto border border-slate-300 bg-white/95 px-3.5 py-2.5 shadow-md">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0"
              style={{ backgroundColor: cat.color, border: `1px solid ${cat.stroke}` }}
            />
            <span className="truncate" style={{ color: cat.stroke }}>
              Visor 2D · {cat.label}
            </span>
            <span className="font-mono text-slate-500">· {anp.idAnp}</span>
          </div>
          <h2 className="mt-0.5 truncate text-sm font-bold leading-tight text-slate-950 sm:text-base">
            {anp.nombre}
          </h2>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-slate-200 pt-1.5 text-[11px] text-slate-600">
            <span className="font-mono">
              Superficie:{' '}
              <strong className="text-slate-900">{formatHectares(anp.superficie, 1)} ha</strong>
            </span>
            <span className="font-mono">
              Zoom: <strong className="text-slate-900">{zoomLevel.toFixed(1)}</strong>
            </span>
            <span className="font-mono">
              Capa:{' '}
              <strong className="text-emerald-900">
                {geometrySource === 'official' ? 'CONABIO Oficial' : 'Vista general'}
              </strong>
            </span>
          </div>

          {cursorCoords && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-800">
              <span>
                {cursorCoords.lat.toFixed(5)}°, {cursorCoords.lng.toFixed(5)}°
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-600">
                {formatDms(cursorCoords.lat, true)}, {formatDms(cursorCoords.lng, false)}
              </span>
              {typeof cursorCoords.elevMeters === 'number' && (
                <>
                  <span className="text-slate-400">·</span>
                  <strong className="text-emerald-900">
                    Alt: {formatElev(cursorCoords.elevMeters)} m
                  </strong>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Top-Right Compact Actions (kept slightly left of Leaflet zoom controls) */}
      <div className="absolute top-3.5 right-14 z-[1110] flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          disabled={exportingFormat !== null || loadingGeo || loadingDem}
          onClick={() => void handleExport300Dpi('png')}
          title="Descargar mapa 2D con simbología en formato PNG a 300 DPI"
          className="flex items-center gap-1.5 border border-slate-300 bg-white/95 px-2.5 py-2 text-xs font-semibold text-slate-800 shadow-md transition-colors hover:bg-slate-100 disabled:cursor-wait disabled:opacity-50"
        >
          {exportingFormat === 'png' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-900" />
          ) : (
            <Camera className="h-3.5 w-3.5 text-emerald-900" />
          )}
          <span className="hidden md:inline">PNG 300 DPI</span>
          <span className="md:hidden">PNG</span>
        </button>

        <button
          type="button"
          disabled={exportingFormat !== null || loadingGeo || loadingDem}
          onClick={() => void handleExport300Dpi('pdf')}
          title="Descargar mapa 2D con simbología en formato PDF a 300 DPI"
          className="flex items-center gap-1.5 bg-emerald-900 px-2.5 py-2 text-xs font-semibold text-white shadow-md transition-colors hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-50"
        >
          {exportingFormat === 'pdf' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <FileDown className="h-3.5 w-3.5" />
          )}
          <span className="hidden md:inline">PDF 300 DPI</span>
          <span className="md:hidden">PDF</span>
        </button>

        <button
          type="button"
          onClick={handleRecenter}
          title="Centrar mapa en el polígono del ANP"
          className="flex items-center gap-1.5 border border-slate-300 bg-white/95 px-2.5 py-2 text-xs font-semibold text-slate-800 shadow-md transition-colors hover:bg-slate-100"
        >
          <Crosshair className="h-3.5 w-3.5 text-emerald-900" />
          <span className="hidden lg:inline">Centrar</span>
        </button>

        {onSwitchTo3D && (
          <button
            type="button"
            onClick={onSwitchTo3D}
            title="Cambiar al visor 3D interactivo para esta ANP"
            className="flex items-center gap-1.5 border border-emerald-800 bg-emerald-50/95 px-2.5 py-2 text-xs font-semibold text-emerald-950 shadow-md transition-colors hover:bg-emerald-100"
          >
            <Mountain className="h-3.5 w-3.5 text-emerald-800" />
            <span className="hidden sm:inline">Ver en 3D</span>
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          title="Cerrar visor 2D y volver al Atlas nacional (Esc)"
          className="flex items-center gap-1.5 bg-slate-900 px-2.5 py-2 text-xs font-semibold text-white shadow-md transition-colors hover:bg-slate-800"
        >
          <X className="h-3.5 w-3.5" />
          <span>Cerrar 2D</span>
        </button>
      </div>

      {/* Discontinuous Hypsometric Legend (synced 1:1 with active 2D contour interval) */}
      {showHypsometric && hypsometricBands.length > 0 && !loadingDem && (
        <div className="absolute top-16 right-14 z-[1110] w-48 border border-slate-300 bg-white/95 shadow-md">
          <button
            type="button"
            onClick={() => setLegendCollapsed((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 border-b border-slate-200 px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
          >
            <span className="truncate">Hipsométrico ({hypsometricInterval} m)</span>
            {legendCollapsed ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            )}
          </button>
          {!legendCollapsed && (
            <div className="max-h-[42vh] overflow-y-auto px-2.5 py-1.5 space-y-1">
              {hypsometricBands.map((band) => (
                <div
                  key={`${band.minMeters}_${band.maxMeters}`}
                  className="flex items-center gap-2 text-[10px] font-mono text-slate-700"
                >
                  <span
                    className="inline-block h-3 w-4 shrink-0 border border-slate-400/60"
                    style={{ backgroundColor: band.hex }}
                  />
                  <span className="truncate tabular-nums">
                    {formatElev(band.minMeters)} – {formatElev(band.maxMeters)} m
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Non-blocking 300 DPI Export Progress Banner */}
      {exportingFormat && exportProgress && (
        <div className="pointer-events-none absolute top-16 left-1/2 z-[1120] -translate-x-1/2">
          <div className="pointer-events-auto w-[min(390px,92vw)] border border-emerald-300 bg-white px-4 py-3 shadow-xl">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-emerald-950">
              <div className="flex min-w-0 items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-900" />
                <span className="truncate">{exportProgress.stage}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="font-mono text-[11px] tabular-nums">{exportProgress.percent}%</span>
                <button
                  type="button"
                  onClick={handleCancelExport}
                  className="inline-flex items-center gap-1 border border-rose-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-50"
                >
                  <StopCircle className="h-3 w-3" />
                  <span>Cancelar</span>
                </button>
              </div>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden bg-emerald-100">
              <div
                className="h-full bg-emerald-800 transition-all duration-150"
                style={{ width: `${exportProgress.percent}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Export Error Notice */}
      {exportError && !exportingFormat && (
        <div className="pointer-events-none absolute top-16 left-1/2 z-[1120] -translate-x-1/2">
          <div className="pointer-events-auto flex items-center gap-3 border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs text-rose-900 shadow-md">
            <span>{exportError}</span>
            <button
              type="button"
              onClick={() => setExportError(null)}
              className="text-rose-700 hover:text-rose-950"
              aria-label="Cerrar aviso de error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Loading Badge while full GeoJSON or DEM fetches */}
      {(loadingGeo || loadingDem) && !exportingFormat && (
        <div className="pointer-events-none absolute top-16 left-1/2 z-[1115] -translate-x-1/2">
          <div className="flex items-center gap-2 border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 shadow-md">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-900" />
            <span>
              {loadingDem
                ? 'Cargando modelo digital de elevación (isolíneas / hipsométrico)...'
                : 'Cargando geometría oficial WGS 84...'}
            </span>
          </div>
        </div>
      )}

      {/* Active Measurement Banner */}
      {measureMode && (
        <div className="pointer-events-none absolute top-16 left-1/2 z-[1112] -translate-x-1/2">
          <div className="pointer-events-auto flex items-center gap-3 border border-rose-300 bg-white/95 px-3.5 py-1.5 text-xs shadow-md">
            <Ruler className="h-3.5 w-3.5 text-rose-700" />
            <span className="font-medium text-slate-800">
              {measurePoints.length === 0
                ? 'Haz clic en el mapa para marcar el punto inicial'
                : measurePoints.length === 1
                  ? 'Haz clic en otro punto para medir distancia'
                  : `Distancia total: ${
                      totalDistanceKm >= 1
                        ? `${totalDistanceKm.toFixed(2)} km`
                        : `${Math.round(totalDistanceKm * 1000)} m`
                    } (${measurePoints.length} vértices)`}
            </span>
            {measurePoints.length > 0 && (
              <button
                type="button"
                onClick={handleClearMeasure}
                title="Borrar medición actual"
                className="flex items-center gap-1 border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
              >
                <Trash2 className="h-3 w-3" />
                <span>Limpiar</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Unified Collapsible Bottom Control Dock (Zero Center Occlusion) */}
      <div
        className={`fixed bottom-4 left-1/2 z-[1110] w-[min(920px,94vw)] -translate-x-1/2 transition-transform duration-200 ${
          dockCollapsed ? 'translate-y-[calc(100%-26px)]' : 'translate-y-0'
        }`}
      >
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setDockCollapsed((prev) => !prev)}
            title="Ocultar o mostrar controles 2D (tecla H)"
            className="flex items-center gap-1 border border-b-0 border-slate-300 bg-white/95 px-3 py-1 text-[11px] font-semibold text-slate-700 shadow-sm hover:bg-slate-100"
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <span>Mostrar controles 2D</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <span>Ocultar controles</span>
              </>
            )}
          </button>
        </div>

        <div className="border border-slate-300 bg-white/95 px-3.5 py-2.5 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
            {/* Independent Basemap Selector */}
            <div className="flex items-center gap-1.5">
              <MapIcon className="h-3.5 w-3.5 shrink-0 text-emerald-900" />
              <span className="text-[11px] font-semibold text-slate-600">Base:</span>
              <select
                value={basemap}
                onChange={(e) => setBasemap(e.target.value as BasemapType)}
                aria-label="Seleccionar mapa base del visor 2D"
                className="border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-emerald-800 focus:outline-none"
              >
                {BASEMAP_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {BASEMAP_SPECS[id].shortLabel}
                  </option>
                ))}
              </select>
            </div>

            {/* Elevation Isolines Selector (100, 200, 250, 500 m) */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-600">Isolíneas:</span>
              <select
                value={contourInterval}
                onChange={(e) => setContourInterval(Number(e.target.value) as ContourIntervalMeters)}
                aria-label="Seleccionar rango de isolíneas de altitud"
                className="border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-emerald-800 focus:outline-none"
              >
                {CONTOUR_2D_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Polygon Fill Opacity Slider */}
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="anp-2d-opacity"
                className="whitespace-nowrap text-[11px] font-semibold text-slate-700"
              >
                Relleno:{' '}
                <span className="font-mono text-slate-950">{Math.round(fillOpacity * 100)}%</span>
              </label>
              <input
                id="anp-2d-opacity"
                type="range"
                min={0}
                max={0.75}
                step={0.05}
                value={fillOpacity}
                disabled={!showPolygon}
                onChange={(e) => setFillOpacity(Number(e.target.value))}
                className="h-1.5 w-20 cursor-pointer accent-emerald-800 disabled:opacity-40"
              />
            </div>

            {/* Layer & Tool Toggles */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleHypsometric}
                title="Mostrar u ocultar rampa hipsométrica discontinua por rangos de isolínea"
                className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition-colors ${
                  showHypsometric
                    ? 'border-amber-800 bg-amber-800 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Hipsométrico</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPolygon((prev) => !prev)}
                className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition-colors ${
                  showPolygon
                    ? 'border-emerald-800 bg-emerald-900 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {showPolygon ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                <span>Polígono</span>
              </button>

              <button
                type="button"
                onClick={() => setShowGraticule((prev) => !prev)}
                title="Mostrar u ocultar cuadrícula geográfica WGS 84"
                className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition-colors ${
                  showGraticule
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Grid className="h-3.5 w-3.5" />
                <span>Cuadrícula</span>
              </button>

              <button
                type="button"
                onClick={handleToggleMeasure}
                title="Activar herramienta de medición de distancias geodésicas"
                className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition-colors ${
                  measureMode
                    ? 'border-rose-700 bg-rose-700 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Ruler className="h-3.5 w-3.5" />
                <span>Medir</span>
              </button>
            </div>
          </div>

          {/* Attribution & Institutional Credit Footer */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-1.5 text-[10px] text-slate-500">
            <span className="truncate">
              {spec.shortAttribution} · Capas oficiales CONABIO / CONANP (WGS 84 · EPSG:4326)
            </span>
            <span className="shrink-0 font-medium text-slate-600">
              R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
