-- =============================================================================
-- امپراطور چرم | اسکیمای استاندارد دیتابیس (PostgreSQL / Supabase + RLS)
-- قابل اجرا در Supabase SQL Editor و قابل انتقال مستقیم به سرور داخلی PostgreSQL
-- =============================================================================

-- ۱. جدول نقش‌ها و مجوزهای کاربران (Server-Side RBAC)
create table if not exists public.user_roles (
  user_id uuid primary key,
  email text not null unique,
  display_name text not null default '',
  role_key text not null default 'viewer'
    check (role_key in ('admin', 'operator', 'packer', 'accountant', 'viewer')),
  has_private_access boolean not null default false,
  created_at timestamptz not null default now()
);

-- ۲. جدول وضعیت همگام‌سازی (تفکیک داده‌های عمومی 'main' و حساس 'priv')
create table if not exists public.app_state (
  id text primary key check (id in ('main', 'priv')),
  data jsonb not null default '{}'::jsonb,
  rev integer not null default 1,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- ۳. جدول پشتیبان‌های روزانه
create table if not exists public.app_backups (
  day text primary key,
  data jsonb not null,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

-- ۴. جدول سفارش‌های ورودی از لینک آنلاین (Link Orders)
create table if not exists public.link_orders (
  id uuid primary key default gen_random_uuid(),
  customer_name text not null,
  phone text not null,
  city text not null default '',
  address text not null default '',
  product text not null,
  amount bigint not null default 0 check (amount >= 0),
  seller text not null default '',
  status text not null default 'new' check (status in ('new', 'imported', 'rejected')),
  created_at timestamptz not null default now()
);

-- ۵. فعال‌سازی Row-Level Security (RLS)
alter table public.user_roles enable row level security;
alter table public.app_state enable row level security;
alter table public.app_backups enable row level security;
alter table public.link_orders enable row level security;

-- تابع کمکی بررسی ادمین
create or replace function public.is_admin()
returns boolean language sql stable security definer as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role_key = 'admin'
  );
$$;

-- تابع کمکی بررسی دسترسی به بخش حساس (مشتریان، CRM، حسابداری)
create or replace function public.can_access_private()
returns boolean language sql stable security definer as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid()
      and (role_key in ('admin', 'accountant', 'operator') or has_private_access = true)
  );
$$;

-- سیاست‌های app_state
drop policy if exists "read_app_state" on public.app_state;
create policy "read_app_state" on public.app_state
for select to authenticated
using (
  id = 'main'
  or (id = 'priv' and public.can_access_private())
);

drop policy if exists "write_app_state" on public.app_state;
create policy "write_app_state" on public.app_state
for all to authenticated
using (
  (id = 'main' and exists (select 1 from public.user_roles where user_id = auth.uid() and role_key <> 'viewer'))
  or (id = 'priv' and public.can_access_private())
)
with check (
  (id = 'main' and exists (select 1 from public.user_roles where user_id = auth.uid() and role_key <> 'viewer'))
  or (id = 'priv' and public.can_access_private())
);

-- سیاست‌های پشتیبان روزانه (فقط ادمین و حسابدار)
drop policy if exists "manage_backups" on public.app_backups;
create policy "manage_backups" on public.app_backups
for all to authenticated
using (public.is_admin())
with check (public.is_admin());

-- سیاست‌های نقش‌ها (هر کاربر نقش خودش را می‌بیند؛ فقط ادمین تغییر می‌دهد)
drop policy if exists "read_own_role" on public.user_roles;
create policy "read_own_role" on public.user_roles
for select to authenticated
using (user_id = auth.uid() or public.is_admin());

drop policy if exists "admin_manage_roles" on public.user_roles;
create policy "admin_manage_roles" on public.user_roles
for all to authenticated
using (public.is_admin())
with check (public.is_admin());
