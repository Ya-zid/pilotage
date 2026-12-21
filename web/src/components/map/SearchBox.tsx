// "Where did I already work on this?": the Map's search box (GET /api/related/search). Results drop down under it
// (↑ ↓ to move, Enter to pick, Esc to close); picking one focuses the map on it. Finds work blocks of every session
// and claude.ai chats, so it is also the way to find the chat or session to resume.
import React, { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useRelatedSearch } from '../../api-extra';
import { Spinner } from '../ui';
import type { RelatedNode } from '../../types-related';
import { NodeDot, When } from './bits';
import { KIND_LABEL } from './model';

export function SearchBox({ onPick }: { onPick: (n: RelatedNode) => void }) {
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => {
    const t = window.setTimeout(() => setDq(q.trim()), 200);
    return () => window.clearTimeout(t);
  }, [q]);
  const { data, isFetching, error } = useRelatedSearch(dq, 12);
  const results = dq.length >= 2 ? data?.results || [] : [];
  useEffect(() => setActive(0), [dq]);
  // a click anywhere else closes the list
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', off);
    return () => window.removeEventListener('pointerdown', off);
  }, [open]);

  const pick = (n: RelatedNode) => {
    onPick(n);
    setOpen(false);
    setQ('');
    setDq('');
  };
  const show = open && dq.length >= 2;
  return (
    <div className="input-wrap mp-search" ref={wrap}>
      <Search />
      <input
        className="input"
        type="search"
        placeholder="Find earlier work or a chat…"
        value={q}
        role="combobox"
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={show && results[active] ? `${listId}-${active}` : undefined}
        aria-label="Find earlier work or a claude.ai chat"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && results.length) {
            e.preventDefault();
            setOpen(true);
            setActive((i) => (i + 1) % results.length);
          } else if (e.key === 'ArrowUp' && results.length) {
            e.preventDefault();
            setActive((i) => (i - 1 + results.length) % results.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const r = results[active];
            if (show && r) pick(r.node);
          } else if (e.key === 'Escape') {
            if (show) {
              e.preventDefault();
              setOpen(false);
            } else if (q) {
              e.preventDefault();
              setQ('');
            }
          }
        }}
      />
      {dq.length >= 2 && isFetching && (
        <span className="mp-search-spin" aria-hidden="true">
          <Spinner size={13} />
        </span>
      )}
      {show && (
        <div className="mp-results" role="listbox" id={listId} aria-label="Earlier work and chats">
          {error ? (
            <div className="mp-results-none">Couldn’t search: {(error as Error).message}</div>
          ) : results.length ? (
            results.map((r, i) => (
              <div
                key={r.node.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`mp-result${i === active ? ' on' : ''}`}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pick(r.node)}
                onMouseEnter={() => setActive(i)}
              >
                <span className="rw-row-lead">
                  <NodeDot n={r.node} />
                </span>
                <span className="rw-row-body">
                  <span className="rw-row-title">{r.node.title || 'Untitled'}</span>
                  <span className="rw-row-sub">
                    <span className="rw-row-proj">{r.node.kind === 'chat' ? KIND_LABEL.chat : r.node.projectName || 'No project'}</span>
                    {r.snippet ? ` · ${r.snippet}` : null}
                  </span>
                </span>
                <span className="rw-row-at">
                  <When n={r.node} />
                </span>
              </div>
            ))
          ) : isFetching ? (
            <div className="mp-results-none">Searching…</div>
          ) : (
            <div className="mp-results-none">Nothing found for “{dq}”.</div>
          )}
        </div>
      )}
    </div>
  );
}
