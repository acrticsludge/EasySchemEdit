// apps/web/src/editor/layout/Toolbar.tsx
// Top workspace toolbar: tool selector, undo/redo, file operations, and viewport overlay toggles.
// Precision-instrument chrome (SPEC.ui-precision-instrument.md §4).

import React, { useState } from 'react';
import type { EditorSessionStore } from '../session-store.ts';
import type { WorkspaceControllers } from './layout-bridge.ts';
import type { AuthUser } from '../../client/auth-client.ts';
import { Icon, type IconName } from '../ui/index.ts';

export interface BrushToolConfig {
  radius: number;
  shape: 'sphere' | 'cylinder' | 'cube' | 'flatten' | 'smooth';
  pattern?: string;
  replaceAirOnly?: boolean;
}

export interface ToolbarProps {
  store: EditorSessionStore;
  controllers?: WorkspaceControllers;
  onImport?: () => void;
  onExport?: () => void;
  onBake?: () => void;
  onSave?: () => void;
  onOpenProjects?: () => void;
  onOpenMcpHub?: () => void;
  onOpenShapes?: () => void;
  ySliceEnabled?: boolean;
  ySliceMin?: number;
  ySliceMax?: number;
  onToggleYSlice?: () => void;
  onChangeYSlice?: (minY: number, maxY: number) => void;
  symmetryMode?: 'off' | 'x' | 'z' | 'xz';
  onCycleSymmetry?: () => void;
  brushConfig?: BrushToolConfig;
  onChangeBrushConfig?: (next: BrushToolConfig) => void;
  activeBlockId?: string;
  onChangeActiveBlockId?: (blockId: string) => void;
  mcpLiveSyncActive?: boolean;
  isDirty?: boolean;
  isSaving?: boolean;
  authUser?: AuthUser | null;
  onSignIn?: () => void;
  onSignOut?: () => void;
  activeOverlays?: {
    chunk?: boolean;
    section?: boolean;
    block?: boolean;
    conflicts?: boolean;
  };
  onToggleOverlay?: (overlay: 'chunk' | 'section' | 'block' | 'conflicts') => void;
  className?: string;
}

type ToolGlyphName = IconName | 'pencil' | 'brush' | 'eyedropper' | 'ruler' | 'shapes';

interface ToolDefinition {
  id: string;
  label: string;
  shortcut?: string;
  icon: ToolGlyphName;
  category: 'pointer' | 'voxel' | 'measure';
}

const TOOLS: ToolDefinition[] = [
  { id: 'select', label: 'Select', shortcut: '1', icon: 'select', category: 'pointer' },
  { id: 'move', label: 'Move', shortcut: 'W', icon: 'move', category: 'pointer' },
  { id: 'pencil', label: 'Pencil', shortcut: 'B', icon: 'pencil', category: 'voxel' },
  { id: 'brush', label: 'Brush', shortcut: 'U', icon: 'brush', category: 'voxel' },
  { id: 'eyedropper', label: 'Eyedropper', shortcut: 'P', icon: 'eyedropper', category: 'voxel' },
  { id: 'ruler', label: 'Ruler', shortcut: 'M', icon: 'ruler', category: 'measure' },
];

export function Toolbar({
  store,
  controllers,
  onImport,
  onExport,
  onBake,
  onSave,
  onOpenProjects,
  onOpenMcpHub,
  onOpenShapes,
  ySliceEnabled = false,
  ySliceMin = -64,
  ySliceMax = 320,
  onToggleYSlice,
  onChangeYSlice,
  symmetryMode = 'off',
  onCycleSymmetry,
  brushConfig,
  onChangeBrushConfig,
  activeBlockId,
  onChangeActiveBlockId,
  mcpLiveSyncActive = false,
  isDirty = false,
  isSaving = false,
  authUser,
  onSignIn,
  onSignOut,
  activeOverlays = { chunk: false, section: false, block: false, conflicts: true },
  onToggleOverlay,
  className = '',
}: ToolbarProps) {
  const [brushPopoverOpen, setBrushPopoverOpen] = useState(false);
  const snapshot = store.getSnapshot();
  const selectedTool = snapshot.selectedTool;
  const canUndo = snapshot.canUndo;
  const canRedo = snapshot.canRedo;
  const projectName = snapshot.project?.name || 'Untitled Schematic';

  const handleSelectTool = (toolId: string) => {
    const nextTool = toolId === 'move' && selectedTool === toolId ? 'select' : toolId;
    store.setSelectedTool(nextTool);
    controllers?.statusBar.setToolMode(nextTool);
  };

  const handleUndo = () => {
    if (canUndo) void store.undo();
  };

  const handleRedo = () => {
    if (canRedo) void store.redo();
  };

  return (
    <header
      className={`editor-toolbar ${className}`}
      role="toolbar"
      aria-label="Editor Toolbar"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        height: '44px',
        backgroundColor: 'var(--ink-850)',
        borderBottom: '1px solid var(--line-strong)',
        color: 'var(--text)',
        fontSize: '12px',
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      <style>{`
        .editor-toolbar { gap: var(--space-2); padding: 0 var(--space-2); }
        .editor-toolbar .etb-group,
        .editor-toolbar .etb-brand,
        .editor-toolbar .etb-auth { gap: var(--space-2); }
        .editor-toolbar .etb-brand { margin-right: var(--space-1); }
        .editor-toolbar .etb-tools { gap: var(--space-0h); padding: var(--space-1); }
        .editor-toolbar .etb-tool-button { padding: var(--space-1) var(--space-2); }
        .editor-toolbar .etb-separator {
          width: 1px;
          height: 18px;
          background-color: var(--line-strong);
          margin: 0 var(--space-1);
          flex-shrink: 0;
        }
        .editor-toolbar .etb-file-icon { display: none; }
        .editor-toolbar .etb-overlays-label {
          font-size: 10px;
          color: var(--text-faint);
          letter-spacing: 0.1em;
          text-transform: uppercase;
        }
        @media (max-width: 1279px) {
          .editor-toolbar { gap: 4px; padding: 0 8px; }
          .editor-toolbar .etb-group,
          .editor-toolbar .etb-brand,
          .editor-toolbar .etb-auth { gap: 4px; }
          .editor-toolbar .etb-brand { margin-right: 0; }
          .editor-toolbar .etb-tools { gap: 2px; padding: 2px; }
          .editor-toolbar .etb-separator { margin: 0; }
          .editor-toolbar .etb-file-icon { display: inline-flex; }
          .editor-toolbar .etb-label,
          .editor-toolbar .etb-overlays-label { display: none; }
          .editor-toolbar .etb-tool-button { padding: 4px; }
        }
      `}</style>

      {/* Left: Brand / Project Title & File Operations */}
      <div className="etb-group etb-group-left" style={{ display: 'flex', alignItems: 'center' }}>
        <div className="etb-brand" style={{ display: 'flex', alignItems: 'center' }}>
          <span
            style={{
              fontWeight: 600,
              letterSpacing: '0.02em',
              color: 'var(--text)',
              fontSize: '13px',
            }}
          >
            EasySchemEdit
          </span>
          <span
            style={{
              color: 'var(--text-dim)',
              maxWidth: '160px',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={projectName}
          >
            / {projectName}{isDirty ? ' *' : ''}
          </span>
        </div>

        <div className="etb-separator" />

        {/* Undo / Redo */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            style={{
              ...iconButtonStyle,
              color: canUndo ? 'var(--text)' : 'var(--text-faint)',
              cursor: canUndo ? 'pointer' : 'default',
            }}
          >
            <Icon name="undo" size={16} />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
            aria-label="Redo"
            style={{
              ...iconButtonStyle,
              color: canRedo ? 'var(--text)' : 'var(--text-faint)',
              cursor: canRedo ? 'pointer' : 'default',
            }}
          >
            <Icon name="redo" size={16} />
          </button>
        </div>

        <div className="etb-separator" />

        {/* File actions share a neutral style with a clear --ink-700 hover */}
        {onImport && (
          <FileActionButton icon="import" onClick={onImport} aria-label="Import Schematic" title="Import Schematic (.schem / .litematic)">
            Import
          </FileActionButton>
        )}
        {onExport && (
          <FileActionButton icon="export" onClick={onExport} aria-label="Export Schematic" title="Export Schematic (Ctrl+E)">
            Export
          </FileActionButton>
        )}
        {onBake && (
          <FileActionButton icon="bake" onClick={onBake} aria-label="Bake Placements into World" title="Bake Placements into World">
            Bake
          </FileActionButton>
        )}
        {onSave && (
          <FileActionButton icon="save" onClick={onSave} disabled={isSaving} aria-label="Save Project" title="Save Project (Ctrl+S)">
            {isSaving ? 'Saving...' : 'Save'}
          </FileActionButton>
        )}
        {onOpenProjects && (
          <FileActionButton icon="projects" onClick={onOpenProjects} aria-label="Saved Cloud Projects" title="Saved Cloud Projects">
            Projects
          </FileActionButton>
        )}
      </div>

      {/* Center: Tools Selector + Builder Controls */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          position: 'relative',
          minWidth: 0,
        }}
      >
        <div
          className="etb-tools"
          style={{
            display: 'flex',
            alignItems: 'center',
            backgroundColor: 'var(--ink-900)',
            border: '1px solid var(--line-strong)',
          }}
        >
          {TOOLS.map((tool) => {
            const isActive = selectedTool === tool.id;
            const ariaLabel = tool.category === 'pointer' ? `${tool.label} Placement` : tool.label;
            const titleText =
              tool.category === 'pointer'
                ? `${tool.label} Placement${tool.shortcut ? ` (${tool.shortcut})` : ''}`
                : `${tool.label}${tool.shortcut ? ` (${tool.shortcut})` : ''}`;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => handleSelectTool(tool.id)}
                className="etb-tool-button"
                aria-label={ariaLabel}
                title={titleText}
                aria-pressed={isActive}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  height: '24px',
                  background: isActive ? 'var(--signal-wash)' : 'transparent',
                  border: '1px solid',
                  borderColor: isActive ? 'var(--signal)' : 'transparent',
                  color: isActive ? 'var(--signal)' : 'var(--text-dim)',
                  cursor: 'pointer',
                  fontSize: '12px',
                  fontWeight: isActive ? 600 : 400,
                  borderRadius: '0',
                  transition: 'background-color 0.12s ease-out, border-color 0.12s ease-out, color 0.12s ease-out',
                }}
              >
                <ToolGlyph name={tool.icon} size={15} />
                <span className="etb-label">{tool.label}</span>
              </button>
            );
          })}
        </div>

        {/* Active block pill for Pencil / Eyedropper */}
        {activeBlockId !== undefined && (selectedTool === 'pencil' || selectedTool === 'eyedropper') && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 6px',
              backgroundColor: 'var(--ink-900)',
              border: '1px solid var(--line-strong)',
              height: '28px',
            }}
            title="Active block for Pencil / Eyedropper"
          >
            <span style={{ fontSize: '10px', color: 'var(--text-faint)', textTransform: 'uppercase' }}>Blk:</span>
            {onChangeActiveBlockId ? (
              <input
                type="text"
                aria-label="Active Block ID"
                value={activeBlockId}
                onChange={(e) => onChangeActiveBlockId(e.target.value)}
                style={{
                  width: '108px',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--signal)',
                  fontSize: '11px',
                  fontFamily: 'monospace',
                  outline: 'none',
                }}
              />
            ) : (
              <span style={{ color: 'var(--signal)', fontSize: '11px', fontFamily: 'monospace' }}>{activeBlockId}</span>
            )}
          </div>
        )}

        {/* Brush inline toggle + popover */}
        {selectedTool === 'brush' && brushConfig && onChangeBrushConfig && (
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setBrushPopoverOpen((prev) => !prev)}
              aria-expanded={brushPopoverOpen}
              aria-label="Brush Settings"
              title="Configure Brush shape, radius, and pattern"
              style={{
                ...neutralButtonStyle,
                height: '28px',
                padding: '0 8px',
                fontSize: '11px',
                borderColor: brushPopoverOpen ? 'var(--signal)' : 'var(--line-strong)',
                color: brushPopoverOpen ? 'var(--signal)' : 'var(--text)',
                gap: '4px',
              }}
            >
              <span>r={brushConfig.radius}</span>
              <span style={{ color: 'var(--text-dim)' }}>{brushConfig.shape}</span>
              <span style={{ fontSize: '9px' }}>{brushPopoverOpen ? '▲' : '▼'}</span>
            </button>

            {brushPopoverOpen && (
              <div
                role="dialog"
                aria-label="Brush Configuration"
                style={{
                  position: 'absolute',
                  top: '34px',
                  left: 0,
                  width: '240px',
                  padding: '10px',
                  backgroundColor: 'var(--ink-850)',
                  border: '1px solid var(--line-strong)',
                  boxShadow: '0 10px 24px rgba(0, 0, 0, 0.65)',
                  zIndex: 1200,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  fontSize: '11px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontWeight: 600, color: 'var(--text)' }}>Brush Settings</span>
                  <button
                    type="button"
                    onClick={() => setBrushPopoverOpen(false)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--text-faint)',
                      cursor: 'pointer',
                      fontSize: '12px',
                      padding: 0,
                    }}
                  >
                    ✕
                  </button>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: 'var(--text-dim)' }}>
                  <span>Shape</span>
                  <select
                    value={brushConfig.shape}
                    onChange={(e) =>
                      onChangeBrushConfig({
                        ...brushConfig,
                        shape: e.target.value as BrushToolConfig['shape'],
                      })
                    }
                    style={compactInputStyle}
                  >
                    <option value="sphere">Sphere</option>
                    <option value="cylinder">Cylinder</option>
                    <option value="cube">Cube</option>
                    <option value="flatten">Flatten</option>
                    <option value="smooth">Smooth</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: 'var(--text-dim)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>Radius</span>
                    <span style={{ color: 'var(--signal)', fontFamily: 'monospace' }}>{brushConfig.radius}</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={16}
                    step={1}
                    value={brushConfig.radius}
                    onChange={(e) =>
                      onChangeBrushConfig({
                        ...brushConfig,
                        radius: Math.max(1, Math.min(16, Number(e.target.value) || 1)),
                      })
                    }
                    style={{ width: '100%', accentColor: 'var(--signal)' }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: 'var(--text-dim)' }}>
                  <span>Block / Pattern</span>
                  <input
                    type="text"
                    placeholder="stone or 60% stone, 40% cobble"
                    value={brushConfig.pattern ?? ''}
                    onChange={(e) =>
                      onChangeBrushConfig({
                        ...brushConfig,
                        pattern: e.target.value,
                      })
                    }
                    style={{ ...compactInputStyle, fontFamily: 'monospace' }}
                  />
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-dim)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(brushConfig.replaceAirOnly)}
                    onChange={(e) =>
                      onChangeBrushConfig({
                        ...brushConfig,
                        replaceAirOnly: e.target.checked,
                      })
                    }
                    style={{ accentColor: 'var(--signal)' }}
                  />
                  <span>Replace air only</span>
                </label>
              </div>
            )}
          </div>
        )}

        {/* Shapes Modal Trigger */}
        {onOpenShapes && (
          <button
            type="button"
            onClick={onOpenShapes}
            aria-label="Open Shape Builder"
            title="Generate 3D Shapes (Box, Sphere, Cylinder, Arch, Torus...)"
            style={{
              ...neutralButtonStyle,
              height: '28px',
              padding: '0 8px',
              fontSize: '11px',
              gap: '4px',
            }}
          >
            <ToolGlyph name="shapes" size={14} />
            <span className="etb-label">Shapes</span>
          </button>
        )}

        {/* Symmetry Mode Toggle */}
        {onCycleSymmetry && (
          <button
            type="button"
            onClick={onCycleSymmetry}
            aria-label="Cycle Symmetry Mode"
            aria-pressed={symmetryMode !== 'off'}
            title={`Mirror Symmetry: ${symmetryMode.toUpperCase()} (Click to cycle Off / X / Z / XZ)`}
            style={{
              ...neutralButtonStyle,
              height: '28px',
              padding: '0 8px',
              fontSize: '11px',
              backgroundColor: symmetryMode !== 'off' ? 'var(--signal-wash)' : 'var(--ink-800)',
              borderColor: symmetryMode !== 'off' ? 'var(--signal)' : 'var(--line-strong)',
              color: symmetryMode !== 'off' ? 'var(--signal)' : 'var(--text-dim)',
            }}
          >
            Sym: {symmetryMode.toUpperCase()}
          </button>
        )}

        {/* Y-Slice Toggle & Inline Range */}
        {onToggleYSlice && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
            <button
              type="button"
              onClick={onToggleYSlice}
              aria-label="Toggle Y-Slice"
              aria-pressed={ySliceEnabled}
              title="Toggle horizontal Y-Slice layer view"
              style={{
                ...neutralButtonStyle,
                height: '28px',
                padding: '0 8px',
                fontSize: '11px',
                backgroundColor: ySliceEnabled ? 'color-mix(in srgb, var(--ok) 15%, transparent)' : 'var(--ink-800)',
                borderColor: ySliceEnabled ? 'var(--ok)' : 'var(--line-strong)',
                color: ySliceEnabled ? 'var(--ok)' : 'var(--text-dim)',
              }}
            >
              Y-Slice
            </button>
            {ySliceEnabled && onChangeYSlice && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '2px',
                  backgroundColor: 'var(--ink-900)',
                  border: '1px solid var(--ok)',
                  padding: '0 4px',
                  height: '28px',
                }}
              >
                <input
                  type="number"
                  aria-label="Y-Slice Min"
                  title="Min Y"
                  value={ySliceMin}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) onChangeYSlice(v, Math.max(v, ySliceMax));
                  }}
                  style={yInputStyle}
                />
                <span style={{ color: 'var(--text-faint)', fontSize: '10px' }}>..</span>
                <input
                  type="number"
                  aria-label="Y-Slice Max"
                  title="Max Y"
                  value={ySliceMax}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) onChangeYSlice(Math.min(ySliceMin, v), v);
                  }}
                  style={yInputStyle}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: Viewport Overlays Toggles, MCP bridge, auth */}
      <div className="etb-group etb-group-right" style={{ display: 'flex', alignItems: 'center' }}>
        <span className="etb-overlays-label">Overlays:</span>
        <OverlayToggle
          label="Chunk"
          active={Boolean(activeOverlays.chunk)}
          onClick={() => onToggleOverlay?.('chunk')}
        />
        <OverlayToggle
          label="Section"
          active={Boolean(activeOverlays.section)}
          onClick={() => onToggleOverlay?.('section')}
        />
        <OverlayToggle
          label="Block"
          active={Boolean(activeOverlays.block)}
          onClick={() => onToggleOverlay?.('block')}
        />
        <OverlayToggle
          label="Conflicts"
          active={Boolean(activeOverlays.conflicts)}
          onClick={() => onToggleOverlay?.('conflicts')}
          marker="danger"
        />

        {onOpenMcpHub && (
          <button
            type="button"
            onClick={onOpenMcpHub}
            aria-label="AI and MCP Hub"
            style={{
              ...neutralButtonStyle,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              fontSize: '11px',
            }}
            title="Account MCP Hub & AI Builder (Cursor, Claude, Antigravity, Windsurf)"
          >
            <Icon name="agent" size={14} />
            <span>AI / MCP</span>
            {mcpLiveSyncActive && (
              <span
                title="Live sync active"
                style={{
                  display: 'inline-block',
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: 'var(--ok)',
                }}
              />
            )}
          </button>
        )}

        <div className="etb-separator" />

        {/* User Auth Info / Actions */}
        {authUser ? (
          <div className="etb-auth" style={{ display: 'flex', alignItems: 'center' }}>
            <span
              style={{
                fontSize: '11px',
                color: 'var(--text-dim)',
                maxWidth: '120px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={`Logged in as ${authUser.username}`}
            >
              {authUser.username}
            </span>
            {onSignOut && (
              <button
                type="button"
                onClick={onSignOut}
                style={{ ...neutralButtonStyle, padding: '3px 7px', fontSize: '11px', color: 'var(--text-dim)' }}
                title="Sign Out"
              >
                Sign Out
              </button>
            )}
          </div>
        ) : (
          onSignIn && (
            <button
              type="button"
              onClick={onSignIn}
              style={{ ...neutralButtonStyle, padding: '3px 8px', fontSize: '11px' }}
              title="Sign in to save and open cloud projects"
            >
              Sign In
            </button>
          )
        )}
      </div>
    </header>
  );
}

function FileActionButton({
  children,
  icon,
  style,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      {...rest}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        ...fileActionStyle,
        backgroundColor: hovered ? 'var(--ink-700)' : 'transparent',
        ...style,
      }}
    >
      <span className="etb-file-icon"><Icon name={icon} size={14} /></span>
      <span className="etb-label">{children}</span>
    </button>
  );
}

function OverlayToggle({
  label,
  active,
  onClick,
  marker = 'signal',
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  marker?: 'signal' | 'danger';
}) {
  const activeColor = marker === 'danger' ? 'var(--danger)' : 'var(--signal)';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      style={{
        padding: '3px 7px',
        fontSize: '11px',
        background: active && marker === 'signal' ? 'var(--signal-wash)' : 'transparent',
        border: '1px solid',
        borderColor: active ? activeColor : 'var(--line)',
        color: active ? activeColor : 'var(--text-dim)',
        cursor: 'pointer',
        borderRadius: '0',
        transition: 'color 0.12s ease-out, border-color 0.12s ease-out, background-color 0.12s ease-out',
      }}
    >
      {label}
    </button>
  );
}

const iconButtonStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  padding: 0,
  background: 'transparent',
  border: '1px solid transparent',
  color: 'var(--text)',
  cursor: 'pointer',
  borderRadius: '0',
};

const fileActionStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 8px',
  border: '1px solid var(--line)',
  color: 'var(--text)',
  fontSize: '12px',
  cursor: 'pointer',
  borderRadius: '0',
  transition: 'background-color 0.12s ease-out',
};

function ToolGlyph({ name, size = 16 }: { name: ToolGlyphName; size?: number }) {
  if (name !== 'pencil' && name !== 'brush' && name !== 'eyedropper' && name !== 'ruler' && name !== 'shapes') {
    return <Icon name={name} size={size} />;
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === 'pencil' && (
        <>
          <path d="M11.2 2.3a1.6 1.6 0 0 1 2.3 2.3L5.2 12.9l-2.9.8.8-2.9z" />
          <path d="M9.8 3.7l2.5 2.5" />
        </>
      )}
      {name === 'brush' && (
        <>
          <path d="M13.5 2.5 7.5 8.5" />
          <path d="M6.5 9.5c-1.5-.3-2.9.6-3.2 2.1-.2.9-.7 1.4-1.3 1.9 1.6.4 3.6.2 4.9-1.1.8-.8.9-2.1-.4-2.9z" />
        </>
      )}
      {name === 'eyedropper' && (
        <>
          <path d="m11.5 2.5 2 2-1.8 1.8-2-2z" />
          <path d="M8.7 4.3 11.7 7.3" />
          <path d="m10 6.5-5.6 5.6-1.9.9.9-1.9L9 5.5" />
        </>
      )}
      {name === 'ruler' && (
        <>
          <path d="M2.5 10.5 10.5 2.5l3 3-8 8z" />
          <path d="M5.5 7.5l1.3 1.3M7.5 5.5l1.3 1.3M9.5 3.5l1.3 1.3" />
        </>
      )}
      {name === 'shapes' && (
        <>
          <circle cx="5.5" cy="5.5" r="3" />
          <rect x="8.5" y="8" width="5" height="5" />
          <path d="M4 13.5 6.5 9l2.5 4.5z" />
        </>
      )}
    </svg>
  );
}

const compactInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '4px 6px',
  backgroundColor: 'var(--ink-900)',
  border: '1px solid var(--line-strong)',
  color: 'var(--text)',
  fontSize: '11px',
  outline: 'none',
};

const yInputStyle: React.CSSProperties = {
  width: '42px',
  padding: '2px 4px',
  backgroundColor: 'transparent',
  border: 'none',
  color: 'var(--ok)',
  fontSize: '11px',
  fontFamily: 'monospace',
  textAlign: 'center',
  outline: 'none',
};

const neutralButtonStyle: React.CSSProperties = {
  ...fileActionStyle,
  backgroundColor: 'var(--ink-800)',
  borderColor: 'var(--line-strong)',
};
