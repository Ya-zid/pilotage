// The Map's layout (no dependency, ≤ 60 nodes): "now" (or the focused node) pinned in the middle, related work around
// it. Springs along the links (a strong link is short and stiff), many-body repulsion with a collision term, a weak pull
// to the middle. Deterministic: nodes are taken in id order and a node's first position comes from its id and the node
// it is most linked to, so the same map always looks the same; a refetch starts from the previous positions (no jump).
export type XY = { x: number; y: number };
export type LayoutNode = { id: string; effort: number };
export type LayoutLink = { source: string; target: string; weight: number; kind: string };

/** Node radius in map units, from its effort (0..1): 6 to 16, square root so one huge session doesn't eat the map. */
export function radius(n: { effort: number }) {
  const e = Number.isFinite(n.effort) ? Math.max(0, Math.min(1, n.effort)) : 0;
  return 6 + Math.sqrt(e) * 10;
}

/** FNV-1a of the id → [0, 1). */
export function seed(id: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

/** Where the middle nodes sit: one in the centre; several on an ellipse, wide enough for their labels on a wide screen,
 * tall on a phone (`aspect` = width / height of the map). */
export function anchors(k: number, aspect = 1.5): XY[] {
  if (k <= 0) return [];
  if (k === 1) return [{ x: 0, y: 0 }];
  const wide = aspect >= 1;
  const rx = wide ? 50 + 26 * k : 40 + 12 * k;
  const ry = wide ? rx * 0.5 : 50 + 22 * k;
  return Array.from({ length: k }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / k;
    return { x: Math.cos(a) * rx, y: Math.sin(a) * ry };
  });
}

const restLength = (w: number, ra: number, rb: number) => ra + rb + 46 + (1 - Math.max(0, Math.min(1, w))) * 130;
const REPEL = 6000;

export function layoutRelated(nodes: LayoutNode[], links: LayoutLink[], center: string[], prev?: Map<string, XY>, opts: { iterations?: number; aspect?: number } = {}): Map<string, XY> {
  const aspect = opts.aspect && Number.isFinite(opts.aspect) ? Math.max(0.3, Math.min(3, opts.aspect)) : 1.5;
  // the pull to the middle is stronger across the short side of the screen, so the map takes the screen's shape
  const gx = aspect < 1 ? 1 / aspect : 1;
  const gy = aspect > 1 ? aspect : 1;
  const out = new Map<string, XY>();
  const list = [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const n = list.length;
  if (!n) return out;
  const idx = new Map(list.map((d, i) => [d.id, i]));
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  const r = Float64Array.from(list, radius);
  const ls: { s: number; t: number; len: number; k: number; w: number }[] = [];
  const deg = new Float64Array(n);
  for (const l of links) {
    const s = idx.get(l.source);
    const t = idx.get(l.target);
    if (s === undefined || t === undefined || s === t) continue;
    const w = Number.isFinite(l.weight) ? Math.max(0, Math.min(1, l.weight)) : 0;
    ls.push({ s, t, w, len: restLength(w, r[s], r[t]), k: 0.04 + 0.22 * w });
    deg[s]++;
    deg[t]++;
  }
  const cIdx = center.map((id) => idx.get(id)).filter((i): i is number => i !== undefined);
  const isCenter = new Uint8Array(n);
  const anchor = new Map<number, XY>();
  anchors(cIdx.length, aspect).forEach((p, j) => {
    anchor.set(cIdx[j], p);
    isCenter[cIdx[j]] = 1;
  });

  // First positions: the previous layout, else the anchor (middle nodes), else next to the placed node it is most
  // linked to, else a golden-angle spiral outside everything.
  const placed = new Uint8Array(n);
  let known = 0;
  list.forEach((d, i) => {
    const p = prev?.get(d.id);
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      x[i] = p.x;
      y[i] = p.y;
      placed[i] = 1;
      known++;
    } else if (anchor.has(i)) {
      x[i] = anchor.get(i)!.x;
      y[i] = anchor.get(i)!.y;
      placed[i] = 1;
    }
  });
  const best = (i: number) => {
    let b: { j: number; w: number; len: number } | null = null;
    for (const l of ls) {
      const j = l.s === i ? l.t : l.t === i ? l.s : -1;
      if (j < 0 || !placed[j]) continue;
      if (!b || l.w > b.w) b = { j, w: l.w, len: l.len };
    }
    return b;
  };
  // Place in rounds so a chain (centre → a → b) unrolls outwards.
  for (let round = 0; round < 4; round++)
    list.forEach((d, i) => {
      if (placed[i]) return;
      const b = best(i);
      if (!b) return;
      // away from the middle, spread by the id
      const ox = x[b.j];
      const oy = y[b.j];
      const base = Math.hypot(ox, oy) > 1 ? Math.atan2(oy, ox) : 0;
      const a = base + (seed(d.id) - 0.5) * Math.PI * 1.4;
      x[i] = ox + Math.cos(a) * b.len;
      y[i] = oy + Math.sin(a) * b.len;
      placed[i] = 1;
    });
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  list.forEach((d, i) => {
    if (placed[i]) return;
    const rad = 220 + 24 * Math.sqrt(i + 0.5);
    x[i] = Math.cos(i * GOLDEN) * rad;
    y[i] = Math.sin(i * GOLDEN) * rad;
    placed[i] = 1;
  });

  const warm = !!prev && known >= n * 0.8;
  const iterations = opts.iterations ?? (warm ? 90 : 360);
  let alpha = warm ? 0.12 : 1;
  const alphaMin = 0.003;
  const decay = 1 - Math.pow(alphaMin / alpha, 1 / iterations);
  for (let it = 0; it < iterations; it++) {
    // repulsion + collision (n ≤ 60: O(n²) is nothing)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = x[j] - x[i];
        let dy = y[j] - y[i];
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-6) {
          dx = (seed(list[i].id + list[j].id) - 0.5) * 1e-2;
          dy = 1e-2;
          d2 = dx * dx + dy * dy;
        }
        const d = Math.sqrt(d2);
        let f = (REPEL * alpha) / (d2 + 400);
        const min = r[i] + r[j] + 14;
        if (d < min) f += (min - d) * 0.5; // collision: not damped by alpha, so the end state never overlaps
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        vx[i] -= fx;
        vy[i] -= fy;
        vx[j] += fx;
        vy[j] += fy;
      }
    }
    // springs: stiffer for strong links; a node with many links doesn't get yanked by each of them
    for (const l of ls) {
      const dx = x[l.t] - x[l.s];
      const dy = y[l.t] - y[l.s];
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const k = ((d - l.len) / d) * l.k * alpha * Math.min(1, 3 / Math.min(deg[l.s], deg[l.t]));
      const bias = isCenter[l.s] ? 1 : isCenter[l.t] ? 0 : deg[l.s] / (deg[l.s] + deg[l.t]);
      vx[l.t] -= dx * k * bias;
      vy[l.t] -= dy * k * bias;
      vx[l.s] += dx * k * (1 - bias);
      vy[l.s] += dy * k * (1 - bias);
    }
    for (let i = 0; i < n; i++) {
      const a = anchor.get(i);
      if (a) {
        // the middle stays the middle
        vx[i] += (a.x - x[i]) * 0.3;
        vy[i] += (a.y - y[i]) * 0.3;
      } else {
        const g = (deg[i] ? 0.006 : 0.03) * alpha;
        vx[i] -= x[i] * g * gx;
        vy[i] -= y[i] * g * gy;
      }
      vx[i] *= 0.62;
      vy[i] *= 0.62;
      x[i] += vx[i];
      y[i] += vy[i];
    }
    alpha -= alpha * decay;
  }
  list.forEach((d, i) => out.set(d.id, { x: x[i], y: y[i] }));
  return out;
}

/** Bounding box of some positions, padded by each node's radius. */
export function bounds(ids: Iterable<string>, pos: Map<string, XY>, rOf: (id: string) => number) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const id of ids) {
    const p = pos.get(id);
    if (!p) continue;
    const rr = rOf(id);
    x0 = Math.min(x0, p.x - rr);
    y0 = Math.min(y0, p.y - rr);
    x1 = Math.max(x1, p.x + rr);
    y1 = Math.max(y1, p.y + rr);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

export type LabelItem = { id: string; x: number; y: number; r: number; label: string; force?: boolean };
export type PlacedLabel = { id: string; x: number; y: number; text: string; anchor: 'middle' | 'start' | 'end'; box: { x0: number; x1: number; y0: number; y1: number } };

/** Clip a label to `max` characters, on a word boundary when one is near. */
export function clipLabel(s: string, max = 34) {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}

/** Labels in priority order (the order of `items`). Each tries below, above, right and left of its node and takes the
 * first spot that overlaps neither a label placed before it nor another node, and stays inside `area` (the visible
 * map) when one is given; with no free spot it is left out, unless it is `force`d (selected, hovered, the middle),
 * which takes the first spot inside the area clear of other labels, else any inside (else the one below, slid inside). Text width is estimated (no layout
 * pass): ~0.56 em per character. `nodes` are the circles labels must not cover (all of them, labelled or not). */
export function placeLabels(
  items: LabelItem[],
  fs: number,
  nodes: { id: string; x: number; y: number; r: number }[] = [],
  max = 34,
  area?: { x0: number; y0: number; x1: number; y1: number },
): PlacedLabel[] {
  const boxes: PlacedLabel['box'][] = [];
  const out: PlacedLabel[] = [];
  const hitsNode = (b: PlacedLabel['box'], own: string) => nodes.some((c) => c.id !== own && c.x + c.r > b.x0 && c.x - c.r < b.x1 && c.y + c.r > b.y0 && c.y - c.r < b.y1);
  const hitsLabel = (b: PlacedLabel['box']) => boxes.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);
  const inside = (b: PlacedLabel['box']) => !area || (b.x0 >= area.x0 && b.x1 <= area.x1 && b.y0 >= area.y0 && b.y1 <= area.y1);
  for (const it of items) {
    const text = clipLabel(it.label, max);
    if (!text) continue;
    const w = text.length * fs * 0.56 + fs * 0.4;
    const gap = fs * 0.35;
    const cands = (
      [
        { x: it.x, y: it.y + it.r + gap + fs * 0.9, anchor: 'middle' },
        { x: it.x, y: it.y - it.r - gap - fs * 0.25, anchor: 'middle' },
        { x: it.x + it.r + gap, y: it.y + fs * 0.35, anchor: 'start' },
        { x: it.x - it.r - gap, y: it.y + fs * 0.35, anchor: 'end' },
      ] as const
    ).map((c) => {
      const x0 = c.anchor === 'middle' ? c.x - w / 2 : c.anchor === 'start' ? c.x : c.x - w;
      return { id: it.id, x: c.x, y: c.y, text, anchor: c.anchor as PlacedLabel['anchor'], box: { x0, x1: x0 + w, y0: c.y - fs * 0.95, y1: c.y + fs * 0.3 } };
    });
    let pick: PlacedLabel | null = cands.find((c) => inside(c.box) && !hitsLabel(c.box) && !hitsNode(c.box, it.id)) || null;
    if (!pick && it.force) {
      pick = cands.find((c) => inside(c.box) && !hitsLabel(c.box)) || cands.find((c) => inside(c.box)) || null;
      if (!pick) {
        // slide the label below its node back inside the map
        const c = cands[0];
        const dx = area ? Math.max(area.x0 - c.box.x0, Math.min(0, area.x1 - c.box.x1)) : 0;
        pick = { ...c, x: c.x + dx, box: { ...c.box, x0: c.box.x0 + dx, x1: c.box.x1 + dx } };
      }
    }
    if (!pick) continue;
    boxes.push(pick.box);
    out.push(pick);
  }
  return out;
}
