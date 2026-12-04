import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';

/**
 * Renders the extension icon in the four PNG sizes Firefox and Chrome expect.
 * The shape is a two-panel split with a nested tree on the left, drawn with
 * Pillow so the repo keeps no binary source art.
 */
const repoRoot = resolve(import.meta.dirname, '..');
const outDir = resolve(repoRoot, 'public/icon');

const SCRIPT = String.raw`
import os
from PIL import Image, ImageDraw

sizes = [16, 32, 48, 96, 128]
bg = (47, 111, 235, 255)
panel = (255, 255, 255, 235)
line = (255, 255, 255, 150)

for size in sizes:
    scale = size / 128.0
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    radius = max(2, int(24 * scale))
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=bg)

    # left structure panel
    panel_w = int(size * 0.52)
    d.rounded_rectangle(
        [int(size * 0.1), int(size * 0.16), int(size * 0.1) + panel_w, int(size * 0.84)],
        radius=max(1, int(7 * scale)),
        fill=panel,
    )

    # nested tree rows inside the panel
    x0 = int(size * 0.15)
    row_h = max(1, int(6 * scale))
    gap = max(1, int(9 * scale))
    widths = [0.38, 0.3, 0.34, 0.24]
    indents = [0, 0.06, 0.12, 0.06]
    y = int(size * 0.25)
    for width, indent in zip(widths, indents):
        left = x0 + int(panel_w * indent)
        right = left + int(panel_w * width)
        d.rounded_rectangle([left, y, right, y + row_h], radius=row_h // 2, fill=(47, 111, 235, 255))
        y += gap

    # right side: the page column
    right_x = int(size * 0.7)
    d.rounded_rectangle(
        [right_x, int(size * 0.24), int(size * 0.9), int(size * 0.76)],
        radius=max(1, int(6 * scale)),
        fill=line,
    )

    img.save(os.path.join(os.environ["ICON_OUT"], f"{size}.png"))
`;

const scriptPath = resolve(repoRoot, '.tmp-icon.py');
execFileSync('sh', ['-c', `cat > '${scriptPath}' <<'PYEOF'\n${SCRIPT}\nPYEOF`], { cwd: repoRoot });
execFileSync('mkdir', ['-p', outDir]);
execFileSync('python3', [scriptPath], {
  cwd: repoRoot,
  env: { ...process.env, ICON_OUT: outDir },
  stdio: 'inherit',
});

if (!existsSync(resolve(outDir, '128.png'))) {
  throw new Error('Icon generation failed');
}
execFileSync('rm', ['-f', scriptPath]);
console.log(`Icons written to ${outDir}`);
