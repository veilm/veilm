// Shared by wormhole.html and scenes.html: turns a rendered frame into a small PNG.
//
// Averages scale x scale blocks, then snaps colours to a palette and alpha to 16
// steps. Smooth edges otherwise make the finished animation about 5x larger.
//   pixels       RGBA bytes, rowWidth pixels per row
//   at(x, y)     index of a source pixel, letting callers crop or flip
//   premultiplied  whether the RGB bytes already include alpha
function packFrame({ pixels, at, premultiplied, width, height, scale, palette }) {
  const out = packFrame.canvas ??= document.createElement('canvas');
  out.width = width; out.height = height;
  const context = out.getContext('2d'), image = context.createImageData(width, height);
  const seen = packFrame.seen ??= new Map();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < scale; j++)
        for (let i = 0; i < scale; i++) {
          const o = at(x * scale + i, y * scale + j) * 4, pa = pixels[o + 3];
          if (!pa) continue;
          const w = premultiplied ? 1 : pa / 255;
          r += pixels[o] * w; g += pixels[o + 1] * w; b += pixels[o + 2] * w; a += pa;
        }
      const alpha = Math.round(a / (scale * scale) / 17) * 17;
      if (!alpha) continue;
      const color = [r, g, b].map(v => Math.min(255, v / a * 255 | 0));
      const key = color[0] << 16 | color[1] << 8 | color[2];
      if (!seen.has(key)) {
        const distance = p => p.reduce((s, v, c) => s + (v - color[c]) ** 2, 0);
        seen.set(key, palette.reduce((best, p) => distance(p) < distance(best) ? p : best));
      }
      const p = seen.get(key), o = (y * width + x) * 4;
      image.data[o] = p[0]; image.data[o + 1] = p[1]; image.data[o + 2] = p[2]; image.data[o + 3] = alpha;
    }
  context.putImageData(image, 0, 0);
  return out.toDataURL('image/png');
}
