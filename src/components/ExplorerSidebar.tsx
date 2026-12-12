import React from 'react';
import { MapPin, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import {
  AnpCategoryCode,
  AnpRecord,
  CATEGORY_META,
  CATEGORY_ORDER,
  formatCompactHa,
} from '../types/anp';

export type SortOption = 'nombre' | 'superficie_desc' | 'decreto_desc' | 'decreto_asc';

export interface FilterState {
  query: string;
  category: AnpCategoryCode | 'ALL';
  state: string;
  region: string;
  onlyWithPm: boolean;
  onlySinap: boolean;
  marineOnly: boolean;
  sortBy: SortOption;
}

interface ExplorerSidebarProps {
  allAnps: AnpRecord[];
  filteredAnps: AnpRecord[];
  filters: FilterState;
  onChangeFilters: (next: FilterState) => void;
  selectedAnp: AnpRecord | null;
  onSelectAnp: (anp: AnpRecord) => void;
  availableStates: string[];
  stateCounts: Record<string, number>;
  availableRegions: string[];
  categoryCounts: Record<AnpCategoryCode, number>;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenStatistics: () => void;
}

export const DEFAULT_FILTERS: FilterState = {
  query: '',
  category: 'ALL',
  state: 'ALL',
  region: 'ALL',
  onlyWithPm: false,
  onlySinap: false,
  marineOnly: false,
  sortBy: 'nombre',
};

export const ExplorerSidebar: React.FC<ExplorerSidebarProps> = ({
  allAnps,
  filteredAnps,
  filters,
  onChangeFilters,
  selectedAnp,
  onSelectAnp,
  availableStates,
  stateCounts,
  availableRegions,
  categoryCounts,
  mobileOpen,
  onCloseMobile,
  onOpenStatistics,
}) => {
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  const hasActiveFilters =
    filters.query.trim() !== '' ||
    filters.category !== 'ALL' ||
    filters.state !== 'ALL' ||
    filters.region !== 'ALL' ||
    filters.onlyWithPm ||
    filters.onlySinap ||
    filters.marineOnly;

  const liveStats = React.useMemo(() => {
    let totalHa = 0;
    let terresHa = 0;
    let marinaHa = 0;
    let withPm = 0;
    let withSinap = 0;
    for (const item of filteredAnps) {
      totalHa += item.superficie;
      terresHa += item.sTerres;
      marinaHa += item.sMarina;
      if (item.pm) withPm += 1;
      if (item.certSinap) withSinap += 1;
    }
    const pctTerres = totalHa > 0 ? (terresHa / totalHa) * 100 : 0;
    const pctMarina = totalHa > 0 ? (marinaHa / totalHa) * 100 : 0;
    return { totalHa, terresHa, marinaHa, pctTerres, pctMarina, withPm, withSinap };
  }, [filteredAnps]);

  return (
    <aside
      className={`no-print fixed inset-y-0 left-0 z-30 flex w-[340px] max-w-[90vw] flex-col border-r border-slate-200 bg-white transition-transform duration-200 lg:static lg:z-10 lg:w-[368px] lg:translate-x-0 ${
        mobileOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full'
      }`}
    >
      {/* Panel Header + Search */}
      <div className="border-b border-slate-200 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900">ANP Federales · Sep. 2026</h2>
            <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
              {filteredAnps.length} de {allAnps.length} áreas ·{' '}
              <span className="font-mono text-slate-700">{formatCompactHa(liveStats.totalHa)}</span>
            </p>
          </div>
          <div className="flex items-center gap-1">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => onChangeFilters(DEFAULT_FILTERS)}
                className="flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                title="Limpiar todos los filtros"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Limpiar</span>
              </button>
            )}
            <button
              type="button"
              onClick={onCloseMobile}
              className="p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
              aria-label="Cerrar panel de búsqueda"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Search Input */}
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={filters.query}
            onChange={(e) => onChangeFilters({ ...filters, query: e.target.value })}
            placeholder="Buscar por nombre, clave ANP, estado..."
            className="w-full border border-slate-200 bg-slate-50 py-2 pr-8 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-800 focus:bg-white focus:outline-none"
          />
          {filters.query && (
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, query: '' })}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
              aria-label="Borrar búsqueda"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Direct Entidad Federativa / Estado Dropdown */}
        <div className="mt-2.5">
          <label
            htmlFor="sidebar-state-select"
            className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-500"
          >
            <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3 text-emerald-800" />
              <span>Entidad federativa / Estado</span>
            </span>
            {filters.state !== 'ALL' && (
              <button
                type="button"
                onClick={() => onChangeFilters({ ...filters, state: 'ALL' })}
                className="text-[11px] font-medium text-emerald-800 hover:underline"
              >
                Ver todo México
              </button>
            )}
          </label>
          <select
            id="sidebar-state-select"
            aria-label="Seleccionar entidad federativa o estado"
            value={filters.state}
            onChange={(e) => onChangeFilters({ ...filters, state: e.target.value })}
            className={`w-full border px-2.5 py-1.5 text-xs focus:border-emerald-800 focus:outline-none ${
              filters.state !== 'ALL'
                ? 'border-emerald-800 bg-emerald-50/50 font-semibold text-emerald-950'
                : 'border-slate-200 bg-white text-slate-800'
            }`}
          >
            <option value="ALL">Todas las entidades federativas ({availableStates.length})</option>
            {availableStates.map((st) => (
              <option key={st} value={st}>
                {st} ({stateCounts[st] ?? 0})
              </option>
            ))}
          </select>
        </div>

        {/* Category Filter Buttons */}
        <div className="mt-3 flex flex-wrap gap-1" role="group" aria-label="Filtrar por categoría de manejo">
          <button
            type="button"
            onClick={() => onChangeFilters({ ...filters, category: 'ALL' })}
            className={`px-2 py-1 text-xs font-medium whitespace-nowrap shrink-0 border transition-colors ${
              filters.category === 'ALL'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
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
                onClick={() =>
                  onChangeFilters({ ...filters, category: active ? 'ALL' : code })
                }
                title={meta.plural}
                className={`flex items-center gap-1.5 px-2 py-1 text-xs font-medium whitespace-nowrap shrink-0 border transition-colors tabular-nums ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0"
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

        {/* Live Recalculated Summary Strip for Active Category and/or State */}
        {(filters.category !== 'ALL' || filters.state !== 'ALL') && (
          <div className="mt-3 border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-semibold truncate"
                style={{
                  color:
                    filters.category !== 'ALL'
                      ? CATEGORY_META[filters.category].stroke
                      : '#065F46',
                }}
              >
                {[
                  filters.state !== 'ALL' ? filters.state : null,
                  filters.category !== 'ALL'
                    ? CATEGORY_META[filters.category].plural
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <button
                type="button"
                onClick={onOpenStatistics}
                className="shrink-0 font-medium text-emerald-900 hover:underline whitespace-nowrap"
              >
                Ver estadísticas
              </button>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-slate-600 tabular-nums">
              <span>Terrestre {liveStats.pctTerres.toFixed(1)}%</span>
              <span aria-hidden="true">·</span>
              <span>Marina {liveStats.pctMarina.toFixed(1)}%</span>
              <span aria-hidden="true">·</span>
              <span>PM {liveStats.withPm}/{filteredAnps.length}</span>
              <span aria-hidden="true">·</span>
              <span>SINAP {liveStats.withSinap}</span>
            </div>
          </div>
        )}

        {/* Toggle Advanced Filters + Sort Row */}
        <div className="mt-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-950"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
            <span>{showAdvanced ? 'Ocultar filtros' : 'Más filtros'}</span>
            {(filters.region !== 'ALL' ||
              filters.onlyWithPm ||
              filters.onlySinap ||
              filters.marineOnly) && (
              <span className="font-mono text-[11px] text-emerald-800">(activos)</span>
            )}
          </button>

          <select
            aria-label="Ordenar resultados"
            value={filters.sortBy}
            onChange={(e) =>
              onChangeFilters({ ...filters, sortBy: e.target.value as SortOption })
            }
            className="border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-emerald-800 focus:outline-none"
          >
            <option value="nombre">Orden: A–Z</option>
            <option value="superficie_desc">Mayor superficie</option>
            <option value="decreto_desc">Decreto más reciente</option>
            <option value="decreto_asc">Decreto más antiguo</option>
          </select>
        </div>

        {/* Collapsible Region & Management Filters */}
        {showAdvanced && (
          <div className="mt-3 space-y-2.5 border-t border-slate-100 pt-3">

            <div>
              <label className="block text-[11px] font-medium text-slate-500">
                Dirección Regional CONANP
              </label>
              <select
                value={filters.region}
                onChange={(e) => onChangeFilters({ ...filters, region: e.target.value })}
                className="mt-1 w-full border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-800 focus:outline-none"
              >
                <option value="ALL">Todas las regiones (9)</option>
                {availableRegions.map((reg) => (
                  <option key={reg} value={reg}>
                    {reg}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-1.5 pt-1 text-xs text-slate-700">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={filters.onlyWithPm}
                  onChange={(e) =>
                    onChangeFilters({ ...filters, onlyWithPm: e.target.checked })
                  }
                  className="accent-emerald-800"
                />
                <span>Con Programa de Manejo</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={filters.onlySinap}
                  onChange={(e) =>
                    onChangeFilters({ ...filters, onlySinap: e.target.checked })
                  }
                  className="accent-emerald-800"
                />
                <span>Certificación SINAP</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={filters.marineOnly}
                  onChange={(e) =>
                    onChangeFilters({ ...filters, marineOnly: e.target.checked })
                  }
                  className="accent-emerald-800"
                />
                <span>Con porción marina</span>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Results List */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {filteredAnps.length === 0 ? (
          <div className="p-6 text-center">
            <p className="text-sm font-medium text-slate-800">Sin coincidencias</p>
            <p className="mt-1 text-xs text-slate-500">
              Ajuste los filtros de búsqueda, categoría o entidad federativa.
            </p>
            <button
              type="button"
              onClick={() => onChangeFilters(DEFAULT_FILTERS)}
              className="mt-3 border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              Restablecer filtros
            </button>
          </div>
        ) : (
          filteredAnps.map((anp) => {
            const isSelected = selectedAnp?.idAnp === anp.idAnp;
            const cat = CATEGORY_META[anp.catManejo];
            const decreeYear = anp.primDec ? anp.primDec.slice(0, 4) : '—';
            return (
              <button
                key={anp.idAnp}
                type="button"
                onClick={() => {
                  onSelectAnp(anp);
                  onCloseMobile();
                }}
                className={`block w-full px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-emerald-800 ${
                  isSelected ? 'bg-emerald-50/75' : 'bg-white hover:bg-slate-50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span
                    className={`text-sm leading-snug font-semibold ${
                      isSelected ? 'text-emerald-950' : 'text-slate-900'
                    }`}
                  >
                    {anp.nombre}
                  </span>
                  <span
                    className="mt-0.5 shrink-0 font-mono text-[11px] font-semibold"
                    style={{ color: cat.stroke }}
                  >
                    {anp.catManejo}
                  </span>
                </div>

                {/* Clean unboxed metadata with typographic separators */}
                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500">
                  <span className="truncate max-w-[180px]">{anp.estados}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-700">
                    {formatCompactHa(anp.superficie)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{decreeYear}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
