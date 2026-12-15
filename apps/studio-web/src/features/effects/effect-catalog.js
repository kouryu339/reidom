const parameter = (key, label, min, max, step, unit, fallback) =>
  ({ key, label, min, max, step, unit, fallback });

export const effects = [
  {
    id: "eq", name: "三段均衡",
    parameters: [
      parameter("low_gain_db", "低频", -12, 12, 0.5, "db", 0),
      parameter("mid_gain_db", "中频", -12, 12, 0.5, "db", 0),
      parameter("high_gain_db", "高频", -12, 12, 0.5, "db", 0),
    ],
    presets: [
      { id:"bright", name:"明亮", values:{ low_gain_db:-1.5, mid_gain_db:0, high_gain_db:3 } },
      { id:"warm", name:"温暖", values:{ low_gain_db:2, mid_gain_db:1, high_gain_db:-2 } },
    ],
  },
  {
    id: "compressor", name: "压缩器",
    parameters: [
      parameter("threshold_db", "阈值", -48, 0, 1, "db", -18),
      parameter("ratio", "比例", 1, 12, 0.5, "ratio", 3),
    ],
    presets: [
      { id:"soft", name:"轻压缩", values:{ threshold_db:-16, ratio:2 } },
      { id:"tight", name:"收紧动态", values:{ threshold_db:-24, ratio:4 } },
    ],
  },
  {
    id: "delay", name: "延迟",
    parameters: [
      parameter("time_ms", "时间", 20, 1500, 10, "ms", 240),
      parameter("feedback", "反馈", 0, 0.82, 0.01, "percent", 0.24),
      parameter("mix", "混合", 0, 0.65, 0.01, "percent", 0.12),
    ],
    presets: [
      { id:"short", name:"短回声", values:{ time_ms:120, feedback:0.17, mix:0.12 } },
      { id:"wide", name:"长回声", values:{ time_ms:420, feedback:0.34, mix:0.20 } },
    ],
  },
  {
    id: "reverb", name: "混响",
    parameters: [
      parameter("room_size", "空间", 0, 1, 0.01, "percent", 0.38),
      parameter("mix", "混合", 0, 0.65, 0.01, "percent", 0.14),
    ],
    presets: [
      { id:"room", name:"小房间", values:{ room_size:0.25, mix:0.12 } },
      { id:"hall", name:"大厅", values:{ room_size:0.76, mix:0.24 } },
    ],
  },
];

export function effectPresetPatch(effect, presetId) {
  const definition = effects.find(item => item.id === effect);
  if (!definition) return null;
  const parameters = presetId === "default"
    ? Object.fromEntries(definition.parameters.map(({ key, fallback }) => [key, fallback]))
    : definition.presets.find(item => item.id === presetId)?.values;
  return parameters ? { effect, enabled:true, parameters:{ ...parameters } } : null;
}

export function countEnabledEffects(track) {
  return effects.filter(({ id }) => track?.effects?.[id]?.enabled).length;
}
