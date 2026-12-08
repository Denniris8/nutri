import unittest

import server


class OcrApiTest(unittest.TestCase):
    def test_accepts_supported_image_with_bounded_length(self):
        self.assertEqual(server.validate_upload("image/jpeg", "100"), (200, (100, ".jpg")))

    def test_rejects_oversized_and_non_image_uploads(self):
        self.assertEqual(server.validate_upload("image/jpeg", str(server.MAX_UPLOAD_BYTES + 1)), (413, None))
        self.assertEqual(server.validate_upload("application/pdf", "100"), (415, None))

    def test_rejects_missing_or_invalid_length(self):
        self.assertEqual(server.validate_upload("image/png", None), (400, None))
        self.assertEqual(server.validate_upload("image/png", "0"), (400, None))


if __name__ == "__main__":
    unittest.main()
