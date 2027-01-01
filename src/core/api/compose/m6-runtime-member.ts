// A previous run does not prove current channel membership (ADR 0159).
export const runtimeParticipant = `((c.kind<>'channel' and a.id=c.lead_agent_id) or
  (c.kind='channel' and exists (select 1 from conversation_members m
    where m.conversation_id=c.id and m.agent_id=a.id
      and (m.role='lead')=(a.id=c.lead_agent_id))))`;
