// The Map's drawing: SVG, pan (drag), zoom (wheel, pinch, + / − / fit), click a node to select it, hover (or tap) a
// node or a line for why it's linked. Pan and zoom write the transform straight to the DOM during a gesture (no React
// render per frame); the zoom level is committed when the gesture ends, which is when the labels are placed again.
// Lines: thickness = how related; dashed = not checked by AI yet; thin grey = the same session going on.
// Nodes: size = effort, colour = project, faded = older, ring = the middle ("now" or the focus), green ring = running.
import React, { forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { RelatedLink, RelatedNode } from '../../types-related';
import { ago } from '../../util';
import { bounds, placeLabels, radius, type LabelItem, type XY } from './layout';
import { ageOpacity, hueClass, linkReason, linkSureness, otherEnd } from './model';
import { HueContext } from './bits';

type View = { tx: number; ty: number; k: number };
export type MapCanvasHandle = { fit: () => void; zoomBy: (f: number) => void; panBy: (dx: number, dy: number) => void; centerOn: (id: string) => void };
type Tip = { kind: 'node'; id: string; x: number; y: number } | { kind: 'link'; i: number; x: number; y: number; pinned?: boolean };

const K_MIN = 0.25;
const K_MAX = 3;
const FS = 12;
const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clampK = (k: number) => Math.max(K_MIN, Math.min(K_MAX, k));
/** Line width in screen pixels: thicker = closer; a link not checked yet stays lighter (it's dashed too). */
const sure = (l: RelatedLink) => l.confirmed || l.kind === 'continued' || l.kind === 'fork';
const width = (l: RelatedLink) => (l.kind === 'continued' ? 1 : (sure(l) ? 1.25 + Math.max(0, Math.min(1, l.weight)) * 3.5 : 1 + Math.max(0, Math.min(1, l.weight)) * 1.75));
/** A narrow map (a phone) gets shorter labels and room for the zoom buttons along the bottom. */
const narrow = (w: number) => w < 600;

/** Which nodes get a label, most important first: selected, hovered, the middle, then the selected node's neighbours
 *  (or, with nothing selected, everything by how strongly it is linked to the middle). */
function labelItems(nodes: RelatedNode[], links: RelatedLink[], pos: Map<string, XY>, byId: Map<string, RelatedNode>, center: Set<string>, selected: string | null, hover: string | null, hi: Set<string> | null) {
  const items: LabelItem[] = [];
  const seen = new Set<string>();
  const push = (id: string | null | undefined, force = false) => {
    if (!id || seen.has(id)) return;
    const n = byId.get(id);
    const p = n && pos.get(id);
    if (!n || !p) return;
    seen.add(id);
    items.push({ id, x: p.x, y: p.y, r: radius(n) + (center.has(id) ? 4 : 0), label: n.title, force });
  };
  push(selected, true);
  push(hover, true);
  for (const id of center) push(id, true);
  const strength = new Map<string, number>();
  for (const l of links) {
    for (const [a, b] of [
      [l.source, l.target],
      [l.target, l.source],
    ]) {
      const w = (center.has(b) ? 1 : 0.5) * l.weight;
      if (w > (strength.get(a) || 0)) strength.set(a, w);
    }
  }
  const rest = nodes.filter((n) => !seen.has(n.id) && (!hi || hi.has(n.id))).sort((a, b) => (strength.get(b.id) || 0) - (strength.get(a.id) || 0));
  for (const n of rest) push(n.id);
  return items;
}

const Edges = memo(function Edges({ links, pos, sel, hover, center }: { links: RelatedLink[]; pos: Map<string, XY>; sel: string | null; hover: number | null; center: Set<string> }) {
  // links of the selected node on top
  const order = links.map((l, i) => i).sort((a, b) => Number(!!sel && (links[a].source === sel || links[a].target === sel)) - Number(!!sel && (links[b].source === sel || links[b].target === sel)));
  return (
    <g className="mp-edges">
      {order.map((i) => {
        const l = links[i];
        const a = pos.get(l.source);
        const b = pos.get(l.target);
        if (!a || !b) return null;
        const on = (!!sel && (l.source === sel || l.target === sel)) || hover === i;
        // links that don't touch the middle stay in the background
        const side = !center.has(l.source) && !center.has(l.target);
        const cls = `mp-edge k-${l.kind}${sure(l) ? '' : ' unsure'}${on ? ' on' : sel ? ' dim' : side ? ' side' : ''}`;
        return (
          <g key={`${l.source}|${l.target}`} className={cls} data-link={i}>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="mp-line" strokeWidth={width(l) + (on ? 0.75 : 0)} />
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="mp-hit" />
          </g>
        );
      })}
    </g>
  );
});

const Nodes = memo(function Nodes({ nodes, pos, center, selected, hi, picked, now }: { nodes: RelatedNode[]; pos: Map<string, XY>; center: Set<string>; selected: string | null; hi: Set<string> | null; picked: Set<string>; now: number }) {
  const hues = useContext(HueContext);
  return (
    <g className="mp-nodes">
      {nodes.map((n) => {
        const p = pos.get(n.id);
        if (!p) return null;
        const r = radius(n);
        const mid = center.has(n.id);
        const cls = `mp-node ${hueClass(n, hues)} k-${n.kind}${mid ? ' mid' : ''}${n.id === selected ? ' sel' : ''}${hi && !hi.has(n.id) ? ' dim' : ''}${n.live ? ' live' : ''}`;
        const op = ageOpacity(n.endAt, now);
        return (
          <g key={n.id} className={cls} transform={`translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`} data-id={n.id}>
            {n.live && <circle className="mp-live" r={r + (mid ? 7.5 : 4)} />}
            {mid && <circle className="mp-mid" r={r + 3.5} />}
            {n.kind === 'chat' ? <rect className="mp-shape" x={-r * 0.9} y={-r * 0.9} width={r * 1.8} height={r * 1.8} rx={r * 0.45} fillOpacity={op} /> : <circle className="mp-shape" r={r} fillOpacity={op} />}
            {picked.has(n.id) && (
              <g className="mp-pick" transform={`translate(${(r * 0.75).toFixed(1)},${(-r * 0.75).toFixed(1)})`}>
                <circle r={5.5} />
                <path d="M-2.4,0.1 L-0.6,1.9 L2.6,-1.6" />
              </g>
            )}
          </g>
        );
      })}
    </g>
  );
});

export const MapCanvas = forwardRef<
  MapCanvasHandle,
  {
    nodes: RelatedNode[];
    links: RelatedLink[];
    pos: Map<string, XY>;
    center: Set<string>;
    selected: string | null;
    picked: Set<string>;
    /** Lit from outside (a row hovered in the panel). */
    lit?: string | null;
    onSelect: (id: string | null) => void;
    label: string;
    /** What's being looked at (period, project, focus): a new value fits the map once. */
    fitKey: string;
  }
>(function MapCanvas({ nodes, links, pos, center, selected, picked, lit, onSelect, label, fitKey }, ref) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const view = useRef<View>({ tx: 0, ty: 0, k: 1 });
  // the view as of the last committed gesture: labels are placed for it (zoom for their size, the visible area so none
  // runs off the edge)
  const [cv, setCv] = useState<View>({ tx: 0, ty: 0, k: 1 });
  const k = cv.k;
  const [tip, setTip] = useState<Tip | null>(null);
  const anim = useRef<number | null>(null);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const now = useMemo(() => Date.now(), [nodes]); // eslint-disable-line react-hooks/exhaustive-deps

  const hoverNode = tip?.kind === 'node' ? tip.id : lit || null;
  const hoverLink = tip?.kind === 'link' ? tip.i : null;
  // The selected (else hovered) node and its neighbours stay lit; the rest dims.
  const hi = useMemo(() => {
    const id = selected && byId.has(selected) ? selected : null;
    if (!id) return null;
    const s = new Set([id]);
    for (const l of links) if (l.source === id || l.target === id) s.add(otherEnd(l, id));
    return s;
  }, [selected, links, byId]);

  const apply = useCallback((commit = false) => {
    const v = view.current;
    gRef.current?.setAttribute('transform', `translate(${v.tx.toFixed(2)},${v.ty.toFixed(2)}) scale(${v.k.toFixed(4)})`);
    if (commit) setCv({ ...v });
  }, []);
  const size = () => {
    const el = svgRef.current;
    return el ? { w: el.clientWidth || 800, h: el.clientHeight || 600 } : { w: 800, h: 600 };
  };
  const animateTo = useCallback(
    (to: View) => {
      if (anim.current) cancelAnimationFrame(anim.current);
      if (reduced()) {
        view.current = to;
        apply(true);
        return;
      }
      const from = { ...view.current };
      const t0 = performance.now();
      const step = (t: number) => {
        const u = Math.min(1, (t - t0) / 260);
        const e = 1 - Math.pow(1 - u, 3);
        view.current = { tx: from.tx + (to.tx - from.tx) * e, ty: from.ty + (to.ty - from.ty) * e, k: from.k + (to.k - from.k) * e };
        apply(u === 1);
        anim.current = u < 1 ? requestAnimationFrame(step) : null;
      };
      anim.current = requestAnimationFrame(step);
    },
    [apply],
  );
  const fitAll = useCallback(
    (animate: boolean) => {
      const b = bounds(
        nodes.map((n) => n.id),
        pos,
        (id) => (byId.has(id) ? radius(byId.get(id)!) + 8 : 0),
      );
      if (!b) return;
      const { w, h } = size();
      // Room for the zoom buttons (a column on the left; a row along the bottom on a phone) and some for the labels,
      // which otherwise move to whichever side of their node stays inside the map.
      const pad = narrow(w) ? { l: 16, r: 16, t: 28, b: 64 } : { l: 72, r: 72, t: 32, b: 32 };
      const kk = clampK(Math.min((w - pad.l - pad.r) / Math.max(1, b.x1 - b.x0), (h - pad.t - pad.b) / Math.max(1, b.y1 - b.y0), 1.5));
      const to = { k: kk, tx: pad.l + (w - pad.l - pad.r) / 2 - ((b.x0 + b.x1) / 2) * kk, ty: pad.t + (h - pad.t - pad.b) / 2 - ((b.y0 + b.y1) / 2) * kk };
      if (animate) animateTo(to);
      else {
        view.current = to;
        apply(true);
      }
    },
    [nodes, pos, byId, animateTo, apply],
  );
  const zoomAt = useCallback(
    (f: number, cx: number, cy: number, commit: boolean) => {
      const v = view.current;
      const nk = clampK(v.k * f);
      const wx = (cx - v.tx) / v.k;
      const wy = (cy - v.ty) / v.k;
      view.current = { k: nk, tx: cx - wx * nk, ty: cy - wy * nk };
      apply(commit);
    },
    [apply],
  );

  useImperativeHandle(
    ref,
    () => ({
      fit: () => fitAll(true),
      zoomBy: (f) => {
        const { w, h } = size();
        zoomAt(f, w / 2, h / 2, true);
      },
      panBy: (dx, dy) => {
        const v = view.current;
        view.current = { ...v, tx: v.tx + dx, ty: v.ty + dy };
        apply(true);
      },
      centerOn: (id) => {
        const p = pos.get(id);
        if (!p) return;
        const { w, h } = size();
        const v = view.current;
        // only when it is off screen or under the edge
        const sx = p.x * v.k + v.tx;
        const sy = p.y * v.k + v.ty;
        if (sx > 40 && sx < w - 40 && sy > 40 && sy < h - 40) return;
        animateTo({ k: v.k, tx: w / 2 - p.x * v.k, ty: h / 2 - p.y * v.k });
      },
    }),
    [pos, fitAll, zoomAt, apply, animateTo],
  );

  // Fit when what's being looked at changes, and once more when the layout of a new map lands; a live refresh keeps
  // the view where it is.
  const fitted = useRef<{ key: string; complete: boolean } | null>(null);
  useEffect(() => {
    const complete = nodes.every((n) => pos.has(n.id));
    const f = fitted.current;
    if (f && f.key === fitKey && (f.complete || !complete)) return;
    fitted.current = { key: fitKey, complete };
    fitAll(false);
  }, [fitKey, pos, nodes]); // eslint-disable-line react-hooks/exhaustive-deps
  // …and when the map's box changes size (rotation, window resize)
  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let last = `${el.clientWidth}x${el.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const now = `${el.clientWidth}x${el.clientHeight}`;
      if (now === last) return;
      last = now;
      fitAll(false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitAll]);

  // Wheel zoom needs a non-passive listener (preventDefault keeps the page from scrolling).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX - rect.left, e.clientY - rect.top, false);
      setTip((x) => (x?.kind === 'link' && x.pinned ? null : x));
      if (t) clearTimeout(t);
      t = setTimeout(() => setCv({ ...view.current }), 120);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (t) clearTimeout(t);
    };
  }, [zoomAt]);

  // Pointer gestures: one pointer pans (a click when it barely moved), two pinch-zoom around their midpoint.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; start: View; x: number; y: number; dist: number; mx: number; my: number; down: string | null; link: number | null } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const targetOf = (e: React.PointerEvent) => {
    const el = e.target as Element;
    const id = el.closest?.('[data-id]')?.getAttribute('data-id') || null;
    const li = el.closest?.('[data-link]')?.getAttribute('data-link');
    return { id, link: li != null ? Number(li) : null };
  };
  const startGesture = (down: string | null, link: number | null) => {
    const pts = [...pointers.current.values()];
    const [a, b] = pts;
    gesture.current = {
      moved: gesture.current?.moved || pts.length > 1,
      start: { ...view.current },
      x: a.x,
      y: a.y,
      dist: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
      mx: b ? (a.x + b.x) / 2 : a.x,
      my: b ? (a.y + b.y) / 2 : a.y,
      down,
      link,
    };
  };
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (anim.current) cancelAnimationFrame(anim.current);
    svgRef.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    const t = targetOf(e);
    startGesture(pointers.current.size === 1 ? t.id : null, pointers.current.size === 1 ? t.link : null);
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!pointers.current.has(e.pointerId) || !g) {
      if (e.pointerType === 'mouse') {
        const t = targetOf(e);
        const p = local(e);
        if (t.id) setTip((x) => (x?.kind === 'node' && x.id === t.id ? { ...x, x: p.x, y: p.y } : { kind: 'node', id: t.id!, x: p.x, y: p.y }));
        else if (t.link != null) setTip((x) => (x?.kind === 'link' && x.i === t.link && !x.pinned ? { ...x, x: p.x, y: p.y } : { kind: 'link', i: t.link!, x: p.x, y: p.y }));
        else setTip((x) => (x && !(x.kind === 'link' && x.pinned) ? null : x));
      }
      return;
    }
    pointers.current.set(e.pointerId, local(e));
    const pts = [...pointers.current.values()];
    if (pts.length >= 2 && g.dist) {
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const nk = clampK(g.start.k * (dist / g.dist));
      const wx = (g.mx - g.start.tx) / g.start.k;
      const wy = (g.my - g.start.ty) / g.start.k;
      view.current = { k: nk, tx: mx - wx * nk, ty: my - wy * nk };
      g.moved = true;
      apply(false);
    } else {
      const p = pts[0];
      const dx = p.x - g.x;
      const dy = p.y - g.y;
      if (!g.moved && Math.hypot(dx, dy) < 5) return;
      if (!g.moved) setTip(null);
      g.moved = true;
      view.current = { ...g.start, tx: g.start.tx + dx, ty: g.start.ty + dy };
      apply(false);
    }
  };
  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size) {
      startGesture(null, null); // one finger left after a pinch: keep panning from here
      return;
    }
    gesture.current = null;
    if (!g) return;
    if (g.moved) {
      setCv({ ...view.current });
      return;
    }
    if (e.type !== 'pointerup') return;
    if (g.down) {
      if (e.pointerType !== 'mouse') setTip(null);
      onSelect(g.down);
    } else if (g.link != null) {
      // a tap on a line: its reason, pinned at the line's middle
      const l = links[g.link];
      const a = l && pos.get(l.source);
      const b = l && pos.get(l.target);
      if (a && b) {
        const v = view.current;
        setTip({ kind: 'link', i: g.link, x: ((a.x + b.x) / 2) * v.k + v.tx, y: ((a.y + b.y) / 2) * v.k + v.ty, pinned: true });
      }
    } else {
      setTip(null);
      onSelect(null);
    }
  };

  // Labels where they fit: around their node, clear of other labels and nodes, inside the visible map.
  const labels = useMemo(() => {
    const fs = FS / k;
    const { w, h } = size();
    const circles = nodes.map((n) => {
      const p = pos.get(n.id) || { x: 0, y: 0 };
      return { id: n.id, x: p.x, y: p.y, r: radius(n) + 2 / k };
    });
    const m = 4 / k;
    const area = { x0: -cv.tx / k + m, y0: -cv.ty / k + m, x1: (w - cv.tx) / k - m, y1: (h - cv.ty) / k - m };
    return placeLabels(labelItems(nodes, links, pos, byId, center, selected, hoverNode, hi), fs, circles, narrow(w) ? 24 : 34, area);
  }, [nodes, links, pos, byId, center, selected, hoverNode, hi, cv]); // eslint-disable-line react-hooks/exhaustive-deps

  // The tooltip: what it is and why it's linked.
  const tipBody = (() => {
    if (!tip) return null;
    if (tip.kind === 'node') {
      const n = byId.get(tip.id);
      if (!n) return null;
      // why it's here: its link to the selected node, else to the middle
      const to = selected && selected !== n.id ? selected : null;
      const l = links
        .filter((x) => (x.source === n.id || x.target === n.id) && (to ? otherEnd(x, n.id) === to : center.has(otherEnd(x, n.id))))
        .sort((a, b) => b.weight - a.weight)[0];
      return (
        <>
          <div className="mp-tip-t">{n.title}</div>
          <div className="mp-tip-m">{[n.projectName, n.live ? 'Running' : ago(n.endAt)].filter(Boolean).join(' · ')}</div>
          {l && <div className="mp-tip-why">{linkReason(l)}</div>}
        </>
      );
    }
    const l = links[tip.i];
    if (!l) return null;
    const a = byId.get(l.source);
    const b = byId.get(l.target);
    return (
      <>
        <div className="mp-tip-t">{linkReason(l)}</div>
        <div className="mp-tip-m">{linkSureness(l)}</div>
        {a && b && (
          <div className="mp-tip-ends">
            <span className="truncate">{a.title}</span>
            <span className="truncate">{b.title}</span>
          </div>
        )}
      </>
    );
  })();
  const tipStyle = (() => {
    if (!tip) return undefined;
    const { w } = size();
    const left = Math.max(8, Math.min(tip.x + 14, w - 268));
    return { left, top: tip.y + 16 };
  })();

  return (
    <div className="mp-canvas-in" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="mp-svg"
        role="img"
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={(e) => e.pointerType === 'mouse' && !pointers.current.size && setTip((x) => (x && !(x.kind === 'link' && x.pinned) ? null : x))}
      >
        <g ref={gRef}>
          <Edges links={links} pos={pos} sel={selected && byId.has(selected) ? selected : hoverNode} hover={hoverLink} center={center} />
          <Nodes nodes={nodes} pos={pos} center={center} selected={selected} hi={hi} picked={picked} now={now} />
          <g className="mp-labels" aria-hidden="true">
            {labels.map((l) => (
              <text key={l.id} x={l.x} y={l.y} fontSize={FS / k} strokeWidth={3 / k} textAnchor={l.anchor} className={`mp-label${center.has(l.id) ? ' mid' : ''}${l.id === selected ? ' sel' : ''}${hi && !hi.has(l.id) ? ' dim' : ''}`}>
                {l.text}
              </text>
            ))}
          </g>
        </g>
      </svg>
      {tipBody && (
        <div className="mp-tip" style={tipStyle} role="status">
          {tipBody}
        </div>
      )}
    </div>
  );
});
