// Index only tool results in this session. Evidence references never construct URLs.
export function sensorIndex(entries) {
  const index = new Map();
  for (const {type, payload} of entries) {
    if (!type.startsWith('tool.') || !payload.tool?.startsWith('sensor.') || !payload.call_id) continue;
    for (const record of payload.data?.observations ?? []) {
      if (payload.tool === 'sensor.' + record.source && record.metadata?.batch_digest) {
        index.set(record.id, {record, call:payload.call_id});
      }
    }
  }
  return index;
}

export function sensorTargets(data, point, catalog, spatial) {
  const section = catalog.sections.find(s => s.point_id === point)?.id
    ?? catalog.assets.find(a => a.id === point)?.section_id;
  if (!section) return [];
  const targets = [];
  for (const asset of data.assets ?? []) {
    const known = catalog.assets.find(a => a.id === asset.id && a.section_id === section);
    if (!known || asset.catalog_version !== catalog.version || !data.observations?.some(o =>
      o.location === point && o.metadata?.asset_id === asset.id && o.metadata.catalog_version === catalog.version)) continue;
    if (asset.spatial_digest || spatial || data.spatial_required) {
      if (!asset.spatial_digest || spatial?.sha256 !== asset.spatial_digest ||
          spatial.catalog_version !== catalog.version || !spatial.nodes.some(n => n.id === asset.id)) continue;
      targets.push({id:asset.id, name:known.name, metric:true});
    } else {
      targets.push({id:asset.id, name:known.name, metric:false});
    }
  }
  return targets;
}

export function sensorTrends(records) {
  const groups = new Map();
  for (const record of records) {
    const m = record.metadata;
    if (m.quality !== 'valid' || !Number.isFinite(m.normalized_value)) continue;
    const key = JSON.stringify([m.source_id,m.asset_id,m.metric,m.normalized_unit]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return Array.from(groups.values()).filter(items => items.length > 1)
    .map(items => items.sort((a,b) => b.metadata.age_s - a.metadata.age_s))
    .filter(items => items[0].metadata.age_s > items.at(-1).metadata.age_s);
}
