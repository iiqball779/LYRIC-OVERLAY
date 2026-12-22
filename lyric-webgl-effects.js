const gpuStyles = new Map([
  [45, 0],
  [46, 3],
  [87, 1],
  [89, 2]
]);

const vertexShaderSource = `
  attribute vec2 aPosition;
  varying vec2 vUv;
  void main() {
    vec2 uv = (aPosition + 1.0) * 0.5;
    vUv = vec2(uv.x, 1.0 - uv.y);
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`;

const fragmentShaderSource = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D uTexture;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uMode;
  uniform float uBass;
  uniform float uMids;
  uniform float uTreble;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    vec2 uv = vUv;
    vec4 color;

    if (uMode < 0.5) {
      float ripple = sin(uv.y * 42.0 + uTime * 1.8) * 0.0035;
      ripple += sin(uv.x * 31.0 - uTime * 1.2) * 0.002;
      uv += vec2(ripple, sin(uv.x * 36.0 + uTime * 1.6) * 0.003);
      color = texture2D(uTexture, uv);
      float caustic = max(0.0, sin((uv.x + uv.y) * 46.0 + uTime * 2.0)) * color.a;
      color.rgb += vec3(0.08, 0.16, 0.2) * caustic * (0.25 + uTreble * 0.75);
    } else if (uMode < 1.5) {
      float lens = sin(uv.x * 180.0 + floor(uv.y * 9.0) * 2.0 + uTime * 0.7);
      uv.x += lens * 0.0025;
      uv.y += sin(uv.x * 74.0 + uTime * 0.45) * 0.002;
      color = texture2D(uTexture, uv);
      float streak = smoothstep(0.94, 1.0, sin(uv.x * 310.0 + floor(uv.y * 14.0) * 1.7));
      float glint = streak * (0.12 + uTreble * 0.3);
      color.rgb = mix(color.rgb, vec3(0.65, 0.86, 1.0), glint);
      color.a = max(color.a, glint * 0.35);
    } else if (uMode < 2.5) {
      float shift = (0.002 + uBass * 0.004) * (0.5 + uTreble);
      float red = texture2D(uTexture, uv + vec2(shift, 0.0)).r;
      float green = texture2D(uTexture, uv).g;
      float blue = texture2D(uTexture, uv - vec2(shift, 0.0)).b;
      float alpha = max(max(red, green), blue);
      color = vec4(red, green, blue, alpha);
    } else {
      vec2 cell = floor(uv * uResolution / 3.0);
      float seed = hash(cell);
      float pulse = 0.5 + 0.5 * sin(uTime * 2.1 + seed * 6.2831);
      vec2 jitter = (vec2(hash(cell + 1.7), hash(cell + 8.3)) - 0.5) * (0.004 + uBass * 0.018) * pulse;
      color = texture2D(uTexture, uv + jitter);
      float speckle = step(0.94, seed) * color.a * (0.12 + uTreble * 0.28);
      color.rgb += vec3(0.28, 0.58, 0.9) * speckle;
    }

    color.a *= smoothstep(0.0, 0.05, color.a);
    gl_FragColor = color;
  }
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("WebGL could not allocate a shader.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || "Unknown shader compilation error.";
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compilation failed: ${message}`);
  }
  return shader;
}

function createProgram(gl) {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);
  const program = gl.createProgram();
  if (!program) throw new Error("WebGL could not allocate a render program.");
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) || "Unknown program link error.";
    gl.deleteProgram(program);
    throw new Error(`WebGL program linking failed: ${message}`);
  }
  return program;
}

function getWrappedLines(context, text, maxWidth) {
  const words = text.match(/\S+/g) || [];
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && context.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function createLyricWebglEffects(stage, lyric) {
  const canvas = document.createElement("canvas");
  canvas.className = "lyric-webgl-effects";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:2;pointer-events:none;visibility:hidden;";

  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false
  });
  if (!gl) {
    canvas.remove();
    throw new Error("WebGL is unavailable; the lyric will use its CSS effect instead.");
  }

  const textCanvas = document.createElement("canvas");
  const textContext = textCanvas.getContext("2d");
  if (!textContext) {
    canvas.remove();
    throw new Error("Canvas 2D is unavailable for preparing the lyric texture.");
  }

  const program = createProgram(gl);
  const positionAttribute = gl.getAttribLocation(program, "aPosition");
  const uniforms = Object.fromEntries(
    ["uTexture", "uResolution", "uTime", "uMode", "uBass", "uMids", "uTreble"]
      .map((name) => [name, gl.getUniformLocation(program, name)])
  );
  const buffer = gl.createBuffer();
  if (!buffer) throw new Error("WebGL could not allocate a vertex buffer.");
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1,
    1, -1,
    -1, 1,
    1, 1
  ]), gl.STATIC_DRAW);

  const texture = gl.createTexture();
  if (!texture) throw new Error("WebGL could not allocate a lyric texture.");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  gl.useProgram(program);
  gl.enableVertexAttribArray(positionAttribute);
  gl.vertexAttribPointer(positionAttribute, 2, gl.FLOAT, false, 0, 0);
  gl.uniform1i(uniforms.uTexture, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  let styleIndex = -1;
  let text = "";
  let enabled = false;
  let contextAvailable = true;
  let animate = true;
  let frame = 0;
  let startTime = performance.now();
  let audioLevels = { bass: 0, mids: 0, treble: 0 };
  let pixelRatio = 1;
  let cssWidth = 0;
  let cssHeight = 0;
  let savedVisibility = "";

  function resize() {
    const bounds = stage.getBoundingClientRect();
    pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    cssWidth = Math.max(1, bounds.width);
    cssHeight = Math.max(1, bounds.height);
    canvas.width = Math.max(1, Math.round(cssWidth * pixelRatio));
    canvas.height = Math.max(1, Math.round(cssHeight * pixelRatio));
    textCanvas.width = canvas.width;
    textCanvas.height = canvas.height;
    gl.viewport(0, 0, canvas.width, canvas.height);
    drawTextTexture();
    draw(performance.now());
  }

  function drawTextTexture() {
    textContext.clearRect(0, 0, textCanvas.width, textCanvas.height);
    textContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    const computed = getComputedStyle(lyric);
    const fontSize = Number.parseFloat(computed.fontSize) || 54;
    const fontFamily = computed.fontFamily || "Segoe UI, sans-serif";
    textContext.font = `${computed.fontStyle} ${computed.fontWeight} ${fontSize}px ${fontFamily}`;
    textContext.textAlign = "center";
    textContext.textBaseline = "middle";
    textContext.fillStyle = computed.color || "#fff";
    textContext.shadowColor = styleIndex === 87 ? "rgba(186, 230, 253, 0.8)" : "rgba(125, 211, 252, 0.75)";
    textContext.shadowBlur = styleIndex === 87 ? 16 : 12;

    const maxWidth = cssWidth * 0.88;
    const lines = getWrappedLines(textContext, text, maxWidth);
    const lineHeight = Number.parseFloat(computed.lineHeight) || fontSize * 1.15;
    const firstBaseline = cssHeight / 2 - (lines.length - 1) * lineHeight / 2;
    lines.forEach((line, index) => {
      textContext.fillText(line, cssWidth / 2, firstBaseline + index * lineHeight, maxWidth);
    });

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textCanvas);
  }

  function draw(timestamp) {
    if (!enabled) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(positionAttribute, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform2f(uniforms.uResolution, canvas.width, canvas.height);
    gl.uniform1f(uniforms.uTime, animate ? (timestamp - startTime) / 1000 : 0);
    gl.uniform1f(uniforms.uMode, gpuStyles.get(styleIndex) || 0);
    gl.uniform1f(uniforms.uBass, audioLevels.bass);
    gl.uniform1f(uniforms.uMids, audioLevels.mids);
    gl.uniform1f(uniforms.uTreble, audioLevels.treble);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (animate) frame = requestAnimationFrame(draw);
  }

  function setStyle(nextStyle, nextText, options = {}) {
    const styleChanged = styleIndex !== nextStyle;
    const textChanged = text !== nextText;
    const wasEnabled = enabled;
    const wasAnimating = animate;
    styleIndex = nextStyle;
    animate = options.animate !== false;
    if (textChanged || styleChanged) {
      text = nextText;
      drawTextTexture();
    }
    enabled = contextAvailable && gpuStyles.has(styleIndex) && options.effects !== false;
    stage.classList.toggle("gpu-lyric-active", enabled);
    canvas.style.visibility = enabled ? "visible" : "hidden";
    if (enabled && !wasEnabled) {
      savedVisibility = lyric.style.visibility;
      lyric.style.visibility = "hidden";
    } else if (!enabled && wasEnabled) {
      lyric.style.visibility = savedVisibility;
    }
    if (!enabled) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      return;
    }
    if (!styleChanged && !textChanged && wasEnabled && wasAnimating === animate) return;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    startTime = performance.now();
    if (enabled) draw(startTime);
  }

  function setText(nextText) {
    if (text === nextText) return;
    text = nextText;
    drawTextTexture();
    if (enabled && !animate) draw(performance.now());
  }

  function setAudioLevels(levels) {
    audioLevels = levels;
    if (enabled && !animate) draw(performance.now());
  }

  const resizeObserver = new ResizeObserver(resize);
  stage.append(canvas);
  resizeObserver.observe(stage);
  resize();

  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    contextAvailable = false;
    enabled = false;
    stage.classList.remove("gpu-lyric-active");
    canvas.style.visibility = "hidden";
    lyric.style.visibility = savedVisibility;
  });

  return {
    setStyle,
    setText,
    setAudioLevels,
    dispose() {
      enabled = false;
      if (frame) cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      stage.classList.remove("gpu-lyric-active");
      lyric.style.visibility = savedVisibility;
      canvas.remove();
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
  };
}

module.exports = { createLyricWebglEffects };
