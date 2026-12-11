import unittest

from pydantic import ValidationError
from main import PlanRequest, prepare_plan


class PlanTests(unittest.TestCase):
    def test_outline_uses_context_and_declares_template_source(self):
        plan = prepare_plan(PlanRequest(productName="Acme", goal="Explore onboarding"))
        self.assertEqual(plan["source"], "template")
        self.assertEqual(len(plan["steps"]), 4)
        self.assertIn("Explore onboarding", plan["steps"][0]["description"])
        self.assertIn("Acme", plan["steps"][1]["description"])

    def test_missing_or_empty_context_is_rejected(self):
        with self.assertRaises(ValidationError):
            PlanRequest(productName="", goal="")


if __name__ == "__main__":
    unittest.main()
