import tempfile
import unittest
from pathlib import Path

import mpfb_skin_sheet


class EmbedAlbedoMaterialResolutionTest(unittest.TestCase):
    def test_unlisted_subject_uses_materializer_name(self) -> None:
        self.assertEqual(
            mpfb_skin_sheet.skin_material_names_for_subject("adult_male_street_casual"),
            ("mpfb_skin_adult_male_street_casual",),
        )

    def test_glb_without_candidate_material_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source.glb"
            output = root / "output.glb"
            source.write_bytes(
                mpfb_skin_sheet._pack_glb(
                    {
                        "asset": {"version": "2.0"},
                        "buffers": [{"byteLength": 0}],
                        "materials": [{"name": "mpfb_skin_someone_else"}],
                    },
                    b"",
                )
            )

            with self.assertRaisesRegex(
                RuntimeError,
                r"candidate skin materials.*mpfb_skin_adult_male_street_casual"
                r".*materials found.*mpfb_skin_someone_else",
            ):
                mpfb_skin_sheet.embed_skin_albedo(
                    source,
                    output,
                    root / "unused.png",
                    skin_material_names=mpfb_skin_sheet.skin_material_names_for_subject(
                        "adult_male_street_casual"
                    ),
                )

            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
