import asyncio,threading,unittest
from browser_input import InputChannel
class BrowserControlTests(unittest.IsolatedAsyncioTestCase):
    async def test_pause_ack_waits_for_action_boundary_and_resumes_same_channel(self):
        channel=InputChannel('lease',threading.Event())
        self.assertFalse(channel.control(True))
        task=asyncio.create_task(channel.checkpoint())
        await asyncio.sleep(.02)
        self.assertTrue(channel.control(True));self.assertFalse(task.done())
        channel.control(False);await asyncio.wait_for(task,1)
        self.assertEqual(channel.lease_id,'lease')
