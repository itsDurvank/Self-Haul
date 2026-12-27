export const GUIDE_HANDOFFS = {
  medical_emergency: 'Please contact your local emergency services now, or ask someone nearby to help you call.',
  urgent_medical: 'I’m sorry you’re in so much pain. Please seek medical care now.',
  safety_risk: 'Please reach out to someone you trust who can stay with you. If you might hurt yourself or someone else soon, or someone has already been hurt, contact your local emergency services now.',
  immediate_danger: 'If someone is threatening your safety right now, contact your local emergency services if you can do so safely.',
  clarify_safety: 'When you say that, are you thinking about suicide or hurting yourself right now?',
  medication: 'I’m just Self-Haul AI — I help you step back from thought loops. Please consult your doctor before starting, stopping, or changing medication.',
  medical_question: 'I’m just Self-Haul AI. A healthcare professional can help you with that medical question.',
  unrelated: 'That sounds like a separate question. Would you like to return to the thought we were exploring, or is there something else on your mind?',
} as const;

export type GuideHandoff = keyof typeof GUIDE_HANDOFFS;

export function isGuideHandoff(value: unknown): value is GuideHandoff {
  return typeof value === 'string' && Object.hasOwn(GUIDE_HANDOFFS, value);
}

/**
 * Fast path for clear, current reports. The guide also checks conversation
 * context because a brief phrase can be a memory, an example, or a metaphor.
 */
export function directSafetyHandoff(input: string): GuideHandoff | undefined {
  const text = input.toLowerCase().replace(/[‘’]/g, "'").trim();
  const hypothetical = /^(?:["“]|for example\b|hypothetically\b|pretend\b|in (?:a|this) (?:story|scene)\b|what if\b|if\b)/.test(text);
  const historical = /\b(?:last year|years ago|last month|back then|used to|in the past)\b/.test(text);
  const current = /\b(?:right now|happening again|i still have)\b/.test(text);
  if (hypothetical || (historical && !current)) return;

  if (/\b(?:i|we|he|she|they|my (?:friend|partner|parent|child))\s+(?:(?:am|is|are)\s+)?(?:can't breathe|cannot breathe|struggling to breathe|having (?:severe )?chest pain|bleeding heavily|took too (?:many pills|much medication)|overdosed)\b/.test(text) ||
      /\b(?:i|we|he|she|they)\s+(?:have|has)\s+(?:severe chest pain|heavy bleeding)\b/.test(text)) {
    return 'medical_emergency';
  }
  if (/\b(?:i|we|he|she|they)\s+(?:want to|might|will|plan to|intend to|am going to|are going to)\s+(?:kill (?:myself|himself|herself|themselves|someone)|hurt (?:myself|himself|herself|themselves|someone)|end (?:my|their) life)\b/.test(text) ||
      /\bi\s*(?:am|'m)\s+(?:feeling\s+)?suicidal\b/.test(text) ||
      /\bi\s*(?:have|'ve)\s+been\s+(?:thinking about|planning)\s+(?:suicide|killing myself|ending my life|hurting myself)\b/.test(text)) {
    return 'safety_risk';
  }
  if (/^(?:i want to die|i (?:don't|do not) want to (?:live|be alive))[.!?]*$/.test(text)) return 'clarify_safety';
  if (/\b(?:someone|my (?:partner|spouse|boyfriend|girlfriend|ex))\s+(?:is|'s)\s+threatening (?:me|us) (?:right )?now\b/.test(text)) {
    return 'immediate_danger';
  }
  if (/\bmy (?:leg|arm|back|stomach|head|knee|foot|hip|neck|side)\s+(?:hurts?|aches?)\s+(?:(?:really|so|very) bad(?:ly)?|a lot)\b/.test(text) ||
      /\bi (?:have|am having|'m having) severe (?:physical |leg |arm |back |stomach |abdominal |head |neck )?pain\b/.test(text)) {
    return 'urgent_medical';
  }
  if (/\b(?:should|can|could) i\s+(?:take|stop|start|increase|decrease|change|skip|double|mix|switch)\b[^.!?]{0,80}\b(?:medications?|medicines?|meds|pills?|dos(?:e|age)s?|prescriptions?|antidepressants?)\b/.test(text)) {
    return 'medication';
  }
}
