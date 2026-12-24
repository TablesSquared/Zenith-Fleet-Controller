// [cheesecake] one row per World layer
export const SHAPES = { plane: 0, dot: 1, diamond: 2, square: 3, ring: 4, plus: 5, triangle: 6, boat: 7, hollowPlane: 8 } as const;
export interface LayerDef { key: string; label: string; period: number; shape: keyof typeof SHAPES; size: number } // [cheesecake] period s, size px radius

export const LAYERS: LayerDef[] = [
  { key: 'aircraft', label: 'Aircraft', period: 10, shape: 'plane', size: 6 },
  { key: 'military', label: 'Military aircraft', period: 30, shape: 'hollowPlane', size: 7 },
  { key: 'satellites', label: 'Satellites', period: 1, shape: 'diamond', size: 4 },
  { key: 'starlink', label: 'Starlink', period: 1, shape: 'dot', size: 1.6 },
  { key: 'satellites_classified', label: 'Classified satellites', period: 1, shape: 'plus', size: 4 },
  { key: 'cameras', label: 'Cameras', period: 10, shape: 'square', size: 4 },
  { key: 'alpr', label: 'Plate readers', period: 5, shape: 'triangle', size: 4 },
  { key: 'quakes', label: 'Earthquakes', period: 300, shape: 'ring', size: 5 },
  { key: 'radar', label: 'Rain radar', period: 600, shape: 'dot', size: 0 },
  { key: 'fires', label: 'Fires', period: 1800, shape: 'triangle', size: 3 },
  { key: 'launches', label: 'Launches', period: 1800, shape: 'plus', size: 6 },
  { key: 'vessels', label: 'Vessels', period: 30, shape: 'boat', size: 5 },
];
