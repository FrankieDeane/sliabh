-- Mails de error que se entienden sin ser programador.
--
-- Hasta ahora el mail de Zapier llegaba con el error crudo, en inglés y con el
-- stack: "🔴 Sliabh error: Script error." no dice si hay que hacer algo. Esto
-- cambia sólo el texto que se escribe en error_alerts (el Zap sigue igual: lee
-- subject y body y los manda) y agrega:
--
-- - error_explanations: el catálogo de errores conocidos, en castellano. Qué
--   pasó, a quién afecta, qué hacer y qué tan urgente es. Se edita como
--   cualquier tabla, sin tocar código ni Zapier. El primero que coincide (por
--   prioridad) gana; si ninguno coincide, el mail lo dice y explica qué hacer.
-- - Urgencia: "alta" y "media" mandan mail en el momento; "baja" sólo aparece
--   en el resumen del lunes. Así el ruido de la web (scripts de terceros,
--   internet lento) deja de llenar la casilla.
-- - Dónde pasó: app Android / app iPhone / web, con el número de build.

create table if not exists public.error_explanations (
  id         bigint generated always as identity primary key,
  -- Expresión regular (sin distinguir mayúsculas) contra mensaje + detalle.
  pattern    text not null unique,
  priority   int  not null default 100,
  urgency    text not null check (urgency in ('alta', 'media', 'baja')),
  title      text not null,
  what       text not null,
  todo       text not null,
  updated_at timestamptz not null default now()
);

-- Sólo el servidor la lee; nadie desde la app.
alter table public.error_explanations enable row level security;
revoke all on public.error_explanations from anon, authenticated;

insert into public.error_explanations (pattern, priority, urgency, title, what, todo) values
(
  'Grabación con cortes de GPS.*causa=phone-stopped-gps', 10, 'alta',
  'Una caminata se grabó con huecos: el teléfono apagó el GPS',
  'Mientras alguien grababa una caminata, el GPS dejó de entregar posiciones durante un rato y esa parte del recorrido no quedó guardada. La causa más común es el ahorro de batería del teléfono, que cierra la app cuando la pantalla está apagada. La app ahora intenta volver a prender el GPS sola cuando se abre.',
  'Si fue en tu teléfono: Ajustes > Aplicaciones > Sliabh > Batería > "Sin restricciones". Si llega este mail de otras personas o se repite seguido, reenviáselo a Claude en el proyecto Sliabh y pedile: "revisá este corte de GPS".'
),
(
  'Grabación con cortes de GPS.*causa=weak-signal', 20, 'baja',
  'Una caminata tuvo tramos con señal GPS débil',
  'El GPS siguió funcionando, pero en algunos tramos la señal era tan mala (bajo techo, entre edificios o en una quebrada) que la app descartó esas posiciones para no dibujar líneas falsas. Es normal y no es una falla.',
  'Nada.'
),
(
  'Grabación con cortes de GPS', 30, 'media',
  'Una caminata se grabó con huecos',
  'Mientras alguien grababa una caminata, hubo un rato sin posiciones guardadas. No hay datos suficientes para saber si fue el teléfono o la señal (pasa en iPhone sin el permiso de ubicación "Siempre", donde sólo graba con la pantalla prendida).',
  'Si se repite, reenviá este mail a Claude en el proyecto Sliabh y pedile que lo revise.'
),
(
  '^Script error', 50, 'baja',
  'Falló un script externo en la web',
  'En la página web falló algo cargado de otro sitio (un mapa, una extensión del navegador o un anuncio). El navegador no deja ver el detalle. No rompe nada que el usuario note y no afecta a la app del teléfono.',
  'Nada.'
),
(
  'Maximum call stack', 50, 'media',
  'Una página de la web se colgó',
  'Una pantalla de la web entró en un bucle y se quedó congelada para quien la estaba viendo. No afecta a la app del teléfono.',
  'No es urgente. Si se repite, pedile a Claude en el proyecto Sliabh: "arreglá el error de página colgada de la web" y pegá este mail.'
),
(
  'Invalid LngLat', 50, 'baja',
  'Un mapa de la web no se pudo dibujar',
  'El mapa de una ruta en la web recibió una posición vacía y no pudo dibujar ese punto. Pasa en la web, no en la app del teléfono.',
  'No es urgente. Si se repite, pedile a Claude: "arreglá el error de mapa con coordenadas vacías".'
),
(
  '__isAuthError|AuthSessionMissing|session (is )?missing', 50, 'baja',
  'Sesión vencida',
  'Alguien volvió a la página con la sesión vencida. Sólo tiene que volver a entrar con su cuenta. No es una falla.',
  'Nada.'
),
(
  'Indexed property|indexed properties', 50, 'media',
  'La página de inicio no cargó en un navegador',
  'Un estilo de la pantalla no es compatible con algunos navegadores y la página no terminó de cargar para esa persona.',
  'Si se repite, pedile a Claude en el proyecto Sliabh que lo arregle y pegá este mail.'
),
(
  'timeout exceeded|network error|Failed to fetch|Network request failed|Load failed', 60, 'baja',
  'Internet lento o sin señal',
  'Una conexión tardó demasiado o se cortó. Es normal en la montaña o con datos móviles flojos; la app guarda todo y reintenta sola.',
  'Nada.'
)
on conflict (pattern) do nothing;

-- Dónde pasó, en palabras.
create or replace function public.error_where(ua text, version text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when ua = 'native/android' then 'App de Android' || coalesce(' (build ' || split_part(version, '-', 1) || ')', '')
    when ua = 'native/ios'     then 'App de iPhone'  || coalesce(' (build ' || split_part(version, '-', 1) || ')', '')
    when ua ~* 'iphone|ipad'   then 'Web, en iPhone'
    when ua ~* 'android'       then 'Web, en Android'
    when ua is null            then 'Desconocido'
    else 'Web, en computadora'
  end;
$$;

create or replace function public.explain_error(msg text, stk text)
returns public.error_explanations
language sql
stable
security definer
set search_path = public
as $$
  select e from public.error_explanations e
  where (coalesce(msg, '') || ' ' || coalesce(stk, '')) ~* e.pattern
  order by e.priority, e.id
  limit 1;
$$;

create or replace function public.queue_error_alert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  hits  int;
  users int;
  ex    public.error_explanations;
  urg   text;
  icon  text;
begin
  if public.is_bot_user_agent(new.user_agent) then
    return new;
  end if;

  ex  := public.explain_error(new.message, new.stack);
  urg := coalesce(ex.urgency, 'media');
  -- Lo de urgencia baja espera al resumen del lunes.
  if urg = 'baja' then
    return new;
  end if;

  -- Ya avisado en la última hora: mismo problema, no es noticia.
  if exists (
    select 1 from public.error_alerts
    where kind = 'new' and message = new.message
      and created_at > now() - interval '1 hour'
  ) then
    return new;
  end if;

  select count(*), count(distinct user_id)
    into hits, users
  from public.app_errors
  where message = new.message
    and created_at > now() - interval '7 days'
    and not public.is_bot_user_agent(user_agent);

  icon := case urg when 'alta' then '🔴' else '🟠' end;

  insert into public.error_alerts (kind, message, subject, body)
  values (
    'new',
    new.message,
    icon || ' Sliabh: ' || coalesce(ex.title, 'error nuevo, sin explicar todavía'),
    concat_ws(E'\n',
      'QUÉ PASÓ',
      coalesce(ex.what, 'Apareció un error que todavía no está en el catálogo, así que no hay explicación automática.'),
      '',
      'DÓNDE Y A CUÁNTOS',
      public.error_where(new.user_agent, new.app_version) || '.',
      'Últimos 7 días: ' || hits || ' vez/veces' ||
        case when users > 0 then ', ' || users || ' persona(s) con cuenta.' else '.' end,
      '',
      'QUÉ HACER',
      coalesce(ex.todo, 'Reenviá este mail a Claude en el proyecto Sliabh y pedile: "revisá este error". Si llegan muchos iguales en un día, es urgente.'),
      '',
      'URGENCIA: ' || upper(urg),
      '',
      '— Detalle técnico (para Claude) —',
      'Error: ' || new.message,
      'Página: ' || coalesce(new.route, '-'),
      'Equipo: ' || coalesce(left(new.user_agent, 120), '-'),
      'Versión: ' || coalesce(new.app_version, '-'),
      coalesce(left(new.stack, 800), '')
    )
  );
  return new;
exception when others then
  -- Un aviso nunca vale perder el reporte del error.
  return new;
end;
$$;

create or replace function public.queue_error_digest()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  total int;
  lines text;
begin
  select count(*) into total
  from public.app_errors
  where created_at > now() - interval '7 days'
    and not public.is_bot_user_agent(user_agent);

  select string_agg(
           format('• %s — %s vez/veces (%s). Urgencia %s. %s',
                  coalesce(ex.title, left(message, 80)), veces, donde,
                  coalesce(ex.urgency, 'media'),
                  case when ex.todo is null then 'Qué hacer: reenviar a Claude.'
                       when ex.todo = 'Nada.' then 'No hay que hacer nada.'
                       else 'Qué hacer: ' || ex.todo end),
           E'\n\n' order by case coalesce(ex.urgency, 'media') when 'alta' then 0 when 'media' then 1 else 2 end, veces desc)
    into lines
  from (
    select message, max(stack) as stack, count(*) as veces,
           string_agg(distinct public.error_where(user_agent, app_version), ', ') as donde
    from public.app_errors
    where created_at > now() - interval '7 days'
      and not public.is_bot_user_agent(user_agent)
    group by message
    order by count(*) desc
    limit 8
  ) top
  left join lateral public.explain_error(top.message, top.stack) ex on true;

  insert into public.error_alerts (kind, subject, body)
  values (
    'digest',
    case when total = 0 then '🟢 Sliabh, resumen semanal: sin errores'
         else '🟡 Sliabh, resumen semanal: ' || total || ' error(es)' end,
    case when total = 0 then 'Nadie tuvo un error en los últimos 7 días. No hay nada que hacer.'
         else 'Lo que pasó en los últimos 7 días, lo más importante primero:' || E'\n\n' || lines end
  );
end;
$$;

revoke all on function public.explain_error(text, text) from public, anon, authenticated;
revoke all on function public.queue_error_alert() from public, anon, authenticated;
revoke all on function public.queue_error_digest() from public, anon, authenticated;
