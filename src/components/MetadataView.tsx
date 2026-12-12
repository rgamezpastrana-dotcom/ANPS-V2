import React, { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { CONABIO_METADATA } from '../types/anp';

export const MetadataView: React.FC = () => {
  const [copied, setCopied] = useState(false);

  const handleCopyCitation = async () => {
    try {
      await navigator.clipboard.writeText(CONABIO_METADATA.citation);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-6 lg:px-8 space-y-8">
      {/* Header */}
      <div className="border-b border-slate-200 pb-5">
        <div className="text-xs font-medium text-emerald-900">
          Catálogo de Metadatos Geográficos · Geoportal CONABIO
        </div>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
          {CONABIO_METADATA.title}
        </h1>
        <p className="mt-1.5 text-xs text-slate-500">
          Capa <span className="font-mono text-slate-700">{CONABIO_METADATA.layerId}</span> · Autoría{' '}
          {CONABIO_METADATA.author} ({CONABIO_METADATA.authorDate}) · Publicación{' '}
          <span className="font-mono">{CONABIO_METADATA.publishedDate}</span>
        </p>
      </div>

      {/* Citation Card */}
      <section className="border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-bold text-slate-900">Cita bibliográfica oficial</h2>
          <button
            type="button"
            onClick={() => void handleCopyCitation()}
            className="inline-flex items-center gap-1.5 border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 hover:text-slate-950"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-700" />
                <span>Cita copiada</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copiar cita</span>
              </>
            )}
          </button>
        </div>
        <p className="mt-3 bg-slate-50 p-3.5 font-mono text-xs leading-relaxed text-slate-700">
          {CONABIO_METADATA.citation}
        </p>
      </section>

      {/* Summary & Technical Properties */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="border border-slate-200 bg-white p-5 lg:col-span-7 space-y-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Resumen del conjunto de datos</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{CONABIO_METADATA.abstract}</p>
          </div>
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-bold text-slate-900">Propósito institucional</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{CONABIO_METADATA.purpose}</p>
          </div>
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-bold text-slate-900">Condiciones de acceso y uso</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Datos públicos sin restricciones de acceso bajo licencia{' '}
              <a
                href={CONABIO_METADATA.licenseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-emerald-800 hover:underline"
              >
                {CONABIO_METADATA.license}
              </a>
              . No se permite utilizar estos datos con fines lucrativos y debe citarse siempre a la
              CONANP y a la CONABIO como fuentes oficiales.
            </p>
          </div>
        </section>

        <section className="border border-slate-200 bg-white p-5 lg:col-span-5">
          <h2 className="text-sm font-bold text-slate-900">Especificaciones cartográficas y OGC</h2>
          <dl className="mt-3 divide-y divide-slate-100 text-xs">
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-500">Vigencia oficial</dt>
              <dd className="font-medium text-slate-900">{CONABIO_METADATA.validity}</dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-500">Total de polígonos ANP</dt>
              <dd className="font-mono font-medium text-slate-900">{CONABIO_METADATA.totalAreas}</dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-500">Sistema de referencia</dt>
              <dd className="font-mono text-slate-900">{CONABIO_METADATA.crs}</dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-500">Dominio Oeste / Este</dt>
              <dd className="font-mono text-slate-700 tabular-nums">
                {CONABIO_METADATA.spatialDomain.west.toFixed(4)}° / {CONABIO_METADATA.spatialDomain.east.toFixed(4)}°
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-500">Dominio Norte / Sur</dt>
              <dd className="font-mono text-slate-700 tabular-nums">
                {CONABIO_METADATA.spatialDomain.north.toFixed(4)}° / {CONABIO_METADATA.spatialDomain.south.toFixed(4)}°
              </dd>
            </div>
            <div className="py-2">
              <dt className="text-slate-500">Servicio WMS (OGC)</dt>
              <dd className="mt-1 break-all font-mono text-[11px] text-slate-700">
                {CONABIO_METADATA.wmsEndpoint}
              </dd>
            </div>
            <div className="py-2">
              <dt className="text-slate-500">Servicio WFS (OGC)</dt>
              <dd className="mt-1 break-all font-mono text-[11px] text-slate-700">
                {CONABIO_METADATA.wfsEndpoint}
              </dd>
            </div>
          </dl>

          <div className="mt-4 flex flex-col gap-2 border-t border-slate-100 pt-4 text-xs">
            <a
              href={CONABIO_METADATA.metadataHtmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-between border border-slate-200 px-3 py-2 font-medium text-slate-800 transition-colors hover:border-emerald-800 hover:text-emerald-900"
            >
              <span>Ficha de metadato HTML en CONABIO</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <a
              href={CONABIO_METADATA.geoportalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-between border border-slate-200 px-3 py-2 font-medium text-slate-800 transition-colors hover:border-emerald-800 hover:text-emerald-900"
            >
              <span>Abrir Geoportal de la CONABIO</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <a
              href={CONABIO_METADATA.conanpSigUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-between border border-slate-200 px-3 py-2 font-medium text-slate-800 transition-colors hover:border-emerald-800 hover:text-emerald-900"
            >
              <span>Portal SIG de la CONANP</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </section>
      </div>

      {/* Attribute Dictionary */}
      <section className="border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-bold text-slate-900">Diccionario de atributos (esquema vectorial)</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="px-3 py-2 font-semibold">Campo</th>
                <th className="px-3 py-2 font-semibold">Tipo</th>
                <th className="px-3 py-2 font-semibold">Descripción oficial</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {CONABIO_METADATA.attributes.map((attr) => (
                <tr key={attr.field}>
                  <td className="px-3 py-2 font-mono font-medium text-slate-900">{attr.field}</td>
                  <td className="px-3 py-2 font-mono text-slate-500">{attr.type}</td>
                  <td className="px-3 py-2 text-slate-700">{attr.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
