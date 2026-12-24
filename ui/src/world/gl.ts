// [cheesecake] one instanced draw per layer, through MapLibre's projection
import type { CustomLayerInterface, CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import { SHAPES, type LayerDef } from './layers';
import { eyeFrom, STRIDE, type Camera, type Positions } from './math';

export interface Markers { def: LayerDef; pos: Positions | null; changed: boolean; alpha: number; selected: number }
export interface Paint { color: number[]; accent: number[] }

const vertex = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
in vec2 a_at;
in vec3 a_more;
uniform vec2 u_px;
uniform float u_size, u_dt, u_occlude;
uniform int u_selected;
uniform vec3 u_eye;
out vec2 v_uv;
flat out float v_sel;
flat out float v_radius;
vec2 merc(vec2 p) { return vec2(p.x / 6.2831853 + 0.5, 0.5 - log(tan(0.78539816 + clamp(p.y, -1.55, 1.55) / 2.0)) / 6.2831853); }
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, float(gl_VertexID & 2) - 1.0);
  vec2 p = a_at;
  float alt = a_more.x, h = a_more.y;
  if (h >= 0.0) {
    float d = a_more.z * u_dt / 6371008.8;
    p += vec2(d * sin(h) / max(cos(p.y), 0.01), d * cos(h));
  }
  vec4 at = projectTileFor3D(merc(p), alt);
  vec2 up = vec2(0.0, 1.0);
  if (h >= 0.0) {
    vec4 next = projectTileFor3D(merc(p + 0.0005 * vec2(sin(h) / max(cos(p.y), 0.01), cos(h))), alt);
    vec2 dir = (next.xy / next.w - at.xy / at.w) / u_px;
    if (length(dir) > 1e-6) up = normalize(dir);
  }
  v_sel = gl_InstanceID == u_selected ? 1.0 : 0.0;
  v_radius = u_size * (1.0 + v_sel) + 1.0;
  v_uv = corner * v_radius / u_size;
  vec2 offset = mat2(up.y, -up.x, up.x, up.y) * corner * v_radius;
  gl_Position = vec4(at.xy + offset * u_px * at.w, 0.0, at.w);
  if (u_occlude > 0.5) {
    float r = 1.0 + alt / 6371008.8;
    vec3 s = vec3(sin(p.x) * cos(p.y), sin(p.y), cos(p.x) * cos(p.y)) * r - u_eye;
    float t = clamp(-dot(u_eye, s) / dot(s, s), 0.0, 1.0);
    if (length(u_eye + t * s) < 0.999) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
}`;

// [cheesecake] thin shapes as distance fields in marker units; aa is one pixel
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
flat in float v_sel;
uniform int u_shape;
uniform float u_size, u_alpha;
uniform vec3 u_color, u_accent;
out vec4 color;
float segment(vec2 p, vec2 a, vec2 b) { vec2 d = b - a; return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0)); }
float tri(vec2 p, vec2 a, vec2 b, vec2 c) {
  float s = sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  vec2 e0 = b - a, e1 = c - b, e2 = a - c;
  float inside = min(min(s * (e0.x * (p.y - a.y) - e0.y * (p.x - a.x)), s * (e1.x * (p.y - b.y) - e1.y * (p.x - b.x))), s * (e2.x * (p.y - c.y) - e2.y * (p.x - c.x)));
  float d = min(min(segment(p, a, b), segment(p, b, c)), segment(p, c, a));
  return inside > 0.0 ? -d : d;
}
void main() {
  vec2 p = v_uv;
  float aa = 1.0 / u_size, line = 0.6 / u_size, d;
  if (u_shape == 0 || u_shape == 8) {
    d = min(tri(p, vec2(0.0, 1.0), vec2(-0.75, -0.85), vec2(0.0, -0.4)), tri(p, vec2(0.0, 1.0), vec2(0.75, -0.85), vec2(0.0, -0.4)));
    if (u_shape == 8) d = abs(d) - line;
  } else if (u_shape == 1) d = length(p) - 0.8;
  else if (u_shape == 2) d = abs(abs(p.x) + abs(p.y) - 0.95) - line;
  else if (u_shape == 3) d = abs(max(abs(p.x), abs(p.y)) - 0.7) - line;
  else if (u_shape == 4) d = abs(length(p) - 0.8) - line;
  else if (u_shape == 5) d = min(segment(p, vec2(-0.9, 0.0), vec2(0.9, 0.0)), segment(p, vec2(0.0, -0.9), vec2(0.0, 0.9))) - line;
  else if (u_shape == 6) d = tri(p, vec2(0.0, 0.9), vec2(-0.75, -0.6), vec2(0.75, -0.6));
  else d = min(tri(p, vec2(0.0, 1.0), vec2(-0.45, 0.3), vec2(0.45, 0.3)), max(abs(p.x) - 0.45, abs(p.y + 0.3) - 0.6));
  float shape = 1.0 - smoothstep(-aa, aa, d);
  float ring = v_sel * (1.0 - smoothstep(-aa, aa, abs(length(p) - 1.8) - line));
  float a = max(shape, ring) * u_alpha;
  color = vec4(mix(u_color, u_accent, v_sel) * a, a);
}`;

export interface MarkerLayer extends CustomLayerInterface { camera: Camera | null }

export function markerLayer(m: Markers, paint: () => Paint): MarkerLayer {
  let program: WebGLProgram | null = null, variant = '', vao: WebGLVertexArrayObject, buffer: WebGLBuffer, map: GlMap;
  const u: Record<string, WebGLUniformLocation | null> = {};

  function build(gl: WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const compile = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    gl.deleteProgram(program);
    program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex(args.shaderData.vertexShaderPrelude, args.shaderData.define)));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.bindAttribLocation(program, 0, 'a_at');
    gl.bindAttribLocation(program, 1, 'a_more');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link');
    for (const n of ['u_px', 'u_size', 'u_dt', 'u_occlude', 'u_selected', 'u_eye', 'u_shape', 'u_alpha', 'u_color', 'u_accent', 'u_projection_matrix', 'u_projection_tile_mercator_coords', 'u_projection_clipping_plane', 'u_projection_transition', 'u_projection_fallback_matrix']) u[n] = gl.getUniformLocation(program, n);
    variant = args.shaderData.variantName;
  }

  const layer: MarkerLayer = {
    id: `wx-${m.def.key}`,
    type: 'custom',
    camera: null,
    onAdd(owner, context) {
      const gl = context as WebGL2RenderingContext;
      map = owner;
      program = null;
      vao = gl.createVertexArray()!;
      buffer = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [at, size, from] of [[0, 2, 0], [1, 3, 8]]) {
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, STRIDE * 4, from);
        gl.vertexAttribDivisor(at, 1);
      }
      gl.bindVertexArray(null);
      m.changed = true;
    },
    onRemove(_, context) {
      const gl = context as WebGL2RenderingContext;
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(vao);
      program = null;
    },
    render(context, args) {
      const gl = context as WebGL2RenderingContext, d = args.defaultProjectionData;
      const eye = eyeFrom(d.clippingPlane);
      layer.camera = { globe: Float64Array.from(d.mainMatrix as ArrayLike<number>), flat: Float64Array.from(d.fallbackMatrix as ArrayLike<number>), transition: d.projectionTransition, eye };
      const n = m.pos?.ids.length ?? 0;
      if (!n) return;
      if (!program || variant !== args.shaderData.variantName) build(gl, args);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      if (m.changed) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, m.pos!.data, gl.DYNAMIC_DRAW);
        m.changed = false;
      }
      const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth, { color, accent } = paint();
      gl.uniformMatrix4fv(u.u_projection_matrix, false, d.mainMatrix as Float32List);
      gl.uniformMatrix4fv(u.u_projection_fallback_matrix, false, d.fallbackMatrix as Float32List);
      gl.uniform4f(u.u_projection_tile_mercator_coords, ...d.tileMercatorCoords);
      gl.uniform4f(u.u_projection_clipping_plane, ...d.clippingPlane);
      gl.uniform1f(u.u_projection_transition, d.projectionTransition);
      gl.uniform2f(u.u_px, 2 / gl.drawingBufferWidth, 2 / gl.drawingBufferHeight);
      gl.uniform1f(u.u_size, m.def.size * ratio * Math.min(1, 0.55 + Math.max(0, map.getZoom() - 2) / 8)); // [cheesecake] smaller on the whole planet
      gl.uniform1f(u.u_dt, Math.min(m.def.period, Math.max(0, Date.now() / 1000 - m.pos!.t)));
      gl.uniform1f(u.u_occlude, d.projectionTransition > 0.5 ? 1 : 0);
      gl.uniform3f(u.u_eye, ...eye);
      gl.uniform1i(u.u_selected, m.selected);
      gl.uniform1i(u.u_shape, SHAPES[m.def.shape]);
      gl.uniform1f(u.u_alpha, m.alpha);
      gl.uniform3f(u.u_color, color[0], color[1], color[2]);
      gl.uniform3f(u.u_accent, accent[0], accent[1], accent[2]);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      gl.bindVertexArray(null);
    },
  };
  return layer;
}
