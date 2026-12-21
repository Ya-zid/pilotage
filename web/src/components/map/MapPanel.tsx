// The Map's side panel (a bottom sheet on the phone when a node is selected).
//  - NowPanel (nothing selected; under the map on a phone): the middle ("You're on") and what it's connected to,
//    strongest first, with the reason.
//  - NodePanel: one piece of work or chat: what it was, what came out of it, the fitting actions (Open session at the
//    block's turn, Resume, Open in claude.ai, Focus here, Use as context) and "Linked because" (GET /api/related/of).
// Esc closes the node panel (unless a dialog is open above it). Everything is plain text.
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ExternalLink, Focus, Plus, RotateCcw, Sparkles, X } from 'lucide-react';
import { useRelatedOf } from '../../api-extra';
import { useApp } from '../AppContext';
import { Button, ClampText, IconButton, Meta, Skeleton, Snippet, StatusIcon } from '../ui';
import { plural } from '../../util';
import type { RelatedChecking, RelatedLink, RelatedNode } from '../../types-related';
import { NodeDot, RelatedRow, When } from './bits';
import { KIND_LABEL, chatUrl, linkReason, sessionHref } from './model';

const SHOW = 8;

/** The guard's reason inside a sentence: "Paused by you" → "paused by you" (acronyms and numbers kept), no end dot. */
export const heldWhy = (r: string) => (/^[A-Z][a-z]/.test(r) ? r[0].toLowerCase() + r.slice(1) : r).replace(/[.\s]+$/, '');

/** One line about the AI link checks: off (word links only), held (paused by you, a usage limit…: the reason), catching
 *  up, or nothing at all when it's all checked. */
export function CheckingNote({ checking }: { checking: RelatedChecking }) {
  if (!checking.enabled)
    return (
      <p className="hint mp-check">
        <Sparkles size={13} /> AI checks are off: links found since stay unchecked (dashed), with the words they share. <Link to="/settings#ai">Settings</Link>
      </p>
    );
  if (checking.held)
    return (
      <p className="hint mp-check">
        <Sparkles size={13} /> AI checks are paused: {heldWhy(checking.held)}. Dashed links aren’t checked yet. <Link to="/settings#ai">Settings</Link>
      </p>
    );
  if (checking.pending > 0)
    return (
      <p className="hint mp-check">
        <Sparkles size={13} /> Checking {plural(checking.pending, 'link')} with AI; dashed ones aren’t checked yet.
      </p>
    );
  return null;
}

export function NowPanel({
  center,
  connected,
  linkCount,
  focusNode,
  selected,
  onSelect,
  onHover,
  phone,
}: {
  center: RelatedNode[];
  connected: { node: RelatedNode; link: RelatedLink | null }[];
  /** How many lines each node has on the map. */
  linkCount: Map<string, number>;
  focusNode: RelatedNode | null;
  selected: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  phone: boolean;
}) {
  const [all, setAll] = useState(false);
  const rows = all ? connected : connected.slice(0, SHOW);
  const here = new Set(center.map((n) => n.projectName).filter(Boolean));
  return (
    <aside className={`mp-panel mp-now${phone ? ' inline' : ''}`} aria-label={focusNode ? `Around ${focusNode.title}` : 'Now and what it is connected to'}>
      <section className="mp-group">
        <h2 className="mp-group-title">
          {focusNode ? 'Focused on' : 'You’re on'} <span className="count num">{center.length}</span>
        </h2>
        <div className="mp-rows">
          {center.map((n) => (
            <RelatedRow key={n.id} n={n} project={n.projectName} reason={linkCount.get(n.id) ? plural(linkCount.get(n.id)!, 'link') : 'Nothing linked yet'} onClick={() => onSelect(n.id)} onHover={onHover} active={selected === n.id} />
          ))}
        </div>
      </section>
      <section className="mp-group">
        <h2 className="mp-group-title">
          Connected <span className="count num">{connected.length}</span>
        </h2>
        {rows.length ? (
          <div className="mp-rows">
            {rows.map(({ node, link }) => (
              <RelatedRow
                key={node.id}
                n={node}
                project={node.projectName && !(here.size === 1 && here.has(node.projectName)) ? node.projectName : null}
                reason={link ? linkReason(link) : 'Linked through another piece of work'}
                onClick={() => onSelect(node.id)}
                onHover={onHover}
                active={selected === node.id}
              />
            ))}
          </div>
        ) : (
          <p className="mp-none">Nothing linked to it in this period yet.</p>
        )}
        {connected.length > SHOW && (
          <button type="button" className="mp-more" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show ${connected.length - SHOW} more`}
          </button>
        )}
      </section>
    </aside>
  );
}

export function NodePanel({
  node,
  focus,
  picked,
  canPick,
  onTogglePick,
  onFocus,
  onClose,
  onHover,
  grabFocus,
  phone,
}: {
  node: RelatedNode;
  focus: string | null;
  picked: boolean;
  canPick: boolean;
  onTogglePick: () => void;
  onFocus: (id: string) => void;
  onClose: () => void;
  onHover: (id: string | null) => void;
  grabFocus: boolean;
  phone: boolean;
}) {
  const { openNewSession } = useApp();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  const of = useRelatedOf({ id: node.id, limit: 15 });
  useEffect(() => {
    setAll(false);
    if (grabFocus) titleRef.current?.focus({ preventScroll: true });
  }, [node.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Esc closes the panel, unless a dialog (New session, the palette) is open on top of it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.overlay')) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select') && !t.closest('.mp-panel')) return; // the search box clears itself
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const n = of.data?.node && of.data.node.id === node.id ? of.data.node : node;
  const related = of.data?.related || [];
  const rows = all ? related : related.slice(0, SHOW);
  const open = sessionHref(n);
  const chat = chatUrl(n);
  return (
    <aside className={`mp-panel mp-node-panel${phone ? ' sheet' : ''}`} aria-label={`${KIND_LABEL[n.kind]}: ${n.title}`}>
      <div className="sheet-grab mp-grab" aria-hidden="true" />
      <div className="mp-panel-head">
        <span className="mp-kind">
          <NodeDot n={n} />
          {KIND_LABEL[n.kind]}
          {n.live && <span className="tone-green">· Running</span>}
        </span>
        <IconButton icon={<X />} label="Close" onClick={onClose} />
      </div>
      <h2 className="mp-title" ref={titleRef} tabIndex={-1}>
        {n.status && <StatusIcon status={n.status} size={15} />}
        <span>{n.title || 'Untitled'}</span>
      </h2>
      <Meta className="mp-meta" items={[n.projectName, <When key="w" n={n} />, n.kind === 'work' && n.sessionTitle && n.sessionTitle !== n.title ? <span key="s">in “{n.sessionTitle}”</span> : null]} />
      {n.summary ? (
        <ClampText lines={phone ? 3 : 4} className="mp-summary">
          {n.summary}
        </ClampText>
      ) : n.kind === 'work' && !n.digested ? (
        <p className="hint">Not summarized yet: the title is its first prompt.</p>
      ) : null}
      {(n.outcome || n.nextStep) && (
        <dl className="mp-facts">
          {n.outcome && (
            <>
              <dt>Outcome</dt>
              <dd>
                <Snippet text={n.outcome} lines={3} />
              </dd>
            </>
          )}
          {n.nextStep && (
            <>
              <dt>Next step</dt>
              <dd>
                <Snippet text={n.nextStep} lines={2} />
              </dd>
            </>
          )}
        </dl>
      )}
      <div className="mp-actions">
        {open && (
          <Link className="btn sm" to={open}>
            Open session
          </Link>
        )}
        {chat && (
          <a className="btn sm" href={chat} target="_blank" rel="noreferrer noopener">
            <ExternalLink /> Open in claude.ai
          </a>
        )}
        {n.kind === 'work' && n.sessionId && !n.live && (
          <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => openNewSession({ resumeId: n.sessionId, projectId: n.projectId || undefined })}>
            Resume
          </Button>
        )}
        {focus !== n.id && (
          <Button size="sm" variant="ghost" icon={<Focus />} onClick={() => onFocus(n.id)}>
            Focus here
          </Button>
        )}
      </div>
      <Button
        size="sm"
        variant={picked ? 'subtle' : 'secondary'}
        icon={picked ? <Check /> : <Plus />}
        className="mp-pickbtn"
        onClick={onTogglePick}
        disabled={!picked && !canPick}
        aria-pressed={picked}
        title={!picked && !canPick ? 'Five pieces at most' : 'Add it to the context of a new session'}
      >
        {picked ? 'Picked as context' : 'Use as context'}
      </Button>
      <section className="mp-group mp-linked" aria-busy={of.isLoading || undefined}>
        <h3 className="mp-group-title">
          Linked because {related.length > 0 && <span className="count num">{related.length}</span>}
        </h3>
        {of.isLoading ? (
          <div className="stack" aria-hidden="true">
            <Skeleton h={14} w="80%" />
            <Skeleton h={12} w="60%" />
            <Skeleton h={14} w="70%" />
          </div>
        ) : of.error ? (
          <p className="mp-none">Couldn’t load its links: {(of.error as Error).message}</p>
        ) : rows.length ? (
          <div className="mp-rows">
            {rows.map(({ node: m, link }) => (
              <RelatedRow key={m.id} n={m} project={m.projectName !== n.projectName ? m.projectName : null} reason={linkReason(link)} onClick={() => onFocus(m.id)} onHover={onHover} />
            ))}
          </div>
        ) : (
          <p className="mp-none">Nothing linked to it yet.</p>
        )}
        {related.length > SHOW && (
          <button type="button" className="mp-more" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show ${related.length - SHOW} more`}
          </button>
        )}
      </section>
    </aside>
  );
}
