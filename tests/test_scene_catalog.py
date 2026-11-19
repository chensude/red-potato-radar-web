"""Contract checks for the shipped backgrounds, without an image-provider call."""
import hashlib
import io
import unittest
from pathlib import Path

from PIL import Image

from radar import note_scenes
from radar.course_media import screen_replace


class SceneCatalogTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parents[1]

    def test_ten_distinct_calibrated_backgrounds(self):
        scenes = note_scenes.catalog(self.root)
        self.assertEqual(len(scenes), 10)
        self.assertEqual(sum(scene['mode'] == 'classroom' for scene in scenes), 5)
        self.assertEqual(sum(scene['mode'] == 'laptop' for scene in scenes), 5)
        hashes = set()
        slide = io.BytesIO()
        Image.new('RGB', (320, 180), '#E52137').save(slide, 'PNG')
        for scene in scenes:
            with self.subTest(scene=scene['id']):
                raw = scene['path'].read_bytes()
                hashes.add(hashlib.sha256(raw).hexdigest())
                with Image.open(io.BytesIO(raw)) as source:
                    self.assertGreaterEqual(min(source.size), 512)
                    self.assertGreater(source.height, source.width)
                    dimensions = source.size
                rendered = screen_replace(raw, slide.getvalue(), scene['corners'])
                with Image.open(io.BytesIO(rendered)) as result:
                    self.assertEqual(result.size, dimensions)
                    x = round(sum(point[0] for point in scene['corners']) / 4 * result.width)
                    y = round(sum(point[1] for point in scene['corners']) / 4 * result.height)
                    self.assertEqual(result.getpixel((x, y)), (229, 33, 55))
        self.assertEqual(len(hashes), 10)

    def test_catalog_does_not_expose_local_paths(self):
        public = note_scenes.public_catalog(self.root)['scenes']
        self.assertEqual(len(public), 10)
        for scene in public:
            self.assertEqual(set(scene), {'id', 'name', 'mode', 'url', 'corners'})
            self.assertTrue(scene['url'].startswith('/note-scenes/'))


if __name__ == '__main__':
    unittest.main()
