import { cameraBasis, studioPanes, surface, type Frame, type Geometry, type StudioPaint } from "./color_studio_render_math";
import { softwareRenderer } from "./color_studio_render_software";

const vertex = `#version 300 es
layout(location=0) in vec3 position;
uniform mat3 basis;
uniform vec4 projection;
uniform float distanceToEye;
out vec3 world;
out vec3 view;
void main() {
  world = position;
  view = basis * position;
  float depth = view.z / distanceToEye;
  float w = 1.0 - depth;
  gl_Position = vec4(view.xy * projection.xy + projection.zw * w, -3.0 * depth, w);
}`;

const fragment = `#version 300 es
precision highp float;
in vec3 world;
in vec3 view;
uniform vec3 pigment;
uniform vec3 finish;
uniform mat3 basis;
uniform mat3 sun;
uniform highp sampler2DShadow shadowMap;
uniform float distanceToEye;
uniform bool printed;
out vec4 color;

void main() {
  vec3 n = normalize(cross(dFdx(view), dFdy(view)));
  vec3 eye = normalize(vec3(0.0, 0.0, distanceToEye) - view);
  vec3 up = basis[2];
  float vertical = dot(n, up);
  float gloss = finish.x, silk = finish.y, metal = finish.z;
  // A stationary softbox gives contact shadows under lips and in recesses.
  // Keep edge highlights attached to the camera as the model turns.
  vec3 light = normalize(basis * transpose(sun)[2]);
  float facing = dot(n, light);
  vec3 uv = sun * world * vec3(0.5, 0.5, -0.5) + 0.5;
  uv.z -= 0.00035 + 0.0018 * (1.0 - facing);
  float lit = 0.0;
  for (int i = -1; i <= 1; ++i) {
    for (int j = -1; j <= 1; ++j) {
      lit += texture(shadowMap, uv + vec3(float(i), float(j), 0.0) * 0.0014);
    }
  }
  float occlusion = (1.0 - lit / 9.0) * smoothstep(0.04, 0.48, facing);

  // Side walls show 0.2 mm layers. Nearly horizontal faces have a diagonal
  // top fill. Fade detail when projected lines approach the Nyquist limit.
  float top = smoothstep(0.87, 0.98, abs(vertical));
  vec3 infill = basis * vec3(0.7071, 0.7071, 0.0);
  vec2 period = vec2(world.z / 0.2, (world.x + world.y) * 0.7071 / 0.44);
  vec2 weight = (1.0 - smoothstep(vec2(0.21), vec2(0.58), fwidth(period))) *
                vec2(1.0 - top, top) * float(printed);
  vec2 phase = period * 6.283185;
  vec2 ridges = sin(phase) * weight;
  vec3 perturb = up * ridges.x + infill * ridges.y;
  n = normalize(n + 0.18 * (perturb - n * dot(perturb, n)));
  float grooves = dot(0.5 - 0.5 * cos(phase), weight);

  // Broad key, cool edge light and a second, narrow reflection on silk.
  vec3 key = normalize(vec3(-0.55, 0.76, 0.52));
  vec3 rim = normalize(vec3(0.77, 0.47, -0.46));
  float bulb = max(0.0, dot(n, key));
  float edge = max(0.0, dot(n, rim));
  float fresnel = pow(1.0 - clamp(dot(n, eye), 0.0, 1.0), 3.0);
  vec3 reflected = reflect(-eye, n);
  float highlight = pow(max(0.0, dot(n, normalize(eye + key))), 26.0 + 25.0 * metal);
  float strip = exp(-38.0 * pow(abs(reflected.y - 0.13), 2.0)) * (0.8 + 0.2 * reflected.x);

  vec3 diffuse = pigment * (0.62 + vertical * 0.115 + 0.35 * bulb + 0.16 * edge - 0.055 * grooves);
  vec3 tint = mix(vec3(1.0), pigment, metal * 0.74);
  vec3 specular = tint * gloss * (highlight * 0.67 + edge * 0.2 + strip * (0.1 + 0.5 * silk));
  vec3 bounce = vec3(0.88, 0.94, 1.0) * (0.018 + 0.045 * bulb + 0.065 * edge + fresnel * 0.09);
  float grain = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584)))) - 0.5;
  vec3 shaded = (diffuse + specular) * (1.0 - 0.25 * occlusion) + bounce * (1.0 - pigment * 0.65);
  color = vec4(shaded + grain * (0.012 + metal * 0.04), 1.0);
}`;

function link(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string) {
  const program = gl.createProgram();
  if (!program) throw new Error("Could not allocate renderer");
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Could not allocate shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Could not link studio shaders");
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

// The geometry and light are static. Render their depth map once per mesh,
// independently of the palette, comparison panes, zoom and viewport size.
function bakeShadow(gl: WebGL2RenderingContext, texture: WebGLTexture, model: Geometry) {
  const depth = link(gl, `#version 300 es
    layout(location=0) in vec3 position;
    uniform mat3 sun;
    void main() { gl_Position = vec4((sun * position) * vec3(1.0, 1.0, -1.0), 1.0); }`,
  `#version 300 es
    void main() {}`);
  const target = gl.createFramebuffer();
  try {
    if (!target) throw new Error("Could not allocate shadow map");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 1024, 1024);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Incomplete shadow map");
    gl.useProgram(depth);
    const light = cameraBasis({ ...model.home, yaw: model.home.yaw + 1.22, pitch: 1.04 });
    const sun = light.map(value => value / (model.distance * 0.21));
    gl.uniformMatrix3fv(gl.getUniformLocation(depth, "sun"), false, sun);
    gl.viewport(0, 0, 1024, 1024);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, model.vertices.length / 3);
    return sun;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.deleteProgram(depth);
  }
}

export function studioRenderer(canvas: HTMLCanvasElement, model: Geometry, software: boolean) {
  const gl = software ? null : canvas.getContext("webgl2", { antialias: true, alpha: true });
  if (!gl) return softwareRenderer(canvas, model);
  const program = link(gl, vertex, fragment);
  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  const dispose = () => {
    gl.useProgram(null);
    gl.deleteBuffer(buffer);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  };
  try {
    if (!buffer || !texture) throw new Error("Could not allocate renderer");
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, model.vertices, gl.STATIC_DRAW);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Mesh upload failed");
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    const sun = bakeShadow(gl, texture, model);
    gl.useProgram(program);
    gl.uniformMatrix3fv(gl.getUniformLocation(program, "sun"), false, sun);
    gl.uniform1f(gl.getUniformLocation(program, "distanceToEye"), model.distance);
    const basis = gl.getUniformLocation(program, "basis");
    const projection = gl.getUniformLocation(program, "projection");
    const pigment = gl.getUniformLocation(program, "pigment");
    const finish = gl.getUniformLocation(program, "finish");
    const printed = gl.getUniformLocation(program, "printed");
    return {
      software: false,
      draw(frame: Frame, paint: StudioPaint) {
        const { width, height, scale, cx, cy } = frame;
        gl.disable(gl.SCISSOR_TEST);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniformMatrix3fv(basis, false, frame.basis);
        gl.uniform4f(projection, scale * 2 / width, scale * 2 / height, cx * 2 / width - 1, 1 - cy * 2 / height);
        gl.uniform1i(printed, Number(paint.printed));
        gl.enable(gl.SCISSOR_TEST);
        let x = 0;
        for (const { colors, finishes } of studioPanes(paint)) {
          gl.viewport(x, 0, width, height);
          gl.scissor(x, 0, width, height);
          for (const { first, count, id } of model.ranges) {
            const material = surface(colors[id], finishes[id]);
            const [r, g, b] = material.rgb;
            gl.uniform3f(pigment, r / 255, g / 255, b / 255);
            gl.uniform3f(finish, material.gloss, Number(material.silk), Number(material.metal));
            gl.drawArrays(gl.TRIANGLES, first, count);
          }
          x += width;
        }
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
