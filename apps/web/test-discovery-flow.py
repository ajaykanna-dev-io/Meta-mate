"""Live pipeline check against the isolated 5174/5011/8011 acceptance servers."""
import json
import re
import time
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

artifacts = Path(__file__).resolve().parents[2] / '.artifacts'
artifacts.mkdir(exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 1100})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto('http://127.0.0.1:5174')
    account = json.loads((artifacts / 'discovery-acceptance-user.json').read_text(encoding='utf-8'))
    page.get_by_label('Email', exact=True).fill(account['email'])
    page.get_by_label('Password', exact=True).fill('discovery acceptance passphrase')
    page.get_by_role('button', name='Sign in', exact=False).first.click()
    expect(page.get_by_role('heading', name='Great demos start here.')).to_be_visible()
    user = page.request.get('http://127.0.0.1:5011/api/auth/me').json()['user']
    assert user['id'] == account['id']
    page.get_by_role('button', name='Products', exact=False).click()
    page.get_by_label('Product website URL').fill('https://books.toscrape.com')
    with page.expect_response(lambda response: response.url.endswith('/api/products') and response.request.method == 'POST') as registered:
        page.get_by_role('button', name='Discover product', exact=False).click()
    product_id = registered.value.json()['product']['id']
    retries = 0
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        current = page.request.get(f'http://127.0.0.1:5011/api/products/{product_id}').json()['product']
        if current['status'] == 'ready':
            break
        if current['status'] == 'failed':
            if retries >= 2:
                raise AssertionError(current.get('error'))
            expect(page.get_by_role('button', name='Retry discovery', exact=True)).to_be_visible(timeout=10000)
            page.get_by_role('button', name='Retry discovery', exact=True).click()
            retries += 1
        page.wait_for_timeout(2500)
    expect(page.get_by_role('button', name='Use in a demo', exact=False)).to_be_visible(timeout=10000)
    result = page.request.get(f'http://127.0.0.1:5011/api/products/{product_id}').json()['product']
    assert result['status'] == 'ready', result.get('error')
    assert len(result['knowledge']['pages']) > 0
    assert result['knowledge']['schemaVersion'] == 1
    assert result['knowledge']['features']
    assert page.get_by_role('link', name='Source 1', exact=False).count() > 0
    page.get_by_role('tab', name=re.compile('Pages')).click()
    expect(page.get_by_role('heading', name='Pages explored', exact=True)).to_be_visible()
    page.get_by_role('tab', name=re.compile('Workflows')).click()
    expect(page.get_by_text('These demo outlines are inferred', exact=False)).to_be_visible()
    page.get_by_role('tab', name='JSON', exact=True).click()
    expect(page.locator('.knowledge-json')).to_contain_text('schemaVersion')
    with page.expect_download() as download:
        page.get_by_role('button', name='Download JSON').click()
    downloaded = json.loads(Path(download.value.path()).read_text(encoding='utf-8'))
    assert downloaded == result['knowledge']
    page.reload()
    page.get_by_role('button', name='Products', exact=False).click()
    expect(page.get_by_role('button', name='Use in a demo', exact=False)).to_be_visible()
    page.set_viewport_size({'width': 390, 'height': 844})
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile product layout overflow'
    page.get_by_role('tab', name='Overview', exact=True).click()
    page.screenshot(path=str(artifacts / 'discovery-mobile.png'), full_page=True)
    page.set_viewport_size({'width': 1440, 'height': 1100})
    page.screenshot(path=str(artifacts / 'discovery-desktop.png'), full_page=True)
    page.get_by_role('button', name='Use in a demo', exact=False).click()
    expect(page.get_by_label('Product name', exact=True)).to_have_value(result['name'])
    page.get_by_label('Full name', exact=True).fill('Demo Prospect')
    page.get_by_label('Work email', exact=True).fill('prospect@example.com')
    page.get_by_label('What would they like to explore?').fill('Explore book search and browsing')
    with page.expect_response(lambda response: response.url.endswith('/api/sessions') and response.request.method == 'POST') as created:
        page.get_by_role('button', name='Prepare demo', exact=False).click()
    session = created.value.json()['session']
    assert session['productId'] == product_id
    assert session['plan']['source'] == 'discovered_product'
    expect(page.get_by_text('Outline based on discovered public product knowledge.', exact=False)).to_be_visible()
    assert not errors, errors
    print(json.dumps({'result': 'PASS', 'checks': ['login', 'React URL entry', 'Node job', 'Playwright crawl', 'Gemini JSON', 'Supabase persistence', 'reload', 'source links', 'JSON download', 'mobile layout', 'linked demo outline'], 'pages': len(result['knowledge']['pages']), 'features': len(result['knowledge']['features']), 'workflows': len(result['knowledge']['workflows'])}))
    browser.close()
