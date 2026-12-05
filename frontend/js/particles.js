import * as THREE from "../vendor/three/build/three.module.js";
import { EffectComposer } from "../vendor/three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "../vendor/three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "../vendor/three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { AfterimagePass } from "../vendor/three/examples/jsm/postprocessing/AfterimagePass.js";

const container = document.getElementById("threeHeartBg");

if (container) {
  const COUNT = 18000;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0f172a);

  const initW = Math.max(260, container.clientWidth || 560);
  const initH = Math.max(240, container.clientHeight || 480);

  const camera = new THREE.PerspectiveCamera(60, initW / initH, 0.1, 1000);
  camera.position.set(0, 0, 74);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setSize(initW, initH);
  renderer.setPixelRatio(Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 3));
  container.appendChild(renderer.domElement);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(initW, initH), 1.35, 0.4, 0.15);
  composer.addPass(bloomPass);
  const afterimagePass = new AfterimagePass(0.62);
  composer.addPass(afterimagePass);

  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(COUNT * 3);
  const colors = new Float32Array(COUNT * 3);

  // Precompute static heart particle surface coordinates & crack seam coefficients
  const baseX = new Float32Array(COUNT);
  const baseY = new Float32Array(COUNT);
  const baseZ = new Float32Array(COUNT);
  const sideArr = new Float32Array(COUNT);
  const seamArr = new Float32Array(COUNT);

  const cols = 140;
  const rows = Math.max(1, Math.floor(COUNT / cols));
  for (let i = 0; i < COUNT; i++) {
    const u = ((i % cols) / cols) * Math.PI * 2;
    const v = (Math.floor(i / cols) / rows) * Math.PI * 2;
    const sinU = Math.sin(u);
    const cosU = Math.cos(u);
    const hx0 = 16 * sinU * sinU * sinU;
    const hy0 = 13 * cosU - 5 * Math.cos(2 * u) - 2 * Math.cos(3 * u) - Math.cos(4 * u);
    const thick = 0.3 + 0.7 * Math.abs(sinU);
    baseX[i] = hx0 + Math.cos(v) * thick * 2.5;
    baseY[i] = hy0;
    baseZ[i] = Math.sin(v) * thick * 3.5;

    const nx = baseX[i] / 16.0;
    sideArr[i] = nx >= 0 ? 1.0 : -1.0;
    seamArr[i] = Math.max(0.0, 1.0 - Math.abs(nx) * 5.0);
  }

  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: 0.45,
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geometry, material);
  scene.add(points);

  const clock = new THREE.Clock();
  let lastElapsed = 0;
  const curBg = new THREE.Color(0x0f172a);
  const tgtBg = new THREE.Color(0x0f172a);
  let curC0 = { r: 0.16, g: 0.42, b: 1.0 };
  let curC1 = { r: 0.56, g: 0.48, b: 0.0 };

  function animate() {
    requestAnimationFrame(animate);
    const time = clock.getElapsedTime();
    const dt = Math.min(0.1, Math.max(0.001, time - lastElapsed));
    lastElapsed = time;

    const ds = document.documentElement.dataset;
    const isLocked = ds.locked === "true";
    const isPartner = ds.mood === "partner";
    const isMorphing = ds.morphing === "true";
    const isUnlocking = ds.unlocking === "true";

    const lerpRate = isMorphing ? 1.15 : isUnlocking ? 4.8 : 9.0;
    const alpha = Math.min(1, 1 - Math.exp(-dt * lerpRate));

    tgtBg.setHex(isLocked ? 0x1f070a : isPartner ? 0x1a0812 : 0x0f172a);
    curBg.lerp(tgtBg, alpha);
    scene.background.copy(curBg);

    const tgt0 = isLocked
      ? { r: 0.94, g: 0.14, b: 0.16 }
      : isPartner
        ? { r: 0.96, g: 0.28, b: 0.58 }
        : { r: 0.16, g: 0.42, b: 1.0 };
    const tgt1 = isLocked
      ? { r: 0.0, g: 0.28, b: 0.22 }
      : isPartner
        ? { r: 0.0, g: 0.44, b: 0.18 }
        : { r: 0.56, g: 0.48, b: 0.0 };

    curC0.r += (tgt0.r - curC0.r) * alpha;
    curC0.g += (tgt0.g - curC0.g) * alpha;
    curC0.b += (tgt0.b - curC0.b) * alpha;
    curC1.r += (tgt1.r - curC1.r) * alpha;
    curC1.g += (tgt1.g - curC1.g) * alpha;
    curC1.b += (tgt1.b - curC1.b) * alpha;

    const rawAmp = window.tuinAudioLevel || 0;
    const voiceAmp = rawAmp > 0.025 ? rawAmp : 0;

    points.rotation.y = time * 0.22;
    points.rotation.x = Math.sin(time * 0.35) * 0.05;
    camera.position.x = Math.sin(time * 0.25) * 2.0;
    camera.position.y = Math.cos(time * 0.20) * 1.1;
    camera.lookAt(0, 0, 0);
    // Keep bloom and beat completely calm during silence; brighten & pulse only when audio output > 0.025
    bloomPass.strength = 0.42 + voiceAmp * 1.25;

    const posArr = geometry.attributes.position.array;
    const colArr = geometry.attributes.color.array;

    const rawBp = Math.sin(time * 0.42) * 0.5 + 0.5;
    const bp = rawBp * rawBp * (3.0 - 2.0 * rawBp);
    const beat = 1.0 + (voiceAmp > 0 ? (0.04 + 0.18 * voiceAmp) * Math.abs(Math.sin(time * 5.2)) * (1.0 - bp * 0.4) : 0.0);
    const chaos = 0.55 + voiceAmp * 2.2;

    for (let i = 0; i < COUNT; i++) {
      const crackFire = seamArr[i] * bp;
      const cf2 = crackFire * crackFire;
      const scatter = cf2 * chaos * 2.2;
      const sx = Math.sin(i * 1.618 + time * 3.0) * scatter;
      const sy = Math.sin(i * 2.718 + time * 2.5) * scatter;
      const sz = Math.sin(i * 3.141 + time * 2.0) * scatter;

      const tx = (baseX[i] * beat + sideArr[i] * bp * 7.5 + sx) * 1.55;
      const ty = ((baseY[i] - 2.5) * beat - bp * bp * 3.5 + sy) * 1.55;
      const tz = (baseZ[i] + sz) * 1.55;

      const i3 = i * 3;
      posArr[i3] += (tx - posArr[i3]) * 0.12;
      posArr[i3 + 1] += (ty - posArr[i3 + 1]) * 0.12;
      posArr[i3 + 2] += (tz - posArr[i3 + 2]) * 0.12;

      colArr[i3] = Math.min(1, curC0.r + crackFire * curC1.r + voiceAmp * 0.12);
      colArr[i3 + 1] = Math.min(1, curC0.g + crackFire * curC1.g + voiceAmp * 0.10);
      colArr[i3 + 2] = Math.min(1, curC0.b + crackFire * curC1.b);
    }

    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.color.needsUpdate = true;
    composer.render();
  }

  new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = Math.max(200, Math.floor(entry.contentRect.width));
      const h = Math.max(200, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer.setSize(w, h);
    }
  }).observe(container);

  animate();
}
