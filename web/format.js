// Small shared maths for drawing: numbers rounded for the page, the tangents of a monotone curve and its path.
// Nothing here knows about games, the page or the language, so the board, the analysis and the Progress charts can
// all use it.

export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const round1 = (n) => Math.round(n * 10) / 10;
export const round2 = (n) => Math.round(n * 100) / 100;

// The tangents of a monotone cubic through the points (Fritsch–Carlson, as d3's curveMonotoneX): the curve is smooth
// and never overshoots a point. A chart builds its path from these.
export function tangents(xs, ys) {
  const n = xs.length, s = [], m = new Array(n).fill(0);
  if (n < 2) return m;
  for (let i = 0; i < n - 1; i++) s[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1);
  m[0] = s[0];
  m[n - 1] = s[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (s[i - 1] * s[i] <= 0) continue;
    const h0 = xs[i] - xs[i - 1], h1 = xs[i + 1] - xs[i];
    m[i] = (3 * (h0 + h1)) / ((2 * h1 + h0) / s[i - 1] + (h1 + 2 * h0) / s[i]);
  }
  return m;
}

// The path of the monotone cubic through the points, from those tangents (made here when m is left out): from index a
// to b, so a chart can draw one run of the line. num writes each number: the two callers' forms differ (Progress
// drops trailing zeros, the eval graph keeps two decimals), so each gives its own.
export function monotonePath(xs, ys, { m = null, a = 0, b = xs.length - 1, num = String } = {}) {
  const n = xs.length;
  if (!n) return "";
  if (n === 1) return `M${num(xs[0])} ${num(ys[0])}`;
  m ||= tangents(xs, ys);
  let d = `M${num(xs[a])} ${num(ys[a])}`;
  for (let i = a; i < b; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += `C${num(xs[i] + h)} ${num(ys[i] + m[i] * h)} ${num(xs[i + 1] - h)} ${num(ys[i + 1] - m[i + 1] * h)} ${num(xs[i + 1])} ${num(ys[i + 1])}`;
  }
  return d;
}
