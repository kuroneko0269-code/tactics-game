// Quaternius の素材（作者の配布物の zip を展開したフォルダ）から、使う頭・衣装・髪・動きだけを取り出して、
// 軽くした glb を public/models/quaternius/ に書く。一度だけ手元で動かし、出来た glb をリポジトリに入れる
// （配布物そのものはリポジトリに入れない）。素材の出どころは docs/CREDITS.md。
//
//   node scripts/quaternius-prepare.mjs --src=3つの zip を展開したフォルダ
//   python3 scripts/quaternius-textures.py --src=同じフォルダ   （色の画像を小さくして書く）
//
// 配布物（どれも無料の Standard 版。https://quaternius.itch.io/ の各ページ）:
//   Universal Base Characters[Standard]/ … 頭（Superhero の体から頭と首だけを切り出す）と髪
//   Modular Character Outfits - Fantasy[Standard]/ … 衣装（標準の体の形。見える肌（手・首）も衣装に入っている）
//   Universal Animation Library[Standard]/ … 動き（骨は3つの素材で共通の 65 本）
//
// 出来るもの:
//   heads.glb … 頭と首（男・女）、目の玉、眉
//   outfits.glb … 衣装の部品（野伏・農民の男女）
//   hair.glb … 髪（頭の骨に付けた版）
//   motions.glb … 骨と、使う動きだけ（形は持たない。骨の長さを人物ごとに変えるので、腰より下の骨の位置の動きは外す）
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, resample, quantize, weld, compactPrimitive, mergeDocuments } from '@gltf-transform/functions';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
if (!args.src) {
  console.error('使い方: node scripts/quaternius-prepare.mjs --src=3つの zip を展開したフォルダ');
  process.exit(1);
}
const src = resolve(args.src);
const out = resolve('public/models/quaternius');
mkdirSync(out, { recursive: true });
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

const BASE = join(src, 'Universal Base Characters[Standard]');
const OUTFITS = join(src, 'Modular Character Outfits - Fantasy[Standard]/Exports/glTF (Godot-Unreal)/Outfits');
const HAIR = join(BASE, 'Hairstyles/Rigged to Head Bone/glTF (Godot -Unreal)');
const ANIM = join(src, 'Universal Animation Library[Standard]/Unreal-Godot/UAL1_Standard.glb');

/** 使う動き（物語の仕草と戦闘の動きに結び付けるもの。docs/QUATERNIUS.md） */
const MOTIONS = [
  'Idle_Loop',
  'Idle_Talking_Loop',
  'Walk_Loop',
  'Walk_Formal_Loop',
  'Sitting_Enter',
  'Sitting_Idle_Loop',
  'Sitting_Exit',
  'PickUp_Table',
  'Interact',
  'Crouch_Idle_Loop',
  'Fixing_Kneeling',
];

/** 色の画像・法線の画像を外す（色は遊ぶ時に、小さくした画像を別に読んで塗り替える） */
function dropTextures(doc) {
  const root = doc.getRoot();
  for (const tex of root.listTextures()) tex.dispose();
  for (const mat of root.listMaterials()) {
    mat.setBaseColorTexture(null).setNormalTexture(null).setMetallicRoughnessTexture(null);
  }
}

/** 形の三角形のうち、keep(頂点の番号) が3つとも真の物だけを残す */
function keepTriangles(prim, keep) {
  const idx = prim.getIndices();
  const arr = idx.getArray();
  const kept = [];
  for (let i = 0; i < arr.length; i += 3) {
    if (keep(arr[i]) && keep(arr[i + 1]) && keep(arr[i + 2])) kept.push(arr[i], arr[i + 1], arr[i + 2]);
  }
  idx.setArray(new Uint32Array(kept));
  compactPrimitive(prim);
}

/** .gltf を、色の画像を読まずに読む（配布物の画像には、名前の合わない物がある。色の画像は別に小さくして書く） */
async function read(file) {
  if (file.endsWith('.glb')) return io.read(file);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  delete json.images;
  delete json.textures;
  delete json.samplers;
  for (const m of json.materials ?? []) {
    delete m.normalTexture;
    delete m.occlusionTexture;
    delete m.emissiveTexture;
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
  }
  const resources = {};
  for (const b of json.buffers ?? []) if (b.uri) resources[b.uri] = new Uint8Array(readFileSync(join(file, '..', decodeURIComponent(b.uri))));
  return io.readJSON({ json, resources });
}

const finish = async (doc, name) => {
  // 合わせた素材の場面（scene）を1つにまとめる（読み込みは最初の場面だけを読むため）
  const [scene0, ...scenes] = doc.getRoot().listScenes();
  for (const sc of scenes) {
    for (const c of sc.listChildren()) scene0.addChild(c);
    sc.dispose();
  }
  // 合わせた素材の入れ物（buffer）を1つにまとめる（glb は1つだけ持てる）
  const [buf, ...rest] = doc.getRoot().listBuffers();
  for (const a of doc.getRoot().listAccessors()) a.setBuffer(buf);
  for (const b of rest) b.dispose();
  await doc.transform(dedup(), prune({ keepAttributes: true }), weld(), resample(), quantize({ pattern: /^(NORMAL|JOINTS|WEIGHTS)/, quantizeNormal: 10 }));
  const file = join(out, name);
  await io.write(file, doc);
  console.log(name, `${Math.round(statSync(file).size / 1024)}KB`);
};

/**
 * 顔の前をならす（鼻を消し、目のくぼみを埋める。ゲームの決まり「鼻は付けない。目は顔の面に沿わせる」）。
 * 顔の前を、頭の大きさから決めた楕円の面とみなし、目と鼻の範囲の点を、その面の上へ置き直す。
 * 目の玉と眉は、その面の上へ薄く貼る（前へ飛び出さず、穴にも見えない）
 */
function smoothFace(root, tag) {
  const meshOf = (prefix) => root.listMeshes().find((m) => m.getName() === `${prefix}_${tag}`);
  const head = meshOf('Head').listPrimitives()[0].getAttribute('POSITION');
  const eyes = meshOf('Eyes').listPrimitives()[0].getAttribute('POSITION');
  const brows = meshOf('Brows').listPrimitives()[0].getAttribute('POSITION');
  const [hx0, , hz0] = head.getMin([]);
  const [hx1, , hz1] = head.getMax([]);
  const [, ey0] = eyes.getMin([]);
  const [, ey1, ez1] = eyes.getMax([]);
  const eyeY = (ey0 + ey1) / 2;
  const rx = (hx1 - hx0) / 2;
  const zc = (hz0 + hz1) / 2;
  // 顔の面の深さ: 目の玉の前より少し前（鼻の先ではなく、目と眉の高さの面）
  const rz = ez1 + 0.008 - zc;
  void hz1;
  const yc = eyeY - 0.03;
  const ry = 0.17;
  const surf = (x, y) => zc + rz * Math.sqrt(Math.max(0.05, 1 - (x / rx) ** 2 - ((y - yc) / ry) ** 2));
  const smooth = (e0, e1, v) => {
    const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  // 目と鼻の範囲（目の高さの 10cm 下（口の上）から 4.5cm 上（眉の上）・顔の幅の 75% まで）。縁はなめらかに元の形へ戻す
  const zoneW = (x, y) =>
    smooth(eyeY - 0.105, eyeY - 0.085, y) * (1 - smooth(eyeY + 0.035, eyeY + 0.05, y)) * (1 - smooth(rx * 0.62, rx * 0.78, Math.abs(x)));
  const v = [];
  for (let i = 0; i < head.getCount(); i++) {
    head.getElement(i, v);
    const [x, y, z] = v;
    if (z <= zc + rz * 0.2) continue;
    const w = zoneW(x, y);
    if (w <= 0) continue;
    // 口の中・目の奥の形は、前へ出さない（黒い帯に見えるため）
    const s0 = surf(x, y);
    if (z < s0 - 0.028 || (y < eyeY - 0.055 && z < s0 - 0.01)) continue;
    v[2] = z + (surf(x, y) - z) * w;
    head.setElement(i, v);
  }
  // 目の玉: 面の上へ、厚みを 15% にして貼る
  const flatten = (acc, lift, thin) => {
    const [, , z1] = acc.getMax([]);
    for (let i = 0; i < acc.getCount(); i++) {
      acc.getElement(i, v);
      const [x, y, z] = v;
      v[2] = surf(x, y) + lift + (z - z1) * thin;
      acc.setElement(i, v);
    }
  };
  flatten(eyes, 0.0015, 0.12);
  flatten(brows, 0.0025, 0.1);
}

// ---- 頭: Superhero の体から、頭と首（頭・首の骨に付く点）だけを切り出す ----
async function heads() {
  const docs = [];
  for (const [file, tag] of [
    ['Superhero_Male_FullBody.gltf', 'M'],
    ['Superhero_Female_FullBody.gltf', 'F'],
  ]) {
    const doc = await read(join(BASE, 'Base Characters/Godot - UE', file));
    const root = doc.getRoot();
    const skin = root.listSkins()[0];
    const jointNames = skin.listJoints().map((j) => j.getName());
    const headJoints = new Set(['Head', 'neck_01'].map((n) => jointNames.indexOf(n)));
    for (const node of root.listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const mats = mesh.listPrimitives().map((p) => p.getMaterial()?.getName() ?? '');
      if (mats.includes('MI_Superhero_Male') || mats.includes('MI_Superhero_Female')) {
        // 体: 頭と首の骨に付く重さが 0.5 を超える点だけ
        for (const prim of mesh.listPrimitives()) {
          const J = prim.getAttribute('JOINTS_0');
          const W = prim.getAttribute('WEIGHTS_0');
          const j = [];
          const w = [];
          const keep = (v) => {
            J.getElement(v, j);
            W.getElement(v, w);
            let s = 0;
            for (let c = 0; c < 4; c++) if (headJoints.has(j[c])) s += w[c];
            return s > 0.5;
          };
          keepTriangles(prim, keep);
        }
        node.setName(`Head_${tag}`);
        mesh.setName(`Head_${tag}`);
      } else if (mats.includes('MI_Eyes')) {
        node.setName(`Eyes_${tag}`);
        mesh.setName(`Eyes_${tag}`);
      } else {
        node.setName(`Brows_${tag}`);
        mesh.setName(`Brows_${tag}`);
      }
    }
    smoothFace(root, tag);
    dropTextures(doc);
    docs.push(doc);
  }
  const [a, b] = docs;
  mergeDocuments(a, b);
  await finish(a, 'heads.glb');
}

// ---- 衣装 ----
async function outfits() {
  const files = ['Male_Ranger', 'Male_Peasant', 'Female_Ranger', 'Female_Peasant'];
  let doc;
  for (const f of files) {
    const d = await read(join(OUTFITS, `${f}.gltf`));
    for (const node of d.getRoot().listNodes()) if (node.getMesh()) node.getMesh().setName(node.getName());
    // 外の階層の名前に、衣装の名前を付ける（読み込んだ後に衣装ごとに探すため）
    const sceneRoot = d.getRoot().listScenes()[0].listChildren()[0];
    sceneRoot.setName(f);
    dropTextures(d);
    if (!doc) doc = d;
    else mergeDocuments(doc, d);
  }
  await finish(doc, 'outfits.glb');
}

// ---- 髪 ----
async function hair() {
  const files = ['Hair_SimpleParted', 'Hair_Buzzed', 'Hair_Long', 'Hair_Buns', 'Hair_BuzzedFemale', 'Hair_Beard', 'Eyebrows_Regular', 'Eyebrows_Female'];
  let doc;
  for (const f of files) {
    const d = await read(join(HAIR, `${f}.gltf`));
    for (const node of d.getRoot().listNodes()) if (node.getMesh()) {
      node.setName(f);
      node.getMesh().setName(f);
    }
    dropTextures(d);
    if (!doc) doc = d;
    else mergeDocuments(doc, d);
  }
  await finish(doc, 'hair.glb');
}

// ---- 動き ----
async function motions() {
  const doc = await read(ANIM);
  const root = doc.getRoot();
  for (const anim of root.listAnimations()) {
    if (!MOTIONS.includes(anim.getName())) {
      for (const c of anim.listChannels()) c.dispose();
      for (const s of anim.listSamplers()) s.dispose();
      anim.dispose();
      continue;
    }
    // 骨の長さを人物ごとに変えるので、骨の位置の動きは root と pelvis だけ残す。大きさの動きは外す
    for (const c of anim.listChannels()) {
      const name = c.getTargetNode()?.getName() ?? '';
      const path = c.getTargetPath();
      if (path === 'scale' || (path === 'translation' && name !== 'pelvis' && name !== 'root')) {
        c.getSampler()?.dispose();
        c.dispose();
      }
    }
  }
  for (const node of root.listNodes()) if (node.getMesh()) node.setMesh(null);
  dropTextures(doc);
  await finish(doc, 'motions.glb');
}

await heads();
await outfits();
await hair();
await motions();
