"""The draft helper's last step (bridge 0.16.0): the painting, resized with Lanczos to the photograph's exact pixel size, saved as PNG.
Usage: python resize.py <photo> <painting> <out.png>     Needs Pillow (pip install pillow)."""
import sys
from PIL import Image

def main(argv):
    if len(argv) != 4:
        print("usage: resize.py <photo> <painting> <out.png>", file=sys.stderr)
        return 2
    with Image.open(argv[1]) as photo:
        size = photo.size
    with Image.open(argv[2]) as painting:
        img = painting.convert("RGBA" if painting.mode in ("RGBA", "LA", "P") else "RGB")
        img.resize(size, getattr(Image, "Resampling", Image).LANCZOS).save(argv[3], "PNG")
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception as e:  # one plain line for the helper's log
        print(f"resize failed: {e}", file=sys.stderr)
        sys.exit(1)
