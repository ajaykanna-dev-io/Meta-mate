import { useEffect, useState } from 'react'
import { createSession, listSessions, updateSessionStatus } from './services/api'
import './App.css'
import Products from './Products'
import BrowserDemo from './BrowserDemo'
import SessionChat from './SessionChat'
import CustomerPortal from './calls/CustomerPortal'
import AgentPortal from './calls/AgentPortal'
import TeamDashboard from './calls/TeamDashboard'

const emptyForm = { productName: '', productUrl: '', prospectName: '', prospectEmail: '', company: '', goal: '', mode: 'agent', ownerEmail: '', productId: '' }
const labels = { prepared: 'Prepared', rehearsing: 'In rehearsal', completed: 'Completed', cancelled: 'Cancelled' }
const date = value => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

function App({ user, onSignOut,initialPortal='customer' }) {
  const teamMode=(user.workspaces||[]).length>0||initialPortal==='team'
  const [sessions, setSessions] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [form, setForm] = useState(emptyForm)
  const [view, setView] = useState(teamMode?'dashboard':'customer')
  const canManage=!(user.workspaces||[]).length||(user.workspaces||[]).some(workspace=>workspace.role==='owner')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const selected = sessions.find(session => session.id === selectedId)
  async function load(append = false) {
    append = append === true
    setLoading(true)
    setError('')
    try {
      const data = await listSessions(append ? sessions.length : 0)
      setSessions(current => append ? [...current, ...data.sessions.filter(item => !current.some(existing => existing.id === item.id))] : data.sessions)
      setHasMore(data.hasMore)
    }
    catch { setError('Could not load sessions. Check that the Node.js API is running, then retry.') }
    finally { setLoading(false) }
  }
  useEffect(() => { if(view==='sessions')load() }, [view])
  useEffect(()=>{setView(teamMode?'dashboard':'customer')},[teamMode])
  async function signOut() {
    setBusy(true); setError('')
    try { await onSignOut() }
    catch { setError('Could not sign out. Please try again.') }
    finally { setBusy(false) }
  }
  const change = event => setForm({ ...form, [event.target.name]: event.target.value })
  function saveResult(session) {
    setSessions(current => [session, ...current.filter(item => item.id !== session.id)])
    setSelectedId(session.id)
    setView('sessions')
  }
  async function submit(event) {
    event.preventDefault()
    setBusy(true); setError('')
    try { saveResult((await createSession(form)).session); setForm(emptyForm) }
    catch (err) { setError(err.message || 'Could not create the session.') }
    finally { setBusy(false) }
  }
  async function transition(status) {
    setBusy(true); setError('')
    try { saveResult((await updateSessionStatus(selected.id, status)).session) }
    catch (err) { setError(err.message || 'Could not update the session.') }
    finally { setBusy(false) }
  }

  function useProduct(product) {
    setForm(current => ({ ...current, productId: product.id, productName: product.name, productUrl: product.url }))
    setView('agents'); setError('')
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={() => setView(teamMode?'dashboard':'customer')}><span className="brand-mark">m</span>MetaMate<span className="beta">BETA</span></a>
      <p className="workspace-label">{teamMode?'TEAM WORKSPACE':'CUSTOMER WORKSPACE'}</p>
      <nav aria-label="Main navigation">
        {teamMode?<button className={view === 'dashboard' ? 'nav-item active' : 'nav-item'} onClick={() => setView('dashboard')}><span>◎</span> Team dashboard</button>:<>
        <button className={view === 'customer' ? 'nav-item active' : 'nav-item'} onClick={() => setView('customer')}><span>◉</span> Customer dashboard</button>
        <button className={view === 'history' ? 'nav-item active' : 'nav-item'} onClick={() => setView('history')}><span>▤</span> Session history</button>
        </>}
        {teamMode&&<>
        <button className={view === 'products' ? 'nav-item active' : 'nav-item'} onClick={() => { setView('products'); setError('') }}><span aria-hidden="true">&#8599;</span> Products</button>
        </>}
        {teamMode&&canManage&&<>
        <button className={view === 'agents' ? 'nav-item active' : 'nav-item'} onClick={() => setView('agents')}><span>⚙</span> Workspace settings</button>
        <button className={view === 'customer' ? 'nav-item active' : 'nav-item'} onClick={() => setView('customer')}><span>◉</span> Customer portal</button>
        </>}
      </nav>
      <div className="sidebar-note"><span className="spark">✳</span><strong>Your demo’s best teammate.</strong><p>A quick start for prospects.<br />A human touch when it matters.</p></div>
      <div className="workspace-user"><span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span><div className="user-details">{user.name}<small>{user.email}</small></div><button className="text-button" onClick={signOut} disabled={busy}>Sign out</button></div>
    </aside>
    <main>
      <header className="topbar"><span>{teamMode?'Team workspace':'Customer workspace'} <span className="slash">/</span> {view === 'dashboard'?'Team dashboard':view === 'customer' ? 'Customer dashboard' : view === 'history' ? 'Session history' : view === 'agents' ? 'Workspace settings' : view === 'products' ? 'Products' : view === 'setup' ? 'Demo setup' : 'Sessions'}</span><span className="pill neutral">{['customer','history','agents','dashboard'].includes(view)?'Live workspace':'Setup preview'}</span></header>
      <div className="page">
        {view === 'dashboard'?<TeamDashboard user={user} onManage={()=>setView('agents')}/>:view === 'customer' ? <CustomerPortal user={user} tab="dashboard"/> : view === 'history' ? <CustomerPortal user={user} tab="history"/> : view === 'agents' ? <AgentPortal user={user}/> : view === 'products' ? <Products onUseProduct={useProduct} /> : <>
        <div className="page-heading"><div><p className="eyebrow">A BETTER FIRST CONVERSATION</p><h1>{view === 'setup' ? 'Great demos start here.' : 'Your demo sessions.'}</h1><p>{view === 'setup' ? 'Tell us about your product. Set the stage for a personal demo.' : 'Keep every prospect, walkthrough, and next step in one place.'}</p></div>{view === 'sessions' && <button className="primary" onClick={() => { setView('setup'); setError('') }}>＋ New demo</button>}</div>
        {error && <div className="error" role="alert">{error} <button onClick={load} disabled={loading || busy}>Retry loading sessions</button></div>}
        {view === 'setup' ? <div className="setup-grid">
          <form onSubmit={submit} className="card setup-form">
            <section><div className="section-title"><span className="step-number">01</span><div><h2>Your product</h2><p>Give your demo a starting point.</p></div></div>
              <label>Product name<input name="productName" value={form.productName} onChange={event => setForm({ ...form, productName: event.target.value, productId: '' })} placeholder="e.g. Acme Workspace" required maxLength={2000} /></label>
              <label>Product URL<input name="productUrl" type="url" value={form.productUrl} onChange={event => setForm({ ...form, productUrl: event.target.value, productId: '' })} placeholder="https://your-product.com" required maxLength={2000} /></label>
              <p className="field-note">{form.productId ? 'Linked to your discovered product knowledge.' : 'Want MetaMate to learn this product first?'} <button type="button" className="text-button" onClick={() => setView('products')}>Explore a product</button></p>
            </section>
            <section><div className="section-title"><span className="step-number">02</span><div><h2>Meet your prospect</h2><p>A little context makes a more relevant demo.</p></div></div>
              <div className="field-row"><label>Full name<input name="prospectName" value={form.prospectName} onChange={change} placeholder="Alex Morgan" required maxLength={2000} /></label><label>Work email<input name="prospectEmail" type="email" value={form.prospectEmail} onChange={change} placeholder="alex@company.com" required maxLength={2000} /></label></div>
              <label>Company <span className="optional">(optional)</span><input name="company" value={form.company} onChange={change} placeholder="Company name" maxLength={2000} /></label>
              <label>What would they like to explore?<textarea name="goal" value={form.goal} onChange={change} placeholder="Their use case, the workflow they care about, or a problem to solve…" required maxLength={2000} rows={3} /></label>
            </section>
            <section><div className="section-title"><span className="step-number">03</span><div><h2>Choose your demo team</h2><p>Bring in a person when their expertise helps.</p></div></div>
              <div className="mode-options">{[{ value: 'agent', title: 'MetaMate solo', text: 'Prepare an agent-only session.' }, { value: 'assisted', title: 'Better together', text: 'Include a team member in the plan.' }].map(mode => <label className={`mode-option ${form.mode === mode.value ? 'chosen' : ''}`} key={mode.value}><input type="radio" name="mode" value={mode.value} checked={form.mode === mode.value} onChange={change} /><strong>{mode.title}</strong><span>{mode.text}</span></label>)}</div>
              {form.mode === 'assisted' && <label className="owner-field">Team member email<input name="ownerEmail" type="email" value={form.ownerEmail} onChange={change} placeholder="teammate@your-company.com" required maxLength={2000} /><span className="field-note">Assigns your preferred owner for assisted demos.</span></label>}
            </section>
            <div className="form-footer"><span>You can rehearse after setup.</span><button className="primary" disabled={busy}>{busy ? 'Preparing…' : 'Prepare demo →'}</button></div>
          </form>
          <aside className="preview-column"><div className="preview-card"><span className="pill">THE METAMATE WAY</span><div className="team-art" aria-hidden="true"><span className="agent-orb">m</span><span className="connection">···</span><span className="person-orb">You</span></div><h2>Always ready.<br />Better together.</h2><p>A personal product walkthrough, with space for your team to step in.</p><ul><li><span>01</span> Set the context</li><li><span>02</span> Prepare the walkthrough</li><li><span>03</span> Rehearse with your team</li></ul></div><div className="integration-note"><strong>Live &amp; connected</strong><p>Explore product knowledge, verify live browser workflows, schedule assisted demos, and review post-call analytics.</p></div></aside>
        </div> : <div className="sessions-grid"><section className="card session-list" aria-label="Saved sessions"><div className="list-header"><h2>All sessions</h2><button className="text-button" onClick={load} disabled={loading || busy}>Refresh</button></div>{loading ? <p className="empty">Loading sessions…</p> : sessions.length === 0 ? <div className="empty"><h3>Your first demo starts here.</h3><p>Prepare a demo to save its context and walkthrough outline.</p><button className="primary" onClick={() => setView('setup')}>Set up a demo</button></div> : sessions.map(session => <button className={`session-item ${selectedId === session.id ? 'selected' : ''}`} key={session.id} onClick={() => setSelectedId(session.id)}><div><strong>{session.productName}</strong><span className={`pill ${session.status}`}>{labels[session.status]}</span></div><p>{session.prospectName}{session.company ? ` · ${session.company}` : ''}</p><small>{date(session.createdAt)}</small></button>)}{hasMore && <div className="load-more"><button className="secondary" onClick={() => load(true)} disabled={loading || busy}>Load more sessions</button></div>}</section>
          {selected ? <section className="card session-detail"><div className="detail-heading"><span className={`pill ${selected.status}`}>{labels[selected.status]}</span><h2>{selected.productName}</h2><a href={selected.productUrl} target="_blank" rel="noreferrer">Open product ↗</a></div><dl><div><dt>Prospect</dt><dd>{selected.prospectName}<small>{selected.prospectEmail}</small></dd></div><div><dt>Demo team</dt><dd>{selected.mode === 'agent' ? 'MetaMate solo' : 'MetaMate + team member'}{selected.ownerEmail && <small>{selected.ownerEmail} · booking pending</small>}</dd></div><div><dt>Demo goal</dt><dd>{selected.goal}</dd></div></dl><SessionChat key={`chat-${selected.id}`} session={selected} /><BrowserDemo key={selected.id} session={selected} onSessionUpdate={saveResult} /><div className="outline"><h3>Walkthrough outline</h3><p className="field-note">{selected.plan ? selected.plan.notice : 'Planning service unavailable when this session was created. Your setup is saved; you can still run a local rehearsal.'}</p>{selected.plan?.steps.map((step, index) => <div className="outline-step" key={index}><span>{index + 1}</span><div><strong>{step.title}</strong><p>{step.description}</p></div></div>)}</div><div className="rehearsal-note">Start the browser demo above to execute and verify three public workflows, or launch a live call from the Customer portal.</div><div className="session-actions">{['prepared', 'rehearsing'].includes(selected.status) && <button className="secondary" disabled={busy} onClick={() => transition('cancelled')}>Cancel session</button>}</div><h3 className="activity-heading">Session activity</h3><ol className="activity">{selected.events.map((event, index) => <li key={index}><span>{event.message}</span><small>{date(event.at)}</small></li>)}</ol></section> : <div className="card empty detail-empty"><span className="empty-icon">▤</span><h2>A little context goes a long way.</h2><p>Select a session to see the prospect, demo plan, and activity.</p></div>}
        </div>}
        </>}
      </div>
    </main>
  </div>
}

export default App
