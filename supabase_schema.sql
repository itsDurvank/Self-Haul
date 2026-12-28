  -- ==========================================================
  -- SELF-HAUL DATABASE SCHEMA & ROW LEVEL SECURITY (RLS) SETUP
  -- Paste this script into your Supabase Dashboard SQL Editor & Run
  -- ==========================================================

  -- 1. Enable pgvector extension for AI embedding similarity search
  CREATE EXTENSION IF NOT EXISTS vector;

  -- 2. User Profiles Table
  CREATE TABLE IF NOT EXISTS public.user_profiles (
      user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      moniker TEXT,
      intent TEXT,
      updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
  );

  -- 3. Sessions Table
  CREATE TABLE IF NOT EXISTS public.sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT now() NOT NULL
  );
  ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

  -- 3. Questions Table
  CREATE TABLE IF NOT EXISTS public.questions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      session_id UUID REFERENCES public.sessions(id) ON DELETE CASCADE,
      raw_text TEXT NOT NULL,
      rephrased_text TEXT,
      created_at TIMESTAMPTZ DEFAULT now() NOT NULL
  );

  -- 4. Answers Table
  CREATE TABLE IF NOT EXISTS public.answers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      question_id UUID NOT NULL UNIQUE REFERENCES public.questions(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      raw_text TEXT NOT NULL,
      answer_analysis JSONB,
      deltas JSONB,
      created_at TIMESTAMPTZ DEFAULT now() NOT NULL
  );

  -- Migration safeguard: Ensure columns and constraint exist even if table pre-existed
  ALTER TABLE public.answers ADD COLUMN IF NOT EXISTS answer_analysis JSONB;
  ALTER TABLE public.answers ADD COLUMN IF NOT EXISTS deltas JSONB;

  DO $$ 
  BEGIN 
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'answers_question_id_key'
    ) THEN 
      ALTER TABLE public.answers ADD CONSTRAINT answers_question_id_key UNIQUE (question_id);
    END IF; 
  END $$;

  -- 5. Question Analysis (Extracted JSON & pgvector Embeddings)
  -- Note: vector(768) matches Gemini gemini-embedding-001 (outputDimensionality: 768)
  CREATE TABLE IF NOT EXISTS public.question_analysis (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      question_id UUID NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      analysis_json JSONB NOT NULL,
      embedding vector(768),
      created_at TIMESTAMPTZ DEFAULT now() NOT NULL
  );
  ALTER TABLE public.question_analysis ADD COLUMN IF NOT EXISTS embedding_model TEXT;
  CREATE INDEX IF NOT EXISTS questions_user_created_idx ON public.questions (user_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS questions_session_idx ON public.questions (session_id);
  CREATE INDEX IF NOT EXISTS question_analysis_question_idx ON public.question_analysis (question_id, created_at DESC);

  -- 6. User Theme Rollups
  CREATE TABLE IF NOT EXISTS public.user_theme_rollups (
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      theme TEXT NOT NULL,
      count INT DEFAULT 1 NOT NULL,
      avg_agency_score FLOAT DEFAULT 0.0,
      avg_intensity FLOAT DEFAULT 0.0,
      action_taken_count INT DEFAULT 0,
      last_seen_at TIMESTAMPTZ DEFAULT now() NOT NULL,
      PRIMARY KEY (user_id, theme)
  );

  -- 7. User Trigger Rollups
  CREATE TABLE IF NOT EXISTS public.user_trigger_rollups (
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      trigger_type TEXT NOT NULL,
      count INT DEFAULT 1 NOT NULL,
      avg_intensity FLOAT DEFAULT 0.0,
      themes_involved TEXT[],
      last_seen_at TIMESTAMPTZ DEFAULT now() NOT NULL,
      PRIMARY KEY (user_id, trigger_type)
  );

  -- 8. User Summary Snapshots (Long-term profile memory)
  CREATE TABLE IF NOT EXISTS public.user_summary_snapshots (
      user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      summary_text TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
      period_covered TEXT
  );

  -- 9. User Area Snapshots (Per-life-area snapshots)
  CREATE TABLE IF NOT EXISTS public.user_area_snapshots (
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      life_domain TEXT NOT NULL,
      snapshot_text TEXT NOT NULL,
      entry_count INT DEFAULT 1 NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
      PRIMARY KEY (user_id, life_domain)
  );

  -- 10. User AI State (Tracking AI Insight usage)
  CREATE TABLE IF NOT EXISTS public.user_ai_state (
      user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      insight_ever_requested BOOLEAN DEFAULT false NOT NULL,
      last_insight_generated_at TIMESTAMPTZ
  );
  ALTER TABLE public.user_ai_state ADD COLUMN IF NOT EXISTS deletion_revision BIGINT NOT NULL DEFAULT 0;

  -- ==========================================================
  -- ROW LEVEL SECURITY (RLS) POLICIES
  -- Ensures user data is 100% private & isolated
  -- ==========================================================

  ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.answers ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.question_analysis ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_theme_rollups ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_trigger_rollups ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_summary_snapshots ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_area_snapshots ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_ai_state ENABLE ROW LEVEL SECURITY;

  -- Automated User Profile Creation Trigger (Runs as SECURITY DEFINER)
  CREATE OR REPLACE FUNCTION public.handle_new_user()
  RETURNS TRIGGER AS $$
  BEGIN
    INSERT INTO public.user_profiles (user_id, full_name, moniker, intent)
    VALUES (
      NEW.id,
      COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email),
      COALESCE(NEW.raw_user_meta_data->>'moniker', NEW.raw_user_meta_data->>'full_name', NEW.email),
      COALESCE(NEW.raw_user_meta_data->>'intent', 'Deep Self-Reflection')
    )
    ON CONFLICT (user_id) DO UPDATE SET
      full_name = EXCLUDED.full_name,
      moniker = EXCLUDED.moniker,
      intent = EXCLUDED.intent,
      updated_at = now();
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql SECURITY DEFINER;

  DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
  CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

  -- Helper RLS Policies for authenticated users (Idempotent with DROP IF EXISTS)
  DROP POLICY IF EXISTS "Users access own profile" ON public.user_profiles;
  DROP POLICY IF EXISTS "Users select own profile" ON public.user_profiles;
  DROP POLICY IF EXISTS "Users update own profile" ON public.user_profiles;
  DROP POLICY IF EXISTS "Users insert own profile" ON public.user_profiles;

  CREATE POLICY "Users select own profile" ON public.user_profiles FOR SELECT USING (auth.uid() = user_id);
  CREATE POLICY "Users update own profile" ON public.user_profiles FOR UPDATE USING (auth.uid() = user_id);
  CREATE POLICY "Users insert own profile" ON public.user_profiles FOR INSERT WITH CHECK (auth.uid() = user_id);

  DROP POLICY IF EXISTS "Users access own sessions" ON public.sessions;
  CREATE POLICY "Users access own sessions" ON public.sessions FOR ALL USING (auth.uid() = user_id);

  DROP POLICY IF EXISTS "Users access own questions" ON public.questions;
  CREATE POLICY "Users access own questions" ON public.questions FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (
      auth.uid() = user_id AND (
        session_id IS NULL OR EXISTS (
          SELECT 1 FROM public.sessions s WHERE s.id = session_id AND s.user_id = auth.uid() AND s.deleted_at IS NULL
        )
      )
    );

  DROP POLICY IF EXISTS "Users access own answers" ON public.answers;
  CREATE POLICY "Users access own answers" ON public.answers FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id AND EXISTS (
      SELECT 1 FROM public.questions q WHERE q.id = question_id AND q.user_id = auth.uid()
    ));

  DROP POLICY IF EXISTS "Users access own analysis" ON public.question_analysis;
  CREATE POLICY "Users access own analysis" ON public.question_analysis FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id AND EXISTS (
      SELECT 1 FROM public.questions q WHERE q.id = question_id AND q.user_id = auth.uid()
    ));

  DROP POLICY IF EXISTS "Users access own theme rollups" ON public.user_theme_rollups;
  CREATE POLICY "Users access own theme rollups" ON public.user_theme_rollups FOR ALL USING (auth.uid() = user_id);

  DROP POLICY IF EXISTS "Users access own trigger rollups" ON public.user_trigger_rollups;
  CREATE POLICY "Users access own trigger rollups" ON public.user_trigger_rollups FOR ALL USING (auth.uid() = user_id);

  DROP POLICY IF EXISTS "Users access own summary" ON public.user_summary_snapshots;
  CREATE POLICY "Users access own summary" ON public.user_summary_snapshots FOR ALL USING (auth.uid() = user_id);

  DROP POLICY IF EXISTS "Users access own area snapshots" ON public.user_area_snapshots;
  CREATE POLICY "Users access own area snapshots" ON public.user_area_snapshots FOR ALL USING (auth.uid() = user_id);

  DROP POLICY IF EXISTS "Users access own ai state" ON public.user_ai_state;
  CREATE POLICY "Users access own ai state" ON public.user_ai_state FOR ALL USING (auth.uid() = user_id);

  -- Retain only identifiers so delayed saves cannot restore deleted entries.
  CREATE TABLE IF NOT EXISTS public.deleted_ritual_questions (
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    question_id uuid NOT NULL,
    PRIMARY KEY (user_id, question_id)
  );
  ALTER TABLE public.deleted_ritual_questions ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS "Users see their deleted entry IDs" ON public.deleted_ritual_questions;
  CREATE POLICY "Users see their deleted entry IDs" ON public.deleted_ritual_questions
    FOR SELECT USING (auth.uid() = user_id);
  DROP POLICY IF EXISTS "Users record their deleted entry IDs" ON public.deleted_ritual_questions;
  CREATE POLICY "Users record their deleted entry IDs" ON public.deleted_ritual_questions
    FOR INSERT WITH CHECK (auth.uid() = user_id);

  -- Every draft is archived under its original session. A single transaction
  -- covers questions and answers, including retries from the browser.
  CREATE OR REPLACE FUNCTION public.save_ritual(p_session_id uuid, p_entries jsonb)
  RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
  DECLARE
    owner_id uuid := auth.uid();
    entry record;
  BEGIN
    IF owner_id IS NULL THEN
      RAISE insufficient_privilege;
    END IF;
    IF p_session_id IS NULL OR jsonb_typeof(p_entries) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_entries) NOT BETWEEN 1 AND 200 THEN
      RAISE invalid_parameter_value;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
    INSERT INTO public.sessions (id, user_id)
      VALUES (p_session_id, owner_id) ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = p_session_id AND s.user_id = owner_id AND s.deleted_at IS NULL) THEN
      RAISE SQLSTATE 'PT410' USING MESSAGE = 'This session is no longer available';
    END IF;

    FOR entry IN SELECT * FROM jsonb_to_recordset(p_entries) AS e(
      id uuid, text text, answer text, skipped boolean
    )
    LOOP
      IF entry.id IS NULL OR length(btrim(coalesce(entry.text, ''))) NOT BETWEEN 1 AND 10000
         OR length(coalesce(entry.answer, '')) > 10000 THEN
        RAISE invalid_parameter_value;
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.deleted_ritual_questions d WHERE d.user_id = owner_id AND d.question_id = entry.id
      ) THEN
        RAISE SQLSTATE 'PT410' USING MESSAGE = 'This session is no longer available';
      END IF;
      INSERT INTO public.questions AS q (id, user_id, session_id, raw_text)
        VALUES (entry.id, owner_id, p_session_id, entry.text)
        ON CONFLICT (id) DO UPDATE SET session_id = coalesce(q.session_id, excluded.session_id)
          WHERE q.user_id = owner_id AND q.raw_text = excluded.raw_text;
      IF NOT FOUND THEN
        RAISE insufficient_privilege;
      END IF;

      IF entry.answer IS NOT NULL OR entry.skipped IS TRUE THEN
        INSERT INTO public.answers AS a (question_id, user_id, raw_text)
          VALUES (entry.id, owner_id, coalesce(entry.answer, '[Skipped]'))
          ON CONFLICT (question_id) DO UPDATE SET
            raw_text = excluded.raw_text, answer_analysis = NULL, deltas = NULL
            WHERE a.user_id = owner_id AND a.raw_text = '[Skipped]' AND excluded.raw_text <> '[Skipped]';
      END IF;
    END LOOP;
  END;
  $$;

  CREATE OR REPLACE FUNCTION public.delete_ritual(p_session_id uuid, p_legacy_ids uuid[])
  RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
  DECLARE
    owner_id uuid := auth.uid();
    removed boolean;
  BEGIN
    IF owner_id IS NULL THEN
      RAISE insufficient_privilege;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
    IF p_session_id IS NULL THEN
      WITH deleted AS (
        DELETE FROM public.questions
          WHERE user_id = owner_id AND session_id IS NULL AND id = ANY(p_legacy_ids) RETURNING id
      )
      INSERT INTO public.deleted_ritual_questions (user_id, question_id)
        SELECT owner_id, id FROM deleted ON CONFLICT DO NOTHING;
      removed := FOUND;
    ELSE
      UPDATE public.sessions SET deleted_at = now()
        WHERE id = p_session_id AND user_id = owner_id AND deleted_at IS NULL;
      removed := FOUND;
      IF removed THEN
        WITH deleted AS (
          DELETE FROM public.questions WHERE session_id = p_session_id AND user_id = owner_id RETURNING id
        )
        INSERT INTO public.deleted_ritual_questions (user_id, question_id)
          SELECT owner_id, id FROM deleted ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    IF removed THEN
      -- These summaries may combine material from multiple rituals. Invalidate
      -- them so subsequent insights use surviving source entries.
      DELETE FROM public.user_area_snapshots WHERE user_id = owner_id;
      DELETE FROM public.user_summary_snapshots WHERE user_id = owner_id;
      DELETE FROM public.user_theme_rollups WHERE user_id = owner_id;
      DELETE FROM public.user_trigger_rollups WHERE user_id = owner_id;
      INSERT INTO public.user_ai_state AS state (user_id, deletion_revision)
        VALUES (owner_id, 1)
        ON CONFLICT (user_id) DO UPDATE SET deletion_revision = state.deletion_revision + 1;
    END IF;
    RETURN removed;
  END;
  $$;

  CREATE TABLE IF NOT EXISTS public.user_ai_quota (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    window_start timestamptz NOT NULL,
    request_count integer NOT NULL
  );
  ALTER TABLE public.user_ai_quota ENABLE ROW LEVEL SECURITY;

  CREATE OR REPLACE FUNCTION public.consume_ai_quota()
  RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE
    owner_id uuid := auth.uid();
    current_window timestamptz := date_trunc('minute', statement_timestamp());
  BEGIN
    IF owner_id IS NULL THEN
      RETURN false;
    END IF;
    INSERT INTO public.user_ai_quota AS quota (user_id, window_start, request_count)
      VALUES (owner_id, current_window, 1)
      ON CONFLICT (user_id) DO UPDATE SET
        window_start = excluded.window_start,
        request_count = CASE WHEN quota.window_start = excluded.window_start THEN quota.request_count + 1 ELSE 1 END
      WHERE quota.window_start < excluded.window_start OR (quota.window_start = excluded.window_start AND quota.request_count < 60);
    RETURN FOUND;
  END;
  $$;

  CREATE OR REPLACE FUNCTION public.save_ritual_memory(
    p_question_ids uuid[], p_life_domain text, p_summary text, p_revision bigint DEFAULT NULL
  )
  RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
  DECLARE
    owner_id uuid := auth.uid();
  BEGIN
    IF owner_id IS NULL THEN
      RAISE insufficient_privilege;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
    IF coalesce(cardinality(p_question_ids), 0) = 0 OR EXISTS (
      SELECT 1 FROM unnest(p_question_ids) AS requested(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.id = requested.id AND q.user_id = owner_id)
    ) THEN
      RETURN;
    END IF;
    IF p_life_domain IS NULL THEN
      IF p_revision IS DISTINCT FROM coalesce(
        (SELECT deletion_revision FROM public.user_ai_state WHERE user_id = owner_id), 0
      ) THEN
        RETURN;
      END IF;
      INSERT INTO public.user_summary_snapshots (user_id, summary_text, updated_at)
        VALUES (owner_id, p_summary, now())
        ON CONFLICT (user_id) DO UPDATE SET summary_text = excluded.summary_text, updated_at = excluded.updated_at;
    ELSE
      INSERT INTO public.user_area_snapshots (user_id, life_domain, snapshot_text, entry_count, updated_at)
        VALUES (owner_id, p_life_domain, p_summary, (
          SELECT greatest(1, count(DISTINCT qa.question_id)) FROM public.question_analysis qa
          WHERE qa.user_id = owner_id AND qa.analysis_json->>'life_domain' = p_life_domain
        ), now())
        ON CONFLICT (user_id, life_domain) DO UPDATE SET
          snapshot_text = excluded.snapshot_text, entry_count = excluded.entry_count, updated_at = excluded.updated_at;
    END IF;
  END;
  $$;

  REVOKE ALL ON FUNCTION public.save_ritual(uuid, jsonb) FROM PUBLIC, anon;
  REVOKE ALL ON FUNCTION public.delete_ritual(uuid, uuid[]) FROM PUBLIC, anon;
  REVOKE ALL ON FUNCTION public.consume_ai_quota() FROM PUBLIC, anon;
  REVOKE ALL ON FUNCTION public.save_ritual_memory(uuid[], text, text, bigint) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.save_ritual(uuid, jsonb) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.delete_ritual(uuid, uuid[]) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.consume_ai_quota() TO authenticated;
  GRANT EXECUTE ON FUNCTION public.save_ritual_memory(uuid[], text, text, bigint) TO authenticated;

  -- ==========================================================
  -- VECTOR SIMILARITY SEARCH FUNCTION (RAG RETRIEVAL)
  -- ==========================================================

  CREATE OR REPLACE FUNCTION match_question_analysis (
    query_embedding vector(768),
    match_threshold float,
    match_count int,
    p_user_id uuid DEFAULT NULL
  )
  RETURNS TABLE (
    id uuid,
    question_id uuid,
    analysis_json jsonb,
    similarity float
  )
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = pg_catalog, public, extensions
  AS $$
  BEGIN
    -- Never trust p_user_id as a source of identity. Only auth.uid() counts.
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Unauthorized: authentication required';
    END IF;

    RETURN QUERY
    SELECT
      qa.id,
      qa.question_id,
      qa.analysis_json,
      1 - (qa.embedding <=> query_embedding) AS similarity
    FROM public.question_analysis qa
    WHERE qa.user_id = auth.uid()
      AND qa.embedding_model = 'gemini-embedding-001'
      AND 1 - (qa.embedding <=> query_embedding) > match_threshold
    ORDER BY qa.embedding <=> query_embedding
    LIMIT match_count;
  END;
  $$;
