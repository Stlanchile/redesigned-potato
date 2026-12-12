"""Synthetic exports for a mock incident. No device or model access."""
from roadwatch_spatial.catalog import CATALOG
from roadwatch_spatial.fixture import PHOTO_TIME, START


def source(key, category, asset, *metrics, equipment='meter', **options):
    if 'alarm' in metrics:
        options.setdefault('alarm_code', 'panel_indicator')
    return dict(dict(source_id=key, category=category, equipment=equipment, asset_id=asset,
                     metrics=list(metrics), provenance='synthetic', clock='utc', freshness_s=60, ready=True),
                **options)


def reading(key, source_id, metric, value, unit='', *, kind='measurement', at=PHOTO_TIME, **options):
    return dict(dict(observation_id='SN-' + key, source_id=source_id, native_id=key, kind=kind,
                     metric=metric, value=value, unit=unit, quality='valid', observed_at=at, received_at=at,
                     uncertainty=None, parents=[]), **options)


def fixture(binding, revision=1):
    sources = [
        source('M1', 'electricity', 'P04-CAB', 'current', 'alarm'),
        source('M2', 'electricity', 'P04-CAB', 'current', 'alarm'),
        source('AIR', 'environment', 'P04-SENSOR', 'temperature', 'humidity', 'co2'),
        source('FAN', 'iot', 'P04-VENT', 'ventilation', equipment='fan'),
        source('CAM', 'iot', 'P04-ROOM', 'device', equipment='camera'),
        source('R1', 'iot', 'P04-ROOM', 'battery', equipment='robot'),
        source('DESK', 'external', 'P04-CAB', 'report', equipment='operator'),
    ]
    samples = [
        reading('A0', 'M1', 'alarm', 'clear', kind='alarm', at=START),
        reading('A1', 'M1', 'alarm', 'active', kind='alarm'),
        reading('A2', 'M2', 'alarm', 'active', kind='alarm'),
        reading('I0', 'M1', 'current', 1100, 'mA', at=START, uncertainty=20),
        reading('I1', 'M1', 'current', 1.2, 'A', uncertainty=.02),
        reading('I2', 'M2', 'current', 1200, 'mA', uncertainty=20),
        reading('T1', 'AIR', 'temperature', 77, 'F', uncertainty=.9),
        reading('F1', 'FAN', 'ventilation', 'on', kind='equipment_state'),
        reading('D1', 'CAM', 'device', 'online', kind='equipment_state'),
        reading('B1', 'R1', 'battery', 70, '%'),
        reading('E1', 'DESK', 'report', 'no_issue', kind='operator_report'),
    ]
    point = binding['inspection_point_id']
    if point.startswith('P03'):
        sources = [source('W1', 'water', 'P03-DRAIN', 'water_level', equipment='gauge')]
        samples = [reading('W0', 'W1', 'water_level', 120, 'mm', at=START),
                   reading('W1', 'W1', 'water_level', 14, 'cm')]
    elif point.startswith('P01'):
        sources = [source('L1', 'iot', 'P01-PORT', 'lighting', 'illuminance', equipment='lamp')]
        samples = [reading('L1', 'L1', 'lighting', 'on', kind='equipment_state'),
                   reading('L2', 'L1', 'illuminance', 52, 'lx')]
    return dict(schema_version=1, batch_id=f'sim-{revision}', revision=revision,
                catalog_version=CATALOG['version'], binding=binding, sources=sources, observations=samples)
