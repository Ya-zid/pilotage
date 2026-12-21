// Small pieces shared by the Map and the Session page's "Related work" card: the project colour dot, a related-work row
// (title, why it's linked, when), and "New session with this context" (GET /api/related/brief → the New session dialog).
import React, { createContext, useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api';
import { relatedBrief } from '../../api-extra';
import { useApp } from '../AppContext';
import { useToast } from '../ui';
import { ago, fmtDateTime, plural, shortAgo } from '../../util';
import type { RelatedNode } from '../../types-related';
import { MAX_PICK, hueClass } from './model';
import './related.css';

/** The hues the Map gave the projects on screen (assignHues), so a dot in a list matches its node. */
export const HueContext = createContext<Map<string, number> | null>(null);

/** The node's mark: its project's hue; a circle for work, a rounded square for a claude.ai chat; a ring when running. */
export function NodeDot({ n, size = 10 }: { n: Pick<RelatedNode, 'kind' | 'projectColor' | 'projectId' | 'live'>; size?: number }) {
  const hues = useContext(HueContext);
  return <span className={`rw-dot ${hueClass(n, hues)} k-${n.kind}${n.live ? ' live' : ''}`} style={{ width: size, height: size }} aria-hidden="true" />;
}

/** "3 h ago" ("3h" with `short`, for rows), with the time span on hover. */
export function When({ n, short = false }: { n: Pick<RelatedNode, 'startAt' | 'endAt'>; short?: boolean }) {
  return (
    <span className="num" title={n.startAt && n.startAt !== n.endAt ? `${fmtDateTime(n.startAt)} → ${fmtDateTime(n.endAt)}` : fmtDateTime(n.endAt)}>
      {short ? shortAgo(n.endAt) : ago(n.endAt)}
    </span>
  );
}

/** One piece of related work: dot, title, a line under it (its project, then why it's linked: up to two lines, the
 *  reason is the point), when. A button
 *  (`onClick`), an app link (`to`) or claude.ai (`href`, new tab, no referrer). Titles and reasons are plain text. */
export function RelatedRow({
  n,
  reason,
  project,
  to,
  href,
  onClick,
  onHover,
  active = false,
  trail,
}: {
  n: RelatedNode;
  reason?: React.ReactNode;
  /** The project name on the second line (left out when it's the same project as where you are). */
  project?: string | null;
  to?: string | null;
  href?: string | null;
  onClick?: () => void;
  onHover?: (id: string | null) => void;
  active?: boolean;
  trail?: React.ReactNode;
}) {
  const body = (
    <>
      <span className="rw-row-lead">
        <NodeDot n={n} />
      </span>
      <span className="rw-row-body">
        <span className="rw-row-title">{n.title || 'Untitled'}</span>
        {(project || reason) && (
          <span className="rw-row-sub">
            {project && <span className="rw-row-proj">{project}</span>}
            {project && reason ? ' · ' : null}
            {reason}
          </span>
        )}
      </span>
      <span className="rw-row-at">{trail ?? (n.live ? <span className="tone-green">Running</span> : <When n={n} short />)}</span>
    </>
  );
  const hover = onHover ? { onMouseEnter: () => onHover(n.id), onMouseLeave: () => onHover(null), onFocus: () => onHover(n.id), onBlur: () => onHover(null) } : {};
  const cls = `rw-row${active ? ' on' : ''}`;
  if (href)
    return (
      <a className={cls} href={href} target="_blank" rel="noreferrer noopener" {...hover}>
        {body}
      </a>
    );
  if (to)
    return (
      <Link className={cls} to={to} {...hover}>
        {body}
      </Link>
    );
  return (
    <button type="button" className={cls} onClick={onClick} aria-current={active || undefined} {...hover}>
      {body}
    </button>
  );
}

/** Build the brief from these pieces of work (no AI call) and open New session with it; the session asks first.
 *  Pieces the server no longer knows (hidden, aged out) are left out by it (`dropped`): a toast says how many, and
 *  `onDropped` lets the tray forget them. `optional`: an id that may not be a piece of work (the Session page's own
 *  latest block: an old unsummarized one isn't); it is left out quietly, and on a 404 the brief is retried without it. */
export function useStartWithContext() {
  const { openNewSession } = useApp();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const start = async (ids: string[], opts: { fallbackProjectId?: string | null; optional?: string | null; onDropped?: (ids: string[]) => void } = {}) => {
    if (!ids.length || busy) return;
    const { fallbackProjectId, optional, onDropped } = opts;
    setBusy(true);
    try {
      const pick = ids.slice(0, MAX_PICK);
      const r = await relatedBrief(pick).catch((e) => {
        const rest = pick.filter((id) => id !== optional);
        if (e instanceof ApiError && e.status === 404 && optional && rest.length && rest.length < pick.length) return relatedBrief(rest);
        throw e;
      });
      const dropped = (r.dropped || []).filter((id) => id !== optional);
      if (dropped.length) {
        toast(`${plural(dropped.length, 'picked piece')} left out: no longer on the map`);
        onDropped?.(dropped);
      }
      openNewSession({ projectId: r.projectId || fallbackProjectId || undefined, prompt: r.prompt, aiPrompt: true });
    } catch (e) {
      toast(e instanceof ApiError && e.status === 404 ? 'None of these pieces of work is on the map any more' : `Couldn’t gather the context: ${(e as Error).message}`, true);
    } finally {
      setBusy(false);
    }
  };
  return { start, busy };
}
