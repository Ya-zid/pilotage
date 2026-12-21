// Related work (GET /api/related*, the Map and the Session page's "Related work" card). Contract: docs/API-RELATED.md.
// Node ids: `b:<sessionId>:<i0>` (a work block of a session) and `c:<uuid>` (a claude.ai chat).

export type RelatedKind = 'work' | 'chat';
export type RelatedLinkKind = 'similar' | 'files' | 'continued' | 'fork' | 'mention';

export interface RelatedNode {
  id: string;
  kind: RelatedKind;
  /** Digest title, else the first prompt (work); the chat's name. Plain text from transcripts and claude.ai. */
  title: string;
  /** Digest summary (work); the chat's first prompt, clipped. */
  summary?: string;
  outcome?: string;
  nextStep?: string;
  status?: string;
  topic?: string;
  projectId: string | null;
  projectName: string | null;
  /** A stable 0..7 index for the project's colour on the map. */
  projectColor?: number;
  /** work: the session and the block's first turn (deep link). */
  sessionId?: string;
  sessionTitle?: string;
  turn?: number;
  /** Its session is running now. */
  live?: boolean;
  startAt: number;
  endAt: number;
  /** 0..1, from the prompt count (work) or the message count (chat): the node's size. */
  effort: number;
  /** chat: https://claude.ai/chat/<uuid> */
  url?: string;
  /** Has an AI digest (false: the title and text come from the prompts). */
  digested: boolean;
}

export interface RelatedLink {
  /** Node ids, source < target. */
  source: string;
  target: string;
  /** 0..1: the line's thickness. */
  weight: number;
  /** The strongest signal. */
  kind: RelatedLinkKind;
  /** One line for the owner: "Both about the time-clock connector", "Both mention connector, notifications". */
  reason: string;
  /** Checked by AI, or certain (continued / fork). Unconfirmed links are drawn dashed. */
  confirmed: boolean;
  /** Shared files (basenames, ≤ 3). */
  files?: string[];
}

export interface RelatedChecking {
  enabled: boolean;
  pending: number;
  checked: number;
  /** Why AI work is held right now (paused by you, a usage limit, a call cap…): the checks wait for it. */
  held?: string;
}

/** GET /api/related?focus=<id>&days=7|30|90|365|0&project=<projectId> */
export interface RelatedResponse {
  nodes: RelatedNode[];
  links: RelatedLink[];
  /** The middle of the map: "now" (no focus) or [focus]. */
  center: string[];
  focus: string | null;
  checking: RelatedChecking;
  at: number;
}

/** GET /api/related/of?id=<id>&limit=15 or ?session=<sessionId> */
export interface RelatedOf {
  node?: RelatedNode;
  related: { node: RelatedNode; link: RelatedLink }[];
}

/** GET /api/related/search?q=<text>&limit=20 */
export interface RelatedSearch {
  results: { node: RelatedNode; snippet: string; score: number }[];
}

/** GET /api/related/brief?ids=<id>,<id>… (1–5 ids): a prompt to start a new session with. Ids the server no longer
 *  knows (hidden, aged out) are left out and listed in `dropped`; a 404 only when none is known. */
export interface RelatedBrief {
  prompt: string;
  projectId: string | null;
  dropped?: string[];
}

/** POST /api/related/look { id }: check this node's unchecked links with AI soon (capped by the server). */
export interface RelatedLook {
  queued: boolean;
}
