# Upscales images with Kandinsky ImageSR 2.0 on this Mac's GPU (MPS), loading the model once.
# Run by upscale.mjs with the Python in ~/Sites/kandinsky-image-sr/.venv, which has the
# local Mac patch (mac-mps.patch) applied.
#
#   python upscale_worker.py --factor 4 --creativity 4 --out <folder> <image> [<image> ...]
#
# Prints one "DONE <input>\t<output>" line per finished image, so the caller knows what to move.

import argparse
import sys
import time
from pathlib import Path

import torch
from kandinsky_image_sr import KandinskyImageSRPipeline
from kandinsky_image_sr.png import save_png

MODEL = "kandinskylab/Kandinsky-ImageSR-2.0"


def free_name(folder: Path, stem: str, factor: int) -> Path:
    tag = "enhanced" if factor == 1 else f"x{factor}"
    for n in range(1, 1000):
        p = folder / f"{stem} ({tag}{'' if n == 1 else f' {n}'}).png"
        if not p.exists():
            return p
    raise SystemExit(f"No free name for {stem}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--factor", type=int, choices=(1, 2, 4), required=True)
    ap.add_argument("--creativity", type=int, choices=range(0, 9), required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("images", type=Path, nargs="+")
    a = ap.parse_args()

    if not torch.backends.mps.is_available():
        raise SystemExit("This Mac's GPU (MPS) isn't available to PyTorch.")
    print("Loading the model (about 20 seconds)…", flush=True)
    torch.manual_seed(0)
    pipe = KandinskyImageSRPipeline.from_pretrained(MODEL, dtype=torch.bfloat16).to("mps")
    a.out.mkdir(parents=True, exist_ok=True)

    for i, src in enumerate(a.images, 1):
        start = time.perf_counter()
        print(f"[{i}/{len(a.images)}] {src.name}…", flush=True)
        with torch.inference_mode():
            image = pipe(str(src), upscale_factor=a.factor, creativity=a.creativity).images[0]
        dest = free_name(a.out, src.stem, a.factor)
        save_png(image, dest)
        print(f"   {image.size[0]}×{image.size[1]} in {time.perf_counter() - start:.0f} s → {dest.name}", flush=True)
        print(f"DONE {src}\t{dest}", flush=True)
        torch.mps.empty_cache()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
