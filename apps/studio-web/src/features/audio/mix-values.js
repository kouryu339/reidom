export function formatGain(value) {
  return value > 0 ? `${(20 * Math.log10(value)).toFixed(1)} dB` : "−∞ dB";
}

export function formatPan(value) {
  const percent = Math.round(Math.abs(value) * 100);
  return percent === 0 ? "居中" : `${value < 0 ? "左" : "右"} ${percent}%`;
}
