// packages/operations/__tests__/slice-precedence-reorder.test.ts
// Regression tests for placement precedence reordering (SUBSPEC-A §7.2, SUBSPEC-G G2):
// placement:reorder changes Project.placements order, which is overlap precedence,
// and undo/redo restores the order.
// Run with: node --experimental-strip-types packages/operations/__tests__/slice-precedence-reorder.test.ts

import type { Vec3i } from '../../domain/types.ts';
import { CANONICAL_AIR } from '../../domain/block-state.ts';
import type { ChunkedVoxelVolume, VoxelChunk } from '../../domain/volume.ts';
import { voxelIndex } from '../../domain/volume.ts';
import type { Placement, Project } from '../../domain/placement.ts';
import { resolveBlockAt } from '../../domain/effective-block.ts';
import { EditorSession } from '../src/session.ts';

declare const process: { exit(code?: number): void };

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg} - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function makeTestPlacement(id: string, translation: Vec3i, blockId: string): Placement {
  const indices = new Uint8Array(4096);
  indices[voxelIndex(1, 1, 1)] = 1;
  const chunk: VoxelChunk = {
    key: '0_0_0',
    palette: [CANONICAL_AIR, { id: blockId, props: {} }],
    indices,
    revision: 0,
  };
  const volume: ChunkedVoxelVolume = {
    bounds: { min: [0, 0, 0], maxExclusive: [16, 16, 16] },
    chunkSize: 16,
    chunks: new Map([['0_0_0', chunk]]),
    nonAirCount: 1,
    paletteCardinality: 2,
  };
  return {
    id,
    name: id,
    volume,
    transform: { translation: [...translation], rotationY: 0, mirror: 'none' },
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
    source: { format: 'generated', filename: `${id}.schem`, diagnostics: [] },
    eraseTombstones: new Set(),
  };
}

// All three placements contain the same world block [1,1,1] with different block ids.
function makeProject(): Project {
  return {
    schemaVersion: 1,
    id: 'reorder-project',
    name: 'Reorder',
    placements: [
      makeTestPlacement('bottom', [0, 0, 0], 'minecraft:stone'),
      makeTestPlacement('middle', [0, 0, 0], 'minecraft:dirt'),
      makeTestPlacement('top', [0, 0, 0], 'minecraft:gold_block'),
    ],
    importGroups: [],
    overlapPolicy: 'top-wins',
    conflictOverlay: 'off',
    metadata: { createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() },
    revision: 1,
  };
}

const order = (session: EditorSession) => session.peekProject().placements.map((p) => p.id);
const winner = (session: EditorSession) => {
  const project = session.peekProject();
  return resolveBlockAt(project, [1, 1, 1], project.overlapPolicy).state.id;
};

console.log('--- reorder changes precedence (top-wins) ---');
{
  const session = new EditorSession(makeProject());
  assertEqual(winner(session), 'minecraft:gold_block', 'last placement wins before reorder');

  // Move the bottom one to the top of the array.
  const res = session.execute({ type: 'placement:reorder', placementId: 'bottom', toIndex: 2 });
  assert(res.ok, 'placement:reorder succeeds');
  assertEqual(order(session).join(','), 'middle,top,bottom', 'array order updated');
  assertEqual(winner(session), 'minecraft:stone', 'moved placement now wins at overlap');

  // by index form
  const res2 = session.execute({ type: 'placement:reorder', fromIndex: 2, toIndex: 0 });
  assert(res2.ok, 'placement:reorder by fromIndex succeeds');
  assertEqual(order(session).join(','), 'bottom,middle,top', 'index form restores order');
}

console.log('--- reorder respects bottom-wins ---');
{
  const project = makeProject();
  project.overlapPolicy = 'bottom-wins';
  const session = new EditorSession(project);
  assertEqual(winner(session), 'minecraft:stone', 'first placement wins under bottom-wins');
  session.execute({ type: 'placement:reorder', placementId: 'top', toIndex: 0 });
  assertEqual(order(session).join(','), 'top,bottom,middle', 'order updated');
  assertEqual(winner(session), 'minecraft:gold_block', 'new first placement wins under bottom-wins');
}

console.log('--- undo/redo restore precedence order ---');
{
  const session = new EditorSession(makeProject());
  const before = order(session).join(',');
  session.execute({ type: 'placement:reorder', placementId: 'bottom', toIndex: 2 });
  const after = order(session).join(',');
  assert(before !== after, 'order changed');

  const undoRes = session.undo();
  assert(undoRes?.ok === true, 'undo succeeds');
  assertEqual(order(session).join(','), before, 'undo restores original precedence order');
  assertEqual(winner(session), 'minecraft:gold_block', 'undo restores original winner');

  const redoRes = session.redo();
  assert(redoRes?.ok === true, 'redo succeeds');
  assertEqual(order(session).join(','), after, 'redo re-applies precedence order');
  assertEqual(winner(session), 'minecraft:stone', 'redo restores reordered winner');
}

console.log('--- invalid reorders are rejected without mutation ---');
{
  const session = new EditorSession(makeProject());
  const before = order(session).join(',');
  const revBefore = session.revision;

  const badTarget = session.execute({ type: 'placement:reorder', placementId: 'top', toIndex: 99 });
  assert(!badTarget.ok, 'out-of-range toIndex is rejected');
  const badId = session.execute({ type: 'placement:reorder', placementId: 'nope', toIndex: 0 });
  assert(!badId.ok, 'unknown placement id is rejected');

  assertEqual(order(session).join(','), before, 'failed reorders leave order untouched');
  assertEqual(session.revision, revBefore, 'failed reorders leave revision untouched');

  const noop = session.execute({ type: 'placement:reorder', placementId: 'middle', toIndex: 1 });
  assert(noop.ok, 'no-op reorder succeeds');
  assertEqual(order(session).join(','), before, 'no-op reorder leaves order untouched');
}

console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
