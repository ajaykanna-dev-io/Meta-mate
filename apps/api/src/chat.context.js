export const normalizeQuote=value=>value.normalize('NFKC').replace(/\s+/gu,' ').trim().toLowerCase();
const publicUrl=value=>{try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password;}catch{return false;}};

export function buildChatSources(context){
  const sources=[];
  const knowledge=context.product?.knowledge;
  for(const [index,page] of (knowledge?.pages || []).slice(0,8).entries()){
    if(!publicUrl(page.url)||typeof page.textExcerpt!=='string')continue;
    const text=[page.title,...(page.headings || []),page.textExcerpt].join('\n').slice(0,11000);
    for(let offset=0;offset<text.length;offset+=4500){
      sources.push({id:`page-${index+1}-${Math.floor(offset/4500)+1}`,kind:'product_page',label:String(page.title || 'Discovered product page').slice(0,250),url:page.url,text:text.slice(offset,offset+5000),capturedAt:knowledge.crawledAt || new Date(context.product.updated_at).toISOString()});
    }
  }
  for(const [index,item] of context.observations.entries()){
    const after=item.observation;
    if(!after||!publicUrl(after.url)||typeof after.text!=='string')continue;
    sources.push({id:`browser-${index+1}`,kind:'browser_observation',label:`${item.workflow}: ${item.label}`.slice(0,250),url:after.url,capturedAt:item.observed_at || new Date(item.updated_at).toISOString(),
      text:`Verified browser action: ${item.action} — ${item.label}.\nWorkflow: ${item.workflow}.\nWorkflow status: ${item.workflow_status}.\nRun status: ${item.run_status}.\nPage title: ${after.title || ''}.\nObserved page text:\n${after.text.slice(0,3000)}`});
  }
  for(const item of (context.history||[]).filter(item=>item.senderType==='human').slice(-6))sources.push({id:`human-${item.id}`,kind:'human_statement',label:'Teammate confirmation in this conversation',url:context.product?.knowledge?.pages?.[0]?.url||'https://metamate.invalid',text:item.content.slice(0,6000),capturedAt:item.createdAt});
  return sources.slice(-40);
}

export function validateChatAnswer(value,sources){
  if(!value||value.schemaVersion!==1||!['supported','partial','unsupported','clarification'].includes(value.status)||typeof value.message!=='string'||value.message.length>8000||typeof value.requiresHuman!=='boolean'||!Array.isArray(value.claims)||value.claims.length>6)throw new Error('Invalid contextual answer.');
  const byId=new Map(sources.map(source=>[source.id,source]));
  const claims=value.claims.map(claim=>{
    if(typeof claim.text!=='string'||!claim.text.trim()||claim.text.length>1200||!Array.isArray(claim.citations)||!claim.citations.length||claim.citations.length>3)throw new Error('An answer claim has no evidence.');
    return {text:claim.text,citations:claim.citations.map(citation=>{
      const source=byId.get(citation.sourceId);
      if(!source||typeof citation.quote!=='string'||normalizeQuote(citation.quote).length<10||citation.quote.length>1000||!normalizeQuote(source.text).includes(normalizeQuote(citation.quote)))throw new Error('Invalid answer citation.');
      return {sourceId:source.id,label:source.label,url:source.url,kind:source.kind,capturedAt:source.capturedAt,quote:citation.quote};
    })};
  });
  if(['supported','partial'].includes(value.status)&&!claims.length)throw new Error('An answer is missing supported claims.');
  if(['unsupported','clarification'].includes(value.status)&&claims.length)throw new Error('Unsupported facts cannot be presented as claims.');
  return {...value,claims,context:{productPages:sources.filter(source=>source.kind==='product_page').length,browserObservations:sources.filter(source=>source.kind==='browser_observation').length},model:typeof value.model==='string'?value.model.slice(0,100):null};
}
