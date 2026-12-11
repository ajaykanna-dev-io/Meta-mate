"""Isolated owner role mapping, team sign-in, automatic introduction and live cameras."""
import asyncio,json,sys
from pathlib import Path
from playwright.async_api import async_playwright,expect
ROOT=Path(__file__).resolve().parents[2]
API='http://127.0.0.1:5012/api'
MEDIA_ONLY='--media-only' in sys.argv
async def run():
    async with async_playwright() as p:
        browser=await p.chromium.launch(args=['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required'])
        contexts=[await browser.new_context(permissions=['microphone','camera'],viewport={'width':1440,'height':1050}) for _ in range(3)]
        owner,support,customer=[await context.new_page() for context in contexts];errors=[]
        for page in (owner,support,customer):page.on('pageerror',lambda error:errors.append(str(error)))
        for context in contexts:await context.add_init_script("window.__qaPeers=[];const PC=window.RTCPeerConnection;window.RTCPeerConnection=class extends PC{constructor(...args){super(...args);window.__qaPeers.push(this)}};")
        async def login(page,email,team=False):
            await page.goto('http://127.0.0.1:5175'+('?portal=team' if team else ''));await page.get_by_label('Email',exact=True).fill(email);await page.get_by_label('Password',exact=True).fill('acceptance test passphrase');await page.get_by_role('button',name='Sign in',exact=False).first.click();await expect(page.get_by_role('button',name='Customer portal')).to_be_visible()
        await login(owner,'owner@plan4.example',True)
        await expect(owner.get_by_role('heading',name='Your team, ready to step in.')).to_be_visible()
        for email,department in [('outsider@plan4.example','human_resources'),('support@plan4.example','customer_support')]:
            await owner.get_by_label('Teammate email',exact=True).fill(email);await owner.get_by_label('Teammate department',exact=True).select_option(department);await owner.get_by_role('button',name='Add teammate',exact=True).click();await expect(owner.get_by_label('Teammate email',exact=True)).to_have_value('')
        await login(support,'support@plan4.example',True)
        await expect(support.get_by_role('heading',name='Your team, ready to step in.')).to_be_visible()
        await expect(support.get_by_label('Availability',exact=False)).to_have_value('available')
        await expect(support.get_by_role('button',name='Products',exact=True)).to_have_count(0)
        print('PASS separate team sign-in and mapped support department',flush=True)
        await login(customer,'customer@plan4.example')
        previous=(await (await contexts[2].request.get(API+'/calls/active')).json())['conversation']
        if previous:
            await contexts[2].request.post(API+f'/calls/{previous["id"]}/end',data={},headers={'Origin':'http://127.0.0.1:5175','Content-Type':'application/json'})
            await customer.reload()
        if MEDIA_ONLY:
            agent=(await (await contexts[2].request.get(API+'/catalog/agents')).json())['agents'][0]
            headers={'Origin':'http://127.0.0.1:5175','Content-Type':'application/json'}
            import uuid
            initial=(await (await contexts[2].request.post(API+'/calls/start',data={'agentId':agent['id'],'clientRequestId':str(uuid.uuid4())},headers=headers)).json())['conversation']
            await contexts[2].request.post(API+f'/calls/{initial["id"]}/handoff',data={'reason':'Live camera acceptance test'},headers=headers)
            await customer.reload()
        else:await customer.get_by_role('button',name='Start call',exact=True).click()
        await customer.get_by_role('button',name='Enable camera',exact=True).click()
        await customer.wait_for_function("document.querySelector('video[aria-label=\"Your live camera\"]').readyState>=2")
        if not MEDIA_ONLY:
            await expect(customer.locator('article').filter(has=customer.get_by_text('ai',exact=True)).first).to_be_visible(timeout=135000)
            await expect(customer.get_by_role('status').first).to_contain_text('Speaking',timeout=75000)
            print('PASS automatic grounded introduction with spoken output and real camera preview',flush=True)
            await customer.get_by_role('button',name='Mute speaker',exact=True).click()
            await expect(customer.get_by_role('img',name='Actual Playwright browser observation of the product')).to_be_visible(timeout=60000)
            print('PASS browser demonstration starts automatically',flush=True)
            await customer.get_by_role('button',name='Request a human',exact=True).click()
        await expect(support.get_by_role('button',name='Accept request',exact=True)).to_be_visible(timeout=15000)
        for _ in range(20):
            if await support.get_by_role('heading',name='Books product specialist').is_visible():break
            button=support.get_by_role('button',name='Accept request',exact=True)
            if await button.is_visible() and await button.is_enabled():await button.click()
            await support.wait_for_timeout(1000)
        await expect(support.get_by_role('heading',name='Books product specialist')).to_be_visible()
        await support.get_by_role('button',name='Enable camera',exact=True).click()
        try:await customer.wait_for_function("document.querySelector('video[aria-label=\"Teammate live video\"]').readyState>=2",timeout=30000)
        except Exception:
            for label,page in [('customer',customer),('support',support)]:
                print(label,await page.evaluate("async()=>({alerts:[...document.querySelectorAll('[role=alert]')].map(x=>x.innerText),videos:[...document.querySelectorAll('video')].map(v=>({label:v.getAttribute('aria-label'),ready:v.readyState,tracks:v.srcObject?.getTracks().map(t=>({kind:t.kind,state:t.readyState,muted:t.muted}))})),peers:await Promise.all(window.__qaPeers.map(async p=>({state:p.connectionState,signal:p.signalingState,stats:[...(await p.getStats()).values()].filter(s=>s.type==='inbound-rtp'||s.type==='outbound-rtp').map(s=>({type:s.type,kind:s.kind,bytes:s.bytesReceived||s.bytesSent}))})))} )"),flush=True)
            raise
        print('PASS online support accepts same call and transmits live human video',flush=True)
        await customer.screenshot(path=str(ROOT/'.artifacts/team-camera-desktop.png'),full_page=True)
        await customer.set_viewport_size({'width':390,'height':844});await customer.screenshot(path=str(ROOT/'.artifacts/team-camera-mobile.png'),full_page=True)
        assert await customer.evaluate('document.documentElement.scrollWidth<=innerWidth')
        call=(await (await contexts[2].request.get(API+'/calls/active')).json())['conversation']
        await customer.get_by_role('button',name='End call',exact=True).click();await expect(customer.get_by_role('status').first).to_contain_text('Call ended')
        await customer.wait_for_function("(()=>{const stream=document.querySelector('video[aria-label=\"Your live camera\"]').srcObject;return !stream||stream.getTracks().every(track=>track.readyState==='ended')})()")
        assert not errors,errors
        result={'conversationId':call['id'],'teamLogin':True,'departmentMapped':True,'automaticSpokenIntroduction':not MEDIA_ONLY,'automaticBrowserDemo':not MEDIA_ONLY,'customerCamera':True,'humanVideo':True,'cameraStoppedOnEnd':True,'pageErrors':errors};(ROOT/'.artifacts/team-camera-acceptance.json').write_text(json.dumps(result,indent=2));print(json.dumps(result),flush=True)
        await browser.close()
asyncio.run(run())
