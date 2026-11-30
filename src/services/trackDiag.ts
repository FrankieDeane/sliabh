import { storage } from '../store/mmkv';

/**
 * Lo que el GPS hizo durante la grabación, más allá de los puntos guardados.
 *
 * El recorrido sólo guarda las posiciones buenas, así que un hueco en la línea
 * no dice si el GPS se apagó o si siguió hablando con mala señal. Esto anota
 * cuándo llegó cada posición (aceptada o no) y cuántas se descartaron por
 * imprecisas, para que trackGaps pueda decir cuál de las dos fue. Vive aparte
 * de la sesión para no engordar lo que se sube a la cuenta.
 */

const KEY = 'live-hike-diag-v1';
/** Una marca cada 5 s alcanza para ver un corte; 8000 cubren más de 11 horas. */
const SAMPLE_MS = 5_000;
const MAX_TIMES = 8_000;

export interface TrackDiag {
  sessionId: string;
  fixTimes: number[];
  rejectedAccuracy: number;
  /** Veces que la pantalla encontró el servicio de GPS caído y lo volvió a prender. */
  restarts: number;
  /** Puntos que agregó la pantalla porque el servicio estaba mudo. */
  screenPoints: number;
}

export function readDiag(sessionId: string): TrackDiag {
  try {
    const raw = storage.getString(KEY);
    if (raw) {
      const d = JSON.parse(raw) as TrackDiag;
      if (d?.sessionId === sessionId && Array.isArray(d.fixTimes)) return d;
    }
  } catch {
    // diagnóstico roto: se empieza de cero, la grabación no se toca
  }
  return { sessionId, fixTimes: [], rejectedAccuracy: 0, restarts: 0, screenPoints: 0 };
}

function write(d: TrackDiag): void {
  try {
    if (d.fixTimes.length > MAX_TIMES) d.fixTimes = d.fixTimes.slice(-MAX_TIMES);
    storage.set(KEY, JSON.stringify(d));
  } catch {
    // sin espacio: el diagnóstico es lo primero que se sacrifica
  }
}

/** Anota un lote de posiciones recibidas. `rejected` = cuántas no pasaron el filtro de precisión. */
export function noteFixes(sessionId: string, times: number[], rejected: number): void {
  const d = readDiag(sessionId);
  for (const t of times) {
    const last = d.fixTimes[d.fixTimes.length - 1];
    if (last === undefined || t - last >= SAMPLE_MS) d.fixTimes.push(t);
  }
  d.rejectedAccuracy += rejected;
  write(d);
}

export function noteRestart(sessionId: string): void {
  const d = readDiag(sessionId);
  d.restarts += 1;
  write(d);
}

export function noteScreenPoint(sessionId: string): void {
  const d = readDiag(sessionId);
  d.screenPoints += 1;
  write(d);
}

export function clearDiag(): void {
  try {
    storage.delete(KEY);
  } catch {
    // nada que hacer
  }
}
