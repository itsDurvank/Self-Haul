import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

test('ritual history saves incrementally, rolls back as a unit, and removes deleted entries from memory', async () => {
  const db = new PGlite({ extensions: { vector } });
  try {
    await db.exec(`
      create schema auth;
      create role anon;
      create role authenticated;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
      create function auth.uid() returns uuid language sql as
        'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
      grant usage on schema auth to anon, authenticated;
    `);
    const schema = await readFile(new URL('../supabase_schema.sql', import.meta.url), 'utf8');
    await db.exec(schema);
    await db.exec(schema);
    await db.exec('grant select, insert, update, delete on all tables in schema public to authenticated');

    const userId = randomUUID();
    const sessionId = randomUUID();
    const question = { id: randomUUID(), text: 'A difficult fictional day' };
    const skipped = { id: randomUUID(), text: 'A fictional second day', skipped: true };
    const temporary = { id: randomUUID(), text: 'This entry belongs to a failed save' };

    await db.query('insert into auth.users(id,email) values ($1, $2)', [userId, 'example@example.test']);
    await db.exec('set role authenticated');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);

    const save = (id, entries) => db.query('select save_ritual($1, $2::jsonb)', [id, JSON.stringify(entries)]);
    await save(sessionId, [question]);
    assert.equal((await db.query('select session_id from questions')).rows[0].session_id, sessionId);
    assert.equal((await db.query('select count(*)::int as count from answers')).rows[0].count, 0);

    await save(sessionId, [{ ...question, answer: 'I asked for help.' }, skipped]);
    await save(randomUUID(), [question]); // A pre-upgrade browser may hold an older local session ID.
    const stored = await db.query('select id, session_id from questions');
    assert.equal(stored.rows.length, 2);
    assert.ok(stored.rows.every((row) => row.session_id === sessionId));
    assert.equal((await db.query('select raw_text from answers where question_id = $1', [question.id])).rows[0].raw_text, 'I asked for help.');
    await assert.rejects(save(sessionId, [temporary, { id: randomUUID(), text: '' }]));
    assert.equal((await db.query('select count(*)::int as count from questions where id = $1', [temporary.id])).rows[0].count, 0);

    const embedding = JSON.stringify([1, ...Array(767).fill(0)]);
    await db.query(`
      insert into question_analysis (question_id, user_id, analysis_json, embedding, embedding_model)
      values ($1, $2, '{}', $3, 'gemini-embedding-001'), ($4, $2, '{}', $3, null)
    `, [question.id, userId, embedding, skipped.id]);
    const matches = await db.query('select question_id from match_question_analysis($1, 0.5, 8)', [embedding]);
    assert.deepEqual(matches.rows.map((row) => row.question_id), [question.id]);
    await db.query("select save_ritual_memory(array[$1::uuid], null, 'Example memory', 0)", [question.id]);
    assert.equal((await db.query('select count(*)::int as count from user_summary_snapshots')).rows[0].count, 1);

    await db.query('select delete_ritual($1, array[]::uuid[])', [sessionId]);
    await assert.rejects(save(randomUUID(), [question]), { code: 'PT410' });
    await save(randomUUID(), [temporary]);
    await db.query("select save_ritual_memory(array[$1::uuid], null, 'Stale memory', 0)", [temporary.id]);
    assert.equal((await db.query('select count(*)::int as count from questions')).rows[0].count, 1);
    for (const table of ['answers', 'question_analysis', 'user_summary_snapshots']) {
      assert.equal((await db.query('select count(*)::int as count from ' + table)).rows[0].count, 0);
    }

    const quota = await db.query(`
      select count(*)::int as count from (
        select consume_ai_quota() as allowed from generate_series(1, 61)
      ) as calls where allowed
    `);
    assert.equal(quota.rows[0].count, 60);
  } finally {
    await db.close();
  }
});
