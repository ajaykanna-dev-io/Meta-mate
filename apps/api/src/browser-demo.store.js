import { randomUUID } from 'node:crypto';
import {transaction} from './transaction.js';

const present = row => row && ({ id: row.id, sessionId: row.session_id, url: row.url, status: row.status, controlState:row.control_state,controlAck:row.control_ack,report: row.report, questions:row.questions || [], error: row.error, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString() });
const columns=`r.*,COALESCE((SELECT jsonb_agg(jsonb_build_object('id',q.id,'question',q.question,'answer',q.answer,'status',q.status,'result',q.result,'expiresAt',q.expires_at) ORDER BY q.created_at) FROM browser_demo_questions q WHERE q.run_id=r.id),'[]'::jsonb) AS questions`;

export function createBrowserDemoStore(db, { workerUserId = null } = {}) {
  return {
    async browserControlAck(id,leaseId,paused){await db.query("UPDATE browser_demo_runs SET control_ack=$3 WHERE id=$1 AND lease_id=$2",[id,leaseId,paused?'paused':null]);},
    async queueBrowserDemo(userId, sessionId,{paused=false}={}) {return transaction(db,async tx=>{
      const linked=(await tx.query('SELECT current_handler_type FROM conversations WHERE demo_session_id=$1 AND ended_at IS NULL FOR UPDATE',[sessionId])).rows[0];
      if(linked&&linked.current_handler_type!=='ai')return null;
      const id = randomUUID();
      const { rows } = await tx.query(`WITH inserted AS (
        INSERT INTO browser_demo_runs(id,user_id,session_id,url,control_state)
        SELECT $1, user_id, id, details->>'productUrl',$4 FROM demo_sessions
        WHERE user_id=$2 AND id=$3 AND status IN ('prepared','rehearsing')
        ON CONFLICT DO NOTHING RETURNING *
      ), changed AS (
        UPDATE demo_sessions SET status='rehearsing',updated_at=now() WHERE id IN (SELECT session_id FROM inserted)
      ), event AS (
        INSERT INTO demo_events(user_id,session_id,event_type,message)
        SELECT user_id,session_id,'browser_demo_queued','Browser demonstration queued.' FROM inserted
      ) SELECT * FROM inserted`, [id, userId, sessionId,paused?'paused':'running']);
      if(rows[0]&&linked)await tx.query('UPDATE conversations SET browser_enabled=true WHERE demo_session_id=$1',[sessionId]);
      return present(rows[0]);
    });},
    async listBrowserDemos(userId, sessionId) {
      return (await db.query(`SELECT ${columns} FROM browser_demo_runs r WHERE user_id=$1 AND session_id=$2 ORDER BY created_at DESC LIMIT 10`, [userId, sessionId])).rows.map(present);
    },
    async getBrowserDemo(userId, sessionId, id) {
      return present((await db.query(`SELECT ${columns} FROM browser_demo_runs r WHERE user_id=$1 AND session_id=$2 AND id=$3`, [userId, sessionId, id])).rows[0]);
    },
    async cancelBrowserDemo(userId, sessionId, id) {
      const result = await db.query(`WITH cancelled AS (
        UPDATE browser_demo_runs SET status='cancelled', lease_id=NULL, locked_until=NULL, updated_at=now()
        WHERE user_id=$1 AND session_id=$2 AND id=$3 AND status IN ('queued','running','waiting_input') RETURNING *
      ), expired AS (
        UPDATE browser_demo_questions SET status='expired' WHERE run_id IN (SELECT id FROM cancelled) AND status IN ('pending','answered')
      ), event AS (
        INSERT INTO demo_events(user_id,session_id,event_type,message)
        SELECT user_id,session_id,'browser_demo_cancelled','Browser demonstration cancelled.' FROM cancelled
      ) SELECT * FROM cancelled`, [userId, sessionId, id]);
      return present(result.rows[0]);
    },
    async hasActiveBrowserDemo(userId, sessionId) {
      return (await db.query("SELECT id FROM browser_demo_runs WHERE user_id=$1 AND session_id=$2 AND status IN ('queued','running','waiting_input') LIMIT 1", [userId, sessionId])).rows[0];
    },
    async claimBrowserDemo() {
      // Never replay browser actions automatically after an interrupted run.
      await db.query(`UPDATE browser_demo_runs SET status='failed',error='Browser session interrupted. Start a new demonstration.',lease_id=NULL,locked_until=NULL,updated_at=now()
        WHERE status IN ('running','waiting_input') AND locked_until<now() AND ($1::uuid IS NULL OR user_id=$1)`, [workerUserId]);
      return (await db.query(`WITH next AS (
        SELECT id FROM browser_demo_runs WHERE status='queued' AND control_state='running' AND ($2::uuid IS NULL OR user_id=$2)
        ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1
      ) UPDATE browser_demo_runs r SET status='running',lease_id=$1,locked_until=now()+interval '6 minutes',updated_at=now()
      FROM next WHERE r.id=next.id RETURNING r.*`, [randomUUID(), workerUserId])).rows[0];
    },
    async saveBrowserDemoProgress(id, leaseId, report) {
      const result = await db.query("UPDATE browser_demo_runs SET report=$3::jsonb,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status IN ('running','waiting_input') RETURNING id", [id, leaseId, JSON.stringify(report)]);
      return result.rows.length > 0;
    },
    async finishBrowserDemo(id, leaseId, status, report, error = null) {
      const message = { succeeded: 'Browser demonstration verified: all three workflows succeeded.', partial: 'Browser demonstration ended with incomplete or blocked workflows.', failed: 'Browser demonstration failed. Review the browser observations.',cancelled:'Browser demonstration stopped by your answer.' }[status];
      const result = await db.query(`WITH finished AS (
        UPDATE browser_demo_runs SET status=$3,report=$4::jsonb,error=$5,lease_id=NULL,locked_until=NULL,updated_at=now()
        WHERE id=$1 AND lease_id=$2 AND status IN ('running','waiting_input') RETURNING *
      ), changed AS (
        UPDATE demo_sessions SET status=CASE WHEN $3='succeeded' THEN 'completed' ELSE status END,updated_at=now()
        WHERE id IN (SELECT session_id FROM finished) AND status='rehearsing'
      ), expired AS (
        UPDATE browser_demo_questions SET status='expired' WHERE run_id IN (SELECT id FROM finished) AND status IN ('pending','answered')
      ), event AS (
        INSERT INTO demo_events(user_id,session_id,event_type,message,context)
        SELECT user_id,session_id,'browser_demo_' || $3,$6,jsonb_build_object('runId',id,'status',$3) FROM finished
      ) SELECT id FROM finished`, [id, leaseId, status, JSON.stringify(report), error, message]);
      return result.rows.length > 0;
    },
    async renewBrowserDemoLease(id,leaseId) {
      await db.query("UPDATE browser_demo_runs SET locked_until=now()+interval '6 minutes' WHERE id=$1 AND lease_id=$2 AND status IN ('running','waiting_input')",[id,leaseId]);
    },
    async requestBrowserInput(id,leaseId,question) {
      const result=await db.query(`WITH waiting AS (
        UPDATE browser_demo_runs SET status='waiting_input',updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running' RETURNING id,user_id,session_id
      ), inserted AS (
        INSERT INTO browser_demo_questions(id,run_id,question,expires_at)
        SELECT $3,id,$4::jsonb,$5 FROM waiting RETURNING id
      ), event AS (
        INSERT INTO demo_events(user_id,session_id,event_type,message,context)
        SELECT user_id,session_id,'browser_input_requested','The product needs your answer before continuing.',jsonb_build_object('runId',id,'questionId',$3::text) FROM waiting
      ) SELECT id FROM inserted`,[id,leaseId,question.id,JSON.stringify(question),question.expiresAt]);
      return result.rows.length>0;
    },
    async answerBrowserInput(userId,sessionId,runId,questionId,answer) {
      const result=await db.query(`UPDATE browser_demo_questions q SET answer=$5::jsonb,status='answered',answered_at=now()
        FROM browser_demo_runs r WHERE q.id=$4 AND q.run_id=r.id AND r.id=$3 AND r.user_id=$1 AND r.session_id=$2
        AND r.status='waiting_input' AND q.status='pending' AND q.expires_at>now() RETURNING q.id`,[userId,sessionId,runId,questionId,JSON.stringify(answer)]);
      return result.rows.length>0;
    },
    async resolveBrowserInput(id,leaseId,questionId,result) {
      const resolved=await db.query(`WITH current_run AS (
        SELECT id,user_id,session_id FROM browser_demo_runs WHERE id=$1 AND lease_id=$2 AND status='waiting_input' FOR UPDATE
      ), answered AS (
        UPDATE browser_demo_questions SET status=$4,result=$5::jsonb WHERE id=$3 AND run_id IN (SELECT id FROM current_run)
        AND status='answered' RETURNING run_id
      ), resumed AS (
        UPDATE browser_demo_runs SET status='running',updated_at=now() WHERE id IN (SELECT run_id FROM answered) AND lease_id=$2 AND status='waiting_input'
      ), event AS (
        INSERT INTO demo_events(user_id,session_id,event_type,message,context)
        SELECT user_id,session_id,'browser_input_applied',$6,jsonb_build_object('runId',id,'questionId',$3::text)
        FROM current_run WHERE id IN (SELECT run_id FROM answered)
      ) SELECT run_id FROM answered`,[id,leaseId,questionId,result.verified?'applied':'rejected',JSON.stringify(result),result.verified?'The agent applied and verified your website response.':'The agent could not verify your website response.']);
      return resolved.rows.length>0;
    },
  };
}
