/**
 * TTS Voice Catalog — Available Chirp 3 HD voices
 *
 * Each voice has a name and description.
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

  { id: 'en-US-Chirp3-HD-Achird',       name: 'Achird',       description: 'Professional, steady' },
  { id: 'en-US-Chirp3-HD-Achernar',     name: 'Achernar',     description: 'Grounded, deliberate' },
  { id: 'en-US-Chirp3-HD-Algenib',      name: 'Algenib',      description: 'Resonant, distinguished' },
  { id: 'en-US-Chirp3-HD-Algieba',      name: 'Algieba',      description: 'Measured, thoughtful' },
  { id: 'en-US-Chirp3-HD-Alnilam',      name: 'Alnilam',      description: 'Rich, mature' },
  { id: 'en-US-Chirp3-HD-Charon',       name: 'Charon',       description: 'Deep, authoritative' },
  { id: 'en-US-Chirp3-HD-Fenrir',       name: 'Fenrir',       description: 'Strong, clear' },
  { id: 'en-US-Chirp3-HD-Iapetus',      name: 'Iapetus',      description: 'Wise, gravitas' },
  { id: 'en-US-Chirp3-HD-Orus',         name: 'Orus',         description: 'Warm, compact' },
  { id: 'en-US-Chirp3-HD-Puck',         name: 'Puck',         description: 'Friendly, conversational' },
  { id: 'en-US-Chirp3-HD-Rasalgethi',   name: 'Rasalgethi',   description: 'Calm, composed' },
  { id: 'en-US-Chirp3-HD-Sadachbia',    name: 'Sadachbia',    description: 'Stately, refined' },
  { id: 'en-US-Chirp3-HD-Schedar',      name: 'Schedar',      description: 'Commanding, seasoned' },
  { id: 'en-US-Chirp3-HD-Sulafat',      name: 'Sulafat',      description: 'Energetic, bright' },
  { id: 'en-US-Chirp3-HD-Umbriel',      name: 'Umbriel',      description: 'Mellow, soothing' },
  { id: 'en-US-Chirp3-HD-Vindemiatrix', name: 'Vindemiatrix', description: 'Distinguished, assured' },
  { id: 'en-US-Chirp3-HD-Zephyr',       name: 'Zephyr',       description: 'Balanced, natural' },


  { id: 'en-US-Chirp3-HD-Aoede',        name: 'Aoede',        description: 'Warm, expressive' },
  { id: 'en-US-Chirp3-HD-Autonoe',      name: 'Autonoe',      description: 'Poised, articulate' },
  { id: 'en-US-Chirp3-HD-Callirrhoe',   name: 'Callirrhoe',   description: 'Elegant, refined' },
  { id: 'en-US-Chirp3-HD-Despina',      name: 'Despina',      description: 'Lively, engaging' },
  { id: 'en-US-Chirp3-HD-Elara',        name: 'Elara',        description: 'Gentle, friendly' },
  { id: 'en-US-Chirp3-HD-Erinome',      name: 'Erinome',      description: 'Graceful, composed' },
  { id: 'en-US-Chirp3-HD-Gacrux',       name: 'Gacrux',       description: 'Steady, measured' },
  { id: 'en-US-Chirp3-HD-Kore',         name: 'Kore',         description: 'Bright, articulate' },
  { id: 'en-US-Chirp3-HD-Laomedeia',    name: 'Laomedeia',    description: 'Serene, polished' },
  { id: 'en-US-Chirp3-HD-Leda',         name: 'Leda',         description: 'Smooth, professional' },
  { id: 'en-US-Chirp3-HD-Pulcherrima',  name: 'Pulcherrima',  description: 'Rich, elegant' },
  { id: 'en-US-Chirp3-HD-Vinata',       name: 'Vinata',       description: 'Melodic, pleasant' },
  { id: 'en-US-Chirp3-HD-Zola',         name: 'Zola',         description: 'Confident, clear' },
];

/**
 * Find a voice by its ID or name.
 */
export function findVoice(idOrName: string): VoiceEntry | undefined {
  return CHIRP_VOICES.find(v => v.id === idOrName || v.name.toLowerCase() === idOrName.toLowerCase());
}
