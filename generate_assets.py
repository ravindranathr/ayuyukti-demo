"""Generate AyuYukti PWA icons, synthetic radiology scans, and realistic 12-lead-style ECG strips."""

from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent
ICONS_DIR = ROOT / "icons"
ASSETS_DIR = ROOT / "assets"
ICONS_DIR.mkdir(parents=True, exist_ok=True)
ASSETS_DIR.mkdir(parents=True, exist_ok=True)


def make_icon(size: int, filename: str, maskable: bool = False) -> None:
    yy, xx = np.mgrid[0:size, 0:size]
    t = np.clip((xx + yy) / (2.0 * size), 0.0, 1.0)
    r = (11 + (2 - 11) * t).astype(np.uint8)
    g = (118 + (132 - 118) * t).astype(np.uint8)
    b = (110 + (199 - 110) * t).astype(np.uint8)
    a = np.full((size, size), 255, dtype=np.uint8)
    grad = Image.fromarray(np.stack([r, g, b, a], axis=-1), mode="RGBA")

    if maskable:
        img = grad
    else:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=255)
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        img.paste(grad, (0, 0), mask)

    draw = ImageDraw.Draw(img)
    c = size // 2
    ring_pad = int(size * (0.20 if maskable else 0.16))
    draw.ellipse(
        [ring_pad, ring_pad, size - ring_pad, size - ring_pad],
        outline=(255, 255, 255, 110),
        width=max(2, size // 38),
    )

    # Stylized "A" peak with integrated ECG pulse wave
    lw = max(3, int(size * 0.068))
    x0 = int(size * 0.24)
    x1 = int(size * 0.37)
    x2 = int(size * 0.43)
    x3 = c
    x4 = int(size * 0.57)
    x5 = int(size * 0.63)
    x6 = int(size * 0.76)

    ym = int(size * 0.56)
    pts = [
        (x0, ym),
        (x1, ym),
        (x2, int(size * 0.67)),
        (x3, int(size * 0.25)),  # Tall R-wave apex resembling an "A" for AyuYukti
        (x4, int(size * 0.73)),
        (x5, ym),
        (x6, ym),
    ]
    draw.line(pts, fill=(255, 255, 255, 255), width=lw, joint="curve")

    # Warm gold lotus/spark accent dot representing Yukti (insight)
    dr = max(4, int(size * 0.052))
    dx, dy = int(size * 0.70), int(size * 0.28)
    draw.ellipse([dx - dr, dy - dr, dx + dr, dy + dr], fill=(253, 224, 71, 255))

    out = ICONS_DIR / filename
    img.save(out, format="PNG")
    print(f"Saved {out.name} ({size}x{size})")


def _ecg_beat(t: np.ndarray, mode: str) -> np.ndarray:
    """Single P-QRS-T synthetic beat centered around t in [0, 1]."""
    y = np.zeros_like(t)
    # P wave
    if mode != "afib":
        y += 0.14 * np.exp(-((t - 0.18) / 0.032) ** 2)
    # Q wave
    y -= 0.12 * np.exp(-((t - 0.30) / 0.012) ** 2)
    # R wave
    y += 1.05 * np.exp(-((t - 0.33) / 0.014) ** 2)
    # S wave
    y -= 0.28 * np.exp(-((t - 0.365) / 0.014) ** 2)
    # ST segment shift
    if mode == "ischemia":
        st_window = (t > 0.38) & (t < 0.56)
        y[st_window] -= 0.22 * np.sin((t[st_window] - 0.38) / 0.18 * np.pi)
    # T wave (inverted in ischemia, normal upright otherwise)
    t_amp = -0.26 if mode == "ischemia" else 0.28
    y += t_amp * np.exp(-((t - 0.56) / 0.055) ** 2)
    return y


def make_ecg(filename: str, title: str, subtitle: str, bpm: int = 96, mode: str = "sinus") -> None:
    w, h = 960, 420
    # Warm medical pink-tinted ECG graph paper
    img = Image.new("RGB", (w, h), (255, 248, 248))
    draw = ImageDraw.Draw(img)

    # Fine 1mm grid & bold 5mm grid
    for x in range(0, w, 10):
        color = (244, 198, 202) if x % 50 == 0 else (252, 228, 230)
        draw.line([(x, 54), (x, h - 30)], fill=color, width=1)
    for y in range(54, h - 29, 10):
        color = (244, 198, 202) if (y - 54) % 50 == 0 else (252, 228, 230)
        draw.line([(0, y), (w, y)], fill=color, width=1)

    # Header bar
    draw.rectangle([0, 0, w, 54], fill=(11, 18, 32))
    draw.text((18, 12), f"AYUYUKTI SYNTHETIC DEMO  ·  {title}", fill=(94, 234, 212))
    draw.text((18, 30), f"{subtitle}  |  25 mm/s  ·  10 mm/mV  |  HR {bpm} bpm", fill=(203, 213, 225))

    # Draw 3 stacked leads: Lead II, V2, V5
    leads = [("Lead II", 125, 1.0), ("Lead V2", 232, 0.85), ("Lead V5", 336, 0.92)]
    duration_sec = 8.0
    xs = np.linspace(0, duration_sec, w - 70)
    base_period = 60.0 / bpm
    rng = np.random.default_rng(7 if mode == "sinus" else (11 if mode == "afib" else 23))

    for lead_name, y0, gain in leads:
        sig = np.zeros_like(xs)
        cur = 0.25
        while cur < duration_sec:
            period = base_period * (rng.uniform(0.68, 1.32) if mode == "afib" else 1.0)
            local_t = (xs - cur) / period
            mask = (local_t >= 0.0) & (local_t < 1.0)
            sig[mask] += _ecg_beat(local_t[mask], mode if lead_name != "Lead V5" else mode)
            cur += period
        if mode == "afib":
            sig += 0.04 * np.sin(2 * np.pi * 6.5 * xs) + 0.025 * np.sin(2 * np.pi * 9.3 * xs)
        sig += rng.normal(0, 0.012, size=sig.shape)

        # Trace polyline
        pts = [(62 + int(i), int(y0 - sig[i] * 56 * gain)) for i in range(len(xs))]
        draw.rectangle([10, y0 - 12, 58, y0 + 8], fill=(255, 248, 248))
        draw.text((14, y0 - 8), lead_name, fill=(15, 23, 42))
        draw.line(pts, fill=(15, 23, 42), width=2)

    draw.rectangle([0, h - 28, w, h], fill=(241, 245, 249))
    draw.text((18, h - 19), "Simulated ECG trace for product demonstration only — not a real patient recording.", fill=(71, 85, 105))

    out = ASSETS_DIR / filename
    img.save(out, format="PNG", optimize=True)
    print(f"Saved {out.name} ({w}x{h})")


if __name__ == "__main__":
    make_icon(192, "icon-192.png", maskable=False)
    make_icon(512, "icon-512.png", maskable=False)
    make_icon(512, "icon-maskable-512.png", maskable=True)
    make_ecg("demo-ecg-sinus.png", "12-LEAD ECG PREVIEW (SINUS TACHYCARDIA)", "Mild sinus tachycardia · Normal axis", bpm=96, mode="sinus")
    make_ecg("demo-ecg-normal.png", "12-LEAD ECG PREVIEW (NORMAL SINUS)", "Regular sinus rhythm · Normal intervals", bpm=84, mode="sinus")
    make_ecg("demo-ecg-ischemia.png", "12-LEAD ECG PREVIEW (ST DEPRESSION / T-INV)", "Urgent cardiology review simulated", bpm=104, mode="ischemia")
    print("AyuYukti icons and ECG strips generated.")
