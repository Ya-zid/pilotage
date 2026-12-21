// The web app has no test runner yet: these read web/src as text and check contracts that protect users.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const src = (f) => fs.readFileSync(path.join(ROOT, 'web', 'src', f), 'utf8');

test('a logged-out or broken AI provider is named on Home and in Settings, never blamed on usage', () => {
  const bits = src('components/today/TodayBits.tsx');
  assert.doesNotMatch(bits, /usage to drop/, 'Home must not say "waiting for usage to drop" whatever the reason');
  // The server's guard reason for a setup error (server/ai/engine.js pause()) is what the web app recognises.
  assert.match(fs.readFileSync(path.join(ROOT, 'server', 'ai', 'engine.js'), 'utf8'), /pauseReason = setup \? `AI provider problem: \$\{/);
  assert.match(src('util.ts'), /if \(r\.startsWith\('AI provider problem'\)\) return 'provider';/);
  assert.match(bits, /const hold = aiHold\(ai\.guard\.reason\);/, 'Home reads the guard reason');
  assert.match(bits, /hold === 'provider' \?[\s\S]{0,200}\{ai\.guard\.reason\}[\s\S]{0,120}<Link to="\/settings#ai"/, 'a provider problem shows the reason and links to Settings → AI');
  const ai = src('components/settings/AISection.tsx');
  assert.doesNotMatch(ai, /title: 'Waiting for room in your usage',/, 'the Settings title is not the usage one for every reason');
  assert.match(ai, /title: HOLD_TITLE\[hold\]/, 'the Settings title follows the reason');
  assert.match(ai, /provider: 'AI provider problem'/);
});

test('New session: "Trust this folder" is never pre-ticked, and skipping permission prompts is said out loud', () => {
  const ns = src('components/NewSession.tsx');
  assert.match(ns, /\[trustTick, setTrustTick\] = useState\(false\)/, 'trust must start unticked on every device');
  assert.match(ns, /perm === 'bypassPermissions' && <SkipPromptsNote \/>/, 'the skip-prompts warning sits outside the folded options');
  assert.match(src('components/tasks/TaskBits.tsx'), /permissionMode === 'bypassPermissions' && <SkipPromptsNote \/>/, 'task Start shows it too');
});

test('launch progress never spins forever: New session and task Start use LaunchStatus, which gives up and links the session', () => {
  for (const f of ['components/NewSession.tsx', 'components/tasks/TaskBits.tsx']) {
    const s = src(f);
    assert.doesNotMatch(s, /function LaunchProgress\(/, `${f} keeps its own launch progress (no time-out, no session link before the phone link)`);
    assert.match(s, /<LaunchStatus launch=\{launch\} onNavigate=\{\w+\} \/>/, `${f} shows LaunchStatus`);
  }
  const ls = src('components/project/LaunchStatus.tsx');
  assert.match(ls, /\{!ready && viewLink\}/, '"View in Pilotage" as soon as the session id is known');
  assert.match(ls, /: timedOut \? <Hourglass /, 'after the time-out the icon stops spinning');
  assert.match(ls, /window\.setTimeout\(\(\) => bump\(/, 're-render at the give-up moment even when the polled record stopped changing');
  assert.doesNotMatch(ls, /d\.state === 'launched' && d\.note/, "Claude's no-terminal fallback (launched + a note) keeps polling for its phone link");
});

test('every permission mode Settings offers has a label in the New session dialog', () => {
  const opts = [...src('components/settings/General.tsx').matchAll(/\{ value: '(\w+)', label: '[^']+', hint: '[^']*(?:prompt|ask|edit|plan|Claude)[^']*' \}/gi)].map((m) => m[1]);
  assert.ok(opts.length >= 4, `found the Settings options (${opts})`);
  const labels = /const PERM_LABEL: Record<string, string> = \{([^}]+)\}/.exec(src('components/NewSession.tsx'))[1];
  for (const v of opts) assert.match(labels, new RegExp(`\\b${v}:`), `no label for "${v}" (the dialog would show the raw value)`);
});

test('Home: a brand-new user with no sessions gets one welcome with New session and the Guide, not a page of zeros', () => {
  const today = src('pages/Today.tsx');
  assert.match(today, /const fresh = o\.counts\.sessions === 0 && o\.index\.firstDone && !o\.live\.length;/, 'the welcome waits for the first index and needs no session at all');
  assert.match(today, /fresh \? <Welcome phone=\{phone\} \/> : <PulseTiles /, 'the welcome takes the place of the zero tiles');
  assert.match(today, /\(!fresh \|\| tasks > 0\) && <TodayPlan /, '"Nothing planned" is not the only next step');
  const home = src('components/today/HomeSections.tsx');
  const welcome = /export function Welcome\([\s\S]*?\n\}\n/.exec(home)?.[0] || '';
  assert.match(welcome, /<EmptyState[\s\S]*title=\{`No Claude Code sessions on \$\{phone \? 'your computer' : 'this computer'\} yet`\}/, 'one EmptyState says why the page is empty');
  assert.match(welcome, /onClick=\{\(\) => openNewSession\(\{\}\)\}[^>]*>\s*New session\s*<\/Button>/, 'its button opens the New session dialog');
  assert.match(welcome, /<Link to="\/guide"/, 'it points to the Guide');
});

test('live updates: coding-tool changes and growing turns reach every open device', () => {
  const api = src('api.ts');
  const map = /const KIND_TO_KEYS: Record<string, string\[\]> = \{([\s\S]*?)\n\};/.exec(api)[1];
  const keys = (kind) => (new RegExp(`\\b${kind}: \\[([^\\]]*)\\]`).exec(map)?.[1] || '').split(',').map((s) => s.trim().replace(/'/g, ''));
  assert.ok(keys('settings').includes('harnesses'), 'settings → harnesses (New session agent list, Sessions filter)');
  assert.ok(keys('sessions').includes('turn'), 'sessions → turn (an open tool-call list on a live turn)');
  const prov = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'providers.js'), 'utf8');
  const patch = prov.slice(prov.indexOf("route('PATCH', '/api/harnesses'"), prov.indexOf("route('PATCH', '/api/harnesses'") + 2500);
  assert.match(patch, /broadcast\('settings'\)/, 'PATCH /api/harnesses tells open devices');
});

test('Home does not poll the network status (each /api/net runs Windows tools on WSL), and its advice fits the platform', () => {
  const home = src('components/today/HomeSections.tsx');
  const setup = /export function PhoneSetup\(\)[\s\S]*?\n\}\n/.exec(home)[0];
  assert.doesNotMatch(setup, /useNet|useDevices/, 'nothing is fetched once the callout is dismissed');
  assert.match(home, /useNetOnce\(\)/);
  assert.doesNotMatch(/export const useNetOnce = [^\n]*/.exec(src('api.ts'))[0], /refetchInterval/);
  assert.match(home, /net\.mode === 'off'/, 'Linux/macOS without PILOTAGE_LAN_BIND get the right advice');
});

test('"Needs you" signals: the tab title counts waiting sessions; opt-in notifications only for new ones, in the background', () => {
  const ny = src('needsYou.ts');
  assert.match(ny, /document\.title = waiting\.length \? `\(\$\{waiting\.length\}\) \$\{base\.current\}` : base\.current;/);
  assert.match(ny, /if \(!before \|\| !document\.hidden \|\| !notifyEnabled\(\)\) return;/, 'never on the first load, never for a visible tab, only when opted in');
  assert.match(ny, /if \(before\.has\(s\.id\)\) continue;/, 'one notification per session that starts waiting');
  assert.match(src('main.tsx'), /useNeedsYouSignals\(\);/);
  assert.match(src('components/settings/General.tsx'), /<NotifyCard \/>/);
});

test('Home warns when running sessions edit the same files, and sessions offer "Continue fresh" with a recap', () => {
  assert.match(src('pages/Today.tsx'), /<Collisions items=\{o\.attention\.filter\(\(a\) => a\.kind === 'collision'\)\} \/>/);
  assert.match(src('components/today/HomeSections.tsx'), /export function Collisions\(/);
  const actions = src('components/session/SessionActions.tsx');
  assert.match(actions, /key: 'fresh'/);
  assert.match(actions, /\/api\/sessions\/\$\{encodeURIComponent\(s\.id\)\}\/recap/);
  // The recap is mostly AI-written (digests, next step): the session it seeds asks before acting.
  assert.match(actions, /openNewSession\(\{ projectId: r\.projectId \|\| s\.projectId \|\| undefined, prompt: r\.prompt, aiPrompt: true \}\)/);
});

test('AI-seeded sessions: Home focus and a new project\'s first session say aiPrompt; dialogs say they ask before acting', () => {
  assert.match(src('components/today/HomeSections.tsx'), /openNewSession\(\{ projectId: p\.projectId \|\| undefined, prompt: p\.action, name: sessionName\(p\.title\), aiPrompt: true \}\)/, 'focus "Start" marks its prompt as AI-written');
  assert.match(src('components/ideas/NewProjectDialog.tsx'), /title: 'First session', aiPrompt: true \}/, 'a new project\'s first session reads an AI-made CLAUDE.md');
  const ns = src('components/NewSession.tsx');
  assert.match(ns, /ideaId: pre\?\.ideaId, aiPrompt: aiPrompt \|\| undefined \}/, 'New session passes the flag to /api/launch');
  assert.match(ns, /\{aiPrompt && claudeOnly && <AiPromptNote \/>\}/, 'and says so');
  assert.match(ns, /const perm = aiPrompt && settingsPerm \?/, 'the Options line shows the mode that will really be used');
  assert.match(src('components/tasks/TaskBits.tsx'), /\{it\.ai \? <AiPromptNote \/> : /, 'task Start of a suggested task says it asks first');
  assert.match(src('components/project/CreateFlow.tsx'), /hint=\{launch !== 'none' \? 'It asks before acting, whatever Settings says/, 'spin-off / new project: the kickoff asks first');
  // …which is what the server does.
  const server = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
  assert.match(server, /permissionMode: body\.aiPrompt === true \? askFirstMode\(/);
});

test('the Map: a page in the sidebar, More and the palette, "See on the map" from a project, live refresh of related work', () => {
  assert.match(src('main.tsx'), /const MapPage = lazy\(\(\) => import\('\.\/pages\/Map'\)\);/);
  assert.match(src('main.tsx'), /<Route path="map" element=\{<Suspense fallback=\{<LoadingCard \/>\}><MapPage \/><\/Suspense>\} \/>/);
  const layout = src('components/Layout.tsx');
  assert.match(layout, /sub\('\/map', <Network size=\{15\} \/>, 'Map'\)/, 'sidebar');
  assert.match(layout, /const moreActive = \[[^\]]*'\/map'/, 'the More tab lights up on the Map');
  assert.match(src('pages/More.tsx'), /\{ to: '\/map', icon: <Network \/>, label: 'Map' \}/, 'More menu on the phone');
  assert.match(src('components/CommandPalette.tsx'), /key: 'map'[^\n]*also: '[^']*where did i work on this[^']*'[^\n]*go\('\/map'\)/, 'the palette finds it by what it answers');
  assert.match(src('components/project/ProjectHeader.tsx'), /label: 'See on the map'[^\n]*navigate\(`\/map\?project=\$\{p\.id\}`\)/);
  // the old folder-tree map is gone, web and types
  assert.equal(fs.existsSync(path.join(ROOT, 'web', 'src', 'types-map.ts')), false, 'types-map.ts is deleted');
  for (const f of ['api.ts', 'api-extra.ts', 'pages/Map.tsx', 'components/session/ChatRows.tsx']) assert.doesNotMatch(src(f), /types-map|useGraph|\/api\/graph/, `${f} still uses the old graph`);
  const map = /const KIND_TO_KEYS: Record<string, string\[\]> = \{([\s\S]*?)\n\};/.exec(src('api.ts'))[1];
  assert.doesNotMatch(map, /'graph'/);
  // new turns, digests and link checks, project names and imported chats all change what is related
  for (const kind of ['sessions', 'live', 'projects', 'ai-data', 'chats']) assert.match(map, new RegExp(`\\b'?${kind}'?: \\[[^\\]]*'related'`), `${kind} → related`);
  // the AI link checks are named in Settings → AI like the other jobs
  const common = src('components/settings/common.tsx');
  assert.match(common, /links: 'Related work'/);
  assert.match(common, /links: 'the related-work check'/);
  const hooks = src('api-extra.ts');
  assert.match(hooks, /queryKey: \['related', 'map', qs\][^\n]*api<RelatedResponse>\(`\/api\/related\?\$\{qs\}`\)/);
  assert.match(hooks, /queryKey: \['related', 'of', qs\][^\n]*`\/api\/related\/of\?\$\{qs\}`/);
  assert.match(hooks, /queryKey: \['related-search', q, limit\][^\n]*`\/api\/related\/search\?q=\$\{encodeURIComponent\(q\)\}/);
  // Review #4: each related GET can rebuild the server's corpus. Search and the Session card don't follow every new turn
  // of every live session; they follow AI data, chats and project changes (and the card its own session's blocks).
  for (const key of ['related-search', 'related-session']) {
    for (const kind of ['ai-data', 'chats', 'projects']) assert.match(map, new RegExp(`\\b'?${kind}'?: \\[[^\\]]*'${key}'`), `${kind} → ${key}`);
    for (const kind of ['sessions', 'live']) assert.doesNotMatch(map, new RegExp(`\\b'?${kind}'?: \\[[^\\]]*'${key}'`), `${kind} must not refetch ${key}`);
  }
  assert.match(hooks, /queryKey: \['related-session', session, version, limit\]/);
  // Review #2: no GET spends AI; looking at a node is a POST
  assert.match(hooks, /export const relatedLook = \(id: string\) => api<RelatedLook>\('\/api\/related\/look', \{ method: 'POST', body: \{ id \} \}\);/);
  const mapPage = src('pages/Map.tsx');
  assert.match(mapPage, /for \(const id of \[focus, selected\]\) \{\s*if \(!id \|\| looked\.current\.has\(id\)\) continue;\s*looked\.current\.add\(id\);\s*relatedLook\(id\)\.catch\(\(\) => \{\}\);/, 'a panel or a focus asks once per node per page view, errors ignored');
  assert.match(hooks, /`\/api\/related\/brief\?ids=\$\{ids\.map\(encodeURIComponent\)\.join\(','\)\}`/);
  // the README screenshots wait for the new map, not the old one's shapes
  const shoot = fs.readFileSync(path.join(ROOT, 'scripts', 'demo', 'shoot.mjs'), 'utf8');
  assert.match(shoot, /waitForSelector\('\.mp-svg \.mp-node'/);
  assert.match(shoot, /shot\(p\.page, 'phone-map', '\/map', \{ prepare: mapReady \}\)/);
});

test('the Map: "now" in the middle, reasons on hover and in words, search, focus, context tray; text only, tokens only', () => {
  const page = src('pages/Map.tsx');
  assert.match(page, /const focus = isNodeId\(params\.get\('focus'\)\) \? params\.get\('focus'\)! : null;/, 'a focus from the URL is checked before it is sent');
  assert.match(src('components/map/model.ts'), /export const isNodeId = [^\n]*\/\^b:\[\\w\.-\]\{8,160\}:\\d\{1,6\}\$\/\.test\(s\) \|\| \/\^c:\[A-Za-z0-9-\]\{8,64\}\$\/\.test\(s\)/, 'the same id shapes the server accepts');
  assert.match(page, /<SearchBox onPick=\{\(n\) => focusOn\(n\.id, n\)\} \/>/, 'picking a search result focuses it');
  assert.match(page, /Back to now/);
  assert.match(page, /<CheckingNote checking=\{data\.checking\} \/>/, 'says when AI checks are off or catching up');
  // Review #12: while AI work is held (paused, usage limit, call cap) it says so instead of "Checking N links"
  const note = /export function CheckingNote[\s\S]*?\n\}\n/.exec(src('components/map/MapPanel.tsx'))[0];
  assert.match(note, /if \(checking\.held\)[\s\S]*AI checks are paused: \{heldWhy\(checking\.held\)\}/);
  assert.ok(note.indexOf('checking.held') < note.indexOf('checking.pending > 0'), 'held wins over "Checking N links"');
  assert.match(page, /<EmptyState\s+icon=\{<Network \/>\}/, 'an empty state for a new user');
  assert.match(page, /className="mp-canvas" tabIndex=\{0\} onKeyDown=\{onStageKey\}/, 'the map itself takes the keyboard');
  assert.match(page, /<NowPanel center=\{centerNodes\} connected=\{connected\}/, 'nothing selected: the list says what now is connected to');
  assert.match(src('components/map/MapPanel.tsx'), /reason=\{link \? linkReason\(link\) : /, 'each connected row says why');
  const canvas = src('components/map/MapCanvas.tsx');
  assert.match(canvas, /addEventListener\('wheel', onWheel, \{ passive: false \}\)/, 'wheel zoom keeps the page still');
  assert.match(canvas, /if \(pts\.length >= 2 && g\.dist\)/, 'pinch with two pointers');
  assert.match(canvas, /setPointerCapture\(e\.pointerId\)/, 'drag keeps going outside the map');
  assert.match(canvas, /prefers-reduced-motion: reduce/, 'no animated fit with reduced motion');
  assert.match(canvas, /className="mp-hit"/, 'lines have a wide hover target');
  assert.match(canvas, /<div className="mp-tip-t">\{linkReason\(l\)\}<\/div>/, 'hovering a line says why');
  assert.match(canvas, /setTip\(\{ kind: 'link', i: g\.link, [^\n]*pinned: true \}\)/, 'tapping a line (phone) says why too');
  assert.match(canvas, /const pad = narrow\(w\) \? \{ l: 16, r: 16, t: 28, b: 64 \} : \{ l: 72, r: 72, t: 32, b: 32 \};/, 'the fit leaves room for the zoom buttons and the labels');
  const css = fs.readFileSync(path.join(ROOT, 'web', 'src', 'pages', 'Map.css'), 'utf8');
  assert.match(css, /\.mp-edge\.unsure \.mp-line \{\s*stroke-dasharray/, 'unconfirmed links are dashed');
  assert.match(css, /\.mp-edge\.k-continued \.mp-line \{\s*stroke: var\(--text-4\);/, 'the same session going on is a thin grey line');
  assert.match(css, /\.mp-svg \{[^}]*touch-action: none;/, 'pinch is the map’s, not the browser’s');
  assert.match(css, /\.mp-panel\.sheet \{[^}]*bottom: calc\(var\(--tabbar-h, 60px\) \+ env\(safe-area-inset-bottom\)\);/, 'phone: the panel is a sheet above the tab bar');
  assert.match(css, /\.mp-page\.with-tray \.mp-panel\.sheet \{\s*bottom: calc\(var\(--tabbar-h, 60px\) \+ env\(safe-area-inset-bottom\) \+ 116px\);/, '…and above the tray');
  // Review #14: on a phone the picks stay visible and droppable (a row that scrolls sideways, each with its ✕)
  const phoneCss = css.slice(css.indexOf('@media (max-width: 860px)'));
  assert.doesNotMatch(phoneCss, /\.mp-tray-items(,[^{]*)?\s*\{\s*display: none;/, 'the picks are not hidden on a phone');
  assert.match(phoneCss, /\.mp-tray-items \{\s*flex: 1 1 100%;\s*overflow-x: auto;/);
  assert.match(phoneCss, /\.mp-tray-x \{\s*width: 36px;\s*height: 36px;/);
  assert.match(css, /\.mp-zoom \.btn \{\s*width: 40px;\s*height: 40px;/, 'phone tap targets');
  const rel = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'map', 'related.css'), 'utf8');
  assert.match(rel, /\.rw-row \{[^}]*min-height: 44px;/, 'related rows are big enough to tap');
  for (const [f, c] of [['Map.css', css], ['related.css', rel]]) {
    assert.doesNotMatch(c, /#[0-9a-f]{3,8}\b/i, `${f}: no raw colours`);
    assert.doesNotMatch(c, /prefers-color-scheme/, `${f}: themes come from the tokens`);
  }
  for (let i = 0; i < 8; i++) assert.match(rel, new RegExp(`\\.pc-${i} \\{ --pc: `), `project hue ${i}`);
  // titles, reasons and summaries come from transcripts and claude.ai: text only
  const files = ['pages/Map.tsx', 'components/session/RelatedWork.tsx', ...fs.readdirSync(path.join(ROOT, 'web', 'src', 'components', 'map')).filter((f) => /\.tsx?$/.test(f)).map((f) => `components/map/${f}`)];
  for (const f of files) assert.doesNotMatch(src(f), /dangerouslySetInnerHTML|innerHTML/, `${f} renders text only`);
});

test('the Map panel: open the session at the block, resume, claude.ai in a new tab, focus, "Use as context" (five at most)', () => {
  const panel = src('components/map/MapPanel.tsx');
  assert.match(panel, /if \(e\.key !== 'Escape' \|\| document\.querySelector\('\.overlay'\)\) return;/, 'Esc closes the panel, not a dialog above it');
  assert.match(panel, /<a className="btn sm" href=\{chat\} target="_blank" rel="noreferrer noopener">/, 'claude.ai opens in a new tab without a referrer');
  assert.match(panel, /openNewSession\(\{ resumeId: n\.sessionId, projectId: n\.projectId \|\| undefined \}\)/, 'Resume');
  assert.match(panel, /<Link className="btn sm" to=\{open\}>\s*Open session/, 'Open session');
  assert.match(panel, /useRelatedOf\(\{ id: node\.id, limit: 15 \}\)/, '"Linked because" comes from /api/related/of');
  assert.match(panel, /onClick=\{\(\) => onFocus\(m\.id\)\}/, 'a linked row focuses it');
  assert.match(panel, /disabled=\{!picked && !canPick\}/, 'no sixth piece');
  const model = src('components/map/model.ts');
  assert.match(model, /export const MAX_PICK = 5;/);
  assert.match(model, /return `\/sessions\/\$\{encodeURIComponent\(n\.sessionId\)\}\$\{typeof n\.turn === 'number' \? `\?turn=\$\{n\.turn\}` : ''\}`;/, 'a block opens at its first turn');
  assert.match(model, /n\.kind === 'chat' && n\.url && \/\^https:\\\/\\\/claude\\\.ai\\\/\/\.test\(n\.url\)/, 'only claude.ai links are opened');
  assert.match(src('pages/Map.tsx'), /list\.length >= MAX_PICK \? list : \[\.\.\.list, n\]/, 'the page keeps five at most');
  // the brief → the New session dialog, prefilled, asking before acting
  const bits = src('components/map/bits.tsx');
  assert.match(bits, /const pick = ids\.slice\(0, MAX_PICK\);\s*const r = await relatedBrief\(pick\)/);
  assert.match(bits, /openNewSession\(\{ projectId: r\.projectId \|\| fallbackProjectId \|\| undefined, prompt: r\.prompt, aiPrompt: true \}\);/);
  // picks the server no longer knows are left out of the brief (`dropped`): say how many, and the tray forgets them
  assert.match(bits, /const dropped = \(r\.dropped \|\| \[\]\)\.filter\(\(id\) => id !== optional\);\s*if \(dropped\.length\) \{\s*toast\(`\$\{plural\(dropped\.length, 'picked piece'\)\} left out: no longer on the map`\);\s*onDropped\?\.\(dropped\);/);
  const tray = src('components/map/ContextTray.tsx');
  assert.match(tray, /start\(picked\.map\(\(n\) => n\.id\), \{ onDropped: \(ids\) => ids\.forEach\(onRemove\) \}\)/);
  assert.match(tray, /if \(!picked\.length\) return null;/, 'no tray until something is picked');
  const search = src('components/map/SearchBox.tsx');
  assert.match(search, /role="combobox"/);
  assert.match(search, /e\.key === 'ArrowDown'[\s\S]*e\.key === 'ArrowUp'[\s\S]*e\.key === 'Enter'[\s\S]*if \(show && r\) pick\(r\.node\);/, '↑ ↓ Enter');
});

test('the Session page: "Related work" with reasons and "New session with this context"; ?turn= opens the conversation there', () => {
  const card = src('components/session/RelatedWork.tsx');
  assert.match(card, /useSessionRelated\(s\.id, version, SHOWN, s\.kind !== 'automation'\)/);
  assert.match(card, /const version = `\$\{s\.hidden \? 'h' : ''\}\$\{s\.blocksDetail\.map\(\(b\) => `\$\{b\.i0\}\$\{b\.digest \? 'd' : ''\}`\)\.join\(','\)\}`;/, 'refetched when its own blocks change');
  assert.match(card, /const SHOWN = 5;/);
  assert.match(card, /if \(!related\.length\) return null;/, 'hidden when nothing is related');
  assert.match(card, /reason=\{linkReason\(link\)\}/, 'each row says why');
  assert.match(card, /const ids = \[\.\.\.\(own \? \[own\] : \[\]\), \.\.\.related\.map\(\(r\) => r\.node\.id\)\]\.slice\(0, MAX_PICK\);/, "this session's latest work leads the brief");
  assert.match(card, /onClick=\{\(\) => start\(ids, \{ fallbackProjectId: s\.projectId, optional: own \}\)\}/, 'and is left out quietly if the server does not know it');
  assert.match(src('components/map/bits.tsx'), /e instanceof ApiError && e\.status === 404 && optional && rest\.length && rest\.length < pick\.length\) return relatedBrief\(rest\)/);
  assert.match(src('components/session/SessionDetails.tsx'), /<div className="sx-rail">\s*<RelatedWork s=\{s\} \/>/);
  const page = src('pages/Session.tsx');
  assert.match(page, /const focusTurn = turnParam && \/\^\\d\{1,7\}\$\/\.test\(turnParam\) \? Number\(turnParam\) : null;/);
  assert.match(page, /<Conversation key=\{focusTurn \?\? 'latest'\} s=\{s\} focusTurn=\{focusTurn\} \/>/);
  const conv = src('components/session/Conversation.tsx');
  assert.match(conv, /if \(window\.location\.hash \|\| seek\.current\) return;/, 'no jump to the latest turn while opening at one');
  assert.match(conv, /turns\?limit=\$\{SEEK_PAGE\}&before=\$\{first\.i\}/, 'older pages until the turn is in');
  assert.match(conv, /sk\.pages < SEEK_PAGES/, 'and not forever');
  assert.match(conv, /data-key=\{`b\$\{b\.key\}`\}/, 'the work block header is the target');
  assert.match(conv, /if \(seekMerged\.current\) \{\s*seekMerged\.current = false;\s*lastCount\.current = turns\.length;\s*return;/, 'older turns are not counted as new messages');
});

const runTs = (t, script) => {
  const probe = spawnSync(process.execPath, ['--experimental-strip-types', '-e', '1'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('this Node cannot strip TypeScript types');
    return null;
  }
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
};
const LAYOUT_TS = JSON.stringify(path.join(ROOT, 'web', 'src', 'components', 'map', 'layout.ts'));

test('the Map layout: the middle in the middle, strong links short, deterministic, no overlaps, quick, shaped like the screen', (t) => {
  const out = runTs(
    t,
    `
    import { layoutRelated, radius } from ${LAYOUT_TS};
    let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const nodes = [], links = [], center = [];
    for (let i = 0; i < 6; i++) { const id = 'b:sessionabc' + (i % 3) + ':' + i * 10; nodes.push({ id, effort: rnd() }); center.push(id); }
    for (let i = 0; i < 54; i++) {
      const id = 'b:othersession' + i + ':' + i; nodes.push({ id, effort: rnd() });
      links.push({ source: center[i % 6], target: id, weight: i % 2 ? 0.9 : 0.2, kind: 'similar' });
      if (i > 3 && i % 4 === 0) links.push({ source: 'b:othersession' + (i - 3) + ':' + (i - 3), target: id, weight: 0.4, kind: 'similar' });
    }
    links.push({ source: center[0], target: center[3], weight: 1, kind: 'continued' });
    const t0 = performance.now();
    const a = layoutRelated(nodes, links, center, undefined, { aspect: 1.6 });
    const ms = performance.now() - t0;
    const b = layoutRelated([...nodes].reverse(), [...links].reverse(), center, undefined, { aspect: 1.6 });
    let same = true, finite = true, overlaps = 0;
    for (const n of nodes) { const p = a.get(n.id), q = b.get(n.id); if (Math.abs(p.x - q.x) > 1e-6 || Math.abs(p.y - q.y) > 1e-6) same = false; if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) finite = false; }
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) { const p = a.get(nodes[i].id), q = a.get(nodes[j].id); if (Math.hypot(p.x - q.x, p.y - q.y) < radius(nodes[i]) + radius(nodes[j])) overlaps++; }
    const dist = (id) => Math.hypot(a.get(id).x, a.get(id).y);
    const midMax = Math.max(...center.map(dist));
    const others = nodes.filter((n) => !center.includes(n.id)).map((n) => dist(n.id)).sort((x, y) => x - y);
    const len = (l) => Math.hypot(a.get(l.source).x - a.get(l.target).x, a.get(l.source).y - a.get(l.target).y);
    const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const strong = avg(links.filter((l) => l.weight === 0.9).map(len)), weak = avg(links.filter((l) => l.weight === 0.2).map(len));
    // one centre: right in the middle
    const one = layoutRelated(nodes.slice(0, 1).concat(nodes.slice(6, 20)), links.filter((l) => l.source === center[0]), [center[0]]);
    const oneD = Math.hypot(one.get(center[0]).x, one.get(center[0]).y);
    // a phone: taller than wide
    const tall = layoutRelated(nodes, links, center, undefined, { aspect: 0.75 });
    const box = (m) => { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const p of m.values()) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); } return { w: x1 - x0, h: y1 - y0 }; };
    // a refresh with one more node: the rest barely moves
    const more = [...nodes, { id: 'b:newsession1:0', effort: 0.5 }];
    const c = layoutRelated(more, [...links, { source: center[1], target: 'b:newsession1:0', weight: 0.8, kind: 'similar' }], center, a, { aspect: 1.6 });
    let drift = 0; for (const n of nodes) drift = Math.max(drift, Math.hypot(c.get(n.id).x - a.get(n.id).x, c.get(n.id).y - a.get(n.id).y));
    const near = Math.hypot(c.get('b:newsession1:0').x - c.get(center[1]).x, c.get('b:newsession1:0').y - c.get(center[1]).y);
    console.log(JSON.stringify({ ms, same, finite, overlaps, midMax, median: others[others.length >> 1], strong, weak, oneD, wide: box(a), tall: box(tall), drift, near }));
  `,
  );
  if (!out) return;
  assert.equal(out.same, true, 'the same map always looks the same, whatever order the server sends');
  assert.equal(out.finite, true);
  assert.equal(out.overlaps, 0, 'nodes never sit on each other');
  assert.ok(out.ms < 400, `60 nodes laid out in ${Math.round(out.ms)} ms`);
  assert.ok(out.oneD < 5, `one middle node sits in the middle (${out.oneD.toFixed(1)})`);
  assert.ok(out.midMax < out.median, `the middle nodes are nearer the middle than most others (${Math.round(out.midMax)} < ${Math.round(out.median)})`);
  assert.ok(out.strong < out.weak * 0.75, `strong links are shorter (${Math.round(out.strong)} vs ${Math.round(out.weak)})`);
  assert.ok(out.wide.w > out.wide.h, 'a wide screen gets a wide map');
  assert.ok(out.tall.h > out.tall.w, 'a phone gets a tall map');
  assert.ok(out.drift < 60, `a refresh moves known nodes at most a little (${Math.round(out.drift)})`);
  assert.ok(out.near < 260, `a new node lands near what it is linked to (${Math.round(out.near)})`);
});

test('the Map labels never pile up or cover nodes: each tries four sides, the selected one always shows', (t) => {
  const out = runTs(
    t,
    `
    import { placeLabels, clipLabel } from ${LAYOUT_TS};
    // a cluster: twelve neighbours a few pixels apart, with long names
    const items = [{ id: 'sel', x: 0, y: 0, r: 8, label: 'Waitlist sign-up page', force: true }];
    for (let i = 0; i < 12; i++) items.push({ id: 'n' + i, x: (i % 3) * 14, y: Math.floor(i / 3) * 8, r: 4, label: 'SMS waitlist alert test, second try ' + i });
    items.push({ id: 'far', x: 900, y: 900, r: 4, label: 'Far away' });
    // a node right under 'side' takes the spot below, so its label goes to another side
    items.push({ id: 'side', x: 400, y: 0, r: 6, label: 'Demo logins' });
    const nodes = items.map(({ id, x, y, r }) => ({ id, x, y, r })).concat([{ id: 'blocker', x: 400, y: 22, r: 8 }]);
    const placed = placeLabels(items, 12, nodes);
    let overlaps = 0, covers = 0;
    for (let i = 1; i < placed.length; i++) for (let j = 0; j < i; j++) { const a = placed[i].box, b = placed[j].box; if (a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0) overlaps++; }
    for (const l of placed.slice(1)) for (const c of nodes) if (c.id !== l.id && c.x + c.r > l.box.x0 && c.x - c.r < l.box.x1 && c.y + c.r > l.box.y0 && c.y - c.r < l.box.y1) covers++;
    const side = placed.find((l) => l.id === 'side');
    // near the right edge of the visible map: the label goes to the left of its node instead of running off
    const area = { x0: -100, y0: -100, x1: 1040, y1: 1000 };
    const edge = placeLabels([{ id: 'edge', x: 1000, y: 500, r: 6, label: 'Weekly revenue digest in Slack' }], 12, [], 34, area)[0];
    const forced = placeLabels([{ id: 'f', x: 1035, y: 995, r: 6, label: 'Weekly revenue digest in Slack', force: true }], 12, [], 34, area)[0];
    console.log(JSON.stringify({ ids: placed.map((l) => l.id), overlaps, covers, side: side && side.anchor + (side.y < 0 ? ':above' : ''), clip: clipLabel('Recruitment module finished and the time-clock connector tools', 34), edge: edge && { anchor: edge.anchor, inside: edge.box.x1 <= area.x1 }, forcedInX: forced && forced.box.x1 <= area.x1 + 1e-9 && forced.box.x0 >= area.x0 }));
  `,
  );
  if (!out) return;
  assert.equal(out.ids[0], 'sel', 'the selected node is named first');
  assert.ok(out.ids.includes('far'), 'a label with room is kept');
  assert.ok(out.ids.length < 9, `the pile is thinned (${out.ids.length} of 15 kept)`);
  assert.equal(out.overlaps, 0, 'no label overlaps another');
  assert.equal(out.covers, 0, 'no label (but the forced one) covers a node');
  assert.ok(out.side && out.side !== 'middle', `a label with a node below it moves to another side (${out.side})`);
  assert.ok(out.clip.length <= 34 && out.clip.endsWith('…'), `long titles are clipped on a word (${out.clip})`);
  assert.deepEqual(out.edge, { anchor: 'end', inside: true }, 'a label at the edge of the map moves inside it');
  assert.equal(out.forcedInX, true, 'a forced label slides inside the map');
  assert.match(src('components/map/MapCanvas.tsx'), /placeLabels\(labelItems\(nodes, links, pos, byId, center, selected, hoverNode, hi\), fs, circles, narrow\(w\) \? 24 : 34, area\)/, 'the canvas places labels inside the visible map');
});

test('claude.ai chats: imported from Settings → Sources on the PC, read-only in Sessions, search and the palette', () => {
  const sources = src('components/settings/Sources.tsx');
  const card = /function ClaudeAiCard\(\)[\s\S]*?\n\}\n/.exec(sources)?.[0] || '';
  assert.match(sources, /<ClaudeAiCard \/>/);
  assert.match(card, /actions=\{viaLan \? <PcOnly text="Import on the PC" \/> : null\}/, 'PC only, said on the phone');
  assert.match(card, /<fieldset className="stack-lg bare-fieldset" disabled=\{viaLan\}>/);
  assert.match(card, /await chatsImport\(path\.trim\(\)\)/);
  assert.match(card, /window\.confirm\('Forget the imported claude\.ai chats\?/, 'removing asks first');
  const rows = src('components/session/ChatRows.tsx');
  assert.match(rows, /href=\{c\.url\} target="_blank" rel="noreferrer noopener"/, 'opens in claude.ai, no referrer');
  assert.doesNotMatch(rows, /resume|openNewSession/i, 'a chat cannot be resumed here');
  const sessions = src('pages/Sessions.tsx');
  assert.match(sessions, /\['claude', 'codex', 'gemini', 'claude-ai'\]\.includes\(params\.get\('harness'\)/);
  assert.match(sessions, /\{\(chatCount > 0 \|\| chatsOnly\) && <option value="claude-ai">claude\.ai<\/option>\}/);
  assert.match(sessions, /chatsOnly \? \(\s*<ChatsView q=\{qd\} project=\{project\} \/>/);
  assert.match(sessions, /<Section title="claude\.ai chats" count=\{deepChats\.length\}>/, 'search finds chats too');
  assert.match(src('components/CommandPalette.tsx'), /group: 'claude\.ai chats'[^\n]*window\.open\(c\.url, '_blank', 'noopener,noreferrer'\)/);
  const map = /const KIND_TO_KEYS: Record<string, string\[\]> = \{([\s\S]*?)\n\};/.exec(src('api.ts'))[1];
  assert.match(map, /chats: \['chats', 'related', 'related-search', 'related-session', 'search'\]/);
  const route = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'chats.js'), 'utf8');
  assert.match(route, /'\/api\/chats\/import',[\s\S]*?\{ localOnly: true \}/, 'the import route is PC-only on the server too');
});

test('"Make it a project" keeps its success screen when the last possible project is accepted', () => {
  const sc = src('components/ideas/ScoutCards.tsx');
  const body = sc.slice(sc.indexOf('export function ScoutCards('));
  assert.equal((body.match(/\{dialog\}/g) || []).length, 1, 'the dialog is rendered at one place only');
  assert.match(body, /const keep = \(body: ReactNode\) => \(\s*<>\s*\{body\}\s*\{dialog\}\s*<\/>\s*\);/, 'one wrapper puts it after whatever the list shows');
  const returns = body.match(/\breturn\b[^\n]*/g) || [];
  assert.ok(returns.length >= 4, `found the returns (${returns.length})`);
  for (const r of returns) assert.match(r, /^return keep\(/, `every branch keeps the dialog in place: ${r}`);
  const ov = src('components/project/OverviewTab.tsx');
  const pp = /function PossibleProjects\([\s\S]*?\n\}\n/.exec(ov)[0];
  assert.match(pp, /if \(!n && !making\) return null;/, 'the project Overview keeps the list mounted while the dialog is open');
  assert.match(pp, /<ScoutCards [^>]*onDialog=\{setMaking\}/);
});

test('New project, Spin off and task Start offer "Trust this folder" (unticked) and send it, so phone launches do not wait at the PC', () => {
  const flow = src('components/project/CreateFlow.tsx');
  const opts = /export function CreateOptions\([\s\S]*?\n\}\n/.exec(flow)[0];
  assert.match(opts, /const askTrust = launch !== 'none' && !settings\?\.settings\.launch\.trustFolders;/, 'asked only when a session starts and trust is not automatic');
  assert.match(opts, /\{askTrust && <TrustFolderCheck checked=\{trust\} onChange=\{setTrust\}/);
  for (const f of ['components/project/NewProjectDialog.tsx', 'components/project/SpinoffDialog.tsx']) {
    const s = src(f);
    assert.match(s, /const \[trust, setTrust\] = useState\(false\);/, `${f}: never pre-ticked`);
    assert.match(s, /trust: launch !== 'none' && trust,/, `${f}: sent with Create`);
    assert.match(s, /<CreateOptions [^>]*trust=\{trust\} setTrust=\{setTrust\}/, `${f}: shown`);
  }
  const task = src('components/tasks/TaskBits.tsx');
  assert.match(task, /const \[trustTick, setTrustTick\] = useState\(false\);/, 'task Start: never pre-ticked');
  assert.match(task, /\{askTrust && <TrustFolderCheck checked=\{trustTick\} onChange=\{setTrustTick\} \/>\}/);
  assert.match(task, /await start\(it\.id, mode, resume, askTrust && trustTick\)/);
  assert.match(src('components/tasks/model.ts'), /`\/api\/work\/\$\{id\}\/start`, \{ method: 'POST', body: \{ mode, resume, trust \} \}/);
  const work = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'work.js'), 'utf8');
  const startRoute = work.slice(work.indexOf("'/api/work/([\\\\w-]{4,40})/start'"), work.indexOf('await launch({', work.indexOf("'/api/work/([\\\\w-]{4,40})/start'")));
  assert.match(startRoute, /await ctx\.trustBeforeLaunch\?\.\(cwd, body\.trust === true,/, 'the task Start route answers it before launching');
  assert.match(work, /await ctx\.trustBeforeLaunch\?\.\(made\.dir, body\.trust === true, 'new project'\);/, 'new folders: the same step');
  assert.doesNotMatch(work, /trustFolder\(/, 'one trust step, no copy of it in the routes');
  // That step is claude-trust.js's helper, bound to the settings and the log once (server/index.js → ctx).
  const index = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
  assert.match(index, /const trustBeforeLaunch = \(cwd, asked, why\) => trustForLaunch\(cwd, \{ asked, auto: !!store\.settings\.launch\.trustFolders, why, log, show: tildePath \}\);/);
  assert.match(index, /\n  trustBeforeLaunch, \/\/ the Settings → Trust folders step/);
});

test('dialogs manage focus: it moves in on open, Tab stays inside, it goes back on close, the title names the dialog', () => {
  const ui = src('components/ui.tsx');
  const modal = /export function Modal\([\s\S]*?\n\}\n/.exec(ui)[0];
  assert.match(modal, /role="dialog" aria-modal="true" aria-labelledby=\{title !== undefined \? titleId : undefined\} tabIndex=\{-1\}/, 'named by its title, focusable itself');
  assert.match(modal, /<h2 id=\{titleId\}>\{title\}<\/h2>/);
  assert.match(modal, /const \[opener\] = useState\(\(\) => \(typeof document !== 'undefined' \? \(document\.activeElement/, 'the opener is read before a child autoFocus moves focus');
  assert.match(modal, /if \(box && !box\.contains\(document\.activeElement\)\) \{[\s\S]{0,200}\(first \|\| box\)\.focus\(/, 'focus moves into the dialog on open (a child autoFocus wins)');
  assert.match(modal, /phoneSheets\(\) \? null : focusables\(box\)/, 'on a phone the sheet itself takes focus (no keyboard pop-up)');
  assert.match(modal, /e\.key === 'Tab' && top\(\)[\s\S]{0,500}els\[els\.length - 1\]\.focus\(\)[\s\S]{0,200}els\[0\]\.focus\(\)/, 'Tab and Shift+Tab cycle inside the top dialog');
  assert.match(modal, /opener\.isConnected[\s\S]{0,120}opener\.focus\(/, 'focus goes back to the opener on close');
});

test('on the phone, dev-server ports are text, not links to the phone\'s own localhost', () => {
  const wt = src('components/project/WorktreesTab.tsx');
  const dev = /export function DevPort\([\s\S]*?\n\}\n/.exec(wt)?.[0] || '';
  assert.match(dev, /if \(boot\?\.device\.viaLan\) \{\s*return \(\s*<span /, 'phone: plain text');
  assert.match(dev, /href=\{`http:\/\/localhost:\$\{port\}`\}/, 'PC: still a link');
  for (const f of ['components/project/OverviewTab.tsx', 'components/project/WorktreesTab.tsx']) {
    const s = src(f).replace(dev, '');
    assert.doesNotMatch(s, /href=\{`http:\/\/localhost/, `${f} links localhost outside DevPort`);
  }
  assert.match(src('components/project/OverviewTab.tsx'), /<DevPort key=\{port\} port=\{port\} label=\{`localhost:\$\{port\}`\} \/>/);
});

test('Markdown never renders <img> (CSP-blocked and relative README images were broken icons): the alt text, linked when it has a web address', () => {
  const ui = src('components/ui.tsx');
  const md = /export function Markdown\([\s\S]*?\n\}\n/.exec(ui)[0];
  assert.match(md, /img: \(\{ src, alt \}\) => <MarkdownImage src=\{src\} alt=\{alt\} \/>/, 'images go through MarkdownImage');
  const img = /function MarkdownImage\([\s\S]*?\n\}\n/.exec(ui)?.[0] || '';
  assert.doesNotMatch(img, /<img\b/, 'no <img>');
  assert.match(img, /\{alt \|\| 'image'\}/, 'the alt text is shown');
  assert.match(img, /if \(!inLink && src && \/\^https\?:/, 'a web address becomes a link, never inside another link (badges)');
  assert.match(md, /<InMarkdownLink\.Provider value=\{true\}>\{children\}<\/InMarkdownLink\.Provider>/);
  assert.match(src('components/project/DocsTab.tsx'), /<Markdown text=\{data\.content\}/, 'project docs use this Markdown');
});

test('About shows the real data folder and the one write to Claude\'s files; "Start a project" never creates a path it has not shown', () => {
  const about = /export function AboutSection\(\)[\s\S]*?\n\}\n/.exec(src('components/settings/General.tsx'))[0];
  assert.doesNotMatch(about, /~\/pilotage\/data/, 'no hard-coded data folder');
  assert.match(about, /\{boot\?\.dataDir \|\| '…'\}/);
  assert.match(about, /"Trust this folder"[^<]*~\/\.claude\.json/, 'the trust write is said');
  assert.match(fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8'), /dataDir: tildePath\(DATA\),/);
  const np = src('components/ideas/NewProjectDialog.tsx');
  assert.match(np, /const ready = preview\.state === 'ok' && preview\.key === planKey;/, 'ready only for the dry run of what is typed now');
  assert.match(np, /if \(r\.ok\) setPreview\(\{ state: 'ok', d: r\.data, key \}\);/);
  assert.match(np, /if \(!ready \|\| creating\) return;/, 'Enter waits too');
  assert.match(np, /disabled=\{!ready\} onClick=\{create\}/, 'Create waits for the current path');
});

test('Settings → AI: the automatic summary window can be changed, and Run now says which window it covers', () => {
  const ai = src('components/settings/AISection.tsx');
  assert.match(ai, /onCommit=\{\(v\) => setAi\(\{ backfillDays: v \}/);
  assert.match(ai, /Summarize pending work from the last \$\{s\.ai\.backfillDays \?\? 30\} days now/);
  assert.match(fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8'), /clean\.ai\.backfillDays = Math\.max\(1, Math\.min\(3650,/);
});

test('the Map colours: projects on screen get distinct hues (the middle keeps its own), the same view the same colours', (t) => {
  const out = runTs(
    t,
    `
    import { assignHues, hueClass } from ${JSON.stringify(path.join(ROOT, 'web', 'src', 'components', 'map', 'model.ts'))};
    // five projects whose stable indexes collide (3, 3, 3, 5, 11 → 3)
    const nodes = [
      { id: 'b:aaaaaaaa:0', projectId: 'p1', projectColor: 3 }, { id: 'b:aaaaaaaa:5', projectId: 'p1', projectColor: 3 },
      { id: 'b:bbbbbbbb:0', projectId: 'p2', projectColor: 3 }, { id: 'b:cccccccc:0', projectId: 'p3', projectColor: 3 },
      { id: 'b:dddddddd:0', projectId: 'p4', projectColor: 5 }, { id: 'b:eeeeeeee:0', projectId: 'p5', projectColor: 11 },
      { id: 'c:chat-without-project', projectId: null },
    ];
    const a = assignHues(nodes, ['b:cccccccc:0']);
    const b = assignHues([...nodes].reverse(), ['b:cccccccc:0']);
    console.log(JSON.stringify({ a: [...a], same: JSON.stringify([...a].sort()) === JSON.stringify([...b].sort()), none: hueClass(nodes[6], a), mid: a.get('p3'), p4: a.get('p4') }));
  `,
  );
  if (!out) return;
  const hues = out.a.map(([, c]) => c);
  assert.equal(new Set(hues).size, hues.length, `five projects, five hues (${hues})`);
  assert.equal(out.mid, 3, 'the middle’s project keeps its own hue');
  assert.equal(out.p4, 5, 'a project with a free hue keeps it');
  assert.equal(out.same, true, 'whatever order the nodes come in');
  assert.equal(out.none, 'pc-none', 'no project: neutral');
  assert.match(src('pages/Map.tsx'), /<HueContext\.Provider value=\{hues\}>/, 'dots in the lists use the same hues as the map');
});
