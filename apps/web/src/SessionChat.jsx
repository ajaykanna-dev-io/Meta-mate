import {useCallback,useEffect,useRef,useState} from 'react'
import {listChatTurns,getChatTurn,askSessionQuestion} from './services/api'
import './SessionChat.css'

const labels={supported:'Supported by sources',partial:'Partially supported',unsupported:'Not confirmed',clarification:'Needs clarification'}
function Answer({answer}){
  return <div className={`chat-answer answer-${answer.status}`}><div className="chat-answer-heading"><strong>MetaMate</strong><span className="pill">{labels[answer.status]}</span></div><p className="chat-answer-text">{answer.message}</p>{answer.claims.map((claim,index)=><details className="chat-evidence" key={index}><summary>Sources for: {claim.text}</summary>{claim.citations.map((citation,citationIndex)=><div className="chat-citation" key={citationIndex}><a href={citation.url} target="_blank" rel="noreferrer">{citation.label} ↗</a><span>{citation.kind==='browser_observation'?'Verified browser observation':'Discovered product page'} · {new Date(citation.capturedAt).toLocaleString()}</span><blockquote>{citation.quote}</blockquote></div>)}</details>)}{answer.requiresHuman&&<p className="chat-human-note">A team member should confirm the unsupported details. No person has been contacted automatically.</p>}</div>
}

export default function SessionChat({session}){
  const [turns,setTurns]=useState([])
  const [question,setQuestion]=useState('')
  const [loading,setLoading]=useState(true)
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const [hasMore,setHasMore]=useState(false)
  const transcript=useRef(null)
  const pending=turns.find(turn=>turn.status==='pending')
  const replace=useCallback(turn=>setTurns(current=>current.some(item=>item.id===turn.id)?current.map(item=>item.id===turn.id?turn:item):[...current,turn]),[])
  const load=useCallback(async()=>{
    setLoading(true);setError('')
    try{const result=await listChatTurns(session.id);setTurns(result.turns);setHasMore(result.hasMore)}
    catch(err){setError(err.message || 'Could not load this conversation.')}
    finally{setLoading(false)}
  },[session.id])
  useEffect(()=>{load()},[load])
  useEffect(()=>{
    if(!pending)return
    let cancelled=false,timer
    async function poll(){
      try{const result=await getChatTurn(session.id,pending.id);if(!cancelled)replace(result.turn)}catch{/* The POST or the next poll can recover a transient error. */}
      if(!cancelled)timer=setTimeout(poll,2000)
    }
    timer=setTimeout(poll,2500)
    return()=>{cancelled=true;clearTimeout(timer)}
  },[pending?.id,session.id,replace])
  useEffect(()=>{if(transcript.current)transcript.current.scrollTop=transcript.current.scrollHeight},[turns.length,turns.at(-1)?.status])
  async function send(value=question){
    const text=value.trim()
    if(!text||sending||pending)return
    const id=crypto.randomUUID()
    setError('');setSending(true);setQuestion('')
    replace({id,question:text,status:'pending',createdAt:new Date().toISOString(),answer:null,error:null})
    try{replace((await askSessionQuestion(session.id,text,id)).turn)}
    catch(err){
      if(err.data?.turn)replace(err.data.turn)
      else{
        try{replace((await getChatTurn(session.id,id)).turn)}
        catch{setTurns(current=>current.filter(turn=>turn.id!==id));setQuestion(text);setError(err.message || 'Could not send your question.')}
      }
    }finally{setSending(false)}
  }
  async function more(){
    setLoading(true)
    try{const result=await listChatTurns(session.id,turns.length);setTurns(current=>[...result.turns.filter(turn=>!current.some(item=>item.id===turn.id)),...current]);setHasMore(result.hasMore)}
    catch(err){setError(err.message || 'Could not load earlier questions.')}
    finally{setLoading(false)}
  }
  return <section className="session-chat" aria-label="Contextual AI assistant"><div className="session-chat-heading"><div><p className="eyebrow">YOUR PRODUCT, IN CONTEXT</p><h3>Ask MetaMate.</h3></div><span className="pill neutral">Product + browser evidence</span></div><p className="field-note">Ask about discovered features or the browser demo. Unconfirmed capabilities and custom terms need a team member.</p>
    {error&&<div className="error" role="alert">{error}<button onClick={load}>Retry loading chat</button></div>}
    <div className="chat-transcript" role="log" aria-label="Session conversation" aria-live="polite" ref={transcript}>{hasMore&&<button className="text-button chat-earlier" disabled={loading} onClick={more}>Load earlier questions</button>}{loading&&turns.length===0?<p className="chat-empty" role="status">Loading conversation…</p>:turns.length===0?<div className="chat-empty"><strong>A better demo starts with a question.</strong><p>Discover a product or run a browser demonstration to build the evidence MetaMate can use.</p><div className="chat-suggestions">{['What can this product do?','What did you verify in the browser demo?','Does it integrate with Salesforce?'].map(text=><button key={text} onClick={()=>setQuestion(text)}>{text}</button>)}</div></div>:turns.map(turn=><article className="chat-turn" key={turn.id}><div className="chat-question"><strong>You</strong><p>{turn.question}</p></div>{turn.status==='pending'?<p className="chat-thinking" role="status">Reading evidence and checking the answer…</p>:turn.status==='failed'?<div className="chat-service-error" role="alert"><p>{turn.error || 'The AI answer could not be completed.'}</p><button className="text-button" disabled={sending||!!pending} onClick={()=>send(turn.question)}>Retry question</button></div>:<Answer answer={turn.answer}/>}</article>)}</div>
    <form className="chat-composer" onSubmit={event=>{event.preventDefault();send()}}><label htmlFor={`chat-question-${session.id}`}>Your question</label><textarea id={`chat-question-${session.id}`} value={question} onChange={event=>setQuestion(event.target.value)} maxLength={2000} rows={2} placeholder="Ask about a feature, workflow, or what the browser actually showed…" required disabled={sending||!!pending}/><div><span>Answers cite captured evidence; they don’t perform browser actions.</span><button className="primary" disabled={loading||sending||!!pending||!question.trim()}>{sending||pending?'Checking…':'Ask MetaMate →'}</button></div></form>
  </section>
}
