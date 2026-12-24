// [cheesecake] cuts a street style down to land, water, roads, buildings, few places; recoloured
export interface Palette { land: string; water: string; road: string; major: string; motorway: string; building: string; border: string; text: string; halo: string }

export function streetStyle(style: any, url: string, p: Palette) {
  const layers: any[] = [];
  for (const src of style.layers ?? []) {
    const l = structuredClone(src), from = l['source-layer'] ?? '';
    const paint = (l.paint ??= {});
    delete paint['fill-pattern']; delete paint['line-pattern']; delete paint['background-pattern']; // [cheesecake] sprite not loaded
    if (l.type === 'background') paint['background-color'] = p.land;
    else if (l.type === 'fill' && from === 'water') paint['fill-color'] = p.water;
    else if (l.type === 'fill' && from === 'building') { paint['fill-color'] = p.building; paint['fill-outline-color'] = p.border; }
    else if (l.type === 'line' && from === 'waterway') paint['line-color'] = p.water;
    else if (l.type === 'line' && from === 'boundary') paint['line-color'] = p.border;
    else if (l.type === 'line' && from === 'transportation' && !/casing|dash|rail/.test(l.id)) {
      const [colour, width] = /motorway/.test(l.id) ? [p.motorway, 1.8] : /major/.test(l.id) ? [p.major, 1.2] : /path/.test(l.id) ? [p.road, 0.5] : [p.road, 0.8];
      paint['line-color'] = colour;
      paint['line-width'] = ['interpolate', ['linear'], ['zoom'], 10, (width as number) * 0.4, 17, width];
      delete paint['line-gap-width'];
    }
    else if (l.type === 'symbol' && from === 'place' && /city|town|suburb|country_major/.test(l.id)) {
      for (const k of Object.keys(l.layout ?? {})) if (k.startsWith('icon-')) delete l.layout[k];
      l.paint = { 'text-color': p.text, 'text-halo-color': p.halo, 'text-halo-width': 1 };
    } else continue;
    l.id = `st-${l.id}`;
    if (l.source) l.source = `st-${l.source}`;
    layers.push(l);
  }
  const abs = (u: string) => new URL(u, url).href.replace(/%7B/g, '{').replace(/%7D/g, '}');
  const sources: Record<string, any> = {};
  for (const [name, source] of Object.entries<any>(style.sources ?? {})) {
    if (!layers.some((l) => l.source === `st-${name}`)) continue;
    sources[`st-${name}`] = { ...source, ...(source.url && { url: abs(source.url) }), ...(source.tiles && { tiles: source.tiles.map(abs) }) };
  }
  return { sources, layers, glyphs: style.glyphs ? abs(style.glyphs) : null };
}
