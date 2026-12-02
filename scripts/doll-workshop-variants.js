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
  },
};
