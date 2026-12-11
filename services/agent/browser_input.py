"""In-process, lease-bound answer channel for a currently open browser."""
import asyncio
import threading
import time
from discovery_errors import DiscoveryError


class InputChannel:
    def __init__(self,lease_id,stop):
        self.lease_id=lease_id
        self.stop=stop
        self.lock=threading.Lock()
        self.pending=None
        self.answer=None
        self.paused=False
        self.pause_ack=False

    async def checkpoint(self):
        while True:
            if self.stop.is_set():raise asyncio.CancelledError()
            with self.lock:
                if not self.paused:
                    self.pause_ack=False
                    return
                self.pause_ack=True
            await asyncio.sleep(.1)

    def control(self,paused):
        with self.lock:
            self.paused=paused
            if not paused:self.pause_ack=False
            return self.pause_ack

    async def hold(self):
        self.control(True)
        await self.checkpoint()

    async def ask(self,question):
        with self.lock:
            self.pending=question
            self.answer=None
        deadline=time.monotonic()+300
        while time.monotonic()<deadline:
            await self.checkpoint()
            if self.stop.is_set():raise asyncio.CancelledError()
            with self.lock:
                if self.answer is not None:return self.answer
            await asyncio.sleep(.25)
        raise DiscoveryError('No response was received within five minutes. Start a new browser run when you are ready.')

    def submit(self,question_id,answer):
        with self.lock:
            if not self.pending or self.pending['id']!=question_id:return False
            if self.answer is not None:return self.answer==answer
            if answer.get('optionId') not in {item['id'] for item in self.pending['options']}:return False
            fields={field['id']:field for field in self.pending.get('fields',[])}
            if any(key not in fields or not isinstance(value,bool) for key,value in answer.get('fields',{}).items()):return False
            if any(field['required'] and not answer.get('fields',{}).get(key,False) for key,field in fields.items()):return False
            self.answer=answer
            return True


channels={}
channels_lock=threading.Lock()
