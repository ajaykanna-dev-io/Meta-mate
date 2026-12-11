"""Full React -> Node -> Gemini -> Supabase contextual chat acceptance."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

artifacts=Path(__file__).resolve().parents[2]/'.artifacts'
account=json.loads((artifacts/'discovery-acceptance-user.json').read_text(encoding='utf-8'))
with sync_playwright() as p:
    browser=p.chromium.launch()
    page=browser.new_page(viewport={'width':1440,'height':1100})
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    page.goto('http://127.0.0.1:5174')
    page.get_by_label('Email',exact=True).fill(account['email'])
    page.get_by_label('Password',exact=True).fill('discovery acceptance passphrase')
    page.get_by_role('button',name='Sign in',exact=False).first.click()
    expect(page.get_by_role('heading',name='Great demos start here.')).to_be_visible()
    page.get_by_role('button',name='Sessions',exact=False).first.click()
    page.get_by_role('button',name='Books to Scrape',exact=False).click()
    chat=page.get_by_role('region',name='Contextual AI assistant')
    expect(chat).to_be_visible()
    expect(chat.get_by_text('Loading conversation…',exact=True)).to_have_count(0)
    initial_count=chat.locator('.chat-turn').count()
    results=[]
    for question in ['Can I browse books by category?','What did the browser actually demonstrate?','Does this product have native Salesforce CRM integration with bidirectional synchronization?']:
        chat.get_by_label('Your question',exact=True).fill(question)
        with page.expect_response(lambda response:'/chat' in response.url and response.request.method=='POST',timeout=150000) as response:
            chat.get_by_role('button',name='Ask MetaMate',exact=False).click()
        data=response.value.json()
        assert response.value.status==201,data
        answer=data['turn']['answer'];results.append(answer)
        if 'Salesforce' in question:
            assert answer['status']=='unsupported' and answer['requiresHuman'] and not answer['claims'],answer
        else:
            assert answer['status'] in ('supported','partial') and answer['claims'],answer
            assert all(claim['citations'] for claim in answer['claims'])
            if question.startswith('What did'):
                assert any(citation['kind']=='browser_observation' for claim in answer['claims'] for citation in claim['citations']),answer
        expect(chat.locator('.chat-thinking')).to_have_count(0,timeout=10000)
    expect(chat.locator('.chat-turn')).to_have_count(initial_count+3)
    chat.locator('.chat-evidence').first.locator('summary').click()
    expect(chat.locator('.chat-citation').first).to_be_visible()
    page.screenshot(path=str(artifacts/'session-chat-desktop.png'),full_page=True)
    page.reload()
    page.get_by_role('button',name='Sessions',exact=False).first.click()
    page.get_by_role('button',name='Books to Scrape',exact=False).click()
    chat=page.get_by_role('region',name='Contextual AI assistant')
    expect(chat.locator('.chat-turn')).to_have_count(initial_count+3)
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth'),'Mobile chat overflow'
    page.screenshot(path=str(artifacts/'session-chat-mobile.png'),full_page=True)
    assert not errors,errors
    print('PASS: real Gemini, discovered product evidence, conversational follow-up, verified browser context, unsupported integration flagged, citations, Supabase history, reload, mobile layout')
    browser.close()
