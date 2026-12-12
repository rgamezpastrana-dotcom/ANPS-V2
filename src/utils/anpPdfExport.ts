// Thin compatibility wrapper delegating to the non-blocking client-side document generator
import { AnpRecord, BasemapType } from '../types/anp';
import {
  ExportProgress,
  GeneratedDocumentResult,
  PageFormatId,
  RasterDpi,
  generateAnpTechnicalDocument,
  triggerBlobDownload,
} from './anpDocumentGenerator';

export type { GeneratedDocumentResult, PageFormatId, RasterDpi, ExportProgress };

export async function downloadAnpTechnicalPdf300Dpi(params: {
  anp: AnpRecord;
  basemap: BasemapType;
  loadedGeoJson: unknown | null;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}): Promise<GeneratedDocumentResult> {
  const result = await generateAnpTechnicalDocument({
    anp: params.anp,
    basemap: params.basemap,
    loadedGeoJson: params.loadedGeoJson,
    pageFormat: 'letter',
    dpi: 300,
    basemapMode: 'active',
    includeDetailMap: true,
    includeMexicoLocator: true,
    signal: params.signal,
    onProgress: params.onProgress,
  });
  triggerBlobDownload(result.pdfBlob, result.filename);
  return result;
}
