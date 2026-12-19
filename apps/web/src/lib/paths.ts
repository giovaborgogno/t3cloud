export function isSameOriginPath(value: string, origin: string) {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f]/.test(value)) return false;
  return new URL(value, origin).origin === origin;
}
