"""Execute three public browsing workflows selected from live DOM controls.

No generated selectors, fake observations, login state, or state-changing requests.
An absent control or a failed postcondition never counts as success.
"""
import asyncio
import base64
import re
import threading
from datetime import datetime, timezone
from urllib.parse import urlsplit, urljoin, urldefrag
from urllib.robotparser import RobotFileParser

from playwright.async_api import async_playwright, expect, Error as PlaywrightError

from discovery_errors import DiscoveryError
from safe_proxy import public_proxy, resolve_public, validate_url
from browser_questions import handle_browser_questions

USER_AGENT = 'MetaMateBrowserDemo/1.0 (verified public product demonstration)'
UNSAFE = re.compile(r'logout|signout|sign.?in|log.?in|sign.?up|register|delete|remove|checkout|cart|purchase|buy\b|unsubscribe|download|\.pdf(?:$|\?)|\.zip(?:$|\?)', re.I)
CATEGORY = re.compile(r'categor|collection|features?|solutions?|/topics?/', re.I)
PAGER = re.compile(r'^(next(?:\s+page)?|older|more results|load more|›|»|→)$', re.I)
EXPLORE = re.compile(r'^(explore|browse|discover|view)\s+',re.I)

DOM = """() => {
 const visible = e => !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
 const root = document.querySelector('main') || document.body;
 const anchors=[...document.querySelectorAll('a[href]')].filter(visible);
 window.__metamateLinkCounter=window.__metamateLinkCounter||0;
 for(const element of anchors){if(!element.hasAttribute('data-metamate-link'))element.setAttribute('data-metamate-link','link-'+(++window.__metamateLinkCounter));}
 return {
   url: location.href,
   title: document.title.slice(0,250),
   headings: [...document.querySelectorAll('h1,h2,h3')].filter(visible).slice(0,12).map(e=>e.innerText.trim().slice(0,180)),
   text: root.innerText.trim().slice(0,3000),
   links: anchors.map(e=>({
     controlId:e.getAttribute('data-metamate-link'),
     label:(e.innerText || e.getAttribute('aria-label') || e.getAttribute('title') || '').trim().slice(0,140),
     url:e.href,
     navigation:!!e.closest('nav,header,aside,[role="navigation"]'),
     item:!!e.closest('article,[itemtype*="Product"],[class*="product"],[class*="card"]'),
     next:e.rel==='next'
   })).filter(e=>e.label).slice(0,180)
 };
}"""


def now():
    return datetime.now(timezone.utc).isoformat()


def canonical(url):
    return urldefrag(url)[0].rstrip('/')


def available_links(snapshot, origin, robots):
    links, seen = [], set()
    for item in snapshot['links']:
        try:
            url = validate_url(item['url'])
        except DiscoveryError:
            continue
        if urlsplit(url).netloc != origin or canonical(url) == canonical(snapshot['url']) or UNSAFE.search(url + ' ' + item['label']) or not robots.can_fetch(USER_AGENT, url) or url in seen:
            continue
        seen.add(url)
        links.append({**item, 'url': url})
    return links


def choose_workflows(snapshot, origin, robots):
    links = available_links(snapshot, origin, robots)
    selected = []
    categories = [item for item in links if CATEGORY.search(item['url']) or EXPLORE.match(item['label'])]
    category = next((item for item in categories if item['label'].lower() not in ('books', 'products', 'all products', 'home', 'all')), categories[0] if categories else None)
    item = next((item for item in links if item['item'] and not CATEGORY.search(item['url']) and not PAGER.match(item['label'])), None)
    pager = next((item for item in links if item['next'] or PAGER.match(item['label'])), None)
    for kind, link in [('browse', category), ('inspect', item), ('paginate', pager)]:
        if link and not any(workflow['target']['url'] == link['url'] for workflow in selected):
            name = {'browse': f"Browse {EXPLORE.sub('',link['label'])}", 'inspect': f"Inspect {link['label']}", 'paginate': 'Browse the next results page'}[kind]
            selected.append({'id': f'workflow-{len(selected)+1}', 'name': name[:180], 'kind': kind, 'status': 'pending', 'target': link})
    # General product sites can demonstrate public feature/docs/pricing navigation.
    for link in sorted(links, key=lambda item: (not bool(EXPLORE.match(item['label'])),urlsplit(item['url']).path in ('','/'),not item['navigation'],len(item['url']))):
        if len(selected) >= 3:
            break
        if not any(workflow['target']['url'] == link['url'] for workflow in selected):
            selected.append({'id': f'workflow-{len(selected)+1}', 'name': (f"Browse {EXPLORE.sub('',link['label'])}" if EXPLORE.match(link['label']) else f"Explore {link['label']}")[:180], 'kind': 'navigate', 'status': 'pending', 'target': link})
    while len(selected) < 3:
        selected.append({'id': f'workflow-{len(selected)+1}', 'name': 'Additional public workflow', 'kind': 'unavailable', 'status': 'blocked', 'target': None, 'reason': 'No additional distinct, safe public control was found. Login or a product-specific workflow may be required.'})
    return selected


async def run_browser_demo(url, emit, stop=None, *, resolver=resolve_public, ask=None, checkpoint=None, after_verified=None):
    stop = stop or threading.Event()
    sequence = 0
    async def check():
        if checkpoint:await checkpoint()
    async def send(event):
        nonlocal sequence
        if stop.is_set():
            raise asyncio.CancelledError()
        sequence += 1
        await emit({**event, 'sequence': sequence, 'at': now()})

    def cancelled():
        if stop.is_set():
            raise asyncio.CancelledError()

    url = validate_url(url)
    await resolver(urlsplit(url).hostname, 443 if urlsplit(url).scheme == 'https' else 80)
    proxy_stats={}
    async with public_proxy(resolver,max_bytes=160*1024*1024,stats=proxy_stats) as proxy_url, async_playwright() as playwright:
        try:
            browser = await playwright.chromium.launch(proxy={'server': proxy_url}, args=['--proxy-bypass-list=<-loopback>', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'])
        except PlaywrightError:
            raise DiscoveryError('Chromium could not start. Install it with: python -m playwright install chromium', 503) from None
        try:
            # A new context for every run: cookies, storage and permissions are isolated.
            context = await browser.new_context(viewport={'width': 1120, 'height': 720}, user_agent=USER_AGENT, service_workers='block', accept_downloads=False)
            origin = urlsplit(url).netloc
            allowed_hosts = {urlsplit(url).hostname, 'www.' + urlsplit(url).hostname.removeprefix('www.'), urlsplit(url).hostname.removeprefix('www.')}
            asset_cache={}
            asset_bytes=0
            async def restrict(route):
                nonlocal asset_bytes
                request = route.request
                try:
                    cancelled()
                    validate_url(request.url)
                    if request.method not in ('GET', 'HEAD') or request.resource_type in ('media', 'websocket'):
                        return await route.abort()
                    if request.is_navigation_request() and urlsplit(request.url).hostname not in allowed_hosts:
                        return await route.abort()
                    # Routing disables Chromium's normal HTTP cache. Reuse bounded,
                    # cacheable static assets within this one isolated demo only.
                    if request.resource_type in ('image','font','stylesheet','script'):
                        headers=await request.all_headers()
                        cache_key=(request.url,headers.get('cookie',''),headers.get('authorization',''),headers.get('accept',''))
                        if cache_key in asset_cache:
                            cached=asset_cache[cache_key]
                            return await route.fulfill(status=cached['status'],headers=cached['headers'],body=cached['body'])
                        response=await route.fetch(timeout=15000,max_redirects=0)
                        body=await response.body()
                        response_headers={key:value for key,value in response.headers.items() if key.lower() not in ('content-encoding','content-length','transfer-encoding')}
                        if response.status==200 and 'no-store' not in response.headers.get('cache-control','').lower() and 'set-cookie' not in response.headers and len(body)<=16*1024*1024 and asset_bytes+len(body)<=64*1024*1024:
                            asset_cache[cache_key]={'status':response.status,'headers':response_headers,'body':body}
                            asset_bytes+=len(body)
                        await route.fulfill(status=response.status,headers=response_headers,body=body)
                        await response.dispose()
                        return
                    await route.continue_()
                except (DiscoveryError, PlaywrightError, asyncio.CancelledError):
                    await route.abort()
            await context.route('**/*', restrict)
            await context.route_web_socket('**/*', lambda route: route.close())
            page = await context.new_page()
            page.set_default_timeout(10000)
            page.on('dialog', lambda dialog: dialog.dismiss())
            async def close_popup(popup):
                await popup.close()
            context.on('page', close_popup)
            robots = RobotFileParser(urljoin(url, '/robots.txt'))
            try:
                response = await context.request.get(robots.url, timeout=8000, max_redirects=0)
                if response.status == 200:
                    robots.parse((await response.text())[:100000].splitlines())
                elif response.status in (401, 403):
                    raise DiscoveryError('This website disallows automated browser demonstrations.')
                else:
                    robots.allow_all = True
            except PlaywrightError:
                raise DiscoveryError('Could not check the website crawl rules. Please retry.') from None
            if not robots.can_fetch(USER_AGENT, url):
                raise DiscoveryError('This website disallows automated access to the requested page.')

            last_status = None
            last_failure = None
            def record_response(response):
                nonlocal last_status
                if response.request.is_navigation_request() and response.frame == page.main_frame:
                    last_status = response.status
            page.on('response', record_response)
            def record_failure(request):
                nonlocal last_failure
                if request.is_navigation_request() and request.frame==page.main_frame:
                    last_failure=(request.failure or 'The destination could not be loaded.')[:200]
            page.on('requestfailed',record_failure)

            async def observe():
                snapshot = await page.evaluate(DOM)
                image = await page.screenshot(type='jpeg', quality=50, animations='disabled', timeout=8000)
                return snapshot, 'data:image/jpeg;base64,' + base64.b64encode(image).decode()

            def allowed_url(target):
                try:
                    validate_url(target)
                    return urlsplit(target).hostname in allowed_hosts and robots.can_fetch(USER_AGENT,target)
                except DiscoveryError:return False

            async def questions():
                await page.wait_for_function("document.body && document.body.innerText.trim().length >= 30",timeout=12000)
                await page.wait_for_timeout(350)
                await handle_browser_questions(page,send,ask,stop,observe,allowed_url,checkpoint=check)

            async def wait_content():
                # SPA routes can commit their URL and title before collection data
                # arrives. A loading shell is not evidence of a working workflow.
                await page.wait_for_function("""() => {
                  const root=document.querySelector('main')||document.body;
                  const text=(root?.innerText||'').trim();
                  return !!document.title && text.length>=40 &&
                    !/^(?:back\\s*)?(?:loading|please wait|fetching)(?:[\\s\\S]{0,80})$/i.test(text) &&
                    !root?.matches('[aria-busy="true"]');
                }""",timeout=20000)

            await send({'type': 'starting', 'message': 'Launching an isolated browser and checking the actual product page.'})
            await check()
            response = await page.goto(url, wait_until='domcontentloaded', timeout=18000)
            await page.wait_for_timeout(800)
            await questions()
            initial, image = await observe()
            origin = urlsplit(initial['url']).netloc
            if not response or response.status >= 400 or not initial['title'] or len(initial['text']) < 40:
                raise DiscoveryError('The product page is unreadable, blocked, or requires login. No workflow was reported as successful.')
            workflows = choose_workflows(initial, origin, robots)
            await send({'type': 'started', 'workflows': [{key: value for key, value in item.items() if key != 'target'} for item in workflows], 'initial': {key: value for key, value in initial.items() if key != 'links'}, 'screenshot': image, 'message': 'Product page loaded and observed. Three workflow slots have been prepared from visible links.'})
            start_url = initial['url']
            for workflow in workflows:
                await check()
                cancelled()
                if workflow['status'] == 'blocked':
                    await send({'type': 'workflow_finished', 'workflowId': workflow['id'], 'status': 'blocked', 'reason': workflow['reason']})
                    continue
                await send({'type': 'workflow_started', 'workflowId': workflow['id']})
                stage='resetting the starting page'
                try:
                    # Every workflow begins from a verified reset, in the same isolated context.
                    before = await page.evaluate(DOM)
                    await check()
                    response = await page.goto(start_url, wait_until='domcontentloaded', timeout=15000)
                    await page.wait_for_timeout(600)
                    await questions()
                    after, image = await observe()
                    checks = {'expectedUrl': canonical(after['url']) == canonical(start_url), 'pageReadable': bool(after['title']) and len(after['text']) >= 40, 'httpOk': bool(response) and response.status < 400, 'sameOrigin': urlsplit(after['url']).netloc == origin}
                    verified = all(checks.values())
                    await send({'type': 'observation', 'workflowId': workflow['id'], 'action': 'navigate', 'label': 'Return to the product starting page', 'targetUrl': start_url, 'before': {key: value for key, value in before.items() if key != 'links'}, 'after': {key: value for key, value in after.items() if key != 'links'}, 'checks': checks, 'verified': verified, 'screenshot': image})
                    if not verified:
                        raise DiscoveryError('Could not verify the workflow starting page.')
                    cancelled()
                    target = workflow['target']
                    stage='resolving the visible product control'
                    # Resolve the control again from the live DOM; never click a stale selector.
                    current = await page.evaluate(DOM)
                    matching = [item for item in available_links(current, origin, robots) if canonical(item['url']) == canonical(target['url']) and item['label'] == target['label']]
                    if not matching:
                        raise DiscoveryError('The planned control is no longer visible. No action was guessed.')
                    control = page.locator(f'a[data-metamate-link="{matching[0]["controlId"]}"]')
                    await expect(control).to_be_visible()
                    actual_target = await control.evaluate('(el) => el.href')
                    if canonical(actual_target) != canonical(target['url']):
                        raise DiscoveryError('The visible control no longer points to the expected page.')
                    if await control.get_attribute('target') == '_blank':
                        raise DiscoveryError('This control opens a separate browser window and needs a product-specific workflow.')
                    await control.scroll_into_view_if_needed()
                    stage='clicking the product control and verifying the destination'
                    before = await page.evaluate(DOM)
                    last_status = None
                    last_failure = None
                    try:
                        await check()
                        await control.click(timeout=10000)
                        await expect(page).to_have_url(target['url'], timeout=10000)
                        await page.wait_for_timeout(800)
                        await questions()
                        await wait_content()
                        after, image = await observe()
                    except (PlaywrightError,AssertionError):
                        after, image = await observe()
                    browser_error=after['url'].startswith(('chrome-error:','about:'))
                    checks = {'expectedUrl': canonical(after['url']) == canonical(target['url']), 'contentChanged': before['text'] != after['text'] and canonical(before['url']) != canonical(after['url']), 'pageReadable': not browser_error and bool(after['title']) and len(after['text']) >= 40, 'httpOk': not browser_error and last_failure is None and (last_status is None or last_status < 400), 'sameOrigin': urlsplit(after['url']).netloc == origin}
                    verified = all(checks.values())
                    action_error=last_failure or ('The destination is still showing a loading screen or unreadable content.' if not checks['pageReadable'] else None)
                    await send({'type': 'observation', 'workflowId': workflow['id'], 'action': 'click', 'label': target['label'], 'targetUrl': target['url'], 'before': {key: value for key, value in before.items() if key != 'links'}, 'after': {key: value for key, value in after.items() if key != 'links'}, 'checks': checks, 'verified': verified, 'screenshot': image,'error':action_error})
                    if verified and after_verified:await after_verified()
                    if not verified:
                        if proxy_stats['proxy'].limit_reached:raise DiscoveryError('This website exceeded the browser demo download limit. No failed page was counted as successful.')
                        raise DiscoveryError(f'The destination could not be loaded ({last_failure}).' if last_failure else action_error or 'The click did not meet all verification checks. Review the before and after observations.')
                    await send({'type': 'workflow_finished', 'workflowId': workflow['id'], 'status': 'succeeded', 'reason': f"Clicked {target['label']}, reached the expected page, and observed changed readable content."})
                    await page.wait_for_timeout(900)
                except (DiscoveryError, PlaywrightError,AssertionError) as error:
                    reason = str(error) if isinstance(error, DiscoveryError) else f"Browser failed while {stage}: {str(error).splitlines()[0][:220]}"
                    await send({'type': 'workflow_finished', 'workflowId': workflow['id'], 'status': 'failed', 'reason': reason})
            await send({'type': 'finished', 'message': 'Browser execution ended. Success is determined from the verified action observations.'})
        finally:
            await browser.close()


_EXPLORE_STOPWORDS = {
    'please', 'walk', 'through', 'explore', 'pages', 'page', 'show', 'open',
    'visit', 'check', 'about', 'what', 'this', 'that', 'with', 'from', 'your',
    'have', 'could', 'would', 'project', 'number', 'live', 'site', 'website',
    'url', 'into', 'tell', 'explain', 'more', 'there', 'here', 'the', 'and', 'for',
    'mean', 'means', 'switch', 'back', 'then'
}


def _pick_explore_target(query: str, links: list[dict], navigation: list[dict], origin: str) -> str | None:
    words = [w for w in re.findall(r'[a-z0-9]{3,}', query.lower()) if w not in _EXPLORE_STOPWORDS]
    if not words:
        return None
    candidates = []
    for item in (links or []):
        url = item.get('url', '')
        label = item.get('label', '')
        if url and urlsplit(url).netloc == origin and not UNSAFE.search(url + ' ' + label):
            candidates.append((url, label))
    for item in (navigation or []):
        url = item.get('url', '')
        label = item.get('label', '')
        if url and urlsplit(url).netloc == origin and not UNSAFE.search(url + ' ' + label):
            candidates.append((url, label))
    best_url, best_score = None, 0
    for url, label in candidates:
        haystack = f"{label} {urlsplit(url).path}".lower()
        score = sum(2 if w in label.lower() else 1 for w in words if w in haystack)
        if score > best_score:
            best_score = score
            best_url = url
    return best_url


async def _dismiss_gate_if_needed(page):
    try:
        text = await page.evaluate("() => (document.body?.innerText || '').trim()")
        if len(text) < 500 or re.search(r'legal\s+drinking\s+age|are\s+you\s+(?:18|21|of\s+legal)|confirm\s+your\s+age', text, re.I):
            btn = page.locator('button, a[role="button"]').filter(has_text=re.compile(r'^(yes|enter|i am (?:18|21)\+?|confirm|accept|agree|continue)$', re.I)).first
            if await btn.count() > 0 and await btn.is_visible():
                await btn.click(timeout=4000)
                await page.wait_for_timeout(1200)
    except PlaywrightError:
        pass


async def explore_live_page(base_url: str, query: str, navigation: list[dict] | None = None, current_url: str | None = None):
    url = validate_url(current_url or base_url)
    origin = urlsplit(validate_url(base_url)).netloc
    async with public_proxy() as proxy_url, async_playwright() as p:
        browser = await p.chromium.launch(headless=True, proxy={'server': proxy_url})
        try:
            context = await browser.new_context(
                user_agent=USER_AGENT,
                viewport={'width': 1280, 'height': 760},
                ignore_https_errors=False,
                service_workers='block',
            )
            page = await context.new_page()
            await page.route('**/*', lambda route: route.abort() if route.request.url.startswith(('file:', 'ftp:', 'ws:', 'wss:')) else route.continue_())
            await page.goto(url, wait_until='domcontentloaded', timeout=15000)
            try:
                await page.wait_for_function(
                    "document.body && document.body.innerText.trim().length >= 30 && document.querySelectorAll('a[href]').length > 0",
                    timeout=8000,
                )
            except PlaywrightError:
                pass
            await page.wait_for_timeout(800)
            await _dismiss_gate_if_needed(page)
            snapshot = await page.evaluate(DOM)
            target = _pick_explore_target(query, snapshot.get('links', []), navigation or [], origin)
            if not target:
                words = [w for w in re.findall(r'[a-z0-9]{3,}', query.lower()) if w not in _EXPLORE_STOPWORDS]
                for w in words[:3]:
                    candidate_url = urljoin(validate_url(base_url), f'/{w}')
                    if not UNSAFE.search(candidate_url):
                        try:
                            resp = await page.goto(validate_url(candidate_url), wait_until='domcontentloaded', timeout=10000)
                            if resp and resp.status < 400:
                                await page.wait_for_timeout(800)
                                await _dismiss_gate_if_needed(page)
                                cand_snap = await page.evaluate(DOM)
                                if len(cand_snap.get('text', '')) >= 40:
                                    snapshot = cand_snap
                                    target = None
                                    break
                        except (DiscoveryError, PlaywrightError):
                            pass
            if target and canonical(target) != canonical(snapshot['url']):
                try:
                    target_valid = validate_url(target)
                    await page.goto(target_valid, wait_until='domcontentloaded', timeout=15000)
                    try:
                        await page.wait_for_function(
                            "document.body && document.body.innerText.trim().length >= 30",
                            timeout=8000,
                        )
                    except PlaywrightError:
                        pass
                    await page.wait_for_timeout(1000)
                    await _dismiss_gate_if_needed(page)
                    snapshot = await page.evaluate(DOM)
                except (DiscoveryError, PlaywrightError):
                    pass
            image = await page.screenshot(type='jpeg', quality=45, animations='disabled', timeout=8000)
            return {
                'url': snapshot['url'],
                'title': snapshot['title'],
                'headings': snapshot['headings'],
                'text': snapshot['text'],
                'label': snapshot['title'] or snapshot['url'],
                'screenshot': 'data:image/jpeg;base64,' + base64.b64encode(image).decode(),
            }
        finally:
            await browser.close()
