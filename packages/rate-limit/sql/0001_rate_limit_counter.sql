-- Fixed-window rate-limit counter reference schema.
-- The caller owns the clock, computes window_start and passes a hashed key.
create table rate_limit_counter (
  key text not null,
  window_start timestamptz not null,
  count integer not null default 1
    constraint rate_limit_counter_count_positive check (count > 0),
  primary key (key, window_start)
);

create index rate_limit_counter_cleanup_idx on rate_limit_counter (window_start);

create function consume_rate_limit_counter(p_key text, p_window_start timestamptz)
returns integer
language plpgsql
as $$
declare
  v_count integer;
begin
  if p_key is null or p_key = '' then
    raise exception 'key must not be empty' using errcode = '22023';
  end if;
  if p_window_start is null then
    raise exception 'window_start must not be null' using errcode = '22023';
  end if;

  insert into rate_limit_counter (key, window_start, count)
  values (p_key, p_window_start, 1)
  on conflict (key, window_start)
  do update set count = rate_limit_counter.count + 1
  returning count into v_count;

  return v_count;
end
$$;
