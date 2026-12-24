create table if not exists holder_snapshots (
  id bigserial primary key,
  mint text not null,
  taken_at timestamptz not null default now(),
  kind text not null default 'scan',
  symbol text not null default '',
  supply text not null default '0',
  holders jsonb not null
);

create index if not exists holder_snapshots_mint_taken on holder_snapshots (mint, taken_at desc);
