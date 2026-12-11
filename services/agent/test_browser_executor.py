import os
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from browser_executor import _keywords_for
from main import BrowserExecuteRequest, browser_execute


class BrowserExecutorTests(unittest.TestCase):
    def test_keywords_for_maps_intents_and_question(self):
        kws = _keywords_for("SHOW_PRICING", "pricing", "What is the annual cost?")
        self.assertIn("pricing", kws)
        self.assertIn("cost", kws)
        self.assertIn("annual", kws)

    def test_browser_execute_requires_internal_auth(self):
        req = BrowserExecuteRequest(
            conversation_id="conv-1",
            browser_session_id="bs-1",
            intent="SHOW_PRICING",
            current_url="https://example.com",
            target_section="pricing",
            customer_question="What is the price?",
        )
        with patch.dict(os.environ, {"AGENT_INTERNAL_TOKEN": "secret-token"}):
            with self.assertRaises(HTTPException) as ctx:
                browser_execute(req, authorization="Bearer wrong")
            self.assertEqual(ctx.exception.status_code, 401)

    def test_browser_execute_rejects_unsafe_private_urls(self):
        req = BrowserExecuteRequest(
            conversation_id="conv-1",
            browser_session_id="bs-1",
            intent="SHOW_PRICING",
            current_url="http://127.0.0.1:8080/admin",
            target_section="pricing",
            customer_question="What is the price?",
        )
        with patch.dict(os.environ, {"AGENT_INTERNAL_TOKEN": "secret-token"}):
            with self.assertRaises(HTTPException) as ctx:
                browser_execute(req, authorization="Bearer secret-token")
            self.assertEqual(ctx.exception.status_code, 422)

    def test_browser_execute_returns_structured_verification_contract(self):
        expected = {
            "success": True,
            "current_url": "https://example.com/pricing",
            "page_title": "Example Pricing",
            "visible_section": "pricing",
            "extracted_content": "Pro Plan: $49/mo",
            "headings": ["Pricing"],
            "screenshot": "data:image/jpeg;base64,/9j/4AAQ==",
            "screenshot_available": True,
            "action_completed": True,
        }
        req = BrowserExecuteRequest(
            conversation_id="conv-1",
            browser_session_id="bs-1",
            intent="SHOW_PRICING",
            current_url="https://example.com",
            target_section="pricing",
            customer_question="What is the price?",
        )
        with patch.dict(os.environ, {"AGENT_INTERNAL_TOKEN": "secret-token"}), patch(
            "main.execute_browser_action", return_value=expected
        ) as mocked:
            res = browser_execute(req, authorization="Bearer secret-token")
            self.assertEqual(res, expected)
            mocked.assert_called_once()


if __name__ == "__main__":
    unittest.main()
