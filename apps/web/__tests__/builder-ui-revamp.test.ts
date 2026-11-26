// apps/web/__tests__/builder-ui-revamp.test.ts
// Unit tests for Builder UI Revamp: MaterialListController.getChunkBudgets & weighted pattern detection.
// Run with: node --experimental-strip-types apps/web/__tests__/builder-ui-revamp.test.ts

import type { Project } from '@easyschemedit/domain';
import { EditorSession, setVoxelBlocksBatch } from '@easyschemedit/operations';
import {
  MaterialListController,
  isWeightedPatternInput,
  type IEditorSessionStore,
} from '../src/editor/panels/panels-controller.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed: ${message}. Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

class MockSessionStore implements IEditorSessionStore {
  public readonly session: EditorSession;
  private listeners = new Set<() => void>();

  constructor(initialProject?: Project) {
    this.session = new EditorSession(initialProject);
    this.session.subscribe(() => {
      for (const l of this.listeners) l();
    });
  }

  public async execute(cmd: any, opts?: any) {
    return this.session.execute(cmd, opts);
  }

  public async query<T>(q: any): Promise<T> {
    return this.session.query<T>(q);
  }

  public async undo() {
    return this.session.undo();
  }

  public async redo() {
    return this.session.redo();
  }

  public getSnapshot() {
    return {
      project: this.session.peekProject(),
      revision: this.session.revision,
    };
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

console.log('--- Test 1: MaterialListController.getChunkBudgets ---');
{
  const store = new MockSessionStore();
  setVoxelBlocksBatch(store.session, [
    // Chunk (0, 0): 4 tripwires (exceeds default limit 3), plus technical blocks
    { pos: [1, 64, 1], block: 'minecraft:tripwire' },
    { pos: [2, 64, 1], block: 'minecraft:tripwire' },
    { pos: [3, 64, 1], block: 'minecraft:tripwire' },
    { pos: [4, 64, 1], block: 'minecraft:tripwire_hook' },
    { pos: [5, 64, 1], block: 'minecraft:dispenser' },
    { pos: [6, 64, 1], block: 'minecraft:hopper' },
    { pos: [7, 64, 1], block: 'minecraft:piston' },
    { pos: [8, 64, 1], block: 'minecraft:observer' },
    { pos: [9, 64, 1], block: 'minecraft:chest' },
    // Chunk (1, 0): 2 tripwires (within default limit 3)
    { pos: [17, 64, 1], block: 'minecraft:tripwire' },
    { pos: [18, 64, 1], block: 'minecraft:tripwire_hook' },
  ]);

  const controller = new MaterialListController(store, { active: false });

  // Default tripwire limit = 3
  const defaultAnalysis = controller.getChunkBudgets();
  assertEqual(defaultAnalysis.totalChunks, 2, 'Two 16x16 chunks present');
  assertEqual(defaultAnalysis.limits.tripwires, 3, 'Default tripwire limit is 3');
  assertEqual(defaultAnalysis.violatingChunks.length, 1, 'One chunk violates default tripwire limit');

  const c0 = defaultAnalysis.chunks.find((c) => c.chunkX === 0 && c.chunkZ === 0);
  const c1 = defaultAnalysis.chunks.find((c) => c.chunkX === 1 && c.chunkZ === 0);
  assert(c0 !== undefined, 'Chunk (0, 0) present');
  assert(c1 !== undefined, 'Chunk (1, 0) present');

  assertEqual(c0!.tripwires, 4, 'Chunk (0, 0) tripwires count');
  assertEqual(c0!.dispensers, 1, 'Chunk (0, 0) dispensers count');
  assertEqual(c0!.hoppers, 1, 'Chunk (0, 0) hoppers count');
  assertEqual(c0!.pistons, 1, 'Chunk (0, 0) pistons count');
  assertEqual(c0!.observers, 1, 'Chunk (0, 0) observers count');
  assertEqual(c0!.containers, 3, 'Chunk (0, 0) containers count (dispenser + hopper + chest)');
  assert(
    c0!.violations.some((v) => v.includes('tripwires')),
    'Chunk (0, 0) records tripwires violation',
  );

  assertEqual(c1!.tripwires, 2, 'Chunk (1, 0) tripwires count');
  assertEqual(c1!.violations.length, 0, 'Chunk (1, 0) has no violations at default limit');

  // Raised tripwire limit = 5 -> 0 violations
  const relaxed = controller.getChunkBudgets({ tripwires: 5 });
  assertEqual(relaxed.limits.tripwires, 5, 'Custom tripwire limit = 5');
  assertEqual(relaxed.violatingChunks.length, 0, 'No violating chunks when tripwire limit raised to 5');

  // Lowered tripwire limit = 1 -> 2 violations
  const strict = controller.getChunkBudgets({ tripwires: 1 });
  assertEqual(strict.violatingChunks.length, 2, 'Both chunks violate when tripwire limit lowered to 1');

  // Fallback when store.session is absent
  const noSessionStore: IEditorSessionStore = {
    async query() {
      return {} as any;
    },
    async execute() {
      return { ok: true, success: true, value: undefined };
    },
    async undo() {
      return { ok: true, success: true, value: undefined };
    },
    async redo() {
      return { ok: true, success: true, value: undefined };
    },
    getSnapshot() {
      return { project: {} as any, revision: 0 };
    },
    subscribe() {
      return () => {};
    },
  };
  const fallbackController = new MaterialListController(noSessionStore, { active: false });
  const emptyAnalysis = fallbackController.getChunkBudgets({ tripwires: 4 });
  assertEqual(emptyAnalysis.totalChunks, 0, 'Fallback returns 0 chunks');
  assertEqual(emptyAnalysis.limits.tripwires, 4, 'Fallback respects custom limits');

  controller.dispose();
  fallbackController.dispose();
  console.log('  ✓ MaterialListController.getChunkBudgets passed');
}

console.log('--- Test 2: isWeightedPatternInput ---');
{
  assertEqual(isWeightedPatternInput('minecraft:stone'), false, 'Single namespaced block is not weighted pattern');
  assertEqual(isWeightedPatternInput('stone'), false, 'Single short block is not weighted pattern');
  assertEqual(isWeightedPatternInput('  oak_planks  '), false, 'Whitespace-padded single block is not weighted pattern');
  assertEqual(isWeightedPatternInput('60% stone, 40% cobblestone'), true, 'Percentage + comma pattern detected');
  assertEqual(isWeightedPatternInput('stone, cobblestone'), true, 'Comma-separated pattern detected');
  assertEqual(isWeightedPatternInput('100% minecraft:deepslate_bricks'), true, 'Percentage pattern detected');

  console.log('  ✓ isWeightedPatternInput passed');
}

console.log('All builder-ui-revamp tests passed.');
