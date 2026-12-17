export interface SimHashInput {
  pathname: string;
  authContext: string;
  roles: string[];
  layoutTokens: string[];
}

export interface StateFingerprint {
  pathname: string;
  authContext: string;
  hash: bigint;
  hex: string;
}

/**
 * Deterministic 64-bit FNV-1a string hash returning unsigned 64-bit BigInt.
 */
export function fnv1a64(input: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash;
}

/**
 * Computes a 64-bit SimHash over pathname, DOM roles, and structural layout tokens.
 */
export function computeSimHash64(input: SimHashInput): StateFingerprint {
  const features: Array<{ token: string; weight: number }> = [];

  features.push({ token: `path:${input.pathname}`, weight: 4 });
  features.push({ token: `auth:${input.authContext}`, weight: 3 });

  for (let i = 0; i < input.roles.length; i++) {
    features.push({ token: `role:${input.roles[i]}`, weight: 2 });
    if (i + 1 < input.roles.length) {
      features.push({ token: `role2:${input.roles[i]}>${input.roles[i + 1]}`, weight: 1 });
    }
  }

  for (let i = 0; i < input.layoutTokens.length; i++) {
    features.push({ token: `layout:${input.layoutTokens[i]}`, weight: 1 });
  }

  const vector = new Int32Array(64);
  for (const { token, weight } of features) {
    const h = fnv1a64(token);
    for (let bit = 0; bit < 64; bit++) {
      const isSet = ((h >> BigInt(bit)) & 1n) === 1n;
      vector[bit] += isSet ? weight : -weight;
    }
  }

  let simhash = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (vector[bit] > 0) {
      simhash |= 1n << BigInt(bit);
    }
  }

  return {
    pathname: input.pathname,
    authContext: input.authContext,
    hash: simhash,
    hex: hashToHex(simhash),
  };
}

export function hashToHex(hash: bigint): string {
  return hash.toString(16).padStart(16, '0');
}

export function hexToHash(hex: string): bigint {
  return BigInt(`0x${hex}`);
}

export function hammingDistance(a: bigint, b: bigint): number {
  let xor = a ^ b;
  let count = 0;
  while (xor > 0n) {
    count += Number(xor & 1n);
    xor >>= 1n;
  }
  return count;
}

/**
 * States merge only if Hamming distance <= 3 AND they share the exact route (pathname)
 * and authentication context. Different routes or auth contexts never merge.
 */
export function shouldMergeStates(
  a: Pick<StateFingerprint, 'pathname' | 'authContext' | 'hash'>,
  b: Pick<StateFingerprint, 'pathname' | 'authContext' | 'hash'>,
  maxHamming = 3
): boolean {
  if (a.pathname !== b.pathname) {
    return false;
  }
  if (a.authContext !== b.authContext) {
    return false;
  }
  return hammingDistance(a.hash, b.hash) <= maxHamming;
}
