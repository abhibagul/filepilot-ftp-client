/** A plugin's own picture, if it is a small SVG or PNG data: address (nothing else is shown). */
export function safeIcon(uri?: string | null): string | undefined {
  if (!uri || uri.length > 100_000) return undefined;
  return /^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/]+=*$/.test(uri) ? uri : undefined;
}
