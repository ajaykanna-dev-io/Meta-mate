import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { normalizeProductUrl } from './products.routes.js';

export function browserDemoRoutes(store) {
  const router = Router({ mergeParams: true });
  router.use(async (req,res,next) => {
    const session = await store.getSession(req.user.id,req.params.id);
    if (!session) return res.status(404).json({ message:'Session not found.' });
    req.demoSession = session;
    const call=await store.conversationByDemo(session.id);
    if(req.method!=='GET'&&call&&call.current_handler_type!=='ai')return res.status(409).json({message:'Browser automation is paused during human handoff.'});
    next();
  });
  router.get('/',async (req,res) => res.json({ runs:await store.listBrowserDemos(req.user.id,req.params.id) }));
  router.post('/',rateLimit({ windowMs:3600000,limit:10,keyGenerator:req=>req.user.id,standardHeaders:'draft-8',legacyHeaders:false,message:{ message:'Browser demo limit reached. Try again later.' } }),async (req,res) => {
    try { normalizeProductUrl(req.demoSession.productUrl); }
    catch { return res.status(400).json({ message:'Browser demonstrations require a public website URL.' }); }
    const run = await store.queueBrowserDemo(req.user.id,req.params.id);
    if (!run) return res.status(409).json({ message:'A browser demo is already active, or this session has ended.' });
    res.status(202).json({ run,session:await store.getSession(req.user.id,req.params.id) });
  });
  router.use('/:runId',(req,res,next) => {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.params.runId)) return res.status(404).json({ message:'Browser run not found.' });
    next();
  });
  router.get('/:runId',async (req,res) => {
    const run = await store.getBrowserDemo(req.user.id,req.params.id,req.params.runId);
    if (!run) return res.status(404).json({ message:'Browser run not found.' });
    res.json({ run,session:await store.getSession(req.user.id,req.params.id) });
  });
  router.post('/:runId/cancel',async (req,res) => {
    const existing = await store.getBrowserDemo(req.user.id,req.params.id,req.params.runId);
    if (!existing) return res.status(404).json({ message:'Browser run not found.' });
    const run = await store.cancelBrowserDemo(req.user.id,req.params.id,req.params.runId);
    if (!run) return res.status(409).json({ message:'This browser demo has already ended.' });
    res.json({ run,session:await store.getSession(req.user.id,req.params.id) });
  });
  router.post('/:runId/answers',async (req,res) => {
    const run=await store.getBrowserDemo(req.user.id,req.params.id,req.params.runId);
    if(!run)return res.status(404).json({message:'Browser run not found.'});
    const questionId=req.body?.questionId;
    const question=run.questions.find(item=>item.id===questionId);
    if(!question)return res.status(404).json({message:'Browser question not found.'});
    if(run.status!=='waiting_input'||question.status!=='pending'||new Date(question.expiresAt)<=new Date())return res.status(409).json({message:'This question has already been answered, expired, or the browser has stopped.'});
    const optionId=req.body?.optionId;
    const fields=req.body?.fields ?? {};
    const allowedFields=new Map((question.question.fields || []).map(field=>[field.id,field]));
    if(typeof optionId!=='string'||!question.question.options.some(option=>option.id===optionId)||!fields||typeof fields!=='object'||Array.isArray(fields)||Object.entries(fields).some(([key,value])=>!allowedFields.has(key)||typeof value!=='boolean')||[...allowedFields].some(([key,field])=>field.required&&fields[key]!==true))return res.status(400).json({message:'Choose one of the website options and confirm any required checkboxes.'});
    const answer={optionId,fields:Object.fromEntries([...allowedFields.keys()].map(key=>[key,fields[key]??false]))};
    if(!await store.answerBrowserInput(req.user.id,req.params.id,req.params.runId,questionId,answer))return res.status(409).json({message:'This question is no longer pending. Refresh the session.'});
    res.status(202).json({run:await store.getBrowserDemo(req.user.id,req.params.id,req.params.runId)});
  });
  return router;
}
