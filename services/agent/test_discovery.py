import asyncio
import json
import unittest
from unittest.mock import patch

from pydantic import ValidationError

from discovery_errors import DiscoveryError
from knowledge import Analysis, analyze_pages
from safe_proxy import validate_url, resolve_public


class UrlSafetyTests(unittest.TestCase):
    def test_private_urls_and_unsupported_schemes_are_rejected(self):
        for url in ["http://localhost", "http://127.0.0.1", "http://169.254.169.254", "http://10.0.0.2", "http://[::1]", "http://[::ffff:127.0.0.1]", "file:///etc/passwd", "https://user:secret@example.com", "https://example.com:8000", "http://2130706433"]:
            with self.subTest(url=url), self.assertRaises(DiscoveryError):
                validate_url(url)
        self.assertEqual(validate_url("https://example.com/features#main"), "https://example.com/features")

    def test_dns_with_any_private_address_is_rejected(self):
        async def run():
            loop = asyncio.get_running_loop()
            async def records(*args, **kwargs):
                return [(2, 1, 6, '', ('93.184.216.34', 443)), (2, 1, 6, '', ('127.0.0.1', 443))]
            with patch.object(loop, 'getaddrinfo', side_effect=records):
                with self.assertRaises(DiscoveryError):
                    await resolve_public('example.com', 443)
        asyncio.run(run())


class KnowledgeTests(unittest.TestCase):
    def test_structured_output_rejects_missing_required_fields(self):
        with self.assertRaises(ValidationError):
            Analysis.model_validate({"productName": "Acme"})

    def test_invalid_model_citations_are_rejected(self):
        output = {"productName": "Acme", "summary": "Task management", "targetAudience": [], "features": [{"name": "Tasks", "description": "Track tasks", "sourceUrls": ["https://made-up.example"]}], "workflows": [], "limitations": []}
        response = {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(output)}]}}]}
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self, *args): return json.dumps(response).encode()
        with patch.dict('os.environ', {'GEMINI_API_KEY': 'fake-key'}), patch('knowledge.urlopen', return_value=Response()):
            with self.assertRaises(DiscoveryError):
                analyze_pages({"pages": [{"url": "https://example.com"}], "navigation": [], "warnings": []})

    def test_quota_error_is_safe_and_actionable(self):
        from urllib.error import HTTPError
        with patch.dict('os.environ', {'GEMINI_API_KEY': 'secret-never-show'}), patch('knowledge.urlopen', side_effect=HTTPError('https://google.example', 429, 'raw secret upstream content', {}, None)):
            with self.assertRaisesRegex(DiscoveryError, 'quota or rate limit') as caught:
                analyze_pages({"pages": [], "navigation": [], "warnings": []})
            self.assertNotIn('secret', str(caught.exception))

    def test_temporary_gemini_server_failure_is_retried_once(self):
        from urllib.error import HTTPError
        output = {"productName": "Acme", "summary": "Task management", "targetAudience": [], "features": [], "workflows": [], "limitations": []}
        response = {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": json.dumps(output)}]}}]}
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self, *args): return json.dumps(response).encode()
        with patch.dict('os.environ', {'GEMINI_API_KEY': 'fake-key'}), patch('knowledge.time.sleep'), patch('knowledge.urlopen', side_effect=[HTTPError('https://google.example', 503, 'temporary', {}, None), Response()]) as request:
            result = analyze_pages({"pages": [{"url": "https://example.com"}], "navigation": [], "warnings": []})
            self.assertEqual(request.call_count, 2)
            self.assertEqual(result['productName'], 'Acme')
