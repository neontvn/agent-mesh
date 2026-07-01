import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const HEALTH_COLORS = {
    healthy:   0x5cd5fb,
    degraded:  0xf5b557,
    unhealthy: 0xff5577,
    unknown:   0x6b87b3,
};

let scene, camera, renderer, controls;
let container;
const VIEW_SIZE = 11; // half-height of the orthographic view, in world units
const agentGroups = new Map(); // agent_id -> THREE.Group
const activeArcs = [];         // [{ caller, callee, t, particle, arc, curve }]

// ===================== Init =====================

export function initScene(el) {
    container = el;

    scene = new THREE.Scene();

    const w = container.clientWidth;
    const h = container.clientHeight;
    const aspect = w / h;

    camera = new THREE.OrthographicCamera(
        -VIEW_SIZE * aspect, VIEW_SIZE * aspect,
        VIEW_SIZE, -VIEW_SIZE,
        0.1, 100,
    );
    camera.position.set(0, 0, 20);
    camera.lookAt(0, 0, 0);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(w, h);
    renderer.setClearColor(0xffffff, 0);
    container.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableRotate = false; // 2D: pan + zoom only
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.screenSpacePanning = true;
    controls.minZoom = 0.4;
    controls.maxZoom = 5;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };

    // Lighting
    scene.add(new THREE.AmbientLight(0xe8efff, 0.9));
    const dir = new THREE.DirectionalLight(0x7aa2ff, 0.35);
    dir.position.set(5, 12, 5);
    scene.add(dir);

    // A few faint points keep an active-flow feel without turning the card dark.
    addStarfield();

    window.addEventListener('resize', onResize);
    animate();
}

function onResize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    const aspect = w / h;
    camera.left = -VIEW_SIZE * aspect;
    camera.right = VIEW_SIZE * aspect;
    camera.top = VIEW_SIZE;
    camera.bottom = -VIEW_SIZE;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
}

function addStarfield() {
    const count = 220;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 70;
        positions[i * 3 + 1] = (Math.random() - 0.5) * 45;
        positions[i * 3 + 2] = -6;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
        color: 0x7ea4f8,
        size: 0.09,
        transparent: true,
        opacity: 0.2,
    });
    scene.add(new THREE.Points(geom, mat));
}

// ===================== Agents =====================

export function syncAgents(list) {
    const seen = new Set();
    for (const a of list) {
        seen.add(a.id);
        if (!agentGroups.has(a.id)) {
            const g = createAgentGroup(a);
            agentGroups.set(a.id, g);
            scene.add(g);
        } else {
            setHealth(a.id, a.health);
        }
    }
    // Remove agents that have disappeared
    for (const [id, group] of agentGroups) {
        if (!seen.has(id)) {
            scene.remove(group);
            disposeGroup(group);
            agentGroups.delete(id);
        }
    }
    layoutAgents();
}

// Icon glyph chosen by capability keyword (monochrome, drawn on the node face).
const NODE_ICONS = [
    [/(plan|kit|orchestrat)/, '✦'],
    [/(writ|question|summar)/, '✎'],
    [/(critic|critique|review)/, '★'],
    [/(compil|build|doc)/, '▤'],
    [/(search|research|retriev)/, '◎'],
    [/(memory|store|vector|cache)/, '▦'],
];

function iconForAgent(agent) {
    const caps = (agent.capabilities || []).join(' ').toLowerCase();
    for (const [re, glyph] of NODE_ICONS) {
        if (re.test(caps)) return glyph;
    }
    return '◆';
}

function hexCSS(n) {
    return '#' + n.toString(16).padStart(6, '0');
}

// Draw the flat node face — disc, ring, icon, and a health-colored status dot —
// onto a 256x256 canvas used as the node sprite's texture.
function drawNode(ctx, healthColor, icon) {
    const R = 96;
    const cx = 128;
    const cy = 128;
    ctx.clearRect(0, 0, 256, 256);

    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(37, 99, 255, 0.18)';
    ctx.stroke();

    ctx.fillStyle = '#2563ff';
    ctx.font = '108px "SF Pro Display", "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon, cx, cy + 6);

    ctx.beginPath();
    ctx.arc(cx + R * 0.62, cy + R * 0.62, 15, 0, Math.PI * 2);
    ctx.fillStyle = hexCSS(healthColor);
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.98)';
    ctx.stroke();
}

function createAgentGroup(agent) {
    const group = new THREE.Group();
    const color = HEALTH_COLORS[agent.health] || HEALTH_COLORS.healthy;
    const icon = iconForAgent(agent);

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    drawNode(ctx, color, icon);

    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const node = new THREE.Sprite(mat);
    node.scale.set(1.8, 1.8, 1);
    group.add(node);

    const label = makeLabel(agent.id);
    label.position.y = -1.45;
    group.add(label);

    group.userData = { node, canvas, ctx, tex, icon, color, health: agent.health, agent };
    return group;
}

function disposeGroup(group) {
    group.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
                if (m.map) m.map.dispose();
                m.dispose();
            }
        }
    });
}

export function setHealth(agentId, health) {
    const group = agentGroups.get(agentId);
    if (!group) return;
    const color = HEALTH_COLORS[health] || HEALTH_COLORS.unknown;
    if (group.userData.color === color) return;
    group.userData.color = color;
    group.userData.health = health;
    drawNode(group.userData.ctx, color, group.userData.icon);
    group.userData.tex.needsUpdate = true;
}

function makeLabel(text) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.font = '500 36px "SF Pro Display", "Inter", sans-serif';
    ctx.fillStyle = 'rgba(16, 27, 57, 0.92)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
    ctx.shadowBlur = 4;
    ctx.fillText(text, 256, 64);
    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(4, 1, 1);
    return sprite;
}

// Lay out agents in a loose constellation (slight randomness based on id hash).
function layoutAgents() {
    const ids = Array.from(agentGroups.keys()).sort();
    const n = ids.length;
    if (n === 0) return;
    const radius = Math.max(4, n * 0.9);
    ids.forEach((id, i) => {
        const angle = (i / n) * Math.PI * 2;
        const jitter = hashTo01(id);
        const r = radius * (0.85 + jitter * 0.3);
        const group = agentGroups.get(id);
        group.position.set(Math.cos(angle) * r, Math.sin(angle) * r, 0);
    });
}

function hashTo01(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = (h * 16777619) >>> 0;
    }
    return (h % 1000) / 1000;
}

// ===================== Invoke animations =====================

export function animateInvoke(callerId, calleeId, ok = true) {
    const a = agentGroups.get(callerId);
    const b = agentGroups.get(calleeId);
    if (!a || !b) return;

    const start = a.position.clone();
    const end = b.position.clone();
    const mid = start.clone().add(end).multiplyScalar(0.5);
    const dist = start.distanceTo(end);
    mid.y += Math.min(4, dist * 0.45);
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);

    // Color the arc cyan for successful invokes, red for failed ones.
    const arcColor = ok ? 0x5cd5fb : 0xff5577;
    const particleColor = ok ? 0xffffff : 0xff99aa;

    const arcGeom = new THREE.TubeGeometry(curve, 48, 0.05, 8, false);
    const arcMat = new THREE.MeshBasicMaterial({
        color: arcColor,
        transparent: true,
        opacity: ok ? 0.55 : 0.7,
    });
    const arc = new THREE.Mesh(arcGeom, arcMat);
    scene.add(arc);

    // Bright particle that flies along the curve
    const partGeom = new THREE.SphereGeometry(0.13, 16, 16);
    const partMat = new THREE.MeshBasicMaterial({ color: particleColor, transparent: true, opacity: 1 });
    const particle = new THREE.Mesh(partGeom, partMat);
    scene.add(particle);

    activeArcs.push({
        caller: callerId,
        callee: calleeId,
        startedAt: performance.now(),
        durationMs: 1000,
        particle,
        arc,
        arcMat,
        curve,
        ok,
    });
}

// ===================== Animate loop =====================

function animate() {
    requestAnimationFrame(animate);
    controls.update();

    const t = performance.now();

    // Subtle breathing on each node sprite
    for (const [, group] of agentGroups) {
        const node = group.userData.node;
        if (!node) continue;
        const s = 1.8 * (1 + Math.sin(t * 0.0015 + group.position.x * 0.1) * 0.03);
        node.scale.set(s, s, 1);
    }

    // Animate active arcs and particles
    for (let i = activeArcs.length - 1; i >= 0; i--) {
        const inv = activeArcs[i];
        const elapsed = t - inv.startedAt;
        const progress = elapsed / inv.durationMs;

        if (progress >= 1) {
            scene.remove(inv.arc);
            scene.remove(inv.particle);
            inv.arc.geometry.dispose();
            inv.arc.material.dispose();
            inv.particle.geometry.dispose();
            inv.particle.material.dispose();
            activeArcs.splice(i, 1);
            continue;
        }

        const point = inv.curve.getPoint(progress);
        inv.particle.position.copy(point);
        inv.particle.material.opacity = 1 - progress * 0.6;
        inv.arcMat.opacity = Math.max(0, 0.55 * (1 - progress));
    }

    renderer.render(scene, camera);
}
