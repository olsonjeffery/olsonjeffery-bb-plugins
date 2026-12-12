// shapes.ts — client-side draft factories for the LRQ settings UI. The wire
// types come from the server model; these helpers only build defaults.

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now().toString(36)}${hex}`;
}

/** A palette pick, stable-free: the settings editor also offers a swatch row. */
export function randomColorFrom(palette: readonly string[]): string {
  const bytes = new Uint8Array(1);
  crypto.getRandomValues(bytes);
  return palette[bytes[0] % palette.length] as string;
}