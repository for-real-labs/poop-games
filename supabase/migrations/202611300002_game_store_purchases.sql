-- Keep transaction markers after account deletion so StoreKit cannot replay a purchase.
create table public.game_credit_purchases (
  environment text not null,
  transaction_id text not null,
  user_id uuid references auth.users on delete set null,
  product_id text not null,
  credits integer not null check (credits>0),
  refunded boolean not null,
  latest_event_at bigint,
  created_at timestamptz not null default now(),
  confirmation_sent_at timestamptz,
  confirmation_next_attempt_at timestamptz not null default now(),
  primary key(environment,transaction_id)
);
alter table public.game_credit_purchases enable row level security;
revoke all on public.game_credit_purchases from public,anon,authenticated;
grant select,update on public.game_credit_purchases to service_role;

create function public.apply_game_credit_purchase(
  store_environment text, purchase_id text, uid uuid, sku text, amount integer, is_refund boolean, event_at bigint default null
) returns void
language plpgsql security definer set search_path=public as $$
declare purchase game_credit_purchases; inserted boolean;
begin
  if not is_refund then perform ensure_game_account(uid); end if;
  perform 1 from game_accounts where user_id=uid for update;
  insert into game_credit_purchases(environment,transaction_id,user_id,product_id,credits,refunded,latest_event_at)
    values(store_environment,purchase_id,(select id from auth.users where id=uid),sku,amount,is_refund,event_at)
    on conflict do nothing;
  inserted:=found;
  select * into purchase from game_credit_purchases
    where environment=store_environment and transaction_id=purchase_id for update;
  if purchase.product_id<>sku or purchase.credits<>amount then raise exception 'Purchase mismatch'; end if;
  if inserted then
    if not is_refund then
      update game_accounts set paid_credits=paid_credits+amount where user_id=uid;
    end if;
  elsif event_at is null then
    if purchase.user_id is distinct from uid or purchase.refunded then raise exception 'Purchase unavailable'; end if;
  elsif purchase.latest_event_at is null or event_at>purchase.latest_event_at then
    update game_credit_purchases set refunded=is_refund,latest_event_at=event_at
      where environment=store_environment and transaction_id=purchase_id;
    if purchase.refunded<>is_refund then
      update game_accounts set paid_credits=paid_credits+case when is_refund then -amount else amount end
        where user_id=purchase.user_id;
    end if;
  end if;
end $$;
revoke execute on function public.reserve_metered_game_job(uuid,uuid,uuid,text,integer),
  public.complete_metered_game_job(uuid,text,text,bigint),
  public.apply_game_credit_purchase(text,text,uuid,text,integer,boolean,bigint) from public,anon,authenticated;
grant execute on function public.reserve_metered_game_job(uuid,uuid,uuid,text,integer),
  public.complete_metered_game_job(uuid,text,text,bigint),
  public.apply_game_credit_purchase(text,text,uuid,text,integer,boolean,bigint) to service_role;

-- Apple reviews the first consumables using sandbox-signed transactions. Limit
-- credits funded by the service during review to one sandbox grant per pack.
create function public.apply_sandbox_game_credit_purchase(
  store_environment text, purchase_id text, uid uuid, sku text, amount integer, is_refund boolean
) returns void
language plpgsql security definer set search_path=public as $$
begin
  if store_environment is distinct from 'Sandbox' or is_refund is distinct from false then
    raise exception 'Invalid sandbox credit purchase';
  end if;
  perform ensure_game_account(uid);
  if exists(select 1 from game_credit_purchases
      where environment='Sandbox' and user_id=uid and product_id=sku and transaction_id<>purchase_id) then
    raise exception 'This pack was already tested on this account.';
  end if;
  perform apply_game_credit_purchase(store_environment,purchase_id,uid,sku,amount,false);
end $$;
revoke execute on function public.apply_sandbox_game_credit_purchase(text,text,uuid,text,integer,boolean)
  from public,anon,authenticated;
grant execute on function public.apply_sandbox_game_credit_purchase(text,text,uuid,text,integer,boolean)
  to service_role;
