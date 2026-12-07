'use client';

import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  CheckCircle2,
  Copy,
  GitBranch,
  Lock,
  ShieldCheck,
  ShieldX,
  Sparkles,
  X,
} from 'lucide-react';
import {
  MAX_ALLOWED_DRAWDOWN,
  MIN_SUB_WINDOWS_POSITIVE,
  MIN_T_STAT,
  type AssetSymbol,
} from '@radema/engine';
import { REDACTED_USER_DSL, type ArenaUnitMode, type CloneTemplate } from '@/lib/api-types';
import type { AgentBrainSnapshot, LineageEdge, LineageNode } from '@/lib/repo/types';
import type { PublicScoredStrategy } from '@/lib/runtime/tick-service';
import type { LiveAgentMetrics } from '@/lib/hooks/useLiveArenaMetrics';
import { DRAWER_SPRING, PANEL_VARIANTS } from '@/lib/motion';
import { formatSignedPct, truncateHash } from '@/lib/format';
import { AgentBrainVisualizer } from './AgentBrainVisualizer';

export interface PhyloTreePanelProps {
  nodes: readonly LineageNode[];
  edges: readonly LineageEdge[];
  scoredStrategies: readonly PublicScoredStrategy[];
  selectedGenomeId: string | null;
  onSelectGenome: (genomeId: string | null) => void;
  isLoading: boolean;
  embedded?: boolean;
}

interface PositionedNode {
  node: LineageNode;
  x: number;
  y: number;
  isElite: boolean;
  isAlive: boolean;
}

const NODE_COL_W = 168;
const NODE_ROW_H = 54;
const PAD_X = 68;
const PAD_Y = 44;

export function PhyloTreePanel({
  nodes,
  edges,
  scoredStrategies,
  selectedGenomeId,
  onSelectGenome,
  isLoading,
  embedded = false,
}: PhyloTreePanelProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const scoreById = useMemo(() => {
    const map = new Map<string, PublicScoredStrategy>();
    for (const s of scoredStrategies) {
      map.set(s.genome.id, s);
    }
    return map;
  }, [scoredStrategies]);

  const eliteIds = useMemo(() => {
    const top = [...scoredStrategies]
      .filter((s) => s.passedGate)
      .sort((a, b) => b.qualityScore - a.qualityScore)
      .slice(0, 3)
      .map((s) => s.genome.id);
    return new Set(top);
  }, [scoredStrategies]);

  const layout = useMemo(() => {
    if (nodes.length === 0) return null;

    // Limit visible tree to the most relevant 40 nodes (all genesis + top/newest evolved) to stay crisp
    const visibleNodes =
      nodes.length <= 40
        ? [...nodes]
        : [
            ...nodes.filter((n) => n.origin === 'genesis'),
            ...nodes
              .filter((n) => n.origin !== 'genesis')
              .sort((a, b) => {
                if (a.passedGate !== b.passedGate) return a.passedGate ? -1 : 1;
                return b.createdAtMs - a.createdAtMs;
              })
              .slice(0, Math.max(8, 40 - nodes.filter((n) => n.origin === 'genesis').length)),
          ];

    const visibleIdSet = new Set(visibleNodes.map((n) => n.id));
    const genBuckets = new Map<number, LineageNode[]>();
    for (const node of visibleNodes) {
      const list = genBuckets.get(node.generation) ?? [];
      list.push(node);
      genBuckets.set(node.generation, list);
    }

    const sortedGens = Array.from(genBuckets.keys()).sort((a, b) => a - b);
    const maxRows = Math.max(1, ...Array.from(genBuckets.values()).map((b) => b.length));
    const svgWidth = Math.max(620, PAD_X * 2 + Math.max(1, sortedGens.length - 1) * NODE_COL_W + 64);
    const svgHeight = Math.max(220, PAD_Y * 2 + Math.max(1, maxRows - 1) * NODE_ROW_H + 24);

    const positioned = new Map<string, PositionedNode>();
    for (let colIdx = 0; colIdx < sortedGens.length; colIdx += 1) {
      const gen = sortedGens[colIdx]!;
      const bucket = (genBuckets.get(gen) ?? []).sort((a, b) => {
        if (a.passedGate !== b.passedGate) return a.passedGate ? -1 : 1;
        return b.qualityScore - a.qualityScore;
      });

      const usableH = svgHeight - PAD_Y * 2;
      const stepY = bucket.length > 1 ? usableH / (bucket.length - 1) : 0;

      for (let rowIdx = 0; rowIdx < bucket.length; rowIdx += 1) {
        const node = bucket[rowIdx]!;
        const x = PAD_X + colIdx * NODE_COL_W;
        const y = bucket.length === 1 ? svgHeight / 2 : PAD_Y + rowIdx * stepY;
        const liveScore = scoreById.get(node.id);
        const isAlive = liveScore ? liveScore.passedGate : node.passedGate;
        const isElite = eliteIds.has(node.id);
        positioned.set(node.id, { node, x, y, isElite, isAlive });
      }
    }

    const visibleEdges = edges.filter(
      (e) => visibleIdSet.has(e.parentId) && visibleIdSet.has(e.childId),
    );

    return {
      svgWidth,
      svgHeight,
      sortedGens,
      positioned: Array.from(positioned.values()),
      positionedMap: positioned,
      visibleEdges,
    };
  }, [edges, eliteIds, nodes, scoreById]);

  const survivorCount = useMemo(
    () => nodes.filter((n) => (scoreById.get(n.id)?.passedGate ?? n.passedGate)).length,
    [nodes, scoreById],
  );

  const hoveredNode = hoveredId ? layout?.positionedMap.get(hoveredId) ?? null : null;

  return (
    <motion.section
      variants={PANEL_VARIANTS}
      className={embedded ? 'overflow-hidden' : 'radema-card overflow-hidden rounded-2xl p-4 sm:p-5'}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {!embedded && (
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-[#F5A623]" />
              <h2 className="font-display text-sm font-semibold tracking-[0.06em] text-[#F5F2EB] uppercase">
                Evolution Tree
              </h2>
            </div>
          )}
          <p className={`${embedded ? '' : 'mt-1 '}text-xs text-[#8F98AD]`}>
            Genesis seeds to evolved lineages. Click any node to inspect its formula, mutation diff, and live metrics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px]">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#FFD166]">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#F5A623]" />
            ELITE
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#2EE59D]">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#2EE59D]" />
            QUALIFIED ({survivorCount})
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#FF4D6D]">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#FF4D6D]/80" />
            BELOW GATE ({Math.max(0, nodes.length - survivorCount)})
          </span>
        </div>
      </div>

      <div className="relative mt-4">
        {isLoading ? (
          <div className="radema-shimmer h-[228px] w-full rounded-xl border border-white/[0.05]" />
        ) : !layout ? (
          <div className="flex h-[220px] items-center justify-center rounded-xl border border-white/[0.06] bg-[#050608]/60 text-xs text-[#8F98AD]">
            Phylogenetic lineage initializes on the first Arena tick.
          </div>
        ) : (
          <div className="relative overflow-x-auto rounded-xl border border-white/[0.06] bg-[#050608]/75">
            <svg
              width={layout.svgWidth}
              height={layout.svgHeight}
              viewBox={`0 0 ${layout.svgWidth} ${layout.svgHeight}`}
              className="block min-w-full"
            >
              <defs>
                <filter id="radema-node-glow" x="-60%" y="-60%" width="220%" height="220%">
                  <feGaussianBlur stdDeviation="4" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Generation Column Guides */}
              {layout.sortedGens.map((gen, colIdx) => {
                const x = PAD_X + colIdx * NODE_COL_W;
                return (
                  <g key={gen}>
                    <line
                      x1={x}
                      x2={x}
                      y1={26}
                      y2={layout.svgHeight - 12}
                      stroke="rgba(245, 242, 235, 0.04)"
                      strokeDasharray="2 4"
                    />
                    <text
                      x={x}
                      y={18}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-[#8F98AD] font-mono text-[9px] tracking-[0.14em]"
                    >
                      {gen === 0 ? 'GENESIS · G0' : `GEN ${gen}`}
                    </text>
                  </g>
                );
              })}

              {/* Parent -> Child Bezier Lineage Edges */}
              {layout.visibleEdges.map((edge) => {
                const parent = layout.positionedMap.get(edge.parentId);
                const child = layout.positionedMap.get(edge.childId);
                if (!parent || !child) return null;

                const midX = (parent.x + child.x) / 2;
                const pathD = `M ${parent.x} ${parent.y} C ${midX} ${parent.y}, ${midX} ${child.y}, ${child.x} ${child.y}`;
                const isWinningLineage = child.isAlive || child.isElite;
                const isFocused =
                  hoveredId === edge.parentId ||
                  hoveredId === edge.childId ||
                  selectedGenomeId === edge.parentId ||
                  selectedGenomeId === edge.childId;

                return (
                  <g key={`${edge.parentId}->${edge.childId}`}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={
                        isWinningLineage
                          ? 'rgba(245, 166, 35, 0.42)'
                          : isFocused
                            ? 'rgba(245, 242, 235, 0.35)'
                            : 'rgba(143, 152, 173, 0.18)'
                      }
                      strokeWidth={isWinningLineage || isFocused ? 1.6 : 1.1}
                    />
                    {isWinningLineage && (
                      <path
                        d={pathD}
                        fill="none"
                        stroke="#FFD166"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        className="radema-lineage-pulse"
                      />
                    )}
                  </g>
                );
              })}

              {/* Genome Nodes */}
              {layout.positioned.map(({ node, x, y, isElite, isAlive }) => {
                const isSelected = selectedGenomeId === node.id;
                const isHovered = hoveredId === node.id;
                const ringColor = isElite ? '#F5A623' : isAlive ? '#2EE59D' : '#FF4D6D';
                const fillColor = isElite
                  ? 'rgba(245, 166, 35, 0.22)'
                  : isAlive
                    ? 'rgba(46, 229, 157, 0.16)'
                    : 'rgba(255, 77, 109, 0.14)';

                return (
                  <g
                    key={node.id}
                    transform={`translate(${x}, ${y})`}
                    onClick={() => onSelectGenome(node.id)}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    className="cursor-pointer"
                  >
                    {(isSelected || isHovered || isElite) && (
                      <circle
                        r={isSelected ? 14 : 11}
                        fill="none"
                        stroke={ringColor}
                        strokeOpacity={isSelected ? 0.75 : 0.35}
                        strokeWidth={isSelected ? 1.6 : 1}
                        filter={isElite || isSelected ? 'url(#radema-node-glow)' : undefined}
                      />
                    )}
                    <circle
                      r={7}
                      fill={fillColor}
                      stroke={ringColor}
                      strokeWidth={isSelected ? 2.2 : 1.6}
                    />
                    <circle r={2.2} fill={ringColor} />

                    <text
                      x={13}
                      y={-2}
                      className="fill-[#F5F2EB] font-mono text-[10px] font-medium"
                    >
                      {node.id.length > 14 ? `${node.id.slice(0, 13)}…` : node.id}
                    </text>
                    <text
                      x={13}
                      y={10}
                      className="fill-[#8F98AD] font-mono text-[9px] tabular-nums"
                    >
                      {node.asset} · {node.origin.toUpperCase()}
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* Hover Summary Strip */}
            {hoveredNode && (
              <div className="pointer-events-none absolute right-3 bottom-3 rounded-lg border border-white/[0.09] bg-[#0B0D12]/92 px-3 py-2 font-mono text-[10px] shadow-xl backdrop-blur-md">
                <div className="font-semibold text-[#F5F2EB]">{hoveredNode.node.name}</div>
                <div className="mt-0.5 flex items-center gap-2.5 text-[#8F98AD]">
                  <span>{hoveredNode.node.asset}</span>
                  <span>Q {(scoreById.get(hoveredNode.node.id)?.qualityScore ?? hoveredNode.node.qualityScore).toFixed(2)}</span>
                  <span>
                    {formatSignedPct(
                      scoreById.get(hoveredNode.node.id)?.simulation.netReturnPct ??
                        hoveredNode.node.netReturnPct,
                      2,
                    )}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </motion.section>
  );
}

/* ============================================================================
 * Blurred-Glass AST Code-Diff Inspector Drawer (Shared across all Arena panels)
 * ============================================================================ */

export interface GenomeInspectorDrawerProps {
  selectedGenomeId: string | null;
  onClose: () => void;
  onSelectGenome: (genomeId: string) => void;
  nodes: readonly LineageNode[];
  edges: readonly LineageEdge[];
  scoredStrategies: readonly PublicScoredStrategy[];
  agentBrains?: Record<string, AgentBrainSnapshot>;
  metricsById?: Record<string, LiveAgentMetrics>;
  unitMode?: ArenaUnitMode;
  onViewLiveCandles?: (asset: AssetSymbol, botId: string) => void;
  onCloneAgent?: (template: CloneTemplate) => void;
}

export function GenomeInspectorDrawer({
  selectedGenomeId,
  onClose,
  onSelectGenome,
  nodes,
  edges,
  scoredStrategies,
  agentBrains,
  metricsById,
  unitMode = 'usd',
  onViewLiveCandles,
  onCloneAgent,
}: GenomeInspectorDrawerProps) {
  const [copiedField, setCopiedField] = useState<'dsl' | 'hash' | null>(null);

  const inspected = useMemo(() => {
    if (!selectedGenomeId) return null;
    const scored = scoredStrategies.find((s) => s.genome.id === selectedGenomeId) ?? null;
    const node = nodes.find((n) => n.id === selectedGenomeId) ?? null;
    if (!scored && !node) return null;

    const incomingEdges = edges.filter((e) => e.childId === selectedGenomeId);
    const parentIds = scored?.genome.parentIds.length
      ? scored.genome.parentIds
      : node?.parentIds ?? incomingEdges.map((e) => e.parentId);
    const primaryParent = parentIds[0]
      ? nodes.find((n) => n.id === parentIds[0]) ??
        scoredStrategies.find((s) => s.genome.id === parentIds[0])?.genome ??
        null
      : null;

    const origin = scored?.genome.origin ?? node!.origin;
    const dsl = scored?.genome.dsl ?? node!.dsl;
    const isSealedLive =
      origin === 'user' &&
      (dsl === REDACTED_USER_DSL ||
        dsl.includes('REDACTED') ||
        dsl.startsWith('[SEALED') ||
        (scored !== null &&
          scored.simulation.equityCurve.length === 0 &&
          scored.simulation.activeBars === 0));

    return {
      id: scored?.genome.id ?? node!.id,
      name: scored?.genome.name ?? node!.name,
      asset: scored?.genome.asset ?? node!.asset,
      origin,
      generation: scored?.genome.generation ?? node!.generation,
      dsl,
      stopLossBps: scored?.genome.stopLossBps ?? null,
      cooldownBars: scored?.genome.cooldownBars ?? null,
      mutationOp: scored?.genome.mutationOp ?? node?.mutationOp ?? incomingEdges[0]?.mutationOp ?? null,
      mutationDiff: node?.mutationDiff ?? incomingEdges[0]?.mutationDiff ?? null,
      rationale: node?.rationale ?? scored?.genome.description ?? null,
      commitmentHash: scored?.genome.commitmentHash ?? null,
      passedGate: scored?.passedGate ?? node?.passedGate ?? false,
      isSealedLive,
      scored,
      parentIds,
      primaryParentDsl: primaryParent?.dsl ?? null,
    };
  }, [edges, nodes, scoredStrategies, selectedGenomeId]);

  const handleCopy = async (text: string, field: 'dsl' | 'hash') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <AnimatePresence>
      {inspected && (
        <motion.div
          key="genome-inspector-drawer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex justify-end"
        >
          {/* Smoked Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/65 backdrop-blur-sm"
          />

          {/* Glass Slide-Over Drawer */}
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={`AST Inspector for ${inspected.name}`}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={DRAWER_SPRING}
            className="radema-glass relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-white/[0.09] shadow-[-24px_0_80px_rgba(0,0,0,0.92)]"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-[#F5A623]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FFD166]">
                    {inspected.asset}
                  </span>
                  <span className="rounded border border-white/[0.09] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-[#8F98AD] uppercase">
                    {inspected.origin} · G{inspected.generation}
                  </span>
                  {inspected.isSealedLive ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[#F5A623]/40 bg-[#F5A623]/15 px-2 py-0.5 font-mono text-[10px] font-medium text-[#FFD166]">
                      <Lock className="h-3 w-3 text-[#F5A623]" />
                      SEALED · LIVE
                    </span>
                  ) : inspected.passedGate ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[#2EE59D]/30 bg-[#2EE59D]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#2EE59D]">
                      <ShieldCheck className="h-3 w-3" />
                      QUALIFIED
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-[#FF4D6D]/30 bg-[#FF4D6D]/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[#FF4D6D]">
                      <ShieldX className="h-3 w-3" />
                      BELOW GATE
                    </span>
                  )}
                </div>
                <h3 className="mt-2 truncate font-display text-lg font-semibold tracking-tight text-[#F5F2EB]">
                  {inspected.name}
                </h3>
                <p className="font-mono text-[11px] text-[#8F98AD]">{inspected.id}</p>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close inspector"
                className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-[#8F98AD] transition-colors hover:border-white/20 hover:text-[#F5F2EB]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
              {/* Hero X-Ray AI Brain Visualizer */}
              <AgentBrainVisualizer
                strategyId={inspected.id}
                name={inspected.name}
                asset={inspected.asset}
                origin={inspected.origin}
                passedGate={inspected.passedGate}
                scored={inspected.scored}
                agentBrain={agentBrains?.[inspected.id] ?? null}
                liveMetrics={metricsById?.[inspected.id] ?? null}
                unitMode={unitMode}
                onViewLiveCandles={onViewLiveCandles}
                onCloneAgent={onCloneAgent}
              />

              {/* Canonical AST / DSL */}
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] tracking-[0.14em] text-[#8F98AD] uppercase">
                    Strategy Formula
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(inspected.dsl, 'dsl')}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-[#8F98AD] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
                  >
                    {copiedField === 'dsl' ? (
                      <>
                        <Check className="h-3 w-3 text-[#2EE59D]" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy DSL
                      </>
                    )}
                  </button>
                </div>
                <pre className="mt-2 max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-white/[0.07] bg-[#050608]/90 p-3.5 font-mono text-xs leading-relaxed text-[#FFD166]">
                  <code className="whitespace-pre-wrap break-words">{inspected.dsl}</code>
                </pre>
                {(inspected.stopLossBps !== null || inspected.cooldownBars !== null) && (
                  <div className="mt-2 flex items-center gap-4 font-mono text-[11px] text-[#8F98AD]">
                    {inspected.stopLossBps !== null && (
                      <span>
                        Stop-Loss:{' '}
                        <strong className="tabular-nums text-[#F5F2EB]">
                          {(inspected.stopLossBps / 100).toFixed(2)}%
                        </strong>{' '}
                        <span className="text-[10px]">({inspected.stopLossBps} bps)</span>
                      </span>
                    )}
                    {inspected.cooldownBars !== null && (
                      <span>
                        Cooldown:{' '}
                        <strong className="tabular-nums text-[#F5F2EB]">
                          {inspected.cooldownBars} min
                        </strong>{' '}
                        <span className="text-[10px]">({inspected.cooldownBars} bars)</span>
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Parent -> Child AST Mutation Diff */}
              <div className="rounded-xl border border-white/[0.07] bg-[#0B0D12]/80 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-[#8F98AD] uppercase">
                    <Sparkles className="h-3 w-3 text-[#F5A623]" />
                    Lineage & Mutation Diff
                  </span>
                  {inspected.mutationOp && (
                    <span className="rounded bg-[#F5A623]/12 px-2 py-0.5 font-mono text-[10px] text-[#FFD166]">
                      {inspected.mutationOp}
                    </span>
                  )}
                </div>

                {inspected.parentIds.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    <span className="text-[#8F98AD]">PARENTS:</span>
                    {inspected.parentIds.map((pid) => (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => onSelectGenome(pid)}
                        className="rounded border border-white/[0.09] bg-white/[0.03] px-2 py-0.5 text-[#F5F2EB] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
                      >
                        {pid}
                      </button>
                    ))}
                  </div>
                )}

                {inspected.rationale && (
                  <p className="mt-2.5 text-xs leading-relaxed text-[#8F98AD]">{inspected.rationale}</p>
                )}

                {(inspected.primaryParentDsl || inspected.mutationDiff) && (
                  <div className="mt-3 space-y-1.5 rounded-lg border border-white/[0.06] bg-[#050608]/90 p-3 font-mono text-[11px] leading-relaxed">
                    {inspected.primaryParentDsl && inspected.primaryParentDsl !== inspected.dsl && (
                      <>
                        <div className="break-all text-[#FF4D6D]">- {inspected.primaryParentDsl}</div>
                        <div className="break-all text-[#2EE59D]">+ {inspected.dsl}</div>
                      </>
                    )}
                    {inspected.mutationDiff && (
                      <div className="border-t border-white/[0.06] pt-1.5 break-all text-[#8F98AD]">
                        {inspected.mutationDiff}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Quantitative Metrics & Survival Gate */}
              {inspected.isSealedLive ? (
                <div className="rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/[0.07] p-4 shadow-[inset_0_1px_0_rgba(255,209,102,0.16)]">
                  <div className="flex items-start gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#F5A623]/40 bg-[#F5A623]/15 text-[#FFD166]">
                      <Lock className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] font-semibold tracking-[0.14em] text-[#FFD166] uppercase">
                        Sealed · Live Scoring In Progress
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[#C5CCD9]">
                        Live PnL, quality score, and survival gate checks stay hidden during the active 30-minute round to prevent copycats. All metrics and qualification results unlock automatically after this 30m round settles.
                      </p>
                    </div>
                  </div>
                </div>
              ) : inspected.scored ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {[
                      { label: 'Quality Score', value: inspected.scored.qualityScore.toFixed(3), tone: 'text-[#FFD166]' },
                      {
                        label: 'Net Return',
                        value: formatSignedPct(inspected.scored.simulation.netReturnPct, 2),
                        tone: inspected.scored.simulation.netReturnPct >= 0 ? 'text-[#2EE59D]' : 'text-[#FF4D6D]',
                      },
                      { label: 'Epoch Sharpe', value: inspected.scored.epochSharpe.toFixed(2), tone: 'text-[#F5F2EB]' },
                      { label: 'Originality', value: inspected.scored.epochMmc.toFixed(3), tone: 'text-[#F5F2EB]' },
                      { label: 'Max Drawdown', value: `${(inspected.scored.maxDrawdown * 100).toFixed(2)}%`, tone: 'text-[#F5F2EB]' },
                      { label: 'Uniqueness', value: `${(inspected.scored.uniqueness * 100).toFixed(1)}%`, tone: 'text-[#F5F2EB]' },
                    ].map((metric) => (
                      <div
                        key={metric.label}
                        className="rounded-xl border border-white/[0.06] bg-[#0B0D12]/80 px-3 py-2.5"
                      >
                        <div className="font-mono text-[10px] tracking-[0.06em] text-[#8F98AD] uppercase">
                          {metric.label}
                        </div>
                        <div className={`mt-1 font-mono text-sm font-semibold tabular-nums ${metric.tone}`}>
                          {metric.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Survival Gate Verification */}
                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D12]/80 p-4">
                    <div className="font-mono text-[10px] tracking-[0.14em] text-[#8F98AD] uppercase">
                      Survival Gate Audit
                    </div>
                    <div className="mt-3 space-y-2 font-mono text-xs">
                      {[
                        {
                          label: `Max Drawdown ≤ ${(MAX_ALLOWED_DRAWDOWN * 100).toFixed(1)}%`,
                          passed: inspected.scored.passedMaxDrawdown,
                          actual: `${(inspected.scored.maxDrawdown * 100).toFixed(2)}%`,
                        },
                        {
                          label: `Positive Sub-Windows ≥ ${MIN_SUB_WINDOWS_POSITIVE}/4`,
                          passed: inspected.scored.passedSubWindows,
                          actual: `${inspected.scored.subWinPos}/4`,
                        },
                        {
                          label: `Signal Strength (t-Stat) ≥ ${MIN_T_STAT.toFixed(2)}`,
                          passed: inspected.scored.passedTStat,
                          actual: inspected.scored.tStat.toFixed(2),
                        },
                      ].map((gate) => (
                        <div
                          key={gate.label}
                          className="flex items-center justify-between rounded-lg border border-white/[0.05] bg-[#050608]/75 px-3 py-2"
                        >
                          <span className="flex items-center gap-2 text-[#F5F2EB]">
                            {gate.passed ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#2EE59D]" />
                            ) : (
                              <ShieldX className="h-3.5 w-3.5 text-[#FF4D6D]" />
                            )}
                            {gate.label}
                          </span>
                          <span
                            className={`tabular-nums font-semibold ${
                              gate.passed ? 'text-[#2EE59D]' : 'text-[#FF4D6D]'
                            }`}
                          >
                            {gate.actual}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : null}

              {/* Cryptographic Commitment Hash */}
              <div className="rounded-xl border border-white/[0.07] bg-[#0B0D12]/80 p-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] tracking-[0.14em] text-[#8F98AD] uppercase">
                    {inspected.commitmentHash ? 'On-Chain Commitment Hash' : 'Deterministic Genome ID'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(inspected.commitmentHash ?? inspected.id, 'hash')}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-[#8F98AD] transition-colors hover:border-[#F5A623]/35 hover:text-[#F5F2EB]"
                  >
                    {copiedField === 'hash' ? (
                      <>
                        <Check className="h-3 w-3 text-[#2EE59D]" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <p className="mt-2 font-mono text-xs break-all tabular-nums text-[#F5F2EB]">
                  {inspected.commitmentHash ? truncateHash(inspected.commitmentHash, 18, 14) : inspected.id}
                </p>
              </div>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
