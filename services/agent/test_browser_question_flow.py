"""Actual Chromium: questions answered by API-style data, never manual browser clicks."""
import asyncio
import threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from unittest.mock import patch
from browser_demo import run_browser_demo

class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        if self.path=='/robots.txt':
            self.send_response(200);self.end_headers();self.wfile.write(b'User-agent: *\nAllow: /');return
        home='''<title>Acme</title><main id="content" style="display:none"><h1>Public catalog</h1><p>Browse engineering kits, see item details, and explore more results in this public product catalog.</p><aside><a href="/category/kits">Kits</a></aside><article><a href="/item/robot">Robot Kit</a></article><a rel="next" href="/page2">next</a></main><div role="dialog" id="gate"><h1>Are you of legal drinking age?</h1><button onclick="remember()">YES</button><button onclick="document.querySelector('#gate').innerHTML='Access declined. You cannot enter.'">NO</button></div><script>
function remember(){document.querySelector('#gate').innerHTML='<h2>Remember your choice?</h2><label><input type="checkbox" id="remember">Remember me</label><button onclick="enter()">Continue</button>'}
function enter(){sessionStorage.setItem('verified','yes');sessionStorage.setItem('remember',document.querySelector('#remember').checked?'yes':'no');document.querySelector('#gate').remove();document.querySelector('#content').style.display='block'}
if(sessionStorage.getItem('verified')==='yes'){document.querySelector('#gate').remove();document.querySelector('#content').style.display='block'}
</script>'''
        body=home if self.path=='/' else '<title>Results</title><main><h1>'+self.path+'</h1><p>Detailed public product information for this selected page, including available items and specifications.</p></main>'
        self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(body.encode())

async def run():
    server=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    original=asyncio.open_connection
    async def connect(host,port,*args,**kwargs):return await original(host,server.server_port if host=='127.0.0.1' and port==80 else port,*args,**kwargs)
    async def resolver(host,port):return ['127.0.0.1']
    try:
        with patch('safe_proxy.asyncio.open_connection',side_effect=connect):
            for preference in (True,False):
                events=[];questions=[]
                async def emit(event):events.append(event)
                async def answer(question):
                    questions.append(question)
                    await asyncio.sleep(.2)
                    option=next(item for item in question['options'] if item['label'] in ('YES','Continue'))
                    return {'optionId':option['id'],'fields':{field['id']:preference for field in question['fields']}}
                await run_browser_demo('http://fixture.example/',emit,resolver=resolver,ask=answer)
                assert len(questions)==2,questions
                assert len([event for event in events if event['type']=='input_result' and event['verified']])==2
                assert len([event for event in events if event['type']=='workflow_finished' and event['status']=='succeeded'])==3
            events=[]
            async def decline(question):return {'optionId':next(item['id'] for item in question['options'] if item['label']=='NO'),'fields':{}}
            try:await run_browser_demo('http://fixture.example/',emit,resolver=resolver,ask=decline)
            except asyncio.CancelledError:pass
            assert any(event['type']=='stopped' for event in events)
            assert not any(event['type']=='workflow_finished' for event in events)
        print('PASS: agent answers age and remember dialogs, resumes same browser, supports both checkbox preferences, verifies three workflows, respects age denial')
    finally:server.shutdown();server.server_close()

if __name__=='__main__':asyncio.run(run())
