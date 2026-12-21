// Hooks for the work (tasks / spin-offs) and provider/harness APIs.
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { WorkList, Spinoff, ProvidersResponse, HarnessesResponse, WorkItem, ChatSummary, ChatsStatus } from './types-extra';
import type { ScoutList } from './types-v3';
import type { RelatedBrief, RelatedLook, RelatedOf, RelatedResponse, RelatedSearch } from './types-related';

export const useWork = (params: { project?: string; status?: string; q?: string } = {}) => {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString();
  return useQuery({ queryKey: ['work', qs], queryFn: () => api<WorkList>(`/api/work${qs ? `?${qs}` : ''}`) });
};
export const useSpinoffs = (projectId?: string) =>
  useQuery({ queryKey: ['spinoffs', projectId || 'all'], queryFn: () => api<{ spinoffs: Spinoff[] }>(`/api/spinoffs${projectId ? `?project=${projectId}` : ''}`).then((r) => r.spinoffs ?? (r as unknown as Spinoff[])) });
export const useProviders = () => useQuery({ queryKey: ['providers'], queryFn: () => api<ProvidersResponse>('/api/providers') });
// ---- Related work (docs/API-RELATED.md): the Map and the Session page's "Related work" card. SSE refreshes the Map
// under 'related' (sessions, live, projects, AI data, chats); the search and the Session card refresh less often (every
// one of those GETs can rebuild the server's corpus): 'related-search' and 'related-session' follow AI data and chats
// only, and the card also follows its own session (its key carries the session's blocks).
/** The map around "now" (no focus) or around one node. days: 7 | 30 | 90 | 365 | 0 (all time). */
export const useRelated = (p: { days: string; focus?: string; project?: string }) => {
  const qs = new URLSearchParams({ days: p.days, ...(p.focus ? { focus: p.focus } : {}), ...(p.project ? { project: p.project } : {}) }).toString();
  return useQuery({ queryKey: ['related', 'map', qs], queryFn: () => api<RelatedResponse>(`/api/related?${qs}`), staleTime: 30_000, placeholderData: (prev) => prev });
};
/** What one node is linked to, with the reasons (the Map's panel). */
export const useRelatedOf = (p: { id?: string | null; limit?: number }, enabled = true) => {
  const qs = new URLSearchParams({ ...(p.id ? { id: p.id } : {}), limit: String(p.limit ?? 15) }).toString();
  return useQuery({ queryKey: ['related', 'of', qs], queryFn: () => api<RelatedOf>(`/api/related/of?${qs}`), enabled: enabled && !!p.id, staleTime: 30_000 });
};
/** A whole session's related work (own blocks left out), for the Session page's card. `version` changes when the
 *  session itself does (its blocks), so the card refetches then and on AI data, not after every turn of any session. */
export const useSessionRelated = (session: string, version: string, limit = 5, enabled = true) =>
  useQuery({
    queryKey: ['related-session', session, version, limit],
    queryFn: () => api<RelatedOf>(`/api/related/of?${new URLSearchParams({ session, limit: String(limit) })}`),
    enabled,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
/** "Where did I already work on this?": blocks and chats by words (q ≥ 2 characters). */
export const useRelatedSearch = (q: string, limit = 20) =>
  useQuery({ queryKey: ['related-search', q, limit], queryFn: () => api<RelatedSearch>(`/api/related/search?q=${encodeURIComponent(q)}&limit=${limit}`), enabled: q.trim().length >= 2, staleTime: 60_000, placeholderData: (prev) => prev });
/** The prompt for a new session that starts from these pieces of work (1–5 ids); built from the digests, no AI call. */
export const relatedBrief = (ids: string[]) => api<RelatedBrief>(`/api/related/brief?ids=${ids.map(encodeURIComponent).join(',')}`);
/** Ask for this node's unchecked links to be checked by AI soon (the Map calls it once per node per page view; the
 *  server caps it). A POST: no GET spends AI. */
export const relatedLook = (id: string) => api<RelatedLook>('/api/related/look', { method: 'POST', body: { id } });
/** claude.ai chats from the data export (docs/API-CHATS.md). Import / remove are PC-only. */
export const useChats = (q = '', limit = 200, enabled = true) =>
  useQuery({ queryKey: ['chats', q, limit], queryFn: () => api<{ chats: ChatSummary[]; status: ChatsStatus }>(`/api/chats?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ''}`), enabled, staleTime: 60_000 });
export const chatsImport = (path: string) => api<{ ok: boolean; count: number; linked: number; skipped: number; status: ChatsStatus }>('/api/chats/import', { method: 'POST', body: { path } });
export const chatsRemove = () => api<{ ok: boolean }>('/api/chats', { method: 'DELETE' });
export const useHarnesses = () => useQuery({ queryKey: ['harnesses'], queryFn: () => api<HarnessesResponse>('/api/harnesses') });

// ---- v3 (docs/SIMPLIFY.md §10). All mutations: the server broadcasts work / overview / scout, so lists refresh by SSE;
// callers may still invalidate for instant feedback.
export const useScout = (projectId?: string) =>
  useQuery({ queryKey: ['scout', projectId || 'all'], queryFn: () => api<ScoutList>(`/api/scout${projectId ? `?projectId=${projectId}` : ''}`) });
export const scoutRun = (projectId?: string) => api<{ ok: boolean; queued?: number }>('/api/scout/run', { method: 'POST', body: projectId ? { projectId } : {} });
export const scoutSetStatus = (id: string, status: 'dismissed' | 'new') => api(`/api/scout/${id}`, { method: 'PATCH', body: { status } });
export const scoutSave = (id: string) => api<{ ok: boolean; ideaId?: string }>(`/api/scout/${id}/save`, { method: 'POST' });

export const taskToday = (id: string, on: boolean) => api<WorkItem>(`/api/work/${id}/today`, { method: 'POST', body: { on } });
export type DismissReason = 'not-a-task' | 'done' | 'duplicate' | 'snooze' | 'unsnooze';
export const taskDismiss = (id: string, reason: DismissReason) => api<WorkItem>(`/api/work/${id}/dismiss`, { method: 'POST', body: { reason } });
export const tasksDismissOld = (days = 14) => api<{ ok: boolean; ids: string[] }>('/api/work/dismiss-old', { method: 'POST', body: { days } });
export const tasksRestore = (ids: string[]) => api<{ ok: boolean; restored: number }>('/api/work/restore', { method: 'POST', body: { ids } });
/** Accept or dismiss one of today's AI proposals, by its stable key (the plan can be rewritten during the day). */
export const planFocus = (key: string, action: 'accept' | 'dismiss') => api<WorkItem | { ok: boolean }>(`/api/plan/focus/${key}`, { method: 'POST', body: { action } });
export const pickupHide = (key: string, hide = true) => api(`/api/pickup/${hide ? 'hide' : 'unhide'}`, { method: 'POST', body: { key } });
