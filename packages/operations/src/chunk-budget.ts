// packages/operations/src/chunk-budget.ts
// Per-chunk technical & redstone block budget analyzer.
// Pure TypeScript, imports only from @easyschemedit/domain and sibling operations modules.

import type { BlockStateId } from '../../domain/types.ts';
import type { Placement } from '../../domain/placement.ts';
import { isAirLike, VANILLA_AIR_LIKE } from '../../domain/block-state.ts';
import { localBlockToWorld } from '../../domain/coordinates.ts';
import type { EditorSession } from './session.ts';

export interface ChunkBudgetLimits {
  tripwires: number;
  dispensers: number;
  hoppers: number;
  pistons: number;
  observers: number;
  containers: number;
}

export const DEFAULT_CHUNK_BUDGET_LIMITS: ChunkBudgetLimits = {
  tripwires: 3,
  dispensers: 16,
  hoppers: 16,
  pistons: 32,
  observers: 32,
  containers: 64,
};

export interface ChunkBudgetRow {
  chunkX: number;
  chunkZ: number;
  nonAirCount: number;
  tripwires: number;
  dispensers: number;
  hoppers: number;
  pistons: number;
  observers: number;
  containers: number;
  tnt: number;
  water: number;
  violations: string[];
}

export interface ChunkBudgetAnalysis {
  chunks: ChunkBudgetRow[];
  totalChunks: number;
  violatingChunks: ChunkBudgetRow[];
  limits: ChunkBudgetLimits;
}

const CONTAINER_IDS = new Set([
  'chest',
  'trapped_chest',
  'barrel',
  'hopper',
  'dispenser',
  'dropper',
  'furnace',
  'blast_furnace',
  'smoker',
  'brewing_stand',
  'crafter',
  'chiseled_bookshelf',
  'decorated_pot',
  'shulker_box',
  'jukebox',
  'ender_chest',
]);

function isContainerId(shortId: string): boolean {
  if (CONTAINER_IDS.has(shortId)) return true;
  return shortId.endsWith('_shulker_box');
}

function classifyAndAccumulate(row: ChunkBudgetRow, state: BlockStateId): void {
  row.nonAirCount++;
  const shortId = state.id.replace(/^minecraft:/, '').toLowerCase();

  if (shortId === 'tripwire' || shortId === 'tripwire_hook') {
    row.tripwires++;
  }
  if (shortId === 'dispenser' || shortId === 'dropper') {
    row.dispensers++;
  }
  if (shortId === 'hopper' || shortId === 'hopper_minecart') {
    row.hoppers++;
  }
  if (shortId === 'piston' || shortId === 'sticky_piston') {
    row.pistons++;
  }
  if (shortId === 'observer') {
    row.observers++;
  }
  if (isContainerId(shortId)) {
    row.containers++;
  }
  if (shortId === 'tnt') {
    row.tnt++;
  }
  if (shortId === 'water' || shortId === 'bubble_column' || state.props.waterlogged === 'true') {
    row.water++;
  }
}

function getOrCreateRow(
  map: Map<string, ChunkBudgetRow>,
  chunkX: number,
  chunkZ: number,
): ChunkBudgetRow {
  const key = `${chunkX},${chunkZ}`;
  let row = map.get(key);
  if (!row) {
    row = {
      chunkX,
      chunkZ,
      nonAirCount: 0,
      tripwires: 0,
      dispensers: 0,
      hoppers: 0,
      pistons: 0,
      observers: 0,
      containers: 0,
      tnt: 0,
      water: 0,
      violations: [],
    };
    map.set(key, row);
  }
  return row;
}

function scanPlacementBlocks(
  placement: Placement,
  onBlock: (wx: number, wy: number, wz: number, state: BlockStateId) => void,
): void {
  const b = placement.volume.bounds;
  for (const chunk of placement.volume.chunks.values()) {
    const parts = chunk.key.split('_');
    const baseLx = Number(parts[0]) * 16;
    const baseLy = Number(parts[1]) * 16;
    const baseLz = Number(parts[2]) * 16;

    const paletteAir = chunk.palette.map((s) => isAirLike(s.id, VANILLA_AIR_LIKE));
    const indices = chunk.indices;

    for (let i = 0; i < indices.length; i++) {
      const pi = indices[i]!;
      if (paletteAir[pi]) continue;

      const lx = baseLx + (i & 15);
      const lz = baseLz + ((i >> 4) & 15);
      const ly = baseLy + (i >> 8);

      if (
        lx < b.min[0] || lx >= b.maxExclusive[0] ||
        ly < b.min[1] || ly >= b.maxExclusive[1] ||
        lz < b.min[2] || lz >= b.maxExclusive[2]
      ) {
        continue;
      }

      try {
        const [wx, wy, wz] = localBlockToWorld(placement, [lx, ly, lz]);
        onBlock(wx, wy, wz, chunk.palette[pi]!);
      } catch {
        // Off-grid cell ignored
      }
    }
  }
}

/**
 * Analyzes per-chunk (16x16 XZ) technical/redstone block counts across all visible
 * placements in the session and flags chunks exceeding configured budget limits.
 */
export function analyzeChunkBudgets(
  session: EditorSession,
  limits?: Partial<ChunkBudgetLimits>,
): ChunkBudgetAnalysis {
  const resolvedLimits: ChunkBudgetLimits = {
    tripwires: limits?.tripwires ?? DEFAULT_CHUNK_BUDGET_LIMITS.tripwires,
    dispensers: limits?.dispensers ?? DEFAULT_CHUNK_BUDGET_LIMITS.dispensers,
    hoppers: limits?.hoppers ?? DEFAULT_CHUNK_BUDGET_LIMITS.hoppers,
    pistons: limits?.pistons ?? DEFAULT_CHUNK_BUDGET_LIMITS.pistons,
    observers: limits?.observers ?? DEFAULT_CHUNK_BUDGET_LIMITS.observers,
    containers: limits?.containers ?? DEFAULT_CHUNK_BUDGET_LIMITS.containers,
  };

  const project = session.peekProject();
  const visiblePlacements = project.placements.filter((p) => p.visible);
  const chunkRows = new Map<string, ChunkBudgetRow>();

  if (visiblePlacements.length === 1) {
    const placement = visiblePlacements[0]!;
    scanPlacementBlocks(placement, (wx, _wy, wz, state) => {
      const chunkX = Math.floor(wx / 16);
      const chunkZ = Math.floor(wz / 16);
      const row = getOrCreateRow(chunkRows, chunkX, chunkZ);
      classifyAndAccumulate(row, state);
    });
  } else if (visiblePlacements.length > 1) {
    // Resolve effective composite block per occupied world position respecting overlapPolicy
    const ordered =
      project.overlapPolicy === 'bottom-wins'
        ? [...visiblePlacements].reverse()
        : visiblePlacements;

    const effectiveBlocks = new Map<string, { wx: number; wz: number; state: BlockStateId }>();

    for (const placement of ordered) {
      scanPlacementBlocks(placement, (wx, wy, wz, state) => {
        effectiveBlocks.set(`${wx},${wy},${wz}`, { wx, wz, state });
      });
      for (const tombstone of placement.eraseTombstones) {
        effectiveBlocks.delete(tombstone);
      }
    }

    for (const entry of effectiveBlocks.values()) {
      const chunkX = Math.floor(entry.wx / 16);
      const chunkZ = Math.floor(entry.wz / 16);
      const row = getOrCreateRow(chunkRows, chunkX, chunkZ);
      classifyAndAccumulate(row, entry.state);
    }
  }

  const limitChecks: Array<[keyof ChunkBudgetLimits, string]> = [
    ['tripwires', 'tripwires'],
    ['dispensers', 'dispensers'],
    ['hoppers', 'hoppers'],
    ['pistons', 'pistons'],
    ['observers', 'observers'],
    ['containers', 'containers'],
  ];

  const chunks = Array.from(chunkRows.values()).sort((a, b) =>
    a.chunkX !== b.chunkX ? a.chunkX - b.chunkX : a.chunkZ - b.chunkZ,
  );

  for (const row of chunks) {
    for (const [key, label] of limitChecks) {
      if (row[key] > resolvedLimits[key]) {
        row.violations.push(`${label} (${row[key]} > ${resolvedLimits[key]})`);
      }
    }
  }

  const violatingChunks = chunks.filter((c) => c.violations.length > 0);

  return {
    chunks,
    totalChunks: chunks.length,
    violatingChunks,
    limits: resolvedLimits,
  };
}
