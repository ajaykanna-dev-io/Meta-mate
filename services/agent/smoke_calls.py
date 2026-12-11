"""Live two-browser acceptance test against the isolated Plan 4 API only."""
import asyncio,json
from pathlib import Path
from playwright.async_api import async_playwright,expect

ROOT=Path(__file__).resolve().parents[2]
BASE='http://127.0.0.1:5175'
API='http://127.0.0.1:5012/api'

async def run():
    errors=[]
    async with async_playwright() as p:
        browser=await p.chromium.launch(args=['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',f'--use-file-for-fake-audio-capture={ROOT / ".artifacts/plan4-microphone.wav"}','--autoplay-policy=no-user-gesture-required'])
        owner=await browser.new_context(permissions=['microphone'],viewport={'width':1440,'height':1050})
        customer=await browser.new_context(permissions=['microphone'],viewport={'width':1440,'height':1050})
        for context in (owner,customer):
            await context.add_init_script('window.__qaPeers=[];const Original=window.RTCPeerConnection;window.RTCPeerConnection=class extends Original{constructor(...args){super(...args);window.__qaPeers.push(this)}};')
        a=await owner.new_page();b=await customer.new_page()
        for page in (a,b):page.on('pageerror',lambda error:(errors.append(str(error)),print('PAGE ERROR',str(error),flush=True)))
        async def login(page,email):
            await page.goto(BASE);await page.get_by_label('Email',exact=True).fill(email);await page.get_by_label('Password',exact=True).fill('acceptance test passphrase');await page.get_by_role('button',name='Sign in',exact=False).first.click();await expect(page.get_by_role('button',name='Customer portal')).to_be_visible()
        await login(a,'owner@plan4.example');await login(b,'customer@plan4.example')
        await a.get_by_role('button',name='Agent portal').click();await a.get_by_label('Availability',exact=False).select_option('available')
        await b.get_by_role('button',name='Customer portal').click();await b.get_by_role('button',name='Start call',exact=True).click();await expect(b.get_by_role('heading',name='Books product specialist')).to_be_visible()
        original=(await (await customer.request.get(API+'/calls/active')).json())['conversation']
        print('PASS call started',original['id'],flush=True)
        # Synthetic microphone is recorded by the real frontend WAV encoder.
        await b.get_by_role('button',name='Speak to AI',exact=True).click();await b.wait_for_timeout(5500);await b.get_by_role('button',name='Send recording',exact=True).click()
        await expect(b.locator('article').filter(has=b.get_by_text('customer',exact=True))).to_have_count(1,timeout=85000)
        await expect(b.locator('article').filter(has=b.get_by_text('ai',exact=True)).first).to_be_visible(timeout=130000)
        print('PASS microphone -> STT -> grounded answer',flush=True)
        await expect(b.get_by_role('status')).to_contain_text('Speaking',timeout=75000)
        print('PASS provider speech playing in customer browser',flush=True)
        await b.get_by_role('button',name='Mute speaker',exact=True).click()
        latest=(await (await customer.request.get(API+'/calls/active')).json())['conversation']
        if latest['handler']['type']=='paused':
            await b.get_by_role('button',name='Cancel handoff and return to AI',exact=True).click()
            await expect(b.get_by_role('button',name='Request a human',exact=True)).to_be_visible(timeout=10000)
        # A human joins the existing call and receives all prior context.
        await b.get_by_role('button',name='Request a human',exact=True).click();await expect(a.get_by_role('button',name='Accept request',exact=True)).to_be_visible(timeout=15000);await a.get_by_role('button',name='Accept request',exact=True).click()
        await expect(a.get_by_role('heading',name='Books product specialist')).to_be_visible();await expect(b.get_by_role('status')).to_contain_text('Teammate connected',timeout=15000)
        joined=(await (await customer.request.get(API+'/calls/active')).json())['conversation'];assert joined['id']==original['id'] and joined['callSessionId']==original['callSessionId']
        await a.get_by_role('button',name='Enable audio',exact=True).click();await b.get_by_role('button',name='Enable audio',exact=True).click()
        await expect(b.get_by_role('status')).to_contain_text('audio connected',timeout=30000)
        await b.wait_for_timeout(2000)
        stats=await b.evaluate('''async()=>{const rows=await window.__qaPeers.at(-1).getStats();return [...rows.values()].filter(row=>row.type==='inbound-rtp'&&row.kind==='audio').map(row=>({bytes:row.bytesReceived,packets:row.packetsReceived}));}''')
        assert any(item['bytes']>0 for item in stats),stats
        print('PASS live WebRTC human audio packets',stats,flush=True)
        await a.get_by_label('Call message',exact=True).fill('I can help with a custom demo for your team.');await a.get_by_role('button',name='Send',exact=True).click();await expect(b.get_by_text('I can help with a custom demo for your team.',exact=True)).to_be_visible()
        await a.screenshot(path=str(ROOT/'.artifacts/plan4-support.png'),full_page=True)
        await a.get_by_role('button',name='Return to AI',exact=True).click();await expect(b.get_by_role('status')).to_contain_text('Ready',timeout=15000)
        await b.reload();await b.get_by_role('button',name='Customer portal').click();await expect(b.get_by_role('heading',name='Books product specialist')).to_be_visible();reconnected=(await (await customer.request.get(API+'/calls/active')).json())['conversation'];assert reconnected['id']==original['id']
        await expect(b.get_by_text('I can help with a custom demo for your team.',exact=True)).to_be_visible();print('PASS handoff, human reply, AI resume and reload preserve original conversation',flush=True)
        await b.screenshot(path=str(ROOT/'.artifacts/plan4-customer.png'),full_page=True)
        await b.get_by_role('button',name='End call',exact=True).click();await expect(b.get_by_role('status')).to_contain_text('Call ended',timeout=10000)
        assert not errors,errors
        (ROOT/'.artifacts/plan4-acceptance.json').write_text(json.dumps({'conversationId':original['id'],'callSessionId':original['callSessionId'],'voice':'live Gemini STT and TTS through browser','humanAudio':stats,'handoff':'same conversation','reconnect':'same conversation','pageErrors':errors},indent=2))
        await browser.close()
asyncio.run(run())
