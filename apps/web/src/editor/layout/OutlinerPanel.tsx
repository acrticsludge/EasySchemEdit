// apps/web/src/editor/layout/OutlinerPanel.tsx
// Left outliner dock panel: import groups (expand/collapse), placement rows with
// visibility/lock/conflict, multi-select, inline rename, drag + keyboard reorder,
// bulk actions and a right-click context menu. SUBSPEC-G §6.2, G1, G2.
// Precision-instrument styling; state reads through glyph/word plus color.

import React, { useState, useMemo, useRef } from 'react';
import type { EditorSessionStore } from '../session-store.ts';
import type { WorkspaceControllers } from './layout-bridge.ts';
import { Icon } from '../ui/index.ts';

export interface OutlinerPanelProps {
  store: EditorSessionStore;
  controllers?: WorkspaceControllers;
  onCollapse?: () => void;
  className?: string;
  onSelectPlacement?: (id: string | null) => void;
  selectedPlacementId?: string | null;
  /** Bumped by the shell when the session changes, so memoized rows recompute. */
  revision?: number;
}

const ACTION_LABELS: Record<string, string> = {
  duplicate: 'Duplicate',
  delete: 'Delete',
  bake: 'Bake',
  export: 'Select for Export',
  'set-origin': 'Edit Origin',
  focus: 'Focus',
  group: 'Group',
  ungroup: 'Ungroup',
  hide: 'Hide',
  show: 'Show',
  lock: 'Lock',
  unlock: 'Unlock',
};

export function OutlinerPanel({
  store,
  controllers,
  onCollapse,
  className = '',
  onSelectPlacement,
  selectedPlacementId: propSelectedId,
  revision = 0,
}: OutlinerPanelProps) {
  const [filterText, setFilterText] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const dragCounter = useRef(0);

  const snapshot = store.getSnapshot();
  const placements = snapshot.project?.placements ?? [];
  const importGroups = snapshot.project?.importGroups ?? [];
  const selectedPlacementId = propSelectedId !== undefined
    ? propSelectedId
    : (controllers?.inspector.context().selectedPlacementId ?? null);
  const multiSelected: string[] = useMemo(() => {
    const fromController = controllers?.outliner.selectedIds() ?? [];
    if (fromController.length > 0) return fromController;
    return selectedPlacementId ? [selectedPlacementId] : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controllers, revision, selectedPlacementId]);

  // Display order: highest precedence first (top wins).
  const displayPlacements = useMemo(() => {
    const order = controllers?.outliner.precedenceOrder();
    if (!order) return [...placements].reverse();
    const byId = new Map(placements.map((p) => [p.id, p]));
    return order.map((id) => byId.get(id)).filter(Boolean) as typeof placements;
  }, [placements, controllers, revision]);

  const filteredPlacements = useMemo(() => {
    if (!filterText.trim()) return displayPlacements;
    const lower = filterText.toLowerCase();
    return displayPlacements.filter(
      (p) => p.name.toLowerCase().includes(lower) || p.id.toLowerCase().includes(lower),
    );
  }, [displayPlacements, filterText]);

  const groupedIds = useMemo(() => new Set(importGroups.flatMap((g) => g.placementIds)), [importGroups]);
  const ungrouped = filteredPlacements.filter((p) => !groupedIds.has(p.id));

  const handleSelectPlacement = (e: React.MouseEvent, id: string) => {
    const mode = e.shiftKey ? 'range' : (e.ctrlKey || e.metaKey) ? 'toggle' : 'replace';
    if (controllers) {
      controllers.outliner.select(id, mode);
      const next = controllers.outliner.selectedIds();
      controllers.selectPlacement(next[0] ?? null);
      onSelectPlacement?.(next[0] ?? null);
    } else {
      onSelectPlacement?.(selectedPlacementId === id ? null : id);
    }
  };

  const handleToggleVisibility = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    void controllers?.togglePlacementVisibility(id);
  };

  const handleToggleLock = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    void controllers?.togglePlacementLock(id);
  };

  const beginRename = (id: string, current: string) => {
    setRenamingId(id);
    setRenameValue(current);
  };

  const commitRename = () => {
    if (renamingId && renameValue.trim()) {
      controllers?.outliner.rename(renamingId, renameValue.trim());
    }
    setRenamingId(null);
  };

  const handleRowKeyDown = (e: React.KeyboardEvent, id: string, name: string) => {
    if (e.key === 'F2') {
      e.preventDefault();
      beginRename(id, name);
      return;
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      controllers?.outliner.select(id, 'replace');
      if (e.key === 'ArrowUp') controllers?.outliner.moveSelectionUp();
      else controllers?.outliner.moveSelectionDown();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const first = filteredPlacements[0]?.id;
      const last = filteredPlacements[filteredPlacements.length - 1]?.id;
      if (first && last) {
        controllers?.outliner.select(first, 'replace');
        controllers?.outliner.select(last, 'range');
      }
    }
  };

  const handleDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    dragCounter.current = 0;
    setDropTarget(null);
    if (!dragId || dragId === targetId) {
      setDragId(null);
      return;
    }
    const order = controllers?.outliner.precedenceOrder() ?? [];
    const toIndex = order.indexOf(targetId);
    if (toIndex !== -1) controllers?.outliner.movePlacement(dragId, toIndex);
    setDragId(null);
  };

  const openMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!multiSelected.includes(id)) {
      controllers?.outliner.select(id, 'replace');
      controllers?.selectPlacement(id);
      onSelectPlacement?.(id);
    }
    // Render on the next frame so the menu is not immediately closed by the
    // click that opened it (the aside's onClick closes any open menu).
    requestAnimationFrame(() => setMenu({ id, x: e.clientX, y: e.clientY }));
  };

  const runAction = (action: string, id: string) => {
    const ids = multiSelected.length > 1 ? multiSelected : [id];
    controllers?.outliner.runContextAction(action, id);
    for (const extra of ids) {
      if (extra !== id) controllers?.outliner.runContextAction(action, extra);
    }
    setMenu(null);
  };

  const renderRow = (placement: (typeof placements)[number], index: number) => {
    const isSelected = selectedPlacementId === placement.id;
    const isMulti = multiSelected.includes(placement.id);
    const min = placement.volume?.bounds?.min ?? [0, 0, 0];
    const max = placement.volume?.bounds?.maxExclusive ?? [0, 0, 0];
    const w = Math.max(0, max[0] - min[0]);
    const h = Math.max(0, max[1] - min[1]);
    const d = Math.max(0, max[2] - min[2]);
    const conflict = controllers?.outliner.conflictOf(placement.id) ?? 'none';
    const isRenaming = renamingId === placement.id;
    const isDropTarget = dropTarget === placement.id && dragId !== placement.id;

    return (
      <div
        key={placement.id}
        role="treeitem"
        aria-selected={isMulti}
        aria-level={1}
        tabIndex={isSelected ? 0 : -1}
        draggable={!isRenaming}
        onDragStart={() => setDragId(placement.id)}
        onDragEnd={() => { setDragId(null); setDropTarget(null); dragCounter.current = 0; }}
        onDragEnter={() => setDropTarget(placement.id)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => handleDrop(e, placement.id)}
        onClick={(e) => handleSelectPlacement(e, placement.id)}
        onDoubleClick={() => beginRename(placement.id, placement.name)}
        onContextMenu={(e) => openMenu(e, placement.id)}
        onKeyDown={(e) => handleRowKeyDown(e, placement.id, placement.name)}
        title="Double-click to rename, right-click for actions, Alt+Up/Down reorders"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: '24px',
          padding: '0 8px',
          backgroundColor: isMulti ? 'var(--signal-wash)' : 'transparent',
          borderLeft: isMulti ? '1px solid var(--signal)' : '1px solid transparent',
          borderBottom: isDropTarget ? '2px solid var(--signal)' : '1px solid var(--line)',
          cursor: 'pointer',
          opacity: placement.visible ? 1 : 0.5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
          <span style={{ ...numericStyle, color: 'var(--text-faint)', width: '16px', textAlign: 'right' }}>
            {index + 1}
          </span>

          <button
            type="button"
            onClick={(e) => handleToggleVisibility(e, placement.id)}
            title={placement.visible ? 'Hide Placement' : 'Show Placement'}
            aria-label={placement.visible ? 'Hide Placement' : 'Show Placement'}
            style={{ ...iconButtonStyle, color: placement.visible ? 'var(--text-dim)' : 'var(--text-faint)' }}
          >
            <Icon name={placement.visible ? 'eye' : 'eyeOff'} size={16} />
          </button>

          <button
            type="button"
            onClick={(e) => handleToggleLock(e, placement.id)}
            title={placement.locked ? 'Unlock Placement' : 'Lock Placement'}
            aria-label={placement.locked ? 'Unlock Placement' : 'Lock Placement'}
            style={{ ...iconButtonStyle, color: placement.locked ? 'var(--warn)' : 'var(--text-faint)' }}
          >
            <Icon name={placement.locked ? 'lock' : 'unlock'} size={16} />
          </button>

          {isRenaming ? (
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setRenamingId(null);
              }}
              onClick={(e) => e.stopPropagation()}
              style={renameInputStyle}
            />
          ) : (
            <span
              style={{
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                fontWeight: isMulti ? 600 : 400,
                color: 'var(--text)',
              }}
              title={placement.name}
            >
              {placement.name}
            </span>
          )}

          {conflict !== 'none' && conflict !== 'clean' && (
            <span
              title={conflict === 'state' ? 'Overlapping blocks with different states' : 'Overlapping blocks with the same state'}
              aria-label={conflict === 'state' ? 'State conflict' : 'Same-state overlap'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                color: conflict === 'state' ? 'var(--danger)' : 'var(--warn)',
                flexShrink: 0,
              }}
            >
              <Icon name="conflict" size={12} />
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          <span style={{ ...numericStyle, color: 'var(--text-dim)', marginRight: '4px' }}>
            {w} x {h} x {d}
          </span>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); controllers?.outliner.runContextAction('duplicate', placement.id); }}
            title="Duplicate Side-by-Side"
            aria-label="Duplicate Side-by-Side"
            disabled={placement.locked}
            style={{ ...iconButtonStyle, color: 'var(--text-dim)', opacity: placement.locked ? 0.3 : 0.7 }}
          >
            <Icon name="duplicate" size={16} />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); controllers?.outliner.runContextAction('delete', placement.id); }}
            title="Delete Placement"
            aria-label="Delete Placement"
            disabled={placement.locked}
            style={{ ...iconButtonStyle, color: 'var(--danger)', opacity: placement.locked ? 0.3 : 0.7 }}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <aside
      className={`editor-outliner-panel ${className}`}
      aria-label="Hierarchy Outliner"
      onClick={() => setMenu(null)}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        backgroundColor: 'var(--ink-850)',
        borderRight: '1px solid var(--line)',
        color: 'var(--text)',
        fontSize: '12px',
        overflow: 'hidden',
        userSelect: 'none',
        position: 'relative',
      }}
    >
      {/* Panel Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: '30px',
          padding: '0 12px',
          borderBottom: '1px solid var(--line)',
          backgroundColor: 'var(--ink-850)',
          boxShadow: 'inset 0 -2px 0 var(--ink-900)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={panelTitleStyle}>OUTLINER</span>
          <span
            style={{
              fontSize: '11px',
              padding: '2px 8px',
              backgroundColor: 'var(--ink-800)',
              border: '1px solid var(--line)',
              color: 'var(--text-dim)',
            }}
            title="Precedence: top placements override lower placements when overlapping"
          >
            Top wins
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              title="Collapse Outliner"
              aria-label="Collapse Outliner"
              style={iconButtonStyle}
            >
              <Icon name="chevronLeft" size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Search / Filter Box */}
      <div style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
        <input
          type="text"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter placements..."
          aria-label="Filter placements"
          style={{
            width: '100%',
            height: '26px',
            padding: '0 8px',
            backgroundColor: 'var(--ink-900)',
            border: '1px solid var(--line)',
            color: 'var(--text)',
            fontSize: '12px',
          }}
        />
      </div>

      {/* Groups + Placements */}
      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }} role="tree" aria-label="Placements" aria-multiselectable="true">
        {filteredPlacements.length === 0 ? (
          <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-dim)' }}>
            {placements.length === 0
              ? 'No placements yet. Import a schematic (.schem / .litematic) to begin.'
              : 'No matching placements found.'}
          </div>
        ) : (
          <>
            {importGroups.map((group) => {
              const expanded = expandedGroups.has(group.id);
              const groupRows = group.placementIds
                .map((pid) => filteredPlacements.find((p) => p.id === pid))
                .filter(Boolean) as typeof placements;
              if (groupRows.length === 0) return null;
              return (
                <div key={group.id}>
                  <div
                    role="treeitem"
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedGroups((prev) => {
                        const next = new Set(prev);
                        if (expanded) next.delete(group.id);
                        else next.add(group.id);
                        return next;
                      })
                    }
                    style={groupHeaderStyle}
                  >
                    <span style={{ display: 'inline-flex', color: 'var(--text-dim)' }}>
                      <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
                    </span>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {group.name}
                    </span>
                    <span style={{ ...numericStyle, color: 'var(--text-faint)', marginLeft: 'auto' }}>
                      {group.placementIds.length}
                    </span>
                  </div>
                  {expanded && groupRows.map((p) => renderRow(p, displayPlacements.indexOf(p)))}
                </div>
              );
            })}
            {ungrouped.map((p) => renderRow(p, displayPlacements.indexOf(p)))}
          </>
        )}
      </div>

      {/* Context Menu */}
      {menu && (
        <div
          role="menu"
          aria-label="Placement actions"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: Math.min(menu.x, window.innerWidth - 190),
            top: Math.min(menu.y, window.innerHeight - 340),
            width: '180px',
            backgroundColor: 'var(--ink-800)',
            border: '1px solid var(--line-strong)',
            boxShadow: '0 8px 24px rgba(0,0,0,.5)',
            zIndex: 1000,
            padding: '4px 0',
          }}
        >
          <div style={{ padding: '4px 12px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '.1em', color: 'var(--text-faint)' }}>
            {multiSelected.length > 1 ? `${multiSelected.length} selected` : 'Placement'}
          </div>
          {(controllers?.outliner.contextMenuActions(menu.id) ?? []).map(({ action, enabled }) => (
            <button
              key={action}
              role="menuitem"
              type="button"
              disabled={!enabled}
              onClick={() => runAction(action, menu.id)}
              style={{
                display: 'flex',
                width: '100%',
                alignItems: 'center',
                padding: '6px 12px',
                background: 'transparent',
                border: 'none',
                color: enabled ? (action === 'delete' ? 'var(--danger)' : 'var(--text)') : 'var(--text-faint)',
                cursor: enabled ? 'pointer' : 'not-allowed',
                fontSize: '12px',
                textAlign: 'left',
              }}
            >
              {ACTION_LABELS[action] ?? action}
            </button>
          ))}
        </div>
      )}

      {/* Panel Footer */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: '24px',
          padding: '0 8px',
          borderTop: '1px solid var(--line)',
          fontSize: '11px',
          color: 'var(--text-faint)',
          backgroundColor: 'var(--ink-900)',
        }}
      >
        <span>
          <span style={numericStyle}>{placements.length}</span> {placements.length === 1 ? 'placement' : 'placements'}
        </span>
        {multiSelected.length > 0 && (
          <span>
            <span style={numericStyle}>{multiSelected.length}</span> selected
          </span>
        )}
      </div>
    </aside>
  );
}

const numericStyle: React.CSSProperties = {
  fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', 'Roboto Mono', monospace",
  fontVariantNumeric: 'tabular-nums',
  fontSize: '12px',
  color: 'var(--text)',
};

const panelTitleStyle: React.CSSProperties = {
  fontSize: '10px',
  fontWeight: 600,
  letterSpacing: '0.1em',
  textTransform: 'uppercase',
  color: 'var(--text-faint)',
};

const iconButtonStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '24px',
  minHeight: '24px',
  padding: 0,
  background: 'transparent',
  border: 'none',
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

const groupHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  height: '24px',
  padding: '0 8px',
  borderBottom: '1px solid var(--line)',
  backgroundColor: 'var(--ink-900)',
  cursor: 'pointer',
  fontSize: '11px',
};

const renameInputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: '20px',
  padding: '0 4px',
  backgroundColor: 'var(--ink-900)',
  border: '1px solid var(--signal)',
  color: 'var(--text)',
  fontSize: '12px',
};
