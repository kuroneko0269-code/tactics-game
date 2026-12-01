// 人形の工房 その4: 体つきの案（scripts/body-workshop.html）。looks.ts の見た目に、quat を重ねる。
// 往復ごとに番号を付けて残す。

/** トウマの色（立ち絵から拾った色。docs/KAYKIT.md の 14 章の表と同じ値） */
const TOUMA_COLORS = {
  skin: 0xecd0bb,
  hairColor: 0x2e2c30,
  recolor: [
    // 野伏の衣装: 濃い緑（外套・ズボン）→ 濃紺、明るい緑（上着）→ 灰白、白っぽい所はそのまま、革は立ち絵の革
    { hue: [70, 170], val: [0, 0.22], to: 0x2c3142 },
    { hue: [70, 170], val: [0.22, 1], to: 0x444a5e },
    { hue: [15, 55], sat: [0.35, 1], to: 0x5e493c },
    { hue: [0, 360], sat: [0, 0.25], val: [0.35, 1], to: 0xb3afad },
  ],
};

/** 体つきの基本（細身。手と足は少し小さく。胴は前後を薄く） */
const SLIM = { torsoWidth: 0.86, torsoDepth: 0.84, shoulders: 0.9, limbWidth: 0.82, neckWidth: 0.85 };

export const TOUMA_BASE = { sex: 'm', outfit: 'ranger', drop: ['Head_Hood', 'Acc_Pauldron'], hair: 'Hair_SimpleParted', ...TOUMA_COLORS };

export const VARIANTS = {
  1: [
    { key: 'A', name: 'A 約3.5頭身', quat: { ...TOUMA_BASE, body: { ...SLIM, head: 2.0, neck: 0.5, torso: 0.74, arms: 0.74, legs: 0.62, hands: 1.0, feet: 0.95 } } },
    { key: 'B', name: 'B 約4頭身', quat: { ...TOUMA_BASE, body: { ...SLIM, head: 1.76, neck: 0.55, torso: 0.78, arms: 0.8, legs: 0.68, hands: 0.95, feet: 0.92 } } },
    { key: 'C', name: 'C 約4.5頭身', quat: { ...TOUMA_BASE, body: { ...SLIM, head: 1.55, neck: 0.62, torso: 0.82, arms: 0.84, legs: 0.74, hands: 0.92, feet: 0.9 } } },
  ],
};

/** 比べる相手 2: 手を加えない素材の体（色も素材のまま。髪は仮の同じ髪） */
export const RAW = { sex: 'm', outfit: 'ranger', hair: 'Hair_SimpleParted' };
