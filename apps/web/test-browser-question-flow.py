"""End-to-end website questions. 'live' inspects the real age gate without answering."""
import json
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

live=len(sys.argv)>1 and sys.argv[1]=='live'
artifacts=Path(__file__).resolve().parents[2]/'.artifacts'
account=json.loads((artifacts/'discovery-acceptance-user.json').read_text(encoding='utf-8'))
with sync_playwright() as p:
    browser=p.chromium.launch()
    page=browser.new_page(viewport={'width':1440,'height':1080})
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto('http://127.0.0.1:5174')
    page.get_by_label('Email',exact=True).fill(account['email'])
    page.get_by_label('Password',exact=True).fill('discovery acceptance passphrase')
    page.get_by_role('button',name='Sign in',exact=False).first.click()
    expect(page.get_by_role('heading',name='Great demos start here.')).to_be_visible()
    name='Real age gate' if live else 'Answer gate fixture'
    page.get_by_label('Product name',exact=True).fill(name)
    page.get_by_label('Product URL',exact=True).fill('https://www.no8reserve.com/store' if live else 'http://fixture.example/')
    page.get_by_label('Full name',exact=True).fill('Demo Prospect')
    page.get_by_label('Work email',exact=True).fill('prospect@example.com')
    page.get_by_label('What would they like to explore?').fill('Answer website questions and explore the catalog')
    with page.expect_response(lambda response:response.url.endswith('/api/sessions') and response.request.method=='POST') as created:
        page.get_by_role('button',name='Prepare demo',exact=False).click()
    session_id=created.value.json()['session']['id']
    with page.expect_response(lambda response:response.url.endswith('/browser-demos') and response.request.method=='POST') as started:
        page.get_by_role('button',name='Start browser demo',exact=True).click()
    run_id=started.value.json()['run']['id']
    expect(page.get_by_role('region',name='Website question')).to_be_visible(timeout=60000)
    expect(page.get_by_role('button',name='YES',exact=True)).to_be_visible()
    expect(page.get_by_role('button',name='NO',exact=True)).to_be_visible()
    page.screenshot(path=str(artifacts/('browser-question-real.png' if live else 'browser-question-fixture.png')),full_page=True)
    page.reload()
    page.get_by_role('button',name='Sessions',exact=False).first.click()
    page.get_by_role('button',name=name,exact=False).click()
    expect(page.get_by_role('region',name='Website question')).to_be_visible()
    if live:
        # No age attestation is guessed or provided on behalf of a real person.
        page.get_by_role('button',name='Stop browser demo',exact=True).click()
        expect(page.get_by_text('Run stopped.',exact=False)).to_be_visible()
        print('PASS: real No8 Reserve gate returned through API, YES/NO shown in frontend, browser held open, reload restored question, cancelled without answering age')
    else:
        page.get_by_role('button',name='YES',exact=True).click()
        expect(page.get_by_label('Remember me',exact=True)).to_be_visible(timeout=15000)
        page.get_by_label('Remember me',exact=True).check()
        page.get_by_role('button',name='Continue',exact=True).click()
        expect(page.get_by_text('All three workflows were executed and verified in the actual product browser.',exact=True)).to_be_visible(timeout=120000)
        data=page.request.get(f'http://127.0.0.1:5011/api/sessions/{session_id}/browser-demos/{run_id}').json()['run']
        assert len(data['questions'])==2
        assert all(item['status']=='applied' for item in data['questions'])
        assert list(data['questions'][1]['answer']['fields'].values())==[True]
        page.set_viewport_size({'width':390,'height':844})
        assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth'),'Mobile overflow'
        assert not errors,errors
        print('PASS: frontend YES answer -> API -> agent click, remember checkbox -> agent check, same browser resumed, three verified workflows, stored answers, mobile layout')
    browser.close()
