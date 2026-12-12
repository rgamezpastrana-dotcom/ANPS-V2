import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, PanelLeft } from 'lucide-react';
import catalogRaw from './data/anpCatalog.json';
import {
  AnpCategoryCode,
  AnpRecord,
  BasemapType,
  exportAnpsToCsv,
} from './types/anp';
import { AnpMapStage } from './components/AnpMapStage';
import {
  DEFAULT_FILTERS,
  ExplorerSidebar,
  FilterState,
} from './components/ExplorerSidebar';
import { TechnicalSheetDrawer } from './components/TechnicalSheetDrawer';
import { CatalogTableView } from './components/CatalogTableView';
import { StatisticsView } from './components/StatisticsView';
import { MetadataView } from './components/MetadataView';

type AppTab = 'mapa' | 'catalogo' | 'estadisticas' | 'metadatos';

const ALL_ANPS = catalogRaw as AnpRecord[];

function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('mapa');
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [basemap, setBasemap] = useState<BasemapType>('terrain');
  const [selectedAnp, setSelectedAnp] = useState<AnpRecord | null>(null);
  const [focusRequestTick, setFocusRequestTick] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  // Track loaded full-res GeoJSON for active Ficha Técnica download
  const [loadedGeometry, setLoadedGeometry] = useState<{
    idAnp: string;
    geojson: unknown;
    source: string;
  } | null>(null);

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  const { availableStates, stateCounts } = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const anp of ALL_ANPS) {
      for (const st of anp.estadosList) {
        counts[st] = (counts[st] || 0) + 1;
      }
    }
    const list = Object.keys(counts).sort((a, b) => a.localeCompare(b, 'es'));
    return { availableStates: list, stateCounts: counts };
  }, []);

  const availableRegions = useMemo(() => {
    const set = new Set<string>();
    for (const anp of ALL_ANPS) {
      for (const r of anp.regionesList) set.add(r);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'es'));
  }, []);

  const categoryCounts = useMemo(() => {
    const counts: Record<AnpCategoryCode, number> = {
      RB: 0,
      PN: 0,
      APFF: 0,
      APRN: 0,
      SANT: 0,
      MN: 0,
    };
    for (const anp of ALL_ANPS) {
      if (anp.catManejo in counts) counts[anp.catManejo] += 1;
    }
    return counts;
  }, []);

  const filteredAnps = useMemo(() => {
    const q = normalizeSearch(filters.query.trim());

    const result = ALL_ANPS.filter((anp) => {
      if (filters.category !== 'ALL' && anp.catManejo !== filters.category) return false;
      if (filters.state !== 'ALL' && !anp.estadosList.includes(filters.state)) return false;
      if (filters.region !== 'ALL' && !anp.regionesList.includes(filters.region)) return false;
      if (filters.onlyWithPm && !anp.pm) return false;
      if (filters.onlySinap && !anp.certSinap) return false;
      if (filters.marineOnly && anp.sMarina <= 0) return false;

      if (q) {
        const haystack = normalizeSearch(
          `${anp.nombre} ${anp.idAnp} ${anp.idDof} ${anp.estados} ${anp.region} ${anp.catManejo} ${anp.certSinap ?? ''}`
        );
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    result.sort((a, b) => {
      switch (filters.sortBy) {
        case 'superficie_desc':
          return b.superficie - a.superficie;
        case 'decreto_desc':
          return (b.primDec || '').localeCompare(a.primDec || '');
        case 'decreto_asc':
          return (a.primDec || '9999').localeCompare(b.primDec || '9999');
        case 'nombre':
        default:
          return a.nombre.localeCompare(b.nombre, 'es');
      }
    });

    return result;
  }, [filters]);

  const handleSelectAnp = useCallback((anp: AnpRecord | null) => {
    setSelectedAnp(anp);
    if (anp) {
      setFocusRequestTick((t) => t + 1);
    }
  }, []);

  const handleInspectOnMap = useCallback((anp: AnpRecord) => {
    setActiveTab('mapa');
    setSelectedAnp(anp);
    setFocusRequestTick((t) => t + 1);
  }, []);

  const handleChangeCategory = useCallback((cat: AnpCategoryCode | 'ALL') => {
    setFilters((prev) => ({ ...prev, category: cat }));
  }, []);

  const handleChangeState = useCallback((state: string) => {
    setFilters((prev) => ({ ...prev, state }));
  }, []);

  const handleOpenMapWithCategory = useCallback((cat: AnpCategoryCode | 'ALL') => {
    setFilters((prev) => ({ ...prev, category: cat }));
    setActiveTab('mapa');
  }, []);

  const handleGeometryLoaded = useCallback(
    (idAnp: string, geojson: unknown, source: string) => {
      setLoadedGeometry({ idAnp, geojson, source });
    },
    []
  );

  const handleExportCsv = useCallback(() => {
    const suffix =
      filters.category !== 'ALL' ? `_${filters.category.toLowerCase()}` : '';
    exportAnpsToCsv(
      filteredAnps,
      `anp_federales_mexico_sep2026${suffix}.csv`
    );
  }, [filteredAnps, filters.category]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Demo Key Quota Exceeded Top Banner (only displayed if triggered at runtime) */}
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="no-print z-20 flex h-14 shrink-0 items-center justify-between gap-4 sm:gap-6 border-b border-slate-200 bg-white px-4 sm:px-6">
        {/* Zone 1: Single-line Brand Title */}
        <button
          type="button"
          onClick={() => setActiveTab('mapa')}
          className="font-display text-xs sm:text-sm font-extrabold tracking-tight text-slate-950 whitespace-nowrap truncate max-w-[210px] sm:max-w-none focus-visible:outline-2 focus-visible:outline-emerald-800"
          title="ATLAS DE ÁREAS NATURALES PROTEGIDAS FEDERALES 2026"
        >
          ATLAS DE ÁREAS NATURALES PROTEGIDAS FEDERALES 2026
        </button>

        {/* Zone 2: 4 Concise Single-Line Navigation Links */}
        <nav className="flex items-center gap-5 sm:gap-7" aria-label="Navegación principal">
          {(
            [
              { id: 'mapa', label: 'Mapa' },
              { id: 'catalogo', label: 'Catálogo' },
              { id: 'estadisticas', label: 'Estadísticas' },
              { id: 'metadatos', label: 'Metadatos' },
            ] as const
          ).map((nav) => {
            const active = activeTab === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => setActiveTab(nav.id)}
                className={`relative py-4 text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-emerald-800 ${
                  active
                    ? 'text-emerald-900'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                {nav.label}
                {active && (
                  <span className="absolute right-0 bottom-0 left-0 h-0.5 bg-emerald-900" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 bg-emerald-900 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-900"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Exportar CSV</span>
            <span className="sm:hidden">CSV</span>
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      {activeTab === 'mapa' ? (
        <main className="relative flex flex-1 overflow-hidden">
          {/* Mobile Explorer Toggle Button inside map stage */}
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className="no-print fixed bottom-14 left-3 z-20 flex items-center gap-1.5 border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 shadow-md lg:hidden"
          >
            <PanelLeft className="h-4 w-4 text-emerald-900" />
            <span>Explorar ({filteredAnps.length})</span>
          </button>

          {/* Left Explorer & Filter Rail */}
          <ExplorerSidebar
            allAnps={ALL_ANPS}
            filteredAnps={filteredAnps}
            filters={filters}
            onChangeFilters={setFilters}
            selectedAnp={selectedAnp}
            onSelectAnp={handleSelectAnp}
            availableStates={availableStates}
            stateCounts={stateCounts}
            availableRegions={availableRegions}
            categoryCounts={categoryCounts}
            mobileOpen={mobileSidebarOpen}
            onCloseMobile={() => setMobileSidebarOpen(false)}
            onOpenStatistics={() => setActiveTab('estadisticas')}
          />

          {/* Central Interactive Google Map Viewport */}
          <div className="relative flex-1 h-full min-w-0">
            <AnpMapStage
              allAnps={ALL_ANPS}
              filteredAnps={filteredAnps}
              selectedAnp={selectedAnp}
              selectedState={filters.state}
              basemap={basemap}
              onChangeBasemap={setBasemap}
              onSelectAnp={handleSelectAnp}
              focusRequestTick={focusRequestTick}
              onGeometryLoaded={handleGeometryLoaded}
            />
          </div>

          {/* Right Technical Sheet Drawer */}
          <TechnicalSheetDrawer
            anp={selectedAnp}
            allAnps={ALL_ANPS}
            basemap={basemap}
            geometrySource={
              loadedGeometry && selectedAnp && loadedGeometry.idAnp === selectedAnp.idAnp
                ? loadedGeometry.source
                : null
            }
            loadedGeoJson={
              loadedGeometry && selectedAnp && loadedGeometry.idAnp === selectedAnp.idAnp
                ? loadedGeometry.geojson
                : null
            }
            onClose={() => setSelectedAnp(null)}
            onZoomToAnp={() => setFocusRequestTick((t) => t + 1)}
            onSelectNearby={handleSelectAnp}
          />
        </main>
      ) : (
        <main className="flex-1 overflow-y-auto bg-slate-50">
          {activeTab === 'catalogo' && (
            <CatalogTableView
              allAnps={ALL_ANPS}
              filteredAnps={filteredAnps}
              filters={filters}
              onChangeFilters={setFilters}
              availableStates={availableStates}
              stateCounts={stateCounts}
              availableRegions={availableRegions}
              categoryCounts={categoryCounts}
              onInspectOnMap={handleInspectOnMap}
            />
          )}
          {activeTab === 'estadisticas' && (
            <StatisticsView
              allAnps={ALL_ANPS}
              activeCategory={filters.category}
              activeState={filters.state}
              availableStates={availableStates}
              stateCounts={stateCounts}
              onChangeCategory={handleChangeCategory}
              onChangeState={handleChangeState}
              onOpenMapWithCategory={handleOpenMapWithCategory}
              onInspectOnMap={handleInspectOnMap}
            />
          )}
          {activeTab === 'metadatos' && <MetadataView />}
        </main>
      )}

      {/* Compact Institutional Credit Strip */}
      <footer className="no-print z-20 flex h-6 shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 sm:px-6 text-[10px] text-slate-500">
        <span className="truncate">
          Fuente oficial: CONABIO / CONANP (Septiembre 2026)
        </span>
        <span className="shrink-0 font-medium tracking-wide text-slate-600">
          R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA
        </span>
      </footer>
    </div>
  );
}
