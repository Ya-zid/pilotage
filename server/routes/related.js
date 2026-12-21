// Related work: what is connected to what you're doing now, and where you already worked on something.
// Logic: server/related.js (corpus, links, views, search, brief) and server/ai/links.js (AI checks of the links).
// Contract: docs/API-RELATED.md. Read-only GETs, for any paired device (phones too) or the CLI key; one POST (look),
// which may queue an AI check behind the usage guard (a GET never spends AI: SECURITY.md).
//   GET /api/related?focus=<id>&days=7|30|90|365|0&project=<projectId>   { nodes, links, center, focus, checking, at }
//   GET /api/related/of?id=<id>&limit=15  |  ?session=<sessionId>         { node?, related: [{ node, link }] }
//   GET /api/related/search?q=<text>&limit=20                             { results: [{ node, snippet, score }] }
//   GET /api/related/brief?ids=<id>,<id>…  (1–5)                          { prompt, projectId, dropped }
//   POST /api/related/look {id}   the owner is looking at it: check its unchecked links soon  { queued }
// The corpus is memoized on a signature of the index, digests and chats (RelatedIndex); answers are memo-cached
// per query until the next broadcast. AI verdicts arrive with the 'ai-data' broadcast (engine 'changed', kind 'links').
import { RelatedIndex, DAY_CHOICES, parseNodeId, isSessionId, relatedGraph, relatedOf, searchRelated, relatedBrief, topFiles } from '../related.js';
import { LinkChecker } from '../ai/links.js';

const PROJECT_ID = /^[a-f0-9]{10}$/;

export default function ({ route, ctx }) {
  const { index, registry, store, ai, views, live, json, fail, cached, log } = ctx;
  const related = new RelatedIndex({
    index,
    registry,
    store,
    ai,
    chats: () => (ctx.chats ? ctx.chats.forRelated() : []), // routes/chats.js loads first (alphabetical order)
    sessionTitle: (meta) => views.sessionTitle(meta, null),
  });
  const liveIds = () => new Set((live.liveOnly?.() || []).map((x) => x.sessionId).filter(Boolean));
  const checker = new LinkChecker({ ai, related, liveIds });
  ai.links = checker; // engine.tick schedules the automatic checks
  ctx.related = related;

  const corpus = () => {
    const c = related.get();
    if (c.ms > 300) log.info(`related: ${c.nodes.length} nodes, ${c.links.size} links built in ${c.ms} ms`);
    return c;
  };
  const verdicts = () => checker.state;
  const intParam = (url, name, def, max) => {
    const raw = url.searchParams.get(name);
    if (raw == null || raw === '') return def;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : NaN;
  };
  /** A node id from a query parameter: 400 when it isn't one, 404 when no such piece of work. */
  const nodeParam = (c, res, raw, what = 'id') => {
    if (!parseNodeId(raw)) return fail(res, 400, `Invalid ${what}`), null;
    if (!c.byId.has(raw)) return fail(res, 404, 'No such piece of work'), null;
    return raw;
  };

  route('GET', '/api/related', async (req, res, { url }) => {
    const rawDays = url.searchParams.get('days');
    const days = rawDays == null || rawDays === '' ? 90 : Number(rawDays);
    if (!DAY_CHOICES.includes(days)) return fail(res, 400, `days must be one of ${DAY_CHOICES.join(', ')} (0 = all time)`);
    const projectId = url.searchParams.get('project') || null;
    if (projectId && !PROJECT_ID.test(projectId)) return fail(res, 400, 'Invalid project id');
    if (projectId && !registry.byId(projectId)) return fail(res, 404, 'Project not found');
    const rawFocus = url.searchParams.get('focus') || null;
    const c = corpus();
    const focus = rawFocus ? nodeParam(c, res, rawFocus, 'focus') : null;
    if (rawFocus && !focus) return;
    const out = cached(`related:${days}:${projectId || ''}:${focus || ''}`, () => {
      const now = Date.now();
      const g = relatedGraph(c, { focus, days, projectId, now, liveIds: liveIds(), verdicts: verdicts() });
      return { ...g, checking: checker.status(c, now), at: now };
    });
    json(res, out);
  });

  route('GET', '/api/related/of', async (req, res, { url }) => {
    const limit = intParam(url, 'limit', 15, 50);
    if (Number.isNaN(limit)) return fail(res, 400, 'limit must be a whole number from 1');
    const c = corpus();
    const rawId = url.searchParams.get('id');
    const session = url.searchParams.get('session');
    if (rawId) {
      const id = nodeParam(c, res, rawId);
      if (!id) return;
      return json(res, cached(`related-of:${id}:${limit}`, () => relatedOf(c, { id, limit, liveIds: liveIds(), verdicts: verdicts() })));
    }
    if (!session) return fail(res, 400, 'id or session is required');
    if (!isSessionId(session)) return fail(res, 400, 'Invalid session id');
    if (!index.get(session)) return fail(res, 404, 'Session not found');
    json(res, cached(`related-of-s:${session}:${limit}`, () => relatedOf(c, { sessionId: session, limit, liveIds: liveIds(), verdicts: verdicts() })));
  });

  route('GET', '/api/related/search', async (req, res, { url }) => {
    const q = String(url.searchParams.get('q') || '').trim();
    if (q.length < 2) return fail(res, 400, 'q needs at least 2 characters');
    if (q.length > 200) return fail(res, 400, 'q is too long (200 characters at most)');
    const limit = intParam(url, 'limit', 20, 50);
    if (Number.isNaN(limit)) return fail(res, 400, 'limit must be a whole number from 1');
    const c = corpus();
    json(res, searchRelated(c, q, { limit, liveIds: liveIds() }));
  });

  route('GET', '/api/related/brief', async (req, res, { url }) => {
    const raw = String(url.searchParams.get('ids') || '');
    const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
    if (!ids.length || ids.length > 5) return fail(res, 400, 'ids: 1 to 5 node ids, comma-separated');
    if (!ids.every((id) => parseNodeId(id))) return fail(res, 400, 'Invalid id');
    const c = corpus();
    if (!ids.some((id) => c.byId.has(id))) return fail(res, 404, 'No such piece of work'); // some gone: `dropped`
    json(res, relatedBrief(c, ids, { files: (sid) => topFiles(index.get(sid)) }));
  });

  // The panel opened or the map focused this piece of work: its links without a verdict (older work too) get one soon.
  // A POST, so a cross-site navigation can't spend AI (SameSite=Lax lets top-level GETs carry the cookie).
  route('POST', '/api/related/look', async (req, res, { body }) => {
    const raw = body && typeof body.id === 'string' ? body.id : '';
    if (!parseNodeId(raw)) return fail(res, 400, 'Invalid id');
    const c = corpus();
    if (!c.byId.has(raw)) return fail(res, 404, 'No such piece of work');
    let queued = false;
    try {
      queued = checker.look(raw);
    } catch (e) {
      log.warn('related: look failed', e.message);
    }
    json(res, { queued });
  });
}
