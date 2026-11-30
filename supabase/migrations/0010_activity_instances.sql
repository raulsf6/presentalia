-- Activity inventory and per-talk instances.
--
-- A reusable activity definition is owned by a user (`activities.owner_user_id`)
-- and can be assigned to any number of talks. Each assignment is a row in
-- `talk_activities`: the instance carries the per-talk lifecycle
-- (ready -> active -> locked -> closed) and the deck placement (after page N,
-- ordered inside the gap; null = unplaced). The same definition can therefore
-- run in many talks, each with its own results.
--
-- Results (votes, counts, answers, ranking runs) are re-keyed to the instance,
-- so two deliveries of the same poll never share a tally. Guests, rosters and
-- the talks table itself are unchanged: identity stays per talk, exactly as
-- before.
--
-- Once an instance of a definition has left `ready` in any talk, the shared
-- definition is frozen so past results stay faithful; a presenter who wants a
-- variant duplicates the definition. A definition can only be deleted while
-- every instance is still `ready`.
-- ============================================================
-- Definitions become user-owned
-- ============================================================
-- The definition-side lifecycle guard must go before anything updates an
-- activities row: the backfill below rewrites closed activities too, and the
-- guard freezes those. The lifecycle itself moves to the instance, where the
-- talk_activities trigger below re-creates the same automaton.
DROP TRIGGER activities_status_transition_guard ON public.activities;

ALTER TABLE public.activities
ADD COLUMN owner_user_id uuid REFERENCES public.app_users (id) ON DELETE SET NULL;

-- Existing activities belong to the user who created their talk. Rows without
-- an owner keep NULL: ownership is bookkeeping, not access control (talk
-- authorization still decides who may assign).
UPDATE public.activities a
SET
  owner_user_id = t.created_by
FROM
  public.talks t
WHERE
  t.id = a.talk_id;

CREATE INDEX activities_owner_idx ON public.activities (owner_user_id);

-- ============================================================
-- Instances
-- ============================================================
CREATE TABLE public.talk_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  talk_id uuid NOT NULL REFERENCES public.talks (id) ON DELETE CASCADE,
  activity_id uuid NOT NULL REFERENCES public.activities (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'active', 'locked', 'closed')),
  launched_at timestamptz,
  closed_at timestamptz,
  -- Placement in the deck: both set (after page N, ordered in the gap) or
  -- both null (unplaced; the plan editor places it later).
  after_slide integer CHECK (
    after_slide IS NULL
    OR after_slide >= 1
  ),
  position integer CHECK (
    position IS NULL
    OR position >= 0
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (talk_id, activity_id),
  -- Composite-FK target so result rows cannot pair an instance with a
  -- definition it does not belong to.
  UNIQUE (id, activity_id),
  CHECK ((after_slide IS NULL) = (position IS NULL))
);

CREATE INDEX talk_activities_activity_idx ON public.talk_activities (activity_id);

-- One instance per existing activity, carrying its lifecycle and placement.
INSERT INTO
  public.talk_activities (
    talk_id,
    activity_id,
    status,
    launched_at,
    closed_at,
    after_slide,
    position,
    created_at
  )
SELECT
  a.talk_id,
  a.id,
  a.status,
  a.launched_at,
  a.closed_at,
  d.after_slide,
  d.position,
  a.created_at
FROM
  public.activities a
  LEFT JOIN public.talk_deck_activities d ON d.activity_id = a.id;

-- Placements now live on the instance.
DROP TABLE public.talk_deck_activities;

-- ============================================================
-- Instance guards
-- ============================================================
-- The lifecycle moves from the definition to the instance. Same transitions,
-- plus identity is immutable and closed instances are read-only.
CREATE OR REPLACE FUNCTION public.guard_activity_status_transition () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if new.talk_id <> old.talk_id or new.activity_id <> old.activity_id then
    raise exception 'activity assignment is immutable';
  end if;  if old.status = 'closed' then
    if new is distinct from old then
      raise exception 'closed activities are immutable';
    end if;
    return new;
  end if;

  if new.status = old.status then
    return new;
  end if;

  if (old.status = 'ready' and new.status = 'active')
     or (old.status = 'active' and new.status = 'locked')
     or (old.status = 'active' and new.status = 'closed')
     or (old.status = 'locked' and new.status = 'closed') then
    return new;
  end if;

  raise exception 'invalid activity status transition % -> %', old.status, new.status;
end;
$$;

-- The activities-side trigger was dropped at the top of this migration,
-- before the backfills; the re-pointed automaton now guards the instance.
CREATE TRIGGER talk_activities_status_transition_guard
BEFORE UPDATE ON public.talk_activities FOR EACH ROW
EXECUTE FUNCTION public.guard_activity_status_transition ();

-- One live activity per talk (locked still counts as live). Replaces
-- activities_one_active_per_talk.
CREATE UNIQUE INDEX talk_activities_one_live ON public.talk_activities (talk_id)
WHERE
  status IN ('active', 'locked');

-- An instance can only be removed from a talk while it is ready. A talk
-- cascade is allowed: the talk row is already gone when the instance cascade
-- fires, so the guard only blocks a live unassign.
CREATE FUNCTION public.guard_talk_activity_delete () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if old.status <> 'ready'
     and exists (select 1 from public.talks where id = old.talk_id) then
    raise exception 'started activities cannot be removed from a talk';
  end if;
  return old;
end;
$$;

CREATE TRIGGER talk_activities_delete_guard
BEFORE DELETE ON public.talk_activities FOR EACH ROW
EXECUTE FUNCTION public.guard_talk_activity_delete ();

-- A definition cannot be deleted once it has run in any talk: those results
-- hang off its instances. Ready instances cascade with it harmlessly.
CREATE FUNCTION public.guard_activity_delete () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if exists (
    select 1 from public.talk_activities
    where activity_id = old.id and status <> 'ready'
  ) then
    raise exception 'activities that have run in a talk cannot be deleted';
  end if;
  return old;
end;
$$;

CREATE TRIGGER activities_delete_guard
BEFORE DELETE ON public.activities FOR EACH ROW
EXECUTE FUNCTION public.guard_activity_delete ();

-- ============================================================
-- Results re-keyed to the instance
-- ============================================================
-- The write guards below reject updates to existing rows; drop them for the
-- backfill and recreate them re-pointed afterwards.
DROP TRIGGER text_answers_write_guard ON public.text_answers;

DROP TRIGGER cloud_answers_write_guard ON public.cloud_answers;

DROP TRIGGER text_ranking_runs_guard ON public.text_ranking_runs;

-- Polls ------------------------------------------------------
ALTER TABLE public.poll_votes
ADD COLUMN instance_id uuid;

UPDATE public.poll_votes pv
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = pv.poll_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.poll_votes
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.poll_votes
DROP CONSTRAINT poll_votes_pkey;

ALTER TABLE public.poll_votes
ADD CONSTRAINT poll_votes_talk_activity_fkey FOREIGN KEY (instance_id, poll_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

ALTER TABLE public.poll_votes
ADD PRIMARY KEY (instance_id, poll_id, voter_key);

ALTER TABLE public.poll_vote_counts
ADD COLUMN instance_id uuid;

UPDATE public.poll_vote_counts pvc
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = pvc.poll_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.poll_vote_counts
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.poll_vote_counts
DROP CONSTRAINT poll_vote_counts_pkey;

ALTER TABLE public.poll_vote_counts
ADD CONSTRAINT poll_vote_counts_talk_activity_fkey FOREIGN KEY (instance_id, poll_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

ALTER TABLE public.poll_vote_counts
ADD PRIMARY KEY (instance_id, poll_id, option_id);

-- Quizzes ----------------------------------------------------
ALTER TABLE public.quiz_votes
ADD COLUMN instance_id uuid;

UPDATE public.quiz_votes qv
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = qv.quiz_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.quiz_votes
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.quiz_votes
DROP CONSTRAINT quiz_votes_pkey;

ALTER TABLE public.quiz_votes
ADD CONSTRAINT quiz_votes_talk_activity_fkey FOREIGN KEY (instance_id, quiz_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

ALTER TABLE public.quiz_votes
ADD PRIMARY KEY (instance_id, quiz_id, voter_key);

ALTER TABLE public.quiz_vote_counts
ADD COLUMN instance_id uuid;

UPDATE public.quiz_vote_counts qvc
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = qvc.quiz_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.quiz_vote_counts
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.quiz_vote_counts
DROP CONSTRAINT quiz_vote_counts_pkey;

ALTER TABLE public.quiz_vote_counts
ADD CONSTRAINT quiz_vote_counts_talk_activity_fkey FOREIGN KEY (instance_id, quiz_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

ALTER TABLE public.quiz_vote_counts
ADD PRIMARY KEY (instance_id, quiz_id, option_id);

-- Text answers and ranking runs ------------------------------
ALTER TABLE public.text_answers
ADD COLUMN instance_id uuid;

UPDATE public.text_answers ta_row
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = ta_row.activity_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.text_answers
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.text_answers
ADD CONSTRAINT text_answers_talk_activity_fkey FOREIGN KEY (instance_id, activity_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

DROP INDEX public.text_answers_activity_user_unique;

DROP INDEX public.text_answers_activity_guest_unique;

DROP INDEX public.text_answers_activity_idx;

CREATE UNIQUE INDEX text_answers_instance_activity_user_unique ON public.text_answers (instance_id, activity_id, user_id);

CREATE UNIQUE INDEX text_answers_instance_activity_guest_unique ON public.text_answers (instance_id, activity_id, guest_id)
WHERE
  guest_id IS NOT NULL;

CREATE INDEX text_answers_instance_activity_idx ON public.text_answers (instance_id, activity_id, created_at, id);

ALTER TABLE public.text_ranking_runs
ADD COLUMN instance_id uuid;

UPDATE public.text_ranking_runs trr
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = trr.activity_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.text_ranking_runs
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.text_ranking_runs
ADD CONSTRAINT text_ranking_runs_talk_activity_fkey FOREIGN KEY (instance_id, activity_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

DROP INDEX public.text_ranking_runs_one_running;

DROP INDEX public.text_ranking_runs_one_published;

CREATE UNIQUE INDEX text_ranking_runs_one_running ON public.text_ranking_runs (instance_id, activity_id)
WHERE
  status = 'running';

CREATE UNIQUE INDEX text_ranking_runs_one_published ON public.text_ranking_runs (instance_id, activity_id)
WHERE
  published_at IS NOT NULL;

-- Idea cloud -------------------------------------------------
ALTER TABLE public.cloud_answers
ADD COLUMN instance_id uuid;

UPDATE public.cloud_answers ca
SET
  instance_id = ta.id
FROM
  public.activities a
  INNER JOIN public.talk_activities ta ON ta.activity_id = a.id
WHERE
  a.id = ca.activity_id
  AND ta.talk_id = a.talk_id;

ALTER TABLE public.cloud_answers
ALTER COLUMN instance_id
SET NOT NULL;

ALTER TABLE public.cloud_answers
ADD CONSTRAINT cloud_answers_talk_activity_fkey FOREIGN KEY (instance_id, activity_id) REFERENCES public.talk_activities (id, activity_id) ON DELETE CASCADE;

DROP INDEX public.cloud_answers_activity_user_unique;

DROP INDEX public.cloud_answers_activity_guest_unique;

DROP INDEX public.cloud_answers_activity_idx;

CREATE UNIQUE INDEX cloud_answers_instance_activity_user_unique ON public.cloud_answers (instance_id, activity_id, user_id);

CREATE UNIQUE INDEX cloud_answers_instance_activity_guest_unique ON public.cloud_answers (instance_id, activity_id, guest_id)
WHERE
  guest_id IS NOT NULL;

CREATE INDEX cloud_answers_instance_activity_idx ON public.cloud_answers (instance_id, activity_id, created_at, id);

-- ============================================================
-- Count triggers re-keyed
-- ============================================================
CREATE OR REPLACE FUNCTION public.bump_vote_count () returns trigger language plpgsql security definer
SET
  search_path = public AS $$
begin
  insert into public.poll_vote_counts (instance_id, poll_id, option_id, votes)
  values (new.instance_id, new.poll_id, new.option_id, 1)
  on conflict (instance_id, poll_id, option_id)
  do update set votes = public.poll_vote_counts.votes + 1;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.drop_vote_count () returns trigger language plpgsql security definer
SET
  search_path = public AS $$
begin
  update public.poll_vote_counts
  set votes = greatest(votes - 1, 0)
  where instance_id = old.instance_id
    and poll_id = old.poll_id
    and option_id = old.option_id;
  return old;
end;
$$;

CREATE OR REPLACE FUNCTION public.bump_quiz_vote_count () returns trigger language plpgsql security definer
SET
  search_path = public AS $$
begin
  insert into public.quiz_vote_counts (instance_id, quiz_id, option_id, votes)
  values (new.instance_id, new.quiz_id, new.option_id, 1)
  on conflict (instance_id, quiz_id, option_id)
  do update set votes = public.quiz_vote_counts.votes + 1;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.drop_quiz_vote_count () returns trigger language plpgsql security definer
SET
  search_path = public AS $$
begin
  update public.quiz_vote_counts
  set votes = greatest(votes - 1, 0)
  where instance_id = old.instance_id
    and quiz_id = old.quiz_id
    and option_id = old.option_id;
  return old;
end;
$$;

-- ============================================================
-- Freeze guards: a definition that has run anywhere is frozen
-- ============================================================
CREATE OR REPLACE FUNCTION public.guard_text_activity_update () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if exists (
    select 1 from public.talk_activities
    where activity_id = new.activity_id and status <> 'ready'
  ) then
    raise exception 'text activity configuration is frozen after launch';
  end if;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.guard_cloud_activity_update () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if exists (
    select 1 from public.talk_activities
    where activity_id = new.activity_id and status <> 'ready'
  ) then
    raise exception 'idea cloud configuration is frozen after launch';
  end if;
  return new;
end;
$$;

CREATE FUNCTION public.guard_poll_activity_update () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if exists (
    select 1 from public.talk_activities
    where activity_id = new.activity_id and status <> 'ready'
  ) then
    raise exception 'poll configuration is frozen after launch';
  end if;
  return new;
end;
$$;

CREATE TRIGGER polls_freeze_guard
BEFORE UPDATE ON public.polls FOR EACH ROW
EXECUTE FUNCTION public.guard_poll_activity_update ();

CREATE FUNCTION public.guard_poll_option_write () returns trigger language plpgsql
SET
  search_path = public AS $$
declare
  target_poll_id uuid;
begin
  if tg_op = 'DELETE' then
    target_poll_id := old.poll_id;
    if not exists (select 1 from public.polls where activity_id = target_poll_id) then
      return old;
    end if;
  else
    target_poll_id := new.poll_id;
  end if;

  if exists (
    select 1 from public.talk_activities
    where activity_id = target_poll_id and status <> 'ready'
  ) then
    raise exception 'poll options are frozen after launch';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

CREATE TRIGGER poll_options_freeze_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.poll_options FOR EACH ROW
EXECUTE FUNCTION public.guard_poll_option_write ();

CREATE FUNCTION public.guard_quiz_activity_update () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if exists (
    select 1 from public.talk_activities
    where activity_id = new.activity_id and status <> 'ready'
  ) then
    raise exception 'quiz configuration is frozen after launch';
  end if;
  return new;
end;
$$;

CREATE TRIGGER quizzes_freeze_guard
BEFORE UPDATE ON public.quizzes FOR EACH ROW
EXECUTE FUNCTION public.guard_quiz_activity_update ();

CREATE FUNCTION public.guard_quiz_option_write () returns trigger language plpgsql
SET
  search_path = public AS $$
declare
  target_quiz_id uuid;
begin
  if tg_op = 'DELETE' then
    target_quiz_id := old.quiz_id;
    if not exists (select 1 from public.quizzes where activity_id = target_quiz_id) then
      return old;
    end if;
  else
    target_quiz_id := new.quiz_id;
  end if;

  if exists (
    select 1 from public.talk_activities
    where activity_id = target_quiz_id and status <> 'ready'
  ) then
    raise exception 'quiz options are frozen after launch';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

CREATE TRIGGER quiz_options_freeze_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.quiz_options FOR EACH ROW
EXECUTE FUNCTION public.guard_quiz_option_write ();

-- ============================================================
-- Answer write guards, re-pointed to the instance
-- ============================================================
CREATE OR REPLACE FUNCTION public.guard_text_answer_write () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if tg_op = 'INSERT' then
    if (new.user_id is null) = (new.guest_id is null) then
      raise exception 'answers require an author';
    end if;
    if not exists (
      select 1 from public.talk_activities
      where id = new.instance_id
        and activity_id = new.activity_id
        and status = 'active'
    ) then
      raise exception 'answers are only accepted while the activity is active';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- The only permitted update is the auth.users cascade: the slot survives,
    -- the author disappears, and the body is forced to the removal notice.
    if old.user_id is not null
       and new.user_id is null
       and new.guest_id is null
       and new.id = old.id
       and new.instance_id = old.instance_id
       and new.activity_id = old.activity_id
       and new.created_at = old.created_at then
      new.body := '[answer removed]';
      return new;
    end if;
    raise exception 'answers are immutable';
  end if;

  -- A direct delete is refused while the instance still exists. A guest
  -- cascade and a talk/instance cascade are allowed: in a cascade the
  -- instance row is already gone.
  if exists (
    select 1 from public.talk_activities
    where id = old.instance_id and activity_id = old.activity_id
  ) and (
    old.guest_id is null
    or exists (
      select 1 from public.talk_guests where id = old.guest_id
    )
  ) then
    raise exception 'answers cannot be deleted directly';
  end if;
  return old;
end;
$$;

CREATE TRIGGER text_answers_write_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.text_answers FOR EACH ROW
EXECUTE FUNCTION public.guard_text_answer_write ();

CREATE OR REPLACE FUNCTION public.guard_cloud_answer_write () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if tg_op = 'INSERT' then
    if (new.user_id is null) = (new.guest_id is null) then
      raise exception 'ideas require an author';
    end if;
    if not exists (
      select 1 from public.talk_activities
      where id = new.instance_id
        and activity_id = new.activity_id
        and status = 'active'
    ) then
      raise exception 'ideas are only accepted while the activity is active';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    raise exception 'ideas are immutable';
  end if;

  -- A direct delete is refused while the instance still exists and the
  -- author's row is alive. The Auth-user, guest, and talk cascades are
  -- allowed: by the time they fire, the instance or author row is gone.
  if exists (
    select 1 from public.talk_activities
    where id = old.instance_id and activity_id = old.activity_id
  ) and (
    (
      old.user_id is not null
      and exists (select 1 from auth.users where id = old.user_id)
    )
    or (
      old.guest_id is not null
      and exists (select 1 from public.talk_guests where id = old.guest_id)
    )
  ) then
    raise exception 'ideas cannot be deleted directly';
  end if;
  return old;
end;
$$;

CREATE TRIGGER cloud_answers_write_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.cloud_answers FOR EACH ROW
EXECUTE FUNCTION public.guard_cloud_answer_write ();

-- The ranking-run guard keeps its published-immutability rule. Its delete
-- check must now also allow the talk cascade: the instance is already gone
-- when the run's cascade fires, while the shared definition still exists.
CREATE OR REPLACE FUNCTION public.guard_text_ranking_run_write () returns trigger language plpgsql
SET
  search_path = public AS $$
begin
  if tg_op = 'UPDATE' then
    if old.status in ('succeeded', 'failed') or old.published_at is not null then
      raise exception 'published ranking runs are immutable';
    end if;
    return new;
  end if;

  if exists (
    select 1 from public.text_activities where activity_id = old.activity_id
  ) and exists (
    select 1 from public.talk_activities where id = old.instance_id
  ) then
    raise exception 'ranking runs cannot be deleted directly';
  end if;
  return old;
end;
$$;

-- Only the trigger was dropped for the backfill; the guard body is the one
-- defined above.
CREATE TRIGGER text_ranking_runs_guard
BEFORE UPDATE OR DELETE ON public.text_ranking_runs FOR EACH ROW
EXECUTE FUNCTION public.guard_text_ranking_run_write ();

-- ============================================================
-- Retire the definition-side lifecycle
-- ============================================================
DROP INDEX public.activities_one_active_per_talk;

ALTER TABLE public.activities
DROP COLUMN talk_id,
DROP COLUMN status,
DROP COLUMN launched_at,
DROP COLUMN closed_at;

-- ============================================================
-- Grants
-- ============================================================
REVOKE ALL ON TABLE public.talk_activities
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_activity_status_transition ()
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_talk_activity_delete ()
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_activity_delete ()
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_poll_activity_update ()
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_poll_option_write ()
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_quiz_activity_update ()
FROM
  PUBLIC,
  anon,
  authenticated;

REVOKE ALL ON FUNCTION public.guard_quiz_option_write ()
FROM
  PUBLIC,
  anon,
  authenticated;
