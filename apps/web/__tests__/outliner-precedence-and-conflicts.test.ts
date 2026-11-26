// apps/web/__tests__/outliner-precedence-and-conflicts.test.ts
// Regression tests for the outliner precedence reorder and conflict indicator bridge
// (SUBSPEC-A §7.2, SUBSPEC-G G2: reorder changes Project.placements order, top of
// outliner = highest priority; rows show a conflict indicator).
// Run with: node --experimental-strip-types apps/web/__tests__/outliner-precedence-and-conflicts.test.ts

import { EditorSession } from '../../../packages/operations/src/session.ts';
import type {
  Command,
  CommandExecutionOptions,
  Query,
  Result,
  SessionChangeEvent,
} from '../../../packages/operations/src/session-types.ts';
import type { Project, Placement, ChunkedVoxelVolume } from '@easyschemedit/domain';
import { CANONICAL_AIR } from '../../../packages/domain/block-state.ts';
import { voxelIndex } from '../../../packages/domain/volume.ts';

import { createWorkspaceControllers } from '../src/editor/layout/layout-bridge.ts';

declare const process: { exit(code?: number): void };

// Store mirroring apps/web/src/editor/session-store.ts without DOM.
class TestStore {
  public readonly session: EditorSession;
  private listeners = new Set<() => void>();

  constructor(initialProject?: Project) {
    this.session = new EditorSession(initialProject);
    this.session.subscribe((_event: SessionChangeEvent) => {
      for (const l of this.listeners) l();
    });
  }

  public getSnapshot() {
    return {
      revision: this.session.revision,
      selectedTool: 'select',
      activeBottomTab: null,
      importReport: null,
      statusMessage: null,
      canUndo: this.session.canUndo(),
      canRedo: this.session.canRedo(),
      project: this.session.snapshot(),
    };
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public async execute(cmd: Command, opts?: CommandExecutionOptions): Promise<Result<any>> {
    return this.session.execute(cmd, opts);
  }

  public async query<T>(q: Query): Promise<T> {
    return this.session.query<T>(q);
  }

  public setSelectedTool(_tool: string): void {}
  public setActiveBottomTab(_tab: string | null): void {}
  public canUndo(): boolean {
    return this.session.canUndo();
  }
  public canRedo(): boolean {
    return this.session.canRedo();
  }
  public async redo() {
    return this.session.redo();
  }

  public async undo() {
    return this.session.undo();
  }

  public dispose(): void {
    this.listeners.clear();
  }
}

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

// Placement whose volume is one solid block at local [1,1,1], positioned by translation.
function overlappingPlacement(id: string, blockId: string): Placement {
  const indices = new Uint8Array(4096);
  indices[voxelIndex(1, 1, 1)] = 1;
  const volume: ChunkedVoxelVolume = {
    bounds: { min: [0, 0, 0], maxExclusive: [16, 16, 16] },
    chunkSize: 16,
    chunks: new Map([
      ['0_0_0', { key: '0_0_0', palette: [CANONICAL_AIR, { id: blockId, props: {} }], indices, revision: 0 }],
    ]),
    nonAirCount: 1,
    paletteCardinality: 2,
  };
  return {
    id,
    name: id,
    transform: { translation: [0, 0, 0], rotationY: 0, mirror: 'none' },
    origin: [0, 0, 0],
    volume,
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

function makeProject(): Project {
  return {
    schemaVersion: 1,
    id: 'outliner-p',
    name: 'Outliner',
    // array order is bottom-to-top under top-wins
    placements: [
      overlappingPlacement('bottom', 'minecraft:stone'),
      overlappingPlacement('middle', 'minecraft:dirt'),
      overlappingPlacement('top', 'minecraft:gold_block'),
    ],
    importGroups: [],
    overlapPolicy: 'top-wins',
    conflictOverlay: 'off',
    metadata: { createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() },
    revision: 1,
  };
}

async function runTests() {
  console.log('--- Test 1: precedenceOrder is display order (top = highest priority) ---');
  {
    const store = new TestStore(makeProject());
    const c = createWorkspaceControllers(store);
    assertEqual(c.outliner.precedenceOrder().join(','), 'top,middle,bottom', 'index 0 is the top placement');
    c.dispose();
    store.dispose();
  }

  console.log('--- Test 2: movePlacement translates display index to array index ---');
  {
    const store = new TestStore(makeProject());
    const c = createWorkspaceControllers(store);

    // Move "bottom" (display index 2) to the top of the list (display index 0).
    c.outliner.movePlacement('bottom', 0);
    assertEqual(
      store.session.peekProject().placements.map((p) => p.id).join(','),
      'middle,top,bottom',
      'bottom moved to the end of the array, so it now wins',
    );
    assertEqual(c.outliner.precedenceOrder().join(','), 'bottom,top,middle', 'display order follows');
    c.dispose();
    store.dispose();
  }

  console.log('--- Test 3: conflict indicator from real overlaps ---');
  {
    const store = new TestStore(makeProject());
    const c = createWorkspaceControllers(store);
    const rows = c.outliner.placements();
    assertEqual(rows.find((r) => r.id === 'top')?.conflict, 'state', 'top row reports state conflict (gold vs dirt)');
    assertEqual(rows.find((r) => r.id === 'bottom')?.conflict, 'state', 'bottom row reports state conflict');
    assertEqual(c.outliner.conflictOf('top'), 'state', 'conflictOf matches row');
    c.dispose();
    store.dispose();
  }

  console.log('--- Test 4: same-state overlap reports same-state, clean reports none ---');
  {
    const project = makeProject();
    project.placements[1] = overlappingPlacement('middle', 'minecraft:stone'); // same as bottom
    project.placements[2] = overlappingPlacement('top', 'minecraft:gold_block');
    // bottom and middle now share a state, top differs -> top and bottom/middle are state conflicts.
    const store = new TestStore(project);
    const c = createWorkspaceControllers(store);
    assertEqual(c.outliner.conflictOf('middle'), 'state', 'middle conflicts with top state');

    // Isolate a pure same-state pair.
    const sameProject = makeProject();
    sameProject.placements[1] = overlappingPlacement('middle', 'minecraft:stone');
    sameProject.placements[2] = overlappingPlacement('top', 'minecraft:stone');
    const store2 = new TestStore(sameProject);
    const c2 = createWorkspaceControllers(store2);
    assertEqual(c2.outliner.conflictOf('top'), 'same-state', 'identical overlapping states report same-state');
    c.dispose();
    c2.dispose();
    store.dispose();
    store2.dispose();
  }

  console.log('--- Test 5: no overlap reports none ---');
  {
    const project = makeProject();
    project.placements[1]!.transform.translation = [64, 0, 0];
    project.placements[2]!.transform.translation = [128, 0, 0];
    const store = new TestStore(project);
    const c = createWorkspaceControllers(store);
    assertEqual(c.outliner.conflictOf('top'), 'none', 'separated placements report no conflict');
    c.dispose();
    store.dispose();
  }

  console.log('--- Test 6: conflict indicator refreshes after undo ---');
  {
    const store = new TestStore(makeProject());
    const c = createWorkspaceControllers(store);
    assertEqual(c.outliner.conflictOf('top'), 'state', 'conflict before undo');

    // Move top away so there is no overlap, then undo it.
    await store.execute({ type: 'placement:move', placementId: 'top', translation: [64, 0, 0] });
    assertEqual(c.outliner.conflictOf('top'), 'none', 'conflict cleared after moving away');

    await store.undo();
    assertEqual(c.outliner.conflictOf('top'), 'state', 'conflict restored after undo (cache keyed by revision)');
    c.dispose();
    store.dispose();
  }

  console.log('--- Test 7: multi-select survives the inspector update ---');
  {
    const store = new TestStore(makeProject());
    const c = createWorkspaceControllers(store);
    c.outliner.select('bottom', 'replace');
    c.outliner.select('top', 'toggle');
    assertEqual(c.outliner.selectedIds().length, 2, 'ctrl-toggle keeps both rows selected');
    assert(c.outliner.selectedIds().includes('top'), 'toggled row is in the selection');
    // Range select is anchored on the first selected row: bottom..middle inclusive.
    c.outliner.select('middle', 'range');
    assertEqual(c.outliner.selectedIds().join(','), 'middle,bottom', 'range select spans the inclusive range');
    c.outliner.clearSelection();
    assertEqual(c.outliner.selectedIds().length, 0, 'clear empties the selection');
    c.dispose();
    store.dispose();
  }

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
