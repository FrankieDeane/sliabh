/**
 * Novedades que ve el usuario en el cartel "Última actualización".
 *
 * Cada vez que se publica una mejora, agregar una entrada NUEVA ARRIBA de todo
 * con un id distinto (la fecha alcanza). La app muestra el cartel una vez por
 * entrada: al abrirla después de actualizarse, sola, sin reinstalar.
 *
 * Escribirlo para alguien que camina, no para programadores: qué cambia para
 * él, en una línea cada cosa.
 */
export interface ChangelogEntry {
  /** Único. Si cambia, el cartel vuelve a aparecer. */
  id: string;
  /** AAAA-MM-DD */
  date: string;
  title: { es: string; en: string };
  /** onlyIfAutoUpdate: mostrarlo solo si esta instalación recibe actualizaciones automáticas. */
  items: Array<{ es: string; en: string; onlyIfAutoUpdate?: boolean }>;
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: '2026-12-10',
    date: '2026-12-10',
    title: { es: 'Mapa con nombres otra vez', en: 'Map labels are back' },
    items: [
      {
        es: 'El mapa vuelve a mostrar los nombres de parques y senderos.',
        en: 'The map shows park and trail names again.',
      },
    ],
  },
  {
    id: '2026-11-30',
    date: '2026-11-30',
    title: {
      es: 'Grabación de caminatas más firme',
      en: 'Steadier hike recording',
    },
    items: [
      {
        es: 'Si el teléfono corta el GPS con la pantalla apagada, al abrir la app la grabación se reactiva sola.',
        en: 'If the phone cuts the GPS with the screen off, recording restarts by itself when you open the app.',
      },
      {
        es: 'Mientras mirás el mapa, tu recorrido se sigue guardando aunque el GPS de fondo falle.',
        en: 'While you look at the map, your track keeps saving even if the background GPS fails.',
      },
      {
        es: 'Cada caminata se guarda una sola vez en tu cuenta (antes a veces aparecía repetida).',
        en: 'Each hike is saved once to your account (it sometimes showed up twice before).',
      },
    ],
  },
  {
    id: '2026-10-31',
    date: '2026-10-31',
    title: {
      es: 'Mapa sin señal más confiable',
      en: 'A more reliable offline map',
    },
    items: [
      {
        es: 'Los mapas que guardás con 💾 siguen ahí cuando cerrás y volvés a abrir la app.',
        en: 'Maps you save with 💾 are still there after you close and reopen the app.',
      },
      {
        es: 'Si acercás más de lo que descargaste, el mapa se ve algo borroso en vez de quedar en blanco.',
        en: 'Zooming in past what you downloaded shows a slightly blurry map instead of a blank one.',
      },
      {
        es: 'El mapa general, el de la caminata y el 3D de la ruta abren sin señal (si los abriste antes con señal).',
        en: 'The main map, the hike map and the 3D trail map open with no signal (once opened with signal).',
      },
      {
        es: 'La app ahora se actualiza sola. Cuando haya una mejora, te la contamos en este cartel.',
        en: 'The app now updates itself. When there is an improvement, this card tells you about it.',
        onlyIfAutoUpdate: true,
      },
    ],
  },
];

export const LATEST_CHANGE = CHANGELOG[0];
