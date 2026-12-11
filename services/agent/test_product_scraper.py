import unittest
from product_scraper import (
    _extract_from_json_blob,
    _validate_and_finalize,
    format_products_for_context,
    parse_abv,
    parse_age_years,
    parse_price,
    parse_volume_ml,
)


class ProductScraperTests(unittest.TestCase):
    def test_price_volume_abv_age_parsing(self):
        self.assertEqual(parse_price("₦1,250,000"), (1250000.0, None, "NGN", "₦1,250,000"))
        self.assertEqual(parse_price("$120 - $180"), (120.0, 180.0, "USD", "$120 - $180"))
        self.assertEqual(parse_price("Price on request"), (None, None, None, "Price on request"))
        self.assertEqual(parse_volume_ml("Macallan 12 Year Old 70cl"), 700)
        self.assertEqual(parse_volume_ml("75cl"), 750)
        self.assertEqual(parse_volume_ml("1L"), 1000)
        self.assertEqual(parse_abv("40% ABV"), 40.0)
        self.assertEqual(parse_age_years("Glenfiddich 18 Year Old Single Malt"), 18)
        self.assertIsNone(parse_age_years("Reserve Blend"))

    def test_json_extraction_and_validation(self):
        blob = {
            "products": [
                {"title": "Macallan 12 Year Old 70cl", "price": "₦125,000", "vendor": "Macallan", "url": "/products/macallan-12"},
                {"title": "Macallan 12 Year Old 70cl", "price": "₦125,000", "vendor": "Macallan", "url": "/products/macallan-12"},
                {"title": "Add to cart", "price": "₦0"},
            ]
        }
        raw = _extract_from_json_blob(blob, "https://www.no8reserve.com")
        result = _validate_and_finalize("https://www.no8reserve.com/store", "network_api", ["https://www.no8reserve.com/store"], raw, [])
        self.assertEqual(result["product_count"], 1)
        self.assertEqual(result["issues"]["duplicates_removed"], 1)
        p = result["products"][0]
        self.assertEqual(p["price"], 125000.0)
        self.assertEqual(p["currency"], "NGN")
        self.assertEqual(p["volume_ml"], 700)
        self.assertEqual(p["age_years"], 12)
        self.assertEqual(p["category"], "whisky")
        self.assertTrue(p["category_inferred"])
        self.assertEqual(p["url"], "https://www.no8reserve.com/products/macallan-12")

        ctx = format_products_for_context(result)
        self.assertIn("Macallan 12 Year Old 70cl", ctx)
        self.assertNotIn("https://", ctx)


if __name__ == "__main__":
    unittest.main()
