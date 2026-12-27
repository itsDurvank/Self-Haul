import { GoogleGenAI } from '@google/genai';
import { createClient } from '@supabase/supabase-js';

const model = 'gemini-embedding-001';
const { GEMINI_API_KEY, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;

if (!GEMINI_API_KEY || !NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Set GEMINI_API_KEY, NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.');
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
const db = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const pageSize = 100;
let afterId;
let updated = 0;
let failed = 0;

while (true) {
  let query = db.from('question_analysis')
    .select('id, analysis_json, questions!inner(raw_text, answers(answer_analysis))')
    .is('embedding_model', null).order('id').limit(pageSize);
  if (afterId) query = query.gt('id', afterId);

  const { data, error } = await query;
  if (error) {
    console.error('Could not read the next embedding batch.');
    process.exitCode = 1;
    break;
  }
  if (!data.length) break;

  for (const row of data) {
    const analysis = row.analysis_json;
    const question = row.questions;
    const answer = Array.isArray(question.answers) ? question.answers[0] : question.answers;
    const advice = answer?.answer_analysis?.answer_summary;
    const text = [
      analysis?.stated_concern ?? analysis?.concern?.stated_concern ?? question.raw_text,
      analysis?.core_concern ?? analysis?.concern?.core_concern,
      advice ? 'Answer advice: ' + advice : null,
    ].filter(Boolean).join(' ');

    try {
      const response = await ai.models.embedContent({ model, contents: text, config: { outputDimensionality: 768 } });
      const embedding = response.embeddings?.[0]?.values;
      if (embedding?.length !== 768 || !embedding.every(Number.isFinite)) throw new Error('Invalid embedding');
      const { error: saveError } = await db.from('question_analysis').update({ embedding, embedding_model: model })
        .eq('id', row.id).is('embedding_model', null);
      if (saveError) throw new Error('Could not save embedding');
      updated++;
    } catch {
      failed++;
    }
  }

  afterId = data.at(-1).id;
}

console.log('Embeddings updated:', updated, '| Pending after failure:', failed);
if (failed) process.exitCode = 1;
