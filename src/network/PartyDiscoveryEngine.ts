/**
 * PartyDiscoveryEngine.ts
 * 
 * Houses decentralized peer identity generation and mDNS TXT record formatting.
 * User profiles are derived deterministically using a hashing modifier on hardware UUIDs.
 */

export interface UserIdentity {
  uuid: string;
  adjective: string;
  animal: string;
  emoji: string;
  name: string;
}

const ADJECTIVES = ['Amplified', 'Cosmic', 'Groovy', 'Neon', 'Sonic'];
const ANIMALS = ['Eagle', 'Owl', 'Sloth', 'Fox', 'Panther'];
const EMOJIS: { [key: string]: string } = {
  'Eagle': '🦅',
  'Owl': '🦉',
  'Sloth': '🦥',
  'Fox': '🦊',
  'Panther': '🐆'
};

/**
 * Deterministically generates a persistent visual identity from a device UUID.
 * Ensures the profile persists across accidental reconnects without losing state.
 */
export function generateIdentity(uuid: string): UserIdentity {
  if (!uuid) {
    uuid = `fallback_${Math.random().toString(36).substring(2, 7)}`;
  }

  let hash = 0;
  for (let i = 0; i < uuid.length; i++) {
    hash = uuid.charCodeAt(i) + ((hash << 5) - hash);
    hash = hash & hash; // Convert to 32bit integer
  }
  hash = Math.abs(hash);

  const adjIndex = hash % ADJECTIVES.length;
  const animalIndex = (hash >>> 4) % ANIMALS.length;

  const adjective = ADJECTIVES[adjIndex];
  const animal = ANIMALS[animalIndex];
  const emoji = EMOJIS[animal] || '🎵';

  return {
    uuid,
    adjective,
    animal,
    emoji,
    name: `${adjective} ${animal}`
  };
}

/**
 * Generates a unique, scannable mDNS Party Name from a Host's identity.
 */
export function generatePartyName(identity: UserIdentity): string {
  return `${identity.name}'s Party`;
}

/**
 * Formats mDNS TXT records with host UUID, active track title, and playlist metadata.
 */
export function buildTxtRecord(hostId: string, trackTitle: string = 'None'): Record<string, string> {
  return {
    hostId: hostId,
    track: trackTitle.substring(0, 30), // Capped for length limits
    time: Date.now().toString()
  };
}
