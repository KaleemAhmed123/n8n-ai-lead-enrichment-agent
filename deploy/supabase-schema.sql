-- Supabase / Postgres schema for the Apollo-export intelligence tool.
-- Run this once in the Supabase SQL Editor (or psql) before deploying.
-- Mirrors the local file store: packages, their uploaded rows, append-only
-- results (latest per row_id wins), and daily token usage per provider.

create table if not exists packages (
    id              uuid primary key,
    name            text        not null,
    icp_description text        default '',
    what_we_sell    text        default '',
    extra_context   text        default '',
    status          text        not null default 'new',   -- new|uploaded|running|paused|done|error
    total           int         not null default 0,
    done            int         not null default 0,
    errors          int         not null default 0,
    resume_at       timestamptz,
    pause_reason    text,
    summary         jsonb       not null default '{}'::jsonb,
    created_at      timestamptz not null default now()
);

-- One row per uploaded company (the parsed export row + its stable id).
create table if not exists package_rows (
    package_id  uuid    not null references packages(id) on delete cascade,
    row_index   int     not null,
    row_id      text    not null,
    data        jsonb   not null,
    primary key (package_id, row_index)
);

-- Append-only scoring results. The latest row per (package_id, row_id) is the
-- current result; a 'done' status means that company is finished (idempotency).
create table if not exists results (
    id          bigserial primary key,
    package_id  uuid    not null references packages(id) on delete cascade,
    row_id      text    not null,
    status      text    not null,            -- done|error
    data        jsonb   not null,
    created_at  timestamptz not null default now()
);
create index if not exists results_pkg_idx on results (package_id, id);

-- Daily token usage per provider (for the daily-budget auto-pause).
create table if not exists usage (
    provider    text  not null,
    day         date  not null,
    tokens      bigint not null default 0,
    primary key (provider, day)
);
