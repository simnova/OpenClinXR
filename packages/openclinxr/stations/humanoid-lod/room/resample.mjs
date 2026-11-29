import assert from "node:assert/strict";

const linear = Array.from({ length: 256 }, (_, value) => {
  const sample = value / 255;
  return sample <= .04045 ? sample / 12.92 : ((sample + .055) / 1.055) ** 2.4;
});
const toSrgb = value => value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055;
const asByte = value => Math.round(255 * Math.max(0, Math.min(1, value)));

function coverage(source, output) {
  return Array.from({ length: output }, (_, span) => {
    const start = (span * source) / output;
    const end = ((span + 1) * source) / output;
    const first = Math.floor(start);
    const last = Math.ceil(end);
    const weights = Array.from({ length: last - first }, (_, i) =>
      Math.min(end, first + i + 1) - Math.max(start, first + i));
    return { first, weights };
  });
}

/** Area-average 8-bit glTF texture channels without libvips colour-pipeline conversions. */
export function resamplePixels(data, width, height, channels, outWidth, outHeight, role, alphaWeights = true) {
  assert.ok((channels === 3 || channels === 4) && data.length === width * height * channels);
  assert.ok(outWidth > 0 && outWidth <= width && outHeight > 0 && outHeight <= height);
  const result = Buffer.alloc(outWidth * outHeight * channels);
  const xCoverage = coverage(width, outWidth);
  const yCoverage = coverage(height, outHeight);
  const area = (width / outWidth) * (height / outHeight);
  const color = role === "color";
  const normal = role === "normal";
  const alpha = channels === 4;

  for (let y = 0; y < outHeight; y++) {
    const vertical = yCoverage[y];
    for (let x = 0; x < outWidth; x++) {
      const horizontal = xCoverage[x];
      let red = 0, green = 0, blue = 0, opacity = 0;
      for (let row = 0; row < vertical.weights.length; row++) {
        const first = ((vertical.first + row) * width + horizontal.first) * channels;
        const verticalWeight = vertical.weights[row];
        for (let col = 0; col < horizontal.weights.length; col++) {
          const weight = verticalWeight * horizontal.weights[col];
          const start = first + col * channels;
          const alphaWeight = alpha ? weight * data[start + 3] / 255 : weight;
          const rgbWeight = color && alphaWeights ? alphaWeight : weight;
          red += rgbWeight * (color ? linear[data[start]] : data[start]);
          green += rgbWeight * (color ? linear[data[start + 1]] : data[start + 1]);
          blue += rgbWeight * (color ? linear[data[start + 2]] : data[start + 2]);
          opacity += alphaWeight;
        }
      }
      const out = (y * outWidth + x) * channels;
      if (alpha) result[out + 3] = asByte(opacity / area);
      if (color) {
        const denominator = alphaWeights ? opacity : area;
        if (denominator > 0) {
          result[out] = asByte(toSrgb(red / denominator));
          result[out + 1] = asByte(toSrgb(green / denominator));
          result[out + 2] = asByte(toSrgb(blue / denominator));
        }
      } else if (normal) {
        const unit = 2 / (255 * area);
        const nx = unit * red - 1;
        const ny = unit * green - 1;
        const nz = unit * blue - 1;
        const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
        result[out] = length > 1e-9 ? asByte(.5 + .5 * nx / length) : 128;
        result[out + 1] = length > 1e-9 ? asByte(.5 + .5 * ny / length) : 128;
        result[out + 2] = length > 1e-9 ? asByte(.5 + .5 * nz / length) : 255;
      } else {
        result[out] = Math.round(red / area);
        result[out + 1] = Math.round(green / area);
        result[out + 2] = Math.round(blue / area);
      }
    }
  }
  return result;
}
