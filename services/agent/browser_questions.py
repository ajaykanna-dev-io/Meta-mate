"""Detect blocking choices and apply only the user's structured response."""
import asyncio
import uuid
from datetime import datetime, timezone, timedelta
from playwright.async_api import Error as PlaywrightError

from discovery_errors import DiscoveryError

DETECT = """(prefix) => {
 const visible=e=>!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
 const candidates=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog[open]')];
 for(const e of document.querySelectorAll('[class*="modal"],[class*="overlay"],[class*="age-gate"],[id*="age-gate"]')) {
   if(visible(e)&&/age|remember|cookie|consent|confirm|continue/i.test(e.innerText||''))candidates.push(e);
 }
 for(const root of [...new Set(candidates)]) {
   if(!visible(root))continue;
   const text=(root.innerText||'').trim();
   if(!text||text.length>6000)continue;
   const unsafe=/buy|purchase|pay now|place order|delete|remove account|transfer|subscribe/i;
   const controls=[...root.querySelectorAll('button,a[href],[role="button"],input[type="submit"]')].filter(visible);
   const options=[];
   for(const [i,el] of controls.entries()){
     const label=(el.innerText||el.getAttribute('aria-label')||el.value||'').trim().slice(0,180);
     if(!label||unsafe.test(label+' '+(el.tagName==='A'?el.href:'')))continue;
     const id=prefix+'-option-'+i;el.setAttribute('data-metamate-choice',id);
     options.push({id,label,tag:el.tagName,href:el.tagName==='A'?el.href:null});
   }
   if(!options.length||options.length>8)continue;
   const fields=[];
   for(const [i,el] of [...root.querySelectorAll('input[type="checkbox"],[role="checkbox"]')].entries()){
     const labels=el.labels?[...el.labels].map(e=>e.innerText).join(' '):'';
     const label=(labels||el.getAttribute('aria-label')||el.closest('label')?.innerText||'').trim().slice(0,250);
     if(!label)continue;
     const id=prefix+'-field-'+i;el.setAttribute('data-metamate-choice',id);
     fields.push({id,label,type:'checkbox',required:!!el.required,default:false});
   }
   root.setAttribute('data-metamate-gate',prefix);
   return {gateId:prefix,prompt:text.slice(0,1800),kind:/legal.*age|drinking age|over (18|21)|years old|age verification/i.test(text)?'age_confirmation':'website_choice',options,fields:fields.slice(0,8),pageUrl:location.href};
 }
 return null;
}"""


async def handle_browser_questions(page,send,ask,stop,observe,allowed_url,checkpoint=None):
    for _ in range(6):
        if stop.is_set():raise asyncio.CancelledError()
        detected=await page.evaluate(DETECT,uuid.uuid4().hex)
        if not detected:return
        # Locators and target URLs stay in Python; API answers contain only option IDs.
        question={key:value for key,value in detected.items() if key!='gateId'}
        question['options']=[{'id':item['id'],'label':item['label']} for item in detected['options']]
        question['id']=str(uuid.uuid4())
        question['expiresAt']=(datetime.now(timezone.utc)+timedelta(minutes=5)).isoformat()
        before,image=await observe()
        await send({'type':'input_requested','question':question,'screenshot':image,'message':'The website needs your answer. The browser will stay open while you respond.'})
        if not ask:raise DiscoveryError('This website requires an answer. Use the frontend browser session to respond and let the agent continue.')
        answer=await ask(question)
        if checkpoint:await checkpoint()
        selected=next((item for item in detected['options'] if item['id']==answer.get('optionId')),None)
        if not selected:raise DiscoveryError('The selected website option is invalid.')
        if selected.get('href') and not allowed_url(selected['href']):
            raise DiscoveryError('The selected control leads outside the permitted product website.')
        gate=page.locator(f'[data-metamate-gate="{detected["gateId"]}"]')
        button=page.locator(f'[data-metamate-choice="{selected["id"]}"]')
        verified=False
        result_sent=False
        try:
            if not await gate.is_visible() or not await button.is_visible():
                raise DiscoveryError('The website question changed before your answer was applied. Please start a new run.')
            current_label=await button.evaluate("e => (e.innerText || e.getAttribute('aria-label') || e.value || '').trim().slice(0,180)")
            if current_label!=selected['label']:raise DiscoveryError('The website control changed while waiting. The agent did not click a different choice.')
            if selected.get('href'):
                current_href=await button.evaluate('e => e.href')
                if current_href!=selected['href'] or not allowed_url(current_href):raise DiscoveryError('The website link changed while waiting. The agent did not follow it.')
            fields=answer.get('fields',{})
            for field in detected['fields']:
                checked=fields.get(field['id'],False)
                if not isinstance(checked,bool) or (field['required'] and not checked):raise DiscoveryError('A required website checkbox was not confirmed.')
                control=page.locator(f'[data-metamate-choice="{field["id"]}"]')
                await control.set_checked(checked,timeout=8000)
                if await control.is_checked()!=checked:raise DiscoveryError('The website checkbox did not match your preference.')
            await button.click(timeout=10000)
            # Cookie/session state changes and same-URL modal dismissal are valid gate outcomes.
            for _ in range(30):
                if stop.is_set():raise asyncio.CancelledError()
                still_visible=await gate.is_visible()
                prompt_changed=still_visible and (await gate.inner_text()).strip()[:1800]!=detected['prompt']
                after,image=await observe()
                text_changed=before['text']!=after['text']
                if not still_visible or prompt_changed or text_changed:
                    verified=True;break
                await page.wait_for_timeout(200)
            result={'questionId':question['id'],'optionId':selected['id'],'label':selected['label'],'verified':verified,'before':{key:value for key,value in before.items() if key!='links'},'after':{key:value for key,value in after.items() if key!='links'},'checks':{'questionChangedOrDismissed':verified},'screenshot':image}
            await send({'type':'input_result',**result})
            result_sent=True
            if not verified:raise DiscoveryError('The agent clicked your selected option, but the website gate did not clear or change. No success was assumed.')
            declined=question['kind']=='age_confirmation' and (selected['label'].strip().lower() in ('no','nope') or 'under' in selected['label'].lower() or 'not of' in selected['label'].lower())
            if declined:
                await send({'type':'stopped','message':'You declined the age confirmation. The agent stopped at your choice.'})
                await send({'type':'finished','message':'Browser stopped by your answer.'})
                raise asyncio.CancelledError()
            await page.wait_for_timeout(500)
        except (DiscoveryError,PlaywrightError) as error:
            if not result_sent:
                await send({'type':'input_result','questionId':question['id'],'optionId':selected['id'],'label':selected['label'],'verified':False,'message':str(error) if isinstance(error,DiscoveryError) else 'The selected website control could not be activated.'})
            raise DiscoveryError(str(error) if isinstance(error,DiscoveryError) else 'The website control could not be activated. Review the saved question and start a new run.') from None
    raise DiscoveryError('The website keeps presenting blocking questions. Start a new run after reviewing the last response.')
