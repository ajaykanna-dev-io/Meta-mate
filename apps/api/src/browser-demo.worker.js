const canonical = value => { const url = new URL(value); url.hash=''; return url.href.replace(/\/$/,''); };
const snapshot = value => {
  if (!value || typeof value.url!=='string' || typeof value.title!=='string' || typeof value.text!=='string' || !Array.isArray(value.headings)) throw new Error('Invalid browser snapshot.');
  const browserError=value.url==='chrome-error://chromewebdata/' || value.url==='about:blank';
  if(!browserError&&!['http:','https:'].includes(new URL(value.url).protocol))throw new Error('Invalid browser snapshot.');
  return { url:value.url.slice(0,2000), title:value.title.slice(0,250), text:value.text.slice(0,3000), headings:value.headings.filter(item=>typeof item==='string').slice(0,12),browserError };
};

export function finalizeBrowserReport(report,reason) {
  for(const workflow of report.workflows){
    if(workflow.status==='running'){workflow.status='failed';workflow.reason=reason || 'The browser run ended before this workflow was verified.';}
    else if(workflow.status==='pending'){workflow.status='blocked';workflow.reason='The run stopped before this workflow started.';}
  }
}

export function applyBrowserEvent(report,event,url) {
  if (!event || typeof event.type!=='string') throw new Error('Invalid browser event.');
  if (event.type==='error') { report.error=String(event.message || 'Browser execution failed.').slice(0,300); return; }
  if (!Number.isSafeInteger(event.sequence) || event.sequence <= (report.sequence || 0)) throw new Error('Out-of-order browser evidence.');
  report.sequence=event.sequence;
  report.updatedAt=event.at;
  if (event.screenshot) {
    if (typeof event.screenshot!=='string' || event.screenshot.length>500000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(event.screenshot)) throw new Error('Invalid browser image.');
    report.frame=event.screenshot;
  }
  if (event.type==='starting') report.message=String(event.message).slice(0,300);
  else if(event.type==='input_requested') {
    report.message='Waiting for your answer. The agent will apply your response in the same browser.';
  } else if(event.type==='input_result') {
    report.inputs ||= [];
    report.inputs.push({questionId:event.questionId,label:String(event.label || '').slice(0,180),verified:event.verified===true,message:typeof event.message==='string'?event.message.slice(0,500):'',before:event.before?snapshot(event.before):null,after:event.after?snapshot(event.after):null,screenshot:event.screenshot || null});
    report.message=event.verified?'The agent applied and verified your website answer.':'The website response could not be verified.';
  } else if(event.type==='stopped') {
    report.stoppedByUser=true;report.message=String(event.message).slice(0,300);
  }
  else if (event.type==='started') {
    if (report.workflows.length || !Array.isArray(event.workflows) || event.workflows.length!==3 || new Set(event.workflows.map(item=>item.id)).size!==3) throw new Error('Expected three distinct workflow slots.');
    report.initial=snapshot(event.initial);
    report.workflows=event.workflows.map(item=>({ id:String(item.id).slice(0,60),name:String(item.name).slice(0,180),kind:item.kind,status:item.status==='blocked'?'blocked':'pending',reason:typeof item.reason==='string'?item.reason.slice(0,500):'',steps:[] }));
  } else if (event.type==='workflow_started') {
    const workflow=report.workflows.find(item=>item.id===event.workflowId);
    if (!workflow) throw new Error('Unknown workflow.');
    workflow.status='running';
  } else if (event.type==='observation') {
    const workflow=report.workflows.find(item=>item.id===event.workflowId);
    if (!workflow || workflow.steps.length>=6 || !['navigate','click'].includes(event.action)) throw new Error('Invalid action observation.');
    const before=snapshot(event.before),after=snapshot(event.after);
    const checks={ expectedUrl:!after.browserError&&canonical(after.url)===canonical(event.targetUrl), pageReadable:!after.browserError&&after.title.trim().length>0 && after.text.trim().length>=40,
      sameOrigin:!after.browserError&&new URL(after.url).hostname.replace(/^www\./,'')===new URL(url).hostname.replace(/^www\./,''), httpOk:!after.browserError&&event.checks?.httpOk===true };
    if (event.action==='click') checks.contentChanged=before.text!==after.text && canonical(before.url)!==canonical(after.url);
    const verified=event.verified===true && Object.values(checks).every(value=>value===true) && Object.values(event.checks || {}).every(value=>value===true);
    workflow.steps.push({ sequence:event.sequence,at:event.at,action:event.action,label:String(event.label).slice(0,180),targetUrl:event.targetUrl,before,after,checks,verified,screenshot:event.screenshot || null,error:typeof event.error==='string'?event.error.slice(0,400):after.browserError?'The browser could not load the destination page.':null });
    report.message=verified?`Verified: ${event.label}`:`Could not verify: ${event.label}`;
  } else if (event.type==='workflow_finished') {
    const workflow=report.workflows.find(item=>item.id===event.workflowId);
    if (!workflow) throw new Error('Unknown workflow.');
    const verified=workflow.steps.some(step=>step.action==='click' && step.verified) && workflow.steps.every(step=>step.verified);
    workflow.status=event.status==='succeeded' && verified?'succeeded':event.status==='blocked'?'blocked':'failed';
    workflow.reason=String(event.reason || '').slice(0,500);
  } else if (event.type==='finished') report.finished=true;
  else throw new Error('Unsupported browser event.');
}

export function browserVerdict(report) {
  if(report.stoppedByUser&&report.finished)return 'cancelled';
  const count=report.workflows.filter(workflow=>workflow.status==='succeeded' && workflow.steps.some(step=>step.action==='click' && step.verified) && workflow.steps.every(step=>step.verified)).length;
  if (report.error || !report.finished) return 'failed';
  return count===3 && report.workflows.length===3?'succeeded':count>0?'partial':'failed';
}

export async function runNextBrowserDemo({store,agentUrl,token,fetchImpl=fetch,signal,onBrowserEvent}) {
  const job=await store.claimBrowserDemo();
  if (!job) return false;
  const linked=await store.conversationByDemo(job.session_id);
  const report={ workflows:[],observations:[],sequence:0,startedAt:new Date().toISOString(),message:'Starting browser demonstration.' };
  const abort=new AbortController();
  let cancelled=false;
  let checking=false;
  let ticks=0;
  let control='running';
  const delivered=new Set();
  const timer=setInterval(async()=>{
    if (checking) return;
    checking=true;
    try {
      const current=await store.getBrowserDemo(job.user_id,job.session_id,job.id);
      if (!current || !['running','waiting_input'].includes(current.status)) { cancelled=true; abort.abort(); return; }
      if(++ticks%15===0)await store.renewBrowserDemoLease(job.id,job.lease_id);
      if(current.controlState==='paused'||control==='paused'){const response=await fetchImpl(`${agentUrl}/demonstrate/${job.id}/control`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({leaseId:job.lease_id,paused:current.controlState==='paused'}),signal:AbortSignal.timeout(5000)});if(response.ok){control=current.controlState;await store.browserControlAck(job.id,job.lease_id,(await response.json()).paused===true);}}
      for(const question of current.questions || []) {
        if(question.status!=='answered'||delivered.has(question.id))continue;
        const response=await fetchImpl(`${agentUrl}/demonstrate/${job.id}/answers`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({leaseId:job.lease_id,questionId:question.id,...question.answer}),signal:AbortSignal.any([abort.signal,AbortSignal.timeout(8000),...(signal?[signal]:[])])});
        if(response.ok)delivered.add(question.id);
      }
    }
    catch { /* Lease guards prevent stale writes if the DB is temporarily unavailable. */ }
    finally { checking=false; }
  },1000);
  timer.unref();
  try {
    if (!token) throw new Error('Missing agent authentication.');
    const response=await fetchImpl(`${agentUrl}/demonstrate`,{ method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({url:job.url,runId:job.id,leaseId:job.lease_id,interactive:!!linked}),signal:AbortSignal.any([abort.signal,AbortSignal.timeout(960000),...(signal?[signal]:[])]) });
    if (!response.ok) {
      let message='The browser service is unavailable. Please retry.';
      try { const body=await response.json(); if (typeof body.detail==='string' && body.detail.length<300) message=body.detail; } catch { /* Safe default. */ }
      throw Object.assign(new Error(message),{safe:true});
    }
    if (!response.body) throw new Error('Missing browser evidence stream.');
    let buffer='',bytes=0,events=0;
    const decoder=new TextDecoder();
    async function consume(line) {
      if (!line.trim()) return;
      if (++events>100 || line.length>600000 || report.finished) throw new Error('Invalid browser stream length.');
      const event=JSON.parse(line);
      if(event.type==='input_requested') {
        const question=event.question;
        if(!question||typeof question.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(question.id)||typeof question.prompt!=='string'||question.prompt.length>2000||!Array.isArray(question.options)||!question.options.length||question.options.length>8||!question.options.every(item=>typeof item.id==='string'&&item.id.length<=180&&typeof item.label==='string'&&item.label.length<=180)||new Set(question.options.map(item=>item.id)).size!==question.options.length||!Array.isArray(question.fields)||question.fields.length>8||!question.fields.every(field=>typeof field.id==='string'&&field.id.length<=180&&typeof field.label==='string'&&field.label.length<=250&&field.type==='checkbox'&&typeof field.required==='boolean')||!Number.isFinite(new Date(question.expiresAt).getTime())||new Date(question.expiresAt)<=new Date()||new Date(question.expiresAt).getTime()>Date.now()+360000||new URL(question.pageUrl).hostname.replace(/^www\./,'')!==new URL(job.url).hostname.replace(/^www\./,''))throw new Error('Invalid browser question.');
        if(!await store.requestBrowserInput(job.id,job.lease_id,question))throw new Error('Browser question no longer active.');
      }
      if(event.type==='input_result') {
        if(!await store.resolveBrowserInput(job.id,job.lease_id,event.questionId,{verified:event.verified===true,label:String(event.label || '').slice(0,180),message:typeof event.message==='string'?event.message.slice(0,500):''}))throw new Error('Browser answer was not accepted or is stale.');
      }
      applyBrowserEvent(report,event,job.url);
      if (!await store.saveBrowserDemoProgress(job.id,job.lease_id,report)) { cancelled=true; abort.abort(); }
      if(linked&&event.type==='observation'){
        const step=report.workflows.flatMap(item=>item.steps).find(item=>item.sequence===event.sequence);
        if(step?.verified&&step.action==='click'){control='paused';const narration=await store.browserNarration(job.session_id,job.id,event);if(narration?.message)onBrowserEvent?.(narration.id,'conversation:message',narration.message);}
        onBrowserEvent?.(linked.id,'browser:action',{runId:job.id,step});
      }
    }
    for await (const chunk of response.body) {
      bytes+=chunk.length;
      if (bytes>12*1024*1024) throw new Error('Browser evidence exceeded the size limit.');
      buffer+=decoder.decode(chunk,{stream:true});
      let newline;
      while ((newline=buffer.indexOf('\n'))>=0) { const line=buffer.slice(0,newline); buffer=buffer.slice(newline+1); await consume(line); }
      if (buffer.length>600000) throw new Error('Oversized browser event.');
    }
    buffer+=decoder.decode();
    if (buffer.trim()) await consume(buffer);
    if (!cancelled) {
      const reason=report.error || (!report.finished?'The browser evidence stream ended before verification completed.':null);
      finalizeBrowserReport(report,reason);
      const verdict=browserVerdict(report);
      await store.finishBrowserDemo(job.id,job.lease_id,verdict,report,reason || (verdict==='failed'?report.workflows.find(workflow=>workflow.status==='failed')?.reason || 'No browser workflow could be verified.':null));
    }
  } catch(error) {
    if (!cancelled && !signal?.aborted) {
      report.error=error.safe?error.message:'The browser run was interrupted or returned invalid evidence. Review the observations and start a new run.';
      finalizeBrowserReport(report,report.error);
      await store.finishBrowserDemo(job.id,job.lease_id,'failed',report,report.error);
    }
  } finally { clearInterval(timer); abort.abort(); }
  return true;
}
