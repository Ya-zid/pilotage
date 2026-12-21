// Map: what's connected to what you're doing now (GET /api/related, docs/API-RELATED.md). The middle is "now" (live
// sessions and the last 48 h of work) or the focused piece of work; around it, related work blocks and claude.ai chats,
// linked by what they're about (AI-checked, else shared words and files). The side panel says it in words: what you're
// on, what it's connected to and why. Pick up to five pieces with "Use as context" and start a new session from them.
// Period, project and focus live in the URL ("See on the map" links to ?project=, the Session page to ?focus=).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Maximize, Minus, Network, Plus, TriangleAlert, Undo2 } from 'lucide-react';
import { ApiError, useProjects } from '../api';
import { relatedLook, useRelated } from '../api-extra';
import { useApp } from '../components/AppContext';
import { Button, Card, EmptyState, IconButton, LoadingCard, PageHeader, SegmentedControl, Spinner, Toolbar } from '../components/ui';
import { MapCanvas, type MapCanvasHandle } from '../components/map/MapCanvas';
import { CheckingNote, NodePanel, NowPanel } from '../components/map/MapPanel';
import { ContextTray } from '../components/map/ContextTray';
import { SearchBox } from '../components/map/SearchBox';
import { layoutRelated, type XY } from '../components/map/layout';
import { MAX_PICK, PERIODS, assignHues, connectedToCenter, isNodeId, type Period } from '../components/map/model';
import { HueContext } from '../components/map/bits';
import { useIsPhone } from '../components/project/lib';
import { plural } from '../util';
import type { RelatedNode } from '../types-related';
import './Map.css';

const PAN_STEP = 80;
const PICK_KEY = 'pilotage.map.context';

function readPicked(): RelatedNode[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(PICK_KEY) || '[]');
    return Array.isArray(v) ? v.filter((n) => n && typeof n.id === 'string' && isNodeId(n.id) && typeof n.title === 'string').slice(0, MAX_PICK) : [];
  } catch {
    return [];
  }
}

/** The line samples under the map: what thickness, dashes and rings mean. */
function Legend() {
  return (
    <ul className="mp-legend" aria-label="How to read the map">
      <li>
        <svg width="22" height="8" aria-hidden="true">
          <line x1="1" y1="4" x2="21" y2="4" className="mp-lg-line" />
        </svg>
        Linked (thicker = closer)
      </li>
      <li>
        <svg width="22" height="8" aria-hidden="true">
          <line x1="1" y1="4" x2="21" y2="4" className="mp-lg-line unsure" />
        </svg>
        Not checked yet
      </li>
      <li>
        <svg width="22" height="8" aria-hidden="true">
          <line x1="1" y1="4" x2="21" y2="4" className="mp-lg-line same" />
        </svg>
        Same session
      </li>
      <li>
        <span className="mp-lg-ring" aria-hidden="true" />
        Running
      </li>
      <li>Size = prompts · faded = older</li>
    </ul>
  );
}

export default function MapPage() {
  const [params, setParams] = useSearchParams();
  const phone = useIsPhone();
  const { openNewSession } = useApp();
  const days = (PERIODS.some((p) => p.value === params.get('days')) ? params.get('days') : '90') as Period;
  const project = /^[a-f0-9]{10}$/.test(params.get('project') || '') ? params.get('project')! : '';
  const focus = isNodeId(params.get('focus')) ? params.get('focus')! : null;
  const setParam = (k: string, v: string | null, opts: { dflt?: string; push?: boolean } = {}) =>
    setParams(
      (prev) => {
        const n = new URLSearchParams(prev);
        if (!v || v === opts.dflt) n.delete(k);
        else n.set(k, v);
        return n;
      },
      { replace: !opts.push },
    );
  const { data, error, isLoading, isPlaceholderData, refetch } = useRelated({ days, focus: focus || undefined, project: project || undefined });
  const { data: projects } = useProjects();

  // Every node seen on this page (maps, search, links), so a panel can open before its map arrives.
  const cache = useRef(new Map<string, RelatedNode>());
  if (data) for (const n of data.nodes) cache.current.set(n.id, n);

  // Layout once per map, warm-started from the last positions so a live refresh doesn't reshuffle it, and shaped like
  // the map's box (tall on a phone).
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(new Map<string, XY>());
  const [pos, setPos] = useState<Map<string, XY> | null>(null);
  const [posFor, setPosFor] = useState<unknown>(null);
  useEffect(() => {
    if (!data) return;
    const t = window.setTimeout(() => {
      const el = box.current;
      const aspect = el && el.clientWidth && el.clientHeight ? el.clientWidth / el.clientHeight : phone ? 0.8 : 1.6;
      const p = layoutRelated(data.nodes, data.links, data.center, last.current, { aspect });
      last.current = p;
      setPos(p);
      setPosFor(data);
    }, 0);
    return () => window.clearTimeout(t);
  }, [data, phone]);

  const [selected, setSelected] = useState<string | null>(focus);
  const [grab, setGrab] = useState(false);
  const [lit, setLit] = useState<string | null>(null);
  const [picked, setPicked] = useState<RelatedNode[]>(readPicked);
  useEffect(() => {
    try {
      sessionStorage.setItem(PICK_KEY, JSON.stringify(picked));
    } catch {}
  }, [picked]);
  // A new focus opens its panel; back to now closes it.
  useEffect(() => {
    setSelected(focus);
    setLit(null);
  }, [focus]);
  const canvas = useRef<MapCanvasHandle>(null);
  // Looking at a piece of work (its panel, a focus) asks the server to check its unchecked links with AI soon: once per
  // node per page view, errors ignored (the server caps it and holds it behind the AI guard).
  const looked = useRef(new Set<string>());
  useEffect(() => {
    for (const id of [focus, selected]) {
      if (!id || looked.current.has(id)) continue;
      looked.current.add(id);
      relatedLook(id).catch(() => {});
    }
  }, [focus, selected]);

  const byId = useMemo(() => new Map((data?.nodes || []).map((n) => [n.id, n])), [data]);
  const center = useMemo(() => new Set(data?.center || []), [data]);
  const hues = useMemo(() => assignHues(data?.nodes || [], data?.center || []), [data]);
  const pickedIds = useMemo(() => new Set(picked.map((n) => n.id)), [picked]);
  const connected = useMemo(() => (data ? connectedToCenter(data) : []), [data]);
  const linkCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of data?.links || []) if (l.kind !== 'continued') for (const id of [l.source, l.target]) m.set(id, (m.get(id) || 0) + 1);
    return m;
  }, [data]);
  const centerNodes = useMemo(() => (data?.center || []).map((id) => byId.get(id)).filter((n): n is RelatedNode => !!n), [data, byId]);
  const node = selected ? byId.get(selected) || cache.current.get(selected) || null : null;

  const select = useCallback((id: string | null, grabFocus = false) => {
    setSelected(id);
    setGrab(grabFocus);
    if (id) canvas.current?.centerOn(id);
  }, []);
  const focusOn = (id: string, n?: RelatedNode) => {
    if (n) cache.current.set(n.id, n);
    setLit(null);
    if (id === focus) select(id, true);
    else setParam('focus', id, { push: true });
  };
  const backToNow = () => setParam('focus', null, { push: true });
  const closePanel = useCallback(() => {
    setSelected(null);
    box.current?.focus({ preventScroll: true });
  }, []);
  const togglePick = (n: RelatedNode) =>
    setPicked((list) => (list.some((x) => x.id === n.id) ? list.filter((x) => x.id !== n.id) : list.length >= MAX_PICK ? list : [...list, n]));

  const onStageKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const c = canvas.current;
    if (!c) return;
    const pan: Record<string, [number, number]> = { ArrowLeft: [PAN_STEP, 0], ArrowRight: [-PAN_STEP, 0], ArrowUp: [0, PAN_STEP], ArrowDown: [0, -PAN_STEP] };
    if (pan[e.key]) c.panBy(...pan[e.key]);
    else if (e.key === '+' || e.key === '=') c.zoomBy(1.25);
    else if (e.key === '-' || e.key === '_') c.zoomBy(0.8);
    else if (e.key === '0') c.fit();
    else return;
    e.preventDefault();
  };

  const projectOptions = useMemo(() => (projects || []).filter((p) => p.sessionCount > 0 || p.id === project).sort((a, b) => a.name.localeCompare(b.name)), [projects, project]);
  const focusNode = focus ? byId.get(focus) || cache.current.get(focus) || null : null;
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 400) && !!focus;

  const period = <SegmentedControl value={days} onChange={(v) => setParam('days', v, { dflt: '90' })} options={PERIODS.map((p) => ({ value: p.value, label: p.label, title: p.title }))} size="sm" label="Period" />;
  const panel = (inline: boolean) =>
    node ? (
      <NodePanel
        node={node}
        focus={focus}
        picked={pickedIds.has(node.id)}
        canPick={picked.length < MAX_PICK}
        onTogglePick={() => togglePick(node)}
        onFocus={(id) => focusOn(id)}
        onClose={closePanel}
        onHover={setLit}
        grabFocus={grab}
        phone={inline}
      />
    ) : null;

  let body: React.ReactNode;
  if (isLoading && !data) body = <LoadingCard lines={8} />;
  else if (gone)
    body = (
      <Card>
        <EmptyState icon={<Network />} title="That piece of work isn’t on the map" body="It may be hidden, an automation, or outside the period." action={<Button size="sm" icon={<Undo2 />} onClick={backToNow}>Back to now</Button>} />
      </Card>
    );
  else if (error && !data)
    body = (
      <Card>
        <EmptyState icon={<TriangleAlert />} title="Couldn’t load the map" body={(error as Error).message} action={<Button size="sm" onClick={() => refetch()}>Try again</Button>} />
      </Card>
    );
  else if (!data || !data.nodes.length)
    body = (
      <Card>
        <EmptyState
          icon={<Network />}
          title={days !== '0' ? 'Nothing in this period' : 'Nothing to connect yet'}
          body="Your work shows up here once Pilotage has read some sessions, linked to the earlier work and chats it’s about."
          action={
            <div className="row mp-empty-acts">
              {days !== '0' ? (
                <Button size="sm" onClick={() => setParam('days', '0', { dflt: '90' })}>
                  Show all time
                </Button>
              ) : (
                <Button size="sm" onClick={() => openNewSession({})}>
                  New session
                </Button>
              )}
              <Link className="btn sm ghost" to="/guide">
                How Pilotage works
              </Link>
            </div>
          }
        />
      </Card>
    );
  else
    body = (
      <>
        <div className={`mp-stage${phone ? ' phone' : ''}`}>
          <div ref={box} className="mp-canvas" tabIndex={0} onKeyDown={onStageKey} aria-describedby="mp-keys">
            {pos && posFor === data ? (
              <MapCanvas
                ref={canvas}
                nodes={data.nodes}
                links={data.links}
                pos={pos}
                center={center}
                selected={selected}
                picked={pickedIds}
                lit={lit}
                onSelect={(id) => select(id)}
                label={`Map of ${plural(data.nodes.length, 'piece')} of work around ${focusNode ? `“${focusNode.title}”` : 'now'}`}
                fitKey={`${days}|${project}|${focus || ''}`}
              />
            ) : (
              <div className="mp-wait">
                <Spinner />
              </div>
            )}
            <span id="mp-keys" className="mp-sr">
              Arrow keys move the map, plus and minus zoom, 0 fits it. The list next to the map has every piece of work on it.
            </span>
            <div className="mp-zoom">
              <IconButton icon={<Plus />} label="Zoom in" variant="secondary" onClick={() => canvas.current?.zoomBy(1.3)} />
              <IconButton icon={<Minus />} label="Zoom out" variant="secondary" onClick={() => canvas.current?.zoomBy(1 / 1.3)} />
              <IconButton icon={<Maximize />} label="Fit the map" variant="secondary" onClick={() => canvas.current?.fit()} />
            </div>
            {isPlaceholderData && (
              <div className="mp-busy" aria-live="polite">
                <Spinner size={13} /> Loading
              </div>
            )}
          </div>
          {!phone && (panel(false) || <NowPanel center={centerNodes} connected={connected} linkCount={linkCount} focusNode={focusNode} selected={selected} onSelect={(id) => select(id, true)} onHover={setLit} phone={false} />)}
        </div>
        <div className="mp-foot">
          <Legend />
          <CheckingNote checking={data.checking} />
        </div>
        {phone && <NowPanel center={centerNodes} connected={connected} linkCount={linkCount} focusNode={focusNode} selected={selected} onSelect={(id) => select(id, true)} onHover={setLit} phone />}
        {phone && panel(true)}
      </>
    );

  return (
    <HueContext.Provider value={hues}>
      <div className={`mp-page${picked.length ? ' with-tray' : ''}`}>
        <PageHeader title="Map" actions={phone ? undefined : period} />
        <Toolbar className="mp-toolbar">
          <SearchBox onPick={(n) => focusOn(n.id, n)} />
          <select className="select mp-select" value={project} onChange={(e) => setParam('project', e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {projectOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {focus && (
            <Button size="sm" variant="ghost" icon={<Undo2 />} onClick={backToNow} className="mp-back">
              Back to now
            </Button>
          )}
          {phone && period}
        </Toolbar>
        {body}
        <ContextTray picked={picked} onRemove={(id) => setPicked((l) => l.filter((x) => x.id !== id))} onClear={() => setPicked([])} />
      </div>
    </HueContext.Provider>
  );
}
