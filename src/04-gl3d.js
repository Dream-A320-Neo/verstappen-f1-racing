/* =====================================================================
 * 04-gl3d.js —— three.js 渲染器（V2.0.0）
 *
 * 为什么换掉手写 WebGL：
 *   手写实现里视图矩阵 / 透视投影 / 相机 lookAt / 模型矩阵各有各的坑，
 *   反复出现「世界消失 / 车被埋在路面下 / 相机在车头看车尾 / 地面立起来」。
 *   改用 three.js 后这些全部由引擎负责，本项目只负责：
 *     · 用赛道数据生成世界几何（路面 / 路肩 / 缓冲区 / 草地 / 护栏 / 看台）
 *     · 用基本体拼装车模
 *     · 每帧设置 car.position / car.rotation.y 和 camera.position / lookAt
 *
 * 坐标约定（与 01-core / 02-race 一致）：
 *   forward = (sin h, cos h)，h 增大 = 向右偏；本地 +z 是车头
 *   three.js 的 rotation.y = h 时，本地 +z 正好映射到 (sin h, 0, cos h) —— 天然对齐
 * ===================================================================== */
'use strict';

var GL3D = (function () {
  var renderer = null, scene = null, camera = null;
  var worldMesh = null;
  var carCache = {};          // driver.id → THREE.Group
  var state = { camera: 'chase' };

  // ---------------- 初始化 ----------------
  function init(canvas) {
    if (!window.THREE) return false;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false });
    } catch (e) { return false; }
    if (!renderer) return false;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x9db8d0);
    scene.fog = new THREE.Fog(0x9db8d0, 400, 2200);

    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    var sun = new THREE.DirectionalLight(0xffffff, 0.75);
    sun.position.set(300, 600, 200);
    scene.add(sun);

    camera = new THREE.PerspectiveCamera(68, 1, 0.5, 6000);
    return true;
  }
  function available() { return !!renderer; }

  function resize() {
    if (!renderer) return;
    var w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
    if (renderer.domElement.width !== Math.floor(w * renderer.getPixelRatio()) ||
        renderer.domElement.height !== Math.floor(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    }
  }

  // ---------------- 世界几何 ----------------
  function buildWorld(track) {
    if (!scene) return null;
    if (worldMesh) { scene.remove(worldMesh); worldMesh.geometry.dispose(); worldMesh = null; }

    var RH = Track.ROAD_HALF, CW = Track.CURB_W, RU = Track.RUNOFF_MAX;
    var C = {
      road: [0.28, 0.29, 0.31],
      runoff: [0.55, 0.50, 0.38],
      grass: [0.24, 0.45, 0.22],
      line: [0.92, 0.94, 0.97],
      kerbA: [0.90, 0.90, 0.92],
      kerbB: [0.80, 0.10, 0.12],
      wall: [0.78, 0.81, 0.85],
      stand: [0.16, 0.20, 0.30],
      crowd: [0.55, 0.42, 0.22],
      roof: [0.72, 0.76, 0.80],
    };
    var pos = [], col = [], idx = [];
    function quad(a, b, c, d, color) {
      var base = pos.length / 3;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      for (var k = 0; k < 4; k++) col.push(color[0], color[1], color[2]);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    function box(cx, cy, cz, sx, sy, sz, color, yaw) {
      // 简单的轴对齐盒子（看台/护栏用），yaw 只在需要时旋转
      var hx = sx / 2, hy = sy / 2, hz = sz / 2;
      var cyaw = Math.cos(yaw || 0), syaw = Math.sin(yaw || 0);
      function P(lx, ly, lz) {
        return [cx + lx * cyaw + lz * syaw, cy + ly, cz - lx * syaw + lz * cyaw];
      }
      // 8 个角
      var c000 = P(-hx, -hy, -hz), c100 = P(hx, -hy, -hz), c110 = P(hx, hy, -hz), c010 = P(-hx, hy, -hz);
      var c001 = P(-hx, -hy, hz), c101 = P(hx, -hy, hz), c111 = P(hx, hy, hz), c011 = P(-hx, hy, hz);
      quad(c001, c101, c111, c011, color);   // +z
      quad(c100, c000, c010, c110, color);   // -z
      quad(c101, c100, c110, c111, color);   // +x
      quad(c000, c001, c011, c010, color);   // -x
      quad(c011, c111, c110, c010, color);   // +y
      quad(c000, c100, c101, c001, color);   // -y
    }

    var n = track.count;
    for (var i = 0; i < n; i++) {
      var a = track.segments[i], b = track.segments[(i + 1) % n];
      var n0x = -Math.cos(a.h), n0z = Math.sin(a.h);
      var n1x = -Math.cos(b.h), n1z = Math.sin(b.h);
      function P(seg, nx, nz, off, dy) { return [seg.x + nx * off, seg.y + (dy || 0), seg.z + nz * off]; }

      // 草地（左右各一片，从缓冲区边缘到很远）
      quad(P(a, n0x, n0z, -(RU + 260), -0.30), P(b, n1x, n1z, -(RU + 260), -0.30),
           P(b, n1x, n1z, -RU, -0.30), P(a, n0x, n0z, -RU, -0.30), C.grass);
      quad(P(a, n0x, n0z, RU, -0.30), P(b, n1x, n1z, RU, -0.30),
           P(b, n1x, n1z, RU + 260, -0.30), P(a, n0x, n0z, RU + 260, -0.30), C.grass);
      // 缓冲区（两侧）
      quad(P(a, n0x, n0z, -(RH + CW), 0.02), P(b, n1x, n1z, -(RH + CW), 0.02),
           P(b, n1x, n1z, -RU, 0.02), P(a, n0x, n0z, -RU, 0.02), C.runoff);
      quad(P(a, n0x, n0z, RU, 0.02), P(b, n1x, n1z, RU, 0.02),
           P(b, n1x, n1z, RH + CW, 0.02), P(a, n0x, n0z, RH + CW, 0.02), C.runoff);
      // 路肩（立体块：顶面 + 内侧立面），按弯道显示
      if (a.curb) {
        [-1, 1].forEach(function (sd) {
          var kc = (Math.floor(i / 3) % 2 === 0) ? C.kerbA : C.kerbB;
          var inA = [a.x + n0x * RH * sd, a.y + 0.12, a.z + n0z * RH * sd];
          var inB = [b.x + n1x * RH * sd, b.y + 0.12, b.z + n1z * RH * sd];
          var outA = [a.x + n0x * (RH + CW) * sd, a.y + 0.12, a.z + n0z * (RH + CW) * sd];
          var outB = [b.x + n1x * (RH + CW) * sd, b.y + 0.12, b.z + n1z * (RH + CW) * sd];
          quad(inA, inB, outB, outA, kc);                                    // 顶面
          quad([inA[0], a.y + 0.01, inA[2]], [inB[0], b.y + 0.01, inB[2]], inB, inA, kc); // 内侧立面
        });
      }
      // 路面
      quad(P(a, n0x, n0z, -RH, 0.06), P(b, n1x, n1z, -RH, 0.06),
           P(b, n1x, n1z, RH, 0.06), P(a, n0x, n0z, RH, 0.06), C.road);
      // 两侧白线
      quad(P(a, n0x, n0z, -RH, 0.09), P(b, n1x, n1z, -RH, 0.09),
           P(b, n1x, n1z, -RH + 0.45, 0.09), P(a, n0x, n0z, -RH + 0.45, 0.09), C.line);
      quad(P(a, n0x, n0z, RH - 0.45, 0.09), P(b, n1x, n1z, RH - 0.45, 0.09),
           P(b, n1x, n1z, RH, 0.09), P(a, n0x, n0z, RH, 0.09), C.line);
      // 护栏（两侧，高 1.0 米）
      [-1, 1].forEach(function (sd) {
        var off = (RH + CW + RU) * sd;
        var p0 = [a.x + n0x * off, a.y, a.z + n0z * off];
        var p1 = [b.x + n1x * off, b.y, b.z + n1z * off];
        var wallC = (Math.floor(i / 6) % 2 === 0) ? C.wall : [C.wall[0] * 0.82, C.wall[1] * 0.82, C.wall[2] * 0.82];
        quad([p0[0], p0[1], p0[2]], [p1[0], p1[1], p1[2]], [p1[0], p1[1] + 1.0, p1[2]], [p0[0], p0[1] + 1.0, p0[2]], wallC);
      });
    }

    // 起点线（棋盘格）
    var s0 = track.segments[0];
    var nx0 = -Math.cos(s0.h), nz0 = Math.sin(s0.h);
    for (var r = 0; r < 2; r++) {
      for (var q = -8; q < 8; q += 2) {
        var colC = ((r + q) % 4 === 0) ? C.line : [0.12, 0.13, 0.15];
        var a0 = s0.x + nx0 * q, a1 = s0.x + nx0 * (q + 2);
        var b0 = s0.z + nz0 * q, b1 = s0.z + nz0 * (q + 2);
        var fx = Math.sin(s0.h), fz = Math.cos(s0.h);
        var z0 = r * 1.2, z1 = z0 + 1.2;
        quad([a0, s0.y + 0.10, b0], [a1, s0.y + 0.10, b1],
             [a1 + fx * (z1 - z0), s0.y + 0.10, b1 + fz * (z1 - z0)],
             [a0 + fx * (z1 - z0), s0.y + 0.10, b0 + fz * (z1 - z0)], colC);
      }
    }

    // 观众看台：沿赛道每 40 段一座（阶梯 + 顶棚 + 观众色块）
    var STAND_SPACING = 40;
    for (var si = 0; si < n; si += STAND_SPACING) {
      var seg0 = track.segments[si];
      var side = Math.abs(seg0.curve) > 0.004 ? 1 : -1;
      var snx = -Math.cos(seg0.h) * side, snz = Math.sin(seg0.h) * side;
      var baseOff = RH + CW + RU + 18;
      var bx = seg0.x + snx * baseOff, bz = seg0.z + snz * baseOff, by = seg0.y;
      var yaw = seg0.h + Math.PI / 2;
      for (var tier = 0; tier < 5; tier++) {
        var tOff = baseOff + tier * 2.0;
        box(seg0.x + snx * tOff, by + tier * 1.0 + 0.5, seg0.z + snz * tOff,
            24, 1.0, 2.0, C.stand, yaw);
        // 观众（一排小方块，用队伍色块近似）
        for (var ci = 0; ci < 8; ci++) {
          var along = (ci - 3.5) * 2.6;
          var cx2 = seg0.x + snx * tOff + Math.cos(seg0.h) * along;
          var cz2 = seg0.z + snz * tOff - Math.sin(seg0.h) * along;
          box(cx2, by + tier * 1.0 + 1.25, cz2, 1.6, 0.7, 1.0, C.crowd, yaw);
        }
      }
      box(seg0.x + snx * (baseOff + 4), by + 8.0, seg0.z + snz * (baseOff + 4), 26, 0.4, 14, C.roof, yaw);
    }

    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    var mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    worldMesh = new THREE.Mesh(geo, mat);
    worldMesh.frustumCulled = false;
    scene.add(worldMesh);
    return worldMesh;
  }

  // ---------------- 车模 ----------------
  function buildCar(driver) {
    if (!scene) return null;
    if (carCache[driver.id]) return carCache[driver.id];
    var g = new THREE.Group();
    var bodyC = new THREE.Color(driver.color || '#123a8f');
    var accC = new THREE.Color(driver.accent || '#e10600');
    var carbon = new THREE.Color(0x14161a);
    var black = new THREE.Color(0x0a0c10);
    var helm = new THREE.Color(0xffd700);

    function add(w, h, d, x, y, z, color) {
      var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d),
        new THREE.MeshLambertMaterial({ color: color }));
      m.position.set(x, y, z);
      g.add(m);
      return m;
    }

    // 车身：侧面收窄的几段（本地 +z 为车头）
    add(0.62, 0.46, 1.55, 0, 0.40, -0.55, bodyC);   // 侧箱段（加高）
    add(0.44, 0.42, 1.30, 0, 0.48, 0.55, bodyC);    // 座舱段（加高）
    add(0.30, 0.26, 1.00, 0, 0.34, 1.55, bodyC);    // 鼻锥
    add(0.18, 0.14, 0.40, 0, 0.24, 2.15, bodyC);    // 鼻尖
    add(0.34, 0.42, 1.20, 0, 0.70, -0.65, bodyC);   // 引擎盖（加高加厚）
    add(0.22, 0.16, 0.12, 0, 0.60, 0.20, black);    // 进气口（朝前）
    add(0.20, 0.14, 0.10, 0, 0.55, -1.35, bodyC);   // 后端封口
    // 侧箱进气口（贴车身）
    add(0.10, 0.14, 0.22, 0.30, 0.40, 0.60, black);
    add(0.10, 0.14, 0.22, -0.30, 0.40, 0.60, black);
    // 底板
    add(1.25, 0.06, 3.9, 0, 0.10, -0.10, carbon);
    // 扩散器
    add(0.66, 0.24, 0.40, 0, 0.22, -1.90, carbon);
    // 头盔
    add(0.20, 0.20, 0.22, 0, 0.86, 0.35, helm);
    // Halo：细管（前段水平 0.855m，后段下落到 0.72m）
    var haloMat = new THREE.MeshLambertMaterial({ color: carbon });
    var haloTube = new THREE.Mesh(new THREE.TorusGeometry(0.30, 0.018, 6, 16), haloMat);
    haloTube.rotation.x = Math.PI / 2;
    haloTube.position.set(0, 0.95, 0.50);
    g.add(haloTube);
    add(0.026, 0.30, 0.026, 0, 0.80, 1.02, carbon);   // 中央支柱
    // 前翼：三层薄片 + 端板
    add(1.90, 0.035, 0.33, 0, 0.11, 2.35, accC);
    add(1.80, 0.035, 0.30, 0, 0.20, 2.28, accC);
    add(1.70, 0.035, 0.26, 0, 0.29, 2.21, accC);
    add(0.035, 0.26, 0.50, 0.98, 0.20, 2.30, accC);
    add(0.035, 0.26, 0.50, -0.98, 0.20, 2.30, accC);
    // 尾翼：主翼 + DRS + 端板 + 梁翼
    add(1.05, 0.05, 0.34, 0, 1.00, -1.92, accC);
    add(1.00, 0.045, 0.22, 0, 0.90, -2.16, accC);
    add(0.035, 0.72, 0.70, 0.95, 0.78, -2.02, accC);
    add(0.035, 0.72, 0.70, -0.95, 0.78, -2.02, accC);
    add(0.92, 0.035, 0.22, 0, 0.34, -2.30, carbon);
    add(0.82, 0.030, 0.18, 0, 0.22, -2.40, carbon);

    // 轮胎：圆柱 + 配方色环
    var comp = (window.Cars && Cars.compounds[driver.compound || 'medium']) || { ring: '#f5c400' };
    var ringC = new THREE.Color(comp.ring || '#f5c400');
    var tyreMat = new THREE.MeshLambertMaterial({ color: 0x0d0f12 });
    var ringMat = new THREE.MeshLambertMaterial({ color: ringC });
    var wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 18);
    var ringGeo = new THREE.CylinderGeometry(0.365, 0.365, 0.05, 18);
    [[-0.78, 1.78], [0.78, 1.78], [-0.78, -1.78], [0.78, -1.78]].forEach(function (q) {
      var w = new THREE.Mesh(wheelGeo, tyreMat);
      w.rotation.z = Math.PI / 2;
      w.position.set(q[0], 0.36, q[1]);
      g.add(w);
      var rg = new THREE.Mesh(ringGeo, ringMat);
      rg.rotation.z = Math.PI / 2;
      rg.position.set(q[0] + (q[0] > 0 ? 0.10 : -0.10), 0.36, q[1]);
      g.add(rg);
    });

    g.visible = false;
    scene.add(g);
    carCache[driver.id] = g;
    return g;
  }

  // ---------------- 每帧绘制 ----------------
  function draw(race) {
    if (!renderer || !race) return;
    resize();
    var p = race.player, track = race.track;
    var smp = Track.sample3d(track, p.z, {});
    var px = smp.x + smp.nx * p.offset;
    var pz = smp.z + smp.nz * p.offset;
    var py = smp.y;
    var yaw = p.heading;
    var cockpit = state.camera === 'cockpit';

    if (cockpit) {
      var fx = Math.sin(yaw), fz = Math.cos(yaw);
      camera.position.set(px + fx * 0.3, py + 1.05, pz + fz * 0.3);
      camera.lookAt(px + fx * 40, py + 1.0, pz + fz * 40);
    } else {
      // 车尾斜上方：后 8.5 米、高 3.0 米，看向前方 20 米处
      camera.position.set(px - Math.sin(yaw) * 8.5, py + 3.0, pz - Math.cos(yaw) * 8.5);
      camera.lookAt(px + Math.sin(yaw) * 20, py + 1.6, pz + Math.cos(yaw) * 20);
    }

    // 所有车辆
    for (var i = 0; i < race.cars.length; i++) {
      var c = race.cars[i];
      var g = carCache[c.id];
      if (!g) continue;
      if (c === p && cockpit) { g.visible = false; continue; }
      var s = Track.sample3d(track, c.z, {});
      g.visible = true;
      g.position.set(s.x + s.nx * c.offset, s.y + 0.02, s.z + s.nz * c.offset);
      g.rotation.y = c.heading;
      g.rotation.z = c.roll || 0;
      g.rotation.x = c.pitch || 0;
    }

    renderer.render(scene, camera);
  }

  return {
    init: init, available: available, buildWorld: buildWorld, buildCar: buildCar,
    draw: draw, state: state, version: 'V2.0.0',
  };
})();

if (typeof module !== 'undefined' && module.exports) { module.exports = GL3D; }
