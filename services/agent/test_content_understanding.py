import unittest
from unittest.mock import patch

from content_understanding import (
    WebsiteUnderstanding,
    clean_website_text,
    format_understood_offers,
    understand_website_content,
)


class ContentUnderstandingTests(unittest.TestCase):
    def test_clean_website_text_removes_nav_and_duplicates(self):
        raw = (
            "Skip to Main content\n"
            "Keyboard shortcuts\n"
            "Ultimate brand sale\n"
            "Starting ₹299\n"
            "Ultimate brand sale\n"
            "Hello, sign in\n"
            "Back to top\n"
        )
        cleaned = clean_website_text(raw)
        self.assertNotIn("Skip to Main content", cleaned)
        self.assertNotIn("Hello, sign in", cleaned)
        self.assertEqual(cleaned.count("Ultimate brand sale"), 1)
        self.assertIn("Starting ₹299", cleaned)

    def test_understand_website_content_dedupes_and_formats(self):
        mock_parsed = WebsiteUnderstanding.model_validate({
            "website": "https://www.amazon.in/",
            "offers": [
                {
                    "offer_name": "Ultimate brand sale",
                    "description": "Smart wearables and accessories",
                    "price": 1099,
                    "price_condition": "Starting",
                    "terms_and_conditions": "*T&C apply",
                },
                {
                    "offer_name": "Ultimate brand sale",
                    "description": "Duplicate entry",
                    "price": 1099,
                    "price_condition": "Starting",
                    "terms_and_conditions": "",
                },
            ],
        })
        with patch("content_understanding.gemini_json", return_value=mock_parsed):
            res = understand_website_content(
                "https://www.amazon.in/",
                "Ultimate brand sale Starting ₹1,099 Smart wearables *T&C apply",
            )
            self.assertEqual(len(res["offers"]), 1)
            self.assertEqual(res["offers"][0]["offer_name"], "Ultimate brand sale")
            formatted = format_understood_offers(res)
            self.assertIn("Ultimate brand sale", formatted)
            self.assertIn("1099 (Starting)", formatted)
            self.assertNotIn("https://", formatted)


if __name__ == "__main__":
    unittest.main()
