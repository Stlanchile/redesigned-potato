import catalog from '../../../../roadwatch_spatial/catalog.json';
import { incident } from './replay';

const overviewBounds = [990, 430];
const detailBounds = [940, 370];

export const primaryTunnelId = catalog.tunnel_id;
export const chainage = chain => 'K' + Math.floor(chain / 1000) + '+' + String(chain % 1000).padStart(3, '0');

const palette = {
  blue: '#4285ce', teal: '#4caeaa', green: '#459568', lime: '#9bbb55',
  orange: '#dda04d', purple: '#8e79c7', pink: '#c778a6', cyan: '#73b5ca',
};

// Schematic network. Shared identifiers define actual junctions within this fixture.
const junctions = {
  W01: [89, 265], W02: [150, 265], W03: [207, 226], W04: [260, 194],
  W05: [314, 197], W06: [362, 224], W07: [424, 261],
  N01: [202, 94], N02: [283, 111], N03: [363, 136], N04: [430, 128],
  N05: [510, 88], N06: [594, 74], N07: [677, 82], N08: [769, 104],
  E01: [880, 108], E02: [889, 166], E03: [841, 213], E04: [810, 263],
  E05: [847, 322], E06: [929, 331],
  S01: [187, 347], S02: [269, 347], S03: [341, 315], S04: [431, 310],
  S05: [515, 355], S06: [596, 366], S07: [681, 333], S08: [749, 316],
  C01: [482, 215], C02: [549, 188], C03: [618, 198], C04: [682, 233], C05: [745, 253],
  A01: [137, 178], A02: [128, 115], A03: [165, 90],
  H01: [690, 139], H02: [742, 161], H03: [807, 154],
  F01: [326, 278], F02: [567, 253], F03: [639, 292],
  P01: [398, 246], 'P02-LIN': [464, 233], 'P04-CAB': [600, 193], 'P03-DRAIN': [577, 188], P06: [778, 256],
};

const routeDefinitions = [
  ['WEST', '西部接线', 'teal', 'A02 A01 W01 W02 W03 W04 W05 W06 P01 W07'],
  ['NORTH', '北环联络线', 'cyan', 'A02 A03 N01 N02 N03 N04 N05 N06 N07 N08 E01'],
  ['EAST', '东部接线', 'lime', 'E01 E02 E03 E04 E05 E06'],
  ['SOUTH', '南部巡检环线', 'purple', 'S01 S02 S03 S04 S05 S06 S07 S08 E05'],
  ['XILING', '西岭隧道', 'pink', 'N02 W04 F01 S03', [278, 199], true],
  ['BEIYUAN', '北苑隧道', 'orange', 'N07 H01 H02 H03 E02', [773, 137], true],
  ['SERVICE', '机电服务支线', 'green', 'S04 W07 F02 F03 S07 C04 H01'],
  [primaryTunnelId, catalog.name, 'blue', 'P01 W07 P02-LIN C01 C02 P03-DRAIN P04-CAB C03 C04 C05 P06 E04', [672, 213], true],
];

export const networkRoutes = routeDefinitions.map(([id, name, color, keys, label, tunnel]) => ({
  id, name, color: palette[color], keys: keys.split(' '), label, tunnel,
  provenance: id === primaryTunnelId ? 'existing' : 'demo',
}));

// Existing stationing and assets come from index.html (TUNNEL_REGIONS and spot inventory).
const stationLayout = {
  P01: [95, 184], P02: [234, 173], P03: [355, 185],
  P04: [480, 196], P05: [661, 173], P06: [800, 171],
};
const stations = catalog.sections.map(({ point_id, name, start, kind }) =>
  [point_id, name, start, ...stationLayout[point_id], kind]);
const assetLayout = {
  'P01-PORT': [123, '常规巡查'],
  'P02-LIN': [252, '两次模拟复测 2.1 → 3.4 mm', 'EVT-26001'],
  'P02-ARCH': [293, '模拟水痕范围 0.6 m²'],
  'P03-DRAIN': [276, '演练复检发现墙脚水痕', 'EVT-26003'],
  'P03-JOINT': [325, '关联墙脚接缝和侧沟'],
  'P03-OUT': [302, '距交界约 13 m'],
  'P04-CAB': [90, '演练指示灯待复核', 'EVT-26002'],
  'P04-CABLE': [132, '模拟温度 48°C，邻近均值 33°C'],
  'P05-EXIT': [104, '演练记录标为正常'],
  'P06-PORT': [127, '演练记录标为正常'],
  'P04-ROOM': [144],
  'P04-VENT': [60],
  'P04-FIRE': [272],
  'P04-SENSOR': [257],
  'P05-SIGN': [121],
};

// Longitudinal positions follow the station intervals. Lateral offsets keep nearby assets selectable.
const alignment = stations.map(([, , chain, x, y]) => ({ chain, x, y }));
alignment.push({ chain: 600, x: 895, y: 181 });
function borePoint(chain, offset = 0) {
  const endIndex = alignment.findIndex(point => point.chain >= chain);
  const end = alignment[endIndex];
  const start = alignment[Math.max(0, endIndex - 1)];
  const t = end === start ? 0 : (chain - start.chain) / (end.chain - start.chain);
  return [start.x + t * (end.x - start.x), start.y + t * (end.y - start.y) + offset];
}
const links = [114, 227, 405].map(chain => [borePoint(chain), borePoint(chain, 54)]);
const leftBore = alignment.map(({ x, y }) => [x, y]);
const rightBore = leftBore.map(([x, y]) => [x, y + 54]);
const facilities = catalog.assets.map(({ id, name, chain, type, provenance, section_id }) => {
  const [y, reading, incidentId] = assetLayout[id];
  return { id, name, chain, x: borePoint(chain)[0], y, type, reading, incidentId, kind: 'facility',
    tunnelId: primaryTunnelId, provenance, sectionId: section_id };
});
const assetPoint = id => {
  const { x, y } = facilities.find(node => node.id === id);
  return [x, y];
};
const stationNodes = stations.map(([id, name, chain, x, y, kind]) => ({
  id, name, chain, x, y, kind, tunnelId: primaryTunnelId, provenance: 'existing',
}));
const passages = links.map(([[x, y], [, bottom]], index) => ({
  id: 'XP-0' + (index + 1), name: '横通道 ' + (index + 1), x, y: (y + bottom) / 2,
  kind: 'facility', type: '横通道', tunnelId: primaryTunnelId, provenance: 'demo',
}));
const mainNodes = [...stationNodes, ...passages, ...facilities];

const routeForNode = id => networkRoutes.find(route => route.keys.includes(id));
const networkNames = {
  W01: '西部接线入口', N01: '北环接线', E01: '北环东口', E04: '团山东接线', E06: '东部接线出口',
  S01: '南部巡检入口', N02: '西岭北口', S03: '西岭南口', N07: '北苑西口', E02: '北苑东口',
  F02: '西侧运维区', F03: '东侧机电服务区', A02: '北环运维区',
};
const networkNodes = Object.entries(junctions).map(([id, [x, y]]) => {
  const known = mainNodes.find(node => node.id === id);
  const route = routeForNode(id);
  const routeCount = networkRoutes.filter(item => item.keys.includes(id)).length;
  const named = networkNames[id];
  const portal = ['W01', 'E06', 'S01', 'N02', 'S03', 'N07', 'E02'].includes(id);
  return {
    kind: portal ? 'portal' : named?.endsWith('区') ? 'facility' : 'station', provenance: 'demo',
    tunnelId: networkRoutes.find(item => item.tunnel && item.keys.includes(id))?.id ?? null,
    name: named ?? (routeCount > 1 ? '路网交汇' : route ? route.name + '节点' : '接线节点'),
    ...known, id, x, y, junction: routeCount > 1, color: route?.color,
    zoomLabel: Boolean(named || known), label: ['W01', 'S01', 'N01', 'E06'].includes(id), labelY: id === 'S01' ? -10 : undefined,
  };
});

const alerts = {
  'EVT-26001': { title: '隧道衬砌裂缝', label: '衬砌', status: '演练待复核' },
  [incident.id]: { title: incident.title, label: 'CAB-01', status: '演练待研判' },
  'EVT-26003': { title: '排水设施异常', label: '排水', status: '演练已归档' },
};

const network = {
  id: 'network', bounds: overviewBounds, nodes: networkNodes,
  areas: [
    { x: 110, y: 81, width: 77, height: 59, name: '北环运维区', quiet: true },
    { x: 539, y: 239, width: 61, height: 42, name: '西侧运维区', quiet: true },
    { x: 611, y: 270, width: 65, height: 49, name: '东侧机电服务区', quiet: true },
  ],
  routes: networkRoutes.map(route => ({ ...route, path: route.keys.map(id => junctions[id]) })),
};

const infrastructure = {
  id: primaryTunnelId, bounds: detailBounds, nodes: mainNodes, anchor: assetPoint(incident.locationId),
  areas: [{ x: 478, y: 48, width: 155, height: 114, name: '附属机电仓' }],
  routes: [
    { id: 'left', path: leftBore, color: palette.blue, label: [99, 163], name: '左线' },
    { id: 'right', path: rightBore, color: palette.teal, label: [99, 262], name: '右线' },
    ...links.map((path, index) => ({ id: 'cross-' + index, path, kind: 'cross' })),
    { id: 'power', path: [borePoint(300), assetPoint('P04-ROOM'), assetPoint(incident.locationId)], kind: 'service' },
    { id: 'vent', path: ['P04-CABLE', incident.locationId, 'P04-VENT'].map(assetPoint), kind: 'service' },
    { id: 'monitor', path: [borePoint(353, 54), assetPoint('P04-FIRE'), assetPoint('P04-SENSOR')], kind: 'service' },
    ...facilities.filter(node => node.provenance === 'existing' || node.id === 'P05-SIGN')
      .filter(node => ![incident.locationId, 'P04-CABLE'].includes(node.id))
      .map(node => ({
        id: 'spur-' + node.id, kind: 'service',
        path: [[node.x, node.y], borePoint(node.chain, node.y > borePoint(node.chain)[1] ? 54 : 0)],
      })),
    { id: 'patrol', path: leftBore, kind: 'patrol' },
  ],
};

const secondaryInfrastructure = Object.fromEntries(networkRoutes.filter(route => route.tunnel && route.id !== primaryTunnelId).map(route => {
  const left = [[105, 190], [291, 159], [493, 167], [660, 198], [839, 174]];
  return [route.id, {
    id: route.id, bounds: detailBounds, nodes: [
      { id: route.keys[0], name: networkNames[route.keys[0]], x: 105, y: 190, kind: 'portal', tunnelId: route.id, provenance: 'demo' },
      { id: route.keys.at(-1), name: networkNames[route.keys.at(-1)], x: 839, y: 174, kind: 'portal', tunnelId: route.id, provenance: 'demo' },
    ],
    routes: [
      { id: 'left', name: '左线', color: route.color, path: left, label: [109, 159] },
      { id: 'right', name: '右线', color: route.color, path: left.map(([x, y]) => [x, y + 54]), label: [109, 268] },
    ],
  }];
}));

const localCoordinates = {
  P04: [178, 221], 'P04-ROOM': [414, 183], 'P04-CABLE': [372, 113], 'P04-CAB': [492, 119],
  'P04-VENT': [620, 111], 'P04-SENSOR': [672, 262], 'P04-FIRE': [534, 274],
};
const inspection = {
  id: 'P04', bounds: detailBounds, anchor: localCoordinates[incident.locationId],
  areas: [{ x: 327, y: 79, width: 348, height: 116, name: 'P04 机电仓' }],
  nodes: mainNodes.filter(node => localCoordinates[node.id]).map(node => {
    const [x, y] = localCoordinates[node.id];
    return { ...node, x, y };
  }),
  routes: [
    { id: 'bore', path: [[104, 226], localCoordinates.P04, [275, 218], [506, 220], [696, 227], [842, 210]], color: palette.blue },
    { id: 'access', path: [[275, 218], [331, 198], [414, 183], [492, 119]], kind: 'service' },
    { id: 'room', path: [[372, 113], [492, 119], [620, 111]], kind: 'service' },
    { id: 'monitor', path: [[489, 220], [534, 274], [672, 262], [696, 227]], kind: 'service' },
  ],
};

export const DemoTopologyProvider = { network, secondaryInfrastructure, alerts };
export const ExistingTunnelProvider = { catalog, infrastructure, inspection, nodes: mainNodes };
export const MapDataProvider = {
  scene(level, tunnelId) {
    if (level === 'network') return DemoTopologyProvider.network;
    if (level === 'inspection') return ExistingTunnelProvider.inspection;
    return tunnelId === primaryTunnelId ? ExistingTunnelProvider.infrastructure
      : DemoTopologyProvider.secondaryInfrastructure[tunnelId];
  },
  route: id => networkRoutes.find(route => route.id === id),
  alert: id => DemoTopologyProvider.alerts[id],
  search: [...networkRoutes, ...mainNodes, ...networkNodes.filter(node => !mainNodes.some(known => known.id === node.id))],
};
