"""python smoke_browser_demo.py https://books.toscrape.com report.json"""
import asyncio
import json
import sys
from pathlib import Path
from browser_demo import run_browser_demo

events=[]
async def emit(event):
    events.append(event)
    if event['type']=='workflow_finished': print(json.dumps({key:event[key] for key in ('workflowId','status','reason')}))

asyncio.run(run_browser_demo(sys.argv[1],emit))
path=Path(sys.argv[2]);path.parent.mkdir(parents=True,exist_ok=True)
path.write_text(json.dumps(events),encoding='utf-8')
finished=[event for event in events if event['type']=='workflow_finished']
if len(finished)!=3 or not all(event['status']=='succeeded' for event in finished):sys.exit(1)
print('PASS: all three live public workflows executed and verified; browser evidence saved.')
