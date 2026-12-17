import { describe, it, expect } from 'vitest';
import { computeSimHash64, hammingDistance, shouldMergeStates } from '../packages/shared/simhash.ts';

describe('64-bit SimHash & State Clustering', () => {
  it('produces identical 64-bit hashes for identical inputs', () => {
    const a = computeSimHash64({
      pathname: '/orders',
      authContext: 'user-alice',
      roles: ['navigation', 'main', 'button', 'button'],
      layoutTokens: ['header:24x2', 'main:20x12'],
    });
    const b = computeSimHash64({
      pathname: '/orders',
      authContext: 'user-alice',
      roles: ['navigation', 'main', 'button', 'button'],
      layoutTokens: ['header:24x2', 'main:20x12'],
    });
    expect(a.hex).toBe(b.hex);
    expect(hammingDistance(a.hash, b.hash)).toBe(0);
    expect(shouldMergeStates(a, b, 3)).toBe(true);
  });

  it('merges minor layout jitter at Hamming distance <= 3 when route and auth match', () => {
    const a = computeSimHash64({
      pathname: '/',
      authContext: 'anonymous',
      roles: ['banner', 'navigation', 'main', 'section', 'button', 'textbox'],
      layoutTokens: ['header:25x1', 'main:21x14', 'section:20x4'],
    });
    const b = computeSimHash64({
      pathname: '/',
      authContext: 'anonymous',
      roles: ['banner', 'navigation', 'main', 'section', 'button', 'textbox'],
      layoutTokens: ['header:25x1', 'main:21x15', 'section:20x4'],
    });
    const dist = hammingDistance(a.hash, b.hash);
    expect(dist).toBeLessThanOrEqual(3);
    expect(shouldMergeStates(a, b, 3)).toBe(true);
  });

  it('never merges states with different auth contexts or different routes', () => {
    const anon = computeSimHash64({
      pathname: '/orders',
      authContext: 'anonymous',
      roles: ['navigation', 'main', 'button'],
      layoutTokens: ['header:25x1', 'main:20x10'],
    });
    const alice = computeSimHash64({
      pathname: '/orders',
      authContext: 'user-alice',
      roles: ['navigation', 'main', 'button'],
      layoutTokens: ['header:25x1', 'main:20x10'],
    });
    const support = computeSimHash64({
      pathname: '/support',
      authContext: 'user-alice',
      roles: ['navigation', 'main', 'button'],
      layoutTokens: ['header:25x1', 'main:20x10'],
    });

    expect(shouldMergeStates(anon, alice, 64)).toBe(false);
    expect(shouldMergeStates(alice, support, 64)).toBe(false);
  });
});
