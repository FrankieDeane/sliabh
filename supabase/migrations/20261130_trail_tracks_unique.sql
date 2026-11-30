-- Una caminata, una fila.
--
-- La app pregunta "¿ya está esta caminata?" antes de subirla, pero dos subidas
-- al mismo tiempo (Detener + el vigilante de la cola) oían "no" las dos y la
-- insertaban dos veces. En producción quedaron así la caminata del 18/10 (4
-- copias) y la del 27/10 (2 copias). Las copias son idénticas: mismos puntos,
-- misma distancia, mismo inicio.
--
-- 1. Borra las copias y deja la primera que llegó.
-- 2. Un índice único hace imposible que vuelva a pasar, desde cualquier
--    dispositivo. La app trata "ya existe" (23505) como guardado.

delete from public.trail_tracks t
using public.trail_tracks keep
where t.user_id = keep.user_id
  and t.trail_id = keep.trail_id
  and t.started_at = keep.started_at
  and (keep.created_at, keep.id) < (t.created_at, t.id);

create unique index if not exists trail_tracks_one_per_start
  on public.trail_tracks (user_id, trail_id, started_at);
