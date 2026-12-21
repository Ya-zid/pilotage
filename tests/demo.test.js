// The demo world (scripts/demo/make-demo.mjs), built in a temp folder: its pre-written AI link verdicts (world.mjs
// LINKS) must sit on links Pilotage finds, with the hashes it computes, or the Map's screenshots show nothing confirmed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pilotage-demo-test-'));
process.env.PILOTAGE_DATA = path.join(BASE, 'data');
const R = await import('../server/related.js');

test('demo world: the confirmed and rejected links it ships are links Pilotage finds, with matching hashes', (t) => {
  const dir = path.join(BASE, 'world');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'demo', 'make-demo.mjs'), '--dir', dir, '--no-live'], { encoding: 'utf8', timeout: 120000 });
  if (r.error?.code === 'ENOENT' || /spawnSync git ENOENT/.test(r.stderr)) return t.skip('git is not installed');
  assert.equal(r.status, 0, r.stderr);
  const ai = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'ai.json'), 'utf8'));
  const chats = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'claude-ai.json'), 'utf8')).chats;
  // the corpus from the world's digests and chats (the server reads the same through its index)
  const metas = new Map();
  for (const [key, b] of Object.entries(ai.blocks)) {
    let m = metas.get(b.sessionId);
    if (!m) metas.set(b.sessionId, (m = { id: b.sessionId, cwd: b.projectPath, counts: { h: 2 }, lastAt: 0, turnCount: 2, files: {}, blocks: [] }));
    m.lastAt = Math.max(m.lastAt, b.endAt);
    m.blocks.push({ key, i0: Number(key.slice(key.lastIndexOf(':') + 1)), startAt: b.startAt, endAt: b.endAt, prompts: 2, hash: b.hash });
  }
  const projects = new Map([...new Set([...metas.values()].map((m) => m.cwd))].map((p, i) => [p, { id: String(i).padStart(10, 'a'), path: p, name: path.basename(p), sessionIds: [] }]));
  const c = R.buildCorpus({
    index: { list: () => [...metas.values()], get: (id) => metas.get(id) || null, loadTurns: () => [] },
    registry: { projects, projectOfSession: (m) => projects.get(m.cwd) },
    store: { data: { sessions: {} }, project: () => ({}), session: () => ({}) },
    ai: { state: { blocks: ai.blocks }, blocksOf: (m) => m.blocks },
    chats,
  });
  const verdicts = Object.entries(ai.links || {});
  assert.ok(verdicts.length >= 10, 'the demo ships link verdicts');
  for (const [key, v] of verdicts) {
    const p = c.links.get(key);
    assert.ok(p, `${key} is a link`);
    assert.equal(v.h, R.pairHash(c, p), `${key}: same hash as Pilotage computes`);
    assert.ok(v.reason && v.reason.length <= 70);
  }
  const ok = verdicts.filter(([, v]) => v.ok);
  const cross = ok.filter(([k]) => {
    const [a, b] = k.split('|').map((id) => c.byId.get(id));
    return a.kind === 'chat' || b.kind === 'chat' || a.projectId !== b.projectId;
  });
  assert.ok(cross.length >= 5, 'confirmed links across projects and to chats, the point of the Map');
  const g = R.relatedGraph(c, { now: Date.now(), days: 90, verdicts: ai.links });
  assert.ok(g.links.some((l) => l.confirmed && l.kind !== 'continued'), '"now" shows a confirmed link');
  const rejected = new Set(verdicts.filter(([, v]) => !v.ok).map(([k]) => k));
  assert.ok(!g.links.some((l) => rejected.has(R.pairKey(l.source, l.target))), 'no rejected link is drawn');
});
