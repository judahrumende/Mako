import land from "./land.txt";
export function globe(cv, places, quiet) {
  const PI = Math.PI,
    R = PI / 180,
    W = 4096,
    H = 2048,
    texture = document.createElement("canvas");
  texture.width = W;
  texture.height = H;
  const t = texture.getContext("2d"),
    ctx = cv.getContext("2d"),
    surface = document.createElement("canvas"),
    s = surface.getContext("2d");
  t.fillStyle = "#101015";
  t.fillRect(0, 0, W, H);
  t.textBaseline = "middle";
  for (let y = -80; y < H + 400; y += 358) {
    t.fillStyle = "#fbfafa";
    t.font = "900 326px Inter";
    t.letterSpacing = "-19px";
    let str = "MAKO ✦ LIVE  MAKO ✦ LIVE  ";
    t.fillText(str, -25, y, W + 40);
    t.fillRect(0, y + 143, W, 78);
    t.fillStyle = "#101015";
    t.font = "900 46px Inter";
    t.letterSpacing = "-2px";
    t.fillText(
      "   ✦   WORLDWIDE ORDERS   ●   MAKO   /   PORTFOLIO LIVE   ✦   NET PAYMENTS   ●   MAKO    ".repeat(
        2,
      ),
      0,
      y + 184,
      W,
    );
  }
  const coast = new Path2D(land);
  t.strokeStyle = "#bf9cf5";
  t.lineWidth = 4;
  t.shadowColor = "#060018";
  t.shadowBlur = 18;
  t.shadowOffsetY = 8;
  t.stroke(coast);
  t.fillStyle = "#496fff";
  t.fill(coast);
  t.shadowBlur = 0;
  t.shadowOffsetY = 0;
  let tex = new Uint32Array(t.getImageData(0, 0, W, H).data.buffer);
  let offsets,
    L,
    frame,
    out,
    indices,
    xyz,
    angle = -112,
    tilt = 15,
    drag,
    last = 0,
    flight,
    pending,
    dirty = true,
    renderedTilt;
  function resize() {
    L = Math.min(860, Math.round(cv.clientWidth * 0.63 * devicePixelRatio));
    if (!L) return;
    cv.width = Math.round(L * 1.6);
    cv.height = Math.round(L * 1.437);
    surface.width = surface.height = L;
    frame = s.createImageData(L, L);
    out = new Uint32Array(frame.data.buffer);
    indices = [];
    xyz = [];
    renderedTilt = null;
    for (let j = 0; j < L; j++)
      for (let i = 0; i < L; i++) {
        let u = ((i + 0.5) * 2) / L - 1,
          v = 1 - ((j + 0.5) * 2) / L,
          z = Math.sqrt(1 - u * u - v * v);
        if (!z) continue;
        let x = u * 0.9563 + v * 0.29237,
          y = v * 0.9563 - u * 0.29237;
        indices.push(j * L + i);
        xyz.push(x, y, z);
      }
    offsets = new Int32Array(indices.length);
    xyz = Float32Array.from(xyz);
    indices = Int32Array.from(indices);
    dirty = true;
  }
  // Update the canvas backing store outside the resize delivery cycle.
  let resizeHandle;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(resizeHandle);
    resizeHandle = requestAnimationFrame(resize);
  });
  observer.observe(cv);
  function project(lon, lat, h = 1) {
    let x = Math.sin((lon - angle) * R) * Math.cos(lat * R),
      a = Math.sin(lat * R),
      b = Math.cos((lon - angle) * R) * Math.cos(lat * R),
      y = a * Math.cos(tilt * R) - b * Math.sin(tilt * R),
      z = a * Math.sin(tilt * R) + b * Math.cos(tilt * R);
    return [
      (x * 0.9563 - y * 0.29237) * h * 400,
      -(y * 0.9563 + x * 0.29237) * h * 400,
      z,
    ];
  }
  function point(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, PI * 2);
    ctx.fill();
  }
  function draw() {
    if (!L) return;
    const sin = Math.sin(tilt * R),
      cos = Math.cos(tilt * R),
      shift = Math.round((angle * W) / 360);
    if (renderedTilt !== tilt) {
      renderedTilt = tilt;
      for (let i = 0, j = 0; i < indices.length; i++, j += 3) {
        const x = xyz[j],
          y = xyz[j + 1],
          z = xyz[j + 2];
        const b = Math.max(-1, Math.min(1, y * cos + z * sin));
        const row = Math.min(H - 1, Math.floor((0.5 - Math.asin(b) / PI) * H));
        const col = Math.floor(
          W * 0.5 + (Math.atan2(x, z * cos - y * sin) * W) / (2 * PI),
        );
        offsets[i] = row * W + (col & 4095);
      }
    }
    for (let i = 0; i < indices.length; i++) {
      const a = offsets[i];
      out[indices[i]] = tex[(a & ~4095) | ((a + shift) & 4095)];
    }
    s.putImageData(frame, 0, 0);
    ctx.setTransform(
      L / 800,
      0,
      0,
      L / 800,
      cv.width / 2,
      cv.height / 2 + L * 0.004,
    );
    ctx.clearRect(-700, -690, 1400, 1400);
    ctx.drawImage(surface, -400, -400, 800, 800);
    let g = ctx.createRadialGradient(-92, -133, 64, 0, 0, 400);
    g.addColorStop(0, "#ffffff18");
    g.addColorStop(0.73, "#00000000");
    g.addColorStop(0.98, "#1f124431");
    g.addColorStop(1, "#d2dcff77");
    point(0, 0, 400, g);
    for (let [, lon, lat] of places) {
      let [x, y, z] = project(lon, lat);
      if (z > 0) point(x, y, 4, "#ffffedcc");
    }
    if (!flight) return;
    const { order, age } = flight;
    const [name, lon, lat] = order.place,
      [x, y, z] = project(lon, lat);
    if (age >= 580 && age < 1850) approach((age - 580) / 1270, order.id);
    if (z <= 0 || age < 1260) return;
    ctx.save();
    const hit = clamp((age - 1850) / 480);
    ctx.globalAlpha = clamp((age - 1260) / 200);
    point(x, y, 12, "#151323");
    point(x, y, 9, "#fff");
    point(x, y, 6, "#ff6400");
    if (hit > 0 && hit < 1) {
      ctx.save();
      ctx.globalAlpha = 1 - hit;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, 12 + hit * 50, 0, 2 * PI);
      ctx.stroke();
      ctx.restore();
    }
    const reveal = clamp((age - 1640) / 230);
    ctx.globalAlpha = reveal;
    ctx.font = "850 21px Inter";
    ctx.textAlign = "center";
    const label = name.toUpperCase() + "  +$" + order.value,
      w = ctx.measureText(label).width + 38;
    const top = y - 73 + 10 * (1 - reveal);
    ctx.fillStyle = "#111014";
    ctx.beginPath();
    ctx.roundRect(x - w / 2, top, w, 42, 21);
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "white";
    ctx.fillText(label, x, top + 28);
    ctx.restore();
  }
  function clamp(t) {
    return Math.min(1, Math.max(0, t));
  }
  function approach(p, id) {
    const side = id % 2 ? 1 : -1;
    // The nose follows the tangent of a cubic approach to the settled camera centre.
    function path(t) {
      const u = 1 - t;
      return [
        side * (380 * u * u * u + 3 * 350 * u * u * t + 3 * 125 * u * t * t),
        -330 * u * u * u - 3 * 495 * u * u * t + 3 * 162 * u * t * t,
      ];
    }
    const [x, y] = path(p),
      [nx, ny] = path(p + 0.001);
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= 48; i++)
      ctx.lineTo(...path(Math.max(0, p - 0.52 * (1 - i / 48))));
    ctx.setLineDash([8, 9]);
    ctx.lineCap = "round";
    ctx.globalAlpha = Math.min(1, p * 7, (1 - p) * 6);
    ctx.strokeStyle = "#1b163688";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(ny - y, nx - x));
    const scale = 0.62 * (0.65 + 0.56 * Math.sin(PI * p)) * (1 - 0.72 * p ** 6);
    ctx.scale(scale, scale * Math.cos(0.6 * Math.sin(2 * PI * p)));
    ctx.setLineDash([]);
    ctx.lineJoin = "round";
    function fold(color, ...points) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      for (const pair of points) ctx.lineTo(...pair);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = "#151228";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.shadowBlur = 9;
    ctx.shadowOffsetY = 7;
    ctx.shadowColor = "#100c2a55";
    fold("#fff", [-95, -36], [-73, -4], [-82, 19], [-59, 10], [-80, 39]);
    ctx.shadowColor = "transparent";
    fold("#9ab0ff", [-73, -4], [-82, 19]);
    fold("#425ae2", [-82, 19], [-58, 9]);
    fold("#edf2ff", [-58, 9], [-80, 39]);
    ctx.restore();
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function focus(order) {
    const [, lon, lat] = order.place;
    const delta = ((((lon - angle) % 360) + 540) % 360) - 180;
    flight = {
      order,
      from: angle,
      start: tilt,
      delta,
      age: reduced.matches ? 2400 : 0,
    };
    if (reduced.matches) {
      angle = lon;
      tilt = lat;
    }
    cv.setAttribute(
      "aria-label",
      "Order in " + order.place[0] + ". Drag or use arrow keys to rotate.",
    );
    dirty = true;
  }
  cv.onpointerdown = (e) => {
    drag = e.clientX;
    cv.setPointerCapture(e.pointerId);
  };
  cv.onpointermove = (e) => {
    if (drag == null) return;
    if (flight?.age < 1850) pending = flight.order;
    flight = null;
    angle -= (e.clientX - drag) * 0.32;
    drag = e.clientX;
    dirty = true;
  };
  cv.onlostpointercapture = () => {
    drag = null;
    if (pending) {
      focus(pending);
      pending = null;
    }
  };
  cv.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    flight = null;
    angle += e.key === "ArrowLeft" ? -18 : 18;
    dirty = true;
    e.preventDefault();
  };
  function loop(now) {
    animationHandle = requestAnimationFrame(loop);
    if (now - last < 30 && !dirty) return;
    const dt = Math.min(100, now - last);
    last = now;
    if (
      flight &&
      flight.age < 2400 &&
      drag == null &&
      (!quiet() || reduced.matches)
    ) {
      flight.age = reduced.matches ? 2400 : Math.min(2400, flight.age + dt);
      const t = clamp(flight.age / 1250),
        ease = t * t * t * (10 + t * (-15 + 6 * t));
      angle = flight.from + flight.delta * ease;
      tilt = flight.start + (flight.order.place[2] - flight.start) * ease;
      dirty = true;
    }
    if (dirty) {
      draw();
      dirty = false;
    }
  }
  let animationHandle = requestAnimationFrame(loop);
  return {
    dispose() {
      cancelAnimationFrame(animationHandle);
      cancelAnimationFrame(resizeHandle);
      observer.disconnect();
    },
    markers(next, keys) {
      places = next;
      dirty = true;
      if (flight && !keys.has(flight.order.key)) flight = null;
      if (pending && !keys.has(pending.key)) pending = null;
      if (!flight)
        cv.setAttribute(
          "aria-label",
          "Order globe. Drag or use arrow keys to rotate.",
        );
    },
    arrive(order) {
      if (drag != null) pending = order;
      else focus(order);
    },
  };
}
