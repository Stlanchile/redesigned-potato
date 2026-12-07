#!/usr/bin/env python3
"""Send a local image to the RoadWatch demo API (stdlib only)."""
import argparse
import base64
import json
import mimetypes
from pathlib import Path
from urllib.request import Request, urlopen

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('image', type=Path)
parser.add_argument('--url', default='http://127.0.0.1:8765/api/events')
parser.add_argument('--source', default='TRON1-01')
parser.add_argument('--location', default='ST-01 · P02')
parser.add_argument('--title', default='新上报图片 · 待分析')
a = parser.parse_args()
mime = mimetypes.guess_type(str(a.image))[0]
if mime not in ('image/jpeg', 'image/png', 'image/webp'):
    parser.error('use JPEG, PNG or WebP')
if a.image.stat().st_size > 3_200_000:
    parser.error('image must not exceed 3.2 MB')
data = {'source': a.source, 'location': a.location, 'title': a.title,
        'image': 'data:' + mime + ';base64,' + base64.b64encode(a.image.read_bytes()).decode('ascii')}
request = Request(a.url, data=json.dumps(data, ensure_ascii=False).encode('utf-8'),
                  headers={'Content-Type': 'application/json'}, method='POST')
with urlopen(request, timeout=10) as response:
    print(response.read().decode('utf-8'))
