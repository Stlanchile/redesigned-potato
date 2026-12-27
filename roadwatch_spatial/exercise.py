"""Versioned exercise geography. No inference from Tuanshan station numbers."""

from .catalog import ASSETS, CATALOG, POINTS

VERSION = 'exercise-five-v1'
TUNNEL = 'EXERCISE-ONLY'
TERMINAL = 'TRON1-SIM'
AREAS = {
    'EX-ROAD': ('道路通行', ('road',)),
    'EX-CRACK': ('裂缝', ('crack',)),
    'EX-CABINET': ('机柜', ('cabinet',)),
    'EX-STEP': ('台阶坡道', ('steps',)),
    'EX-ENV': ('环境', ('gas', 'heat', 'smoke')),
}
CHECKS = {code: key for key, (_, codes) in AREAS.items() for code in codes}


def targets():
    return [
        dict(
            target_id=k,
            name=name,
            checks=list(checks),
            requirement='、'.join(checks),
            kind='point',
            point_id=k,
            provenance='synthetic',
            tunnel_id=TUNNEL,
            bore='演练洞',
            direction='正向',
            chainage_m=None,
            map_version=VERSION,
            terminal_id=TERMINAL,
            cameras=['rgb1', 'thermal'],
        )
        for k, (name, checks) in AREAS.items()
    ]


def directory(filters):
    stations = [
        dict(
            target_id=k,
            name=p['name'],
            tunnel_id=CATALOG['tunnel_id'],
            bore=None,
            direction=None,
            chainage_m=None,
            map_version=CATALOG['version'],
            schematic_range=[p['start'], p['end']],
            terminal_id=None,
            cameras=[],
            assets=[a for a in ASSETS.values() if a['section_id'] == p['id']],
        )
        for k, p in POINTS.items()
    ]
    return dict(
        template=VERSION,
        mode='exercise',
        items=[row for row in targets() + stations if all(row.get(k) == v for k, v in filters.items())],
        mappings=[
            dict(tunnel_id=k, target_id=tid, status='unmapped', mapped_id=None)
            for k in (CATALOG['tunnel_id'], 'XIANRENXI')
            for tid in AREAS
            if filters.get('tunnel_id', k) == k and filters.get('target_id', tid) == tid
        ],
    )
