// packages/operations/__tests__/slice-builder-ops.test.ts
// Comprehensive unit & integration tests for builder engine primitives:
// weighted patterns, region ops with patterns, clipboard rotate/flip,
// 3D brush & symmetry engine, per-chunk technical budget analyzer, and selection bounds helpers.

import type { Bounds3i, Vec3i } from '../../domain/types.ts';
import { blockStateId, CANONICAL_AIR } from '../../domain/block-state.ts';
import { checkInvariants } from '../../domain/placement.ts';
import type { ChunkedVoxelVolume } from '../../domain/volume.ts';
import type { Placement, Project } from '../../domain/placement.ts';
import { setBlock } from '../../domain/volume-api.ts';

import {
  EditorSession,
  parseWeightedPattern,
  sampleWeightedPattern,
  rotateClipboardEntry,
  flipClipboardEntry,
  ClipboardManager,
  applyBrushStroke,
  analyzeChunkBudgets,
  DEFAULT_CHUNK_BUDGET_LIMITS,
  expandSelectionBounds,
  shiftSelectionBounds,
  snapBoundsToChunks,
  getVoxelBlockAt,
  setVoxelBlocksBatch,
} from '../src/index.ts';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertThrows(fn: () => unknown, msg: string): void {
  try {
    fn();
    failed++;
    console.error(`  FAIL: ${msg} — expected function to throw`);
  } catch {
    passed++;
  }
}

function makePlacement(id: string, bounds: Bounds3i, translation: Vec3i = [0, 0, 0]): Placement {
  const volume: ChunkedVoxelVolume = {
    bounds: {
      min: [...bounds.min] as Vec3i,
      maxExclusive: [...bounds.maxExclusive] as Vec3i,
    },
    chunkSize: 16,
    chunks: new Map(),
    nonAirCount: 0,
    paletteCardinality: 1,
  };
  return {
    id,
    name: id,
    volume,
    transform: { translation, rotationY: 0, mirror: 'none' },
    origin: [0, 0, 0],
    ancillary: {
      blockEntities: new Map(),
      entities: [],
      pendingBlockTicks: [],
      pendingFluidTicks: [],
      unknownTags: new Map(),
    },
    visible: true,
    locked: false,
    createdAt: new Date().toISOString(),
    source: { format: 'generated', diagnostics: [] },
    eraseTombstones: new Set(),
  };
}

function makeProject(placements: Placement[]): Project {
  return {
    schemaVersion: 1,
    id: 'test-builder-ops',
    name: 'Test Builder Ops',
    placements,
    importGroups: [],
    overlapPolicy: 'top-wins',
    conflictOverlay: 'off',
    metadata: {
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
    },
    revision: 0,
  };
}

console.log('=== Running Slice Builder Ops Tests ===\n');

// ============================================================================
// 1. Weighted Pattern Parser & Sampler
// ============================================================================
console.log('--- 1. Weighted Pattern Parser & Sampler ---');
{
  const p1 = parseWeightedPattern(
    '60% deepslate_bricks, 25% cracked_deepslate_bricks, 15% deepslate_tiles',
  );
  assertEqual(p1.entries.length, 3, 'parsed 3 weighted entries');
  assertEqual(p1.totalWeight, 100, 'totalWeight is 100');
  assertEqual(p1.entries[0]!.weight, 60, 'first weight 60');
  assertEqual(p1.entries[0]!.state.id, 'minecraft:deepslate_bricks', 'first state id');
  assertEqual(p1.entries[1]!.weight, 25, 'second weight 25');
  assertEqual(p1.entries[2]!.weight, 15, 'third weight 15');

  const p2 = parseWeightedPattern('stone,cobblestone');
  assertEqual(p2.entries.length, 2, 'default weight entries count');
  assertEqual(p2.totalWeight, 2, 'default totalWeight is 2');
  assertEqual(p2.entries[0]!.weight, 1, 'default weight 1');
  assertEqual(p2.entries[1]!.state.id, 'minecraft:cobblestone', 'cobblestone id');

  const p3 = parseWeightedPattern(
    '70% oak_stairs[facing=north,half=bottom], 30% spruce_stairs[facing=south,half=top]',
  );
  assertEqual(p3.entries.length, 2, 'bracket-aware split with commas inside props');
  assertEqual(p3.entries[0]!.state.id, 'minecraft:oak_stairs', 'stairs id');
  assertEqual(p3.entries[0]!.state.props.facing, 'north', 'stairs facing prop');
  assertEqual(p3.entries[0]!.state.props.half, 'bottom', 'stairs half prop');
  assertEqual(p3.entries[1]!.state.props.facing, 'south', 'second stairs facing prop');

  assertThrows(() => parseWeightedPattern(''), 'empty pattern throws');
  assertThrows(() => parseWeightedPattern('0% stone'), 'zero weight throws');
  assertThrows(() => parseWeightedPattern('-10% stone'), 'negative weight throws');
  assertThrows(() => parseWeightedPattern('50% '), 'missing block throws');

  // Determinism at same (seed, pos)
  const sA1 = sampleWeightedPattern(p1, 42, [5, 10, -3]);
  const sA2 = sampleWeightedPattern(p1, 42, [5, 10, -3]);
  assertEqual(sA1.id, sA2.id, 'sampleWeightedPattern is deterministic for same seed+pos');

  // Distribution over 1000 positions approximates 60/25/15
  const counts: Record<string, number> = {};
  for (let x = 0; x < 10; x++) {
    for (let y = 0; y < 10; y++) {
      for (let z = 0; z < 10; z++) {
        const s = sampleWeightedPattern(p1, 123, [x, y, z]);
        counts[s.id] = (counts[s.id] ?? 0) + 1;
      }
    }
  }
  const bricksCount = counts['minecraft:deepslate_bricks'] ?? 0;
  const crackedCount = counts['minecraft:cracked_deepslate_bricks'] ?? 0;
  const tilesCount = counts['minecraft:deepslate_tiles'] ?? 0;
  assert(bricksCount > 500 && bricksCount < 700, `60% weight count reasonable (${bricksCount})`);
  assert(crackedCount > 170 && crackedCount < 330, `25% weight count reasonable (${crackedCount})`);
  assert(tilesCount > 90 && tilesCount < 210, `15% weight count reasonable (${tilesCount})`);

  // Fallback without pos uses Math.random()
  const randSample = sampleWeightedPattern(p2);
  assert(
    randSample.id === 'minecraft:stone' || randSample.id === 'minecraft:cobblestone',
    'Math.random() fallback returns valid entry',
  );
}

// ============================================================================
// 2. Region Fill / Replace / Walls with Patterns
// ============================================================================
console.log('--- 2. Region Ops with Patterns ---');
{
  const pl = makePlacement('p1', { min: [0, 0, 0], maxExclusive: [16, 16, 16] });
  const session = new EditorSession(makeProject([pl]));

  const fillRes = session.execute({
    type: 'region:fill',
    bounds: { min: [0, 0, 0], maxExclusive: [6, 2, 6] },
    pattern: '50% stone, 50% cobblestone',
    seed: 7,
  });
  assert(fillRes.ok, 'region:fill with pattern succeeds');

  let stoneCount = 0;
  let cobbleCount = 0;
  for (let y = 0; y < 2; y++) {
    for (let z = 0; z < 6; z++) {
      for (let x = 0; x < 6; x++) {
        const id = getVoxelBlockAt(session, [x, y, z]).state.id;
        if (id === 'minecraft:stone') stoneCount++;
        else if (id === 'minecraft:cobblestone') cobbleCount++;
      }
    }
  }
  assertEqual(stoneCount + cobbleCount, 72, 'all 72 cells filled with pattern blocks');
  assert(stoneCount > 15 && cobbleCount > 15, `mixed stone(${stoneCount}) and cobblestone(${cobbleCount})`);

  // region:replace with pattern only replaces stone
  const replaceRes = session.execute({
    type: 'region:replace',
    bounds: { min: [0, 0, 0], maxExclusive: [6, 2, 6] },
    matcher: { mode: 'block-id-only', blockId: 'minecraft:stone' },
    pattern: '50% granite, 50% diorite',
    seed: 9,
  });
  assert(replaceRes.ok, 'region:replace with pattern succeeds');
  let afterCobble = 0;
  let afterGranite = 0;
  let afterDiorite = 0;
  for (let y = 0; y < 2; y++) {
    for (let z = 0; z < 6; z++) {
      for (let x = 0; x < 6; x++) {
        const id = getVoxelBlockAt(session, [x, y, z]).state.id;
        if (id === 'minecraft:cobblestone') afterCobble++;
        else if (id === 'minecraft:granite') afterGranite++;
        else if (id === 'minecraft:diorite') afterDiorite++;
      }
    }
  }
  assertEqual(afterCobble, cobbleCount, 'cobblestone untouched by replace');
  assertEqual(afterGranite + afterDiorite, stoneCount, 'all stone replaced by granite/diorite');

  // region:walls with pattern
  const wallsRes = session.execute({
    type: 'region:walls',
    bounds: { min: [8, 0, 8], maxExclusive: [13, 3, 13] },
    pattern: '50% stone_bricks, 50% cracked_stone_bricks',
    includeTop: false,
    includeBottom: false,
    seed: 11,
  });
  assert(wallsRes.ok, 'region:walls with pattern succeeds');
  const wallCorner = getVoxelBlockAt(session, [8, 1, 8]).state.id;
  assert(
    wallCorner === 'minecraft:stone_bricks' || wallCorner === 'minecraft:cracked_stone_bricks',
    'wall block sampled from pattern',
  );
  assertEqual(getVoxelBlockAt(session, [10, 1, 10]).state.id, 'minecraft:air', 'walls interior is air');

  // Undo restores before walls
  session.undo();
  assertEqual(getVoxelBlockAt(session, [8, 1, 8]).state.id, 'minecraft:air', 'undo reverts pattern walls');
}

// ============================================================================
// 3. Clipboard Rotate & Flip
// ============================================================================
console.log('--- 3. Clipboard Rotate & Flip ---');
{
  // Build an asymmetric 3x1x2 shape at [2, 0, 1]..[5, 1, 3]
  const pl = makePlacement('p1', { min: [0, 0, 0], maxExclusive: [16, 16, 16] });
  setBlock(pl.volume, [2, 0, 1], blockStateId('minecraft:oak_stairs', { facing: 'north', shape: 'inner_left' }));
  setBlock(pl.volume, [3, 0, 1], blockStateId('minecraft:oak_log', { axis: 'x' }));
  setBlock(pl.volume, [4, 0, 1], blockStateId('minecraft:oak_door', { facing: 'north', hinge: 'left' }));
  setBlock(pl.volume, [2, 0, 2], blockStateId('minecraft:stone'));

  const session = new EditorSession(makeProject([pl]));
  const copyRes = session.execute({
    type: 'clipboard:copy',
    selection: { kind: 'cuboid', bounds: { min: [2, 0, 1], maxExclusive: [5, 1, 3] } },
  });
  assert(copyRes.ok, 'clipboard:copy succeeds');

  const copied = session.getClipboardEntries()[0]!;
  // Direct pure helper check: rotate 90°
  const rot90 = rotateClipboardEntry(copied, 90);
  assertEqual(rot90.data.anchor[0], 0, 'rotated anchor x normalized to 0');
  assertEqual(rot90.data.anchor[1], 0, 'rotated anchor y normalized to 0');
  assertEqual(rot90.data.anchor[2], 0, 'rotated anchor z normalized to 0');
  assertEqual(rot90.data.bounds.maxExclusive[0], 2, 'rotated 90 width becomes original depth (2)');
  assertEqual(rot90.data.bounds.maxExclusive[2], 3, 'rotated 90 depth becomes original width (3)');
  assertEqual(rot90.data.dimensions?.[0], 2, 'dimensions[0] updated to 2');
  assertEqual(rot90.data.dimensions?.[2], 3, 'dimensions[2] updated to 3');

  const rotStair = rot90.data.blocks.find((b) => b.state.id === 'minecraft:oak_stairs');
  assertEqual(rotStair?.state.props.facing, 'west', 'stairs facing north -> west at 90°');
  assertEqual(rotStair?.state.props.shape, 'inner_left', 'stair shape unchanged on rotation');
  const rotLog = rot90.data.blocks.find((b) => b.state.id === 'minecraft:oak_log');
  assertEqual(rotLog?.state.props.axis, 'z', 'log axis x -> z at 90°');

  // 4 x 90° returns to original dimensions and properties
  let roundTrip = copied;
  for (let i = 0; i < 4; i++) {
    roundTrip = rotateClipboardEntry(roundTrip, 90);
  }
  assertEqual(roundTrip.data.bounds.maxExclusive[0], 3, '4x90° restores width 3');
  assertEqual(roundTrip.data.bounds.maxExclusive[2], 2, '4x90° restores depth 2');
  assertEqual(
    roundTrip.data.blocks.find((b) => b.state.id === 'minecraft:oak_stairs')?.state.props.facing,
    'north',
    '4x90° restores stairs facing north',
  );

  // Flip X mirrors block state & swaps hinge/shape
  const flippedX = flipClipboardEntry(copied, 'x');
  const flipDoor = flippedX.data.blocks.find((b) => b.state.id === 'minecraft:oak_door');
  assertEqual(flipDoor?.state.props.hinge, 'right', 'flip X swaps door hinge left -> right');
  const flipStair = flippedX.data.blocks.find((b) => b.state.id === 'minecraft:oak_stairs');
  assertEqual(flipStair?.state.props.shape, 'inner_right', 'flip X swaps stair shape inner_left -> inner_right');

  // Session commands clipboard:rotate and clipboard:flip + paste
  const cmdRot = session.execute({ type: 'clipboard:rotate', rotationY: 90 });
  assert(cmdRot.ok, 'session clipboard:rotate succeeds');
  const afterCmdRot = session.getClipboardEntries()[0]!;
  assertEqual(afterCmdRot.data.bounds.maxExclusive[0], 2, 'session entry rotated in-place');

  const cmdFlip = session.execute({ type: 'clipboard:flip', axis: 'z' });
  assert(cmdFlip.ok, 'session clipboard:flip succeeds');
  const afterCmdFlip = session.getClipboardEntries()[0]!;
  assertEqual(
    afterCmdFlip.data.blocks.find((b) => b.state.id === 'minecraft:oak_stairs')?.state.props.shape,
    'inner_right',
    'session clipboard:flip transformed stair shape',
  );

  const pasteRes = session.execute({
    type: 'clipboard:paste',
    targetPosition: [10, 0, 10],
    skipAir: true,
  });
  assert(pasteRes.ok, 'clipboard:paste after rotate+flip succeeds');
  assert((pasteRes.changed?.cells ?? 0) >= 4, 'pasted transformed blocks');

  // ClipboardManager direct rotateEntry/flipEntry on empty manager returns null
  const cm = new ClipboardManager();
  assertEqual(cm.rotateEntry(undefined, 90), null, 'rotateEntry on empty clipboard returns null');
  assertEqual(cm.flipEntry(undefined, 'x'), null, 'flipEntry on empty clipboard returns null');
}

// ============================================================================
// 4. 3D Brush & Symmetry Stroke Engine
// ============================================================================
console.log('--- 4. 3D Brush & Symmetry Engine ---');
{
  const session = new EditorSession();

  // Cube radius 1 => 3x3x3 = 27 blocks
  const cubeRes = applyBrushStroke(session, {
    center: [5, 5, 5],
    radius: 1,
    shape: 'cube',
    block: 'stone',
  });
  assert(cubeRes.ok, 'cube brush stroke succeeds');
  assertEqual(cubeRes.changedCells, 27, 'cube radius 1 writes 27 blocks');
  assertEqual(getVoxelBlockAt(session, [4, 4, 4]).state.id, 'minecraft:stone', 'cube corner filled');

  // Undo reverts entire stroke in one step
  session.undo();
  assertEqual(getVoxelBlockAt(session, [5, 5, 5]).state.id, 'minecraft:air', 'single undo clears cube brush');

  // Sphere with XZ symmetry (4 quadrants) and pattern
  const revBeforeSym = session.revision;
  const symRes = applyBrushStroke(session, {
    center: [10, 4, 10],
    radius: 2,
    shape: 'sphere',
    pattern: '50% granite, 50% andesite',
    seed: 55,
    symmetry: { axis: 'xz', pivot: [0, 4, 0] },
  });
  assert(symRes.ok, 'symmetry sphere brush succeeds');
  assertEqual(symRes.revision, revBeforeSym + 1, 'entire 4-way symmetry stroke is 1 revision increment');
  assert(symRes.changedCells > 100, `4-way sphere r=2 changed ${symRes.changedCells} cells`);

  // Check all 4 quadrant centers
  const q1 = getVoxelBlockAt(session, [10, 4, 10]).state.id;
  const q2 = getVoxelBlockAt(session, [-10, 4, 10]).state.id;
  const q3 = getVoxelBlockAt(session, [10, 4, -10]).state.id;
  const q4 = getVoxelBlockAt(session, [-10, 4, -10]).state.id;
  for (const [label, id] of [['Q1', q1], ['Q2', q2], ['Q3', q3], ['Q4', q4]] as const) {
    assert(
      id === 'minecraft:granite' || id === 'minecraft:andesite',
      `${label} painted with pattern (${id})`,
    );
  }
  // Corner [12, 6, 12] is outside sphere r=2 (dx^2+dy^2+dz^2 = 12 > 4)
  assertEqual(getVoxelBlockAt(session, [12, 6, 12]).state.id, 'minecraft:air', 'sphere excludes outer corner');

  // Single undo reverts all 4 symmetry quadrants at once
  session.undo();
  assertEqual(getVoxelBlockAt(session, [10, 4, 10]).state.id, 'minecraft:air', 'undo clears Q1');
  assertEqual(getVoxelBlockAt(session, [-10, 4, -10]).state.id, 'minecraft:air', 'undo clears Q4');
  session.redo();
  assert(getVoxelBlockAt(session, [-10, 4, -10]).state.id !== 'minecraft:air', 'redo restores Q4');

  // Cylinder brush includes [cx+r, cy+r, cz] while excluding [cx+r, cy+r, cz+r]
  const cylSession = new EditorSession();
  const cylRes = applyBrushStroke(cylSession, {
    center: [0, 5, 0],
    radius: 2,
    shape: 'cylinder',
    block: 'bricks',
  });
  assert(cylRes.ok, 'cylinder brush succeeds');
  assertEqual(getVoxelBlockAt(cylSession, [2, 7, 0]).state.id, 'minecraft:bricks', 'cylinder includes (r, r, 0)');
  assertEqual(getVoxelBlockAt(cylSession, [2, 7, 2]).state.id, 'minecraft:air', 'cylinder excludes (r, r, r)');

  // replaceAirOnly and maskBlock
  const filterPl = makePlacement('filter', { min: [0, 0, 0], maxExclusive: [16, 16, 16] });
  setBlock(filterPl.volume, [5, 5, 5], blockStateId('minecraft:dirt'));
  setBlock(filterPl.volume, [6, 5, 5], blockStateId('minecraft:sand'));
  const filterSession = new EditorSession(makeProject([filterPl]));

  applyBrushStroke(filterSession, {
    center: [5, 5, 5],
    radius: 1,
    shape: 'cube',
    block: 'gold_block',
    replaceAirOnly: true,
  });
  assertEqual(getVoxelBlockAt(filterSession, [5, 5, 5]).state.id, 'minecraft:dirt', 'replaceAirOnly preserves dirt');
  assertEqual(getVoxelBlockAt(filterSession, [5, 6, 5]).state.id, 'minecraft:gold_block', 'replaceAirOnly fills air');

  applyBrushStroke(filterSession, {
    center: [5, 5, 5],
    radius: 1,
    shape: 'cube',
    block: 'diamond_block',
    maskBlock: 'sand',
  });
  assertEqual(getVoxelBlockAt(filterSession, [6, 5, 5]).state.id, 'minecraft:diamond_block', 'maskBlock replaces sand');
  assertEqual(getVoxelBlockAt(filterSession, [5, 5, 5]).state.id, 'minecraft:dirt', 'maskBlock skips dirt');

  // Flatten & Smooth
  const terrainPl = makePlacement('terrain', { min: [0, 0, 0], maxExclusive: [16, 16, 16] });
  for (let x = 0; x < 10; x++) {
    for (let z = 0; z < 10; z++) {
      for (let y = 0; y <= 3; y++) {
        setBlock(terrainPl.volume, [x, y, z], blockStateId('minecraft:grass_block'));
      }
    }
  }
  // Add a spike at [5, 4..7, 5]
  for (let y = 4; y <= 7; y++) {
    setBlock(terrainPl.volume, [5, y, 5], blockStateId('minecraft:stone'));
  }
  const terrainSession = new EditorSession(makeProject([terrainPl]));
  const smoothRes = applyBrushStroke(terrainSession, {
    center: [5, 4, 5],
    radius: 2,
    shape: 'smooth',
  });
  assert(smoothRes.ok && smoothRes.changedCells > 0, 'smooth brush reduces spike');
  assertEqual(getVoxelBlockAt(terrainSession, [5, 7, 5]).state.id, 'minecraft:air', 'spike top smoothed away');

  // Put spike back and flatten at y=3
  setVoxelBlocksBatch(terrainSession, [
    { pos: [5, 4, 5], block: 'stone' },
    { pos: [5, 5, 5], block: 'stone' },
  ]);
  const flatRes = applyBrushStroke(terrainSession, {
    center: [5, 3, 5],
    radius: 2,
    shape: 'flatten',
    block: 'grass_block',
  });
  assert(flatRes.ok, 'flatten brush succeeds');
  assertEqual(getVoxelBlockAt(terrainSession, [5, 4, 5]).state.id, 'minecraft:air', 'flatten clears above y=3');
  assertEqual(getVoxelBlockAt(terrainSession, [5, 3, 5]).state.id, 'minecraft:grass_block', 'flatten keeps y=3');
}

// ============================================================================
// 5. Per-Chunk Technical / Redstone Budget Analyzer
// ============================================================================
console.log('--- 5. Per-Chunk Technical Budget Analyzer ---');
{
  const pl = makePlacement('tech', { min: [0, 0, 0], maxExclusive: [32, 16, 16] });
  // Chunk (0, 0): exceed tripwires (4 > 3) and add observers, pistons, waterlogged stair, tnt, containers
  for (let i = 0; i < 4; i++) {
    setBlock(pl.volume, [i, 1, 0], blockStateId('minecraft:tripwire'));
  }
  setBlock(pl.volume, [0, 2, 0], blockStateId('minecraft:piston'));
  setBlock(pl.volume, [1, 2, 0], blockStateId('minecraft:sticky_piston'));
  setBlock(pl.volume, [2, 2, 0], blockStateId('minecraft:observer'));
  setBlock(pl.volume, [3, 2, 0], blockStateId('minecraft:dispenser'));
  setBlock(pl.volume, [4, 2, 0], blockStateId('minecraft:hopper'));
  setBlock(pl.volume, [5, 2, 0], blockStateId('minecraft:chest'));
  setBlock(pl.volume, [6, 2, 0], blockStateId('minecraft:tnt'));
  setBlock(pl.volume, [7, 2, 0], blockStateId('minecraft:oak_stairs', { waterlogged: 'true' }));

  // Chunk (1, 0): clean (2 tripwires <= 3)
  setBlock(pl.volume, [16, 1, 0], blockStateId('minecraft:tripwire'));
  setBlock(pl.volume, [17, 1, 0], blockStateId('minecraft:tripwire_hook'));
  setBlock(pl.volume, [18, 1, 0], blockStateId('minecraft:water'));

  // Hidden placement in chunk (-1, 0) should be ignored
  const hiddenPl = makePlacement('hidden', { min: [0, 0, 0], maxExclusive: [16, 16, 16] }, [-16, 0, 0]);
  hiddenPl.visible = false;
  for (let i = 0; i < 10; i++) {
    setBlock(hiddenPl.volume, [i, 0, 0], blockStateId('minecraft:tripwire'));
  }

  const session = new EditorSession(makeProject([pl, hiddenPl]));
  const report = analyzeChunkBudgets(session);

  assertEqual(report.limits.tripwires, DEFAULT_CHUNK_BUDGET_LIMITS.tripwires, 'default tripwire limit is 3');
  assertEqual(report.totalChunks, 2, 'only 2 visible chunks counted (hidden ignored)');
  assertEqual(report.violatingChunks.length, 1, '1 violating chunk detected');

  const c0 = report.chunks.find((c) => c.chunkX === 0 && c.chunkZ === 0)!;
  assertEqual(c0.tripwires, 4, 'chunk (0,0) has 4 tripwires');
  assertEqual(c0.pistons, 2, 'chunk (0,0) has 2 pistons');
  assertEqual(c0.observers, 1, 'chunk (0,0) has 1 observer');
  assertEqual(c0.dispensers, 1, 'chunk (0,0) has 1 dispenser');
  assertEqual(c0.hoppers, 1, 'chunk (0,0) has 1 hopper');
  assertEqual(c0.containers, 3, 'chunk (0,0) has 3 containers (dispenser+hopper+chest)');
  assertEqual(c0.tnt, 1, 'chunk (0,0) has 1 tnt');
  assertEqual(c0.water, 1, 'chunk (0,0) has 1 waterlogged block');
  assertEqual(c0.nonAirCount, 12, 'chunk (0,0) has 12 non-air blocks');
  assert(c0.violations.some((v) => v.includes('tripwires')), 'tripwire violation flagged');

  const c1 = report.chunks.find((c) => c.chunkX === 1 && c.chunkZ === 0)!;
  assertEqual(c1.tripwires, 2, 'chunk (1,0) has 2 tripwires');
  assertEqual(c1.water, 1, 'chunk (1,0) has 1 water');
  assertEqual(c1.violations.length, 0, 'chunk (1,0) has 0 violations');

  // Custom stricter limit flags pistons > 1
  const strictReport = analyzeChunkBudgets(session, { pistons: 1 });
  assert(
    strictReport.chunks[0]!.violations.some((v) => v.includes('pistons')),
    'custom piston limit violation flagged',
  );
}

// ============================================================================
// 6. Selection Manipulation Helpers
// ============================================================================
console.log('--- 6. Selection Manipulation Helpers ---');
{
  const base: Bounds3i = { min: [0, 10, 0], maxExclusive: [10, 20, 10] };

  const north = expandSelectionBounds(base, 'north', 3);
  assertEqual(north.min[2], -3, 'expand north decreases minZ');
  assertEqual(north.maxExclusive[2], 10, 'expand north keeps maxZ');

  const south = expandSelectionBounds(base, 'south', 4);
  assertEqual(south.maxExclusive[2], 14, 'expand south increases maxZ');

  const west = expandSelectionBounds(base, 'west', 2);
  assertEqual(west.min[0], -2, 'expand west decreases minX');

  const east = expandSelectionBounds(base, 'east', 5);
  assertEqual(east.maxExclusive[0], 15, 'expand east increases maxX');

  const up = expandSelectionBounds(base, 'up', 6);
  assertEqual(up.maxExclusive[1], 26, 'expand up increases maxY');

  const down = expandSelectionBounds(base, 'down', 3);
  assertEqual(down.min[1], 7, 'expand down decreases minY');

  const all = expandSelectionBounds(base, 'all', 2);
  assertEqual(all.min[0], -2, 'expand all minX');
  assertEqual(all.min[1], 8, 'expand all minY');
  assertEqual(all.min[2], -2, 'expand all minZ');
  assertEqual(all.maxExclusive[0], 12, 'expand all maxX');
  assertEqual(all.maxExclusive[1], 22, 'expand all maxY');
  assertEqual(all.maxExclusive[2], 12, 'expand all maxZ');

  // Over-contracting clamps cleanly without inverting bounds
  const contracted = expandSelectionBounds(base, 'east', -50);
  assertEqual(contracted.maxExclusive[0], 0, 'contract clamps maxExclusive to min');

  const shifted = shiftSelectionBounds(base, [5, -3, 12]);
  assertEqual(shifted.min[0], 5, 'shift minX');
  assertEqual(shifted.min[1], 7, 'shift minY');
  assertEqual(shifted.min[2], 12, 'shift minZ');
  assertEqual(shifted.maxExclusive[0], 15, 'shift maxX');
  assertEqual(shifted.maxExclusive[1], 17, 'shift maxY');
  assertEqual(shifted.maxExclusive[2], 22, 'shift maxZ');

  const snapped = snapBoundsToChunks({ min: [-3, 10, 5], maxExclusive: [17, 25, 32] });
  assertEqual(snapped.min[0], -16, 'snap minX down to -16');
  assertEqual(snapped.min[1], 10, 'snap preserves minY');
  assertEqual(snapped.min[2], 0, 'snap minZ down to 0');
  assertEqual(snapped.maxExclusive[0], 32, 'snap maxX up to 32');
  assertEqual(snapped.maxExclusive[1], 25, 'snap preserves maxY');
  assertEqual(snapped.maxExclusive[2], 32, 'snap maxZ stays 32');

  // Final invariant check on a populated session
  const inv = checkInvariants(makeProject([makePlacement('ok', { min: [0, 0, 0], maxExclusive: [16, 16, 16] })]));
  assert(inv.ok, 'invariants pass');
}

console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===`);
if (failed > 0) {
  throw new Error(`${failed} test(s) failed`);
}
