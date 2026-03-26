/**
 * TTS Voice Catalog — Available Chirp 3 HD voices
 *
 * Each voice has a name, gender, and description.
 * These voices work with the `google-vertex-4682/chirp_3` model
 * using the naming convention `en-US-Chirp3-HD-<Name>`.
 *
 * All voices verified working against the AI Gateway (HTTP 200).
 */

export interface VoiceEntry {
  /** Voice ID used in API calls (e.g. "en-US-Chirp3-HD-Charon") */
  id: string;
  /** Display name (e.g. "Charon") */
  name: string;
  /** Voice gender */
  gender: 'male' | 'female';
  /** Short description of the voice character */
  description: string;
}

/** Sample text used for voice previews */
export const PREVIEW_TEXT = 'Hello! I am your AI assistant, George. How can I help you today?';

/**
 * All available Chirp 3 HD voices.
 * Verified against AI Gateway — only voices returning HTTP 200 are included.
 */
export const CHIRP_VOICES: VoiceEntry[] = [
  // ── Male voices ──────────────────────────────────────────────────
  { id: 'en-US-Chirp3-HD-Achird',       name: 'Achird',       gender: 'male', description: 'Professional, steady' },
  { id: 'en-US-Chirp3-HD-Achernar',     name: 'Achernar',     gender: 'male', description: 'Grounded, deliberate' },
  { id: 'en-US-Chirp3-HD-Algenib',      name: 'Algenib',      gender: 'male', description: 'Resonant, distinguished' },
  { id: 'en-US-Chirp3-HD-Algieba',      name: 'Algieba',      gender: 'male', description: 'Measured, thoughtful' },
  { id: 'en-US-Chirp3-HD-Alnilam',      name: 'Alnilam',      gender: 'male', description: 'Rich, mature' },
  { id: 'en-US-Chirp3-HD-Charon',       name: 'Charon',       gender: 'male', description: 'Deep, authoritative' },
  { id: 'en-US-Chirp3-HD-Fenrir',       name: 'Fenrir',       gender: 'male', description: 'Strong, clear' },
  { id: 'en-US-Chirp3-HD-Iapetus',      name: 'Iapetus',      gender: 'male', description: 'Wise, gravitas' },
  { id: 'en-US-Chirp3-HD-Orus',         name: 'Orus',         gender: 'male', description: 'Warm, compact' },
  { id: 'en-US-Chirp3-HD-Puck',         name: 'Puck',         gender: 'male', description: 'Friendly, conversational' },
  { id: 'en-US-Chirp3-HD-Rasalgethi',   name: 'Rasalgethi',   gender: 'male', description: 'Calm, composed' },
  { id: 'en-US-Chirp3-HD-Sadachbia',    name: 'Sadachbia',    gender: 'male', description: 'Stately, refined' },
  { id: 'en-US-Chirp3-HD-Schedar',      name: 'Schedar',      gender: 'male', description: 'Commanding, seasoned' },
  { id: 'en-US-Chirp3-HD-Sulafat',      name: 'Sulafat',      gender: 'male', description: 'Energetic, bright' },
  { id: 'en-US-Chirp3-HD-Umbriel',      name: 'Umbriel',      gender: 'male', description: 'Mellow, soothing' },
  { id: 'en-US-Chirp3-HD-Vindemiatrix', name: 'Vindemiatrix', gender: 'male', description: 'Distinguished, assured' },
  { id: 'en-US-Chirp3-HD-Zephyr',       name: 'Zephyr',       gender: 'male', description: 'Balanced, natural' },

  // ── Female voices ────────────────────────────────────────────────
  { id: 'en-US-Chirp3-HD-Aoede',        name: 'Aoede',        gender: 'female', description: 'Warm, expressive' },
  { id: 'en-US-Chirp3-HD-Autonoe',      name: 'Autonoe',      gender: 'female', description: 'Poised, articulate' },
  { id: 'en-US-Chirp3-HD-Callirrhoe',   name: 'Callirrhoe',   gender: 'female', description: 'Elegant, refined' },
  { id: 'en-US-Chirp3-HD-Despina',      name: 'Despina',      gender: 'female', description: 'Lively, engaging' },
  { id: 'en-US-Chirp3-HD-Elara',        name: 'Elara',        gender: 'female', description: 'Gentle, friendly' },
  { id: 'en-US-Chirp3-HD-Erinome',      name: 'Erinome',      gender: 'female', description: 'Graceful, composed' },
  { id: 'en-US-Chirp3-HD-Gacrux',       name: 'Gacrux',       gender: 'female', description: 'Steady, measured' },
  { id: 'en-US-Chirp3-HD-Kore',         name: 'Kore',         gender: 'female', description: 'Bright, articulate' },
  { id: 'en-US-Chirp3-HD-Laomedeia',    name: 'Laomedeia',    gender: 'female', description: 'Serene, polished' },
  { id: 'en-US-Chirp3-HD-Leda',         name: 'Leda',         gender: 'female', description: 'Smooth, professional' },
  { id: 'en-US-Chirp3-HD-Pulcherrima',  name: 'Pulcherrima',  gender: 'female', description: 'Rich, elegant' },
  { id: 'en-US-Chirp3-HD-Vinata',       name: 'Vinata',       gender: 'female', description: 'Melodic, pleasant' },
  { id: 'en-US-Chirp3-HD-Zola',         name: 'Zola',         gender: 'female', description: 'Confident, clear' },
];

/**
 * Find a voice by its ID or name.
 */
export function findVoice(idOrName: string): VoiceEntry | undefined {
  return CHIRP_VOICES.find(v => v.id === idOrName || v.name.toLowerCase() === idOrName.toLowerCase());
}
