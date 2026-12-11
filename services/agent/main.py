
import asyncio
import logging
import os
import secrets
import threading
import queue
import json
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse,Response
from pydantic import BaseModel, Field
from knowledge import discover_product
from discovery_errors import DiscoveryError
from browser_demo import run_browser_demo, explore_live_page
from browser_executor import execute_browser_action, close_browser_session, cancel_browser_action
from product_scraper import scrape_products
from content_understanding import understand_website_content
from browser_input import InputChannel,channels,channels_lock
from conversation import ChatRequest,contextual_answer
from voice import SpeechInput,SpeechOutput,transcribe,synthesize

load_dotenv(Path(__file__).with_name('.env'))
discovery_slot = threading.BoundedSemaphore(1)

app = FastAPI(title="MetaMate AI Agent")

_cors_origins = [
    o.strip().rstrip("/")
    for o in os.environ.get("CORS_ORIGINS", os.environ.get("WEB_ORIGIN", "")).split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins if _cors_origins and "*" not in _cors_origins else [],
    allow_origin_regex=r"https?://.*" if not _cors_origins or "*" in _cors_origins else None,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

def require_internal(authorization):
    token=os.environ.get('AGENT_INTERNAL_TOKEN','')
    if not token or not secrets.compare_digest(authorization.encode(),f'Bearer {token}'.encode()):raise HTTPException(401,'Agent authentication failed.')

@app.post('/voice/transcribe')
def voice_transcribe(request:SpeechInput,authorization:str=Header(default='')):
    require_internal(authorization)
    try:return transcribe(request)
    except DiscoveryError as error:raise HTTPException(error.status,str(error)) from None

@app.post('/voice/synthesize')
def voice_synthesize(request:SpeechOutput,authorization:str=Header(default='')):
    require_internal(authorization)
    try:return Response(synthesize(request),media_type='audio/wav',headers={'Cache-Control':'no-store'})
    except DiscoveryError as error:raise HTTPException(error.status,str(error)) from None


class ExploreRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    query: str = Field(min_length=1, max_length=2000)
    navigation: list[dict] = Field(default_factory=list, max_length=60)
    currentUrl: str | None = Field(default=None, max_length=2000)


class BrowserExecuteRequest(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=120)
    browser_session_id: str = Field(min_length=1, max_length=120)
    intent: str = Field(min_length=1, max_length=80)
    current_url: str = Field(min_length=1, max_length=2000)
    product_url: str | None = Field(default=None, max_length=2000)
    target_section: str = Field(default='overview', max_length=120)
    customer_question: str = Field(default='', max_length=2000)
    navigation: list[dict] = Field(default_factory=list, max_length=60)
    login_credentials: dict | None = None
    action_plan: dict | None = None


class BrowserCancelRequest(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=120)
    browser_session_id: str = Field(min_length=1, max_length=120)
    action_id: str = Field(min_length=1, max_length=120)


class BrowserCloseRequest(BaseModel):
    conversation_id: str = Field(min_length=1, max_length=120)
    browser_session_id: str = Field(min_length=1, max_length=120)


@app.post('/browser/execute')
def browser_execute(request: BrowserExecuteRequest, authorization: str = Header(default='')):
    require_internal(authorization)
    try:
        return execute_browser_action(
            conversation_id=request.conversation_id,
            browser_session_id=request.browser_session_id,
            intent=request.intent,
            current_url=request.current_url,
            product_url=request.product_url or request.current_url,
            target_section=request.target_section,
            customer_question=request.customer_question,
            navigation=request.navigation,
            login_credentials=request.login_credentials,
            action_plan=request.action_plan,
        )
    except DiscoveryError as error:
        raise HTTPException(error.status, str(error)) from None
    except TimeoutError:
        logging.warning("Browser execution timed out for %s", request.current_url)
        return {
            'success': False,
            'current_url': request.current_url,
            'page_title': '',
            'visible_section': request.target_section,
            'extracted_content': '',
            'screenshot_available': False,
            'action_completed': False,
            'error': 'Browser execution timed out while loading the page.',
        }
    except Exception:
        logging.exception("Browser execution failed for %s", request.current_url)
        return {
            'success': False,
            'current_url': request.current_url,
            'page_title': '',
            'visible_section': request.target_section,
            'extracted_content': '',
            'screenshot_available': False,
            'action_completed': False,
            'error': 'Browser execution timed out or could not complete.',
        }


@app.post('/browser/cancel')
def browser_cancel(request: BrowserCancelRequest, authorization: str = Header(default='')):
    require_internal(authorization)
    return {'cancelled': cancel_browser_action(request.conversation_id, request.browser_session_id, request.action_id)}


@app.post('/browser/session/close')
def browser_session_close(request: BrowserCloseRequest, authorization: str = Header(default='')):
    require_internal(authorization)
    close_browser_session(request.conversation_id, request.browser_session_id)
    return {'closed': True}


class ScrapeProductsRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    max_pages: int = Field(default=20, ge=1, le=20)


@app.post('/scrape-products')
def scrape_products_endpoint(request: ScrapeProductsRequest, authorization: str = Header(default='')):
    require_internal(authorization)
    try:
        return asyncio.run(asyncio.wait_for(scrape_products(request.url, max_pages=request.max_pages), timeout=120))
    except DiscoveryError as error:
        raise HTTPException(error.status, str(error)) from None
    except Exception:
        raise HTTPException(502, 'Could not extract structured products from this page.') from None


class UnderstandContentRequest(BaseModel):
    website: str = Field(min_length=1, max_length=2000)
    content: str = Field(min_length=1, max_length=20000)


@app.post('/understand-content')
def understand_content_endpoint(request: UnderstandContentRequest, authorization: str = Header(default='')):
    require_internal(authorization)
    return understand_website_content(request.website, request.content)


@app.post('/explore-page')
def explore_page(request: ExploreRequest, authorization: str = Header(default='')):
    require_internal(authorization)
    try:
        return asyncio.run(asyncio.wait_for(explore_live_page(request.url, request.query, request.navigation, request.currentUrl), timeout=30))
    except DiscoveryError as error:
        raise HTTPException(error.status, str(error)) from None
    except Exception:
        raise HTTPException(502, 'Could not inspect the live website page right now.') from None


@app.post('/chat')
def chat(request:ChatRequest,authorization:str=Header(default='')):
    token=os.environ.get('AGENT_INTERNAL_TOKEN','')
    if not token or not secrets.compare_digest(authorization.encode(),f'Bearer {token}'.encode()):raise HTTPException(401,'Agent authentication failed.')
    try:return contextual_answer(request)
    except DiscoveryError as error:raise HTTPException(error.status,str(error)) from None


class DiscoveryRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)


class DemonstrationRequest(DiscoveryRequest):
    runId: str = Field(pattern=r'^[a-f0-9-]{36}$')
    leaseId: str = Field(pattern=r'^[a-f0-9-]{36}$')
    interactive: bool = False


class BrowserAnswer(BaseModel):
    leaseId: str
    questionId: str
    optionId: str = Field(max_length=180)
    fields: dict[str,bool] = Field(default_factory=dict)

class BrowserControl(BaseModel):
    leaseId:str
    paused:bool

@app.post('/demonstrate/{run_id}/control')
def browser_control(run_id:str,request:BrowserControl,authorization:str=Header(default='')):
    require_internal(authorization)
    with channels_lock:channel=channels.get(run_id)
    if not channel or channel.lease_id!=request.leaseId:raise HTTPException(409,'Browser session changed.')
    return {'paused':channel.control(request.paused)}


@app.post('/demonstrate/{run_id}/answers')
def browser_answer(run_id: str,answer: BrowserAnswer,authorization: str=Header(default='')):
    token=os.environ.get('AGENT_INTERNAL_TOKEN','')
    if not token or not secrets.compare_digest(authorization.encode(),f'Bearer {token}'.encode()):raise HTTPException(401,'Agent authentication failed.')
    with channels_lock:channel=channels.get(run_id)
    if not channel or channel.lease_id!=answer.leaseId:raise HTTPException(409,'The browser session has ended or changed.')
    if not channel.submit(answer.questionId,{'optionId':answer.optionId,'fields':answer.fields}):raise HTTPException(409,'This browser question is no longer pending or the answer is invalid.')
    return {'accepted':True}


@app.post('/demonstrate')
def demonstrate(request: DemonstrationRequest, authorization: str = Header(default='')):
    token = os.environ.get('AGENT_INTERNAL_TOKEN', '')
    if not token:
        raise HTTPException(503, 'AGENT_INTERNAL_TOKEN is not configured.')
    if not secrets.compare_digest(authorization, f'Bearer {token}'):
        raise HTTPException(401, 'Agent authentication failed.')
    if not discovery_slot.acquire(blocking=False):
        raise HTTPException(429, 'The browser is busy. Please retry shortly.')
    events = queue.Queue(maxsize=32)
    stop = threading.Event()
    channel=InputChannel(request.leaseId,stop)
    with channels_lock:channels[request.runId]=channel
    def execute():
        async def emit(event):
            if not stop.is_set():
                events.put_nowait(event)
        async def run():
            await asyncio.wait_for(run_browser_demo(request.url, emit, stop,ask=channel.ask,checkpoint=channel.checkpoint,after_verified=channel.hold if request.interactive else None), timeout=900)
        try:
            asyncio.run(run())
        except DiscoveryError as error:
            events.put_nowait({'type': 'error', 'message': str(error)})
        except asyncio.CancelledError:
            pass
        except Exception:
            events.put_nowait({'type': 'error', 'message': 'The browser demonstration was interrupted or timed out. No unverified action counts as successful.'})
        finally:
            with channels_lock:
                if channels.get(request.runId) is channel:channels.pop(request.runId,None)
            discovery_slot.release()
            try: events.put_nowait(None)
            except queue.Full: pass
    thread = threading.Thread(target=execute, daemon=True)
    thread.start()
    async def stream():
        try:
            while True:
                try:
                    event = await asyncio.to_thread(events.get, True, 1)
                except queue.Empty:
                    if not thread.is_alive(): break
                    continue
                if event is None: break
                yield json.dumps(event, ensure_ascii=True) + '\n'
        finally:
            stop.set()
    return StreamingResponse(stream(), media_type='application/x-ndjson', headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})


@app.post('/discover')
def discover(request: DiscoveryRequest, authorization: str = Header(default='')):
    token = os.environ.get('AGENT_INTERNAL_TOKEN', '')
    if not token:
        raise HTTPException(503, 'AGENT_INTERNAL_TOKEN is missing from the Python agent configuration.')
    if not secrets.compare_digest(authorization, f'Bearer {token}'):
        raise HTTPException(401, 'Agent authentication failed.')
    if not discovery_slot.acquire(blocking=False):
        raise HTTPException(429, 'The discovery browser is busy. Please retry shortly.')
    try:
        # A dedicated loop supports Playwright subprocesses on Windows as well.
        async def run():
            return await asyncio.wait_for(discover_product(request.url), timeout=180)
        return asyncio.run(run())
    except DiscoveryError as error:
        raise HTTPException(error.status, str(error)) from None
    except asyncio.TimeoutError:
        raise HTTPException(504, 'Website discovery timed out. Try a smaller public website.') from None
    except Exception:
        raise HTTPException(502, 'Website discovery could not finish. Please retry.') from None
    finally:
        discovery_slot.release()


class PlanRequest(BaseModel):
    productName: str = Field(min_length=1, max_length=2000)
    goal: str = Field(min_length=1, max_length=2000)
    productKnowledge: dict | None = None


@app.post("/plans")
def prepare_plan(request: PlanRequest):
    """Prepare a template outline; does not explore a URL or call a model."""
    if request.productKnowledge:
        knowledge = request.productKnowledge
        return {
            "kind": "outline",
            "source": "discovered_product",
            "notice": "Outline based on discovered public product knowledge. Proposed workflows have not been executed or verified.",
            "steps": [
                {"title": "Understand the prospect", "description": f"Confirm the goal: {request.goal}"},
                {"title": "Introduce the product", "description": knowledge.get("summary", request.productName)},
                *[{"title": feature["name"], "description": feature["description"]} for feature in knowledge.get("features", [])[:4]],
                {"title": "Questions and next steps", "description": "Route uncertain, login-only, pricing, and custom setup questions to a team member."},
            ],
        }
    return {
        "kind": "outline",
        "source": "template",
        "notice": "Starter outline based on your inputs. The browser demo separately executes and verifies supported public workflows.",
        "steps": [
            {"title": "Understand the prospect", "description": f"Confirm the goal: {request.goal}"},
            {"title": "Introduce the product", "description": f"Introduce {request.productName} and confirm which workflow is most relevant."},
            {"title": "Walk through the workflow", "description": "Start the isolated browser demo to execute supported public workflows and review the verified observations."},
            {"title": "Questions and next steps", "description": "Capture questions and route pricing, custom setup, and uncertain answers to a team member."},
        ],
    }

@app.get("/health")
def health():
    return {
        "success": True,
        "message": "MetaMate AI Agent is running"
    }
