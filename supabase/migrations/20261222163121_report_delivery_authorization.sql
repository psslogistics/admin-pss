-- Service-role-only authorization snapshot for recurring shipment report delivery.
-- No user tokens are persisted and an arbitrary client or employee cannot invoke this RPC.
create or replace function public.can_deliver_employee_report(target_employee uuid,target_client uuid)
returns boolean language sql stable security invoker
set search_path = pg_catalog, public
as $$
  select current_user = 'service_role'
    and exists (select 1 from public.profiles p join public.employee_profiles ep on ep.user_id=p.id
      where p.id=target_employee and p.status='active' and coalesce(p.must_change_password,false)=false and ep.employment_status='active')
    and exists (select 1 from public.employee_client_assignments a join public.client_accounts c on c.id=a.client_id
      where a.employee_user_id=target_employee and a.client_id=target_client and a.is_active=true and c.status='active')
    and exists (select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id
      where ur.user_id=target_employee and ur.is_active=true and r.scope='employee')
    and not exists (
      select 1 from unnest(array['admin.reports.view','admin.reports.export','admin.reports.schedule']) as required(permission_key)
      where exists (select 1 from public.employee_permission_overrides o where o.employee_user_id=target_employee and o.permission_key=required.permission_key and o.mode='revoke')
        or not (exists (select 1 from public.employee_permission_overrides o where o.employee_user_id=target_employee and o.permission_key=required.permission_key and o.mode='grant')
          or exists (select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id join public.role_permissions rp on rp.role_id=ur.role_id
            where ur.user_id=target_employee and ur.is_active=true and r.scope='employee' and rp.permission_key=required.permission_key))
    );
$$;
revoke all on function public.can_deliver_employee_report(uuid,uuid) from public, anon, authenticated;
grant execute on function public.can_deliver_employee_report(uuid,uuid) to service_role;
