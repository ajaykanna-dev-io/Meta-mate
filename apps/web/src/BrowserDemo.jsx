import { useEffect, useRef, useState } from 'react'
import { listBrowserDemos,startBrowserDemo,getBrowserDemo,cancelBrowserDemo,answerBrowserQuestion } from './services/api'
import './BrowserDemo.css'

const active = run => ['queued','running','waiting_input'].includes(run?.status)
const labels = {queued:'Queued',running:'Browser running',waiting_input:'Waiting for your answer',succeeded:'3 workflows verified',partial:'Partially demonstrated',failed:'Verification incomplete',cancelled:'Stopped'}
const workflowStatus=(workflow,run)=>workflow.status==='succeeded'?'Verified':!active(run)&&workflow.status==='running'?'Interrupted':!active(run)&&workflow.status==='pending'?'Not run':workflow.status

function WebsiteQuestion({item,onAnswer,busy}) {
  const [fields,setFields]=useState({})
  const requiredMissing=item.question.fields.some(field=>field.required&&!fields[field.id])
  return <section className="website-question" aria-label="Website question"><span className="pill">YOUR ANSWER IS NEEDED</span><h4>{item.question.kind==='age_confirmation'?'The website asks you to confirm your age.':'The website needs a choice before continuing.'}</h4><p className="website-question-prompt">{item.question.prompt}</p>{item.question.fields.map(field=><label className="website-question-field" key={field.id}><input type="checkbox" checked={fields[field.id]??false} onChange={event=>setFields(current=>({...current,[field.id]:event.target.checked}))} disabled={busy}/><span>{field.label}{field.required?' (required)':''}</span></label>)}<div className="website-question-options">{item.question.options.map(option=><button className="primary" key={option.id} disabled={busy||requiredMissing} onClick={()=>onAnswer(item.id,option.id,fields)}>{busy?'Sending answer…':option.label}</button>)}</div><p className="field-note">Choose an answer here. The agent clicks the website control and checks the result in the same browser. Respond within five minutes.</p></section>
}

export default function BrowserDemo({session,onSessionUpdate,autoPoll=false,liveView=null,customerView=false}) {
  const [runs,setRuns]=useState([])
  const [selectedId,setSelectedId]=useState(null)
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [frame,setFrame]=useState(null)
  const [expanded,setExpanded]=useState(false)
  const callback=useRef(onSessionUpdate)
  callback.current=onSessionUpdate
  useEffect(() => {
    if (liveView?.screenshot) setFrame(null)
  }, [liveView?.screenshot, liveView?.url])
  const run=runs.find(item=>item.id===selectedId)
  const report=run?.report
  const pending=runs.find(active)
  const question=run?.questions?.find(item=>item.status==='pending')
  function save(value) { setRuns(current=>[value,...current.filter(item=>item.id!==value.id)]) }
  useEffect(()=>{
    let stopped=false
    const refresh=()=>listBrowserDemos(session.id).then(result=>{
      if (!stopped) { setRuns(result.runs);setSelectedId(current=>current||result.runs[0]?.id||null) }
    }).catch(err=>{ if(!stopped) setError(err.message) }).finally(()=>{if(!stopped) setLoading(false)})
    refresh();const timer=autoPoll?setInterval(refresh,2500):null
    return ()=>{stopped=true;clearInterval(timer)}
  },[session.id,autoPoll])
  useEffect(()=>{
    if (!pending) return
    let stopped=false,timer
    async function poll() {
      try {
        const result=await getBrowserDemo(session.id,pending.id)
        if(!stopped) {
          setRuns(current=>current.map(item=>item.id===result.run.id?result.run:item))
          if(!active(result.run)) callback.current(result.session)
        }
      } catch(err) { if(!stopped) setError(err.message || 'Could not refresh the browser run.') }
      if(!stopped) timer=setTimeout(poll,1000)
    }
    timer=setTimeout(poll,600)
    return ()=>{stopped=true;clearTimeout(timer)}
  },[pending?.id,session.id])
  async function start() {
    setBusy(true);setError('');setFrame(null)
    try { const result=await startBrowserDemo(session.id);save(result.run);setSelectedId(result.run.id);callback.current(result.session) }
    catch(err) {setError(err.message || 'Could not start the browser.')}
    finally {setBusy(false)}
  }
  async function cancel() {
    setBusy(true);setError('')
    try { const result=await cancelBrowserDemo(session.id,pending.id);save(result.run);callback.current(result.session) }
    catch(err) {setError(err.message || 'Could not cancel the run.')}
    finally {setBusy(false)}
  }
  async function answer(questionId,optionId,fields) {
    setBusy(true);setError('')
    try { const result=await answerBrowserQuestion(session.id,run.id,{questionId,optionId,fields});save(result.run) }
    catch(err){setError(err.message || 'Could not send your answer. Please try again.')}
    finally{setBusy(false)}
  }
  const visibleFrame=frame || liveView?.screenshot || report?.frame
  const visibleUrl=liveView?.url || report?.workflows?.flatMap(item=>item.steps || []).at(-1)?.after?.url || report?.initial?.url || run?.url || session?.productUrl || ''
  if (customerView) {
    return (
      <section className="flex min-h-0 flex-1 flex-col gap-2" aria-label="Live product website">
        {run?.status==='waiting_input'&&question&&<WebsiteQuestion key={question.id} item={question} onAnswer={answer} busy={busy}/>}
        {run?.status==='waiting_input'&&!question&&<p className="browser-applying" role="status">Applying your answer in the product browser…</p>}
        <div className={`browser-frame flex min-h-0 flex-1 flex-col ${expanded?'browser-frame-expanded':''}`}>
          <div className="browser-address shrink-0">
            <span className="browser-dots" aria-hidden="true">● ● ●</span>
            <span className="truncate">{visibleUrl || 'Loading website…'}</span>
            <button type="button" className="text-button" onClick={()=>setExpanded(!expanded)}>{expanded?'Close':'Expand'}</button>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#0b1810]">
            {visibleFrame ? (
              <img
                src={visibleFrame}
                alt={liveView?.title || 'Live product website'}
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  objectPosition: 'center center',
                  display: 'block',
                }}
              />
            ) : (
              <div className="browser-frame-empty">
                <span aria-hidden="true">↗</span>
                <p>{liveView?.loading || active(run) ? 'Navigating to product website…' : 'Website view will appear here as you explore.'}</p>
              </div>
            )}
          </div>
        </div>
      </section>
    )
  }
  return <section className="browser-demo" aria-label="Actual browser demonstration">
    <div className="browser-demo-heading"><div><span className="eyebrow">ACTUAL PRODUCT BROWSER</span><h3>Show it. Verify it.</h3></div>{run && <span className={`pill browser-status-${run.status}`}>{active(run)&&run.controlState==='paused'?'Walkthrough paused':labels[run.status]}</span>}</div>
    <p className="field-note">An isolated browser runs three public browsing workflows. Each action is checked against the resulting page before it counts as successful.</p>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="browser-controls">
      {!pending && ['prepared','rehearsing'].includes(session.status) && <button className="primary" disabled={busy || loading} onClick={start}>{busy?'Starting…':run?'Run browser demo again':'Start browser demo'}</button>}
      {pending && <><span className="browser-running" role="status">{pending.controlState==='paused'?'Browser paused while voice or a teammate has control.':pending.status==='queued'?'Waiting for a browser…':'Demonstrating the actual product…'}</span><button className="secondary" disabled={busy} onClick={cancel}>Stop browser demo</button></>}
      {runs.length>1 && <label className="browser-run-picker">Run history<select value={selectedId || ''} onChange={event=>{setSelectedId(event.target.value);setFrame(null)}}>{runs.map(item=><option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} · {labels[item.status]}</option>)}</select></label>}
    </div>
    {loading && <p className="field-note" role="status">Loading browser run history…</p>}
    {run?.status==='waiting_input'&&question&&<WebsiteQuestion key={question.id} item={question} onAnswer={answer} busy={busy}/>}
    {run?.status==='waiting_input'&&!question&&<p className="browser-applying" role="status">Applying your answer in the product browser…</p>}
    {(run || liveView?.screenshot) && <div className={`browser-frame ${expanded?'browser-frame-expanded':''}`}><div className="browser-address"><span className="browser-dots" aria-hidden="true">● ● ●</span><span>{visibleUrl}</span><button className="text-button" onClick={()=>setExpanded(!expanded)}>{expanded?'Close':'Expand'}</button></div>{visibleFrame?<img src={visibleFrame} alt={liveView?.title || 'Actual Playwright browser observation of the product'} />:<div className="browser-frame-empty"><span aria-hidden="true">↗</span><p>{active(run) || liveView?.loading?'Launching an isolated browser…':'No browser screenshot was captured.'}</p></div>}<div className="browser-frame-caption">{frame?'Saved observation · select “Latest browser view” to follow the run':liveView?.loading?'Navigating in Playwright browser…':'Actual browser screenshots · updated after actions'}{frame && <button className="text-button" onClick={()=>setFrame(null)}>Latest browser view</button>}</div></div>}
    {run && <>
      <p className="browser-live-message" role="status">{run.error || report?.message || 'The browser job is queued.'}</p>
      {run.questions?.filter(item=>item.status!=='pending').map(item=><div className="website-answer-history" key={item.id}><strong>{item.question.options.find(option=>option.id===item.answer?.optionId)?.label || 'No answer applied'}</strong><span className="pill neutral">{item.status==='applied'?'Agent verified response':item.status}</span>{item.question.fields.filter(field=>item.answer).map(field=><p key={field.id}>{field.label}: {item.answer.fields[field.id]?'Yes':'No'}</p>)}{item.result?.message&&<p>{item.result.message}</p>}</div>)}
      <div className="browser-workflows">{report?.workflows?.map((workflow,index)=><article className={`browser-workflow workflow-${workflow.status}`} key={workflow.id}><div className="browser-workflow-title"><span className="step-number">0{index+1}</span><h4>{workflow.name}</h4><span className="pill neutral">{workflowStatus(workflow,run)}</span></div>{workflow.reason && <p>{workflow.reason}</p>}{workflow.steps?.map(step=><details className="browser-observation" key={step.sequence}><summary><span className={step.verified?'observation-verified':'observation-failed'}>{step.verified?'Verified':'Not verified'}</span>{step.action==='click'?'Click: ':'Navigate: '}{step.label}</summary><div className="observation-checks">{Object.entries(step.checks).map(([name,passed])=><span key={name} className={passed?'check-passed':'check-failed'}>{passed?'✓':'×'} {name.replace(/([A-Z])/g,' $1').toLowerCase()}</span>)}</div><dl><div><dt>Before</dt><dd>{step.before.title}<small>{step.before.url}</small></dd></div><div><dt>After</dt><dd>{step.after.title}<small>{step.after.url}</small></dd></div></dl>{step.error&&<p className="observation-failed">{step.error}</p>}<p className="observation-text">{step.after.text}</p>{step.screenshot && <button className="text-button" onClick={()=>setFrame(step.screenshot)}>View this browser observation</button>}</details>)}</article>)}</div>
      {run.status==='succeeded' && <p className="browser-verdict success" role="status">All three workflows were executed and verified in the actual product browser.</p>}
      {['partial','failed'].includes(run.status) && <p className="browser-verdict incomplete" role="status">This run did not verify all three workflows. Failed or unavailable actions are not counted as successful.</p>}
      {run.status==='cancelled' && <p className="browser-verdict incomplete">{report?.stoppedByUser?'The agent stopped at your answer. It did not continue through the age gate.':'Run stopped. Previously captured observations remain available; the three-workflow demo is incomplete.'}</p>}
    </>}
  </section>
}
