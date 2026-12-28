import assert from "node:assert/strict";

// Accept opaque CSS tokens and computed sRGB. Callers must resolve opacity
// and translucent backgrounds before comparing the painted colors.
function rgb(color) {
  const computed = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (computed) return computed.slice(1).map(Number);
  assert.match(color, /^#(?:[\da-f]{3}|[\da-f]{6})$/i);
  if (color.length === 4) color = color.replace(/[\da-f]/gi, "$&$&");
  return color.match(/[a-f\d]{2}/gi).map((pair) => parseInt(pair, 16));
}

export function luminance(color) {
  const channels = rgb(color).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

export function contrast(a, b) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
