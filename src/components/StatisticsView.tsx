import React, { useMemo } from 'react';
import { ArrowUpRight, MapPin, RotateCcw } from 'lucide-react';
import {
  AnpCategoryCode,
  AnpRecord,
  CATEGORY_META,
  CATEGORY_ORDER,
  formatCompactHa,
  formatHectares,
} from '../types/anp';

interface StatisticsViewProps {
  allAnps: AnpRecord[];
  activeCategory: AnpCategoryCode | 'ALL';
  activeState: string;
  availableStates: string[];
  stateCounts: Record<string, number>;
  onChangeCategory: (cat: AnpCategoryCode | 'ALL') => void;
  onChangeState: (state: string) => void;
  onOpenMapWithCategory: (cat: AnpCategoryCode | 'ALL') => void;
  onInspectOnMap: (anp: AnpRecord) => void;
}

export const StatisticsView: React.FC<StatisticsViewProps> = ({
  allAnps,
  activeCategory,
  activeState,
  availableStates,
  stateCounts,
  onChangeCategory,
  onChangeState,
  onOpenMapWithCategory,
  onInspectOnMap,
}) => {
  // Base subset for category counts & shares (recalculated for selected state when active)
  const stateScopedAnps = useMemo(
    () =>
      activeState === 'ALL'
        ? allAnps
        : allAnps.filter((anp) => anp.estadosList.includes(activeState)),
    [allAnps, activeState]
  );

  // Keep national totals for share comparison and state-scoped totals for category breakdown
  const nationalTotals = useMemo(() => {
    let totalHa = 0;
    const byCategory: Record<
      AnpCategoryCode,
      { count: number; totalHa: number; terresHa: number; marinaHa: number }
    > = {
      RB: { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 },
      PN: { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 },
      APFF: { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 },
      APRN: { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 },
      SANT: { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 },
      MN: { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 },
    };

    for (const anp of allAnps) {
      totalHa += anp.superficie;
    }

    let stateTotalHa = 0;
    for (const anp of stateScopedAnps) {
      stateTotalHa += anp.superficie;
      const c = byCategory[anp.catManejo];
      if (c) {
        c.count += 1;
        c.totalHa += anp.superficie;
        c.terresHa += anp.sTerres;
        c.marinaHa += anp.sMarina;
      }
    }

    return {
      totalHa,
      stateTotalHa,
      totalCount: allAnps.length,
      stateCount: stateScopedAnps.length,
      byCategory,
    };
  }, [allAnps, stateScopedAnps]);

  const scopedAnps = useMemo(
    () =>
      activeCategory === 'ALL'
        ? stateScopedAnps
        : stateScopedAnps.filter((anp) => anp.catManejo === activeCategory),
    [stateScopedAnps, activeCategory]
  );

  const stats = useMemo(() => {
    let totalHa = 0;
    let totalTerres = 0;
    let totalMarina = 0;
    let withPm = 0;
    let withSinap = 0;

    const byRegion: Record<
      string,
      { count: number; totalHa: number; terresHa: number; marinaHa: number }
    > = {};
    const byDecade: Record<string, number> = {};

    for (const anp of scopedAnps) {
      totalHa += anp.superficie;
      totalTerres += anp.sTerres;
      totalMarina += anp.sMarina;
      if (anp.pm) withPm += 1;
      if (anp.certSinap) withSinap += 1;

      const primaryRegion = anp.regionesList[0] || anp.region || 'Sin región';
      if (!byRegion[primaryRegion]) {
        byRegion[primaryRegion] = { count: 0, totalHa: 0, terresHa: 0, marinaHa: 0 };
      }
      byRegion[primaryRegion].count += 1;
      byRegion[primaryRegion].totalHa += anp.superficie;
      byRegion[primaryRegion].terresHa += anp.sTerres;
      byRegion[primaryRegion].marinaHa += anp.sMarina;

      if (anp.primDec) {
        const year = Number(anp.primDec.slice(0, 4));
        if (Number.isFinite(year) && year >= 1910) {
          const decade = `${Math.floor(year / 10) * 10}s`;
          byDecade[decade] = (byDecade[decade] || 0) + 1;
        }
      }
    }

    const regionsSorted = Object.entries(byRegion)
      .map(([name, vals]) => ({ name, ...vals }))
      .sort((a, b) => b.totalHa - a.totalHa);

    const decadesOrder = [
      '1910s',
      '1920s',
      '1930s',
      '1940s',
      '1950s',
      '1960s',
      '1970s',
      '1980s',
      '1990s',
      '2000s',
      '2010s',
      '2020s',
    ];
    const decades = decadesOrder.map((label) => ({
      label,
      count: byDecade[label] || 0,
    }));

    const topAreas = [...scopedAnps].sort((a, b) => b.superficie - a.superficie).slice(0, 10);

    return {
      totalHa,
      totalTerres,
      totalMarina,
      withPm,
      withSinap,
      regionsSorted,
      decades,
      topAreas,
    };
  }, [scopedAnps]);

  const activeMeta = activeCategory === 'ALL' ? null : CATEGORY_META[activeCategory];
  const maxRegionHa = Math.max(...stats.regionsSorted.map((r) => r.totalHa), 1);
  const maxDecadeCount = Math.max(...stats.decades.map((d) => d.count), 1);
  const pctTerres = stats.totalHa > 0 ? (stats.totalTerres / stats.totalHa) * 100 : 0;
  const pctMarina = stats.totalHa > 0 ? (stats.totalMarina / stats.totalHa) * 100 : 0;
  const pctOfNationalArea =
    nationalTotals.totalHa > 0 ? (stats.totalHa / nationalTotals.totalHa) * 100 : 0;
  const pctOfNationalCount =
    nationalTotals.totalCount > 0 ? (scopedAnps.length / nationalTotals.totalCount) * 100 : 0;

  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 py-6 sm:px-6 lg:px-8 space-y-8">
      {/* Section Header + Synchronized State & Category Filter Bar */}
      <div className="border-b border-slate-200 pb-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-950">
              {activeMeta || activeState !== 'ALL'
                ? `Estadísticas · ${[
                    activeState !== 'ALL' ? activeState : null,
                    activeMeta ? `${activeMeta.plural} (${activeMeta.code})` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}`
                : 'Síntesis Estadística Nacional · Septiembre 2026'}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {activeMeta || activeState !== 'ALL' ? (
                <>
                  Indicadores recalculados para{' '}
                  <span className="font-mono font-medium text-slate-900 tabular-nums">
                    {scopedAnps.length}
                  </span>{' '}
                  {scopedAnps.length === 1 ? 'poligonal' : 'poligonales'}
                  {activeMeta ? ` de ${activeMeta.plural.toLowerCase()}` : ' de ANP federales'}
                  {activeState !== 'ALL' ? ` en ${activeState}` : ''} (
                  <span className="font-mono text-xs text-slate-700">cnb:anpsep2026gw</span>).
                </>
              ) : (
                <>
                  Indicadores agregados directamente de las 232 poligonales oficiales de la capa{' '}
                  <span className="font-mono text-xs text-slate-700">cnb:anpsep2026gw</span> (CONABIO / CONANP).
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              aria-label="Filtrar estadísticas por entidad federativa o estado"
              value={activeState}
              onChange={(e) => onChangeState(e.target.value)}
              className={`border px-2.5 py-1.5 text-xs focus:border-emerald-800 focus:outline-none ${
                activeState !== 'ALL'
                  ? 'border-emerald-800 bg-emerald-50/50 font-semibold text-emerald-950'
                  : 'border-slate-200 bg-white text-slate-800'
              }`}
            >
              <option value="ALL">Todas las entidades ({availableStates.length})</option>
              {availableStates.map((st) => (
                <option key={st} value={st}>
                  {st} ({stateCounts[st] ?? 0})
                </option>
              ))}
            </select>

            {(activeCategory !== 'ALL' || activeState !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  onChangeCategory('ALL');
                  onChangeState('ALL');
                }}
                className="inline-flex items-center gap-1.5 border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Ver todas (232)</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenMapWithCategory(activeCategory)}
              className="inline-flex items-center gap-1.5 bg-slate-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-slate-800"
            >
              <MapPin className="h-3.5 w-3.5" />
              <span>Ver en mapa</span>
            </button>
          </div>
        </div>

        {/* Synchronized Category Selector */}
        <div
          className="mt-4 flex flex-wrap gap-1.5"
          role="group"
          aria-label="Recalcular estadísticas por categoría de manejo"
        >
          <button
            type="button"
            onClick={() => onChangeCategory('ALL')}
            className={`border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums transition-colors ${
              activeCategory === 'ALL'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Todas ({nationalTotals.stateCount})
          </button>
          {CATEGORY_ORDER.map((code) => {
            const meta = CATEGORY_META[code];
            const active = activeCategory === code;
            return (
              <button
                key={code}
                type="button"
                onClick={() => onChangeCategory(active ? 'ALL' : code)}
                className={`flex items-center gap-1.5 border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0"
                  style={{ backgroundColor: active ? '#ffffff' : meta.color }}
                />
                <span>{meta.plural}</span>
                <span className={active ? 'text-slate-300' : 'text-slate-400'}>
                  {nationalTotals.byCategory[code].count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {activeMeta ? `${activeMeta.plural} vigentes` : 'ANP Federales vigentes'}
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-slate-950 tabular-nums">
            {scopedAnps.length}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {activeMeta
              ? `${pctOfNationalCount.toFixed(1)}% de las ${nationalTotals.totalCount} ANP federales`
              : '6 categorías de manejo · Art. 46 LGEEPA'}
          </div>
        </div>

        <div className="border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Superficie protegida</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            {stats.totalHa >= 1_000_000 ? (
              <>
                <span className="font-mono text-3xl font-bold text-slate-950 tabular-nums">
                  {(stats.totalHa / 1_000_000).toLocaleString('es-MX', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
                <span className="font-mono text-xs text-slate-500">M ha</span>
              </>
            ) : (
              <>
                <span className="font-mono text-3xl font-bold text-slate-950 tabular-nums">
                  {formatHectares(stats.totalHa, 0)}
                </span>
                <span className="font-mono text-xs text-slate-500">ha</span>
              </>
            )}
          </div>
          <div className="mt-1.5 font-mono text-xs text-slate-500 tabular-nums">
            {activeMeta
              ? `${pctOfNationalArea.toFixed(2)}% del total nacional`
              : `${formatHectares(stats.totalHa, 0)} ha exactas`}
          </div>
        </div>

        <div className="border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Composición terrestre / marina</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-emerald-800 tabular-nums">
              {pctTerres.toFixed(1)}%
            </span>
            <span className="text-xs text-slate-400">/</span>
            <span className="font-mono text-2xl font-bold text-sky-800 tabular-nums">
              {pctMarina.toFixed(1)}%
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xs text-slate-500 tabular-nums">
            {formatCompactHa(stats.totalTerres)} · {formatCompactHa(stats.totalMarina)}
          </div>
        </div>

        <div className="border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Instrumentos de gestión</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-3xl font-bold text-slate-950 tabular-nums">
              {stats.withPm}
            </span>
            <span className="text-xs text-slate-500">con Prog. Manejo</span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {scopedAnps.length > 0
              ? `${((stats.withPm / scopedAnps.length) * 100).toFixed(1)}% con PM · ${stats.withSinap} en SINAP`
              : 'Sin registros'}
          </div>
        </div>
      </div>

      {/* Two-Column Breakdown: Categories + Decades */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Category Table & Share */}
        <div className="border border-slate-200 bg-white p-5 lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-bold text-slate-950">Distribución por categoría de manejo</h2>
              <p className="text-xs text-slate-500">
                Seleccione una categoría para aislar sus estadísticas y sincronizar el mapa
              </p>
            </div>
          </div>

          <div className="mt-3 divide-y divide-slate-100">
            {CATEGORY_ORDER.map((code) => {
              const meta = CATEGORY_META[code];
              const row = nationalTotals.byCategory[code];
              const denomHa = nationalTotals.stateTotalHa || 1;
              const pctArea = (row.totalHa / denomHa) * 100;
              const isSelected = activeCategory === code;
              const isDimmed = activeCategory !== 'ALL' && !isSelected;
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => onChangeCategory(isSelected ? 'ALL' : code)}
                  className={`group block w-full px-2 py-3 text-left transition-colors ${
                    isSelected
                      ? 'bg-emerald-50/70'
                      : isDimmed
                        ? 'opacity-45 hover:opacity-100 hover:bg-slate-50'
                        : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-3 w-3 shrink-0"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span className="font-mono text-xs font-semibold text-slate-900 w-10 shrink-0">
                        {code}
                      </span>
                      <span className="truncate text-sm font-medium text-slate-800 group-hover:text-emerald-900">
                        {meta.plural}
                      </span>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 font-mono text-xs tabular-nums">
                      <span className="text-slate-500">{row.count} ANP</span>
                      <span className="w-28 text-right font-semibold text-slate-900">
                        {formatCompactHa(row.totalHa)}
                      </span>
                      <span className="w-12 text-right text-slate-500">{pctArea.toFixed(1)}%</span>
                    </div>
                  </div>
                  <div className="mt-2 h-1.5 w-full bg-slate-100">
                    <div
                      className="h-full transition-all"
                      style={{
                        width: `${Math.max(1, pctArea)}%`,
                        backgroundColor: meta.color,
                      }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Historical Decree Timeline */}
        <div className="border border-slate-200 bg-white p-5 lg:col-span-5 flex flex-col">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-slate-950">
              {activeMeta
                ? `Decretos históricos · ${activeMeta.code}`
                : 'Evolución histórica de decretos'}
            </h2>
            <p className="text-xs text-slate-500">
              {activeMeta
                ? `Número de ${activeMeta.plural.toLowerCase()} según década de su primer decreto`
                : 'Número de ANP federales según década de su primer decreto en el DOF (1917–2026)'}
            </p>
          </div>

          <div className="mt-6 flex flex-1 items-end gap-1.5 pt-4 min-h-[220px]">
            {stats.decades.map((d) => {
              const heightPct = (d.count / maxDecadeCount) * 100;
              return (
                <div key={d.label} className="flex flex-1 flex-col items-center gap-1.5">
                  <span className="font-mono text-[10px] font-medium text-slate-600 tabular-nums">
                    {d.count > 0 ? d.count : ''}
                  </span>
                  <div className="flex h-40 w-full items-end bg-slate-50">
                    <div
                      className="w-full transition-all"
                      style={{
                        height: `${d.count > 0 ? Math.max(4, heightPct) : 0}%`,
                        backgroundColor: activeMeta ? activeMeta.color : '#065F46',
                      }}
                      title={`${d.label}: ${d.count} decretos`}
                    />
                  </div>
                  <span className="font-mono text-[10px] text-slate-500">
                    {d.label.slice(2, 4)}s
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Regional Distribution & Top Areas */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* CONANP Regions */}
        <div className="border border-slate-200 bg-white p-5 lg:col-span-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-bold text-slate-950">
                {activeMeta
                  ? `Regiones CONANP · ${activeMeta.code}`
                  : 'Superficie por Dirección Regional CONANP'}
              </h2>
              <p className="text-xs text-slate-500">Desglose entre porción terrestre y porción marina</p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-600">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 bg-emerald-700" /> Terrestre
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 bg-sky-700" /> Marina
              </span>
            </div>
          </div>

          <div className="mt-4 space-y-3.5">
            {stats.regionsSorted.map((reg) => {
              const terWidth = (reg.terresHa / maxRegionHa) * 100;
              const marWidth = (reg.marinaHa / maxRegionHa) * 100;
              return (
                <div key={reg.name}>
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="truncate font-medium text-slate-800">{reg.name}</span>
                    <span className="shrink-0 font-mono text-slate-600 tabular-nums">
                      {reg.count} ANP · {formatCompactHa(reg.totalHa)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex h-2 w-full bg-slate-100">
                    {terWidth > 0 && (
                      <div
                        className="h-full bg-emerald-700"
                        style={{ width: `${terWidth}%` }}
                        title={`Terrestre: ${formatCompactHa(reg.terresHa)}`}
                      />
                    )}
                    {marWidth > 0 && (
                      <div
                        className="h-full bg-sky-700"
                        style={{ width: `${marWidth}%` }}
                        title={`Marina: ${formatCompactHa(reg.marinaHa)}`}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Top Largest ANPs in Scope */}
        <div className="border border-slate-200 bg-white p-5 lg:col-span-6">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-slate-950">
              {activeMeta
                ? `${stats.topAreas.length} ${activeMeta.plural.toLowerCase()} de mayor extensión`
                : '10 ANP federales de mayor extensión'}
            </h2>
            <p className="text-xs text-slate-500">
              Haga clic en cualquier registro para inspeccionar su poligonal y ficha técnica
            </p>
          </div>

          <div className="mt-2 divide-y divide-slate-100">
            {stats.topAreas.map((anp, index) => {
              const cat = CATEGORY_META[anp.catManejo];
              return (
                <button
                  key={anp.idAnp}
                  type="button"
                  onClick={() => onInspectOnMap(anp)}
                  className="group flex w-full items-center justify-between gap-3 py-2.5 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="flex items-baseline gap-3 min-w-0">
                    <span className="font-mono text-xs text-slate-400 tabular-nums w-5 shrink-0">
                      {String(index + 1).padStart(2, '0')}.
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-900 group-hover:text-emerald-900">
                        {anp.nombre}
                      </div>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono font-semibold" style={{ color: cat.stroke }}>
                          {anp.catManejo}
                        </span>{' '}
                        · {anp.estados}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {formatCompactHa(anp.superficie)}
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-slate-400 group-hover:text-emerald-800" />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
