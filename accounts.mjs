const progressTable = "academy_progress";

export function mergeProgress(local, remote) {
  const completed = {...(local.completed || {})};
  for (const [lesson, date] of Object.entries(remote.completed || {})) {
    if (!completed[lesson] || date > completed[lesson]) completed[lesson] = date;
  }
  const attempts = new Map();
  for (const item of [...(local.attempts || []), ...(remote.attempts || [])]) {
    const key = item.id || [item.at, item.target, item.practice, item.ids, Object.entries(item.answers || {}).sort()].join("|");
    attempts.set(key, item);
  }
  return {...local, completed, attempts:[...attempts.values()].sort((a,b) => a.at.localeCompare(b.at))};
}

export async function connectAccounts(onUser) {
  if (location.protocol !== "https:" && location.hostname !== "localhost") return null;
  const response = await fetch("./accounts-config.json", {cache:"no-cache"});
  if (!response.ok) throw new Error("configuration");
  const {url, publishableKey} = await response.json();
  if (!url && !publishableKey) return null;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)
      || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) throw new Error("configuration");

  const {createClient} = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm");
  const callback = new URL(location.href);
  const recoveryCallback = callback.searchParams.get("recovery") === "1";
  const redirect = new URL("./", location.href).href;
  const recoveryRedirect = new URL(redirect);
  recoveryRedirect.searchParams.set("recovery", "1");
  const client = createClient(url, publishableKey, {
    auth: {storageKey:"haccp-academy-account-v1", flowType:"pkce", detectSessionInUrl:!recoveryCallback}
  });
  if (recoveryCallback) {
    const code = callback.searchParams.get("code");
    history.replaceState(null, "", redirect + "#account");
    try {
      if (!code) throw new Error("missing-recovery-code");
      const {data, error} = await client.auth.exchangeCodeForSession(code);
      if (error || !data.user) throw error || new Error("missing-recovery-session");
      onUser(data.user, "PASSWORD_RECOVERY");
    } catch {
      onUser(null, "RECOVERY_FAILED");
    }
  }
  client.auth.onAuthStateChange((event, session) => {
    if (["INITIAL_SESSION","SIGNED_IN","SIGNED_OUT","PASSWORD_RECOVERY"].includes(event)) {
      queueMicrotask(() => onUser(session?.user || null, event));
    }
  });
  return {
    async authenticate(mode, email, password) {
      const result = mode === "signup"
        ? await client.auth.signUp({email, password, options:{emailRedirectTo:redirect}})
        : await client.auth.signInWithPassword({email, password});
      if (result.error) throw result.error;
      return result.data;
    },
    async requestPasswordReset(email) {
      const {error} = await client.auth.resetPasswordForEmail(email, {redirectTo:recoveryRedirect.href});
      if (error) throw error;
    },
    async updatePassword(password) {
      const {error} = await client.auth.updateUser({password});
      if (error) throw error;
    },
    async logout() {
      const {error} = await client.auth.signOut({scope:"local"});
      if (error) throw error;
    },
    async getProgress(userId) {
      const {data, error} = await client.from(progressTable).select("completed,attempts").eq("user_id", userId).maybeSingle();
      if (error) throw error;
      return data || {};
    },
    async saveProgress(userId, state) {
      const {error} = await client.rpc("save_academy_progress", {
        expected_user:userId,
        lesson_progress:state.completed,
        test_attempts:state.attempts
      });
      if (error) throw error;
    }
  };
}
