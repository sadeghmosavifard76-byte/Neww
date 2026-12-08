-- ============================================================================
-- Emperor Leather CRM — Production Supabase Row-Level Security (RLS) Policies
-- ============================================================================
-- Architecture notes:
-- 1. Roles are stored in a dedicated `public.user_profiles` table managed ONLY
--    by admins/service-role — NEVER trusted from client-writable user_metadata.
-- 2. Every table enables AND forces RLS (default-deny for all operations).
-- 3. Public customer order links (`link_orders`) allow anonymous INSERT only,
--    with strict server-side column defaults and zero read/update/delete access.
-- 4. Private/financial tables (`customers`, `accounting_entries`, `expenses`)
--    are strictly isolated to `admin` and `accountant` roles.
-- 5. `audit_log` is append-only: authenticated users may INSERT entries for
--    their own actions, only `admin` may SELECT, and NO role may UPDATE/DELETE.
-- ============================================================================

-- 1. Helper function: resolve verified role for current authenticated user
create or replace function public.current_app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select up.role
      from public.user_profiles up
      where up.user_id = auth.uid()
        and up.active = true
      limit 1
    ),
    'none'
  );
$$;

revoke all on function public.current_app_role() from public;
grant execute on function public.current_app_role() to authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_app_role() = 'admin';
$$;

create or replace function public.can_access_private()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_app_role() in ('admin', 'accountant');
$$;

create or replace function public.is_active_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_app_role() in ('admin', 'accountant', 'operator', 'packer', 'staff');
$$;

revoke all on function public.is_admin() from public;
revoke all on function public.can_access_private() from public;
revoke all on function public.is_active_staff() from public;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.can_access_private() to authenticated;
grant execute on function public.is_active_staff() to authenticated;

-- ============================================================================
-- 2. user_profiles (RBAC source of truth — prevents self-privilege escalation)
-- ============================================================================
alter table public.user_profiles enable row level security;
alter table public.user_profiles force row level security;

drop policy if exists "user_profiles_select_self_or_admin" on public.user_profiles;
create policy "user_profiles_select_self_or_admin"
  on public.user_profiles
  for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "user_profiles_admin_write" on public.user_profiles;
create policy "user_profiles_admin_write"
  on public.user_profiles
  for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ============================================================================
-- 3. orders (staff read/write, soft-delete only via archived = true)
-- ============================================================================
alter table public.orders enable row level security;
alter table public.orders force row level security;

drop policy if exists "orders_staff_select" on public.orders;
create policy "orders_staff_select"
  on public.orders
  for select
  to authenticated
  using (public.is_active_staff());

drop policy if exists "orders_staff_insert" on public.orders;
create policy "orders_staff_insert"
  on public.orders
  for insert
  to authenticated
  with check (
    public.current_app_role() in ('admin', 'operator', 'staff')
    and coalesce(archived, false) = false
  );

drop policy if exists "orders_staff_update" on public.orders;
create policy "orders_staff_update"
  on public.orders
  for update
  to authenticated
  using (public.is_active_staff())
  with check (
    public.is_active_staff()
    -- Prevent non-admin from un-archiving previously archived orders
    and (public.is_admin() or archived = true or not exists (
      select 1 from public.orders old_row
      where old_row.id = orders.id and old_row.archived = true
    ))
  );

-- No DELETE policy on public.orders -> hard deletes are denied for all roles.

-- ============================================================================
-- 4. link_orders (public INSERT-only; staff review; admin soft-delete)
-- ============================================================================
alter table public.link_orders enable row level security;
alter table public.link_orders force row level security;

drop policy if exists "link_orders_public_insert" on public.link_orders;
create policy "link_orders_public_insert"
  on public.link_orders
  for insert
  to anon, authenticated
  with check (
    status = 'new'
    and reviewed_by is null
    and reviewed_at is null
    and order_id is null
    and deleted_at is null
    and char_length(trim(coalesce(name, ''))) between 1 and 80
    and char_length(trim(coalesce(phone, ''))) between 7 and 24
    and char_length(trim(coalesce(product, ''))) between 1 and 160
    and coalesce(amount, 0) >= 0
  );

drop policy if exists "link_orders_staff_select" on public.link_orders;
create policy "link_orders_staff_select"
  on public.link_orders
  for select
  to authenticated
  using (public.is_active_staff());

drop policy if exists "link_orders_staff_review" on public.link_orders;
create policy "link_orders_staff_review"
  on public.link_orders
  for update
  to authenticated
  using (public.current_app_role() in ('admin', 'operator', 'staff'))
  with check (
    public.current_app_role() in ('admin', 'operator', 'staff')
    -- Only admin may set deleted_at (soft-delete)
    and (deleted_at is null or public.is_admin())
  );

-- ============================================================================
-- 5. customers (private CRM data — admin & accountant only)
-- ============================================================================
alter table public.customers enable row level security;
alter table public.customers force row level security;

drop policy if exists "customers_private_select" on public.customers;
create policy "customers_private_select"
  on public.customers
  for select
  to authenticated
  using (public.can_access_private());

drop policy if exists "customers_private_insert" on public.customers;
create policy "customers_private_insert"
  on public.customers
  for insert
  to authenticated
  with check (public.can_access_private());

drop policy if exists "customers_private_update" on public.customers;
create policy "customers_private_update"
  on public.customers
  for update
  to authenticated
  using (public.can_access_private())
  with check (public.can_access_private());

-- ============================================================================
-- 6. accounting_entries & expenses (admin & accountant; closed period lock)
-- ============================================================================
alter table public.accounting_entries enable row level security;
alter table public.accounting_entries force row level security;

drop policy if exists "accounting_select" on public.accounting_entries;
create policy "accounting_select"
  on public.accounting_entries
  for select
  to authenticated
  using (public.can_access_private());

drop policy if exists "accounting_insert" on public.accounting_entries;
create policy "accounting_insert"
  on public.accounting_entries
  for insert
  to authenticated
  with check (public.can_access_private());

drop policy if exists "accounting_update" on public.accounting_entries;
create policy "accounting_update"
  on public.accounting_entries
  for update
  to authenticated
  using (public.can_access_private() and (public.is_admin() or coalesce(period_closed, false) = false))
  with check (public.can_access_private() and (public.is_admin() or coalesce(period_closed, false) = false));

alter table public.expenses enable row level security;
alter table public.expenses force row level security;

drop policy if exists "expenses_select" on public.expenses;
create policy "expenses_select"
  on public.expenses
  for select
  to authenticated
  using (public.can_access_private());

drop policy if exists "expenses_write" on public.expenses;
create policy "expenses_write"
  on public.expenses
  for insert
  to authenticated
  with check (public.can_access_private());

drop policy if exists "expenses_update" on public.expenses;
create policy "expenses_update"
  on public.expenses
  for update
  to authenticated
  using (public.can_access_private())
  with check (public.can_access_private());

-- ============================================================================
-- 7. team_chat & support_chat (active staff collaboration)
-- ============================================================================
alter table public.team_chat enable row level security;
alter table public.team_chat force row level security;

drop policy if exists "team_chat_staff_select" on public.team_chat;
create policy "team_chat_staff_select"
  on public.team_chat
  for select
  to authenticated
  using (public.is_active_staff());

drop policy if exists "team_chat_staff_insert" on public.team_chat;
create policy "team_chat_staff_insert"
  on public.team_chat
  for insert
  to authenticated
  with check (public.is_active_staff() and sender_id = auth.uid());

drop policy if exists "team_chat_author_or_admin_update" on public.team_chat;
create policy "team_chat_author_or_admin_update"
  on public.team_chat
  for update
  to authenticated
  using (sender_id = auth.uid() or public.is_admin())
  with check (sender_id = auth.uid() or public.is_admin());

alter table public.support_chat enable row level security;
alter table public.support_chat force row level security;

drop policy if exists "support_chat_staff_select" on public.support_chat;
create policy "support_chat_staff_select"
  on public.support_chat
  for select
  to authenticated
  using (public.is_active_staff());

drop policy if exists "support_chat_staff_write" on public.support_chat;
create policy "support_chat_staff_write"
  on public.support_chat
  for insert
  to authenticated
  with check (public.is_active_staff());

drop policy if exists "support_chat_staff_update" on public.support_chat;
create policy "support_chat_staff_update"
  on public.support_chat
  for update
  to authenticated
  using (public.is_active_staff())
  with check (public.is_active_staff());

-- ============================================================================
-- 8. audit_log (strictly append-only; admin read-only; no UPDATE/DELETE)
-- ============================================================================
alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;

drop policy if exists "audit_log_admin_select" on public.audit_log;
create policy "audit_log_admin_select"
  on public.audit_log
  for select
  to authenticated
  using (public.is_admin());

drop policy if exists "audit_log_authenticated_insert" on public.audit_log;
create policy "audit_log_authenticated_insert"
  on public.audit_log
  for insert
  to authenticated
  with check (public.is_active_staff() and actor_id = auth.uid());

-- Explicitly NO update or delete policies on audit_log.
