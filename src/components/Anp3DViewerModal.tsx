import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Eye,
  EyeOff,
  Loader2,
  Map as MapIcon,
  Mountain,
  RotateCw,
  X,
} from 'lucide-react';
import { BasemapType } from '../config/basemaps';
import { AnpRecord, CATEGORY_META } from '../types/anp';

function formatElevation(value: number): string {
  return new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(Math.round(value));
}
import {
  buildAnpTerrain3DData,
  buildDiscontinuousHypsometricBands,
  buildTerrainTextureCanvas,
  computeWorldY,
  CONTOUR_INTERVAL_OPTIONS,
  ContourIntervalMeters,
  ContourSegmentBuffer,
  ExtractedContours,
  extractElevationContours,
  HypsometricBand,
  lngToMercX,
  latToMercY,
  mercXToLng,
  mercYToLat,
  sampleElevationAtUv,
  Terrain3DData,
  Texture3DMode,
} from '../utils/terrain3dBuilder';

interface Anp3DViewerModalProps {
  anp: AnpRecord;
  initialBasemap: BasemapType;
  onClose: () => void;
  onSwitchTo2D?: () => void;
}

type CameraPreset = 'perspective' | 'top' | 'north' | 'west';

interface HoverProbe {
  lat: number;
  lng: number;
  elevationMeters: number;
}

const TEXTURE_MODES: Array<{ id: Texture3DMode; label: string }> = [
  { id: 'satellite', label: 'Satelital' },
  { id: 'hybrid', label: 'Híbrido' },
  { id: 'topo', label: 'Topográfico' },
  { id: 'relief', label: 'Relieve' },
  { id: 'osm', label: 'Convencional' },
  { id: 'hypsometric', label: 'Hipsométrico' },
  { id: 'none', label: 'Blanco' },
];

// Reusable scratch vectors outside animation/event loops to avoid per-frame GC
const _mouseNdc = new THREE.Vector2();
const _targetCamPos = new THREE.Vector3();
const _targetOrbit = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/**
 * Builds a 4-sided geological cutaway skirt around the terrain grid so the 3D relief
 * reads as a solid cartographic block grounded on a plinth.
 */
function buildTerrainSkirtGeometry(
  data: Terrain3DData,
  exaggeration: number,
  baseY: number
): THREE.BufferGeometry {
  const { gridCols, gridRows, elevations, worldWidth, worldDepth } = data;
  const positions: number[] = [];
  const normals: number[] = [];

  const pushQuad = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    nx: number,
    ny: number,
    nz: number
  ) => {
    // Two triangles per vertical wall segment (CCW outward)
    positions.push(
      x0, y0, z0,
      x0, baseY, z0,
      x1, baseY, z1,
      x0, y0, z0,
      x1, baseY, z1,
      x1, y1, z1
    );
    for (let k = 0; k < 6; k++) {
      normals.push(nx, ny, nz);
    }
  };

  const colX = (c: number) => (c / (gridCols - 1) - 0.5) * worldWidth;
  const rowZ = (r: number) => (r / (gridRows - 1) - 0.5) * worldDepth;
  const elevY = (r: number, c: number) =>
    computeWorldY(elevations[r * gridCols + c], data, exaggeration);

  // South edge (row = gridRows - 1, facing +Z)
  for (let c = 0; c < gridCols - 1; c++) {
    const r = gridRows - 1;
    pushQuad(colX(c), elevY(r, c), rowZ(r), colX(c + 1), elevY(r, c + 1), rowZ(r), 0, 0, 1);
  }
  // North edge (row = 0, facing -Z)
  for (let c = gridCols - 1; c > 0; c--) {
    const r = 0;
    pushQuad(colX(c), elevY(r, c), rowZ(r), colX(c - 1), elevY(r, c - 1), rowZ(r), 0, 0, -1);
  }
  // East edge (col = gridCols - 1, facing +X)
  for (let r = gridRows - 1; r > 0; r--) {
    const c = gridCols - 1;
    pushQuad(colX(c), elevY(r, c), rowZ(r), colX(c), elevY(r - 1, c), rowZ(r - 1), 1, 0, 0);
  }
  // West edge (col = 0, facing -X)
  for (let r = 0; r < gridRows - 1; r++) {
    const c = 0;
    pushQuad(colX(c), elevY(r, c), rowZ(r), colX(c), elevY(r + 1, c), rowZ(r + 1), -1, 0, 0);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geom;
}

/**
 * Builds draped 3D boundary line segments (outer boundaries + interior exclusion holes)
 * lifted subtly above the terrain surface so the official CONABIO/CONANP perimeter
 * hugs peaks, slopes, and valleys in true 3D.
 */
function buildDrapedBoundaryLines(
  data: Terrain3DData,
  exaggeration: number,
  strokeHex: string
): THREE.Group {
  const group = new THREE.Group();
  const spanX = data.bounds.mercMaxX - data.bounds.mercMinX;
  const spanY = data.bounds.mercMaxY - data.bounds.mercMinY;

  const outerPositions: number[] = [];
  const holePositions: number[] = [];

  const toWorldPoint = (lng: number, lat: number): [number, number, number] => {
    const u = (lngToMercX(lng) - data.bounds.mercMinX) / spanX;
    const v = (latToMercY(lat) - data.bounds.mercMinY) / spanY;
    const x = (u - 0.5) * data.worldWidth;
    const z = (v - 0.5) * data.worldDepth;
    const elev = sampleElevationAtUv(data, u, v);
    const y = computeWorldY(elev, data, exaggeration) + 0.045;
    return [x, y, z];
  };

  // Subdivide long geographic segments so boundary lines hug mountainous terrain smoothly
  const appendRingSegments = (ring: number[][], targetArr: number[]) => {
    if (ring.length < 2) return;
    const maxStepU = 1 / 48;
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      const du = Math.abs(lngToMercX(b[0]) - lngToMercX(a[0])) / spanX;
      const dv = Math.abs(latToMercY(b[1]) - latToMercY(a[1])) / spanY;
      const steps = Math.max(1, Math.min(12, Math.ceil(Math.max(du, dv) / maxStepU)));
      let prev = toWorldPoint(a[0], a[1]);
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const lng = a[0] + (b[0] - a[0]) * t;
        const lat = a[1] + (b[1] - a[1]) * t;
        const curr = toWorldPoint(lng, lat);
        targetArr.push(prev[0], prev[1], prev[2], curr[0], curr[1], curr[2]);
        prev = curr;
      }
    }
  };

  for (const poly of data.anpPolygons) {
    if (!poly.length) continue;
    appendRingSegments(poly[0], outerPositions);
    for (let h = 1; h < poly.length; h++) {
      appendRingSegments(poly[h], holePositions);
    }
  }

  if (outerPositions.length > 0) {
    const outerGeom = new THREE.BufferGeometry();
    outerGeom.setAttribute('position', new THREE.Float32BufferAttribute(outerPositions, 3));
    const outerMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(strokeHex),
      transparent: true,
      opacity: 0.95,
    });
    const outerLines = new THREE.LineSegments(outerGeom, outerMat);
    outerLines.renderOrder = 4;
    group.add(outerLines);
  }

  if (holePositions.length > 0) {
    const holeGeom = new THREE.BufferGeometry();
    holeGeom.setAttribute('position', new THREE.Float32BufferAttribute(holePositions, 3));
    const holeMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#f8fafc'),
      transparent: true,
      opacity: 0.85,
    });
    const holeLines = new THREE.LineSegments(holeGeom, holeMat);
    holeLines.renderOrder = 5;
    group.add(holeLines);
  }

  return group;
}

/**
 * Creates a crisp, compact cartographic elevation label CanvasTexture for a 3D contour sprite.
 */
function createContourLabelTexture(
  elevMeters: number,
  isDarkImagery: boolean,
  isBathymetry: boolean
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const label = `${formatElevation(elevMeters)} m`;
    ctx.clearRect(0, 0, c.width, c.height);

    // Compact rectangular cartographic callout box
    const padX = 14;
    const padY = 10;
    const boxW = c.width - padX * 2;
    const boxH = c.height - padY * 2;

    if (isBathymetry) {
      ctx.fillStyle = 'rgba(12, 74, 110, 0.84)';
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.78)';
    } else if (isDarkImagery) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
      ctx.strokeStyle = 'rgba(253, 230, 138, 0.72)';
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.strokeStyle = 'rgba(120, 53, 15, 0.52)';
    }

    ctx.lineWidth = 2.5;
    ctx.fillRect(padX, padY, boxW, boxH);
    ctx.strokeRect(padX, padY, boxW, boxH);

    ctx.font = '700 25px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isBathymetry
      ? '#e0f2fe'
      : isDarkImagery
        ? '#fef3c7'
        : '#451a03';
    ctx.fillText(label, c.width / 2, c.height / 2 + 1);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds crisp 3D elevation contour lines (curvas de nivel) draped immediately above the
 * terrain surface with distinct index (maestras), ordinary (secundarias), bathymetric styling,
 * and decluttered altitude labels.
 */
function buildContourLinesGroup(
  contours: ExtractedContours,
  data: Terrain3DData,
  exaggeration: number,
  textureMode: Texture3DMode
): THREE.Group {
  const group = new THREE.Group();
  const isDarkImagery = textureMode === 'satellite' || textureMode === 'hybrid';

  const makeSegments = (
    buf: ContourSegmentBuffer,
    yLift: number,
    colorHex: string,
    opacity: number,
    renderOrder: number
  ) => {
    const segCount = buf.elev.length;
    if (segCount === 0) return;

    const positions = new Float32Array(segCount * 6);
    for (let i = 0; i < segCount; i++) {
      const y = computeWorldY(buf.elev[i], data, exaggeration) + yLift;
      const src = i * 4;
      const dst = i * 6;
      positions[dst] = buf.xz[src];
      positions[dst + 1] = y;
      positions[dst + 2] = buf.xz[src + 1];
      positions[dst + 3] = buf.xz[src + 2];
      positions[dst + 4] = y;
      positions[dst + 5] = buf.xz[src + 3];
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(colorHex),
      transparent: true,
      opacity,
    });
    const lines = new THREE.LineSegments(geom, mat);
    lines.renderOrder = renderOrder;
    group.add(lines);
  };

  // Ordinary terrestrial contours (curvas secundarias)
  makeSegments(
    contours.minor,
    0.022,
    isDarkImagery ? '#f8fafc' : '#78350f',
    isDarkImagery ? 0.44 : 0.42,
    3
  );

  // Index terrestrial contours (curvas maestras)
  makeSegments(
    contours.major,
    0.028,
    isDarkImagery ? '#fde68a' : '#451a03',
    isDarkImagery ? 0.88 : 0.84,
    3
  );

  // Bathymetric contours (isóbatas < 0 m) for marine & coastal ANPs
  makeSegments(contours.bathymetry, 0.022, '#7dd3fc', 0.52, 3);

  // Decluttered 3D altitude labels on well-spaced index contours (depth-tested so far slopes occlude naturally)
  for (const lbl of contours.labels) {
    const tex = createContourLabelTexture(lbl.elev, isDarkImagery, lbl.isBathymetry);
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: true,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    const y = computeWorldY(lbl.elev, data, exaggeration) + 0.24;
    sprite.position.set(lbl.x, y, lbl.z);
    sprite.scale.set(1.32, 0.44, 1);
    sprite.renderOrder = 6;
    group.add(sprite);
  }

  return group;
}

/**
 * Builds a composite 4-part procedural 3D North Compass monument grounded beside the terrain block.
 */
function buildNorthCompassMonument(x: number, y: number, z: number): THREE.Group {
  const group = new THREE.Group();
  group.position.set(x, y, z);

  // 1. Dark slate base pedestal
  const baseGeom = new THREE.CylinderGeometry(0.62, 0.72, 0.14, 32);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.65,
    metalness: 0.25,
  });
  const baseMesh = new THREE.Mesh(baseGeom, baseMat);
  baseMesh.position.y = 0.07;
  group.add(baseMesh);

  // 2. Brushed brass bezel ring
  const ringGeom = new THREE.TorusGeometry(0.54, 0.045, 12, 36);
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0xd4af37,
    roughness: 0.28,
    metalness: 0.82,
  });
  const ringMesh = new THREE.Mesh(ringGeom, ringMat);
  ringMesh.rotation.x = Math.PI / 2;
  ringMesh.position.y = 0.16;
  group.add(ringMesh);

  // 3. Crimson North pointer cone (points toward -Z = Geographic North)
  const northGeom = new THREE.ConeGeometry(0.16, 0.56, 4);
  const northMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    roughness: 0.35,
    metalness: 0.2,
  });
  const northMesh = new THREE.Mesh(northGeom, northMat);
  northMesh.rotation.x = -Math.PI / 2;
  northMesh.position.set(0, 0.2, -0.24);
  group.add(northMesh);

  // 4. Brushed steel South counterweight cone (+Z)
  const southGeom = new THREE.ConeGeometry(0.14, 0.42, 4);
  const southMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.32,
    metalness: 0.75,
  });
  const southMesh = new THREE.Mesh(southGeom, southMat);
  southMesh.rotation.x = Math.PI / 2;
  southMesh.position.set(0, 0.2, 0.19);
  group.add(southMesh);

  return group;
}

/**
 * Generates a soft radial studio contact shadow texture on a 2D canvas.
 */
function buildContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 124);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.48)');
    grad.addColorStop(0.65, 'rgba(15, 23, 42, 0.18)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) std.map.dispose();
        m.dispose();
      }
    }
  });
}

export const Anp3DViewerModal: React.FC<Anp3DViewerModalProps> = ({
  anp,
  initialBasemap,
  onClose,
  onSwitchTo2D,
}) => {
  const cat = CATEGORY_META[anp.catManejo] ?? CATEGORY_META.RB;
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [textureMode, setTextureMode] = useState<Texture3DMode>(() =>
    initialBasemap === 'none' ? 'hypsometric' : 'satellite'
  );
  const [exaggeration, setExaggeration] = useState<number>(1.5);
  const [contourInterval, setContourInterval] = useState<ContourIntervalMeters>(100);
  const [showOverlay, setShowOverlay] = useState<boolean>(true);
  const [autoRotate, setAutoRotate] = useState<boolean>(false);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [legendCollapsed, setLegendCollapsed] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(true);
  const [loadingStage, setLoadingStage] = useState<string>('Inicializando visor 3D...');
  const [loadingPercent, setLoadingPercent] = useState<number>(5);
  const [updatingTexture, setUpdatingTexture] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [terrainData, setTerrainData] = useState<Terrain3DData | null>(null);
  const [attribution, setAttribution] = useState<string>('');
  const [hoverProbe, setHoverProbe] = useState<HoverProbe | null>(null);
  const [activePreset, setActivePreset] = useState<CameraPreset>('perspective');

  // Mutable Three.js handles kept in refs so React UI updates never recreate WebGL context
  const sceneCtxRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    isSoftwareGl: boolean;
    terrainGroup: THREE.Group;
    terrainMesh: THREE.Mesh | null;
    skirtMesh: THREE.Mesh | null;
    boundaryGroup: THREE.Group | null;
    waterMesh: THREE.Mesh | null;
    terrainTexture: THREE.CanvasTexture | null;
    requestRender: () => void;
    flyToPreset: (preset: CameraPreset) => void;
    capturePng: () => void;
    setAutoRotateEnabled: (enabled: boolean) => void;
  } | null>(null);

  const terrainDataRef = useRef<Terrain3DData | null>(null);
  const exaggerationRef = useRef<number>(exaggeration);
  exaggerationRef.current = exaggeration;

  // Memoize 2D Marching Squares contour extraction so dragging exaggeration stays instant
  const extractedContours = useMemo<ExtractedContours | null>(
    () => (terrainData ? extractElevationContours(terrainData, contourInterval) : null),
    [terrainData, contourInterval]
  );

  // Only tie texture rebuilds to contourInterval when Hypsometric texture is active
  const hypsometricBandStep: ContourIntervalMeters =
    textureMode === 'hypsometric' ? contourInterval : 0;

  const hypsometricBands = useMemo<HypsometricBand[]>(() => {
    if (!terrainData || hypsometricBandStep === 0) return [];
    return buildDiscontinuousHypsometricBands(
      terrainData.stats.minMeters,
      terrainData.stats.maxMeters,
      hypsometricBandStep
    );
  }, [terrainData, hypsometricBandStep]);

  // Lock background body scroll and handle Escape / H shortcuts
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key.toLowerCase() === 'h' && !(e.target instanceof HTMLInputElement)) {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // 1. Initialize WebGLRenderer, Scene, RoomEnvironment, Lighting & OrbitControls ONCE
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const width = Math.max(mount.clientWidth, 320);
    const height = Math.max(mount.clientHeight, 240);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const bgHex = 0xe8eef5;
    scene.background = new THREE.Color(bgHex);
    scene.fog = new THREE.FogExp2(bgHex, 0.014);

    // Mandatory procedural studio environment map via RoomEnvironment
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envRT = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmremGenerator.dispose();

    // Balanced warm/cool 3-point outdoor studio lighting rig
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x7c6f64, 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, 1.75);
    keyLight.position.set(14, 22, 12);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.width = 1024;
      keyLight.shadow.mapSize.height = 1024;
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 65;
      keyLight.shadow.camera.left = -16;
      keyLight.shadow.camera.right = 16;
      keyLight.shadow.camera.top = 16;
      keyLight.shadow.camera.bottom = -16;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xbae6fd, 0.55);
    rimLight.position.set(-16, 10, -14);
    scene.add(rimLight);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 180);
    camera.position.set(0, 14, 18.5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.065;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minPolarAngle = 0.06;
    controls.minDistance = 4.5;
    controls.maxDistance = 48;
    controls.screenSpacePanning = false;
    controls.autoRotate = false;
    controls.autoRotateSpeed = 0.9;
    controls.target.set(0, 0.6, 0);

    const terrainGroup = new THREE.Group();
    scene.add(terrainGroup);

    // Soft studio contact shadow plane directly beneath the geological block plinth
    const shadowTex = buildContactShadowTexture();
    const shadowPlaneGeom = new THREE.PlaneGeometry(25, 25);
    const shadowPlaneMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });
    const shadowPlane = new THREE.Mesh(shadowPlaneGeom, shadowPlaneMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = -0.88;
    scene.add(shadowPlane);

    // Subtle ground studio grid ring
    const compass = buildNorthCompassMonument(10.6, -0.86, -8.2);
    scene.add(compass);

    // On-demand render scheduler with software-WebGL fence pacing & smooth damped presets
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let presetActive = false;
    let autoRotateFlag = false;
    let lastTime = performance.now();

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = window.requestAnimationFrame((now) => {
        if (disposed) return;
        const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        renderDirty = false;

        if (presetActive) {
          camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetCamPos.x, 7.5, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetCamPos.y, 7.5, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetCamPos.z, 7.5, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetOrbit.x, 7.5, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetOrbit.y, 7.5, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetOrbit.z, 7.5, dt);
          if (
            camera.position.distanceToSquared(_targetCamPos) < 0.002 &&
            controls.target.distanceToSquared(_targetOrbit) < 0.002
          ) {
            camera.position.copy(_targetCamPos);
            controls.target.copy(_targetOrbit);
            presetActive = false;
          } else {
            renderDirty = true;
          }
        }

        const didUpdate = controls.update();
        if ((didUpdate && controls.enableDamping) || (autoRotateFlag && !isSoftwareGl)) {
          renderDirty = true;
        }

        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty && !disposed) {
            requestRender();
          }
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    // Cancel any scripted camera transition immediately when the user grabs the scene
    const onControlStart = () => {
      presetActive = false;
    };
    const onControlChange = () => {
      requestRender();
    };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);

    const flyToPreset = (preset: CameraPreset) => {
      const td = terrainDataRef.current;
      const maxDim = td ? Math.max(td.worldWidth, td.worldDepth) : 18;
      const midY = td
        ? computeWorldY(td.stats.meanMeters, td, exaggerationRef.current) * 0.55
        : 0.6;
      _targetOrbit.set(0, midY, 0);

      switch (preset) {
        case 'top':
          _targetCamPos.set(0, maxDim * 1.45, 0.35);
          break;
        case 'north':
          _targetCamPos.set(0, maxDim * 0.62, -maxDim * 1.15);
          break;
        case 'west':
          _targetCamPos.set(-maxDim * 1.15, maxDim * 0.62, 0);
          break;
        case 'perspective':
        default:
          _targetCamPos.set(maxDim * 0.42, maxDim * 0.78, maxDim * 1.02);
          break;
      }

      if (isSoftwareGl) {
        camera.position.copy(_targetCamPos);
        controls.target.copy(_targetOrbit);
        presetActive = false;
      } else {
        presetActive = true;
      }
      requestRender();
    };

    const setAutoRotateEnabled = (enabled: boolean) => {
      autoRotateFlag = enabled && !isSoftwareGl;
      controls.autoRotate = autoRotateFlag;
      if (autoRotateFlag) {
        presetActive = false;
        requestRender();
      }
    };

    const capturePng = () => {
      renderer.render(scene, camera);
      renderer.domElement.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const safeName = anp.nombre
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .slice(0, 42);
        a.href = url;
        a.download = `${anp.idAnp}_${safeName}_Vista3D.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, 'image/png');
    };

    // Throttled pointermove raycasting onto terrain mesh for live coordinate & elevation readout
    const raycaster = new THREE.Raycaster();
    let lastRaycastMs = 0;

    const onPointerMove = (ev: PointerEvent) => {
      const now = performance.now();
      if (now - lastRaycastMs < 55) return;
      lastRaycastMs = now;

      const ctxObj = sceneCtxRef.current;
      const td = terrainDataRef.current;
      if (!ctxObj?.terrainMesh || !td) return;

      const rect = renderer.domElement.getBoundingClientRect();
      _mouseNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      _mouseNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(_mouseNdc, camera);
      const hits = raycaster.intersectObject(ctxObj.terrainMesh, false);
      if (hits.length > 0) {
        const p = hits[0].point;
        const u = THREE.MathUtils.clamp(p.x / td.worldWidth + 0.5, 0, 1);
        const v = THREE.MathUtils.clamp(p.z / td.worldDepth + 0.5, 0, 1);
        const mercX = td.bounds.mercMinX + u * (td.bounds.mercMaxX - td.bounds.mercMinX);
        const mercY = td.bounds.mercMinY + v * (td.bounds.mercMaxY - td.bounds.mercMinY);
        const elev = sampleElevationAtUv(td, u, v);
        setHoverProbe({
          lat: mercYToLat(mercY),
          lng: mercXToLng(mercX),
          elevationMeters: Math.round(elev),
        });
      } else {
        setHoverProbe(null);
      }
    };

    const onPointerLeave = () => setHoverProbe(null);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);

    // ResizeObserver for crisp responsive viewport updates
    const ro = new ResizeObserver(() => {
      if (disposed || !mount) return;
      const w = Math.max(mount.clientWidth, 320);
      const h = Math.max(mount.clientHeight, 240);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    ro.observe(mount);

    sceneCtxRef.current = {
      renderer,
      scene,
      camera,
      controls,
      isSoftwareGl,
      terrainGroup,
      terrainMesh: null,
      skirtMesh: null,
      boundaryGroup: null,
      waterMesh: null,
      terrainTexture: null,
      requestRender,
      flyToPreset,
      capturePng,
      setAutoRotateEnabled,
    };

    requestRender();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      ro.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);

      disposeObject3D(terrainGroup);
      disposeObject3D(compass);
      shadowPlaneGeom.dispose();
      shadowPlaneMat.dispose();
      shadowTex.dispose();
      envRT.dispose();
      renderer.dispose();

      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
      sceneCtxRef.current = null;
    };
  }, [anp.idAnp, anp.nombre]);

  // 2. Load real DEM & official ANP GeoJSON when modal opens
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    setLoadingStage('Cargando geometría oficial y elevación 3D...');
    setLoadingPercent(8);

    const isSw = sceneCtxRef.current?.isSoftwareGl ?? false;
    void buildAnpTerrain3DData(anp, {
      gridResolution: isSw ? 176 : 320,
      signal: controller.signal,
      onProgress: (stage, pct) => {
        if (!controller.signal.aborted) {
          setLoadingStage(stage);
          setLoadingPercent(pct);
        }
      },
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        terrainDataRef.current = data;
        setTerrainData(data);
        setLoading(false);
        setLoadingPercent(100);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'No fue posible construir el modelo 3D de elevación.'
        );
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [anp]);

  // 3. Build / update 3D terrain mesh, geological cutaway skirt, sea level & draped ANP boundary
  useEffect(() => {
    const ctxObj = sceneCtxRef.current;
    if (!ctxObj || !terrainData) return;

    const { terrainGroup, isSoftwareGl } = ctxObj;
    const prevTexture = ctxObj.terrainTexture;

    // Clear previous terrain geometry & label textures (keep terrain basemap texture intact across updates)
    while (terrainGroup.children.length > 0) {
      const child = terrainGroup.children[0];
      terrainGroup.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            const withMap = m as THREE.SpriteMaterial | THREE.MeshStandardMaterial;
            if (withMap.map && withMap.map !== prevTexture) {
              withMap.map.dispose();
            }
            m.dispose();
          }
        }
      });
    }

    const { gridCols, gridRows, elevations, worldWidth, worldDepth } = terrainData;
    const baseY = -0.82;

    // 3a. Top terrain surface mesh
    const planeGeom = new THREE.PlaneGeometry(
      worldWidth,
      worldDepth,
      gridCols - 1,
      gridRows - 1
    );
    planeGeom.rotateX(-Math.PI / 2);

    const posAttr = planeGeom.attributes.position as THREE.BufferAttribute;
    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < gridCols; c++) {
        const idx = r * gridCols + c;
        const elev = elevations[idx];
        posAttr.setY(idx, computeWorldY(elev, terrainData, exaggeration));
      }
    }
    posAttr.needsUpdate = true;
    planeGeom.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      color: prevTexture ? 0xffffff : 0xcbd5e1,
      map: prevTexture ?? null,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.28,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const terrainMesh = new THREE.Mesh(planeGeom, terrainMat);
    if (!isSoftwareGl) {
      terrainMesh.castShadow = true;
      terrainMesh.receiveShadow = true;
    }
    terrainGroup.add(terrainMesh);
    ctxObj.terrainMesh = terrainMesh;

    // 3b. Solid 4-sided geological cutaway skirt down to plinth
    const skirtGeom = buildTerrainSkirtGeometry(terrainData, exaggeration, baseY);
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.9,
      metalness: 0.08,
    });
    const skirtMesh = new THREE.Mesh(skirtGeom, skirtMat);
    terrainGroup.add(skirtMesh);
    ctxObj.skirtMesh = skirtMesh;

    // Bottom plinth cap
    const capGeom = new THREE.PlaneGeometry(worldWidth, worldDepth);
    capGeom.rotateX(Math.PI / 2);
    const capMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.95 });
    const capMesh = new THREE.Mesh(capGeom, capMat);
    capMesh.position.y = baseY;
    terrainGroup.add(capMesh);

    // 3c. Translucent sea-level reference plane (0 m s.n.m.) for marine & coastal ANPs
    if (terrainData.stats.hasMarineDepth) {
      const seaY = computeWorldY(0, terrainData, exaggeration);
      const waterGeom = new THREE.PlaneGeometry(worldWidth - 0.04, worldDepth - 0.04);
      waterGeom.rotateX(-Math.PI / 2);
      const waterMat = new THREE.MeshStandardMaterial({
        color: 0x0284c7,
        transparent: true,
        opacity: 0.34,
        roughness: 0.18,
        metalness: 0.12,
        depthWrite: false,
      });
      const waterMesh = new THREE.Mesh(waterGeom, waterMat);
      waterMesh.position.y = seaY;
      waterMesh.renderOrder = 2;
      terrainGroup.add(waterMesh);
      ctxObj.waterMesh = waterMesh;
    } else {
      ctxObj.waterMesh = null;
    }

    // 3d. Draped 3D elevation isolines (curvas de nivel)
    if (extractedContours) {
      const contourGroup = buildContourLinesGroup(
        extractedContours,
        terrainData,
        exaggeration,
        textureMode
      );
      terrainGroup.add(contourGroup);
    }

    // 3e. Draped 3D official ANP boundary lines (outer + interior exclusion holes)
    if (showOverlay) {
      const strokeHex =
        textureMode === 'satellite' || textureMode === 'hybrid' ? '#fef08a' : cat.stroke;
      const boundaryGroup = buildDrapedBoundaryLines(terrainData, exaggeration, strokeHex);
      terrainGroup.add(boundaryGroup);
      ctxObj.boundaryGroup = boundaryGroup;
    } else {
      ctxObj.boundaryGroup = null;
    }

    ctxObj.requestRender();
  }, [terrainData, exaggeration, extractedContours, showOverlay, textureMode, cat.stroke]);

  // 4. Fly camera to initial perspective once terrain loads
  useEffect(() => {
    if (!terrainData || !sceneCtxRef.current) return;
    sceneCtxRef.current.flyToPreset('perspective');
  }, [terrainData]);

  // 5. Build & apply high-resolution basemap / hypsometric + ANP draped CanvasTexture
  useEffect(() => {
    const ctxObj = sceneCtxRef.current;
    if (!ctxObj || !terrainData) return;

    const controller = new AbortController();
    setUpdatingTexture(true);

    const gpuMaxTex = ctxObj.renderer.capabilities.maxTextureSize || 2048;
    const targetTexSize = ctxObj.isSoftwareGl
      ? Math.min(1536, gpuMaxTex)
      : Math.min(2560, gpuMaxTex);

    void buildTerrainTextureCanvas(
      anp,
      terrainData,
      textureMode,
      showOverlay,
      0.22,
      controller.signal,
      targetTexSize,
      hypsometricBandStep
    )
      .then(({ canvas, attribution: attr }) => {
        if (controller.signal.aborted || !sceneCtxRef.current) {
          canvas.width = 0;
          canvas.height = 0;
          return;
        }
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = sceneCtxRef.current.renderer.capabilities.getMaxAnisotropy();
        tex.needsUpdate = true;

        const oldTex = sceneCtxRef.current.terrainTexture;
        sceneCtxRef.current.terrainTexture = tex;

        if (sceneCtxRef.current.terrainMesh) {
          const mat = sceneCtxRef.current.terrainMesh.material as THREE.MeshStandardMaterial;
          mat.color.setHex(0xffffff);
          mat.map = tex;
          mat.needsUpdate = true;
        }
        if (oldTex) oldTex.dispose();

        setAttribution(attr);
        setUpdatingTexture(false);
        sceneCtxRef.current.requestRender();
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUpdatingTexture(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [anp, terrainData, textureMode, showOverlay, hypsometricBandStep]);

  // Sync auto-rotate toggle
  useEffect(() => {
    sceneCtxRef.current?.setAutoRotateEnabled(autoRotate);
  }, [autoRotate]);

  const handlePreset = useCallback((preset: CameraPreset) => {
    setActivePreset(preset);
    setAutoRotate(false);
    sceneCtxRef.current?.flyToPreset(preset);
  }, []);

  const handleCapturePng = useCallback(() => {
    sceneCtxRef.current?.capturePng();
  }, []);

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Visor 3D de ${anp.nombre}`}
      className="fixed inset-0 z-[1100] flex flex-col bg-[#e8eef5] text-slate-900 select-none"
    >
      {/* Dedicated Isolated WebGL Canvas Mount */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing" />

      {/* Minimal Top-Left Specification & Elevation Telemetry Badge (no backdrop-filter over WebGL) */}
      <div className="pointer-events-none absolute top-3.5 left-3.5 z-10 max-w-[min(430px,calc(100vw-11rem))]">
        <div className="pointer-events-auto border border-slate-300 bg-white/95 px-3.5 py-2.5 shadow-md">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0"
              style={{ backgroundColor: cat.color, border: `1px solid ${cat.stroke}` }}
            />
            <span className="truncate" style={{ color: cat.stroke }}>
              Visor 3D · {cat.label}
            </span>
            <span className="font-mono text-slate-500">· {anp.idAnp}</span>
          </div>
          <h2 className="mt-0.5 text-sm sm:text-base font-bold leading-tight text-slate-950 truncate">
            {anp.nombre}
          </h2>

          {terrainData && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-slate-200 pt-1.5 text-[11px] text-slate-600">
              <span className="font-mono">
                Mín: <strong className="text-slate-900">{formatElevation(terrainData.stats.minMeters)} m</strong>
              </span>
              <span className="font-mono">
                Máx: <strong className="text-slate-900">{formatElevation(terrainData.stats.maxMeters)} m</strong>
              </span>
              <span className="font-mono">
                Desnivel: <strong className="text-emerald-900">{formatElevation(terrainData.stats.reliefMeters)} m</strong>
              </span>
            </div>
          )}

          {hoverProbe && (
            <div className="mt-1 flex items-center gap-2 bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-800">
              <span>
                {hoverProbe.lat.toFixed(4)}° N, {hoverProbe.lng.toFixed(4)}° O
              </span>
              <span>·</span>
              <strong className="text-emerald-900">
                Alt: {formatElevation(hoverProbe.elevationMeters)} m s.n.m.
              </strong>
            </div>
          )}
        </div>
      </div>

      {/* Top-Right Compact Actions: Capture PNG 3D + Switch to 2D + Close Viewer */}
      <div className="absolute top-3.5 right-3.5 z-10 flex items-center gap-2">
        <button
          type="button"
          onClick={handleCapturePng}
          disabled={loading}
          title="Descargar captura PNG del modelo 3D actual"
          className="flex items-center gap-1.5 border border-slate-300 bg-white/95 px-3 py-2 text-xs font-semibold text-slate-800 shadow-md transition-colors hover:bg-slate-100 disabled:opacity-50"
        >
          <Camera className="h-3.5 w-3.5 text-emerald-900" />
          <span className="hidden sm:inline">Captura PNG</span>
        </button>

        {onSwitchTo2D && (
          <button
            type="button"
            onClick={onSwitchTo2D}
            title="Cambiar al visor 2D independiente para esta ANP"
            className="flex items-center gap-1.5 border border-sky-800 bg-sky-50/95 px-3 py-2 text-xs font-semibold text-sky-950 shadow-md transition-colors hover:bg-sky-100"
          >
            <MapIcon className="h-3.5 w-3.5 text-sky-800" />
            <span className="hidden sm:inline">Ver en 2D</span>
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          title="Cerrar visor 3D y volver al mapa 2D (Esc)"
          className="flex items-center gap-1.5 bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-md transition-colors hover:bg-slate-800"
        >
          <X className="h-3.5 w-3.5" />
          <span>Cerrar 3D</span>
        </button>
      </div>

      {/* Discontinuous Hypsometric Legend (synced 1:1 with active contour interval) */}
      {hypsometricBands.length > 0 && !loading && (
        <div className="absolute top-16 right-3.5 z-10 w-48 border border-slate-300 bg-white/95 shadow-md">
          <button
            type="button"
            onClick={() => setLegendCollapsed((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 border-b border-slate-200 px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
          >
            <span className="truncate">Hipsométrico ({hypsometricBandStep} m)</span>
            {legendCollapsed ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            )}
          </button>
          {!legendCollapsed && (
            <div className="max-h-[42vh] overflow-y-auto px-2.5 py-1.5 space-y-1">
              {hypsometricBands.map((band) => (
                <div
                  key={`${band.minMeters}_${band.maxMeters}`}
                  className="flex items-center gap-2 text-[10px] font-mono text-slate-700"
                >
                  <span
                    className="inline-block h-3 w-4 shrink-0 border border-slate-400/60"
                    style={{ backgroundColor: band.hex }}
                  />
                  <span className="truncate tabular-nums">
                    {formatElevation(band.minMeters)} – {formatElevation(band.maxMeters)} m
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Loading Overlay */}
      {loading && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-slate-900/20">
          <div className="w-[min(360px,90vw)] border border-slate-300 bg-white px-5 py-4 shadow-xl">
            <div className="flex items-center gap-2.5 text-sm font-bold text-slate-900">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-900" />
              <span>Generando relieve 3D...</span>
            </div>
            <p className="mt-1.5 text-xs text-slate-600">{loadingStage}</p>
            <div className="mt-3 h-1.5 w-full overflow-hidden bg-slate-200">
              <div
                className="h-full bg-emerald-800 transition-all duration-200"
                style={{ width: `${loadingPercent}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Error State */}
      {errorMsg && !loading && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-900/25 p-4">
          <div className="max-w-md border border-rose-300 bg-white p-5 shadow-xl">
            <h3 className="text-sm font-bold text-rose-900">Error al cargar el visor 3D</h3>
            <p className="mt-1 text-xs text-slate-700">{errorMsg}</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-4 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Volver al visor 2D
            </button>
          </div>
        </div>
      )}

      {/* Unified Collapsible Bottom Control Dock (Zero Center Occlusion) */}
      <div
        className={`fixed bottom-4 left-1/2 z-10 w-[min(920px,94vw)] -translate-x-1/2 transition-transform duration-200 ${
          dockCollapsed ? 'translate-y-[calc(100%-26px)]' : 'translate-y-0'
        }`}
      >
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setDockCollapsed((prev) => !prev)}
            title="Ocultar o mostrar controles 3D (tecla H)"
            className="flex items-center gap-1 border border-b-0 border-slate-300 bg-white/95 px-3 py-1 text-[11px] font-semibold text-slate-700 shadow-sm hover:bg-slate-100"
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <span>Mostrar controles 3D</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <span>Ocultar controles</span>
              </>
            )}
          </button>
        </div>

        <div className="border border-slate-300 bg-white/95 px-3.5 py-2.5 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
            {/* Vertical Exaggeration Slider */}
            <div className="flex items-center gap-2">
              <Mountain className="h-3.5 w-3.5 shrink-0 text-emerald-900" />
              <label
                htmlFor="anp-3d-exag"
                className="text-[11px] font-semibold text-slate-700 whitespace-nowrap"
              >
                Relieve: <span className="font-mono text-slate-950">{exaggeration.toFixed(1)}×</span>
              </label>
              <input
                id="anp-3d-exag"
                type="range"
                min={0.5}
                max={4.5}
                step={0.1}
                value={exaggeration}
                onChange={(e) => setExaggeration(Number(e.target.value))}
                className="h-1.5 w-24 accent-emerald-800 cursor-pointer"
              />
            </div>

            {/* Draped Basemap / Texture Selector */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-600">Textura:</span>
              <select
                value={textureMode}
                onChange={(e) => setTextureMode(e.target.value as Texture3DMode)}
                aria-label="Seleccionar textura cartográfica 3D"
                className="border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-emerald-800 focus:outline-none"
              >
                {TEXTURE_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              {updatingTexture && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-800" />
              )}
            </div>

            {/* Elevation Contour Lines (Isolíneas) Interval Selector */}
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-600">Isolíneas:</span>
              <select
                value={contourInterval}
                onChange={(e) => setContourInterval(Number(e.target.value) as ContourIntervalMeters)}
                aria-label="Seleccionar intervalo de isolíneas de altitud"
                className="border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-emerald-800 focus:outline-none"
              >
                {CONTOUR_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Official Polygon Toggle */}
            <button
              type="button"
              onClick={() => setShowOverlay((prev) => !prev)}
              className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition-colors ${
                showOverlay
                  ? 'border-emerald-800 bg-emerald-900 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {showOverlay ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              <span>Polígono ANP</span>
            </button>

            {/* Camera View Presets & Orbit */}
            <div className="flex flex-wrap items-center gap-1">
              <Compass className="mr-0.5 h-3.5 w-3.5 text-slate-500" />
              {(
                [
                  { id: 'perspective', label: 'Perspectiva' },
                  { id: 'top', label: 'Cenital' },
                  { id: 'north', label: 'Desde N' },
                  { id: 'west', label: 'Desde O' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handlePreset(p.id)}
                  className={`border px-2 py-1 text-[11px] font-medium transition-colors ${
                    activePreset === p.id && !autoRotate
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setAutoRotate((prev) => !prev)}
                title="Activar o detener órbita automática"
                className={`flex items-center gap-1 border px-2 py-1 text-[11px] font-medium transition-colors ${
                  autoRotate
                    ? 'border-emerald-800 bg-emerald-900 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <RotateCw className="h-3 w-3" />
                <span>Órbita</span>
              </button>
            </div>
          </div>

          {/* Attribution & Controls Hint Footer */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-1.5 text-[10px] text-slate-500">
            <span className="truncate">
              Arrastrar: rotar · Rueda: zoom · Clic derecho: desplazar · {attribution || 'Relieve SRTM / AWS Terrarium'}
            </span>
            <span className="shrink-0 font-medium text-slate-600">
              R. Gámez-Pastrana · UNIVERSIDAD VERACRUZANA
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
