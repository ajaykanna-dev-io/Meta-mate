"""Persistent per-session Playwright browser executor with verification contract."""
import asyncio
import base64
import re
import threading
import time
from urllib.parse import urljoin, urlsplit

from playwright.async_api import async_playwright, Error as PlaywrightError

from browser_demo import DOM, UNSAFE, USER_AGENT, _dismiss_gate_if_needed, _pick_explore_target, canonical
from content_understanding import clean_website_text, format_understood_offers, understand_website_content
from discovery_errors import DiscoveryError
from product_scraper import scrape_products_on_page, format_products_for_context
from safe_proxy import public_proxy, validate_url

INTENT_SYNONYMS: dict[str, list[str]] = {
    "PRODUCT_OVERVIEW": ["overview", "features", "about", "highlights", "summary"],
    "SHOW_PRICING": ["pricing", "price", "plans", "cost", "billing", "subscription", "tier"],
    "SHOW_SPECIFICATIONS": ["specifications", "specs", "technical", "dimensions", "requirements", "details", "architecture"],
    "SHOW_REVIEWS": ["reviews", "ratings", "testimonials", "customer feedback", "feedback"],
    "SHOW_IMAGES": ["images", "gallery", "photos", "screenshots", "media", "pictures"],
    "PRODUCT_COMPARISON": ["compare", "comparison", "versus", "alternatives", "differences"],
    "PURCHASE_ACTION": ["buy", "purchase", "get started", "trial", "subscribe", "order"],
}

SESSION_TTL_SECONDS = 900


ALLOWED_ACTIONS = {
    "navigate",
    "click",
    "fill",
    "select",
    "scroll",
    "inspect_page",
    "extract_visible_content",
    "go_back",
    "go_forward",
}

SENSITIVE_ACTION_RE = re.compile(
    r"\b(checkout|place\s+order|pay\s+now|payment|credit\s+card|debit\s+card|delete\s+account|remove\s+account|purchase\s+now|buy\s+now)\b",
    re.I,
)


class _SessionEntry:
    def __init__(self, context, page, base_origin: str):
        self.context = context
        self.page = page
        self.base_origin = base_origin
        self.lock = asyncio.Lock()
        self.last_used = time.monotonic()
        self.active_action_id: str | None = None
        self.cancelled_actions: set[str] = set()


class BrowserSessionManager:
    """Manages isolated Playwright BrowserContexts on a dedicated asyncio loop thread."""

    def __init__(self):
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._ready = threading.Event()
        self._init_lock = threading.Lock()
        self._playwright = None
        self._browser = None
        self._proxy_cm = None
        self._sessions: dict[tuple[str, str], _SessionEntry] = {}

    def _ensure_loop(self):
        with self._init_lock:
            if self._loop and self._thread and self._thread.is_alive():
                return
            self._ready.clear()

            def runner():
                loop = asyncio.new_event_loop()
                asyncio.set_event_loop(loop)
                self._loop = loop
                self._ready.set()
                loop.run_forever()

            self._thread = threading.Thread(target=runner, daemon=True)
            self._thread.start()
        self._ready.wait(timeout=10)

    async def _ensure_browser(self):
        if self._browser and self._browser.is_connected():
            return self._browser
        self._proxy_cm = public_proxy()
        proxy_url = await self._proxy_cm.__aenter__()
        self._playwright = await async_playwright().start()
        self._browser = await self._playwright.chromium.launch(
            headless=True,
            proxy={"server": proxy_url},
        )
        return self._browser

    async def _cleanup_expired(self):
        now = time.monotonic()
        expired = [k for k, v in self._sessions.items() if now - v.last_used > SESSION_TTL_SECONDS]
        for key in expired:
            entry = self._sessions.pop(key, None)
            if entry:
                try:
                    await entry.context.close()
                except Exception:
                    pass

    async def _get_or_create_session(self, conversation_id: str, browser_session_id: str, base_url: str) -> _SessionEntry:
        await self._cleanup_expired()
        key = (conversation_id, browser_session_id)
        entry = self._sessions.get(key)
        if entry:
            try:
                if not entry.page.is_closed():
                    entry.last_used = time.monotonic()
                    return entry
            except Exception:
                pass
            self._sessions.pop(key, None)

        browser = await self._ensure_browser()
        base_origin = urlsplit(validate_url(base_url)).netloc
        context = await browser.new_context(
            user_agent=USER_AGENT,
            viewport={"width": 1440, "height": 680},
            ignore_https_errors=False,
            service_workers="block",
        )
        page = await context.new_page()
        page.set_default_timeout(10000)
        page.on("dialog", lambda dialog: asyncio.create_task(dialog.dismiss()))

        async def route_guard(route):
            req_url = route.request.url
            if req_url.startswith(("file:", "ftp:", "ws:", "wss:", "data:")):
                if req_url.startswith("data:"):
                    await route.continue_()
                else:
                    await route.abort()
                return
            if route.request.resource_type in ("media", "websocket", "eventsource"):
                await route.abort()
                return
            if re.search(r"(?:doubleclick\.net|googlesyndication\.com|google-analytics\.com|googletagmanager\.com|connect\.facebook\.net|hotjar\.com|clarity\.ms)", req_url, re.I):
                await route.abort()
                return
            try:
                validate_url(req_url)
                await route.continue_()
            except DiscoveryError:
                await route.abort()

        await context.route("**/*", route_guard)
        entry = _SessionEntry(context, page, base_origin)
        self._sessions[key] = entry
        return entry

    async def close_session(self, conversation_id: str, browser_session_id: str):
        key = (conversation_id, browser_session_id)
        entry = self._sessions.pop(key, None)
        if entry:
            try:
                await entry.context.close()
            except Exception:
                pass

    def cancel_action(self, conversation_id: str, browser_session_id: str, action_id: str) -> bool:
        entry = self._sessions.get((conversation_id, browser_session_id)) or next(
            (v for (cid, _), v in self._sessions.items() if cid == conversation_id),
            None,
        )
        if not entry or not action_id:
            return False
        entry.cancelled_actions.add(action_id)
        return True

    def run(self, coro, timeout: float = 35.0):
        self._ensure_loop()
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return future.result(timeout=timeout)


_manager = BrowserSessionManager()


def _same_host(a: str, b: str) -> bool:
    return re.sub(r"^www\.", "", (a or "").lower()) == re.sub(r"^www\.", "", (b or "").lower())


async def _pick_product_link_on_page(page, raw_query: str, base_host: str) -> str | None:
    """Scan all product-area anchors on the rendered page without header-link truncation."""
    terms = [w for w in re.findall(r"[a-z0-9]{2,}", raw_query.lower()) if w not in {"the", "and", "for", "with", "product", "item", "particular", "mobile", "screen"}]
    if not terms:
        return None
    try:
        anchors = await page.evaluate("""() => {
          const visible = e => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
          const nodes = document.querySelectorAll('main a[href], [data-asin] a[href], h2 a[href], [class*="product"] a[href], [class*="card"] a[href], a[href]');
          const out = [];
          const seen = new Set();
          for (const a of nodes) {
            if (!visible(a)) continue;
            const url = a.href || '';
            if (!url || seen.has(url)) continue;
            seen.add(url);
            const label = (a.innerText || a.getAttribute('aria-label') || a.querySelector('img')?.getAttribute('alt') || '').trim().slice(0, 220);
            if (!label) continue;
            out.push({ url, label, inMain: !!a.closest('main, [data-asin], [class*="product"], [class*="card"]') });
            if (out.length >= 450) break;
          }
          return out;
        }""")
    except PlaywrightError:
        return None

    best_url = None
    best_score = 0.0
    for item in anchors or []:
        u = item.get("url", "")
        lbl = (item.get("label") or "").lower()
        if not u or not _same_host(urlsplit(u).netloc, base_host) or UNSAFE.search(u + " " + lbl):
            continue
        hay = f"{lbl} {urlsplit(u).path.lower()}"
        score = 0.0
        for t in terms:
            if t in lbl:
                score += 2.0
            elif t in hay:
                score += 1.0
            elif len(t) >= 4 and t[:4] in hay:
                score += 0.8
        if item.get("inMain"):
            score += 0.5
        if score > best_score:
            best_score = score
            best_url = u
    return best_url if best_score >= 1.5 else None


async def _search_on_page(page, query: str, base_origin: str) -> bool:
    """Use the website's own search bar as a fallback when no direct link matched."""
    clean_q = re.sub(r"^(?:product:|scroll:)", "", query or "").replace("_", " ").strip()
    if len(clean_q) < 2:
        return False
    search_sel = 'input[type="search"], input[name="field-keywords"], input[name*="search" i], input[placeholder*="search" i], input[aria-label*="search" i]'
    try:
        box = page.locator(search_sel).first
        if await box.count() == 0 or not await box.is_visible():
            return False
        await box.fill(clean_q[:120])
        await box.press("Enter")
        await _wait_for_visual_ready(page)
        await _dismiss_gate_if_needed(page)
        if page.url and _same_host(urlsplit(page.url).netloc, base_origin):
            return True
    except PlaywrightError:
        pass
    return False


def _pick_navigation_url(target_section: str, customer_question: str, links: list[dict], navigation: list[dict], base_host: str) -> str | None:
    is_product_target = target_section.startswith("product:")
    raw_section = target_section[len("product:"):] if is_product_target else target_section
    clean_section = raw_section.replace("_", " ").strip()
    singular = clean_section.rstrip("s") if len(clean_section) > 3 else clean_section
    query = f"{clean_section} {singular} {customer_question}".strip()

    # For specific product targets, score all page links (product cards, headings, titles) by token overlap
    if is_product_target and clean_section:
        terms = [w for w in re.findall(r"[a-z0-9]{2,}", clean_section.lower()) if w not in {"the", "and", "for", "with", "product", "item"}]
        if terms:
            best_url = None
            best_score = 0
            for item in (links or []):
                u = item.get("url", "")
                lbl = (item.get("label") or "").lower()
                if not u or not _same_host(urlsplit(u).netloc, base_host):
                    continue
                if UNSAFE.search(u + " " + lbl):
                    continue
                hay = f"{lbl} {urlsplit(u).path.lower()}"
                score = sum(2 if t in lbl else 1 for t in terms if t in hay)
                if item.get("item"):
                    score += 0.5
                if score > best_score:
                    best_score = score
                    best_url = u
            if best_url and best_score >= 2:
                return best_url

    # Try exact/www-normalized host matching across both DOM links and discovered navigation
    for q in (clean_section, singular, query):
        if not q:
            continue
        for host_variant in (base_host, f"www.{re.sub(r'^www\.', '', base_host)}", re.sub(r"^www\.", "", base_host)):
            hit = _pick_explore_target(q, links, navigation, host_variant)
            if hit and _same_host(urlsplit(hit).netloc, base_host):
                return hit
    return None


def _keywords_for(intent: str, target_section: str, question: str) -> list[str]:
    terms: list[str] = []
    if target_section and target_section not in ("section", "overview"):
        terms.append(target_section.replace("_", " ").lower())
    terms.extend(INTENT_SYNONYMS.get(intent, []))
    for word in re.findall(r"[a-z0-9]{3,}", (question or "").lower()):
        if word not in terms and word not in {"what", "show", "tell", "about", "this", "that", "does", "have", "with", "from", "the", "are", "for", "can", "you"}:
            terms.append(word)
    return list(dict.fromkeys(terms))[:10]


async def _find_and_scroll_in_page(page, keywords: list[str]) -> dict | None:
    """Locate a visible section/heading/tab in the current DOM matching keywords and scroll to it."""
    if not keywords:
        return None
    script = """(keywords) => {
      const visible = e => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
      const selectors = ['section[id]', '[id]', 'h1,h2,h3,h4', '[role="tab"]', 'button', 'article'];
      let best = null;
      let bestScore = 0;
      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (!visible(el)) continue;
          const id = (el.id || '').toLowerCase();
          const aria = (el.getAttribute('aria-label') || '').toLowerCase();
          const text = (el.innerText || '').trim();
          if (!text || text.length < 2) continue;
          const headText = text.slice(0, 200).toLowerCase();
          let score = 0;
          for (let i = 0; i < keywords.length; i++) {
            const kw = keywords[i];
            const weight = i < 2 ? 3 : 1;
            if (id.includes(kw)) score += 4 * weight;
            if (aria.includes(kw)) score += 3 * weight;
            if (headText.includes(kw)) score += 2 * weight;
          }
          if (score > bestScore) {
            bestScore = score;
            best = el;
          }
        }
      }
      if (!best || bestScore < 2) return null;
      best.scrollIntoView({ behavior: 'instant', block: 'center' });
      const rect = best.getBoundingClientRect();
      const container = best.closest('section,article,main,div') || best;
      const extracted = (container.innerText || best.innerText || '').trim().slice(0, 3500);
      return {
        matched: true,
        score: bestScore,
        inViewport: rect.top < window.innerHeight && rect.bottom > 0 && rect.height > 0,
        extracted
      };
    }"""
    try:
        res = await page.evaluate(script, keywords)
        if res and res.get("matched") and res.get("inViewport"):
            await page.wait_for_timeout(350)
            return res
    except PlaywrightError:
        pass
    return None


async def _wait_for_visual_ready(page):
    try:
        await page.wait_for_load_state("networkidle", timeout=1500)
    except PlaywrightError:
        pass
    try:
        await page.wait_for_function(
            "document.body && document.body.innerText.trim().length >= 30",
            timeout=5000,
        )
    except PlaywrightError:
        pass
    try:
        await page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    except PlaywrightError:
        pass
    await page.wait_for_timeout(150)


async def _find_dynamic_login_fields(page) -> dict:
    """Dynamically inspect visible inputs/buttons on any website to locate login controls."""
    return await page.evaluate("""() => {
      const visible = e => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
      const inputs = [...document.querySelectorAll('input')].filter(e => visible(e) && !['hidden', 'submit', 'button', 'checkbox', 'radio', 'search'].includes((e.type || '').toLowerCase()));
      let userIdx = -1;
      let passIdx = -1;
      let bestUserScore = 0;
      inputs.forEach((el, i) => {
        el.setAttribute('data-metamate-login-input', String(i));
        const type = (el.type || 'text').toLowerCase();
        const meta = `${type} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('autocomplete') || ''}`.toLowerCase();
        if (type === 'password' && passIdx === -1) {
          passIdx = i;
          return;
        }
        let score = 0;
        if (type === 'email') score += 5;
        if (/email|e-mail|username|user_id|userid|login|account|mobile|phone/.test(meta)) score += 4;
        if (type === 'text' && score === 0 && !/search|query|keyword|zip|postal/.test(meta)) score += 1;
        if (score > bestUserScore) {
          bestUserScore = score;
          userIdx = i;
        }
      });
      const btns = [...document.querySelectorAll('button, input[type="submit"], a[role="button"]')].filter(visible);
      let submitIdx = -1;
      let bestBtnScore = 0;
      btns.forEach((b, i) => {
        b.setAttribute('data-metamate-login-btn', String(i));
        const t = `${b.type || ''} ${b.innerText || b.value || b.getAttribute('aria-label') || ''}`.toLowerCase();
        let score = 0;
        if (/sign\\s*in|log\\s*in|login|submit/.test(t)) score += 5;
        else if (/continue|next|proceed/.test(t)) score += 3;
        else if (b.type === 'submit') score += 2;
        if (score > bestBtnScore) {
          bestBtnScore = score;
          submitIdx = i;
        }
      });
      return { userIdx, passIdx, submitIdx };
    }""")


async def _perform_login_if_needed(page, creds: dict | None, base_origin: str) -> tuple[bool, str | None]:
    """Attempt dynamic email/username + password login on the current page. Stops if CAPTCHA/2FA blocks."""
    if not creds or not (creds.get("username") and creds.get("password")):
        return False, "No email and password were provided for login."

    body_text = await page.evaluate("() => (document.body?.innerText || '').trim()")
    if re.search(r"captcha|verify\s+you\s+are\s+human|two-?factor|one-?time\s+password|\botp\b|enter\s+verification\s+code", body_text, re.I):
        return False, "Login is protected by CAPTCHA or two-factor verification, which cannot be automated."

    try:
        fields = await _find_dynamic_login_fields(page)
        if fields.get("userIdx", -1) >= 0:
            user_el = page.locator(f'[data-metamate-login-input="{fields["userIdx"]}"]').first
            await user_el.fill(str(creds["username"]))

        if fields.get("passIdx", -1) < 0:
            # 2-step login flow (e.g. email -> Continue -> password)
            if fields.get("submitIdx", -1) >= 0:
                await page.locator(f'[data-metamate-login-btn="{fields["submitIdx"]}"]').first.click(timeout=5000)
                await _wait_for_visual_ready(page)
                body_after = await page.evaluate("() => (document.body?.innerText || '').trim()")
                if re.search(r"captcha|verify\s+you\s+are\s+human|two-?factor|one-?time\s+password|\botp\b", body_after, re.I):
                    return False, "Login requires CAPTCHA or OTP verification."
                fields = await _find_dynamic_login_fields(page)

        if fields.get("passIdx", -1) >= 0:
            pass_el = page.locator(f'[data-metamate-login-input="{fields["passIdx"]}"]').first
            await pass_el.fill(str(creds["password"]))
            if fields.get("submitIdx", -1) >= 0:
                await page.locator(f'[data-metamate-login-btn="{fields["submitIdx"]}"]').first.click(timeout=6000)
                await _wait_for_visual_ready(page)
            else:
                await pass_el.press("Enter")
                await _wait_for_visual_ready(page)
        else:
            return False, "Could not locate a visible password field on the login screen."

        final_text = await page.evaluate("() => (document.body?.innerText || '').trim()")
        if re.search(r"captcha|verify\s+you\s+are\s+human|two-?factor|one-?time\s+password|\botp\b", final_text, re.I):
            return False, "Login requires CAPTCHA or OTP verification after submitting credentials."
        if re.search(r"incorrect\s+(?:password|email|credentials)|invalid\s+(?:password|email|login)", final_text, re.I):
            return False, "The website rejected the email or password."
        return True, None
    except PlaywrightError:
        return False, "Could not complete the login form on this page."


async def _apply_filter_on_page(page, customer_question: str, target_section: str) -> tuple[bool, str | None]:
    """Locate and click/select a matching filter or sort control on the current page."""
    stop = {"filter", "filters", "sort", "by", "select", "apply", "the", "a", "an", "on", "this", "page", "please", "show", "me", "and", "tell", "explain", "items", "products"}
    raw_terms = f"{target_section.replace('_', ' ')} {customer_question}".lower()
    keywords = [w for w in re.findall(r"[a-z0-9₹$£€+&-]{2,}", raw_terms) if w not in stop]
    if not keywords:
        return False, "No filter criteria specified."

    # 1. Check <select> dropdowns (e.g. Sort by)
    try:
        selects = page.locator("select")
        count = min(await selects.count(), 6)
        for idx in range(count):
            sel = selects.nth(idx)
            if not await sel.is_visible():
                continue
            options = await sel.evaluate("""s => [...s.options].map(o => ({value: o.value, text: (o.innerText || o.text || '').trim()}))""")
            best_opt = None
            best_score = 0
            for opt in options:
                low = opt["text"].lower()
                score = sum(1 for kw in keywords if kw in low)
                if score > best_score:
                    best_score = score
                    best_opt = opt
            if best_opt and best_score >= 1:
                await sel.select_option(best_opt["value"])
                await _wait_for_visual_ready(page)
                return True, f"Selected '{best_opt['text']}'"
    except PlaywrightError:
        pass

    # 2. Check checkboxes, radio buttons, filter links, labels, and filter chips/buttons
    find_js = """(keywords) => {
      const visible = e => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
      const unsafe = /add\\s*to\\s*cart|buy\\s*now|checkout|sign\\s*in|log\\s*in|delete|remove/i;
      const candidates = document.querySelectorAll(
        'aside a, aside label, aside button, [id*="filter" i] a, [id*="filter" i] label, [id*="filter" i] button, [id*="refinement" i] a, [class*="filter" i] a, [class*="filter" i] label, [class*="filter" i] button, [role="checkbox"], [role="radio"], label, input[type="checkbox"], input[type="radio"], button'
      );
      let bestIdx = -1;
      let bestScore = 0;
      let bestLabel = '';
      let idx = 0;
      for (const el of candidates) {
        if (!visible(el)) continue;
        const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
        if (!text || text.length > 140 || unsafe.test(text)) continue;
        const low = text.toLowerCase();
        let score = 0;
        for (const kw of keywords) {
          if (low.includes(kw)) score += (low === kw ? 3 : 1);
        }
        if (el.closest('aside, [id*="filter" i], [id*="refinement" i], [class*="filter" i]')) score += 0.5;
        if (score > bestScore) {
          bestScore = score;
          bestLabel = text;
          el.setAttribute('data-metamate-filter-idx', String(idx));
          bestIdx = idx;
          idx++;
        }
      }
      if (bestIdx < 0 || bestScore < 1) return null;
      return { idx: bestIdx, label: bestLabel };
    }"""
    try:
        hit = await page.evaluate(find_js, keywords)
        if not hit:
            return False, f"Could not find a matching filter for '{target_section.replace('_', ' ')}' on this page."
        target = page.locator(f'[data-metamate-filter-idx="{hit["idx"]}"]').first
        await target.scroll_into_view_if_needed(timeout=4000)
        await target.click(timeout=5000)
        await _wait_for_visual_ready(page)
        await _dismiss_gate_if_needed(page)
        return True, f"Applied filter '{hit['label']}'"
    except PlaywrightError:
        return False, "Could not click the filter control on this page."


async def _execute_async(
    *,
    conversation_id: str,
    browser_session_id: str,
    intent: str,
    current_url: str,
    product_url: str,
    target_section: str,
    customer_question: str,
    navigation: list[dict],
    login_credentials: dict | None = None,
    action_plan: dict | None = None,
) -> dict:
    valid_product_url = validate_url(product_url or current_url)
    valid_current_url = validate_url(current_url or valid_product_url)
    plan = action_plan or {}
    action_id = str(plan.get("actionId") or f"ACT-{int(time.time() * 1000)}")
    planned_action = str(plan.get("action") or "navigate").lower()
    if planned_action not in ALLOWED_ACTIONS:
        return {
            "sessionId": conversation_id,
            "actionId": action_id,
            "status": "failed",
            "success": False,
            "currentUrl": valid_current_url,
            "current_url": valid_current_url,
            "pageTitle": "",
            "page_title": "",
            "visible_section": target_section,
            "visibleContent": [],
            "extracted_content": "",
            "screenshotAvailable": False,
            "screenshot_available": False,
            "action_completed": False,
            "error": f"Unsupported browser action '{planned_action}'.",
        }
    if SENSITIVE_ACTION_RE.search(customer_question or "") and not plan.get("confirmed"):
        return {
            "sessionId": conversation_id,
            "actionId": action_id,
            "status": "failed",
            "success": False,
            "currentUrl": valid_current_url,
            "current_url": valid_current_url,
            "pageTitle": "",
            "page_title": "",
            "visible_section": target_section,
            "visibleContent": [],
            "extracted_content": "",
            "screenshotAvailable": False,
            "screenshot_available": False,
            "action_completed": False,
            "error": "Sensitive action (purchase, payment, or account deletion) requires explicit user confirmation.",
        }

    entry = await _manager._get_or_create_session(conversation_id, browser_session_id, valid_product_url)

    async with entry.lock:
        if action_id in entry.cancelled_actions:
            return {
                "sessionId": conversation_id,
                "actionId": action_id,
                "status": "cancelled",
                "success": False,
                "currentUrl": entry.page.url if not entry.page.is_closed() else valid_current_url,
                "current_url": entry.page.url if not entry.page.is_closed() else valid_current_url,
                "pageTitle": "",
                "page_title": "",
                "visible_section": target_section,
                "visibleContent": [],
                "extracted_content": "",
                "screenshotAvailable": False,
                "screenshot_available": False,
                "action_completed": False,
                "error": "Browser action was cancelled.",
            }
        entry.active_action_id = action_id
        entry.last_used = time.monotonic()
        page = entry.page
        keywords = _keywords_for(intent, target_section, customer_question)

        # Ensure the page is loaded on a valid public page for this product
        page_url = page.url or ""
        if not page_url or page_url == "about:blank" or not _same_host(urlsplit(page_url).netloc, entry.base_origin):
            try:
                resp = await page.goto(valid_current_url, wait_until="domcontentloaded", timeout=15000)
            except PlaywrightError:
                return {
                    "success": False,
                    "current_url": page.url or valid_current_url,
                    "page_title": "",
                    "visible_section": target_section,
                    "extracted_content": "",
                    "screenshot_available": False,
                    "action_completed": False,
                    "error": "Timed out loading the product page.",
                }
            if not resp or resp.status >= 400:
                return {
                    "success": False,
                    "current_url": page.url or valid_current_url,
                    "page_title": "",
                    "visible_section": target_section,
                    "extracted_content": "",
                    "screenshot_available": False,
                    "action_completed": False,
                    "error": f"Failed to load product page (HTTP {resp.status if resp else 'error'}).",
                }
            await _wait_for_visual_ready(page)
            await _dismiss_gate_if_needed(page)

        try:
            await page.wait_for_function("document.body && document.body.innerText.trim().length >= 30", timeout=2500)
        except PlaywrightError:
            pass

        snapshot = await page.evaluate(DOM)
        try:
            full_text = await page.evaluate("() => ((document.querySelector('main') || document.body)?.innerText || '').trim().slice(0, 5500)")
            if full_text and len(full_text) > len(snapshot.get("text", "")):
                snapshot["text"] = full_text
        except PlaywrightError:
            pass
        visible_section = target_section or "overview"
        extracted_content = snapshot.get("text", "")
        verified = False

        # Strategy 0d: History navigation (go_back / go_forward) & inspect_page / extract_visible_content
        if planned_action == "go_back":
            resp = await page.go_back(wait_until="domcontentloaded", timeout=12000)
            await _wait_for_visual_ready(page)
            snapshot = await page.evaluate(DOM)
            extracted_content = snapshot.get("text", "")
            verified = bool(resp) and bool(snapshot.get("title"))
        elif planned_action == "go_forward":
            resp = await page.go_forward(wait_until="domcontentloaded", timeout=12000)
            await _wait_for_visual_ready(page)
            snapshot = await page.evaluate(DOM)
            extracted_content = snapshot.get("text", "")
            verified = bool(resp) and bool(snapshot.get("title"))
        elif planned_action in ("inspect_page", "extract_visible_content"):
            verified = bool(snapshot.get("title")) and len(extracted_content.strip()) >= 20
        # Strategy 0e: Highest or lowest priced product -> pick from page & open full product page
        elif target_section in ("price:highest", "price:lowest"):
            is_high = target_section == "price:highest"
            scraped = await scrape_products_on_page(
                page,
                snapshot.get("url") or valid_current_url,
                max_pages=1,
                interactive_scroll=False,
            )
            priced = [
                p for p in (scraped.get("products") or [])
                if isinstance(p.get("price"), (int, float)) and p["price"] > 0
            ]
            if not priced:
                sort_label = "price high to low" if is_high else "price low to high"
                await _apply_filter_on_page(page, sort_label, sort_label)
                scraped = await scrape_products_on_page(
                    page,
                    page.url or valid_current_url,
                    max_pages=1,
                    interactive_scroll=False,
                )
                priced = [
                    p for p in (scraped.get("products") or [])
                    if isinstance(p.get("price"), (int, float)) and p["price"] > 0
                ]
            if priced:
                with_url = []
                for p in priced:
                    u = p.get("url")
                    if not u:
                        continue
                    try:
                        vu = validate_url(u)
                        if _same_host(urlsplit(vu).netloc, entry.base_origin):
                            with_url.append((p, vu))
                    except DiscoveryError:
                        continue
                pool = with_url if with_url else [(p, None) for p in priced]
                chosen, chosen_url = (
                    max(pool, key=lambda item: item[0]["price"])
                    if is_high
                    else min(pool, key=lambda item: item[0]["price"])
                )
                if not chosen_url and chosen.get("name"):
                    chosen_url = await _pick_product_link_on_page(page, chosen["name"], entry.base_origin)
                if chosen_url and canonical(chosen_url) != canonical(snapshot.get("url") or valid_current_url):
                    try:
                        resp = await page.goto(chosen_url, wait_until="domcontentloaded", timeout=15000)
                        if resp and resp.status < 400:
                            await _wait_for_visual_ready(page)
                            await _dismiss_gate_if_needed(page)
                            snapshot = await page.evaluate(DOM)
                            try:
                                full_text = await page.evaluate("() => ((document.querySelector('main') || document.body)?.innerText || '').trim().slice(0, 5500)")
                                if full_text and len(full_text) > len(snapshot.get("text", "")):
                                    snapshot["text"] = full_text
                            except PlaywrightError:
                                pass
                    except PlaywrightError:
                        pass
                price_label = chosen.get("raw_price") or f"{chosen.get('currency') or ''} {chosen['price']}".strip()
                header_note = f"{'Highest' if is_high else 'Lowest'} priced product on this page: {chosen.get('name')} ({price_label}).\n\n"
                extracted_content = header_note + (snapshot.get("text") or "")
                visible_section = "product_detail"
                verified = bool(snapshot.get("title")) and len(extracted_content.strip()) >= 20
        # Strategy 0: Login action when requested or login URL is configured
        elif intent == "LOGIN_ACTION":
            login_url = (login_credentials or {}).get("login_url") or ""
            if login_url and _same_host(urlsplit(validate_url(login_url)).netloc, entry.base_origin):
                resp = await page.goto(validate_url(login_url), wait_until="domcontentloaded", timeout=15000)
                if resp and resp.status < 400:
                    await _wait_for_visual_ready(page)
                    await _dismiss_gate_if_needed(page)
                    snapshot = await page.evaluate(DOM)
            else:
                # Try navigating to a login/sign-in link on the current page if not already on a login form
                fields_check = await _find_dynamic_login_fields(page)
                if fields_check.get("userIdx", -1) < 0 and fields_check.get("passIdx", -1) < 0:
                    login_link = _pick_navigation_url("sign in login", customer_question, snapshot.get("links", []), navigation or [], entry.base_origin)
                    if login_link:
                        resp = await page.goto(validate_url(login_link), wait_until="domcontentloaded", timeout=15000)
                        if resp and resp.status < 400:
                            await _wait_for_visual_ready(page)
                            await _dismiss_gate_if_needed(page)
                    else:
                        # Try clicking an in-page modal login trigger button/link
                        trigger = page.locator('button, a').filter(has_text=re.compile(r"^(?:log\s*in|sign\s*in|account)$", re.I)).first
                        if await trigger.count() > 0 and await trigger.is_visible():
                            await trigger.click(timeout=4000)
                            await _wait_for_visual_ready(page)

            if login_credentials and login_credentials.get("username") and login_credentials.get("password"):
                ok, login_err = await _perform_login_if_needed(page, login_credentials, entry.base_origin)
                snapshot = await page.evaluate(DOM)
                try:
                    full_text = await page.evaluate("() => ((document.querySelector('main') || document.body)?.innerText || '').trim().slice(0, 5500)")
                    if full_text and len(full_text) > len(snapshot.get("text", "")):
                        snapshot["text"] = full_text
                except PlaywrightError:
                    pass
                extracted_content = snapshot.get("text", "")
                verified = ok
                if not ok:
                    screenshot_data = None
                    try:
                        image = await page.screenshot(type="jpeg", quality=45, animations="disabled", timeout=8000)
                        screenshot_data = "data:image/jpeg;base64," + base64.b64encode(image).decode()
                    except PlaywrightError:
                        pass
                    return {
                        "success": False,
                        "current_url": snapshot.get("url") or valid_current_url,
                        "page_title": snapshot.get("title") or "",
                        "visible_section": "login",
                        "extracted_content": "",
                        "headings": snapshot.get("headings") or [],
                        "screenshot": screenshot_data,
                        "screenshot_available": bool(screenshot_data),
                        "action_completed": False,
                        "error": login_err or "Login could not be completed.",
                    }
            else:
                snapshot = await page.evaluate(DOM)
                extracted_content = snapshot.get("text", "")
                verified = bool(snapshot.get("title")) and len(extracted_content.strip()) >= 20
        # Strategy 0b: Filter / Sort selection on current page
        elif intent == "FILTER_ACTION":
            ok, filter_msg = await _apply_filter_on_page(page, customer_question, target_section)
            snapshot = await page.evaluate(DOM)
            try:
                full_text = await page.evaluate("() => ((document.querySelector('main') || document.body)?.innerText || '').trim().slice(0, 5500)")
                if full_text and len(full_text) > len(snapshot.get("text", "")):
                    snapshot["text"] = full_text
            except PlaywrightError:
                pass
            extracted_content = snapshot.get("text", "")
            verified = ok
            if not ok:
                screenshot_data = None
                try:
                    image = await page.screenshot(type="jpeg", quality=45, animations="disabled", timeout=8000)
                    screenshot_data = "data:image/jpeg;base64," + base64.b64encode(image).decode()
                except PlaywrightError:
                    pass
                return {
                    "success": False,
                    "current_url": snapshot.get("url") or valid_current_url,
                    "page_title": snapshot.get("title") or "",
                    "visible_section": target_section or "filter",
                    "extracted_content": "",
                    "headings": snapshot.get("headings") or [],
                    "screenshot": screenshot_data,
                    "screenshot_available": bool(screenshot_data),
                    "action_completed": False,
                    "error": filter_msg or "Could not apply the requested filter on this page.",
                }
        # Strategy 0c: Viewport scroll commands (scroll one full viewport height from previous position)
        elif target_section.startswith("scroll:"):
            direction = target_section.split(":", 1)[1]
            if direction == "up":
                await page.evaluate("() => window.scrollBy({ top: -window.innerHeight, behavior: 'instant' })")
            elif direction == "top":
                await page.evaluate("() => window.scrollTo({ top: 0, behavior: 'instant' })")
            elif direction == "bottom":
                await page.evaluate("() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })")
            else:
                await page.evaluate("() => window.scrollBy({ top: window.innerHeight, behavior: 'instant' })")
            await page.wait_for_timeout(500)
            snapshot = await page.evaluate(DOM)
            try:
                full_text = await page.evaluate("() => ((document.querySelector('main') || document.body)?.innerText || '').trim().slice(0, 5500)")
                if full_text and len(full_text) > len(snapshot.get("text", "")):
                    snapshot["text"] = full_text
            except PlaywrightError:
                pass
            extracted_content = snapshot.get("text", "")
            verified = bool(snapshot.get("title")) and len(extracted_content.strip()) >= 20
        # Strategy 1: If overview or home page is requested, navigate to the main product URL
        elif (intent == "PRODUCT_OVERVIEW" and target_section == "overview") or target_section in ("home", "homepage", "main", "landing", "start"):
            if canonical(snapshot["url"]) != canonical(valid_product_url):
                try:
                    resp = await page.goto(valid_product_url, wait_until="domcontentloaded", timeout=15000)
                    if resp and resp.status < 400:
                        await _wait_for_visual_ready(page)
                        await _dismiss_gate_if_needed(page)
                        snapshot = await page.evaluate(DOM)
                        extracted_content = snapshot.get("text", "")
                except PlaywrightError:
                    pass
            visible_section = "home" if target_section in ("home", "homepage", "main", "landing", "start") else "overview"
            verified = bool(snapshot.get("title")) and len(extracted_content.strip()) >= 30
        else:
            # Strategy 2: Prefer navigating to a matching page/nav link if it points to a different URL
            target_link = None
            if target_section.startswith("product:"):
                target_link = await _pick_product_link_on_page(
                    page,
                    target_section[len("product:"):].replace("_", " "),
                    urlsplit(snapshot.get("url") or valid_current_url).netloc or entry.base_origin,
                )
            if not target_link:
                target_link = _pick_navigation_url(
                    target_section,
                    customer_question,
                    snapshot.get("links", []),
                    navigation or [],
                    urlsplit(snapshot.get("url") or valid_current_url).netloc or entry.base_origin,
                )
            candidates: list[str] = []
            if target_link and canonical(target_link) != canonical(snapshot.get("url") or valid_current_url):
                candidates.append(target_link)
            if not candidates and target_section and not target_section.startswith("product:") and target_section not in ("section", "overview"):
                slug = target_section.replace("_", "-").lower()
                cand = urljoin(snapshot.get("url") or valid_product_url, f"/{slug}")
                if not UNSAFE.search(cand):
                    candidates.append(cand)

            for cand in candidates[:2]:
                try:
                    valid_cand = validate_url(cand)
                    if not _same_host(urlsplit(valid_cand).netloc, entry.base_origin):
                        continue
                    resp = await page.goto(valid_cand, wait_until="domcontentloaded", timeout=15000)
                    if not resp or resp.status >= 400:
                        continue
                    await _wait_for_visual_ready(page)
                    await _dismiss_gate_if_needed(page)
                    cand_snap = await page.evaluate(DOM)
                    if len(cand_snap.get("text", "").strip()) >= 30:
                        snapshot = cand_snap
                        in_page_after = await _find_and_scroll_in_page(page, keywords)
                        extracted_content = (in_page_after or {}).get("extracted") or cand_snap.get("text", "")
                        verified = True
                        break
                except (DiscoveryError, PlaywrightError):
                    continue

            # Strategy 2b: Try clicking a matching header/nav button or JS-handled link if no URL link navigated
            if not verified and target_section and not target_section.startswith(("product:", "scroll:", "history:", "price:")):
                clean_nav = target_section.replace("_", " ").strip()
                if clean_nav:
                    try:
                        nav_el = page.locator("header a, header button, nav a, nav button, [role='navigation'] a, [role='navigation'] button").filter(
                            has_text=re.compile(rf"\b{re.escape(clean_nav)}\b", re.I)
                        ).first
                        if await nav_el.count() > 0 and await nav_el.is_visible():
                            await nav_el.click(timeout=5000)
                            await _wait_for_visual_ready(page)
                            await _dismiss_gate_if_needed(page)
                            cand_snap = await page.evaluate(DOM)
                            if len(cand_snap.get("text", "").strip()) >= 30:
                                snapshot = cand_snap
                                extracted_content = cand_snap.get("text", "")
                                verified = True
                    except PlaywrightError:
                        pass

            # Strategy 3: In-page section/heading scroll & visibility verification (for single-page apps/anchors)
            if not verified:
                in_page = await _find_and_scroll_in_page(page, keywords)
                if in_page and len(in_page.get("extracted", "")) >= 20:
                    extracted_content = in_page["extracted"]
                    snapshot = await page.evaluate(DOM)
                    verified = True

            # Strategy 4: Site search bar fallback for product/topic queries not visible on the current page
            if not verified and target_section not in ("section", "overview"):
                searched = await _search_on_page(page, target_section, entry.base_origin)
                if searched:
                    cand_snap = await page.evaluate(DOM)
                    try:
                        full_text = await page.evaluate("() => ((document.querySelector('main') || document.body)?.innerText || '').trim().slice(0, 5500)")
                        if full_text and len(full_text) > len(cand_snap.get("text", "")):
                            cand_snap["text"] = full_text
                    except PlaywrightError:
                        pass
                    if len(cand_snap.get("text", "").strip()) >= 30:
                        snapshot = cand_snap
                        extracted_content = cand_snap.get("text", "")
                        verified = True

            # Final check: if the current page itself already contains the requested topic keywords, verify visibility
            if not verified and keywords:
                text_lower = (snapshot.get("text") or "").lower()
                if any(kw in text_lower for kw in keywords[:3]) and len(text_lower.strip()) >= 40:
                    extracted_content = snapshot.get("text", "")
                    verified = True

        screenshot_data = None
        try:
            image = await page.screenshot(type="jpeg", quality=45, animations="disabled", timeout=8000)
            screenshot_data = "data:image/jpeg;base64," + base64.b64encode(image).decode()
        except PlaywrightError:
            screenshot_data = None

        if action_id in entry.cancelled_actions:
            entry.active_action_id = None
            return {
                "sessionId": conversation_id,
                "actionId": action_id,
                "status": "cancelled",
                "success": False,
                "currentUrl": snapshot.get("url") or valid_current_url,
                "current_url": snapshot.get("url") or valid_current_url,
                "pageTitle": snapshot.get("title") or "",
                "page_title": snapshot.get("title") or "",
                "visible_section": visible_section,
                "visibleContent": [],
                "extracted_content": "",
                "headings": snapshot.get("headings") or [],
                "screenshot": screenshot_data,
                "screenshotAvailable": bool(screenshot_data),
                "screenshot_available": bool(screenshot_data),
                "action_completed": False,
                "error": "Browser action was cancelled.",
            }

        entry.active_action_id = None
        if not verified:
            return {
                "sessionId": conversation_id,
                "actionId": action_id,
                "status": "failed",
                "success": False,
                "currentUrl": snapshot.get("url") or valid_current_url,
                "current_url": snapshot.get("url") or valid_current_url,
                "pageTitle": snapshot.get("title") or "",
                "page_title": snapshot.get("title") or "",
                "visible_section": visible_section,
                "visibleContent": [],
                "extracted_content": "",
                "headings": snapshot.get("headings") or [],
                "screenshot": screenshot_data,
                "screenshotAvailable": bool(screenshot_data),
                "screenshot_available": bool(screenshot_data),
                "action_completed": False,
                "error": f"Could not verify visible '{visible_section}' section on the product page.",
            }

        scraped_summary = ""
        if not target_section.startswith("scroll:"):
            try:
                scraped = await scrape_products_on_page(page, snapshot.get("url") or valid_current_url, max_pages=1, interactive_scroll=False)
                if scraped.get("product_count", 0) > 0:
                    scraped_summary = format_products_for_context(scraped)
            except Exception:
                scraped_summary = ""

        cleaned_page_text = clean_website_text(extracted_content)
        combined_parts = [p for p in (scraped_summary, cleaned_page_text or extracted_content) if p]
        combined_content = "\n\n".join(combined_parts).strip()
        visible_lines = [line.strip() for line in (cleaned_page_text or extracted_content).splitlines() if line.strip()][:20]

        return {
            "sessionId": conversation_id,
            "actionId": action_id,
            "status": "completed",
            "success": True,
            "currentUrl": snapshot.get("url") or valid_current_url,
            "current_url": snapshot.get("url") or valid_current_url,
            "pageTitle": snapshot.get("title") or "",
            "page_title": snapshot.get("title") or "",
            "visible_section": visible_section,
            "visibleContent": visible_lines,
            "extracted_content": combined_content[:5500],
            "headings": snapshot.get("headings") or [],
            "screenshot": screenshot_data,
            "screenshotAvailable": bool(screenshot_data),
            "screenshot_available": bool(screenshot_data),
            "action_completed": True,
            "error": None,
        }


def execute_browser_action(
    *,
    conversation_id: str,
    browser_session_id: str,
    intent: str,
    current_url: str,
    product_url: str,
    target_section: str,
    customer_question: str,
    navigation: list[dict] | None = None,
    login_credentials: dict | None = None,
    action_plan: dict | None = None,
) -> dict:
    return _manager.run(
        asyncio.wait_for(
            _execute_async(
                conversation_id=conversation_id,
                browser_session_id=browser_session_id,
                intent=intent,
                current_url=current_url,
                product_url=product_url,
                target_section=target_section,
                customer_question=customer_question,
                navigation=navigation or [],
                login_credentials=login_credentials,
                action_plan=action_plan,
            ),
            timeout=36.0,
        ),
        timeout=42.0,
    )


def cancel_browser_action(conversation_id: str, browser_session_id: str, action_id: str) -> bool:
    return _manager.cancel_action(conversation_id, browser_session_id, action_id)


def close_browser_session(conversation_id: str, browser_session_id: str) -> None:
    try:
        _manager.run(_manager.close_session(conversation_id, browser_session_id), timeout=5.0)
    except Exception:
        pass
