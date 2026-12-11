"""Automatic pricing handoff, spoken waiting notice, and retained callback UI."""
import asyncio,json
from pathlib import Path
from playwright.async_api import async_playwright,expect
ROOT=Path(__file__).resolve().parents[2]
async def run():
    async with async_playwright() as p:
        browser=await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        context=await browser.new_context();page=await context.new_page();errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
        async def login(email):
            await page.goto('http://127.0.0.1:5175');await page.get_by_label('Email',exact=True).fill(email);await page.get_by_label('Password',exact=True).fill('acceptance test passphrase');await page.get_by_role('button',name='Sign in',exact=False).first.click()
        await login('customer@plan4.example');await page.get_by_role('button',name='Customer portal').click();await page.get_by_role('button',name='Start call',exact=True).click()
        await page.get_by_label('Call message',exact=True).fill('Can we negotiate custom pricing?');await page.get_by_role('button',name='Send',exact=True).click()
        await expect(page.get_by_role('button',name='Cancel handoff and return to AI',exact=True)).to_be_visible(timeout=15000)
        await expect(page.get_by_role('status').first).to_contain_text('Speaking',timeout=75000)
        await page.get_by_label('Callback contact',exact=True).fill('qa-callback@example.com');await page.get_by_role('button',name='Request callback',exact=True).click();await expect(page.get_by_role('alert')).to_contain_text('saved')
        await page.get_by_role('button',name='End call',exact=True).click();await expect(page.get_by_role('status').first).to_contain_text('Call ended')
        await page.get_by_role('button',name='Sign out',exact=True).click();await login('owner@plan4.example');await page.get_by_role('button',name='Agent portal').click()
        await expect(page.get_by_text('qa-callback@example.com',exact=False)).to_be_visible();await page.get_by_role('button',name='Mark contacted',exact=True).click();await expect(page.get_by_role('button',name='Mark contacted',exact=True)).to_have_count(0)
        assert not errors,errors
        result={'automaticPricingHandoff':True,'spokenWaitingNotice':True,'callbackSurvivesCallEnd':True,'callbackCompletedByTeammate':True,'pageErrors':errors};(ROOT/'.artifacts/plan4-fallback-acceptance.json').write_text(json.dumps(result,indent=2));print(json.dumps(result),flush=True)
        await browser.close()
asyncio.run(run())
