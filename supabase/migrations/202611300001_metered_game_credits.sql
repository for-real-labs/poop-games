alter table public.game_accounts add column paid_credits integer not null default 0;
alter table public.game_jobs
  add column generation_provider text not null default 'anthropic'
    check (generation_provider in ('anthropic','openai')),
  add column reserved_paid_credits integer not null default 0,
  add column spent_paid_credits integer,
  add column provider_cost_nano_usd bigint;

create or replace function public.fail_game_job(jid uuid, reason text) returns void
language plpgsql security definer set search_path=public as $$
declare job game_jobs; uid uuid;
begin
  select user_id into uid from game_jobs where id=jid;
  perform 1 from game_accounts where user_id=uid for update;
  select * into job from game_jobs where id=jid for update;
  if job.status='pending' then
    update game_jobs set status='failed',error=reason where id=jid;
    update game_accounts set credits=credits+case when job.charged then 1 else 0 end,
      paid_credits=paid_credits+job.reserved_paid_credits where user_id=uid;
  end if;
end $$;

create function public.reserve_metered_game_job(
  uid uuid, jid uuid, gid uuid, instruction text, paid_limit integer
) returns public.game_jobs
language plpgsql security definer set search_path=public as $$
declare account game_accounts; job game_jobs;
begin
  perform ensure_game_account(uid);
  select * into account from game_accounts where user_id=uid for update;
  for job in select * from game_jobs where user_id=uid and status='pending'
      and created_at < now()-interval '10 minutes' loop
    perform fail_game_job(job.id,'Generation interrupted. Your credits were returned.');
  end loop;
  select * into job from game_jobs where id=jid;
  if found then
    if job.user_id<>uid then raise exception 'Request ID unavailable'; end if;
    return job;
  end if;
  if exists(select 1 from game_jobs where user_id=uid and status='pending') then
    raise exception 'A game is already generating';
  end if;
  if gid is not null and not exists(select 1 from created_games where id=gid and user_id=uid) then
    raise exception 'Game not found';
  end if;
  select * into account from game_accounts where user_id=uid;
  -- The legacy RPC still owns starter-credit admission and validation.
  if account.unlimited or account.credits>0 then
    job:=reserve_game_job(uid,jid,gid,instruction);
    update game_jobs set generation_provider='openai' where id=jid returning * into job;
    return job;
  end if;
  if paid_limit is null or paid_limit<=0 then raise exception 'Confirm the credit limit before generating'; end if;
  if account.paid_credits<paid_limit then raise exception 'Add credits to continue'; end if;
  update game_accounts set paid_credits=paid_credits-paid_limit where user_id=uid;
  insert into game_jobs(id,user_id,game_id,prompt,charged,reserved_paid_credits,generation_provider)
    values(jid,uid,gid,instruction,false,paid_limit,'openai') returning * into job;
  return job;
end $$;

create function public.complete_metered_game_job(
  jid uuid, game_title text, game_html text, provider_cost bigint
) returns void
language plpgsql security definer set search_path=public as $$
declare job game_jobs; uid uuid; charged_credits integer;
begin
  select user_id into uid from game_jobs where id=jid;
  perform 1 from game_accounts where user_id=uid for update;
  select * into job from game_jobs where id=jid for update;
  if not found or job.status<>'pending' or job.generation_provider<>'openai' then return; end if;
  if provider_cost is null or provider_cost<=0 then raise exception 'Invalid generation cost'; end if;
  charged_credits:=case when job.reserved_paid_credits>0
    then ceil(provider_cost::numeric/5000000)::integer else 0 end;
  if charged_credits>job.reserved_paid_credits then raise exception 'Generation exceeded credit limit'; end if;
  perform complete_game_job(jid,game_title,game_html);
  update game_jobs set spent_paid_credits=charged_credits,provider_cost_nano_usd=provider_cost where id=jid;
  if job.reserved_paid_credits>0 then
    update game_accounts set paid_credits=paid_credits+job.reserved_paid_credits-charged_credits where user_id=uid;
  end if;
end $$;

revoke execute on function public.reserve_metered_game_job(uuid,uuid,uuid,text,integer),
  public.complete_metered_game_job(uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.reserve_metered_game_job(uuid,uuid,uuid,text,integer),
  public.complete_metered_game_job(uuid,text,text,bigint) to service_role;
