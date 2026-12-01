import * as THREE from 'three';
import type { Direction } from '../core/geometry';
import type { LookDefinition, LookItemSlot, QuatBody, QuatLook, QuatRecolor } from '../data/story/looks';
import { GESTURES } from '../data/story/stageDefs';
import { buildModel } from './props';
import { YAW_OF, type Puppet, type PuppetPose } from './puppet';

/**
 * 細身の人形（人形の工房 その4）: 無料の3D素材 Quaternius「Universal Base Characters」「Modular Character Outfits - Fantasy」
 * 「Universal Animation Library」（CC0。docs/CREDITS.md）の頭・衣装・動きを土台にし、骨の長さと大きさを人物ごとに変えて、
 * 頭身を下げる（docs/QUATERNIUS.md）。
 *
 * - 骨: 3つの素材で共通の 65 本。衣装は「標準の体」、頭は「Superhero の体」の骨の位置で作られているので、
 *   頭は読み込んだ後に標準の体の骨の位置へ移す（rebase）
 * - 体つき: 骨ごとに「長さ」と「太さ」の倍率を決め、骨を付けた時の姿勢で、形の点を骨ごとに動かしてから付け直す（reshape）。
 *   頭は首の付け根から大きくする。動きは骨の回転だけを使うので、骨の長さを変えても崩れない（腰の位置の動きは脚の長さに合わせる）
 * - 色: 素材の色の画像を小さくした物を使い、色の範囲ごとに人物の色へ塗り替える（明るさの濃淡は残す）
 * - 描き方: KayKit の人形と同じ3段の陰と細い輪郭線
 */

/** マスの上の人形の高さ（KayKit の人形・今の人形と同じ約 0.9） */
const WORLD_HEIGHT = 0.9;

export type QuatShading = 'plain' | 'toon';
const shading: { value: QuatShading } = { value: 'toon' };
export function setQuatShading(value: QuatShading): void {
  shading.value = value;
}

type Clip = 'Idle_Loop' | 'Idle_Talking_Loop' | 'Walk_Loop' | 'Walk_Formal_Loop' | 'Sitting_Enter' | 'Sitting_Idle_Loop' | 'Sitting_Exit' | 'PickUp_Table' | 'Interact' | 'Crouch_Idle_Loop' | 'Fixing_Kneeling';

const GESTURE_CLIPS: Readonly<Record<string, Clip>> = {
  拾う: 'PickUp_Table',
  物を置く: 'Interact',
  手渡す: 'Interact',
  戸を開ける: 'Interact',
};

const GESTURE_NAME = new Map<object, string>(Object.entries(GESTURES).map(([name, g]) => [g, name]));

interface Assets {
  /** 部品の名前 → 形（骨は標準の体の順にそろえ、骨を付けた時の位置も標準の体にそろえた物） */
  readonly parts: ReadonlyMap<string, { geometry: THREE.BufferGeometry; texture: string }>;
  readonly textures: ReadonlyMap<string, HTMLImageElement>;
  readonly clips: ReadonlyMap<string, THREE.AnimationClip>;
  /** 骨の名前・親（番号）・骨を付けた時の姿勢（形の座標で） */
  readonly boneNames: readonly string[];
  readonly parents: readonly number[];
  readonly bind: readonly THREE.Matrix4[];
  /** 骨の木の外側（Armature）の姿勢 */
  readonly armature: THREE.Matrix4;
}

let loading: Promise<boolean> | undefined;
let assets: Assets | undefined;

export function quatReady(): boolean {
  return assets !== undefined;
}

/** 部品の形の色の画像（public/models/quaternius/<名前>.webp） */
const TEXTURE_OF: readonly [RegExp, string][] = [
  [/^Male_Ranger|^Female_Ranger/, 'ranger'],
  [/^Male_Peasant|^Female_Peasant/, 'peasant'],
  [/^Head_M|^Brows_M/, 'head-m'],
  [/^Head_F|^Brows_F/, 'head-f'],
  [/^Eyes_/, 'eye'],
  [/^Hair_|^Eyebrows_/, 'hair-1'],
];

export function loadQuaternius(): Promise<boolean> {
  loading ??= (async () => {
    try {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const base = `${import.meta.env.BASE_URL}models/quaternius/`;
      const [outfits, heads, hair, motions] = await Promise.all(['outfits', 'heads', 'hair', 'motions'].map((n) => loader.loadAsync(`${base}${n}.glb`)));
      const texNames = ['ranger', 'peasant', 'head-m', 'head-f', 'eye', 'hair-1', 'hair-2', 'skin-m', 'skin-f'];
      const images = await Promise.all(
        texNames.map(async (n) => {
          const img = new Image();
          img.src = `${base}${n}.webp`;
          await img.decode();
          return [n, img] as const;
        }),
      );
      // 骨の木（動きの素材の骨）。骨を付けた時の姿勢は、衣装（標準の体）の物を使う
      let ref: THREE.SkinnedMesh | undefined;
      outfits!.scene.traverse((o) => {
        if (!ref && (o as THREE.SkinnedMesh).isSkinnedMesh) ref = o as THREE.SkinnedMesh;
      });
      if (!ref) throw new Error('衣装の形が見つかりません');
      const boneNames = ref.skeleton.bones.map((b) => b.name);
      const bind = ref.skeleton.boneInverses.map((m) => m.clone().invert());
      const parents = ref.skeleton.bones.map((b) => boneNames.indexOf(b.parent?.name ?? ''));
      const rootBone = motions!.scene.getObjectByName('root')!;
      motions!.scene.updateMatrixWorld(true);
      const armature = rootBone.parent!.matrixWorld.clone();
      const parts = new Map<string, { geometry: THREE.BufferGeometry; texture: string }>();
      const add = (scene: THREE.Object3D) =>
        scene.traverse((o) => {
          const m = o as THREE.SkinnedMesh;
          if (!m.isSkinnedMesh) return;
          const tex = TEXTURE_OF.find(([re]) => re.test(m.name))?.[1] ?? 'ranger';
          // 1つの部品に色の画像が2つある時（衣装の腕の手の肌）は、three.js が _1, _2 に分ける。肌の方は skin
          const mat = (m.material as THREE.Material).name;
          const texture = /Regular_Male/.test(mat) ? 'skin-m' : /Regular_Female/.test(mat) ? 'skin-f' : /Hair_2/.test(mat) ? 'hair-2' : tex;
          const geometry = rebased(m, boneNames, bind);
          // 頭は、顔をならした後の陰の向きを計り直す（同じ位置の点は向きをそろえ、輪郭線にすき間を作らない）
          if (/^Head_/.test(m.name)) smoothNormals(geometry);
          const outline = new Float32Array(geometry.attributes.position!.count).fill(1);
          geometry.setAttribute('outline', new THREE.BufferAttribute(outline, 1));
          parts.set(m.name, { geometry, texture });
        });
      add(outfits!.scene);
      add(heads!.scene);
      add(hair!.scene);
      for (const tag of ['M', 'F']) maskFace(parts.get(`Head_${tag}`)!.geometry, parts.get(`Eyes_${tag}`)!.geometry);
      assets = {
        parts,
        textures: new Map(images),
        clips: new Map(motions!.animations.map((a) => [a.name, a])),
        boneNames,
        parents,
        bind,
        armature,
      };
      return true;
    } catch (e) {
      console.warn('Quaternius の素材を読み込めませんでした', e);
      loading = undefined;
      return false;
    }
  })();
  return loading;
}

/**
 * 形を、骨の順番を標準の体にそろえ、骨を付けた時の位置を標準の体の物へ移した写しにする（頭は Superhero の体で作られているため）。
 * 点ごとに「元の骨を付けた時の姿勢 → 標準の体の姿勢」へ骨ごとの重さで動かす（骨で形を動かすのと同じ計算）
 */
function rebased(mesh: THREE.SkinnedMesh, names: readonly string[], bind: readonly THREE.Matrix4[]): THREE.BufferGeometry {
  const g = mesh.geometry.clone();
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'skinIndex', 'skinWeight', 'outline'].includes(k)) g.deleteAttribute(k);
  // 同じ名前の骨が2組あると、読み込みで後の組に「_1」などが付くので、外して探す
  const map = mesh.skeleton.bones.map((b) => {
    const i = names.indexOf(b.name);
    return i >= 0 ? i : names.indexOf(b.name.replace(/_\d+$/, ''));
  });
  if (map.some((i) => i < 0)) throw new Error(`Quaternius の骨が見つかりません: ${mesh.name}`);
  const mats = mesh.skeleton.bones.map((_, i) => bind[map[i]!]!.clone().multiply(mesh.skeleton.boneInverses[i]!));
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute;
  const si = g.attributes.skinIndex as THREE.BufferAttribute;
  const sw = g.attributes.skinWeight as THREE.BufferAttribute;
  const pos = new Float32Array(p.count * 3);
  const nor = new Float32Array(p.count * 3);
  const idx = new Uint16Array(p.count * 4);
  const v = new THREE.Vector3();
  const nv = new THREE.Vector3();
  const acc = new THREE.Vector3();
  const accN = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    nv.fromBufferAttribute(n, i);
    acc.set(0, 0, 0);
    accN.set(0, 0, 0);
    for (let c = 0; c < 4; c++) {
      const w = sw.getComponent(i, c);
      const b = si.getComponent(i, c);
      idx[i * 4 + c] = Math.max(0, map[b] ?? 0);
      if (w <= 0) continue;
      acc.addScaledVector(tmp.copy(v).applyMatrix4(mats[b]!), w);
      accN.addScaledVector(tmp.copy(nv).applyMatrix3(nm.setFromMatrix4(mats[b]!)), w);
    }
    pos.set([acc.x, acc.y, acc.z], i * 3);
    accN.normalize();
    nor.set([accN.x, accN.y, accN.z], i * 3);
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(idx, 4));
  const w = new Float32Array(sw.count * 4);
  for (let i = 0; i < sw.count; i++) for (let c = 0; c < 4; c++) w[i * 4 + c] = sw.getComponent(i, c);
  g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
  const uv = g.attributes.uv as THREE.BufferAttribute | undefined;
  if (uv) {
    const u = new Float32Array(uv.count * 2);
    for (let i = 0; i < uv.count; i++) u.set([uv.getX(i), uv.getY(i)], i * 2);
    g.setAttribute('uv', new THREE.BufferAttribute(u, 2));
  } else g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2));
  if (!g.index) g.setIndex([...Array(p.count).keys()]);
  return g;
}

/**
 * 顔の前（口の上から眉の上まで）には輪郭線を付けない（顔の小さな段差に輪郭線が出て、しわや鼻の線に見えるため）
 */
function maskFace(head: THREE.BufferGeometry, eyes: THREE.BufferGeometry): void {
  eyes.computeBoundingBox();
  head.computeBoundingBox();
  const eb = eyes.boundingBox!;
  const hb = head.boundingBox!;
  const eyeY = (eb.min.y + eb.max.y) / 2;
  const rx = (hb.max.x - hb.min.x) / 2;
  const zc = (hb.min.z + hb.max.z) / 2;
  const p = head.attributes.position as THREE.BufferAttribute;
  const o = head.attributes.outline as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (p.getZ(i) > zc + (eb.max.z - zc) * 0.35 && y > eyeY - 0.13 && y < eyeY + 0.06 && Math.abs(p.getX(i)) < rx * 0.8) o.setX(i, 0);
  }
}

/** 陰の向きを、面から計り直し、同じ位置の点でそろえる */
function smoothNormals(g: THREE.BufferGeometry): void {
  g.computeVertexNormals();
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute;
  const key = (i: number) => `${Math.round(p.getX(i) * 1e4)},${Math.round(p.getY(i) * 1e4)},${Math.round(p.getZ(i) * 1e4)}`;
  const sums = new Map<string, THREE.Vector3>();
  for (let i = 0; i < p.count; i++) {
    const k = key(i);
    const v = sums.get(k) ?? new THREE.Vector3();
    v.x += n.getX(i);
    v.y += n.getY(i);
    v.z += n.getZ(i);
    sums.set(k, v);
  }
  for (let i = 0; i < p.count; i++) {
    const v = sums.get(key(i))!.clone().normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
}

// ---- 体つき ----

/** 骨の役目（体つきの倍率をどう掛けるか） */
type Seg = 'none' | 'torso' | 'clavicle' | 'neck' | 'head' | 'arm' | 'hand' | 'leg' | 'foot';
function segOf(name: string): Seg {
  if (name === 'root') return 'none';
  if (name === 'pelvis' || name.startsWith('spine')) return 'torso';
  if (name.startsWith('clavicle')) return 'clavicle';
  if (name === 'neck_01') return 'neck';
  if (name === 'Head') return 'head';
  if (name.startsWith('upperarm') || name.startsWith('lowerarm')) return 'arm';
  if (name.startsWith('thigh') || name.startsWith('calf')) return 'leg';
  if (name.startsWith('foot') || name.startsWith('ball')) return 'foot';
  return 'hand';
}

/** 長さ L・太さ t の、軸 a に沿った伸び縮み（3×3） */
function axial(a: THREE.Vector3, L: number, t: number): THREE.Matrix3 {
  // M = t·I + (L − t)·a aᵀ
  const m = new THREE.Matrix3();
  const e = m.elements;
  const k = L - t;
  const v = [a.x, a.y, a.z];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) e[c * 3 + r] = (r === c ? t : 0) + k * v[r]! * v[c]!;
  return m;
}
const diag = (x: number, y: number, z: number) => new THREE.Matrix3().set(x, 0, 0, 0, y, 0, 0, 0, z);

interface Shape {
  /** 骨ごとの新しい位置（骨を付けた時の姿勢で） */
  readonly pos: THREE.Vector3[];
  /** 骨ごとの伸び縮み */
  readonly mats: THREE.Matrix3[];
}

/** 体つきの倍率から、骨ごとの新しい位置と伸び縮みを決める */
function shapeOf(A: Assets, b: QuatBody): Shape {
  const n = A.boneNames.length;
  const bpos = A.bind.map((m) => new THREE.Vector3().setFromMatrixPosition(m));
  // 骨の軸（子の骨の方向。子が複数ある時は、最初の子）
  const axis = A.boneNames.map((_, i) => {
    const child = A.parents.findIndex((p) => p === i);
    if (child < 0) return new THREE.Vector3(0, 1, 0);
    return bpos[child]!.clone().sub(bpos[i]!).normalize();
  });
  const t = b.limbWidth ?? 1;
  const mats = A.boneNames.map((name, i) => {
    switch (segOf(name)) {
      case 'torso':
        return diag(b.torsoWidth ?? 1, b.torso ?? 1, b.torsoDepth ?? b.torsoWidth ?? 1);
      case 'clavicle':
        return diag(b.shoulders ?? b.torsoWidth ?? 1, b.torso ?? 1, b.torsoDepth ?? b.torsoWidth ?? 1);
      case 'neck':
        return axial(axis[i]!, b.neck ?? 1, b.neckWidth ?? 1);
      case 'head':
        return diag(b.head, b.head, b.head);
      case 'arm':
        return axial(axis[i]!, b.arms ?? 1, t);
      case 'leg':
        return axial(axis[i]!, b.legs ?? 1, b.legWidth ?? t);
      case 'hand':
        return diag(b.hands ?? 1, b.hands ?? 1, b.hands ?? 1);
      case 'foot':
        return diag(b.feet ?? 1, b.feet ?? 1, b.feet ?? 1);
      default:
        return new THREE.Matrix3();
    }
  });
  const pos: THREE.Vector3[] = new Array(n);
  const visit = (i: number) => {
    const p = A.parents[i]!;
    if (p < 0) pos[i] = bpos[i]!.clone();
    else {
      if (!pos[p]) visit(p);
      pos[i] = pos[p]!.clone().add(bpos[i]!.clone().sub(bpos[p]!).applyMatrix3(mats[p]!));
    }
  };
  for (let i = 0; i < n; i++) if (!pos[i]) visit(i);
  return { pos, mats };
}

/** 形の点を、体つきに合わせて動かす（点ごとに、骨ごとの重さで「骨の新しい位置 + 伸び縮み × 骨からの離れ」を足す） */
function reshape(g: THREE.BufferGeometry, A: Assets, s: Shape): void {
  const bpos = A.bind.map((m) => new THREE.Vector3().setFromMatrixPosition(m));
  const normalMats = s.mats.map((m) => m.clone().invert().transpose());
  const p = g.attributes.position as THREE.BufferAttribute;
  const nrm = g.attributes.normal as THREE.BufferAttribute;
  const si = g.attributes.skinIndex as THREE.BufferAttribute;
  const sw = g.attributes.skinWeight as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const nv = new THREE.Vector3();
  const acc = new THREE.Vector3();
  const accN = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    nv.fromBufferAttribute(nrm, i);
    acc.set(0, 0, 0);
    accN.set(0, 0, 0);
    let wsum = 0;
    for (let c = 0; c < 4; c++) {
      const w = sw.getComponent(i, c);
      if (w <= 0) continue;
      const b = si.getComponent(i, c);
      d.copy(v).sub(bpos[b]!).applyMatrix3(s.mats[b]!).add(s.pos[b]!);
      acc.addScaledVector(d, w);
      accN.addScaledVector(d.copy(nv).applyMatrix3(normalMats[b]!), w);
      wsum += w;
    }
    if (wsum > 0) {
      acc.multiplyScalar(1 / wsum);
      p.setXYZ(i, acc.x, acc.y, acc.z);
      accN.normalize();
      nrm.setXYZ(i, accN.x, accN.y, accN.z);
    }
  }
  p.needsUpdate = true;
  nrm.needsUpdate = true;
}

// ---- 色 ----

/** 色の範囲ごとの塗り替え（look.recolor）。画像の画素を HSV で見て、最初に当てはまる範囲の色にする（明るさの濃淡は残す） */
function recolored(img: HTMLImageElement, rules: readonly QuatRecolor[] | undefined, tint?: number, detail = 0.6): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  if ((rules && rules.length > 0) || tint !== undefined) {
    const data = ctx.getImageData(0, 0, c.width, c.height);
    const px = data.data;
    const col = new THREE.Color();
    const hsl = { h: 0, s: 0, l: 0 };
    // 規則ごとの、当てはまる画素の明るさの平均（濃淡の基準）
    const target = (rules ?? []).map((r) => new THREE.Color(r.to));
    const match = (h: number, s: number, v: number) =>
      (rules ?? []).findIndex((r) => {
        const [h0, h1] = r.hue ?? [0, 360];
        const hh = h * 360;
        const inHue = h0 <= h1 ? hh >= h0 && hh <= h1 : hh >= h0 || hh <= h1;
        return inHue && s >= (r.sat?.[0] ?? 0) && s <= (r.sat?.[1] ?? 1) && v >= (r.val?.[0] ?? 0) && v <= (r.val?.[1] ?? 1);
      });
    const sums = target.map(() => ({ l: 0, n: 0 }));
    const which = new Int16Array(px.length / 4);
    const hsv = (r: number, g: number, b: number) => {
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const dd = mx - mn;
      let h = 0;
      if (dd > 0) h = mx === r ? ((g - b) / dd + 6) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
      return [h / 6, mx > 0 ? dd / mx : 0, mx] as const;
    };
    for (let i = 0; i < px.length; i += 4) {
      const [h, s, v] = hsv(px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255);
      const k = match(h, s, v);
      which[i / 4] = k;
      if (k >= 0) {
        sums[k]!.l += v;
        sums[k]!.n++;
      }
    }
    const tintC = tint !== undefined ? new THREE.Color(tint) : undefined;
    for (let i = 0; i < px.length; i += 4) {
      const k = which[i / 4]!;
      const [, , v] = hsv(px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255);
      let base: THREE.Color | undefined;
      let mean = 0.5;
      if (k >= 0) {
        base = target[k]!;
        mean = sums[k]!.l / Math.max(1, sums[k]!.n);
      } else if (tintC) {
        base = tintC;
        mean = 0.55;
      }
      if (!base) continue;
      // 濃淡: 平均からの明るさの比を、弱めて掛ける（素材の細かい描き込みは残し、色は人物の色にそろえる）
      const ratio = Math.min(1.5, Math.max(0.45, 1 + (v / Math.max(0.02, mean) - 1) * (k >= 0 ? 0.6 : detail)));
      col.copy(base).multiplyScalar(ratio);
      col.getHSL(hsl);
      px[i] = Math.min(255, Math.round(col.r * 255));
      px[i + 1] = Math.min(255, Math.round(col.g * 255));
      px[i + 2] = Math.min(255, Math.round(col.b * 255));
    }
    ctx.putImageData(data, 0, 0);
  }
  const t = new THREE.CanvasTexture(c);
  t.flipY = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 2;
  return t;
}

function toonGradient(): THREE.DataTexture {
  const d = new Uint8Array([90, 90, 90, 255, 175, 175, 175, 255, 255, 255, 255, 255]);
  const t = new THREE.DataTexture(d, 3, 1, THREE.RGBAFormat);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

function outlineMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: 0x1a1410, side: THREE.BackSide });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <skinning_vertex>',
      '#include <skinning_vertex>\n  transformed += normalize(objectNormal) * 0.012 * outline;',
    );
    shader.vertexShader = 'attribute float outline;\n' + shader.vertexShader;
  };
  return m;
}

let blobShape: THREE.CircleGeometry | undefined;
const BLOB_OPACITY = 0.34;

/** 人形の部品の一覧（衣装の部品・頭・目・髪）。look.parts で外す部品を選ぶ */
function partNames(A: Assets, q: QuatLook): string[] {
  const prefix = `${q.sex === 'f' ? 'Female' : 'Male'}_${q.outfit === 'peasant' ? 'Peasant' : 'Ranger'}_`;
  const tag = q.sex === 'f' ? 'F' : 'M';
  const names = [...A.parts.keys()].filter((n) => n.startsWith(prefix) && !(q.drop ?? []).some((d) => n.includes(d)));
  names.push(`Head_${tag}`);
  if (q.eyes !== false) names.push(`Eyes_${tag}`);
  if (q.hair) names.push(q.hair);
  names.push(q.brows ?? `Brows_${tag}`);
  return names.filter((n) => A.parts.has(n));
}

export function createQuatPuppet(look: LookDefinition): Puppet {
  if (!assets || !look.quat) throw new Error('Quaternius の素材が読み込まれていないか、見た目に quat がありません');
  const A = assets;
  const q = look.quat;
  const shape = shapeOf(A, q.body ?? { head: 1 });

  // ---- 骨: 新しい体つきの姿勢で、骨の木を作る ----
  const rig = new THREE.Object3D();
  const armRoot = new THREE.Object3D();
  armRoot.applyMatrix4(A.armature);
  rig.add(armRoot);
  const newBind = A.bind.map((m, i) => {
    const r = new THREE.Matrix4().extractRotation(m);
    return r.setPosition(shape.pos[i]!);
  });
  const bones = A.boneNames.map((name) => {
    const b = new THREE.Bone();
    b.name = name;
    return b;
  });
  const armInv = A.armature.clone().invert();
  bones.forEach((b, i) => {
    const p = A.parents[i]!;
    const local = p < 0 ? armInv.clone().multiply(newBind[i]!) : newBind[p]!.clone().invert().multiply(newBind[i]!);
    local.decompose(b.position, b.quaternion, b.scale);
    (p < 0 ? armRoot : bones[p]!).add(b);
  });
  const skeleton = new THREE.Skeleton(
    bones,
    newBind.map((m) => m.clone().invert()),
  );

  // ---- 形: 部品ごとに体つきを当て、色の画像ごとにまとめる ----
  const byTexture = new Map<string, THREE.BufferGeometry[]>();
  for (const name of partNames(A, q)) {
    const part = A.parts.get(name)!;
    const g = part.geometry.clone();
    reshape(g, A, shape);
    const list = byTexture.get(part.texture) ?? [];
    list.push(g);
    byTexture.set(part.texture, list);
  }
  // 足の裏を地面に合わせる
  let minY = Infinity;
  let maxY = -Infinity;
  for (const list of byTexture.values())
    for (const g of list) {
      g.computeBoundingBox();
      minY = Math.min(minY, g.boundingBox!.min.y);
      maxY = Math.max(maxY, g.boundingBox!.max.y);
    }
  const meshes: THREE.SkinnedMesh[] = [];
  const materials: (THREE.MeshToonMaterial | THREE.MeshLambertMaterial)[] = [];
  let lineMat: THREE.MeshBasicMaterial | undefined;
  if (shading.value === 'toon') lineMat = outlineMaterial();
  const gradient = toonGradient();
  for (const [tex, list] of byTexture) {
    const geometry = list.length === 1 ? list[0]! : mergeAll(list);
    const rules = tex === 'skin-m' || tex === 'skin-f' || tex.startsWith('head') ? q.skinRecolor : tex.startsWith('hair') ? q.hairRecolor : tex === 'eye' ? undefined : q.recolor;
    const skinTex = tex === 'skin-m' || tex === 'skin-f' || tex.startsWith('head');
    // 肌は素材の描き込み（ひげの剃り跡・しわ）をほとんど消して、平らな肌の色にする
    const map = recolored(A.textures.get(tex)!, rules, tex.startsWith('hair') ? q.hairColor : skinTex ? q.skin : undefined, skinTex ? 0.12 : 0.5);
    const material = shading.value === 'toon' ? new THREE.MeshToonMaterial({ map, gradientMap: gradient, side: THREE.DoubleSide }) : new THREE.MeshLambertMaterial({ map, side: THREE.DoubleSide });
    materials.push(material);
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.frustumCulled = false;
    rig.add(mesh);
    mesh.bind(skeleton, new THREE.Matrix4());
    meshes.push(mesh);
    if (lineMat && tex !== 'eye') {
      const line = new THREE.SkinnedMesh(geometry, lineMat);
      line.frustumCulled = false;
      line.raycast = () => {};
      rig.add(line);
      line.bind(skeleton, new THREE.Matrix4());
    }
  }
  rig.position.y = -minY;

  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  group.userData.puppet = true;
  const modelHeight = maxY - minY;
  const scale = (WORLD_HEIGHT * (q.height ?? 1)) / (q.refHeight ?? modelHeight);
  const holder = new THREE.Group();
  holder.scale.setScalar(scale);
  holder.add(rig);
  body.add(holder);
  blobShape ??= new THREE.CircleGeometry(0.2, 16);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: BLOB_OPACITY, depthWrite: false });
  const blob = new THREE.Mesh(blobShape, shadowMat);
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.006;
  blob.raycast = () => {};
  blob.renderOrder = -1;
  group.add(blob);

  // ---- 持ち物 ----
  const boneByName = (name: string) => bones[A.boneNames.indexOf(name)]!;
  const anchorOn = (bone: THREE.Object3D) => {
    const g = new THREE.Group();
    g.scale.setScalar(1 / scale);
    bone.add(g);
    return g;
  };
  const anchors: Record<LookItemSlot, THREE.Group> = {
    hand: anchorOn(boneByName('hand_r')),
    handL: anchorOn(boneByName('hand_l')),
    waist: anchorOn(boneByName('pelvis')),
    back: anchorOn(boneByName('spine_03')),
  };
  let itemMaterials: THREE.MeshLambertMaterial[] = [];
  let opacity = 1;
  const setItems = (items: Readonly<Partial<Record<LookItemSlot, string>>>) => {
    itemMaterials = [];
    for (const slot of Object.keys(anchors) as LookItemSlot[]) {
      const a = anchors[slot];
      a.clear();
      const model = items[slot];
      if (model) itemMaterials.push(...buildModel(model, a));
    }
    for (const m of itemMaterials) {
      m.opacity = opacity;
      m.transparent = opacity < 1;
    }
  };

  // ---- 動き ----
  // 腰の位置の動きは、脚の長さに合わせて縮める（そのままでは、腰が浮いて足が地面から離れる）
  const pelvisI = A.boneNames.indexOf('pelvis');
  const legRatio = q.body?.legs ?? 1;
  const restPelvis = bones[pelvisI]!.position.clone();
  const origPelvis = new THREE.Vector3();
  {
    const p = A.parents[pelvisI]!;
    const local = p < 0 ? armInv.clone().multiply(A.bind[pelvisI]!) : A.bind[p]!.clone().invert().multiply(A.bind[pelvisI]!);
    origPelvis.setFromMatrixPosition(local);
  }
  const mixer = new THREE.AnimationMixer(armRoot);
  const clipCache = new Map<string, THREE.AnimationClip>();
  const clipOf = (name: Clip) => {
    let c = clipCache.get(name);
    if (c) return c;
    const src = A.clips.get(name);
    if (!src) throw new Error(`Quaternius の動き ${name} が見つかりません`);
    c = src.clone();
    for (const t of c.tracks) {
      if (t.name === 'pelvis.position') {
        const v = t.values;
        for (let i = 0; i < v.length; i += 3) {
          v[i] = restPelvis.x + (v[i]! - origPelvis.x) * legRatio;
          v[i + 1] = restPelvis.y + (v[i + 1]! - origPelvis.y) * legRatio;
          v[i + 2] = restPelvis.z + (v[i + 2]! - origPelvis.z) * legRatio;
        }
      }
    }
    c.tracks = c.tracks.filter((t) => !t.name.startsWith('root.') || t.name.endsWith('quaternion'));
    clipCache.set(name, c);
    return c;
  };
  const action = (name: Clip) => {
    const a = mixer.clipAction(clipOf(name));
    a.enabled = true;
    a.setEffectiveWeight(0);
    a.play();
    return a;
  };
  const idle = action('Idle_Loop');
  idle.timeScale = 0.7;
  const walk = action('Walk_Loop');
  const sit = action('Sitting_Idle_Loop');
  const crouch = action('Crouch_Idle_Loop');
  const weights = new Map<THREE.AnimationAction, number>([
    [idle, 1],
    [walk, 0],
    [sit, 0],
    [crouch, 0],
  ]);
  idle.setEffectiveWeight(1);
  let oneShot: { action: THREE.AnimationAction; start: number; seconds: number } | undefined;
  let yaw = 0;
  let pose: PuppetPose = {};
  let gestureBase: PuppetPose | undefined;
  let moving = false;
  let stride = 0;
  let lastElapsed = 0;
  let started = false;
  /** 歩く途中で止めた姿（工房の写真のため。0〜1 の、歩く動きの中の時刻） */
  let frozenWalk: number | undefined;

  const blend = (dt: number) => {
    const p = gestureBase ?? pose;
    const sitW = Math.min(1, Math.max(0, p.sit ?? 0));
    const dropW = Math.min(1, Math.max(0, (p.drop ?? 0) / 0.24));
    const walkW = stride * (1 - sitW);
    const target = new Map<THREE.AnimationAction, number>([
      [walk, walkW],
      [sit, sitW],
      [crouch, dropW * (1 - sitW) * (1 - walkW)],
    ]);
    target.set(idle, Math.max(0, 1 - [...target.values()].reduce((a, b) => a + b, 0)));
    const rate = dt <= 0 ? 1 : Math.min(1, dt * 6);
    let sum = 0;
    for (const [a, w] of weights) {
      const next = w + ((target.get(a) ?? 0) - w) * rate;
      weights.set(a, next);
      sum += next;
    }
    let shot = 0;
    if (oneShot) {
      const t = (lastElapsed - oneShot.start) / oneShot.seconds;
      shot = Math.min(1, Math.min(t, 1 - t) * 5);
      if (t >= 1) {
        oneShot.action.stop();
        oneShot = undefined;
        shot = 0;
      } else {
        oneShot.action.time = Math.min(1, Math.max(0, t)) * oneShot.action.getClip().duration;
        oneShot.action.setEffectiveWeight(Math.max(0, shot));
      }
    }
    for (const [a, w] of weights) a.setEffectiveWeight(sum > 0 ? (w / sum) * (1 - Math.max(0, shot)) : 0);
    if (frozenWalk !== undefined) walk.time = frozenWalk * walk.getClip().duration;
  };
  const apply = (dt: number) => {
    blend(dt);
    mixer.update(frozenWalk !== undefined ? 0 : dt);
    body.position.set(0, (gestureBase ?? pose).lift ?? 0, -((gestureBase ?? pose).back ?? 0));
  };

  const puppet: Puppet & { freezeWalk(t: number | undefined): void; readonly info: { headsTall: number; triangles: number; drawCalls: number } } = {
    group,
    body,
    setFacing(facing: Direction) {
      yaw = YAW_OF[facing];
      group.rotation.y = yaw;
    },
    setYaw(value) {
      yaw = value;
      group.rotation.y = value;
    },
    get yaw() {
      return yaw;
    },
    setFlash(amount) {
      for (const m of materials) m.emissive.setRGB(amount * 0.9, amount * 0.1, amount * 0.1);
    },
    setOpacity(value) {
      opacity = value;
      for (const m of [...materials, ...(lineMat ? [lineMat] : []), ...itemMaterials]) {
        m.opacity = value;
        m.transparent = value < 1;
      }
      shadowMat.opacity = BLOB_OPACITY * value;
    },
    setGlow(color, amount) {
      for (const m of materials) m.emissive.setRGB(color.r * amount * 0.8, color.g * amount * 0.8, color.b * amount * 0.8);
    },
    setPose(next) {
      pose = next;
      if (!started) {
        const sitW = Math.min(1, Math.max(0, next.sit ?? 0));
        weights.set(sit, sitW);
        weights.set(idle, 1 - sitW);
        apply(0);
      }
    },
    setItems,
    itemPoint: (slot) => anchors[slot].getWorldPosition(new THREE.Vector3()),
    setMoving(on) {
      moving = on;
    },
    talk() {},
    beginGesture(motion: object, base: PuppetPose, seconds: number) {
      const name = GESTURE_NAME.get(motion);
      const clip = name ? GESTURE_CLIPS[name] : undefined;
      if (!clip) return false;
      const a = mixer.clipAction(clipOf(clip));
      a.reset();
      a.paused = true;
      a.play();
      oneShot = { action: a, start: lastElapsed, seconds };
      gestureBase = base;
      return true;
    },
    endGesture() {
      gestureBase = undefined;
    },
    update(elapsed) {
      const dt = started ? Math.min(0.1, Math.max(0, elapsed - lastElapsed)) : 0;
      started = true;
      lastElapsed = elapsed;
      stride += ((moving ? 1 : 0) - stride) * Math.min(1, dt * 8);
      apply(dt);
    },
    freezeWalk(t) {
      frozenWalk = t;
      if (t !== undefined) {
        stride = 1;
        moving = true;
      }
    },
    info: {
      headsTall: 0,
      triangles: meshes.reduce((s, m) => s + (m.geometry.index ? m.geometry.index.count / 3 : m.geometry.attributes.position!.count / 3), 0),
      drawCalls: meshes.length * (lineMat ? 2 : 1) - (lineMat && byTexture.has('eye') ? 1 : 0),
    },
  };
  // 頭身: 背丈 ÷ 頭の高さ（あごから、髪を含む頭のてっぺんまで）。あごは、頭の骨に付く点のうち、顔の前の側でいちばん低い所
  {
    const headI = A.boneNames.indexOf('Head');
    let top = -Infinity;
    const front: [number, number][] = [];
    for (const name of partNames(A, q)) {
      if (!name.startsWith('Head_') && !name.startsWith('Hair_')) continue;
      const pp = A.parts.get(name)!.geometry.clone();
      reshape(pp, A, shape);
      const pa = pp.attributes.position!;
      const si = pp.attributes.skinIndex!;
      const sw = pp.attributes.skinWeight!;
      for (let i = 0; i < pa.count; i++) {
        top = Math.max(top, pa.getY(i));
        if (!name.startsWith('Head_')) continue;
        let w = 0;
        for (let c = 0; c < 4; c++) if (si.getComponent(i, c) === headI) w += sw.getComponent(i, c);
        if (w > 0.8) front.push([pa.getY(i), pa.getZ(i)]);
      }
      pp.dispose();
    }
    const zs = front.map(([, z]) => z);
    const zCut = Math.min(...zs) + 0.6 * (Math.max(...zs) - Math.min(...zs));
    const chin = Math.min(...front.filter(([, z]) => z > zCut).map(([y]) => y));
    (puppet.info as { headsTall: number }).headsTall = (maxY - minY) / Math.max(0.01, top - chin);
  }
  setItems({});
  apply(1 / 60);
  return puppet;
}

function mergeAll(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // 属性をそろえてつなぐ（three.js の mergeGeometries と同じ。動的に読み込まず、ここで書く）
  const keys = ['position', 'normal', 'uv', 'skinIndex', 'skinWeight', 'outline'];
  const out = new THREE.BufferGeometry();
  let count = 0;
  for (const g of list) count += g.attributes.position!.count;
  for (const k of keys) {
    const size = list[0]!.attributes[k]!.itemSize;
    const arr = k === 'skinIndex' ? new Uint16Array(count * size) : new Float32Array(count * size);
    let off = 0;
    for (const g of list) {
      const a = g.attributes[k] as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) arr[(off + i) * size + c] = a.getComponent(i, c);
      off += a.count;
    }
    out.setAttribute(k, new THREE.BufferAttribute(arr, size));
  }
  const idx: number[] = [];
  let base = 0;
  for (const g of list) {
    const ix = g.index;
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + base);
    else for (let i = 0; i < g.attributes.position!.count; i++) idx.push(i + base);
    base += g.attributes.position!.count;
  }
  out.setIndex(idx);
  return out;
}
