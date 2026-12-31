// Stable aliases only. Always send the exact ID returned by discovery.
export const flashLite = "gemini-3.5-flash-lite";
export const helium = "gemini-helium";
export const chatAudioModel = "gpt-audio-1.5";
export const astra = "gpt-6.3-astra";
export type Vendor = "openai" | "gemini";
// Why a provider turned down a request that could work later.
export type Limit =
  "daily" | "allocation" | "quota" | "rate" | "busy" | "unavailable";
// The connection itself ran out. Only entering the key again helps.
export const expired = "expired";
export const comparisonIds: Record<Vendor, string[]> = {
  openai: [astra, chatAudioModel],
  gemini: [flashLite, helium],
};
export const deviceModel = "on-device";
export function modelName(id: string) {
  switch (id) {
    case deviceModel:
      return "This device";
    case flashLite:
      return "Gemini 3.5 Flash-Lite";
    case helium:
      return "Gemini Helium";
    case astra:
      return "GPT-6.3 Astra";
    case chatAudioModel:
      return "GPT-Audio 1.5";
    default:
      return id;
  }
}

// Models that accept a recording. Dated Astra snapshots count as Astra.
export function audioCapable(vendor: Vendor, model: string) {
  return vendor === "gemini"
    ? model.startsWith("gemini-")
    : model === chatAudioModel ||
        model.replace(/-\d{4}-\d\d-\d\d$/, "") === astra;
}
