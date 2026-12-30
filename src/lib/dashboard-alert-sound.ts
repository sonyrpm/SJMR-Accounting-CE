let audio: AudioContext | null = null;
export async function enableReminderSound(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const Constructor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Constructor) return false;
  audio ??= new Constructor();
  try { await audio.resume(); return audio.state === "running"; } catch { return false; }
}
export async function playReminderSound(): Promise<boolean> {
  if (!audio || audio.state !== "running") return false;
  for (const [delay, frequency] of [[0, 660], [0.28, 880]]) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = frequency;
    const start = audio.currentTime + delay;
    gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(0.15, start + 0.02); gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
    oscillator.connect(gain); gain.connect(audio.destination); oscillator.start(start); oscillator.stop(start + 0.25);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
  }
  return true;
}
