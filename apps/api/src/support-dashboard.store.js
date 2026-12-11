import {organizationRole} from './organizations.store.js';

export function createSupportDashboardStore(db){return {
 async supportDashboard(userId,org){
  await organizationRole(db,userId,org);
  const member=(await db.query('SELECT m.role,m.department,o.name FROM organization_members m JOIN organizations o ON o.id=m.organization_id WHERE m.organization_id=$1 AND m.user_id=$2',[org,userId])).rows[0];
  const stats=(await db.query(`SELECT count(*)::int AS total_calls,
    count(*) FILTER(WHERE c.ended_at IS NULL AND c.current_handler_id=$2)::int AS active_calls,
    count(*) FILTER(WHERE c.resolution_status='resolved' AND c.resolved_by=$2)::int AS resolved_calls,
    count(*) FILTER(WHERE c.ended_at IS NOT NULL AND c.resolution_status='open')::int AS ended_unresolved
    FROM conversations c WHERE c.organization_id=$1 AND EXISTS(SELECT 1 FROM conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=$2 AND p.participant_type='human')`,[org,userId])).rows[0];
  const presence=(await db.query("SELECT CASE WHEN updated_at<now()-interval '75 seconds' THEN 'offline' ELSE availability_status END AS status,active_conversation_id FROM human_agent_presence WHERE organization_id=$1 AND user_id=$2",[org,userId])).rows[0];
  const recent=(await db.query(`SELECT c.id,c.status,c.created_at,c.ended_at,c.resolution_status,c.resolution_note,c.resolved_at,c.resolved_by,u.name AS customer_name,p.name AS product_name,
    (SELECT max(joined_at) FROM conversation_participants WHERE conversation_id=c.id AND user_id=$2) AS joined_at
    FROM conversations c JOIN users u ON u.id=c.customer_id JOIN products p ON p.id=c.product_id WHERE c.organization_id=$1 AND EXISTS(SELECT 1 FROM conversation_participants cp WHERE cp.conversation_id=c.id AND cp.user_id=$2 AND cp.participant_type='human') ORDER BY c.updated_at DESC LIMIT 50`,[org,userId])).rows;
  const requests=await this.supportQueue(userId,org);
  const bookings=await this.listOrganizationBookings(userId,org);
  const analytics=await this.listOrganizationAnalytics(userId,org);
  return {workspace:{id:org,name:member.name,role:member.role,department:member.department},stats:{totalCalls:stats.total_calls,activeCalls:stats.active_calls,resolvedCalls:stats.resolved_calls,endedUnresolved:stats.ended_unresolved,resolutionRate:stats.total_calls?Math.round(stats.resolved_calls/stats.total_calls*100):0,waitingCalls:requests.filter(row=>['waiting','assigned'].includes(row.status)).length,scheduledDemos:bookings.length},presence:presence||{status:'offline',active_conversation_id:null},requests,bookings,analytics,recent};
 },
};}
