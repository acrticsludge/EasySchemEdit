// apps/web/src/editor/guest-workspace.ts
// Pure helpers deciding what guest work is worth migrating into a cloud account on sign-in.

import type { WorkspaceProjectNode, CloudSchematicSummary } from '../client/projects-client.ts';

export const DEFAULT_GUEST_PROJECT_ID = 'guest-project-draft';
export const DEFAULT_GUEST_SCHEMATIC_ID = 'guest-schem-untitled';

export interface GuestWorkInput {
  projects: WorkspaceProjectNode[];
  bufferedSchematicIds: ReadonlySet<string>;
  activeSchematicId: string | null;
  activePlacementCount: number;
  activeIsDirty: boolean;
}

export interface GuestMigrationCandidate {
  project: WorkspaceProjectNode;
  schematic: CloudSchematicSummary;
}

/**
 * The empty default draft is a placeholder, not work. Unless it has a cached buffer,
 * or is the active document with real content or unsaved edits, it must not be
 * materialized as a cloud project on sign-in.
 */
export function isUntouchedDefaultDraft(
  projectId: string,
  schematicId: string,
  input: GuestWorkInput
): boolean {
  if (projectId !== DEFAULT_GUEST_PROJECT_ID || schematicId !== DEFAULT_GUEST_SCHEMATIC_ID) {
    return false;
  }
  const hasContent =
    input.bufferedSchematicIds.has(schematicId) ||
    (schematicId === input.activeSchematicId &&
      (input.activePlacementCount > 0 || input.activeIsDirty));
  return !hasContent;
}

/** Guest schematics worth migrating into the user's cloud account on sign-in. */
export function selectGuestSchematicsToMigrate(
  input: GuestWorkInput
): GuestMigrationCandidate[] {
  const candidates: GuestMigrationCandidate[] = [];
  for (const project of input.projects) {
    for (const schematic of project.schematics) {
      if (!isUntouchedDefaultDraft(project.id, schematic.id, input)) {
        candidates.push({ project, schematic });
      }
    }
  }
  return candidates;
}

export function hasGuestWork(input: GuestWorkInput): boolean {
  return selectGuestSchematicsToMigrate(input).length > 0;
}
