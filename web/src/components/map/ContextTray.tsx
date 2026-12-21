// The context tray at the bottom of the Map: the pieces of work picked with "Use as context" (≤ 5), each with its ✕
// (a row that scrolls sideways on a phone), and one action, "New session with this context" (GET /api/related/brief →
// the New session dialog, prefilled; the session asks first). Picks the server no longer knows leave the tray.
import React from 'react';
import { Play, X } from 'lucide-react';
import { Button, IconButton } from '../ui';
import type { RelatedNode } from '../../types-related';
import { NodeDot, useStartWithContext } from './bits';
import { MAX_PICK } from './model';

export function ContextTray({ picked, onRemove, onClear }: { picked: RelatedNode[]; onRemove: (id: string) => void; onClear: () => void }) {
  const { start, busy } = useStartWithContext();
  if (!picked.length) return null;
  return (
    <div className="mp-tray" role="region" aria-label="Context for a new session">
      <ul className="mp-tray-items">
        {picked.map((n) => (
          <li key={n.id} className="mp-tray-chip" title={n.title}>
            <NodeDot n={n} size={8} />
            <span className="truncate">{n.title}</span>
            <button type="button" className="mp-tray-x" aria-label={`Remove “${n.title}”`} onClick={() => onRemove(n.id)}>
              <X size={13} />
            </button>
          </li>
        ))}
      </ul>
      <span className="mp-tray-count num" aria-live="polite">
        {picked.length}/{MAX_PICK} picked
      </span>
      <Button variant="accent" size="sm" icon={<Play />} loading={busy} onClick={() => start(picked.map((n) => n.id), { onDropped: (ids) => ids.forEach(onRemove) })} aria-label="New session with this context">
        <span className="mp-tray-long">New session with this context</span>
        <span className="mp-tray-short">New session</span>
      </Button>
      <IconButton icon={<X />} label="Clear the context" onClick={onClear} className="mp-tray-clear" />
    </div>
  );
}
