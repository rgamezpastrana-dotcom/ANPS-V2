import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Download,
  Eye,
  FileDown,
  ImageDown,
  Loader2,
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
} from '../types/anp';
import {
  ExportBasemapMode,
  ExportCancelledError,
  ExportProgress,
  GeneratedDocumentResult,
  PAGE_FORMAT_SPECS,
  PageFormatId,
  PageOrientation,
  RasterDpi,
  generateAnpMapPng,
  generateAnpTechnicalDocument,
  triggerBlobDownload,
} from '../utils/anpDocumentGenerator';

interface ExportPrintModalProps {
  open: boolean;
  anp: AnpRecord;
  basemap: BasemapType;
  loadedGeoJson: unknown | null;
  onClose: () => void;
}

export const ExportPrintModal: React.FC<ExportPrintModalProps> = ({
  open,
  anp,
  basemap,
  loadedGeoJson,
  onClose,
}) => {
  const [pageFormat, setPageFormat] = useState<PageFormatId>('letter');
  const [orientation, setOrientation] = useState<PageOrientation>('portrait');
  const [dpi, setDpi] = useState<RasterDpi>(300);
  const [basemapMode, setBasemapMode] = useState<ExportBasemapMode>('active');
  const [includeDetailMap, setIncludeDetailMap] = useState(true);
  const [includeMexicoLocator, setIncludeMexicoLocator] = useState(true);

  const [busyTask, setBusyTask] = useState<'preview' | 'pdf' | 'png' | 'print' | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [generatedDoc, setGeneratedDoc] = useState<GeneratedDocumentResult | null>(null);
  const [pdfObjectUrl, setPdfObjectUrl] = useState<string | null>(null);
  const [dirtySettings, setDirtySettings] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activePdfUrlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  const revokeCurrentPdfUrl = useCallback(() => {
    if (activePdfUrlRef.current) {
      URL.revokeObjectURL(activePdfUrlRef.current);
      activePdfUrlRef.current = null;
    }
    setPdfObjectUrl(null);
  }, []);

  const cancelRunningTask = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const handleSafeClose = useCallback(() => {
    cancelRunningTask();
    revokeCurrentPdfUrl();
    setGeneratedDoc(null);
    setBusyTask(null);
    setProgress(null);
    setErrorMsg(null);
    setInfoNotice(null);
    onClose();
  }, [cancelRunningTask, revokeCurrentPdfUrl, onClose]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelRunningTask();
      if (activePdfUrlRef.current) {
        URL.revokeObjectURL(activePdfUrlRef.current);
        activePdfUrlRef.current = null;
      }
    };
  }, [cancelRunningTask]);

  // Escape key always closes the modal cleanly without trapping focus
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleSafeClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleSafeClose]);

  const runDocumentBuild = useCallback(
    async (
      task: 'preview' | 'pdf' | 'print',
      overrides?: {
        basemapMode?: ExportBasemapMode;
        includeDetailMap?: boolean;
      }
    ): Promise<{ result: GeneratedDocumentResult; url: string } | null> => {
      cancelRunningTask();
      const controller = new AbortController();
      abortRef.current = controller;

      const effectiveBasemapMode = overrides?.basemapMode ?? basemapMode;
      const effectiveIncludeDetail = overrides?.includeDetailMap ?? includeDetailMap;

      setBusyTask(task);
      setErrorMsg(null);
      setInfoNotice(null);
      setProgress({ percent: 5, stage: 'Iniciando generación...' });

      try {
        const result = await generateAnpTechnicalDocument({
          anp,
          basemap,
          loadedGeoJson,
          pageFormat,
          orientation,
          dpi,
          basemapMode: effectiveBasemapMode,
          includeDetailMap: effectiveIncludeDetail,
          includeMexicoLocator,
          signal: controller.signal,
          onProgress: (p) => {
            if (mountedRef.current && !controller.signal.aborted) {
              setProgress(p);
            }
          },
        });

        if (!mountedRef.current || controller.signal.aborted) return null;

        revokeCurrentPdfUrl();
        const url = URL.createObjectURL(result.pdfBlob);
        activePdfUrlRef.current = url;
        setPdfObjectUrl(url);
        setGeneratedDoc(result);
        setDirtySettings(false);
        return { result, url };
      } catch (err) {
        if (!mountedRef.current) return null;
        if (err instanceof ExportCancelledError) {
          setInfoNotice('Generación cancelada. Puede ajustar las opciones o cerrar la ventana.');
        } else {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Ocurrió un error al generar el documento PDF.'
          );
        }
        return null;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        if (mountedRef.current) {
          setBusyTask(null);
          setProgress(null);
        }
      }
    },
    [
      anp,
      basemap,
      loadedGeoJson,
      pageFormat,
      orientation,
      dpi,
      basemapMode,
      includeDetailMap,
      includeMexicoLocator,
      cancelRunningTask,
      revokeCurrentPdfUrl,
    ]
  );

  // Automatically generate initial preview when modal opens
  useEffect(() => {
    if (!open) return;
    setDirtySettings(false);
    setInfoNotice(null);
    setErrorMsg(null);
    void runDocumentBuild('preview');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anp.idAnp]);

  const handleRefreshPreview = async () => {
    await runDocumentBuild('preview');
  };

  const handleDownloadPdf = async () => {
    if (generatedDoc && !dirtySettings) {
      triggerBlobDownload(generatedDoc.pdfBlob, generatedDoc.filename);
      setInfoNotice(`PDF descargado: ${generatedDoc.filename}`);
      return;
    }
    const built = await runDocumentBuild('pdf');
    if (built) {
      triggerBlobDownload(built.result.pdfBlob, built.result.filename);
      setInfoNotice(`PDF descargado: ${built.result.filename}`);
    }
  };

  const handleDownloadMapPng = async () => {
    cancelRunningTask();
    const controller = new AbortController();
    abortRef.current = controller;

    setBusyTask('png');
    setErrorMsg(null);
    setInfoNotice(null);
    setProgress({ percent: 10, stage: 'Preparando mapa PNG independiente...' });

    try {
      const pngRes = await generateAnpMapPng({
        anp,
        basemap,
        loadedGeoJson,
        dpi,
        basemapMode,
        signal: controller.signal,
        onProgress: (p) => {
          if (mountedRef.current && !controller.signal.aborted) {
            setProgress(p);
          }
        },
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      triggerBlobDownload(pngRes.blob, pngRes.filename);
      setInfoNotice(
        pngRes.mapWarning
          ? `Mapa PNG descargado (${pngRes.filename}). ${pngRes.mapWarning}`
          : `Mapa PNG descargado (${pngRes.filename}) a ${dpi} DPI.`
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ExportCancelledError) {
        setInfoNotice('Exportación de mapa PNG cancelada.');
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'No se pudo exportar el mapa en formato PNG.'
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (mountedRef.current) {
        setBusyTask(null);
        setProgress(null);
      }
    }
  };

  /**
   * Prints the generated PDF WITHOUT ever calling window.print() on the main application
   * window (which freezes Chromium/WebGL Maps and sandboxed preview iframes).
   * Opens the generated PDF Blob directly in the browser's native PDF viewer tab so the user
   * can print immediately from the OS/browser PDF dialog with zero UI lockup.
   */
  const handlePrintPdf = async () => {
    let targetUrl = pdfObjectUrl;
    let targetFilename = generatedDoc?.filename ?? `Ficha_ANP_${anp.idAnp}.pdf`;

    if (!generatedDoc || dirtySettings || !targetUrl) {
      const built = await runDocumentBuild('print');
      if (!built) return;
      targetUrl = built.url;
      targetFilename = built.result.filename;
    }

    const link = document.createElement('a');
    link.href = targetUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setInfoNotice(
      `PDF abierto en una pestaña independiente para impresión segura (${targetFilename}). Si su navegador bloqueó la pestaña, utilice «Descargar PDF».`
    );
  };

  if (!open) return null;

  const cat = CATEGORY_META[anp.catManejo];
  const totalHa = anp.superficie || 1;
  const pctTerres = Math.min(100, Math.max(0, (anp.sTerres / totalHa) * 100));
  const pctMarina = Math.min(100, Math.max(0, (anp.sMarina / totalHa) * 100));
  const totalKm2 = anp.superficie / 100;
  const spec = PAGE_FORMAT_SPECS[pageFormat];

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Exportar e imprimir ficha técnica de ${anp.nombre}`}
      className="fixed inset-0 z-[9999] flex flex-col bg-slate-950/65"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleSafeClose();
      }}
    >
      {/* Top Control Bar */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold text-slate-950">
              Exportación e impresión · {anp.nombre}
            </h2>
            <p className="text-xs text-slate-500">
              {spec.label} · {dpi} DPI · Generación vectorial independiente (jsPDF + AutoTable)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {busyTask ? (
              <button
                type="button"
                onClick={cancelRunningTask}
                className="flex items-center gap-1.5 border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-900 whitespace-nowrap transition-colors hover:bg-rose-100"
              >
                <StopCircle className="h-3.5 w-3.5" />
                <span>Cancelar generación</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleRefreshPreview()}
                  className="flex items-center gap-1.5 border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-50 hover:text-slate-950"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>{dirtySettings ? 'Actualizar vista previa' : 'Vista previa'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf()}
                  className="flex items-center gap-1.5 bg-emerald-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-emerald-800"
                >
                  <FileDown className="h-3.5 w-3.5" />
                  <span>Descargar PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadMapPng()}
                  className="flex items-center gap-1.5 border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-50 hover:text-slate-950"
                >
                  <ImageDown className="h-3.5 w-3.5" />
                  <span>Descargar mapa PNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handlePrintPdf()}
                  className="flex items-center gap-1.5 bg-slate-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-slate-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Imprimir PDF</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleSafeClose}
              className="flex items-center gap-1 border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 whitespace-nowrap transition-colors hover:bg-slate-100 hover:text-slate-950"
              aria-label="Cerrar vista previa"
            >
              <X className="h-3.5 w-3.5" />
              <span>Cerrar vista previa</span>
            </button>
          </div>
        </div>

        {/* Independent Format, DPI & Basemap Configuration Strip */}
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-slate-100 pt-2.5 text-xs">
          <div className="flex items-center gap-2">
            <label htmlFor="export-page-format" className="font-medium text-slate-500">
              Tamaño:
            </label>
            <select
              id="export-page-format"
              value={pageFormat}
              disabled={Boolean(busyTask)}
              onChange={(e) => {
                setPageFormat(e.target.value as PageFormatId);
                setDirtySettings(true);
              }}
              className="border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-emerald-800 focus:outline-none disabled:opacity-60"
            >
              <option value="letter">Carta (216 × 279 mm)</option>
              <option value="a4">A4 (210 × 297 mm)</option>
              <option value="a3">A3 (297 × 420 mm)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="export-orientation" className="font-medium text-slate-500">
              Orientación:
            </label>
            <select
              id="export-orientation"
              value={orientation}
              disabled={Boolean(busyTask)}
              onChange={(e) => {
                setOrientation(e.target.value as PageOrientation);
                setDirtySettings(true);
              }}
              className="border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-emerald-800 focus:outline-none disabled:opacity-60"
            >
              <option value="portrait">Vertical</option>
              <option value="landscape">Horizontal</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="export-dpi-select" className="font-medium text-slate-500">
              Resolución ráster:
            </label>
            <select
              id="export-dpi-select"
              value={dpi}
              disabled={Boolean(busyTask)}
              onChange={(e) => {
                setDpi(Number(e.target.value) as RasterDpi);
                setDirtySettings(true);
              }}
              className="border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-emerald-800 focus:outline-none disabled:opacity-60"
            >
              <option value={96}>96 DPI (ligero)</option>
              <option value={150}>150 DPI (estándar)</option>
              <option value={300}>300 DPI (impresión)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="export-basemap-mode" className="font-medium text-slate-500">
              Mapa base:
            </label>
            <select
              id="export-basemap-mode"
              value={basemapMode}
              disabled={Boolean(busyTask)}
              onChange={(e) => {
                setBasemapMode(e.target.value as ExportBasemapMode);
                setDirtySettings(true);
              }}
              className="border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-emerald-800 focus:outline-none disabled:opacity-60"
            >
              <option value="active">{BASEMAP_LABELS[basemap]} (CORS autorizado)</option>
              <option value="white">Fondo blanco (solo poligonal)</option>
            </select>
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 text-slate-700">
            <input
              type="checkbox"
              checked={includeDetailMap}
              disabled={Boolean(busyTask)}
              onChange={(e) => {
                setIncludeDetailMap(e.target.checked);
                setDirtySettings(true);
              }}
              className="accent-emerald-800"
            />
            <span>Mapa detallado</span>
          </label>

          <label className="flex cursor-pointer items-center gap-1.5 text-slate-700">
            <input
              type="checkbox"
              checked={includeMexicoLocator}
              disabled={Boolean(busyTask)}
              onChange={(e) => {
                setIncludeMexicoLocator(e.target.checked);
                setDirtySettings(true);
              }}
              className="accent-emerald-800"
            />
            <span>Ubicación en México</span>
          </label>
        </div>

        {/* Live Progress Indicator */}
        {busyTask && progress && (
          <div className="mt-2.5 flex items-center gap-3 border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-800" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{progress.stage}</span>
                <span className="font-mono text-[11px] tabular-nums">{progress.percent}%</span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden bg-emerald-200/70">
                <div
                  className="h-full bg-emerald-800 transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Error Recovery Bar (allows generating without failed map component) */}
        {errorMsg && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
              <span>{errorMsg}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setBasemapMode('white');
                  void runDocumentBuild('preview', { basemapMode: 'white' });
                }}
                className="border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-900 hover:bg-rose-100"
              >
                Reintentar con fondo blanco
              </button>
              <button
                type="button"
                onClick={() => {
                  setIncludeDetailMap(false);
                  void runDocumentBuild('preview', { includeDetailMap: false });
                }}
                className="border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-900 hover:bg-rose-100"
              >
                Generar sin mapa detallado
              </button>
            </div>
          </div>
        )}

        {/* Non-fatal map warning or confirmation message */}
        {(generatedDoc?.mapWarning || infoNotice) && !errorMsg && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
            <span>{infoNotice || generatedDoc?.mapWarning}</span>
            {pdfObjectUrl && generatedDoc && (
              <a
                href={pdfObjectUrl}
                download={generatedDoc.filename}
                className="inline-flex items-center gap-1 font-semibold text-emerald-900 hover:underline"
              >
                <Download className="h-3 w-3" />
                <span>Guardar archivo</span>
              </a>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Lightweight Document Preview Body */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div
          className="mx-auto border border-slate-300 bg-white shadow-2xl"
          style={{
            maxWidth:
              pageFormat === 'a3' || orientation === 'landscape' ? '980px' : '820px',
          }}
        >
          {/* Institutional Header */}
          <div className="bg-slate-900 px-6 py-4 text-white">
            <div className="text-[10px] tracking-wide text-slate-300 uppercase">
              ATLAS DE ÁREAS NATURALES PROTEGIDAS FEDERALES 2026 · FICHA TÉCNICA Y MAPA DE UBICACIÓN
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-4">
              <h3 className="text-lg font-bold leading-snug">{anp.nombre}</h3>
              <span className="shrink-0 font-mono text-xs font-semibold">{anp.idAnp}</span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-4 text-xs text-slate-300">
              <span>
                {cat.label} ({cat.code}) · {cat.lgeepaRef} · {anp.estados}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-slate-400">
                WGS 84 · {pageFormat === 'letter' ? 'CARTA' : pageFormat.toUpperCase()} ·{' '}
                {orientation === 'landscape' ? 'HORIZONTAL' : 'VERTICAL'}
              </span>
            </div>
          </div>
          <div className="h-1" style={{ backgroundColor: cat.color }} />

          <div className="space-y-5 p-6">
            {/* Cartographic Grid */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
              <div className="md:col-span-7">
                {generatedDoc?.mapDataUrl ? (
                  <img
                    src={generatedDoc.mapDataUrl}
                    alt={`Mapa detallado de ${anp.nombre}`}
                    className="w-full border border-slate-300 object-contain"
                  />
                ) : (
                  <div className="flex aspect-[640/450] w-full flex-col items-center justify-center border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
                    {busyTask ? (
                      <>
                        <Loader2 className="mb-2 h-5 w-5 animate-spin text-emerald-800" />
                        <span>Generando mapa detallado...</span>
                      </>
                    ) : (
                      <span>
                        {includeDetailMap
                          ? 'Haga clic en «Vista previa» para generar el mapa detallado.'
                          : 'Mapa detallado omitido en esta exportación.'}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-3 md:col-span-5">
                <div className="border border-slate-200 bg-slate-50 p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[10px]">
                    <span className="font-bold text-slate-900">UBICACIÓN EN MÉXICO</span>
                    <span className="text-slate-500">INEGI · CONABIO</span>
                  </div>
                  {generatedDoc?.locatorDataUrl ? (
                    <img
                      src={generatedDoc.locatorDataUrl}
                      alt="Mapa de ubicación en México"
                      className="w-full border border-slate-200"
                    />
                  ) : (
                    <div className="flex aspect-[940/601] items-center justify-center border border-dashed border-slate-200 bg-white text-[11px] text-slate-400">
                      {busyTask ? 'Generando mapa nacional...' : 'No incluido'}
                    </div>
                  )}
                </div>

                <div className="border border-slate-200 bg-white p-2.5 text-[11px]">
                  <div className="font-bold text-slate-900">SIMBOLOGÍA Y PARÁMETROS</div>
                  <div className="mt-1.5 flex items-center gap-2 text-slate-700">
                    <span
                      className="h-3 w-4 border border-slate-900"
                      style={{ backgroundColor: cat.color }}
                    />
                    <span>Poligonal ANP ({cat.code})</span>
                  </div>
                  <dl className="mt-2 space-y-1 text-[10px]">
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Mapa base:</dt>
                      <dd className="font-mono text-slate-900">
                        {basemapMode === 'white' ? 'Fondo blanco' : BASEMAP_LABELS[basemap]}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Escala aprox.:</dt>
                      <dd className="font-mono text-slate-900 tabular-nums">
                        {generatedDoc?.scaleDenom
                          ? `1 : ${generatedDoc.scaleDenom.toLocaleString('es-MX')}`
                          : '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">SRC / Datum:</dt>
                      <dd className="font-mono text-slate-900">WGS 84 · EPSG:4326</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Capa fuente:</dt>
                      <dd className="font-mono text-slate-900">{CONABIO_METADATA.layerId}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>

            {/* Surface Area Block */}
            <div className="border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-[11px] font-bold text-slate-600">SUPERFICIE OFICIAL DECRETADA</div>
              <div className="mt-2 grid grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="font-mono text-base font-bold text-slate-950 tabular-nums">
                    {formatHectares(anp.superficie, 2)} ha
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Total ({formatHectares(totalKm2, 2)} km²)
                  </div>
                </div>
                <div>
                  <div className="font-mono text-sm font-bold text-emerald-800 tabular-nums">
                    {formatHectares(anp.sTerres, 2)} ha
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Terrestre ({pctTerres.toFixed(1)}%)
                  </div>
                </div>
                <div>
                  <div className="font-mono text-sm font-bold text-sky-800 tabular-nums">
                    {formatHectares(anp.sMarina, 2)} ha
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Marina ({pctMarina.toFixed(1)}%)
                  </div>
                </div>
              </div>
              <div className="mt-2.5 flex h-2 w-full overflow-hidden bg-slate-200">
                {pctTerres > 0 && (
                  <div style={{ width: `${pctTerres}%`, backgroundColor: '#15803D' }} />
                )}
                {pctMarina > 0 && (
                  <div style={{ width: `${pctMarina}%`, backgroundColor: '#0369A1' }} />
                )}
              </div>
            </div>

            {/* Legal & Geospatial Tables */}
            <div className="grid grid-cols-1 gap-6 text-xs md:grid-cols-2">
              <div>
                <div className="border-b border-slate-900 pb-1 font-bold text-slate-900">
                  REGISTRO OFICIAL Y MARCO JURÍDICO
                </div>
                <dl className="divide-y divide-slate-100">
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Núm. registro ANP</dt>
                    <dd className="font-mono font-semibold text-slate-900">#{anp.numAnp}</dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Clave CONANP</dt>
                    <dd className="font-mono font-semibold text-slate-900">{anp.idAnp}</dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Identificador DOF</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {anp.idDof || 'No asignado'}
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Primer decreto (DOF)</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {formatDateEs(anp.primDec)}
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Última publicación DOF</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {formatDateEs(anp.ultDof)}
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Programa de Manejo</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {anp.pm ? formatDateEs(anp.pm) : 'Sin publicación registrada'}
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Certificación SINAP</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {anp.certSinap || 'No inscrita'}
                    </dd>
                  </div>
                </dl>
              </div>

              <div>
                <div className="border-b border-slate-900 pb-1 font-bold text-slate-900">
                  REFERENCIA GEOESPACIAL (WGS 84)
                </div>
                <dl className="divide-y divide-slate-100">
                  <div className="flex justify-between gap-4 py-1.5">
                    <dt className="shrink-0 text-slate-500">Entidades</dt>
                    <dd className="text-right font-semibold text-slate-900">{anp.estados}</dd>
                  </div>
                  <div className="flex justify-between gap-4 py-1.5">
                    <dt className="shrink-0 text-slate-500">Dirección Regional</dt>
                    <dd className="text-right font-semibold text-slate-900">{anp.region}</dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Centroide (Lat, Lon)</dt>
                    <dd className="font-mono text-slate-900 tabular-nums">
                      {anp.centroid.lat.toFixed(5)}°, {anp.centroid.lng.toFixed(5)}°
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Centroide (GMS)</dt>
                    <dd className="font-mono text-slate-900 tabular-nums">
                      {formatDms(anp.centroid.lat, true)}, {formatDms(anp.centroid.lng, false)}
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Envolvente N / S</dt>
                    <dd className="font-mono text-slate-900 tabular-nums">
                      {anp.bbox[3].toFixed(4)}° / {anp.bbox[1].toFixed(4)}°
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Envolvente O / E</dt>
                    <dd className="font-mono text-slate-900 tabular-nums">
                      {anp.bbox[0].toFixed(4)}° / {anp.bbox[2].toFixed(4)}°
                    </dd>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <dt className="text-slate-500">Subpolígonos</dt>
                    <dd className="font-mono font-semibold text-slate-900">{anp.polygonCount}</dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Legal Definition */}
            <div className="border-t border-slate-200 pt-3">
              <div className="text-[11px] font-bold text-slate-900">
                DEFINICIÓN LEGAL · {cat.label.toUpperCase()} ({cat.lgeepaRef})
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                {cat.legalDescription}
              </p>
            </div>

            {/* Official Sources & Credits */}
            <div className="border-t border-slate-200 pt-3 text-[10px] text-slate-500">
              <p>{CONABIO_METADATA.citation}</p>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-4">
                <span>
                  {generatedDoc?.basemapAttribution ?? 'Fuente: CONABIO / CONANP'} · Licencia:{' '}
                  {CONABIO_METADATA.license}
                </span>
                <span className="font-semibold text-slate-700">
                  R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
