/** Runs a test callback under a temporary `process.platform` value and restores it immediately. */
export async function withPlatformOverride<T>(
  platform: NodeJS.Platform,
  run: () => Promise<T> | T,
): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const previous = process.platform;
  try {
    if (descriptor) Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
    else Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    return await run();
  } finally {
    if (descriptor) Object.defineProperty(process, 'platform', descriptor);
    else Object.defineProperty(process, 'platform', { value: previous, configurable: true });
  }
}
