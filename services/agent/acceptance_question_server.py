"""Explicit test service: only the controlled fixture.example host is reachable."""
import asyncio
import threading
from http.server import ThreadingHTTPServer
from unittest.mock import patch
import uvicorn
import main
from browser_demo import run_browser_demo
from test_browser_question_flow import Fixture

server=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
original=asyncio.open_connection
async def connect(host,port,*args,**kwargs):
    return await original(host,server.server_port if host=='127.0.0.1' and port==80 else port,*args,**kwargs)
async def resolve_fixture(host,port):
    if host!='fixture.example':raise ValueError('This acceptance service only supports fixture.example')
    return ['127.0.0.1']
async def demonstrate(url,emit,stop=None,**kwargs):
    return await run_browser_demo(url,emit,stop,resolver=resolve_fixture,ask=kwargs.get('ask'))

if __name__=='__main__':
    threading.Thread(target=server.serve_forever,daemon=True).start()
    main.run_browser_demo=demonstrate
    try:
        with patch('safe_proxy.asyncio.open_connection',side_effect=connect):
            uvicorn.run(main.app,host='127.0.0.1',port=8011)
    finally:server.shutdown();server.server_close()
