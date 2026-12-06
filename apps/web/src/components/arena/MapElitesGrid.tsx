'use client';

import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Grid3X3 } from 'lucide-react';
import type { MapElitesArchive, MapElitesCell } from '@radema/engine';
import { PANEL_VARIANTS } from '@/lib/motion';
import { formatSignedPct } from '@/lib/format';

export interface MapElitesGridProps {
  archive: MapElitesArchive | undefined;
  selectedGenomeId: string | null;
  onSelectGenome: (genomeId: string) => void;
  isLoading: boolean;
  embedded?: boolean;
}

const TURNOVER_LABELS = ['<0.05', '0.05–0.15', '0.15–0.35', '≥0.35'] as const;
const VOL_LABELS = ['<10bp', '10–25bp', '25–50bp', '≥50bp'] as const;

export function MapElitesGrid({
  archive,
  selectedGenomeId,
  onSelectGenome,
  isLoading,
  embedded = false,
}: MapElitesGridProps) {
  const [hoveredCell, setHoveredCell] = useState<MapElitesCell | null>(null);

  const stats = useMemo(() => {
    const cells = archive?.cells ?? {};
    const entries = Object.values(cells);
    const maxFitness = entries.reduce((acc, c) => Math.max(acc, c.fitness), 0.1);
    return {
      occupied: entries.length,
      total: 16,
      maxFitness,
    };
  }, [archive]);

  return (
    <motion.section
      variants={PANEL_VARIANTS}
      className={embedded ? '' : 'radema-card rounded-2xl p-4 sm:p-5'}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          {!embedded && (
            <div className="flex items-center gap-2">
              <Grid3X3 className="h-4 w-4 text-[#F5A623]" />
              <h2 className="font-display text-sm font-semibold tracking-[0.06em] text-[#F5F2EB] uppercase">
                Strategy Grid
              </h2>
            </div>
          )}
          <p className={`${embedded ? '' : 'mt-1 '}text-xs text-[#8F98AD]`}>
            4×4 behavioral heatmap (Trade Frequency × Volatility). Click any filled cell to inspect the niche leader.
          </p>
        </div>

        <span className="shrink-0 whitespace-nowrap rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] tabular-nums text-[#F5F2EB]">
          {stats.occupied}/{stats.total} Filled
        </span>
      </div>

      {isLoading ? (
        <div className="radema-shimmer mt-4 h-[232px] w-full rounded-xl border border-white/[0.05]" />
      ) : (
        <div className="mt-4">
          {/* Column Axis Header */}
          <div className="mb-1.5 grid grid-cols-[56px_repeat(4,minmax(0,1fr))] gap-1.5 text-center font-mono text-[9px] tracking-wide text-[#8F98AD]">
            <span className="whitespace-nowrap text-left text-[8px] uppercase">T \ VOL</span>
            {VOL_LABELS.map((label) => (
              <span key={label} className="whitespace-nowrap">{label}</span>
            ))}
          </div>

          {/* 4x4 Heatmap Rows (Turnover 3 at top down to 0 at bottom for intuitive matrix readability) */}
          <div className="space-y-1.5">
            {[3, 2, 1, 0].map((tBin) => (
              <div
                key={tBin}
                className="grid grid-cols-[56px_repeat(4,minmax(0,1fr))] items-center gap-1.5"
              >
                <span className="whitespace-nowrap font-mono text-[9px] tabular-nums text-[#8F98AD]">
                  {TURNOVER_LABELS[tBin]}
                </span>

                {[0, 1, 2, 3].map((vBin) => {
                  const key = `${tBin}:${vBin}`;
                  const cell = archive?.cells[key] ?? null;
                  const isSelected = cell !== null && selectedGenomeId === cell.strategyId;

                  if (!cell) {
                    return (
                      <div
                        key={key}
                        className="flex h-12 flex-col items-center justify-center rounded-lg border border-white/[0.04] bg-[#050608]/75 font-mono text-[9px] text-[#8F98AD]/35"
                      >
                        T{tBin}·V{vBin}
                      </div>
                    );
                  }

                  const intensity = Math.max(
                    0.16,
                    Math.min(1, cell.fitness > 0 ? cell.fitness / stats.maxFitness : 0.18),
                  );
                  const isHighElite = cell.qualityScore > 0;
                  const bgStyle = isHighElite
                    ? `rgba(245, 166, 35, ${(0.08 + intensity * 0.24).toFixed(3)})`
                    : `rgba(46, 229, 157, ${(0.06 + intensity * 0.14).toFixed(3)})`;
                  const borderStyle = isSelected
                    ? 'rgba(255, 209, 102, 0.85)'
                    : isHighElite
                      ? `rgba(245, 166, 35, ${(0.22 + intensity * 0.35).toFixed(3)})`
                      : 'rgba(245, 242, 235, 0.12)';

                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => onSelectGenome(cell.strategyId)}
                      onMouseEnter={() => setHoveredCell(cell)}
                      onMouseLeave={() => setHoveredCell(null)}
                      style={{
                        backgroundColor: bgStyle,
                        borderColor: borderStyle,
                      }}
                      className="group relative flex h-12 flex-col items-center justify-center rounded-lg border px-1 transition-all duration-200 hover:scale-[1.03] hover:border-[#FFD166] hover:shadow-[0_0_16px_-4px_rgba(245,166,35,0.55)] focus:outline-none"
                    >
                      <span className="font-mono text-[10px] font-semibold text-[#F5F2EB]">
                        {cell.genome.asset}
                      </span>
                      <span
                        className={`font-mono text-[9px] tabular-nums ${
                          cell.netReturnPct >= 0 ? 'text-[#FFD166]' : 'text-[#FF4D6D]'
                        }`}
                      >
                        {formatSignedPct(cell.netReturnPct, 1)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          {/* Hover / Active Cell Specular Readout */}
          <div className="mt-3 min-h-[54px] rounded-xl border border-white/[0.06] bg-[#050608]/75 px-3 py-2 font-mono text-[11px]">
            {hoveredCell ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-[#F5F2EB]">
                    {hoveredCell.genome.name}
                  </div>
                  <div className="mt-0.5 text-[10px] text-[#8F98AD]">
                    Bin T{hoveredCell.turnoverBin}·V{hoveredCell.volBin} · {hoveredCell.genome.origin.toUpperCase()} · Click to inspect AST
                  </div>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <div className="text-[#FFD166]">Q {hoveredCell.qualityScore.toFixed(2)}</div>
                  <div
                    className={`text-[10px] ${
                      hoveredCell.netReturnPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                    }`}
                  >
                    {formatSignedPct(hoveredCell.netReturnPct, 2)}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-[36px] items-center justify-between text-[10px] text-[#8F98AD]">
                <span>Hover a cell to inspect niche elite</span>
                <span className="shrink-0 whitespace-nowrap text-[#F5A623]">Brighter = Higher Fitness</span>
              </div>
            )}
          </div>
        </div>
      )}
    </motion.section>
  );
}
