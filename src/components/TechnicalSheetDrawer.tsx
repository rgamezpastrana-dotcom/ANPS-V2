import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  Loader2,
  Map as MapIcon,
  Mountain,
  Printer,
  StopCircle,
  X,
} from 'lucide-react';
import {
  AnpRecord,
  BASEMAP_LABELS,
  BasemapType,
  CATEGORY_META,
  CONABIO_METADATA,
  formatDateEs,
  formatDms,
  formatHectares,
  haversineKm,
} from '../types/anp';
import { downloadAnpTechnicalPdf300Dpi } from '../utils/anpPdfExport';
import { ExportCancelledError, ExportProgress } from '../utils/anpDocumentGenerator';
import {
  buildFallbackFeatureCollection,
  loadFullAnpGeoJson,
  resolveClientOfficialDocuments,
} from '../utils/spatialIndex';
import { ExportPrintModal } from './ExportPrintModal';

const LazyAnp2DViewerModal = React.lazy(() =>
  import('./Anp2DViewerModal').then((m) => ({ default: m.Anp2DViewerModal }))
);

const LazyAnp3DViewerModal = React.lazy(() =>
  import('./Anp3DViewerModal').then((m) => ({ default: m.Anp3DViewerModal }))
);

interface TechnicalSheetDrawerProps {
  anp: AnpRecord | null;
  allAnps: AnpRecord[];
  basemap: BasemapType;
  geometrySource: string | null;
  loadedGeoJson: unknown | null;
  onClose: () => void;
  onZoomToAnp: () => void;
  onSelectNearby: (anp: AnpRecord) => void;
}

export const TechnicalSheetDrawer: React.FC<TechnicalSheetDrawerProps> = ({
  anp,
  allAnps,
  basemap,
  geometrySource,
  loadedGeoJson,
  onClose,
  onZoomToAnp,
  onSelectNearby,
}) => {
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [pdfProgress, setPdfProgress] = useState<ExportProgress | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [viewer2DOpen, setViewer2DOpen] = useState(false);
  const [viewer3DOpen, setViewer3DOpen] = useState(false);
  const pdfAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (pdfAbortRef.current) {
        pdfAbortRef.current.abort();
        pdfAbortRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (pdfAbortRef.current) {
      pdfAbortRef.current.abort();
      pdfAbortRef.current = null;
    }
    setExportModalOpen(false);
    setViewer2DOpen(false);
    setViewer3DOpen(false);
    setGeneratingPdf(false);
    setPdfProgress(null);
    setPdfError(null);
  }, [anp?.idAnp]);

  // Pure client-side official CONANP/SIMEC/DOF documents (instant, zero backend required)
  const docsPayload = useMemo(
    () => (anp ? resolveClientOfficialDocuments(anp) : null),
    [anp]
  );

  const nearbyAnps = useMemo(() => {
    if (!anp) return [];
    return allAnps
      .filter((other) => other.idAnp !== anp.idAnp)
      .map((other) => ({
        anp: other,
        distKm: haversineKm(
          anp.centroid.lat,
          anp.centroid.lng,
          other.centroid.lat,
          other.centroid.lng
        ),
      }))
      .sort((a, b) => a.distKm - b.distKm)
      .slice(0, 3);
  }, [anp, allAnps]);

  if (!anp) return null;

  const cat = CATEGORY_META[anp.catManejo];
  const totalHa = anp.superficie || 1;
  const pctTerres = Math.min(100, Math.max(0, (anp.sTerres / totalHa) * 100));
  const pctMarina = Math.min(100, Math.max(0, (anp.sMarina / totalHa) * 100));
  const totalKm2 = anp.superficie / 100;

  const handleDownloadGeoJson = async () => {
    let dataToDownload: unknown = loadedGeoJson;
    if (!dataToDownload) {
      dataToDownload = await loadFullAnpGeoJson(anp.idAnp);
    }
    if (!dataToDownload) {
      dataToDownload = buildFallbackFeatureCollection(anp);
    }
    if (!dataToDownload) {
      dataToDownload = {
        type: 'Feature',
        properties: { ...anp },
        geometry: {
          type: 'Point',
          coordinates: [anp.centroid.lng, anp.centroid.lat],
        },
      };
    }

    const blob = new Blob([JSON.stringify(dataToDownload, null, 2)], {
      type: 'application/geo+json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${anp.idAnp}_${anp.nombre.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)}.geojson`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleOpenExportModal = () => {
    setPdfError(null);
    setExportModalOpen(true);
  };

  const handleCancelPdf = () => {
    if (pdfAbortRef.current) {
      pdfAbortRef.current.abort();
      pdfAbortRef.current = null;
    }
  };

  const handleDownloadPdf = async () => {
    if (pdfAbortRef.current) {
      pdfAbortRef.current.abort();
    }
    const controller = new AbortController();
    pdfAbortRef.current = controller;
    setGeneratingPdf(true);
    setPdfError(null);
    setPdfProgress({ percent: 5, stage: 'Iniciando generación de PDF...' });
    try {
      await downloadAnpTechnicalPdf300Dpi({
        anp,
        basemap,
        loadedGeoJson,
        signal: controller.signal,
        onProgress: (p) => {
          if (!controller.signal.aborted) {
            setPdfProgress(p);
          }
        },
      });
    } catch (err) {
      if (err instanceof ExportCancelledError || controller.signal.aborted) {
        return;
      }
      setPdfError(
        err instanceof Error
          ? err.message
          : 'No se pudo generar el documento PDF a 300 DPI.'
      );
    } finally {
      if (pdfAbortRef.current === controller) {
        pdfAbortRef.current = null;
      }
      setGeneratingPdf(false);
      setPdfProgress(null);
    }
  };

  return (
    <section
      aria-label={`Ficha técnica de ${anp.nombre}`}
      className="print-sheet fixed inset-y-0 right-0 z-30 flex w-full max-w-[440px] flex-col border-l border-slate-200 bg-white shadow-xl lg:static lg:z-10 lg:w-[430px] lg:shadow-none"
    >
      {/* Header */}
      <div className="border-b border-slate-200 px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span className="font-semibold" style={{ color: cat.stroke }}>
                {cat.label} ({cat.code})
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-600">{anp.idAnp}</span>
            </div>
            <h2 className="mt-1 text-lg leading-snug font-bold text-slate-950">
              {anp.nombre}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {anp.estados} · {anp.region}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="no-print shrink-0 p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label="Cerrar ficha técnica"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="no-print mt-3.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={generatingPdf}
            onClick={() => void handleDownloadPdf()}
            title={`Descarga ficha técnica y mapa de ubicación a 300 DPI con mapa base ${BASEMAP_LABELS[basemap]}`}
            className="flex items-center gap-1.5 bg-emerald-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-70"
          >
            {generatingPdf ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileDown className="h-3.5 w-3.5" />
            )}
            <span>{generatingPdf ? 'Generando PDF...' : 'PDF (300 DPI)'}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewer2DOpen(true)}
            title="Abrir esta ANP en un visor 2D independiente con cuadrícula WGS 84 y medición geodésica"
            className="flex items-center gap-1.5 border border-sky-800 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-950 whitespace-nowrap shrink-0 transition-colors hover:bg-sky-100"
          >
            <MapIcon className="h-3.5 w-3.5 text-sky-800" />
            <span>Visor 2D</span>
          </button>
          <button
            type="button"
            onClick={() => setViewer3DOpen(true)}
            title="Abrir esta ANP en un visor 3D interactivo con modelo digital de elevación"
            className="flex items-center gap-1.5 border border-emerald-800 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-950 whitespace-nowrap shrink-0 transition-colors hover:bg-emerald-100"
          >
            <Mountain className="h-3.5 w-3.5 text-emerald-800" />
            <span>Visor 3D</span>
          </button>
          <button
            type="button"
            onClick={onZoomToAnp}
            className="flex items-center gap-1.5 border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 hover:text-slate-900"
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span>Acercar</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadGeoJson()}
            className="flex items-center gap-1.5 border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 hover:text-slate-900"
          >
            <Download className="h-3.5 w-3.5" />
            <span>GeoJSON</span>
          </button>
          <button
            type="button"
            onClick={handleOpenExportModal}
            title="Abrir vista previa, exportación (PDF / PNG) e impresión segura"
            className="flex items-center gap-1.5 border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 hover:text-slate-900"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Imprimir</span>
          </button>
        </div>

        <div className="no-print mt-2 text-[11px] text-slate-500">
          Mapa del PDF sincronizado con mapa base activo:{' '}
          <span className="font-medium text-slate-700">{BASEMAP_LABELS[basemap]}</span>
        </div>

        {generatingPdf && pdfProgress && (
          <div className="no-print mt-2 border border-emerald-200 bg-emerald-50/70 px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-emerald-950">
              <span className="truncate font-medium">{pdfProgress.stage}</span>
              <div className="flex shrink-0 items-center gap-2">
                <span className="font-mono tabular-nums">{pdfProgress.percent}%</span>
                <button
                  type="button"
                  onClick={handleCancelPdf}
                  className="inline-flex items-center gap-1 border border-rose-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-50"
                >
                  <StopCircle className="h-3 w-3" />
                  <span>Cancelar</span>
                </button>
              </div>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden bg-emerald-200">
              <div
                className="h-full bg-emerald-800 transition-all duration-150"
                style={{ width: `${pdfProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {pdfError && (
          <div className="no-print mt-2 border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
            {pdfError}
          </div>
        )}
      </div>

      {/* Scrollable Technical Body */}
      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
        {/* 1. Surface Area Breakdown */}
        <div>
          <h3 className="text-xs font-semibold text-slate-500">Superficie oficial decretada</h3>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold text-slate-950 tabular-nums">
              {formatHectares(anp.superficie, 2)}
            </span>
            <span className="font-mono text-xs text-slate-500">ha</span>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              ({formatHectares(totalKm2, 2)} km²)
            </span>
          </div>

          {/* Proportional Bar (Terrestrial vs Marine) */}
          <div className="mt-3 flex h-2 w-full overflow-hidden bg-slate-100">
            {pctTerres > 0 && (
              <div
                style={{ width: `${pctTerres}%`, backgroundColor: '#15803D' }}
                title={`Terrestre: ${pctTerres.toFixed(1)}%`}
              />
            )}
            {pctMarina > 0 && (
              <div
                style={{ width: `${pctMarina}%`, backgroundColor: '#0369A1' }}
                title={`Marina: ${pctMarina.toFixed(1)}%`}
              />
            )}
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-4 border-t border-slate-100 pt-2.5 text-xs">
            <div>
              <div className="flex items-center gap-1.5 text-slate-500">
                <span className="h-2 w-2 bg-emerald-700" />
                <span>Terrestre ({pctTerres.toFixed(1)}%)</span>
              </div>
              <div className="mt-0.5 font-mono font-medium text-slate-900 tabular-nums">
                {formatHectares(anp.sTerres, 2)} ha
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-slate-500">
                <span className="h-2 w-2 bg-sky-700" />
                <span>Marina ({pctMarina.toFixed(1)}%)</span>
              </div>
              <div className="mt-0.5 font-mono font-medium text-slate-900 tabular-nums">
                {formatHectares(anp.sMarina, 2)} ha
              </div>
            </div>
          </div>
        </div>

        {/* 2. Identification & Legal Dates */}
        <div className="border-t border-slate-200 pt-5">
          <h3 className="text-xs font-semibold text-slate-500">
            Registro oficial y marco jurídico (DOF / SINAP)
          </h3>
          <dl className="mt-3 divide-y divide-slate-100 text-xs">
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Número de registro ANP</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">#{anp.numAnp}</dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Clave CONANP (id_anp)</dt>
              <dd className="font-mono font-medium text-slate-900">{anp.idAnp}</dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Identificador DOF (id_dof)</dt>
              <dd className="font-mono font-medium text-slate-900">{anp.idDof || 'No asignado'}</dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Primer decreto (DOF)</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {formatDateEs(anp.primDec)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Última publicación DOF</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {formatDateEs(anp.ultDof)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Programa de Manejo</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {anp.pm ? formatDateEs(anp.pm) : 'Sin publicación registrada'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Certificación SINAP</dt>
              <dd className="font-mono font-medium text-slate-900">
                {anp.certSinap || 'No inscrita en SINAP'}
              </dd>
            </div>
          </dl>
        </div>

        {/* 2B. Official Documents Download: Decreto DOF, Programa de Manejo, ETJ/EPJ */}
        <div className="no-print border-t border-slate-200 pt-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-500">
              Documentación oficial (DOF · Plan de Manejo · ETJ)
            </h3>
            <span className="font-mono text-[10px] text-slate-400">SIMEC · CONANP</span>
          </div>

          {docsPayload && (
            <div className="mt-2.5 space-y-2.5">
              <div className="divide-y divide-slate-100 border border-slate-200">
                {docsPayload.documents
                  .filter((d) => d.category !== 'complementario')
                  .map((docItem) => {
                    const isEtj = docItem.key === 'etj';
                    return (
                      <div
                        key={docItem.key}
                        className="flex items-start justify-between gap-3 px-3 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">{docItem.label}</span>
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                            {docItem.subtitle}
                          </p>
                          {isEtj && !docItem.available && (
                            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                              <a
                                href={docsPayload.etjDofSearchUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
                              >
                                <span>Buscar EPJ/ETJ en DOF</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                              <a
                                href={docsPayload.conanpConsultaUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
                              >
                                <span>Consultas CONANP</span>
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            </div>
                          )}
                        </div>

                        {docItem.available && docItem.externalUrl ? (
                          <a
                            href={docItem.externalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            download={docItem.filename}
                            className="flex shrink-0 items-center gap-1 border border-emerald-900/20 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-900 whitespace-nowrap transition-colors hover:bg-emerald-900 hover:text-white"
                          >
                            <Download className="h-3 w-3" />
                            <span>PDF</span>
                          </a>
                        ) : (
                          <span className="shrink-0 pt-0.5 font-mono text-[10px] text-slate-400">
                            No en SIMEC
                          </span>
                        )}
                      </div>
                    );
                  })}
              </div>

              {/* Complementary SIMEC PDFs (SINAP / Polígono) when available */}
              {docsPayload.documents.some((d) => d.category === 'complementario' && d.available) && (
                <div className="flex flex-wrap items-center gap-2">
                  {docsPayload.documents
                    .filter((d) => d.category === 'complementario' && d.available && d.externalUrl)
                    .map((docItem) => (
                      <a
                        key={docItem.key}
                        href={docItem.externalUrl!}
                        target="_blank"
                        rel="noopener noreferrer"
                        download={docItem.filename}
                        className="inline-flex items-center gap-1.5 border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-950"
                      >
                        <Download className="h-3 w-3" />
                        <span>{docItem.key === 'sinap' ? 'Certificado SINAP (PDF)' : 'Polígono oficial (PDF)'}</span>
                      </a>
                    ))}
                </div>
              )}

              {/* Direct official consultation links */}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                {docsPayload.simecFichaUrl && (
                  <a
                    href={docsPayload.simecFichaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
                  >
                    <span>Expediente SIMEC</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {docsPayload.dofDateUrl && (
                  <a
                    href={docsPayload.dofDateUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
                  >
                    <span>Edición DOF ({formatDateEs(anp.ultDof || anp.primDec)})</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <a
                  href={docsPayload.dofSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
                >
                  <span>Buscar en DOF</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          )}
        </div>

        {/* 3. Spatial & Cartographic Parameters */}
        <div className="border-t border-slate-200 pt-5">
          <h3 className="text-xs font-semibold text-slate-500">
            Referencia geoespacial (WGS 84 · EPSG:4326)
          </h3>
          <dl className="mt-3 divide-y divide-slate-100 text-xs">
            <div className="flex items-start justify-between gap-4 py-2">
              <dt className="shrink-0 text-slate-500">Entidades federativas</dt>
              <dd className="text-right font-medium text-slate-900">{anp.estados}</dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-2">
              <dt className="shrink-0 text-slate-500">Dirección Regional</dt>
              <dd className="text-right font-medium text-slate-900">{anp.region}</dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Centroide (Lat, Lon)</dt>
              <dd className="font-mono text-slate-900 tabular-nums">
                {anp.centroid.lat.toFixed(5)}°, {anp.centroid.lng.toFixed(5)}°
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Centroide (GMS)</dt>
              <dd className="font-mono text-slate-700 tabular-nums">
                {formatDms(anp.centroid.lat, true)}, {formatDms(anp.centroid.lng, false)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Envolvente N / S</dt>
              <dd className="font-mono text-slate-700 tabular-nums">
                {anp.bbox[3].toFixed(4)}° / {anp.bbox[1].toFixed(4)}°
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Envolvente O / E</dt>
              <dd className="font-mono text-slate-700 tabular-nums">
                {anp.bbox[0].toFixed(4)}° / {anp.bbox[2].toFixed(4)}°
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">Subpolígonos en capa</dt>
              <dd className="font-mono text-slate-900 tabular-nums">
                {anp.polygonCount} {anp.polygonCount === 1 ? 'polígono' : 'polígonos'}
                {geometrySource === 'conabio-original-geojson' && (
                  <span className="ml-1.5 text-slate-400">· GeoJSON oficial</span>
                )}
              </dd>
            </div>
          </dl>
        </div>

        {/* 4. Legal Definition of Category */}
        <div className="border-t border-slate-200 pt-5">
          <div className="flex items-center justify-between text-xs">
            <h3 className="font-semibold text-slate-500">Categoría de manejo</h3>
            <span className="font-mono text-slate-500">{cat.lgeepaRef}</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">{cat.legalDescription}</p>
        </div>

        {/* 5. Nearest Federal ANPs */}
        {nearbyAnps.length > 0 && (
          <div className="no-print border-t border-slate-200 pt-5">
            <h3 className="text-xs font-semibold text-slate-500">
              ANP federales más cercanas (distancia entre centroides)
            </h3>
            <div className="mt-2.5 divide-y divide-slate-100 border border-slate-200">
              {nearbyAnps.map(({ anp: near, distKm }) => (
                <button
                  key={near.idAnp}
                  type="button"
                  onClick={() => onSelectNearby(near)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-slate-900">
                      {near.nombre}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {near.catManejo} · {near.estados}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-slate-600 tabular-nums">
                    {distKm.toFixed(0)} km
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 6. Official Source & External References */}
        <div className="border-t border-slate-200 pt-4 text-[11px] leading-relaxed text-slate-500">
          <div className="font-medium text-slate-700">Fuente cartográfica oficial</div>
          <p className="mt-1">
            {CONABIO_METADATA.title} ({CONABIO_METADATA.layerId}). Publicado por CONABIO el{' '}
            {CONABIO_METADATA.publishedDate} con información de la CONANP ({CONABIO_METADATA.authorDate}).
          </p>
          <div className="no-print mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5">
            <a
              href={CONABIO_METADATA.metadataHtmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              <span>Metadato CONABIO</span>
              <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={`https://www.openstreetmap.org/?mlat=${anp.centroid.lat}&mlon=${anp.centroid.lng}#map=10/${anp.centroid.lat}/${anp.centroid.lng}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              <span>Abrir en OpenStreetMap</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      </div>

      {/* Non-blocking Portal Export & Print Preview Modal (never calls window.print() on main UI) */}
      <ExportPrintModal
        open={exportModalOpen}
        anp={anp}
        basemap={basemap}
        loadedGeoJson={loadedGeoJson}
        onClose={() => setExportModalOpen(false)}
      />

      {/* Dedicated Full-Screen Interactive 2D Cartographic Viewer */}
      {viewer2DOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/40">
              <div className="flex items-center gap-2.5 border border-slate-300 bg-white px-5 py-3.5 text-xs font-semibold text-slate-900 shadow-lg">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-900" />
                <span>Cargando visor 2D...</span>
              </div>
            </div>
          }
        >
          <LazyAnp2DViewerModal
            anp={anp}
            initialBasemap={basemap}
            initialGeoJson={loadedGeoJson}
            onClose={() => setViewer2DOpen(false)}
            onSwitchTo3D={() => {
              setViewer2DOpen(false);
              setViewer3DOpen(true);
            }}
          />
        </Suspense>
      )}

      {/* Dedicated Full-Screen Interactive 3D Relief & Polygon Viewer */}
      {viewer3DOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/40">
              <div className="flex items-center gap-2.5 border border-slate-300 bg-white px-5 py-3.5 text-xs font-semibold text-slate-900 shadow-lg">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-900" />
                <span>Cargando motor 3D...</span>
              </div>
            </div>
          }
        >
          <LazyAnp3DViewerModal
            anp={anp}
            initialBasemap={basemap}
            onClose={() => setViewer3DOpen(false)}
            onSwitchTo2D={() => {
              setViewer3DOpen(false);
              setViewer2DOpen(true);
            }}
          />
        </Suspense>
      )}
    </section>
  );
};
