'use client';

import { useState, useMemo, useLayoutEffect, useRef, useId, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Dialog, useScrollLock } from '@spawnforge/ui';
import { MoreVertical, FolderOpen, Edit, Trash2 } from 'lucide-react';
import { useDashboardScrollLock } from './useDashboardScrollLock';

interface ProjectCardProps {
  project: {
    id: string;
    name: string;
    thumbnail: string | null;
    entityCount: number;
    updatedAt: string;
  };
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, newName: string) => void;
  scrollRegion?: RefObject<HTMLElement | null>;
}

export function ProjectCard({ project, onOpen, onDelete, onRename, scrollRegion }: ProjectCardProps) {
  const [showMenu, setShowMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(project.name);
  const [showConfirm, setShowConfirm] = useState(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const projectNameId = useId();
  // Hold one owner across a menu-to-confirmation transition.
  useScrollLock(showMenu || showConfirm);
  useDashboardScrollLock(showMenu || showConfirm, scrollRegion);

  // Render outside the card/scrollport, then fit the real menu within
  // the visible dashboard. A fixed menu inside an overflow-hidden card would
  // still be clipped when the card is partially visible near an edge.
  useLayoutEffect(() => {
    const trigger = actionRef.current;
    const menu = menuRef.current;
    const region = trigger?.closest('main');
    if (!showMenu || !trigger || !menu) return;
    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const bounds = region?.getBoundingClientRect();
      const margin = 8;
      const left = Math.max(0, bounds?.width ? bounds.left : 0) + margin;
      const right = Math.min(window.innerWidth, bounds?.width ? bounds.right : window.innerWidth) - margin;
      const top = Math.max(0, bounds?.height ? bounds.top : 0) + margin;
      const bottom = Math.min(window.innerHeight, bounds?.height ? bounds.bottom : window.innerHeight) - margin;
      menu.style.maxWidth = `${Math.max(0, right - left)}px`;
      menu.style.maxHeight = `${Math.max(0, bottom - top)}px`;
      const size = menu.getBoundingClientRect();
      const below = anchor.bottom + margin;
      const above = anchor.top - margin - size.height;
      const preferredTop = below + size.height <= bottom ? below : above;
      const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
      menu.style.left = `${clamp(anchor.right - size.width, left, right - size.width)}px`;
      menu.style.top = `${clamp(preferredTop, top, bottom - size.height)}px`;
      menu.style.visibility = 'visible';
    };
    place();
    menu.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    region?.addEventListener('scroll', place);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (region) observer?.observe(region);
    observer?.observe(trigger);
    return () => {
      window.removeEventListener('resize', place);
      region?.removeEventListener('scroll', place);
      observer?.disconnect();
    };
  }, [showMenu]);

  const relativeTime = useMemo(() => {
    const then = new Date(project.updatedAt).getTime();
    // eslint-disable-next-line react-hooks/purity -- relative time inherently requires current time
    const diffMinutes = Math.round((Date.now() - then) / 60000);
    if (diffMinutes < 1) return 'just now';
    if (diffMinutes < 60) return `${diffMinutes}m ago`;
    const diffHours = Math.round(diffMinutes / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.round(diffHours / 24);
    if (diffDays < 30) return `${diffDays}d ago`;
    const diffMonths = Math.round(diffDays / 30);
    return `${diffMonths}mo ago`;
  }, [project.updatedAt]);

  const handleRename = () => {
    if (editValue.trim() && editValue !== project.name) {
      onRename(project.id, editValue.trim());
    }
    setEditing(false);
  };

  const closeMenu = () => {
    setShowMenu(false);
    actionRef.current?.focus({ preventScroll: true });
  };

  const closeConfirm = () => {
    setShowConfirm(false);
    actionRef.current?.focus({ preventScroll: true });
  };

  const handleDelete = () => {
    if (showConfirm) {
      // Restore the invoking trigger before the asynchronous deletion starts.
      closeConfirm();
      onDelete(project.id);
    } else {
      setShowConfirm(true);
    }
  };

  return (
    <div className="group relative overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 transition-all hover:border-blue-500">
      {/* Thumbnail */}
      <div
        className="h-[180px] cursor-pointer"
        onClick={() => onOpen(project.id)}
        style={{
          background: project.thumbnail
            ? `url(${project.thumbnail}) center/cover`
            : 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
        }}
      />

      {/* Info */}
      <div className="p-3">
        {/* Name */}
        {editing ? (
          <input
            type="text"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={handleRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleRename();
              if (e.key === 'Escape') {
                setEditValue(project.name);
                setEditing(false);
              }
            }}
            autoFocus
            className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-zinc-200 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        ) : (
          <h3 className="truncate text-sm font-semibold text-zinc-200">
            {project.name}
          </h3>
        )}

        {/* Metadata */}
        <div className="mt-2 flex items-center justify-between text-xs text-zinc-400">
          <span>{project.entityCount} entities</span>
          <span>{relativeTime}</span>
        </div>
      </div>

      {/* Menu button */}
      <div className="absolute right-2 top-2">
        <button
          ref={actionRef}
          data-project-action-id={project.id}
          aria-expanded={showMenu}
          aria-controls={showMenu ? menuId : undefined}
          onClick={() => setShowMenu(!showMenu)}
          aria-label={`Project actions for ${project.name}`}
          className="rounded bg-black/50 p-1.5 text-white opacity-0 transition-opacity hover:bg-black/70 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <MoreVertical size={16} />
        </button>

        {/* Dropdown menu */}
        {showMenu && createPortal(
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={closeMenu}
            />
            <div id={menuId} ref={menuRef} role="group" aria-label={`Actions for ${project.name}`} style={{ visibility: 'hidden' }}
              onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setShowMenu(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closeMenu();
                } else if (event.key === 'Tab') {
                  // This disclosure contains ordinary buttons, not ARIA menuitems.
                  // Its portal breaks natural document order. Traverse its controls
                  // explicitly and dismiss back to the trigger at either edge;
                  // another Tab/Shift+Tab then follows the dashboard's real order.
                  event.preventDefault();
                  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
                  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  const next = index + (event.shiftKey ? -1 : 1);
                  if (index < 0 || next < 0 || next >= buttons.length) closeMenu();
                  else {
                    const button = buttons[next];
                    button.focus({ preventScroll: true });
                    // A short viewport may need to scroll this action group,
                    // never the underlying project list, to reveal focus.
                    const group = event.currentTarget;
                    const item = button.getBoundingClientRect();
                    const bounds = group.getBoundingClientRect();
                    if (item.top < bounds.top) group.scrollTop += item.top - bounds.top;
                    else if (item.bottom > bounds.bottom) group.scrollTop += item.bottom - bounds.bottom;
                  }
                }
              }}
              className="fixed z-[41] w-40 overflow-y-auto overscroll-contain rounded-lg border border-zinc-700 bg-zinc-800 shadow-xl">
              <button
                onClick={() => {
                  setShowMenu(false);
                  onOpen(project.id);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-950"
              >
                <FolderOpen size={14} />
                Open
              </button>
              <button
                onClick={() => {
                  setShowMenu(false);
                  setEditing(true);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-950"
              >
                <Edit size={14} />
                Rename
              </button>
              <button
                onClick={() => {
                  // The menu action is about to unmount; let the shared dialog
                  // capture its still-connected trigger without scrolling the list.
                  actionRef.current?.focus({ preventScroll: true });
                  setShowMenu(false);
                  handleDelete();
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-400 hover:bg-zinc-950"
              >
                <Trash2 size={14} />
                Delete
              </button>
            </div>
          </>, document.body,
        )}
      </div>

      {/* A partially visible card must not clip the confirmation controls. */}
      {showConfirm && createPortal(
        <Dialog open={showConfirm} onClose={closeConfirm} title="Delete this project?"
          actions={<>
            <button type="button" onClick={closeConfirm} aria-describedby={projectNameId}
              className="rounded bg-gray-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-gray-700">Cancel</button>
            <button type="button" onClick={handleDelete} aria-describedby={projectNameId}
              className="rounded bg-red-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-red-700">Delete</button>
          </>}>
          <p id={projectNameId} className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
            {`Project name: ${project.name}`}
          </p>
        </Dialog>, document.body,
      )}
    </div>
  );
}
