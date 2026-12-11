import unittest
from speech import to_speech_text


class SpeechCleaningTests(unittest.TestCase):
    def test_required_examples(self):
        self.assertEqual(
            to_speech_text("From Evening Combo | Dailyneed (https://www.dailyneed.com/products/evening-combo)"),
            "From Evening Combo by Dailyneed.",
        )
        self.assertEqual(
            to_speech_text("[View Product](https://example.com/product)"),
            "View Product.",
        )
        self.assertEqual(
            to_speech_text("Price: ₹2,499. [Read more](https://example.com)"),
            "Price: ₹2,499. Read more.",
        )

    def test_strips_markdown_html_and_urls(self):
        cleaned = to_speech_text(
            "### **Overview**\n![img](https://a.com/x.png) Visit www.example.com <br/> Price: $1,299."
        )
        self.assertNotIn("http", cleaned)
        self.assertNotIn("www.", cleaned)
        self.assertNotIn("**", cleaned)
        self.assertNotIn("<br/>", cleaned)
        self.assertIn("Price: $1,299.", cleaned)


if __name__ == "__main__":
    unittest.main()
