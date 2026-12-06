import * as THREE from 'three';
import type { DollBody, DollLook } from '../data/story/looks';

/**
 * つなぎ目の無い人形（人形の工房 その5）。
 *
 * - 体: 胴・腕・脚・首・頭を、なめらかにつないだ「形の式」（点から表面までの距離。楕円の玉と、太さの変わる棒を、なめらかに足し合わせる）で表し、
 *   細かい升目で表面を取り出して、一続きの形（スキンメッシュ）にする。ひじ・ひざ・肩・腰・首に、つなぎ目が無い
 * - 骨: KayKit の骨（名前・並び・骨ごとの向き）をそのまま使い、骨の長さと位置だけを体つきに合わせる。
 *   素材の動きは骨の回転だけを使うので、体つきが違っても、そのまま流せる（腰の上下だけ、脚の長さの比で伸ばす。retargetClip）
 * - 骨への重さ: 表面の点ごとに、近い部品の骨へ、近さに応じてなめらかに分ける（ひじ・ひざで、上と下の骨に半分ずつ）
 * - 服: 体に塗る色（上着・ズボン・手袋・長靴）と、厚みと縁のある布の部品（外套・肩の外套・襟・帯・すそ・袖口・長靴の折り返し）
 * - 髪: 同じ形の式で、大きくなめらかな塊（頭を覆う殻・前髪・もみあげ・えり足・跳ねる毛先）を作る
 *
 * 座標: 骨を付けた時の姿勢で、y が上、z が前（顔の向き）、x が人物の左。全身の高さ（髪を除く）は 2。
 */

// ---- 体つき ----

/** KayKit の骨で、股関節の高さ（素材の動きの腰の上下を、脚の長さの比で伸ばすため） */
const KAYKIT_HIP_HEIGHT = 0.5193;
/** KayKit の骨で、腰の骨から股関節までの高さ */
const KAYKIT_HIP_OFFSET = 0.1136;
/** 全身の高さ（髪を除く） */
const H = 2;

/** 骨を付けた時の、体の目印の位置（体つきから決める） */
export interface DollFrame {
  /** 頭の高さ・あごの高さ・頭の骨の位置（首の上） */
  readonly headH: number;
  readonly chinY: number;
  readonly headPivotY: number;
  /** 胴の目印（股関節・腰の骨・腰のくびれ・胸・肩の付け根） */
  readonly hipY: number;
  readonly hipsY: number;
  readonly spineY: number;
  readonly chestY: number;
  readonly shY: number;
  readonly shX: number;
  readonly hipX: number;
  readonly shTop: number;
  /** 腕と脚の長さ */
  readonly upperArm: number;
  readonly foreArm: number;
  readonly handLen: number;
  readonly thigh: number;
  readonly shin: number;
  readonly ankleY: number;
  readonly footLen: number;
  /** 体の大きさの基準（頭身 4 で 1）と、太さ */
  readonly u: number;
  readonly legScale: number;
  readonly b: DollBody;
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** 体つきの値から、体の目印を決める */
export function dollFrame(b: DollBody): DollFrame {
  const headH = (H / b.heads) * (b.head ?? 1);
  // 頭から下の高さを 1.5（頭身 4）とした時の倍率。長さと太さは、この倍率で大きくなる
  const bodyH = H - H / b.heads;
  const u = bodyH / 1.5;
  const L = 0.83 * u * (b.legLength ?? 1);
  const T = 0.545 * u * (b.torso ?? 1);
  const neck = 0.075 * u * (b.neck ?? 1);
  const shY = L + T;
  const shTop = shY + 0.05 * u;
  const chinY = shTop + neck;
  const legScale = L / KAYKIT_HIP_HEIGHT;
  return {
    headH,
    chinY,
    headPivotY: chinY + 0.14 * headH,
    hipY: L,
    hipsY: L - KAYKIT_HIP_OFFSET * legScale,
    spineY: L + 0.38 * T,
    chestY: L + 0.72 * T,
    shY,
    shX: 0.178 * u * (b.shoulders ?? 1),
    hipX: 0.088 * u * (b.girth ?? 1),
    shTop,
    upperArm: 0.205 * 1.5 * u * (b.armLength ?? 1),
    foreArm: 0.18 * 1.5 * u * (b.armLength ?? 1),
    handLen: 0.075 * 1.5 * u * (b.hand ?? 1),
    thigh: 0.48 * L,
    shin: 0.44 * L,
    ankleY: 0.08 * L,
    footLen: 0,
    u,
    legScale,
    b,
  };
}

// ---- 形の式（点から表面までの距離。内側が負） ----

/** 部品の骨と重さ（表面の点の重さを決める時に使う） */
type BoneWeights = (p: THREE.Vector3) => readonly (readonly [number, number])[];
interface Prim {
  readonly d: (x: number, y: number, z: number) => number;
  /** 足し合わせる時のなめらかさ（大きいほど、なめらかにつながる） */
  readonly k: number;
  /** おおよその範囲（遠い時に計算を省く） */
  readonly c: THREE.Vector3;
  readonly r: number;
  readonly bones: BoneWeights;
  /** 重さを分けてよい骨（近い部品の骨と、その隣の骨だけ。左の腿の内側が、右の脚に引かれないように） */
  readonly group: number;
}

const smin = (a: number, b: number, k: number) => {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

/** 楕円の玉（向きは basis の3つの軸。省くと x・y・z） */
function ellipsoid(c: THREE.Vector3, r: THREE.Vector3, basis?: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3]) {
  const [ax, ay, az] = basis ?? [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)];
  return (x: number, y: number, z: number) => {
    const px = x - c.x;
    const py = y - c.y;
    const pz = z - c.z;
    const lx = (px * ax.x + py * ax.y + pz * ax.z) / r.x;
    const ly = (px * ay.x + py * ay.y + pz * ay.z) / r.y;
    const lz = (px * az.x + py * az.y + pz * az.z) / r.z;
    const k0 = Math.sqrt(lx * lx + ly * ly + lz * lz);
    const k1 = Math.sqrt((lx / r.x) ** 2 + (ly / r.y) ** 2 + (lz / r.z) ** 2);
    return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(r.x, r.y, r.z);
  };
}

/** 太さの変わる棒（端は丸い） */
function roundCone(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number) {
  const ba = b.clone().sub(a);
  const l2 = ba.lengthSq();
  const rr = ra - rb;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  return (x: number, y: number, z: number) => {
    const pax = x - a.x;
    const pay = y - a.y;
    const paz = z - a.z;
    const yv = pax * ba.x + pay * ba.y + paz * ba.z;
    const z2 = yv - l2;
    const qx = pax * l2 - ba.x * yv;
    const qy = pay * l2 - ba.y * yv;
    const qz = paz * l2 - ba.z * yv;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = yv * yv * l2;
    const zz = z2 * z2 * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(z2) * a2 * zz > k) return Math.sqrt(x2 + zz) * il2 - rb;
    if (Math.sign(yv) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - ra;
    return (Math.sqrt(x2 * a2 * il2) + yv * rr) * il2 - ra;
  };
}

/** 線分の上の位置（0 が a、1 が b） */
function segT(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const ab = b.clone().sub(a);
  return Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq()));
}

/** 形の式の集まり（なめらかに足し合わせ、引く形があれば引く） */
class Field implements Sdf {
  readonly prims: Prim[] = [];
  readonly cuts: { d: (x: number, y: number, z: number) => number; k: number }[] = [];
  add(p: Prim): void {
    this.prims.push(p);
  }
  dist(x: number, y: number, z: number): number {
    let d = 1e9;
    for (const p of this.prims) {
      const dx = x - p.c.x;
      const dy = y - p.c.y;
      const dz = z - p.c.z;
      // 遠い部品は、足しても距離が変わらないので省く
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) - p.r > d + p.k) continue;
      d = smin(d, p.d(x, y, z), p.k);
    }
    for (const c of this.cuts) d = smax(d, -c.d(x, y, z), c.k);
    return d;
  }
  normal(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const e = 0.002;
    return out
      .set(
        this.dist(x + e, y, z) - this.dist(x - e, y, z),
        this.dist(x, y + e, z) - this.dist(x, y - e, z),
        this.dist(x, y, z + e) - this.dist(x, y, z - e),
      )
      .normalize();
  }
}

/** 距離の式（表面を取り出す時に使う） */
interface Sdf {
  dist(x: number, y: number, z: number): number;
  normal(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3;
}

/** 2つの形を、なめらかに足す */
class Union implements Sdf {
  constructor(
    readonly a: Sdf,
    readonly b: Sdf,
    readonly k: number,
  ) {}
  dist(x: number, y: number, z: number): number {
    return smin(this.a.dist(x, y, z), this.b.dist(x, y, z), this.k);
  }
  normal(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const e = 0.002;
    return out.set(this.dist(x + e, y, z) - this.dist(x - e, y, z), this.dist(x, y + e, z) - this.dist(x, y - e, z), this.dist(x, y, z + e) - this.dist(x, y, z - e)).normalize();
  }
}

// ---- 表面を取り出す（升目の各箱に1点を置き、辺をまたぐ所に四角を張る。なめらかで、面の数が少ない） ----

interface Surface {
  readonly positions: number[];
  readonly indices: number[];
}

function surfaceNets(f: Sdf, min: THREE.Vector3, max: THREE.Vector3, step: number): Surface {
  const nx = Math.ceil((max.x - min.x) / step) + 1;
  const ny = Math.ceil((max.y - min.y) / step) + 1;
  const nz = Math.ceil((max.z - min.z) / step) + 1;
  const val = new Float32Array(nx * ny * nz);
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) val[at(i, j, k)] = f.dist(min.x + i * step, min.y + j * step, min.z + k * step);
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cellAt = (i: number, j: number, k: number) => i + (nx - 1) * (j + (ny - 1) * k);
  const positions: number[] = [];
  const corners = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
  ] as const;
  const edges = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ] as const;
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const vals = corners.map(([a, b, c]) => val[at(i + a, j + b, k + c)]!);
        let inside = 0;
        for (const x of vals) if (x < 0) inside++;
        if (inside === 0 || inside === 8) continue;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let cnt = 0;
        for (const [ea, eb] of edges) {
          const va = vals[ea]!;
          const vb = vals[eb]!;
          if (va < 0 === vb < 0) continue;
          const t = va / (va - vb);
          const ca = corners[ea]!;
          const cb = corners[eb]!;
          sx += ca[0] + (cb[0] - ca[0]) * t;
          sy += ca[1] + (cb[1] - ca[1]) * t;
          sz += ca[2] + (cb[2] - ca[2]) * t;
          cnt++;
        }
        p.set(min.x + (i + sx / cnt) * step, min.y + (j + sy / cnt) * step, min.z + (k + sz / cnt) * step);
        // 表面へ寄せる（形がなめらかになる）
        for (let it = 0; it < 2; it++) {
          const d = f.dist(p.x, p.y, p.z);
          f.normal(p.x, p.y, p.z, n);
          p.addScaledVector(n, -d);
        }
        cellVert[cellAt(i, j, k)] = positions.length / 3;
        positions.push(p.x, p.y, p.z);
      }
  const indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        // x の向きの辺（i,j,k）-（i+1,j,k）
        const a = val[at(i, j, k)]! < 0;
        if (a !== val[at(i + 1, j, k)]! < 0)
          quad(cellVert[cellAt(i, j - 1, k - 1)]!, cellVert[cellAt(i, j, k - 1)]!, cellVert[cellAt(i, j, k)]!, cellVert[cellAt(i, j - 1, k)]!, !a);
      }
  for (let k = 1; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const a = val[at(i, j, k)]! < 0;
        if (a !== val[at(i, j + 1, k)]! < 0)
          quad(cellVert[cellAt(i - 1, j, k - 1)]!, cellVert[cellAt(i - 1, j, k)]!, cellVert[cellAt(i, j, k)]!, cellVert[cellAt(i, j, k - 1)]!, !a);
      }
  for (let k = 0; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const a = val[at(i, j, k)]! < 0;
        if (a !== val[at(i, j, k + 1)]! < 0)
          quad(cellVert[cellAt(i - 1, j - 1, k)]!, cellVert[cellAt(i, j - 1, k)]!, cellVert[cellAt(i, j, k)]!, cellVert[cellAt(i - 1, j, k)]!, !a);
      }
  return { positions, indices };
}

// ---- 組み立てる形（点ごとに位置・向き・色・骨と重さ・輪郭線の太さ） ----

class Builder {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly col: number[] = [];
  readonly si: number[] = [];
  readonly sw: number[] = [];
  readonly outline: number[] = [];
  readonly idx: number[] = [];
  get count(): number {
    return this.pos.length / 3;
  }
  vertex(p: THREE.Vector3, n: THREE.Vector3, color: THREE.Color, w: readonly (readonly [number, number])[], outline = 1): number {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.col.push(color.r, color.g, color.b);
    const top = [...w].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((s, x) => s + x[1], 0) || 1;
    for (let i = 0; i < 4; i++) {
      this.si.push(top[i]?.[0] ?? 0);
      this.sw.push((top[i]?.[1] ?? 0) / sum);
    }
    this.outline.push(outline);
    return this.count - 1;
  }
  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setAttribute('outline', new THREE.Float32BufferAttribute(this.outline, 1));
    g.setIndex(this.idx);
    return g;
  }
}

/** 色を、土の色の範囲に収める（KayKit の人形と同じく、彩度を少し落とす） */
function tone(hex: number): THREE.Color {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return new THREE.Color().setHSL(hsl.h, hsl.s * 0.82, hsl.l);
}

// ---- 人形を組み立てる ----

/** 骨の名前（KayKit の並びの名前。three.js は「.」を取り除く） */
export type BoneIndex = (name: string) => number;

export interface DollBuild {
  readonly geometry: THREE.BufferGeometry;
  /** 頭の骨の位置（骨を付けた時）と、頭のてっぺんまでの高さ */
  readonly headPivot: number;
  readonly headTop: number;
  /** 髪を含む全身の高さ */
  readonly modelHeight: number;
  /** 素材の動きの腰の上下に掛ける倍率 */
  readonly legScale: number;
}

/**
 * 骨（KayKit の骨の写し）を、体つきに合わせて付け直し、つなぎ目の無い体と服と髪の形を作る。
 * bones は KayKit の並び。骨の向き（骨ごとの回転）は素材のまま、位置だけを変える（腕は下ろした姿勢で形を作る）
 */
export function buildDoll(look: DollLook, rig: THREE.Object3D, bones: readonly THREE.Bone[], bi: BoneIndex): DollBuild {
  const F = dollFrame(look.body);
  const b = look.body;
  const u = F.u;
  const bone = (n: string) => bones[bi(n)]!;
  // ---- 骨の位置（と、腕・脚の、形を作る時の向き） ----
  const hips = bone('hips');
  hips.position.set(0, F.hipsY, 0);
  hips.quaternion.identity();
  bone('spine').position.set(0, F.spineY - F.hipsY, 0);
  bone('spine').quaternion.identity();
  bone('chest').position.set(0, F.chestY - F.spineY, 0);
  bone('chest').quaternion.identity();
  bone('head').position.set(0, F.headPivotY - F.chestY, 0);
  bone('head').quaternion.identity();
  const ARM_DROP = THREE.MathUtils.degToRad(13);
  for (const [side, sx] of [
    ['l', 1],
    ['r', -1],
  ] as const) {
    const ua = bone(`upperarm${side}`);
    ua.position.set(sx * F.shX, F.shY - F.chestY, 0);
    const dir0 = v(0, 1, 0).applyQuaternion(ua.quaternion);
    const want = v(sx * Math.sin(ARM_DROP), -Math.cos(ARM_DROP), 0.04).normalize();
    ua.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(dir0, want));
    bone(`lowerarm${side}`).position.set(0, F.upperArm, 0);
    bone(`lowerarm${side}`).quaternion.identity();
    bone(`wrist${side}`).position.set(0, F.foreArm, 0);
    bone(`wrist${side}`).quaternion.identity();
    bone(`hand${side}`).position.set(0, F.handLen * 0.42, 0);
    const slot = bone(`handslot${side}`);
    slot.position.set(0, F.handLen * 0.5, -0.03 * u);
    const ul = bone(`upperleg${side}`);
    ul.position.set(sx * F.hipX, KAYKIT_HIP_OFFSET * F.legScale, 0);
    ul.quaternion.setFromAxisAngle(v(1, 0, 0), Math.PI);
    bone(`lowerleg${side}`).position.set(0, F.thigh, 0);
    bone(`lowerleg${side}`).quaternion.identity();
    const foot = bone(`foot${side}`);
    foot.position.set(0, F.shin, 0);
    // 足の骨は前の下を向く（足首から、つま先の付け根へ）
    const FOOT_PITCH = THREE.MathUtils.degToRad(-62);
    foot.quaternion.setFromAxisAngle(v(1, 0, 0), FOOT_PITCH);
    const footLen = (F.ankleY - 0.02 * u) / Math.cos(FOOT_PITCH);
    bone(`toes${side}`).position.set(0, footLen, 0);
  }
  rig.updateMatrixWorld(true);
  const wp = (n: string) => new THREE.Vector3().setFromMatrixPosition(bone(n).matrixWorld);
  const J = {
    hips: wp('hips'),
    head: wp('head'),
    shL: wp('upperarml'),
    shR: wp('upperarmr'),
    elL: wp('lowerarml'),
    elR: wp('lowerarmr'),
    wrL: wp('wristl'),
    wrR: wp('wristr'),
    hipL: wp('upperlegl'),
    hipR: wp('upperlegr'),
    knL: wp('lowerlegl'),
    knR: wp('lowerlegr'),
    anL: wp('footl'),
    anR: wp('footr'),
    toL: wp('toesl'),
    toR: wp('toesr'),
  };
  const I = {
    hips: bi('hips'),
    spine: bi('spine'),
    chest: bi('chest'),
    head: bi('head'),
    uaL: bi('upperarml'),
    uaR: bi('upperarmr'),
    laL: bi('lowerarml'),
    laR: bi('lowerarmr'),
    wrL: bi('wristl'),
    wrR: bi('wristr'),
    hdL: bi('handl'),
    hdR: bi('handr'),
    ulL: bi('upperlegl'),
    ulR: bi('upperlegr'),
    llL: bi('lowerlegl'),
    llR: bi('lowerlegr'),
    ftL: bi('footl'),
    ftR: bi('footr'),
    toL: bi('toesl'),
    toR: bi('toesr'),
  };
  // 隣り合う骨（重さを分けてよい骨）
  const NEAR: Record<number, readonly number[]> = {
    [I.hips]: [I.hips, I.spine, I.ulL, I.ulR],
    [I.spine]: [I.hips, I.spine, I.chest],
    [I.chest]: [I.spine, I.chest, I.head, I.uaL, I.uaR],
    [I.head]: [I.chest, I.head],
    [I.uaL]: [I.chest, I.uaL, I.laL],
    [I.uaR]: [I.chest, I.uaR, I.laR],
    [I.laL]: [I.uaL, I.laL, I.wrL],
    [I.laR]: [I.uaR, I.laR, I.wrR],
    [I.wrL]: [I.laL, I.wrL, I.hdL],
    [I.wrR]: [I.laR, I.wrR, I.hdR],
    [I.ulL]: [I.hips, I.ulL, I.llL],
    [I.ulR]: [I.hips, I.ulR, I.llR],
    [I.llL]: [I.ulL, I.llL, I.ftL],
    [I.llR]: [I.ulR, I.llR, I.ftR],
    [I.ftL]: [I.llL, I.ftL, I.toL],
    [I.ftR]: [I.llR, I.ftR, I.toR],
  };
  const one = (i: number): BoneWeights => () => [[i, 1]];
  /** 線分に沿って、a の骨から b の骨へ重さを移す（from〜to の範囲で） */
  const along = (a: THREE.Vector3, bb: THREE.Vector3, ia: number, ib: number, from = 0, to = 1): BoneWeights => (p) => {
    const t = Math.min(1, Math.max(0, (segT(p, a, bb) - from) / (to - from)));
    return [
      [ia, 1 - t],
      [ib, t],
    ];
  };

  // ---- 体の形 ----
  const body = new Field();
  const W = b.girth ?? 1;
  const D = b.depth ?? 1;
  const AW = (b.armWidth ?? 1) * u;
  const LW = (b.legWidth ?? 1) * u;
  const add = (d: Prim['d'], k: number, c: THREE.Vector3, r: number, bones: BoneWeights, group: number) => body.add({ d, k, c, r, bones, group });
  const ell = (c: THREE.Vector3, r: THREE.Vector3, k: number, bones: BoneWeights, group: number, basis?: [THREE.Vector3, THREE.Vector3, THREE.Vector3]) =>
    add(ellipsoid(c, r, basis), k, c, Math.max(r.x, r.y, r.z), bones, group);
  const cone = (a: THREE.Vector3, c: THREE.Vector3, ra: number, rb: number, k: number, bones: BoneWeights, group: number) =>
    add(roundCone(a, c, ra, rb), k, a.clone().add(c).multiplyScalar(0.5), a.distanceTo(c) / 2 + Math.max(ra, rb), bones, group);
  const T = F.shY - F.hipY;
  // 腰（骨盤）と尻
  const WH = W * (b.hips ?? 1);
  const WC = W * (b.chest ?? 1);
  ell(v(0, F.hipY + 0.06 * T, -0.005 * u), v(0.13 * u * WH, 0.108 * u, 0.088 * u * D), 0.05 * u, one(I.hips), I.hips);
  for (const sx of [1, -1]) ell(v(sx * 0.055 * u * WH, F.hipY + 0.01 * u, -0.036 * u * D), v(0.066 * u * WH, 0.07 * u, 0.054 * u * D), 0.04 * u, one(I.hips), I.hips);
  // くびれ（前後に薄く、横に少し広い）
  ell(v(0, F.spineY, 0.002 * u), v(0.108 * u * lerp(WH, WC, 0.5) * (b.waist ?? 1), 0.13 * u, 0.076 * u * D * Math.sqrt(b.waist ?? 1)), 0.07 * u, along(v(0, F.hipY, 0), v(0, F.chestY, 0), I.hips, I.chest, 0.15, 0.85), I.spine);
  // 胸（肋骨。上が広く、前に少し張る）と、胸の筋肉の膨らみ
  ell(v(0, F.chestY + 0.015 * u, 0.006 * u), v(0.142 * u * WC, 0.14 * u, 0.09 * u * D), 0.06 * u, one(I.chest), I.chest);
  // 胸の筋肉（pecs が小さいほど平らで横に広い。大人の男の厚い胸が、ふくらんだ胸に見えないように）
  const pecs = b.pecs ?? 1;
  for (const sx of [1, -1])
    ell(v(sx * 0.062 * u * WC, F.chestY + 0.04 * u, 0.048 * u * D * lerp(0.82, 1, pecs)), v(0.068 * u * lerp(1.15, 1, pecs), 0.05 * u * lerp(1.2, 1, pecs), 0.042 * u * D * lerp(0.55, 1, pecs)), 0.035 * u, one(I.chest), I.chest);
  // 肩の線（鎖骨と僧帽筋。首の付け根から肩へ下がる）
  for (const [sx, sh] of [
    [1, J.shL],
    [-1, J.shR],
  ] as const) {
    cone(v(sx * 0.035 * u, F.shTop - 0.03 * u, -0.014 * u), v(sh.x - sx * 0.025 * u, sh.y + 0.004 * u, sh.z - 0.01 * u), 0.042 * u, 0.048 * u, 0.045 * u, one(I.chest), I.chest);
    // 四角い肩（首の付け根から肩の先まで、上を平らに張る）
    const sq = b.squareShoulders ?? 0;
    if (sq > 0) {
      const mc = v(sh.x * 0.62, sh.y + 0.02 * u * sq, -0.012 * u);
      ell(mc, v(Math.abs(sh.x) * 0.5, 0.045 * u, 0.075 * u * D), 0.05 * u, one(I.chest), I.chest);
    }
  }
  // 首（胸から頭へ重さを移す）
  const neckR = 0.039 * u * (b.neckWidth ?? 1);
  cone(v(0, F.shTop - 0.04 * u, -0.012 * u), v(0, F.chinY + 0.06 * F.headH, -0.01 * u), neckR * 1.18, neckR, 0.035 * u, along(v(0, F.shTop - 0.04 * u, 0), v(0, F.chinY + 0.05 * F.headH, 0), I.chest, I.head, 0.25, 0.85), I.head);
  // 頭（頭蓋の玉と、頬からあごの玉。耳）
  const hh = F.headH;
  const hc = v(0, F.chinY + 0.56 * hh, 0.005 * hh);
  ell(hc, v(0.4 * hh, 0.44 * hh, 0.43 * hh), 0.02 * u, one(I.head), I.head);
  ell(v(0, F.chinY + 0.29 * hh, 0.07 * hh), v(0.3 * hh, 0.28 * hh, 0.3 * hh), 0.12 * hh, one(I.head), I.head);
  // 四角いあご（えらとあご先を張らせる）
  const jaw = b.jaw ?? 0;
  if (jaw > 0) {
    for (const sx of [1, -1]) ell(v(sx * 0.19 * hh, F.chinY + 0.15 * hh, 0.1 * hh), v(0.13 * hh * (0.7 + 0.3 * jaw), 0.1 * hh, 0.14 * hh), 0.08 * hh, one(I.head), I.head);
    ell(v(0, F.chinY + 0.06 * hh, 0.2 * hh), v(0.12 * hh * (0.8 + 0.3 * jaw), 0.07 * hh, 0.1 * hh), 0.08 * hh, one(I.head), I.head);
  }
  for (const sx of [1, -1]) ell(v(sx * 0.39 * hh, F.chinY + 0.42 * hh, -0.02 * hh), v(0.045 * hh, 0.075 * hh, 0.055 * hh), 0.03 * hh, one(I.head), I.head);
  // 腕（肩の丸み・上腕・前腕・手）
  const arms = [
    { sx: 1, sh: J.shL, el: J.elL, wr: J.wrL, ua: I.uaL, la: I.laL, wb: I.wrL, hb: I.hdL },
    { sx: -1, sh: J.shR, el: J.elR, wr: J.wrR, ua: I.uaR, la: I.laR, wb: I.wrR, hb: I.hdR },
  ];
  for (const a of arms) {
    // 肩の丸み（三角筋）: 胸から上腕へ重さを移す
    ell(a.sh.clone().add(v(a.sx * 0.008 * u, -0.012 * u, 0)), v(0.056 * AW, 0.064 * AW, 0.054 * AW), 0.035 * u, along(a.sh.clone().add(v(-a.sx * 0.05 * u, 0.02 * u, 0)), a.el, I.chest, a.ua, 0, 0.3), a.ua);
    cone(a.sh, a.el, 0.047 * AW, 0.036 * AW, 0.02 * u, one(a.ua), a.ua);
    // 前腕: ひじの下で少し太く、手首で細い
    const fm = a.el.clone().lerp(a.wr, 0.22);
    cone(a.el, fm, 0.036 * AW, 0.04 * AW, 0.02 * u, one(a.la), a.la);
    cone(fm, a.wr, 0.04 * AW, 0.028 * AW, 0.02 * u, one(a.la), a.la);
    // 手（親指のある、指をそろえた手。甲は平たい）
    const dir = a.wr.clone().sub(a.el).normalize();
    const side = v(a.sx, 0, 0).sub(dir.clone().multiplyScalar(dir.x * a.sx)).normalize();
    const fwd = new THREE.Vector3().crossVectors(side, dir).multiplyScalar(a.sx).normalize();
    const hs = (b.hand ?? 1) * u;
    const palm = a.wr.clone().addScaledVector(dir, 0.045 * hs);
    const handW: BoneWeights = (p) => {
      const t = Math.min(1, Math.max(0, p.clone().sub(a.wr).dot(dir) / (0.11 * hs)));
      return [
        [a.wb, 1 - t * 0.5],
        [a.hb, t * 0.5],
      ];
    };
    ell(palm, v(0.026 * hs, 0.056 * hs, 0.044 * hs), 0.025 * u, handW, a.wb, [side, dir, fwd]);
    ell(a.wr.clone().addScaledVector(dir, 0.1 * hs).addScaledVector(side, -0.003 * hs), v(0.022 * hs, 0.038 * hs, 0.04 * hs), 0.02 * u, handW, a.wb, [side, dir, fwd]);
    cone(a.wr.clone().addScaledVector(dir, 0.03 * hs).addScaledVector(fwd, 0.022 * hs).addScaledVector(side, -0.008 * hs), a.wr.clone().addScaledVector(dir, 0.075 * hs).addScaledVector(fwd, 0.036 * hs).addScaledVector(side, -0.012 * hs), 0.017 * hs, 0.012 * hs, 0.012 * u, handW, a.wb);
  }
  // 脚（腿・ふくらはぎ・足首・足）
  const legs = [
    { sx: 1, hip: J.hipL, kn: J.knL, an: J.anL, to: J.toL, ul: I.ulL, ll: I.llL, ft: I.ftL, tb: I.toL },
    { sx: -1, hip: J.hipR, kn: J.knR, an: J.anR, to: J.toR, ul: I.ulR, ll: I.llR, ft: I.ftR, tb: I.toR },
  ];
  for (const l of legs) {
    const top = l.hip.clone().add(v(l.sx * 0.008 * u, 0.02 * u, 0));
    const TW = LW * (b.trousers ?? 1);
    cone(top, l.kn, 0.078 * TW, 0.05 * TW, 0.045 * u, along(top.clone().add(v(0, 0.08 * u, 0)), l.kn, I.hips, l.ul, 0, 0.3), l.ul);
    // 腿の前の膨らみ
    ell(l.hip.clone().lerp(l.kn, 0.42).add(v(0, 0, 0.012 * u)), v(0.058 * TW, 0.14 * u, 0.06 * TW), 0.04 * u, one(l.ul), l.ul);
    // ふくらんだズボンのすそ（膝の下に、ゆるく垂れた布の膨らみ）
    if ((b.trousers ?? 1) > 1.05) ell(l.kn.clone().lerp(l.an, 0.05), v(0.056 * TW, 0.08 * u, 0.058 * TW), 0.04 * u, along(l.hip, l.an, l.ul, l.ll, 0.5, 0.65), l.ll);
    // とてもふくらんだズボン（膝の上下で大きくたるみ、すねで巻き布に絞られる）
    if ((b.trousers ?? 1) > 1.4) {
      ell(l.hip.clone().lerp(l.kn, 0.75).add(v(l.sx * 0.006 * u, 0, 0.004 * u)), v(0.062 * TW, 0.12 * u, 0.064 * TW), 0.05 * u, along(l.hip, l.an, l.ul, l.ll, 0.4, 0.55), l.ul);
      ell(l.kn.clone().lerp(l.an, 0.12).add(v(l.sx * 0.004 * u, 0, 0)), v(0.058 * TW, 0.07 * u, 0.06 * TW), 0.04 * u, along(l.hip, l.an, l.ul, l.ll, 0.5, 0.65), l.ll);
    }
    cone(l.kn, l.an, 0.049 * LW, 0.032 * LW, 0.02 * u, one(l.ll), l.ll);
    // ふくらはぎ（後ろに膨らむ）
    ell(l.kn.clone().lerp(l.an, 0.3).add(v(0, 0, -0.012 * u)), v(0.048 * LW, 0.11 * u, 0.052 * LW), 0.035 * u, one(l.ll), l.ll);
    // 足（かかとからつま先まで。底は平ら）
    const fs = (b.foot ?? 1) * u;
    const footW: BoneWeights = (p) => {
      const t = Math.min(1, Math.max(0, (p.z - (l.to.z - 0.02 * fs)) / (0.05 * fs)));
      return [
        [l.ft, 1 - t],
        [l.tb, t],
      ];
    };
    const fc = v(l.an.x, 0.036 * fs, (l.an.z + l.to.z) / 2 + 0.02 * fs);
    const footD = (x: number, y: number, z: number) => smax(ellipsoid(fc, v(0.05 * fs, 0.052 * fs, 0.12 * fs))(x, y, z), -y, 0.01 * u);
    add(footD, 0.03 * u, fc, 0.13 * fs, footW, l.ft);
  }

  /** 表面の点の骨と重さ（近い部品ほど重く。いちばん近い部品の、隣の骨だけ） */
  const SIGMA = 0.018 * u;
  const weightsAt = (p: THREE.Vector3): [number, number][] => {
    let best = 1e9;
    let group = I.hips;
    const ds = body.prims.map((pr) => {
      const d = pr.d(p.x, p.y, p.z);
      if (d < best) {
        best = d;
        group = pr.group;
      }
      return d;
    });
    const allowed = new Set(NEAR[group] ?? [group]);
    const acc = new Map<number, number>();
    body.prims.forEach((pr, i) => {
      const w = Math.exp(-(ds[i]! - best) / SIGMA);
      if (w < 0.01) return;
      for (const [bIdx, bw] of pr.bones(p)) {
        if (!allowed.has(bIdx)) continue;
        acc.set(bIdx, (acc.get(bIdx) ?? 0) + w * bw);
      }
    });
    return [...acc.entries()];
  };

  // ---- 体の色（服を体に塗る） ----
  const C = {
    skin: tone(look.skin),
    shirt: tone(look.shirt),
    pants: tone(look.pants),
    gloves: tone(look.gloves ?? look.skin),
    boots: tone(look.boots ?? look.pants),
    cuff: tone(look.cuff ?? look.boots ?? look.pants),
    hair: tone(look.hair.color),
    eye: tone(look.eye ?? 0x2a211c),
    mouth: tone(0xb07a6a),
    capeUnder: tone(look.capelet?.color ?? look.shirt ?? look.skin).multiplyScalar(0.78),
    legGap: tone(look.legs?.wraps ?? look.skin),
    lash: tone(look.eye ?? 0x2a211c).multiplyScalar(0.6),
    brow: tone(look.hair.color).multiplyScalar(0.85),
    blush: tone(look.skin).lerp(tone(0xe08a80), 0.35),
    vCollar: tone(look.vCollar ?? look.shirt),
    vest: tone(look.vest ?? look.shirt),
  };
  const legBoot = look.legs?.bootTop ?? -0.08;
  const legPantsEnd = look.legs?.pantsEnd ?? legBoot;
  const bodyColor = (p: THREE.Vector3, w: readonly (readonly [number, number])[]): THREE.Color => {
    const wOf = (...ids: number[]) => w.reduce((s, [i, x]) => s + (ids.includes(i) ? x : 0), 0);
    const tot = w.reduce((s, x) => s + x[1], 0) || 1;
    const head = wOf(I.head) / tot;
    const hand = wOf(I.wrL, I.wrR, I.hdL, I.hdR) / tot;
    if (look.nude) {
      // 体だけ: 肌の色に、腰だけ短い下着を塗る
      if (p.y < F.hipY + 0.07 * u && p.y > F.hipY - 0.1 * u && wOf(I.hips, I.ulL, I.ulR) / tot > 0.5) return C.pants;
      return C.skin;
    }
    // 肩より上は首の回りだけ肌（肩の上の盛り上がりは服の色。肩掛けの縁から覗いても肌の点に見えないように）
    if (head > 0.55 || (p.y > F.shTop + 0.005 * u && Math.hypot(p.x, p.z) < 0.075 * u * (look.body.neckWidth ?? 1))) return C.skin;
    if (hand > 0.5) return C.gloves;
    // 長い胴着は肩の上まで覆う（胴着の筒の上の縁から首の付け根まで胴着の色。肩の丸み（腕の付け根）はシャツのまま。肩当てのように見えないように）
    if (look.vestShape?.length && look.vest !== undefined && p.y > F.shY + 0.0 * u) {
      const arm = wOf(I.uaL, I.uaR, I.laL, I.laR) / tot;
      const ang = Math.abs(Math.atan2(p.x, p.z));
      const openTop = 0.5 + 0.22 * (look.vestShape.open ?? 0);
      const neck = Math.hypot(p.x, p.z) < 0.044 * u * (look.body.neckWidth ?? 1);
      if (arm < 0.2 && ang > openTop && !neck) return C.vest!;
    }
    for (const a of arms) {
      if (Math.sign(p.x) !== a.sx) continue;
      const t = segT(p, a.el, a.wr);
      const dd = p.distanceTo(a.el.clone().lerp(a.wr, t));
      // 袖をまくった腕: 肘の少し下から先は肌
      if (look.sleeves === 'rolled' && dd < 0.075 * u && t > 0.06 && t > 0) {
        const raw = p.clone().sub(a.el).dot(a.wr.clone().sub(a.el)) / a.wr.distanceToSquared(a.el);
        if (raw > 0.3) return look.gloves !== undefined && t > 0.5 ? C.gloves : C.skin;
      }
      // 前腕の手首寄り（手袋）
      if (look.gloves !== undefined && dd < 0.06 * u && t > 0.5) return C.gloves;
    }
    // 脚: 膝 0 から足首 1 までの割合で、ズボン・肌（か巻き布）・長靴に塗り分ける
    for (const l of legs) {
      if (Math.sign(p.x) !== l.sx && Math.abs(p.x) > 0.01) continue;
      if (wOf(l.ll, l.ft, l.tb, l.ul) / tot <= 0.5) continue;
      const f = (l.kn.y - p.y) / (l.kn.y - l.an.y);
      if (f >= legBoot) return C.boots;
      if (f >= legPantsEnd) return C.legGap;
    }
    if (p.y < F.hipY + 0.06 * u) return C.pants;
    // 着物の合わせ（V の襟）: 首の前に、縁の色の2本の線と、その内の肌
    if (look.vCollar !== undefined && p.z > 0 && p.y > F.shY - 0.13 * u) {
      const k = Math.min(1, (p.y - (F.shY - 0.13 * u)) / (0.18 * u));
      const x0 = k * 0.075 * u;
      const ax = Math.abs(p.x);
      if (Math.abs(ax - x0) < 0.014 * u) return C.vCollar;
      if (ax < x0) return C.skin;
    }
    // 肩掛けに隠れる所（肩の上と、前の開き以外）は、肩掛けと同じ色（布の隙間から上着の色が覗いて、白いぎざぎざに見えないように）
    if (look.capelet && p.y > F.shY - 0.05 * u && Math.abs(Math.atan2(p.x, p.z)) > 1.0) return C.capeUnder!;
    return C.shirt;
  };

  const COVERED = new Set([I.hips, I.spine, I.chest, I.uaL, I.uaR, I.ulL, I.ulR]);
  const out = new Builder();
  const tmpN = new THREE.Vector3();
  const tmpP = new THREE.Vector3();
  // 箱の横幅は、腕と手の外側まで入れる（肩の広い人で、手の外側が箱の外に切れて穴にならないように）
  const reach = Math.max(0.36 * u, ...[J.shL!, J.elL!, J.wrL!].map((j) => Math.abs(j.x))) + 0.1 * u * Math.max(1, b.hand ?? 1, (b.armWidth ?? 1) * 0.8);
  const bodyMin = v(-reach - 0.05, -0.02, -0.2 * u - 0.1);
  const bodyMax = v(reach + 0.05, H + 0.02, 0.24 * u + 0.08);
  const step = 0.017 * Math.max(1, u * 0.95);
  const surf = surfaceNets(body, bodyMin, bodyMax, step);
  const base = out.count;
  for (let i = 0; i < surf.positions.length; i += 3) {
    tmpP.set(surf.positions[i]!, surf.positions[i + 1]!, surf.positions[i + 2]!);
    body.normal(tmpP.x, tmpP.y, tmpP.z, tmpN);
    const w = weightsAt(tmpP);
    // 外套の中に隠れる所（胴・上腕・腿）は輪郭線を付けない（体の輪郭線が布を突き抜けて、点々に見えないように）
    const main = w.reduce((m, x) => (x[1] > m[1] ? x : m), [0, -1] as [number, number])[0];
    const covered = !!look.coat && !look.nude && COVERED.has(main) && tmpP.y < F.shTop;
    out.vertex(tmpP, tmpN, bodyColor(tmpP, w), w, covered ? 0 : 1);
  }
  for (const i of surf.indices) out.idx.push(base + i);

  // ---- 顔（目と眉。顔の面に沿わせた、厚みのない形。輪郭線は付けない） ----
  const headOnly = new Field();
  for (const pr of body.prims) if (pr.group === I.head) headOnly.add(pr);
  /** 顔の前から、頭の表面へ当てる（x・y の位置の、表面の z） */
  const faceZ = (x: number, y: number): number => {
    let z = hc.z + 0.6 * hh;
    for (let i = 0; i < 40; i++) {
      const d = headOnly.dist(x, y, z);
      if (d < 1e-4) break;
      z -= Math.max(d, 1e-4);
    }
    return z;
  };
  const decal = (shape: readonly [number, number][], color: THREE.Color, lift: number) => {
    // 平らな多角形（扇）。中心と輪の点を、表面に当てて少し浮かせる
    const cx = shape.reduce((s, q) => s + q[0], 0) / shape.length;
    const cy = shape.reduce((s, q) => s + q[1], 0) / shape.length;
    const put = (x: number, y: number) => {
      const z = faceZ(x, y);
      headOnly.normal(x, y, z, tmpN);
      tmpP.set(x, y, z).addScaledVector(tmpN, lift);
      return out.vertex(tmpP, tmpN, color, [[I.head, 1]], 0);
    };
    const c0 = put(cx, cy);
    const ring = shape.map(([x, y]) => put(x, y));
    for (let i = 0; i < ring.length; i++) out.tri(c0, ring[i]!, ring[(i + 1) % ring.length]!);
  };
  const ellipseShape = (cx: number, cy: number, rx: number, ry: number, n = 14, tilt = 0): [number, number][] =>
    [...Array(n).keys()].map((i) => {
      const a = (i / n) * Math.PI * 2;
      const x = Math.cos(a) * rx;
      const y = Math.sin(a) * ry;
      return [cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt)];
    });
  const eyeY = F.chinY + 0.4 * hh;
  const face = look.face ?? {};
  const brow = face.brows ?? 1;
  for (const sx of [1, -1]) {
    const ex = sx * 0.145 * hh;
    if (face.eyes === 'large') {
      // 大きく丸い目（瞳の色）・上のまぶたとまつ毛（目じりに短く跳ねる）・大きな光
      decal(ellipseShape(ex, eyeY - 0.006 * hh, 0.056 * hh, 0.056 * hh, 18, 0), C.eye, 0.003 * u);
      decal(ellipseShape(ex + sx * 0.006 * hh, eyeY + 0.046 * hh, 0.07 * hh, 0.01 * hh, 12, sx * 0.08), C.lash, 0.0035 * u);
      decal(ellipseShape(ex + sx * 0.07 * hh, eyeY + 0.05 * hh, 0.018 * hh, 0.007 * hh, 8, sx * 0.6), C.lash, 0.0035 * u);
      decal(ellipseShape(ex + sx * 0.02 * hh, eyeY + 0.014 * hh, 0.017 * hh, 0.017 * hh, 10, 0), tone(0xf4ece0), 0.0045 * u);
      decal(ellipseShape(ex - sx * 0.018 * hh, eyeY - 0.026 * hh, 0.008 * hh, 0.008 * hh, 8, 0), tone(0xf4ece0), 0.0045 * u);
    } else if (face.eyes === 'soft') {
      // 柔らかく細めた目（上の縁が丸く、下が平ら。ほほえむ目）
      decal(ellipseShape(ex, eyeY, 0.05 * hh, 0.028 * hh, 16, 0), C.eye, 0.003 * u);
      decal(ellipseShape(ex + sx * 0.004 * hh, eyeY + 0.026 * hh, 0.064 * hh, 0.009 * hh, 12, sx * -0.06), C.lash, 0.0035 * u);
      decal(ellipseShape(ex + sx * 0.014 * hh, eyeY + 0.008 * hh, 0.01 * hh, 0.01 * hh, 8, 0), tone(0xf4ece0), 0.0045 * u);
    } else if (face.eyes === 'narrow') {
      // 細く鋭い目（大人の男。上のまぶたは太め）
      decal(ellipseShape(ex, eyeY, 0.05 * hh, 0.026 * hh, 16, 0), C.eye, 0.003 * u);
      decal(ellipseShape(ex + sx * 0.006 * hh, eyeY + 0.026 * hh, 0.064 * hh, 0.01 * hh, 12, sx * 0.04), C.lash, 0.0035 * u);
      decal(ellipseShape(ex + sx * 0.014 * hh, eyeY + 0.006 * hh, 0.009 * hh, 0.009 * hh, 8, 0), tone(0xf4ece0), 0.0045 * u);
    } else {
      // 小さく横長の目（下の縁が少し丸い）と、上のまぶたの線
      decal(ellipseShape(ex, eyeY, 0.05 * hh, 0.036 * hh, 16, 0), C.eye, 0.003 * u);
      // 上のまぶたの線は、目の上の縁に細く載せ、目じりを少し上げる（重く垂れると眠そうに見えるため）
      decal(ellipseShape(ex + sx * 0.006 * hh, eyeY + 0.034 * hh, 0.062 * hh, 0.007 * hh, 12, sx * 0.1), C.eye, 0.0035 * u);
      decal(ellipseShape(ex + sx * 0.016 * hh, eyeY + 0.012 * hh, 0.012 * hh, 0.012 * hh, 8, 0), tone(0xf4ece0), 0.0045 * u);
    }
    // 眉（細く、まっすぐ。太さは人物ごと）
    const by = (face.eyes === 'large' ? 0.125 : 0.105) - 0.03 * (face.browLow ?? 0);
    // 低い眉は、目じりへ少し下がる（きつく見えないように。大人の男の落ち着いた眉）
    const bt = (face.browLow ?? 0) > 0 ? sx * -0.12 : sx * 0.08;
    decal(ellipseShape(ex + sx * 0.008 * hh, eyeY + by * hh, 0.064 * hh, 0.0095 * hh * brow, 12, bt), C.brow, 0.003 * u);
    // 頬の赤み
    if (face.blush) decal(ellipseShape(sx * 0.2 * hh, eyeY - 0.1 * hh, 0.05 * hh, 0.022 * hh, 14, 0), C.blush, 0.0025 * u);
  }
  // 口（短い線。ほほえむ時は、両端を少し上げた2本の線）
  const my = F.chinY + 0.17 * hh;
  if (face.smile) {
    for (const sx of [1, -1]) decal(ellipseShape(sx * 0.02 * hh, my + 0.003 * hh, 0.024 * hh, 0.0055 * hh, 10, sx * 0.28), C.mouth, 0.002 * u);
  } else decal(ellipseShape(0, my, 0.032 * hh, 0.0055 * hh, 10, 0), C.mouth, 0.002 * u);

  // ---- 髪 ----
  hairParts(look, out, hc, hh, I.head, body);

  // ---- 服 ----
  if (!look.nude) {
    const fieldOf = (groups: readonly number[]) => {
      const f = new Field();
      for (const pr of body.prims) if (groups.includes(pr.group)) f.add(pr);
      return f;
    };
    const torso = fieldOf([I.hips, I.spine, I.chest, I.ulL, I.ulR]);
    const parts = new Map<number, Field>();
    const part = (g: number) => parts.get(g) ?? parts.set(g, fieldOf([g])).get(g)!;
    const ctx: ClothCtx = { out, F, J, I, body, torso, part, weightsAt, u, C };
    clothes(look, ctx);
  }

  const geometry = out.geometry();
  // 骨の重さの合計が 0 の点は無い（どの点も近い部品がある）
  return {
    geometry,
    headPivot: F.headPivotY,
    headTop: H + 0.06 * hh,
    modelHeight: H + 0.06 * hh,
    legScale: F.legScale,
  };
}

// ---- 髪 ----

function hairParts(look: DollLook, out: Builder, hc: THREE.Vector3, hh: number, headBone: number, body: Field): void {
  const cap = new Field();
  const locks = new Field();
  const one: BoneWeights = () => [[headBone, 1]];
  const at = (x: number, y: number, z: number) => hc.clone().add(v(x * hh, y * hh, z * hh));
  let target = cap;
  const addP = (d: Prim['d'], k: number, c: THREE.Vector3, r: number) => target.add({ d, k, c, r, bones: one, group: headBone });
  const blob = (c: THREE.Vector3, r: THREE.Vector3, k: number, basis?: [THREE.Vector3, THREE.Vector3, THREE.Vector3]) =>
    addP(ellipsoid(c, r, basis), k, c, Math.max(r.x, r.y, r.z));
  const lock = (a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, k: number) =>
    addP(roundCone(a, b, ra * hh, rb * hh), k * hh, a.clone().add(b).multiplyScalar(0.5), a.distanceTo(b) / 2 + Math.max(ra, rb) * hh);
  const style = look.hair.style;
  /** 小さな飾り（結い紐・髪留め）。髪とは別の色の、小さな形 */
  const trinkets: { f: Field; color: THREE.Color }[] = [];
  const trinket = (color: number) => {
    const f = new Field();
    trinkets.push({ f, color: tone(color) });
    return f;
  };
  const faceCutOf = (top: number) => {
    // 顔の前を引く玉（top は生え際の高さ。頭の中心から、頭の高さの割合で）
    const ry = top + 0.32;
    const fc = ellipsoid(at(0, -0.32, 0.44), v(0.36 * hh, ry * hh, 0.42 * hh));
    cap.cuts.push({ d: (x, y, z) => fc(x, y, z), k: 0.04 * hh });
  };
  const neckCut = (lift = 0.18) => {
    const d = (_x: number, y: number, z: number) => smax(y - (hc.y - lift * hh), hc.z - 0.22 * hh - z, 0.05 * hh);
    cap.cuts.push({ d, k: 0.05 * hh });
  };
  if (style === 'yuna') {
    // ユナ: 黒い髪。横へ流れる前髪（眉の上まで）、顔の横に下りる房、耳の後ろの低い位置で結んだ短い二つ結び。左の前髪の横に真鍮の髪留め
    blob(at(0, 0.03, -0.03), v(0.45 * hh, 0.45 * hh, 0.46 * hh), 0.1 * hh);
    blob(at(0, 0.08, -0.12), v(0.37 * hh, 0.31 * hh, 0.35 * hh), 0.14 * hh);
    lock(at(0.02, 0.34, -0.1), at(0.1, 0.44, -0.24), 0.13, 0.05, 0.15);
    faceCutOf(0.18);
    neckCut(0.12);
    target = locks;
    lock(at(0.2, 0.36, 0.22), at(0.3, 0.1, 0.39), 0.11, 0.025, 0.06);
    lock(at(0.06, 0.38, 0.27), at(0.02, 0.06, 0.45), 0.12, 0.025, 0.06);
    lock(at(-0.06, 0.38, 0.27), at(-0.16, 0.05, 0.44), 0.12, 0.025, 0.06);
    lock(at(-0.2, 0.36, 0.22), at(-0.32, 0.04, 0.38), 0.11, 0.025, 0.06);
    // 顔の横に下りる房（あごの少し上まで）
    for (const sx of [1, -1]) lock(at(sx * 0.36, 0.12, 0.16), at(sx * 0.38, -0.28, 0.2), 0.09, 0.03, 0.08);
    for (const sx of [1, -1]) blob(at(sx * 0.37, -0.04, -0.12), v(0.12 * hh, 0.22 * hh, 0.2 * hh), 0.1 * hh);
    blob(at(0, -0.1, -0.3), v(0.33 * hh, 0.22 * hh, 0.15 * hh), 0.1 * hh);
    // 二つ結び（耳の後ろの低い所で結び、肩の外へ短く跳ねる）と結い紐
    const ties = trinket(look.hair.accent ?? 0x5e4436);
    for (const sx of [1, -1]) {
      const tie = at(sx * 0.3, -0.36, -0.36);
      lock(at(sx * 0.24, -0.2, -0.34), tie, 0.09, 0.07, 0.08);
      lock(tie, at(sx * 0.4, -0.58, -0.34), 0.08, 0.035, 0.05);
      lock(at(sx * 0.38, -0.52, -0.34), at(sx * 0.46, -0.66, -0.3), 0.045, 0.015, 0.04);
      ties.add({ d: ellipsoid(tie, v(0.065 * hh, 0.05 * hh, 0.065 * hh)), k: 0, c: tie, r: 0.07 * hh, bones: one, group: headBone });
    }
    // 髪留め（左の前髪の横。平たい真鍮の輪）
    const pin = trinket(0xb08a4a);
    const pc = at(0.3, 0.3, 0.3);
    const ring = (x: number, y: number, z: number) => {
      const px = x - pc.x;
      const py = y - pc.y;
      const pz = z - pc.z;
      const q = Math.hypot(px * 0.8 + pz * 0.6, py) - 0.055 * hh;
      return Math.hypot(q, -px * 0.6 + pz * 0.8) - 0.018 * hh;
    };
    pin.add({ d: ring, k: 0, c: pc, r: 0.09 * hh, bones: one, group: headBone });
  } else if (style === 'mother') {
    // 母: 灰の混じった茶の髪。額を見せて後ろへ流し、うなじの横に大きなまとめ髪。右の額の横にほつれ毛
    blob(at(0, 0.04, -0.04), v(0.445 * hh, 0.46 * hh, 0.47 * hh), 0.1 * hh);
    blob(at(0, 0.04, -0.15), v(0.4 * hh, 0.36 * hh, 0.36 * hh), 0.14 * hh);
    // 横へ流れる波（分け目は左寄り）
    lock(at(0.12, 0.42, 0.18), at(-0.2, 0.36, 0.02), 0.11, 0.08, 0.12);
    lock(at(-0.2, 0.3, 0.2), at(-0.36, 0.08, -0.02), 0.1, 0.08, 0.12);
    lock(at(0.26, 0.3, 0.2), at(0.38, 0.06, -0.04), 0.1, 0.08, 0.12);
    faceCutOf(0.3);
    neckCut(0.2);
    target = locks;
    for (const sx of [1, -1]) blob(at(sx * 0.37, 0.0, -0.08), v(0.12 * hh, 0.2 * hh, 0.22 * hh), 0.1 * hh);
    // まとめ髪（うなじの左寄りに、大きく丸く）
    blob(at(0.1, -0.2, -0.52), v(0.2 * hh, 0.17 * hh, 0.15 * hh), 0.06 * hh);
    blob(at(-0.05, -0.16, -0.5), v(0.16 * hh, 0.14 * hh, 0.13 * hh), 0.06 * hh);
    // ほつれ毛（右の額の横から頬へ、ゆるく曲がる）
    lock(at(-0.3, 0.26, 0.24), at(-0.38, 0.02, 0.28), 0.045, 0.03, 0.03);
    lock(at(-0.38, 0.02, 0.28), at(-0.34, -0.2, 0.3), 0.03, 0.02, 0.03);
  } else if (style === 'father') {
    // 父: 灰の短い髪（無造作に後ろへ流した毛先が、てっぺんで少し跳ねる）と、もみあげから続く短いひげ・口ひげ
    blob(at(0, 0.03, -0.03), v(0.41 * hh, 0.43 * hh, 0.44 * hh), 0.08 * hh);
    // 短い毛先を前から後ろへ寝かせ、高さと向きを少しずつ変えて重ねる（そろえると冠に見えるため）
    for (const [x, y, z, dx, dy, dz, r] of [
      [0.16, 0.34, 0.2, 0.08, 0.12, -0.12, 0.12],
      [-0.12, 0.35, 0.18, -0.07, 0.13, -0.1, 0.12],
      [0.02, 0.38, 0.08, 0.03, 0.12, -0.18, 0.13],
      [0.24, 0.26, 0.02, 0.12, 0.08, -0.16, 0.11],
      [-0.24, 0.27, 0.0, -0.12, 0.09, -0.16, 0.11],
      [0.05, 0.3, -0.22, 0.04, 0.06, -0.18, 0.12],
    ] as const)
      lock(at(x, y, z), at(x + dx, y + dy, z + dz), r, 0.035, 0.08);
    faceCutOf(0.24);
    neckCut(0.24);
    // 横は短く刈る（耳の上まで。耳の前・下を覆わないように）
    cap.cuts.push({ d: (_x, y, z) => smax(y - (hc.y + 0.0 * hh), hc.z - 0.2 * hh - z, 0.06 * hh), k: 0.05 * hh });
    target = locks;
    // 前髪は短く、額の上で後ろへ跳ね上がる（額は見せる）
    lock(at(0.08, 0.3, 0.3), at(0.17, 0.44, 0.3), 0.08, 0.025, 0.05);
    lock(at(-0.1, 0.3, 0.29), at(-0.2, 0.44, 0.28), 0.08, 0.025, 0.05);
    lock(at(-0.02, 0.32, 0.31), at(-0.03, 0.47, 0.24), 0.07, 0.022, 0.05);
    // もみあげ（耳の前に下りる。下はひげへ続く）
    for (const sx of [1, -1]) lock(at(sx * 0.37, 0.1, 0.12), at(sx * 0.36, -0.12, 0.15), 0.07, 0.06, 0.05);
    blob(at(0, -0.06, -0.3), v(0.3 * hh, 0.18 * hh, 0.14 * hh), 0.08 * hh);
    if (look.face?.beard) {
      // ひげ（髪より暗い色の別の塊）: もみあげの下から頬の下・あごを覆い、口の所を引く。口ひげは口の上
      const hairC = new THREE.Color(look.hair.color);
      const bf = trinket(look.face.beardColor ?? hairC.multiplyScalar(0.72).getHex());
      // 顔の面（体の形）を一回り厚くした殻を、頬の下・あごだけ残す
      const jc = at(0, -0.36, 0.1);
      const mouth = ellipsoid(at(0, -0.39, 0.37), v(0.075 * hh, 0.026 * hh, 0.12 * hh));
      const cheekCut = ellipsoid(at(0, -0.12, 0.44), v(0.29 * hh, 0.23 * hh, 0.26 * hh));
      const beard = (x: number, y: number, z: number) => {
        let d = body.dist(x, y, z) - 0.008 * hh;
        // 上は、横ではもみあげの下まで、前ほど低く（頬を覆わず、口の周りとあごの線だけ。短く刈ったひげ）
        d = smax(d, y - (hc.y - 0.16 * hh - 1.4 * Math.max(0, z - hc.z - 0.06 * hh)), 0.025 * hh);
        d = smax(d, hc.y - 0.6 * hh - y, 0.02 * hh); // 下はあご先まで（あごの下・首は覆わない）
        d = smax(d, hc.z + 0.06 * hh - z, 0.05 * hh); // 耳から後ろは覆わない
        d = smax(d, -cheekCut(x, y, z), 0.04 * hh);
        return smax(d, -mouth(x, y, z), 0.01 * hh);
      };
      bf.add({ d: beard, k: 0.02 * hh, c: jc, r: 0.45 * hh, bones: one, group: headBone });
      // 口ひげ
      for (const sx of [1, -1]) {
        const a = at(sx * 0.1, -0.365, 0.33);
        const b2 = at(0, -0.345, 0.37);
        bf.add({ d: roundCone(a, b2, 0.03 * hh, 0.024 * hh), k: 0.02 * hh, c: a.clone().lerp(b2, 0.5), r: 0.1 * hh, bones: one, group: headBone });
      }
    }
  } else {
    // 頭を覆う殻（頭蓋より一回り大きい。後ろの膨らみは控えめ）。生え際から下の顔の前と、首の前を引く
    blob(at(0, 0.03, -0.03), v(0.45 * hh, 0.45 * hh, 0.46 * hh), 0.1 * hh);
    blob(at(0, 0.1, -0.12), v(0.37 * hh, 0.31 * hh, 0.35 * hh), 0.14 * hh);
    // 跳ねる毛先（てっぺんと後ろに、大きくゆるい塊を少しだけ。つなぎ目がくぼみに見えないよう、大きくなめらかにつなぐ）
    lock(at(0.04, 0.34, -0.06), at(0.15, 0.46, -0.17), 0.14, 0.05, 0.15);
    lock(at(-0.1, 0.32, -0.16), at(-0.2, 0.42, -0.32), 0.13, 0.05, 0.15);
    lock(at(0.0, 0.2, -0.32), at(0.05, 0.18, -0.5), 0.14, 0.06, 0.15);
    const faceCut = ellipsoid(at(0, -0.32, 0.44), v(0.36 * hh, 0.5 * hh, 0.42 * hh));
    cap.cuts.push({ d: (x, y, z) => faceCut(x, y, z), k: 0.04 * hh });
    const neckCut = (_x: number, y: number, z: number) => smax(y - (hc.y - 0.18 * hh), hc.z - 0.22 * hh - z, 0.05 * hh);
    cap.cuts.push({ d: neckCut, k: 0.05 * hh });
    target = locks;
    // 横へ跳ねる毛先
    lock(at(0.3, 0.2, 0.04), at(0.47, 0.12, -0.02), 0.13, 0.05, 0.12);
    lock(at(-0.3, 0.22, 0.02), at(-0.48, 0.15, -0.06), 0.13, 0.05, 0.12);
    // 前髪（額を覆う。分け目は右寄りで、房は左へ流れる。いちばん長い房は眉の上まで。見下ろすカメラで目が隠れない長さ）
    lock(at(0.18, 0.36, 0.24), at(0.28, 0.1, 0.4), 0.11, 0.025, 0.06);
    lock(at(0.06, 0.38, 0.27), at(0.04, 0.06, 0.45), 0.12, 0.025, 0.06);
    lock(at(-0.06, 0.38, 0.27), at(-0.15, 0.03, 0.45), 0.12, 0.025, 0.06);
    lock(at(-0.18, 0.36, 0.22), at(-0.3, 0.05, 0.4), 0.11, 0.025, 0.06);
    // もみあげ（耳の前に下りる）
    for (const sx of [1, -1]) lock(at(sx * 0.37, 0.1, 0.14), at(sx * 0.4, -0.24, 0.14), 0.09, 0.04, 0.08);
    // 耳の上と後ろを覆う横の髪（耳の上半分にかかる。1つのなめらかな塊）
    for (const sx of [1, -1]) blob(at(sx * 0.38, -0.04, -0.12), v(0.12 * hh, 0.22 * hh, 0.2 * hh), 0.1 * hh);
    // えり足（後ろの下を1つの塊で覆い、うなじに2つのゆるい先を出す）
    blob(at(0, -0.12, -0.32), v(0.33 * hh, 0.24 * hh, 0.15 * hh), 0.1 * hh);
    lock(at(0.12, -0.15, -0.35), at(0.14, -0.4, -0.33), 0.11, 0.05, 0.1);
    lock(at(-0.12, -0.15, -0.35), at(-0.13, -0.38, -0.32), 0.11, 0.05, 0.1);
  }
  const f = new Union(cap, locks, 0.1 * hh);
  const min = at(-0.75, -0.6, -0.8);
  const max = at(0.75, 0.75, 0.7);
  const s = surfaceNets(f, min, max, 0.014 * Math.max(1, hh / 0.5));
  const color = tone(look.hair.color);
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const base = out.count;
  for (let i = 0; i < s.positions.length; i += 3) {
    p.set(s.positions[i]!, s.positions[i + 1]!, s.positions[i + 2]!);
    f.normal(p.x, p.y, p.z, n);
    out.vertex(p, n, color, [[headBone, 1]]);
  }
  for (const i of s.indices) out.idx.push(base + i);
  for (const t of trinkets) {
    const ts = surfaceNets(t.f, min, max, 0.008 * Math.max(1, hh / 0.5));
    const tb = out.count;
    for (let i = 0; i < ts.positions.length; i += 3) {
      p.set(ts.positions[i]!, ts.positions[i + 1]!, ts.positions[i + 2]!);
      t.f.normal(p.x, p.y, p.z, n);
      out.vertex(p, n, t.color, [[headBone, 1]]);
    }
    for (const i of ts.indices) out.idx.push(tb + i);
  }
}

// ---- 服（厚みと縁のある布） ----

interface ClothCtx {
  readonly out: Builder;
  readonly F: DollFrame;
  readonly J: Readonly<Record<string, THREE.Vector3>>;
  readonly I: Readonly<Record<string, number>>;
  readonly body: Field;
  /** 胴と腿だけ（外套・帯を、腕に掛けずに胴へ沿わせるため） */
  readonly torso: Field;
  /** 部品の骨ごとの形（袖口・長靴の折り返しを、その腕や脚だけに沿わせるため） */
  readonly part: (group: number) => Field;
  readonly weightsAt: (p: THREE.Vector3) => [number, number][];
  readonly u: number;
  readonly C: Readonly<Record<string, THREE.Color>>;
  /** 上着のすその外の面（高さ・向きで。上に重ねる布は、これより外に置く） */
  over?: (y: number, a: number) => number;
}

/** 体の表面までの、軸からの距離（ある高さ・ある向きで。外から中心へ探す） */
function surfaceRadius(f: Field, center: THREE.Vector3, dir: THREE.Vector3, maxR: number): number {
  let lo = 0;
  let hi = maxR;
  if (f.dist(center.x + dir.x * hi, center.y + dir.y * hi, center.z + dir.z * hi) < 0) return hi;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (f.dist(center.x + dir.x * mid, center.y + dir.y * mid, center.z + dir.z * mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * 布の筒（輪を縦に並べた形）。外の面と、厚みの分だけ内へ寄せた内の面、端の面（縁）を張る。
 * point(t, a) が外の面の点（t は上 0 から下 1、a は前 0 から回る角度）。開きは a の範囲（aFrom〜aTo）
 */
interface TubeSpec {
  readonly ts: readonly number[];
  readonly as: (t: number) => readonly number[];
  readonly point: (t: number, a: number) => THREE.Vector3;
  /** 内へ寄せる中心（t の高さの軸の点） */
  readonly axis: (t: number) => THREE.Vector3;
  readonly thick: number;
  /** 面の色（面の真ん中の t・a と、縁か） */
  readonly color: (t: number, a: number, rim: boolean) => THREE.Color;
  readonly weights: (p: THREE.Vector3, t: number, a: number) => readonly (readonly [number, number])[];
  /** 輪が一周する（開きが無い） */
  readonly closed?: boolean;
  /** 輪郭線を付けない（外套の中に隠れる布。輪郭線が外套を突き抜けないように） */
  readonly noOutline?: boolean;
}

function tube(ctx: ClothCtx, s: TubeSpec): void {
  const out = ctx.out;
  const rows = s.ts.map((t) => {
    const as = s.as(t);
    return as.map((a) => {
      const o = s.point(t, a);
      const c = s.axis(t);
      const inward = c.clone().sub(o);
      inward.y = 0;
      const len = inward.length();
      const i = len > 1e-6 ? o.clone().addScaledVector(inward, Math.min(s.thick, len * 0.5) / len) : o.clone();
      return { t, a, o, i };
    });
  });
  // 外の面の向き（隣の点から計る）
  const normalAt = (r: number, c: number): THREE.Vector3 => {
    const row = rows[r]!;
    const up = rows[Math.max(0, r - 1)]![Math.min(c, rows[Math.max(0, r - 1)]!.length - 1)]!.o;
    const dn = rows[Math.min(rows.length - 1, r + 1)]![Math.min(c, rows[Math.min(rows.length - 1, r + 1)]!.length - 1)]!.o;
    const lf = row[Math.max(0, c - 1)]!.o;
    const rt = row[Math.min(row.length - 1, c + 1)]!.o;
    const n = new THREE.Vector3().crossVectors(rt.clone().sub(lf), dn.clone().sub(up)).normalize();
    // 外向きにそろえる
    const outward = row[c]!.o.clone().sub(s.axis(row[c]!.t));
    if (n.dot(outward) < 0) n.negate();
    return n;
  };
  const quad = (p: THREE.Vector3[], n: THREE.Vector3[], color: THREE.Color, ws: (readonly (readonly [number, number])[])[], _flip: boolean) => {
    const ids = p.map((q, k) => out.vertex(q, n[k]!, color, ws[k]!, s.noOutline ? 0 : 1));
    // 面の向きを、点の向きにそろえる（表から見て反時計回り）
    const fn = new THREE.Vector3().crossVectors(p[1]!.clone().sub(p[0]!), p[2]!.clone().sub(p[0]!));
    const avg = n[0]!.clone().add(n[1]!).add(n[2]!).add(n[3]!);
    const flip = fn.dot(avg) < 0;
    if (flip) {
      out.tri(ids[0]!, ids[2]!, ids[1]!);
      out.tri(ids[0]!, ids[3]!, ids[2]!);
    } else {
      out.tri(ids[0]!, ids[1]!, ids[2]!);
      out.tri(ids[0]!, ids[2]!, ids[3]!);
    }
  };
  const W = rows.map((row) => row.map((q) => s.weights(q.o, q.t, q.a)));
  const N = rows.map((row, r) => row.map((_, c) => normalAt(r, c)));
  for (let r = 0; r < rows.length - 1; r++) {
    const A = rows[r]!;
    const B = rows[r + 1]!;
    const n = Math.min(A.length, B.length);
    const segs = s.closed ? n : n - 1;
    for (let c = 0; c < segs; c++) {
      const c1 = (c + 1) % n;
      const tm = (A[c]!.t + B[c]!.t) / 2;
      const am = (A[c]!.a + A[c1]!.a) / 2 + (s.closed && c1 === 0 ? Math.PI : 0);
      const col = s.color(tm, am, false);
      const ws = [W[r]![c]!, W[r]![c1]!, W[r + 1]![c1]!, W[r + 1]![c]!];
      // 外の面
      quad([A[c]!.o, A[c1]!.o, B[c1]!.o, B[c]!.o], [N[r]![c]!, N[r]![c1]!, N[r + 1]![c1]!, N[r + 1]![c]!], col, ws, false);
      // 内の面（向きは内へ）
      const inN = [N[r]![c]!, N[r]![c1]!, N[r + 1]![c1]!, N[r + 1]![c]!].map((x) => x.clone().negate());
      quad([A[c]!.i, A[c1]!.i, B[c1]!.i, B[c]!.i], inN, s.color(tm, am, false).clone().multiplyScalar(0.78), ws, true);
    }
  }
  // 縁（上と下の輪、開きの両端）
  const rim = (a: { o: THREE.Vector3; i: THREE.Vector3; t: number; a: number }, b: { o: THREE.Vector3; i: THREE.Vector3; t: number; a: number }, wa: readonly (readonly [number, number])[], wb: readonly (readonly [number, number])[], dir: THREE.Vector3, flip: boolean) => {
    const col = s.color((a.t + b.t) / 2, (a.a + b.a) / 2, true);
    quad([a.o, b.o, b.i, a.i], [dir, dir, dir, dir], col, [wa, wb, wb, wa], flip);
  };
  const last = rows.length - 1;
  for (const [r, dir, flip] of [
    [0, v(0, 1, 0), true],
    [last, v(0, -1, 0), false],
  ] as const) {
    const row = rows[r]!;
    const segs = s.closed ? row.length : row.length - 1;
    for (let c = 0; c < segs; c++) {
      const c1 = (c + 1) % row.length;
      rim(row[c]!, row[c1]!, W[r]![c]!, W[r]![c1]!, dir, flip);
    }
  }
  if (!s.closed) {
    for (let r = 0; r < last; r++) {
      const A = rows[r]!;
      const B = rows[r + 1]!;
      const e0 = N[r]![0]!.clone().cross(v(0, 1, 0)).normalize();
      rim(A[0]!, B[0]!, W[r]![0]!, W[r + 1]![0]!, e0, false);
      const ea = A.length - 1;
      const eb = B.length - 1;
      const e1 = N[r]![ea]!.clone().cross(v(0, -1, 0)).normalize();
      rim(A[ea]!, B[eb]!, W[r]![ea]!, W[r + 1]![eb]!, e1, true);
    }
  }
}

/** 0〜1 を n 等分した値（端の近くを細かくする時は extra を足す） */
const steps = (n: number, extra: readonly number[] = []) => [...new Set([...[...Array(n + 1).keys()].map((i) => i / n), ...extra])].sort((a, b) => a - b);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

function clothes(look: DollLook, ctx: ClothCtx): void {
  const { F, J, I, body, torso, u, C } = ctx;
  const trimBand = (dist: number, width: number) => dist < width;
  void F;
  // ---- 上着のすそ（帯の下から腿の上まで。前に切れ目） ----
  // 外套を着る時は帯の下から。着ない時は胸の下から垂らす（ゆったりした上着。くびれに沿わないように）
  const tTop = look.coat ? F.spineY - 0.08 * u : F.chestY - 0.03 * u;
  const tBot = F.hipY - 0.13 * u;
  /** 上着のすその外の面の、軸からの距離（高さ y・向き a で。上着の外に重ねる布のため。上着が無い所は 0） */
  const tunicR = (y: number, a: number) => {
    if (!look.tunic || y > tTop + 0.01 * u || y < tBot - 0.01 * u) return 0;
    const t = Math.min(1, Math.max(0, (tTop - y) / (tTop - tBot)));
    const c = v(0, y, -0.005 * u);
    const d = v(Math.sin(a), 0, Math.cos(a));
    let r = surfaceRadius(torso, c, d, 0.4 * u) + (0.012 + 0.03 * smooth(t)) * u;
    // 腰のいちばん広い所から下は、まっすぐ垂らす（布が尻の形に沿って、体の形がそのまま出ないように）
    const tw = look.coat ? 0.25 : 0.1;
    if (t > tw) {
      const cw = v(0, F.hipY + 0.01 * u, -0.005 * u);
      const k = smooth(Math.min(1, (t - tw) / 0.3));
      r = Math.max(r, lerp(r, surfaceRadius(torso, cw, d, 0.4 * u) + 0.02 * u, k) + 0.02 * u * smooth((t - tw) / (1 - tw)));
    }
    return r;
  };
  ctx.over = tunicR;
  if (look.tunic) {
    const axis = (t: number) => v(0, lerp(tTop, tBot, t), -0.005 * u);
    tube(ctx, {
      ts: steps(6),
      as: (t) => {
        const open = lerp(0.04, 0.16, t);
        return steps(28).map((k) => lerp(open, Math.PI * 2 - open, k));
      },
      axis,
      point: (t, a) => {
        const c = axis(t);
        return c.clone().addScaledVector(v(Math.sin(a), 0, Math.cos(a)), tunicR(c.y, a));
      },
      thick: 0.008 * u,
      noOutline: true,
      color: () => C.shirt!,
      weights: (p, t) => clothLegWeights(p, t, I, 0.2, 1),
    });
  }
  // ---- 外套（膝の下まで。前が開く。縁は白） ----
  if (look.coat) {
    const coat = tone(look.coat.color);
    const trim = tone(look.coat.trim);
    const top = F.shY - 0.07 * u;
    const bot = F.hipY - 0.5 * u;
    const axis = (t: number) => v(0, lerp(top, bot, t), lerp(-0.01, -0.03, t) * u);
    const ts = steps(18, [0.97, 0.988]);
    const openAt = (t: number) => lerp(0.42, 0.62, smooth(t));
    tube(ctx, {
      ts,
      as: (t) => {
        const o = openAt(t);
        const e = 0.07;
        return [...steps(36).map((k) => lerp(o + e, Math.PI * 2 - o - e, k)), o, o + e * 0.5, Math.PI * 2 - o, Math.PI * 2 - o - e * 0.5].sort((a, b) => a - b);
      },
      axis,
      point: (t, a) => {
        const c = axis(t);
        const d = v(Math.sin(a), 0, Math.cos(a));
        const r = surfaceRadius(torso, c, d, 0.5 * u);
        // 上は体に沿い、下へ広がる（脚が前後に出ても突き抜けないように）。後ろは少し多く広がる
        // t は胸（0）から裾（1）。腰（およそ 0.35）までは胴に沿わせ、そこから広げる
        const k = Math.max(0, (t - 0.3) / 0.7);
        const flare = 0.13 * Math.pow(k, 1.15) * (1 + 0.25 * Math.max(0, -Math.cos(a))) * u;
        return c.clone().addScaledVector(d, Math.max(r + 0.022 * u, t < 0.3 ? 0 : (0.12 + 0.02 * k) * u) + flare);
      },
      thick: 0.01 * u,
      color: (t, a, rim) => {
        const o = openAt(t);
        const fromEdge = Math.min(Math.abs(a - o), Math.abs(Math.PI * 2 - o - a));
        // 上の縁（肩掛けの下に隠れる）は布の色。白い縁が肩掛けから覗いて、ぎざぎざに見えないように
        if (rim && t < 0.05) return coat;
        if (rim || t > 0.97 || trimBand(fromEdge, 0.04)) return trim;
        return coat;
      },
      weights: (p, t, a) => (t < 0.3 ? torsoOnly(ctx.weightsAt(p), I) : clothLegWeights(p, (t - 0.3) / 0.7, I, 0.05, 0.8 * (0.62 - 0.38 * Math.cos(a)))),
    });
  }
  // ---- 帯（腰。前に金具） ----
  if (look.belt !== undefined) {
    const belt = tone(look.belt);
    const y0 = F.spineY - 0.035 * u;
    const y1 = F.spineY - 0.085 * u;
    const axis = (t: number) => v(0, lerp(y0, y1, t), 0);
    tube(ctx, {
      ts: steps(2),
      as: () => steps(24).map((k) => lerp(-1.3, 1.3, k)),
      axis,
      point: (t, a) => {
        const c = axis(t);
        const d = v(Math.sin(a), 0, Math.cos(a));
        return c.clone().addScaledVector(d, Math.max(surfaceRadius(torso, c, d, 0.4 * u) + 0.01 * u, tunicR(c.y, a) + 0.008 * u));
      },
      thick: 0.012 * u,
      noOutline: true,
      color: () => belt,
      weights: (p) => ctx.weightsAt(p),
    });
    box(ctx, v(0.015 * u, (y0 + y1) / 2, 0), v(0.03 * u, 0.04 * u, 0.012 * u), tone(0xa08850), [[I.spine!, 0.5], [I.hips!, 0.5]], true);
  }
  // ---- 斜めの革帯（右の肩から左の腰へ。胸に金具） ----
  if (look.baldric !== undefined) {
    const col = tone(look.baldric);
    const a = v(-0.11 * u, F.shTop - 0.005 * u, 0);
    const b = v(0.125 * u, F.spineY - 0.07 * u, 0);
    strapOver(ctx, a, b, 0.032 * u, col, true);
    const mid = a.clone().lerp(b, 0.3);
    const z = frontZ(body, mid.x, mid.y, 0.4 * u);
    box(ctx, v(mid.x, mid.y, z + 0.008 * u), v(0.03 * u, 0.034 * u, 0.01 * u), tone(0xa08850), ctx.weightsAt(v(mid.x, mid.y, z)), false, -0.75);
  }
  // ---- 肩の外套（肘まで。前が開く。縁と左胸の印は白） ----
  if (look.capelet) {
    const cape = tone(look.capelet.color);
    const trim = tone(look.capelet.trim);
    const yTop = F.shTop + 0.035 * u;
    const yHem = J.elL!.y + 0.04 * u;
    // 輪の高さと大きさ（首の付け根 → 肩の上 → 腕の外 → 肘）
    const prof = [
      { t: 0, y: yTop, rx: 0.07, rz: 0.066 },
      { t: 0.15, y: F.shY + 0.07 * u, rx: 0.16, rz: 0.12 },
      { t: 0.3, y: F.shY + 0.025 * u, rx: 0.23, rz: 0.14 },
      { t: 0.5, y: F.shY - 0.06 * u, rx: 0.262, rz: 0.15 },
      { t: 1, y: yHem, rx: 0.29, rz: 0.165 },
    ];
    const at = (t: number) => {
      let i = 0;
      while (i < prof.length - 2 && prof[i + 1]!.t < t) i++;
      const p0 = prof[i]!;
      const p1 = prof[i + 1]!;
      const k = smooth((t - p0.t) / (p1.t - p0.t));
      return { y: lerp(p0.y, p1.y, k), rx: lerp(p0.rx, p1.rx, k) * u * (look.body.shoulders ?? 1), rz: lerp(p0.rz, p1.rz, k) * u * (look.body.depth ?? 1) };
    };
    const openAt = (t: number) => lerp(0.16, 0.42, t);
    const axis = (t: number) => v(0, at(t).y, -0.012 * u);
    tube(ctx, {
      ts: steps(12, [0.95, 0.975]),
      as: (t) => {
        const o = openAt(t);
        return [...steps(40).map((k) => lerp(o + 0.06, Math.PI * 2 - o - 0.06, k)), o, o + 0.03, Math.PI * 2 - o, Math.PI * 2 - o - 0.03].sort((a, b) => a - b);
      },
      axis,
      point: (t, a) => {
        const c = axis(t);
        const r = at(t);
        const d = v(Math.sin(a), 0, Math.cos(a));
        const e = c.clone().add(v(Math.sin(a) * r.rx, 0, Math.cos(a) * r.rz));
        // 体（肩・腕）より内に入らない
        const sr = surfaceRadius(body, c, d, 0.6 * u);
        const er = e.distanceTo(c);
        const q = er < sr + 0.016 * u ? c.clone().addScaledVector(d, sr + 0.016 * u) : e;
        // 肩の上など、横から測れない所でも、体から少し離す（太い体で肩が布を突き抜けないように）
        const nn = new THREE.Vector3();
        for (let it = 0; it < 3; it++) {
          const dd = body.dist(q.x, q.y, q.z);
          if (dd >= 0.018 * u) break;
          body.normal(q.x, q.y, q.z, nn);
          q.addScaledVector(nn, 0.018 * u - dd);
        }
        return q;
      },
      thick: 0.01 * u,
      color: (t, a, rim) => {
        const o = openAt(t);
        const fromEdge = Math.min(Math.abs(a - o), Math.abs(Math.PI * 2 - o - a));
        // 首の回りの上の縁は布の色（襟の下に隠れる所。白い縁が襟とぶつかって、ぎざぎざに見えないように）
        if (rim && t < 0.05) return cape;
        if (rim || t > 0.95 || trimBand(fromEdge, 0.035)) return trim;
        return cape;
      },
      weights: (p, t) => {
        // 上は胸、横の下は上腕にも付ける（腕を前後に振る時に、腕が突き抜けないように）
        const side = Math.min(1, Math.abs(p.x) / (0.2 * u));
        const arm = side * smooth(Math.min(1, t / 0.9)) * 0.55;
        return [
          [I.chest!, 1 - arm],
          [p.x > 0 ? I.uaL! : I.uaR!, arm],
        ];
      },
    });
    // 左胸の門の輪の印（肩の外套の面に置く）
    if (look.capelet.emblem) {
      const ty = 0.55;
      const r = at(ty);
      const ang = 0.72;
      const c = axis(ty);
      const d = v(Math.sin(ang), 0, Math.cos(ang));
      const p = c.clone().add(v(d.x * r.rx, 0, d.z * r.rz));
      const sr = surfaceRadius(body, c, d, 0.6 * u);
      if (p.distanceTo(c) < sr + 0.016 * u) p.copy(c).addScaledVector(d, sr + 0.016 * u);
      ring(ctx, p.addScaledVector(d, 0.003 * u), d.clone().add(v(0, 0.12, 0)).normalize(), 0.03 * u, 0.019 * u, trim, [[I.chest!, 1]]);
    }
  }
  // ---- 高い襟（外套の色に白の縁。内に上着の白い襟） ----
  if (look.coat) {
    const coat = tone(look.coat.color);
    const trim = tone(look.coat.trim);
    collar(ctx, F.shTop - 0.005 * u, F.shTop + 0.1 * u, 0.012 * u, 0.006 * u, coat, trim, 0.5);
    collar(ctx, F.shTop - 0.01 * u, F.shTop + 0.075 * u, 0.004 * u, 0.004 * u, C.shirt!, C.shirt!, 0.3);
  }
  // ---- 袖口（手袋の口）と長靴の折り返し ----
  if (look.gloves !== undefined) {
    for (const [el, wr, la] of [
      [J.elL!, J.wrL!, I.laL!],
      [J.elR!, J.wrR!, I.laR!],
    ] as const)
      cuffAround(ctx, el.clone().lerp(wr, 0.46), el.clone().lerp(wr, 0.62), 0.006 * u, 0.014 * u, C.cuff!, [[la, 1]]);
  }
  const lg = look.legs;
  for (const [kn, an, ul, ll] of [
    [J.knL!, J.anL!, I.ulL!, I.llL!],
    [J.knR!, J.anR!, I.ulR!, I.llR!],
  ] as const) {
    const legAt = (f: number) => kn.clone().lerp(an, f);
    if (look.boots !== undefined && lg?.bootTop === undefined) {
      cuffAround(ctx, kn.clone().add(v(0, 0.04 * u, 0)), kn.clone().lerp(an, 0.22), 0.008 * u, 0.02 * u, C.cuff!, [
        [ll, 0.8],
        [ul, 0.2],
      ]);
    } else if (lg?.bootTop !== undefined && lg.bootCuff) {
      // 長靴の上の折り返し（すねの途中）
      cuffAround(ctx, legAt(lg.bootTop - 0.02), legAt(lg.bootTop + 0.16), 0.008 * u, 0.012 * u, C.cuff!, [[ll, 1]]);
    }
    // ズボンのすその折り返し（膝の下。ふくらんだすそ）
    if (lg?.pantsCuff !== undefined && lg.pantsEnd !== undefined)
      cuffAround(ctx, legAt(lg.pantsEnd - 0.14), legAt(lg.pantsEnd + 0.005), 0.012 * u, 0.006 * u, tone(lg.pantsCuff), [[ll, 1]]);
    // 巻き布の段（すねに斜めに巻いた帯に見えるよう、少し暗い帯を間を空けて重ねる）
    if (lg?.wraps !== undefined) {
      const from = lg.pantsEnd ?? 0;
      const to = lg.bootTop ?? 1;
      const dark = tone(lg.wraps).multiplyScalar(0.8);
      for (let k = 0; k < 4; k++) {
        const f = lerp(from, to, (k + 0.6) / 4.6);
        cuffAround(ctx, legAt(f), legAt(f + 0.045), 0.004 * u, 0.002 * u, dark, [[ll, 1]]);
      }
    }
  }
  // ---- まくった袖（肘に折り返した袖の筒）・着物の広い袖 ----
  for (const [el, wr, la] of [
    [J.elL!, J.wrL!, I.laL!],
    [J.elR!, J.wrR!, I.laR!],
  ] as const) {
    if (look.sleeves === 'rolled')
      cuffAround(ctx, el.clone().lerp(wr, 0.1), el.clone().lerp(wr, 0.32), 0.01 * u, 0.006 * u, tone(look.shirt).multiplyScalar(0.92), [[la, 1]]);
    if (look.wideSleeves) cuffAround(ctx, el.clone().lerp(wr, 0.05), el.clone().lerp(wr, 0.6), 0.012 * u, 0.045 * u, tone(look.shirt), [[la, 1]]);
  }
  // ---- 足首までの裾（腰から。下へ広がる） ----
  const skirtTop = F.spineY - 0.02 * u;
  const skirtBot = J.anL!.y + 0.07 * u;
  /** 裾の外の面の、軸からの距離（高さ y・向き a で。前掛けを裾の外に重ねるため） */
  const skirtR = (y: number, a: number) => {
    const t = Math.min(1, Math.max(0, (skirtTop - y) / (skirtTop - skirtBot)));
    const c = v(0, y, -0.01 * u);
    const d = v(Math.sin(a), 0, Math.cos(a));
    const r = surfaceRadius(torso, c, d, 0.5 * u);
    const flare = (0.15 + 0.05 * t) * u * (1 + 0.1 * Math.abs(Math.sin(a)));
    return Math.max(r + 0.018 * u, t < 0.25 ? 0 : flare * smooth(Math.min(1, (t - 0.1) / 0.5)));
  };
  if (look.skirt) {
    const col = tone(look.skirt.color);
    const trim = tone(look.skirt.trim ?? look.skirt.color);
    const axis = (t: number) => v(0, lerp(skirtTop, skirtBot, t), -0.01 * u);
    tube(ctx, {
      ts: steps(16, [0.95, 0.975]),
      as: () => steps(48).slice(0, -1).map((k) => k * Math.PI * 2),
      closed: true,
      axis,
      point: (t, a) => {
        const c = axis(t);
        return c.clone().addScaledVector(v(Math.sin(a), 0, Math.cos(a)), skirtR(c.y, a));
      },
      thick: 0.01 * u,
      color: (t, _a, rim) => (rim || t > 0.94 ? trim : col),
      weights: (p, t) => clothLegWeights(p, t, I, 0.15, 0.75),
    });
  }
  // ---- 胴着（袖の無い、前の開いた上着。肩から腰まで） ----
  if (look.vest !== undefined) {
    const col = tone(look.vest);
    const vs = look.vestShape ?? {};
    const top = F.shY + 0.02 * u;
    const bot = F.hipY - 0.06 * u - (vs.length ?? 0) * u;
    const axis = (t: number) => v(0, lerp(top, bot, t), -0.01 * u);
    const op = vs.open ?? 0;
    const openAt = (t: number) => lerp(0.5 + 0.22 * op, 0.62 + 0.2 * op, t);
    tube(ctx, {
      ts: steps(10),
      as: (t) => steps(30).map((k) => lerp(openAt(t), Math.PI * 2 - openAt(t), k)),
      axis,
      point: (t, a) => {
        const c = axis(t);
        const d = v(Math.sin(a), 0, Math.cos(a));
        // 長い胴着は、腰から下をまっすぐ垂らす（腿の形に沿って広がらないように）
        const cy = vs.length ? Math.max(c.y, F.hipY) : c.y;
        const cc = v(c.x, cy, c.z);
        const r = Math.max(surfaceRadius(torso, cc, d, 0.5 * u) + 0.02 * u, tunicR(cy, a) + 0.012 * u, tunicR(c.y, a) + 0.012 * u) + (look.sash !== undefined ? 0.008 * u : 0) + (vs.length ? 0.006 : 0.02) * u * smooth(Math.max(0, (t - 0.55) / 0.45));
        return c.clone().addScaledVector(d, r);
      },
      thick: (vs.thick ?? 0.012) * u,
      color: (_t, _a, rim) => (rim ? col.clone().multiplyScalar(0.8) : col),
      weights: (p, t) => {
        // 腰より下は脚の動きに付いていく（長い胴着ほど、裾が脚に引かれる）
        const tHip = (top - F.hipY) / (top - bot);
        return t < Math.min(0.7, tHip) ? torsoOnly(ctx.weightsAt(p), I) : clothLegWeights(p, (t - Math.min(0.7, tHip)) / (1 - Math.min(0.7, tHip)), I, 0.2, 0.4 + 0.3 * Math.min(1, (vs.length ?? 0) / 0.2));
      },
    });
  }
  // ---- 前掛け（胸当て・肩紐・腰の結び目） ----
  if (look.apron) {
    const ap = look.apron;
    const col = tone(ap.color);
    const waist = F.spineY - 0.02 * u;
    const top = ap.bib ? F.shY - 0.04 * u : waist;
    const bot = ap.length === 'ankle' ? J.anL!.y + 0.12 * u : J.knL!.y - 0.08 * u;
    const axis = (t: number) => v(0, lerp(top, bot, t), -0.01 * u);
    const halfW = (y: number) => {
      // 胸当ては細く、腰から下は広い（前の面の角度で）
      if (y > waist + 0.03 * u) return 0.5;
      if (y > waist - 0.03 * u) return lerp(0.5, 0.95, (waist + 0.03 * u - y) / (0.06 * u));
      return 0.95 + 0.25 * Math.min(1, (waist - y) / (0.4 * u));
    };
    const tWaist = (top - waist) / (top - bot);
    tube(ctx, {
      ts: [...new Set([...steps(16), tWaist, tWaist + 0.02].filter((t) => t <= 1))].sort((a, b) => a - b),
      as: (t) => {
        const w = halfW(lerp(top, bot, t));
        return steps(16).map((k) => lerp(-w, w, k));
      },
      axis,
      point: (t, a) => {
        const c = axis(t);
        const d = v(Math.sin(a), 0, Math.cos(a));
        // 上着のすそ（帯の下で広がる）より外に重ねる
        let r = Math.max(surfaceRadius(torso, c, d, 0.5 * u) + 0.028 * u, tunicR(c.y, a) + 0.014 * u);
        if (look.skirt && c.y < skirtTop) r = Math.max(r, skirtR(c.y, a) + 0.014 * u);
        // 腰から下は、脚の前へ垂れる（前へ少し張り出し、裾は広がる）
        const k = Math.max(0, (t - tWaist) / (1 - tWaist));
        if (!look.skirt) r = Math.max(r, (0.12 + 0.05 * k) * u * (k > 0 ? 1 : 0));
        return c.clone().addScaledVector(d, r);
      },
      thick: 0.009 * u,
      color: (_t, _a, rim) => (rim ? col.clone().multiplyScalar(0.85) : col),
      weights: (p, t) => (t <= tWaist ? torsoOnly(ctx.weightsAt(p), I) : clothLegWeights(p, (t - tWaist) / (1 - tWaist), I, 0.1, 0.7)),
    });
    // 肩紐（胸当ての上の角から、肩の上へ）
    if (ap.straps !== undefined) {
      for (const sx of [1, -1]) strapOver(ctx, v(sx * 0.07 * u, top + 0.005 * u, 0), v(sx * 0.1 * u, F.shTop + 0.012 * u, 0), 0.024 * u, tone(ap.straps), true);
    }
    // 腰の結び目（前掛けと同じ布の帯と、前の結び目と垂れる端）
    if (ap.tie) {
      const y0 = waist + 0.025 * u;
      const y1 = waist - 0.025 * u;
      band(ctx, y0, y1, 0.04 * u + (look.skirt ? 0.012 * u : 0), col.clone().multiplyScalar(0.95));
      knot(ctx, v(0.05 * u, waist, 0), col, 0.11 * u);
    }
  }
  // ---- 腰の布の帯（前の左で結び、端を垂らす） ----
  if (look.sash !== undefined) {
    const col = tone(look.sash);
    const w = (look.sashShape?.width ?? 0.09) * u;
    const y0 = F.spineY + Math.max(0, w - 0.09 * u) * 0.4;
    band(ctx, y0, y0 - w, 0.02 * u, col);
    knot(ctx, v((look.sashShape?.knotX ?? 0.06) * u, y0 - w / 2, 0), col, (look.sashShape?.tail ?? 0.24) * u, w / (0.09 * u));
  }
  // ---- 立ち襟（前の開いたシャツの襟） ----
  if (look.shirtCollar) collar(ctx, F.shTop - 0.02 * u, F.shTop + 0.05 * u, 0.008 * u, 0.007 * u, C.shirt!, C.shirt!.clone().multiplyScalar(0.92), 0.55);
  // ---- 首の布（首に巻き、前に三角を垂らす） ----
  if (look.neckerchief !== undefined) {
    const col = tone(look.neckerchief);
    collar(ctx, F.shTop - 0.03 * u, F.shTop + 0.04 * u, 0.016 * u, 0.012 * u, col, col, 0.05);
    const y0 = F.shTop - 0.025 * u;
    flap(ctx, [v(-0.09 * u, y0, 0), v(0.09 * u, y0, 0), v(0.015 * u, F.shY - 0.15 * u, 0)], col, 0.045 * u);
  }
  // ---- 腰の袋 ----
  if (look.pouch !== undefined) {
    const y = F.spineY - 0.1 * u;
    const x = -0.13 * u;
    const z = Math.max(frontZ(torso, x, y, 0.4 * u), tunicR(y, Math.atan2(x, 0.15)) * 0.95);
    box(ctx, v(x, y, z - 0.005 * u), v(0.06 * u, 0.07 * u, 0.04 * u), tone(look.pouch), [[I.hips!, 1]], true, 0.08);
  }
  // ---- 腰の剣（左の腰。鞘の先は後ろへ下がる） ----
  if (look.sword) sword(ctx);
}

/** 腰を一周する帯（y0 から y1。体からの隙間 gap） */
function band(ctx: ClothCtx, y0: number, y1: number, gap: number, color: THREE.Color): void {
  const { torso, u } = ctx;
  const axis = (t: number) => v(0, lerp(y0, y1, t), -0.01 * u);
  tube(ctx, {
    ts: steps(3),
    as: () => steps(36).slice(0, -1).map((k) => k * Math.PI * 2),
    closed: true,
    axis,
    point: (t, a) => {
      const c = axis(t);
      const d = v(Math.sin(a), 0, Math.cos(a));
      return c.clone().addScaledVector(d, Math.max(surfaceRadius(torso, c, d, 0.5 * u), (ctx.over?.(c.y, a) ?? 0) + 0.004 * u) + gap);
    },
    thick: 0.01 * u,
    color: () => color,
    weights: (p) => torsoOnly(ctx.weightsAt(p), ctx.I),
  });
}

/** 前の結び目（丸い結び目と、垂れる2本の端。len は端の長さ） */
function knot(ctx: ClothCtx, at: THREE.Vector3, color: THREE.Color, len: number, scale = 1): void {
  const { torso, u, I } = ctx;
  const front = (x: number, y: number) => {
    const z = Math.max(frontZ(torso, x, y, 0.5 * u), ctx.over?.(y, Math.atan2(x, 0.2)) ?? 0);
    return Math.max(z, 0.1 * u);
  };
  const kz = front(at.x, at.y) + 0.03 * u;
  const f = new Field();
  const kc = v(at.x, at.y, kz);
  const ks = scale > 1.1 ? scale * 1.3 : scale;
  f.add({ d: ellipsoid(kc, v(0.036 * u * ks, 0.03 * u * ks, 0.024 * u * ks)), k: 0.01 * u, c: kc, r: 0.04 * u * scale, bones: () => [[I.hips!, 1]], group: I.hips! });
  // 垂れる端（2本の平たい棒。下ほど広い）
  for (const [dx, l] of [
    [-0.02, 1],
    [0.025, 0.8],
  ] as const) {
    // 幅の広い帯は、端も広い布にし、2本を離して垂らす（細い棒や1枚の板に見えないように）
    const wide = scale > 1.1 ? 1.7 : 1;
    const spread = scale > 1.1 ? 1.5 * scale : 1;
    const a0 = v(at.x + dx * u * spread, at.y - 0.02 * u, kz - 0.006 * u);
    const b0 = v(at.x + dx * 1.6 * u * spread * (wide > 1 ? 1.3 : 1), at.y - len * l, Math.max(front(at.x, at.y - len * l), kz - 0.01 * u) + 0.012 * u);
    const tail = roundCone(a0, b0, 0.016 * u * scale * wide, 0.022 * u * scale * wide);
    const flat = (x: number, y: number, z: number) => {
      // 平たく（前後に薄く）するため、z を2倍に伸ばして測る
      const zc = lerp(a0.z, b0.z, Math.min(1, Math.max(0, (a0.y - y) / (a0.y - b0.y))));
      const zs = 2.4 * wide;
      return tail(x, y, zc + (z - zc) * zs) / zs;
    };
    f.add({ d: flat, k: 0.006 * u, c: a0.clone().lerp(b0, 0.5), r: len * l, bones: (p) => clothLegWeights(p, Math.min(1, (at.y - p.y) / (0.4 * u)), I, 0, 0.6), group: I.hips! });
  }
  const min = v(at.x - 0.16 * u * scale, at.y - len - 0.05 * u, kz - 0.08 * u);
  const max = v(at.x + 0.16 * u * scale, at.y + 0.08 * u * scale, kz + 0.08 * u);
  const s = surfaceNets(f, min, max, 0.006 * Math.max(1, u));
  const base = ctx.out.count;
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < s.positions.length; i += 3) {
    p.set(s.positions[i]!, s.positions[i + 1]!, s.positions[i + 2]!);
    f.normal(p.x, p.y, p.z, n);
    const w = p.y < at.y - 0.03 * u ? clothLegWeights(p, Math.min(1, (at.y - p.y) / (0.4 * u)), I, 0, 0.6) : [[I.hips!, 1] as [number, number]];
    ctx.out.vertex(p, n, color, w);
  }
  for (const i of s.indices) ctx.out.idx.push(base + i);
}

/** 体の前の面に沿わせた、平たい多角形の布（首の布の三角など）。pts は x・y（z は前の面に当てる） */
function flap(ctx: ClothCtx, pts: readonly THREE.Vector3[], color: THREE.Color, lift: number): void {
  const { body, out, u } = ctx;
  const n = 6;
  const P = (a: number, b: number) => {
    // 三角の中の点（重心の座標）
    const c = pts[0]!.clone().multiplyScalar(1 - a - b).addScaledVector(pts[1]!, a).addScaledVector(pts[2]!, b);
    c.z = frontZ(body, c.x, c.y, 0.4 * u) + lift * (0.4 + 0.6 * (1 - b));
    return c;
  };
  const nn = v(0, 0.2, 1).normalize();
  const id = new Map<string, number>();
  const vert = (i: number, j: number) => {
    const key = `${i},${j}`;
    if (!id.has(key)) {
      const q = P(i / n, j / n);
      id.set(key, out.vertex(q, nn, color, ctx.weightsAt(v(q.x, q.y, q.z - lift))));
    }
    return id.get(key)!;
  };
  const back = new Map<string, number>();
  const vb = (i: number, j: number) => {
    const key = `${i},${j}`;
    if (!back.has(key)) {
      const q = P(i / n, j / n).addScaledVector(nn, -0.006 * u);
      back.set(key, out.vertex(q, nn.clone().negate(), color.clone().multiplyScalar(0.8), ctx.weightsAt(v(q.x, q.y, q.z - lift))));
    }
    return back.get(key)!;
  };
  for (let i = 0; i < n; i++)
    for (let j = 0; i + j < n; j++) {
      // 表は前（+z）を向く回り（i は右へ、j は下へ進むので、i・j の順は裏向き）
      out.tri(vert(i, j), vert(i, j + 1), vert(i + 1, j));
      out.tri(vb(i, j), vb(i + 1, j), vb(i, j + 1));
      if (i + j + 1 < n) {
        out.tri(vert(i + 1, j), vert(i, j + 1), vert(i + 1, j + 1));
        out.tri(vb(i + 1, j), vb(i + 1, j + 1), vb(i, j + 1));
      }
    }
}

/** 胴の骨だけの重さ（腕の骨を外す。無ければ胸） */
function torsoOnly(w: readonly (readonly [number, number])[], I: Readonly<Record<string, number>>): (readonly [number, number])[] {
  const t = w.filter(([b]) => b === I.chest || b === I.spine || b === I.hips);
  return t.length ? t : [[I.chest!, 1]];
}

/** 外套・すその骨: 上は腰、下ほど左右の腿へ（前後に脚が出た時に布も付いてくる）。legMax は裾での腿の割合 */
function clothLegWeights(p: THREE.Vector3, t: number, I: Readonly<Record<string, number>>, start: number, legMax: number): [number, number][] {
  const k = smooth(Math.min(1, Math.max(0, (t - start) / (1 - start)))) * legMax;
  const side = Math.min(1, Math.max(-1, p.x / 0.09));
  const l = k * (0.5 + 0.5 * side);
  const r = k * (0.5 - 0.5 * side);
  const top = 1 - smooth(Math.min(1, t / 0.25));
  return [
    [I.spine!, (1 - k) * top * 0.5],
    [I.hips!, (1 - k) * (1 - top * 0.5)],
    [I.ulL!, l],
    [I.ulR!, r],
  ];
}

/** 四角を、点の向きに合わせた回りで張る */
function orientedQuad(out: Builder, ids: readonly number[]): void {
  const P = (i: number) => new THREE.Vector3(out.pos[i * 3]!, out.pos[i * 3 + 1]!, out.pos[i * 3 + 2]!);
  const N = (i: number) => new THREE.Vector3(out.nor[i * 3]!, out.nor[i * 3 + 1]!, out.nor[i * 3 + 2]!);
  const [a, b, c, d] = ids as [number, number, number, number];
  const fn = new THREE.Vector3().crossVectors(P(b).sub(P(a)), P(c).sub(P(a)));
  if (fn.dot(N(a).add(N(b)).add(N(c)).add(N(d))) >= 0) {
    out.tri(a, b, c);
    out.tri(a, c, d);
  } else {
    out.tri(a, c, b);
    out.tri(a, d, c);
  }
}

/** 体の前の面の z（ある x・y で） */
function frontZ(f: Field, x: number, y: number, maxZ: number): number {
  let lo = -0.2;
  let hi = maxZ;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (f.dist(x, y, mid) < 0) lo = mid;
    else hi = mid;
  }
  return lo;
}
function backZ(f: Field, x: number, y: number, maxZ: number): number {
  let lo = -maxZ;
  let hi = 0.2;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (f.dist(x, y, mid) < 0) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** 体の前（または後ろ）の面に沿わせた帯（a から b へ） */
function strapOver(ctx: ClothCtx, a: THREE.Vector3, b: THREE.Vector3, width: number, color: THREE.Color, front: boolean): void {
  const { body, out, u } = ctx;
  const n = 18;
  const dir = b.clone().sub(a).normalize();
  const perp = v(-dir.y, dir.x, 0).normalize();
  const rows: { p: THREE.Vector3[]; n: THREE.Vector3 }[] = [];
  for (let i = 0; i <= n; i++) {
    const c = a.clone().lerp(b, i / n);
    const pts = [-0.5, 0.5].map((s) => {
      const x = c.x + perp.x * width * s;
      const y = c.y + perp.y * width * s;
      const z = front ? frontZ(body, x, y, 0.4 * u) : backZ(body, x, y, 0.4 * u);
      return v(x, y, z);
    });
    const nn = new THREE.Vector3();
    body.normal(c.x, c.y, (pts[0]!.z + pts[1]!.z) / 2, nn);
    for (const q of pts) q.addScaledVector(nn, 0.007 * u);
    rows.push({ p: pts, n: nn });
  }
  for (let i = 0; i < n; i++) {
    const A = rows[i]!;
    const B = rows[i + 1]!;
    if ([...A.p, ...B.p].some((q) => (front ? q.z < 0.01 : q.z > -0.01))) continue;
    const ws = [A.p[0]!, A.p[1]!, B.p[1]!, B.p[0]!].map((q) => ctx.weightsAt(q));
    const ids = [A.p[0]!, A.p[1]!, B.p[1]!, B.p[0]!].map((q, k) => out.vertex(q, k < 2 ? A.n : B.n, color, ws[k]!));
    orientedQuad(out, ids);
  }
}

/** 小さな箱（金具など）。z の向きを面に合わせ、roll で回す */
function box(ctx: ClothCtx, c: THREE.Vector3, size: THREE.Vector3, color: THREE.Color, w: readonly (readonly [number, number])[], outline: boolean, roll = 0): void {
  const g = new THREE.BoxGeometry(size.x, size.y, size.z);
  g.rotateZ(roll);
  g.translate(c.x, c.y, c.z);
  const p = g.attributes.position!;
  const n = g.attributes.normal!;
  const base = ctx.out.count;
  const tp = new THREE.Vector3();
  const tn = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) ctx.out.vertex(tp.fromBufferAttribute(p, i), tn.fromBufferAttribute(n, i), color, w, outline ? 1 : 0);
  for (const i of g.index!.array) ctx.out.idx.push(base + i);
}

/** 平たい輪（印） */
function ring(ctx: ClothCtx, c: THREE.Vector3, normal: THREE.Vector3, ro: number, ri: number, color: THREE.Color, w: readonly (readonly [number, number])[]): void {
  const q = new THREE.Quaternion().setFromUnitVectors(v(0, 0, 1), normal);
  const n = 24;
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    for (const r of [ro, ri]) ids.push(ctx.out.vertex(v(Math.cos(a) * r, Math.sin(a) * r, 0).applyQuaternion(q).add(c), normal, color, w, 0));
  }
  for (let i = 0; i < n; i++) {
    const a0 = ids[i * 2]!;
    const a1 = ids[i * 2 + 1]!;
    const b0 = ids[((i + 1) % n) * 2]!;
    const b1 = ids[((i + 1) % n) * 2 + 1]!;
    ctx.out.tri(a0, b0, b1);
    ctx.out.tri(a0, b1, a1);
  }
}

/** 高い襟（首のまわりの短い筒。前が少し開く。上の縁に白） */
function collar(ctx: ClothCtx, y0: number, y1: number, gap: number, thick: number, color: THREE.Color, trim: THREE.Color, open: number): void {
  const { body, I, u } = ctx;
  const axis = (t: number) => v(0, lerp(y0, y1, t), -0.012 * u);
  tube(ctx, {
    ts: steps(4, [0.85]),
    as: () => steps(32).map((k) => lerp(open, Math.PI * 2 - open, k)),
    axis,
    point: (t, a) => {
      const c = axis(t);
      const d = v(Math.sin(a), 0, Math.cos(a));
      // 首より一回り大きく、上へ少し開く
      // 首の太さで測る（横は肩の盛り上がりに当たって、襟が肩の幅まで広がらないように、上限を付ける）
      const r = THREE.MathUtils.clamp(surfaceRadius(body, axis(0.2), d, 0.3 * u), 0.04 * u, 0.062 * u * (ctx.F.b.neckWidth ?? 1)) + gap + 0.022 * u * t * t;
      return c.clone().addScaledVector(d, r);
    },
    thick,
    // 下の縁（肩掛けの下に隠れる）は布の色。白い縁は上の折り返しだけ
    color: (t, _a, rim) => ((rim && t > 0.5) || t > 0.85 ? trim : color),
    weights: (_p, t) => [
      [I.chest!, 1 - 0.35 * t],
      [I.head!, 0.35 * t],
    ],
  });
}

/** 手首や膝の筒（袖口・長靴の折り返し）。from から to へ、少し広がる */
function cuffAround(ctx: ClothCtx, from: THREE.Vector3, to: THREE.Vector3, gap: number, flare: number, color: THREE.Color, w: readonly (readonly [number, number])[]): void {
  const { u } = ctx;
  const body = ctx.part(w[0]![0]);
  const axisDir = to.clone().sub(from).normalize();
  const e1 = new THREE.Vector3().crossVectors(axisDir, Math.abs(axisDir.z) < 0.9 ? v(0, 0, 1) : v(1, 0, 0)).normalize();
  const e2 = new THREE.Vector3().crossVectors(axisDir, e1).normalize();
  const axis = (t: number) => from.clone().lerp(to, t);
  // 筒は軸の向きに沿うので、tube の「内へ寄せる」は水平だけでなく軸に垂直に寄せる（ここでは自前で張る）
  const n = 28;
  const ts = steps(3);
  const rows = ts.map((t) =>
    [...Array(n).keys()].map((i) => {
      const a = (i / n) * Math.PI * 2;
      const d = e1.clone().multiplyScalar(Math.cos(a)).addScaledVector(e2, Math.sin(a));
      const c = axis(t);
      const r = surfaceRadius(body, c, d, 0.2 * u) + gap + flare * t;
      return { o: c.clone().addScaledVector(d, r), i: c.clone().addScaledVector(d, r - 0.006 * u), d };
    }),
  );
  const out = ctx.out;
  for (let r = 0; r < rows.length - 1; r++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const A = rows[r]!;
      const B = rows[r + 1]!;
      const o = [A[i]!, A[j]!, B[j]!, B[i]!];
      orientedQuad(out, o.map((q) => out.vertex(q.o, q.d, color, w)));
      orientedQuad(out, o.map((q) => out.vertex(q.i, q.d.clone().negate(), color, w)));
    }
  // 縁（両端）
  for (const [r, s] of [
    [0, -1],
    [rows.length - 1, 1],
  ] as const) {
    const row = rows[r]!;
    const nn = axisDir.clone().multiplyScalar(s);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      orientedQuad(out, [row[i]!.o, row[j]!.o, row[j]!.i, row[i]!.i].map((q) => out.vertex(q, nn, color, w)));
    }
  }
}

/** 腰の剣（鞘・鍔・柄・柄頭）。左の腰に、柄を前の上へ、鞘の先を後ろの下へ */
function sword(ctx: ClothCtx): void {
  const { F, I, u } = ctx;
  const g = new THREE.Group();
  const parts: { geo: THREE.BufferGeometry; color: number }[] = [];
  const scab = new THREE.CylinderGeometry(0.016 * u, 0.012 * u, 0.42 * u, 8, 1);
  scab.scale(1, 1, 0.6);
  scab.translate(0, -0.21 * u, 0);
  parts.push({ geo: scab, color: 0x3c2c24 });
  const tip = new THREE.CylinderGeometry(0.0125 * u, 0.006 * u, 0.04 * u, 8, 1);
  tip.scale(1, 1, 0.6);
  tip.translate(0, -0.44 * u, 0);
  parts.push({ geo: tip, color: 0x8a7a5a });
  const guard = new THREE.BoxGeometry(0.075 * u, 0.012 * u, 0.018 * u);
  guard.translate(0, 0.006 * u, 0);
  parts.push({ geo: guard, color: 0x9a8a62 });
  const grip = new THREE.CylinderGeometry(0.009 * u, 0.01 * u, 0.085 * u, 8, 1);
  grip.translate(0, 0.055 * u, 0);
  parts.push({ geo: grip, color: 0x4a3426 });
  const pommel = new THREE.SphereGeometry(0.014 * u, 10, 8);
  pommel.translate(0, 0.104 * u, 0);
  parts.push({ geo: pommel, color: 0x9a8a62 });
  void g;
  const m = new THREE.Matrix4().compose(
    v(0.205 * u, F.spineY - 0.1 * u, 0.035 * u),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.42, 0, -0.24, 'YXZ')),
    v(1, 1, 1),
  );
  for (const p of parts) {
    p.geo.applyMatrix4(m);
    const pos = p.geo.attributes.position!;
    const nor = p.geo.attributes.normal!;
    const base = ctx.out.count;
    const tp = new THREE.Vector3();
    const tn = new THREE.Vector3();
    const col = tone(p.color);
    for (let i = 0; i < pos.count; i++) ctx.out.vertex(tp.fromBufferAttribute(pos, i), tn.fromBufferAttribute(nor, i), col, [[I.hips ?? 0, 1]]);
    for (const i of p.geo.index!.array) ctx.out.idx.push(base + i);
  }
}

// ---- 動き ----

const retargeted = new Map<string, THREE.AnimationClip>();
/**
 * 素材の動きを、新しい体の骨に移す: 骨の回転だけを使い、位置と大きさの動きは外す（骨の長さが違うため）。
 * 腰の位置だけは残し、脚の長さの比（legScale）で伸ばす（足が地面から浮いたり沈んだりしないように）
 */
export function retargetClip(clip: THREE.AnimationClip, legScale: number): THREE.AnimationClip {
  const key = `${clip.name}:${legScale.toFixed(4)}`;
  const hit = retargeted.get(key);
  if (hit) return hit;
  const tracks: THREE.KeyframeTrack[] = [];
  for (const t of clip.tracks) {
    if (t.name.endsWith('.quaternion')) tracks.push(t);
    else if (t.name === 'hips.position') {
      const c = t.clone();
      for (let i = 0; i < c.values.length; i++) c.values[i] = c.values[i]! * legScale;
      tracks.push(c);
    }
  }
  const out = new THREE.AnimationClip(clip.name, clip.duration, tracks);
  retargeted.set(key, out);
  return out;
}

export { dollFrame as dollFrameOf };
export type { DollBody };
