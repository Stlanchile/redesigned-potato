import { incident } from './replay';

// The stationing and asset names are from the dashboard's TUNNEL_REGIONS and P04 inventory.
// Drawing coordinates are schematic. A live adapter must supply a verified position and heading.
const stations = [
  ['P01', '入口段', 0], ['P02', '衬砌巡检点', 100], ['P03', '排水设施', 200],
  ['P04', '附属机电设备', 300], ['P05', '疏散通道', 400], ['P06', '出口段', 500],
];

export const demoMap = {
  mode: 'demo',
  width: 840,
  height: 290,
  robotPose: null,
  points: stations.map(([id, name, chain], index) => ({
    id, name, chain, x: 77 + index * 132, y: 178 - index * 10,
  })),
  facilities: [
    { id: 'P03-DRAIN', name: 'D-03 排水沟', chain: 298, x: 435, y: 197 },
    { id: incident.locationId, name: 'CAB-01 配电柜', chain: 336, x: 507, y: 116, incidentId: incident.id },
    { id: 'P04-VENT', name: '通风设备', chain: 344, x: 538, y: 181 },
  ],
};

export const chainage = chain => 'K0+' + String(chain).padStart(3, '0');
