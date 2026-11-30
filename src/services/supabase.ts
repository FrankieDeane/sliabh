import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import { mmkvStorage } from '../store/mmkv';

// Replace with your Supabase project values
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'https://placeholder.supabase.co';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? 'placeholder-anon-key';

/** True once real Supabase credentials are set (not the placeholders). */
export function isSupabaseConfigured(): boolean {
  return (
    !!SUPABASE_URL && !SUPABASE_URL.includes('placeholder') &&
    !!SUPABASE_ANON_KEY && !SUPABASE_ANON_KEY.includes('placeholder')
  );
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    // Without an explicit adapter supabase-js falls back to localStorage, which
    // does not exist on native: the session would die with the app and the
    // phone would never see what the account recorded elsewhere. mmkvStorage
    // resolves to MMKV on native and to localStorage on web (same keys, so web
    // sessions carry over unchanged).
    storage: mmkvStorage,
    autoRefreshToken: true,
    persistSession: true,
    // On web we let supabase-js parse the recovery token from the URL when the
    // user opens the password-reset link (see sendRecoveryCode + the
    // /nueva-clave screen). Native uses a code flow, so it stays off there.
    detectSessionInUrl: Platform.OS === 'web',
  },
});

// ── Auth helpers ────────────────────────────────────────────────────

export async function signIn(email: string, password: string) {
  return supabase.auth.signInWithPassword({ email, password });
}

export async function signUp(email: string, password: string, displayName?: string) {
  // Code-based verification: instead of an email *link* (which broke when the
  // redirect URL didn't match Supabase's allow-list), the confirmation email
  // carries a 6-digit `{{ .Token }}` that the user types on the /codigo screen.
  // We therefore pass no `emailRedirectTo`; `display_name` is stashed in the
  // user's metadata so it survives until the profile row is created.
  return supabase.auth.signUp({
    email,
    password,
    options: displayName ? { data: { display_name: displayName } } : undefined,
  });
}

/**
 * Verifies the 6-digit code sent when a new account signs up. On success the
 * user is confirmed and a session is established.
 */
export async function verifySignupCode(email: string, token: string) {
  return supabase.auth.verifyOtp({ email, token, type: 'signup' });
}

/** Re-sends the signup confirmation code to a pending (unconfirmed) account. */
export async function resendSignupCode(email: string) {
  return supabase.auth.resend({ type: 'signup', email });
}

export async function signOut() {
  return supabase.auth.signOut();
}

/**
 * Fires a transactional account email (welcome / goodbye) via the
 * `send-account-email` Edge Function. Best-effort: callers should not block the
 * UI on it. The function only ever emails the authenticated user's own address.
 */
export async function sendAccountEmail(type: 'welcome' | 'goodbye') {
  return supabase.functions.invoke('send-account-email', { body: { type } });
}

/**
 * Permanently deletes the signed-in user's account via the `delete-account`
 * Edge Function: sends the goodbye email, then deletes the auth user, which
 * cascades (on delete cascade) to their profile, contributions, reports and
 * hike tracks. Does not sign the local session out — callers should do that
 * once the deletion succeeds.
 */
export async function deleteAccount() {
  return supabase.functions.invoke('delete-account', { body: {} });
}

export async function sendRecoveryCode(email: string) {
  // Password recovery via the reset *link* (not a typed code). This works with
  // Supabase's DEFAULT "Reset password" email template — whose body is the
  // `{{ .ConfirmationURL }}` link — so it needs no template editing (the
  // template editor is locked until custom SMTP is configured). The link lands
  // the user on /nueva-clave, where detectSessionInUrl has already exchanged
  // the token for a recovery session, and they set a new password.
  const redirectTo =
    typeof window !== 'undefined' && window.location
      ? `${window.location.origin}/nueva-clave`
      : undefined;
  return supabase.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined);
}

export async function verifyRecoveryCode(email: string, token: string) {
  // Retained for the native code-based path. On web the link flow above
  // establishes the recovery session directly, so this isn't used there.
  return supabase.auth.verifyOtp({ email, token, type: 'recovery' });
}

export async function updatePassword(password: string) {
  return supabase.auth.updateUser({ password });
}

// ── Profile helpers ─────────────────────────────────────────────────

export async function upsertProfile(id: string, data: { display_name?: string; avatar_url?: string }) {
  return supabase.from('profiles').upsert({ id, ...data, updated_at: new Date().toISOString() });
}

// ── Contributions ───────────────────────────────────────────────────

export async function submitContribution(c: {
  type: string;
  title: string;
  description: string;
  lat?: number;
  lon?: number;
}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('No autenticado');
  return supabase.from('trail_contributions').insert({ ...c, user_id: user.id });
}

/**
 * Community "sendero correction": a user marks where a trail actually is
 * (their GPS point) so the team can fix a mis-drawn route. Stored as a
 * moderated `edicion_ruta` contribution; the trail reference lives in metadata.
 */
export async function submitSenderoCorrection(opts: {
  trailId?: string;
  trailName?: string;
  lat: number;
  lon: number;
  note?: string;
}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('No autenticado');
  const title = opts.trailName
    ? `Corrección de sendero: ${opts.trailName}`
    : 'Corrección de sendero (ubicación reportada)';
  return supabase.from('trail_contributions').insert({
    type: 'edicion_ruta',
    title,
    description: opts.note ?? '',
    lat: opts.lat,
    lon: opts.lon,
    metadata: { kind: 'sendero_correction', trail_id: opts.trailId ?? null },
    user_id: user.id,
  });
}

// ── Hike tracks ("Modo Caminata" GPS recording) ──────────────────────

export interface TrackPoint {
  lat: number;
  lon: number;
  t: number; // ms epoch
  /**
   * Metres above the ellipsoid, when the device reported it.
   *
   * Optional because it genuinely is: a phone indoors, or one whose GPS has
   * only a 2D fix, returns null for altitude while still giving a good
   * position. Hikes recorded before this was captured have none at all, which
   * is why every reader has to cope with its absence rather than assume it.
   *
   * `points` is a jsonb column, so this rides along with no migration.
   */
  alt?: number;
}

export type TrackVisibility = 'private' | 'public';

export interface SavedTrack {
  id: string;
  trail_id: string;
  points: TrackPoint[];
  distance_km: number;
  duration_s: number;
  started_at: string;
  created_at: string;
  /** Absent until the sharing migration has been applied. */
  visibility?: TrackVisibility;
  share_token?: string;
  title?: string | null;
}

/**
 * The signed-in user's id read from the *stored* session, with no request.
 * `getUser()` always calls GET /auth/v1/user, which offline means waiting for
 * a fetch to fail — on the write path that is the difference between a hike
 * being filed instantly and a spinner that outlives the walk.
 */
export async function currentUserId(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

/** Rejects instead of hanging when the network accepts but never answers. */
export function withTimeout<T>(promise: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

export interface TrackInput {
  trailId: string;
  points: TrackPoint[];
  distanceKm: number;
  durationS: number;
  startedAt: string;
}

/**
 * Persists a completed hike's GPS track against the signed-in account, so it
 * is readable from every device that account logs in on. Returns `saved:
 * false` when there is no session or the insert fails — callers queue those
 * locally (see trackSync) instead of losing the hike.
 */
/**
 * Subidas en curso, por caminata. Al tocar Detener, recordTrack sube el
 * recorrido y en el mismo segundo el vigilante de la cola (al volver la señal,
 * al refrescar la sesión, cada minuto) puede intentar subir el mismo: los dos
 * preguntaban "¿ya está?", los dos oían "no" y los dos lo insertaban. Así quedó
 * una caminata del 18/10 cuatro veces en la cuenta. Ahora el segundo espera la
 * respuesta del primero; el índice único de la base (migración
 * 20261130_trail_tracks_unique) cubre lo que pase entre dispositivos.
 */
const inFlight = new Map<string, Promise<{ saved: boolean }>>();

export function saveTrailTrack(opts: TrackInput, timeoutMs = 12_000): Promise<{ saved: boolean }> {
  const key = `${opts.trailId}|${opts.startedAt}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = saveTrailTrackOnce(opts, timeoutMs).finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

async function saveTrailTrackOnce(opts: TrackInput, timeoutMs: number): Promise<{ saved: boolean }> {
  if (!isSupabaseConfigured()) return { saved: false };
  const userId = await currentUserId();
  if (!userId) return { saved: false };
  try {
    // A hike already filed under this exact start instant is the same hike:
    // the queue can retry an upload whose success was never recorded (the app
    // died in between), and a duplicate row would be indistinguishable.
    const existing = await withTimeout(
      supabase
        .from('trail_tracks')
        .select('id')
        .eq('user_id', userId)
        .eq('trail_id', opts.trailId)
        .eq('started_at', opts.startedAt)
        .limit(1),
      timeoutMs,
    );
    if (existing.error) return { saved: false };
    if (existing.data?.length) return { saved: true };

    const { error } = await withTimeout(
      supabase.from('trail_tracks').insert({
        user_id: userId,
        trail_id: opts.trailId,
        points: opts.points,
        distance_km: opts.distanceKm,
        duration_s: opts.durationS,
        started_at: opts.startedAt,
      }),
      timeoutMs,
    );
    // 23505 = ya existe (el índice único): otra subida ganó la carrera, la
    // caminata está en la cuenta.
    return { saved: !error || error.code === '23505' };
  } catch {
    return { saved: false }; // offline or timed out — the caller keeps it queued
  }
}

/**
 * The signed-in user's own recorded hikes, newest first. RLS limits the rows
 * to that user, so this is what makes a hike recorded on the phone show up on
 * the desktop (and the other way round).
 */
export async function fetchMyTrailTracks(trailId?: string, limit = 20): Promise<SavedTrack[]> {
  if (!isSupabaseConfigured()) return [];
  const userId = await currentUserId();
  if (!userId) return [];
  const withSharing = 'id, trail_id, points, distance_km, duration_s, started_at, created_at, visibility, share_token, title';
  const base = 'id, trail_id, points, distance_km, duration_s, started_at, created_at';

  async function run(columns: string) {
    let query = supabase
      .from('trail_tracks')
      .select(columns)
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(limit);
    if (trailId) query = query.eq('trail_id', trailId);
    return query;
  }

  let { data, error } = await run(withSharing);
  if (error) {
    // The sharing columns only exist once the migration has been applied; a
    // project still on the old schema keeps working, minus the share button.
    ({ data, error } = await run(base));
  }
  if (error || !data) return [];
  return data as unknown as SavedTrack[];
}

/** True once the sharing migration is live on this project. */
export async function isSharingAvailable(): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  const { error } = await supabase.from('trail_tracks').select('share_token').limit(1);
  return !error;
}

/**
 * Publishes or unpublishes one of the user's own hikes. RLS restricts the
 * update to its owner, so a token alone can never flip someone else's track.
 */
export async function setTrackVisibility(
  trackId: string,
  visibility: TrackVisibility,
): Promise<{ ok: boolean; error?: string }> {
  const userId = await currentUserId();
  if (!userId) return { ok: false, error: 'not-signed-in' };
  const { error } = await supabase
    .from('trail_tracks')
    .update({ visibility })
    .eq('id', trackId)
    .eq('user_id', userId);
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Renames a hike the user owns. */
export async function setTrackTitle(trackId: string, title: string): Promise<boolean> {
  const userId = await currentUserId();
  if (!userId) return false;
  const { error } = await supabase
    .from('trail_tracks')
    .update({ title: title.trim() || null })
    .eq('id', trackId)
    .eq('user_id', userId);
  return !error;
}

/**
 * A hike someone shared, read by its token. Works signed out — that is the
 * point of a share link — and returns null for a token that was unshared.
 */
export async function fetchSharedTrack(token: string, timeoutMs = 8_000): Promise<SavedTrack | null> {
  if (!isSupabaseConfigured() || !token) return null;
  try {
    // A share link opened with no signal must say so, not spin forever: this
    // page is the one part of the app that genuinely needs the network.
    const { data, error } = await withTimeout(
      supabase
        .from('trail_tracks')
        .select('id, trail_id, points, distance_km, duration_s, started_at, created_at, visibility, share_token, title')
        .eq('share_token', token)
        .eq('visibility', 'public')
        .limit(1),
      timeoutMs,
    );
    if (error || !data?.length) return null;
    return data[0] as unknown as SavedTrack;
  } catch {
    return null;
  }
}

// ── Trail condition reports (live, perishable) ──────────────────────

export type TrailCondition = 'ok' | 'nieve' | 'rio_crecido' | 'cerrado' | 'huella_perdida' | 'barro' | 'otro';

export interface TrailReport {
  id: string;
  trail_id: string;
  condition: TrailCondition;
  note: string;
  created_at: string;
  profiles?: { display_name: string | null } | null;
}

/** Recent (non-expired) condition reports for a trail, newest first. */
export async function fetchTrailReports(trailId: string, limit = 10): Promise<TrailReport[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase
    .from('trail_reports')
    .select('id, trail_id, condition, note, created_at, profiles(display_name)')
    .eq('trail_id', trailId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data as any) ?? [];
}

/** Submit a condition report for a trail (requires an authenticated user). */
export async function submitTrailReport(trailId: string, condition: TrailCondition, note = '') {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('No autenticado');
  return supabase.from('trail_reports').insert({ trail_id: trailId, condition, note, user_id: user.id });
}

// ── Quick poll (anonymous, web) ──────────────────────────────────────

/** Postgres unique_violation — thrown when this browser already voted. */
const UNIQUE_VIOLATION = '23505';

/**
 * Casts one anonymous vote for a quick-poll option. `voterKey` is a random id
 * the caller generates and persists in localStorage so the same browser can't
 * vote twice — enforced server-side by a unique(poll_id, voter_key) index.
 * A repeat vote from the same voterKey is treated as a no-op, not an error.
 */
export async function submitPollVote(pollId: string, optionId: string, voterKey: string) {
  const { error } = await supabase
    .from('poll_votes')
    .insert({ poll_id: pollId, option_id: optionId, voter_key: voterKey });
  if (error && (error as { code?: string }).code !== UNIQUE_VIOLATION) throw error;
}

/**
 * Submits the respondent's name/last name/email alongside their vote.
 * Stored in poll_leads — a separate table from poll_votes (which stays
 * anonymous) precisely because this one holds PII; poll_leads has no public
 * select policy, so this data is never readable via the anon key, only from
 * the Supabase dashboard.
 */
export async function submitPollLead(
  pollId: string,
  optionId: string,
  voterKey: string,
  lead: { firstName: string; lastName: string; email: string },
) {
  const { error } = await supabase.from('poll_leads').insert({
    poll_id: pollId,
    option_id: optionId,
    voter_key: voterKey,
    first_name: lead.firstName,
    last_name: lead.lastName,
    email: lead.email,
  });
  if (error) throw error;
}

/**
 * Submits a sponsor inquiry from the "Sobre nosotros / Sponsors" section.
 * Stored in sponsor_leads — no public select policy, same as poll_leads:
 * only readable from the Supabase dashboard, never via the anon key.
 */
export async function submitSponsorLead(lead: {
  fullName: string;
  companyWebsite: string;
  additionalLink?: string;
  email: string;
  phone?: string;
  message?: string;
}) {
  const { error } = await supabase.from('sponsor_leads').insert({
    full_name: lead.fullName,
    company_website: lead.companyWebsite,
    additional_link: lead.additionalLink || null,
    email: lead.email,
    phone: lead.phone || null,
    message: lead.message || null,
  });
  if (error) throw error;

  // Best-effort: email the sponsorship PDF right away. Never blocks or
  // fails the submission — the lead is already saved either way, and
  // we'll follow up by hand if this doesn't go through.
  supabase.functions.invoke('send-sponsor-kit', { body: { email: lead.email } }).catch(() => {});
}

// ── Newsletter ──────────────────────────────────────────────────────

/**
 * Subscribes an email to the newsletter. Stored in newsletter_subscribers —
 * no public select policy, same privacy shape as poll_leads/sponsor_leads:
 * only readable from the Supabase dashboard, never via the anon key. `email`
 * is unique, so a repeat signup (same browser or not) is treated as success
 * rather than surfaced as an error.
 */
export async function subscribeNewsletter(email: string, lang?: 'es' | 'en') {
  const { error } = await supabase.from('newsletter_subscribers').insert({ email, lang: lang ?? null });
  if (error && (error as { code?: string }).code !== UNIQUE_VIOLATION) throw error;
}

// ── Mountain guides (per-trail, paid listing) ──────────────────────────

export interface Guide {
  id: string;
  full_name: string;
  trail_ids: string[];
  specialties: string | null;
  certification: string | null;
  bio: string | null;
  photo_url: string | null;
  instagram: string | null;
  website: string | null;
}

/**
 * Guides listed for a specific trail — newest first. Only `paid = true`
 * (and not expired) rows are ever returned, enforced server-side by RLS.
 * Contact info (email/phone) is deliberately never selected here: only
 * Instagram/website are public, so a visitor reaches out through those,
 * never a scraped phone number.
 */
export async function fetchGuidesForTrail(trailId: string): Promise<Guide[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase
    .from('guides')
    .select('id, full_name, trail_ids, specialties, certification, bio, photo_url, instagram, website')
    .contains('trail_ids', [trailId])
    .order('created_at', { ascending: false });
  if (error) return [];
  return (data as Guide[]) ?? [];
}

/**
 * Uploads a guide's profile photo to the public `guide-photos` bucket and
 * returns its public URL — call this BEFORE createGuideCheckout, and pass
 * the resulting URL as `photoUrl`. Web only for now (plain <input type=
 * file>, no native image picker wired up yet).
 */
export async function uploadGuidePhoto(file: File): Promise<string> {
  const ext = file.name.split('.').pop() || 'jpg';
  const path = `${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('guide-photos').upload(path, file, {
    contentType: file.type || 'image/jpeg',
  });
  if (error) throw error;
  const { data } = supabase.storage.from('guide-photos').getPublicUrl(path);
  return data.publicUrl;
}

/**
 * Submits a guide application and opens a Mercado Pago Checkout Pro
 * preference for it via the `create-guide-checkout` Edge Function — the
 * ONLY way a row ever gets inserted into `guides` (the table has no public
 * insert policy; see schema.sql). Returns the checkout URL to redirect to.
 * The listing only goes live once Mercado Pago confirms the payment
 * (mp-webhook), never on submission alone.
 */
export async function createGuideCheckout(app: {
  fullName: string;
  email: string;
  phone?: string;
  photoUrl?: string;
  trailIds: string[];
  specialties?: string;
  certification?: string;
  bio?: string;
  instagram?: string;
  website?: string;
  newsletterOptIn?: boolean;
}): Promise<{ checkoutUrl: string }> {
  const { data, error } = await supabase.functions.invoke('create-guide-checkout', {
    body: {
      fullName: app.fullName,
      email: app.email,
      phone: app.phone || '',
      photoUrl: app.photoUrl || '',
      trailIds: app.trailIds,
      specialties: app.specialties || '',
      certification: app.certification || '',
      bio: app.bio || '',
      instagram: app.instagram || '',
      website: app.website || '',
      newsletterOptIn: app.newsletterOptIn === true,
    },
  });
  if (error) throw error;
  if (!data?.checkoutUrl) throw new Error(data?.error || 'No se pudo generar el pago');
  return { checkoutUrl: data.checkoutUrl as string };
}

/** Vote counts per option for a poll, plus the total. */
export async function fetchPollResults(pollId: string): Promise<{ counts: Record<string, number>; total: number }> {
  const { data, error } = await supabase.from('poll_votes').select('option_id').eq('poll_id', pollId);
  if (error || !data) return { counts: {}, total: 0 };
  const counts: Record<string, number> = {};
  for (const row of data as { option_id: string }[]) {
    counts[row.option_id] = (counts[row.option_id] ?? 0) + 1;
  }
  return { counts, total: data.length };
}
