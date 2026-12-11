"""Structured Playwright product-data scraper (network_api -> embedded_json -> dom)."""
import asyncio
import json
import re
from datetime import datetime, timezone
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

from playwright.async_api import async_playwright, Error as PlaywrightError

from browser_demo import USER_AGENT, _dismiss_gate_if_needed
from discovery_errors import DiscoveryError
from safe_proxy import public_proxy, validate_url

UI_NOISE_RE = re.compile(
    r"^(?:add\s+to\s+cart|quick\s+view|sale|sold\s+out|out\s+of\s+stock|buy\s+now|learn\s+more|view\s+details|select\s+options)$",
    re.I,
)
PRICE_ON_REQUEST_RE = re.compile(r"price\s+on\s+request|call\s+for\s+price|contact\s+us|^call$", re.I)

CURRENCY_MAP = {
    "₦": "NGN",
    "ngn": "NGN",
    "$": "USD",
    "usd": "USD",
    "£": "GBP",
    "gbp": "GBP",
    "€": "EUR",
    "eur": "EUR",
    "₹": "INR",
    "inr": "INR",
}

CATEGORY_KEYWORDS = [
    ("whisky", ["whisky", "whiskey", "scotch", "bourbon", "single malt", "rye", "macallan", "glenfiddich", "glenlivet", "johnnie walker", "hibiki", "yamazaki", "lagavulin", "ardbeg", "dalmore"]),
    ("cognac", ["cognac", "brandy", "armagnac", "hennessy", "remy martin", "martell", "courvoisier"]),
    ("tequila", ["tequila", "mezcal", "don julio", "clase azul", "patron", "casamigos"]),
    ("champagne", ["champagne", "prosecco", "sparkling", "dom perignon", "moet", "veuve clicquot", "krug"]),
    ("wine", ["wine", "cabernet", "merlot", "chardonnay", "pinot", "sauvignon"]),
    ("vodka", ["vodka"]),
    ("gin", ["gin"]),
    ("rum", ["rum"]),
    ("liqueur", ["liqueur", "amaro", "vermouth"]),
]


def parse_price(raw: str | int | float | None) -> tuple[float | None, float | None, str | None, str]:
    if raw is None:
        return None, None, None, ""
    if isinstance(raw, (int, float)):
        return float(raw), None, None, str(raw)
    raw_str = re.sub(r"\s+", " ", str(raw)).strip()
    if not raw_str:
        return None, None, None, ""
    if PRICE_ON_REQUEST_RE.search(raw_str):
        return None, None, None, raw_str

    currency = None
    lower = raw_str.lower()
    for sym, code in CURRENCY_MAP.items():
        if sym in lower:
            currency = code
            break

    nums = [float(m.replace(",", "")) for m in re.findall(r"\d[\d,]*(?:\.\d+)?", raw_str)]
    if not nums:
        return None, None, currency, raw_str
    if len(nums) >= 2 and ("-" in raw_str or "to" in lower):
        low, high = min(nums[0], nums[1]), max(nums[0], nums[1])
        return low, high if high != low else None, currency, raw_str
    return nums[0], None, currency, raw_str


def parse_volume_ml(text: str | None) -> int | None:
    if not text:
        return None
    s = str(text)
    m_ml = re.search(r"(\d+(?:\.\d+)?)\s*ml\b", s, re.I)
    if m_ml:
        return int(round(float(m_ml.group(1))))
    m_cl = re.search(r"(\d+(?:\.\d+)?)\s*cl\b", s, re.I)
    if m_cl:
        return int(round(float(m_cl.group(1)) * 10))
    m_l = re.search(r"(\d+(?:\.\d+)?)\s*(?:l|liter|litre)s?\b", s, re.I)
    if m_l:
        return int(round(float(m_l.group(1)) * 1000))
    return None


def parse_abv(text: str | None) -> float | None:
    if not text:
        return None
    s = str(text)
    m = re.search(r"(\d+(?:\.\d+)?)\s*%\s*(?:abv|alc(?:/vol)?|alcohol)\b|\b(?:abv|alcohol)\s*:?\s*(\d+(?:\.\d+)?)\s*%", s, re.I)
    if m:
        val = float(m.group(1) or m.group(2))
        if 0 < val <= 100:
            return val
    return None


def parse_age_years(text: str | None) -> int | None:
    if not text:
        return None
    m = re.search(r"\b(\d{1,2})\s*(?:year|yr)s?\s*old\b|\baged\s*(\d{1,2})\s*(?:year|yr)s?\b", str(text), re.I)
    if m:
        val = int(m.group(1) or m.group(2))
        if 1 <= val <= 80:
            return val
    return None


def infer_category(name: str, explicit_category: str | None) -> tuple[str, bool]:
    if explicit_category and explicit_category.strip() and not UI_NOISE_RE.match(explicit_category.strip()):
        return explicit_category.strip(), False
    low = (name or "").lower()
    for cat, kws in CATEGORY_KEYWORDS:
        if any(kw in low for kw in kws):
            return cat, True
    return "", False


def _abs_url(base_url: str, candidate: str | None) -> str | None:
    if not candidate or not isinstance(candidate, str):
        return None
    c = candidate.strip()
    if not c or c.startswith("data:"):
        return None
    try:
        full = urljoin(base_url, c)
        if urlsplit(full).scheme in ("http", "https"):
            return full
    except Exception:
        pass
    return None


def _extract_from_json_blob(obj, base_url: str, default_currency: str | None = None) -> list[dict]:
    """Recursively find lists of product-like dicts in JSON API or embedded payloads."""
    found: list[dict] = []

    def walk(node):
        if isinstance(node, list):
            if node and all(isinstance(x, dict) for x in node):
                for item in node:
                    name = item.get("name") or item.get("title") or item.get("productName")
                    has_price = any(k in item for k in ("price", "amount", "offers", "variants", "price_range", "regular_price"))
                    if isinstance(name, str) and name.strip() and has_price:
                        found.append(item)
            for item in node:
                if isinstance(item, (dict, list)):
                    walk(item)
        elif isinstance(node, dict):
            if node.get("@type") == "Product" and node.get("name"):
                found.append(node)
            for val in node.values():
                if isinstance(val, (dict, list)):
                    walk(val)

    walk(obj)
    normalized: list[dict] = []
    for item in found:
        name = re.sub(r"\s+", " ", str(item.get("name") or item.get("title") or item.get("productName") or "")).strip()
        if not name or UI_NOISE_RE.match(name):
            continue
        raw_p = item.get("price")
        curr = item.get("currency") or item.get("priceCurrency") or default_currency
        if isinstance(item.get("offers"), dict):
            raw_p = item["offers"].get("price", raw_p)
            curr = item["offers"].get("priceCurrency", curr)
        elif isinstance(item.get("offers"), list) and item["offers"]:
            raw_p = item["offers"][0].get("price", raw_p)
            curr = item["offers"][0].get("priceCurrency", curr)
        elif isinstance(item.get("variants"), list) and item["variants"]:
            raw_p = item["variants"][0].get("price", raw_p)

        price, price_max, sym_curr, raw_price_str = parse_price(raw_p)
        currency = curr or sym_curr
        desc = item.get("description")
        if isinstance(desc, str):
            desc = re.sub(r"<[^>]+>", " ", desc)
            desc = re.sub(r"\s+", " ", desc).strip()[:600] or None
        else:
            desc = None

        img = item.get("image") or item.get("featured_image") or item.get("thumbnail")
        if isinstance(img, list) and img:
            img = img[0]
        if isinstance(img, dict):
            img = img.get("url") or img.get("src")
        prod_url = item.get("url") or item.get("handle")
        if prod_url and isinstance(prod_url, str) and not prod_url.startswith(("http", "/")):
            prod_url = f"/products/{prod_url}"

        avail = item.get("in_stock")
        if avail is None and isinstance(item.get("available"), bool):
            avail = item.get("available")
        if avail is None and isinstance(item.get("offers"), dict):
            av_str = str(item["offers"].get("availability", ""))
            if "InStock" in av_str:
                avail = True
            elif "OutOfStock" in av_str:
                avail = False

        cat, inferred = infer_category(name, item.get("category") or item.get("product_type"))
        combined_text = f"{name} {desc or ''}"
        normalized.append({
            "name": name,
            "brand": item.get("brand", {}).get("name") if isinstance(item.get("brand"), dict) else (item.get("brand") or item.get("vendor") or None),
            "category": cat,
            "category_inferred": inferred,
            "price": price,
            "price_max": price_max,
            "currency": currency,
            "raw_price": raw_price_str,
            "volume_ml": parse_volume_ml(item.get("volume") or item.get("size") or combined_text),
            "abv": parse_abv(item.get("abv") or combined_text),
            "age_years": parse_age_years(combined_text),
            "in_stock": avail if isinstance(avail, bool) else None,
            "description": desc,
            "image": _abs_url(base_url, img if isinstance(img, str) else None),
            "url": _abs_url(base_url, prod_url if isinstance(prod_url, str) else None),
            "raw_text": f"{name} {raw_price_str}".strip(),
        })
    return normalized


DOM_EXTRACT_JS = """() => {
  const cards = [];
  const seen = new Set();
  const candidates = document.querySelectorAll(
    'article, [class*="product"], [class*="card"], [data-product], li'
  );
  for (const el of candidates) {
    const img = el.querySelector('img');
    const text = (el.innerText || '').trim();
    if (!img || !text || text.length < 4 || text.length > 1500) continue;
    // Skip huge container wrappers that contain many sub-cards
    if (el.querySelectorAll('img').length > 4) continue;
    if (seen.has(el)) continue;
    seen.add(el);
    const titleEl = el.querySelector('h1,h2,h3,h4,[class*="title"],[class*="name"],a');
    const priceEl = el.querySelector('[class*="price"],[data-price],.money');
    const linkEl = el.querySelector('a[href]');
    const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
    let bestImg = img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src') || '';
    if (srcset) {
      const parts = srcset.split(',').map(s => s.trim().split(/\\s+/)[0]).filter(Boolean);
      if (parts.length) bestImg = parts[parts.length - 1];
    }
    const disabledBtn = el.querySelector('button[disabled]');
    const outOfStock = /sold\\s*out|out\\s*of\\s*stock/i.test(text) || (disabledBtn && /sold|out/i.test(disabledBtn.innerText || ''));
    const inStock = /add\\s*to\\s*cart|buy\\s*now/i.test(text) && !outOfStock ? true : (outOfStock ? false : null);
    cards.push({
      name: (titleEl?.innerText || text.split('\\n')[0] || '').trim(),
      raw_price: (priceEl?.innerText || '').trim(),
      raw_text: text,
      image: bestImg,
      url: linkEl?.getAttribute('href') || '',
      in_stock: inStock
    });
  }
  return cards;
}"""


def _validate_and_finalize(source_url: str, data_source: str, pages_visited: list[str], raw_products: list[dict], blockers: list[str]) -> dict:
    deduped: list[dict] = []
    seen_keys: set[tuple[str, int | None]] = set()
    duplicates_removed = 0
    unparsed_prices: list[str] = []

    for prod in raw_products:
        name = re.sub(r"\s+", " ", str(prod.get("name") or "")).strip()
        if not name or UI_NOISE_RE.match(name):
            continue
        key = (name.lower(), prod.get("volume_ml"))
        if key in seen_keys:
            duplicates_removed += 1
            continue
        seen_keys.add(key)
        if prod.get("raw_price") and prod.get("price") is None:
            unparsed_prices.append(prod["raw_price"])
        deduped.append(prod)

    fields_to_check = ["brand", "price", "currency", "volume_ml", "abv", "age_years", "in_stock", "description", "image", "url"]
    mostly_missing = []
    if deduped:
        for f in fields_to_check:
            missing_count = sum(1 for p in deduped if p.get(f) is None or p.get(f) == "")
            if missing_count / len(deduped) > 0.7:
                mostly_missing.append(f)

    return {
        "source_url": source_url,
        "scraped_at": datetime.now(timezone.utc).isoformat(),
        "data_source": data_source,
        "pages_visited": list(dict.fromkeys(pages_visited)),
        "product_count": len(deduped),
        "products": deduped,
        "issues": {
            "duplicates_removed": duplicates_removed,
            "unparsed_prices": list(dict.fromkeys(unparsed_prices))[:20],
            "fields_mostly_missing": mostly_missing,
            "blockers": blockers,
        },
    }


async def scrape_products_on_page(page, source_url: str, max_pages: int = 20, interactive_scroll: bool = True) -> dict:
    """Run the 5-step product extraction on an already-open Playwright page."""
    valid_url = validate_url(source_url)
    origin = f"{urlsplit(valid_url).scheme}://{urlsplit(valid_url).netloc}"
    pages_visited: list[str] = [page.url or valid_url]
    api_products: list[dict] = []
    blockers: list[str] = []

    async def on_response(response):
        try:
            ct = (response.headers.get("content-type") or "").lower()
            if "json" in ct and response.status == 200:
                data = await response.json()
                extracted = _extract_from_json_blob(data, origin)
                if extracted:
                    api_products.extend(extracted)
        except Exception:
            pass

    page.on("response", on_response)
    try:
        # Handle #anchor tab/section if present
        frag = urlsplit(source_url).fragment
        if frag:
            try:
                tab = page.locator(f'[href*="#{frag}"], button, [role="tab"], a').filter(has_text=re.compile(re.escape(frag.replace("-", " ")), re.I)).first
                if await tab.count() > 0 and await tab.is_visible():
                    await tab.click(timeout=3000)
                    await page.wait_for_timeout(800)
            except PlaywrightError:
                pass

        # Scroll to bottom repeatedly until no new content loads (max 6 scrolls)
        if interactive_scroll:
            prev_height = 0
            for _ in range(6):
                curr_height = await page.evaluate("() => document.body?.scrollHeight || 0")
                if curr_height == prev_height:
                    break
                prev_height = curr_height
                await page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                await page.wait_for_timeout(1100)

        # Follow pagination ("Next", "Load more") up to max_pages
        for _ in range(min(max_pages, 20) - 1):
            next_btn = page.locator('a[rel="next"], button, a').filter(
                has_text=re.compile(r"^(?:next(?:\s+page)?|load\s+more|show\s+more|›|»)$", re.I)
            ).first
            try:
                if await next_btn.count() == 0 or not await next_btn.is_visible():
                    break
                await next_btn.click(timeout=4000)
                await page.wait_for_timeout(1300)
                if page.url and page.url not in pages_visited:
                    pages_visited.append(page.url)
            except PlaywrightError:
                break

        # Check for blockers (captcha / login wall)
        body_text = await page.evaluate("() => (document.body?.innerText || '').trim()")
        if re.search(r"verify\s+you\s+are\s+human|captcha|access\s+denied|cloudflare", body_text, re.I) and len(body_text) < 1200:
            blockers.append("captcha_or_bot_protection")

        # Step 2a: Network API
        if api_products:
            return _validate_and_finalize(valid_url, "network_api", pages_visited, api_products, blockers)

        # Step 2b: Embedded JSON (JSON-LD, __NEXT_DATA__, __INITIAL_STATE__)
        embedded_blobs = await page.evaluate("""() => {
          const out = [];
          for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
            try { out.push(JSON.parse(s.textContent)); } catch {}
          }
          const nextEl = document.getElementById('__NEXT_DATA__');
          if (nextEl) { try { out.push(JSON.parse(nextEl.textContent)); } catch {} }
          if (window.__INITIAL_STATE__) out.push(window.__INITIAL_STATE__);
          return out;
        }""")
        embedded_products: list[dict] = []
        for blob in embedded_blobs or []:
            embedded_products.extend(_extract_from_json_blob(blob, origin))
        if embedded_products:
            return _validate_and_finalize(valid_url, "embedded_json", pages_visited, embedded_products, blockers)

        # Step 2c: Rendered DOM cards
        raw_cards = await page.evaluate(DOM_EXTRACT_JS)
        dom_products: list[dict] = []
        for card in raw_cards or []:
            name = re.sub(r"\s+", " ", str(card.get("name") or "")).strip()
            if not name or UI_NOISE_RE.match(name):
                continue
            raw_price_text = card.get("raw_price") or ""
            if not raw_price_text:
                m_price = re.search(r"(?:[₦$£€₹]|NGN|USD|GBP|EUR|INR)\s*\d[\d,]*(?:\.\d+)?(?:\s*[-–to]+\s*(?:[₦$£€₹])?\s*\d[\d,]*(?:\.\d+)?)?|price\s+on\s+request", card.get("raw_text") or "", re.I)
                if m_price:
                    raw_price_text = m_price.group(0)
            price, price_max, currency, raw_price_clean = parse_price(raw_price_text)
            raw_text = re.sub(r"\s+", " ", str(card.get("raw_text") or "")).strip()
            cat, inferred = infer_category(name, None)
            dom_products.append({
                "name": name,
                "brand": None,
                "category": cat,
                "category_inferred": inferred,
                "price": price,
                "price_max": price_max,
                "currency": currency,
                "raw_price": raw_price_clean,
                "volume_ml": parse_volume_ml(raw_text),
                "abv": parse_abv(raw_text),
                "age_years": parse_age_years(raw_text),
                "in_stock": card.get("in_stock"),
                "description": None,
                "image": _abs_url(origin, card.get("image")),
                "url": _abs_url(origin, card.get("url")),
                "raw_text": raw_text[:500],
            })
        if not dom_products and not blockers:
            blockers.append("no_product_cards_found")
        return _validate_and_finalize(valid_url, "dom", pages_visited, dom_products, blockers)
    finally:
        try:
            page.remove_listener("response", on_response)
        except Exception:
            pass


async def scrape_products(url: str, max_pages: int = 20) -> dict:
    """Standalone Playwright product-data scraper respecting robots.txt and domain isolation."""
    valid_url = validate_url(url)
    origin_host = urlsplit(valid_url).netloc
    async with public_proxy() as proxy_url, async_playwright() as p:
        browser = await p.chromium.launch(headless=True, proxy={"server": proxy_url})
        try:
            context = await browser.new_context(
                user_agent=USER_AGENT,
                viewport={"width": 1280, "height": 760},
                ignore_https_errors=False,
                service_workers="block",
            )
            robots = RobotFileParser(urljoin(valid_url, "/robots.txt"))
            try:
                resp = await context.request.get(robots.url, timeout=8000, max_redirects=0)
                if resp.status == 200:
                    robots.parse((await resp.text())[:100000].splitlines())
                elif resp.status in (401, 403):
                    raise DiscoveryError("This website disallows automated scraping.", 403)
                else:
                    robots.allow_all = True
            except PlaywrightError:
                robots.allow_all = True
            if not robots.can_fetch(USER_AGENT, valid_url):
                raise DiscoveryError("Robots.txt disallows crawling this path.", 403)

            page = await context.new_page()
            await page.route(
                "**/*",
                lambda route: route.continue_()
                if urlsplit(route.request.url).netloc == origin_host or route.request.resource_type in ("image", "stylesheet", "font")
                else route.abort(),
            )
            await page.goto(valid_url, wait_until="domcontentloaded", timeout=15000)
            try:
                await page.wait_for_load_state("networkidle", timeout=5000)
            except PlaywrightError:
                pass
            await _dismiss_gate_if_needed(page)
            return await scrape_products_on_page(page, url, max_pages=max_pages)
        finally:
            await browser.close()


def format_products_for_context(scraped: dict, limit: int = 25) -> str:
    """Format extracted products into clean, URL-free text for conversational AI explanation."""
    products = scraped.get("products") or []
    if not products:
        return ""
    lines = [f"Structured products extracted from this page ({scraped.get('product_count', len(products))} items via {scraped.get('data_source', 'dom')}):"]
    for p in products[:limit]:
        parts = [p["name"]]
        if p.get("category"):
            parts.append(f"Category: {p['category']}")
        if p.get("price") is not None:
            curr = p.get("currency") or ""
            price_str = f"{curr} {p['price']:g}".strip()
            if p.get("price_max") is not None:
                price_str += f"–{p['price_max']:g}"
            parts.append(f"Price: {price_str}")
        elif p.get("raw_price"):
            parts.append(f"Price: {p['raw_price']}")
        if p.get("volume_ml"):
            parts.append(f"{p['volume_ml']}ml")
        if p.get("abv"):
            parts.append(f"{p['abv']}% ABV")
        if p.get("age_years"):
            parts.append(f"{p['age_years']} Year Old")
        if p.get("in_stock") is False:
            parts.append("Out of stock")
        elif p.get("in_stock") is True:
            parts.append("In stock")
        if p.get("description"):
            parts.append(p["description"][:140])
        lines.append("- " + " | ".join(parts))
    return "\n".join(lines)
