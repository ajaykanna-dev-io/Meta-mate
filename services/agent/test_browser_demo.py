"""Real Chromium acceptance: python test_browser_demo.py"""
import asyncio
import threading
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from browser_demo import run_browser_demo

class Fixture(BaseHTTPRequestHandler):
    broken = False
    first_cookies = []
    posts = []
    home_requests = []
    asset_requests = 0
    def log_message(self,*args): pass
    def do_POST(self):
        self.posts.append(self.path)
        self.send_response(500);self.end_headers()
    def do_GET(self):
        if self.path=='/asset.js':
            Fixture.asset_requests+=1
            self.send_response(200);self.send_header('Content-Type','application/javascript');self.send_header('Content-Encoding','gzip');self.send_header('Cache-Control','public, max-age=600');self.end_headers();self.wfile.write(gzip.compress(b"document.addEventListener('DOMContentLoaded',()=>document.querySelector('main')?.insertAdjacentText('beforeend',' Compressed asset loaded.'));"));return
        if self.path=='/robots.txt':
            self.send_response(200);self.end_headers();self.wfile.write(b'User-agent: *\nDisallow: /private');return
        content={
            '/':'<title>Acme Catalog</title><aside><a href="/category/engineering">Engineering</a></aside><main><h1>Acme public product catalog</h1><p>Browse useful engineering kits and discover the right tools for your project.</p><article><h3><a href="/items/robot">Robot Kit</a></h3></article><a rel="next" href="/page2">next</a><a href="/delete">Delete</a><form method="post" action="/danger"><button>Buy</button></form><script>document.cookie="demo_seen=yes; path=/"</script></main>',
            '/category/engineering':'<title>Engineering</title><main><h1>Engineering kits</h1><p>Explore engineering kits, discover available tools, and browse the technical catalog for your next project.</p></main>',
            '/items/robot':'<title>Robot Kit</title><main><h1>Robot Kit details</h1><p>This robot kit includes a programmable controller, sensors, wheels, and an engineering guide for learners.</p></main>',
            '/page2':'<title>More products</title><main><h1>Catalog page two</h1><p>These are the next catalog results with different products, including solar kits, motors, and electronics.</p></main>',
        }
        if self.path=='/': self.home_requests.append(self.headers.get('Cookie',''))
        self.send_response(500 if self.path=='/page2' and self.broken else 200)
        body=content.get(self.path,'Not found').replace('href="/items/robot"','href="/items/robot" aria-label="View the full Robot Kit details"')
        if self.path=='/page2':
            body='<title>More products</title><header>Navigation and product catalog header with enough text to render before the collection loads.</header><main>BACK Loading collection...</main><script>setTimeout(()=>document.querySelector("main").innerHTML="<h1>Catalog page two</h1><p>These are the next catalog results with different products, including solar kits, motors, and electronics.</p>",2500)</script>'
        body=body.replace('<main>','<script src="/asset.js"></script><main>')
        self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(body.encode())

async def run():
    server=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    real_connect=asyncio.open_connection
    async def connect(host,port,*args,**kwargs):
        return await real_connect(host,server.server_port if host=='127.0.0.1' and port==80 else port,*args,**kwargs)
    async def resolver(host,port):
        assert host=='fixture.example'
        return ['127.0.0.1']
    try:
        events=[]
        async def emit(event): events.append(event)
        with patch('safe_proxy.asyncio.open_connection',side_effect=connect):
            await run_browser_demo('http://fixture.example/',emit,resolver=resolver)
            workflows=[event for event in events if event['type']=='workflow_finished']
            assert len(workflows)==3 and all(item['status']=='succeeded' for item in workflows),workflows
            observations=[event for event in events if event['type']=='observation']
            assert len(observations)==6 and all(item['verified'] for item in observations)
            assert 'Compressed asset loaded.' in observations[0]['after']['text'],'The compressed cached JavaScript was not executed'
            assert 'Catalog page two' in observations[-1]['after']['text'],'The loading placeholder was counted as product content'
            assert all(item['screenshot'].startswith('data:image/jpeg;base64,') for item in observations)
            assert all(item['before']['url']!=item['after']['url'] for item in observations if item['action']=='click')
            assert not Fixture.posts
            assert Fixture.asset_requests==2,f'Expected one asset download per cookie variant, got {Fixture.asset_requests}'
            assert '/delete' not in [item['targetUrl'] for item in observations]
            first_count=len(Fixture.home_requests)
            Fixture.broken=True
            events.clear()
            await run_browser_demo('http://fixture.example/',emit,resolver=resolver)
            workflows=[event for event in events if event['type']=='workflow_finished']
            assert [item['status'] for item in workflows].count('failed')==1,workflows
            bad=[event for event in events if event['type']=='observation' and event['action']=='click' and '/page2' in event['targetUrl']]
            assert bad and not bad[0]['verified'] and not bad[0]['checks']['httpOk']
            assert Fixture.home_requests[0]=='' and Fixture.home_requests[first_count]=='','Browser contexts shared cookies'
            stop=threading.Event()
            async def cancel(event):
                if event['type']=='observation':stop.set()
            try:
                await run_browser_demo('http://fixture.example/',cancel,stop,resolver=resolver)
                raise AssertionError('Cancellation did not stop the browser')
            except asyncio.CancelledError:pass
        print('PASS: three actual workflows, six verified actions, screenshots, isolated cookies, HTTP failure not successful, cancellation, no form submissions')
    finally:
        server.shutdown();server.server_close()

if __name__=='__main__':asyncio.run(run())
