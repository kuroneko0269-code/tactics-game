/**
 * 人形の工房 その5（つなぎ目の無い人形）の案。scripts/doll-workshop.mjs で写真に撮る。
 * 案ごとに、looks.ts の doll に重ねる値（body は体つき）を書く。往復ごとに番号を付けて残す。
 */

/** トウマの服と色（立ち絵から拾った色。docs/KAYKIT.md の 14 章の表） */
export const TOUMA_DOLL = {
  body: { heads: 4 },
  skin: 0xecd0bb,
  hair: { style: 'touma', color: 0x2e2c30 },
  eye: 0x2a2226,
  shirt: 0xb3afad,
  pants: 0x4d4847,
  gloves: 0x5e493c,
  boots: 0x5e4636,
  cuff: 0x7a6250,
  coat: { color: 0x444a5e, trim: 0xd6d2c8 },
  capelet: { color: 0x444a5e, trim: 0xd6d2c8, emblem: true },
  belt: 0x5e493c,
  baldric: 0x5e493c,
  sword: true,
  tunic: true,
};

export const VARIANTS = {
  touma: {
    1: [
      { name: 'A', note: '約3.5頭身', doll: { body: { heads: 3.5 } } },
      { name: 'B', note: '約4頭身', doll: { body: { heads: 4 } } },
      { name: 'C', note: '約4.5頭身', doll: { body: { heads: 4.5 } } },
    ],
    // 往復2: B（約4頭身）に決定。「体が細すぎる」ので、太さの3案（前の B と並べる）
    2: [
      { name: 'B（前）', note: '往復1の細さ', doll: { body: { heads: 4 } } },
      { name: 'B1', note: '少し太く', doll: { body: { heads: 4, girth: 1.12, depth: 1.1, armWidth: 1.15, legWidth: 1.12, neckWidth: 1.08 } } },
      { name: 'B2', note: 'ふつうの体', doll: { body: { heads: 4, girth: 1.22, depth: 1.18, armWidth: 1.3, legWidth: 1.25, shoulders: 1.06, neckWidth: 1.15, hand: 1.05 } } },
      { name: 'B3', note: '肩幅を広く', doll: { body: { heads: 4, girth: 1.12, depth: 1.12, armWidth: 1.25, legWidth: 1.15, shoulders: 1.16, neckWidth: 1.12 } } },
    ],
    // 往復3: B2 に決定（looks.ts の doll を使う）。直し（前髪・座った時のすそ・顔を少し上げる）の確かめ
    // 往復4以降は looks.ts の値の直し（髪・目・肩の縁・立ち姿）。写真は往復3と同じ案で撮る
    3: [{ name: 'B2', note: '決定', doll: { body: { heads: 4, girth: 1.22, depth: 1.18, armWidth: 1.3, legWidth: 1.25, shoulders: 1.06, neckWidth: 1.15, hand: 1.05 } } }],
  },
  // ユナ・母・父（トウマの作り方で作る。looks.ts の doll の値をそのまま撮る）
  yuna: { 1: [{ name: 'A', note: '初めの案', doll: {} }] },
  mother: { 1: [{ name: 'A', note: '初めの案', doll: {} }] },
  father: { 1: [{ name: 'A', note: '初めの案', doll: {} }] },
};
