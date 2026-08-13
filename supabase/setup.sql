-- Scan Visor — shared expeditions schema
-- Run this once in the Supabase SQL editor.

create table if not exists expeditions (
  code text primary key,
  directive text not null default '',
  fulfilled int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists records (
  id bigint generated always as identity primary key,
  code text not null references expeditions(code) on delete cascade,
  subject text not null,
  designation text not null default 'UNCLASSIFIED',
  category text not null default 'RELIC',
  priority text not null default 'STANDARD',
  threat text not null default 'NONE',
  entry text not null default '',
  thumb text,
  created_at timestamptz not null default now(),
  unique (code, subject)
);
create index if not exists records_code_created on records (code, created_at);

create table if not exists facts (
  id bigint generated always as identity primary key,
  code text not null references expeditions(code) on delete cascade,
  fact text not null,
  created_at timestamptz not null default now()
);
create index if not exists facts_code_created on facts (code, created_at);

create table if not exists journal (
  id bigint generated always as identity primary key,
  code text not null references expeditions(code) on delete cascade,
  title text not null default 'FIELD LOG',
  passage text not null,
  created_at timestamptz not null default now()
);
create index if not exists journal_code_created on journal (code, created_at);

-- RLS on, no policies: the anon key can touch nothing.
-- Only the service role key (held by the serverless function) can read/write.
alter table expeditions enable row level security;
alter table records enable row level security;
alter table facts enable row level security;
alter table journal enable row level security;
