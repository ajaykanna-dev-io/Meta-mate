"""Real React -> Node -> Python -> public product browser -> Supabase acceptance."""
import json
import time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

artifacts=Path(__file__).resolve().parents[2]/'.artifacts'
account=json.loads((artifacts/'discovery-acceptance-user.json').read_text(encoding='utf-8'))
with sync_playwright() as p:
    browser=p.chromium.launch()
    page=browser.new_page(viewport={'width':1440,'height':1100})
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto('http://127.0.0.1:5174')
    page.get_by_label('Email',exact=True).fill(account['email'])
    page.get_by_label('Password',exact=True).fill('discovery acceptance passphrase')
    page.get_by_role('button',name='Sign in',exact=False).first.click()
    expect(page.get_by_role('heading',name='Great demos start here.')).to_be_visible()
    page.get_by_label('Product name',exact=True).fill('Books Browser Demo')
    page.get_by_label('Product URL',exact=True).fill('https://books.toscrape.com/')
    page.get_by_label('Full name',exact=True).fill('Demo Prospect')
    page.get_by_label('Work email',exact=True).fill('prospect@example.com')
    page.get_by_label('What would they like to explore?').fill('Browse a category, inspect a book, and paginate results')
    with page.expect_response(lambda response:response.url.endswith('/api/sessions') and response.request.method=='POST') as created:
        page.get_by_role('button',name='Prepare demo',exact=False).click()
    session_id=created.value.json()['session']['id']
    with page.expect_response(lambda response:response.url.endswith('/browser-demos') and response.request.method=='POST') as started:
        page.get_by_role('button',name='Start browser demo',exact=True).click()
    run_id=started.value.json()['run']['id']
    deadline=time.monotonic()+230
    while time.monotonic()<deadline:
        result=page.request.get(f'http://127.0.0.1:5011/api/sessions/{session_id}/browser-demos/{run_id}').json()
        if result['run']['status'] not in ['queued','running']:break
        page.wait_for_timeout(1200)
    assert result['run']['status']=='succeeded',result['run'].get('error') or result['run']['report']
    assert result['session']['status']=='completed'
    workflows=result['run']['report']['workflows']
    assert len(workflows)==3 and all(item['status']=='succeeded' for item in workflows)
    assert sum(len(item['steps']) for item in workflows)==6
    assert all(step['verified'] for item in workflows for step in item['steps'])
    expect(page.get_by_text('All three workflows were executed and verified in the actual product browser.',exact=True)).to_be_visible(timeout=15000)
    expect(page.get_by_role('img',name='Actual Playwright browser observation of the product')).to_be_visible()
    assert page.locator('.browser-frame img').evaluate('(image)=>image.naturalWidth')>0
    page.locator('.browser-observation').first.locator('summary').click()
    expect(page.get_by_text('expected url',exact=False).first).to_be_visible()
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth'),'Mobile overflow'
    page.screenshot(path=str(artifacts/'browser-demo-mobile.png'),full_page=True)
    page.set_viewport_size({'width':1440,'height':1100})
    page.screenshot(path=str(artifacts/'browser-demo-desktop.png'),full_page=True)
    page.reload()
    page.get_by_role('button',name='Sessions',exact=False).first.click()
    page.get_by_role('button',name='Books Browser Demo',exact=False).click()
    expect(page.get_by_text('All three workflows were executed and verified in the actual product browser.',exact=True)).to_be_visible()
    assert not errors,errors
    print('PASS: React launch, isolated actual browser, three verified workflows, six action observations, live screenshots, Supabase persistence, completed session, reload, mobile layout')
    browser.close()
