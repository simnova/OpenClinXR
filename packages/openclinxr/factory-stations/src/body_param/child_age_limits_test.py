"""CH2/CH2b age limits: one classification decides child/adult/refuse.

5.99 and under refuse; 6..17.x build a child (17.5 included); 18 is the
adult path; NaN, null and text refuse instead of reading as adults.
Each assertion fails without its rule.
"""
import unittest

from phenotype_macros import authored_age_classification, child_body_age_refusal


class ChildBodyAgeLimitsTest(unittest.TestCase):
    def test_age_5_refused_below_6(self):
        refusal = child_body_age_refusal(5)
        self.assertIsNotNone(refusal)
        self.assertIn("below 6", refusal)

    def test_fractional_under_6_refused(self):
        self.assertIsNotNone(child_body_age_refusal(5.99))
        self.assertEqual(authored_age_classification(5.99), "under_6")

    def test_age_6_builds(self):
        self.assertIsNone(child_body_age_refusal(6))
        self.assertEqual(authored_age_classification(6), "child")

    def test_age_17_and_17_5_are_children(self):
        self.assertIsNone(child_body_age_refusal(17))
        self.assertIsNone(child_body_age_refusal(17.5))
        self.assertEqual(authored_age_classification(17.5), "child")

    def test_age_18_is_the_adult_path_not_a_child_refusal(self):
        self.assertIsNone(child_body_age_refusal(18))
        self.assertEqual(authored_age_classification(18), "adult")

    def test_nan_null_and_text_refused(self):
        for bad in (float("nan"), float("inf"), None, "8", True):
            self.assertEqual(authored_age_classification(bad), "invalid" if bad is not None else "missing", repr(bad))
            self.assertIsNotNone(child_body_age_refusal(bad), repr(bad))


if __name__ == "__main__":
    unittest.main()
