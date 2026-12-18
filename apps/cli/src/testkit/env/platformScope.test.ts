import { describe, expect, it } from 'vitest';

import { withPlatformOverride } from './platformScope';

describe('withPlatformOverride', () => {
  it('temporarily overrides platform and restores it after success and failure', async () => {
    const original = process.platform;
    const simulated = original === 'linux' ? 'darwin' : 'linux';

    await expect(withPlatformOverride(simulated, async () => process.platform)).resolves.toBe(simulated);
    expect(process.platform).toBe(original);

    await expect(withPlatformOverride(simulated, () => {
      expect(process.platform).toBe(simulated);
      throw new Error('expected failure');
    })).rejects.toThrow('expected failure');
    expect(process.platform).toBe(original);
  });
});
