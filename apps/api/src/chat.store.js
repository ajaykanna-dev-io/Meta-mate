const present=row=>row&&({id:row.id,question:row.question,status:row.status,answer:row.answer,error:row.error,createdAt:new Date(row.created_at).toISOString(),completedAt:row.completed_at?new Date(row.completed_at).toISOString():null});

export function createChatStore(db){
  return {
    async expireChatTurns(userId,sessionId){
      await db.query("UPDATE session_chat_turns SET status='failed',error='The answer was interrupted. Please retry your question.',completed_at=now() WHERE user_id=$1 AND session_id=$2 AND status='pending' AND locked_until<now()",[userId,sessionId]);
    },
    async listChatTurns(userId,sessionId,offset=0){
      await this.expireChatTurns(userId,sessionId);
      const {rows}=await db.query('SELECT * FROM session_chat_turns WHERE user_id=$1 AND session_id=$2 ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET $3',[userId,sessionId,offset]);
      return {turns:rows.slice(0,50).reverse().map(present),hasMore:rows.length>50};
    },
    async getChatTurn(userId,sessionId,id){
      await this.expireChatTurns(userId,sessionId);
      return present((await db.query('SELECT * FROM session_chat_turns WHERE user_id=$1 AND session_id=$2 AND id=$3',[userId,sessionId,id])).rows[0]);
    },
    async reserveChatTurn(userId,sessionId,id,question){
      await this.expireChatTurns(userId,sessionId);
      return present((await db.query('INSERT INTO session_chat_turns(id,user_id,session_id,question) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *',[id,userId,sessionId,question])).rows[0]);
    },
    async finishChatTurn(userId,sessionId,id,answer,error=null){
      return present((await db.query("UPDATE session_chat_turns SET status=$4,answer=$5::jsonb,error=$6,completed_at=now() WHERE user_id=$1 AND session_id=$2 AND id=$3 AND status='pending' RETURNING *",[userId,sessionId,id,error?'failed':'answered',answer?JSON.stringify(answer):null,error])).rows[0]);
    },
    async getChatContext(userId,sessionId){
      const product=(await db.query(`SELECT p.name,p.knowledge,p.updated_at FROM products p JOIN demo_sessions d ON d.user_id=p.user_id
        WHERE d.user_id=$1 AND d.id=$2 AND p.status='ready' AND
          (p.id::text=d.details->>'productId' OR ((d.details->>'productId') IS NULL AND rtrim(p.url,'/')=rtrim(d.details->>'productUrl','/')))
        ORDER BY p.updated_at DESC LIMIT 1`,[userId,sessionId])).rows[0];
      const observations=(await db.query(`WITH recent AS (
          SELECT id,report,updated_at,status FROM browser_demo_runs WHERE user_id=$1 AND session_id=$2 ORDER BY created_at DESC LIMIT 3
        ) SELECT r.id AS run_id,r.status AS run_status,r.updated_at,w.value->>'name' AS workflow,w.value->>'status' AS workflow_status,
          s.value->>'sequence' AS sequence,s.value->>'at' AS observed_at,s.value->>'action' AS action,s.value->>'label' AS label,s.value->'after' AS observation
        FROM recent r CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r.report->'workflows','[]'::jsonb)) w
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(w.value->'steps','[]'::jsonb)) s
        WHERE s.value->'verified'='true'::jsonb AND s.value->'checks'->'httpOk'='true'::jsonb
          AND s.value->'checks'->'pageReadable'='true'::jsonb AND s.value->'checks'->'sameOrigin'='true'::jsonb
          AND s.value->'checks'->'expectedUrl'='true'::jsonb
        ORDER BY r.updated_at DESC,(s.value->>'sequence')::integer DESC LIMIT 12`,[userId,sessionId])).rows;
      return {product,observations};
    },
  };
}
