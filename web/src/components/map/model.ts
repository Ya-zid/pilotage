// The Map's vocabulary and helpers over related work (types: src/types-related.ts, contract: docs/API-RELATED.md).
import type { RelatedLink, RelatedNode, RelatedResponse } from '../../types-related';

/** Period choices (GET /api/related?days=). 0 = all time. */
export const PERIODS = [
  { value: '7', label: '7 d', title: 'Last 7 days' },
  { value: '30', label: '30 d', title: 'Last 30 days' },
  { value: '90', label: '90 d', title: 'Last 90 days' },
  { value: '365', label: '1 y', title: 'Last 12 months' },
  { value: '0', label: 'All', title: 'All time' },
] as const;
export type Period = (typeof PERIODS)[number]['value'];

/** At most this many pieces of work go into one "New session with this context" (the brief route takes 1–5 ids). */
export const MAX_PICK = 5;

export const KIND_LABEL: Record<RelatedNode['kind'], string> = { work: 'Work', chat: 'claude.ai chat' };

/** Node ids as the server checks them (docs/API-RELATED.md): `b:<sessionId>:<turn>` and `c:<chat id>`. Anything else
 *  in the URL is ignored. */
export const isNodeId = (s: string | null | undefined): s is string => !!s && (/^b:[\w.-]{8,160}:\d{1,6}$/.test(s) || /^c:[A-Za-z0-9-]{8,64}$/.test(s));

const slot = (c: unknown) => (typeof c === 'number' && Number.isFinite(c) ? Math.abs(Math.trunc(c)) % 8 : null);

/** The colour class of a node: its project's hue (0..7; from `hues` when the view assigned one), or neutral when it
 *  has no project. */
export function hueClass(n: Pick<RelatedNode, 'projectColor' | 'projectId'>, hues?: Map<string, number> | null) {
  const c = n.projectId && hues?.has(n.projectId) ? hues.get(n.projectId)! : slot(n.projectColor);
  return c === null ? 'pc-none' : `pc-${c}`;
}

/** Eight hues for the projects of one view, distinct while there are eight or fewer: each project keeps the server's
 *  stable index (projectColor) unless another project on screen already has it (the middle's projects choose first,
 *  then the projects with the most nodes); those take the next free hue. Deterministic for a given view. */
export function assignHues(nodes: Pick<RelatedNode, 'id' | 'projectId' | 'projectColor'>[], center: string[] = []) {
  const count = new Map<string, number>();
  const pref = new Map<string, number | null>();
  for (const n of nodes) {
    if (!n.projectId) continue;
    count.set(n.projectId, (count.get(n.projectId) || 0) + 1);
    if (!pref.has(n.projectId)) pref.set(n.projectId, slot(n.projectColor));
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const first = [...new Set(center.map((id) => byId.get(id)?.projectId).filter((p): p is string => !!p))];
  const rest = [...count.keys()].filter((p) => !first.includes(p)).sort((a, b) => (count.get(b) || 0) - (count.get(a) || 0) || (a < b ? -1 : a > b ? 1 : 0));
  const order = [...first, ...rest];
  const out = new Map<string, number>();
  const used = new Set<number>();
  // first every project whose own hue is still free, then the others take the next free one
  for (const p of order) {
    const c = pref.get(p) ?? null;
    if (c !== null && !used.has(c)) {
      used.add(c);
      out.set(p, c);
    }
  }
  for (const p of order) {
    if (out.has(p)) continue;
    let c = pref.get(p) ?? 0;
    if (used.size < 8) while (used.has(c)) c = (c + 1) % 8;
    used.add(c);
    out.set(p, c);
  }
  return out;
}

/** Older work fades: full until 2 days old, about 0.7 at 3 weeks, 0.4 from about 7 months. */
export function ageOpacity(t: number, now = Date.now()) {
  const days = Math.max(0, (now - t) / 86_400_000);
  if (days <= 2) return 1;
  return Math.max(0.4, 1 - Math.log10(days / 2) * 0.3);
}

/** The words for why two pieces of work are linked. The server's reason when it has one; otherwise from the kind. */
export function linkReason(l: RelatedLink) {
  if (l.reason?.trim()) return l.reason.trim();
  if (l.kind === 'continued') return 'Same session, the next stretch of work';
  if (l.kind === 'fork') return 'Forked from it';
  if (l.kind === 'files' && l.files?.length) return `Both edited ${l.files.join(', ')}`;
  if (l.kind === 'mention') return 'The chat names its project';
  return 'Similar words';
}

/** "Checked by AI" / "Same session" / "Not checked yet: shared words": how sure the link is, in a few words. */
export function linkSureness(l: RelatedLink) {
  if (l.kind === 'continued') return 'Same session';
  if (l.kind === 'fork') return 'Fork';
  return l.confirmed ? 'Checked by AI' : 'Not checked by AI yet';
}

export const otherEnd = (l: RelatedLink, id: string) => (l.source === id ? l.target : l.source);

/** Each node's links, strongest first. */
export function neighbours(links: RelatedLink[]) {
  const m = new Map<string, RelatedLink[]>();
  for (const l of links) {
    for (const id of [l.source, l.target]) {
      if (!m.has(id)) m.set(id, []);
      m.get(id)!.push(l);
    }
  }
  for (const list of m.values()) list.sort((a, b) => b.weight - a.weight);
  return m;
}

/** What the middle is connected to: every other node with its strongest link to a middle node, strongest first. */
export function connectedToCenter(data: Pick<RelatedResponse, 'nodes' | 'links' | 'center'>) {
  const center = new Set(data.center);
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const best = new Map<string, RelatedLink>();
  for (const l of data.links) {
    const inS = center.has(l.source);
    const inT = center.has(l.target);
    if (inS === inT) continue;
    const other = inS ? l.target : l.source;
    const b = best.get(other);
    if (!b || l.weight > b.weight) best.set(other, l);
  }
  const out: { node: RelatedNode; link: RelatedLink | null }[] = [];
  for (const [id, link] of best) {
    const node = byId.get(id);
    if (node) out.push({ node, link });
  }
  out.sort((a, b) => (b.link?.weight || 0) - (a.link?.weight || 0) || b.node.endAt - a.node.endAt);
  // nodes only linked through a neighbour come last, newest first
  const seen = new Set([...center, ...best.keys()]);
  const rest = data.nodes.filter((n) => !seen.has(n.id)).sort((a, b) => b.endAt - a.endAt);
  return [...out, ...rest.map((node) => ({ node, link: null }))];
}

/** Where a node opens in Pilotage: its session at the block's first turn. Chats open in claude.ai (`n.url`). */
export function sessionHref(n: Pick<RelatedNode, 'sessionId' | 'turn'>) {
  if (!n.sessionId) return null;
  return `/sessions/${encodeURIComponent(n.sessionId)}${typeof n.turn === 'number' ? `?turn=${n.turn}` : ''}`;
}

/** Only https://claude.ai/… links are opened (the url comes from an imported export). */
export const chatUrl = (n: Pick<RelatedNode, 'kind' | 'url'>) => (n.kind === 'chat' && n.url && /^https:\/\/claude\.ai\//.test(n.url) ? n.url : null);
