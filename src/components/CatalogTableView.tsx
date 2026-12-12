import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, MapPin, RotateCcw, Search, X } from 'lucide-react';
import {
  AnpCategoryCode,
  AnpRecord,
  CATEGORY_META,
  CATEGORY_ORDER,
  formatCompactHa,
  formatDateEs,
  formatHectares,
} from '../types/anp';
import { DEFAULT_FILTERS, FilterState } from './ExplorerSidebar';

type TableSortKey =
  | 'nombre'
  | 'catManejo'
  | 'estados'
  | 'superficie'
  | 'sTerres'
  | 'sMarina'
  | 'primDec'
  | 'pm';

interface CatalogTableViewProps {
  allAnps: AnpRecord[];
  filteredAnps: AnpRecord[];
  filters: FilterState;
  onChangeFilters: (next: FilterState) => void;
  availableStates: string[];
  stateCounts: Record<string, number>;
  availableRegions: string[];
  categoryCounts: Record<AnpCategoryCode, number>;
  onInspectOnMap: (anp: AnpRecord) => void;
}

export const CatalogTableView: React.FC<CatalogTableViewProps> = ({
  allAnps,
  filteredAnps,
  filters,
  onChangeFilters,
  availableStates,
  stateCounts,
  availableRegions,
  categoryCounts,
  onInspectOnMap,
}) => {
  const [sortKey, setSortKey] = useState<TableSortKey>('superficie');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const toggleSort = (key: TableSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'nombre' || key === 'catManejo' || key === 'estados' ? 'asc' : 'desc');
    }
  };

  const sortedRows = useMemo(() => {
    const arr = [...filteredAnps];
    const dir = sortDir === 'asc' ? 1 : -1;
    arr.sort((a, b) => {
      switch (sortKey) {
        case 'nombre':
          return a.nombre.localeCompare(b.nombre, 'es') * dir;
        case 'catManejo':
          return a.catManejo.localeCompare(b.catManejo, 'es') * dir;
        case 'estados':
          return a.estados.localeCompare(b.estados, 'es') * dir;
        case 'superficie':
          return (a.superficie - b.superficie) * dir;
        case 'sTerres':
          return (a.sTerres - b.sTerres) * dir;
        case 'sMarina':
          return (a.sMarina - b.sMarina) * dir;
        case 'primDec':
          return ((a.primDec || '').localeCompare(b.primDec || '')) * dir;
        case 'pm':
          return ((a.pm || '').localeCompare(b.pm || '')) * dir;
      }
    });
    return arr;
  }, [filteredAnps, sortKey, sortDir]);

  const totals = useMemo(
    () =>
      sortedRows.reduce(
        (acc, item) => ({
          superficie: acc.superficie + item.superficie,
          terres: acc.terres + item.sTerres,
          marina: acc.marina + item.sMarina,
        }),
        { superficie: 0, terres: 0, marina: 0 }
      ),
    [sortedRows]
  );

  const renderSortIcon = (key: TableSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="ml-1 inline h-3 w-3" />
    ) : (
      <ArrowDown className="ml-1 inline h-3 w-3" />
    );
  };

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Header & Summary */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-5 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950">
            Catálogo Oficial de ANP Federales
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Capa <span className="font-mono text-xs text-slate-700">cnb:anpsep2026gw</span> · Vigencia septiembre 2026 ·{' '}
            <span className="font-mono tabular-nums text-slate-800">{sortedRows.length}</span> de{' '}
            <span className="font-mono tabular-nums">{allAnps.length}</span> registros ·{' '}
            <span className="font-mono tabular-nums text-slate-800">{formatCompactHa(totals.superficie)}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => onChangeFilters(DEFAULT_FILTERS)}
          className="inline-flex w-fit items-center gap-1.5 border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Restablecer filtros</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-12">
        <div className="relative md:col-span-5">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={filters.query}
            onChange={(e) => onChangeFilters({ ...filters, query: e.target.value })}
            placeholder="Filtrar por nombre, clave ANP, DOF, estado o SINAP..."
            className="w-full border border-slate-200 bg-white py-2 pr-8 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-800 focus:outline-none"
          />
          {filters.query && (
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, query: '' })}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              aria-label="Limpiar búsqueda"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <select
          aria-label="Filtrar por entidad federativa"
          value={filters.state}
          onChange={(e) => onChangeFilters({ ...filters, state: e.target.value })}
          className="border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-emerald-800 focus:outline-none md:col-span-3"
        >
          <option value="ALL">Todas las entidades federativas ({availableStates.length})</option>
          {availableStates.map((st) => (
            <option key={st} value={st}>
              {st} ({stateCounts[st] ?? 0})
            </option>
          ))}
        </select>

        <select
          aria-label="Filtrar por Dirección Regional CONANP"
          value={filters.region}
          onChange={(e) => onChangeFilters({ ...filters, region: e.target.value })}
          className="border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-emerald-800 focus:outline-none md:col-span-4"
        >
          <option value="ALL">Todas las Direcciones Regionales CONANP</option>
          {availableRegions.map((reg) => (
            <option key={reg} value={reg}>
              {reg}
            </option>
          ))}
        </select>
      </div>

      {/* Category Filter Buttons */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => onChangeFilters({ ...filters, category: 'ALL' })}
            className={`border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              filters.category === 'ALL'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Todas ({allAnps.length})
          </button>
          {CATEGORY_ORDER.map((code) => {
            const active = filters.category === code;
            const meta = CATEGORY_META[code];
            return (
              <button
                key={code}
                type="button"
                onClick={() => onChangeFilters({ ...filters, category: active ? 'ALL' : code })}
                className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span
                  className="h-2 w-2"
                  style={{ backgroundColor: active ? '#ffffff' : meta.color }}
                />
                <span>{code}</span>
                <span className={active ? 'text-slate-300' : 'text-slate-400'}>
                  {categoryCounts[code]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={filters.onlyWithPm}
              onChange={(e) => onChangeFilters({ ...filters, onlyWithPm: e.target.checked })}
              className="accent-emerald-800"
            />
            <span>Con Programa de Manejo</span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={filters.onlySinap}
              onChange={(e) => onChangeFilters({ ...filters, onlySinap: e.target.checked })}
              className="accent-emerald-800"
            />
            <span>Certificación SINAP</span>
          </label>
        </div>
      </div>

      {/* Scientific Data Table */}
      <div className="mt-5 overflow-x-auto border border-slate-200 bg-white">
        <table className="w-full min-w-[980px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <th className="px-3.5 py-2.5 font-semibold">Clave</th>
              <th className="px-3.5 py-2.5 font-semibold">
                <button type="button" onClick={() => toggleSort('nombre')} className="hover:text-slate-950">
                  Nombre oficial{renderSortIcon('nombre')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 font-semibold">
                <button type="button" onClick={() => toggleSort('catManejo')} className="hover:text-slate-950">
                  Categoría{renderSortIcon('catManejo')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 font-semibold">
                <button type="button" onClick={() => toggleSort('estados')} className="hover:text-slate-950">
                  Entidades{renderSortIcon('estados')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-semibold">
                <button type="button" onClick={() => toggleSort('superficie')} className="hover:text-slate-950">
                  Superficie (ha){renderSortIcon('superficie')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-semibold">
                <button type="button" onClick={() => toggleSort('sTerres')} className="hover:text-slate-950">
                  Terrestre (ha){renderSortIcon('sTerres')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-semibold">
                <button type="button" onClick={() => toggleSort('sMarina')} className="hover:text-slate-950">
                  Marina (ha){renderSortIcon('sMarina')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 font-semibold">
                <button type="button" onClick={() => toggleSort('primDec')} className="hover:text-slate-950">
                  1er Decreto{renderSortIcon('primDec')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 font-semibold">
                <button type="button" onClick={() => toggleSort('pm')} className="hover:text-slate-950">
                  Prog. Manejo{renderSortIcon('pm')}
                </button>
              </th>
              <th className="px-3.5 py-2.5 text-right font-semibold">Acción</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sortedRows.map((anp) => {
              const cat = CATEGORY_META[anp.catManejo];
              return (
                <tr key={anp.idAnp} className="transition-colors hover:bg-slate-50">
                  <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                    {anp.idAnp}
                  </td>
                  <td className="px-3.5 py-2.5 font-medium text-slate-900">
                    <div>{anp.nombre}</div>
                    {anp.certSinap && (
                      <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                        {anp.certSinap}
                      </div>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span className="font-mono font-semibold" style={{ color: cat.stroke }}>
                      {anp.catManejo}
                    </span>
                  </td>
                  <td className="max-w-[200px] truncate px-3.5 py-2.5 text-slate-600" title={anp.estados}>
                    {anp.estados}
                  </td>
                  <td className="px-3.5 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums whitespace-nowrap">
                    {formatHectares(anp.superficie, 2)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                    {formatHectares(anp.sTerres, 2)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                    {formatHectares(anp.sMarina, 2)}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                    {formatDateEs(anp.primDec)}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                    {anp.pm ? formatDateEs(anp.pm) : '—'}
                  </td>
                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onInspectOnMap(anp)}
                      className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:text-emerald-950 hover:underline"
                    >
                      <MapPin className="h-3.5 w-3.5" />
                      <span>Ver ficha</span>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
              <td colSpan={4} className="px-3.5 py-2.5">
                Total ({sortedRows.length} áreas seleccionadas)
              </td>
              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                {formatHectares(totals.superficie, 2)}
              </td>
              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                {formatHectares(totals.terres, 2)}
              </td>
              <td className="px-3.5 py-2.5 text-right font-mono tabular-nums">
                {formatHectares(totals.marina, 2)}
              </td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
};
