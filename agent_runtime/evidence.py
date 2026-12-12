from incident_agents.contracts import ContractError, Image, Observation


def observations(store, state):
    ids = [state['evidence_id'], *store.related_ids(state['incident_id'])]
    if len(ids) > state['limits']['evidence_items']:
        raise ContractError('事件证据数量超限')
    result = []
    total_bytes = 0
    for index, key in enumerate(ids):
        record = store.get(key)
        if (
            not record
            or not record['robot_id']
            or (state.get('robot_id') and record['robot_id'] != state['robot_id'])
            or record['inspection_point_id'] != state['location']
            or (index == 0 and record['event_id'] != state['incident_id'])
            or record['source_type'] != ('mock_robot' if state['fixture'] else 'real_robot')
            or (index and (record['event_id'] or any(
                record[k] != result[0].metadata[k] for k in ('robot_id', 'mission_id')
            )))
        ):
            raise ContractError('证据缺少有效事件、位置或机器人来源')
        total_bytes += record['file_size']
        if total_bytes > state['limits'].get('image_bytes', 8000000):
            raise ContractError('事件图像超出读取预算')
        mime, data = store.read_image(key)
        result.append(
            Observation(
                key,
                'photo',
                record['robot_id'] + '/' + key,
                state['location'],
                record['source_capture_time'],
                record['description'] or '人工补拍',
                record['source_type'] == 'mock_robot',
                image=Image(mime, data),
                metadata={
                    k: record[k]
                    for k in (
                        'robot_id',
                        'mission_id',
                        'received_at',
                        'source_topic',
                        'mime_type',
                        'sha256',
                        'source_type',
                        'category',
                        'risk_level',
                        'capture_requested_at',
                        'location_source',
                    )
                },
            )
        )
    return tuple(result)
