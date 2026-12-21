// The Session page's "Related work" card: the five pieces of work (other sessions' blocks, claude.ai chats) most
// related to this session, each with why (GET /api/related/of?session=), and "New session with this context": a fresh
// session that starts from this session's latest work plus those pieces (GET /api/related/brief), instead of resuming
// a huge session or explaining it all again. Hidden when nothing is related (and for automations).
import React from 'react';
import { Link } from 'react-router-dom';
import { Network, Play } from 'lucide-react';
import { useSessionRelated } from '../../api-extra';
import { Button, Card } from '../ui';
import { RelatedRow, useStartWithContext } from '../map/bits';
import { MAX_PICK, chatUrl, linkReason, sessionHref } from '../map/model';
import type { SessionDetail } from '../../types';

const SHOWN = 5;

export function RelatedWork({ s }: { s: SessionDetail }) {
  // Refetched when this session's blocks change (a new stretch of work, a new summary) and on AI data, not after every
  // turn of every live session (each fetch can rebuild the server's corpus).
  const version = `${s.hidden ? 'h' : ''}${s.blocksDetail.map((b) => `${b.i0}${b.digest ? 'd' : ''}`).join(',')}`;
  const { data } = useSessionRelated(s.id, version, SHOWN, s.kind !== 'automation');
  const { start, busy } = useStartWithContext();
  const related = (data?.related || []).slice(0, SHOWN);
  if (!related.length) return null;
  // this session's latest block leads the brief, then the related pieces
  const last = s.blocksDetail.reduce<SessionDetail['blocksDetail'][number] | null>((a, b) => (!a || b.i0 > a.i0 ? b : a), null);
  const own = last ? `b:${s.id}:${last.i0}` : null;
  const ids = [...(own ? [own] : []), ...related.map((r) => r.node.id)].slice(0, MAX_PICK);
  return (
    <Card
      title="Related work"
      count={related.length}
      className="sx-related"
      actions={
        own ? (
          <Link className="btn sm ghost" to={`/map?focus=${encodeURIComponent(own)}`} title="See it on the map">
            <Network /> Map
          </Link>
        ) : null
      }
      footer={
        <Button size="sm" icon={<Play />} loading={busy} onClick={() => start(ids, { fallbackProjectId: s.projectId, optional: own })} title="A fresh session that starts from this session's latest work and these pieces">
          New session with this context
        </Button>
      }
    >
      <div className="sx-related-rows">
        {related.map(({ node, link }) => (
          <RelatedRow key={node.id} n={node} project={node.projectName && node.projectName !== s.projectName ? node.projectName : null} reason={linkReason(link)} to={chatUrl(node) ? null : sessionHref(node)} href={chatUrl(node)} />
        ))}
      </div>
    </Card>
  );
}
