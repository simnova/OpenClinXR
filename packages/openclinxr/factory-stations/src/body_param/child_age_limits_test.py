"""CH2 age limits for child bodies: 5 refused, 6 and 17 build, 18 adult.

Each assertion fails without its rule (the under-6 refusal, the 6 floor).
"""
import unittest

from phenotype_macros import child_body_age_refusal


class ChildBodyAgeLimitsTest(unittest.TestCase):
    def test_age_5_refused_below_6(self):
        refusal = child_body_age_refusal(5)
        self.assertIsNotNone(refusal)
        self.assertIn("below 6", refusal)

    def test_age_6_builds(self):
        self.assertIsNone(child_body_age_refusal(6))

    def test_age_17_builds(self):
        self.assertIsNone(child_body_age_refusal(17))

    def test_age_18_is_the_adult_path_not_a_child_refusal(self):
        self.assertIsNone(child_body_age_refusal(18))

    def test_fractional_under_6_refused(self):
        self.assertIsNotNone(child_body_age_refusal(5.5))

    def test_nan_refused(self):
        self.assertIsNotNone(child_body_age_refusal(float("nan")))

    def test_missing_age_left_to_the_callers_required_field_refusal(self):
        self.assertIsNone(child_body_age_refusal(None))
        self.assertIsNone(child_body_age_refusal("8"))


if __name__ == "__main__":
    unittest.main()
