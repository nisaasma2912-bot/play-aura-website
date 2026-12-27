-- Anonymous game reactions: one vote per browser token per game.
create table if not exists public.game_reactions (
  id uuid primary key default gen_random_uuid(),
  game_id text not null,
  visitor_token_hash text not null check (visitor_token_hash ~ '^[a-f0-9]{64}$'),
  reaction text not null check (reaction in ('like', 'unlike')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (game_id, visitor_token_hash)
);
create index if not exists game_reactions_game_reaction_idx
  on public.game_reactions (game_id, reaction);
alter table public.game_reactions enable row level security;
revoke all on public.game_reactions from public, anon, authenticated;

create or replace function public.set_game_reaction(
  p_game_id text,
  p_visitor_token_hash text,
  p_reaction text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_like_count integer; v_unlike_count integer;
begin
  if p_game_id is null or length(trim(p_game_id)) = 0 or length(p_game_id) > 200
     or p_visitor_token_hash !~ '^[a-f0-9]{64}$'
     or p_reaction not in ('like', 'unlike') then
    raise exception 'Invalid reaction';
  end if;
  insert into public.game_reactions(game_id, visitor_token_hash, reaction)
  values (trim(p_game_id), p_visitor_token_hash, p_reaction)
  on conflict (game_id, visitor_token_hash)
  do update set reaction = excluded.reaction, updated_at = now();
  select count(*) filter (where reaction = 'like'),
         count(*) filter (where reaction = 'unlike')
    into v_like_count, v_unlike_count
    from public.game_reactions where game_id = trim(p_game_id);
  return jsonb_build_object('likes', v_like_count, 'unlikes', v_unlike_count, 'reaction', p_reaction);
end;
$$;
revoke all on function public.set_game_reaction(text,text,text) from public;
grant execute on function public.set_game_reaction(text,text,text) to anon, authenticated;

create or replace function public.get_game_reaction_counts()
returns table(game_id text, likes bigint, unlikes bigint)
language sql security definer stable set search_path = public, pg_temp
as $$
  select r.game_id,
         count(*) filter (where r.reaction = 'like') as likes,
         count(*) filter (where r.reaction = 'unlike') as unlikes
  from public.game_reactions r
  where public.is_playaura_admin()
  group by r.game_id
  order by r.game_id;
$$;
revoke all on function public.get_game_reaction_counts() from public, anon;
grant execute on function public.get_game_reaction_counts() to authenticated;

create or replace function public.get_public_game_reaction_totals(p_game_id text)
returns jsonb
language sql security definer stable set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'likes', count(*) filter (where reaction = 'like'),
    'unlikes', count(*) filter (where reaction = 'unlike')
  )
  from public.game_reactions
  where game_id = p_game_id;
$$;
revoke all on function public.get_public_game_reaction_totals(text) from public;
grant execute on function public.get_public_game_reaction_totals(text) to anon, authenticated;
