/**
 * Snow Removal – Supabase client initialization
 * Single source of truth for supabase instance and auth helpers
 */
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SUPABASE_URL = 'https://iadmoybwetsnoxgacuyp.supabase.co';
const SUPABASE_KEY = 'sb_publishable_9K-L2NeKlkUNvGzqShCMsQ_cVvQV1bT';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storage: window.localStorage }
});

/**
 * Initialize auth and return user ID (string) or null on failure
 * Handles INITIAL_SESSION event and anonymous sign-in fallback
 */
let authPromise = null;

export function initAuth() {
  if (authPromise) return authPromise;

  authPromise = new Promise((resolve) => {
    let resolved = false;
    sb.auth.onAuthStateChange(async (event, session) => {
      if (event !== 'INITIAL_SESSION' || resolved) return;
      resolved = true;

      if (session?.user?.id) {
        return resolve(session.user.id);
      }

      const { data, error } = await sb.auth.signInAnonymously();
      if (error) {
        console.error('[auth] anonymous sign-in failed:', error);
        authPromise = null; // дать шанс на повторную попытку
        return resolve(null);
      }
      resolve(data.user.id);
    });
  });

  return authPromise;
}

/**
 * Get current user ID (string) or null
 * Should be called after initAuth() has resolved
 */
export async function getCurrentUserId() {
  const { data: { session } } = await sb.auth.getSession();
  return session?.user?.id || null;
}

/**
 * Escape HTML for safe rendering
 */
export function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default sb;