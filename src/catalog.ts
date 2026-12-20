// Stable aliases only. Always send the exact ID returned by discovery.
export const flashLite = "gemini-3.5-flash-lite";
export const helium = "gemini-helium";
export const chatAudioModel = "gpt-audio-1.5";
export function modelName(id: string) {
  switch (id) {
    case flashLite:
      return "Gemini 3.5 Flash-Lite";
    case helium:
      return "Gemini Helium";
    case "gpt-6.3-astra":
      return "GPT-6.3 Astra";
    case chatAudioModel:
      return "GPT-Audio 1.5";
    default:
      return id;
  }
}
