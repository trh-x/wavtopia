// Replaces every occurrence of each secret in text with "***", for messages
// that can quote a command line or output holding credentials. Longer secrets
// go first, so that one containing another is replaced whole.
export function redactSecrets(text: string, secrets: string[]): string {
  return secrets
    .filter((secret) => secret.length > 0)
    .sort((a, b) => b.length - a.length)
    .reduce((result, secret) => result.split(secret).join("***"), text);
}
