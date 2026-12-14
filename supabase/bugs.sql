-- Reportes de fallos de Gather in One (botón «Reportar un fallo» de la app y la web).
-- Pégalo entero en Supabase → SQL Editor → Run. Se puede ejecutar varias veces sin romper nada.
-- No toca gm_users ni ninguna otra tabla.
--
-- Seguridad: la tabla tiene RLS y ninguna política: desde la app solo se puede ENVIAR un reporte (con la función de
-- abajo, que pone límites de tamaño). Leerlos, solo tú desde Supabase (Table Editor → gm_bugs).

create table if not exists public.gm_bugs (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  text        text not null,
  images      jsonb not null default '[]',   -- capturas (JPEG en base64, ya reducidas por la app)
  device      jsonb not null default '{}',   -- web o APK, móvil, Android, navegador, versión de la app, idioma, pantalla
  username    text                            -- la cuenta, si había una abierta (puede ir vacío)
);
alter table public.gm_bugs enable row level security;
revoke all on public.gm_bugs from anon, authenticated;

create or replace function public.gm_report(p_text text, p_images jsonb, p_device jsonb, p_user text) returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if p_text is null or length(trim(p_text)) < 3 or length(p_text) > 4000 then raise exception 'BAD_TEXT'; end if;
  if jsonb_typeof(coalesce(p_images, '[]')) <> 'array' or jsonb_array_length(coalesce(p_images, '[]')) > 3
     or length(coalesce(p_images, '[]')::text) > 1500000 then raise exception 'BAD_IMAGES'; end if;
  if length(coalesce(p_device, '{}')::text) > 4000 then raise exception 'BAD_DEVICE'; end if;
  -- como mucho 30 reportes por hora entre todos (que nadie llene la base de datos)
  if (select count(*) from gm_bugs where created_at > now() - interval '1 hour') >= 30 then raise exception 'TOO_MANY'; end if;
  insert into gm_bugs (text, images, device, username)
    values (p_text, coalesce(p_images, '[]'), coalesce(p_device, '{}'), nullif(lower(p_user), '')) returning id into new_id;
  return new_id;
end $$;
revoke all on function public.gm_report(text, jsonb, jsonb, text) from public;
grant execute on function public.gm_report(text, jsonb, jsonb, text) to anon, authenticated;
