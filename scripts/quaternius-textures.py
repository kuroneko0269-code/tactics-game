"""Quaternius の素材の色の画像を小さくして、public/models/quaternius/ に WebP で書く（scripts/quaternius-prepare.mjs の続き）。

    python3 scripts/quaternius-textures.py --src=3つの zip を展開したフォルダ

配布物の色の画像は 2048〜4096 画素の PNG（1枚 1〜7MB）。スマホの画面の人形（背丈 130 画素ほど）には大きすぎるので、
衣装は 1024、肌と髪は 512 にする。法線と粗さの画像は使わない（3段の陰で描くため）。
"""
import argparse
import os
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('--src', required=True)
a = ap.parse_args()
src = a.src
out = os.path.join(os.path.dirname(__file__), '..', 'public', 'models', 'quaternius')
os.makedirs(out, exist_ok=True)
OUT_DIR = 'Modular Character Outfits - Fantasy[Standard]/Exports/glTF (Godot-Unreal)/Outfits'
BASE_DIR = 'Universal Base Characters[Standard]/Base Characters/Godot - UE'
JOBS = [
    (f'{OUT_DIR}/T_Ranger_BaseColor.png', 'ranger', 1024),
    (f'{OUT_DIR}/T_Peasant_BaseColor.png', 'peasant', 1024),
    (f'{OUT_DIR}/T_Regular_Male_Dark_BaseColor.png', 'skin-m', 512),
    (f'{OUT_DIR}/T_Regular_Female_Dark_BaseColor.png', 'skin-f', 512),
    (f'{BASE_DIR}/T_Superhero_Male_Dark.png', 'head-m', 1024),
    (f'{BASE_DIR}/T_Superhero_Female_Dark_BaseColor.png', 'head-f', 1024),
    (f'{BASE_DIR}/T_Hair_1_BaseColor.png', 'hair-1', 512),
    (f'{BASE_DIR}/T_Hair_2_BaseColor.png', 'hair-2', 512),
    (f'{BASE_DIR}/T_Eye_Brown.png', 'eye', 128),
]
for path, name, size in JOBS:
    im = Image.open(os.path.join(src, path)).convert('RGB').resize((size, size), Image.LANCZOS)
    dest = os.path.join(out, f'{name}.webp')
    im.save(dest, 'WEBP', quality=82, method=6)
    print(name, f'{os.path.getsize(dest) // 1024}KB')
