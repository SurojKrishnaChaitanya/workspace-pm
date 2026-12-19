/**
 * After login we send people back to where they were headed. That target comes from the URL or
 * navigation state, so it must be a path inside this app: otherwise a crafted link such as
 * /login?next=https://evil.example would send a freshly logged-in user to another site.
 */
export function safeInternalPath(candidate: unknown, fallback = '/'): string {
  if (typeof candidate !== 'string') return fallback;
  // One leading slash only: "//evil.example" and "/\evil.example" are read as other sites
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.startsWith('/\\'))
    return fallback;
  if ([...candidate].some((char) => char.charCodeAt(0) < 32)) return fallback;
  return candidate;
}
