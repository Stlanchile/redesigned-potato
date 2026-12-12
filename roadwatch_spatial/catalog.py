"""Inventory membership is explicit. Schematic lines never enter the catalog."""
import json
from pathlib import Path

CATALOG = json.loads(Path(__file__).with_name('catalog.json').read_text(encoding='utf8'))
SECTIONS = {s['id']: s for s in CATALOG['sections']}
POINTS = {s['point_id']: s for s in SECTIONS.values()}
ASSETS = {a['id']: a for a in CATALOG['assets']}
ADJACENCY = {key: [] for key in SECTIONS}
for edge in CATALOG['relationships']:
    ADJACENCY[edge['source']].append(edge)
    ADJACENCY[edge['target']].append(edge)


def section_for(key):
    return SECTIONS[ASSETS[key]['section_id']] if key in ASSETS else POINTS.get(key)


def semantic(key, fixture):
    section = section_for(key)
    if not section or (not fixture and ASSETS.get(key, {}).get('provenance') == 'demo'):
        return None
    return dict(id=key, tunnel_id=CATALOG['tunnel_id'], section_id=section['id'],
                point_id=section['point_id'], catalog_version=CATALOG['version'])
