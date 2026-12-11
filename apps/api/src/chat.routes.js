import {Router} from 'express';
import {rateLimit} from 'express-rate-limit';
import {buildChatSources,validateChatAnswer} from './chat.context.js';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function chatRoutes({store,agentUrl,fetchImpl,token=process.env.AGENT_INTERNAL_TOKEN}){
  const router=Router({mergeParams:true});
  router.use(async(req,res,next)=>{
    const session=await store.getSession(req.user.id,req.params.id);
    if(!session)return res.status(404).json({message:'Session not found.'});
    req.chatSession=session;next();
  });
  router.get('/',async(req,res)=>{
    const offset=Number(req.query.offset || 0);
    if(!Number.isSafeInteger(offset)||offset<0)return res.status(400).json({message:'Invalid chat pagination.'});
    res.json(await store.listChatTurns(req.user.id,req.params.id,offset));
  });
  router.get('/:turnId',async(req,res)=>{
    if(!uuid.test(req.params.turnId))return res.status(404).json({message:'Chat turn not found.'});
    const turn=await store.getChatTurn(req.user.id,req.params.id,req.params.turnId);
    if(!turn)return res.status(404).json({message:'Chat turn not found.'});
    res.json({turn});
  });
  router.post('/',rateLimit({windowMs:15*60*1000,limit:30,keyGenerator:req=>req.user.id,standardHeaders:'draft-8',legacyHeaders:false,message:{message:'Too many questions. Please try again later.'}}),async(req,res)=>{
    if(await store.conversationByDemo(req.params.id))return res.status(409).json({message:'Use the live call transcript for this conversation.'});
    const question=typeof req.body?.question==='string'?req.body.question.trim():'';
    const requestId=req.body?.requestId;
    if(!question||question.length>2000||typeof requestId!=='string'||!uuid.test(requestId))return res.status(400).json({message:'Enter a question under 2,000 characters and a valid request ID.'});
    const existing=await store.getChatTurn(req.user.id,req.params.id,requestId);
    if(existing){
      if(existing.question!==question)return res.status(409).json({message:'This request ID belongs to a different question.'});
      return res.status(existing.status==='pending'?202:200).json({turn:existing});
    }
    const turn=await store.reserveChatTurn(req.user.id,req.params.id,requestId,question);
    if(!turn)return res.status(409).json({message:'An answer is already being prepared for this session. Please wait.'});
    try{
      if(!token)throw Object.assign(new Error('Configure the shared agent token before starting chat.'),{safe:true});
      const context=await store.getChatContext(req.user.id,req.params.id);
      const sources=buildChatSources(context);
      const history=(await store.listChatTurns(req.user.id,req.params.id)).turns.filter(item=>item.status==='answered'&&item.id!==requestId).slice(-6).map(item=>({question:item.question,answer:item.answer.message.slice(0,4000)}));
      const response=await fetchImpl(`${agentUrl}/chat`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({question,productName:req.chatSession.productName,sources,history,limitations:(context.product?.knowledge?.limitations || []).slice(0,15)}),signal:AbortSignal.timeout(125000)});
      if(!response.ok){
        let message='The AI assistant is temporarily unavailable. Please retry.';
        try{const data=await response.json();if(typeof data.detail==='string'&&data.detail.length<=300)message=data.detail;}catch{/* Safe default. */}
        throw Object.assign(new Error(message),{safe:true});
      }
      const answer=validateChatAnswer(await response.json(),sources);
      const completed=await store.finishChatTurn(req.user.id,req.params.id,requestId,answer);
      if(!completed)return res.status(409).json({message:'The answer request expired. Please retry.'});
      res.status(201).json({turn:completed});
    }catch(error){
      const message=error.safe?error.message:error.name==='TimeoutError'?'The AI answer timed out. Please retry.':'The AI answer could not be verified. Please retry your question.';
      const failed=await store.finishChatTurn(req.user.id,req.params.id,requestId,null,message);
      res.status(502).json({message,turn:failed});
    }
  });
  return router;
}
