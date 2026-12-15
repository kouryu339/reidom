import { requestTrackSound } from "../audio/sound-picker.js";

export function requestNewTrack(number, options) {
  return requestTrackSound({ ...options, name: `轨道 ${number}` });
}
