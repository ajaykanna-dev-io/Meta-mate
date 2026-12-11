"""Verify the actual product walkthrough within a call; isolated test API only."""
import asyncio,json,time
from pathlib import Path
from playwright.async_api import async_playwright,expect
ROOT=Path(__file__).resolve().parents[2]
API='http://127.0.0.1:5012/api'
async def run():
    async with async_playwright() as p:
        browser=await p.chromium.launch()
        context=await browser.new_context(viewport={'width':1440,'height':1100})
        page=await context.new_page();errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
        await page.goto('http://127.0.0.1:5175');await page.get_by_label('Email',exact=True).fill('customer@plan4.example');await page.get_by_label('Password',exact=True).fill('acceptance test passphrase');await page.get_by_role('button',name='Sign in',exact=False).first.click()
        await page.get_by_role('button',name='Customer portal').click()
        await expect(page.get_by_role('heading',name='Books product specialist').or_(page.get_by_role('button',name='Start call',exact=True))).to_be_visible()
        if await page.get_by_role('button',name='Start call',exact=True).is_visible():await page.get_by_role('button',name='Start call',exact=True).click()
        await expect(page.get_by_role('heading',name='Books product specialist')).to_be_visible()
        call=(await (await context.request.get(API+'/calls/active')).json())['conversation']
        await page.get_by_role('button',name='Mute speaker',exact=True).click()
        existing=(await (await context.request.get(API+f'/calls/{call["id"]}/browser')).json())['runs']
        if not existing:await page.get_by_role('button',name='Start browser demo',exact=True).click()
        deadline=time.monotonic()+160;run=None;resumes=0
        while time.monotonic()<deadline:
            await asyncio.sleep(2)
            data=await (await context.request.get(API+f'/calls/{call["id"]}/browser')).json();run=data['runs'][0]
            if run['controlState']=='paused':
                await page.get_by_role('button',name='Continue walkthrough',exact=True).click();resumes+=1
            if run['status'] not in ('queued','running','waiting_input'):break
        assert run and run['status']=='succeeded',{'status':run and run['status'],'report':run and run['report']}
        workflows=run['report']['workflows'];assert len(workflows)==3 and all(item['status']=='succeeded' for item in workflows)
        transcript=(await (await context.request.get(API+f'/calls/{call["id"]}/messages')).json())['messages']
        narration=[item for item in transcript if item['metadata'].get('kind')=='browser_narration'];assert len(narration)==3,len(narration)
        assert all(item['metadata']['browser']['runId']==run['id'] for item in narration)
        await page.screenshot(path=str(ROOT/'.artifacts/plan4-browser.png'),full_page=True)
        await page.set_viewport_size({'width':390,'height':844});await page.screenshot(path=str(ROOT/'.artifacts/plan4-mobile.png'),full_page=True)
        assert await page.evaluate('document.documentElement.scrollWidth<=innerWidth'), 'Mobile horizontal overflow'
        await page.get_by_role('button',name='End call',exact=True).click()
        assert not errors,errors
        result={'conversationId':call['id'],'runId':run['id'],'workflows':[{'name':item['name'],'status':item['status']} for item in workflows],'verifiedNarrations':len(narration),'manualContinueRecovery':resumes,'pageErrors':errors}
        (ROOT/'.artifacts/plan4-browser-acceptance.json').write_text(json.dumps(result,indent=2));print(json.dumps(result),flush=True)
        await browser.close()
asyncio.run(run())
