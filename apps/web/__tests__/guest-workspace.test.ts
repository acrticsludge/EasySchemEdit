// apps/web/__tests__/guest-workspace.test.ts
// Tests for guest-workspace migration selection: the empty default draft must not
// be treated as guest work on sign-in, while real content still migrates.

import type { WorkspaceProjectNode, CloudSchematicSummary } from '../src/client/projects-client.ts';
import {
  DEFAULT_GUEST_PROJECT_ID,
  DEFAULT_GUEST_SCHEMATIC_ID,
  hasGuestWork,
  selectGuestSchematicsToMigrate,
  type GuestWorkInput,
} from '../src/editor/guest-workspace.ts';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function makeSchematic(projectId: string, id: string, name: string): CloudSchematicSummary {
  const now = new Date().toISOString();
  return {
    id,
    projectId,
    name,
    revision: 1,
    placementCount: 0,
    sizeBytes: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function makeProject(id: string, name: string, schematics: CloudSchematicSummary[]): WorkspaceProjectNode {
  const now = new Date().toISOString();
  return {
    id,
    name,
    revision: 1,
    placementCount: 0,
    sizeBytes: 0,
    createdAt: now,
    updatedAt: now,
    schematics,
  };
}

function defaultDraftProjects(): WorkspaceProjectNode[] {
  return [
    makeProject(DEFAULT_GUEST_PROJECT_ID, 'Draft Project', [
      makeSchematic(DEFAULT_GUEST_PROJECT_ID, DEFAULT_GUEST_SCHEMATIC_ID, 'untitled.schem'),
    ]),
  ];
}

function input(overrides: Partial<GuestWorkInput> = {}): GuestWorkInput {
  return {
    projects: defaultDraftProjects(),
    bufferedSchematicIds: new Set(),
    activeSchematicId: DEFAULT_GUEST_SCHEMATIC_ID,
    activePlacementCount: 0,
    activeIsDirty: false,
    ...overrides,
  };
}

function runTests() {
  console.log('Running guest workspace migration tests...');

  assert(!hasGuestWork(input()), 'untouched default draft is not guest work');
  assert(
    selectGuestSchematicsToMigrate(input()).length === 0,
    'untouched default draft yields no migration candidates'
  );

  assert(
    hasGuestWork(input({ bufferedSchematicIds: new Set([DEFAULT_GUEST_SCHEMATIC_ID]) })),
    'a cached buffer for the default draft is guest work'
  );

  assert(
    hasGuestWork(input({ activePlacementCount: 3 })),
    'the active default draft with placements is guest work'
  );

  assert(
    hasGuestWork(input({ activeIsDirty: true })),
    'the active default draft with unsaved edits is guest work'
  );

  const otherProject = makeProject('guest-project-build', 'Castle', [
    makeSchematic('guest-project-build', 'guest-schem-castle', 'castle.schem'),
  ]);
  const mixedInput = input({ projects: [...defaultDraftProjects(), otherProject] });
  const mixedCandidates = selectGuestSchematicsToMigrate(mixedInput);
  assert(mixedCandidates.length === 1, 'only the real project migrates alongside the default draft');
  assert(
    mixedCandidates[0].project.id === otherProject.id,
    'the default draft is excluded when other guest work exists'
  );

  assert(!hasGuestWork(input({ projects: [] })), 'an empty workspace is not guest work');

  console.log('✓ All guest workspace migration tests passed!');
}

runTests();
