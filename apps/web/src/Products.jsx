import { useCallback, useEffect, useState } from 'react'
import { registerProduct, listProducts, getProduct, updateProduct, deleteProduct, retryProduct, request } from './services/api'
import './Products.css'

const statusLabel = { queued: 'Queued', discovering: 'Exploring website', ready: 'Knowledge ready', failed: 'Needs attention' }
const active = product => ['queued', 'discovering'].includes(product?.status)

function Sources({ urls }) {
  return <div className="knowledge-sources">{urls.map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer">Source {index + 1} ↗</a>)}</div>
}

export default function Products({ onUseProduct }) {
  const [products, setProducts] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  const [tab, setTab] = useState('overview')
  const [editing, setEditing] = useState(false)
  const [editForm, setEditForm] = useState({ name: '', url: '', summary: '' })
  const [loginForm, setLoginForm] = useState({ loginUrl: '', username: '', password: '' })
  const [loginSaved, setLoginSaved] = useState('')
  const selected = products.find(product => product.id === selectedId)
  const knowledge = selected?.knowledge
  const save = useCallback(product => setProducts(current => [product, ...current.filter(item => item.id !== product.id)]), [])

  const load = useCallback(async () => {
    setError(''); setLoading(true)
    try {
      const result = await listProducts()
      setProducts(result.products); setHasMore(result.hasMore)
      setSelectedId(current => current || result.products[0]?.id || null)
    } catch (err) { setError(err.message || 'Could not load your products.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])
  // Poll all loaded active jobs, including when a different product is selected.
  const pendingIds = products.filter(active).map(product => product.id).sort().join(',')
  useEffect(() => {
    if (!pendingIds) return
    let cancelled = false
    let timer
    async function poll() {
      try {
        const results = await Promise.all(pendingIds.split(',').map(id => getProduct(id)))
        if (!cancelled) {
          setProducts(current => current.map(product => results.find(result => result.product.id === product.id)?.product || product))
          setError('')
        }
      } catch { if (!cancelled) setError('Could not refresh discovery status. We will retry automatically.') }
      if (!cancelled) timer = setTimeout(poll, 2500)
    }
    timer = setTimeout(poll, 1500)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [pendingIds])

  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const result = await registerProduct(url)
      save(result.product); setSelectedId(result.product.id); setTab('overview'); setUrl('')
    } catch (err) { setError(err.message || 'Could not register the website.') }
    finally { setBusy(false) }
  }
  async function retry() {
    setBusy(true); setError('')
    try { save((await retryProduct(selected.id)).product) }
    catch (err) { setError(err.message || 'Could not restart discovery.') }
    finally { setBusy(false) }
  }
  function startEdit() {
    setEditForm({
      name: selected.name || '',
      url: selected.url || '',
      summary: selected.knowledge?.summary || '',
    })
    setEditing(true)
    setError('')
  }
  async function saveEdit(event) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const result = await updateProduct(selected.id, editForm)
      save(result.product)
      setEditing(false)
    } catch (err) { setError(err.message || 'Could not update the product.') }
    finally { setBusy(false) }
  }
  async function removeProduct() {
    if (!window.confirm(`Delete "${selected.name}"? This cannot be undone.`)) return
    setBusy(true); setError('')
    try {
      await deleteProduct(selected.id)
      const remaining = products.filter(item => item.id !== selected.id)
      setProducts(remaining)
      setSelectedId(remaining[0]?.id || null)
      setEditing(false)
    } catch (err) { setError(err.message || 'Could not delete the product.') }
    finally { setBusy(false) }
  }
  async function more() {
    setBusy(true)
    try {
      const result = await listProducts(products.length)
      setProducts(current => [...current, ...result.products.filter(product => !current.some(item => item.id === product.id))])
      setHasMore(result.hasMore)
    } catch (err) { setError(err.message || 'Could not load more products.') }
    finally { setBusy(false) }
  }
  async function saveLogin(event) {
    event.preventDefault(); setBusy(true); setError(''); setLoginSaved('')
    try {
      const result = await request(`/products/${selected.id}/login`, {
        method: 'PUT',
        body: JSON.stringify(loginForm),
      })
      save(result.product)
      setLoginForm({ loginUrl: result.product.loginSummary?.loginUrl || '', username: result.product.loginSummary?.username || '', password: '' })
      setLoginSaved('Product demo login saved securely on the server.')
    } catch (err) { setError(err.message || 'Could not save product login.') }
    finally { setBusy(false) }
  }
  function download() {
    const blob = new Blob([JSON.stringify(knowledge, null, 2)], { type: 'application/json' })
    const href = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = href; link.download = `metamate-product-${selected.id}.json`; link.click()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }

  return <div className="discovery-workspace">
    <div className="page-heading"><div><p className="eyebrow">FROM WEBSITE TO WALKTHROUGH</p><h1>Meet your product.</h1><p>Give MetaMate a URL. Turn public pages into knowledge for your next demo.</p></div></div>
    <form className="card discover-form" onSubmit={submit}><div className="discover-form-title"><span className="discovery-symbol" aria-hidden="true">↗</span><div><h2>One URL. A smarter starting point.</h2><p>We explore up to six public pages and organize what we find.</p></div></div><label htmlFor="discovery-url">Product website URL</label><div className="discover-url-row"><input id="discovery-url" type="url" required maxLength={2000} placeholder="https://your-product.com" value={url} onChange={event => setUrl(event.target.value)} /><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Discover product →'}</button></div><p className="field-note">Public pages only. Login-only features and inferred workflows are identified in the result.</p></form>
    {error && <div className="error" role="alert">{error}<button onClick={load} disabled={loading || busy}>Refresh</button></div>}
    <div className="product-grid"><section className="card product-library"><div className="list-header"><h2>Your products</h2><button className="text-button" onClick={load} disabled={loading || busy}>Refresh</button></div>{loading ? <p className="empty" role="status">Loading products…</p> : products.length === 0 ? <div className="empty"><h3>Your knowledge library starts here.</h3><p>Add a product URL above to start exploring.</p></div> : products.map(product => <button key={product.id} className={`product-item ${selectedId === product.id ? 'selected' : ''}`} onClick={() => { setSelectedId(product.id); setTab('overview') }}><strong>{product.name}</strong><span>{new URL(product.url).hostname}</span><small className={`pill product-status-${product.status}`}>{statusLabel[product.status]}</small></button>)}{hasMore && <div className="load-more"><button className="secondary" onClick={more} disabled={busy}>Load more products</button></div>}</section>
      <section className="card product-detail" aria-label="Product knowledge">
        {!selected ? <div className="empty detail-empty"><span className="empty-icon">✳</span><h2>A little exploration.<br />A lot more understanding.</h2><p>Your product’s pages, features, and workflows will appear here.</p></div> : <>
          <div className="product-detail-heading"><span className={`pill product-status-${selected.status}`}>{statusLabel[selected.status]}</span><h2>{selected.name}</h2><a href={selected.url} target="_blank" rel="noreferrer">{selected.url} ↗</a><div className="ml-auto flex gap-2"><button type="button" className="secondary" disabled={busy} onClick={startEdit}>Edit</button><button type="button" className="secondary" disabled={busy} onClick={removeProduct}>Delete</button></div></div>
          {editing && <form className="card mb-4 space-y-3" onSubmit={saveEdit}><h3>Edit product</h3><label>Product name<input type="text" required maxLength={200} value={editForm.name} onChange={e => setEditForm(c => ({ ...c, name: e.target.value }))} /></label><label>Product URL<input type="url" required maxLength={2000} value={editForm.url} onChange={e => setEditForm(c => ({ ...c, url: e.target.value }))} /></label>{selected.knowledge && <label>Summary<textarea rows={3} maxLength={2000} value={editForm.summary} onChange={e => setEditForm(c => ({ ...c, summary: e.target.value }))} /></label>}<div className="flex gap-2"><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button><button type="button" className="secondary" disabled={busy} onClick={() => setEditing(false)}>Cancel</button></div></form>}
          {active(selected) && <div className="discovery-progress" role="status"><div className="discovery-loader" /><h3>{selected.status === 'queued' ? 'Your website is in the queue.' : 'Getting to know your product…'}</h3><p>{selected.status === 'queued' ? 'Discovery will start when a browser is available.' : 'Reading public pages and preparing structured knowledge with Gemini.'}</p><span>You can leave this page. Your result will be saved.</span></div>}
          {selected.status === 'failed' && <div className="discovery-failed"><h3>We couldn’t finish this discovery.</h3><p>{selected.error}</p><button className="secondary" disabled={busy} onClick={retry}>Retry discovery</button></div>}
          {knowledge && selected.status === 'ready' && <><div className="knowledge-actions"><button className="primary" onClick={() => onUseProduct(selected)}>Use in a demo →</button><button className="secondary" onClick={download}>Download JSON</button></div><div className="knowledge-tabs" role="tablist" aria-label="Knowledge sections">{[['overview', 'Overview'], ['pages', `Pages (${knowledge.pages.length})`], ['workflows', `Workflows (${knowledge.workflows.length})`], ['login', selected.loginSummary?.configured ? 'Product login ✓' : 'Product login'], ['json', 'JSON']].map(([value, label]) => <button key={value} role="tab" aria-selected={tab === value} onClick={() => { setTab(value); if (value === 'login') { setLoginForm({ loginUrl: selected.loginSummary?.loginUrl || knowledge.loginProfile?.loginUrl || '', username: selected.loginSummary?.username || '', password: '' }); setLoginSaved('') } }}>{label}</button>)}</div><div className="knowledge-panel" role="tabpanel">
            {tab === 'login' && <form className="space-y-3" onSubmit={saveLogin}><p className="field-note">Store demo account credentials server-side so MetaMate can log in to the actual product during live calls. Passwords are never returned to the browser.</p>{loginSaved && <p className="pill product-status-ready" role="status">{loginSaved}</p>}<label>Login page URL<input type="url" maxLength={2000} placeholder="https://app.your-product.com/login" value={loginForm.loginUrl} onChange={e => setLoginForm(c => ({ ...c, loginUrl: e.target.value }))} /></label><label>Demo username / email<input type="text" maxLength={500} placeholder="demo@your-product.com" value={loginForm.username} onChange={e => setLoginForm(c => ({ ...c, username: e.target.value }))} /></label><label>Demo password<input type="password" maxLength={500} placeholder={selected.loginSummary?.configured ? '•••••••• (saved; enter to replace)' : 'Demo password'} value={loginForm.password} onChange={e => setLoginForm(c => ({ ...c, password: e.target.value }))} /></label><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save demo login'}</button></form>}
            {tab === 'overview' && <><p className="product-summary">{knowledge.summary}</p>{knowledge.targetAudience.length > 0 && <div className="audience-tags">{knowledge.targetAudience.map((audience, index) => <span key={index}>{audience}</span>)}</div>}<h3>What the product can do</h3>{knowledge.features.length === 0 && <p className="field-note">No specific features could be supported by the public pages.</p>}{knowledge.features.map((feature, index) => <article className="knowledge-feature" key={index}><h4>{feature.name}</h4><p>{feature.description}</p><Sources urls={feature.sourceUrls} /></article>)}<div className="knowledge-limitations"><h3>What still needs a human</h3><ul>{knowledge.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul></div></>}
            {tab === 'pages' && <><h3>Pages explored</h3>{knowledge.pages.map(page => <article className="knowledge-feature" key={page.url}><h4>{page.title || page.url}</h4><a href={page.url} target="_blank" rel="noreferrer">{page.url} ↗</a>{page.headings.length > 0 && <p>{page.headings.join(' · ')}</p>}<details><summary>Page evidence</summary><p className="page-evidence">{page.textExcerpt}</p></details></article>)}<h3>Navigation discovered</h3><ul className="knowledge-navigation">{knowledge.navigation.map((item, index) => <li key={index}><a href={item.url} target="_blank" rel="noreferrer">{item.label} ↗</a></li>)}</ul></>}
            {tab === 'workflows' && <><p className="field-note">These demo outlines are inferred from public pages. MetaMate has not executed or verified the actions.</p>{knowledge.workflows.length === 0 && <p>No workflows could be supported by the pages explored.</p>}{knowledge.workflows.map((workflow, index) => <article className="knowledge-feature" key={index}><span className="pill neutral">Inferred workflow</span><h4>{workflow.name}</h4><ol>{workflow.steps.map((step, stepIndex) => <li key={stepIndex}>{step}</li>)}</ol><Sources urls={workflow.sourceUrls} /></article>)}</>}
            {tab === 'json' && <pre className="knowledge-json">{JSON.stringify(knowledge, null, 2)}</pre>}
          </div><p className="knowledge-footer">Explored {new Date(knowledge.crawledAt).toLocaleString()} · {knowledge.model} · {knowledge.pages.length} public pages</p></>}
        </>}
      </section>
    </div>
  </div>
}
