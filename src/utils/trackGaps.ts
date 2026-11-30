/**
 * Cortes en un recorrido grabado, y por qué pasaron.
 *
 * El 30/11/2026 una caminata de 40 minutos se guardó con 2 minutos de puntos:
 * el GPS dejó de entregar posiciones y nadie se enteró hasta mirar el mapa al
 * final. Esto mira la serie al terminar, encuentra los huecos y, con lo que el
 * servicio de GPS anotó mientras grababa (ver trackDiag), dice cuál de las dos
 * causas posibles fue:
 *
 * - **El teléfono cortó el GPS**: no llegó ninguna posición durante el hueco.
 *   Casi siempre es el ahorro de batería del fabricante cerrando la app con la
 *   pantalla apagada.
 * - **Señal débil**: las posiciones llegaban, pero tan imprecisas (bajo techo,
 *   entre edificios, en un cañadón) que el filtro las descartó.
 *
 * Es TypeScript plano a propósito: se prueba en validate-track-stats.mjs sin
 * levantar la app.
 */

/** Más que esto sin un punto es un corte, no una pausa: el filtro deja uno cada 15 s aun parado. */
export const GAP_MS = 90_000;

export interface Gap {
  from: number;
  to: number;
}

export interface GapDiagnosis {
  gaps: Gap[];
  /** Minutos totales sin puntos, redondeados. */
  lostMin: number;
  cause: 'phone-stopped-gps' | 'weak-signal' | 'unknown';
}

export interface DiagInput {
  /** Momentos (ms) en que el GPS entregó algo, aceptado o no. Puede venir recortado. */
  fixTimes: number[];
  /** Posiciones descartadas por imprecisas durante la grabación. */
  rejectedAccuracy: number;
}

/**
 * Huecos de más de GAP_MS entre puntos, y también entre el último punto y el
 * momento en que se tocó Detener: el caso del 30/11 es justamente ese, un
 * recorrido que se queda mudo y nunca vuelve.
 */
export function findGaps(points: Array<{ t: number }>, stoppedAt: number, minGapMs = GAP_MS): Gap[] {
  const gaps: Gap[] = [];
  for (let i = 1; i < points.length; i += 1) {
    if (points[i].t - points[i - 1].t > minGapMs) gaps.push({ from: points[i - 1].t, to: points[i].t });
  }
  const last = points[points.length - 1];
  if (last && stoppedAt - last.t > minGapMs) gaps.push({ from: last.t, to: stoppedAt });
  return gaps;
}

/**
 * Para cada hueco: si el GPS siguió entregando posiciones adentro, la señal era
 * mala; si no entregó nada, el teléfono lo apagó.
 */
export function diagnoseGaps(
  points: Array<{ t: number }>,
  stoppedAt: number,
  diag: DiagInput | null,
): GapDiagnosis | null {
  const gaps = findGaps(points, stoppedAt);
  if (!gaps.length) return null;
  const lostMs = gaps.reduce((sum, g) => sum + (g.to - g.from), 0);
  let cause: GapDiagnosis['cause'] = 'unknown';
  if (diag && diag.fixTimes.length) {
    // Posiciones que llegaron dentro de algún hueco (con 10 s de margen).
    const inside = diag.fixTimes.filter((t) => gaps.some((g) => t > g.from + 10_000 && t < g.to - 10_000)).length;
    // Un hueco de 30 min con señal mala recibe cientos de posiciones; uno con
    // el GPS apagado, ninguna o casi ninguna.
    const expected = lostMs / 10_000;
    cause = inside >= Math.max(3, expected * 0.2) && diag.rejectedAccuracy > 0 ? 'weak-signal' : 'phone-stopped-gps';
  }
  return { gaps, lostMin: Math.round(lostMs / 60_000), cause };
}
