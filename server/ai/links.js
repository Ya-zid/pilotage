// AI check of related-work links. server/related.js proposes links from shared words, files and sessions; words alone
// also link "map" in a Map redesign to a personal-data map. This asks the model, a batch of pairs at a time, whether
// each pair is really related and for a one-line reason the owner reads. Contract: docs/API-RELATED.md.
//
// - Jobs of kind 'links' in the engine's queue (ai/engine.js): the same guard (AI on, automatic summaries on, not
//   paused, usage and call caps), PILOTAGE_NO_AI, providers through callAI (purpose 'links', the digest model).
// - engine.tick schedules them once digests and briefs are caught up, before the scout: ≤ PER_TICK jobs of ≤ BATCH
//   pairs, ≤ PER_DAY automatic jobs a day. Pairs of the "now" nodes first, then pairs with an end inside the automatic
//   window (Settings → AI → the last N days), newest first. Older pairs are never checked automatically.
// - Verdicts: ai.state.links = { "<idA>|<idB>": { h, ok, reason, at, model } } (sorted ids; h = hash of both texts,
//   so a pair is checked again when a digest changes; an undigested block keeps its hash until its digest arrives).
//   A pair the model skips twice for the same texts is left unconfirmed. Entries whose session, block or chat is gone
//   are pruned.
import { callAI as providerCallAI } from './providers.js';
import { classifyFailure } from './engine.js';
import { clip, oneLine, redact, hash, isoDay, dejargon, log } from '../util.js';
import { userName } from '../profile.js';
import { checkText, pairHash, parseNodeId } from '../related.js';

const DAY = 86400e3;
export const BATCH = 20;
/**
 * Stored verdicts carry this version. 2: answers are matched to pairs by the two piece numbers the model repeats, not
 * by position (on real data the model sometimes answered a pair with its neighbour's reasoning). Verdicts of another
 * version are dropped at start and asked again.
 */
export const VERDICT_V = 2;
/** A piece number from the batch's input (n3): meaningless outside that call. */
const PIECE_REF = /\bn\d{1,3}\b/; // lower case: "N95" is a real name; a stored reason starting "N11 …" was capitalised by us
export const PER_TICK = 4;
export const PER_DAY = 40;
/** Checks asked for by looking at a piece of work (focus, its panel): older work included, at most this many a day. */
export const LOOK_PER_DAY = 30;
/** At most this many look jobs wait in the queue at once. */
export const LOOK_QUEUED = 3;
/** A look job that waited longer than this is dropped when it comes up: it was about what the owner looked at then. */
export const LOOK_STALE = 10 * 60e3;
/** A verdict on a pair that is no longer a link is kept this long (links come and go as digests change). */
export const UNLINKED_KEEP = 14 * 86400e3;
const FAIL_PAUSE = 30 * 60e3;
const MAX_MISS = 2;
const NOW_WINDOW = 2 * DAY;

export const LINKS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    links: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          i: { type: 'integer', description: 'the pair number' },
          a: { type: 'string', description: 'the first piece of the pair, as written in the pair line (e.g. n3)' },
          b: { type: 'string', description: 'the second piece of the pair, as written in the pair line (e.g. n7)' },
          related: { type: 'boolean' },
          reason: { type: 'string', description: 'max 70 characters, plain words' },
        },
        required: ['i', 'a', 'b', 'related', 'reason'],
      },
    },
  },
  required: ['links'],
};

export function linksInstruction(name = userName()) {
  return [
    `You check the links on a map of ${name}'s work. Each piece of work on stdin is a stretch of a coding session (its title, topic, summary and outcome, or its first prompts when it has no summary yet) or a claude.ai chat. A search on shared words proposed the pairs; many are right, some are not.`,
    'Two pieces are related when someone picking up one would want to see the other: the same feature, bug, product, client, document, place or service; or one prepares, continues, tests or reuses the other.',
    'Not related: they only share a common word (data, map, page, test, usage, design, client), a tool or library used for different things, the same project with unrelated tasks, or a word used in two senses.',
    `For every pair give i (its number), a and b (its two pieces exactly as written in its line, e.g. n3 and n7), related (true or false) and reason: at most 70 characters, plain words, for ${name} to read on a phone, about these two pieces only (reread both before answering). When related, say what connects them, e.g. "Both about the SMS reminder retries" or "The chat planned the checkout built here". When not, say what differs. Never write "the user", "${name}" or "Claude", and never refer to a piece by its number (n3): say what it is. Answer every pair, in order.`,
  ].join('\n');
}

/** A model's reason, made safe to show: one line, no secrets, no internal words, ≤ 70 characters. '' when unusable. */
export function cleanReason(s, name = userName()) {
  let r = dejargon(redact(oneLine(s)))
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
  if (!r) return '';
  const who = name ? new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i') : null;
  if (/\bthe user\b|\bclaude\b|\bpair\b|\bblock\b/i.test(r) || PIECE_REF.test(r) || (who && who.test(r))) return '';
  r = r.charAt(0).toUpperCase() + r.slice(1);
  return clip(r, 70);
}

/** The piece numbers of a batch (n1, n2, … in order of first appearance), as buildLinksInput writes them. */
export function pieceLabels(pairs) {
  const label = new Map();
  for (const p of pairs) for (const id of [p.a, p.b]) if (!label.has(id)) label.set(id, `n${label.size + 1}`);
  return label;
}

/** The model's input for a batch: each piece of work once (n1, n2, …), then the pairs by number. */
export function buildLinksInput(corpus, pairs, now = Date.now()) {
  const label = pieceLabels(pairs);
  const lines = [`Today is ${isoDay(now)}.`, '', 'Pieces of work:'];
  const nodeLine = (n) => {
    const when = n.endAt ? isoDay(n.endAt) : '?';
    const where = n.kind === 'chat' ? `claude.ai chat${n.projectName ? `, mentions ${n.projectName}` : ''}` : `project ${n.projectName || '?'}${n.digested ? '' : ', not summarized yet'}`;
    return `(${where}, ${when}) ${clip(oneLine(checkText(n)), 600)}`;
  };
  for (const [id, l] of label) lines.push(`${l} ${nodeLine(corpus.byId.get(id))}`);
  lines.push('', 'Pairs (i: one – other):');
  pairs.forEach((p, i) => lines.push(`${i + 1}: ${label.get(p.a)} – ${label.get(p.b)}`));
  return lines.join('\n');
}

export class LinkChecker {
  /** ai: the AIEngine; related: a RelatedIndex (server/related.js); liveIds: () => Set of running session ids. */
  constructor({ ai, related, liveIds = () => new Set(), callAI = providerCallAI }) {
    this.ai = ai;
    this.related = related;
    this.liveIds = liveIds;
    this.callAI = callAI;
    this.inFlight = new Map(); // job id -> pair keys
    this.failedAt = 0;
    // verdicts stored by an earlier way of reading the answers: asked again
    for (const [k, v] of Object.entries(this.state)) {
      if (!v || v.v !== VERDICT_V) delete this.state[k];
      else if (v.reason && (PIECE_REF.test(v.reason) || /^N\d{1,3}\b/.test(v.reason))) v.reason = ''; // "n11 asks…": the words reason is shown instead
    }
  }

  get state() {
    if (!this.ai.state.links || typeof this.ai.state.links !== 'object' || Array.isArray(this.ai.state.links)) this.ai.state.links = {};
    return this.ai.state.links;
  }

  get enabled() {
    const s = this.ai.settings || {};
    return process.env.PILOTAGE_NO_AI !== '1' && !!s.enabled && !!s.autoDigest;
  }

  windowStart(now) {
    return typeof this.ai.windowStart === 'function' ? this.ai.windowStart(now) : now - 30 * DAY;
  }

  /** Does this pair need a (new) verdict? */
  due(corpus, p) {
    if (p.certain) return false;
    const v = this.state[p.key];
    const h = pairHash(corpus, p);
    if (v && typeof v.ok === 'boolean' && v.h === h) return false;
    if (v && v.missH === h && (v.miss || 0) >= MAX_MISS) return false;
    return true;
  }

  /** The pairs an automatic check would cover, in the order they'd be checked. */
  pending(corpus, now = Date.now()) {
    const since = this.windowStart(now);
    const live = this.liveIds();
    const isNow = (n) => n.kind === 'work' && ((n._latest && live.has(n.sessionId)) || n.endAt >= now - NOW_WINDOW);
    const out = [];
    for (const p of corpus.links.values()) {
      if (p.certain) continue;
      const A = corpus.byId.get(p.a);
      const B = corpus.byId.get(p.b);
      const end = Math.max(A.endAt, B.endAt);
      if (end < since || !this.due(corpus, p)) continue;
      out.push({ p, now: isNow(A) || isNow(B), end });
    }
    out.sort((x, y) => y.now - x.now || y.end - x.end || (x.p.key < y.p.key ? -1 : 1));
    return out;
  }

  /** For GET /api/related: { enabled, pending, checked }. */
  status(corpus, now = Date.now()) {
    let checked = 0;
    for (const p of corpus.links.values()) {
      if (p.certain) continue;
      const v = this.state[p.key];
      if (v && typeof v.ok === 'boolean' && v.h === pairHash(corpus, p)) checked++;
    }
    const out = { enabled: this.enabled, pending: this.enabled ? this.pending(corpus, now).length : 0, checked };
    const held = this.held();
    if (out.enabled && held) out.held = held;
    return out;
  }

  /** Why AI work can't start right now (Pause, usage limits, call caps, a provider pause), or null. */
  held() {
    try {
      const g = typeof this.ai.guard === 'function' ? this.ai.guard() : { ok: true };
      return g && !g.ok ? g.reason || 'AI work is on hold' : null;
    } catch {
      return null;
    }
  }

  /**
   * Verdicts whose pieces of work are gone (a deleted session, a block that no longer starts there, a chat no longer
   * imported), and verdicts on pairs that stopped being links UNLINKED_KEEP ago. With no chat in the corpus at all
   * (the import unreadable for a moment, or forgotten), chat verdicts are kept: paying for them again would be waste.
   */
  prune(corpus, now = Date.now()) {
    const { index } = this.related.src;
    const chats = new Set(corpus.nodes.filter((n) => n.kind === 'chat').map((n) => n.id));
    const blocksOf = new Map();
    const gone = (id) => {
      const x = parseNodeId(id);
      if (!x) return true;
      if (x.kind === 'chat') return chats.size > 0 && !chats.has(id);
      if (!blocksOf.has(x.sessionId)) {
        const meta = index.get(x.sessionId);
        blocksOf.set(x.sessionId, meta ? new Set((this.ai.blocksOf(meta) || []).map((b) => b.i0)) : null);
      }
      const s = blocksOf.get(x.sessionId);
      return !s || !s.has(x.i0);
    };
    let n = 0;
    for (const k of Object.keys(this.state)) {
      const [a, b] = k.split('|');
      const v = this.state[k];
      const unlinked = !corpus.links.has(k) && now - (v?.at || 0) > UNLINKED_KEEP;
      if (!b || unlinked || gone(a) || gone(b)) {
        delete this.state[k];
        n++;
      }
    }
    return n;
  }

  job(keys, { now = false, end = 0, look = false, at = Date.now() } = {}) {
    const id = `links:${hash(keys.join(','), 12)}`;
    return {
      id,
      kind: 'links',
      // automatic: after the daily brief (1), before the scout (0.5…); looked at: ahead of the automatic digests
      // (10+), behind a manual "Summarize now" (49/50)
      priority: look ? 20 : 0.9 + (now ? 0.05 : 0) + end / 1e14,
      label: `${keys.length} link${keys.length === 1 ? '' : 's'}`,
      look,
      run: () => this.run(keys, look ? { look: at } : { auto: true }).finally(() => this.inFlight.delete(id)),
    };
  }

  /**
   * The owner is looking at this piece of work (focused it, or opened its panel): one job for its links that have no
   * verdict yet, older work included (automatic checks only cover the automatic window). Not a manual job: it stays
   * behind the usage guard, Pause and the call caps, and at most LOOK_PER_DAY run a day. Returns the job or null.
   */
  lookJob(id, now = Date.now()) {
    if (!this.enabled) return null;
    if (this.failedAt && now - this.failedAt < FAIL_PAUSE) return null;
    // Nothing is queued that couldn't start now (paused, usage limits, call caps): a queue of looks would otherwise
    // pile up while AI is held and run in one burst when it opens again.
    if (this.held()) return null;
    if ((this.ai.queue || []).filter((j) => j.kind === 'links' && j.look).length >= LOOK_QUEUED) return null;
    if (this.looksToday(now) >= LOOK_PER_DAY) return null;
    const corpus = this.related.get(now);
    if (!corpus.byId.has(id)) return null;
    const busy = new Set([...this.inFlight.values()].flat());
    const mine = [...corpus.links.values()].filter((p) => (p.a === id || p.b === id) && !busy.has(p.key) && this.due(corpus, p));
    if (!mine.length) return null;
    mine.sort((x, y) => (y.combined || 0) - (x.combined || 0) || (x.key < y.key ? -1 : 1));
    const keys = mine.slice(0, BATCH).map((p) => p.key);
    const job = this.job(keys, { look: true, at: now });
    this.inFlight.set(job.id, keys);
    return job;
  }

  /** Look jobs that ran in the last 24 h (counted when they start, not when they're queued). */
  looksToday(now = Date.now()) {
    return (this.ai.state.linksLookLog || []).filter((t) => now - t < DAY).length;
  }

  /** Queue lookJob(id) on the engine; true when a check was queued. */
  look(id, now = Date.now()) {
    const job = this.lookJob(id, now);
    if (!job) return false;
    if (this.ai.enqueue(job)) return true;
    this.inFlight.delete(job.id);
    return false;
  }

  /** Automatic jobs for engine.tick. */
  autoJobs(now = Date.now()) {
    if (!this.enabled) return [];
    if (this.failedAt && now - this.failedAt < FAIL_PAUSE) return [];
    const corpus = this.related.get(now);
    if (!corpus.nodes.length) return [];
    const pruned = this.prune(corpus);
    if (pruned) log.info(`links: pruned ${pruned} verdicts of work that is gone`);
    const recent = (this.ai.state.linksAutoLog || []).filter((t) => now - t < DAY).length;
    const room = Math.min(PER_TICK, PER_DAY - recent - this.inFlight.size);
    if (room <= 0) return [];
    const busy = new Set([...this.inFlight.values()].flat());
    const todo = this.pending(corpus, now).filter((x) => !busy.has(x.p.key));
    const jobs = [];
    for (let i = 0; i < todo.length && jobs.length < room; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH);
      const keys = chunk.map((x) => x.p.key);
      const job = this.job(keys, { now: chunk.some((x) => x.now), end: Math.max(...chunk.map((x) => x.end)) });
      this.inFlight.set(job.id, keys);
      jobs.push(job);
    }
    return jobs;
  }

  /** One AI call for these pairs; stores a verdict for each answered pair. Resolves with the callAI result. */
  async run(keys, { auto = false, look = 0 } = {}) {
    const now = Date.now();
    if (look) {
      // a look that waited too long, or one past the day's cap (several queued at once): dropped without a call
      if (now - look > LOOK_STALE || this.looksToday(now) >= LOOK_PER_DAY) return { ok: true, skipped: true };
      this.ai.state.linksLookLog = [...(this.ai.state.linksLookLog || []).filter((t) => now - t < DAY), now];
    }
    const corpus = this.related.get(now);
    const pairs = keys.map((k) => corpus.links.get(k)).filter((p) => p && !p.certain);
    if (auto) {
      // every automatic attempt counts toward the daily cap, so a batch that keeps failing can't multiply calls
      const l = (this.ai.state.linksAutoLog || []).filter((t) => now - t < DAY);
      l.push(now);
      this.ai.state.linksAutoLog = l;
    }
    if (!pairs.length) return { ok: true, skipped: true };
    const r = await this.callAI({
      purpose: 'links',
      instruction: linksInstruction(),
      input: buildLinksInput(corpus, pairs, now),
      schema: LINKS_SCHEMA,
      model: this.ai.settings?.digestModel || 'haiku',
      effort: 'low',
      timeout: 180000,
    });
    if (!r?.ok) {
      const cls = classifyFailure(r || {});
      if (cls === 'input' || cls === 'flaky') this.failedAt = now; // 'setup' / 'busy': the queue pauses instead
      const e = new Error(r?.error || 'AI call failed');
      e.aiClass = cls;
      throw e;
    }
    // An answer counts for the pair whose two pieces it names (a, b), whatever its i: a model that slips a line
    // gives a pair its neighbour's reasoning, and matching by position stored that under the wrong pair.
    const label = pieceLabels(pairs);
    const byPieces = new Map(pairs.map((p, k) => [[label.get(p.a), label.get(p.b)].sort().join('|'), k]));
    const answers = new Map();
    for (const x of Array.isArray(r.data?.links) ? r.data.links : []) {
      if (!x || typeof x.related !== 'boolean' || typeof x.a !== 'string' || typeof x.b !== 'string') continue;
      const k = byPieces.get([x.a.trim(), x.b.trim()].sort().join('|'));
      if (k === undefined || answers.has(k)) continue;
      answers.set(k, x);
    }
    const name = userName();
    pairs.forEach((p, k) => {
      const h = pairHash(corpus, p);
      const x = answers.get(k);
      const prev = this.state[p.key];
      if (!x) {
        const miss = (prev?.missH === h ? prev.miss || 0 : 0) + 1;
        this.state[p.key] = { ...(prev && typeof prev.ok === 'boolean' ? prev : {}), missH: h, miss, v: VERDICT_V };
        return;
      }
      this.state[p.key] = { h, ok: x.related, reason: cleanReason(x.reason, name), at: Date.now(), model: r.model || null, v: VERDICT_V };
    });
    this.failedAt = 0;
    return r;
  }
}
