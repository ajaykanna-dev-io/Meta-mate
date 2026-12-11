"""Explicit browser test: python test_browser_crawl.py (requires Chromium)."""
import asyncio
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from crawler import crawl_website

requests = []
class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def do_POST(self):
        requests.append('POST ' + self.path)
        self.send_response(500); self.end_headers()

    def do_GET(self):
        requests.append(self.path)
        if self.path == '/robots.txt':
            body = b'User-agent: *\nDisallow: /private\n'
            self.send_response(200); self.send_header('Content-Type', 'text/plain'); self.end_headers(); self.wfile.write(body); return
        if self.path == '/redirect':
            self.send_response(302); self.send_header('Location', 'http://127.0.0.1/private'); self.end_headers(); return
        pages = {
            '/': '<title>Acme Workspaces</title><nav><a href="/features">Features</a><a href="/getting-started">Getting started</a><a href="/private">Private</a><a href="/redirect">Redirect</a></nav><main><h1>Team workspaces</h1><p>Organize projects, create tasks, and collaborate with your team in one place.</p><div id="dynamic"></div><script>setTimeout(() => document.querySelector("#dynamic").textContent="Dynamic collaboration features loaded", 100)</script><form method="post" action="/danger"><button>Create account</button></form></main>',
            '/features': '<title>Features</title><main><h1>Project tracking</h1><p>Create projects, assign tasks, track progress, and keep your team aligned with shared project boards.</p></main>',
            '/getting-started': '<title>Get started</title><main><h1>Create a workspace</h1><p>Sign up, create a workspace, invite your team, and add your first project to start collaborating.</p></main>',
        }
        body = pages.get(self.path, '<title>Missing</title>').encode()
        self.send_response(200 if self.path in pages else 404); self.send_header('Content-Type', 'text/html'); self.end_headers(); self.wfile.write(body)

async def run():
    server = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    real_connect = asyncio.open_connection
    async def connect(host, port, *args, **kwargs):
        if host == '127.0.0.1' and port == 80:
            port = server.server_port
        return await real_connect(host, port, *args, **kwargs)
    async def fixture_resolver(host, port):
        if host != 'fixture.example': raise AssertionError('Unexpected host')
        return ['127.0.0.1']
    try:
        with patch('safe_proxy.asyncio.open_connection', side_effect=connect):
            result = await crawl_website('http://fixture.example/', resolver=fixture_resolver)
        assert len(result['pages']) == 3, result
        assert 'Dynamic collaboration features loaded' in result['pages'][0]['textExcerpt']
        assert '/private' not in requests
        assert not any(request.startswith('POST') for request in requests)
        assert {page['title'] for page in result['pages']} == {'Acme Workspaces', 'Features', 'Get started'}
        print('PASS: real Chromium, JavaScript rendering, same-site navigation, robots exclusions, private redirect blocked, no form submissions')
    finally:
        server.shutdown(); server.server_close()

if __name__ == '__main__': asyncio.run(run())
