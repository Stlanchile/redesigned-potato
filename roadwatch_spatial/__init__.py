"""The only recording selector is the server's configured local export."""
import sqlite3

from .catalog import semantic
from .dataset import binding_for, recording, replay_dataset
from .fixture import PHOTO_TIME

OPTIONAL_ERRORS = (OSError, ValueError, KeyError, TypeError, OverflowError, RecursionError, sqlite3.Error)


class SpatialService:
    def __init__(self, settings, evidence):
        self.path = settings['spatial.dataset_path']
        self.freshness = settings['spatial.freshness_seconds']
        self.evidence = evidence

    def pin(self, record):
        if record['source_type'] != 'mock_robot' or not self.path:
            return None
        try:
            data = recording(self.path)
            if data.binding != binding_for(record):
                return None
            association = data.association(record['source_capture_time'])
            if association:
                self.evidence.save_spatial(record, association)
            return data.pin
        except OPTIONAL_ERRORS:
            return None

    def resolve(self, state):
        """Never silently switch recordings, including after a process restart."""
        pin = state.get('spatial_pin')
        if not pin or not state['fixture'] or not self.path:
            return None, []
        try:
            record = self.evidence.incident_record(state['incident_id'])
            if (not record or record['source_type'] != 'mock_robot'
                    or record['evidence_id'] != state['evidence_id']
                    or record['robot_id'] != state['robot_id']
                    or record['inspection_point_id'] != state['location']):
                return None, []
            data = recording(self.path)
            if data.pin != pin or data.binding != binding_for(record):
                return None, []
        except OPTIONAL_ERRORS:
            return None, []
        refs = []
        try:
            assoc = self.evidence.spatial_association(state['evidence_id'], pin)
            expected = data.association(record['source_capture_time'])
            if expected and assoc == dict(expected, evidence_id=state['evidence_id'], robot_id=state['robot_id']):
                self.evidence.read_image(state['evidence_id'])
                refs.append({k: assoc[k] for k in ('evidence_id', 'acquisition_time', 'pose_time', 'method',
                                                   'x', 'y', 'uncertainty_m')})
        except OPTIONAL_ERRORS:
            # Failure to verify a photograph invalidates only its derived marker.
            return data, []
        return data, refs

    def snapshot(self, state):
        data, refs = self.resolve(state)
        return data.summary(self.freshness, refs) if data else None

    def context(self, state):
        snap = self.snapshot(state)
        return dict(location_authority='manual', semantic=semantic(state['location'], state['fixture']),
                    localization_status=snap['localization']['status'] if snap else 'unavailable',
                    localization_source=snap['source'] if snap else None)


def spatial_response(*, grid, freshness, state=None, service=None):
    if state is None:
        data = replay_dataset()
        association = data.association(PHOTO_TIME)
        refs = [dict(evidence_id='SIM-OBS-01', image_url='/assets/demo-evidence/spatial-grate.jpg',
                     **association)]
    else:
        data, refs = service.resolve(state)
    if not data:
        if grid:
            return 404, {'error': '栅格不可用'}
        return 200, {'available': False}
    if grid:
        return 200, data.cells
    return 200, dict(available=True, **data.playback(freshness, refs))
