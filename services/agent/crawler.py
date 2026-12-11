import asyncio
import re
import time
from urllib.parse import urlsplit, urljoin
from urllib.robotparser import RobotFileParser

from playwright.async_api import async_playwright, Error as PlaywrightError

from discovery_errors import DiscoveryError
from safe_proxy import validate_url, resolve_public, public_proxy

USER_AGENT = "MetaMateDiscovery/1.0 (public product discovery)"
MAX_PAGES = 6
TEXT_LIMIT = 10000
SKIP = re.compile(r"(?:logout|signout|delete|remove|checkout|cart|unsubscribe|\.pdf$|\.zip$|\.png$|\.jpg$)", re.I)
PRIORITY = re.compile(r"features?|product|platform|solutions?|how-it-works|getting-started|quickstart|pricing|about|categor|deals|bestsellers|mobiles|electronics|shop|store|search|account|orders|help|customer.?service", re.I)

EXTRACT = """() => {
  const visible = element => !!(element.getClientRects().length) && getComputedStyle(element).visibility !== 'hidden';
  const root = document.querySelector('main') || document.body;
  const loginEl = [...document.querySelectorAll('a[href], button')].find(el => visible(el) && /^(?:log\\s*in|sign\\s*in|member\\s*login|account\\s*login|portal\\s*login)$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
  const interactions = {
    hasSearch: !!document.querySelector('input[type="search"], input[name*="search" i], input[placeholder*="search" i], input[aria-label*="search" i]'),
    hasFilters: !!document.querySelector('aside input[type="checkbox"], [id*="filter" i], [id*="refinement" i], [class*="filter" i], select'),
    hasCart: !!document.querySelector('a[href*="cart" i], a[aria-label*="cart" i], [id*="cart" i]'),
    hasAccountOrOrders: !!document.querySelector('a[href*="account" i], a[href*="orders" i], a[href*="help" i]'),
    loginCandidate: loginEl ? { label: (loginEl.innerText || loginEl.getAttribute('aria-label') || '').trim().slice(0, 80), url: loginEl.href || '' } : null,
  };
  const clone = root.cloneNode(true);
  clone.querySelectorAll('script,style,noscript,svg,iframe,input,textarea,select').forEach(el => el.remove());
  return {
    title: document.title.slice(0, 300),
    description: (document.querySelector('meta[name="description"]')?.content || '').slice(0, 1000),
    headings: [...document.querySelectorAll('h1,h2,h3')].filter(visible).slice(0, 30).map(el => el.innerText.trim().slice(0, 200)),
    interactions,
    textExcerpt: clone.innerText?.slice(0, 10000) || clone.textContent.trim().slice(0, 10000),
    links: [...document.querySelectorAll('a[href]')].filter(visible).slice(0, 200).map(el => ({label: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 120), url: el.href, navigation: !!el.closest('nav,header,[role="navigation"]')}))
  };
}"""


async def crawl_website(url, *, resolver=resolve_public):
    url = validate_url(url)
    await resolver(urlsplit(url).hostname, 443 if urlsplit(url).scheme == "https" else 80)
    pages, navigation, warnings = [], [], []
    started = time.monotonic()
    async with public_proxy(resolver) as proxy_url, async_playwright() as playwright:
        try:
            browser = await playwright.chromium.launch(
                proxy={"server": proxy_url},
                args=["--proxy-bypass-list=<-loopback>", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
            )
        except PlaywrightError:
            raise DiscoveryError("Chromium could not start. Install it with: python -m playwright install chromium", 503) from None
        try:
            context = await browser.new_context(user_agent=USER_AGENT, service_workers="block", accept_downloads=False)
            async def restrict(route):
                request = route.request
                try:
                    validate_url(request.url)
                    if request.method not in ("GET", "HEAD") or request.resource_type in ("image", "media", "font", "websocket"):
                        return await route.abort()
                    await route.continue_()
                except (DiscoveryError, PlaywrightError):
                    await route.abort()
            await context.route("**/*", restrict)
            await context.route_web_socket("**/*", lambda route: route.close())
            page = await context.new_page()
            page.set_default_timeout(12000)
            # Respect published crawl exclusions; every request uses the guarded proxy.
            robots = RobotFileParser()
            robots.set_url(urljoin(url, "/robots.txt"))
            try:
                response = await context.request.get(robots.url, timeout=8000, max_redirects=0)
                if response.status == 200:
                    robots.parse((await response.text())[:100000].splitlines())
                elif response.status in (401, 403):
                    raise DiscoveryError("This website disallows automated discovery.")
                else:
                    robots.allow_all = True
            except PlaywrightError:
                raise DiscoveryError("Could not check the website crawl rules. Please retry.") from None
            if not robots.can_fetch(USER_AGENT, url):
                raise DiscoveryError("This website disallows automated discovery for the requested page.")
            queue, seen = [url], set()
            origin = None
            while queue and len(pages) < MAX_PAGES and len(seen) < 14 and time.monotonic() - started < 70:
                target = queue.pop(0)
                if target in seen or not robots.can_fetch(USER_AGENT, target):
                    continue
                seen.add(target)
                try:
                    response = await page.goto(target, wait_until="domcontentloaded", timeout=15000)
                    if not response or response.status >= 400:
                        warnings.append("A public page could not be read.")
                        continue
                    content_type = response.headers.get("content-type", "")
                    if "html" not in content_type:
                        continue
                    final_url = validate_url(page.url)
                    final_origin = urlsplit(final_url).netloc
                    if origin is None:
                        original_host = urlsplit(url).hostname.removeprefix("www.")
                        if urlsplit(final_url).hostname.removeprefix("www.") != original_host:
                            raise DiscoveryError("The URL redirected to another website. Submit the final public product URL instead.")
                        origin = final_origin
                    if final_origin != origin or any(item["url"] == final_url for item in pages):
                        continue
                    await page.wait_for_timeout(700)
                    data = await page.evaluate(EXTRACT)
                    if len(data["textExcerpt"].strip()) < 40:
                        warnings.append("A page had too little readable content.")
                        continue
                    links = data.pop("links")
                    pages.append({"url": final_url, **data})
                    candidates = []
                    for link in links:
                        try:
                            destination = validate_url(link["url"])
                        except DiscoveryError:
                            continue
                        parsed = urlsplit(destination)
                        if parsed.netloc != origin or SKIP.search(parsed.path):
                            continue
                        # Skip query variants, fragments and pagination explosions.
                        destination = parsed._replace(query="", fragment="").geturl()
                        if link["navigation"] and link["label"] and not any(item["url"] == destination for item in navigation):
                            navigation.append({"label": link["label"], "url": destination})
                        if destination not in seen and destination not in queue:
                            candidates.append(destination)
                    queue.extend(sorted(set(candidates), key=lambda item: (not bool(PRIORITY.search(item)), len(item)))[:20])
                except PlaywrightError:
                    warnings.append("A page timed out or blocked browser access.")
            if not pages:
                raise DiscoveryError("No readable public pages were found. The website may require login or block automated access.")
            return {"pages": pages, "navigation": navigation[:40], "warnings": list(dict.fromkeys(warnings))}
        finally:
            await browser.close()
