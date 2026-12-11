import asyncio
import threading
import unittest
from browser_input import InputChannel
from main import app


class InputTests(unittest.TestCase):
    def test_channel_accepts_only_current_question_options_and_checkboxes(self):
        async def run():
            channel=InputChannel('lease',threading.Event())
            task=asyncio.create_task(channel.ask({'id':'question-1','options':[{'id':'yes','label':'Yes'}],'fields':[{'id':'remember','required':False}]}))
            await asyncio.sleep(0)
            self.assertFalse(channel.submit('stale',{'optionId':'yes','fields':{}}))
            self.assertFalse(channel.submit('question-1',{'optionId':'unknown','fields':{}}))
            self.assertFalse(channel.submit('question-1',{'optionId':'yes','fields':{'remember':'yes'}}))
            self.assertTrue(channel.submit('question-1',{'optionId':'yes','fields':{'remember':False}}))
            self.assertEqual(await task,{'optionId':'yes','fields':{'remember':False}})
            self.assertTrue(channel.submit('question-1',{'optionId':'yes','fields':{'remember':False}}))
            self.assertFalse(channel.submit('question-1',{'optionId':'yes','fields':{'remember':True}}))
        asyncio.run(run())

    def test_cancelled_input_does_not_resume_browser(self):
        async def run():
            stop=threading.Event();stop.set()
            channel=InputChannel('lease',stop)
            with self.assertRaises(asyncio.CancelledError):
                await channel.ask({'id':'q','options':[],'fields':[]})
        asyncio.run(run())

    def test_answer_route_is_documented(self):
        self.assertIn('/demonstrate/{run_id}/answers',app.openapi()['paths'])
