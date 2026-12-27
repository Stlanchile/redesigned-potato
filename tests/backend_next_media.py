"""Full B06 acceptance uses the installed offline media tools."""

import subprocess
from unittest import TestCase

from backend_next_support import Scene


class Media(TestCase):
    def test_mp4_packet_and_stream_validation(self):
        scene = Scene(self)
        a, b = scene.a, scene.b
        mid = a.create()
        raw = subprocess.run(
            [
                'ffmpeg',
                '-v',
                'error',
                '-f',
                'lavfi',
                '-i',
                'color=c=blue:s=32x32:r=2',
                '-frames:v',
                '2',
                '-an',
                '-c:v',
                'mpeg4',
                '-threads',
                '1',
                '-movflags',
                'frag_keyframe+empty_moov',
                '-f',
                'mp4',
                'pipe:1',
            ],
            capture_output=True,
            timeout=10,
            check=True,
        ).stdout
        clip = a.upload(mid, 'EX-ROAD', 'video', 'exercise.mp4', raw)
        stream = clip['preview']
        self.assertEqual((stream['width'], stream['height'], stream['codec_name']), (32, 32, 'mpeg4'))
        self.assertEqual(int(stream['nb_read_packets']), 2)
        self.assertEqual(b.call(clip['download_url'], raw=True), raw)
        a.upload(mid, 'EX-ROAD', 'video', 'truncated.mp4', raw[: raw.index(b'moof') - 4], expect=400)
        self.assertEqual(b.call('timeline?kind=video')['total'], 1)
